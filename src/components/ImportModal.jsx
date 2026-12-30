import React, { useState, useRef, useEffect } from 'react';
import {
  X,
  Sparkles,
  FileText,
  Image as ImageIcon,
  Upload,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Trash2,
  Filter,
  RotateCcw,
  Layers,
  Check,
  CheckCheck,
  Folder,
  Plus,
  Lock,
  Eye,
  ZoomIn,
  ZoomOut,
  ChevronLeft,
  ChevronRight,
  RotateCw,
  Tag,
  ExternalLink,
  GitMerge,
  DollarSign,
} from 'lucide-react';
import { callGeminiApi } from '../lib/api';
import {
  saveImportedOcrCache,
  buildSmartRelatedLessonsContext,
} from '../lib/lessonLinker';

const AI_COST_STORAGE_KEY = 'lernplan2028_ai_cost_v1';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function normalizeFileKey(name = '') {
  return String(name || '')
    .toLowerCase()
    .replace(/\.pdf$/i, '')
    .replace(/\.(png|jpe?g|webp|heic)$/i, '')
    .replace(/\s*\(tr\.?[^)]*\)\s*$/i, '')
    .replace(/[\s_\-]+/g, ' ')
    .trim();
}

// Chống retry vô ích trên 413/402, ghi nhận chi phí thực tế từng lượt gọi
async function callApiWithRetry(action, payload, { maxRetries = 2, onWait = null, onUsage = null } = {}) {
  let attempt = 0;
  while (true) {
    try {
      const res = await callGeminiApi(action, payload);
      if (onUsage && res?._usage) {
        onUsage(res._usage, res?._model || '');
      }
      return res;
    } catch (err) {
      const msg = String(err?.message || '');
      if (/\(413\)|request too large|context_length_exceeded|vượt quá trần token/i.test(msg)) {
        throw err;
      }
      if (/\(402\)|insufficient credits|hết số dư/i.test(msg)) {
        throw err;
      }
      const isRetryable =
        /\(429\)|rate.?limit|too many requests|504|503|502|500|gateway|overloaded|timeout|network|fetch/i.test(msg);
      if (!isRetryable || attempt >= maxRetries) {
        throw err;
      }
      attempt += 1;
      const waitSec = attempt === 1 ? 6 : 12;
      if (onWait) {
        onWait(`AI đang chạm nhịp giới hạn tốc độ, tự động thử lại lần ${attempt}/${maxRetries} sau ${waitSec} giây...`);
      }
      await sleep(waitSec * 1000);
    }
  }
}

const SAMPLE_GEMA = `GEMA & Urheberrecht bei VA (Stichpunkte Lehrer)

1. UrhG: schützt geistige Schöpfungen (Musik, Texte, Fotos). Entsteht autom. mit Schöpfung -> keine Anmeldung nötig! Schutzfrist: 70 J. nach Tod d. Urhebers (§ 64 UrhG), danach gemeinfrei.

2. GEMA = Verwertungsgesellschaft -> nimmt Nutzungsrechte von Komponisten & Textdichtern wahr.

3. Pflichten Veranstalter:
- Jede öffentl. Wiedergabe geschützter Musik (Live, DJ, Hintergrundmusik) VOR VA anmelden!
- Tarife abhängig von: Raumgröße (m²), Eintritt (Brutto), Art (Live vs. Tonträger).
- Nach Live-VA: Musikfolge (Setlist) einreichen.

4. Nichtanmeldung -> doppelter Tarif (100% Kontrollzuschlag als Schadensersatz).`;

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
        reject(new Error('Không tải được trình đọc PDF. Vui lòng kiểm tra kết nối mạng.'));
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

