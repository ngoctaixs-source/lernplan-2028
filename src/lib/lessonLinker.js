// =============================================================================
// BỘ MÁY LIÊN KẾT XUYÊN BÀI (0$ TRÊN MÁY) & QUẢN LÝ CACHE OCR AN TOÀN (<1.2MB)
// Giúp AI đọc chính xác bảng số liệu, Situation & điều luật từ bài liên quan
// (Teil 1 <-> Teil 2, cùng công ty, cùng mã bài) mà KHÔNG BAO GIỜ tự bịa số!
// =============================================================================

export const OCR_CACHE_KEY = 'lernplan2028_ocr_cache_v1';
const MAX_OCR_CACHE_CHARS = 580000; // ~1.15 MB UTF-16 -> an toàn tuyệt đối trong trần 5MB Safari/Chrome
const MAX_SINGLE_OCR_CHARS = 24000;

export function computePhotosFingerprint(photos = []) {
  if (!Array.isArray(photos) || photos.length === 0) return '';
  const extract = (item) => {
    if (!item) return '';
    if (item.base64) return item.base64;
    const m = String(item.url || '').match(/^data:[^;]+;base64,(.+)$/);
    return m ? m[1] : '';
  };
  const first = extract(photos[0]);
  const last = extract(photos[photos.length - 1]);
  if (!first) return '';
  return `${photos.length}:${first.length}:${last.length}:${first.slice(0, 48)}:${last.slice(-48)}`;
}

export function getCachedOcr(lessonId, fingerprint) {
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

export function saveCachedOcr(lessonId, fingerprint, text) {
  if (!lessonId || !fingerprint || !text || text.length < 30) return;
  try {
    const store = JSON.parse(localStorage.getItem(OCR_CACHE_KEY) || '{}') || {};
    store[lessonId] = { fp: fingerprint, text: String(text).slice(0, MAX_SINGLE_OCR_CHARS), at: Date.now() };

    // Cắt tự động theo LRU + tổng dung lượng ký tự để không bao giờ tràn 5MB localStorage
    const entries = Object.entries(store).sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0));
    const pruned = {};
    let totalChars = 0;
    for (const [k, v] of entries) {
      const len = String(v?.text || '').length;
      if (Object.keys(pruned).length >= 28 || totalChars + len > MAX_OCR_CACHE_CHARS) {
        if (k !== lessonId) continue;
      }
      pruned[k] = v;
      totalChars += len;
    }
    localStorage.setItem(OCR_CACHE_KEY, JSON.stringify(pruned));
  } catch {
    try {
      // Cứu hộ: chỉ giữ lại 8 bài mới nhất
      const store = JSON.parse(localStorage.getItem(OCR_CACHE_KEY) || '{}') || {};
      const entries = Object.entries(store)
        .sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0))
        .slice(0, 8);
      const trimmed = Object.fromEntries(entries);
      trimmed[lessonId] = { fp: fingerprint, text: String(text).slice(0, 18000), at: Date.now() };
      localStorage.setItem(OCR_CACHE_KEY, JSON.stringify(trimmed));
    } catch {
      // ignore quota
    }
  }
}

export function saveImportedOcrCache(lessonId, photos = [], text = '') {
  const fp = computePhotosFingerprint(photos);
  if (fp) saveCachedOcr(lessonId, fp, text);
}

