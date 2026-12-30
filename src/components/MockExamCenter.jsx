import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  FileCheck2,
  Timer,
  Plus,
  Sparkles,
  Upload,
  Trash2,
  Play,
  ArrowLeft,
  Camera,
  Send,
  Loader2,
  Award,
  CheckCircle2,
  AlertCircle,
  Volume2,
  Shuffle,
  SlidersHorizontal,
  History,
  FileText,
} from 'lucide-react';
import { callGeminiApi, compressImageToBase64 } from '../lib/api';
import { speakGerman } from '../lib/tts';
import { calcIhkGrade, shuffleArrayFisherYates } from '../lib/seedData';
import RichContent from './RichContent';
import DiagramRenderer from './DiagramRenderer';

const EXAM_DRAFT_KEY = 'lernplan2028_active_exam_draft_v1';

let pdfJsPromise = null;
function loadPdfJs() {
  if (typeof window !== 'undefined' && window.pdfjsLib) {
    return Promise.resolve(window.pdfjsLib);
  }
  if (pdfJsPromise) return pdfJsPromise;
  const sources = [
    {
      script: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
      worker: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
    },
    {
      script: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js',
      worker: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js',
    },
  ];
  pdfJsPromise = new Promise((resolve, reject) => {
    const trySource = (idx) => {
      if (idx >= sources.length) {
        pdfJsPromise = null;
        reject(new Error('Không tải được trình đọc PDF.'));
        return;
      }
      const { script, worker } = sources[idx];
      const el = document.createElement('script');
      el.src = script;
      el.async = true;
      el.onload = () => {
        if (window.pdfjsLib) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = worker;
          resolve(window.pdfjsLib);
        } else {
          trySource(idx + 1);
        }
      };
      el.onerror = () => trySource(idx + 1);
      document.head.appendChild(el);
    };
    trySource(0);
  });
  return pdfJsPromise;
}

async function renderPdfPageToJpeg(pdfDoc, pageNum, maxWidth = 1350, quality = 0.76) {
  const page = await pdfDoc.getPage(pageNum);
  const baseViewport = page.getViewport({ scale: 1 });
  const scale = Math.min(2.2, maxWidth / Math.max(1, baseViewport.width));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  return { base64: dataUrl.split(',')[1], mimeType: 'image/jpeg', dataUrl };
}