async function compressImageFile(file, maxWidth = 1400, quality = 0.8) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Không đọc được ảnh.'));
    reader.onload = () => {
      const img = new window.Image();
      img.onerror = () => reject(new Error('Định dạng ảnh không hợp lệ.'));
      img.onload = () => {
        let { width, height } = img;
        if (width > maxWidth) {
          height = Math.round((height * maxWidth) / width);
          width = maxWidth;
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        const base64 = dataUrl.split(',')[1];
        resolve({ base64, mimeType: 'image/jpeg', dataUrl, name: file.name });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

async function inspectPdfPageVisual(pdfDoc, pageNum, pdfjsLib) {
  const page = await pdfDoc.getPage(pageNum);

  const textContent = await page.getTextContent();
  const text = (textContent.items || [])
    .map((item) => item.str || '')
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  let hasEmbeddedImage = false;
  try {
    const ops = await page.getOperatorList();
    const imgOps = new Set([
      pdfjsLib?.OPS?.paintImageXObject,
      pdfjsLib?.OPS?.paintInlineImageXObject,
      pdfjsLib?.OPS?.paintImageMaskXObject,
    ]);
    hasEmbeddedImage = (ops.fnArray || []).some((fn) => imgOps.has(fn));
  } catch {
    hasEmbeddedImage = false;
  }

  let inkRatio = 0;
  let thumbUrl = '';
  try {
    const baseVp = page.getViewport({ scale: 1 });
    const scale = Math.min(1, 220 / Math.max(1, baseVp.width));
    const vp = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;

    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let darkCount = 0;
    const totalPixels = pixels.length / 4;
    for (let i = 0; i < pixels.length; i += 16) {
      const r = pixels[i];
      const g = pixels[i + 1];
      const b = pixels[i + 2];
      if (r < 242 || g < 242 || b < 242) darkCount++;
    }
    inkRatio = (darkCount * 4) / Math.max(1, totalPixels);
    thumbUrl = canvas.toDataURL('image/jpeg', 0.62);
  } catch {
    inkRatio = text.length > 0 ? 0.05 : 0;
  }

  const isBlank = text.length < 15 && inkRatio < 0.006;
  const needsOcr = !isBlank && (hasEmbeddedImage || text.length < 350);

  return {
    pageNum,
    text,
    charCount: text.length,
    hasEmbeddedImage,
    inkRatio,
    isBlank,
    needsOcr,
    ocrDone: false,
    ocrFailed: false,
    thumbUrl,
  };
}

async function renderPdfPageToJpeg(pdfDoc, pageNum, maxWidth = 1400, quality = 0.8) {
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

export default function ImportModal({
  subjects = [],
  existingLessons = [],
  sections = [],
  defaultSubjectId = '',
  onCreateSubject,
  onOpenExistingLesson = null,
  onClose,
  onSaveImportedData,
  onBatchComplete,
}) {
  const [mode, setMode] = useState('pdf');
  const [selectedSubjectId, setSelectedSubjectId] = useState(defaultSubjectId || '');
  const [showNewSubjectForm, setShowNewSubjectForm] = useState(false);
  const [newSubCode, setNewSubCode] = useState('');
  const [newSubDe, setNewSubDe] = useState('');
  const [newSubVn, setNewSubVn] = useState('');
  const [creatingSubject, setCreatingSubject] = useState(false);

  const [rawText, setRawText] = useState('');
  const [manualSourceTag, setManualSourceTag] = useState('');
  const [images, setImages] = useState([]);
  const [showImportedFilesList, setShowImportedFilesList] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  // Đồng hồ chi phí trực tiếp (chia sẻ cùng kho lưu trữ với BatchAuditModal)
  const [sessionCostUsd, setSessionCostUsd] = useState(0);
  const [totalCostUsd, setTotalCostUsd] = useState(() => loadTotalAiCost());
  const isOpenRouterRef = useRef(false);

  const recordUsage = (usage, modelStr) => {
    if (modelStr && /^openrouter\//i.test(modelStr)) {
      isOpenRouterRef.current = true;
    }
    const delta = Number(usage?.cost_usd || 0);
    if (delta > 0) {
      setSessionCostUsd((prev) => Number((prev + delta).toFixed(6)));
      setTotalCostUsd(addTotalAiCost(delta));
    }
  };

  const paceDelay = async (ms) => {
    if (isOpenRouterRef.current) return;
    await sleep(ms);
  };

  // Bộ não liên kết xuyên bài: tự trích bảng số liệu & Situation từ tối đa 2 bài liên quan nhất (hoặc bài đã chọn tay!)
  const buildRelatedLessonsDigest = (subjectIdHint = '', subjectNameHint = '', targetTitle = '', targetText = '') => {
    let targetSubId = subjectIdHint || selectedSubjectId || '';
    if (!targetSubId && subjectNameHint) {
      const lo = String(subjectNameHint).toLowerCase();
      const matched = subjects.find(
        (s) => s.title_de.toLowerCase().includes(lo) || lo.includes(s.title_de.split('·')[0].trim().toLowerCase())
      );
      if (matched) targetSubId = matched.id;
    }
    const filesMap = {};
    (existingLessons || []).forEach((l) => {
      filesMap[l.id] = l.sourceFiles || [];
    });
    return buildSmartRelatedLessonsContext({
      targetTitle,
      targetText,
      targetSubjectId: targetSubId,
      manualLinkedLessonIds,
      lessons: existingLessons || [],
      sections: sections || [],
      lessonSourceFilesMap: filesMap,
      maxChars: 2800,
    });
  };

  // PDF state
  const [pdfFileName, setPdfFileName] = useState('');
  const [droppedPdfNames, setDroppedPdfNames] = useState([]);
  const [skipOcrCleanTextPdf, setSkipOcrCleanTextPdf] = useState(false);
  const [manualLinkedLessonIds, setManualLinkedLessonIds] = useState([]);
  const [pdfPages, setPdfPages] = useState([]);
  const [pdfSummary, setPdfSummary] = useState('');
  const [pdfGroups, setPdfGroups] = useState([]);
  const [pdfSkipped, setPdfSkipped] = useState([]);
  const [pdfStage, setPdfStage] = useState('upload');
  const [scanProgress, setScanProgress] = useState({ done: 0, total: 0 });
  const [batchProgress, setBatchProgress] = useState({ current: 0, total: 0, label: '', doneCount: 0, failList: [] });

  const pdfDocsRef = useRef([]);
  const pdfInputRef = useRef(null);
  const imgInputRef = useRef(null);
  const highResPdfCacheRef = useRef({});

  const resolvePdfPageLocation = (globalPageNum) => {
    const entries = pdfDocsRef.current || [];
    for (const entry of entries) {
      if (globalPageNum >= entry.startPage && globalPageNum < entry.startPage + entry.numPages) {
        return { doc: entry.doc, localPageNum: globalPageNum - entry.startPage + 1, fileName: entry.fileName };
      }
    }
    return null;
  };

  const renderVirtualPdfPageToJpeg = async (globalPageNum, maxWidth = 1400, quality = 0.8) => {
    const loc = resolvePdfPageLocation(globalPageNum);
    if (!loc) throw new Error(`Không tìm thấy trang ${globalPageNum} trong file PDF.`);
    return renderPdfPageToJpeg(loc.doc, loc.localPageNum, maxWidth, quality);
  };

  // Fullscreen Preview & Zoom State
  const [previewModal, setPreviewModal] = useState(null);
  const [previewZoom, setPreviewZoom] = useState(1);
  const [previewRotate, setPreviewRotate] = useState(0);
  const [previewHighResUrl, setPreviewHighResUrl] = useState('');
  const [previewLoadingImg, setPreviewLoadingImg] = useState(false);
  const [previewDragOffsetY, setPreviewDragOffsetY] = useState(0);
  const [previewIsPanning, setPreviewIsPanning] = useState(false);

  const previewStageRef = useRef(null);
  const previewWheelFlipRef = useRef(0);
  const previewPanRef = useRef({ active: false, moved: false, startX: 0, startY: 0, scrollLeft: 0, scrollTop: 0 });
  const previewTouchRef = useRef({ mode: null, startX: 0, startY: 0, startDist: 0, startZoom: 1, moved: false });

  useEffect(() => {
    let cancelled = false;
    if (!previewModal || previewModal.kind !== 'pdf') {
      setPreviewHighResUrl('');
      setPreviewLoadingImg(false);
      return undefined;
    }

    const pageNum = previewModal.pageNum;
    const cached = highResPdfCacheRef.current[pageNum];
    if (cached) {
      setPreviewHighResUrl(cached);
      setPreviewLoadingImg(false);
      return undefined;
    }

    const fallbackThumb = pdfPages.find((p) => p.pageNum === pageNum)?.thumbUrl || '';
    setPreviewHighResUrl(fallbackThumb);

    if (!pdfDocsRef.current || pdfDocsRef.current.length === 0) {
      setPreviewLoadingImg(false);
      return undefined;
    }

    setPreviewLoadingImg(true);
    renderVirtualPdfPageToJpeg(pageNum, 1600, 0.85)
      .then((rendered) => {
        if (cancelled) return;
        highResPdfCacheRef.current[pageNum] = rendered.dataUrl;
        setPreviewHighResUrl(rendered.dataUrl);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setPreviewLoadingImg(false);
      });

    return () => {
      cancelled = true;
    };
  }, [previewModal, pdfPages]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (previewModal) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setPreviewModal(null);
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          if (previewModal.kind === 'pdf' && previewModal.pageNum > 1) {
            setPreviewZoom(1);
            setPreviewRotate(0);
            setPreviewModal((prev) => (prev ? { ...prev, pageNum: prev.pageNum - 1 } : null));
          } else if (previewModal.kind === 'image' && previewModal.index > 0) {
            setPreviewZoom(1);
            setPreviewRotate(0);
            setPreviewModal((prev) => (prev ? { ...prev, index: prev.index - 1 } : null));
          }
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          if (previewModal.kind === 'pdf' && previewModal.pageNum < pdfPages.length) {
            setPreviewZoom(1);
            setPreviewRotate(0);
            setPreviewModal((prev) => (prev ? { ...prev, pageNum: prev.pageNum + 1 } : null));
          } else if (previewModal.kind === 'image' && previewModal.index < images.length - 1) {
            setPreviewZoom(1);
            setPreviewRotate(0);
            setPreviewModal((prev) => (prev ? { ...prev, index: prev.index + 1 } : null));
          }
        } else if (e.key === '+' || e.key === '=') {
          setPreviewZoom((z) => Math.min(3.5, Number((z + 0.4).toFixed(2))));
        } else if (e.key === '-') {
          setPreviewZoom((z) => Math.max(1, Number((z - 0.4).toFixed(2))));
        } else if (e.key === '0') {
          setPreviewZoom(1);
          setPreviewRotate(0);
        } else if (e.key === 'r' || e.key === 'R') {
          setPreviewRotate((r) => (r + 90) % 360);
        }
        return;
      }

      if (e.key === 'Escape' && !loading && pdfStage !== 'importing') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewModal, pdfPages.length, images.length, loading, pdfStage, onClose]);

  useEffect(() => {
    const el = previewStageRef.current;
    if (!el || !previewModal) return undefined;
    if (previewModal.kind === 'pdf' && previewModal.tab === 'text') return undefined;

    const onWheel = (e) => {
      if (e.ctrlKey) {
        e.preventDefault();
        const delta = -e.deltaY * 0.012;
        setPreviewZoom((z) => Math.min(3.5, Math.max(1, Number((z + delta).toFixed(2)))));
        return;
      }
      if (previewZoom <= 1.02 && Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.4 && Math.abs(e.deltaX) > 26) {
        const isPdf = previewModal.kind === 'pdf';
        const total = isPdf ? pdfPages.length : images.length;
        const pos = isPdf ? previewModal.pageNum : previewModal.index + 1;
        const goingNext = e.deltaX > 0;
        const goingPrev = e.deltaX < 0;
        const now = Date.now();
        if (goingNext && pos < total) {
          e.preventDefault();
          if (now - previewWheelFlipRef.current > 360) {
            previewWheelFlipRef.current = now;
            setPreviewZoom(1);
            setPreviewRotate(0);
            setPreviewModal((prev) =>
              prev ? (prev.kind === 'pdf' ? { ...prev, pageNum: prev.pageNum + 1 } : { ...prev, index: prev.index + 1 }) : null
            );
          }
        } else if (goingPrev && pos > 1) {
          e.preventDefault();
          if (now - previewWheelFlipRef.current > 360) {
            previewWheelFlipRef.current = now;
            setPreviewZoom(1);
            setPreviewRotate(0);
            setPreviewModal((prev) =>
              prev ? (prev.kind === 'pdf' ? { ...prev, pageNum: prev.pageNum - 1 } : { ...prev, index: prev.index - 1 }) : null
            );
          }
        }
      }
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [previewModal, previewZoom, pdfPages.length, images.length]);

  const openPdfPagePreview = (pageNum, tab = 'image') => {
    setPreviewZoom(1);
    setPreviewRotate(0);
    setPreviewModal({ kind: 'pdf', pageNum, tab });
  };

  const openUploadedImagePreview = (index) => {
    setPreviewZoom(1);
    setPreviewRotate(0);
    setPreviewModal({ kind: 'image', index });
  };

  const selectedSubjectObj = subjects.find((s) => s.id === selectedSubjectId) || null;

  const candidateKeys = (() => {
    if (mode === 'pdf') {
      const names = droppedPdfNames.length > 0 ? droppedPdfNames : pdfFileName ? [pdfFileName] : [];
      return names.map(normalizeFileKey).filter((k) => k.length >= 3);
    }
    const k = normalizeFileKey(manualSourceTag);
    return k.length >= 3 ? [k] : [];
  })();
  const duplicateMatches = (() => {
    if (!candidateKeys.length) return [];
    return (existingLessons || []).filter((les) => {
      const files = Array.isArray(les.sourceFiles) ? les.sourceFiles : [];
      return files.some((f) => {
        const fk = normalizeFileKey(f);
        return fk && candidateKeys.some((key) => fk === key || fk.includes(key) || key.includes(fk));
      });
    });
  })();

  const importedFilesOverview = (() => {
    const scoped = selectedSubjectId
      ? (existingLessons || []).filter((l) => l.subject_id === selectedSubjectId)
      : existingLessons || [];
    const items = [];
    scoped.forEach((les) => {
      const files = Array.isArray(les.sourceFiles) ? les.sourceFiles : [];
      if (files.length > 0) {
        files.forEach((f) => items.push({ fileName: f, lessonId: les.id, lessonTitle: les.title_de }));
      }
    });
    return items.sort((a, b) => a.fileName.localeCompare(b.fileName, 'de', { numeric: true }));
  })();

  const handleQuickCreateSubject = async () => {
    const cleanDe = newSubDe.trim();
    const cleanCode = newSubCode.trim().toUpperCase();
    if (!cleanDe && !cleanCode) {
      setError('Vui lòng nhập ít nhất Mã môn (VD: VKO, PuG, RW) hoặc Tên môn tiếng Đức.');
      return;
    }
    if (!onCreateSubject) return;
    setError('');
    setCreatingSubject(true);
    try {
      const fullDe = cleanCode && cleanDe ? `${cleanCode} · ${cleanDe}` : cleanDe || cleanCode;
      const created = await onCreateSubject({ title_de: fullDe, title_vn: newSubVn.trim() });
      if (created?.id) setSelectedSubjectId(created.id);
      setNewSubCode('');
      setNewSubDe('');
      setNewSubVn('');
      setShowNewSubjectForm(false);
    } catch (err) {
      setError(err.message || 'Không tạo được môn học mới.');
    } finally {
      setCreatingSubject(false);
    }
  };

  // ==================== HANDLER 1: ĐỌC 1 HOẶC NHIỀU FILE PDF + OCR PHA 1 ====================
  const handleSelectPdf = async (fileOrList) => {
    if (!fileOrList) return;
    const rawList = fileOrList instanceof File ? [fileOrList] : Array.from(fileOrList || []);
    const pdfFiles = rawList.filter((f) => f && (f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf'));
    if (pdfFiles.length === 0) {
      setError('Vui lòng chọn ít nhất 1 file định dạng .PDF xuất từ OneNote.');
      return;
    }

    const combinedDisplayName =
      pdfFiles.length === 1
        ? pdfFiles[0].name
        : `${pdfFiles[0].name.replace(/\.pdf$/i, '')} + ${pdfFiles.length - 1} file (${pdfFiles
            .map((f) => f.name.replace(/\.pdf$/i, ''))
            .slice(0, 3)
            .join(', ')})`;

    setError('');
    highResPdfCacheRef.current = {};
    setPreviewModal(null);
    setPdfFileName(combinedDisplayName);
    setDroppedPdfNames(pdfFiles.map((f) => f.name));
    setPdfStage('scanning');
    setScanProgress({ done: 0, total: 0 });
    setStatusMsg(
      pdfFiles.length > 1
        ? `Đang mở & ghép ${pdfFiles.length} file PDF liên hoàn...`
        : 'Đang mở file PDF và kiểm tra từng trang...'
    );

    try {
      const pdfjsLib = await loadPdfJs();
      const docEntries = [];
      let runningStart = 1;

      for (let fIdx = 0; fIdx < pdfFiles.length; fIdx++) {
        const curFile = pdfFiles[fIdx];
        const arrayBuffer = await curFile.arrayBuffer();
        const doc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
        const remainingQuota = Math.max(0, 40 - (runningStart - 1));
        if (remainingQuota <= 0) break;
        const takePages = Math.min(doc.numPages, remainingQuota);
        if (takePages > 0) {
          docEntries.push({ doc, fileName: curFile.name, startPage: runningStart, numPages: takePages });
          runningStart += takePages;
        }
      }

      pdfDocsRef.current = docEntries;
      const totalPages = runningStart - 1;
      if (totalPages === 0) throw new Error('File PDF trống, không có trang nào.');

      const extractedPages = [];
      for (const entry of docEntries) {
        for (let localP = 1; localP <= entry.numPages; localP++) {
          const globalP = entry.startPage + localP - 1;
          setStatusMsg(`Đang soi cấu trúc trang ${globalP}/${totalPages}...`);
          const info = await inspectPdfPageVisual(entry.doc, localP, pdfjsLib);
          extractedPages.push({ ...info, pageNum: globalP, sourceFileName: entry.fileName });
        }
      }

      const ocrTargets = extractedPages.filter((p) => (skipOcrCleanTextPdf && p.charCount >= 600 ? false : p.needsOcr));
      setScanProgress({ done: 0, total: ocrTargets.length });

      const runSinglePageOcr = async (pg, width = 1350, quality = 0.76) => {
        const rendered = await renderVirtualPdfPageToJpeg(pg.pageNum, width, quality);
        const ocrRes = await callApiWithRetry(
          'ocr_pdf_page',
          {
            pageNum: pg.pageNum,
            image: { base64: rendered.base64, mimeType: rendered.mimeType },
            existingText: pg.text,
          },
          { maxRetries: 2, onWait: (m) => setStatusMsg(`Trang ${pg.pageNum}: ${m}`), onUsage: recordUsage }
        );
        const ocrText = (ocrRes?.text || '').trim();
        if (ocrRes?.isEmpty && pg.charCount < 15 && (pg.inkRatio || 0) < 0.012) {
          pg.isBlank = true;
          pg.text = '';
          pg.charCount = 0;
        } else if (ocrText && pg.text.length < 80) {
          pg.text = ocrText;
          pg.charCount = ocrText.length;
          pg.isBlank = false;
        } else if (ocrText.length >= pg.text.length * 0.9) {
          pg.text = ocrText;
          pg.charCount = ocrText.length;
          pg.isBlank = false;
        } else if (ocrText) {
          pg.text = `${pg.text}\n\n[Nội dung đọc thêm từ hình ảnh / sơ đồ / chữ viết tay]:\n${ocrText}`;
          pg.charCount = pg.text.length;
          pg.isBlank = false;
        } else if ((pg.inkRatio || 0) >= 0.012) {
          pg.ocrFailed = true;
          return false;
        }
        pg.ocrFailed = false;
        pg.ocrDone = true;
        return true;
      };

      let ocrCompleted = 0;
      const OCR_CONCURRENCY = 3;
      for (let start = 0; start < ocrTargets.length; start += OCR_CONCURRENCY) {
        const batch = ocrTargets.slice(start, start + OCR_CONCURRENCY);
        const pageNumsLabel = batch.map((p) => p.pageNum).join(', ');
        setStatusMsg(`Pha 1 — OCR song song trang ${pageNumsLabel} (${ocrCompleted}/${ocrTargets.length})...`);
        await Promise.all(
          batch.map(async (pg) => {
            try {
              await runSinglePageOcr(pg, 1350, 0.76);
            } catch {
              pg.ocrFailed = true;
            } finally {
              ocrCompleted += 1;
              setScanProgress({ done: ocrCompleted, total: ocrTargets.length });
            }
          })
        );
      }

      const failedAfterPass1 = ocrTargets.filter(
        (p) => p.ocrFailed || (!p.isBlank && p.charCount < 15 && (p.inkRatio || 0) >= 0.012)
      );
      for (let r = 0; r < failedAfterPass1.length; r++) {
        const pg = failedAfterPass1[r];
        setStatusMsg(`Đang đọc lại OCR cứu hộ trang ${pg.pageNum} (${r + 1}/${failedAfterPass1.length})...`);
        await paceDelay(1500);
        try {
          await runSinglePageOcr(pg, 1150, 0.72);
        } catch {
          pg.ocrFailed = true;
        }
      }

      setPdfPages([...extractedPages]);

      setStatusMsg(`AI đang tổng hợp & chia bài cho toàn bộ ${totalPages} trang...`);
      const filterRes = await callApiWithRetry(
        'filter_pdf_pages',
        {
          fileName: combinedDisplayName,
          targetSubjectName: selectedSubjectObj?.title_de || '',
          pages: extractedPages.map((p) => ({
            pageNum: p.pageNum,
            charCount: p.charCount,
            isBlank: p.isBlank && (p.inkRatio || 0) < 0.012,
            ocrFailed: Boolean(p.ocrFailed),
            inkRatio: Number((p.inkRatio || 0).toFixed(4)),
            textPreview: p.text.slice(0, 1500),
          })),
          existingSubjects: subjects,
        },
        { onWait: (m) => setStatusMsg(m), onUsage: recordUsage }
      );

      const rawGroups = Array.isArray(filterRes?.groups) ? filterRes.groups : [];
      const rawSkipped = Array.isArray(filterRes?.skipped_pages) ? filterRes.skipped_pages : [];

      const covered = new Set();
      const normalizedGroups = rawGroups
        .map((g, idx) => {
          const validNums = Array.from(
            new Set(
              (Array.isArray(g.pageNums) ? g.pageNums : [])
                .map((n) => Number(n))
                .filter((n) => n >= 1 && n <= totalPages)
            )
          ).sort((a, b) => a - b);
          validNums.forEach((n) => covered.add(n));
          return {
            id: g.id || `g-${idx + 1}`,
            title_de: g.title_de || `Thema ${idx + 1}`,
            title_vn: g.title_vn || '',
            subject_hint: g.subject_hint || '',
            pageNums: validNums,
            reason_vn: g.reason_vn || 'Nội dung lý thuyết & tình huống trọng tâm thi IHK',
            selected: true,
          };
        })
        .filter((g) => g.pageNums.length > 0);

      const rescuedPageNums = [];
      const normalizedSkipped = [];
      rawSkipped.forEach((s) => {
        const pNum = Number(s.pageNum);
        if (pNum < 1 || pNum > totalPages || covered.has(pNum)) return;
        const pg = extractedPages[pNum - 1];
        const hasVisibleContent = pg && ((pg.inkRatio || 0) >= 0.012 || pg.charCount >= 25 || pg.ocrFailed);
        const claimedBlank = /trống|trắng|leer|empty|blank|không có nội dung/i.test(`${s.title_hint || ''} ${s.reason_vn || ''}`);
        if (hasVisibleContent && (claimedBlank || pg.ocrFailed)) {
          rescuedPageNums.push(pNum);
          covered.add(pNum);
        } else {
          normalizedSkipped.push({
            pageNum: pNum,
            title_hint: s.title_hint || `Trang ${pNum}`,
            reason_vn: s.reason_vn || 'Trang trống hoặc ghi chú nháp không cần nạp',
          });
          covered.add(pNum);
        }
      });

      const orphanContentNums = [...rescuedPageNums];
      for (let p = 1; p <= totalPages; p++) {
        if (!covered.has(p)) {
          const pg = extractedPages[p - 1];
          if (pg.isBlank && pg.charCount < 15 && (pg.inkRatio || 0) < 0.012) {
            normalizedSkipped.push({ pageNum: p, title_hint: `Trang ${p}`, reason_vn: 'Trang trắng hoàn toàn' });
          } else {
            orphanContentNums.push(p);
          }
        }
      }

      if (orphanContentNums.length > 0) {
        if (normalizedGroups.length > 0) {
          orphanContentNums
            .sort((a, b) => a - b)
            .forEach((pNum) => {
              let bestIdx = 0;
              let bestDist = Infinity;
              normalizedGroups.forEach((g, gIdx) => {
                const dist = Math.min(...g.pageNums.map((n) => Math.abs(n - pNum)));
                if (dist < bestDist) {
                  bestDist = dist;
                  bestIdx = gIdx;
                }
              });
              normalizedGroups[bestIdx].pageNums = Array.from(
                new Set([...normalizedGroups[bestIdx].pageNums, pNum])
              ).sort((a, b) => a - b);
            });
        } else {
          normalizedGroups.push({
            id: 'g-extra-auto',
            title_de: combinedDisplayName.replace(/\.pdf$/i, ''),
            title_vn: 'Toàn bộ nội dung bài học từ PDF',
            subject_hint: selectedSubjectObj?.title_de || '',
            pageNums: orphanContentNums.sort((a, b) => a - b),
            reason_vn: 'Các trang có chữ / hình ảnh thật được tự động giữ lại đầy đủ',
            selected: true,
          });
        }
      }

      let finalGroups = normalizedGroups;
      const nonBlankPagesCount = extractedPages.filter(
        (p) => !p.isBlank || p.charCount >= 15 || (p.inkRatio || 0) >= 0.012
      ).length;
      const combinedAllPreview = extractedPages.map((p) => p.text || '').join('\n');
      const looksLikeConnectedWorksheet =
        /\b(situation|arbeitsauftr[aä]ge|aufgabe\s*1|annahme|merke|antwort|fallbeispiel|§\s*\d+)/i.test(combinedAllPreview);

      if (finalGroups.length > 1 && (pdfFiles.length > 1 || (nonBlankPagesCount <= 6 && looksLikeConnectedWorksheet))) {
        const allMergedNums = Array.from(new Set(finalGroups.flatMap((g) => g.pageNums))).sort((a, b) => a - b);
        finalGroups = [
          {
            id: finalGroups[0].id || 'g-merged-auto',
            title_de: finalGroups[0].title_de || combinedDisplayName.replace(/\.pdf$/i, ''),
            title_vn: finalGroups[0].title_vn || 'Trọn bộ lý thuyết, tình huống & bài tập',
            subject_hint: finalGroups[0].subject_hint || selectedSubjectObj?.title_de || '',
            pageNums: allMergedNums,
            reason_vn: `Tự động giữ trọn ${allMergedNums.length} trang liên kết chung trong 1 bài để AI nắm đủ 100% số liệu & điều luật.`,
            selected: true,
          },
        ];
      }

      setPdfSummary(
        filterRes?.summary_vn ||
          `Đã đọc xong ${totalPages} trang: giữ lại ${finalGroups.length} bài lý thuyết & tình huống, loại bỏ ${normalizedSkipped.length} trang trống/nháp.`
      );
      setPdfGroups(finalGroups);
      setPdfSkipped(normalizedSkipped);
      setPdfStage('review');
      setStatusMsg('');
    } catch (err) {
      setError(err.message || 'Không phân tích được file PDF.');
      setPdfStage('upload');
      setStatusMsg('');
    }
  };

  const toggleGroupSelected = (groupId) => {
    setPdfGroups((prev) => prev.map((g) => (g.id === groupId ? { ...g, selected: !g.selected } : g)));
  };

  const mergePagesIntoGroups = (prevGroups, pageNumsToAdd) => {
    const cleanNums = Array.from(new Set((pageNumsToAdd || []).map(Number).filter((n) => n >= 1))).sort((a, b) => a - b);
    if (!cleanNums.length) return prevGroups;
    if (prevGroups.length === 0) {
      const cleanBaseTitle = (pdfFileName || 'Lektion').replace(/\.pdf$/i, '').trim();
      return [
        {
          id: `restored-${Date.now()}`,
          title_de: cleanBaseTitle || `Seite ${cleanNums.join(', ')}`,
          title_vn: `Nội dung khôi phục (Trang ${cleanNums.join(', ')})`,
          subject_hint: selectedSubjectObj?.title_de || '',
          pageNums: cleanNums,
          reason_vn: 'Bạn đã chọn giữ lại để nạp đầy đủ vào bài học',
          selected: true,
        },
      ];
    }
    const next = prevGroups.map((g) => ({ ...g, pageNums: [...g.pageNums] }));
    cleanNums.forEach((pNum) => {
      let targetIdx = 0;
      let bestDist = Infinity;
      next.forEach((g, idx) => {
        const dist = Math.min(...g.pageNums.map((n) => Math.abs(n - pNum)));
        const adjusted = g.selected ? dist : dist + 1000;
        if (adjusted < bestDist) {
          bestDist = adjusted;
          targetIdx = idx;
        }
      });
      next[targetIdx].pageNums = Array.from(new Set([...next[targetIdx].pageNums, pNum])).sort((a, b) => a - b);
      next[targetIdx].selected = true;
    });
    return next;
  };

  const restoreSkippedPage = (skippedItem) => {
    setPdfSkipped((prev) => prev.filter((s) => s.pageNum !== skippedItem.pageNum));
    setPdfGroups((prev) => mergePagesIntoGroups(prev, [skippedItem.pageNum]));
  };

  const restoreAllNonBlankSkipped = () => {
    const nonBlank = pdfSkipped.filter((s) => {
      const pg = pdfPages.find((p) => p.pageNum === s.pageNum);
      return pg && (!pg.isBlank || (pg.inkRatio || 0) >= 0.012);
    });
    if (!nonBlank.length) return;
    const nums = nonBlank.map((s) => s.pageNum);
    setPdfSkipped((prev) => prev.filter((s) => !nums.includes(s.pageNum)));
    setPdfGroups((prev) => mergePagesIntoGroups(prev, nums));
  };

  const mergeAllGroupsIntoOne = () => {
    setPdfGroups((prev) => {
      if (prev.length <= 1) return prev;
      const allNums = Array.from(new Set(prev.flatMap((g) => g.pageNums))).sort((a, b) => a - b);
      return [
        {
          id: `merged-all-${Date.now()}`,
          title_de: prev[0].title_de || pdfFileName.replace(/\.pdf$/i, ''),
          title_vn: prev[0].title_vn || 'Trọn bộ gộp tất cả các trang liên quan',
          subject_hint: prev[0].subject_hint || selectedSubjectObj?.title_de || '',
          pageNums: allNums,
          reason_vn: `Đã gộp toàn bộ ${allNums.length} trang vào chung 1 bài duy nhất để giữ đủ 100% ngữ cảnh & số liệu.`,
          selected: true,
        },
      ];
    });
  };

  const mergeGroupWithPrevious = (groupIndex) => {
    if (groupIndex <= 0) return;
    setPdfGroups((prev) => {
      if (groupIndex >= prev.length) return prev;
      const next = [...prev];
      const target = { ...next[groupIndex - 1] };
      const donor = next[groupIndex];
      target.pageNums = Array.from(new Set([...target.pageNums, ...donor.pageNums])).sort((a, b) => a - b);
      target.selected = true;
      next[groupIndex - 1] = target;
      next.splice(groupIndex, 1);
      return next;
    });
  };

  const resetPdf = () => {
    pdfDocsRef.current = [];
    highResPdfCacheRef.current = {};
    setPreviewModal(null);
    setPdfFileName('');
    setPdfPages([]);
    setPdfSummary('');
    setPdfGroups([]);
    setPdfSkipped([]);
    setPdfStage('upload');
    setError('');
    setStatusMsg('');
  };

  // ==================== KIỂM ĐỊNH THÔNG MINH (CHỈ GỌI SỬA KHI THỰC SỰ CÓ LỖI) ====================
  const ensureLessonsComplete = async (aiResult, sourceText, relatedLessonsDigest, onStepLabel) => {
    if (!aiResult || !Array.isArray(aiResult.lessons) || !sourceText || sourceText.trim().length < 100) {
      return aiResult;
    }
    for (let idx = 0; idx < aiResult.lessons.length; idx++) {
      const les = aiResult.lessons[idx];
      if (!Array.isArray(les.sections) || les.sections.length === 0) continue;

      // Cổng thẩm định cục bộ 0$: chỉ gọi lượt AI hậu kiểm nếu phát hiện bài nghi ngờ cụt/rác/lỗi luật/tiếng Anh!
      const totalDeCharsPre = les.sections.reduce((acc, s) => acc + String(s.content_de || '').length, 0);
      const allTextPre = les.sections.map((s) => `${s.heading_de || ''}\n${s.content_de || ''}\n${s.content_vn || ''}`).join('\n');
      const localSuspicious =
        les.sections.length <= 2 ||
        (sourceText.length > 900 && totalDeCharsPre < Math.min(2600, sourceText.length * 0.45)) ||
        /(<\/?u>|<br|```|chi phí quảng cáo|hài kịch|5\.?000\s*€\s*Jahreshonorar|Steuerfreibetrag.*250\s*€|Wirtschaftszone|Festlandsockel)/i.test(allTextPre);

      if (!localSuspicious) continue;

      if (onStepLabel) {
        onStepLabel(`Pha 2.5 — Thẩm định sâu luật, số liệu & trích dẫn [Trang X] cho "${les.title_de || 'bài học'}"...`);
      }
      try {
        await paceDelay(1000);
        const currentDigest = les.sections
          .map(
            (s, si) =>
              `## ${si + 1}. ${s.heading_de || ''}\n[DE]:\n${s.content_de || ''}\n[VN]:\n${s.content_vn || ''}${
                s.diagram_json ? `\n[Diagramm JSON]: ${JSON.stringify(s.diagram_json)}` : ''
              }`
          )
          .join('\n\n');
        const audit = await callApiWithRetry(
          'audit_lesson_completeness',
          { lessonTitle: les.title_de || '', sourceText, currentSectionsText: currentDigest },
          { onWait: (m) => onStepLabel && onStepLabel(m), onUsage: recordUsage }
        );
        const missingItems = Array.isArray(audit?.missing_items) ? audit.missing_items : [];
        const criticalErrors = Array.isArray(audit?.critical_errors) ? audit.critical_errors : [];

        const totalDeChars = les.sections.reduce((acc, s) => acc + String(s.content_de || '').length, 0);
        const maxSingleSecChars = Math.max(
          0,
          ...les.sections.map((s) => Math.max(String(s.content_de || '').length, String(s.content_vn || '').length))
        );
        const localStubby = sourceText.length > 700 && (les.sections.length < 2 || totalDeChars < 320);
        const localBloated =
          /\b(Wirtschaftszone|Festlandsockel|Meeresboden|künstliche Inseln|thềm lục địa|đáy biển|đảo nhân tạo|vùng đặc quyền kinh tế)\b/i.test(
            currentDigest
          ) || maxSingleSecChars > 3400;

        const needsRewrite =
          Boolean(audit?.needs_full_rewrite) ||
          Boolean(audit?.has_factual_or_translation_errors) ||
          Boolean(audit?.has_junk_or_duplication) ||
          Boolean(audit?.has_verbose_law_bloat) ||
          Boolean(audit?.is_too_short_or_stubby) ||
          Boolean(audit?.has_english_leak) ||
          localStubby ||
          localBloated;

        if (localStubby) criticalErrors.push('Bài soạn ra quá ngắn/cụt so với tài liệu gốc.');
        if (localBloated) criticalErrors.push('Bị nhồi quá nhiều chữ toàn văn điều luật rác (>3400 ký tự).');

        if (audit && needsRewrite) {
          const errHint = [...criticalErrors, ...missingItems.map((m) => `${m.heading_de}: ${m.missing_details_vn}`)]
            .filter(Boolean)
            .slice(0, 6)
            .join('\n- ');
          if (onStepLabel) {
            onStepLabel(`Phát hiện lỗi dịch/luật/sót ý → Đang dựng lại sạch 100% cho "${les.title_de || 'bài học'}"...`);
          }
          await paceDelay(1000);
          const repaired = await callApiWithRetry(
            'import_onenote',
            {
              rawText: `[YÊU CẦU SỬA TRIỆT ĐỂ CÁC LỖI VỪA PHÁT HIỆN]:\n- ${
                errHint || 'Sửa sạch lỗi dịch luật, số liệu, định dạng & bổ sung đủ ý'
              }\n\n[TÀI LIỆU GỐC ĐẦY ĐỦ]:\n${sourceText}`,
              images: [],
              existingSubjects: subjects,
              targetSubjectId: selectedSubjectId || null,
              targetSubjectName: selectedSubjectObj?.title_de || '',
              teachingOnly: true,
              relatedLessonsDigest,
            },
            { onWait: (m) => onStepLabel && onStepLabel(m), onUsage: recordUsage }
          );
          const rebuilt = Array.isArray(repaired?.lessons) ? repaired.lessons[0] : null;
          if (rebuilt && Array.isArray(rebuilt.sections) && rebuilt.sections.length > 0) {
            aiResult.lessons[idx] = {
              ...les,
              ...rebuilt,
              vocabularies: les.vocabularies || [],
              flashcards: les.flashcards || [],
              quiz_questions: les.quiz_questions || [],
            };
          }
        } else if (audit && audit.is_complete === false && missingItems.length > 0) {
          const names = missingItems.map((m) => m.heading_de).filter(Boolean).slice(0, 4).join(', ');
          if (onStepLabel) {
            onStepLabel(`Phát hiện sót ${missingItems.length} ý (${names}) → Đang tự động bổ sung...`);
          }
          await paceDelay(1000);
          const fillRes = await callApiWithRetry(
            'fill_missing_sections',
            {
              lessonTitle: les.title_de || '',
              sourceText,
              existingHeadings: les.sections.map((s) => s.heading_de || ''),
              missingItems,
            },
            { onWait: (m) => onStepLabel && onStepLabel(m), onUsage: recordUsage }
          );
          if (Array.isArray(fillRes?.sections) && fillRes.sections.length > 0) {
            les.sections = [...les.sections, ...fillRes.sections];
          }
        }
      } catch {
        // giữ nguyên kết quả Pha 2 nếu kiểm đếm gặp lỗi mạng tạm thời
      }
    }
    return aiResult;
  };

  // ==================== PHA 3: SINH TỪ VỰNG, FLASHCARDS & BÀI TEST ====================
  const enrichLessonsWithStudyPack = async (aiResult, onStepLabel) => {
    if (!aiResult || !Array.isArray(aiResult.lessons)) return aiResult;
    for (let idx = 0; idx < aiResult.lessons.length; idx++) {
      const les = aiResult.lessons[idx];
      const needPack =
        !Array.isArray(les.vocabularies) ||
        les.vocabularies.length < 4 ||
        !Array.isArray(les.flashcards) ||
        les.flashcards.length < 4 ||
        !Array.isArray(les.quiz_questions) ||
        les.quiz_questions.length < 4;

      if (!needPack) continue;

      const sectionsText = (Array.isArray(les.sections) ? les.sections : [])
        .map((s) => `## ${s.heading_de || ''}\n${s.content_de || ''}\n${s.content_vn || ''}`)
        .join('\n\n')
        .trim();
      if (!sectionsText) continue;

      if (onStepLabel) {
        onStepLabel(`Pha 3/3 — Đang tạo 8–12 Từ vựng, Flashcards & Bài Test cho "${les.title_de || 'bài học'}"...`);
      }

      try {
        await paceDelay(1500);
        const pack = await callApiWithRetry(
          'generate_study_pack',
          { lessonTitle: les.title_de || '', sectionsText },
          { onWait: (m) => onStepLabel && onStepLabel(m), onUsage: recordUsage }
        );
        if (Array.isArray(pack?.vocabularies) && pack.vocabularies.length > 0) les.vocabularies = pack.vocabularies;
        if (Array.isArray(pack?.flashcards) && pack.flashcards.length > 0) les.flashcards = pack.flashcards;
        if (Array.isArray(pack?.quiz_questions) && pack.quiz_questions.length > 0) les.quiz_questions = pack.quiz_questions;
      } catch {
        // giữ nguyên bài giảng nếu Pha 3 gặp lỗi tạm thời
      }
    }
    return aiResult;
  };

  // ==================== HANDLER 2: NẠP HÀNG LOẠT 3 PHA ====================
  const handleRunPdfBatchImport = async () => {
    const chosen = pdfGroups.filter((g) => g.selected && g.pageNums.length > 0);
    if (chosen.length === 0) {
      setError('Hãy tích chọn ít nhất 1 bài học để nạp vào web.');
      return;
    }

    setError('');
    setPdfStage('importing');
    let workingSubjects = [...subjects];
    let firstCreatedLessonId = null;
    let totalLessonsCreated = 0;
    const failList = [];

    for (let i = 0; i < chosen.length; i++) {
      const group = chosen[i];
      setBatchProgress({
        current: i + 1,
        total: chosen.length,
        label: `${group.title_de} (Trang ${group.pageNums.join(', ')})`,
        doneCount: totalLessonsCreated,
        failList: [...failList],
      });

      try {
        const groupPages = group.pageNums
          .map((num) => {
            const found = pdfPages.find((p) => p.pageNum === num);
            return found ? { ...found } : null;
          })
          .filter(Boolean);

        if (pdfDocsRef.current && pdfDocsRef.current.length > 0) {
          for (const pg of groupPages) {
            const missingText = !pg.text || pg.text.trim().length < 25 || pg.ocrFailed;
            if (!missingText) continue;
            setBatchProgress({
              current: i + 1,
              total: chosen.length,
              label: `Pha 1 — Đọc OCR bổ sung cho Trang ${pg.pageNum}...`,
              doneCount: totalLessonsCreated,
              failList: [...failList],
            });
            try {
              const ocrRender = await renderVirtualPdfPageToJpeg(pg.pageNum, 1250, 0.75);
              const ocrRes = await callApiWithRetry(
                'ocr_pdf_page',
                {
                  pageNum: pg.pageNum,
                  image: { base64: ocrRender.base64, mimeType: ocrRender.mimeType },
                  existingText: pg.text || '',
                },
                {
                  maxRetries: 2,
                  onUsage: recordUsage,
                  onWait: (m) =>
                    setBatchProgress({
                      current: i + 1,
                      total: chosen.length,
                      label: `Trang ${pg.pageNum}: ${m}`,
                      doneCount: totalLessonsCreated,
                      failList: [...failList],
                    }),
                }
              );
              const freshText = (ocrRes?.text || '').trim();
              if (freshText) {
                pg.text = freshText;
                pg.charCount = freshText.length;
                pg.ocrFailed = false;
                pg.ocrDone = true;
              }
            } catch {
              pg.ocrFailed = true;
            }
          }
        }

        const groupSourcePhotos = [];
        const fallbackImages = [];
        if (pdfDocsRef.current && pdfDocsRef.current.length > 0) {
          const pagesToArchive = groupPages.slice(0, 10);
          // Nén ảnh lưu trữ về 850px (0.58) giúp giảm ~65% dung lượng DB Supabase 500MB, ảnh OCR ở Pha 1 vẫn giữ 1350px sắc nét!
          const archiveWidth = 850;
          const archiveQuality = 0.58;
          for (const pg of pagesToArchive) {
            try {
              const refImg = await renderVirtualPdfPageToJpeg(pg.pageNum, archiveWidth, archiveQuality);
              groupSourcePhotos.push({ url: refImg.dataUrl, label: `Trang ${pg.pageNum}` });
            } catch {
              if (pg.thumbUrl) groupSourcePhotos.push({ url: pg.thumbUrl, label: `Trang ${pg.pageNum}` });
            }
          }
          const stillNoTextPages = groupPages.filter((p) => !p.text || p.text.trim().length < 20).slice(0, 3);
          for (const fp of stillNoTextPages) {
            try {
              const rendered = await renderVirtualPdfPageToJpeg(fp.pageNum, 1100, 0.72);
              fallbackImages.push({ base64: rendered.base64, mimeType: rendered.mimeType });
            } catch {
              // ignore
            }
          }
        } else {
          groupPages.slice(0, 10).forEach((pg) => {
            if (pg.thumbUrl) groupSourcePhotos.push({ url: pg.thumbUrl, label: `Trang ${pg.pageNum}` });
          });
        }

        const combinedText = [
          `THEMA: ${/trang\s*trống/i.test(group.title_de || '') ? pdfFileName.replace(/\.pdf$/i, '') : group.title_de}${
            group.subject_hint ? ` | FACH: ${group.subject_hint}` : ''
          }`,
          `ANZAHL SEITEN IN DIESEM PAKET: ${groupPages.length} (Seiten: ${group.pageNums.join(', ')})`,
          'LEHRER-AUFTRAG: Verarbeite ALLE Seiten zusammenhängend, belege zentrale Fakten/Zahlen/Aufgaben mit [Seite X] / [Trang X] und löse jede Aufgabe Schritt für Schritt inkl. Casio fx-580VN X!',
          ...groupPages.map(
            (p) =>
              `=== Seite ${p.pageNum} ===\n${p.text || '(Text konnte nicht extrahiert werden — siehe angehängtes Bild)'}`
          ),
        ].join('\n\n');

        const relatedLessonsDigest = buildRelatedLessonsDigest(selectedSubjectId, group.subject_hint, group.title_de, combinedText);

        if (i > 0) await paceDelay(1500);

        const aiResult = await callApiWithRetry(
          'import_onenote',
          {
            rawText: combinedText,
            images: fallbackImages,
            existingSubjects: workingSubjects,
            targetSubjectId: selectedSubjectId || null,
            targetSubjectName: selectedSubjectObj?.title_de || '',
            teachingOnly: true,
            relatedLessonsDigest,
          },
          {
            onUsage: recordUsage,
            onWait: (m) =>
              setBatchProgress({
                current: i + 1,
                total: chosen.length,
                label: `${group.title_de}: ${m}`,
                doneCount: totalLessonsCreated,
                failList: [...failList],
              }),
          }
        );

        if (selectedSubjectId && aiResult) aiResult.existing_subject_id = selectedSubjectId;

        await ensureLessonsComplete(aiResult, combinedText, relatedLessonsDigest, (stepLabel) => {
          setBatchProgress({
            current: i + 1,
            total: chosen.length,
            label: stepLabel,
            doneCount: totalLessonsCreated,
            failList: [...failList],
          });
        });

        await enrichLessonsWithStudyPack(aiResult, (stepLabel) => {
          setBatchProgress({
            current: i + 1,
            total: chosen.length,
            label: stepLabel,
            doneCount: totalLessonsCreated,
            failList: [...failList],
          });
        });

        const cleanPdfBase = String(pdfFileName || '').trim();
        const pageRangeTag = chosen.length > 1 && group.pageNums?.length ? ` (Tr. ${group.pageNums.join(', ')})` : '';
        const batchSourceFiles = cleanPdfBase ? [`${cleanPdfBase}${pageRangeTag}`] : [];

        const saved = await onSaveImportedData(aiResult, groupSourcePhotos, {
          silent: true,
          forcedSubjectId: selectedSubjectId || null,
          sourceFiles: batchSourceFiles,
        });
        if (saved?.firstCreatedLessonId) {
          if (!firstCreatedLessonId) firstCreatedLessonId = saved.firstCreatedLessonId;
          // Lưu cache OCR cho bài vừa tạo để sau này quét kiểm định đỡ tốn tiền đọc lại ảnh!
          const pureOcrOnly = groupPages
            .filter((p) => p.text)
            .map((p) => `=== Seite ${p.pageNum} ===\n${p.text}`)
            .join('\n\n');
          saveImportedOcrCache(saved.firstCreatedLessonId, groupSourcePhotos, pureOcrOnly);
        }
        if (saved?.subjectObj && !workingSubjects.some((s) => s.id === saved.subjectObj.id)) {
          workingSubjects = [...workingSubjects, saved.subjectObj];
        }
        totalLessonsCreated += saved?.lessonsCount || aiResult?.lessons?.length || 1;
      } catch (err) {
        failList.push(`${group.title_de}: ${err.message || 'Lỗi nạp bài'}`);
      }
    }

    if (totalLessonsCreated > 0) {
      if (onBatchComplete) await onBatchComplete(firstCreatedLessonId, totalLessonsCreated, failList);
      onClose();
    } else {
      setError(`Không nạp được bài nào. Chi tiết: ${failList[0] || 'Lỗi kết nối AI'}`);
      setPdfStage('review');
    }
  };

  // ==================== HANDLER 3: NHẬP CHỮ ONENOTE / ẢNH BẢNG ====================
  const handlePickImages = async (files) => {
    const fileArr = Array.from(files || []).slice(0, 5 - images.length);
    if (!fileArr.length) return;
    setError('');
    try {
      const compressed = await Promise.all(fileArr.map((f) => compressImageFile(f)));
      setImages((prev) => [...prev, ...compressed].slice(0, 5));
    } catch (err) {
      setError(err.message || 'Không xử lý được ảnh.');
    }
  };

  const handleSubmitTextOrImages = async () => {
    if (mode === 'text' && !rawText.trim()) {
      setError('Vui lòng dán ghi chú từ OneNote vào khung trên.');
      return;
    }
    if (mode === 'images' && images.length === 0) {
      setError('Vui lòng chọn ít nhất 1 ảnh chụp bảng hoặc chữ viết tay.');
      return;
    }

    setError('');
    setLoading(true);
    try {
      let finalRawText = rawText.trim();
      let payloadImages = [];

      if (mode === 'images' && images.length > 0) {
        const ocrByIdx = new Array(images.length).fill('');
        for (let start = 0; start < images.length; start += 3) {
          const slice = images.slice(start, start + 3);
          setStatusMsg(`Pha 1/3 — Đọc OCR song song ảnh ${start + 1}–${Math.min(images.length, start + 3)}/${images.length}...`);
          await Promise.all(
            slice.map(async (imgObj, offset) => {
              const i = start + offset;
              try {
                const ocrRes = await callApiWithRetry(
                  'ocr_pdf_page',
                  {
                    pageNum: i + 1,
                    image: { base64: imgObj.base64, mimeType: imgObj.mimeType },
                    existingText: '',
                  },
                  { onWait: (m) => setStatusMsg(m), onUsage: recordUsage }
                );
                if (ocrRes?.text) {
                  ocrByIdx[i] = `=== Seite ${i + 1} (Ảnh ${i + 1}) ===\n${ocrRes.text}`;
                } else {
                  payloadImages.push({ base64: imgObj.base64, mimeType: imgObj.mimeType });
                }
              } catch {
                payloadImages.push({ base64: imgObj.base64, mimeType: imgObj.mimeType });
              }
            })
          );
        }
        const ocrTexts = ocrByIdx.filter(Boolean);
        if (ocrTexts.length > 0) finalRawText = [finalRawText, ...ocrTexts].filter(Boolean).join('\n\n');
      }

      const relatedLessonsDigest = buildRelatedLessonsDigest(selectedSubjectId, selectedSubjectObj?.title_de || '', manualSourceTag, finalRawText);

      setStatusMsg('Pha 2/3 — Tổng hợp toàn bài kèm [Trang X], liên kết bài cùng môn & giải từng bước...');
      const aiResult = await callApiWithRetry(
        'import_onenote',
        {
          rawText: finalRawText,
          images: payloadImages,
          existingSubjects: subjects,
          targetSubjectId: selectedSubjectId || null,
          targetSubjectName: selectedSubjectObj?.title_de || '',
          teachingOnly: true,
          relatedLessonsDigest,
        },
        { onWait: (m) => setStatusMsg(m), onUsage: recordUsage }
      );

      if (selectedSubjectId && aiResult) aiResult.existing_subject_id = selectedSubjectId;

      await ensureLessonsComplete(aiResult, finalRawText, relatedLessonsDigest, (stepLabel) => setStatusMsg(stepLabel));
      await enrichLessonsWithStudyPack(aiResult, (stepLabel) => setStatusMsg(stepLabel));

      const allUploadedPhotos =
        mode === 'images' && images.length > 0
          ? images.map((im, idx) => ({
              url: im.dataUrl,
              label: im.name ? `Ảnh ${idx + 1} · ${im.name}` : `Ảnh ${idx + 1}`,
            }))
          : [];
      const autoImgNames =
        mode === 'images' && images.length > 0
          ? images
              .map((im) => (im.name || '').trim())
              .filter(Boolean)
              .slice(0, 3)
          : [];
      const finalSourceFiles = manualSourceTag.trim() ? [manualSourceTag.trim()] : autoImgNames;

      const saved = await onSaveImportedData(aiResult, allUploadedPhotos, {
        forcedSubjectId: selectedSubjectId || null,
        sourceFiles: finalSourceFiles,
      });
      if (saved?.firstCreatedLessonId && allUploadedPhotos.length > 0) {
        saveImportedOcrCache(saved.firstCreatedLessonId, allUploadedPhotos, finalRawText);
      }
      onClose();
    } catch (err) {
      setError(err.message || 'Lỗi khi phân tích kiến thức.');
    } finally {
      setLoading(false);
      setStatusMsg('');
    }
  };

  const selectedGroupsCount = pdfGroups.filter((g) => g.selected).length;
  const nonBlankSkippedCount = pdfSkipped.filter((s) => {
    const pg = pdfPages.find((p) => p.pageNum === s.pageNum);
    return pg && !pg.isBlank;
  }).length;

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget && !loading && pdfStage !== 'importing' && !previewModal) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/70 backdrop-blur-sm cursor-pointer"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="cursor-default bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-indigo-600 text-white flex items-center justify-center shadow-sm shrink-0">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                Thêm kiến thức mới (3 Pha · Trích dẫn [Trang X])
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                OCR nguyên văn từng trang · Tổng hợp 1 mạch liên kết bài cùng môn · Không tách lẻ bốc phét
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={loading || pdfStage === 'importing'}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* CHỌN MÔN HỌC ĐÍCH + Đồng hồ chi phí nhỏ gọn */}
        <div className="px-5 pt-3.5 space-y-2">
          <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-2">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-700 dark:text-slate-200 shrink-0">
                {selectedSubjectId ? (
                  <Lock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Folder className="w-3.5 h-3.5 text-indigo-500" />
                )}
                <span>Lưu vào môn:</span>
              </div>

              <select
                value={selectedSubjectId}
                disabled={loading || pdfStage === 'importing'}
                onChange={(e) => setSelectedSubjectId(e.target.value)}
                className="flex-1 px-3 py-2 text-xs font-bold bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <option value="">✨ Tự động xếp vào môn chính có sẵn (AI tự nhận diện)</option>
                {subjects.map((sub) => (
                  <option key={sub.id} value={sub.id}>
                    {sub.title_de}
                    {sub.title_vn ? ` — ${sub.title_vn}` : ''}
                  </option>
                ))}
              </select>

              {onCreateSubject && (
                <button
                  type="button"
                  disabled={loading || pdfStage === 'importing'}
                  onClick={() => setShowNewSubjectForm((v) => !v)}
                  className="px-3 py-2 rounded-xl text-xs font-bold bg-indigo-50 dark:bg-indigo-950/70 hover:bg-indigo-100 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 inline-flex items-center justify-center gap-1 shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" /> Tạo môn mới
                </button>
              )}
            </div>

            {selectedSubjectObj && (
              <p className="text-[11px] text-emerald-700 dark:text-emerald-300 font-semibold">
                Đã khóa cố định vào môn <strong>{selectedSubjectObj.title_de}</strong> — AI tự đọc dữ liệu thật từ các bài liên quan trong môn này.
              </p>
            )}

            {/* Chọn tay Bài liên kết (Teil 1 / nguồn số liệu) + Tùy chọn tiết kiệm OCR cho PDF thuần chữ */}
            <div className="pt-1.5 border-t border-slate-200/70 dark:border-slate-700/70 space-y-2">
              {existingLessons.length > 0 && (
                <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 text-[11px]">
                  <span className="font-bold text-slate-600 dark:text-slate-300 shrink-0">
                    Liên kết bài trước (tùy chọn):
                  </span>
                  <select
                    value={manualLinkedLessonIds[0] || ''}
                    disabled={loading || pdfStage === 'importing'}
                    onChange={(e) => setManualLinkedLessonIds(e.target.value ? [e.target.value] : [])}
                    className="flex-1 px-2.5 py-1.5 text-[11px] font-semibold bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100"
                  >
                    <option value="">✨ Tự động dò bài liên quan cùng môn (Teil 1 ↔ Teil 2, cùng công ty/§)</option>
                    {existingLessons
                      .filter((l) => !selectedSubjectId || l.subject_id === selectedSubjectId)
                      .slice(0, 60)
                      .map((l) => (
                        <option key={l.id} value={l.id}>
                          🔗 {l.title_de}
                        </option>
                      ))}
                  </select>
                </div>
              )}

              {mode === 'pdf' && pdfStage === 'upload' && (
                <label className="flex items-start gap-2 cursor-pointer text-[11px] text-slate-600 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={skipOcrCleanTextPdf}
                    onChange={(e) => setSkipOcrCleanTextPdf(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-emerald-600"
                  />
                  <span>
                    <strong>PDF thuần chữ in sẵn (0$ OCR):</strong> Bỏ qua Vision OCR cho trang đã có ≥ 600 ký tự chữ điện tử (tắt nếu phiếu có chữ viết tay / bảng ảnh).
                  </span>
                </label>
              )}
            </div>

            {showNewSubjectForm && (
              <div className="pt-2 border-t border-slate-200 dark:border-slate-700 grid grid-cols-1 sm:grid-cols-12 gap-2">
                <input
                  value={newSubCode}
                  onChange={(e) => setNewSubCode(e.target.value)}
                  placeholder="Mã (VD: VKO, PuG, RW)"
                  className="sm:col-span-3 px-2.5 py-1.5 text-xs font-bold uppercase bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg"
                />
                <input
                  value={newSubDe}
                  onChange={(e) => setNewSubDe(e.target.value)}
                  placeholder="Tên tiếng Đức (VD: Politik und Gesellschaft)"
                  className="sm:col-span-4 px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg"
                />
                <input
                  value={newSubVn}
                  onChange={(e) => setNewSubVn(e.target.value)}
                  placeholder="Tên tiếng Việt (VD: Chính trị & Xã hội)"
                  className="sm:col-span-3 px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg"
                />
                <button
                  type="button"
                  disabled={creatingSubject}
                  onClick={handleQuickCreateSubject}
                  className="sm:col-span-2 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold rounded-lg"
                >
                  {creatingSubject ? 'Đang lưu...' : 'Lưu môn'}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Mode Tabs */}
        <div className="px-5 pt-3 flex flex-wrap gap-2">
          {[
            { id: 'pdf', label: 'File PDF OneNote (OCR từng trang)', icon: Filter },
            { id: 'text', label: 'Dán chữ từ OneNote', icon: FileText },
            { id: 'images', label: 'Chụp bảng / Chữ viết tay', icon: ImageIcon },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = mode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                disabled={loading || pdfStage === 'importing'}
                onClick={() => {
                  setMode(tab.id);
                  setError('');
                }}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold border transition ${
                  active
                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                    : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto flex-1 space-y-4">
          {mode === 'pdf' && (
            <div className="space-y-4">
              {pdfStage === 'upload' && (
                <>
                  <div
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (e.dataTransfer.files?.length) handleSelectPdf(e.dataTransfer.files);
                    }}
                    onClick={() => pdfInputRef.current?.click()}
                    className="border-2 border-dashed border-indigo-300 dark:border-indigo-700 bg-indigo-50/50 dark:bg-indigo-950/30 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 rounded-2xl p-7 text-center cursor-pointer transition space-y-3"
                  >
                    <input
                      ref={pdfInputRef}
                      type="file"
                      accept="application/pdf,.pdf"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files?.length) handleSelectPdf(e.target.files);
                        e.target.value = '';
                      }}
                    />
                    <div className="w-12 h-12 rounded-2xl bg-indigo-600 text-white flex items-center justify-center mx-auto shadow">
                      <Upload className="w-6 h-6" />
                    </div>
                    <div className="space-y-1">
                      <p className="text-sm font-extrabold text-slate-900 dark:text-white">
                        Kéo thả 1 hoặc NHIỀU file PDF xuất từ OneNote vào đây (tối đa 40 trang)
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Hỗ trợ chọn nhiều file PDF liên quan cùng lúc — tự giữ liền mạch trong 1 bài & gắn trích dẫn [Trang X]!
                      </p>
                    </div>
                  </div>

                  <div className="bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-2xl p-4 text-xs text-slate-600 dark:text-slate-300 space-y-1.5">
                    <p className="font-bold text-slate-800 dark:text-slate-100">
                      Mẹo xuất PDF nhanh nhất từ OneNote trên Mac (khỏi cần căn ảnh tay):
                    </p>
                    <p>
                      Bấm <strong>File → Save as PDF</strong> (hoặc chỉnh <strong>Shift + Command + P</strong> sang khổ ngang 1 lần duy nhất). Chỉ cần chữ không bị cắt mất mép phải là AI đọc ngon 100%!
                    </p>
                  </div>

                  {importedFilesOverview.length > 0 && (
                    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl p-3.5 space-y-2">
                      <button
                        type="button"
                        onClick={() => setShowImportedFilesList((v) => !v)}
                        className="w-full flex items-center justify-between gap-2 text-xs font-extrabold text-slate-700 dark:text-slate-200"
                      >
                        <span className="flex items-center gap-1.5">
                          <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                          Đã nạp {importedFilesOverview.length} file
                          {selectedSubjectObj ? ` trong môn ${selectedSubjectObj.title_de.split('·')[0].trim()}` : ''} (bấm để đối chiếu OneNote)
                        </span>
                        <span className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400">
                          {showImportedFilesList ? 'Thu gọn' : 'Xem danh sách'}
                        </span>
                      </button>

                      {showImportedFilesList && (
                        <div className="max-h-40 overflow-y-auto space-y-1 pt-1 border-t border-slate-100 dark:border-slate-800">
                          {importedFilesOverview.map((item, idx) => (
                            <div
                              key={`${item.lessonId}-${idx}`}
                              className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/70 text-[11px]"
                            >
                              <div className="min-w-0">
                                <span className="font-bold text-emerald-700 dark:text-emerald-300">✓ {item.fileName}</span>
                                <span className="text-slate-400 ml-1.5">→ {item.lessonTitle}</span>
                              </div>
                              {onOpenExistingLesson && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onClose();
                                    onOpenExistingLesson(item.lessonId);
                                  }}
                                  className="text-indigo-600 dark:text-indigo-400 font-bold hover:underline shrink-0 inline-flex items-center gap-0.5"
                                >
                                  Mở <ExternalLink className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}

              {pdfStage === 'scanning' && (
                <div className="py-10 text-center space-y-4">
                  <Loader2 className="w-9 h-9 animate-spin text-indigo-600 mx-auto" />
                  <div className="space-y-1">
                    <p className="text-sm font-bold text-slate-900 dark:text-white">{pdfFileName}</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">{statusMsg || 'Đang phân tích...'}</p>
                  </div>
                  {scanProgress.total > 0 && (
                    <div className="max-w-xs mx-auto space-y-1">
                      <div className="h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-indigo-600 transition-all duration-300"
                          style={{ width: `${Math.max(8, Math.round((scanProgress.done / scanProgress.total) * 100))}%` }}
                        />
                      </div>
                      <p className="text-[11px] text-slate-400">
                        Đã đọc OCR {scanProgress.done}/{scanProgress.total} trang ảnh
                      </p>
                    </div>
                  )}
                </div>
              )}

              {pdfStage === 'review' && (
                <div className="space-y-4">
                  {duplicateMatches.length > 0 && (
                    <div className="bg-amber-50 dark:bg-amber-950/50 border-2 border-amber-400 dark:border-amber-700 rounded-2xl p-3.5 space-y-2 text-xs">
                      <div className="flex items-start gap-2 text-amber-900 dark:text-amber-200 font-extrabold">
                        <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                        <span>File &ldquo;{pdfFileName}&rdquo; có vẻ ĐÃ TỪNG ĐƯỢC NẠP RỒI! Kiểm tra trước để khỏi bị trùng bài:</span>
                      </div>
                      <div className="space-y-1.5 pl-6">
                        {duplicateMatches.map((dup) => (
                          <div key={dup.id} className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="text-slate-700 dark:text-slate-200 font-semibold truncate">• {dup.title_de}</span>
                            {onOpenExistingLesson && (
                              <button
                                type="button"
                                onClick={() => {
                                  onClose();
                                  onOpenExistingLesson(dup.id);
                                }}
                                className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold shrink-0 inline-flex items-center gap-1"
                              >
                                Mở bài này <ExternalLink className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-2xl p-4 flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <p className="text-xs font-extrabold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        Đã đọc sạch toàn bộ: {pdfFileName} ({pdfPages.length} trang)
                      </p>
                      <p className="text-xs text-emerald-900 dark:text-emerald-200">{pdfSummary}</p>
                    </div>
                    <button
                      type="button"
                      onClick={resetPdf}
                      className="px-2.5 py-1.5 bg-white dark:bg-slate-800 border border-emerald-300 dark:border-emerald-700 rounded-lg text-[11px] font-bold shrink-0"
                    >
                      Chọn file khác
                    </button>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <h3 className="text-xs font-extrabold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 flex items-center gap-1.5">
                        <Layers className="w-3.5 h-3.5" />
                        Bài lý thuyết & Tình huống đề xuất nạp ({selectedGroupsCount}/{pdfGroups.length})
                      </h3>
                      <div className="flex items-center gap-2">
                        {pdfGroups.length > 1 && (
                          <button
                            type="button"
                            onClick={mergeAllGroupsIntoOne}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-extrabold shadow-sm"
                          >
                            <GitMerge className="w-3.5 h-3.5" /> Gộp tất cả thành 1 bài duy nhất
                          </button>
                        )}
                        <span className="text-[11px] text-slate-400">Bấm để tích chọn / bỏ chọn</span>
                      </div>
                    </div>

                    {pdfGroups.length === 0 ? (
                      <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs text-slate-500 text-center">
                        Chưa có nhóm bài nào được chọn — hãy bấm &ldquo;Giữ lại&rdquo; ở danh sách trang bên dưới.
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {pdfGroups.map((g, gIdx) => {
                          const groupPageObjs = g.pageNums.map((n) => pdfPages.find((p) => p.pageNum === n)).filter(Boolean);
                          return (
                            <div
                              key={g.id}
                              onClick={() => toggleGroupSelected(g.id)}
                              role="button"
                              tabIndex={0}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  toggleGroupSelected(g.id);
                                }
                              }}
                              className={`w-full text-left p-3.5 rounded-2xl border transition flex items-start gap-3 cursor-pointer ${
                                g.selected
                                  ? 'bg-indigo-50/70 dark:bg-indigo-950/40 border-indigo-400 dark:border-indigo-700'
                                  : 'bg-slate-50 dark:bg-slate-800/40 border-slate-200 dark:border-slate-800 opacity-60'
                              }`}
                            >
                              <div
                                className={`w-5 h-5 rounded-md mt-0.5 flex items-center justify-center shrink-0 border ${
                                  g.selected
                                    ? 'bg-indigo-600 border-indigo-600 text-white'
                                    : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-600'
                                }`}
                              >
                                {g.selected && <Check className="w-3.5 h-3.5" />}
                              </div>
                              <div className="min-w-0 flex-1 space-y-1.5">
                                <div className="flex items-start justify-between gap-2">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="text-xs font-extrabold text-slate-900 dark:text-white">{g.title_de}</span>
                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 dark:bg-indigo-900 text-indigo-700 dark:text-indigo-200">
                                      Trang {g.pageNums.join(', ')}
                                    </span>
                                    {g.subject_hint && (
                                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
                                        {g.subject_hint}
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    {gIdx > 0 && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          mergeGroupWithPrevious(gIdx);
                                        }}
                                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-300 dark:border-emerald-700 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 shrink-0"
                                      >
                                        <GitMerge className="w-3 h-3" /> Gộp lên trên
                                      </button>
                                    )}
                                    {groupPageObjs[0] && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          openPdfPagePreview(groupPageObjs[0].pageNum, 'image');
                                        }}
                                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-indigo-300 dark:border-indigo-700 text-[11px] font-bold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 shrink-0"
                                      >
                                        <Eye className="w-3.5 h-3.5" /> Xem & Soi
                                      </button>
                                    )}
                                  </div>
                                </div>
                                {g.title_vn && <p className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">{g.title_vn}</p>}
                                <p className="text-[11px] text-slate-500 dark:text-slate-400">{g.reason_vn}</p>

                                {groupPageObjs.length > 0 && (
                                  <div className="space-y-1 pt-1">
                                    <div className="flex items-center gap-2 overflow-x-auto pb-1">
                                      {groupPageObjs.map((pg) => (
                                        <button
                                          key={pg.pageNum}
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            openPdfPagePreview(pg.pageNum, 'image');
                                          }}
                                          className="group relative w-20 h-24 rounded-xl overflow-hidden border-2 border-slate-200 dark:border-slate-700 hover:border-indigo-500 bg-white shrink-0 transition shadow-sm"
                                        >
                                          {pg.thumbUrl ? (
                                            <img src={pg.thumbUrl} alt={`Trang ${pg.pageNum}`} className="w-full h-full object-cover" />
                                          ) : (
                                            <div className="w-full h-full flex items-center justify-center text-[10px] text-slate-400">
                                              Tr.{pg.pageNum}
                                            </div>
                                          )}
                                          <span className="absolute bottom-0 inset-x-0 bg-slate-900/85 text-white text-[9px] font-bold text-center py-0.5">
                                            Tr.{pg.pageNum} · {pg.charCount > 0 ? `${pg.charCount}ch` : 'Ảnh'}
                                          </span>
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {pdfSkipped.length > 0 && (
                    <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <h3 className="text-xs font-extrabold uppercase tracking-wider text-rose-600 dark:text-rose-400">
                          Trang nháp / trống đã tự lọc bỏ ({pdfSkipped.length} trang)
                        </h3>
                        {nonBlankSkippedCount > 0 && (
                          <button
                            type="button"
                            onClick={restoreAllNonBlankSkipped}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 text-[11px] font-bold"
                          >
                            <CheckCheck className="w-3.5 h-3.5" /> Giữ tất cả {nonBlankSkippedCount} trang có nội dung
                          </button>
                        )}
                      </div>
                      <div className="space-y-1.5">
                        {pdfSkipped.map((s) => {
                          const pg = pdfPages.find((p) => p.pageNum === s.pageNum);
                          return (
                            <div
                              key={s.pageNum}
                              className="p-2.5 rounded-xl bg-rose-50/50 dark:bg-rose-950/20 border border-rose-200/70 dark:border-rose-900/50 flex items-center justify-between gap-2.5 text-xs"
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <button
                                  type="button"
                                  onClick={() => openPdfPagePreview(s.pageNum, 'image')}
                                  className="relative w-11 h-14 rounded-lg overflow-hidden border border-slate-300 dark:border-slate-700 hover:border-indigo-500 bg-white shrink-0"
                                >
                                  {pg?.thumbUrl ? (
                                    <img src={pg.thumbUrl} alt={`Trang ${s.pageNum}`} className="w-full h-full object-cover" />
                                  ) : (
                                    <div className="w-full h-full flex items-center justify-center text-[9px] text-slate-400">
                                      Tr.{s.pageNum}
                                    </div>
                                  )}
                                </button>
                                <div className="min-w-0">
                                  <span className="font-bold text-rose-700 dark:text-rose-300">Trang {s.pageNum}:</span>{' '}
                                  <span className="text-slate-700 dark:text-slate-300">{s.title_hint}</span>
                                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{s.reason_vn}</p>
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => openPdfPagePreview(s.pageNum, 'image')}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-[11px] font-bold text-indigo-700 dark:text-indigo-300"
                                >
                                  <Eye className="w-3 h-3" /> Xem
                                </button>
                                <button
                                  type="button"
                                  onClick={() => restoreSkippedPage(s)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-[11px] font-bold text-slate-700 dark:text-slate-200"
                                >
                                  <RotateCcw className="w-3 h-3" /> Giữ lại
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {pdfStage === 'importing' && (
                <div className="py-10 text-center space-y-4">
                  <Loader2 className="w-10 h-10 animate-spin text-indigo-600 mx-auto" />
                  <div className="space-y-1">
                    <p className="text-sm font-extrabold text-slate-900 dark:text-white">
                      AI Giáo viên (3 pha) đang soạn & giải bài {batchProgress.current}/{batchProgress.total}...
                    </p>
                    <p className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">{batchProgress.label}</p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Tổng hợp 1 mạch tất cả trang → Gắn [Trang X] & liên kết bài cùng môn → Tạo Từ vựng, Flashcards & Test...
                    </p>
                  </div>
                  <div className="max-w-sm mx-auto h-2.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-indigo-600 transition-all duration-500"
                      style={{
                        width: `${Math.max(10, Math.round((batchProgress.current / Math.max(1, batchProgress.total)) * 100))}%`,
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {mode === 'text' && (
            <div className="space-y-3">
              <div className="flex items-center gap-2 bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2">
                <Tag className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                <input
                  value={manualSourceTag}
                  onChange={(e) => setManualSourceTag(e.target.value)}
                  placeholder="Nhãn file / Mã trang OneNote (tùy chọn, VD: 2.4 S_Bemessungsgrundlage)"
                  className="flex-1 bg-transparent text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none"
                />
                {manualSourceTag && (
                  <button type="button" onClick={() => setManualSourceTag('')} className="text-slate-400 hover:text-rose-500">
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              {duplicateMatches.length > 0 && (
                <div className="px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 text-[11px] text-amber-900 dark:text-amber-200 flex items-center justify-between gap-2 flex-wrap">
                  <span>
                    ⚠️ Mã/file này đã có ở bài: <strong>{duplicateMatches[0].title_de}</strong>
                  </span>
                  {onOpenExistingLesson && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenExistingLesson(duplicateMatches[0].id);
                      }}
                      className="font-bold text-amber-700 dark:text-amber-300 underline"
                    >
                      Mở bài đó
                    </button>
                  )}
                </div>
              )}
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => setRawText(SAMPLE_GEMA)}
                  className="px-3 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 text-indigo-700 dark:text-indigo-300 text-xs font-bold border border-indigo-200 dark:border-indigo-800"
                >
                  + Dán mẫu GEMA (viết tắt kiểu thầy cô)
                </button>
                {rawText && (
                  <button type="button" onClick={() => setRawText('')} className="text-xs text-slate-400 hover:text-rose-500 font-semibold">
                    Xóa chữ
                  </button>
                )}
              </div>
              <textarea
                rows={9}
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder="Dán ghi chú OneNote tiếng Đức vào đây..."
                className="w-full p-4 text-sm bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-2xl text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
          )}

          {mode === 'images' && (
            <div className="space-y-3">
              <div className="flex items-center gap-2 bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2">
                <Tag className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                <input
                  value={manualSourceTag}
                  onChange={(e) => setManualSourceTag(e.target.value)}
                  placeholder="Nhãn file / Mã trang OneNote (để trống sẽ tự lấy tên file ảnh)"
                  className="flex-1 bg-transparent text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none"
                />
                {manualSourceTag && (
                  <button type="button" onClick={() => setManualSourceTag('')} className="text-slate-400 hover:text-rose-500">
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <div
                onClick={() => images.length < 5 && imgInputRef.current?.click()}
                className="border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-indigo-400 rounded-2xl p-6 text-center cursor-pointer transition space-y-2"
              >
                <input
                  ref={imgInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    handlePickImages(e.target.files);
                    e.target.value = '';
                  }}
                />
                <ImageIcon className="w-8 h-8 text-indigo-500 mx-auto" />
                <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
                  Chọn tối đa 5 ảnh chụp bảng / vở viết tay / phiếu bài tập ({images.length}/5)
                </p>
                <p className="text-[11px] text-slate-400">OCR từng ảnh nguyên văn rồi tổng hợp 1 mạch toàn bài kèm [Trang X]</p>
              </div>

              {images.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-bold text-slate-600 dark:text-slate-300">
                      Đã chọn {images.length} ảnh — bấm vào ảnh để phóng to kiểm tra:
                    </span>
                    <button
                      type="button"
                      onClick={() => openUploadedImagePreview(0)}
                      className="inline-flex items-center gap-1 font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
                    >
                      <Eye className="w-3.5 h-3.5" /> Xem lần lượt
                    </button>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                    {images.map((im, idx) => (
                      <div
                        key={idx}
                        className="group relative rounded-2xl overflow-hidden border-2 border-slate-200 dark:border-slate-700 hover:border-indigo-500 bg-slate-100 dark:bg-slate-800 transition"
                      >
                        <button
                          type="button"
                          onClick={() => openUploadedImagePreview(idx)}
                          className="block w-full aspect-[4/3] relative overflow-hidden bg-white dark:bg-slate-900"
                        >
                          <img src={im.dataUrl} alt={im.name} className="w-full h-full object-cover" />
                        </button>
                        <div className="px-2.5 py-1.5 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-1.5">
                          <span className="text-[11px] font-bold text-slate-700 dark:text-slate-200 truncate">
                            Ảnh {idx + 1}
                            {im.name ? ` · ${im.name}` : ''}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => openUploadedImagePreview(idx)}
                              className="p-1 rounded-lg text-indigo-600 dark:text-indigo-400"
                            >
                              <Eye className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setImages((prev) => prev.filter((_, i) => i !== idx))}
                              className="p-1 rounded-lg text-slate-400 hover:text-rose-600"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <textarea
                rows={3}
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder="Ghi chú thêm cho AI (không bắt buộc)..."
                className="w-full p-3 text-xs bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl"
              />
            </div>
          )}

          {loading && statusMsg && (
            <div className="bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 rounded-2xl p-3.5 flex items-center gap-3 text-xs text-indigo-800 dark:text-indigo-200">
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              <span>{statusMsg}</span>
            </div>
          )}

          {error && (
            <div className="bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 rounded-2xl p-3.5 flex items-start gap-2.5 text-xs text-rose-700 dark:text-rose-200">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}
        </div>

        {/* Footer kèm đồng hồ đếm tiền trực tiếp */}
        <div className="p-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5 bg-slate-50/60 dark:bg-slate-900/60">
          <div className="inline-flex items-center gap-1.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
            <DollarSign className="w-3.5 h-3.5 shrink-0" />
            <span>
              Phiên này: {formatUsd(sessionCostUsd)} · Tổng: {formatUsd(totalCostUsd)}
            </span>
          </div>

          <div className="flex items-center gap-2.5 ml-auto">
            <button
              type="button"
              onClick={onClose}
              disabled={loading || pdfStage === 'importing'}
              className="px-4 py-2.5 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40"
            >
              Hủy
            </button>

            {mode === 'pdf' ? (
              pdfStage === 'review' && (
                <button
                  type="button"
                  onClick={handleRunPdfBatchImport}
                  disabled={selectedGroupsCount === 0}
                  className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-xs font-bold shadow-sm flex items-center gap-2"
                >
                  <Sparkles className="w-4 h-4" />
                  Nạp {selectedGroupsCount} bài đã chọn vào Web
                </button>
              )
            ) : (
              <button
                type="button"
                onClick={handleSubmitTextOrImages}
                disabled={loading}
                className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold shadow-sm flex items-center gap-2"
              >
                {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                Phân tích & Thêm vào Web
              </button>
            )}
          </div>
        </div>
      </div>

      {/* FULLSCREEN PREVIEW & ZOOM LIGHTBOX */}
      {previewModal &&
        (() => {
          const isPdf = previewModal.kind === 'pdf';
          const activePdfPage = isPdf ? pdfPages.find((p) => p.pageNum === previewModal.pageNum) : null;
          const activeSkippedItem = isPdf ? pdfSkipped.find((s) => s.pageNum === previewModal.pageNum) : null;
          const activeGroupItem = isPdf ? pdfGroups.find((g) => g.pageNums.includes(previewModal.pageNum)) : null;
          const activeUploadedImg = !isPdf ? images[previewModal.index] : null;

          const imgSrc = isPdf ? previewHighResUrl || activePdfPage?.thumbUrl || '' : activeUploadedImg?.dataUrl || '';
          const totalCount = isPdf ? pdfPages.length : images.length;
          const currentPos = isPdf ? previewModal.pageNum : previewModal.index + 1;
          const canPrev = currentPos > 1;
          const canNext = currentPos < totalCount;

          const goPrev = () => {
            if (!canPrev) return;
            setPreviewZoom(1);
            setPreviewRotate(0);
            setPreviewModal((prev) =>
              prev ? (prev.kind === 'pdf' ? { ...prev, pageNum: prev.pageNum - 1 } : { ...prev, index: prev.index - 1 }) : null
            );
          };
          const goNext = () => {
            if (!canNext) return;
            setPreviewZoom(1);
            setPreviewRotate(0);
            setPreviewModal((prev) =>
              prev ? (prev.kind === 'pdf' ? { ...prev, pageNum: prev.pageNum + 1 } : { ...prev, index: prev.index + 1 }) : null
            );
          };

          return (
            <div className="fixed inset-0 z-[70] bg-slate-950/92 backdrop-blur-md flex flex-col" onClick={() => setPreviewModal(null)}>
              <div
                className="px-4 py-3 bg-slate-900/95 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-white shrink-0"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
                  <span className="px-2.5 py-1 rounded-lg bg-indigo-600 text-xs font-extrabold shrink-0">
                    {isPdf ? `Trang ${currentPos} / ${totalCount}` : `Ảnh ${currentPos} / ${totalCount}`}
                  </span>
                  <span className="text-xs font-bold text-slate-200 truncate max-w-[220px] sm:max-w-xs">
                    {isPdf
                      ? activeGroupItem?.title_de || activeSkippedItem?.title_hint || pdfFileName
                      : activeUploadedImg?.name || `Ảnh ${currentPos}`}
                  </span>
                  {isPdf && activeSkippedItem && (
                    <button
                      type="button"
                      onClick={() => restoreSkippedPage(activeSkippedItem)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold"
                    >
                      <RotateCcw className="w-3 h-3" /> Giữ lại trang này
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                  {isPdf && (
                    <div className="flex items-center bg-slate-800 p-0.5 rounded-xl border border-slate-700 mr-1">
                      <button
                        type="button"
                        onClick={() => setPreviewModal((prev) => (prev ? { ...prev, tab: 'image' } : null))}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                          previewModal.tab === 'image' ? 'bg-indigo-600 text-white' : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        Ảnh gốc
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewModal((prev) => (prev ? { ...prev, tab: 'text' } : null))}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                          previewModal.tab === 'text' ? 'bg-indigo-600 text-white' : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        Chữ AI đọc ({activePdfPage?.charCount || 0})
                      </button>
                    </div>
                  )}

                  {(!isPdf || previewModal.tab === 'image') && (
                    <>
                      <button
                        type="button"
                        onClick={() => setPreviewZoom((z) => Math.max(1, Number((z - 0.4).toFixed(2))))}
                        disabled={previewZoom <= 1}
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40"
                      >
                        <ZoomOut className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewZoom((z) => (z === 1 ? 1.8 : 1))}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] font-bold min-w-[60px]"
                      >
                        {previewZoom === 1 ? 'Vừa khung' : `${Math.round(previewZoom * 100)}%`}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewZoom((z) => Math.min(3.5, Number((z + 0.4).toFixed(2))))}
                        disabled={previewZoom >= 3.5}
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40"
                      >
                        <ZoomIn className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewRotate((r) => (r + 90) % 360)}
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700"
                      >
                        <RotateCw className="w-4 h-4" />
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => setPreviewModal(null)}
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-600 text-white ml-1"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="flex-1 relative overflow-hidden flex items-center justify-center">
                {canPrev && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      goPrev();
                    }}
                    className="absolute left-3 z-20 p-2.5 rounded-full bg-slate-900/85 hover:bg-indigo-600 text-white border border-slate-700 shadow-lg"
                  >
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                )}
                {canNext && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      goNext();
                    }}
                    className="absolute right-3 z-20 p-2.5 rounded-full bg-slate-900/85 hover:bg-indigo-600 text-white border border-slate-700 shadow-lg"
                  >
                    <ChevronRight className="w-5 h-5" />
                  </button>
                )}

                {isPdf && previewModal.tab === 'text' ? (
                  <div
                    className="w-full max-w-3xl max-h-full overflow-y-auto m-4 p-5 rounded-2xl bg-slate-900 border border-slate-700 text-slate-100 space-y-3"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-800">
                      <span className="text-xs font-extrabold text-indigo-400">
                        Nội dung chữ AI đã đọc từ Trang {previewModal.pageNum}
                      </span>
                      <span className="text-[11px] text-slate-400">{activePdfPage?.charCount || 0} ký tự</span>
                    </div>
                    {activePdfPage?.text ? (
                      <pre className="whitespace-pre-wrap font-sans text-xs sm:text-sm leading-relaxed text-slate-200">
                        {activePdfPage.text}
                      </pre>
                    ) : (
                      <p className="text-xs text-slate-400 italic">Trang này không có chữ OCR.</p>
                    )}
                  </div>
                ) : (
                  <div
                    ref={previewStageRef}
                    onClick={(e) => {
                      if (previewPanRef.current.moved) {
                        previewPanRef.current.moved = false;
                        e.stopPropagation();
                        return;
                      }
                      if (e.target === e.currentTarget) setPreviewModal(null);
                    }}
                    onMouseDown={(e) => {
                      if (previewZoom <= 1.02 || e.button !== 0) return;
                      const box = previewStageRef.current;
                      if (!box) return;
                      previewPanRef.current = {
                        active: true,
                        moved: false,
                        startX: e.clientX,
                        startY: e.clientY,
                        scrollLeft: box.scrollLeft,
                        scrollTop: box.scrollTop,
                      };
                      setPreviewIsPanning(true);
                    }}
                    onMouseMove={(e) => {
                      if (!previewPanRef.current.active) return;
                      const box = previewStageRef.current;
                      if (!box) return;
                      const dx = e.clientX - previewPanRef.current.startX;
                      const dy = e.clientY - previewPanRef.current.startY;
                      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) previewPanRef.current.moved = true;
                      box.scrollLeft = previewPanRef.current.scrollLeft - dx;
                      box.scrollTop = previewPanRef.current.scrollTop - dy;
                    }}
                    onMouseUp={() => {
                      if (previewPanRef.current.active) {
                        previewPanRef.current.active = false;
                        setPreviewIsPanning(false);
                      }
                    }}
                    onMouseLeave={() => {
                      if (previewPanRef.current.active) {
                        previewPanRef.current.active = false;
                        setPreviewIsPanning(false);
                      }
                    }}
                    onTouchStart={(e) => {
                      if (e.touches.length === 2) {
                        const d = Math.hypot(
                          e.touches[0].clientX - e.touches[1].clientX,
                          e.touches[0].clientY - e.touches[1].clientY
                        );
                        previewTouchRef.current = { mode: 'pinch', startDist: d, startZoom: previewZoom, moved: true };
                      } else if (e.touches.length === 1 && previewZoom <= 1.02) {
                        previewTouchRef.current = {
                          mode: 'swipe',
                          startX: e.touches[0].clientX,
                          startY: e.touches[0].clientY,
                          moved: false,
                        };
                      } else {
                        previewTouchRef.current = { mode: null, moved: false };
                      }
                    }}
                    onTouchMove={(e) => {
                      const t = previewTouchRef.current;
                      if (t.mode === 'pinch' && e.touches.length === 2 && t.startDist > 10) {
                        const d = Math.hypot(
                          e.touches[0].clientX - e.touches[1].clientX,
                          e.touches[0].clientY - e.touches[1].clientY
                        );
                        setPreviewZoom(Math.min(3.5, Math.max(1, Number((t.startZoom * (d / t.startDist)).toFixed(2)))));
                      } else if (t.mode === 'swipe' && e.touches.length === 1 && previewZoom <= 1.02) {
                        const dx = e.touches[0].clientX - t.startX;
                        const dy = e.touches[0].clientY - t.startY;
                        if (dy > 16 && dy > Math.abs(dx) * 1.3) {
                          t.moved = true;
                          setPreviewDragOffsetY(Math.min(180, dy));
                        } else if (Math.abs(dx) > 16) {
                          t.moved = true;
                        }
                      }
                    }}
                    onTouchEnd={(e) => {
                      const t = previewTouchRef.current;
                      if (t.mode === 'swipe' && previewZoom <= 1.02) {
                        const touch = e.changedTouches?.[0];
                        if (touch) {
                          const dx = touch.clientX - t.startX;
                          const dy = touch.clientY - t.startY;
                          if (dy > 85 && dy > Math.abs(dx) * 1.35) {
                            setPreviewDragOffsetY(0);
                            setPreviewModal(null);
                            previewTouchRef.current = { mode: null, moved: false };
                            return;
                          }
                          if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.35) {
                            if (dx < 0 && canNext) goNext();
                            else if (dx > 0 && canPrev) goPrev();
                          }
                        }
                      }
                      setPreviewDragOffsetY(0);
                      previewTouchRef.current = { mode: null, moved: false };
                    }}
                    className={`w-full h-full overflow-auto p-4 sm:p-8 flex items-start justify-center ${
                      previewZoom > 1.02 ? (previewIsPanning ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-pointer'
                    }`}
                  >
                    <div
                      className="relative my-auto flex flex-col items-center pointer-events-none"
                      style={{
                        transform: previewDragOffsetY ? `translateY(${previewDragOffsetY}px)` : undefined,
                        opacity: previewDragOffsetY ? Math.max(0.35, 1 - previewDragOffsetY / 260) : 1,
                      }}
                    >
                      {previewLoadingImg && (
                        <div className="mb-2 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-600/90 text-white text-[11px] font-bold shadow pointer-events-auto">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Đang tải ảnh độ nét cao...
                        </div>
                      )}
                      {imgSrc ? (
                        <img
                          src={imgSrc}
                          alt={`Xem trước ${currentPos}`}
                          draggable={false}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (previewPanRef.current.moved) {
                              previewPanRef.current.moved = false;
                              return;
                            }
                            setPreviewZoom((z) => (z === 1 ? 1.85 : 1));
                          }}
                          style={{
                            width: previewZoom === 1 ? 'auto' : `${Math.round(previewZoom * 100)}%`,
                            maxWidth: previewZoom === 1 ? '100%' : 'none',
                            maxHeight: previewZoom === 1 ? '75vh' : 'none',
                            transform: previewRotate ? `rotate(${previewRotate}deg)` : undefined,
                          }}
                          className="pointer-events-auto rounded-xl bg-white shadow-2xl select-none object-contain"
                        />
                      ) : (
                        <p className="text-xs text-slate-400 pointer-events-auto">Không có ảnh xem trước.</p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })()}
    </div>
  );
}