// Trích xuất các tín hiệu định danh để khớp bài cùng chuỗi (Teil 1 <-> Teil 2, mã số, tên công ty, điều luật)
function extractLinkSignals(text = '') {
  const str = String(text || '');
  const laws = Array.from(
    new Set(
      (str.match(/(?:§§?\s*\d+[a-z]?(?:\s*(?:Abs\.\s*\d+)?)?\s*(?:BGB|HGB|EStG|UStG|KSVG|UrhG|AO|MVStättV|VStättV|GewO|ArbZG|JArbSchG)?|\b(?:KSVG|KSK|MVStättV|VStättV|GEMA|BGB|HGB|EStG|UStG|UrhG)\b)/gi) || [])
        .map((s) => s.replace(/\s+/g, ' ').trim().toLowerCase())
    )
  );
  const codes = Array.from(
    new Set((str.match(/\b\d+\.\d+(?:\.\d+)?\b/g) || []).map((s) => s.trim()))
  );
  const orgs = Array.from(
    new Set(
      (str.match(/[A-ZÄÖÜ][A-Za-zÄÖÜäöüß&\-\s]{2,32}\s+(?:AG|GmbH|KG|OHG|UG|e\.V\.|GbR)\b/g) || []).map((s) =>
        s.replace(/\s+/g, ' ').trim().toLowerCase()
      )
    )
  );
  const baseTitle = str
    .toLowerCase()
    .replace(/\(?\s*teil\s*\d+\s*\)?/gi, '')
    .replace(/\b(?:kapitel|lektion|aufgabe|übungen?|prüfungsaufgaben)\b/gi, '')
    .replace(/[^a-zäöüß0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const keywords = Array.from(
    new Set(
      baseTitle
        .split(' ')
        .filter((w) => w.length >= 5 && !/^(durch|unter|gegen|nicht|einer|einem|einen|diese|sowie|beim|oder|nach|über|noch|wird|sind|haben|werden|thema)$/.test(w))
    )
  );
  return { laws, codes, orgs, baseTitle, keywords };
}

// Trích gọn phần lõi dữ liệu thật (Tình huống + Bảng số liệu + Công thức/Kết quả) của 1 bài liên quan
function extractFactualPayloadFromSections(lessonSections = [], maxChars = 1150) {
  if (!Array.isArray(lessonSections) || lessonSections.length === 0) return '';
  const sorted = [...lessonSections].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));

  // Ưu tiên các mục chứa Situation / Fallbeispiel / Bảng số liệu / Công thức / Luật
  const prioritized = sorted.map((s) => {
    const h = String(s.heading_de || '');
    const c = String(s.content_de || '');
    let pri = 0;
    if (/situation|fallbeispiel|ausgangslage|aufgabenstellung|beleg|daten|tabelle/i.test(h)) pri += 100;
    if (/\|.+\|/.test(c)) pri += 45; // có bảng Markdown
    if (/\d[\d.,]*\s*(?:€|%|eur|m²|personen|besucher|tage)/i.test(c)) pri += 30;
    if (/§\s*\d+/.test(c)) pri += 20;
    return { s, pri };
  });

  // Giữ thứ tự logic nhưng ưu tiên trích đầy đủ mục có số liệu/tình huống
  const topIds = new Set(
    [...prioritized]
      .sort((a, b) => b.pri - a.pri)
      .slice(0, 3)
      .map((x) => x.s.id)
  );

  const chunks = [];
  let used = 0;
  for (const { s } of prioritized) {
    if (!topIds.has(s.id) && chunks.length >= 2) continue;
    const body = String(s.content_de || '').trim();
    if (!body) continue;
    const take = Math.min(body.length, topIds.has(s.id) ? 550 : 280);
    const snippet = `• ${s.heading_de || 'Abschnitt'}: ${body.slice(0, take)}${body.length > take ? '…' : ''}`;
    if (used + snippet.length > maxChars) {
      const rem = maxChars - used;
      if (rem > 120) chunks.push(snippet.slice(0, rem) + '…');
      break;
    }
    chunks.push(snippet);
    used += snippet.length + 1;
  }
  return chunks.join('\n');
}

