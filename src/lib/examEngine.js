// ==================== IHK EXAM LAB ENGINE v4.0 ====================
// Ho tro du 7 dang cau hoi IHK AkA (Single Choice, Multi-Select, Ordering, Matching,
// Numeric, Kontierung Soll/Haben, Essay), cham diem Globalbewertung & Teilbewertung,
// va luu metadata an toan 100% khong can doi bang SQL!

const EXAM_META_PREFIX = 'LP_EXAM_META_V1:';

export const IHK_EXAM_CATEGORIES = [
  'Zwischenprüfung',
  'Abschlussprüfung Teil 1',
  'Abschlussprüfung Teil 2',
  'Klassenarbeit',
];

export const IHK_TOPICS = [
  'BWL & Organisation',
  'Beschaffung & Logistik',
  'Marketing & Marktforschung',
  'IT & Kommunikation',
  'Veranstaltungstechnik & VKO',
  'Sicherheit & Arbeitsschutz',
  'Rechnungswesen & Steuern',
  'Wirtschaft & Recht (HGB/BGB)',
  'Ausbildung, Arbeit & Soziales',
];

export const INTERACTIVE_TYPE_META = {
  single_choice: {
    label: 'Trắc nghiệm 1 đáp án',
    short: '1 đáp án',
    badgeClass: 'bg-indigo-100 dark:bg-indigo-950 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800',
  },
  multi_select: {
    label: 'Chọn nhiều đáp án',
    short: 'Chọn nhiều',
    badgeClass: 'bg-violet-100 dark:bg-violet-950 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-800',
  },
  ordering: {
    label: 'Sắp xếp thứ tự',
    short: 'Thứ tự',
    badgeClass: 'bg-sky-100 dark:bg-sky-950 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800',
  },
  matching: {
    label: 'Nối cặp / Ghép mã',
    short: 'Nối cặp',
    badgeClass: 'bg-teal-100 dark:bg-teal-950 text-teal-700 dark:text-teal-300 border-teal-200 dark:border-teal-800',
  },
  numeric: {
    label: 'Tính toán (Điền số)',
    short: 'Tính toán',
    badgeClass: 'bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800',
  },
  kontierung: {
    label: 'Định khoản Soll / Haben',
    short: 'Soll/Haben',
    badgeClass: 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
  },
  essay: {
    label: 'Tự luận IHK',
    short: 'Tự luận',
    badgeClass: 'bg-rose-100 dark:bg-rose-950 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800',
  },
};

export function serializeExamMeta(meta = {}) {
  const clean = {
    summary_vn: String(meta.summary_vn || meta.description_vn || '').trim(),
    category: String(meta.category || 'Zwischenprüfung').trim(),
    year: Number(meta.year) || null,
    season: String(meta.season || '').trim(),
    exam_code: String(meta.exam_code || '').trim(),
    total_tasks: Number(meta.total_tasks) || null,
    total_points: Number(meta.total_points) || 100,
    points_per_task: Number(meta.points_per_task) || null,
    rules_de: String(meta.rules_de || '').trim(),
    rules_vn: String(meta.rules_vn || '').trim(),
    company_profile_de: String(meta.company_profile_de || '').trim(),
    company_profile_vn: String(meta.company_profile_vn || '').trim(),
    teilbewertung_tasks: Array.isArray(meta.teilbewertung_tasks) ? meta.teilbewertung_tasks : [],
    has_official_solutions: Boolean(meta.has_official_solutions),
    source_file_name: String(meta.source_file_name || '').trim(),
  };
  return `${EXAM_META_PREFIX}${JSON.stringify(clean)}`;
}