function formatClock(totalSeconds) {
  const s = Math.max(0, totalSeconds);
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export default function MockExamCenter({
  mockExams = [],
  mockExamQuestions = [],
  allQuizQuestions = [],
  subjects = [],
  lessons = [],
  mockExamAttempts = [],
  isAdmin = false,
  showVn = true,
  ttsRate = 1.0,
  dictMode = true,
  onWordClick = null,
  onCreateExam = null,
  onAppendExamQuestions = null,
  onDeleteExam = null,
  onLogMistakes = null,
  onSaveExamAttempt = null,
}) {
  // Khôi phục tự động bài thi đang làm dở nếu iPhone PWA reload / F5
  const initialDraft = useMemo(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(EXAM_DRAFT_KEY) || 'null');
      if (saved && saved.activeExam && Array.isArray(saved.activeExam.questions) && saved.endTimeMs) {
        const rem = Math.max(1, Math.floor((saved.endTimeMs - Date.now()) / 1000));
        if (rem > 0) return { ...saved, rem };
      }
    } catch {
      // ignore
    }
    return null;
  }, []);

  const [activeExam, setActiveExam] = useState(() => initialDraft?.activeExam || null);
  const [endTimeMs, setEndTimeMs] = useState(() => initialDraft?.endTimeMs || 0);
  const [secondsLeft, setSecondsLeft] = useState(() => initialDraft?.rem || 0);
  const [mcAnswers, setMcAnswers] = useState(() => initialDraft?.mcAnswers || {});
  const [essayAnswers, setEssayAnswers] = useState(() => initialDraft?.essayAnswers || {});
  const [essayImages, setEssayImages] = useState({});
  const [grading, setGrading] = useState(false);
  const [gradingStep, setGradingStep] = useState('');
  const [examResult, setExamResult] = useState(null);
  const [error, setError] = useState('');

  // Custom Midterm Builder state
  const [showCustomBuilder, setShowCustomBuilder] = useState(false);
  const [customSubjectIds, setCustomSubjectIds] = useState([]); // [] = all subjects
  const [customQType, setCustomQType] = useState('mixed'); // 'mixed' | 'mc' | 'essay'
  const [customCount, setCustomCount] = useState(10);
  const [customMinutes, setCustomMinutes] = useState(60);

  // Create new exam form (Admin)
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newExam, setNewExam] = useState({
    title_de: '',
    title_vn: '',
    year_label: 'IHK Zwischenprüfung',
    duration_minutes: 90,
    description_vn: '',
  });

  // Batch upload (PDF up to 30 pages OR 1-3 images OR text + optional solution text!)
  const [importingExamId, setImportingExamId] = useState(null);
  const [batchText, setBatchText] = useState('');
  const [solutionText, setSolutionText] = useState('');
  const [batchImages, setBatchImages] = useState([]);
  const [batchPdfFile, setBatchPdfFile] = useState(null);
  const [batchLoading, setBatchLoading] = useState(false);
  const [batchStatus, setBatchStatus] = useState('');
  const batchFileRef = useRef(null);
  const batchPdfRef = useRef(null);
  const autoSubmittedRef = useRef(false);

  // Ref luôn giữ state mới nhất -> SỬA DỨT ĐIỂM LỖI CLOSURE NỘP BÀI TRẮNG 0 ĐIỂM KHI HẾT GIỜ!
  const latestStateRef = useRef({
    activeExam,
    mcAnswers,
    essayAnswers,
    essayImages,
    grading,
  });
  useEffect(() => {
    latestStateRef.current = { activeExam, mcAnswers, essayAnswers, essayImages, grading };
  }, [activeExam, mcAnswers, essayAnswers, essayImages, grading]);

  // Tự động lưu nháp bài thi vào localStorage (chống mất bài trên iPhone PWA)
  useEffect(() => {
    if (!activeExam || examResult) {
      try {
        localStorage.removeItem(EXAM_DRAFT_KEY);
      } catch {
        // ignore
      }
      return;
    }
    try {
      localStorage.setItem(
        EXAM_DRAFT_KEY,
        JSON.stringify({
          activeExam,
          endTimeMs,
          mcAnswers,
          essayAnswers,
        })
      );
    } catch {
      // ignore quota
    }
  }, [activeExam, endTimeMs, mcAnswers, essayAnswers, examResult]);

  // Map lessonId -> subjectId để gán đúng môn học cho câu sai từ đề trộn
  const lessonSubjectMap = useMemo(() => {
    const m = {};
    lessons.forEach((l) => (m[l.id] = l.subject_id));
    return m;
  }, [lessons]);

  const handleSubmitExam = async () => {
    const snap = latestStateRef.current;
    if (!snap.activeExam || snap.grading) return;
    setGrading(true);
    setError('');
    try {
      const qs = snap.activeExam.questions || [];
      let totalPossible = 0;
      let earnedPoints = 0;
      const mcFeedback = {};
      const essayFeedback = {};
      const mistakes = [];

      const mcQs = qs.filter((q) => q.q_type === 'mc');
      const essayQs = qs.filter((q) => q.q_type === 'essay');

      mcQs.forEach((q) => {
        const pts = Number(q.points || 10);
        totalPossible += pts;
        const chosen = snap.mcAnswers[q.id];
        const isCorrect = chosen !== undefined && Number(chosen) === Number(q.correct_index);
        if (isCorrect) {
          earnedPoints += pts;
        } else {
          mistakes.push({
            question: { ...q, subject_id: q.subject_id || lessonSubjectMap[q.lesson_id] || null },
            userAnswer: chosen !== undefined ? q.options?.[chosen]?.de || `Option ${chosen + 1}` : '(Bỏ trống)',
            feedbackVn: q.explanation_vn || 'Sai câu trắc nghiệm trong đề thi thử.',
          });
        }
        mcFeedback[q.id] = { isCorrect, chosen, pts };
      });

      if (essayQs.length > 0) {
        // Cộng đủ tổng điểm mẫu số của MỌI câu tự luận ngay từ đầu (không mất câu nếu AI trả sót!)
        essayQs.forEach((q) => {
          totalPossible += Number(q.points || 10);
        });

        // Pre-OCR song song các ảnh giấy nháp nếu >= 2 ảnh (tránh vượt trần 4.5MB Vercel 413!)
        const photoQs = essayQs.filter((q) => snap.essayImages[q.id]?.base64);
        const preOcrMap = {};
        if (photoQs.length >= 2) {
          setGradingStep(`Đang đọc OCR song song ${photoQs.length} ảnh giấy nháp...`);
          await Promise.all(
            photoQs.map(async (q, i) => {
              try {
                const ocrRes = await callGeminiApi('ocr_pdf_page', {
                  pageNum: i + 1,
                  image: {
                    base64: snap.essayImages[q.id].base64,
                    mimeType: snap.essayImages[q.id].mimeType || 'image/jpeg',
                  },
                  existingText: '',
                });
                if (ocrRes?.text) preOcrMap[String(q.id)] = ocrRes.text;
              } catch {
                // ignore
              }
            })
          );
        }

        const essaysPayload = essayQs.map((q) => {
          const preOcr = preOcrMap[String(q.id)] || '';
          return {
            question_id: String(q.id),
            question_de: q.question_de || '',
            model_answer_de: q.model_answer_de || '',
            user_answer: (snap.essayAnswers[q.id] || '').trim(),
            pre_ocr_text: preOcr || undefined,
            image_base64: preOcr ? '' : snap.essayImages[q.id]?.base64 || '',
            image_mime_type: snap.essayImages[q.id]?.mimeType || 'image/jpeg',
          };
        });

        setGradingStep('AI đang chấm điểm từng câu tự luận chuẩn Teilpunkte IHK...');
        try {
          const graded = await callGeminiApi('grade_quiz', { essays: essaysPayload });
          const resultsById = new Map();
          (graded?.results || []).forEach((item) => {
            if (item?.question_id !== undefined) {
              resultsById.set(String(item.question_id), item);
            }
          });

          essayQs.forEach((qObj) => {
            const pts = Number(qObj.points || 10);
            const item = resultsById.get(String(qObj.id));
            if (item) {
              const sc = Math.max(0, Math.min(100, Math.round(Number(item.score || 0))));
              earnedPoints += (sc / 100) * pts;
              essayFeedback[qObj.id] = { ...item, score: sc };
              if (sc < 70) {
                mistakes.push({
                  question: { ...qObj, subject_id: qObj.subject_id || lessonSubjectMap[qObj.lesson_id] || null },
                  userAnswer: snap.essayAnswers[qObj.id] || (snap.essayImages[qObj.id] ? '[Ảnh giấy nháp]' : '(Bỏ trống)'),
                  feedbackVn: item.feedback_vn || 'Cần ôn lại bài tự luận trong đề thi thử.',
                });
              }
            } else {
              const hasAns = Boolean((snap.essayAnswers[qObj.id] || '').trim() || snap.essayImages[qObj.id]);
              essayFeedback[qObj.id] = {
                question_id: qObj.id,
                score: 0,
                feedback_de: hasAns ? 'Bitte mit der Musterlösung vergleichen.' : 'Keine Antwort abgegeben.',
                feedback_vn: hasAns
                  ? 'AI chưa trả kết quả riêng cho câu này — hãy đối chiếu trực tiếp với bài mẫu IHK bên dưới.'
                  : 'Bạn đã bỏ trống câu này.',
                musterloesung_de: qObj.model_answer_de,
                musterloesung_vn: qObj.model_answer_vn,
              };
              mistakes.push({
                question: { ...qObj, subject_id: qObj.subject_id || lessonSubjectMap[qObj.lesson_id] || null },
                userAnswer: snap.essayAnswers[qObj.id] || '(Bỏ trống)',
                feedbackVn: 'Câu tự luận trong đề thi thử cần đối chiếu lại bài mẫu.',
              });
            }
          });
        } catch (aiErr) {
          setError(`Không chấm tự động phần tự luận bằng AI được (${aiErr.message}). Đã hiện Musterlösung để tự chấm.`);
          essayQs.forEach((q) => {
            const pts = Number(q.points || 10);
            const hasAns = Boolean((snap.essayAnswers[q.id] || '').trim() || snap.essayImages[q.id]);
            const sc = hasAns ? 50 : 0;
            earnedPoints += (sc / 100) * pts;
            essayFeedback[q.id] = {
              question_id: q.id,
              score: sc,
              feedback_de: 'Bitte selbst mit der Musterlösung vergleichen.',
              feedback_vn: 'Đối chiếu bài làm của bạn với bài mẫu IHK bên dưới.',
              musterloesung_de: q.model_answer_de,
              musterloesung_vn: q.model_answer_vn,
            };
          });
        }
      }

      const percent = totalPossible > 0 ? Math.round((earnedPoints / totalPossible) * 100) : 0;
      const roundedEarned = Math.round(earnedPoints * 10) / 10;
      const resultObj = {
        percent,
        earned: roundedEarned,
        totalPossible,
        grade: calcIhkGrade(percent),
        mcFeedback,
        essayFeedback,
      };
      setExamResult(resultObj);

      try {
        localStorage.removeItem(EXAM_DRAFT_KEY);
      } catch {
        // ignore
      }

      if (onSaveExamAttempt) {
        const isRealUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(snap.activeExam.id));
        await onSaveExamAttempt({
          exam_id: isRealUuid ? snap.activeExam.id : null,
          exam_title: snap.activeExam.title_de || 'Prüfungssimulation',
          score_percent: percent,
          earned_points: roundedEarned,
          total_points: totalPossible,
          details: {
            totalQuestions: qs.length,
            mistakesCount: mistakes.length,
            grade: resultObj.grade.note,
          },
        });
      }

      if (mistakes.length > 0) {
        onLogMistakes?.(mistakes, 'exam');
      }
    } finally {
      setGrading(false);
      setGradingStep('');
    }
  };

  // Đồng hồ đếm ngược chuẩn theo mốc endTimeMs (không bị trôi khi iPhone tắt màn hình & luôn gọi đúng state mới nhất!)
  useEffect(() => {
    if (!activeExam || examResult || !endTimeMs) return undefined;
    const interval = setInterval(() => {
      const rem = Math.max(0, Math.ceil((endTimeMs - Date.now()) / 1000));
      setSecondsLeft(rem);
      if (rem <= 0) {
        clearInterval(interval);
        if (!autoSubmittedRef.current) {
          autoSubmittedRef.current = true;
          handleSubmitExam();
        }
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [activeExam, examResult, endTimeMs]);

  const startExam = (examObj, qList) => {
    autoSubmittedRef.current = false;
    const durSec = (Number(examObj.duration_minutes) || 60) * 60;
    const targetEnd = Date.now() + durSec * 1000;
    setActiveExam({ ...examObj, questions: qList });
    setEndTimeMs(targetEnd);
    setSecondsLeft(durSec);
    setMcAnswers({});
    setEssayAnswers({});
    setEssayImages({});
    setExamResult(null);
    setError('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const startCustomMidtermExam = () => {
    const allowedLessonIds =
      customSubjectIds.length === 0
        ? null
        : new Set(lessons.filter((l) => customSubjectIds.includes(l.subject_id)).map((l) => l.id));

    const pool = allQuizQuestions.filter((q) => {
      if (allowedLessonIds && !allowedLessonIds.has(q.lesson_id)) return false;
      if (customQType === 'mc' && q.q_type !== 'mc') return false;
      if (customQType === 'essay' && q.q_type !== 'essay') return false;
      return true;
    });

    if (!pool.length) {
      setError('Không có câu hỏi nào khớp với môn học / dạng câu bạn đã chọn.');
      return;
    }

    const picked = shuffleArrayFisherYates(pool).slice(0, customCount);
    const prepared = picked.map((q, idx) => ({
      ...q,
      subject_id: lessonSubjectMap[q.lesson_id] || null,
      section_label: `Aufgabe ${idx + 1} · Đề luyện giữa kỳ`,
      points: q.q_type === 'essay' ? 15 : 10,
    }));

    const subLabel =
      customSubjectIds.length === 0
        ? 'Tất cả môn'
        : subjects
            .filter((s) => customSubjectIds.includes(s.id))
            .map((s) => s.title_de.split('·')[0].trim())
            .join(', ');

    setShowCustomBuilder(false);
    startExam(
      {
        id: `custom-${Date.now()}`,
        title_de: `Zwischenprüfung-Training (${subLabel} · ${prepared.length} Aufgaben)`,
        duration_minutes: customMinutes,
      },
      prepared
    );
  };

  const handlePaperPhoto = async (qId, file) => {
    if (!file) return;
    try {
      const compressed = await compressImageToBase64(file, 1200, 0.74);
      setEssayImages((prev) => ({ ...prev, [qId]: compressed }));
    } catch (err) {
      setError(err.message);
    }
  };

  const handleCreateExamSubmit = async (e) => {
    e.preventDefault();
    if (!newExam.title_de.trim()) return;
    await onCreateExam?.(newExam);
    setNewExam({
      title_de: '',
      title_vn: '',
      year_label: 'IHK Zwischenprüfung',
      duration_minutes: 90,
      description_vn: '',
    });
    setShowCreateForm(false);
  };

  const handleBatchFiles = async (fileList) => {
    if (!fileList?.length) return;
    const slots = Math.max(0, 6 - batchImages.length);
    const chosen = Array.from(fileList).slice(0, slots);
    const out = [];
    for (const f of chosen) {
      const c = await compressImageToBase64(f, 1300, 0.76);
      out.push({ ...c, name: f.name });
    }
    setBatchImages((prev) => [...prev, ...out]);
  };

  // Nạp Altklausur bằng PDF (tối đa 30 trang, OCR song song 3x + chia lô tránh 413/504) HOẶC ảnh rời HOẶC văn bản + đáp án mẫu!
  const handleImportBatchSubmit = async () => {
    const exam = mockExams.find((e) => e.id === importingExamId);
    if (!exam) return;
    if (!batchText.trim() && batchImages.length === 0 && !batchPdfFile) {
      setError('Vui lòng chọn file PDF đề thi, tải ảnh trang đề thi hoặc dán chữ.');
      return;
    }

    setBatchLoading(true);
    setError('');
    try {
      let existingCount = mockExamQuestions.filter((q) => q.exam_id === exam.id).length;
      const allExtractedPages = [];

      // A. Nếu nạp file PDF đề thi (tối đa 30 trang)
      if (batchPdfFile) {
        setBatchStatus(`Đang mở file PDF "${batchPdfFile.name}"...`);
        const pdfjsLib = await loadPdfJs();
        const arrayBuffer = await batchPdfFile.arrayBuffer();
        const pdfDoc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
        const pageCount = Math.min(pdfDoc.numPages, 30);

        const pageJobs = [];
        for (let p = 1; p <= pageCount; p++) {
          const page = await pdfDoc.getPage(p);
          const tc = await page.getTextContent();
          const txt = (tc.items || [])
            .map((it) => it.str || '')
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim();
          pageJobs.push({ pageNum: p, text: txt });
        }

        // OCR song song 3 trang/lượt cho các trang ảnh hoặc thiếu chữ
        const OCR_BATCH = 3;
        for (let start = 0; start < pageJobs.length; start += OCR_BATCH) {
          const slice = pageJobs.slice(start, start + OCR_BATCH);
          setBatchStatus(
            `Đang đọc OCR đề thi trang ${start + 1}–${Math.min(pageJobs.length, start + OCR_BATCH)}/${pageJobs.length}...`
          );
          await Promise.all(
            slice.map(async (pg) => {
              if (pg.text.length >= 650) return;
              try {
                const rendered = await renderPdfPageToJpeg(pdfDoc, pg.pageNum, 1350, 0.76);
                const ocrRes = await callGeminiApi('ocr_pdf_page', {
                  pageNum: pg.pageNum,
                  image: { base64: rendered.base64, mimeType: rendered.mimeType },
                  existingText: pg.text,
                });
                if (ocrRes?.text && ocrRes.text.length >= pg.text.length * 0.7) {
                  pg.text = ocrRes.text;
                }
              } catch {
                // keep extracted text
              }
            })
          );
        }

        pageJobs.forEach((pg) => {
          if (pg.text && pg.text.length >= 15) {
            allExtractedPages.push(`=== Trang ${pg.pageNum} ===\n${pg.text}`);
          }
        });
      }

      // B. Nếu tải ảnh rời -> OCR song song 3 ảnh/lượt trước để không dính 413 Vercel!
      if (batchImages.length > 0) {
        for (let start = 0; start < batchImages.length; start += 3) {
          const slice = batchImages.slice(start, start + 3);
          setBatchStatus(`Đang đọc OCR ảnh đề thi ${start + 1}–${Math.min(batchImages.length, start + 3)}/${batchImages.length}...`);
          await Promise.all(
            slice.map(async (im, idx) => {
              const pNum = start + idx + 1;
              try {
                const ocrRes = await callGeminiApi('ocr_pdf_page', {
                  pageNum: pNum,
                  image: { base64: im.base64, mimeType: im.mimeType },
                  existingText: '',
                });
                if (ocrRes?.text) {
                  allExtractedPages.push(`=== Ảnh trang ${pNum} ===\n${ocrRes.text}`);
                }
              } catch {
                // ignore
              }
            })
          );
        }
      }

      if (batchText.trim()) {
        allExtractedPages.unshift(batchText.trim());
      }

      if (allExtractedPages.length === 0) {
        throw new Error('Không đọc được nội dung chữ nào từ file/ảnh đề thi.');
      }

      // C. Chia từng lô 4 trang gửi lên `import_exam_batch` để trích xuất đầy đủ 100% câu hỏi mà không bị cắt JSON hay 504!
      const CHUNK_PAGES = 4;
      const totalChunks = Math.ceil(allExtractedPages.length / CHUNK_PAGES);
      let totalAdded = 0;

      for (let c = 0; c < totalChunks; c++) {
        const chunkText = allExtractedPages.slice(c * CHUNK_PAGES, (c + 1) * CHUNK_PAGES).join('\n\n');
        setBatchStatus(`AI đang số hóa câu hỏi & bài mẫu đợt ${c + 1}/${totalChunks}...`);
        const data = await callGeminiApi('import_exam_batch', {
          rawText: chunkText,
          solutionText: solutionText.trim(),
          images: [],
          examTitle: exam.title_de,
          startNumber: existingCount + 1,
        });
        const qs = data?.questions || [];
        if (qs.length > 0) {
          await onAppendExamQuestions?.(exam.id, qs, existingCount);
          existingCount += qs.length;
          totalAdded += qs.length;
        }
      }

      if (totalAdded === 0) {
        throw new Error('AI không đọc được câu hỏi nào từ tài liệu này.');
      }

      setBatchText('');
      setSolutionText('');
      setBatchImages([]);
      setBatchPdfFile(null);
      setImportingExamId(null);
    } catch (err) {
      setError(err.message || 'Lỗi khi nạp trang đề thi cũ.');
    } finally {
      setBatchLoading(false);
      setBatchStatus('');
    }
  };

  // ==================== ACTIVE TIMED EXAM ROOM ====================
  if (activeExam) {
    const isDangerTime = secondsLeft > 0 && secondsLeft <= 300;
    return (
      <div className="space-y-5">
        {/* Sticky Exam Timer Bar */}
        <div className="sticky top-16 z-20 bg-white/95 dark:bg-slate-900/95 backdrop-blur rounded-2xl border-2 border-indigo-200 dark:border-indigo-800 p-4 shadow-md flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => {
                if (!examResult && !window.confirm('Thoát phòng thi sẽ hủy bài đang làm dở. Bạn chắc chứ?')) return;
                try {
                  localStorage.removeItem(EXAM_DRAFT_KEY);
                } catch {}
                setActiveExam(null);
              }}
              className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white truncate">
                {activeExam.title_de}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {activeExam.questions.length} câu hỏi · Tự động lưu nháp & thu bài đúng đáp án khi hết giờ
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {!examResult && (
              <div
                className={`flex items-center gap-2 px-4 py-2 rounded-xl font-mono text-base font-black border ${
                  isDangerTime
                    ? 'bg-rose-600 text-white border-rose-700 animate-pulse'
                    : 'bg-slate-900 dark:bg-indigo-950 text-white border-slate-800 dark:border-indigo-700'
                }`}
              >
                <Timer className="w-4 h-4" />
                {formatClock(secondsLeft)}
              </div>
            )}
            {!examResult && (
              <button
                onClick={handleSubmitExam}
                disabled={grading}
                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl flex items-center gap-1.5 disabled:opacity-60"
              >
                {grading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                {grading ? gradingStep || 'Đang chấm...' : 'Nộp bài'}
              </button>
            )}
          </div>
        </div>

        {/* Result Banner */}
        {examResult && (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border-2 border-emerald-400 dark:border-emerald-700 p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-sm">
            <div className="flex items-center gap-4">
              <div className="w-20 h-20 rounded-2xl bg-indigo-600 text-white flex flex-col items-center justify-center shrink-0">
                <span className="text-2xl font-black">{examResult.percent}%</span>
                <span className="text-[10px] text-indigo-200 font-bold">
                  {examResult.earned}/{examResult.totalPossible} Đ
                </span>
              </div>
              <div className="space-y-1">
                <h3 className="text-lg font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                  <Award className="w-5 h-5 text-indigo-600" /> Kết quả thi thử IHK (Đã lưu lịch sử)
                </h3>
                <span className={`inline-block px-3 py-1 rounded-full text-xs font-bold border ${examResult.grade.color}`}>
                  IHK-Note: {examResult.grade.note}
                </span>
              </div>
            </div>
            <button
              onClick={() => setActiveExam(null)}
              className="px-4 py-2.5 bg-slate-900 dark:bg-indigo-600 text-white text-xs font-bold rounded-xl"
            >
              Về danh sách đề thi
            </button>
          </div>
        )}

        {error && (
          <div className="bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 text-xs rounded-xl p-3.5">
            {error}
          </div>
        )}

        {/* Questions */}
        <div className="space-y-4">
          {activeExam.questions.map((q, idx) => {
            const isMc = q.q_type === 'mc';
            const mcState = examResult?.mcFeedback?.[q.id];
            const essayState = examResult?.essayFeedback?.[q.id];
            const paperImg = essayImages[q.id];

            return (
              <div
                key={q.id}
                className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-2 flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-900 dark:bg-indigo-600 text-white">
                        {q.section_label || `Aufgabe ${idx + 1}`}
                      </span>
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300">
                        {q.points || 10} Punkte
                      </span>
                    </div>
                    <div className="text-base font-bold text-slate-900 dark:text-white">
                      <RichContent text={q.question_de} isGerman dictMode={dictMode} onWordClick={onWordClick} />
                    </div>
                    {showVn && q.question_vn && (
                      <div className="text-sm text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/70 border-l-4 border-indigo-400 px-3.5 py-2 rounded-r-lg">
                        <RichContent text={q.question_vn} mixedGerman dictMode={dictMode} onWordClick={onWordClick} />
                      </div>
                    )}
                    {q.diagram_json && <DiagramRenderer diagram={q.diagram_json} />}
                  </div>
                  <button
                    type="button"
                    onClick={() => speakGerman(q.question_de, ttsRate)}
                    className="p-2 text-slate-400 hover:text-indigo-600 shrink-0"
                  >
                    <Volume2 className="w-4 h-4" />
                  </button>
                </div>

                {isMc ? (
                  <div className="space-y-2">
                    {(q.options || []).map((opt, oIdx) => {
                      const selected = mcAnswers[q.id] === oIdx;
                      let cls = 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900';
                      if (examResult) {
                        if (oIdx === Number(q.correct_index)) cls = 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/40';
                        else if (selected) cls = 'border-rose-400 bg-rose-50/70 dark:bg-rose-950/40';
                      } else if (selected) {
                        cls = 'border-indigo-600 bg-indigo-50/60 dark:bg-indigo-950/50 ring-1 ring-indigo-600';
                      }
                      return (
                        <button
                          key={oIdx}
                          type="button"
                          disabled={Boolean(examResult)}
                          onClick={() => setMcAnswers((prev) => ({ ...prev, [q.id]: oIdx }))}
                          className={`w-full text-left p-3.5 rounded-xl border transition flex items-start gap-3 ${cls}`}
                        >
                          <span className={`w-6 h-6 rounded-full text-xs font-bold flex items-center justify-center shrink-0 ${selected ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800'}`}>
                            {String.fromCharCode(65 + oIdx)}
                          </span>
                          <div>
                            <p className="text-sm font-semibold text-slate-900 dark:text-white">{opt.de}</p>
                            {showVn && opt.vn && <p className="text-xs text-slate-500 dark:text-slate-400">{opt.vn}</p>}
                          </div>
                        </button>
                      );
                    })}
                    {mcState && (
                      <div className={`rounded-xl p-3.5 text-xs border ${mcState.isCorrect ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800' : 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800'}`}>
                        <p className="font-bold flex items-center gap-1.5">
                          {mcState.isCorrect ? <CheckCircle2 className="w-4 h-4 text-emerald-600" /> : <AlertCircle className="w-4 h-4 text-rose-600" />}
                          {mcState.isCorrect ? 'Đúng!' : `Sai — Đáp án đúng là ${String.fromCharCode(65 + Number(q.correct_index || 0))}`}
                        </p>
                        {q.explanation_vn && (
                          <div className="mt-1">
                            <RichContent text={q.explanation_vn} mixedGerman dictMode={dictMode} onWordClick={onWordClick} />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-3">
                    <textarea
                      rows={5}
                      disabled={Boolean(examResult)}
                      value={essayAnswers[q.id] || ''}
                      onChange={(e) => setEssayAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
                      placeholder="Nhập bài làm hoặc chụp/tải ảnh tờ giấy giải toán, vẽ biểu đồ bên dưới..."
                      className="w-full p-3.5 text-sm bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 rounded-xl"
                    />
                    {!examResult && (
                      <div className="flex items-center gap-3">
                        <label className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 cursor-pointer">
                          <Camera className="w-4 h-4" />
                          {paperImg ? 'Đổi ảnh giấy nháp' : 'Chụp / Chọn ảnh giấy nháp'}
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={(e) => {
                              handlePaperPhoto(q.id, e.target.files?.[0]);
                              e.target.value = '';
                            }}
                          />
                        </label>
                        {paperImg && (
                          <button
                            type="button"
                            onClick={() =>
                              setEssayImages((prev) => {
                                const next = { ...prev };
                                delete next[q.id];
                                return next;
                              })
                            }
                            className="text-xs font-semibold text-rose-600 hover:underline"
                          >
                            Gỡ ảnh
                          </button>
                        )}
                      </div>
                    )}
                    {paperImg && (
                      <img
                        src={paperImg.previewUrl}
                        alt="Bài làm giấy nháp"
                        className="max-h-56 rounded-xl border border-slate-200 dark:border-slate-700"
                      />
                    )}
                    {essayState && (
                      <div className="space-y-2.5">
                        <div className="rounded-xl p-4 bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 text-xs space-y-2">
                          <div className="flex justify-between font-bold text-slate-900 dark:text-white">
                            <span>Chấm điểm AI chuẩn Teilpunkte:</span>
                            <span className="px-2 py-0.5 rounded-full bg-indigo-600 text-white">{essayState.score}%</span>
                          </div>
                          {essayState.feedback_de && (
                            <RichContent text={essayState.feedback_de} isGerman dictMode={dictMode} onWordClick={onWordClick} />
                          )}
                          {showVn && essayState.feedback_vn && (
                            <div className="pt-1.5 border-t border-indigo-200/70 dark:border-indigo-800/70">
                              <RichContent text={essayState.feedback_vn} mixedGerman dictMode={dictMode} onWordClick={onWordClick} />
                            </div>
                          )}
                        </div>
                        <div className="rounded-xl p-4 bg-slate-900 text-white text-xs space-y-2">
                          <p className="font-bold text-indigo-300 uppercase">IHK-Musterlösung:</p>
                          <RichContent text={essayState.musterloesung_de || q.model_answer_de} isGerman dictMode={dictMode} onWordClick={onWordClick} />
                          {showVn && (essayState.musterloesung_vn || q.model_answer_vn) && (
                            <div className="text-indigo-200 pt-1.5 border-t border-slate-700">
                              <RichContent text={essayState.musterloesung_vn || q.model_answer_vn} mixedGerman dictMode={dictMode} onWordClick={onWordClick} />
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // ==================== EXAM LIBRARY LIST ====================
  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 text-white rounded-3xl p-6 sm:p-7 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-lg">
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/10 text-indigo-200 text-xs font-bold">
            <FileCheck2 className="w-3.5 h-3.5" /> Phòng thi thử & Kho Altklausuren IHK
          </div>
          <h1 className="text-xl sm:text-2xl font-extrabold">Luyện đề thi giữa kỳ & Altklausuren — Đếm giờ thật</h1>
          <p className="text-xs sm:text-sm text-slate-300">
            Hỗ trợ nạp thẳng file PDF Altklausur (tối đa 30 trang + đáp án mẫu), tự tạo đề theo môn thi giữa kỳ 10/02 và lưu toàn bộ lịch sử điểm.
          </p>
        </div>

        <div className="flex flex-wrap gap-2 shrink-0">
          <button
            onClick={() => setShowCustomBuilder((v) => !v)}
            className="px-4 py-3 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-2xl flex items-center justify-center gap-2 transition shadow"
          >
            <SlidersHorizontal className="w-4 h-4" /> Tạo đề luyện theo môn
          </button>
          {isAdmin && (
            <button
              onClick={() => setShowCreateForm((s) => !s)}
              className="px-4 py-3 bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-bold rounded-2xl flex items-center justify-center gap-2 shadow-lg transition"
            >
              <Plus className="w-4 h-4" /> Tạo bộ đề cũ mới
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300 text-xs rounded-xl p-3.5">
          {error}
        </div>
      )}

      {/* Custom Midterm Exam Builder */}
      {showCustomBuilder && (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border-2 border-emerald-400 dark:border-emerald-700 p-5 space-y-4 shadow-md">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                <Shuffle className="w-4 h-4 text-emerald-600" />
                Tạo đề thi thử giữa kỳ tùy chỉnh (rút từ kho {allQuizQuestions.length} câu hỏi)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Chọn đúng các môn sẽ thi vào ngày 10/02 (bỏ trống = trộn tất cả các môn).
              </p>
            </div>
            <button onClick={() => setShowCustomBuilder(false)} className="text-xs font-bold text-slate-400 hover:text-slate-700">
              Đóng
            </button>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-bold text-slate-700 dark:text-slate-300">1. Chọn môn muốn luyện:</p>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setCustomSubjectIds([])}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition ${
                  customSubjectIds.length === 0
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                }`}
              >
                Tất cả môn
              </button>
              {subjects.map((sub) => {
                const active = customSubjectIds.includes(sub.id);
                return (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() =>
                      setCustomSubjectIds((prev) =>
                        prev.includes(sub.id) ? prev.filter((id) => id !== sub.id) : [...prev, sub.id]
                      )
                    }
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition ${
                      active
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {sub.title_de.split('·')[0].trim()}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">2. Dạng câu hỏi</label>
              <select
                value={customQType}
                onChange={(e) => setCustomQType(e.target.value)}
                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl font-bold"
              >
                <option value="mixed">Tổng hợp (Trắc nghiệm + Tự luận)</option>
                <option value="essay">Chỉ Tự luận / Tính toán (giống thi IHK)</option>
                <option value="mc">Chỉ Trắc nghiệm nhanh</option>
              </select>
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">3. Số câu hỏi</label>
              <select
                value={customCount}
                onChange={(e) => setCustomCount(Number(e.target.value))}
                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl font-bold"
              >
                {[5, 8, 10, 15, 20].map((n) => (
                  <option key={n} value={n}>
                    {n} câu
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">4. Thời gian làm bài</label>
              <select
                value={customMinutes}
                onChange={(e) => setCustomMinutes(Number(e.target.value))}
                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl font-bold"
              >
                {[20, 30, 45, 60, 90].map((m) => (
                  <option key={m} value={m}>
                    {m} phút
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={startCustomMidtermExam}
              className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold rounded-xl inline-flex items-center gap-2 shadow"
            >
              <Play className="w-4 h-4" /> Vào phòng thi ngay
            </button>
          </div>
        </div>
      )}

      {/* Admin Create Exam Form */}
      {showCreateForm && (
        <form
          onSubmit={handleCreateExamSubmit}
          className="bg-white dark:bg-slate-900 rounded-2xl border border-indigo-200 dark:border-indigo-800 p-5 space-y-4 shadow-sm"
        >
          <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">Tạo vỏ bộ đề thi cũ (Altklausur)</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Tên bộ đề tiếng Đức *</label>
              <input
                required
                value={newExam.title_de}
                onChange={(e) => setNewExam({ ...newExam, title_de: e.target.value })}
                placeholder="VD: IHK Zwischenprüfung Frühjahr 2025 – Veranstaltungswirtschaft"
                className="w-full px-3.5 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Tên tiếng Việt</label>
              <input
                value={newExam.title_vn}
                onChange={(e) => setNewExam({ ...newExam, title_vn: e.target.value })}
                placeholder="VD: Đề thi giữa kỳ Xuân 2025"
                className="w-full px-3.5 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Kỳ thi / Năm</label>
              <input
                value={newExam.year_label}
                onChange={(e) => setNewExam({ ...newExam, year_label: e.target.value })}
                placeholder="VD: Zwischenprüfung 2025"
                className="w-full px-3.5 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Thời gian làm bài (phút)</label>
              <input
                type="number"
                min={5}
                max={240}
                value={newExam.duration_minutes}
                onChange={(e) => setNewExam({ ...newExam, duration_minutes: Number(e.target.value) })}
                className="w-full px-3.5 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl"
              />
            </div>
            <div className="sm:col-span-2">
              <input
                value={newExam.description_vn}
                onChange={(e) => setNewExam({ ...newExam, description_vn: e.target.value })}
                placeholder="Ghi chú ngắn về bộ đề này..."
                className="w-full px-3.5 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowCreateForm(false)} className="px-4 py-2 text-xs text-slate-500">
              Hủy
            </button>
            <button type="submit" className="px-5 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl">
              Tạo bộ đề
            </button>
          </div>
        </form>
      )}

      {/* Batch Upload Modal / Drawer for an Exam (Supports PDF up to 30p + Images + Solution Hints!) */}
      {importingExamId && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border-2 border-indigo-400 dark:border-indigo-700 p-5 space-y-4 shadow-lg">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-indigo-600" />
                Nạp đề thi vào: {mockExams.find((e) => e.id === importingExamId)?.title_de}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Chọn file PDF đề thi (tối đa 30 trang — tự OCR song song & chia lô không lỗi 413), hoặc tải tối đa 6 ảnh chụp, hoặc dán chữ!
              </p>
            </div>
            <button
              disabled={batchLoading}
              onClick={() => setImportingExamId(null)}
              className="text-xs font-semibold text-slate-500 hover:text-slate-800"
            >
              Đóng
            </button>
          </div>

          <input
            ref={batchPdfRef}
            type="file"
            accept="application/pdf,.pdf"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) setBatchPdfFile(f);
              e.target.value = '';
            }}
          />
          <input
            ref={batchFileRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              handleBatchFiles(e.target.files);
              e.target.value = '';
            }}
          />

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={batchLoading}
              onClick={() => batchPdfRef.current?.click()}
              className="px-4 py-2.5 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700 rounded-xl text-xs font-extrabold flex items-center gap-2"
            >
              <FileText className="w-4 h-4" />
              {batchPdfFile ? `PDF: ${batchPdfFile.name}` : 'Chọn file PDF đề thi (tối đa 30 trang)'}
            </button>
            {batchPdfFile && !batchLoading && (
              <button type="button" onClick={() => setBatchPdfFile(null)} className="text-xs text-rose-500 font-bold">
                Gỡ PDF
              </button>
            )}

            <button
              type="button"
              disabled={batchLoading}
              onClick={() => batchFileRef.current?.click()}
              className="px-4 py-2.5 bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 rounded-xl text-xs font-bold flex items-center gap-2"
            >
              <Upload className="w-4 h-4" /> Chọn ảnh trang đề ({batchImages.length}/6)
            </button>
          </div>

          {batchImages.length > 0 && (
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
              {batchImages.map((img, i) => (
                <div key={i} className="relative rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700">
                  <img src={img.previewUrl} alt="" className="w-full h-20 object-cover" />
                  <button
                    type="button"
                    onClick={() => setBatchImages((prev) => prev.filter((_, idx) => idx !== i))}
                    className="absolute top-1 right-1 p-1 bg-rose-600 text-white rounded-md"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <textarea
            rows={3}
            value={batchText}
            onChange={(e) => setBatchText(e.target.value)}
            placeholder="(Hoặc dán văn bản đề thi vào đây...)"
            className="w-full p-3 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl"
          />

          <textarea
            rows={2}
            value={solutionText}
            onChange={(e) => setSolutionText(e.target.value)}
            placeholder="(Tùy chọn) Dán khung đáp án gốc Lösungshinweise của IHK vào đây để AI khớp đáp án chuẩn 100%..."
            className="w-full p-3 text-xs bg-emerald-50/40 dark:bg-slate-800 border border-emerald-200 dark:border-slate-700 rounded-xl"
          />

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">{batchStatus}</span>
            <button
              type="button"
              onClick={handleImportBatchSubmit}
              disabled={batchLoading}
              className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl flex items-center gap-2 disabled:opacity-60 ml-auto"
            >
              {batchLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
              {batchLoading ? 'Đang xử lý...' : 'Quét & Nối vào bộ đề'}
            </button>
          </div>
        </div>
      )}

      {/* Exam Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {mockExams.map((exam) => {
          const qs = mockExamQuestions
            .filter((q) => q.exam_id === exam.id)
            .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
          const totalPoints = qs.reduce((acc, q) => acc + Number(q.points || 10), 0);
          const bestAttempt = mockExamAttempts
            .filter((a) => a.exam_id === exam.id)
            .sort((a, b) => Number(b.score_percent || 0) - Number(a.score_percent || 0))[0];

          return (
            <div
              key={exam.id}
              className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 flex flex-col justify-between gap-4 shadow-sm"
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300">
                    {exam.year_label || 'Altklausur'}
                  </span>
                  <div className="flex items-center gap-2">
                    {bestAttempt && (
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300">
                        Cao nhất: {bestAttempt.score_percent}%
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1 text-xs font-bold text-slate-600 dark:text-slate-300">
                      <Timer className="w-3.5 h-3.5 text-amber-500" /> {exam.duration_minutes}p · {qs.length} câu ({totalPoints}đ)
                    </span>
                  </div>
                </div>
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white leading-snug">{exam.title_de}</h3>
                {exam.title_vn && <p className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">{exam.title_vn}</p>}
                {exam.description_vn && <p className="text-xs text-slate-500 dark:text-slate-400">{exam.description_vn}</p>}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <div className="flex items-center gap-1.5">
                  {isAdmin && (
                    <>
                      <button
                        onClick={() => {
                          setImportingExamId(exam.id);
                          setBatchText('');
                          setSolutionText('');
                          setBatchImages([]);
                          setBatchPdfFile(null);
                        }}
                        className="px-3 py-2 text-xs font-bold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 rounded-xl flex items-center gap-1"
                      >
                        <Plus className="w-3.5 h-3.5" /> Nạp PDF / ảnh đề
                      </button>
                      <button
                        onClick={() => onDeleteExam?.(exam.id, exam.title_de)}
                        className="p-2 text-slate-400 hover:text-rose-600 rounded-xl"
                        title="Xóa đề thi"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </>
                  )}
                </div>

                <button
                  disabled={qs.length === 0}
                  onClick={() => startExam(exam, qs)}
                  className="px-4 py-2 bg-slate-900 dark:bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl flex items-center gap-1.5 transition disabled:opacity-40"
                >
                  <Play className="w-3.5 h-3.5" /> Bắt đầu thi
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Saved Mock Exam History */}
      {mockExamAttempts.length > 0 && (
        <section className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 space-y-3 shadow-sm">
          <h2 className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
            <History className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            Lịch sử các lần thi thử gần đây ({mockExamAttempts.length})
          </h2>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {mockExamAttempts.slice(0, 10).map((att) => {
              const g = calcIhkGrade(Number(att.score_percent || 0));
              return (
                <div key={att.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <p className="font-bold text-slate-900 dark:text-white truncate">{att.exam_title || 'Đề thi thử IHK'}</p>
                    <p className="text-[11px] text-slate-400">
                      {att.created_at ? new Date(att.created_at).toLocaleString('vi-VN') : ''} · {att.earned_points}/{att.total_points} Punkte
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${g.color}`}>
                      {att.score_percent}% · {g.note.split(' ')[0]}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
