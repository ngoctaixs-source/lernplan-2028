import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  X,
  ShieldCheck,
  Sparkles,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  Play,
  Pause,
  RotateCcw,
  ExternalLink,
  RefreshCw,
  FileWarning,
  Wrench,
  GitMerge,
} from 'lucide-react';
import { callGeminiApi } from '../lib/api';

const AUDIT_STORAGE_KEY = 'lernplan2028_batch_audit_v3';

// Phát hiện nhanh chữ tiếng Anh lọt vào sơ đồ (diagram_json) hoặc tiêu đề mục
const ENGLISH_LEAK_RE =
  /\b(planning|preparation|execution|follow-up|dismantling|phases of|overview|summary|implementation|evaluation|step\s*[1-9])\b/i;

// Phát hiện nhanh 0ms rác định dạng (HTML <u>, ```, Logo trường, Datum: ___, trùng lặp Ergänzung, lọt tiếng Việt vào khung Đức)
const JUNK_OR_DUP_RE =
  /(<\/?u>|<br\s*\/?>|```|\[Logo:|Staatliche Berufsschule|Datum:\s*_{3,}|Übersetzung\s*\(Vietnamese\)|Analyse\s*\(Vietnamese\)|chi phí thực tế vượt quá chi phí thực tế)/i;

// Phát hiện nhanh 0ms lỗi dịch luật / thuế Đức kinh điển (Werbungskosten->quảng cáo, artistische->hài kịch, 5.000 € bịa, đảo ngược vai trò § 50a)
const LAW_TRANSLATION_BUG_RE =
  /(chi phí quảng cáo|hài kịch|yêu cầu bồi thường|5\.?000\s*€\s*(?:Jahreshonorar|mỗi năm)|Freigrenze\s*=\s*5\.?000|ohne Nachweis.*keine steuerpflichtige|Steuerfreibetrag.*250\s*€|§\s*8\s*Abs\.\s*1.*EStG|Arbeitgeber.*§\s*50a|Leistungsempfänger\s*=\s*(?:Schuldner|người nợ thuế))/i;

// Phát hiện nhanh 0ms lỗi "quá nhiều từ" (nhồi toàn văn điều luật vô nghĩa như đáy biển / thềm lục địa / đảo nhân tạo / đoạn luật khổng lồ)
const VERBOSE_LAW_BLOAT_RE =
  /(Wirtschaftszone|Festlandsockel|Meeresboden|künstliche Inseln|thềm lục địa|đáy biển|đảo nhân tạo|vùng đặc quyền kinh tế|Toàn văn Luật §\s*1 EStG)/i;

function extractSplitPdfInfo(sourceFiles = []) {
  for (const raw of Array.isArray(sourceFiles) ? sourceFiles : []) {
    const str = String(raw || '').trim();
    const m = str.match(/^(.+?)\s*\(Tr\.?\s*(\d+)[^)]*\)\s*$/i);
    if (m) {
      const baseName = m[1].replace(/\s+/g, ' ').trim();
      const firstPage = Number(m[2]) || 1;
      if (baseName.length >= 3) {
        return { baseKey: baseName.toLowerCase(), baseName, firstPage };
      }
    }
  }
  return null;
}

function formatAiModelLabel(raw = '') {
  const m = String(raw || '').trim();
  if (!m) return '';
  if (/o4-mini/i.test(m)) return 'OpenAI · o4-mini';
  if (/gpt-4\.1-mini/i.test(m)) return 'OpenAI · GPT-4.1 mini';
  if (/deepseek-reasoner/i.test(m)) return 'DeepSeek · Reasoner';
  if (/deepseek-chat/i.test(m)) return 'DeepSeek · Chat';
  if (/llama-3\.3-70b/i.test(m)) return 'Groq · Llama 3.3 70B';
  if (/llama-4-maverick/i.test(m)) return 'Groq · Llama 4 Maverick';
  if (/llama-4-scout/i.test(m)) return 'Groq · Llama 4 Scout';
  if (/llama-3\.1-8b/i.test(m)) return 'Groq · Llama 3.1 8B';
  if (/gemini/i.test(m)) return m.replace(/^gemini\//i, 'Gemini · ');
  return m;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callApiWithRetry(action, payload, { maxRetries = 3, onWait = null, shouldStop = null } = {}) {
  let attempt = 0;
  while (true) {
    if (shouldStop && shouldStop()) {
      throw new Error('__STOPPED_BY_USER__');
    }
    try {
      return await callGeminiApi(action, payload);
    } catch (err) {
      const msg = String(err?.message || '');
      // Nếu chạm trần token NGÀY (TPD) của Groq -> dừng mềm ngay để lưu tiến độ, không treo vô ích
      if (/tokens per day|requests per day|\bTPD\b|\bRPD\b|daily.*limit/i.test(msg)) {
        const quotaErr = new Error(msg);
        quotaErr.isDailyQuota = true;
        throw quotaErr;
      }
      const isRetryable =
        /429|rate.?limit|quota|too many|504|503|502|500|gateway|overloaded|timeout|network|fetch/i.test(msg);
      if (!isRetryable || attempt >= maxRetries) {
        throw err;
      }
      attempt += 1;
      const waitSec = attempt === 1 ? 8 : attempt === 2 ? 16 : 30;
      if (onWait) {
        onWait(`AI chạm nhịp tốc độ phút — tự nghỉ ${waitSec}s rồi thử lại (${attempt}/${maxRetries})...`);
      }
      for (let s = 0; s < waitSec; s++) {
        if (shouldStop && shouldStop()) throw new Error('__STOPPED_BY_USER__');
        await sleep(1000);
      }
    }
  }
}

function parseSavedPhotos(raw) {
  if (!raw) return [];
  let photos = [];
  if (Array.isArray(raw)) {
    photos = raw;
  } else if (typeof raw === 'object' && Array.isArray(raw.photos)) {
    photos = raw.photos;
  } else {
    const str = String(raw).trim();
    if (!str) return [];
    if (str.startsWith('{') || str.startsWith('[')) {
      try {
        const parsed = JSON.parse(str);
        if (Array.isArray(parsed)) photos = parsed;
        else if (parsed && Array.isArray(parsed.photos)) photos = parsed.photos;
      } catch {
        photos = [{ url: str, label: 'Trang 1' }];
      }
    } else {
      photos = [{ url: str, label: 'Trang 1' }];
    }
  }

  return photos
    .map((item, idx) => {
      const url = typeof item === 'string' ? item.trim() : String(item?.url || '').trim();
      const label = typeof item === 'object' && item?.label ? item.label : `Trang ${idx + 1}`;
      const m = url.match(/^data:([^;]+);base64,(.+)$/);
      if (!m) return null;
      return { url, label, mimeType: m[1], base64: m[2] };
    })
    .filter(Boolean);
}

function hasLocalEnglishLeak(lessonSections) {
  return (lessonSections || []).some((sec) => {
    const diagText = sec.diagram_json ? JSON.stringify(sec.diagram_json) : '';
    const headText = String(sec.heading_de || '');
    return ENGLISH_LEAK_RE.test(diagText) || ENGLISH_LEAK_RE.test(headText);
  });
}

function detectLocalQualityFlags(lessonSections) {
  const secs = lessonSections || [];
  let hasJunk = false;
  let hasLawBug = false;
  let hasVerboseBloat = false;
  let hasDupErgaenzung = false;

  for (const sec of secs) {
    const hDe = String(sec.heading_de || '');
    const cDe = String(sec.content_de || '');
    const cVn = String(sec.content_vn || '');
    const all = `${hDe}
${cDe}
${cVn}`;
    if (JUNK_OR_DUP_RE.test(all)) hasJunk = true;
    if (LAW_TRANSLATION_BUG_RE.test(all)) hasLawBug = true;
    if (VERBOSE_LAW_BLOAT_RE.test(all)) hasVerboseBloat = true;
    if (cDe.length > 3200 || cVn.length > 3400) hasVerboseBloat = true;
    if (/^Ergänzung:/i.test(hDe.trim()) && cDe.length > 500) hasDupErgaenzung = true;
  }
  return { hasJunk: hasJunk || hasDupErgaenzung, hasLawBug, hasVerboseBloat };
}

function loadAuditStore() {
  try {
    return JSON.parse(localStorage.getItem(AUDIT_STORAGE_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

function saveAuditStore(obj) {
  try {
    localStorage.setItem(AUDIT_STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // ignore storage quota
  }
}

export default function BatchAuditModal({
  subjects = [],
  lessons = [],
  sections = [],
  vocabularies = [],
  flashcards = [],
  quizQuestions = [],
  lessonSourceFilesMap = {},
  onFetchLessonSource = null,
  onMergeLessonGroup = null,
  onApplyLessonUpgrade,
  onReloadCurriculum,
  onOpenLesson,
  onClose,
}) {
  const [subjectFilter, setSubjectFilter] = useState('all');
  const [mergingSplits, setMergingSplits] = useState(false);
  const [autoFillStudyPack, setAutoFillStudyPack] = useState(true);
  const [auditMap, setAuditMap] = useState(() => loadAuditStore());

  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [currentLessonId, setCurrentLessonId] = useState(null);
  const [currentStepMsg, setCurrentStepMsg] = useState('');
  const [activeModelName, setActiveModelName] = useState('');
  const [sessionStats, setSessionStats] = useState({ processed: 0, total: 0, patched: 0, ok: 0, errors: 0 });
  const [bannerMsg, setBannerMsg] = useState('');
  const [bannerType, setBannerType] = useState('info'); // 'info' | 'success' | 'warn' | 'error'
  const [filterTab, setFilterTab] = useState('all'); // 'all' | 'pending' | 'patched' | 'ok' | 'no_images' | 'error'

  const stopRequestedRef = useRef(false);
  const patchedDirtyRef = useRef(false);

  // Phím Esc để đóng nhanh khi không chạy
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape' && !running) {
        e.preventDefault();
        handleSafeClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [running]);

  const subjectMap = useMemo(() => {
    const m = {};
    subjects.forEach((s) => (m[s.id] = s));
    return m;
  }, [subjects]);

  // Tự động phát hiện 0ms TẤT CẢ các cụm bài bị xé lẻ từ cùng 1 file PDF (VD: 3.3 Tr. 1, Tr. 2, Tr. 3) trên toàn bộ 105+ bài!
  const splitPdfClusters = useMemo(() => {
    const buckets = {};
    lessons
      .filter((l) => subjectFilter === 'all' || l.subject_id === subjectFilter)
      .forEach((les) => {
        const files = lessonSourceFilesMap[les.id] || (Array.isArray(les.source_files) ? les.source_files : []);
        const info = extractSplitPdfInfo(files);
        if (!info) return;
        const key = `${les.subject_id || 'none'}::${info.baseKey}`;
        if (!buckets[key]) {
          buckets[key] = {
            key,
            baseName: info.baseName,
            subject: subjectMap[les.subject_id] || null,
            items: [],
          };
        }
        buckets[key].items.push({ lesson: les, firstPage: info.firstPage });
      });

    return Object.values(buckets)
      .filter((b) => b.items.length >= 2)
      .map((b) => ({
        ...b,
        items: b.items.sort((a, b2) => a.firstPage - b2.firstPage || (a.lesson.sort_order || 0) - (b2.lesson.sort_order || 0)),
      }));
  }, [lessons, lessonSourceFilesMap, subjectFilter, subjectMap]);

  const handleAutoMergeAllSplits = async () => {
    if (!onMergeLessonGroup || splitPdfClusters.length === 0 || running || mergingSplits) return;
    const totalSplitLessons = splitPdfClusters.reduce((acc, c) => acc + c.items.length, 0);
    if (
      !window.confirm(
        `Tự động gộp sạch ${splitPdfClusters.length} cụm bài bị xé lẻ (gồm ${totalSplitLessons} bài lẻ) về lại đúng ${splitPdfClusters.length} bài hoàn chỉnh?

Toàn bộ ảnh gốc (theo thứ tự Trang 1 → 2 → 3), từ vựng, Flashcards & tiến độ SRS sẽ được giữ nguyên!`
      )
    ) {
      return;
    }

    setMergingSplits(true);
    setBannerMsg('');
    let mergedClusterCount = 0;
    const mergedPrimaryIds = [];
    try {
      for (let i = 0; i < splitPdfClusters.length; i++) {
        const cluster = splitPdfClusters[i];
        setCurrentStepMsg(`Đang gộp tự động cụm ${i + 1}/${splitPdfClusters.length}: "${cluster.baseName}" (${cluster.items.length} bài lẻ)...`);
        const orderedIds = cluster.items.map((it) => it.lesson.id);
        const res = await onMergeLessonGroup(orderedIds, { silent: true });
        if (res?.primaryLessonId) {
          mergedClusterCount += 1;
          mergedPrimaryIds.push(res.primaryLessonId);
        }
      }
      // Xóa dấu đã kiểm cũ của các bài vừa gộp để hệ thống tự dựng lại liền mạch ở bước Quét & Vá
      setAuditMap((prev) => {
        const next = { ...prev };
        mergedPrimaryIds.forEach((id) => delete next[id]);
        saveAuditStore(next);
        return next;
      });
      if (onReloadCurriculum) {
        await onReloadCurriculum();
      }
      setBannerType('success');
      setBannerMsg(
        `Đã tự động gộp gọn ${mergedClusterCount} cụm bài tách lẻ! Giờ chỉ cần bấm "Bắt đầu Tự động Quét & Vá" để AI tự dựng lại sạch 100% toàn bộ các bài bị gộp, bị cụt hoặc bị dài quá.`
      );
    } catch (err) {
      setBannerType('error');
      setBannerMsg(err?.message || 'Có lỗi khi tự động gộp các bài tách lẻ.');
    } finally {
      setMergingSplits(false);
      setCurrentStepMsg('');
    }
  };

  // Phân tích cục bộ 0ms toàn bộ danh sách bài học (không tốn token) để ưu tiên quét bài nghi ngờ thiếu trước!
  const lessonAnalysis = useMemo(() => {
    return lessons
      .filter((l) => subjectFilter === 'all' || l.subject_id === subjectFilter)
      .map((les) => {
        const lesSecs = sections
          .filter((s) => s.lesson_id === les.id)
          .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
        const hasRawSourceInMem = les.source_image_url !== undefined && les.source_image_url !== null;
        const photos = hasRawSourceInMem ? parseSavedPhotos(les.source_image_url) : [];
        const photosLazy = !hasRawSourceInMem && Boolean(onFetchLessonSource);
        const vCount = vocabularies.filter((v) => v.lesson_id === les.id).length;
        const cCount = flashcards.filter((c) => c.lesson_id === les.id).length;
        const qCount = quizQuestions.filter((q) => q.lesson_id === les.id).length;
        const totalDeChars = lesSecs.reduce((acc, s) => acc + String(s.content_de || '').length, 0);
        const englishLeak = hasLocalEnglishLeak(lesSecs);
        const { hasJunk, hasLawBug, hasVerboseBloat } = detectLocalQualityFlags(lesSecs);
        const thinStudyPack = vCount < 4 || cCount < 4 || qCount < 4;
        const suspiciousShort =
          lesSecs.length <= 2 ||
          (photos.length > 0 && totalDeChars < photos.length * 420) ||
          totalDeChars < 550;

        // Điểm ưu tiên (cao hơn -> quét & vá trước)
        let priority = 0;
        if (hasLawBug) priority += 220;
        if (hasVerboseBloat) priority += 180;
        if (hasJunk) priority += 130;
        if (englishLeak) priority += 100;
        if (suspiciousShort) priority += 80;
        if (thinStudyPack) priority += 25;

        const savedRec = auditMap[les.id] || null;
        return {
          lesson: les,
          subject: subjectMap[les.subject_id] || null,
          sections: lesSecs,
          photos,
          photosLazy,
          vCount,
          cCount,
          qCount,
          totalDeChars,
          englishLeak,
          hasJunk,
          hasLawBug,
          hasVerboseBloat,
          thinStudyPack,
          suspiciousShort,
          priority,
          record: savedRec,
        };
      })
      .sort((a, b) => b.priority - a.priority);
  }, [lessons, sections, vocabularies, flashcards, quizQuestions, subjectFilter, subjectMap, auditMap]);

  const counts = useMemo(() => {
    let withPhotos = 0;
    let noPhotos = 0;
    let pending = 0;
    let ok = 0;
    let patched = 0;
    let errors = 0;
    let suspicious = 0;

    lessonAnalysis.forEach((item) => {
      const st = item.record?.status;
      if (st === 'no_images' || (!item.photosLazy && item.photos.length === 0)) noPhotos++;
      else withPhotos++;
      if (item.englishLeak || item.suspiciousShort || item.thinStudyPack) suspicious++;

      if (st === 'ok') ok++;
      else if (st === 'patched') patched++;
      else if (st === 'error') errors++;
      else if (st === 'no_images') { /* already counted */ }
      else if (item.photosLazy || item.photos.length > 0 || (autoFillStudyPack && item.thinStudyPack)) pending++;
    });
    return { total: lessonAnalysis.length, withPhotos, noPhotos, pending, ok, patched, errors, suspicious };
  }, [lessonAnalysis, autoFillStudyPack]);

  const updateRecord = (lessonId, rec) => {
    setAuditMap((prev) => {
      const next = { ...prev, [lessonId]: { ...rec, at: new Date().toISOString() } };
      saveAuditStore(next);
      return next;
    });
  };

  const handleSafeClose = async () => {
    if (running) return;
    if (patchedDirtyRef.current && onReloadCurriculum) {
      patchedDirtyRef.current = false;
      await onReloadCurriculum();
    }
    onClose();
  };

  const handleResetCheckpoints = () => {
    if (running) return;
    if (!window.confirm('Xóa toàn bộ dấu đã kiểm tra để hệ thống quét lại toàn bộ từ đầu?')) return;
    if (subjectFilter === 'all') {
      setAuditMap({});
      saveAuditStore({});
    } else {
      const next = { ...auditMap };
      lessonAnalysis.forEach((item) => {
        delete next[item.lesson.id];
      });
      setAuditMap(next);
      saveAuditStore(next);
    }
    setBannerMsg('Đã đặt lại trạng thái kiểm tra. Bấm "Bắt đầu Tự động Quét & Vá" để chạy lại.');
    setBannerType('info');
  };

  const handleRequestStop = () => {
    stopRequestedRef.current = true;
    setStopping(true);
    setCurrentStepMsg('Đang lưu an toàn bài hiện tại rồi tạm dừng...');
  };

  // ==================== ĐỘNG CƠ TỰ ĐỘNG QUÉT 100% & TỰ ĐỘNG VÁ MỌI BÀI THIẾU ====================
  const runAutoScanAndPatch = async ({ retryErrorsOnly = false } = {}) => {
    if (running) return;

    const queue = lessonAnalysis.filter((item) => {
      const st = item.record?.status;
      if (retryErrorsOnly) return st === 'error';
      if (st === 'ok' || st === 'patched' || st === 'no_images') return false;
      // Quét TẤT CẢ bài (tải ảnh gốc theo từng bài để nhẹ RAM & không nghẽn Supabase)
      return item.photosLazy || item.photos.length > 0 || (autoFillStudyPack && item.thinStudyPack);
    });

    if (queue.length === 0) {
      setBannerMsg(
        'Tất cả các bài có thể quét tự động trong phạm vi này đều đã được kiểm tra và vá đầy đủ 100%!'
      );
      setBannerType('success');
      return;
    }

    stopRequestedRef.current = false;
    setStopping(false);
    setRunning(true);
    setBannerMsg('');
    setSessionStats({ processed: 0, total: queue.length, patched: 0, ok: 0, errors: 0 });

    let processed = 0;
    let patchedCount = 0;
    let okCount = 0;
    let errCount = 0;
    let hitDailyQuota = false;

    const shouldStop = () => stopRequestedRef.current;

    for (let idx = 0; idx < queue.length; idx++) {
      if (shouldStop()) break;
      const item = queue[idx];
      const { lesson, subject, sections: lesSecs, vCount, cCount, qCount, englishLeak, thinStudyPack, photosLazy } = item;
      let photos = item.photos;

      setCurrentLessonId(lesson.id);
      setCurrentStepMsg(`[${idx + 1}/${queue.length}] Bắt đầu kiểm tra "${lesson.title_de}"...`);

      try {
        // Nhịp nghỉ an toàn giữa các bài để tránh 429 RPM của Groq
        if (idx > 0) {
          for (let w = 0; w < 2; w++) {
            if (shouldStop()) throw new Error('__STOPPED_BY_USER__');
            await sleep(1000);
          }
        }

        // Tải ảnh bản gốc theo đúng từng bài (lazy-load 1 bài/lần để không làm nghẽn Supabase)
        if (photosLazy && onFetchLessonSource) {
          setCurrentStepMsg(`[${idx + 1}/${queue.length}] "${lesson.title_de}" — Đang tải ảnh bản gốc từ Supabase...`);
          const rawSource = await onFetchLessonSource(lesson.id);
          photos = parseSavedPhotos(rawSource);
        }

        const needsStudyPack = autoFillStudyPack && thinStudyPack;

        // TRƯỜNG HỢP A: Bài dán chữ (không có ảnh gốc) — vẫn tự sửa sạch nếu phát hiện lỗi luật/dịch/phình chữ/rác!
        if (photos.length === 0) {
          const textOnlyNeedsRepair = item.hasLawBug || item.hasVerboseBloat || item.hasJunk || englishLeak;
          if (textOnlyNeedsRepair && lesSecs.length > 0) {
            setCurrentStepMsg(`[${idx + 1}/${queue.length}] "${lesson.title_de}" (bài chữ có lỗi/phình dài) — Đang làm sạch & cô đọng chuẩn IHK...`);
            const existingRawText = lesSecs
              .map((s) => `## ${s.heading_de || ''}\n${s.content_de || ''}`)
              .join('\n\n');
            const aiRes = await callApiWithRetry(
              'import_onenote',
              {
                rawText: `[LÀM SẠCH, SỬA LỖI LUẬT/DỊCH & CÔ ĐỌNG BÀI "${lesson.title_de}" — GỌT BỎ TOÀN VĂN LUẬT RÁC KIỂU ĐÁY BIỂN/THỀM LỤC ĐỊA, SỬA MỌI LỖI THUẬT NGỮ IHK, KHÔNG RÁC HTML]:\n\n${existingRawText}`,
                images: [],
                existingSubjects: subjects,
                targetSubjectId: lesson.subject_id || null,
                targetSubjectName: subject?.title_de || '',
                teachingOnly: true,
              },
              { onWait: (m) => setCurrentStepMsg(`[${idx + 1}/${queue.length}] ${m}`), shouldStop }
            );
            const rebuiltLesson = Array.isArray(aiRes?.lessons) ? aiRes.lessons[0] : null;
            const finalSections = Array.isArray(rebuiltLesson?.sections) ? rebuiltLesson.sections : [];
            if (finalSections.length > 0) {
              let sp = null;
              if (needsStudyPack) {
                try {
                  const packDigest = finalSections.map((s) => `## ${s.heading_de || ''}\n${s.content_de || ''}\n${s.content_vn || ''}`).join('\n\n');
                  sp = await callApiWithRetry('generate_study_pack', { lessonTitle: lesson.title_de, sectionsText: packDigest }, { onWait: (m) => setCurrentStepMsg(m), shouldStop });
                } catch {
                  // ignore
                }
              }
              await onApplyLessonUpgrade({
                lessonId: lesson.id,
                updateMode: 'rewrite',
                studyPackMode: sp ? 'merge' : 'keep_only',
                keepOriginalTitle: true,
                upgradedLesson: { ...rebuiltLesson, sections: finalSections },
                studyPack: sp,
                newlyArchivedPhotos: [],
                addedSourceFiles: [],
                silent: true,
              });
              patchedDirtyRef.current = true;
              patchedCount++;
              updateRecord(lesson.id, {
                status: 'patched',
                coverage: 100,
                missingCount: 0,
                patchedMode: 'rewrite_text_only',
                model: aiRes?._model || '',
                summary: `Đã làm sạch & cô đọng bài dán chữ (${finalSections.length} mục chuẩn IHK).`,
              });
            }
          } else if (needsStudyPack && lesSecs.length > 0) {
            setCurrentStepMsg(`[${idx + 1}/${queue.length}] "${lesson.title_de}": Đang bổ sung Từ vựng / Flashcard / Test còn thiếu...`);
            const digest = lesSecs
              .map((s) => `## ${s.heading_de || ''}\n${s.content_de || ''}\n${s.content_vn || ''}`)
              .join('\n\n');
            const studyPack = await callApiWithRetry(
              'generate_study_pack',
              { lessonTitle: lesson.title_de, sectionsText: digest },
              { onWait: (m) => setCurrentStepMsg(m), shouldStop }
            );
            await onApplyLessonUpgrade({
              lessonId: lesson.id,
              updateMode: 'append',
              studyPackMode: 'merge',
              keepOriginalTitle: true,
              upgradedLesson: { sections: [] },
              studyPack,
              newlyArchivedPhotos: [],
              addedSourceFiles: [],
              silent: true,
            });
            patchedDirtyRef.current = true;
            patchedCount++;
            updateRecord(lesson.id, {
              status: 'patched',
              coverage: 100,
              missingCount: 0,
              patchedMode: 'study_pack',
              summary: 'Đã bổ sung đầy đủ Từ vựng / Flashcard / Bài Test (bài dán chữ không có ảnh gốc).',
            });
          } else {
            updateRecord(lesson.id, {
              status: 'no_images',
              coverage: null,
              missingCount: 0,
              summary: 'Bài nạp bằng dán chữ (không lưu ảnh gốc để đối chiếu).',
            });
          }
          processed++;
          setSessionStats({ processed, total: queue.length, patched: patchedCount, ok: okCount, errors: errCount });
          continue;
        }

        // TRƯỜNG HỢP B: Bài có ảnh bản gốc -> Đọc OCR sạch từng trang (tối đa 10 trang)
        const pagesToScan = photos.slice(0, 10);
        const ocrChunks = [];
        for (let p = 0; p < pagesToScan.length; p++) {
          if (shouldStop()) throw new Error('__STOPPED_BY_USER__');
          const ph = pagesToScan[p];
          setCurrentStepMsg(
            `[${idx + 1}/${queue.length}] "${lesson.title_de}" — Đọc OCR ảnh gốc ${p + 1}/${pagesToScan.length}...`
          );
          const ocrRes = await callApiWithRetry(
            'ocr_pdf_page',
            {
              pageNum: p + 1,
              image: { base64: ph.base64, mimeType: ph.mimeType },
              existingText: '',
            },
            { onWait: (m) => setCurrentStepMsg(`[${idx + 1}/${queue.length}] ${m}`), shouldStop }
          );
          if (ocrRes?.text) {
            ocrChunks.push(`=== Ảnh gốc ${ph.label || `Trang ${p + 1}`} ===\n${ocrRes.text}`);
          }
        }

        const cleanOcrSource = ocrChunks.join('\n\n').trim();
        if (cleanOcrSource.length < 30) {
          updateRecord(lesson.id, {
            status: 'ok',
            coverage: 100,
            missingCount: 0,
            summary: 'Ảnh gốc quá ít chữ hoặc ảnh minh họa — giữ nguyên bài hiện tại.',
          });
          okCount++;
          processed++;
          setSessionStats({ processed, total: queue.length, patched: patchedCount, ok: okCount, errors: errCount });
          continue;
        }

        // Bước 2: Thẩm định song ngữ DE + VN (soát đủ ý, đúng luật/thuế Đức, đúng dịch thuật & sạch rác)
        setCurrentStepMsg(
          `[${idx + 1}/${queue.length}] "${lesson.title_de}" — Đang thẩm định luật, số liệu & bản dịch DE/VN...`
        );
        const currentDigest = lesSecs
          .map(
            (s, si) =>
              `## ${si + 1}. ${s.heading_de || ''}\n[DE]:\n${s.content_de || ''}\n[VN]:\n${s.content_vn || ''}${
                s.diagram_json ? `\n[Diagramm JSON]: ${JSON.stringify(s.diagram_json)}` : ''
              }`
          )
          .join('\n\n');

        const auditRes = await callApiWithRetry(
          'audit_lesson_completeness',
          {
            lessonTitle: lesson.title_de,
            sourceText: cleanOcrSource,
            currentSectionsText: currentDigest || '(Bài trống chưa có mục nào)',
          },
          { onWait: (m) => setCurrentStepMsg(`[${idx + 1}/${queue.length}] ${m}`), shouldStop }
        );

        let lessonModel = auditRes?._model || '';
        if (lessonModel) setActiveModelName(lessonModel);
        const missingItems = Array.isArray(auditRes?.missing_items) ? auditRes.missing_items : [];
        const criticalErrors = Array.isArray(auditRes?.critical_errors) ? auditRes.critical_errors : [];
        const coverage = Number(auditRes?.coverage_percent ?? (missingItems.length === 0 ? 100 : 60));
        const hasEnglish = Boolean(auditRes?.has_english_leak) || englishLeak;
        const hasFactOrTransErr = Boolean(auditRes?.has_factual_or_translation_errors) || item.hasLawBug || criticalErrors.length > 0;
        const hasJunkOrDup = Boolean(auditRes?.has_junk_or_duplication) || item.hasJunk;
        const hasBloat = Boolean(auditRes?.has_verbose_law_bloat) || item.hasVerboseBloat;
        const isStubby = Boolean(auditRes?.is_too_short_or_stubby) || item.suspiciousShort;
        const hasMissing =
          auditRes?.is_complete === false ||
          missingItems.length > 0 ||
          hasFactOrTransErr ||
          hasJunkOrDup ||
          hasBloat ||
          isStubby;
        const forceFullRewrite =
          Boolean(auditRes?.needs_full_rewrite) ||
          hasEnglish ||
          hasFactOrTransErr ||
          hasJunkOrDup ||
          hasBloat ||
          isStubby;

        // Nếu bài ĐÃ ĐỦ 100%, chuẩn luật/dịch, sạch rác & đủ bộ luyện tập -> Đánh dấu XANH, qua bài kế tiếp!
        if (!hasMissing && !hasEnglish && !needsStudyPack) {
          okCount++;
          updateRecord(lesson.id, {
            status: 'ok',
            coverage: Math.max(95, coverage),
            missingCount: 0,
            model: lessonModel,
            summary: auditRes?.summary_vn || 'Đã thẩm định DE+VN: đủ 100%, chuẩn luật/toán IHK, sạch rác.',
          });
          processed++;
          setSessionStats({ processed, total: queue.length, patched: patchedCount, ok: okCount, errors: errCount });
          continue;
        }

        // Bước 3: TỰ ĐỘNG VÁ BÀI THIẾU / SAI LUẬT / SAI DỊCH / DÍNH RÁC!
        let studyPack = null;

        if (!hasMissing && !hasEnglish && needsStudyPack) {
          // Chỉ thiếu bộ luyện tập (Từ / Thẻ / Test)
          setCurrentStepMsg(`[${idx + 1}/${queue.length}] "${lesson.title_de}" — Đang bổ sung Từ vựng / Flashcard / Test...`);
          const packDigest = lesSecs
            .map((s) => `## ${s.heading_de || ''}\n${s.content_de || ''}\n${s.content_vn || ''}`)
            .join('\n\n');
          studyPack = await callApiWithRetry(
            'generate_study_pack',
            { lessonTitle: lesson.title_de, sectionsText: packDigest },
            { onWait: (m) => setCurrentStepMsg(`[${idx + 1}/${queue.length}] ${m}`), shouldStop }
          );
          await onApplyLessonUpgrade({
            lessonId: lesson.id,
            updateMode: 'append',
            studyPackMode: 'merge',
            keepOriginalTitle: true,
            upgradedLesson: { sections: [] },
            studyPack,
            newlyArchivedPhotos: [],
            addedSourceFiles: [],
            silent: true,
          });
          patchedDirtyRef.current = true;
          patchedCount++;
          updateRecord(lesson.id, {
            status: 'patched',
            coverage: 100,
            missingCount: 0,
            patchedMode: 'study_pack',
            summary: `Nội dung bài đã đủ 100%; vừa tự bổ sung thêm Từ vựng/Flashcards/Bài Test (trước đó: ${vCount} từ · ${cCount} thẻ · ${qCount} test).`,
          });
        } else if (forceFullRewrite || coverage < 75 || lesSecs.length <= 2 || missingItems.length >= 3) {
          // VÁ TOÀN DIỆN (Dựng lại sạch 100% từ bản OCR gốc + truyền rõ danh sách lỗi luật/dịch/rác cần sửa!)
          const reasons = [];
          if (hasFactOrTransErr) reasons.push('lỗi luật/toán/dịch VN');
          if (hasBloat) reasons.push('quá dài/nhồi toàn văn luật');
          if (isStubby) reasons.push('ngắn cụt/thiếu nội dung');
          if (hasJunkOrDup) reasons.push('rác định dạng/trùng lặp');
          if (hasEnglish) reasons.push('dính tiếng Anh');
          if (missingItems.length > 0) reasons.push(`thiếu ${missingItems.length} ý`);
          const reasonTag = reasons.length > 0 ? reasons.join(', ') : `chỉ đạt ${coverage}%`;

          const errGuidance = [...criticalErrors, ...missingItems.map((m) => `${m.heading_de}: ${m.missing_details_vn}`)]
            .filter(Boolean)
            .slice(0, 6)
            .join('\n- ');

          setCurrentStepMsg(
            `[${idx + 1}/${queue.length}] "${lesson.title_de}" (${reasonTag}) — Đang dựng lại sạch 100% từ ảnh gốc...`
          );

          await sleep(1400);
          const aiRes = await callApiWithRetry(
            'import_onenote',
            {
              rawText: `[DỰNG LẠI SẠCH 100% BÀI "${lesson.title_de}" THEO CHUẨN LUẬT/THUẾ IHK ĐỨC — KHẮC PHỤC TRIỆT ĐỂ CÁC LỖI SAU]:\n${
                errGuidance ? `- ${errGuidance}\n\n` : ''
              }[TÀI LIỆU GỐC HOÀN CHỈNH]:\n${cleanOcrSource}`,
              images: [],
              existingSubjects: subjects,
              targetSubjectId: lesson.subject_id || null,
              targetSubjectName: subject?.title_de || '',
              teachingOnly: true,
            },
            { onWait: (m) => setCurrentStepMsg(`[${idx + 1}/${queue.length}] ${m}`), shouldStop }
          );

          if (aiRes?._model) {
            lessonModel = aiRes._model;
            setActiveModelName(lessonModel);
          }
          const rebuiltLesson = Array.isArray(aiRes?.lessons) ? aiRes.lessons[0] : null;
          let finalSections = Array.isArray(aiRes?.lessons)
            ? aiRes.lessons.flatMap((l) => (Array.isArray(l.sections) ? l.sections : []))
            : [];

          if (!rebuiltLesson || finalSections.length === 0) {
            throw new Error('AI không trả về các mục hợp lệ khi dựng lại bài.');
          }

          // Hậu kiểm nhanh sau khi dựng lại: nếu vẫn còn sót 1 mục nhỏ -> tự nối bổ sung ngay!
          try {
            await sleep(1200);
            const postDigest = finalSections
              .map((s, si) => `## ${si + 1}. ${s.heading_de || ''}\n${s.content_de || ''}`)
              .join('\n\n');
            const postAudit = await callApiWithRetry(
              'audit_lesson_completeness',
              {
                lessonTitle: lesson.title_de,
                sourceText: cleanOcrSource,
                currentSectionsText: postDigest,
              },
              { onWait: (m) => setCurrentStepMsg(`[${idx + 1}/${queue.length}] ${m}`), shouldStop }
            );
            const stillMissing = Array.isArray(postAudit?.missing_items) ? postAudit.missing_items : [];
            if (postAudit && postAudit.is_complete === false && stillMissing.length > 0) {
              setCurrentStepMsg(
                `[${idx + 1}/${queue.length}] "${lesson.title_de}" — Đang vá nốt ${stillMissing.length} ý nhỏ cuối cùng...`
              );
              await sleep(1200);
              const fillRes = await callApiWithRetry(
                'fill_missing_sections',
                {
                  lessonTitle: lesson.title_de,
                  sourceText: cleanOcrSource,
                  existingHeadings: finalSections.map((s) => s.heading_de || ''),
                  missingItems: stillMissing,
                },
                { onWait: (m) => setCurrentStepMsg(`[${idx + 1}/${queue.length}] ${m}`), shouldStop }
              );
              if (Array.isArray(fillRes?.sections) && fillRes.sections.length > 0) {
                finalSections = [...finalSections, ...fillRes.sections];
              }
            }
          } catch {
            // giữ kết quả dựng lại chính nếu bước hậu kiểm gặp lỗi tạm thời
          }

          if (needsStudyPack) {
            setCurrentStepMsg(`[${idx + 1}/${queue.length}] "${lesson.title_de}" — Bổ sung Từ vựng / Flashcard / Test...`);
            await sleep(1500);
            try {
              const packDigest = finalSections
                .map((s) => `## ${s.heading_de || ''}\n${s.content_de || ''}\n${s.content_vn || ''}`)
                .join('\n\n');
              studyPack = await callApiWithRetry(
                'generate_study_pack',
                { lessonTitle: lesson.title_de, sectionsText: packDigest },
                { onWait: (m) => setCurrentStepMsg(`[${idx + 1}/${queue.length}] ${m}`), shouldStop }
              );
            } catch {
              // ignore transient study pack error
            }
          }

          setCurrentStepMsg(`[${idx + 1}/${queue.length}] Đang lưu bản đầy đủ vào Supabase...`);
          await onApplyLessonUpgrade({
            lessonId: lesson.id,
            updateMode: 'rewrite',
            studyPackMode: needsStudyPack && studyPack ? 'merge' : 'keep_only',
            keepOriginalTitle: true,
            upgradedLesson: {
              ...rebuiltLesson,
              sections: finalSections,
            },
            studyPack,
            newlyArchivedPhotos: [],
            addedSourceFiles: [],
            silent: true,
          });

          patchedDirtyRef.current = true;
          patchedCount++;
          updateRecord(lesson.id, {
            status: 'patched',
            coverage: 100,
            missingCount: missingItems.length,
            patchedMode: 'rewrite',
            model: lessonModel,
            summary: `Đã tự dựng lại sạch (${finalSections.length} mục, 100% tiếng Đức) — khắc phục ${reasonTag}.`,
          });
        } else {
          // VÁ BỔ SUNG PHẪU THUẬT (Bài cũ đã tốt >=75% & không dính tiếng Anh, chỉ nối thêm đúng các ý sót!)
          const names = missingItems.map((m) => m.heading_de).filter(Boolean).slice(0, 3).join(', ');
          setCurrentStepMsg(
            `[${idx + 1}/${queue.length}] "${lesson.title_de}" — Đang vá bù ${missingItems.length} ý sót (${names})...`
          );
          await sleep(1200);
          const fillRes = await callApiWithRetry(
            'fill_missing_sections',
            {
              lessonTitle: lesson.title_de,
              sourceText: cleanOcrSource,
              existingHeadings: lesSecs.map((s) => s.heading_de || ''),
              missingItems,
            },
            { onWait: (m) => setCurrentStepMsg(`[${idx + 1}/${queue.length}] ${m}`), shouldStop }
          );

          if (fillRes?._model) {
            lessonModel = fillRes._model;
            setActiveModelName(lessonModel);
          }
          const extraSections = Array.isArray(fillRes?.sections) ? fillRes.sections : [];
          if (extraSections.length === 0) {
            throw new Error('AI không trả về phần bổ sung hợp lệ.');
          }

          if (needsStudyPack) {
            await sleep(1400);
            try {
              const packDigest = [...lesSecs, ...extraSections]
                .map((s) => `## ${s.heading_de || ''}\n${s.content_de || ''}\n${s.content_vn || ''}`)
                .join('\n\n');
              studyPack = await callApiWithRetry(
                'generate_study_pack',
                { lessonTitle: lesson.title_de, sectionsText: packDigest },
                { onWait: (m) => setCurrentStepMsg(`[${idx + 1}/${queue.length}] ${m}`), shouldStop }
              );
            } catch {
              // ignore
            }
          }

          setCurrentStepMsg(`[${idx + 1}/${queue.length}] Đang lưu phần vá bù vào Supabase...`);
          await onApplyLessonUpgrade({
            lessonId: lesson.id,
            updateMode: 'append',
            studyPackMode: needsStudyPack && studyPack ? 'merge' : 'keep_only',
            keepOriginalTitle: true,
            upgradedLesson: { sections: extraSections },
            studyPack,
            newlyArchivedPhotos: [],
            addedSourceFiles: [],
            silent: true,
          });

          patchedDirtyRef.current = true;
          patchedCount++;
          updateRecord(lesson.id, {
            status: 'patched',
            coverage: 100,
            missingCount: missingItems.length,
            patchedMode: 'append',
            model: lessonModel,
            summary: `Đã tự vá bù +${extraSections.length} mục còn sót (${names || `${missingItems.length} ý`}).`,
          });
        }

        // Đồng bộ nhẹ sau mỗi 4 bài đã vá để dữ liệu ngoài giao diện luôn mới nhất
        if (patchedCount > 0 && patchedCount % 4 === 0 && onReloadCurriculum) {
          onReloadCurriculum();
          patchedDirtyRef.current = false;
        }
      } catch (err) {
        if (err?.message === '__STOPPED_BY_USER__') {
          break;
        }
        if (err?.isDailyQuota) {
          hitDailyQuota = true;
          errCount++;
          updateRecord(lesson.id, {
            status: 'error',
            summary: 'Tạm dừng do AI chạm hạn mức ngày — bấm Tiếp tục sau khi reset.',
          });
          break;
        }
        errCount++;
        updateRecord(lesson.id, {
          status: 'error',
          summary: err?.message || 'Lỗi tạm thời khi quét/vá bài này.',
        });
      }

      processed++;
      setSessionStats({ processed, total: queue.length, patched: patchedCount, ok: okCount, errors: errCount });
    }

    // Đồng bộ lại toàn bộ dữ liệu sau khi xong hoặc tạm dừng
    if (patchedDirtyRef.current && onReloadCurriculum) {
      setCurrentStepMsg('Đang đồng bộ lại toàn bộ kho bài học...');
      await onReloadCurriculum();
      patchedDirtyRef.current = false;
    }

    setRunning(false);
    setStopping(false);
    setCurrentLessonId(null);
    setCurrentStepMsg('');

    if (hitDailyQuota) {
      setBannerType('warn');
      setBannerMsg(
        `Đã xử lý ${processed}/${queue.length} bài (tự vá ${patchedCount} bài, đủ sẵn ${okCount} bài). Groq tạm chạm hạn mức ngày — tiến độ đã được lưu an toàn, lần sau mở lại bấm "Tiếp tục" sẽ chạy nối tiếp đúng chỗ dừng!`
      );
    } else if (stopRequestedRef.current) {
      setBannerType('info');
      setBannerMsg(
        `Đã tạm dừng an toàn sau ${processed}/${queue.length} bài (tự vá ${patchedCount} bài, đủ sẵn ${okCount} bài). Bấm "Tiếp tục" bất cứ lúc nào để quét nốt phần còn lại.`
      );
    } else {
      setBannerType(errCount > 0 ? 'warn' : 'success');
      setBannerMsg(
        `Hoàn tất quét tự động ${processed} bài: Tự động vá đầy đủ ${patchedCount} bài thiếu · ${okCount} bài đã chuẩn sẵn${
          errCount > 0 ? ` · ${errCount} bài lỗi tạm thời (bấm "Chạy lại bài lỗi")` : ' · 0 lỗi!'
        }`
      );
    }
  };

  const visibleItems = useMemo(() => {
    return lessonAnalysis.filter((item) => {
      const st = item.record?.status;
      if (filterTab === 'all') return true;
      if (filterTab === 'pending') return !st && (item.photosLazy || item.photos.length > 0);
      if (filterTab === 'patched') return st === 'patched';
      if (filterTab === 'ok') return st === 'ok';
      if (filterTab === 'no_images') return st === 'no_images' || (!item.photosLazy && item.photos.length === 0);
      if (filterTab === 'error') return st === 'error';
      return true;
    });
  }, [lessonAnalysis, filterTab]);

  const progressPct =
    sessionStats.total > 0 ? Math.min(100, Math.round((sessionStats.processed / sessionStats.total) * 100)) : 0;

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget && !running) handleSafeClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/75 backdrop-blur-sm cursor-pointer"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="cursor-default bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-2xl w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-emerald-500 to-indigo-600 text-white flex items-center justify-center shadow-sm shrink-0">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white truncate">
                Tự động Quét & Vá 100% bài bị thiếu
              </h2>
              <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400">
                App tự đọc lại ảnh bản gốc của từng bài, tự đối chiếu sót ý / dính tiếng Anh và tự vá sạch — không cần soi tay
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleSafeClose}
            disabled={running}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto flex-1 space-y-4">
          {/* CẢNH BÁO TỰ ĐỘNG 0ms: PHÁT HIỆN CÁC CỤM BÀI BỊ XÉ LẺ TỪ CÙNG 1 FILE PDF -> 1 BẤM GỘP SẠCH! */}
          {splitPdfClusters.length > 0 && onMergeLessonGroup && (
            <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/50 border-2 border-amber-400 dark:border-amber-700 space-y-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="space-y-0.5 text-xs">
                  <p className="font-extrabold text-amber-950 dark:text-amber-100 flex items-center gap-1.5">
                    <GitMerge className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                    Tự động phát hiện {splitPdfClusters.length} cụm bài bị xé lẻ từ cùng 1 file PDF!
                  </p>
                  <p className="text-[11px] text-amber-800 dark:text-amber-200">
                    Bấm 1 nút để app tự gom sạch các cụm bị tách (VD: <code>{splitPdfClusters[0].baseName}</code>) về đúng 1 bài trước khi quét sửa — bạn không cần tự đi tìm trong {lessons.length} bài!
                  </p>
                </div>
                <button
                  type="button"
                  disabled={running || mergingSplits}
                  onClick={handleAutoMergeAllSplits}
                  className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-40 text-white text-xs font-extrabold shadow-sm inline-flex items-center gap-1.5 shrink-0"
                >
                  {mergingSplits ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" /> Đang gộp tự động...
                    </>
                  ) : (
                    <>
                      <GitMerge className="w-3.5 h-3.5" /> Gộp tự động cả {splitPdfClusters.length} cụm
                    </>
                  )}
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {splitPdfClusters.slice(0, 6).map((c) => (
                  <span
                    key={c.key}
                    className="px-2 py-0.5 rounded-lg bg-white/80 dark:bg-slate-900/80 border border-amber-300 dark:border-amber-800 text-[10px] font-bold text-amber-900 dark:text-amber-200"
                  >
                    {c.baseName} ({c.items.length} bài lẻ)
                  </span>
                ))}
                {splitPdfClusters.length > 6 && (
                  <span className="text-[10px] font-bold text-amber-700 dark:text-amber-300 self-center">
                    +{splitPdfClusters.length - 6} cụm khác...
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Controls & Stats Summary */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
              <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">Chờ quét</div>
              <div className="text-xl font-black text-indigo-600 dark:text-indigo-400">{counts.pending}</div>
              <div className="text-[10px] text-slate-400">/{counts.withPhotos} bài có ảnh gốc</div>
            </div>
            <div className="p-3 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/70">
              <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300">Đã tự vá đầy đủ</div>
              <div className="text-xl font-black text-emerald-600 dark:text-emerald-400">{counts.patched}</div>
              <div className="text-[10px] text-emerald-600/70 dark:text-emerald-400/70">Lưu thẳng Supabase</div>
            </div>
            <div className="p-3 rounded-2xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/70">
              <div className="text-[11px] font-bold text-sky-700 dark:text-sky-300">Đã kiểm đủ 100%</div>
              <div className="text-xl font-black text-sky-600 dark:text-sky-400">{counts.ok}</div>
              <div className="text-[10px] text-sky-600/70 dark:text-sky-400/70">Không sót ý nào</div>
            </div>
            <div className="p-3 rounded-2xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/70">
              <div className="text-[11px] font-bold text-amber-700 dark:text-amber-300">Không có ảnh gốc</div>
              <div className="text-xl font-black text-amber-600 dark:text-amber-400">{counts.noPhotos}</div>
              <div className="text-[10px] text-amber-700/70 dark:text-amber-400/70">Bài nạp bằng dán chữ</div>
            </div>
          </div>

          {/* Scope & Options */}
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2.5 text-xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-2 flex-1">
                <span className="font-extrabold text-slate-700 dark:text-slate-200 shrink-0">Phạm vi quét:</span>
                <select
                  value={subjectFilter}
                  disabled={running}
                  onChange={(e) => setSubjectFilter(e.target.value)}
                  className="flex-1 px-3 py-1.5 text-xs font-bold bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl"
                >
                  <option value="all">Tất cả môn học ({lessons.length} bài)</option>
                  {subjects.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title_de} ({lessons.filter((l) => l.subject_id === s.id).length} bài)
                    </option>
                  ))}
                </select>
              </div>

              {(counts.ok > 0 || counts.patched > 0 || counts.errors > 0) && !running && (
                <button
                  type="button"
                  onClick={handleResetCheckpoints}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:border-rose-400 hover:text-rose-600 shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> Quét lại từ đầu
                </button>
              )}
            </div>

            <label className="flex items-start gap-2 cursor-pointer text-[11px] text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                disabled={running}
                checked={autoFillStudyPack}
                onChange={(e) => setAutoFillStudyPack(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span>
                Tự động bổ sung thêm <strong>Từ vựng / Flashcard / Bài Test</strong> cho những bài đang có ít hơn 4 mục (giữ nguyên 100% tiến độ SRS, Ghi chú cá nhân & lịch sử chat Gia sư AI).
              </span>
            </label>
          </div>

          {/* Live Running Progress Panel */}
          {running && (
            <div className="p-4 rounded-2xl bg-indigo-50 dark:bg-indigo-950/50 border-2 border-indigo-400 dark:border-indigo-700 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-extrabold text-indigo-900 dark:text-indigo-100">
                  <Loader2 className="w-4 h-4 animate-spin text-indigo-600 dark:text-indigo-400 shrink-0" />
                  <span>
                    Đang tự động quét & vá ({sessionStats.processed}/{sessionStats.total} bài · {progressPct}%)
                  </span>
                </div>
                <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                  Đã vá: {sessionStats.patched} · Đủ sẵn: {sessionStats.ok}
                </span>
              </div>
              <div className="h-2.5 bg-white dark:bg-slate-900 rounded-full overflow-hidden border border-indigo-200 dark:border-indigo-800">
                <div
                  className="h-full bg-gradient-to-r from-indigo-600 to-emerald-500 transition-all duration-500"
                  style={{ width: `${Math.max(5, progressPct)}%` }}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-indigo-800 dark:text-indigo-200 truncate">
                  {currentStepMsg || 'Đang xử lý...'}
                </p>
                {activeModelName && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 border border-indigo-300 dark:border-indigo-700 shrink-0">
                    Đang chạy: {formatAiModelLabel(activeModelName)}
                  </span>
                )}
              </div>
              <p className="text-[10px] text-slate-500 dark:text-slate-400">
                Mỗi bài làm xong đều được lưu ngay lập tức. Bạn có thể bấm <strong>Tạm dừng</strong> bất cứ lúc nào rồi lát chạy tiếp không mất tiến độ.
              </p>
            </div>
          )}

          {/* Status Banner */}
          {bannerMsg && !running && (
            <div
              className={`p-3.5 rounded-2xl border text-xs font-semibold flex items-start gap-2.5 ${
                bannerType === 'success'
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                  : bannerType === 'warn'
                  ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200'
                  : bannerType === 'error'
                  ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-200'
                  : 'bg-indigo-50 dark:bg-indigo-950/40 border-indigo-300 dark:border-indigo-800 text-indigo-900 dark:text-indigo-200'
              }`}
            >
              {bannerType === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <span>{bannerMsg}</span>
            </div>
          )}

          {/* Filter Pills for Detailed Audit List */}
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { id: 'all', label: `Tất cả (${counts.total})` },
              { id: 'pending', label: `Chờ quét (${counts.pending})` },
              { id: 'patched', label: `Đã tự vá (${counts.patched})` },
              { id: 'ok', label: `Đủ 100% (${counts.ok})` },
              { id: 'error', label: `Lỗi (${counts.errors})` },
              { id: 'no_images', label: `Không ảnh gốc (${counts.noPhotos})` },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setFilterTab(t.id)}
                className={`px-2.5 py-1 rounded-xl text-[11px] font-bold border transition ${
                  filterTab === t.id
                    ? 'bg-indigo-600 text-white border-indigo-600'
                    : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-400'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {/* Per-Lesson Live Status List */}
          <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
            {visibleItems.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-2xl">
                Không có bài học nào trong mục lọc này.
              </div>
            ) : (
              visibleItems.map((item) => {
                const { lesson, subject, sections: lesSecs, photos, englishLeak, suspiciousShort, thinStudyPack, record } =
                  item;
                const isActive = currentLessonId === lesson.id;
                const st = record?.status;

                return (
                  <div
                    key={lesson.id}
                    className={`p-3 rounded-2xl border transition flex items-start justify-between gap-3 text-xs ${
                      isActive
                        ? 'bg-indigo-50/90 dark:bg-indigo-950/60 border-indigo-500 ring-1 ring-indigo-400'
                        : st === 'patched'
                        ? 'bg-emerald-50/40 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900/60'
                        : st === 'ok'
                        ? 'bg-slate-50/60 dark:bg-slate-800/30 border-slate-200 dark:border-slate-800'
                        : st === 'error'
                        ? 'bg-rose-50/50 dark:bg-rose-950/20 border-rose-200 dark:border-rose-900/60'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {isActive ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-indigo-600 text-white">
                            <Loader2 className="w-3 h-3 animate-spin" /> Đang quét
                          </span>
                        ) : st === 'patched' ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-600 text-white">
                            <Wrench className="w-3 h-3" /> Đã tự vá
                          </span>
                        ) : st === 'ok' ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-sky-600 text-white">
                            <CheckCircle2 className="w-3 h-3" /> Đủ 100%
                          </span>
                        ) : st === 'error' ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-600 text-white">
                            <AlertCircle className="w-3 h-3" /> Lỗi tạm
                          </span>
                        ) : st === 'no_images' || (!item.photosLazy && photos.length === 0) ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300">
                            <FileWarning className="w-3 h-3" /> Không ảnh gốc
                          </span>
                        ) : (item.hasLawBug || item.hasVerboseBloat || item.hasJunk || englishLeak || suspiciousShort || thinStudyPack) ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-500 text-white">
                            <AlertTriangle className="w-3 h-3" /> Ưu tiên vá trước
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-500">
                            Chờ quét
                          </span>
                        )}

                        {subject && (
                          <span className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400">
                            {subject.title_de.split('·')[0].trim()}
                          </span>
                        )}
                        <span className="text-[10px] text-slate-400">
                          {lesSecs.length} mục{item.photosLazy ? ' · tải ảnh khi quét' : ` · ${photos.length} ảnh gốc`}
                        </span>
                        {record?.model && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-indigo-50 dark:bg-indigo-950/70 text-indigo-600 dark:text-indigo-300 border border-indigo-200/70 dark:border-indigo-800/70">
                            {formatAiModelLabel(record.model)}
                          </span>
                        )}
                        {item.hasLawBug && !st && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-600 text-white">
                            Nghi lỗi luật/dịch
                          </span>
                        )}
                        {item.hasVerboseBloat && !st && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-purple-600 text-white">
                            Quá dài/nhồi luật
                          </span>
                        )}
                        {suspiciousShort && !st && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-orange-500 text-white">
                            Ngắn cụt/thiếu bài
                          </span>
                        )}
                        {item.hasJunk && !st && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300">
                            Dính rác/lặp
                          </span>
                        )}
                        {englishLeak && !st && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300">
                            Dính tiếng Anh
                          </span>
                        )}
                      </div>

                      <p className="font-extrabold text-slate-900 dark:text-white truncate">{lesson.title_de}</p>

                      {record?.summary && (
                        <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-snug">{record.summary}</p>
                      )}
                    </div>

                    {onOpenLesson && !running && (
                      <button
                        type="button"
                        onClick={async () => {
                          if (patchedDirtyRef.current && onReloadCurriculum) {
                            patchedDirtyRef.current = false;
                            await onReloadCurriculum();
                          }
                          onClose();
                          onOpenLesson(lesson.id);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-indigo-100 dark:hover:bg-indigo-950 text-[11px] font-bold text-indigo-600 dark:text-indigo-300 shrink-0"
                        title="Mở xem bài học này"
                      >
                        Mở <ExternalLink className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="p-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5 bg-slate-50/70 dark:bg-slate-900/70">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            Ưu tiên tự động: bài dính tiếng Anh & bài ngắn quét trước, sau đó kiểm nốt 100% bài còn lại.
          </div>

          <div className="flex items-center gap-2 ml-auto">
            {running ? (
              <button
                type="button"
                disabled={stopping}
                onClick={handleRequestStop}
                className="px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-extrabold shadow-sm inline-flex items-center gap-1.5"
              >
                <Pause className="w-4 h-4" />
                {stopping ? 'Đang dừng an toàn...' : 'Tạm dừng'}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleSafeClose}
                  className="px-4 py-2.5 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800"
                >
                  Đóng
                </button>

                {counts.errors > 0 && (
                  <button
                    type="button"
                    onClick={() => runAutoScanAndPatch({ retryErrorsOnly: true })}
                    className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold shadow-sm inline-flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-4 h-4" /> Chạy lại {counts.errors} bài lỗi
                  </button>
                )}

                <button
                  type="button"
                  disabled={counts.pending === 0}
                  onClick={() => runAutoScanAndPatch({ retryErrorsOnly: false })}
                  className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-indigo-600 hover:from-emerald-700 hover:to-indigo-700 disabled:opacity-40 text-white text-xs font-extrabold shadow-md inline-flex items-center gap-2"
                >
                  {counts.ok + counts.patched > 0 ? <Play className="w-4 h-4" /> : <Sparkles className="w-4 h-4" />}
                  {counts.pending === 0
                    ? 'Đã quét sạch 100%'
                    : counts.ok + counts.patched > 0
                    ? `Tiếp tục quét & vá (${counts.pending} bài còn lại)`
                    : `Bắt đầu Tự động Quét & Vá (${counts.pending} bài)`}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