export function parseExamMeta(exam) {
  const raw = String(exam?.description_vn || '').trim();
  if (raw.startsWith(EXAM_META_PREFIX)) {
    try {
      const parsed = JSON.parse(raw.slice(EXAM_META_PREFIX.length));
      if (parsed && typeof parsed === 'object') {
        return {
          summary_vn: parsed.summary_vn || '',
          category: parsed.category || inferCategoryFromText(`${exam?.title_de || ''} ${exam?.year_label || ''}`),
          year: Number(parsed.year) || inferYearFromText(`${exam?.title_de || ''} ${exam?.year_label || ''}`),
          season: parsed.season || '',
          exam_code: parsed.exam_code || '',
          total_tasks: Number(parsed.total_tasks) || null,
          total_points: Number(parsed.total_points) || 100,
          points_per_task: Number(parsed.points_per_task) || null,
          rules_de: parsed.rules_de || '',
          rules_vn: parsed.rules_vn || '',
          company_profile_de: parsed.company_profile_de || '',
          company_profile_vn: parsed.company_profile_vn || '',
          teilbewertung_tasks: Array.isArray(parsed.teilbewertung_tasks) ? parsed.teilbewertung_tasks : [],
          has_official_solutions: Boolean(parsed.has_official_solutions),
          source_file_name: parsed.source_file_name || '',
        };
      }
    } catch {
      // fall through to plain text
    }
  }
  const combined = `${exam?.title_de || ''} ${exam?.year_label || ''}`;
  return {
    summary_vn: raw,
    category: inferCategoryFromText(combined),
    year: inferYearFromText(combined),
    season: /frühjahr/i.test(combined) ? 'Frühjahr' : /herbst/i.test(combined) ? 'Herbst' : /sommer/i.test(combined) ? 'Sommer' : /winter/i.test(combined) ? 'Winter' : '',
    exam_code: '',
    total_tasks: null,
    total_points: 100,
    points_per_task: null,
    rules_de: '',
    rules_vn: '',
    company_profile_de: '',
    company_profile_vn: '',
    teilbewertung_tasks: [],
    has_official_solutions: false,
    source_file_name: '',
  };
}

export function inferCategoryFromText(str = '') {
  const s = String(str || '');
  if (/zwischenprüfung|\bzp\b|\bzw[_-\s]/i.test(s)) return 'Zwischenprüfung';
  if (/teil\s*1|\bap\s*1\b|abschlussprüfung.*1/i.test(s)) return 'Abschlussprüfung Teil 1';
  if (/teil\s*2|\bap\s*2\b|abschlussprüfung.*2/i.test(s)) return 'Abschlussprüfung Teil 2';
  if (/klassenarbeit|schulaufgabe|kurzarbeit|probe/i.test(s)) return 'Klassenarbeit';
  return 'Zwischenprüfung';
}

export function inferYearFromText(str = '') {
  const s = String(str || '');
  const m4 = s.match(/\b(20\d{2})\b/);
  if (m4) return Number(m4[1]);
  const m2 = s.match(/[_\-\s](0[0-9]|1[0-9]|2[0-9])(?:\.pdf|\b)/i);
  if (m2) return 2000 + Number(m2[1]);
  return null;
}

export function getQuestionIhkMeta(q) {
  if (!q || !q.diagram_json || typeof q.diagram_json !== 'object') return null;
  if (q.diagram_json.ihk_meta && typeof q.diagram_json.ihk_meta === 'object') {
    return q.diagram_json.ihk_meta;
  }
  return null;
}

export function getQuestionVisualDiagram(q) {
  if (!q || !q.diagram_json || typeof q.diagram_json !== 'object') return null;
  if (q.diagram_json.visual_diagram && typeof q.diagram_json.visual_diagram === 'object') {
    return q.diagram_json.visual_diagram;
  }
  if (q.diagram_json.type) return q.diagram_json;
  return null;
}

export function getQuestionInteractiveType(q) {
  const meta = getQuestionIhkMeta(q);
  if (meta?.interactive_type && INTERACTIVE_TYPE_META[meta.interactive_type]) {
    return meta.interactive_type;
  }
  if (q?.q_type === 'mc' && Array.isArray(q?.options) && q.options.length > 0) {
    return 'single_choice';
  }
  return 'essay';
}

export function getQuestionPoints(q) {
  const meta = getQuestionIhkMeta(q);
  if (Number(meta?.exact_points) > 0) return Number(meta.exact_points);
  return Number(q?.points) || 10;
}

export function normalizeGermanNumber(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const s = String(raw ?? '')
    .replace(/[€%$a-zA-ZäöüÄÖÜß\s]/g, '')
    .trim();
  if (!s) return NaN;
  // Ca dau cham & phay -> kieu Duc: 210.000,50 -> 210000.50
  if (s.includes(',') && s.includes('.')) {
    const lastComma = s.lastIndexOf(',');
    const lastDot = s.lastIndexOf('.');
    if (lastComma > lastDot) {
      return Number(s.replace(/\./g, '').replace(',', '.'));
    }
    return Number(s.replace(/,/g, ''));
  }
  if (s.includes(',')) {
    return Number(s.replace(',', '.'));
  }
  // 210.000 hoac 2.290 -> dau cham phan cach hang nghin
  if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) {
    return Number(s.replace(/\./g, ''));
  }
  return Number(s);
}

