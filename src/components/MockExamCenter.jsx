import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  FileCheck2,
  Timer,
  Plus,
  Sparkles,
  Upload,
  Trash2,
  Play,
  Pause,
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
  Eye,
  EyeOff,
  Flag,
  Building2,
  ScrollText,
  Grid,
  ChevronLeft,
  ChevronRight,
  Search,
  ZoomIn,
  X,
  BookOpen,
  Layers,
  Check,
  RotateCcw,
} from 'lucide-react';
import { callGeminiApi, compressImageToBase64 } from '../lib/api';
import { speakGerman } from '../lib/tts';
import { calcIhkGrade, shuffleArrayFisherYates } from '../lib/seedData';
import {
  IHK_EXAM_CATEGORIES,
  IHK_TOPICS,
  INTERACTIVE_TYPE_META,
  serializeExamMeta,
  parseExamMeta,
  getQuestionIhkMeta,
  getQuestionVisualDiagram,
  getQuestionInteractiveType,
  getQuestionPoints,
  isQuestionAnswered,
  formatOfficialAnswerSummary,
  formatUserAnswerSummary,
  gradeStructuredQuestion,
  buildExamQuestionDbRow,
} from '../lib/examEngine';
import RichContent from './RichContent';
import DiagramRenderer from './DiagramRenderer';

const EXAM_DRAFT_KEY = 'lernplan2028_active_exam_draft_v2';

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

async function inspectExamPdfPage(pdfDoc, pageNum, pdfjsLib) {
  const page = await pdfDoc.getPage(pageNum);
  const textContent = await page.getTextContent();
  const text = (textContent.items || [])
    .map((item) => item.str || '')
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  let hasImage = false;
  try {
    const ops = await page.getOperatorList();
    const imgOps = new Set([
      pdfjsLib?.OPS?.paintImageXObject,
      pdfjsLib?.OPS?.paintInlineImageXObject,
      pdfjsLib?.OPS?.paintImageMaskXObject,
    ]);
    hasImage = (ops.fnArray || []).some((fn) => imgOps.has(fn));
  } catch {
    hasImage = false;
  }

  let inkRatio = 0;
  try {
    const baseVp = page.getViewport({ scale: 1 });
    const scale = Math.min(1, 200 / Math.max(1, baseVp.width));
    const vp = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let dark = 0;
    for (let i = 0; i < pixels.length; i += 16) {
      if (pixels[i] < 242 || pixels[i + 1] < 242 || pixels[i + 2] < 242) dark++;
    }
    inkRatio = (dark * 4) / Math.max(1, pixels.length / 4);
  } catch {
    inkRatio = text.length > 0 ? 0.05 : 0;
  }

  const isBlank = text.length < 15 && inkRatio < 0.006;
  const isVisualHint =
    /symbole|piktogramm|kontoauszug|abgebildeten\s+beleg|organigramm|schaubild|grafik|abbildung|skizze/i.test(text);
  const isSolutionPage =
    /\blösungen\b|lösungsschlüssel|musterlösung|teilbewertung|globalbewertung/i.test(text) && pageNum > 1;
  const needsOcr = !isBlank && (text.length < 240 || (isSolutionPage && text.length < 400));

  return {
    pageNum,
    text,
    charCount: text.length,
    hasImage,
    isBlank,
    isVisualHint,
    isSolutionPage,
    needsOcr,
  };
}