export function buildSmartRelatedLessonsContext({
  targetTitle = '',
  targetText = '',
  targetSubjectId = '',
  targetLessonId = null,
  manualLinkedLessonIds = [],
  lessons = [],
  sections = [],
  lessonSourceFilesMap = {},
  maxChars = 2600,
}) {
  const peerCandidates = (lessons || []).filter((l) => {
    if (!l || l.id === targetLessonId) return false;
    if (manualLinkedLessonIds.includes(l.id)) return true;
    return !targetSubjectId || l.subject_id === targetSubjectId;
  });

  if (peerCandidates.length === 0) return '';

  const targetSig = extractLinkSignals(`${targetTitle}\n${String(targetText || '').slice(0, 2600)}`);
  const manualSet = new Set(manualLinkedLessonIds || []);

  const scored = peerCandidates.map((les) => {
    const lesSecs = (sections || []).filter((s) => s.lesson_id === les.id);
    const fileStr = (lessonSourceFilesMap[les.id] || les.source_files || []).join(' ');
    const sampleText = `${les.title_de || ''} ${fileStr} ${lesSecs
      .slice(0, 3)
      .map((s) => `${s.heading_de || ''} ${String(s.content_de || '').slice(0, 350)}`)
      .join(' ')}`;
    const sig = extractLinkSignals(sampleText);

    let score = manualSet.has(les.id) ? 1000 : 0;

    // 1. Cùng tên công ty tình huống (VD: San Reppod Event AG) -> cực kỳ chắc chắn liên kết!
    for (const org of targetSig.orgs) {
      if (sig.orgs.includes(org)) score += 140;
    }
    // 2. Cùng chuỗi Teil 1 <-> Teil 2
    if (
      targetSig.baseTitle.length >= 6 &&
      sig.baseTitle.length >= 6 &&
      (targetSig.baseTitle.includes(sig.baseTitle) || sig.baseTitle.includes(targetSig.baseTitle))
    ) {
      score += 120;
    }
    // 3. Cùng mã chương (VD: 2.1 và 2.2 cùng đầu "2.")
    for (const c of targetSig.codes) {
      if (sig.codes.includes(c)) score += 70;
      else if (sig.codes.some((sc) => sc.split('.')[0] === c.split('.')[0])) score += 20;
    }
    // 4. Cùng điều luật (§ 50a, KSVG, MVStättV...)
    for (const lw of targetSig.laws) {
      if (sig.laws.includes(lw)) score += 45;
    }
    // 5. Trùng từ khóa chuyên ngành Đức
    let kwHits = 0;
    for (const kw of targetSig.keywords) {
      if (sig.keywords.includes(kw)) kwHits += 1;
    }
    score += Math.min(kwHits, 6) * 14;

    return { lesson: les, sections: lesSecs, score };
  });

  scored.sort((a, b) => b.score - a.score);

  const deepLinked = scored.filter((x) => x.score >= 45 || manualSet.has(x.lesson.id)).slice(0, 2);
  const blocks = [];

  if (deepLinked.length > 0) {
    blocks.push('=== DỮ LIỆU THẬT TỪ BÀI LIÊN QUAN TRONG CÙNG MÔN (DÙNG ĐỂ ĐỐI CHIẾU SỐ LIỆU/TÌNH HUỐNG — KHÔNG TỰ BỊA!) ===');
    for (const item of deepLinked) {
      const payload = extractFactualPayloadFromSections(item.sections, deepLinked.length === 1 ? 1500 : 950);
      if (payload) {
        blocks.push(`[Bài liên quan: "${item.lesson.title_de}"]\n${payload}`);
      }
    }
  }

  // Thêm mục lục rút gọn các bài khác cùng môn (tối đa 12 bài) để AI tạo Querverweis đúng tên
  const indexPeers = scored
    .filter((x) => !deepLinked.some((d) => d.lesson.id === x.lesson.id))
    .slice(0, 12)
    .map((x) => `- ${x.lesson.title_de}`);
  if (indexPeers.length > 0) {
    blocks.push(`=== CÁC BÀI KHÁC ĐÃ HỌC TRONG CÙNG MÔN ===\n${indexPeers.join('\n')}`);
  }

  return blocks.join('\n\n').slice(0, maxChars);
}

// Xây dựng ngữ cảnh toàn bài (Situation + Bảng số liệu ở các mục khác trong CÙNG BÀI) cho Gia sư AI
export function buildSameLessonContextForTutor({
  activeLesson = null,
  activeSections = [],
  currentSectionId = null,
  lessons = [],
  sections = [],
}) {
  if (!activeLesson) return '';
  const parts = [];

  if (activeLesson.overview_de) {
    parts.push(`[TỔNG QUAN BÀI HỌC]: ${activeLesson.overview_de}`);
  }

  // Lấy các mục khác trong cùng bài học (đặc biệt mục có Situation, đề bài hoặc bảng số liệu)
  const otherSecs = (activeSections || []).filter((s) => s.id !== currentSectionId);
  if (otherSecs.length > 0) {
    const siblingSummary = extractFactualPayloadFromSections(otherSecs, 2200);
    if (siblingSummary) {
      parts.push(`[CÁC MỤC KHÁC TRONG CÙNG BÀI HỌC (SỐ LIỆU / TÌNH HUỐNG GỐC)]:\n${siblingSummary}`);
    }
  }

  // Nếu tiêu đề có "Teil 2" / "Teil 3" hoặc liên quan bài trước -> gắn thêm tóm tắt 1 bài liên quan
  const related = buildSmartRelatedLessonsContext({
    targetTitle: activeLesson.title_de || '',
    targetText: (activeSections || []).map((s) => s.content_de || '').join('\n').slice(0, 1500),
    targetSubjectId: activeLesson.subject_id || '',
    targetLessonId: activeLesson.id,
    lessons,
    sections,
    maxChars: 1100,
  });
  if (related && related.includes('[Bài liên quan:')) {
    parts.push(related);
  }

  return parts.join('\n\n').slice(0, 3600);
}