export function isQuestionAnswered(q, userAnswer) {
  const itype = getQuestionInteractiveType(q);
  if (userAnswer === undefined || userAnswer === null) return false;
  if (itype === 'single_choice') return typeof userAnswer === 'number' && userAnswer >= 0;
  if (itype === 'multi_select') return Array.isArray(userAnswer) && userAnswer.length > 0;
  if (itype === 'ordering') {
    const meta = getQuestionIhkMeta(q);
    const n = (meta?.ordering_items || []).length;
    return Array.isArray(userAnswer) && userAnswer.filter((v) => Number(v) > 0).length >= Math.min(1, n);
  }
  if (itype === 'matching') {
    return Array.isArray(userAnswer) && userAnswer.some((v) => Number(v) > 0);
  }
  if (itype === 'numeric') return String(userAnswer).trim().length > 0;
  if (itype === 'kontierung') {
    return (
      (Array.isArray(userAnswer?.soll) && userAnswer.soll.length > 0) ||
      (Array.isArray(userAnswer?.haben) && userAnswer.haben.length > 0)
    );
  }
  return String(userAnswer).trim().length > 0;
}

export function formatOfficialAnswerSummary(q) {
  const itype = getQuestionInteractiveType(q);
  const meta = getQuestionIhkMeta(q) || {};

  if (itype === 'single_choice') {
    const idx = Number(q.correct_index ?? 0);
    const opt = (q.options || [])[idx];
    return `Đáp án ${idx + 1}${opt?.de ? `: ${opt.de}` : ''}`;
  }
  if (itype === 'multi_select') {
    const idxs = Array.isArray(meta.correct_indices) ? meta.correct_indices : [];
    const nums = idxs.map((i) => Number(i) + 1).sort((a, b) => a - b);
    return `[ ${nums.join(', ')} ] (chọn đúng ${nums.length} mục, không phân biệt thứ tự)`;
  }
  if (itype === 'ordering') {
    const ord = Array.isArray(meta.correct_order) ? meta.correct_order : [];
    return `Thứ tự ô từ trên xuống: ${ord.join(' · ')}`;
  }
  if (itype === 'matching') {
    const m = Array.isArray(meta.correct_matches) ? meta.correct_matches : [];
    return `Mã ghép từ trên xuống: ${m.join(' · ')}`;
  }
  if (itype === 'numeric') {
    return `${meta.numeric_answer || q.model_answer_de || ''}${meta.numeric_unit ? ` ${meta.numeric_unit}` : ''}`.trim();
  }
  if (itype === 'kontierung') {
    const s = Array.isArray(meta.correct_soll) ? meta.correct_soll : [];
    const h = Array.isArray(meta.correct_haben) ? meta.correct_haben : [];
    return `Soll: ${s.join(', ')}  /  Haben: ${h.join(', ')}`;
  }
  return q.model_answer_de || 'Xem bài mẫu tự luận IHK';
}

export function formatUserAnswerSummary(q, userAnswer) {
  if (!isQuestionAnswered(q, userAnswer)) return '(Chưa trả lời)';
  const itype = getQuestionInteractiveType(q);
  if (itype === 'single_choice') return `Chọn đáp án ${Number(userAnswer) + 1}`;
  if (itype === 'multi_select') {
    const nums = (Array.isArray(userAnswer) ? userAnswer : []).map((i) => Number(i) + 1).sort((a, b) => a - b);
    return `[ ${nums.join(', ')} ]`;
  }
  if (itype === 'ordering') {
    return (Array.isArray(userAnswer) ? userAnswer : []).map((v) => (Number(v) > 0 ? v : '_')).join(' · ');
  }
  if (itype === 'matching') {
    return (Array.isArray(userAnswer) ? userAnswer : []).map((v) => (Number(v) > 0 ? v : '_')).join(' · ');
  }
  if (itype === 'numeric') return String(userAnswer).trim();
  if (itype === 'kontierung') {
    const s = Array.isArray(userAnswer?.soll) ? userAnswer.soll : [];
    const h = Array.isArray(userAnswer?.haben) ? userAnswer.haben : [];
    return `Soll: ${s.length ? s.join(', ') : '_'} / Haben: ${h.length ? h.join(', ') : '_'}`;
  }
  return String(userAnswer).slice(0, 120);
}

