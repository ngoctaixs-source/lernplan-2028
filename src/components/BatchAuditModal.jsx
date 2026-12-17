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
  DollarSign,
  Clock,
} from 'lucide-react';
import { callGeminiApi } from '../lib/api';

const AUDIT_STORAGE_KEY = 'lernplan2028_batch_audit_v3';
const OCR_CACHE_KEY = 'lernplan2028_ocr_cache_v1';
const AI_COST_STORAGE_KEY = 'lernplan2028_ai_cost_v1';

// Phát hiện nhanh chữ tiếng Anh lọt vào sơ đồ (diagram_json) hoặc tiêu đề mục
const ENGLISH_LEAK_RE =
  /\b(planning|preparation|execution|follow-up|dismantling|phases of|overview|summary|implementation|evaluation|step\s*[1-9])\b/i;

// Phát hiện nhanh 0ms rác định dạng
const JUNK_OR_DUP_RE =
  /(<\/?u>|<br\s*\/?>|```|\[Logo:|Staatliche Berufsschule|Datum:\s*_{3,}|Übersetzung\s*\(Vietnamese\)|Analyse\s*\(Vietnamese\)|chi phí thực tế vượt quá chi phí thực tế)/i;

// Phát hiện nhanh 0ms lỗi dịch luật / thuế Đức kinh điển
const LAW_TRANSLATION_BUG_RE =
  /(chi phí quảng cáo|hài kịch|yêu cầu bồi thường|5\.?000\s*€\s*(?:Jahreshonorar|mỗi năm)|Freigrenze\s*=\s*5\.?000|ohne Nachweis.*keine steuerpflichtige|Steuerfreibetrag.*250\s*€|§\s*8\s*Abs\.\s*1.*EStG|Arbeitgeber.*§\s*50a|Leistungsempfänger\s*=\s*(?:Schuldner|người nợ thuế))/i;

// Phát hiện nhanh 0ms lỗi "quá nhiều từ" (nhồi toàn văn điều luật rác)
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
  if (/^openrouter\//i.test(m)) {
    const slug = m.replace(/^openrouter\//i, '');
    const parts = slug.split('/');
    const shortName = parts.length > 1 ? parts[1] : slug;
    return `OpenRouter · ${shortName}`;
  }
  if (/o4-mini/i.test(m)) return 'OpenAI · o4-mini';
  if (/gpt-4\.1-mini/i.test(m)) return 'OpenAI · GPT-4.1 mini';
  if (/deepseek-reasoner/i.test(m)) return 'DeepSeek · Reasoner';
  if (/deepseek-chat/i.test(m)) return 'DeepSeek · Chat';
  if (/gpt-oss-120b/i.test(m)) return 'Groq · GPT-OSS 120B';
  if (/qwen3/i.test(m)) return 'Groq · Qwen3 32B';
  if (/llama-4-maverick/i.test(m)) return 'Groq · Llama 4 Maverick';
  if (/llama-4-scout/i.test(m)) return 'Groq · Llama 4 Scout';
  if (/gemini/i.test(m)) return m.replace(/^gemini\//i, 'Gemini · ');
  return m;
}

function formatUsd(val = 0) {
  const num = Number(val || 0);
  if (!Number.isFinite(num) || num <= 0) return '$0.000';
  if (num < 0.01) return `$${num.toFixed(4)}`;
  return `$${num.toFixed(3)}`;
}

function loadTotalAiCost() {
  try {
    const raw = JSON.parse(localStorage.getItem(AI_COST_STORAGE_KEY) || '{}');
    return Number(raw?.totalUsd || 0) || 0;
  } catch {
    return 0;
  }
}

function addTotalAiCost(deltaUsd) {
  const inc = Number(deltaUsd || 0);
  if (!Number.isFinite(inc) || inc <= 0) return loadTotalAiCost();
  const next = Number((loadTotalAiCost() + inc).toFixed(6));
  try {
    localStorage.setItem(AI_COST_STORAGE_KEY, JSON.stringify({ totalUsd: next, updatedAt: new Date().toISOString() }));
  } catch {
    // ignore
  }
  return next;
}

// =============================================================================
// CACHE BẢN OCR THUẦN (TRÁNH TỐN TIỀN ĐỌC LẠI ẢNH KHI THỬ LẠI HOẶC QUÉT LẠI)
// =============================================================================
function computePhotosFingerprint(photos = []) {
  if (!Array.isArray(photos) || photos.length === 0) return '';
  const first = photos[0]?.base64 || '';
  const last = photos[photos.length - 1]?.base64 || '';
  return `${photos.length}:${first.length}:${last.length}:${first.slice(0, 48)}:${last.slice(-48)}`;
}

function getCachedOcr(lessonId, fingerprint) {
  if (!lessonId || !fingerprint) return '';
  try {
    const store = JSON.parse(localStorage.getItem(OCR_CACHE_KEY) || '{}') || {};
    const entry = store[lessonId];
    if (entry && entry.fp === fingerprint && typeof entry.text === 'string' && entry.text.length >= 30) {
      return entry.text;
    }
  } catch {
    // ignore
  }
  return '';
}

function saveCachedOcr(lessonId, fingerprint, text) {
  if (!lessonId || !fingerprint || !text || text.length < 30) return;
  try {
    const store = JSON.parse(localStorage.getItem(OCR_CACHE_KEY) || '{}') || {};
    store[lessonId] = { fp: fingerprint, text: text.slice(0, 32000), at: Date.now() };
    const entries = Object.entries(store);
    if (entries.length > 55) {
      entries.sort((a, b) => (a[1]?.at || 0) - (b[1]?.at || 0));
      for (const [oldKey] of entries.slice(0, entries.length - 55)) {
        delete store[oldKey];
      }
    }
    localStorage.setItem(OCR_CACHE_KEY, JSON.stringify(store));
  } catch {
    try {
      const store = JSON.parse(localStorage.getItem(OCR_CACHE_KEY) || '{}') || {};
      const entries = Object.entries(store).sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0)).slice(0, 20);
      const trimmed = Object.fromEntries(entries);
      trimmed[lessonId] = { fp: fingerprint, text: text.slice(0, 28000), at: Date.now() };
      localStorage.setItem(OCR_CACHE_KEY, JSON.stringify(trimmed));
    } catch {
      // ignore
    }
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callApiWithRetry(action, payload, { maxRetries = 2, onWait = null, shouldStop = null, onUsage = null } = {}) {
  let attempt = 0;
  while (true) {
    if (shouldStop && shouldStop()) {
      throw new Error('__STOPPED_BY_USER__');
    }
    try {
      const res = await callGeminiApi(action, payload);
      if (onUsage && res?._usage) {
        onUsage(res._usage, res?._model || '');
      }
      return res;
    } catch (err) {
      const msg = String(err?.message || '');
      // 413 Request Too Large hoặc 404 model không tồn tại -> KHÔNG RETRY VÔ ÍCH!
      if (/\(413\)|request too large|context_length_exceeded|vượt quá trần token/i.test(msg)) {
        const sizeErr = new Error(msg);
        sizeErr.isTooLarge = true;
        throw sizeErr;
      }
      if (/\(404\)|no longer available|no provider serves/i.test(msg)) {
        throw err;
      }
      if (/\(402\)|insufficient credits|hết số dư/i.test(msg)) {
        const creditErr = new Error(msg);
        creditErr.isOutOfCredits = true;
        throw creditErr;
      }
      if (/tokens per day|requests per day|\bTPD\b|\bRPD\b|daily.*limit/i.test(msg)) {
        const quotaErr = new Error(msg);
        quotaErr.isDailyQuota = true;
        throw quotaErr;
      }
      const isRetryable =
        /\(429\)|rate.?limit|too many requests|504|503|502|500|gateway|overloaded|timeout|network|fetch/i.test(msg);
      if (!isRetryable || attempt >= maxRetries) {
        throw err;
      }
      attempt += 1;
      const waitSec = attempt === 1 ? 5 : 10;
      if (onWait) {
        onWait(`AI tạm bận — tự thử lại sau ${waitSec}s (${attempt}/${maxRetries})...`);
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
    const all = `${hDe}\n${cDe}\n${cVn}`;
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
    // ignore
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
  const [economyMode, setEconomyMode] = useState(true);
  const [auditMap, setAuditMap] = useState(() => loadAuditStore());

  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [currentLessonId, setCurrentLessonId] = useState(null);
  const [queuedIdsSet, setQueuedIdsSet] = useState(() => new Set());
  const [currentStepMsg, setCurrentStepMsg] = useState('');
  const [liveStepsLog, setLiveStepsLog] = useState([]);
  const [lessonElapsedSec, setLessonElapsedSec] = useState(0);
  const [activeModelName, setActiveModelName] = useState('');
  const [sessionStats, setSessionStats] = useState({ processed: 0, total: 0, patched: 0, ok: 0, errors: 0 });
  const [costTracker, setCostTracker] = useState(() => ({
    lastLessonUsd: 0,
    sessionUsd: 0,
    totalUsd: loadTotalAiCost(),
  }));
  const [bannerMsg, setBannerMsg] = useState('');
  const [bannerType, setBannerType] = useState('info');
  const [filterTab, setFilterTab] = useState('all');

  const stopRequestedRef = useRef(false);
  const patchedDirtyRef = useRef(false);
  const lessonStartTsRef = useRef(0);

  // Đồng hồ đếm giây thực tế cho bài đang chạy -> nhìn phát biết ngay đang chạy nhanh hay chậm
  useEffect(() => {
    if (!running || !currentLessonId) {
      setLessonElapsedSec(0);
      return undefined;
    }
    lessonStartTsRef.current = Date.now();
    setLessonElapsedSec(0);
    const id = setInterval(() => {
      setLessonElapsedSec(Math.floor((Date.now() - lessonStartTsRef.current) / 1000));
    }, 1000);
    return () => clearInterval(id);
  }, [running, currentLessonId]);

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

  const pushLiveLog = (text) => {
    const elapsed = lessonStartTsRef.current ? Math.floor((Date.now() - lessonStartTsRef.current) / 1000) : 0;
    setLiveStepsLog((prev) => [...prev.slice(-4), { text, sec: elapsed }]);
  };

  const subjectMap = useMemo(() => {
    const m = {};
    subjects.forEach((s) => (m[s.id] = s));
    return m;
  }, [subjects]);

  const buildRelatedLessonsDigest = (targetLesson) => {
    if (!targetLesson?.subject_id) return '';
    const peers = lessons
      .filter((l) => l.subject_id === targetLesson.subject_id && l.id !== targetLesson.id)
      .slice(0, 22);
    if (!peers.length) return '';
    return peers
      .map((p) => {
        const heads = sections
          .filter((s) => s.lesson_id === p.id)
          .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
          .slice(0, 4)
          .map((s) => String(s.heading_de || '').replace(/^\d+\.\s*/, '').trim())
          .filter(Boolean);
        return `- ${p.title_de}${heads.length ? ` [${heads.join(' | ')}]` : ''}`;
      })
      .join('\n')
      .slice(0, 2600);
  };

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
          buckets[key] = { key, baseName: info.baseName, subject: subjectMap[les.subject_id] || null, items: [] };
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
        `Tự động gộp sạch ${splitPdfClusters.length} cụm bài bị xé lẻ (gồm ${totalSplitLessons} bài lẻ) về lại đúng ${splitPdfClusters.length} bài hoàn chỉnh?\n\nToàn bộ ảnh gốc, từ vựng, Flashcards & tiến độ SRS sẽ được giữ nguyên!`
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
        setCurrentStepMsg(`Đang gộp tự động cụm ${i + 1}/${splitPdfClusters.length}: "${cluster.baseName}"...`);
        const orderedIds = cluster.items.map((it) => it.lesson.id);
        const res = await onMergeLessonGroup(orderedIds, { silent: true });
        if (res?.primaryLessonId) {
          mergedClusterCount += 1;
          mergedPrimaryIds.push(res.primaryLessonId);
        }
      }
      setAuditMap((prev) => {
        const next = { ...prev };
        mergedPrimaryIds.forEach((id) => delete next[id]);
        saveAuditStore(next);
        return next;
      });
      if (onReloadCurriculum) await onReloadCurriculum();
      setBannerType('success');
      setBannerMsg(`Đã gộp gọn ${mergedClusterCount} cụm bài tách lẻ! Bấm "Bắt đầu Tự động Quét & Vá" để AI dựng lại sạch 100%.`);
    } catch (err) {
      setBannerType('error');
      setBannerMsg(err?.message || 'Có lỗi khi tự động gộp các bài tách lẻ.');
    } finally {
      setMergingSplits(false);
      setCurrentStepMsg('');
    }
  };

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
      else if (st === 'no_images') {
        /* counted */
      } else if (item.photosLazy || item.photos.length > 0 || (autoFillStudyPack && item.thinStudyPack)) pending++;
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
    if (!window.confirm('Xóa toàn bộ dấu đã kiểm tra để hệ thống quét lại toàn bộ từ đầu? (Bản OCR đã lưu vẫn được giữ để không tốn tiền đọc lại ảnh)')) return;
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

  // ==================== ĐỘNG CƠ TỰ ĐỘNG QUÉT & VÁ 3 PHA (SONG SONG OCR 3x + LIVE LOG SẠCH SẼ) ====================
  const runAutoScanAndPatch = async ({ retryErrorsOnly = false } = {}) => {
    if (running) return;

    const queue = lessonAnalysis.filter((item) => {
      const st = item.record?.status;
      if (retryErrorsOnly) return st === 'error';
      if (st === 'ok' || st === 'patched' || st === 'no_images') return false;
      return item.photosLazy || item.photos.length > 0 || (autoFillStudyPack && item.thinStudyPack);
    });

    if (queue.length === 0) {
      setBannerMsg('Tất cả các bài có thể quét tự động trong phạm vi này đều đã được kiểm tra và vá đầy đủ 100%!');
      setBannerType('success');
      return;
    }

    stopRequestedRef.current = false;
    setStopping(false);
    setRunning(true);
    setBannerMsg('');
    setQueuedIdsSet(new Set(queue.map((q) => q.lesson.id)));
    setSessionStats({ processed: 0, total: queue.length, patched: 0, ok: 0, errors: 0 });
    setCostTracker((prev) => ({ ...prev, sessionUsd: 0, lastLessonUsd: 0 }));

    let processed = 0;
    let patchedCount = 0;
    let okCount = 0;
    let errCount = 0;
    let hitDailyQuota = false;
    let hitOutOfCredits = false;
    let sessionCostAccum = 0;

    const shouldStop = () => stopRequestedRef.current;

    for (let idx = 0; idx < queue.length; idx++) {
      if (shouldStop()) break;
      const item = queue[idx];
      const { lesson, subject, sections: lesSecs, vCount, englishLeak, thinStudyPack, photosLazy } = item;
      let photos = item.photos;
      let lessonCostUsd = 0;

      const recordUsage = (usage, modelStr) => {
        if (modelStr) setActiveModelName(modelStr);
        const delta = Number(usage?.cost_usd || 0);
        if (delta > 0) {
          lessonCostUsd += delta;
          sessionCostAccum += delta;
          const nextTotal = addTotalAiCost(delta);
          setCostTracker({
            lastLessonUsd: lessonCostUsd,
            sessionUsd: sessionCostAccum,
            totalUsd: nextTotal,
          });
        }
      };

      setCurrentLessonId(lesson.id);
      setLiveStepsLog([]);
      setCurrentStepMsg(`[${idx + 1}/${queue.length}] Khởi động kiểm tra "${lesson.title_de}"...`);

      try {
        if (photosLazy && onFetchLessonSource) {
          setCurrentStepMsg(`[${idx + 1}/${queue.length}] Đang tải ảnh gốc từ Supabase...`);
          const rawSource = await onFetchLessonSource(lesson.id);
          photos = parseSavedPhotos(rawSource);
          pushLiveLog(`✓ Đã tải ${photos.length} ảnh gốc từ Supabase`);
        }

        const needsStudyPack = autoFillStudyPack && thinStudyPack;
        const relatedLessonsDigest = buildRelatedLessonsDigest(lesson);

        // TRƯỜNG HỢP A: Bài dán chữ (không có ảnh gốc)
        if (photos.length === 0) {
          const textOnlyNeedsRepair = item.hasLawBug || item.hasVerboseBloat || item.hasJunk || englishLeak;
          if (textOnlyNeedsRepair && lesSecs.length > 0) {
            setCurrentStepMsg(`[${idx + 1}/${queue.length}] Bài chữ có lỗi/phình dài — Đang làm sạch & cô đọng...`);
            const existingRawText = lesSecs.map((s) => `## ${s.heading_de || ''}\n${s.content_de || ''}`).join('\n\n');
            const aiRes = await callApiWithRetry(
              'import_onenote',
              {
                rawText: `[LÀM SẠCH, SỬA LỖI LUẬT/DỊCH & CÔ ĐỌNG BÀI "${lesson.title_de}"]:\n\n${existingRawText}`,
                images: [],
                existingSubjects: subjects,
                targetSubjectId: lesson.subject_id || null,
                targetSubjectName: subject?.title_de || '',
                teachingOnly: true,
                relatedLessonsDigest,
              },
              { onWait: (m) => setCurrentStepMsg(m), shouldStop, onUsage: recordUsage }
            );
            const rebuiltLesson = Array.isArray(aiRes?.lessons) ? aiRes.lessons[0] : null;
            const finalSections = Array.isArray(rebuiltLesson?.sections) ? rebuiltLesson.sections : [];
            if (finalSections.length > 0) {
              let sp = null;
              if (needsStudyPack) {
                try {
                  const packDigest = finalSections.map((s) => `## ${s.heading_de || ''}\n${s.content_de || ''}\n${s.content_vn || ''}`).join('\n\n');
                  sp = await callApiWithRetry(
                    'generate_study_pack',
                    { lessonTitle: lesson.title_de, sectionsText: packDigest },
                    { onWait: (m) => setCurrentStepMsg(m), shouldStop, onUsage: recordUsage }
                  );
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
                costUsd: lessonCostUsd,
                summary: `Đã làm sạch & cô đọng bài dán chữ (${finalSections.length} mục · ${formatUsd(lessonCostUsd)}).`,
              });
            }
          } else if (needsStudyPack && lesSecs.length > 0) {
            setCurrentStepMsg(`[${idx + 1}/${queue.length}] Đang bổ sung Từ vựng / Flashcard / Test...`);
            const digest = lesSecs.map((s) => `## ${s.heading_de || ''}\n${s.content_de || ''}\n${s.content_vn || ''}`).join('\n\n');
            const studyPack = await callApiWithRetry(
              'generate_study_pack',
              { lessonTitle: lesson.title_de, sectionsText: digest },
              { onWait: (m) => setCurrentStepMsg(m), shouldStop, onUsage: recordUsage }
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
              costUsd: lessonCostUsd,
              summary: `Đã bổ sung đầy đủ Từ vựng / Flashcard / Bài Test (${formatUsd(lessonCostUsd)}).`,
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

        // TRƯỜNG HỢP B: Bài có ảnh bản gốc -> PHA 1: OCR Cache (0$) hoặc ĐỌC SONG SONG 3 ẢNH / LƯỢT (NHANH GẤP 3 LẦN!)
        const pagesToScan = photos.slice(0, 10);
        const fingerprint = computePhotosFingerprint(pagesToScan);
        let cleanOcrSource = getCachedOcr(lesson.id, fingerprint);
        const usedOcrCache = Boolean(cleanOcrSource);

        if (!usedOcrCache) {
          const ocrResultsByIndex = new Array(pagesToScan.length).fill('');
          const BATCH_SIZE = 3;
          let ocrDone = 0;

          for (let start = 0; start < pagesToScan.length; start += BATCH_SIZE) {
            if (shouldStop()) throw new Error('__STOPPED_BY_USER__');
            const sliceEnd = Math.min(pagesToScan.length, start + BATCH_SIZE);
            setCurrentStepMsg(
              `[${idx + 1}/${queue.length}] Pha 1/3: Đọc OCR song song trang ${start + 1}–${sliceEnd}/${pagesToScan.length}...`
            );

            await Promise.all(
              pagesToScan.slice(start, sliceEnd).map(async (ph, offset) => {
                const pIdx = start + offset;
                const ocrRes = await callApiWithRetry(
                  'ocr_pdf_page',
                  {
                    pageNum: pIdx + 1,
                    image: { base64: ph.base64, mimeType: ph.mimeType },
                    existingText: '',
                  },
                  { onWait: (m) => setCurrentStepMsg(`[Trang ${pIdx + 1}] ${m}`), shouldStop, onUsage: recordUsage }
                );
                if (ocrRes?.text) {
                  ocrResultsByIndex[pIdx] = `=== Seite ${pIdx + 1} (${ph.label || `Trang ${pIdx + 1}`}) ===\n${ocrRes.text}`;
                }
                ocrDone += 1;
                setCurrentStepMsg(
                  `[${idx + 1}/${queue.length}] Pha 1/3: Đã đọc OCR ${ocrDone}/${pagesToScan.length} trang ảnh...`
                );
              })
            );
          }

          cleanOcrSource = ocrResultsByIndex.filter(Boolean).join('\n\n').trim();
          if (cleanOcrSource.length >= 30) {
            saveCachedOcr(lesson.id, fingerprint, cleanOcrSource);
          }
          pushLiveLog(`✓ Pha 1 xong: OCR ${pagesToScan.length} trang ảnh (${formatUsd(lessonCostUsd)})`);
        } else {
          pushLiveLog(`✓ Pha 1 xong: Dùng lại bản OCR đã lưu (0$)`);
        }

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

        // Bước 2: Kiểm tra nhanh cục bộ (0$) trước khi tốn tiền gọi AI thẩm định!
        const localCleanEnough =
          lesSecs.length >= 3 &&
          item.totalDeChars >= 1600 &&
          !item.hasLawBug &&
          !item.hasVerboseBloat &&
          !item.hasJunk &&
          !englishLeak &&
          !item.suspiciousShort;

        if (economyMode && localCleanEnough && !needsStudyPack) {
          okCount++;
          updateRecord(lesson.id, {
            status: 'ok',
            coverage: 100,
            missingCount: 0,
            costUsd: lessonCostUsd,
            summary: `Đã kiểm tra cấu trúc/luật/độ dài đạt chuẩn (0$ thẩm định · ${formatUsd(lessonCostUsd)}).`,
          });
          processed++;
          setQueuedIdsSet((prev) => {
            const next = new Set(prev);
            next.delete(lesson.id);
            return next;
          });
          setSessionStats({ processed, total: queue.length, patched: patchedCount, ok: okCount, errors: errCount });
          continue;
        }

        // Chỉ gọi AI thẩm định khi bài có dấu hiệu nghi ngờ thiếu/lỗi/ngắn/rác
        setCurrentStepMsg(`[${idx + 1}/${queue.length}] Đang thẩm định luật, số liệu & bản dịch DE/VN...`);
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
          { onWait: (m) => setCurrentStepMsg(m), shouldStop, onUsage: recordUsage }
        );

        let lessonModel = auditRes?._model || '';
        const missingItems = Array.isArray(auditRes?.missing_items) ? auditRes.missing_items : [];
        const criticalErrors = Array.isArray(auditRes?.critical_errors) ? auditRes.critical_errors : [];
        const coverage = Number(auditRes?.coverage_percent ?? (missingItems.length === 0 ? 100 : 60));
        const hasEnglish = Boolean(auditRes?.has_english_leak) || englishLeak;
        const hasFactOrTransErr =
          Boolean(auditRes?.has_factual_or_translation_errors) || item.hasLawBug || criticalErrors.length > 0;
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

        pushLiveLog(`✓ Thẩm định xong: độ phủ ~${coverage}% (${missingItems.length} ý thiếu · ${criticalErrors.length} lỗi)`);

        if (!hasMissing && !hasEnglish && !needsStudyPack) {
          okCount++;
          updateRecord(lesson.id, {
            status: 'ok',
            coverage: Math.max(95, coverage),
            missingCount: 0,
            model: lessonModel,
            costUsd: lessonCostUsd,
            summary: `${auditRes?.summary_vn || 'Đã thẩm định DE+VN: đủ 100%, chuẩn luật/toán IHK.'} (${formatUsd(lessonCostUsd)})`,
          });
          processed++;
          setSessionStats({ processed, total: queue.length, patched: patchedCount, ok: okCount, errors: errCount });
          continue;
        }

        // Bước 3: TỰ ĐỘNG VÁ BÀI (PHA 2 + PHA 3)
        let studyPack = null;

        if (!hasMissing && !hasEnglish && needsStudyPack) {
          setCurrentStepMsg(`[${idx + 1}/${queue.length}] Pha 3/3: Sinh Từ vựng / Flashcard / Test...`);
          const packDigest = lesSecs.map((s) => `## ${s.heading_de || ''}\n${s.content_de || ''}\n${s.content_vn || ''}`).join('\n\n');
          studyPack = await callApiWithRetry(
            'generate_study_pack',
            { lessonTitle: lesson.title_de, sectionsText: packDigest },
            { onWait: (m) => setCurrentStepMsg(m), shouldStop, onUsage: recordUsage }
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
            model: lessonModel,
            costUsd: lessonCostUsd,
            summary: `Nội dung đủ 100%; đã bổ sung Từ vựng/Flashcards/Test (${vCount}→+ từ · ${formatUsd(lessonCostUsd)}).`,
          });
        } else if (forceFullRewrite || coverage < 75 || lesSecs.length <= 2 || missingItems.length >= 3) {
          const reasons = [];
          if (hasFactOrTransErr) reasons.push('lỗi luật/toán/dịch VN');
          if (hasBloat) reasons.push('quá dài/nhồi luật');
          if (isStubby) reasons.push('ngắn cụt/thiếu bài');
          if (hasJunkOrDup) reasons.push('rác định dạng/lặp');
          if (hasEnglish) reasons.push('dính tiếng Anh');
          if (missingItems.length > 0) reasons.push(`thiếu ${missingItems.length} ý`);
          const reasonTag = reasons.length > 0 ? reasons.join(', ') : `chỉ đạt ${coverage}%`;

          const errGuidance = [...criticalErrors, ...missingItems.map((m) => `${m.heading_de}: ${m.missing_details_vn}`)]
            .filter(Boolean)
            .slice(0, 6)
            .join('\n- ');

          setCurrentStepMsg(`[${idx + 1}/${queue.length}] Pha 2/3: Dựng lại toàn bài kèm [Trang X] & liên kết môn học...`);

          const aiRes = await callApiWithRetry(
            'import_onenote',
            {
              rawText: `[DỰNG LẠI SẠCH 100% BÀI "${lesson.title_de}" — GẮN TRÍCH DẪN [Seite X]/[Trang X] & KHẮC PHỤC TRIỆT ĐỂ CÁC LỖI SAU]:\n${
                errGuidance ? `- ${errGuidance}\n\n` : ''
              }[TÀI LIỆU GỐC HOÀN CHỈNH]:\n${cleanOcrSource}`,
              images: [],
              existingSubjects: subjects,
              targetSubjectId: lesson.subject_id || null,
              targetSubjectName: subject?.title_de || '',
              teachingOnly: true,
              relatedLessonsDigest,
            },
            { onWait: (m) => setCurrentStepMsg(m), shouldStop, onUsage: recordUsage }
          );

          if (aiRes?._model) lessonModel = aiRes._model;
          const rebuiltLesson = Array.isArray(aiRes?.lessons) ? aiRes.lessons[0] : null;
          let finalSections = Array.isArray(aiRes?.lessons)
            ? aiRes.lessons.flatMap((l) => (Array.isArray(l.sections) ? l.sections : []))
            : [];

          if (!rebuiltLesson || finalSections.length === 0) {
            throw new Error('AI không trả về các mục hợp lệ khi dựng lại bài.');
          }
          pushLiveLog(`✓ Pha 2 xong: Đã dựng ${finalSections.length} mục bằng ${formatAiModelLabel(lessonModel)}`);

          if (needsStudyPack) {
            setCurrentStepMsg(`[${idx + 1}/${queue.length}] Pha 3/3: Sinh Từ vựng / Flashcard / Test...`);
            try {
              const packDigest = finalSections.map((s) => `## ${s.heading_de || ''}\n${s.content_de || ''}\n${s.content_vn || ''}`).join('\n\n');
              studyPack = await callApiWithRetry(
                'generate_study_pack',
                { lessonTitle: lesson.title_de, sectionsText: packDigest },
                { onWait: (m) => setCurrentStepMsg(m), shouldStop, onUsage: recordUsage }
              );
              pushLiveLog(`✓ Pha 3 xong: Sinh trọn bộ Từ vựng / Flashcard / Test`);
            } catch {
              // ignore
            }
          }

          setCurrentStepMsg(`[${idx + 1}/${queue.length}] Đang lưu bản hoàn chỉnh vào Supabase...`);
          await onApplyLessonUpgrade({
            lessonId: lesson.id,
            updateMode: 'rewrite',
            studyPackMode: needsStudyPack && studyPack ? 'merge' : 'keep_only',
            keepOriginalTitle: true,
            upgradedLesson: { ...rebuiltLesson, sections: finalSections },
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
            costUsd: lessonCostUsd,
            summary: `Đã dựng lại sạch (${finalSections.length} mục, có [Trang X] · ${usedOcrCache ? 'OCR cache · ' : ''}${formatUsd(lessonCostUsd)}) — sửa ${reasonTag}.`,
          });
        } else {
          const names = missingItems.map((m) => m.heading_de).filter(Boolean).slice(0, 3).join(', ');
          setCurrentStepMsg(`[${idx + 1}/${queue.length}] Pha 2/3: Vá bù phẫu thuật ${missingItems.length} ý sót...`);
          const fillRes = await callApiWithRetry(
            'fill_missing_sections',
            {
              lessonTitle: lesson.title_de,
              sourceText: cleanOcrSource,
              existingHeadings: lesSecs.map((s) => s.heading_de || ''),
              missingItems,
            },
            { onWait: (m) => setCurrentStepMsg(m), shouldStop, onUsage: recordUsage }
          );

          if (fillRes?._model) lessonModel = fillRes._model;
          const extraSections = Array.isArray(fillRes?.sections) ? fillRes.sections : [];
          if (extraSections.length === 0) throw new Error('AI không trả về phần bổ sung hợp lệ.');
          pushLiveLog(`✓ Pha 2 xong: Vá bù +${extraSections.length} mục bằng ${formatAiModelLabel(lessonModel)}`);

          if (needsStudyPack) {
            setCurrentStepMsg(`[${idx + 1}/${queue.length}] Pha 3/3: Sinh Từ vựng / Flashcard / Test...`);
            try {
              const packDigest = [...lesSecs, ...extraSections]
                .map((s) => `## ${s.heading_de || ''}\n${s.content_de || ''}\n${s.content_vn || ''}`)
                .join('\n\n');
              studyPack = await callApiWithRetry(
                'generate_study_pack',
                { lessonTitle: lesson.title_de, sectionsText: packDigest },
                { onWait: (m) => setCurrentStepMsg(m), shouldStop, onUsage: recordUsage }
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
            costUsd: lessonCostUsd,
            summary: `Đã vá bù +${extraSections.length} mục còn sót (${names || `${missingItems.length} ý`} · ${formatUsd(lessonCostUsd)}).`,
          });
        }

        if (patchedCount > 0 && patchedCount % 4 === 0 && onReloadCurriculum) {
          onReloadCurriculum();
          patchedDirtyRef.current = false;
        }
      } catch (err) {
        if (err?.message === '__STOPPED_BY_USER__') break;
        if (err?.isOutOfCredits) {
          hitOutOfCredits = true;
          errCount++;
          updateRecord(lesson.id, {
            status: 'error',
            summary: 'Tài khoản OpenRouter hết số dư (402) — nạp thêm credit rồi bấm Chạy lại bài lỗi.',
          });
          break;
        }
        if (err?.isDailyQuota) {
          hitDailyQuota = true;
          errCount++;
          updateRecord(lesson.id, {
            status: 'error',
            summary: 'Tạm dừng do chạm hạn mức ngày — bấm Tiếp tục sau khi reset.',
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
      setQueuedIdsSet((prev) => {
        const next = new Set(prev);
        next.delete(lesson.id);
        return next;
      });
      setSessionStats({ processed, total: queue.length, patched: patchedCount, ok: okCount, errors: errCount });
    }

    if (patchedDirtyRef.current && onReloadCurriculum) {
      setCurrentStepMsg('Đang đồng bộ lại toàn bộ kho bài học...');
      await onReloadCurriculum();
      patchedDirtyRef.current = false;
    }

    setRunning(false);
    setStopping(false);
    setCurrentLessonId(null);
    setQueuedIdsSet(new Set());
    setCurrentStepMsg('');
    setLiveStepsLog([]);

    if (hitOutOfCredits) {
      setBannerType('error');
      setBannerMsg(
        `Đã dừng an toàn sau ${processed}/${queue.length} bài (tự vá ${patchedCount} · chi phí phiên: ${formatUsd(sessionCostAccum)}): OpenRouter hết số dư (402).`
      );
    } else if (hitDailyQuota) {
      setBannerType('warn');
      setBannerMsg(`Đã xử lý ${processed}/${queue.length} bài (tự vá ${patchedCount}, đủ sẵn ${okCount}).`);
    } else if (stopRequestedRef.current) {
      setBannerType('info');
      setBannerMsg(
        `Đã tạm dừng an toàn sau ${processed}/${queue.length} bài (tự vá ${patchedCount}, đủ sẵn ${okCount} · chi phí phiên: ${formatUsd(sessionCostAccum)}).`
      );
    } else {
      setBannerType(errCount > 0 ? 'warn' : 'success');
      setBannerMsg(
        `Hoàn tất quét tự động ${processed} bài: Tự vá ${patchedCount} bài · Đủ sẵn ${okCount} bài · Chi phí phiên: ${formatUsd(sessionCostAccum)}${
          errCount > 0 ? ` · ${errCount} bài lỗi (bấm "Chạy lại bài lỗi")` : ' · 0 lỗi!'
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
                Tự động Quét & Vá 100% bài bị thiếu (3 Pha · OpenRouter Live)
              </h2>
              <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400">
                Tự dò model sống · OCR song song 3x · Trích dẫn [Trang X] · Liên kết bài cùng môn · Đếm tiền từng xu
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
          {/* Đồng hồ đếm tiền trực tiếp */}
          <div className="px-3.5 py-2.5 rounded-2xl bg-emerald-50/80 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-2 font-bold text-emerald-900 dark:text-emerald-200 flex-wrap">
              <DollarSign className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>
                Bài vừa xong: <strong className="text-emerald-700 dark:text-emerald-300">{formatUsd(costTracker.lastLessonUsd)}</strong>
              </span>
              <span className="text-emerald-400">·</span>
              <span>
                Phiên này: <strong className="text-emerald-700 dark:text-emerald-300">{formatUsd(costTracker.sessionUsd)}</strong>
              </span>
              <span className="text-emerald-400">·</span>
              <span>
                Tổng cộng trên máy: <strong className="text-emerald-700 dark:text-emerald-300">{formatUsd(costTracker.totalUsd)}</strong>
              </span>
            </div>
            {costTracker.totalUsd > 0 && !running && (
              <button
                type="button"
                onClick={() => {
                  localStorage.removeItem(AI_COST_STORAGE_KEY);
                  setCostTracker({ lastLessonUsd: 0, sessionUsd: 0, totalUsd: 0 });
                }}
                className="text-[10px] font-bold text-slate-500 hover:text-rose-500 underline"
              >
                Đặt lại đồng hồ
              </button>
            )}
          </div>

          {/* CẢNH BÁO TỰ ĐỘNG 0ms: CỤM BÀI XÉ LẺ */}
          {splitPdfClusters.length > 0 && onMergeLessonGroup && (
            <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/50 border-2 border-amber-400 dark:border-amber-700 space-y-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="space-y-0.5 text-xs">
                  <p className="font-extrabold text-amber-950 dark:text-amber-100 flex items-center gap-1.5">
                    <GitMerge className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                    Tự động phát hiện {splitPdfClusters.length} cụm bài bị xé lẻ từ cùng 1 file PDF!
                  </p>
                  <p className="text-[11px] text-amber-800 dark:text-amber-200">
                    Bấm 1 nút để app tự gom sạch các cụm bị tách (VD: <code>{splitPdfClusters[0].baseName}</code>) về đúng 1 bài trước khi quét sửa.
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

            <label className="flex items-start gap-2 cursor-pointer text-[11px] text-emerald-800 dark:text-emerald-200">
              <input
                type="checkbox"
                disabled={running}
                checked={economyMode}
                onChange={(e) => setEconomyMode(e.target.checked)}
                className="mt-0.5 rounded border-emerald-400 text-emerald-600 focus:ring-emerald-500"
              />
              <span>
                <strong>Chế độ Tiết kiệm tiền tối đa:</strong> Tự bỏ qua bước thẩm định AI tốn tiền với các bài đã đủ mục & sạch lỗi cục bộ, giữ nguyên cache OCR & cô đọng từ ngữ để tiết kiệm ~35–50% chi phí.
              </span>
            </label>
          </div>

          {/* Live Running Progress Panel (CÓ ĐỒNG HỒ GIÂY + NHẬT KÝ BƯỚC TRỰC TIẾP) */}
          {running && (
            <div className="p-4 rounded-2xl bg-indigo-50 dark:bg-indigo-950/50 border-2 border-indigo-400 dark:border-indigo-700 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 text-xs font-extrabold text-indigo-900 dark:text-indigo-100">
                  <Loader2 className="w-4 h-4 animate-spin text-indigo-600 dark:text-indigo-400 shrink-0" />
                  <span>
                    Đang chạy ({sessionStats.processed}/{sessionStats.total} bài · {progressPct}%)
                  </span>
                </div>
                <div className="flex items-center gap-2 text-[11px] font-bold">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/80 dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                    <Clock className="w-3 h-3" /> {lessonElapsedSec}s
                  </span>
                  <span className="text-emerald-700 dark:text-emerald-300">
                    Vá: {sessionStats.patched} · Đủ: {sessionStats.ok}
                  </span>
                </div>
              </div>
              <div className="h-2.5 bg-white dark:bg-slate-900 rounded-full overflow-hidden border border-indigo-200 dark:border-indigo-800">
                <div
                  className="h-full bg-gradient-to-r from-indigo-600 to-emerald-500 transition-all duration-500"
                  style={{ width: `${Math.max(5, progressPct)}%` }}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold text-indigo-900 dark:text-indigo-100 truncate">
                  {currentStepMsg || 'Đang xử lý...'}
                </p>
                {activeModelName && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 border border-indigo-300 dark:border-indigo-700 shrink-0">
                    Model: {formatAiModelLabel(activeModelName)}
                  </span>
                )}
              </div>
              {liveStepsLog.length > 0 && (
                <div className="pt-1.5 border-t border-indigo-200/70 dark:border-indigo-800/70 space-y-0.5">
                  {liveStepsLog.map((lg, i) => (
                    <div key={i} className="text-[11px] font-medium text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-2">
                      <span className="truncate">{lg.text}</span>
                      <span className="text-[10px] text-slate-400 shrink-0">{lg.sec}s</span>
                    </div>
                  ))}
                </div>
              )}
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

          {/* Filter Pills */}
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

          {/* Per-Lesson List (ẨN SẠCH LỖI CŨ KHI BÀI ĐANG CHẠY HOẶC ĐANG XẾP HÀNG CHẠY LẠI!) */}
          <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
            {visibleItems.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-2xl">
                Không có bài học nào trong mục lọc này.
              </div>
            ) : (
              visibleItems.map((item) => {
                const { lesson, subject, sections: lesSecs, photos, englishLeak, suspiciousShort, thinStudyPack, record } = item;
                const isActive = currentLessonId === lesson.id;
                const isQueuedNow = running && !isActive && queuedIdsSet.has(lesson.id);
                const st = record?.status;

                return (
                  <div
                    key={lesson.id}
                    className={`p-3 rounded-2xl border transition flex items-start justify-between gap-3 text-xs ${
                      isActive
                        ? 'bg-indigo-50/90 dark:bg-indigo-950/60 border-indigo-500 ring-1 ring-indigo-400'
                        : isQueuedNow
                        ? 'bg-slate-50/80 dark:bg-slate-800/40 border-indigo-200 dark:border-indigo-900/60'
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
                            <Loader2 className="w-3 h-3 animate-spin" /> Đang xử lý ({lessonElapsedSec}s)
                          </span>
                        ) : isQueuedNow ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300">
                            Đang chờ tới lượt...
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
                        ) : item.hasLawBug || item.hasVerboseBloat || item.hasJunk || englishLeak || suspiciousShort || thinStudyPack ? (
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
                        {!isActive && !isQueuedNow && record?.model && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-indigo-50 dark:bg-indigo-950/70 text-indigo-600 dark:text-indigo-300 border border-indigo-200/70 dark:border-indigo-800/70">
                            {formatAiModelLabel(record.model)}
                          </span>
                        )}
                        {item.hasLawBug && !st && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-600 text-white">Nghi lỗi luật/dịch</span>
                        )}
                        {item.hasVerboseBloat && !st && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-purple-600 text-white">Quá dài/nhồi luật</span>
                        )}
                        {suspiciousShort && !st && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-orange-500 text-white">Ngắn cụt/thiếu bài</span>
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

                      {isActive ? (
                        <p className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 leading-snug">
                          {currentStepMsg || 'Đang xử lý...'}
                        </p>
                      ) : isQueuedNow ? (
                        <p className="text-[11px] text-slate-400 italic">Đã xếp hàng chạy lại, đang chờ bài phía trên xong...</p>
                      ) : (
                        record?.summary && (
                          <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-snug">{record.summary}</p>
                        )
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
            OCR song song 3 trang/lượt · Tự dò model sống OpenRouter · Không hiện lỗi cũ khi đang chạy.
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