async function renderPdfPageToJpeg(pdfDoc, pageNum, maxWidth = 1300, quality = 0.74) {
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

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function callApiSafe(action, payload, retries = 2) {
  let attempt = 0;
  while (true) {
    try {
      return await callGeminiApi(action, payload);
    } catch (err) {
      const msg = String(err?.message || '');
      if (attempt >= retries || /\(402\)|\(413\)|\(400\)/i.test(msg)) throw err;
      attempt += 1;
      await sleep(attempt * 3500);
    }
  }
}

function formatClock(totalSeconds) {
  const s = Math.max(0, totalSeconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

const EXAM_OCR_CACHE_KEY = 'lernplan2028_exam_ocr_cache_v1';

function loadExamOcrCache(fileKey) {
  try {
    const store = JSON.parse(localStorage.getItem(EXAM_OCR_CACHE_KEY) || '{}') || {};
    const entry = store[fileKey];
    if (entry && Array.isArray(entry.pages) && entry.pages.length > 0) {
      return entry.pages;
    }
  } catch {
    // ignore
  }
  return null;
}

function saveExamOcrCache(fileKey, pages) {
  try {
    const store = JSON.parse(localStorage.getItem(EXAM_OCR_CACHE_KEY) || '{}') || {};
    const slimPages = pages.map((p) => ({
      pageNum: p.pageNum,
      text: p.text,
      charCount: p.charCount,
      hasImage: p.hasImage,
      isBlank: p.isBlank,
      isVisualHint: p.isVisualHint,
      isSolutionPage: p.isSolutionPage,
      needsOcr: false,
    }));
    const keys = Object.keys(store);
    if (keys.length >= 4) {
      delete store[keys[0]];
    }
    store[fileKey] = { pages: slimPages, savedAt: Date.now() };
    localStorage.setItem(EXAM_OCR_CACHE_KEY, JSON.stringify(store));
  } catch {
    // ignore quota
  }
}

function extractTrailingSituation(pageText = '') {
  const txt = String(pageText || '');
  const matches = [...txt.matchAll(/Situation\s+zur?\s+[\d.,\s]+(?:bis|und)\s+\d+\.?\s*Aufgabe[\s\S]{0,900}?(?=\b\d{1,2}\.\s*Aufgabe\b|$)/gi)];
  if (matches.length === 0) return '';
  return matches[matches.length - 1][0].trim().slice(0, 950);
}

function splitSinglePageIntoHalves(pageText = '') {
  const txt = String(pageText || '');
  const positions = [];
  for (const m of txt.matchAll(/(?:^|\n|\s)(\d{1,2}\.\s*Aufgabe\b)/gi)) {
    if (typeof m.index === 'number' && m.index > 30) {
      positions.push(m.index);
    }
  }
  if (positions.length < 2) return [txt];
  const midIdx = positions[Math.floor(positions.length / 2)];
  const p1 = txt.slice(0, midIdx).trim();
  const p2 = txt.slice(midIdx).trim();
  if (!p1 || !p2) return [txt];
  return [p1, p2];
}

export default function MockExamCenter({
  mockExams = [],
  mockExamQuestions = [],
  allQuizQuestions = [],
  subjects = [],
  lessons = [],
  mockExamAttempts = [],
  isAdmin,
  showVn,
  ttsRate,
  dictMode,
  onWordClick,
  onCreateExam,
  onAppendExamQuestions,
  onDeleteExam,
  onLogMistakes,
  onSaveExamAttempt,
}) {
  // Library filters & panels
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [librarySearch, setLibrarySearch] = useState('');
  const [showAutoScanner, setShowAutoScanner] = useState(false);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [showDrillBuilder, setShowDrillBuilder] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  // Auto-scanner state (1 or MULTIPLE PDFs!)
  const [autoScanning, setAutoScanning] = useState(false);
  const [scanAbort, setScanAbort] = useState(false);
  const scanAbortRef = useRef(false);
  const [scanStatus, setScanStatus] = useState('');
  const [scanLog, setScanLog] = useState([]);
  const [scanProgress, setScanProgress] = useState({ fileIdx: 0, fileTotal: 0, pct: 0 });
  const [separateSolFileText, setSeparateSolFileText] = useState('');
  const autoPdfInputRef = useRef(null);
  const separateSolInputRef = useRef(null);

  // Manual create exam form
  const [newExam, setNewExam] = useState({
    title_de: '',
    title_vn: '',
    category: 'Zwischenprüfung',
    year_label: 'ZP · Frühjahr 2025',
    duration_minutes: 120,
    description_vn: '',
  });

  // Append extra pages to an existing exam
  const [importTargetExamId, setImportTargetExamId] = useState(null);
  const [importText, setImportText] = useState('');
  const [importSolutionText, setImportSolutionText] = useState('');
  const [importImages, setImportImages] = useState([]);
  const [importing, setImporting] = useState(false);
  const [importStatus, setImportStatus] = useState('');
  const [importError, setImportError] = useState('');
  const appendFileRef = useRef(null);

  // Cross-Exam Topic / Type Drill Builder
  const [drillSource, setDrillSource] = useState('past_exams'); // 'past_exams' | 'lessons'
  const [drillTopics, setDrillTopics] = useState([]);
  const [drillTypes, setDrillTypes] = useState([]);
  const [drillSubjectIds, setDrillSubjectIds] = useState([]);
  const [drillCount, setDrillCount] = useState(15);
  const [drillMinutes, setDrillMinutes] = useState(35);

  // ==================== ACTIVE EXAM ROOM STATE ====================
  const [activeExam, setActiveExam] = useState(null);
  const [examMode, setExamMode] = useState('strict'); // 'strict' | 'practice'
  const [activeQuestions, setActiveQuestions] = useState([]);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [timerPaused, setTimerPaused] = useState(false);
  const [answers, setAnswers] = useState({}); // { [qId]: number | number[] | string | {soll, haben} }
  const [essayPhotos, setEssayPhotos] = useState({}); // { [qId]: { base64, mimeType, dataUrl } }
  const [flaggedIds, setFlaggedIds] = useState({}); // { [qId]: true }
  const [revealedIds, setRevealedIds] = useState({}); // { [qId]: true } -> ON-DEMAND REVEAL PER QUESTION!
  const [singleCheckFeedback, setSingleCheckFeedback] = useState({}); // { [qId]: aiResult }
  const [checkingSingleId, setCheckingSingleId] = useState(null);

  const [examViewLayout, setExamViewLayout] = useState('single'); // 'single' | 'all'
  const [currentIdx, setCurrentIdx] = useState(0);
  const [showNavGrid, setShowNavGrid] = useState(false);
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [showCompanyModal, setShowCompanyModal] = useState(false);
  const [zoomImageUrl, setZoomImageUrl] = useState('');

  const [submitted, setSubmitted] = useState(false);
  const [grading, setGrading] = useState(false);
  const [gradeProgress, setGradeProgress] = useState('');
  const [results, setResults] = useState({}); // { [qId]: { earnedPoints, maxPoints, isCorrect, isPartial, feedback_vn, userDisplay, correctDisplay } }
  const [totalScore, setTotalScore] = useState({ earned: 0, max: 0, percent: 0, topicBreakdown: [] });
  const [savedDraftInfo, setSavedDraftInfo] = useState(null);

  // Restore saved exam draft banner if any
  useEffect(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(EXAM_DRAFT_KEY) || 'null');
      if (raw?.exam?.id && Array.isArray(raw.questions) && raw.questions.length > 0) {
        setSavedDraftInfo(raw);
      }
    } catch {
      // ignore
    }
  }, []);

  // Auto-save exam draft while active
  useEffect(() => {
    if (!activeExam || submitted || activeQuestions.length === 0) return;
    try {
      localStorage.setItem(
        EXAM_DRAFT_KEY,
        JSON.stringify({
          exam: activeExam,
          examMode,
          questions: activeQuestions,
          answers,
          flaggedIds,
          revealedIds,
          secondsLeft,
          currentIdx,
          savedAt: new Date().toISOString(),
        })
      );
    } catch {
      // ignore quota
    }
  }, [activeExam, examMode, activeQuestions, answers, flaggedIds, revealedIds, secondsLeft, currentIdx, submitted]);

  // Countdown timer
  useEffect(() => {
    if (!activeExam || submitted || timerPaused || secondsLeft <= 0) return undefined;
    const id = setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          clearInterval(id);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [activeExam, submitted, timerPaused, secondsLeft]);

  // Enriched exam library with parsed metadata & question stats
  const enrichedExams = useMemo(() => {
    return mockExams
      .map((ex) => {
        const meta = parseExamMeta(ex);
        const qs = mockExamQuestions
          .filter((q) => q.exam_id === ex.id)
          .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
        const typeCounts = {};
        qs.forEach((q) => {
          const t = getQuestionInteractiveType(q);
          typeCounts[t] = (typeCounts[t] || 0) + 1;
        });
        const totalPts = Math.round(qs.reduce((acc, q) => acc + getQuestionPoints(q), 0));
        const attemptsForEx = mockExamAttempts.filter((a) => a.exam_id === ex.id);
        const bestAttempt = attemptsForEx.reduce((best, cur) => (!best || cur.score_percent > best.score_percent ? cur : best), null);
        return {
          ...ex,
          meta,
          questions: qs,
          typeCounts,
          totalPts,
          bestAttempt,
        };
      })
      .sort((a, b) => {
        const ya = a.meta.year || 0;
        const yb = b.meta.year || 0;
        if (yb !== ya) return yb - ya;
        return String(b.created_at || '').localeCompare(String(a.created_at || ''));
      });
  }, [mockExams, mockExamQuestions, mockExamAttempts]);

  const filteredExams = useMemo(() => {
    const q = librarySearch.trim().toLowerCase();
    return enrichedExams.filter((ex) => {
      if (categoryFilter !== 'all' && ex.meta.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        (ex.title_de || '').toLowerCase().includes(q) ||
        (ex.title_vn || '').toLowerCase().includes(q) ||
        (ex.year_label || '').toLowerCase().includes(q) ||
        (ex.meta.exam_code || '').toLowerCase().includes(q)
      );
    });
  }, [enrichedExams, categoryFilter, librarySearch]);

  const categoryCounts = useMemo(() => {
    const c = { all: enrichedExams.length };
    IHK_EXAM_CATEGORIES.forEach((cat) => (c[cat] = 0));
    enrichedExams.forEach((ex) => {
      c[ex.meta.category] = (c[ex.meta.category] || 0) + 1;
    });
    return c;
  }, [enrichedExams]);

  // Available topic counts across all imported exam questions
  const examTopicCounts = useMemo(() => {
    const m = {};
    mockExamQuestions.forEach((q) => {
      const topic = getQuestionIhkMeta(q)?.topic || 'BWL & Organisation';
      m[topic] = (m[topic] || 0) + 1;
    });
    return m;
  }, [mockExamQuestions]);

  const examTypeCountsGlobal = useMemo(() => {
    const m = {};
    mockExamQuestions.forEach((q) => {
      const t = getQuestionInteractiveType(q);
      m[t] = (m[t] || 0) + 1;
    });
    return m;
  }, [mockExamQuestions]);

  // ==================== AUTO-SCANNER ENGINE: DROP 1 OR MULTIPLE EXAM PDFs ====================
  const handlePickSeparateSolutionPdf = async (file) => {
    if (!file) return;
    try {
      setScanStatus(`Đang đọc file đáp án riêng "${file.name}"...`);
      const pdfjsLib = await loadPdfJs();
      const doc = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
      const texts = [];
      for (let p = 1; p <= Math.min(doc.numPages, 15); p++) {
        const info = await inspectExamPdfPage(doc, p, pdfjsLib);
        if (info.isBlank) continue;
        if (info.needsOcr) {
          const img = await renderPdfPageToJpeg(doc, p, 1300, 0.76);
          const ocr = await callApiSafe('ocr_pdf_page', {
            pageNum: p,
            image: { base64: img.base64, mimeType: img.mimeType },
            existingText: info.text,
          });
          texts.push(`=== Lösungsseite ${p} ===\n${ocr?.text || info.text}`);
        } else {
          texts.push(`=== Lösungsseite ${p} ===\n${info.text}`);
        }
      }
      setSeparateSolFileText(texts.join('\n\n'));
      setScanStatus(`✓ Đã đọc xong file đáp án riêng "${file.name}" (${texts.length} trang)!`);
    } catch (err) {
      setScanStatus(`Lỗi đọc file đáp án: ${err.message}`);
    }
  };

  const handleAutoScanExamPdfs = async (fileList) => {
    const files = Array.from(fileList || []).filter(
      (f) => f && (f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf')
    );
    if (files.length === 0) return;

    scanAbortRef.current = false;
    setScanAbort(false);
    setAutoScanning(true);
    setScanLog([]);
    setScanProgress({ fileIdx: 0, fileTotal: files.length, pct: 4 });

    const pushLog = (msg, kind = 'info') => {
      setScanLog((prev) => [
        ...prev,
        {
          msg,
          kind,
          at: new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        },
      ]);
    };

    try {
      const pdfjsLib = await loadPdfJs();

      for (let fIdx = 0; fIdx < files.length; fIdx++) {
        if (scanAbortRef.current) break;
        const file = files[fIdx];
        const fileCacheKey = `${file.name}::${file.size}`;
        setScanProgress({ fileIdx: fIdx + 1, fileTotal: files.length, pct: Math.round(((fIdx + 0.05) / files.length) * 100) });
        setScanStatus(`[File ${fIdx + 1}/${files.length}] Đang mở "${file.name}"...`);
        pushLog(`📄 Đang xử lý: ${file.name}`);

        try {
          const doc = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
          const totalPages = Math.min(doc.numPages, 40);
          const pageImageMap = {};
          let pages = loadExamOcrCache(fileCacheKey);

          if (pages && pages.length > 0) {
            pushLog(`⚡ Dùng lại bản OCR đã lưu cho "${file.name}" (${pages.length} trang — 0 giây, $0)!`, 'success');
            for (const pg of pages) {
              if (!pg.isBlank && pg.pageNum > 1 && !pg.isSolutionPage && (pg.isVisualHint || pg.hasImage)) {
                try {
                  const snap = await renderPdfPageToJpeg(doc, pg.pageNum, 920, 0.68);
                  pageImageMap[pg.pageNum] = snap.dataUrl;
                } catch {
                  // ignore
                }
              }
            }
          } else {
            pages = [];
            for (let p = 1; p <= totalPages; p++) {
              if (scanAbortRef.current) break;
              setScanStatus(`[${file.name}] Soi cấu trúc trang ${p}/${totalPages}...`);
              const info = await inspectExamPdfPage(doc, p, pdfjsLib);
              pages.push(info);
              if (!info.isBlank && p > 1 && !info.isSolutionPage && (info.isVisualHint || info.hasImage)) {
                try {
                  const snap = await renderPdfPageToJpeg(doc, p, 920, 0.68);
                  pageImageMap[p] = snap.dataUrl;
                } catch {
                  // ignore
                }
              }
            }
            if (scanAbortRef.current) break;

            const ocrTargets = pages.filter((p) => p.needsOcr);
            if (ocrTargets.length > 0) {
              pushLog(`🔍 Phát hiện ${ocrTargets.length} trang scan/ảnh — đang OCR song song 3 trang/lượt...`);
              for (let s = 0; s < ocrTargets.length; s += 3) {
                if (scanAbortRef.current) break;
                const batch = ocrTargets.slice(s, s + 3);
                setScanStatus(`[${file.name}] OCR trang ${batch.map((x) => x.pageNum).join(', ')} (${s}/${ocrTargets.length})...`);
                await Promise.all(
                  batch.map(async (pg) => {
                    try {
                      const rendered = await renderPdfPageToJpeg(doc, pg.pageNum, 1300, 0.76);
                      const ocrRes = await callApiSafe('ocr_pdf_page', {
                        pageNum: pg.pageNum,
                        image: { base64: rendered.base64, mimeType: rendered.mimeType },
                        existingText: pg.text,
                      });
                      if (ocrRes?.text && !ocrRes?.isEmpty) {
                        pg.text = ocrRes.text.trim();
                        pg.charCount = pg.text.length;
                        pg.isBlank = false;
                        if (/\blösungen\b|lösungsschlüssel|teilbewertung/i.test(pg.text) && pg.pageNum > 1) {
                          pg.isSolutionPage = true;
                        }
                      }
                    } catch {
                      // keep existing text
                    }
                  })
                );
              }
            }
            if (scanAbortRef.current) break;
            saveExamOcrCache(fileCacheKey, pages);
          }

          const nonBlankPages = pages.filter((p) => !p.isBlank);
          if (nonBlankPages.length === 0) {
            pushLog(`⚠️ "${file.name}" không đọc được nội dung nào.`, 'error');
            continue;
          }

          setScanStatus(`[${file.name}] AI đang phân loại đề, đọc điều luật & khớp bảng đáp án IHK...`);
          const detectedSolPages = nonBlankPages.filter((p) => p.isSolutionPage);
          const candidateSolText = [
            detectedSolPages.map((p) => `=== Lösungsseite ${p.pageNum} ===\n${p.text}`).join('\n\n'),
            separateSolFileText.trim(),
          ]
            .filter(Boolean)
            .join('\n\n');

          const metaRes = await callApiSafe('analyze_exam_pdf', {
            fileName: file.name,
            coverText: nonBlankPages[0]?.text || '',
            profileText: nonBlankPages[1]?.text || '',
            solutionText: candidateSolText,
            pageSummaries: nonBlankPages.map((p) => ({
              pageNum: p.pageNum,
              charCount: p.charCount,
              hasImage: p.hasImage || p.isVisualHint,
              preview: p.text.slice(0, 320),
            })),
          });

          const examTitleDe = metaRes?.title_de || file.name.replace(/\.pdf$/i, '');
          const examCategory = IHK_EXAM_CATEGORIES.includes(metaRes?.category) ? metaRes.category : 'Zwischenprüfung';
          const durationMin = Number(metaRes?.duration_minutes) || (examCategory === 'Zwischenprüfung' ? 120 : 90);
          const solutionsMap = metaRes?.solutions_map && typeof metaRes.solutions_map === 'object' ? metaRes.solutions_map : {};
          const solCount = Object.keys(solutionsMap).length;
          const solPageNumsSet = new Set(
            (Array.isArray(metaRes?.solution_page_nums) ? metaRes.solution_page_nums : detectedSolPages.map((p) => p.pageNum)).map(Number)
          );

          let qPageNums =
            Array.isArray(metaRes?.question_page_nums) && metaRes.question_page_nums.length > 0
              ? metaRes.question_page_nums.map(Number).filter((n) => !solPageNumsSet.has(n))
              : nonBlankPages.filter((p) => p.pageNum > 1 && !solPageNumsSet.has(p.pageNum)).map((p) => p.pageNum);
          if (qPageNums.length === 0) {
            qPageNums = nonBlankPages.filter((p) => !solPageNumsSet.has(p.pageNum)).map((p) => p.pageNum);
          }

          pushLog(
            `✓ Phân loại: [${examCategory}] ${examTitleDe} · ${durationMin} phút · ${metaRes?.total_tasks || '?'} câu${
              solCount > 0 ? ` · Khớp sẵn ${solCount} đáp án gốc IHK!` : ' · AI tự giải đáp án chuẩn'
            }`,
            'success'
          );

          const existingEmptyShell = mockExams.find(
            (ex) =>
              (ex.title_de || '').trim().toLowerCase() === examTitleDe.trim().toLowerCase() &&
              mockExamQuestions.filter((q) => q.exam_id === ex.id).length === 0
          );

          const createdExam =
            existingEmptyShell ||
            (await onCreateExam(
              {
                title_de: examTitleDe,
                title_vn: metaRes?.title_vn || '',
                year_label: metaRes?.year_label || `${examCategory === 'Zwischenprüfung' ? 'ZP' : 'IHK'} ${metaRes?.year || ''}`.trim(),
                duration_minutes: durationMin,
                description_vn: serializeExamMeta({
                  summary_vn: `Đề thi gốc IHK (${file.name}) · ${durationMin} phút${metaRes?.total_tasks ? ` · ${metaRes.total_tasks} câu` : ''}`,
                  category: examCategory,
                  year: metaRes?.year || null,
                  season: metaRes?.season || '',
                  exam_code: metaRes?.exam_code || '',
                  total_tasks: metaRes?.total_tasks || null,
                  total_points: metaRes?.total_points || 100,
                  points_per_task: metaRes?.points_per_task || null,
                  rules_de: metaRes?.rules_de || '',
                  rules_vn: metaRes?.rules_vn || '',
                  company_profile_de: metaRes?.company_profile_de || '',
                  company_profile_vn: metaRes?.company_profile_vn || '',
                  teilbewertung_tasks: Array.isArray(metaRes?.teilbewertung_tasks) ? metaRes.teilbewertung_tasks : [],
                  has_official_solutions: solCount > 0,
                  source_file_name: file.name,
                }),
              },
              { silent: true }
            ));

          if (!createdExam?.id) {
            throw new Error('Không tạo được bản ghi bộ đề trên Supabase (kiểm tra quyền Admin).');
          }

          const buildSolSliceForText = (txt) => {
            if (solCount === 0) return '';
            const taskNums = new Set();
            for (const m of txt.matchAll(/\b(\d{1,2})\.\s*Aufgabe\b/gi)) taskNums.add(String(Number(m[1])));
            for (const m of txt.matchAll(/\bAufgabe\s*(\d{1,2})\b/gi)) taskNums.add(String(Number(m[1])));
            const keys =
              taskNums.size > 0
                ? [...taskNums].sort((a, b2) => Number(a) - Number(b2))
                : Object.keys(solutionsMap).sort((a, b2) => Number(a) - Number(b2));
            return keys
              .map((k) => {
                const entry = solutionsMap[k];
                if (!entry) return '';
                return `Aufgabe ${k}: ${entry.raw}${entry.teilbewertung ? ' [TEILBEWERTUNG]' : ' [GLOBALBEWERTUNG]'}${
                  entry.funktion ? ` (Funktion ${entry.funktion})` : ''
                }`;
              })
              .filter(Boolean)
              .join('\n');
          };

          const digitizeOnePage = async (pg, prevPageText) => {
            const rawPageText = `=== Seite ${pg.pageNum} ===\n${pg.text}`;
            const carry = extractTrailingSituation(prevPageText);
            const batchImages = [];
            if (pg.isVisualHint && pageImageMap[pg.pageNum]) {
              const b64 = pageImageMap[pg.pageNum].split(',')[1];
              if (b64) batchImages.push({ base64: b64, mimeType: 'image/jpeg' });
            }

            try {
              const res = await callApiSafe(
                'import_exam_batch',
                {
                  rawText: rawPageText,
                  solutionSlice: buildSolSliceForText(rawPageText),
                  companyProfile: metaRes?.company_profile_de || '',
                  carryOverSituation: carry,
                  images: batchImages,
                  examTitle: examTitleDe,
                  startNumber: 1,
                  pointsPerTask: metaRes?.points_per_task || null,
                },
                1
              );
              return Array.isArray(res?.questions) ? res.questions : [];
            } catch (pageErr) {
              const halves = splitSinglePageIntoHalves(pg.text);
              if (halves.length === 2) {
                pushLog(`⚡ Trang ${pg.pageNum} nhiều câu, đang tự chia đôi xử lý nhanh...`);
                const combined = [];
                for (const halfTxt of halves) {
                  const wrapped = `=== Seite ${pg.pageNum} ===\n${halfTxt}`;
                  const subRes = await callApiSafe(
                    'import_exam_batch',
                    {
                      rawText: wrapped,
                      solutionSlice: buildSolSliceForText(wrapped),
                      companyProfile: metaRes?.company_profile_de || '',
                      carryOverSituation: carry,
                      images: [],
                      examTitle: examTitleDe,
                      startNumber: 1,
                      pointsPerTask: metaRes?.points_per_task || null,
                    },
                    1
                  );
                  if (Array.isArray(subRes?.questions)) combined.push(...subRes.questions);
                }
                return combined;
              }
              throw pageErr;
            }
          };

          let totalSavedCount = 0;
          const failedPages = [];
          const PARALLEL_PAGES = 2;

          for (let b = 0; b < qPageNums.length; b += PARALLEL_PAGES) {
            if (scanAbortRef.current) break;
            const pairNums = qPageNums.slice(b, b + PARALLEL_PAGES);
            const batchPct = Math.round(((fIdx + 0.15 + 0.82 * (b / Math.max(1, qPageNums.length))) / files.length) * 100);
            setScanProgress({ fileIdx: fIdx + 1, fileTotal: files.length, pct: Math.min(99, batchPct) });
            setScanStatus(
              `[${file.name}] Đang số hóa song song trang ${pairNums.join(' & ')} / ${qPageNums[qPageNums.length - 1]} (đã lưu ${totalSavedCount} câu)...`
            );

            const pairResults = await Promise.all(
              pairNums.map(async (pNum) => {
                const pg = pages.find((p) => p.pageNum === pNum);
                if (!pg) return { pNum, qs: [], err: null };
                const prevPg = pages.find((p) => p.pageNum === pNum - 1);
                try {
                  const qs = await digitizeOnePage(pg, prevPg?.text || '');
                  return { pNum, qs, err: null };
                } catch (err) {
                  return { pNum, qs: [], err: err?.message || 'Lỗi trang' };
                }
              })
            );

            const rowsToInsertNow = [];
            for (const item of pairResults) {
              if (item.err) {
                failedPages.push(`Trang ${item.pNum} (${item.err})`);
                pushLog(`⚠️ Trang ${item.pNum} gặp lỗi tạm: ${item.err} (vẫn tiếp tục các trang còn lại)`, 'error');
              } else if (item.qs.length > 0) {
                item.qs.forEach((qObj) => {
                  const orderNum = Number(qObj.task_number) || totalSavedCount + rowsToInsertNow.length + 1;
                  rowsToInsertNow.push(buildExamQuestionDbRow(createdExam.id, qObj, orderNum, pageImageMap));
                });
                pushLog(`✓ Trang ${item.pNum}: đã trích ${item.qs.length} câu`);
              }
            }

            if (rowsToInsertNow.length > 0) {
              await onAppendExamQuestions(createdExam.id, rowsToInsertNow, totalSavedCount, {
                silent: true,
                alreadyFormattedRows: true,
              });
              totalSavedCount += rowsToInsertNow.length;
            }
          }

          if (totalSavedCount > 0) {
            await onAppendExamQuestions(createdExam.id, [], totalSavedCount, {
              silent: false,
              alreadyFormattedRows: true,
            });
            pushLog(
              `🎉 Hoàn tất "${examTitleDe}": đã lưu ${totalSavedCount} câu hỏi chuẩn 100%${
                failedPages.length > 0 ? ` (sót ${failedPages.length} trang: ${failedPages.join(', ')})` : '!'
              }`,
              'success'
            );
          } else {
            pushLog(`⚠️ Không trích được câu hỏi nào từ "${file.name}".`, 'error');
          }
        } catch (fileErr) {
          pushLog(`❌ Lỗi khi xử lý "${file.name}": ${fileErr?.message || 'Lỗi không xác định'}`, 'error');
        }
      }

      setScanProgress({ fileIdx: files.length, fileTotal: files.length, pct: 100 });
      setScanStatus(scanAbortRef.current ? 'Đã dừng theo yêu cầu.' : `Hoàn tất xử lý ${files.length} file đề thi!`);
    } finally {
      setAutoScanning(false);
    }
  };

  // ==================== MANUAL CREATE & APPEND TO EXISTING EXAM ====================
  const handleCreateExamSubmit = async (e) => {
    e.preventDefault();
    if (!newExam.title_de.trim()) return;
    await onCreateExam({
      title_de: newExam.title_de.trim(),
      title_vn: newExam.title_vn.trim(),
      year_label: newExam.year_label.trim() || 'IHK Altklausur',
      duration_minutes: Number(newExam.duration_minutes) || 120,
      description_vn: serializeExamMeta({
        summary_vn: newExam.description_vn.trim(),
        category: newExam.category,
      }),
    });
    setNewExam({
      title_de: '',
      title_vn: '',
      category: 'Zwischenprüfung',
      year_label: 'ZP · Frühjahr 2025',
      duration_minutes: 120,
      description_vn: '',
    });
    setShowCreateForm(false);
  };

  const handlePickAppendFiles = async (files) => {
    const arr = Array.from(files || []);
    if (!arr.length) return;
    setImportError('');
    const pdfs = arr.filter((f) => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf');
    const imgs = arr.filter((f) => f.type.startsWith('image/'));

    if (pdfs.length > 0) {
      setImporting(true);
      try {
        const pdfjsLib = await loadPdfJs();
        const extractedChunks = [];
        for (const pdfFile of pdfs) {
          const doc = await pdfjsLib.getDocument({ data: await pdfFile.arrayBuffer() }).promise;
          const maxP = Math.min(doc.numPages, 30);
          for (let p = 1; p <= maxP; p++) {
            setImportStatus(`Đang đọc PDF ${pdfFile.name} — trang ${p}/${maxP}...`);
            const info = await inspectExamPdfPage(doc, p, pdfjsLib);
            if (info.isBlank) continue;
            if (info.needsOcr) {
              const rendered = await renderPdfPageToJpeg(doc, p, 1250, 0.74);
              const ocrRes = await callApiSafe('ocr_pdf_page', {
                pageNum: p,
                image: { base64: rendered.base64, mimeType: rendered.mimeType },
                existingText: info.text,
              });
              extractedChunks.push(`=== Seite ${p} ===\n${ocrRes?.text || info.text}`);
            } else {
              extractedChunks.push(`=== Seite ${p} ===\n${info.text}`);
            }
          }
        }
        setImportText((prev) => [prev.trim(), ...extractedChunks].filter(Boolean).join('\n\n'));
      } catch (err) {
        setImportError(err.message || 'Không đọc được file PDF.');
      } finally {
        setImporting(false);
        setImportStatus('');
      }
    }

    if (imgs.length > 0) {
      try {
        const compressed = await Promise.all(imgs.slice(0, 4).map((f) => compressImageToBase64(f)));
        setImportImages((prev) => [...prev, ...compressed].slice(0, 4));
      } catch (err) {
        setImportError(err.message);
      }
    }
  };

  const handleImportAppendSubmit = async (exam) => {
    if (!importText.trim() && importImages.length === 0) {
      setImportError('Vui lòng tải file PDF/ảnh trang đề hoặc dán chữ đề thi.');
      return;
    }
    setImportError('');
    setImporting(true);
    try {
      const existingCount = mockExamQuestions.filter((q) => q.exam_id === exam.id).length;
      const chunks = [];
      if (importText.trim().length > 14000) {
        const pages = importText.split(/(?====\s*Seite\s+\d+\s*===)/);
        let buf = '';
        for (const pg of pages) {
          if ((buf + pg).length > 12000 && buf) {
            chunks.push(buf);
            buf = pg;
          } else {
            buf += (buf ? '\n\n' : '') + pg;
          }
        }
        if (buf) chunks.push(buf);
      } else {
        chunks.push(importText);
      }

      const allRows = [];
      for (let i = 0; i < chunks.length; i++) {
        setImportStatus(`AI đang trích xuất đợt ${i + 1}/${chunks.length}...`);
        const res = await callApiSafe('import_exam_batch', {
          rawText: chunks[i],
          solutionText: importSolutionText,
          images: i === 0 ? importImages.map(({ base64, mimeType }) => ({ base64, mimeType })) : [],
          examTitle: exam.title_de,
          startNumber: existingCount + allRows.length + 1,
        });
        const list = Array.isArray(res?.questions) ? res.questions : [];
        list.forEach((qObj) => {
          allRows.push(buildExamQuestionDbRow(exam.id, qObj, existingCount + allRows.length + 1));
        });
      }
      if (!allRows.length) throw new Error('AI không trích xuất được câu hỏi nào.');
      await onAppendExamQuestions(exam.id, allRows, existingCount, { alreadyFormattedRows: true });
      setImportText('');
      setImportSolutionText('');
      setImportImages([]);
      setImportTargetExamId(null);
    } catch (err) {
      setImportError(err.message || 'Lỗi khi số hóa đề thi.');
    } finally {
      setImporting(false);
      setImportStatus('');
    }
  };

  // ==================== START EXAM / PRACTICE / DRILL ====================
  const startExamSession = (examObj, questionsList, mode = 'strict') => {
    const sorted = [...questionsList].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
    const meta = examObj.meta || parseExamMeta(examObj);
    setActiveExam({ ...examObj, meta });
    setExamMode(mode);
    setActiveQuestions(sorted);
    setSecondsLeft((Number(examObj.duration_minutes) || 120) * 60);
    setTimerPaused(mode === 'practice');
    setAnswers({});
    setEssayPhotos({});
    setFlaggedIds({});
    setRevealedIds({});
    setSingleCheckFeedback({});
    setCurrentIdx(0);
    setExamViewLayout('single');
    setShowNavGrid(false);
    setSubmitted(false);
    setResults({});
    setTotalScore({ earned: 0, max: 0, percent: 0, topicBreakdown: [] });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleResumeSavedDraft = () => {
    if (!savedDraftInfo) return;
    setActiveExam(savedDraftInfo.exam);
    setExamMode(savedDraftInfo.examMode || 'strict');
    setActiveQuestions(savedDraftInfo.questions || []);
    setAnswers(savedDraftInfo.answers || {});
    setFlaggedIds(savedDraftInfo.flaggedIds || {});
    setRevealedIds(savedDraftInfo.revealedIds || {});
    setSecondsLeft(Number(savedDraftInfo.secondsLeft) || 1800);
    setCurrentIdx(Number(savedDraftInfo.currentIdx) || 0);
    setTimerPaused(savedDraftInfo.examMode === 'practice');
    setSubmitted(false);
    setResults({});
    setSavedDraftInfo(null);
  };

  const handleStartCustomDrill = () => {
    let pool = [];
    if (drillSource === 'past_exams') {
      pool = mockExamQuestions.filter((q) => {
        const meta = getQuestionIhkMeta(q);
        const topic = meta?.topic || 'BWL & Organisation';
        const itype = getQuestionInteractiveType(q);
        if (drillTopics.length > 0 && !drillTopics.includes(topic)) return false;
        if (drillTypes.length > 0 && !drillTypes.includes(itype)) return false;
        return true;
      });
    } else {
      const allowedLessonIds = new Set(
        lessons.filter((l) => drillSubjectIds.length === 0 || drillSubjectIds.includes(l.subject_id)).map((l) => l.id)
      );
      pool = allQuizQuestions
        .filter((q) => allowedLessonIds.has(q.lesson_id))
        .map((q) => ({ ...q, points: q.q_type === 'essay' ? 10 : 4 }));
    }

    if (pool.length === 0) return;
    const picked = shuffleArrayFisherYates(pool)
      .slice(0, Math.min(Number(drillCount) || 15, pool.length))
      .map((q, idx) => ({ ...q, sort_order: idx + 1 }));

    const titleDe =
      drillSource === 'past_exams'
        ? `IHK Themen-Training (${picked.length} Aufgaben aus Altklausuren)`
        : `Lernplan Themen-Test (${picked.length} Fragen)`;

    startExamSession(
      {
        id: `drill-${Date.now()}`,
        title_de: titleDe,
        title_vn:
          drillSource === 'past_exams'
            ? `Luyện chuyên đề tổng hợp từ kho đề cũ (${picked.length} câu)`
            : `Đề luyện tổng hợp theo môn học (${picked.length} câu)`,
        year_label: 'Chuyên đề tự chọn',
        duration_minutes: Number(drillMinutes) || 35,
        meta: {
          category: 'Zwischenprüfung',
          rules_vn: 'Chế độ luyện chuyên đề tổng hợp. Mỗi câu đều có nút "Xem xét đáp án đúng" khi bạn muốn kiểm tra ngay.',
        },
      },
      picked,
      'practice'
    );
    setShowDrillBuilder(false);
  };

  // ==================== ON-DEMAND PER-QUESTION ANSWER CHECK / REVEAL ====================
  const toggleRevealQuestion = (qId) => {
    setRevealedIds((prev) => ({ ...prev, [qId]: !prev[qId] }));
  };

  const handleAiGradeSingleEssay = async (q) => {
    const ansText = answers[q.id] || '';
    const photo = essayPhotos[q.id];
    if (!ansText.trim() && !photo) return;
    setCheckingSingleId(q.id);
    try {
      const res = await callApiSafe('grade_quiz', {
        essays: [
          {
            question_id: String(q.id),
            question_de: q.question_de,
            model_answer_de: q.model_answer_de || '',
            user_answer: ansText,
            image_base64: photo?.base64 || null,
            image_mime_type: photo?.mimeType || 'image/jpeg',
          },
        ],
      });
      const gradedItem = Array.isArray(res?.results) ? res.results[0] : res;
      setSingleCheckFeedback((prev) => ({ ...prev, [q.id]: gradedItem || { score: 0, feedback_vn: 'Chưa nhận được kết quả chấm.' } }));
      setRevealedIds((prev) => ({ ...prev, [q.id]: true }));
    } catch (err) {
      setSingleCheckFeedback((prev) => ({
        ...prev,
        [q.id]: { score: 0, feedback_vn: `Chưa chấm được bằng AI: ${err.message}` },
      }));
    } finally {
      setCheckingSingleId(null);
    }
  };

  const handlePickEssayPhoto = async (qId, file) => {
    if (!file) return;
    try {
      const compressed = await compressImageToBase64(file);
      setEssayPhotos((prev) => ({ ...prev, [qId]: compressed }));
    } catch {
      // ignore
    }
  };

  // ==================== SUBMIT & FULL IHK GRADING ====================
  const handleSubmitExam = async () => {
    if (!activeExam || grading) return;
    setGrading(true);
    const resMap = {};
    let earned = 0;
    let maxTotal = 0;
    const wrongList = [];
    const topicStats = {};

    const trackTopic = (q, ePts, mPts) => {
      const t = getQuestionIhkMeta(q)?.topic || 'Tổng hợp IHK';
      if (!topicStats[t]) topicStats[t] = { topic: t, earned: 0, max: 0, count: 0 };
      topicStats[t].earned += ePts;
      topicStats[t].max += mPts;
      topicStats[t].count += 1;
    };

    try {
      for (let i = 0; i < activeQuestions.length; i++) {
        const q = activeQuestions[i];
        const itype = getQuestionInteractiveType(q);
        const pts = getQuestionPoints(q);
        maxTotal += pts;

        if (itype !== 'essay') {
          const g = gradeStructuredQuestion(q, answers[q.id]);
          earned += g.earnedPoints;
          trackTopic(q, g.earnedPoints, pts);
          resMap[q.id] = {
            ...g,
            feedback_vn: g.detailVn,
          };
          if (!g.isCorrect) {
            wrongList.push({
              question: q,
              userAnswer: g.userDisplay,
              feedbackVn: `${g.detailVn} Đáp án chuẩn IHK: ${g.correctDisplay}. ${q.explanation_vn || ''}`.trim(),
            });
          }
        } else {
          const ansText = answers[q.id] || '';
          const photo = essayPhotos[q.id];
          if (!ansText.trim() && !photo) {
            trackTopic(q, 0, pts);
            resMap[q.id] = {
              isCorrect: false,
              isPartial: false,
              earnedPoints: 0,
              maxPoints: pts,
              feedback_vn: 'Chưa trả lời câu tự luận này.',
            };
            wrongList.push({ question: q, userAnswer: '(Trống)', feedbackVn: 'Chưa làm câu tự luận.' });
          } else {
            setGradeProgress(`Giám khảo AI đang chấm câu tự luận ${i + 1}/${activeQuestions.length}...`);
            try {
              let aiGrade = singleCheckFeedback[q.id] || null;
              if (!aiGrade) {
                const gRes = await callApiSafe('grade_quiz', {
                  essays: [
                    {
                      question_id: String(q.id),
                      question_de: q.question_de,
                      model_answer_de: q.model_answer_de || '',
                      user_answer: ansText,
                      image_base64: photo?.base64 || null,
                      image_mime_type: photo?.mimeType || 'image/jpeg',
                    },
                  ],
                });
                aiGrade = Array.isArray(gRes?.results) ? gRes.results[0] : gRes;
              }
              const scorePct = Number(aiGrade?.score || 0);
              const ePts = Number(((scorePct / 100) * pts).toFixed(2));
              earned += ePts;
              trackTopic(q, ePts, pts);
              resMap[q.id] = {
                isCorrect: scorePct >= 80,
                isPartial: scorePct >= 30 && scorePct < 80,
                earnedPoints: ePts,
                maxPoints: pts,
                feedback_vn: aiGrade?.feedback_vn || '',
                missing_points_vn: aiGrade?.missing_points_vn || [],
              };
              if (scorePct < 75) {
                wrongList.push({
                  question: q,
                  userAnswer: ansText || '[Ảnh bài viết tay]',
                  feedbackVn: aiGrade?.feedback_vn || '',
                });
              }
            } catch (err) {
              trackTopic(q, 0, pts);
              resMap[q.id] = {
                isCorrect: false,
                isPartial: false,
                earnedPoints: 0,
                maxPoints: pts,
                feedback_vn: `Chưa chấm được tự luận: ${err.message}`,
              };
            }
          }
        }
      }

      const percent = maxTotal > 0 ? Math.round((earned / maxTotal) * 100) : 0;
      const topicBreakdown = Object.values(topicStats)
        .map((ts) => ({
          ...ts,
          percent: ts.max > 0 ? Math.round((ts.earned / ts.max) * 100) : 0,
        }))
        .sort((a, b) => a.percent - b.percent);

      setResults(resMap);
      setTotalScore({
        earned: Number(earned.toFixed(1)),
        max: Number(maxTotal.toFixed(1)),
        percent,
        topicBreakdown,
      });
      setSubmitted(true);
      setExamViewLayout('all');
      try {
        localStorage.removeItem(EXAM_DRAFT_KEY);
      } catch {
        // ignore
      }

      if (onSaveExamAttempt) {
        onSaveExamAttempt({
          exam_id: activeExam.id && !String(activeExam.id).startsWith('drill-') ? activeExam.id : null,
          exam_title: activeExam.title_de,
          score_percent: percent,
          earned_points: Number(earned.toFixed(1)),
          total_points: Number(maxTotal.toFixed(1)),
          details: {
            question_count: activeQuestions.length,
            wrong_count: wrongList.length,
            mode: examMode,
            topic_breakdown: topicBreakdown,
          },
        });
      }
      if (wrongList.length > 0 && onLogMistakes) {
        await onLogMistakes(wrongList, 'exam');
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setGrading(false);
      setGradeProgress('');
    }
  };

  // ==================== RENDER INDIVIDUAL QUESTION CARD (ALL 7 INTERACTIVE FORMATS + ON-DEMAND REVEAL) ====================
  const renderQuestionCard = (q, qIndex) => {
    const itype = getQuestionInteractiveType(q);
    const typeMeta = INTERACTIVE_TYPE_META[itype] || INTERACTIVE_TYPE_META.essay;
    const ihkMeta = getQuestionIhkMeta(q) || {};
    const visualDiag = getQuestionVisualDiagram(q);
    const pts = getQuestionPoints(q);
    const userAns = answers[q.id];
    const isFlagged = Boolean(flaggedIds[q.id]);
    const isRevealed = Boolean(revealedIds[q.id]) || submitted;
    const localGrade = isRevealed && itype !== 'essay' ? gradeStructuredQuestion(q, userAns) : null;
    const finalRes = results[q.id] || localGrade || null;

    const setAns = (val) => {
      if (submitted) return;
      setAnswers((prev) => ({ ...prev, [q.id]: val }));
    };

    const toggleMultiChoice = (optIdx) => {
      if (submitted) return;
      const cur = Array.isArray(userAns) ? [...userAns] : [];
      const exists = cur.includes(optIdx);
      const req = Number(ihkMeta.required_count) || 2;
      if (exists) {
        setAns(cur.filter((x) => x !== optIdx));
      } else if (cur.length < req) {
        setAns([...cur, optIdx]);
      } else {
        // Thay thế lựa chọn cũ nhất để mượt tay
        setAns([...cur.slice(1), optIdx]);
      }
    };

    const setOrderSlot = (itemIdx, rankNum) => {
      if (submitted) return;
      const n = (ihkMeta.ordering_items || []).length;
      const cur = Array.isArray(userAns) ? [...userAns] : new Array(n).fill(0);
      while (cur.length < n) cur.push(0);
      // Nếu số này đã dùng ở dòng khác, đổi chỗ sạch sẽ để không bị trùng số
      const existingPos = cur.indexOf(rankNum);
      if (existingPos !== -1 && existingPos !== itemIdx) {
        cur[existingPos] = cur[itemIdx] || 0;
      }
      cur[itemIdx] = cur[itemIdx] === rankNum ? 0 : rankNum;
      setAns(cur);
    };

    const setMatchSlot = (targetIdx, sourceNum) => {
      if (submitted) return;
      const n = (ihkMeta.matching_targets || []).length;
      const cur = Array.isArray(userAns) ? [...userAns] : new Array(n).fill(0);
      while (cur.length < n) cur.push(0);
      cur[targetIdx] = cur[targetIdx] === sourceNum ? 0 : sourceNum;
      setAns(cur);
    };

    const toggleKontierung = (side, accNum) => {
      if (submitted) return;
      const cur = userAns && typeof userAns === 'object' ? { soll: [...(userAns.soll || [])], haben: [...(userAns.haben || [])] } : { soll: [], haben: [] };
      const otherSide = side === 'soll' ? 'haben' : 'soll';
      // Quy tắc IHK (Bearbeitungshinweis 6): 1 tài khoản chỉ xuất hiện 1 lần trong 1 định khoản!
      if (cur[side].includes(accNum)) {
        cur[side] = cur[side].filter((x) => x !== accNum);
      } else {
        cur[side] = [...cur[side], accNum];
        cur[otherSide] = cur[otherSide].filter((x) => x !== accNum);
      }
      setAns(cur);
    };

    return (
      <div
        key={q.id}
        id={`exam-q-${qIndex}`}
        className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 sm:p-7 space-y-4 shadow-sm"
      >
        {/* Top Metadata Row */}
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="px-3 py-1 rounded-xl text-xs font-black bg-slate-900 dark:bg-indigo-600 text-white">
              {q.section_label || `Aufgabe ${qIndex + 1}`}
            </span>
            <span className={`px-2.5 py-1 rounded-xl text-[11px] font-bold border ${typeMeta.badgeClass}`}>
              {typeMeta.label}
            </span>
            {ihkMeta.topic && (
              <span className="px-2.5 py-1 rounded-xl text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                {ihkMeta.topic}
              </span>
            )}
            {ihkMeta.grading_mode === 'teilbewertung' && (
              <span className="px-2 py-0.5 rounded-lg text-[10px] font-extrabold bg-emerald-50 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                Teilbewertung
              </span>
            )}
            <span className="text-xs font-bold text-slate-400">
              · {Number(pts.toFixed(2))} đ
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => speakGerman(q.question_de, ttsRate)}
              title="Nghe đọc đề tiếng Đức"
              className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-indigo-600 transition"
            >
              <Volume2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setFlaggedIds((prev) => ({ ...prev, [q.id]: !prev[q.id] }))}
              title="Đánh dấu câu này để xem lại sau"
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-bold border transition ${
                isFlagged
                  ? 'bg-amber-500 text-white border-amber-500'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-500 border-transparent hover:border-amber-400'
              }`}
            >
              <Flag className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{isFlagged ? 'Đã đánh dấu' : 'Xem lại'}</span>
            </button>
          </div>
        </div>

        {/* Shared Situation Block (if present) */}
        {ihkMeta.situation_de && (
          <div className="p-3.5 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/35 border border-indigo-200/80 dark:border-indigo-800/70 space-y-1.5">
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
              Tình huống chung (Ausgangssituation)
            </p>
            <div className="text-xs sm:text-sm text-slate-800 dark:text-slate-100">
              <RichContent text={ihkMeta.situation_de} isGerman dictMode={dictMode} onWordClick={onWordClick} />
            </div>
            {showVn && ihkMeta.situation_vn && (
              <p className="text-xs text-indigo-900/80 dark:text-indigo-200/85 border-l-2 border-indigo-400 pl-2.5">
                {ihkMeta.situation_vn}
              </p>
            )}
          </div>
        )}

        {/* Original Question Text (100% faithful German + optional VN) */}
        <div className="space-y-2.5">
          <div className="text-[15px] sm:text-base font-bold text-slate-900 dark:text-white leading-relaxed">
            <RichContent text={q.question_de} isGerman dictMode={dictMode} onWordClick={onWordClick} />
          </div>
          {showVn && q.question_vn && (
            <div className="bg-slate-50 dark:bg-slate-800/60 border-l-4 border-indigo-400 rounded-r-xl px-3.5 py-2.5 text-xs sm:text-sm text-slate-600 dark:text-slate-300">
              <RichContent text={q.question_vn} mixedGerman dictMode={dictMode} onWordClick={onWordClick} />
            </div>
          )}
        </div>

        {/* Attached Original PDF Page Image (for Beleg / Kontoauszug / Gefahrensymbole!) */}
        {ihkMeta.source_image_data_url && (
          <div className="rounded-2xl border border-indigo-200 dark:border-indigo-800 bg-slate-50 dark:bg-slate-800/50 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-extrabold text-indigo-700 dark:text-indigo-300">
                📎 Hình ảnh / Chứng từ gốc từ trang {ihkMeta.source_page_num || '?'} đề thi
              </span>
              <button
                type="button"
                onClick={() => setZoomImageUrl(ihkMeta.source_image_data_url)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold"
              >
                <ZoomIn className="w-3.5 h-3.5" /> Phóng to soi rõ
              </button>
            </div>
            <img
              src={ihkMeta.source_image_data_url}
              alt="Tài liệu gốc đề thi"
              onClick={() => setZoomImageUrl(ihkMeta.source_image_data_url)}
              className="w-full max-h-80 object-contain rounded-xl bg-white border border-slate-200 dark:border-slate-700 cursor-zoom-in"
            />
          </div>
        )}

        {/* Optional Visual Diagram (T-Konto / Break-even / etc.) */}
        {visualDiag && <DiagramRenderer diagram={visualDiag} />}

        {/* ==================== ADAPTIVE INTERACTIVE ANSWER AREA ==================== */}

        {/* TYPE 1: SINGLE CHOICE (1..5 IHK STYLE) */}
        {itype === 'single_choice' && (
          <div className="space-y-2">
            {(q.options || []).map((opt, idx) => {
              const selected = userAns === idx;
              const isTrueOpt = idx === Number(q.correct_index ?? 0);
              let cls = 'bg-slate-50/80 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 hover:border-indigo-400';
              if (isRevealed) {
                if (isTrueOpt) cls = 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-500 ring-1 ring-emerald-400';
                else if (selected && !isTrueOpt) cls = 'bg-rose-50 dark:bg-rose-950/60 border-rose-500';
              } else if (selected) {
                cls = 'bg-indigo-50 dark:bg-indigo-950/70 border-indigo-500 ring-1 ring-indigo-500';
              }
              return (
                <button
                  key={idx}
                  type="button"
                  disabled={submitted}
                  onClick={() => setAns(idx)}
                  className={`w-full text-left p-3.5 rounded-2xl border transition flex items-start gap-3 ${cls}`}
                >
                  <span
                    className={`w-7 h-7 rounded-xl text-xs font-black flex items-center justify-center shrink-0 mt-0.5 ${
                      isRevealed && isTrueOpt
                        ? 'bg-emerald-600 text-white'
                        : isRevealed && selected && !isTrueOpt
                        ? 'bg-rose-600 text-white'
                        : selected
                        ? 'bg-indigo-600 text-white'
                        : 'bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    {idx + 1}
                  </span>
                  <div className="space-y-0.5 text-sm flex-1 min-w-0">
                    <div className="font-semibold text-slate-900 dark:text-white leading-snug">{opt.de}</div>
                    {showVn && opt.vn && <div className="text-xs text-slate-500 dark:text-slate-400">{opt.vn}</div>}
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {/* TYPE 2: MULTI-SELECT (CHỌN K ĐÁP ÁN — [2, 5]) */}
        {itype === 'multi_select' && (() => {
          const req = Number(ihkMeta.required_count) || (ihkMeta.correct_indices || []).length || 2;
          const chosenArr = Array.isArray(userAns) ? userAns : [];
          const expectedSet = new Set((ihkMeta.correct_indices || []).map(Number));
          return (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap px-3 py-2 rounded-xl bg-violet-50/70 dark:bg-violet-950/35 border border-violet-200 dark:border-violet-800/70 text-xs">
                <span className="font-bold text-violet-900 dark:text-violet-200">
                  Chọn đúng <strong>{req}</strong> đáp án (đã chọn {chosenArr.length}/{req}) — không phân biệt thứ tự
                </span>
                <div className="flex items-center gap-1">
                  {Array.from({ length: req }).map((_, slotIdx) => {
                    const sortedNums = [...chosenArr].map((x) => x + 1).sort((a, b) => a - b);
                    const val = sortedNums[slotIdx];
                    return (
                      <span
                        key={slotIdx}
                        className={`w-7 h-7 rounded-lg font-black text-xs flex items-center justify-center border ${
                          val
                            ? 'bg-violet-600 text-white border-violet-600'
                            : 'bg-white dark:bg-slate-900 text-slate-400 border-dashed border-violet-300 dark:border-violet-700'
                        }`}
                      >
                        {val || '?'}
                      </span>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                {(q.options || []).map((opt, idx) => {
                  const selected = chosenArr.includes(idx);
                  const isTrueOpt = expectedSet.has(idx);
                  let cls = 'bg-slate-50/80 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 hover:border-violet-400';
                  if (isRevealed) {
                    if (isTrueOpt) cls = 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-500 ring-1 ring-emerald-400';
                    else if (selected && !isTrueOpt) cls = 'bg-rose-50 dark:bg-rose-950/60 border-rose-500';
                  } else if (selected) {
                    cls = 'bg-violet-50 dark:bg-violet-950/60 border-violet-500 ring-1 ring-violet-500';
                  }
                  return (
                    <button
                      key={idx}
                      type="button"
                      disabled={submitted}
                      onClick={() => toggleMultiChoice(idx)}
                      className={`w-full text-left p-3.5 rounded-2xl border transition flex items-start gap-3 ${cls}`}
                    >
                      <span
                        className={`w-7 h-7 rounded-xl text-xs font-black flex items-center justify-center shrink-0 mt-0.5 ${
                          isRevealed && isTrueOpt
                            ? 'bg-emerald-600 text-white'
                            : isRevealed && selected && !isTrueOpt
                            ? 'bg-rose-600 text-white'
                            : selected
                            ? 'bg-violet-600 text-white'
                            : 'bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200'
                        }`}
                      >
                        {idx + 1}
                      </span>
                      <div className="space-y-0.5 text-sm flex-1 min-w-0">
                        <div className="font-semibold text-slate-900 dark:text-white leading-snug">{opt.de}</div>
                        {showVn && opt.vn && <div className="text-xs text-slate-500 dark:text-slate-400">{opt.vn}</div>}
                      </div>
                      {selected && <Check className="w-4 h-4 text-violet-600 dark:text-violet-300 shrink-0 mt-1" />}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })()}

        {/* TYPE 3: ORDERING / REIHENFOLGE (ĐIỀN SỐ THỨ TỰ 1..N VÀO Ô) */}
        {itype === 'ordering' && (() => {
          const items = Array.isArray(ihkMeta.ordering_items) ? ihkMeta.ordering_items : [];
          const n = items.length;
          const curOrder = Array.isArray(userAns) ? userAns : new Array(n).fill(0);
          const expectedOrder = Array.isArray(ihkMeta.correct_order) ? ihkMeta.correct_order : [];
          return (
            <div className="space-y-3">
              <div className="px-3.5 py-2.5 rounded-xl bg-sky-50/70 dark:bg-sky-950/35 border border-sky-200 dark:border-sky-800/70 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-bold text-sky-900 dark:text-sky-200">
                  Đánh số thứ tự từ <strong>1</strong> (đầu tiên) đến <strong>{n}</strong> (cuối cùng) cho từng bước bên dưới:
                </span>
                <span className="font-mono font-black text-sky-700 dark:text-sky-300">
                  Phiếu IHK: [ {Array.from({ length: n }).map((_, i) => curOrder[i] || '_').join(' · ')} ]
                </span>
              </div>

              <div className="space-y-2">
                {items.map((item, idx) => {
                  const chosenRank = Number(curOrder[idx]) || 0;
                  const trueRank = Number(expectedOrder[idx]) || 0;
                  const slotOk = isRevealed && chosenRank === trueRank;
                  const slotWrong = isRevealed && chosenRank !== trueRank;
                  return (
                    <div
                      key={idx}
                      className={`p-3.5 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                        slotOk
                          ? 'bg-emerald-50/70 dark:bg-emerald-950/40 border-emerald-400'
                          : slotWrong
                          ? 'bg-rose-50/60 dark:bg-rose-950/30 border-rose-400'
                          : 'bg-slate-50/80 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      <div className="flex-1 min-w-0 space-y-0.5">
                        <div className="text-sm font-semibold text-slate-900 dark:text-white">{item.de}</div>
                        {showVn && item.vn && <div className="text-xs text-slate-500 dark:text-slate-400">{item.vn}</div>}
                      </div>

                      <div className="flex items-center gap-1 flex-wrap shrink-0">
                        {Array.from({ length: n }).map((_, rIdx) => {
                          const rNum = rIdx + 1;
                          const active = chosenRank === rNum;
                          const isExp = isRevealed && trueRank === rNum;
                          return (
                            <button
                              key={rNum}
                              type="button"
                              disabled={submitted}
                              onClick={() => setOrderSlot(idx, rNum)}
                              className={`w-8 h-8 rounded-xl text-xs font-black border transition ${
                                isExp
                                  ? 'bg-emerald-600 text-white border-emerald-600 shadow'
                                  : active && slotWrong
                                  ? 'bg-rose-600 text-white border-rose-600'
                                  : active
                                  ? 'bg-sky-600 text-white border-sky-600 shadow-sm'
                                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-600 hover:border-sky-500'
                              }`}
                            >
                              {rNum}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()}

        {/* TYPE 4: MATCHING / ZUORDNUNG (NỐI MÃ SỐ NGUỒN -> MỤC ĐÍCH) */}
        {itype === 'matching' && (() => {
          const sources = Array.isArray(ihkMeta.matching_sources) ? ihkMeta.matching_sources : [];
          const targets = Array.isArray(ihkMeta.matching_targets) ? ihkMeta.matching_targets : [];
          const curMatches = Array.isArray(userAns) ? userAns : new Array(targets.length).fill(0);
          const expectedMatches = Array.isArray(ihkMeta.correct_matches) ? ihkMeta.correct_matches : [];
          return (
            <div className="space-y-3">
              {/* Source Legend Box */}
              {sources.length > 0 && (
                <div className="p-3.5 rounded-2xl bg-teal-50/60 dark:bg-teal-950/30 border border-teal-200 dark:border-teal-800/70 space-y-2">
                  <p className="text-[11px] font-extrabold uppercase tracking-wider text-teal-800 dark:text-teal-300">
                    Danh sách mã số để chọn (Kennziffern 1–{sources.length})
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {sources.map((src, sIdx) => {
                      const num = Number(src.num) || sIdx + 1;
                      return (
                        <div key={num} className="flex items-start gap-2 text-xs bg-white/80 dark:bg-slate-900/70 p-2 rounded-xl border border-teal-100 dark:border-teal-900/60">
                          <span className="w-6 h-6 rounded-lg bg-teal-600 text-white font-black flex items-center justify-center shrink-0">
                            {num}
                          </span>
                          <div className="min-w-0">
                            <div className="font-bold text-slate-800 dark:text-slate-100">{src.de}</div>
                            {showVn && src.vn && <div className="text-[11px] text-slate-500 dark:text-slate-400">{src.vn}</div>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Target Rows with Kennziffer Pickers */}
              <div className="space-y-2">
                {targets.map((tgt, tIdx) => {
                  const chosenNum = Number(curMatches[tIdx]) || 0;
                  const trueNum = Number(expectedMatches[tIdx]) || 0;
                  const slotOk = isRevealed && chosenNum === trueNum;
                  const slotWrong = isRevealed && chosenNum !== trueNum;
                  return (
                    <div
                      key={tIdx}
                      className={`p-3.5 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                        slotOk
                          ? 'bg-emerald-50/70 dark:bg-emerald-950/40 border-emerald-400'
                          : slotWrong
                          ? 'bg-rose-50/60 dark:bg-rose-950/30 border-rose-400'
                          : 'bg-slate-50/80 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      <div className="flex-1 min-w-0 space-y-0.5">
                        <div className="text-sm font-bold text-slate-900 dark:text-white">{tgt.de}</div>
                        {showVn && tgt.vn && <div className="text-xs text-slate-500 dark:text-slate-400">{tgt.vn}</div>}
                      </div>

                      <div className="flex items-center gap-1 flex-wrap shrink-0">
                        {sources.map((src, sIdx) => {
                          const sNum = Number(src.num) || sIdx + 1;
                          const active = chosenNum === sNum;
                          const isExp = isRevealed && trueNum === sNum;
                          return (
                            <button
                              key={sNum}
                              type="button"
                              disabled={submitted}
                              onClick={() => setMatchSlot(tIdx, sNum)}
                              className={`w-8 h-8 rounded-xl text-xs font-black border transition ${
                                isExp
                                  ? 'bg-emerald-600 text-white border-emerald-600 shadow'
                                  : active && slotWrong
                                  ? 'bg-rose-600 text-white border-rose-600'
                                  : active
                                  ? 'bg-teal-600 text-white border-teal-600 shadow-sm'
                                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-600 hover:border-teal-500'
                              }`}
                            >
                              {sNum}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()}

        {/* TYPE 5: NUMERIC / RECHENAUFGABE (ĐIỀN SỐ KẾT QUẢ) */}
        {itype === 'numeric' && (
          <div className="space-y-2.5">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 p-4 rounded-2xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/70">
              <label className="text-xs font-extrabold text-amber-900 dark:text-amber-200 shrink-0">
                Nhập kết quả tính toán (dùng dấu phẩy hoặc chấm đều hiểu):
              </label>
              <div className="flex items-center gap-2 flex-1 max-w-xs">
                <input
                  type="text"
                  inputMode="decimal"
                  disabled={submitted}
                  value={typeof userAns === 'string' ? userAns : ''}
                  onChange={(e) => setAns(e.target.value)}
                  placeholder="VD: 22,43 hoặc 210.000,00"
                  className="flex-1 px-3.5 py-2.5 text-base font-mono font-black bg-white dark:bg-slate-900 border-2 border-amber-300 dark:border-amber-700 rounded-xl text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
                {ihkMeta.numeric_unit && (
                  <span className="px-3 py-2.5 rounded-xl bg-amber-100 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200 font-black text-sm shrink-0">
                    {ihkMeta.numeric_unit}
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TYPE 6: KONTIERUNG (CHỌN MÃ TÀI KHOẢN SOLL / HABEN) */}
        {itype === 'kontierung' && (() => {
          const accounts = Array.isArray(ihkMeta.kontierung_accounts) ? ihkMeta.kontierung_accounts : [];
          const curSoll = Array.isArray(userAns?.soll) ? userAns.soll : [];
          const curHaben = Array.isArray(userAns?.haben) ? userAns.haben : [];
          const expSoll = Array.isArray(ihkMeta.correct_soll) ? ihkMeta.correct_soll : [];
          const expHaben = Array.isArray(ihkMeta.correct_haben) ? ihkMeta.correct_haben : [];
          return (
            <div className="space-y-3">
              {/* Account Reference List */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {accounts.map((acc, idx) => {
                  const num = Number(acc.num) || idx + 1;
                  const inSoll = curSoll.includes(num);
                  const inHaben = curHaben.includes(num);
                  return (
                    <div
                      key={num}
                      className={`p-3 rounded-2xl border flex items-center justify-between gap-2 ${
                        inSoll || inHaben
                          ? 'bg-emerald-50/60 dark:bg-emerald-950/30 border-emerald-400'
                          : 'bg-slate-50/80 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      <div className="flex items-start gap-2 min-w-0">
                        <span className="w-6 h-6 rounded-lg bg-slate-800 dark:bg-indigo-600 text-white text-xs font-black flex items-center justify-center shrink-0">
                          {num}
                        </span>
                        <div className="text-xs min-w-0">
                          <div className="font-bold text-slate-900 dark:text-white">{acc.de}</div>
                          {showVn && acc.vn && <div className="text-[11px] text-slate-500 dark:text-slate-400">{acc.vn}</div>}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={submitted}
                          onClick={() => toggleKontierung('soll', num)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-black border transition ${
                            isRevealed && expSoll.includes(num)
                              ? 'bg-emerald-600 text-white border-emerald-600'
                              : inSoll
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-600'
                          }`}
                        >
                          Soll
                        </button>
                        <button
                          type="button"
                          disabled={submitted}
                          onClick={() => toggleKontierung('haben', num)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-black border transition ${
                            isRevealed && expHaben.includes(num)
                              ? 'bg-emerald-600 text-white border-emerald-600'
                              : inHaben
                              ? 'bg-amber-600 text-white border-amber-600'
                              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-600'
                          }`}
                        >
                          Haben
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Live Buchungssatz Bar */}
              <div className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-between text-xs font-mono font-black">
                <span className="text-indigo-700 dark:text-indigo-300">
                  Soll (Nợ): [ {curSoll.length ? curSoll.join(', ') : '_'} ]
                </span>
                <span className="text-slate-400">an</span>
                <span className="text-amber-700 dark:text-amber-300">
                  Haben (Có): [ {curHaben.length ? curHaben.join(', ') : '_'} ]
                </span>
              </div>
            </div>
          );
        })()}

        {/* TYPE 7: CLASSIC ESSAY (TỰ LUẬN + CHỤP ẢNH GIẤY NHÁP) */}
        {itype === 'essay' && (
          <div className="space-y-2.5">
            <textarea
              rows={4}
              disabled={submitted}
              value={typeof userAns === 'string' ? userAns : ''}
              onChange={(e) => setAns(e.target.value)}
              placeholder="Gõ bài làm / gạch đầu dòng ý chính (tiếng Đức hoặc Việt) hoặc chụp ảnh bài giải giấy nháp..."
              className="w-full p-3.5 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-2xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            {!submitted && (
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer border border-slate-200 dark:border-slate-700">
                  <Camera className="w-3.5 h-3.5 text-indigo-500" />
                  {essayPhotos[q.id] ? 'Đổi ảnh bài giấy' : 'Chụp ảnh bài làm giấy (AI chấm)'}
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => handlePickEssayPhoto(q.id, e.target.files?.[0])}
                  />
                </label>
                {(answers[q.id]?.trim() || essayPhotos[q.id]) && (
                  <button
                    type="button"
                    disabled={checkingSingleId === q.id}
                    onClick={() => handleAiGradeSingleEssay(q)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 text-xs font-bold"
                  >
                    {checkingSingleId === q.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                    AI chấm thử câu này
                  </button>
                )}
              </div>
            )}
            {essayPhotos[q.id] && (
              <div className="relative inline-block">
                <img src={essayPhotos[q.id].dataUrl} alt="Bài giải" className="max-h-40 rounded-xl border border-slate-200" />
                {!submitted && (
                  <button
                    type="button"
                    onClick={() => setEssayPhotos((prev) => ({ ...prev, [q.id]: null }))}
                    className="absolute top-1.5 right-1.5 p-1 rounded-full bg-rose-600 text-white"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* ==================== ON-DEMAND "XEM XÉT ĐÁP ÁN ĐÚNG" CONTROL ==================== */}
        {!submitted && (
          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => toggleRevealQuestion(q.id)}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-extrabold border transition ${
                isRevealed
                  ? 'bg-slate-800 dark:bg-slate-700 text-white border-slate-700'
                  : 'bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
              }`}
            >
              {isRevealed ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              {isRevealed ? 'Ẩn đáp án câu này' : 'Xem xét câu trả lời đúng'}
            </button>

            {isQuestionAnswered(q, userAns) && !isRevealed && (
              <span className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400">
                ✓ Đã ghi nhận câu trả lời ({formatUserAnswerSummary(q, userAns)})
              </span>
            )}
          </div>
        )}

        {/* ==================== REVEALED OFFICIAL ANSWER & EXPLANATION BOX ==================== */}
        {isRevealed && (
          <div
            className={`p-4 rounded-2xl border space-y-2.5 text-xs sm:text-sm ${
              finalRes?.isCorrect
                ? 'bg-emerald-50/80 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800'
                : finalRes?.isPartial
                ? 'bg-amber-50/80 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800'
                : isQuestionAnswered(q, userAns)
                ? 'bg-rose-50/70 dark:bg-rose-950/35 border-rose-300 dark:border-rose-800'
                : 'bg-indigo-50/70 dark:bg-indigo-950/35 border-indigo-200 dark:border-indigo-800'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-black text-slate-900 dark:text-white">
                {finalRes?.isCorrect
                  ? '✓ Chính xác 100% chuẩn IHK!'
                  : finalRes?.isPartial
                  ? '◐ Đúng một phần (Teilbewertung)'
                  : isQuestionAnswered(q, userAns)
                  ? '✗ Chưa khớp đáp án gốc IHK'
                  : '👁️ Đáp án gốc chuẩn IHK'}
              </span>
              {finalRes && typeof finalRes.earnedPoints === 'number' && (
                <span className="px-2.5 py-0.5 rounded-full text-xs font-black bg-white/90 dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                  {Number(finalRes.earnedPoints.toFixed(2))} / {Number(pts.toFixed(2))} điểm
                </span>
              )}
            </div>

            <div className="p-2.5 rounded-xl bg-white/85 dark:bg-slate-900/80 border border-slate-200/80 dark:border-slate-700 font-bold text-emerald-800 dark:text-emerald-300">
              Đáp án đúng: {formatOfficialAnswerSummary(q)}
            </div>

            {(finalRes?.feedback_vn || singleCheckFeedback[q.id]?.feedback_vn) && (
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                {finalRes?.feedback_vn || singleCheckFeedback[q.id]?.feedback_vn}
              </p>
            )}

            {(q.model_answer_de || q.model_answer_vn) && (
              <div className="space-y-1.5 pt-2 border-t border-slate-200/70 dark:border-slate-700/70">
                <p className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
                  Lời giải chi tiết & Bấm máy Casio fx-580VN X
                </p>
                {q.model_answer_de && (
                  <div className="text-xs sm:text-sm text-slate-900 dark:text-slate-100">
                    <RichContent text={q.model_answer_de} isGerman dictMode={dictMode} onWordClick={onWordClick} />
                  </div>
                )}
                {q.model_answer_vn && (
                  <div className="text-xs sm:text-sm text-slate-700 dark:text-slate-300 bg-white/70 dark:bg-slate-900/60 p-2.5 rounded-xl">
                    <RichContent text={q.model_answer_vn} mixedGerman dictMode={dictMode} onWordClick={onWordClick} />
                  </div>
                )}
              </div>
            )}

            {(q.explanation_de || q.explanation_vn) && (
              <div className="space-y-1 pt-2 border-t border-slate-200/70 dark:border-slate-700/70 text-xs">
                {q.explanation_de && (
                  <div className="text-slate-800 dark:text-slate-200">
                    <strong>Giải thích DE:</strong>{' '}
                    <RichContent text={q.explanation_de} isGerman dictMode={dictMode} onWordClick={onWordClick} />
                  </div>
                )}
                {q.explanation_vn && (
                  <div className="text-slate-700 dark:text-slate-300">
                    <strong>Giải thích VN:</strong>{' '}
                    <RichContent text={q.explanation_vn} mixedGerman dictMode={dictMode} onWordClick={onWordClick} />
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  // ==================== VIEW A: ACTIVE EXAM ROOM ====================
  if (activeExam) {
    const answeredCount = activeQuestions.filter((q) => isQuestionAnswered(q, answers[q.id])).length;
    const flaggedCount = Object.values(flaggedIds).filter(Boolean).length;
    const ihkGrade = calcIhkGrade(totalScore.percent);
    const meta = activeExam.meta || parseExamMeta(activeExam);

    return (
      <div className="space-y-5">
        {/* Sticky Exam Control Header */}
        <div className="sticky top-16 z-20 bg-white/95 dark:bg-slate-900/95 backdrop-blur border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 shadow-md space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => {
                  if (!submitted && !window.confirm('Thoát phòng thi? Bài làm đang làm dở vẫn được lưu tạm trên máy để làm tiếp sau.')) {
                    return;
                  }
                  setActiveExam(null);
                }}
                className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
              <div className="min-w-0">
                <p className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white truncate">
                  {activeExam.title_de}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {examMode === 'strict' ? '⏱️ Chế độ Thi thật' : '🎯 Chế độ Luyện tập'} · Đã làm{' '}
                  <strong>{answeredCount}/{activeQuestions.length}</strong> câu
                  {flaggedCount > 0 ? ` · 🚩 ${flaggedCount} câu xem lại` : ''}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {/* Countdown Timer */}
              <div
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-mono text-sm font-black border ${
                  secondsLeft < 300
                    ? 'bg-rose-50 dark:bg-rose-950 text-rose-600 border-rose-300 animate-pulse'
                    : secondsLeft < 900
                    ? 'bg-amber-50 dark:bg-amber-950 text-amber-700 border-amber-300'
                    : 'bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800'
                }`}
              >
                <Timer className="w-4 h-4" />
                {formatClock(secondsLeft)}
                {!submitted && (
                  <button
                    type="button"
                    onClick={() => setTimerPaused((p) => !p)}
                    title={timerPaused ? 'Tiếp tục đếm ngược' : 'Tạm dừng đồng hồ'}
                    className="ml-1 p-0.5 rounded hover:bg-black/10"
                  >
                    {timerPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                  </button>
                )}
              </div>

              {!submitted && (
                <button
                  type="button"
                  disabled={grading}
                  onClick={() => {
                    if (answeredCount < activeQuestions.length) {
                      if (!window.confirm(`Bạn mới làm ${answeredCount}/${activeQuestions.length} câu. Chắc chắn nộp bài & chấm điểm ngay?`)) {
                        return;
                      }
                    }
                    handleSubmitExam();
                  }}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-extrabold flex items-center gap-1.5 shadow-sm"
                >
                  {grading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  {grading ? 'Đang chấm...' : 'Nộp bài & Chấm điểm'}
                </button>
              )}
            </div>
          </div>

          {/* Second Utility Row: Rules, Company Profile, Layout Toggle, Question Map */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px]">
            <div className="flex items-center gap-1.5 flex-wrap">
              {(meta.rules_de || meta.rules_vn) && (
                <button
                  type="button"
                  onClick={() => setShowRulesModal(true)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 font-bold"
                >
                  <ScrollText className="w-3.5 h-3.5" /> Điều luật thi
                </button>
              )}
              {(meta.company_profile_de || meta.company_profile_vn) && (
                <button
                  type="button"
                  onClick={() => setShowCompanyModal(true)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-sky-50 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300 border border-sky-200 dark:border-sky-800 font-bold"
                >
                  <Building2 className="w-3.5 h-3.5" /> Hồ sơ công ty
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowNavGrid((v) => !v)}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg font-bold border ${
                  showNavGrid
                    ? 'bg-indigo-600 text-white border-indigo-600'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
                }`}
              >
                <Grid className="w-3.5 h-3.5" /> Bảng câu (1–{activeQuestions.length})
              </button>
            </div>

            <div className="inline-flex bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg border border-slate-200 dark:border-slate-700 font-bold">
              <button
                type="button"
                onClick={() => setExamViewLayout('single')}
                className={`px-2.5 py-1 rounded-md transition ${
                  examViewLayout === 'single' ? 'bg-white dark:bg-slate-900 text-indigo-600 shadow-sm' : 'text-slate-500'
                }`}
              >
                Từng câu
              </button>
              <button
                type="button"
                onClick={() => setExamViewLayout('all')}
                className={`px-2.5 py-1 rounded-md transition ${
                  examViewLayout === 'all' ? 'bg-white dark:bg-slate-900 text-indigo-600 shadow-sm' : 'text-slate-500'
                }`}
              >
                Toàn đề
              </button>
            </div>
          </div>

          {/* Collapsible Question Navigator Grid */}
          {showNavGrid && (
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap gap-1.5 max-h-40 overflow-y-auto">
              {activeQuestions.map((q, idx) => {
                const answered = isQuestionAnswered(q, answers[q.id]);
                const flagged = Boolean(flaggedIds[q.id]);
                const rev = Boolean(revealedIds[q.id]) || submitted;
                const g = rev && getQuestionInteractiveType(q) !== 'essay' ? gradeStructuredQuestion(q, answers[q.id]) : results[q.id];
                let btnCls = 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700';
                if (g?.isCorrect) btnCls = 'bg-emerald-600 text-white border-emerald-600';
                else if (g?.isPartial) btnCls = 'bg-amber-500 text-white border-amber-500';
                else if (rev && answered && g && !g.isCorrect) btnCls = 'bg-rose-600 text-white border-rose-600';
                else if (answered) btnCls = 'bg-indigo-600 text-white border-indigo-600';

                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => {
                      setCurrentIdx(idx);
                      if (examViewLayout === 'all') {
                        document.getElementById(`exam-q-${idx}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                      }
                    }}
                    className={`relative w-8 h-8 rounded-lg text-xs font-black border transition ${btnCls} ${
                      examViewLayout === 'single' && currentIdx === idx ? 'ring-2 ring-offset-1 ring-indigo-500' : ''
                    }`}
                  >
                    {idx + 1}
                    {flagged && <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-amber-400 border border-white" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Grading Progress Banner */}
        {grading && gradeProgress && (
          <div className="bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 rounded-2xl p-4 flex items-center gap-3 text-xs font-bold text-indigo-800 dark:text-indigo-200">
            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
            <span>{gradeProgress}</span>
          </div>
        )}

        {/* Full IHK Score Report & Topic Performance Breakdown (after Submit) */}
        {submitted && (
          <div className="bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 text-white rounded-3xl p-6 space-y-5 shadow-xl">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <span className="text-xs font-bold uppercase tracking-wider text-indigo-300">
                  Kết quả chính thức chuẩn thang điểm IHK
                </span>
                <h2 className="text-3xl sm:text-4xl font-black">
                  {totalScore.earned} / {totalScore.max} điểm · {totalScore.percent}%
                </h2>
                <p className="text-sm font-bold text-amber-300">
                  Thang điểm IHK: Note {ihkGrade.note} ({ihkGrade.label})
                </p>
                <p className="text-xs text-slate-300">
                  Tất cả câu sai & câu chưa đạt trọn điểm đã tự động lưu vào mục <strong>Câu sai & Thống kê</strong> để ôn lại!
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => startExamSession(activeExam, activeQuestions, examMode)}
                  className="px-4 py-2.5 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold inline-flex items-center gap-1.5"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> Làm lại đề này
                </button>
                <button
                  type="button"
                  onClick={() => setActiveExam(null)}
                  className="px-4 py-2.5 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-extrabold"
                >
                  Về kho đề thi
                </button>
              </div>
            </div>

            {totalScore.topicBreakdown.length > 0 && (
              <div className="pt-4 border-t border-white/15 space-y-2.5">
                <p className="text-xs font-extrabold text-indigo-200 uppercase tracking-wider">
                  Phân tích điểm mạnh / điểm yếu theo từng chuyên đề IHK (yếu nhất xếp trên cùng)
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {totalScore.topicBreakdown.map((tb) => (
                    <div key={tb.topic} className="p-3 rounded-xl bg-white/10 border border-white/10 space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold truncate">{tb.topic} ({tb.count} câu)</span>
                        <span className={`font-black ${tb.percent >= 75 ? 'text-emerald-300' : tb.percent >= 50 ? 'text-amber-300' : 'text-rose-300'}`}>
                          {tb.percent}%
                        </span>
                      </div>
                      <div className="h-1.5 bg-white/15 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full ${tb.percent >= 75 ? 'bg-emerald-400' : tb.percent >= 50 ? 'bg-amber-400' : 'bg-rose-400'}`}
                          style={{ width: `${Math.max(4, tb.percent)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Questions Rendering: Focused Single-Question Mode OR Full-List Mode */}
        {examViewLayout === 'single' && !submitted && activeQuestions[currentIdx] ? (
          <div className="space-y-4">
            {renderQuestionCard(activeQuestions[currentIdx], currentIdx)}
            <div className="flex items-center justify-between gap-2 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5">
              <button
                type="button"
                disabled={currentIdx <= 0}
                onClick={() => {
                  setCurrentIdx((i) => Math.max(0, i - 1));
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 disabled:opacity-40 text-xs font-bold"
              >
                <ChevronLeft className="w-4 h-4" /> Câu trước
              </button>

              <span className="text-xs font-extrabold text-slate-500">
                Câu {currentIdx + 1} / {activeQuestions.length}
              </span>

              {currentIdx < activeQuestions.length - 1 ? (
                <button
                  type="button"
                  onClick={() => {
                    setCurrentIdx((i) => Math.min(activeQuestions.length - 1, i + 1));
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold"
                >
                  Câu tiếp theo <ChevronRight className="w-4 h-4" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleSubmitExam}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold"
                >
                  <Send className="w-3.5 h-3.5" /> Nộp bài ngay
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            {activeQuestions.map((q, idx) => renderQuestionCard(q, idx))}
          </div>
        )}

        {/* Modal: Official Exam Rules (Bearbeitungshinweise) */}
        {showRulesModal && (
          <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setShowRulesModal(false)}>
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 max-w-2xl w-full max-h-[85vh] overflow-y-auto p-6 space-y-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between">
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                  <ScrollText className="w-5 h-5 text-amber-500" /> Điều luật làm bài gốc (Bearbeitungshinweise)
                </h3>
                <button type="button" onClick={() => setShowRulesModal(false)} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">
                  <X className="w-5 h-5" />
                </button>
              </div>
              {meta.rules_vn && (
                <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs sm:text-sm text-amber-950 dark:text-amber-100">
                  <RichContent text={meta.rules_vn} mixedGerman dictMode={dictMode} onWordClick={onWordClick} />
                </div>
              )}
              {meta.rules_de && (
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-xs sm:text-sm">
                  <RichContent text={meta.rules_de} isGerman dictMode={dictMode} onWordClick={onWordClick} />
                </div>
              )}
            </div>
          </div>
        )}

        {/* Modal: Shared Company Profile (Unternehmensprofil) */}
        {showCompanyModal && (
          <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setShowCompanyModal(false)}>
            <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 max-w-2xl w-full max-h-[85vh] overflow-y-auto p-6 space-y-4 shadow-2xl" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between">
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                  <Building2 className="w-5 h-5 text-sky-500" /> Hồ sơ công ty chung của đề thi (Unternehmensprofil)
                </h3>
                <button type="button" onClick={() => setShowCompanyModal(false)} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">
                  <X className="w-5 h-5" />
                </button>
              </div>
              {meta.company_profile_de && (
                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-xs sm:text-sm">
                  <RichContent text={meta.company_profile_de} isGerman dictMode={dictMode} onWordClick={onWordClick} />
                </div>
              )}
              {meta.company_profile_vn && (
                <div className="p-4 rounded-2xl bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 text-xs sm:text-sm">
                  <RichContent text={meta.company_profile_vn} mixedGerman dictMode={dictMode} onWordClick={onWordClick} />
                </div>
              )}
            </div>
          </div>
        )}

        {/* Zoom Image Lightbox */}
        {zoomImageUrl && (
          <div className="fixed inset-0 z-[70] bg-slate-950/90 backdrop-blur-sm flex items-center justify-center p-4" onClick={() => setZoomImageUrl('')}>
            <button type="button" onClick={() => setZoomImageUrl('')} className="absolute top-4 right-4 p-2 rounded-full bg-slate-800 text-white hover:bg-rose-600">
              <X className="w-5 h-5" />
            </button>
            <img src={zoomImageUrl} alt="Phóng to chứng từ gốc" className="max-w-full max-h-[90vh] rounded-xl bg-white shadow-2xl object-contain" onClick={(e) => e.stopPropagation()} />
          </div>
        )}
      </div>
    );
  }

  // ==================== VIEW B: EXAM LAB DASHBOARD & LIBRARY ====================
  return (
    <div className="space-y-6">
      {/* Hero Banner */}
      <div className="bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 text-white rounded-3xl p-6 sm:p-8 flex flex-col lg:flex-row lg:items-center justify-between gap-5 shadow-lg border border-indigo-500/20">
        <div className="space-y-2 max-w-2xl">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-500/20 border border-indigo-400/30 text-indigo-200 text-xs font-bold">
            <FileCheck2 className="w-3.5 h-3.5" /> Phòng Lab Luyện Thi IHK Pro (v4.0)
          </div>
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight">
            Kho Altklausuren & Zwischenprüfungen chuẩn 100% file gốc
          </h1>
          <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
            Kéo thả 1 hoặc nhiều file PDF đề thi các năm cũ → Tự động phân loại kỳ thi, đọc đồng hồ đếm ngược & điều luật gốc, khớp bảng đáp án IHK, hỗ trợ đủ 7 dạng câu hỏi tương tác (Chọn 1, Chọn nhiều, Sắp xếp, Nối cặp, Tính toán, Định khoản Soll/Haben, Tự luận) và nút <strong>Xem xét đáp án đúng</strong> ở từng câu khi bạn muốn!
          </p>
        </div>

        <div className="flex flex-wrap gap-2 shrink-0">
          {isAdmin && (
            <button
              type="button"
              onClick={() => {
                setShowAutoScanner((v) => !v);
                setShowCreateForm(false);
                setShowDrillBuilder(false);
              }}
              className="px-4 py-2.5 bg-gradient-to-r from-indigo-500 to-violet-500 hover:from-indigo-400 hover:to-violet-400 text-white text-xs font-extrabold rounded-xl flex items-center gap-1.5 shadow-md"
            >
              <Sparkles className="w-4 h-4" /> Nạp tự động PDF Đề thi
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setShowDrillBuilder((v) => !v);
              setShowAutoScanner(false);
              setShowCreateForm(false);
            }}
            className="px-4 py-2.5 bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-extrabold rounded-xl flex items-center gap-1.5 shadow-sm"
          >
            <SlidersHorizontal className="w-4 h-4" /> Luyện theo chuyên đề
          </button>
          {mockExamAttempts.length > 0 && (
            <button
              type="button"
              onClick={() => setShowHistory((v) => !v)}
              className="px-3.5 py-2.5 bg-white/10 hover:bg-white/20 text-white text-xs font-bold rounded-xl flex items-center gap-1.5"
            >
              <History className="w-4 h-4" /> Lịch sử ({mockExamAttempts.length})
            </button>
          )}
          {isAdmin && (
            <button
              type="button"
              onClick={() => {
                setShowCreateForm((v) => !v);
                setShowAutoScanner(false);
              }}
              className="px-3.5 py-2.5 bg-white/10 hover:bg-white/20 text-white text-xs font-bold rounded-xl flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" /> Tạo thủ công
            </button>
          )}
        </div>
      </div>

      {/* Resume Unfinished Exam Draft Banner */}
      {savedDraftInfo && (
        <div className="bg-amber-50 dark:bg-amber-950/40 border-2 border-amber-400 dark:border-amber-700 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs space-y-0.5">
            <p className="font-extrabold text-amber-950 dark:text-amber-100">
              ⏱️ Đang có bài thi làm dở: {savedDraftInfo.exam.title_de}
            </p>
            <p className="text-amber-800 dark:text-amber-300">
              Còn lại {formatClock(savedDraftInfo.secondsLeft)} · Đã làm {Object.keys(savedDraftInfo.answers || {}).length}/{savedDraftInfo.questions.length} câu
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                localStorage.removeItem(EXAM_DRAFT_KEY);
                setSavedDraftInfo(null);
              }}
              className="px-3 py-1.5 rounded-lg text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-white/60"
            >
              Bỏ nháp
            </button>
            <button
              type="button"
              onClick={handleResumeSavedDraft}
              className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-extrabold inline-flex items-center gap-1.5"
            >
              <Play className="w-3.5 h-3.5" /> Làm tiếp ngay
            </button>
          </div>
        </div>
      )}

      {/* ==================== AUTO-SCANNER PANEL (DROP 1 OR MULTIPLE EXAM PDFs!) ==================== */}
      {isAdmin && showAutoScanner && (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border-2 border-indigo-400 dark:border-indigo-700 p-5 sm:p-6 space-y-4 shadow-md">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-indigo-500" />
                Nạp tự động PDF Đề thi IHK (Kéo thả 1 hoặc hàng loạt 15 đề cũ)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Tự đọc bìa đề → nhận diện <strong>Zwischenprüfung / AP1 / AP2</strong>, năm thi, <strong>thời gian đếm ngược chuẩn</strong> (VD: 120 phút), điều luật phòng thi, hồ sơ công ty, tự khớp 100% bảng <strong>Lösungen</strong> cuối file và chụp kèm hình <strong>Kontoauszug / Symbole</strong>!
              </p>
            </div>
            {!autoScanning && (
              <button type="button" onClick={() => setShowAutoScanner(false)} className="p-1.5 text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            )}
          </div>

          {/* Dropzone */}
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (!autoScanning && e.dataTransfer.files?.length) handleAutoScanExamPdfs(e.dataTransfer.files);
            }}
            onClick={() => !autoScanning && autoPdfInputRef.current?.click()}
            className={`border-2 border-dashed rounded-2xl p-7 text-center transition space-y-2.5 ${
              autoScanning
                ? 'border-indigo-300 bg-indigo-50/40 dark:bg-indigo-950/20 cursor-wait'
                : 'border-indigo-300 dark:border-indigo-700 bg-indigo-50/50 dark:bg-indigo-950/30 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 cursor-pointer'
            }`}
          >
            <input
              ref={autoPdfInputRef}
              type="file"
              accept="application/pdf,.pdf"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) handleAutoScanExamPdfs(e.target.files);
                e.target.value = '';
              }}
            />
            {autoScanning ? (
              <Loader2 className="w-10 h-10 animate-spin text-indigo-600 mx-auto" />
            ) : (
              <div className="w-12 h-12 rounded-2xl bg-indigo-600 text-white flex items-center justify-center mx-auto shadow">
                <Upload className="w-6 h-6" />
              </div>
            )}
            <p className="text-sm font-extrabold text-slate-900 dark:text-white">
              {autoScanning
                ? `Đang xử lý file ${scanProgress.fileIdx}/${scanProgress.fileTotal} (${scanProgress.pct}%)`
                : 'Kéo thả 1 hoặc NHIỀU file PDF đề thi vào đây (VD: ZP-Frühjahr 2011.pdf, ZW_Herbst_08.pdf...)'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {autoScanning ? scanStatus : 'Hỗ trợ cả PDF chữ điện tử lẫn PDF scan cũ · Tự bỏ trang trống & câu khảo sát thừa cuối đề'}
            </p>
            {autoScanning && (
              <div className="max-w-md mx-auto pt-2 space-y-2">
                <div className="h-2.5 bg-white dark:bg-slate-800 rounded-full overflow-hidden border border-indigo-200 dark:border-indigo-800">
                  <div
                    className="h-full bg-gradient-to-r from-indigo-600 to-emerald-500 transition-all duration-300"
                    style={{ width: `${Math.max(5, scanProgress.pct)}%` }}
                  />
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    scanAbortRef.current = true;
                    setScanAbort(true);
                  }}
                  disabled={scanAbort}
                  className="px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold"
                >
                  {scanAbort ? 'Đang dừng an toàn...' : 'Tạm dừng'}
                </button>
              </div>
            )}
          </div>

          {/* Optional Separate Solution PDF (only if a PDF doesn't include Lösungen at the end) */}
          {!autoScanning && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs">
              <span className="text-slate-600 dark:text-slate-300">
                {separateSolFileText
                  ? '✓ Đã nạp sẵn file đáp án rời (sẽ tự ghép vào đề sắp thả lên)'
                  : 'File PDF đã có trang Lösungen ở cuối thì cứ thả thẳng! Nếu đề có file đáp án tách riêng, bấm nút bên phải trước:'}
              </span>
              <div className="flex items-center gap-2">
                <input
                  ref={separateSolInputRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.[0]) handlePickSeparateSolutionPdf(e.target.files[0]);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => separateSolInputRef.current?.click()}
                  className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs font-bold hover:border-indigo-400"
                >
                  + Đính kèm PDF đáp án rời (nếu có)
                </button>
                {separateSolFileText && (
                  <button type="button" onClick={() => setSeparateSolFileText('')} className="text-rose-500 font-bold">
                    Xóa
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Live Scan Log */}
          {scanLog.length > 0 && (
            <div className="max-h-44 overflow-y-auto p-3.5 rounded-2xl bg-slate-900 text-slate-100 font-mono text-[11px] space-y-1">
              {scanLog.map((lg, i) => (
                <div
                  key={i}
                  className={
                    lg.kind === 'success' ? 'text-emerald-300' : lg.kind === 'error' ? 'text-rose-300' : 'text-slate-300'
                  }
                >
                  <span className="text-slate-500 mr-2">[{lg.at}]</span>
                  {lg.msg}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ==================== CROSS-EXAM TOPIC / FORMAT DRILL BUILDER ==================== */}
      {showDrillBuilder && (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border-2 border-emerald-300 dark:border-emerald-800 p-5 space-y-4 shadow-sm">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-emerald-600" />
              Tạo đề luyện chuyên đề tổng hợp (rút từ toàn bộ đề cũ hoặc bài học)
            </h2>
            <button type="button" onClick={() => setShowDrillBuilder(false)} className="text-xs text-slate-400 hover:text-slate-600">
              Đóng
            </button>
          </div>

          <div className="flex gap-2 text-xs">
            <button
              type="button"
              onClick={() => setDrillSource('past_exams')}
              className={`px-3.5 py-2 rounded-xl font-bold border ${
                drillSource === 'past_exams'
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              }`}
            >
              Rút từ Kho Đề Cũ IHK ({mockExamQuestions.length} câu)
            </button>
            <button
              type="button"
              onClick={() => setDrillSource('lessons')}
              className={`px-3.5 py-2 rounded-xl font-bold border ${
                drillSource === 'lessons'
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
              }`}
            >
              Rút từ Bài Test các môn ({allQuizQuestions.length} câu)
            </button>
          </div>

          {drillSource === 'past_exams' ? (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <p className="text-[11px] font-bold text-slate-500">Chọn chuyên đề IHK (bỏ trống = lấy tất cả):</p>
                <div className="flex flex-wrap gap-1.5">
                  {IHK_TOPICS.map((t) => {
                    const cnt = examTopicCounts[t] || 0;
                    const active = drillTopics.includes(t);
                    return (
                      <button
                        key={t}
                        type="button"
                        disabled={cnt === 0}
                        onClick={() =>
                          setDrillTopics((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]))
                        }
                        className={`px-2.5 py-1.5 rounded-xl text-xs font-bold border transition disabled:opacity-35 ${
                          active
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        {t} ({cnt})
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <p className="text-[11px] font-bold text-slate-500">Lọc theo dạng câu hỏi (tùy chọn):</p>
                <div className="flex flex-wrap gap-1.5">
                  {Object.entries(INTERACTIVE_TYPE_META).map(([key, meta]) => {
                    const cnt = examTypeCountsGlobal[key] || 0;
                    const active = drillTypes.includes(key);
                    return (
                      <button
                        key={key}
                        type="button"
                        disabled={cnt === 0}
                        onClick={() =>
                          setDrillTypes((prev) => (prev.includes(key) ? prev.filter((x) => x !== key) : [...prev, key]))
                        }
                        className={`px-2.5 py-1.5 rounded-xl text-xs font-bold border transition disabled:opacity-35 ${
                          active
                            ? 'bg-indigo-600 text-white border-indigo-600'
                            : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        {meta.short} ({cnt})
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {subjects.map((sub) => {
                const active = drillSubjectIds.includes(sub.id);
                return (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() =>
                      setDrillSubjectIds((prev) => (prev.includes(sub.id) ? prev.filter((id) => id !== sub.id) : [...prev, sub.id]))
                    }
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold border ${
                      active
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {sub.title_de.split('·')[0].trim()}
                  </button>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3 text-xs pt-1">
            <label className="flex items-center gap-1.5 font-bold">
              Số câu:
              <input
                type="number"
                min={3}
                max={60}
                value={drillCount}
                onChange={(e) => setDrillCount(e.target.value)}
                className="w-16 px-2 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg font-bold text-center"
              />
            </label>
            <label className="flex items-center gap-1.5 font-bold">
              Thời gian (phút):
              <input
                type="number"
                min={5}
                max={180}
                value={drillMinutes}
                onChange={(e) => setDrillMinutes(e.target.value)}
                className="w-16 px-2 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg font-bold text-center"
              />
            </label>
            <button
              type="button"
              onClick={handleStartCustomDrill}
              className="ml-auto px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold inline-flex items-center gap-1.5 shadow-sm"
            >
              <Shuffle className="w-4 h-4" /> Bắt đầu luyện ngay
            </button>
          </div>
        </div>
      )}

      {/* ==================== HISTORY PANEL ==================== */}
      {showHistory && mockExamAttempts.length > 0 && (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
              <History className="w-4 h-4 text-indigo-500" /> Lịch sử các lần thi thử ({mockExamAttempts.length})
            </h2>
            <button type="button" onClick={() => setShowHistory(false)} className="text-xs text-slate-400">
              Đóng
            </button>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-64 overflow-y-auto">
            {mockExamAttempts.slice(0, 20).map((att) => {
              const g = calcIhkGrade(att.score_percent);
              return (
                <div key={att.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <p className="font-bold text-slate-900 dark:text-white truncate">{att.exam_title}</p>
                    <p className="text-[11px] text-slate-400">
                      {new Date(att.created_at).toLocaleString('vi-VN')} · {att.earned_points}/{att.total_points} điểm
                    </p>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-xl font-black shrink-0 ${
                      att.score_percent >= 81
                        ? 'bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                        : att.score_percent >= 50
                        ? 'bg-amber-50 dark:bg-amber-950 text-amber-700 dark:text-amber-300'
                        : 'bg-rose-50 dark:bg-rose-950 text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    {att.score_percent}% · Note {g.note}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ==================== MANUAL CREATE EXAM FORM ==================== */}
      {isAdmin && showCreateForm && (
        <form
          onSubmit={handleCreateExamSubmit}
          className="bg-white dark:bg-slate-900 rounded-3xl border border-indigo-200 dark:border-indigo-800 p-5 space-y-3 shadow-sm"
        >
          <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">Tạo vỏ bộ đề thi thủ công</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              required
              value={newExam.title_de}
              onChange={(e) => setNewExam({ ...newExam, title_de: e.target.value })}
              placeholder="Tên đề tiếng Đức (VD: Zwischenprüfung Herbst 2011)"
              className="px-3.5 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl"
            />
            <input
              value={newExam.title_vn}
              onChange={(e) => setNewExam({ ...newExam, title_vn: e.target.value })}
              placeholder="Tên tiếng Việt"
              className="px-3.5 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl"
            />
            <select
              value={newExam.category}
              onChange={(e) => setNewExam({ ...newExam, category: e.target.value })}
              className="px-3.5 py-2 text-xs font-bold bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl"
            >
              {IHK_EXAM_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>{cat}</option>
              ))}
            </select>
            <div className="flex gap-2">
              <input
                value={newExam.year_label}
                onChange={(e) => setNewExam({ ...newExam, year_label: e.target.value })}
                placeholder="Nhãn năm (VD: ZP · Herbst 2011)"
                className="flex-1 px-3.5 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl"
              />
              <input
                type="number"
                value={newExam.duration_minutes}
                onChange={(e) => setNewExam({ ...newExam, duration_minutes: e.target.value })}
                placeholder="Phút"
                className="w-20 px-3 py-2 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-center font-bold"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowCreateForm(false)} className="px-4 py-2 text-xs font-bold text-slate-500">
              Hủy
            </button>
            <button type="submit" className="px-5 py-2 bg-indigo-600 text-white text-xs font-bold rounded-xl">
              Tạo bộ đề
            </button>
          </div>
        </form>
      )}

      {/* ==================== CATEGORY FILTER BAR & SEARCH ==================== */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setCategoryFilter('all')}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition ${
              categoryFilter === 'all'
                ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800'
            }`}
          >
            Tất cả ({categoryCounts.all})
          </button>
          {IHK_EXAM_CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(cat)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition ${
                categoryFilter === cat
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                  : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800'
              }`}
            >
              {cat} ({categoryCounts[cat] || 0})
            </button>
          ))}
        </div>

        <div className="relative sm:w-64">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={librarySearch}
            onChange={(e) => setLibrarySearch(e.target.value)}
            placeholder="Tìm năm thi (2011, 2008, 6522)..."
            className="w-full pl-8 pr-3 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </div>
      </div>

      {/* ==================== EXAM CARDS GRID ==================== */}
      {filteredExams.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-3xl border border-dashed border-slate-300 dark:border-slate-700 p-10 text-center space-y-3">
          <FileCheck2 className="w-10 h-10 text-indigo-400 mx-auto" />
          <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
            Chưa có bộ đề nào trong mục này.
          </p>
          {isAdmin && (
            <button
              type="button"
              onClick={() => setShowAutoScanner(true)}
              className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold rounded-xl inline-flex items-center gap-1.5"
            >
              <Upload className="w-4 h-4" /> Thả file PDF đề thi cũ vào ngay
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filteredExams.map((ex) => {
            const isImportingHere = importTargetExamId === ex.id;
            const qs = ex.questions;
            return (
              <div
                key={ex.id}
                className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-5 flex flex-col justify-between gap-4 shadow-sm hover:border-indigo-300 dark:hover:border-indigo-700 transition"
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                        {ex.meta.category}
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                        {ex.year_label}
                      </span>
                      {ex.meta.has_official_solutions && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                          ✓ Đáp án gốc IHK
                        </span>
                      )}
                    </div>
                    <span className="text-xs font-extrabold text-amber-600 dark:text-amber-400 inline-flex items-center gap-1">
                      <Timer className="w-3.5 h-3.5" /> {ex.duration_minutes}p · {qs.length} câu
                    </span>
                  </div>

                  <div>
                    <h3 className="text-base font-extrabold text-slate-900 dark:text-white leading-snug">{ex.title_de}</h3>
                    {showVn && ex.title_vn && (
                      <p className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 mt-0.5">{ex.title_vn}</p>
                    )}
                    {ex.meta.summary_vn && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">{ex.meta.summary_vn}</p>
                    )}
                  </div>

                  {/* Breakdown of Interactive Question Types */}
                  {qs.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {Object.entries(ex.typeCounts).map(([tKey, cnt]) => {
                        const tm = INTERACTIVE_TYPE_META[tKey];
                        if (!tm) return null;
                        return (
                          <span
                            key={tKey}
                            className={`px-2 py-0.5 rounded-lg text-[10px] font-bold border ${tm.badgeClass}`}
                          >
                            {cnt} {tm.short}
                          </span>
                        );
                      })}
                    </div>
                  )}

                  {ex.bestAttempt && (
                    <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold">
                      <Award className="w-3.5 h-3.5" />
                      Cao nhất: {ex.bestAttempt.score_percent}% (Note {calcIhkGrade(ex.bestAttempt.score_percent).note})
                    </div>
                  )}
                </div>

                {/* Manual Append Subpanel */}
                {isImportingHere && (
                  <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/80 border border-indigo-200 dark:border-indigo-800 space-y-2.5 text-xs">
                    <p className="font-extrabold text-indigo-700 dark:text-indigo-300">
                      Nạp thêm trang đề / dán đáp án bổ sung vào bộ đề này:
                    </p>
                    <input
                      ref={appendFileRef}
                      type="file"
                      accept="application/pdf,.pdf,image/*"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        handlePickAppendFiles(e.target.files);
                        e.target.value = '';
                      }}
                    />
                    <button
                      type="button"
                      disabled={importing}
                      onClick={() => appendFileRef.current?.click()}
                      className="w-full py-2 border-2 border-dashed border-indigo-300 dark:border-indigo-700 rounded-xl font-bold text-indigo-700 dark:text-indigo-300"
                    >
                      + Chọn file PDF hoặc ảnh đề thi ({importImages.length} ảnh)
                    </button>
                    <textarea
                      rows={3}
                      value={importText}
                      onChange={(e) => setImportText(e.target.value)}
                      placeholder="Hoặc dán văn bản đề thi..."
                      className="w-full p-2.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl"
                    />
                    <textarea
                      rows={2}
                      value={importSolutionText}
                      onChange={(e) => setImportSolutionText(e.target.value)}
                      placeholder="Dán đáp án mẫu / Lösungsschlüssel (nếu có)..."
                      className="w-full p-2.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl"
                    />
                    {importStatus && <p className="text-indigo-600 font-bold">{importStatus}</p>}
                    {importError && <p className="text-rose-600 font-bold">{importError}</p>}
                    <div className="flex justify-end gap-2">
                      <button type="button" onClick={() => setImportTargetExamId(null)} className="px-3 py-1.5 font-bold text-slate-500">
                        Đóng
                      </button>
                      <button
                        type="button"
                        disabled={importing}
                        onClick={() => handleImportAppendSubmit(ex)}
                        className="px-4 py-1.5 bg-indigo-600 text-white font-bold rounded-xl inline-flex items-center gap-1"
                      >
                        {importing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        Quét & Nạp thêm
                      </button>
                    </div>
                  </div>
                )}

                {/* Card Action Footer */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-1.5">
                    {isAdmin && (
                      <>
                        <button
                          type="button"
                          onClick={() => setImportTargetExamId(isImportingHere ? null : ex.id)}
                          className="px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 text-slate-600 dark:text-slate-300 text-[11px] font-bold"
                        >
                          + Bổ sung câu
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteExam(ex.id, ex.title_de)}
                          title="Xóa bộ đề này"
                          className="p-1.5 text-slate-400 hover:text-rose-600 rounded-lg"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-2 ml-auto">
                    <button
                      type="button"
                      disabled={qs.length === 0}
                      onClick={() => startExamSession(ex, qs, 'practice')}
                      className="px-3.5 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/70 hover:bg-emerald-100 disabled:opacity-40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-xs font-extrabold"
                    >
                      🎯 Luyện từng câu
                    </button>
                    <button
                      type="button"
                      disabled={qs.length === 0}
                      onClick={() => startExamSession(ex, qs, 'strict')}
                      className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-xs font-extrabold inline-flex items-center gap-1.5 shadow-sm"
                    >
                      <Play className="w-3.5 h-3.5" /> Thi thật ({ex.duration_minutes}p)
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