// Cham diem chuan IHK AkA (ho tro Globalbewertung & Teilbewertung!)
export function gradeStructuredQuestion(q, userAnswer) {
  const itype = getQuestionInteractiveType(q);
  const meta = getQuestionIhkMeta(q) || {};
  const maxPoints = getQuestionPoints(q);
  const isTeil = meta.grading_mode === 'teilbewertung';

  if (itype === 'essay') {
    return { graded: false, isCorrect: false, isPartial: false, scoreRatio: 0, earnedPoints: 0, maxPoints };
  }

  const answered = isQuestionAnswered(q, userAnswer);
  if (!answered) {
    return {
      graded: true,
      isCorrect: false,
      isPartial: false,
      scoreRatio: 0,
      earnedPoints: 0,
      maxPoints,
      userDisplay: '(Chưa trả lời)',
      correctDisplay: formatOfficialAnswerSummary(q),
      detailVn: 'Bạn chưa chọn/nhập câu trả lời cho câu này.',
    };
  }

  // 1. Single Choice
  if (itype === 'single_choice') {
    const ok = Number(userAnswer) === Number(q.correct_index ?? 0);
    return {
      graded: true,
      isCorrect: ok,
      isPartial: false,
      scoreRatio: ok ? 1 : 0,
      earnedPoints: ok ? maxPoints : 0,
      maxPoints,
      userDisplay: formatUserAnswerSummary(q, userAnswer),
      correctDisplay: formatOfficialAnswerSummary(q),
      detailVn: ok
        ? 'Chính xác 100% theo đáp án gốc IHK!'
        : `Bạn chọn đáp án ${Number(userAnswer) + 1}, đáp án đúng IHK là ${Number(q.correct_index ?? 0) + 1}.`,
    };
  }

  // 2. Multi-Select (chon dung K dap an, khong phan biet thu tu, ho tro Teilbewertung)
  if (itype === 'multi_select') {
    const expected = new Set((Array.isArray(meta.correct_indices) ? meta.correct_indices : []).map(Number));
    const chosen = new Set((Array.isArray(userAnswer) ? userAnswer : []).map(Number));
    const req = expected.size || Number(meta.required_count) || 2;
    let hits = 0;
    let wrongPicks = 0;
    chosen.forEach((c) => {
      if (expected.has(c)) hits++;
      else wrongPicks++;
    });

    const exact = hits === expected.size && wrongPicks === 0 && chosen.size === expected.size;
    let ratio = 0;
    if (exact) {
      ratio = 1;
    } else if (isTeil && req > 0) {
      // IHK Teilbewertung: moi y dung tinh phan tuong ung, tru neu chon thua sai
      const effectiveHits = Math.max(0, hits - Math.max(0, chosen.size - req));
      ratio = Math.max(0, Math.min(1, effectiveHits / req));
    }

    return {
      graded: true,
      isCorrect: exact,
      isPartial: !exact && ratio > 0,
      scoreRatio: ratio,
      earnedPoints: Number((maxPoints * ratio).toFixed(2)),
      maxPoints,
      userDisplay: formatUserAnswerSummary(q, userAnswer),
      correctDisplay: formatOfficialAnswerSummary(q),
      detailVn: exact
        ? `Đúng trọn vẹn ${hits}/${req} ý theo đáp án IHK!`
        : ratio > 0
        ? `Đúng một phần (${hits}/${req} ý đúng — được tính điểm thành phần Teilbewertung).`
        : `Chưa đúng (${hits}/${req} ý khớp đáp án IHK).`,
    };
  }

  // 3. Ordering (Reihenfolge 1..N)
  if (itype === 'ordering') {
    const expected = (Array.isArray(meta.correct_order) ? meta.correct_order : []).map(Number);
    const chosen = Array.isArray(userAnswer) ? userAnswer.map(Number) : [];
    const totalSlots = expected.length;
    let hits = 0;
    for (let i = 0; i < totalSlots; i++) {
      if (chosen[i] === expected[i]) hits++;
    }
    const exact = totalSlots > 0 && hits === totalSlots;
    const ratio = exact ? 1 : isTeil && totalSlots > 0 ? hits / totalSlots : 0;

    return {
      graded: true,
      isCorrect: exact,
      isPartial: !exact && ratio > 0,
      scoreRatio: ratio,
      earnedPoints: Number((maxPoints * ratio).toFixed(2)),
      maxPoints,
      userDisplay: formatUserAnswerSummary(q, userAnswer),
      correctDisplay: formatOfficialAnswerSummary(q),
      detailVn: exact
        ? `Sắp xếp chính xác tuyệt đối cả ${totalSlots}/${totalSlots} bước!`
        : ratio > 0
        ? `Khớp đúng ${hits}/${totalSlots} vị trí (được tính Teilbewertung theo chuẩn IHK).`
        : `Chưa khớp thứ tự (${hits}/${totalSlots} vị trí).`,
    };
  }

  // 4. Matching (Zuordnung)
  if (itype === 'matching') {
    const expected = (Array.isArray(meta.correct_matches) ? meta.correct_matches : []).map(Number);
    const chosen = Array.isArray(userAnswer) ? userAnswer.map(Number) : [];
    const totalSlots = expected.length;
    let hits = 0;
    for (let i = 0; i < totalSlots; i++) {
      if (chosen[i] === expected[i]) hits++;
    }
    const exact = totalSlots > 0 && hits === totalSlots;
    const ratio = exact ? 1 : isTeil && totalSlots > 0 ? hits / totalSlots : 0;

    return {
      graded: true,
      isCorrect: exact,
      isPartial: !exact && ratio > 0,
      scoreRatio: ratio,
      earnedPoints: Number((maxPoints * ratio).toFixed(2)),
      maxPoints,
      userDisplay: formatUserAnswerSummary(q, userAnswer),
      correctDisplay: formatOfficialAnswerSummary(q),
      detailVn: exact
        ? `Nối chính xác tuyệt đối cả ${totalSlots}/${totalSlots} cặp!`
        : ratio > 0
        ? `Đúng ${hits}/${totalSlots} cặp (được tính Teilbewertung).`
        : `Chưa đúng cặp nào (0/${totalSlots}).`,
    };
  }

  // 5. Numeric (Rechenaufgabe)
  if (itype === 'numeric') {
    const expectedNum = normalizeGermanNumber(meta.numeric_answer);
    const userNum = normalizeGermanNumber(userAnswer);
    const tol = Number(meta.numeric_tolerance) > 0 ? Number(meta.numeric_tolerance) : 0.05;
    const ok =
      Number.isFinite(expectedNum) &&
      Number.isFinite(userNum) &&
      Math.abs(expectedNum - userNum) <= Math.max(tol, Math.abs(expectedNum) * 0.001);

    return {
      graded: true,
      isCorrect: ok,
      isPartial: false,
      scoreRatio: ok ? 1 : 0,
      earnedPoints: ok ? maxPoints : 0,
      maxPoints,
      userDisplay: formatUserAnswerSummary(q, userAnswer),
      correctDisplay: formatOfficialAnswerSummary(q),
      detailVn: ok
        ? `Kết quả chính xác 100%! (${formatOfficialAnswerSummary(q)})`
        : `Kết quả của bạn là "${String(userAnswer).trim()}", đáp án chuẩn IHK là ${formatOfficialAnswerSummary(q)}.`,
    };
  }

  // 6. Kontierung (Soll / Haben)
  if (itype === 'kontierung') {
    const expSoll = [...new Set((Array.isArray(meta.correct_soll) ? meta.correct_soll : []).map(Number))].sort((a, b) => a - b);
    const expHaben = [...new Set((Array.isArray(meta.correct_haben) ? meta.correct_haben : []).map(Number))].sort((a, b) => a - b);
    const usrSoll = [...new Set((Array.isArray(userAnswer?.soll) ? userAnswer.soll : []).map(Number))].sort((a, b) => a - b);
    const usrHaben = [...new Set((Array.isArray(userAnswer?.haben) ? userAnswer.haben : []).map(Number))].sort((a, b) => a - b);

    const sollOk = JSON.stringify(expSoll) === JSON.stringify(usrSoll);
    const habenOk = JSON.stringify(expHaben) === JSON.stringify(usrHaben);
    const ok = sollOk && habenOk;

    return {
      graded: true,
      isCorrect: ok,
      isPartial: false,
      scoreRatio: ok ? 1 : 0,
      earnedPoints: ok ? maxPoints : 0,
      maxPoints,
      userDisplay: formatUserAnswerSummary(q, userAnswer),
      correctDisplay: formatOfficialAnswerSummary(q),
      detailVn: ok
        ? 'Định khoản Soll / Haben chính xác tuyệt đối chuẩn IHK!'
        : `Kiểm tra lại vế ${!sollOk && !habenOk ? 'cả Soll và Haben' : !sollOk ? 'Soll (Nợ)' : 'Haben (Có)'}: chuẩn là Soll ${expSoll.join(',')} / Haben ${expHaben.join(',')}.`,
    };
  }

  return { graded: false, isCorrect: false, isPartial: false, scoreRatio: 0, earnedPoints: 0, maxPoints };
}

// Chuyen cau hoi AI tra ve thanh dong chuan bang Supabase mock_exam_questions (khong can sua DB schema!)
export function buildExamQuestionDbRow(examId, q, sortOrder, pageImageMap = {}) {
  const itype = INTERACTIVE_TYPE_META[q.interactive_type]
    ? q.interactive_type
    : q.q_type === 'mc' && Array.isArray(q.options) && q.options.length > 0
    ? 'single_choice'
    : 'essay';

  const dbQType = itype === 'single_choice' || itype === 'multi_select' ? 'mc' : 'essay';
  const sourcePageNum = Number(q.source_page_num) || null;
  const sourceImgUrl = q.needs_source_image && sourcePageNum && pageImageMap[sourcePageNum]
    ? pageImageMap[sourcePageNum]
    : q.source_image_data_url || '';

  const exactPoints = Number(q.exact_points || q.points || 2);

  const ihkMeta = {
    interactive_type: itype,
    task_number: Number(q.task_number) || sortOrder,
    topic: String(q.topic || 'BWL & Organisation').trim(),
    grading_mode: q.grading_mode === 'teilbewertung' ? 'teilbewertung' : 'globalbewertung',
    exact_points: exactPoints,
    source_page_num: sourcePageNum,
    source_image_data_url: sourceImgUrl || undefined,
    situation_de: String(q.situation_de || '').trim(),
    situation_vn: String(q.situation_vn || '').trim(),
    required_count: Number(q.required_count) || (Array.isArray(q.correct_indices) ? q.correct_indices.length : null),
    correct_indices: Array.isArray(q.correct_indices) ? q.correct_indices.map(Number) : [],
    ordering_items: Array.isArray(q.ordering_items) ? q.ordering_items : [],
    correct_order: Array.isArray(q.correct_order) ? q.correct_order.map(Number) : [],
    matching_sources: Array.isArray(q.matching_sources) ? q.matching_sources : [],
    matching_targets: Array.isArray(q.matching_targets) ? q.matching_targets : [],
    correct_matches: Array.isArray(q.correct_matches) ? q.correct_matches.map(Number) : [],
    numeric_answer: String(q.numeric_answer ?? '').trim(),
    numeric_unit: String(q.numeric_unit || '').trim(),
    numeric_tolerance: Number(q.numeric_tolerance) > 0 ? Number(q.numeric_tolerance) : 0.05,
    kontierung_accounts: Array.isArray(q.kontierung_accounts) ? q.kontierung_accounts : [],
    correct_soll: Array.isArray(q.correct_soll) ? q.correct_soll.map(Number) : [],
    correct_haben: Array.isArray(q.correct_haben) ? q.correct_haben.map(Number) : [],
  };

  const visualDiag = q.diagram_json && q.diagram_json.type ? q.diagram_json : null;

  return {
    exam_id: examId,
    sort_order: sortOrder,
    section_label: q.section_label || `Aufgabe ${ihkMeta.task_number}`,
    q_type: dbQType,
    points: Math.max(1, Math.round(exactPoints)),
    question_de: String(q.question_de || '').trim(),
    question_vn: String(q.question_vn || '').trim(),
    options: dbQType === 'mc' && Array.isArray(q.options) ? q.options : [],
    correct_index: itype === 'single_choice' ? Number(q.correct_index ?? 0) : null,
    model_answer_de: String(q.model_answer_de || '').trim(),
    model_answer_vn: String(q.model_answer_vn || '').trim(),
    explanation_de: String(q.explanation_de || '').trim(),
    explanation_vn: String(q.explanation_vn || '').trim(),
    diagram_json: {
      ihk_meta: ihkMeta,
      ...(visualDiag ? { visual_diagram: visualDiag } : {}),
    },
  };
}
