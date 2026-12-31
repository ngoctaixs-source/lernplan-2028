const ADMIN_EMAIL = 'ngoctaixs@gmail.com';

// =============================================================================
// 1. OPENROUTER ENGINE — TỰ ĐỘNG DÒ LIVE MODEL ĐANG SỐNG (KHÔNG BAO GIỜ DÍNH 404!)
// Tự đọc danh sách model thật từ https://openrouter.ai/api/v1/models (cache 30 phút),
// tự phân 4 tầng (Vision / Reasoning / Strong / Fast) theo năng lực & giá hợp lý.
// =============================================================================
const OPENROUTER_EMERGENCY_FALLBACK = {
  vision: ['openai/gpt-4.1-mini', 'google/gemini-2.5-flash-lite', 'openai/gpt-4o-mini'],
  reasoning: ['openai/gpt-4.1', 'openai/gpt-4.1-mini', 'google/gemini-2.5-flash-lite'],
  strong: ['openai/gpt-4.1-mini', 'google/gemini-2.5-flash-lite', 'openai/gpt-4o-mini'],
  fast: ['google/gemini-2.5-flash-lite', 'openai/gpt-4.1-mini', 'openai/gpt-4o-mini'],
};

// Danh sách dự phòng (CHỈ dùng khi CHƯA gắn OPENROUTER_API_KEY)
const GROQ_INSTANT_MODELS = [
  'llama-3.1-8b-instant',
  'meta-llama/llama-4-scout-17b-16e-instruct',
];
const GROQ_STRONG_MODELS = [
  'openai/gpt-oss-120b',
  'qwen/qwen3-32b',
  'meta-llama/llama-4-maverick-17b-128e-instruct',
];
const GROQ_TEXT_MODELS = [
  'openai/gpt-oss-120b',
  'qwen/qwen3-32b',
  'meta-llama/llama-4-maverick-17b-128e-instruct',
  'meta-llama/llama-4-scout-17b-16e-instruct',
];
const GROQ_VISION_MODELS = [
  'meta-llama/llama-4-maverick-17b-128e-instruct',
  'meta-llama/llama-4-scout-17b-16e-instruct',
];
const OPENAI_REASONING_MODELS = ['o4-mini', 'gpt-4.1-mini'];
const DEEPSEEK_REASONING_MODELS = ['deepseek-reasoner', 'deepseek-chat'];

const GEMINI_REASONING_MODELS = ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-pro-latest', 'gemini-flash-latest'];
const GEMINI_VISION_MODELS = ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-2.5-flash-lite'];
const GEMINI_LITE_MODELS = ['gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-flash-lite-latest'];

let cachedOpenRouterCatalog = { tiers: null, pricing: {}, totalLive: 0, at: 0 };
let cachedGeminiModels = { models: null, at: 0 };
let cachedGroqModels = { models: null, at: 0 };
let groqVisionUnavailableUntil = 0;
const modelCooldown = new Map();

function hasHighContextProvider() {
  return Boolean(
    (process.env.OPENROUTER_API_KEY || '').trim() ||
      (process.env.OPENAI_API_KEY || '').trim() ||
      (process.env.DEEPSEEK_API_KEY || '').trim() ||
      (process.env.GEMINI_API_KEY || '').trim()
  );
}

async function verifyUser(req) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return null;

  const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const supabaseKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseKey) return null;

  try {
    const res = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${token}`, apikey: supabaseKey },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function cleanJsonString(raw) {
  if (!raw) return '';
  let text = String(raw).trim();
  if (text.startsWith('```')) {
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  }
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    text = text.slice(firstBrace, lastBrace + 1);
  }
  return text;
}

function estimateUsageCost(modelId, rawUsage) {
  const promptTokens = Number(rawUsage?.prompt_tokens || 0);
  const completionTokens = Number(rawUsage?.completion_tokens || 0);
  const totalTokens = Number(rawUsage?.total_tokens || promptTokens + completionTokens);
  let costUsd = typeof rawUsage?.cost === 'number' && !Number.isNaN(rawUsage.cost) ? rawUsage.cost : null;
  if (costUsd === null) {
    const cleanId = String(modelId || '').replace(/^openrouter\//i, '');
    const rate = cachedOpenRouterCatalog.pricing[cleanId];
    if (rate) {
      costUsd = (promptTokens / 1e6) * rate.in + (completionTokens / 1e6) * rate.out;
    } else {
      costUsd = 0;
    }
  }
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
    cost_usd: Number(costUsd.toFixed(6)),
  };
}

// =============================================================================
// BỘ LÀM SẠCH OUTPUT MÁY CHỦ (GỠ HTML <u>, RÁC ONENOTE, CODE FENCE, LẪN NGÔN NGỮ)
// =============================================================================
function sanitizeSectionMarkdown(raw = '', { isGerman = false } = {}) {
  let s = String(raw || '');
  if (!s.trim()) return '';

  s = s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?u>/gi, '**')
    .replace(/<\/?(?:b|strong)>/gi, '**')
    .replace(/<\/?(?:i|em)>/gi, '*')
    .replace(/<\/?p>/gi, '\n');

  s = s.replace(/```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)```/g, (_m, inner) => {
    const cleaned = String(inner || '').trim();
    if (!cleaned) return '';
    return cleaned
      .split('\n')
      .map((ln) => ln.trim())
      .filter(Boolean)
      .map((ln) => (ln.includes('[') && ln.includes(']') ? `\`${ln}\`` : ln))
      .join('\n');
  });
  s = s.replace(/```+/g, '');

  const junkLineRe = [
    /^\s*\[?\s*Logo\s*:[^\]]*\]?\s*$/i,
    /^\s*(?:Staatliche\s+)?Berufsschule\s+[A-ZÄÖÜ][a-zäöüß]+\s*$/i,
    /^\s*Trường\s+nghề\s+(?:nhà\s+nước\s+)?[A-ZÄÖÜ][a-zäöüß]+\s*$/i,
    /^\s*(?:Datum|Ngày)\s*:\s*[_\.\-\s]*$/i,
    /^\s*(?:Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag|Sonntag),\s*\d{1,2}\.\s*[A-ZÄÖÜa-zäöüß]+\s+\d{4}\s+\d{1,2}:\d{2}\s*$/i,
    /^\s*Thứ\s+(?:Hai|Ba|Tư|Năm|Sáu|Bảy|Chủ\s+Nhật),\s*\d{1,2}\s+tháng\s+\d{1,2}\s+năm\s+\d{4}\s+\d{1,2}:\d{2}\s*$/i,
    /^\s*\d+(?:\.\d+)?\s+[A-Z]_[A-Za-zÄÖÜäöüß0-9_]+(?:\.pdf)?\s*$/i,
  ];

  let lines = s.split('\n').filter((line) => !junkLineRe.some((re) => re.test(line)));

  if (isGerman) {
    const vnLeakIdx = lines.findIndex((ln) =>
      /^\s*(?:#{1,4}\s*)?(?:\*\*)?(?:Übersetzung\s*\(Vietnamese\)|Bản\s+dịch\s+tiếng\s+Việt|Giải\s+đáp\s+chi\s+tiết\s*\(|Công\s+thức\s*:)/i.test(
        ln
      )
    );
    if (vnLeakIdx > 2) {
      lines = lines.slice(0, vnLeakIdx);
    }
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function sanitizeLessonObject(les) {
  if (!les || typeof les !== 'object') return les;
  if (Array.isArray(les.sections)) {
    les.sections = les.sections
      .map((sec) => {
        if (!sec || typeof sec !== 'object') return sec;
        return {
          ...sec,
          heading_de: sanitizeSectionMarkdown(sec.heading_de || '', { isGerman: true })
            .replace(/^\*\*|\*\*$/g, '')
            .trim(),
          heading_vn: sanitizeSectionMarkdown(sec.heading_vn || '', { isGerman: false })
            .replace(/^\*\*|\*\*$/g, '')
            .trim(),
          content_de: sanitizeSectionMarkdown(sec.content_de || '', { isGerman: true }),
          content_vn: sanitizeSectionMarkdown(sec.content_vn || '', { isGerman: false }),
        };
      })
      .filter((sec) => sec && (sec.content_de || sec.content_vn));
  }
  return les;
}

// BỘ QUY TẮC VÀNG CHỐNG DỊCH SAI LUẬT/THUẾ ĐỨC, TRÍCH DẪN NGUỒN [Trang X] & CHỐNG BỊA SỐ
const IHK_GERMAN_LAW_ACCURACY_RULES = `VERBINDLICHE IHK-FACH-, STEUER-, RECHTS-, QUELLEN- & ÜBERSETZUNGSREGELN (NULL FEHLER!):
1. **NULL HALLUZINATION — PFLICHT-SEITENANGABEN [Seite X] / [Trang X] & UNSICHERHEITS-FLAG:**
   - Erfinde NIEMALS Beträge, Freigrenzen (z. B. NIEMALS "5.000 € Jahreshonorar"!), fiktive Beispiel-Honorare oder falsche Paragraphen (z. B. Wohnsitz = § 8 AO, gewöhnlicher Aufenthalt = § 9 AO — NIEMALS "§ 8 EStG"!).
   - **QUELLENBELEG (PFLICHT bei mehrseitigen Unterlagen):** Wenn das Originalmaterial Seitenmarkierungen (\`=== Seite X ===\` oder \`=== Ảnh gốc Trang X ===\`) enthält, kennzeichne zentrale Fakten, Paragraphen, Zahlen, Tabellen und Aufgabenlösungen direkt mit \`[Seite X]\` (in \`content_de\`) bzw. \`[Trang X]\` (in \`content_vn\`), damit der Schüler jede Aussage in 3 Sekunden im Original verifizieren kann!
   - **UNSICHERHEITS-FLAG & FEHLENDE VERKNÜPFUNGS-DATEN (STATT RATEN!):**
     * Ist eine handschriftliche Zahl, Tabelle oder Rechenannahme im Original unleserlich, rate NIEMALS — schreibe exakt \`[Bitte im Original prüfen: ...]\` (DE) bzw. \`[Cần kiểm tra lại bản gốc: ...]\` (VN)!
     * Verweist eine Aufgabe auf Daten/Tabellen einer ANDEREN Lektion, die weder im Originalmaterial noch im Block \`[Bài liên quan: ...]\` stehen, ERFINDE NIEMALS Ersatzzahlen — schreibe exakt \`[Fehlende Daten aus verknüpfter Lektion: ...]\` (DE) bzw. \`[Thiếu dữ liệu từ bài liên quan: ... — hãy gắn liên kết bài gốc rồi cập nhật lại]\` (VN)!
   - **JAHRES- & GESETZESSTAND-REGEL (KEIN STILLES UMSCHREIBEN DER LEHRER-ZAHLEN!):**
     * Rechne Aufgaben IMMER exakt mit den Prozentsätzen/Werten, die auf dem Arbeitsblatt des Lehrers abgedruckt sind (z. B. KSK-Satz oder Minijob-Grenze aus dem jeweiligen Prüfungsjahr).
     * Wenn sich ein gesetzlicher Satz/Grenzwert in einem neueren Jahr geändert hat, ändere NIEMALS heimlich die Aufgabe, sondern ergänze am Ende der Lösung genau 1 klare Hinweiszeile: \`ℹ️ Hinweis zur aktuellen Rechtslage: ...\` (DE) bzw. \`ℹ️ Lưu ý mức luật cập nhật mới nhất: ...\` (VN).
   - Arbeite AUSSCHLIESSLICH mit den echten Zahlen/Fakten aus dem Originaldokument und geltendem deutschem Recht (BGB, HGB, EStG, UStG, KSVG, UrhG, MVStättV/VStättV).
   - Wenn das Lehrer-Arbeitsblatt offensichtlich einen Tippfehler in der Absatznummer hat (z. B. "(4)" statt "(5)" bei § 50a EStG), übernimm den Inhalt fachlich korrekt und füge in Klammern einen kurzen Hinweis ein.
   - Wenn das Arbeitsblatt gezielte Lücken hat (z. B. "(_________)" oder leere Felder "Antwort:" / "MERKE:"), FÜLLE diese Lücken fachlich korrekt aus!
2. **KRITISCHE DEUTSCHE STEUER-/RECHTSBEGRIFFE & ÜBERSETZUNGSFALLEN (IMMER KORREKT!):**
   - **Werbungskosten** (§ 9 EStG) = *chi phí nghề nghiệp / chi phí phát sinh trực tiếp để tạo ra thu nhập* — **NIEMALS** "chi phí quảng cáo"!
   - **artistische Darbietungen** = *biểu diễn xiếc / tạp kỹ / nhào lộn* — **NIEMALS** "hài kịch"!
   - **MVStättV / VStättV (Versammlungsstättenverordnung — § 1, § 7, § 10):**
     * § 1 Anwendungsbereich: Versammlungsräume > 200 Besucher (oder mehrere Räume mit gemeinsamen Rettungswegen > 200), im Freien > 1.000 Besucher (mit Szenenflächen/Tribünen), Sportstadien > 5.000 Besucher.
     * § 7 Rettungswege (Fluchtwegbreiten: 1,20 m je 200 Personen im Gebäude, im Freien je 600 Personen; Mindestbreite 1,20 m) & § 10 Bestuhlung/Gänge — IMMER exakt nach Wortlaut der Verordnung trennen!
   - **Rollen bei § 50a EStG (Ausländersteuer) — NIEMALS VERTAUSCHEN:**
     * Ausländischer Künstler / Band = **Leistungserbringer** = **Gläubiger der Vergütung** = **Steuerschuldner** (người chịu thuế).
     * Deutscher Veranstalter / Eventagentur = **Leistungsempfänger** = **Schuldner der Vergütung** = **Auftraggeber** (NIEMALS "Arbeitgeber" bei selbstständigen Künstlern!) = verpflichtet zu Steuerabzug, Anmeldung & Abführung ans **Bundeszentralamt für Steuern (BZSt)** bis zum 10. des Folgemonats nach Quartalsende und **haftet** (§ 50a Abs. 5 S. 4 EStG).
   - **"Der Steuerschuldner kann in Anspruch genommen werden..."** = *Chính người chịu thuế (nghệ sĩ) vẫn có thể bị cơ quan thuế (BZSt/Finanzamt) truy thu trực tiếp nếu bên trả thù lao không khấu trừ đúng quy định* — **NIEMALS** "người nhận thù lao yêu cầu bồi thường"!
   - **Freigrenze vs. Freibetrag (KRITISCH!):**
     * **250,00 € je Darbietung** (§ 50a Abs. 2 S. 3 EStG) ist eine **Freigrenze** (NIEMALS "Steuerfreibetrag"!): Bis 250,00 € = 0 € Steuer; ab 250,01 € wird **100 % des gesamten Honorars** besteuert — die 250 € werden NIEMALS abgezogen!
   - **Ausländersteuer-Satz (§ 50a Abs. 2 EStG) & Solidaritätszuschlag (5,5 %):**
     * Bruttohonorarvereinbarung: Reiner ESt-Abzug = **15 %**; inkl. **5,5 % SolZ** = **15,825 %** ($15\% \times 1{,}055$). Zeige bei Rechenaufgaben IMMER klar beide Werte!
     * Nettohonorarvereinbarung: Hochrechnung ($\div 0{,}85$ bzw. $\div 0{,}84175$ inkl. SolZ -> 18,80 % vom Nettohonorar).
   - **Reisekosten (§ 50a Abs. 2 S. 2 EStG):**
     * Fahrt- und Übernachtungskosten sind nur dann steuerfrei, **sofern sie die tatsächlichen Kosten nicht übersteigen UND durch Belege/Nachweise belegt sind**! NIEMALS "ohne Nachweis steuerfrei" behaupten!
3. **SAUBERE TRENNUNG, NULL MÜLL & KEIN FAKE-CASIO:**
   - **KEIN OneNote-Kopf-Müll** (\`[Logo: ...]\`, "Staatliche Berufsschule...", \`Datum: ___\`, Export-Zeitstempel, rohe Dateinamen).
   - **KEINE HTML-Tags** (\`<u>\`, \`<br>\`) und **KEINE dreifachen Backticks** (\`\`\`\`) im Text!
   - **STRIKTE SPRACHTRENNUNG:** \`content_de\` = 100 % NUR Deutsch; \`content_vn\` = 100 % Vietnamesisch (nur deutsche IHK-Fachbegriffe fett markieren).
   - **KEINE DOPPELUNGEN:** Gib die Original-Situation nur EINMAL sauber wieder.
   - **CASIO fx-580VN X NUR BEI ECHTEN RECHENAUFGABEN** als Inline-Backticks wie \`[ 20000 ] [ × ] [ 0.15825 ] [ = ]\`.
   - **SAUBERES LaTeX:** Vietnamesische Wörter in LaTeX IMMER in \`\\text{...}\` setzen.
4. **ANTI-TEXTWAND & ANTI-ABBRUCH:**
   - Kopiere NIEMALS seitenlange irrelevante Gesetzestext-Passagen (z. B. "Wirtschaftszone", "Festlandsockel", "Meeresboden", "künstliche Inseln"). Destilliere lange Gesetze auf die 100 % IHK-prüfungsrelevanten Kernregeln (ca. 120–420 Wörter pro Abschnitt).
   - Überspringe umgekehrt NIEMALS echte Lerninhalte, Praxisbeispiele, Situationen oder Aufgaben — decke alle Themenpunkte & Aufgaben ausgewogen (3 bis 9 saubere Abschnitte) ab!`;

function partsToOpenAIContent(parts) {
  const hasImages = parts.some((p) => p.inlineData?.data);
  if (!hasImages) {
    return parts.map((p) => p.text || '').join('\n\n');
  }
  return parts.map((p) => {
    if (p.inlineData?.data) {
      const mime = p.inlineData.mimeType || 'image/jpeg';
      return { type: 'image_url', image_url: { url: `data:${mime};base64,${p.inlineData.data}` } };
    }
    return { type: 'text', text: p.text || '' };
  });
}

// =============================================================================
// OPENROUTER AUTO-DISCOVERY: TỰ DÒ DANH SÁCH MODEL ĐANG SỐNG THẬT TRÊN OPENROUTER!
// Không bao giờ bị 404 vì OpenRouter khai tử model cũ nữa.
// =============================================================================
const OR_BLOCKED_MODEL_RE =
  /:|batch|customtools|audio|tts|whisper|embed|moderation|guard|safeguard|imagen|image-preview|dall-e|flux|veo|sora|robotics|realtime|deep-research|codex|coder|translate|search-preview|nano-banana|openrouter\/auto|openrouter\/free/i;

function extractMinorVer(id) {
  const m = String(id || '').match(/-(?:3|4|5)\.(\d+)/);
  return m ? Math.min(9, Number(m[1]) || 0) : 0;
}

function scoreOpenRouterVision(m) {
  const id = m.id.toLowerCase();
  if (!m.supportsVision || m.contextLength < 64000) return -1;
  if (m.inPrice > 2.2 || m.outPrice > 9.0) return -1;
  const vBonus = extractMinorVer(id) * 0.4;
  let score = 50;
  // Giữ độ chính xác OCR viết tay/số liệu cao: gpt-4.1-mini & gemini-3.x/2.5-flash luôn đứng đầu (KHÔNG hạ xuống flash-lite!)
  if (/^openai\/gpt-4\.1-mini$/.test(id)) score = 148;
  else if (/^google\/gemini-3(\.\d+)?-flash(?!.*lite)/.test(id)) score = 142 + vBonus;
  else if (/^google\/gemini-2\.5-flash(?!.*lite)/.test(id)) score = 136;
  else if (/^openai\/gpt-5(\.\d+)?-mini$/.test(id)) score = 126 + vBonus;
  else if (/^google\/gemini-3(\.\d+)?-flash-lite/.test(id)) score = 118 + vBonus;
  else if (/^google\/gemini-2\.5-flash-lite/.test(id)) score = 115;
  else if (/^openai\/gpt-4o-mini$/.test(id)) score = 110;
  else if (/^anthropic\/claude-(?:haiku-4|4(\.\d+)?-haiku|3\.5-haiku)/.test(id)) score = 104;
  else if (/^google\/gemini-.*flash/.test(id)) score = 98;
  else if (/^openai\/gpt-4\.1$/.test(id)) score = 92;
  else if (/^qwen\/qwen.*vl/.test(id)) score = 85;
  else if (m.inPrice <= 0.8 && m.outPrice <= 3.0) score = 70;
  if (/preview|beta|exp/.test(id)) score -= 2;
  if (/-\d{4}-\d{2}-\d{2}/.test(id)) score -= 3;
  return score;
}

function scoreOpenRouterReasoning(m) {
  const id = m.id.toLowerCase();
  if (m.contextLength < 64000) return -1;
  if (m.inPrice > 5.0 || m.outPrice > 20.0) return -1;
  const vBonus = extractMinorVer(id) * 0.4;
  let score = 40;
  if (/^google\/gemini-3(\.\d+)?-pro/.test(id)) score = 150 + vBonus;
  else if (/^anthropic\/claude-sonnet-4(\.\d+)?$/.test(id) || /^anthropic\/claude-4(\.\d+)?-sonnet$/.test(id)) score = 146 + vBonus;
  else if (/^openai\/gpt-5(\.\d+)?$/.test(id)) score = 144 + vBonus;
  else if (/^google\/gemini-2\.5-pro/.test(id)) score = 140;
  else if (/^openai\/gpt-4\.1$/.test(id)) score = 136;
  else if (/^openai\/gpt-5(\.\d+)?-mini$/.test(id)) score = 132 + vBonus;
  else if (/^openai\/o4-mini$/.test(id) || /^openai\/o3-mini$/.test(id)) score = 128;
  else if (/^anthropic\/claude-3\.7-sonnet/.test(id) || /^anthropic\/claude-3\.5-sonnet/.test(id)) score = 124;
  else if (/^google\/gemini-3(\.\d+)?-flash(?!.*lite)/.test(id)) score = 120 + vBonus;
  else if (/^openai\/gpt-4\.1-mini$/.test(id)) score = 116;
  else if (/^google\/gemini-2\.5-flash(?!.*lite)/.test(id)) score = 114;
  else if (/^deepseek\/deepseek-(?:v3|chat|r1)/.test(id)) score = 108;
  else if (/^anthropic\/claude-(?:haiku-4|4(\.\d+)?-haiku)/.test(id)) score = 104;
  else if (/^google\/gemini-.*flash-lite/.test(id)) score = 90;
  if (/preview|beta|exp/.test(id)) score -= 2;
  if (/-\d{4}-\d{2}-\d{2}/.test(id)) score -= 4;
  return score;
}

function scoreOpenRouterStrong(m) {
  const id = m.id.toLowerCase();
  if (m.contextLength < 64000) return -1;
  // Tiết kiệm tiền: loại model quá đắt (> $1.20/1M input hoặc > $4.50/1M output) ở tầng Strong!
  if (m.inPrice > 1.2 || m.outPrice > 4.5) return -1;
  const vBonus = extractMinorVer(id) * 0.4;
  let score = 45;
  // gpt-4.1-mini: giá rẻ (~$0.40/$1.60), không bị treo suy luận ẩn như Gemini 3.x, ra JSON chuẩn ~12-18s (~$0.010-0.014/bài)
  if (/^openai\/gpt-4\.1-mini$/.test(id)) score = 152;
  else if (/^deepseek\/deepseek-(?:v3|chat)$/.test(id)) score = 142;
  else if (/^openai\/gpt-5(\.\d+)?-mini$/.test(id)) score = 136 + vBonus;
  else if (/^google\/gemini-2\.5-flash(?!.*lite)/.test(id)) score = 132;
  else if (/^google\/gemini-3(\.\d+)?-flash(?!.*lite)/.test(id)) score = 126 + vBonus;
  else if (/^google\/gemini-2\.5-flash-lite$/.test(id)) score = 122;
  else if (/^google\/gemini-3(\.\d+)?-flash-lite/.test(id)) score = 120 + vBonus;
  else if (/^openai\/gpt-4o-mini$/.test(id)) score = 112;
  if (/preview|beta|exp/.test(id)) score -= 3;
  if (/-\d{4}-\d{2}-\d{2}/.test(id)) score -= 4;
  return score;
}

function scoreOpenRouterFast(m) {
  const id = m.id.toLowerCase();
  if (m.contextLength < 32000) return -1;
  if (m.inPrice > 0.65 || m.outPrice > 2.6) return -1;
  const vBonus = extractMinorVer(id) * 0.4;
  let score = 45;
  if (/^google\/gemini-3(\.\d+)?-flash-lite/.test(id)) score = 144 + vBonus;
  else if (/^google\/gemini-2\.5-flash-lite$/.test(id)) score = 142;
  else if (/^openai\/gpt-4\.1-nano$/.test(id) || /^openai\/gpt-5(\.\d+)?-nano$/.test(id)) score = 132 + vBonus;
  else if (/^openai\/gpt-4\.1-mini$/.test(id)) score = 126;
  else if (/^google\/gemini-3(\.\d+)?-flash/.test(id)) score = 122 + vBonus;
  else if (/^google\/gemini-2\.5-flash/.test(id)) score = 120;
  else if (/^openai\/gpt-4o-mini$/.test(id)) score = 112;
  else if (/^deepseek\/deepseek-(?:v3|chat)/.test(id)) score = 105;
  if (/preview|beta|exp/.test(id)) score -= 2;
  if (/-\d{4}-\d{2}-\d{2}/.test(id)) score -= 4;
  return score;
}

async function discoverOpenRouterModels(orKey, forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedOpenRouterCatalog.tiers && now - cachedOpenRouterCatalog.at < 30 * 60 * 1000) {
    return cachedOpenRouterCatalog;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch('https://openrouter.ai/api/v1/models', {
      headers: orKey ? { Authorization: `Bearer ${orKey}` } : {},
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json().catch(() => ({}));
    const rawList = Array.isArray(json?.data) ? json.data : [];

    const pricing = {};
    const parsed = [];

    for (const item of rawList) {
      const id = String(item?.id || '').trim();
      if (!id || OR_BLOCKED_MODEL_RE.test(id)) continue;

      const inPrice = Number(item?.pricing?.prompt || 0) * 1e6;
      const outPrice = Number(item?.pricing?.completion || 0) * 1e6;
      if (!Number.isFinite(inPrice) || !Number.isFinite(outPrice)) continue;
      // Bỏ model giá âm hoặc 0đ (tránh :free hay chết 429)
      if (inPrice <= 0 && outPrice <= 0) continue;

      const outMods = Array.isArray(item?.architecture?.output_modalities)
        ? item.architecture.output_modalities
        : ['text'];
      if (!outMods.includes('text')) continue;
      // Bỏ model sinh ảnh (text+image output)
      if (outMods.includes('image') || outMods.includes('audio')) continue;

      const inMods = Array.isArray(item?.architecture?.input_modalities) ? item.architecture.input_modalities : [];
      const modStr = String(item?.architecture?.modality || '').toLowerCase();
      const supportsVision = inMods.includes('image') || modStr.includes('image');
      const contextLength = Number(item?.context_length || 0);

      pricing[id] = { in: inPrice, out: outPrice };
      parsed.push({ id, inPrice, outPrice, supportsVision, contextLength });
    }

    const pickTop = (scorer, envOverride, fallbackArr) => {
      const ranked = parsed
        .map((m) => ({ id: m.id, score: scorer(m), outPrice: m.outPrice }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || a.outPrice - b.outPrice)
        .map((x) => x.id);

      const merged = [
        ...(envOverride ? [envOverride.trim()] : []),
        ...ranked.slice(0, 8),
        ...fallbackArr,
      ];
      return Array.from(new Set(merged.filter(Boolean)));
    };

    const tiers = {
      vision: pickTop(scoreOpenRouterVision, process.env.OPENROUTER_VISION_MODEL, OPENROUTER_EMERGENCY_FALLBACK.vision),
      reasoning: pickTop(scoreOpenRouterReasoning, process.env.OPENROUTER_REASONING_MODEL, OPENROUTER_EMERGENCY_FALLBACK.reasoning),
      strong: pickTop(scoreOpenRouterStrong, process.env.OPENROUTER_STRONG_MODEL, OPENROUTER_EMERGENCY_FALLBACK.strong),
      fast: pickTop(scoreOpenRouterFast, process.env.OPENROUTER_FAST_MODEL, OPENROUTER_EMERGENCY_FALLBACK.fast),
    };

    cachedOpenRouterCatalog = { tiers, pricing, totalLive: parsed.length, at: now };
    return cachedOpenRouterCatalog;
  } catch {
    clearTimeout(timer);
    if (cachedOpenRouterCatalog.tiers) return cachedOpenRouterCatalog;
    return {
      tiers: {
        vision: [process.env.OPENROUTER_VISION_MODEL, ...OPENROUTER_EMERGENCY_FALLBACK.vision].filter(Boolean),
        reasoning: [process.env.OPENROUTER_REASONING_MODEL, ...OPENROUTER_EMERGENCY_FALLBACK.reasoning].filter(Boolean),
        strong: [process.env.OPENROUTER_STRONG_MODEL, ...OPENROUTER_EMERGENCY_FALLBACK.strong].filter(Boolean),
        fast: [process.env.OPENROUTER_FAST_MODEL, ...OPENROUTER_EMERGENCY_FALLBACK.fast].filter(Boolean),
      },
      pricing: {
        'openai/gpt-4.1': { in: 2.0, out: 8.0 },
        'openai/gpt-4.1-mini': { in: 0.4, out: 1.6 },
        'google/gemini-2.5-flash-lite': { in: 0.1, out: 0.4 },
        'openai/gpt-4o-mini': { in: 0.15, out: 0.6 },
      },
      totalLive: 0,
      at: 0,
    };
  }
}

async function requestOpenRouterModel(
  orKey,
  model,
  parts,
  expectJson,
  { timeoutMs = 34000, maxTokens = 12000, temperature = 0.2, chatMessages = null } = {}
) {
  const url = 'https://openrouter.ai/api/v1/chat/completions';
  const messages =
    Array.isArray(chatMessages) && chatMessages.length > 0
      ? chatMessages
      : [
          ...(expectJson
            ? [{ role: 'system', content: 'Respond with valid JSON only. No markdown fences or extra text.' }]
            : []),
          { role: 'user', content: partsToOpenAIContent(parts) },
        ];

  const isGeminiThinking = /^google\/gemini-(?:2\.5|3)/i.test(model);
  const isReasoning = /(?:^|\/)(?:o[134]|gpt-5|deepseek-r1)/i.test(model) || isGeminiThinking;
  const effectiveMaxTokens =
    maxTokens <= 512
      ? Math.max(maxTokens, isReasoning ? 512 : maxTokens)
      : Math.min(10000, maxTokens);
  const skipTemp = /^openai\/o[134]/i.test(model);

  const attempt = async (useJsonFormat, includeReasoningCap = true) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const body = {
        model,
        messages,
        max_tokens: effectiveMaxTokens,
        usage: { include: true },
        ...(includeReasoningCap && isGeminiThinking ? { reasoning: { effort: 'low' } } : {}),
        ...(!skipTemp ? { temperature } : {}),
        ...(useJsonFormat ? { response_format: { type: 'json_object' } } : {}),
      };
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${orKey}`,
          'HTTP-Referer': 'https://lernplan-2028.vercel.app',
          'X-Title': 'LernPlan 2028 IHK',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      clearTimeout(timer);
      const data = await res.json().catch(() => ({}));
      return { res, data };
    } catch (err) {
      clearTimeout(timer);
      return { netErr: err };
    }
  };

  let { res, data, netErr } = await attempt(expectJson);
  if (netErr) {
    return { ok: false, status: 0, error: `[OpenRouter/${model}] Lỗi mạng/timeout: ${netErr.message}` };
  }

  if (!res.ok && res.status === 400) {
    const errText = String(data?.error?.message || '');
    const badReasoning = /reasoning/i.test(errText);
    const badJsonFmt = /json|response_format/i.test(errText);
    if (badReasoning || (expectJson && badJsonFmt)) {
      // Nếu chỉ bị từ chối tham số reasoning -> giữ nguyên expectJson để không mất khóa JSON!
      const retry = await attempt(badJsonFmt ? false : expectJson, false);
      if (retry.netErr) {
        return { ok: false, status: 0, error: `[OpenRouter/${model}] Lỗi mạng/timeout: ${retry.netErr.message}` };
      }
      res = retry.res;
      data = retry.data;
    }
  }

  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    if (res.status === 404) modelCooldown.set(`or:${model}`, Date.now() + 60 * 60 * 1000);
    else if (res.status === 429) modelCooldown.set(`or:${model}`, Date.now() + 60 * 1000);
    else if (res.status === 503 || res.status === 502) modelCooldown.set(`or:${model}`, Date.now() + 25 * 1000);
    return { ok: false, status: res.status, error: `[OpenRouter/${model}] (${res.status}): ${msg}` };
  }

  const text = (data?.choices?.[0]?.message?.content || '').trim();
  const usage = estimateUsageCost(model, data?.usage);
  if (!text) {
    return { ok: false, status: 200, error: `[OpenRouter/${model}] Trả về nội dung trống.` };
  }

  if (!expectJson) {
    return { ok: true, data: text, model: `openrouter/${model}`, usage };
  }

  try {
    return { ok: true, data: JSON.parse(cleanJsonString(text)), model: `openrouter/${model}`, usage };
  } catch {
    return { ok: false, status: 200, error: `[OpenRouter/${model}] JSON chưa chuẩn hoặc bị cắt.` };
  }
}

async function callOpenRouter({
  parts = [],
  chatMessages = null,
  expectJson = true,
  preferReasoning = false,
  strictStrong = false,
  fastPack = false,
  instant = false,
  maxTokens = 12000,
  temperature = null,
}) {
  const orKey = (process.env.OPENROUTER_API_KEY || '').trim();
  if (!orKey) return { ok: false, errors: [], outOfCredits: false };

  const hasImagesInParts = Array.isArray(parts) && parts.some((p) => p.inlineData?.data);
  const hasImagesInChat =
    Array.isArray(chatMessages) &&
    chatMessages.some((m) => Array.isArray(m.content) && m.content.some((c) => c.type === 'image_url'));
  const hasImages = hasImagesInParts || hasImagesInChat;

  const tierName = hasImages ? 'vision' : instant || fastPack ? 'fast' : preferReasoning ? 'reasoning' : 'strong';
  const catalog = await discoverOpenRouterModels(orKey, false);
  const preferred = catalog.tiers?.[tierName] || OPENROUTER_EMERGENCY_FALLBACK[tierName];

  const now = Date.now();
  const ready = preferred.filter((m) => (modelCooldown.get(`or:${m}`) || 0) <= now);
  const cooling = preferred.filter((m) => (modelCooldown.get(`or:${m}`) || 0) > now);
  const order = [...ready, ...cooling];

  const errors = [];
  const deadline = Date.now() + (instant ? 16000 : 52000);
  let non404Attempts = 0;

  for (const model of order.slice(0, 6)) {
    const remaining = deadline - Date.now();
    if (remaining < 5000 || non404Attempts >= 3) break;

    const perCallTimeout = Math.min(instant ? 12000 : hasImages ? 28000 : 44000, remaining);
    const res = await requestOpenRouterModel(orKey, model, parts, expectJson, {
      timeoutMs: perCallTimeout,
      maxTokens: instant ? Math.min(maxTokens, 800) : maxTokens,
      temperature: temperature !== null ? temperature : instant ? 0.1 : strictStrong || preferReasoning ? 0.1 : 0.25,
      chatMessages,
    });
    if (res.ok) {
      return { ok: true, data: res.data, model: res.model, usage: res.usage };
    }
    errors.push(res.error);
    if (res.status === 402 || /insufficient credits|more credits/i.test(res.error)) {
      return { ok: false, errors, outOfCredits: true };
    }
    // 404 chỉ tốn ~200ms -> không trừ vào lượt thử thực tế để đi thẳng tới model sống tiếp theo!
    if (res.status !== 404) {
      non404Attempts += 1;
    }
  }

  return { ok: false, errors, outOfCredits: false };
}

// =============================================================================
// GROQ / GEMINI / OPENAI / DEEPSEEK DỰ PHÒNG (CHỈ CHẠY KHI KHÔNG CÓ OPENROUTER_API_KEY)
// =============================================================================
async function discoverGroqModels(groqKey, forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedGroqModels.models && now - cachedGroqModels.at < 10 * 60 * 1000) {
    return cachedGroqModels.models;
  }
  try {
    const res = await fetch('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: `Bearer ${groqKey}` },
    });
    if (!res.ok) return [];
    const data = await res.json().catch(() => ({}));
    const blocked = /whisper|guard|tts|playai|orpheus|embed|moderation|prompt-guard|safeguard/i;
    const ids = (data.data || [])
      .map((m) => m.id)
      .filter((id) => typeof id === 'string' && !blocked.test(id));
    cachedGroqModels = { models: ids, at: now };
    return ids;
  } catch {
    return [];
  }
}

async function requestGroqModel(
  groqKey,
  model,
  parts,
  expectJson,
  { timeoutMs = 42000, maxTokens = 8000, temperature = 0.25, chatMessages = null } = {}
) {
  const url = 'https://api.groq.com/openai/v1/chat/completions';
  const messages =
    Array.isArray(chatMessages) && chatMessages.length > 0
      ? chatMessages
      : [
          ...(expectJson
            ? [{ role: 'system', content: 'Respond with valid JSON only. No markdown fences or extra text.' }]
            : []),
          { role: 'user', content: partsToOpenAIContent(parts) },
        ];

  const isGroqReasoningModel = /gpt-oss|qwen3|deepseek-r1|kimi/i.test(model);
  const initialMaxTokens =
    isGroqReasoningModel && maxTokens >= 3500 ? Math.min(16000, maxTokens + 4500) : Math.min(8000, maxTokens);

  const attempt = async (useJsonFormat, tokenCap = initialMaxTokens) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${groqKey}` },
        body: JSON.stringify({
          model,
          messages,
          temperature,
          max_tokens: tokenCap,
          ...(useJsonFormat ? { response_format: { type: 'json_object' } } : {}),
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      const data = await res.json().catch(() => ({}));
      return { res, data };
    } catch (err) {
      clearTimeout(timer);
      return { netErr: err };
    }
  };

  let { res, data, netErr } = await attempt(expectJson, initialMaxTokens);
  if (netErr) return { ok: false, status: 0, error: `[Groq/${model}] Lỗi mạng/timeout: ${netErr.message}` };

  if (!res.ok && res.status === 400 && expectJson && /json|response_format/i.test(data?.error?.message || '')) {
    const retry = await attempt(false, Math.min(8000, maxTokens));
    if (retry.netErr) return { ok: false, status: 0, error: `[Groq/${model}] Lỗi mạng/timeout: ${retry.netErr.message}` };
    res = retry.res;
    data = retry.data;
  }

  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    if (res.status === 404) modelCooldown.set(`groq:${model}`, Date.now() + 30 * 60 * 1000);
    else if (res.status === 429) modelCooldown.set(`groq:${model}`, Date.now() + 2 * 60 * 1000);
    return { ok: false, status: res.status, error: `[Groq/${model}] (${res.status}): ${msg}` };
  }

  const text = (data?.choices?.[0]?.message?.content || '').trim();
  const usage = estimateUsageCost(`groq/${model}`, data?.usage);
  if (!text) return { ok: false, status: 200, error: `[Groq/${model}] Trả về nội dung trống.` };
  if (!expectJson) return { ok: true, data: text, model: `groq/${model}`, usage };
  try {
    return { ok: true, data: JSON.parse(cleanJsonString(text)), model: `groq/${model}`, usage };
  } catch {
    return { ok: false, status: 200, error: `[Groq/${model}] JSON chưa chuẩn hoặc bị cắt.` };
  }
}

async function callGroq({
  parts = [],
  chatMessages = null,
  expectJson = true,
  strictStrong = false,
  instant = false,
  maxTokens = 8000,
  temperature = null,
}) {
  const groqKey = (process.env.GROQ_API_KEY || '').trim();
  if (!groqKey) return { ok: false, errors: [], availableModels: [] };

  const hasImages =
    (Array.isArray(parts) && parts.some((p) => p.inlineData?.data)) ||
    (Array.isArray(chatMessages) &&
      chatMessages.some((m) => Array.isArray(m.content) && m.content.some((c) => c.type === 'image_url')));

  const now = Date.now();
  if (hasImages && groqVisionUnavailableUntil > now) return { ok: false, errors: [], availableModels: [] };

  const preferred = hasImages
    ? GROQ_VISION_MODELS
    : instant
    ? GROQ_INSTANT_MODELS
    : strictStrong
    ? GROQ_STRONG_MODELS
    : GROQ_TEXT_MODELS;

  const order = [
    ...preferred.filter((m) => (modelCooldown.get(`groq:${m}`) || 0) <= now),
    ...preferred.filter((m) => (modelCooldown.get(`groq:${m}`) || 0) > now),
  ];

  const reqOpts = {
    timeoutMs: instant ? 10000 : 40000,
    maxTokens: instant ? Math.min(maxTokens, 750) : Math.min(maxTokens, 8000),
    temperature: temperature !== null ? temperature : instant ? 0.1 : strictStrong ? 0.1 : 0.25,
    chatMessages,
  };

  const errors = [];
  for (const model of order.slice(0, 3)) {
    const res = await requestGroqModel(groqKey, model, parts, expectJson, reqOpts);
    if (res.ok) return { ok: true, data: res.data, model: res.model, usage: res.usage };
    errors.push(res.error);
  }
  return { ok: false, errors, availableModels: [] };
}

function openAIChatToGeminiBody(chatMessages, isGemma) {
  let systemText = '';
  const contents = [];
  for (const m of chatMessages) {
    if (m.role === 'system') {
      systemText += (systemText ? '\n\n' : '') + (typeof m.content === 'string' ? m.content : '');
      continue;
    }
    const role = m.role === 'assistant' ? 'model' : 'user';
    const parts = [];
    if (Array.isArray(m.content)) {
      for (const item of m.content) {
        if (item.type === 'image_url' && item.image_url?.url) {
          const match = String(item.image_url.url).match(/^data:([^;]+);base64,(.+)$/);
          if (match) parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
        } else if (item.text) parts.push({ text: item.text });
      }
    } else if (typeof m.content === 'string' && m.content.trim()) {
      parts.push({ text: m.content });
    }
    if (parts.length > 0) contents.push({ role, parts });
  }
  if (systemText) {
    if (isGemma && contents.length > 0 && contents[0].role === 'user') {
      contents[0].parts.unshift({ text: `[SYSTEM INSTRUCTION]\n${systemText}\n\n` });
      return { contents };
    }
    return { systemInstruction: { parts: [{ text: systemText }] }, contents };
  }
  return { contents };
}

async function requestGeminiModel(apiKey, model, parts, expectJson, timeoutMs = 35000, chatMessages = null, temperature = 0.25) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const isGemma = /^gemma/i.test(model);
  const basePayload =
    Array.isArray(chatMessages) && chatMessages.length > 0
      ? openAIChatToGeminiBody(chatMessages, isGemma)
      : { contents: [{ role: 'user', parts }] };

  const body = {
    ...basePayload,
    generationConfig: {
      temperature: temperature !== null && temperature !== undefined ? temperature : 0.25,
      maxOutputTokens: 16384,
      ...(expectJson && !isGemma ? { responseMimeType: 'application/json' } : {}),
    },
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-goog-api-key': apiKey },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (netErr) {
    clearTimeout(timer);
    return { ok: false, status: 0, error: `[${model}] Lỗi mạng/timeout: ${netErr.message}` };
  }
  clearTimeout(timer);

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const msg = data?.error?.message || `HTTP ${response.status}`;
    if (response.status === 404) modelCooldown.set(model, Date.now() + 30 * 60 * 1000);
    else if (response.status === 429) modelCooldown.set(model, Date.now() + 5 * 60 * 1000);
    return { ok: false, status: response.status, error: `[${model}] (${response.status}): ${msg}` };
  }

  const text = data?.candidates?.[0]?.content?.parts
    ?.map((p) => p.text || '')
    .join('')
    .trim();
  const usage = estimateUsageCost(`google/${model}`, {
    prompt_tokens: data?.usageMetadata?.promptTokenCount || 0,
    completion_tokens: data?.usageMetadata?.candidatesTokenCount || 0,
    total_tokens: data?.usageMetadata?.totalTokenCount || 0,
    cost: 0,
  });
  if (!text) return { ok: false, status: 200, error: `[${model}] Trả về nội dung trống.` };
  if (!expectJson) return { ok: true, data: text, model, usage };
  try {
    return { ok: true, data: JSON.parse(cleanJsonString(text)), model, usage };
  } catch {
    return { ok: false, status: 200, error: `[${model}] JSON chưa chuẩn hoặc bị cắt.` };
  }
}

function isMathOrAccountingContent(text = '', subjectHint = '') {
  const sub = String(subjectHint || '').toLowerCase();
  const body = String(text || '');
  if (/\b(rw|rechnungswesen|iuf|investition|finanzierung|buchführung|kostenrechnung|kalkulation)\b/i.test(sub)) {
    return true;
  }
  const strongAccountingRe =
    /\b(bilanz|guv|t-konto|t-konten|buchungssatz|buchungssätze|soll\s+an\s+haben|deckungsgrad|anlagendeckung|liquidität|cash\s*ratio|quick\s*ratio|rentabilität|deckungsbeitrag|break-even|gewinnrücklage|abschreibung|afa|umsatzsteuer|vorsteuer|ausländersteuer|§\s*50a|steuerabzug|solidaritätszuschlag|pauschalbesteuerung|bruttohonorar|nettohonorar|freigrenze|dreisatz|zinsrechnung|tilgung|bemessungsgrundlage|verwerterabgabe|bundeszuschuss|handelskalkulation|zuschlagskalkulation|preiselastizität|terminplanung|netzplan|mvstättv|vstättv)\b/i;
  if (strongAccountingRe.test(body)) return true;
  const calcTaskRe = /\b(berechnen\s+sie|ermitteln\s+sie|rechenweg|formel|casio|t-konto|saldo|netto|brutto|prozent|€|eur)\b/i;
  const numberMatches = body.match(/\d[\d.,]*\s*(?:€|%|mio\.?|tsd\.?|stk\.?|stück)/gi) || [];
  return calcTaskRe.test(body) && numberMatches.length >= 2;
}

function attachModelMeta(data, modelName, usage = null) {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return { ...data, _model: modelName || '', ...(usage ? { _usage: usage } : {}) };
  }
  return data;
}

// =============================================================================
// BỘ ĐIỀU PHỐI TRUNG TÂM:
// Khi đã có OPENROUTER_API_KEY -> CHẠY ĐỘC QUYỀN OPENROUTER LIVE (không treo 90s rơi về Groq/Gemini lỗi!)
// =============================================================================
async function callGeminiWithMeta({
  parts = [],
  chatMessages = null,
  expectJson = true,
  preferReasoning = false,
  strictStrong = false,
  fastPack = false,
  instant = false,
  maxTokens = 10000,
  temperature = null,
}) {
  const orKey = (process.env.OPENROUTER_API_KEY || '').trim();
  const groqKey = (process.env.GROQ_API_KEY || '').trim();
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  const errorLog = [];

  if (!orKey && !groqKey && !geminiKey) {
    throw new Error('Thiếu API Key trên Vercel. Hãy thêm OPENROUTER_API_KEY.');
  }

  // 0. ĐÃ CÓ OPENROUTER -> CHẠY THẲNG OPENROUTER LIVE (NHANH, KHÔNG TREO RƠI VỀ GROQ 413 / GEMINI TIMEOUT!)
  if (orKey) {
    const orRes = await callOpenRouter({
      parts,
      chatMessages,
      expectJson,
      preferReasoning,
      strictStrong,
      fastPack,
      instant,
      maxTokens,
      temperature,
    });
    if (orRes.ok) {
      return { data: orRes.data, model: orRes.model, usage: orRes.usage };
    }
    if (orRes.outOfCredits) {
      const creditErr = new Error(
        `Tài khoản OpenRouter đã hết số dư (402). Nạp thêm credit trên openrouter.ai để chạy tiếp! Chi tiết: ${orRes.errors[0] || ''}`
      );
      creditErr.statusCode = 402;
      throw creditErr;
    }
    // Báo thẳng lỗi OpenRouter ngay lập tức (không lãng phí 90s thử sang Groq Free 8K TPM!)
    const detail = orRes.errors.slice(0, 3).join(' | ');
    const isRateLimit = /\(429\)|rate.?limit|too many requests/i.test(detail);
    const err = new Error(`OpenRouter tạm lỗi: ${detail}`);
    if (isRateLimit) err.statusCode = 429;
    throw err;
  }

  // 1. DỰ PHÒNG (CHỈ CHẠY KHI KHÔNG CÓ OPENROUTER_API_KEY)
  const hasImages =
    (Array.isArray(parts) && parts.some((p) => p.inlineData?.data)) ||
    (Array.isArray(chatMessages) &&
      chatMessages.some((m) => Array.isArray(m.content) && m.content.some((c) => c.type === 'image_url')));

  if (geminiKey) {
    const useStrongGemini = strictStrong || preferReasoning;
    const preferred = hasImages ? GEMINI_VISION_MODELS : useStrongGemini ? GEMINI_REASONING_MODELS : GEMINI_LITE_MODELS;
    const now = Date.now();
    const order = [
      ...preferred.filter((m) => (modelCooldown.get(m) || 0) <= now),
      ...preferred.filter((m) => (modelCooldown.get(m) || 0) > now),
    ];
    for (const model of order.slice(0, 2)) {
      const res = await requestGeminiModel(geminiKey, model, parts, expectJson, 26000, chatMessages, temperature ?? 0.2);
      if (res.ok) return { data: res.data, model: `gemini/${res.model}`, usage: res.usage };
      errorLog.push(res.error);
    }
  }

  if (groqKey) {
    const groqRes = await callGroq({
      parts,
      chatMessages,
      expectJson,
      strictStrong,
      instant,
      maxTokens: Math.min(maxTokens, 8000),
      temperature,
    });
    if (groqRes.ok) return { data: groqRes.data, model: groqRes.model, usage: groqRes.usage };
    errorLog.push(...groqRes.errors);
  }

  const detail = errorLog.slice(0, 3).join(' | ');
  const isTooLarge = /\(413\)|request too large|context_length_exceeded/i.test(detail);
  const isRateLimit = !isTooLarge && /\(429\)|rate.?limit|too many requests/i.test(detail);
  const err = new Error(
    isTooLarge
      ? `Gói tin vượt trần Groq Free (413). Chi tiết: ${detail}`
      : `Không gọi được AI. Chi tiết: ${detail}`
  );
  if (isTooLarge) err.statusCode = 413;
  else if (isRateLimit) err.statusCode = 429;
  throw err;
}

async function callGemini(opts) {
  const { data, model, usage } = await callGeminiWithMeta(opts);
  return attachModelMeta(data, model, usage);
}

async function fallbackQuickTranslate(text, sl = 'de', tl = 'vi') {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(text)}`;
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return '';
    const arr = await res.json();
    if (!Array.isArray(arr) || !Array.isArray(arr[0])) return '';
    return arr[0].map((seg) => (Array.isArray(seg) ? seg[0] || '' : '')).join('').trim();
  } catch {
    clearTimeout(timer);
    return '';
  }
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  // Health-check TRUNG THỰC: tự dò danh sách sống trên OpenRouter + kiểm chứng thật CẢ Reasoning lẫn Vision!
  if (req.method === 'GET') {
    const orKey = (process.env.OPENROUTER_API_KEY || '').trim();
    const groqKey = (process.env.GROQ_API_KEY || '').trim();
    const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
    const t0 = Date.now();
    const report = {
      ok: false,
      version: 'v33-exam-lab-pro',
      activeEngine: null,
      openrouterConfigured: Boolean(orKey),
      latencyMs: null,
    };

    if (orKey) {
      let credits = null;
      const [crRes, catalog] = await Promise.all([
        fetch('https://openrouter.ai/api/v1/credits', { headers: { Authorization: `Bearer ${orKey}` } }).catch(() => null),
        discoverOpenRouterModels(orKey, true),
      ]);
      if (crRes && crRes.ok) {
        const crJson = await crRes.json().catch(() => ({}));
        const total = Number(crJson?.data?.total_credits ?? 0);
        const used = Number(crJson?.data?.total_usage ?? 0);
        credits = {
          total_usd: Number(total.toFixed(4)),
          used_usd: Number(used.toFixed(4)),
          remaining_usd: Number((total - used).toFixed(4)),
        };
      }

      const visionTop = catalog.tiers.vision[0];
      const strongTop = catalog.tiers.strong[0];
      const reasoningTop = catalog.tiers.reasoning[0];
      const fastTop = catalog.tiers.fast[0];

      // Test song song CẢ reasoningTop lẫn visionTop (maxTokens: 256 để model có bước suy luận vẫn trả chữ "OK" gọn!)
      const [probeReasoning, probeVision] = await Promise.all([
        requestOpenRouterModel(orKey, reasoningTop, [{ text: 'Reply with only the word OK.' }], false, {
          timeoutMs: 16000,
          maxTokens: 256,
          temperature: 0,
        }),
        visionTop === reasoningTop
          ? Promise.resolve({ ok: true, data: 'same-as-reasoning' })
          : requestOpenRouterModel(orKey, visionTop, [{ text: 'Reply with only the word OK.' }], false, {
              timeoutMs: 16000,
              maxTokens: 256,
              temperature: 0,
            }),
      ]);

      report.latencyMs = Date.now() - t0;
      report.openrouter = {
        ok: probeReasoning.ok && probeVision.ok,
        totalLiveCatalogModels: catalog.totalLive,
        selectedModels: {
          vision: catalog.tiers.vision.slice(0, 3),
          strong: catalog.tiers.strong.slice(0, 3),
          reasoning: catalog.tiers.reasoning.slice(0, 3),
          fast: catalog.tiers.fast.slice(0, 3),
        },
        probes: {
          reasoning: probeReasoning.ok ? { ok: true, model: reasoningTop, reply: probeReasoning.data } : { ok: false, error: probeReasoning.error },
          vision: probeVision.ok ? { ok: true, model: visionTop, reply: probeVision.data } : { ok: false, error: probeVision.error },
        },
        credits,
      };
      if (probeReasoning.ok && probeVision.ok) {
        report.ok = true;
        report.activeEngine = `openrouter (vision: ${visionTop} | reasoning: ${reasoningTop})`;
      }
    } else if (groqKey || geminiKey) {
      report.note = 'Chưa cấu hình OPENROUTER_API_KEY — đang chạy dự phòng Groq/Gemini.';
    }

    return res.status(200).json(report);
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  try {
    const bodyObj = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const { action, payload } = bodyObj;
    if (!action) return res.status(400).json({ error: 'Thiếu tham số action.' });

    const adminActions = [
      'ocr_pdf_page',
      'import_onenote',
      'audit_lesson_completeness',
      'fill_missing_sections',
      'generate_study_pack',
      'filter_pdf_pages',
      'analyze_exam_pdf',
      'import_exam_batch',
      'generate_more_cards',
      'generate_more_quiz',
      'generate_more_vocab',
    ];
    if (adminActions.includes(action)) {
      const user = await verifyUser(req);
      const email = (user?.email || '').toLowerCase();
      if (email !== ADMIN_EMAIL) {
        return res.status(403).json({
          error: `Chỉ tài khoản Admin (${ADMIN_EMAIL}) mới có quyền thêm hoặc tạo nội dung mới.`,
        });
      }
    }

    // =========================================================================
    // PHA 1: OCR THUẦN NGUYÊN VĂN TỪNG TRANG
    // =========================================================================
    if (action === 'ocr_pdf_page') {
      const { pageNum = 1, image = null, existingText = '' } = payload || {};
      if (!image?.base64) {
        return res.status(400).json({ error: 'Thiếu dữ liệu ảnh trang PDF để đọc OCR.' });
      }

      const prompt = `Du bist ein hochpräzises OCR-System für deutsche Berufsschul-Unterlagen (Veranstaltungskaufmann IHK — inkl. Rechnungswesen, Kalkulation, Recht, BWL/VWL, KSK, MVStättV).
Lies diese EINE Seite (Seite ${pageNum}) VOLLSTÄNDIG, WORTGETREU und LÜCKENLOS aus!

STRENGE REGELN:
1. NICHTS KÜRZEN, NICHTS ZUSAMMENFASSEN UND NICHTS KOMMENTIEREN:
   - Lies JEDE Überschrift, JEDEN Theorie-Absatz, JEDE Aufzählung, JEDE Situation, JEDE einzelne Aufgabe (Aufgabe 1, 2, 3...) und JEDES Formular/Schaubild komplett wortgetreu ab!
   - Lies SOWOHL gedruckten Text ALS AUCH alle darüber/daneben geschriebenen handschriftlichen Notizen (blaue/rote/lila Tinte) aus und kennzeichne Handschrift klar mit [Handschrift: ...].
   - Ist eine einzelne Zahl/Stelle wirklich unleserlich, markiere sie exakt als [UNLESERLICH] statt zu raten!
2. ZAHLEN, TABELLEN, ZEITSTRAHLEN & RECHNUNGSWESEN:
   - Übernimm JEDE Zahl, JEDES Datum und JEDEN Paragraphen (§ 25 KSVG, § 50a EStG, § 7 MVStättV...) EXAKT ohne Rundung!
   - Gib Tabellen sauber als Markdown-Tabellen wieder; beschreibe Zeitstrahlen, T-Konten, Bilanz/GuV und Pfeile präzise.
3. WEGLASSEN (MÜLL-FILTER): Ignoriere rein dekorative Kopfzeilen wie Schullogos ("Staatliche Berufsschule..."), leere "Datum: ___"-Linien, OneNote-Export-Zeitstempel und rohe Dateinamen. Nutze KEINE HTML-Tags.
4. Wenn die Seite wirklich KOMPLETT leer ist (nur leeres Karopapier ohne Aufgabe/Text), antworte exakt mit: [[EMPTY_PAGE]]
5. Antworte NUR mit dem sauber strukturierten deutschen Originaltext (kein JSON, keine Einleitung).${
        existingText?.trim()
          ? `\n\nBereits maschinell erkannter Teiltext (VOLLSTÄNDIG erhalten und um alle fehlenden Bild-, Tabellen-, Formular- & Handschrift-Teile ergänzen):\n${existingText.trim().slice(0, 3200)}`
          : ''
      }`;

      const parts = [
        { text: prompt },
        { inlineData: { mimeType: image.mimeType || 'image/jpeg', data: image.base64 } },
      ];

      const { data: text, model, usage } = await callGeminiWithMeta({
        parts,
        expectJson: false,
        maxTokens: 6000,
        temperature: 0.05,
      });
      const cleanedText = String(text || '').trim();
      const isEmpty = cleanedText === '[[EMPTY_PAGE]]' || cleanedText.length < 10;
      return res.status(200).json({
        data: { pageNum, text: isEmpty ? '' : cleanedText, isEmpty, _model: model || '', _usage: usage || null },
      });
    }

    // =========================================================================
    // ACTION 0: LỌC TRANG NHÁP & GOM CHỦ ĐỀ
    // =========================================================================
    if (action === 'filter_pdf_pages') {
      const { fileName = 'OneNote.pdf', pages = [], existingSubjects = [], targetSubjectName = '' } = payload || {};
      if (!Array.isArray(pages) || pages.length === 0) {
        return res.status(400).json({ error: 'File PDF không có trang nào để phân tích.' });
      }

      const subjectListText = existingSubjects.length
        ? existingSubjects.map((s) => `- ${s.title_de} (${s.title_vn})`).join('\n')
        : '(Chưa có môn nào)';

      const pagesDigest = pages
        .map((p) => {
          const textBody = (p.textPreview || '').trim();
          const trulyBlank = Boolean(p.isBlank) && !p.ocrFailed && !textBody;
          if (trulyBlank) return `[Trang ${p.pageNum}] (TRANG TRẮNG HOÀN TOÀN):\n(Trang giấy trắng hoàn toàn)`;
          if (!textBody) {
            return `[Trang ${p.pageNum}] (TRANG CÓ NỘI DUNG / HÌNH ẢNH — BẮT BUỘC GIỮ LẠI TRONG "groups"!):\n(Gộp chung vào nhóm bài học liền kề theo đúng thứ tự trang!)`;
          }
          return `[Trang ${p.pageNum}] (${p.charCount || textBody.length} ký tự):\n${textBody.slice(0, 1400)}`;
        })
        .join('\n---\n');

      const prompt = `Du bist ein erfahrener IHK-Fachlehrer für "Veranstaltungskaufmann" (Deutsch + Vietnamesisch).
Ein Azubi hat Seiten aus OneNote als PDF ("${fileName}", ${pages.length} Seiten) exportiert.

DEINE AUFGABE — SORTIERE JEDE SEITE (1 bis ${pages.length}) PRÄZISE:
1. IMMER BEHALTEN (in "groups"): Jede Seite mit Theorie, Gesetzen, Tabellen, Formularen, Praxisfällen, Situationen, Rechenaufgaben, Buchungssätzen, T-Konten, Bilanz/GuV oder Handschrift-Lösungen.
2. NUR AUSSORTIEREN (in "skipped_pages"): AUSSCHLIESSLICH Seiten mit "TRANG TRẮNG HOÀN TOÀN" oder reine Termin-/Pausennotizen ohne Fachstoff.
3. OBERSTE GRUPPIERUNGSREGEL — ZUSAMMENGEHÖRIGE SEITEN NIEMALS AUSEINANDERREISSEN!
   - Gehören mehrere Seiten zu derselben Situation, demselben Gesetzestext oder zur Folge Theorie → Aufgaben → Lösung -> IMMER genau 1 gemeinsames Paket (bis zu 10 Seiten)!

FACHZUORDNUNG:
${
  targetSubjectName
    ? `- FESTES ZIELFACH: Setze "subject_hint" bei JEDEM Paket exakt auf "${targetSubjectName}"!`
    : `- Ordne jedes Paket einem bestehenden Hauptfach zu (VKO, BWT, RW, BuB, IuF, Mt, PuG, D). KEINE Lehrerkürzel wie "_ZeH", "_HsA", "_GeM"!`
}
Bestehende Fächer:
${subjectListText}

VOLLSTÄNDIGE SEITEN-ÜBERSICHT:
${pagesDigest}

ANTWORTE NUR ALS VALIDES JSON:
{
  "summary_vn": "Tóm tắt ngắn gọn bằng tiếng Việt",
  "groups": [
    {
      "id": "g1",
      "title_de": "Thementitel Deutsch",
      "title_vn": "Tên bài học tiếng Việt",
      "subject_hint": "Tên môn học phù hợp",
      "pageNums": [1],
      "reason_vn": "Mô tả cụ thể nội dung của các trang này"
    }
  ],
  "skipped_pages": [
    { "pageNum": 3, "title_hint": "Mô tả ngắn trang bị bỏ", "reason_vn": "Lý do loại bỏ cụ thể" }
  ]
}`;

      const result = await callGemini({ parts: [{ text: prompt }], expectJson: true, fastPack: true, maxTokens: 4000 });
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // PHA 2: TỔNG HỢP 1 MẠCH TOÀN BÀI + TRÍCH DẪN [Trang X] + LIÊN KẾT MÔN HỌC
    // =========================================================================
    if (action === 'import_onenote') {
      const {
        rawText = '',
        images = [],
        existingSubjects = [],
        targetSubjectId = null,
        targetSubjectName = '',
        teachingOnly = false,
        relatedLessonsDigest = '',
      } = payload || {};

      if (!rawText.trim() && (!Array.isArray(images) || images.length === 0)) {
        return res.status(400).json({ error: 'Vui lòng dán ghi chú hoặc tải lên ít nhất 1 ảnh.' });
      }

      const subjectListText = existingSubjects.length
        ? existingSubjects.map((s) => `- ID: "${s.id}" | DE: "${s.title_de}" | VN: "${s.title_vn}"`).join('\n')
        : '(Chưa có môn học nào)';

      const hasBigContext = hasHighContextProvider();
      const safeRelatedBlock = relatedLessonsDigest?.trim()
        ? `\n\nFACH-KONTEXT & ECHTE DATEN AUS VERKNÜPFTEN LEKTIONEN (VERBINDLICH BEI TEIL 1 ↔ TEIL 2 ODER FOLGEAUFGABEN! Nutze die echten Zahlen/Situationen aus dem Block "[Bài liên quan: ...]" statt irgendetwas zu erfinden!):\n${String(
            relatedLessonsDigest
          ).slice(0, hasBigContext ? 3600 : 1400)}\n-> Wenn diese Lektion direkt auf eine frühere Lektion aufbaut (z. B. Teil 1 ↔ Teil 2, gleiche Firma, gleiche Formel, verwandter §), zitiere die übernommenen Zahlen sauber und füge am Ende der passenden Sektion ein: "**🔗 Verknüpfung:** ..." (DE) bzw. "**🔗 Liên kết bài liên quan:** ..." (VN).`
        : '';

      const safeSourceText = rawText.trim().slice(0, hasBigContext ? 36000 : 12000);

      const prompt = `Du bist ein herausragender, geduldiger und extrem gründlicher **Privatlehrer (IHK-Fachlehrer)** für "Veranstaltungskaufmann / Veranstaltungskauffrau" in Deutschland, der perfekt Deutsch und Vietnamesisch spricht.

OBERSTES GESETZ — 100% VOLLSTÄNDIGKEIT, GANZHEITLICHE SYNTHESE & QUELLENBELEG:
Der Schüler hat das hochgeladene PDF/OneNote-Dokument **NOCH NICHT SELBST GELESEN**!
Lies ALLE Seiten von Seite 1 bis zur letzten Seite **ALS EIN ZUSAMMENHÄNGENDES GANZES** (verknüpfe Zahlen/Tabellen aus Seite 1 mit den Aufgaben auf Seite 3–5 — NIEMALS Seite für Seite isoliert raten!).

SCHRITT 0 — PFLICHT-CHECKLISTE IM JSON ("source_outline_checklist"):
Liste als ALLERERSTES Feld im JSON ("source_outline_checklist") JEDE einzelne Überschrift, JEDEN nummerierten Punkt (1, 2, 3... N), JEDE Tabelle, JEDE Situation und JEDE Aufgabe aus dem Originalmaterial (mit Seitenzahl, z. B. "1) Zielgruppe [Seite 1]") auf.
Danach MUSST du JEDEN einzelnen Punkt aus deiner "source_outline_checklist" vollständig in "sections" abarbeiten!

STRUKTUR DER ABSCHNITTE ("sections") — 3 bis 9 saubere Abschnitte:
- **FALL A — REINES THEORIE- / ÜBERSICHTSDOKUMENT:**
  * Erstelle **4 bis 9 sauber gegliederte Abschnitte** (gib JEDEM Originalpunkt eine eigene \`###\`-Zwischenüberschrift!).
  * **In "content_de":** 100% ALLER Fachbegriffe, Definitionen, Stichpunkte, Paragraphen (§), Fristen und Zahlen + Quellenangaben \`[Seite X]\`!
  * **In "content_vn":** 1) 100% natürliche, fachlich exakte vietnamesische Übersetzung mit \`[Trang X]\`; 2) **Lời giáo viên (Hiểu bản chất & Mẹo thi IHK):** 2–3 câu sắc sảo giải thích bản chất & bẫy IHK.
- **FALL B — DOKUMENT MIT PRAXIS-SITUATION / FALLBEISPIEL / ARBEITSAUFTRÄGEN / RECHENAUFGABEN:**
  * Zuerst Theorie- & Gesetzestext-Abschnitte (alle Lücken ausfüllen, NICHT die Situation doppelt kopieren!).
  * Dann **GENAU EIN Abschnitt "Original-Situation & Aufgabenstellung / Nguyên văn Tình huống & Đề bài"** (alle echten Zahlen, Tabellen & jede Aufgabenfrage einmal komplett mit \`[Seite X]\` / \`[Trang X]\`).
  * Danach **1–3 Lösungs-Abschnitte "Schritt-für-Schritt-Lösung zu jeder Aufgabe"**:
    - Löse JEDE EINZELNE Aufgabe mit den ECHTEN Zahlen aus der Situation (verknüpfe dabei Daten von allen Seiten!).
    - Rechtsaufgaben im IHK-Gutachtenstil (Obersatz → Rechtsgrundlage → Subsumtion → Ergebnis).
    - Rechenaufgaben: Yêu cầu → Công thức (LaTeX \`$$...$$\`) → Thay số & Kết quả chuẩn Đức → Giải thích → **Bấm máy Casio fx-580VN X** trong inline-backtick.
    - **RECHENPRÜFUNG (PFLICHT):** Rechne JEDE Formel zweimal nach; Ergebnisse in DE und VN müssen auf den Cent identisch sein!

${IHK_GERMAN_LAW_ACCURACY_RULES}

RECHNUNGSWESEN, TABELLEN & DIAGRAMME ("diagram_json") — **STRENGES ENGLISCH-VERBOT!**:
- Buchungssätze als Markdown-Tabelle (\`| Nr. | Soll-Konto | Betrag (€) | an | Haben-Konto | Betrag (€) | Begründung |\`).
- ALLE Beschriftungen in "diagram_json" 100% auf DEUTSCH (NIEMALS Englisch!).
- Erlaubte Typen: \`t_konto\`, \`multi_t_konto\`, \`break_even\`, \`supply_demand\`, \`flow\`, \`bar\` (oder \`null\`).

STRENGE FACHZUORDNUNG:
${
  targetSubjectId
    ? `- FESTES ZIELFACH: Setze "existing_subject_id" ZWINGEND auf "${targetSubjectId}" (${targetSubjectName || 'ausgewähltes Fach'})!`
    : `- Wähle ZWINGEND eines der bestehenden Hauptfächer (VKO, BWT, RW, BuB, IuF, Mt, PuG, D). KEINE Lehrerkürzel!`
}
Bestehende Fächer:
${subjectListText}${safeRelatedBlock}

LEKTIONSAUFBAU & YOUTUBE:
- Erstelle **genau 1 vollständige, lückenlose Lektion** mit **3 bis 9 Abschnitten**, sodass **100% der "source_outline_checklist"** abgedeckt sind!
- Gib pro Abschnitt 1–2 präzise deutsche YouTube-Suchbegriffe in "video_keywords" an.
${
  teachingOnly
    ? `- Lasse "vocabularies", "flashcards" und "quiz_questions" als leere Arrays [] — diese werden in Phase 3 separat erzeugt!`
    : `- Extrahiere zusätzlich 8–12 "vocabularies", 6–8 "flashcards" und 6–8 "quiz_questions".`
}

ANTWORTE AUSSCHLIESSLICH MIT VALIDEM JSON:
{
  "source_outline_checklist": [
    "1) Erster Punkt / Überschrift [Seite 1]",
    "2) Zweiter Punkt / Aufgabe [Seite 2]"
  ],
  "existing_subject_id": "UUID oder null",
  "subject": {
    "title_de": "Fachname Deutsch",
    "title_vn": "Tên môn tiếng Việt",
    "description_de": "Kurzbeschreibung Deutsch",
    "description_vn": "Mô tả ngắn tiếng Việt"
  },
  "lessons": [
    {
      "title_de": "Aussagekräftiger Lektionstitel Deutsch",
      "title_vn": "Tiêu đề bài học rõ ràng tiếng Việt",
      "level": "foundation",
      "overview_de": "Klarer Überblick über alle abgedeckten Themenpunkte (2-3 Sätze DE)",
      "overview_vn": "Tổng quan đầy đủ các mục kiến thức có trong bài (2-3 câu VN)",
      "sections": [
        {
          "heading_de": "1. Konkreter Themenblock DE",
          "heading_vn": "1. Tiêu đề tiếng Việt tương ứng",
          "content_de": "100% vollständiger deutscher Fachinhalt mit [Seite X] Belegen (KEIN Englisch!)",
          "content_vn": "Bản dịch đầy đủ 100% từng ý sang tiếng Việt kèm [Trang X] + Lời giáo viên",
          "diagram_json": null,
          "video_keywords": [
            {"label": "Video giải thích ngắn", "query": "deutsche YouTube Suchanfrage"}
          ]
        }
      ],
      "vocabularies": [],
      "flashcards": [],
      "quiz_questions": []
    }
  ]
}

${
  safeSourceText
    ? `VOLLSTÄNDIGES ORIGINALMATERIAL AUS DEM DOKUMENT (ALLE SEITEN ZUSAMMENHÄNGEND VERARBEITEN — JEDEN PUNKT MIT [Seite X]/[Trang X] BELEGEN!):\n${safeSourceText}`
    : 'Lies alle angehängten Fotos vollständig aus und verarbeite JEDEN Punkt lückenlos zweisprachig (DE + VN) ohne Englisch.'
}`;

      const parts = [{ text: prompt }];
      if (Array.isArray(images)) {
        for (const img of images.slice(0, 5)) {
          if (img?.base64) parts.push({ inlineData: { mimeType: img.mimeType || 'image/jpeg', data: img.base64 } });
        }
      }

      const isCalcLesson = isMathOrAccountingContent(rawText, targetSubjectName);
      const result = await callGemini({
        parts,
        expectJson: true,
        // Luôn dùng tầng Strong tốc độ cao (gemini-3.8-flash / gpt-4.1-mini) cho soạn bài JSON dài để tránh 504 timeout Vercel!
        preferReasoning: false,
        strictStrong: true,
        maxTokens: 8500,
        temperature: isCalcLesson ? 0.05 : 0.15,
      });

      if (targetSubjectId && result && typeof result === 'object') {
        result.existing_subject_id = targetSubjectId;
      } else if (result?.subject?.title_de) {
        result.subject.title_de = String(result.subject.title_de)
          .replace(/[_-][A-ZÄÖÜ][a-zäöüß]{1,2}[A-ZÄÖÜ]\b/g, '')
          .replace(/\s+/g, ' ')
          .trim();
      }
      if (Array.isArray(result?.lessons)) {
        result.lessons = result.lessons.map((l) => sanitizeLessonObject(l));
      }
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // ACTION 1C: KIỂM ĐẾM ĐỐI CHIẾU TỰ ĐỘNG
    // =========================================================================
    if (action === 'audit_lesson_completeness') {
      const { lessonTitle = '', sourceText = '', currentSectionsText = '' } = payload || {};
      if (!currentSectionsText.trim()) {
        return res.status(200).json({
          data: {
            is_complete: true,
            coverage_percent: 100,
            missing_items: [],
            has_english_leak: false,
            has_factual_or_translation_errors: false,
            has_junk_or_duplication: false,
            needs_full_rewrite: false,
            critical_errors: [],
            summary_vn: 'Chưa có nội dung để đối chiếu.',
          },
        });
      }

      const hasBigContext = hasHighContextProvider();
      // Tiết kiệm token đầu vào/đầu ra: giới hạn gọn đủ đọc toàn bộ ý chính (~9.000-10.500 ký tự)
      const srcCap = hasBigContext ? 9500 : 4000;
      const curCap = hasBigContext ? 10500 : 4500;
      const hasSource = Boolean(sourceText && sourceText.trim().length >= 30);

      const prompt = `Du bist ein extrem strenger **IHK-Fachprüfer & Deutsch-Vietnamesisch-Fachlektor** für "Veranstaltungskaufmann".
Prüfe die ERSTELLTE LEKTION ("${lessonTitle}") gnadenlos auf **ALLE 6 QUALITÄTSKRITERIEN**:

1. **VOLLSTÄNDIGKEIT vs. ORIGINALMATERIAL**${hasSource ? '' : ' (Kein Originalmaterial angehängt — prüfe Punkte 2–6 streng!)'}:
   - Fehlt irgendein nummerierter Punkt, eine Tabelle, eine Aufgabe, eine Zusatzfrage oder eine nicht ausgefüllte Lücke ("(_____)", "Antwort:", "MERKE:")?
2. **FACH-, RECHTS-, STEUER- & RECHENKORREKTHEIT (KRITISCH!):**
   - Prüfe JEDE Zahl, JEDEN Paragraphen (§) und JEDE Formel!
   - Kritischer Fehler ("has_factual_or_translation_errors": true, "needs_full_rewrite": true) bei erfundenen Zahlen/Freigrenzen, falschen Paragraphen, Verwechslung Freigrenze vs. Freibetrag, Vertauschung Leistungserbringer vs. Leistungsempfänger, falschen Aussagen zu Reisekosten-Belegen, Rechenfehlern oder fehlerhaften Casio-Tastenfolgen.
3. **ÜBERSETZUNGSQUALITÄT (DE -> VN) & SPRACHTRENNUNG:**
   - Werbungskosten ≠ "chi phí quảng cáo", artistische ≠ "hài kịch", in Anspruch genommen ≠ "yêu cầu bồi thường".
   - Kein VN-Block im \`[DE]\`-Teil und keine deutschen Absätze im \`[VN]\`-Teil.
4. **SAUBERKEIT & KEINE DOPPELUNGEN:** Keine HTML-Tags (\`<u>\`, \`<br>\`), keine \`\`\`, kein OneNote-Kopf-Müll, keine doppelte "Ergänzung:".
5. **ENGLISCH-VERBOT:** Keine englischen Begriffe in Überschriften oder im \`[Diagramm JSON]\`.
6. **ANTI-TEXTWAND & ANTI-STUMMEL:** Keine seitenweisen irrelevanten Gesetzestexte und keine verdächtig kurzen 1–2-Abschnitt-Stummel.

ENTSCHEIDUNGSREGEL:
- "is_complete": true NUR wenn ALLE 6 Punkte bestanden sind!
- "needs_full_rewrite": true bei Fach-/Übersetzungsfehler, Müll/Doppelung, Englisch-Leck, Textwand, Stummel ODER >= 2 fehlenden Punkten.

${hasSource ? `ORIGINALMATERIAL:\n${sourceText.slice(0, srcCap)}\n\n` : ''}ERSTELLTE LEKTION (DE + VN):
${currentSectionsText.slice(0, curCap)}

ANTWORTE NUR ALS VALIDES JSON:
{
  "is_complete": true,
  "coverage_percent": 98,
  "has_english_leak": false,
  "has_factual_or_translation_errors": false,
  "has_junk_or_duplication": false,
  "has_verbose_law_bloat": false,
  "is_too_short_or_stubby": false,
  "needs_full_rewrite": false,
  "critical_errors": ["Mô tả ngắn gọn từng lỗi nếu có"],
  "missing_items": [{"heading_de": "Tên mục thiếu", "missing_details_vn": "Mô tả ý thiếu"}],
  "summary_vn": "Đánh giá ngắn gọn 1 câu bằng tiếng Việt"
}`;

      const result = await callGemini({
        parts: [{ text: prompt }],
        expectJson: true,
        preferReasoning: false,
        strictStrong: true,
        fastPack: false,
        maxTokens: 1800,
        temperature: 0.05,
      });
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // ACTION 1D: VÁ BÙ PHẪU THUẬT CÁC Ý THIẾU
    // =========================================================================
    if (action === 'fill_missing_sections') {
      const { lessonTitle = '', sourceText = '', existingHeadings = [], missingItems = [] } = payload || {};
      if (!sourceText.trim() || !Array.isArray(missingItems) || missingItems.length === 0) {
        return res.status(200).json({ data: { sections: [] } });
      }

      const hasBigContext = hasHighContextProvider();
      const missingListStr = missingItems
        .map((m, i) => `${i + 1}. ${m.heading_de || ''}: ${m.missing_details_vn || ''}`)
        .join('\n');

      const prompt = `Du bist ein gründlicher IHK-Privatlehrer für "Veranstaltungskaufmann" (Deutsch + Vietnamesisch).
Bei der Aufbereitung der Lektion "${lessonTitle}" wurden folgende Inhalte aus dem Originalmaterial ÜBERSEHEN oder gekürzt:

FEHLENDE INHALTE (100% VOLLSTÄNDIG NACHLIEFERN — MIT [Seite X] / [Trang X] BELEGEN):
${missingListStr}

BEREITS VORHANDENE ABSCHNITTE (NICHT doppelt wiederholen!):
${JSON.stringify(existingHeadings)}

STRENGE REGELN:
- Erstelle 1 bis 3 schlanke, präzise Ergänzungs-Abschnitte ("sections") AUSSCHLIESSLICH für die fehlenden Punkte.
- content_de = 100% NUR Deutsch + \`[Seite X]\`; content_vn = 100% Vietnamesisch + \`[Trang X]\` + *Lời giáo viên*.

${IHK_GERMAN_LAW_ACCURACY_RULES}

VOLLSTÄNDIGES ORIGINALMATERIAL:
${sourceText.slice(0, hasBigContext ? 24000 : 7500)}

ANTWORTE NUR ALS VALIDES JSON:
{
  "sections": [
    {
      "heading_de": "Konkreter deutscher Titel der nachgelieferten Punkte",
      "heading_vn": "Tiêu đề tiếng Việt tương ứng",
      "content_de": "100% vollständiger deutscher Inhalt mit [Seite X] (KEIN Englisch!)",
      "content_vn": "Bản dịch tiếng Việt đầy đủ 100% kèm [Trang X] + Lời giáo viên",
      "diagram_json": null,
      "video_keywords": [{"label": "Video giải thích ngắn", "query": "deutsche YouTube Suchanfrage"}]
    }
  ]
}`;

      const isCalcFill = isMathOrAccountingContent(sourceText, lessonTitle);
      const result = await callGemini({
        parts: [{ text: prompt }],
        expectJson: true,
        preferReasoning: false,
        strictStrong: true,
        maxTokens: 6000,
        temperature: isCalcFill ? 0.05 : 0.15,
      });
      if (result && Array.isArray(result.sections)) sanitizeLessonObject(result);
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // PHA 3: TẠO TRỌN BỘ LUYỆN TẬP (TỪ VỰNG + FLASHCARDS + TEST)
    // =========================================================================
    if (action === 'generate_study_pack') {
      const { lessonTitle = '', sectionsText = '' } = payload || {};
      if (!sectionsText.trim()) {
        return res.status(400).json({ error: 'Thiếu nội dung bài học để tạo bộ từ vựng, Flashcards & Test.' });
      }

      const hasBigContext = hasHighContextProvider();
      const prompt = `Du bist ein erfahrener IHK-Prüfer und Fachlehrer für "Veranstaltungskaufmann" (Deutsch + Vietnamesisch).
Erstelle auf Basis der folgenden vollständig ausgearbeiteten Lektion ein UMFANGREICHES ÜBUNGSPACKET (Vokabeln + Flashcards + Testfragen)!

LEKTION: "${lessonTitle}"

LEKTIONSINHALT:
${sectionsText.slice(0, hasBigContext ? 14000 : 6500)}

STRENGE MINDESTMENGEN:
1. **"vocabularies"**: GENAU **8 bis 12** zentrale deutsche Fachbegriffe, Verben, Gesetzesbegriffe oder Abkürzungen (Nomen mit Artikel & Plural, präzise VN-Bedeutung, Event-Beispiel DE+VN, Grammatikhinweis).
2. **"flashcards"**: GENAU **6 bis 8** prüfungsrelevante zweisprachige Flashcards.
3. **"quiz_questions"**: GENAU **6 bis 8** Prüfungsfragen (4–5 Multiple-Choice "mc" mit 4 Optionen + 2–3 Praxisfall-/Rechenaufgaben "essay", inkl. Casio fx-580VN X Tastenfolge & LaTeX bei Rechenaufgaben).

ANTWORTE AUSSCHLIESSLICH MIT VALIDEM JSON:
{
  "vocabularies": [
    {
      "word_de": "Bemessungsgrundlage",
      "article": "die",
      "plural": "die Bemessungsgrundlagen",
      "word_type": "Nomen",
      "meaning_vn": "Cơ sở tính phí / căn cứ tính thuế",
      "example_de": "Die Bemessungsgrundlage der KSK umfasst alle Entgelte an selbstständige Künstler.",
      "example_vn": "Cơ sở tính phí KSK bao gồm mọi khoản thù lao trả cho nghệ sĩ tự do.",
      "grammar_note_vn": "Danh từ ghép giống cái (die Grundlage), hay viết tắt là BMG."
    }
  ],
  "flashcards": [
    {
      "category": "Fachbegriff",
      "front_de": "Begriff / Frage / Formel DE",
      "hint_vn": "Dịch đầy đủ câu hỏi / thuật ngữ mặt trước sang tiếng Việt",
      "back_de": "Präzise IHK-Antwort DE",
      "back_vn": "Giải thích & công thức VN",
      "example_de": "Praxisbeispiel DE",
      "example_vn": "Ví dụ VN"
    }
  ],
  "quiz_questions": [
    {
      "q_type": "mc",
      "question_de": "IHK-Frage DE",
      "question_vn": "Câu hỏi VN",
      "options": [{"de":"A","vn":"A"},{"de":"B","vn":"B"},{"de":"C","vn":"C"},{"de":"D","vn":"D"}],
      "correct_index": 0,
      "explanation_de": "Begründung DE",
      "explanation_vn": "Giải thích chi tiết (+ phím Casio fx-580VN X nếu có tính toán) VN"
    },
    {
      "q_type": "essay",
      "question_de": "Situations-/Rechenaufgabe DE",
      "question_vn": "Tình huống / Bài toán VN",
      "model_answer_de": "IHK-Musterlösung mit Rechenweg DE",
      "model_answer_vn": "Bài mẫu chi tiết + cách bấm Casio fx-580VN X VN",
      "explanation_de": "Bewertungshinweis DE",
      "explanation_vn": "Mẹo ăn điểm & tránh bẫy IHK VN"
    }
  ]
}`;

      const result = await callGemini({ parts: [{ text: prompt }], expectJson: true, fastPack: true, maxTokens: 6200 });
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // ACTION 2: NẠP ĐỀ THI CŨ (ALTKLAUSUREN)
    // =========================================================================
    // =========================================================================
    // ACTION 2B: TỰ ĐỘNG PHÂN TÍCH BÌA ĐỀ, ĐIỀU LUẬT, HỒ SƠ CÔNG TY & BẢNG ĐÁP ÁN IHK
    // =========================================================================
    if (action === 'analyze_exam_pdf') {
      const {
        fileName = '',
        coverText = '',
        profileText = '',
        solutionText = '',
        pageSummaries = [],
      } = payload || {};

      const summariesBlock = (Array.isArray(pageSummaries) ? pageSummaries : [])
        .map((p) => `Seite ${p.pageNum} (${p.charCount || 0} Zeichen${p.hasImage ? ', hat Bild/Grafik' : ''}): ${String(p.preview || '').slice(0, 320)}`)
        .join('\n');

      const prompt = `Du bist ein IHK-Prüfungsexperte für den Ausbildungsberuf "Veranstaltungskaufmann / Veranstaltungskauffrau" (AkA Nürnberg).
Analysiere das Deckblatt, die Unternehmensdaten, die Seitenübersicht und ggf. die offiziellen Lösungsseiten dieser echten Prüfungs-PDF.

DATEINAME: "${fileName}"

DECKBLATT (SEITE 1):
${String(coverText || '').slice(0, 5000)}

UNTERNEHMENSPROFIL / SEITE 2:
${String(profileText || '').slice(0, 4500)}

SEITENÜBERSICHT ALLER SEITEN:
${summariesBlock.slice(0, 8000)}

${solutionText?.trim() ? `ERKANNTES LÖSUNGSBLATT / LÖSUNGEN:\n${String(solutionText).slice(0, 14000)}` : 'KEIN SEPARATES LÖSUNGSBLATT IM TEXT ERKANNT.'}

AUFGABE:
1. Klassifiziere die Prüfung exakt:
   - category: "Zwischenprüfung" | "Abschlussprüfung Teil 1" | "Abschlussprüfung Teil 2" | "Klassenarbeit"
   - year (Zahl z. B. 2011), season ("Frühjahr" | "Herbst" | "Sommer" | "Winter" | "")
   - exam_code (z. B. "6522" falls vorhanden)
   - duration_minutes: EXAKT die offizielle Prüfungszeit vom Deckblatt (z. B. 120 bei "120 Minuten Prüfungszeit", 90 bei "90 Minuten"). Falls nicht angegeben: 120 für Zwischenprüfung, 90 sonst.
   - total_tasks: EXAKT die offizielle Aufgabenanzahl (z. B. 47).
   - total_points: Gesamtpunktzahl (meist 100).
   - points_per_task: exakte Punkte pro Aufgabe (z. B. 2.12765 bei 47 Aufgaben = 100 Punkte, oder null wenn je Aufgabe unterschiedlich).
   - teilbewertung_tasks: Array aller Aufgabennummern mit Teilbewertung laut Lösungsblatt (z. B. [4, 6, 12, 19, 20, 22, 26, 38, 39, 41, 43, 45]).
2. Extrahiere:
   - rules_de: Alle wichtigen Bearbeitungshinweise vom Deckblatt kompakt & vollständig (Originalregeln: Zeit, Lösungsbogen, Teilbewertung, Kontierung Soll/Haben, Taschenrechner).
   - rules_vn: Bản tóm tắt rõ ràng điều luật phòng thi bằng tiếng Việt.
   - company_profile_de: Das komplette gemeinsame Unternehmensprofil (z. B. Universal-Event GmbH mit Sitz, HRB, Gegenstand, Mitarbeiter, Abteilungen, Bank) exakt als saubere Markdown-Tabelle/Liste. Leer lassen falls keines vorhanden.
   - company_profile_vn: Bản dịch tiếng Việt hồ sơ công ty chung (để học viên tra nhanh trong lúc làm bài).
3. Trenne sauber die Seitenzahlen:
   - question_page_nums: Alle Seiten, auf denen echte Prüfungsaufgaben stehen (Deckblatt ohne Aufgaben & leere Seiten & reine Lösungsseiten weglassen! Wenn Seite 2 sowohl Unternehmensprofil als auch Aufgabe 1..4 enthält, Seite 2 UNBEDINGT in question_page_nums aufnehmen!).
   - solution_page_nums: Alle Seiten mit den offiziellen Lösungen ("Lösungen", "Lösungsschlüssel", "Musterlösung").
4. PARSE JEDE EINZELNE OFFIZIELLE LÖSUNG vom Lösungsblatt in solutions_map (100% wortgetreu!):
   - Beispiel: "1": { "raw": "2", "funktion": "01", "teilbewertung": false }
   - Beispiel Multi-Select: "4": { "raw": "[2,5]", "funktion": "01", "teilbewertung": true }
   - Beispiel Reihenfolge/Zuordnung: "6": { "raw": "4,1,3,5,2", "funktion": "02", "teilbewertung": true }
   - Beispiel Rechenaufgabe: "27": { "raw": "22,43", "funktion": "10", "teilbewertung": false }
   - Beispiel Kontierung Soll/Haben: "30": { "raw": "5/4", "funktion": "10", "teilbewertung": false }

ANTWORTE NUR ALS VALIDES JSON:
{
  "title_de": "Zwischenprüfung Frühjahr 2011 · Veranstaltungskaufmann (6522)",
  "title_vn": "Đề thi giữa kỳ IHK mùa Xuân 2011 — Tổ chức sự kiện",
  "category": "Zwischenprüfung",
  "year": 2011,
  "season": "Frühjahr",
  "year_label": "ZP · Frühjahr 2011",
  "exam_code": "6522",
  "duration_minutes": 120,
  "total_tasks": 47,
  "total_points": 100,
  "points_per_task": 2.12765,
  "teilbewertung_tasks": [4, 6, 12],
  "rules_de": "120 Minuten Prüfungszeit · 47 Aufgaben...",
  "rules_vn": "Thời gian 120 phút · 47 câu...",
  "company_profile_de": "",
  "company_profile_vn": "",
  "question_page_nums": [2, 3, 4],
  "solution_page_nums": [13],
  "solutions_map": {
    "1": { "raw": "2", "funktion": "01", "teilbewertung": false }
  }
}`;

      const result = await callGemini({
        parts: [{ text: prompt }],
        expectJson: true,
        preferReasoning: false,
        strictStrong: true,
        maxTokens: 5200,
        temperature: 0.05,
      });
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // ACTION 2C: SỐ HÓA 100% TRUNG THỰC ĐỀ THI IHK (ĐỦ 7 DẠNG CÂU HỎI TƯƠNG TÁC)
    // =========================================================================
    if (action === 'import_exam_batch') {
      const {
        rawText = '',
        solutionText = '',
        solutionSlice = '',
        companyProfile = '',
        carryOverSituation = '',
        images = [],
        examTitle = '',
        startNumber = 1,
        pointsPerTask = null,
      } = payload || {};
      if (!rawText.trim() && (!Array.isArray(images) || images.length === 0)) {
        return res.status(400).json({ error: 'Vui lòng dán nội dung đề thi hoặc tải ảnh trang đề thi.' });
      }

      const safeSolBlock = [
        solutionSlice?.trim()
          ? `\n\nOFFIZIELLE IHK-LÖSUNGEN FÜR DIESE AUFGABEN (100% VERBINDLICH — NIEMALS ABWEICHEN!):\n${solutionSlice.trim().slice(0, 6000)}`
          : '',
        solutionText?.trim()
          ? `\n\nZUSÄTZLICHE LÖSUNGSHINWEISE / MUSTERLÖSUNG (VERBINDLICH):\n${solutionText.trim().slice(0, 10000)}`
          : '',
      ]
        .filter(Boolean)
        .join('');

      const safeCompanyBlock = companyProfile?.trim()
        ? `\n\nGEMEINSAMES UNTERNEHMENSPROFIL DIESER PRÜFUNG (Kontext):\n${companyProfile.trim().slice(0, 1400)}`
        : '';

      const safeCarryBlock = carryOverSituation?.trim()
        ? `\n\nFORTLAUFENDE SITUATION VON DER VORHERIGEN SEITE (gilt falls eine Aufgabe darauf Bezug nimmt):\n${carryOverSituation.trim().slice(0, 1200)}`
        : '';

      const defaultPtsHint =
        Number(pointsPerTask) > 0
          ? `Jede Aufgabe hat offiziell exakt ${Number(pointsPerTask)} Punkte (speichere exact_points: ${Number(pointsPerTask)}).`
          : 'Übernimm die Originalpunkte der Aufgabe (oder schätze realistisch 2–15 Punkte).';

      const prompt = `Du digitalisierst echte IHK-Prüfungsaufgaben ("Veranstaltungskaufmann / Veranstaltungskauffrau") zu 100% ORIGINALGETREU (Deutsch + Vietnamesisch).
Prüfung: "${examTitle}"
Erwartete Startnummer: ${startNumber}
${defaultPtsHint}

STRENGE REGELN FÜR 100% ORIGINALGETREUE EXTRAKTION:
1. NICHTS ERFINDEN, NICHTS VERKÜRZEN, KEINE AUFGABE AUSLASSEN!
   - Übernimm den deutschen Originaltext, alle Tabellen (sauber als Markdown-Tabelle), Zahlen, Belege und abgedruckte Gesetzesauszüge (§ 1 BetrVG, § 13 ArbSchG usw.) zu 100% exakt.
   - IGNORIERE nur echte Nicht-Prüfungstexte wie die Umfrage "PRÜFUNGSZEIT - NICHT BESTANDTEIL DER PRÜFUNG!" oder leere Rechenkästchen.
   - Wenn eine gemeinsame "Situation zur X. bis Y. Aufgabe" über mehreren Aufgaben steht, kopiere sie in "situation_de" UND "situation_vn" bei JEDER betroffenen Aufgabe X..Y!
   - Notiere bei jeder Aufgabe exakt "source_page_num" (die Seitenzahl aus "=== Seite X ===").
   - Setze "needs_source_image": true NUR dann, wenn die Aufgabe ein abgedrucktes visuelles Element braucht, das als Text nicht vollständig darstellbar ist (z. B. Gefahrensymbole/Piktogramme, Original-Kontoauszug/Beleg, Organigramm-Zeichnung, Schaubild).
2. EXAKTE ZUORDNUNG DER 7 INTERAKTIVEN AUFGABENTYPEN (interactive_type):
   - "single_choice": Genau 1 richtige Antwort aus N Optionen (z. B. 1..5).
     -> options: [{"de":"...","vn":"..."}, ...], correct_index: 0-basiert (Achtung: Lösung "2" => correct_index: 1!).
   - "multi_select": Genau K richtige Antworten auswählen (z. B. "welche 2 Inhalte", "Welche 3 Faktoren", Lösung "[2,5]" oder "[2,4,7]").
     -> options: [{"de":"...","vn":"..."}, ...], required_count: K, correct_indices: 0-basiertes Array (Achtung: Lösung "[2,5]" => correct_indices: [1, 4]!), grading_mode: "teilbewertung".
   - "ordering": Reihenfolgeaufgabe ("Bringen Sie ... in die richtige Reihenfolge, indem Sie die Ziffern 1 bis N in die Kästchen eintragen", Lösung z. B. "4,1,3,5,2").
     -> ordering_items: [{"de":"...","vn":"..."}, ...] EXAKT in der von oben nach unten abgedruckten Reihenfolge auf dem Aufgabenblatt!
     -> correct_order: [4, 1, 3, 5, 2] (= die offiziellen Lösungsziffern von oben nach unten, also 1. Item bekommt Rang 4, 2. Item bekommt Rang 1 usw. — EXAKT wie auf dem IHK-Lösungsbogen!).
     -> grading_mode: "teilbewertung".
   - "matching": Zuordnungsaufgabe ("Ordnen Sie zu, indem Sie die Kennziffern ... in die Kästchen neben ... eintragen", Lösung z. B. "1,4,3,5,2" oder "6,1,5").
     -> matching_sources: [{"num":1,"de":"...","vn":"..."}, ...] (die nummerierten Vorgaben 1..M; bei visuellen Symbolen z. B. "Symbol 1 (siehe Originalbild)").
     -> matching_targets: [{"de":"...","vn":"..."}, ...] (die Zielbegriffe von oben nach unten).
     -> correct_matches: [1, 4, 3, 5, 2] (für jedes Target von oben nach unten die richtige Kennziffer aus matching_sources!).
     -> grading_mode: "teilbewertung".
   - "numeric": Offene Rechenaufgabe / Zahlenantwort ("Ermitteln Sie...", "Wie viel €...", Lösung z. B. "22,43", "833,33", "210.000,00", "28.571,43", "2.290,00").
     -> numeric_answer: exakte offizielle Zahl als String (z. B. "22,43"), numeric_unit: "%" oder "€" oder "Stück" oder "", numeric_tolerance: 0.05.
     -> model_answer_de: Kompletter Rechenweg. model_answer_vn: Giải từng bước cực dễ hiểu + phím bấm máy tính **Casio fx-580VN X**!
   - "kontierung": Kontierungsaufgabe mit Soll und Haben ("Kontieren Sie ... getrennt nach Soll und Haben", Lösung z. B. "5/4" oder "1,3/4").
     -> kontierung_accounts: [{"num":1,"de":"Technische Anlagen und Maschinen (0400)","vn":"..."}, ...].
     -> correct_soll: [5] (Kennziffern auf Soll-Seite), correct_haben: [4] (Kennziffern auf Haben-Seite).
   - "essay": Klassische offene Textaufgabe ohne feste Zahl/Auswahl (z. B. Abschlussprüfung Teil 1/2).
3. AUTOMATISCHE THEMEN-KLASSIFIZIERUNG (topic):
   Wähle genau 1 passenden Bereich:
   "BWL & Organisation" | "Beschaffung & Logistik" | "Marketing & Marktforschung" | "IT & Kommunikation" | "Veranstaltungstechnik & VKO" | "Sicherheit & Arbeitsschutz" | "Rechnungswesen & Steuern" | "Wirtschaft & Recht (HGB/BGB)" | "Ausbildung, Arbeit & Soziales"
4. VERBINDLICHE LÖSUNGS-TREUE & KLARE ERKLÄRUNG:
   - Übernimm bei jeder Aufgabe exakt die offizielle Lösung aus OFFIZIELLE IHK-LÖSUNGEN (falls vorhanden).
   - Gib in explanation_de & explanation_vn eine präzise, prüfungsorientierte Erklärung, WARUM diese Lösung richtig ist (bei Rechenaufgaben vollständiger Rechenweg + Casio fx-580VN X!).

ANTWORTE NUR ALS VALIDES JSON:
{
  "last_active_situation_de": "Falls eine Situation am Ende der Seite noch für die nächste Seite gilt, sonst leer",
  "questions": [
    {
      "task_number": 1,
      "section_label": "Aufgabe 1",
      "interactive_type": "single_choice",
      "topic": "BWL & Organisation",
      "grading_mode": "globalbewertung",
      "exact_points": 2.13,
      "source_page_num": 2,
      "needs_source_image": false,
      "situation_de": "",
      "situation_vn": "",
      "question_de": "Exakte Originalaufgabe...",
      "question_vn": "Bản dịch tiếng Việt sát nghĩa...",
      "options": [{"de": "...", "vn": "..."}],
      "correct_index": 1,
      "required_count": null,
      "correct_indices": [],
      "ordering_items": [],
      "correct_order": [],
      "matching_sources": [],
      "matching_targets": [],
      "correct_matches": [],
      "numeric_answer": "",
      "numeric_unit": "",
      "numeric_tolerance": 0.05,
      "kontierung_accounts": [],
      "correct_soll": [],
      "correct_haben": [],
      "model_answer_de": "",
      "model_answer_vn": "",
      "explanation_de": "Kurze klare Begründung DE",
      "explanation_vn": "Giải thích dễ hiểu bằng tiếng Việt (+ bấm Casio fx-580VN X nếu có tính toán)"
    }
  ]
}

${rawText.trim() ? `KLAUSUR-SEITEN:\n${rawText.trim().slice(0, 22000)}` : 'Lies alle Aufgaben vollständig aus den angehängten Prüfungsseiten aus.'}${safeCompanyBlock}${safeCarryBlock}${safeSolBlock}`;

      const parts = [{ text: prompt }];
      if (Array.isArray(images)) {
        for (const img of images.slice(0, 3)) {
          if (img?.base64) parts.push({ inlineData: { mimeType: img.mimeType || 'image/jpeg', data: img.base64 } });
        }
      }

      const result = await callGemini({
        parts,
        expectJson: true,
        preferReasoning: false,
        strictStrong: true,
        maxTokens: 11000,
        temperature: 0.05,
      });
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // ACTION 3: GIẢI THÍCH DỄ HIỂU, VÍ DỤ THỰC TẾ & MẸO BẤM MÁY CASIO
    // =========================================================================
    if (action === 'explain_section') {
      const { lessonTitle, headingDe, contentDe } = payload || {};
      const prompt = `Du erklärst einem Auszubildenden (Veranstaltungskaufmann, Deutsch B2, Muttersprache Vietnamesisch) einen Berufsschul-Abschnitt extrem verständlich und praxisnah.
Wenn der Abschnitt Rechnungswesen, Kalkulation, Prozentrechnung oder Mathematik enthält: erkläre die Rechenlogik Schritt für Schritt UND gib die genaue **Casio fx-580VN X** Tastenfolge an!

Lektion: ${lessonTitle || ''}
Abschnitt: ${headingDe || ''}
Originaltext: ${contentDe || ''}

ANTWORTE NUR ALS VALIDES JSON:
{
  "explanation_de": "Sehr einfache, alltagsnahe Erklärung auf Deutsch (2-5 Sätze)",
  "explanation_vn": "Giải thích siêu dễ hiểu bằng tiếng Việt (kèm phím Casio fx-580VN X nếu có tính toán)",
  "example_de": "Konkretes Praxisbeispiel / Zahlenbeispiel aus der Eventbranche auf Deutsch",
  "example_vn": "Bản dịch ví dụ thực tế tiếng Việt",
  "exam_tip_vn": "Mẹo ăn điểm thi IHK"
}`;

      const result = await callGemini({ parts: [{ text: prompt }], expectJson: true, strictStrong: true, temperature: 0.15 });
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // ACTION 4: CHẤM BÀI TỰ LUẬN & ẢNH GIẤY NHÁP 2 TẦNG (CHUẨN TEILPUNKTE IHK)
    // =========================================================================
    if (action === 'grade_quiz') {
      const { essays = [] } = payload || {};
      if (!essays.length) return res.status(200).json({ data: { results: [] } });

      // Đọc OCR song song toàn bộ ảnh giấy nháp để tiết kiệm 3x thời gian & tránh 504 Timeout Vercel!
      const transcribedEssays = await Promise.all(
        essays.map(async (e, idx) => {
          let handwrittenTranscript = String(e.pre_ocr_text || '').trim();
          if (!handwrittenTranscript && e.image_base64) {
            try {
              const ocrPrompt = `Du bist ein präzises OCR-System für handgeschriebene Prüfungsantworten (Veranstaltungskaufmann IHK).
Schreibe ALLES, was der Prüfling geschrieben oder gezeichnet hat, WORT- UND ZAHLENGETREU ab — korrigiere KEINE Fehler des Prüflings!
Antworte NUR mit der reinen Transkription.`;
              const ocrRes = await callGeminiWithMeta({
                parts: [
                  { text: ocrPrompt },
                  { inlineData: { mimeType: e.image_mime_type || 'image/jpeg', data: e.image_base64 } },
                ],
                expectJson: false,
                maxTokens: 2000,
                temperature: 0.05,
              });
              handwrittenTranscript = String(ocrRes?.data || '').trim();
            } catch {
              handwrittenTranscript = '(Ảnh bài làm bị mờ hoặc lỗi đọc OCR tạm thời — chỉ chấm phần chữ đã gõ nếu có)';
            }
          }
          return {
            index: idx + 1,
            question_id: String(e.question_id),
            question_de: e.question_de || '',
            model_answer_de: e.model_answer_de || '',
            typed_answer: e.user_answer || '(Không gõ chữ)',
            handwritten_transcript: handwrittenTranscript || null,
          };
        })
      );

      const gradingPrompt = `Du bist ein erfahrener, fairer, aber fachlich sehr genauer **IHK-Prüfer** für "Veranstaltungskaufmann / Veranstaltungskauffrau" (Deutsch + Vietnamesisch).
Bewerte die folgenden offenen Aufgaben streng nach echtem IHK-Teilpunkte-System!

BEWERTUNGSKRITERIEN:
1. Ansatz / Methode / Formel (~40%)
2. Rechnung / Umsetzung / Begründung (~40%, inkl. Folgefehlerprinzip IHK!)
3. IHK-Fachbegriffe & Prüfungsdeutsch (~20%)
4. Leere/völlig falsche Antwort -> realistisch 0–15 Punkte.
5. STRENGE RECHENKONSISTENZ: Rechne JEDE Zahl doppelt nach; Endergebnisse in DE und VN müssen 100% identisch sein!

PFLICHTINHALTE:
- "feedback_de": Konkretes Prüfer-Feedback auf Deutsch.
- "feedback_vn": 3 dòng gạch đầu dòng tách bằng \`\\n\`:
  - **Điểm thành phần (Teilpunkte):** Phương pháp/Công thức (.../40%) · Tính toán/Lập luận (.../40%) · Từ khóa IHK (.../20%)
  - **Chỗ làm đúng & Chỗ sai/thiếu:** Chỉ đích danh dòng/số/tài khoản đúng hoặc nhầm và giải thích TẠI SAO.
  - **Câu tiếng Đức chuẩn nên viết khi đi thi:** (in đậm từ khóa ăn điểm + LaTeX + Casio fx-580VN X nếu có tính toán).
- "musterloesung_de" & "musterloesung_vn": Đáp án mẫu chuẩn IHK song ngữ.

AUFGABENLISTE:
${JSON.stringify(transcribedEssays, null, 2)}

ANTWORTE AUSSCHLIESSLICH MIT VALIDEM JSON:
{
  "results": [
    {
      "question_id": "exakte question_id",
      "score": 85,
      "feedback_de": "Konkretes IHK-Prüferfeedback auf Deutsch",
      "feedback_vn": "Nhận xét chi tiết theo Teilpunkte",
      "musterloesung_de": "Saubere IHK-Musterlösung auf Deutsch",
      "musterloesung_vn": "Bài mẫu giải thích chi tiết bằng tiếng Việt"
    }
  ]
}`;

      const result = await callGemini({
        parts: [{ text: gradingPrompt + '\nPFLICHT: Gib im Array "results" für JEDE einzelne question_id aus der AUFGABENLISTE ein Ergebnis zurück!' }],
        expectJson: true,
        // Dùng tầng Strong tốc độ cao (gpt-4.1-mini, ~10-18s) để KHÔNG BAO GIỜ dính 504 Timeout khi chấm đề thi thử nhiều câu!
        preferReasoning: false,
        strictStrong: true,
        maxTokens: 6500,
        temperature: 0.05,
      });
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // ACTIONS 5, 5B, 6, 7, 8: TỪ ĐIỂN / DỊCH NHANH / THÊM THẺ-CÂU HỎI-TỪ VỰNG
    // =========================================================================
    if (action === 'lookup_word') {
      const { word = '', contextSentence = '' } = payload || {};
      const cleaned = String(word || '').trim();
      if (!cleaned) return res.status(400).json({ error: 'Thiếu từ cần tra.' });

      const ctx = String(contextSentence || '').slice(0, 180);
      const isVietnameseQuery = /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i.test(cleaned);

      const prompt = isVietnameseQuery
        ? `Từ điển Việt–Đức (ngành Veranstaltungskaufmann IHK & giao tiếp B2).
Từ tiếng Việt cần dịch sang tiếng Đức: "${cleaned}"
Trả về DUY NHẤT 1 JSON hợp lệ (ngắn gọn, súc tích):
{"lemma_de":"Từ tiếng Đức tương đương chuẩn nhất (không kèm der/die/das)","article":"der|die|das (rỗng nếu không phải danh từ)","plural":"die ... (rỗng nếu không có)","word_type":"Nomen|Verb|Adjektiv|Adverb|Ausdruck","meaning_vn":"Nghĩa tiếng Việt đầy đủ & sắc thái dùng","example_de":"1 câu ví dụ ngắn bằng tiếng Đức","example_vn":"Dịch câu ví dụ sang tiếng Việt","grammar_note_vn":"Ghi chú ngắn giống/chia từ hoặc từ đồng nghĩa DE"}`
        : `Deutsch-Vietnamesisch Wörterbuch (Veranstaltungskaufmann IHK & Alltag B2).
Wort/Ausdruck: "${cleaned}"${ctx ? `\nKontext: "${ctx}"` : ''}
Antworte NUR mit EINEM validen JSON (kurz, präzise):
{"lemma_de":"Grundform ohne Artikel","article":"der|die|das oder leer","plural":"die ... oder leer","word_type":"Nomen|Verb|Adjektiv|Adverb|Präposition|Abkürzung","meaning_vn":"Nghĩa tiếng Việt ngắn gọn, đúng ngữ cảnh","example_de":"1 kurzer Beispielsatz DE","example_vn":"Dịch ví dụ VN","grammar_note_vn":"1 dòng ngắn ghi chú giống/chia động từ/ngữ pháp"}`;

      try {
        const result = await callGemini({ parts: [{ text: prompt }], expectJson: true, instant: true, maxTokens: 700 });
        return res.status(200).json({ data: result });
      } catch (aiErr) {
        const translated = await fallbackQuickTranslate(cleaned, isVietnameseQuery ? 'vi' : 'de', isVietnameseQuery ? 'de' : 'vi');
        if (translated) {
          return res.status(200).json({
            data: {
              lemma_de: isVietnameseQuery ? translated : cleaned,
              article: '',
              plural: '',
              word_type: 'Từ điển nhanh',
              meaning_vn: isVietnameseQuery ? cleaned : translated,
              example_de: '',
              example_vn: '',
              grammar_note_vn: 'Dịch dự phòng nhanh (AI tạm bận).',
            },
          });
        }
        throw aiErr;
      }
    }

    if (action === 'translate_phrase') {
      const { text = '' } = payload || {};
      const cleaned = String(text || '').trim();
      if (!cleaned) return res.status(400).json({ error: 'Thiếu nội dung cần dịch.' });

      const prompt = `Übersetze diesen deutschen Lernsatz (Veranstaltungskaufmann IHK) natürlich und genau ins Vietnamesische.
Text: "${cleaned.slice(0, 500)}"
Antworte NUR als JSON: {"translation_vn":"Bản dịch tiếng Việt rõ ràng, dễ hiểu"}`;

      try {
        const result = await callGemini({ parts: [{ text: prompt }], expectJson: true, instant: true, maxTokens: 450 });
        return res.status(200).json({ data: result });
      } catch {
        const translated = await fallbackQuickTranslate(cleaned, 'de', 'vi');
        if (translated) return res.status(200).json({ data: { translation_vn: translated } });
        return res.status(500).json({ error: 'Không dịch được câu này lúc này, thử lại sau vài giây.' });
      }
    }

    if (action === 'generate_more_cards') {
      const { lessonTitle, sectionsText, existingFronts = [] } = payload || {};
      const prompt = `Erstelle 5 NEUE, prüfungsrelevante zweisprachige Flashcards (Deutsch + Vietnamesisch) für "${lessonTitle}".
Vermeide Duplikate zu: ${JSON.stringify(existingFronts)}.

Inhalt:
${String(sectionsText || '').slice(0, 12000)}

ANTWORTE NUR ALS VALIDES JSON:
{"flashcards":[{"category":"Fachbegriff","front_de":"Begriff DE","hint_vn":"Dịch mặt trước VN","back_de":"IHK-Definition DE","back_vn":"Định nghĩa VN","example_de":"Beispiel DE","example_vn":"Ví dụ VN"}]}`;
      const result = await callGemini({ parts: [{ text: prompt }], expectJson: true, fastPack: true });
      return res.status(200).json({ data: result });
    }

    if (action === 'generate_more_quiz') {
      const { lessonTitle, sectionsText, existingQuestions = [] } = payload || {};
      const prompt = `Erstelle 5 WEITERE, NEUE IHK-Prüfungsfragen (3 Multiple-Choice "mc" + 2 offene Aufgaben "essay") für "${lessonTitle}". Bei Rechenaufgaben gib in der vietnamesischen Lösung/Erklärung immer die genaue Casio fx-580VN X Tastenfolge an!
Bereits vorhandene Fragen (NICHT wiederholen): ${JSON.stringify(existingQuestions.slice(0, 15))}.

Inhalt:
${String(sectionsText || '').slice(0, 12000)}

ANTWORTE NUR ALS VALIDES JSON:
{"quiz_questions":[{"q_type":"mc","question_de":"Frage DE","question_vn":"Câu hỏi VN","options":[{"de":"A","vn":"A"},{"de":"B","vn":"B"},{"de":"C","vn":"C"},{"de":"D","vn":"D"}],"correct_index":0,"explanation_de":"Erklärung DE","explanation_vn":"Giải thích VN"},{"q_type":"essay","question_de":"Praxisfall DE","question_vn":"Tình huống VN","model_answer_de":"Musterlösung DE","model_answer_vn":"Bài mẫu VN","explanation_de":"Hinweis DE","explanation_vn":"Lưu ý VN"}]}`;
      const result = await callGemini({ parts: [{ text: prompt }], expectJson: true, fastPack: true });
      return res.status(200).json({ data: result });
    }

    if (action === 'generate_more_vocab') {
      const { lessonTitle, sectionsText, existingWords = [] } = payload || {};
      const prompt = `Extrahiere 6 bis 8 weitere wichtige deutsche Fachwörter, Verben und Adjektive aus der Lektion "${lessonTitle}" für das Wörterbuch.
Bereits vorhandene Wörter (nicht wiederholen): ${JSON.stringify(existingWords)}.

Text:
${String(sectionsText || '').slice(0, 12000)}

ANTWORTE NUR ALS VALIDES JSON:
{"vocabularies":[{"word_de":"Grundform ohne Artikel","article":"der","plural":"die ...","word_type":"Nomen","meaning_vn":"Nghĩa tiếng Việt","example_de":"Beispielsatz DE","example_vn":"Dịch ví dụ VN","grammar_note_vn":"Ghi chú ngữ pháp"}]}`;
      const result = await callGemini({ parts: [{ text: prompt }], expectJson: true, fastPack: true });
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // ACTION 9: GIA SƯ AI RIÊNG
    // =========================================================================
    if (action === 'chat_tutor') {
      const {
        contextType = 'section',
        subjectName = '',
        lessonTitle = '',
        sectionHeading = '',
        sectionContentDe = '',
        sectionContentVn = '',
        diagramJson = null,
        extraContext = '',
        quotedText = '',
        history = [],
        userMessage = '',
        image = null,
      } = payload || {};

      const cleanQuote = String(quotedText || '').trim().slice(0, 800);
      const cleanUserMsg = String(userMessage || '').trim();
      if (!cleanUserMsg && !image?.base64) {
        return res.status(400).json({ error: 'Vui lòng nhập câu hỏi hoặc đính kèm ảnh bài làm.' });
      }

      const diagramSummary = diagramJson
        ? `\n[SƠ ĐỒ / T-KONTO / BIỂU ĐỒ CỦA MỤC NÀY]:\n${JSON.stringify(diagramJson).slice(0, 1600)}`
        : '';

      const contextBlock = [
        subjectName ? `- Môn học: ${subjectName}` : '',
        lessonTitle ? `- Bài học: ${lessonTitle}` : '',
        sectionHeading ? `- Mục đang học: ${sectionHeading}` : '',
        sectionContentDe ? `\n[NỘI DUNG GỐC TIẾNG ĐỨC]:\n${String(sectionContentDe).slice(0, 4500)}` : '',
        sectionContentVn ? `\n[BẢN DỊCH / GIẢI THÍCH TIẾNG VIỆT]:\n${String(sectionContentVn).slice(0, 3500)}` : '',
        diagramSummary,
        extraContext ? `\n[DỮ LIỆU BỔ SUNG / CÂU HỎI LIÊN QUAN]:\n${String(extraContext).slice(0, 4500)}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      const systemPrompt = `Bạn là **Gia sư AI riêng của LernPlan 2028**, chuyên gia giảng dạy và chấm thi IHK ngành **Veranstaltungskaufmann / Veranstaltungskauffrau** (Tổ chức sự kiện tại Đức). Học viên là người Việt đang học Ausbildung (trình độ tiếng Đức B2), chuẩn bị cho kỳ thi tốt nghiệp IHK và dùng máy tính cầm tay **Casio fx-580VN X**.

NGỮ CẢNH CỐ ĐỊNH (${
        contextType === 'quiz'
          ? 'BÀI TEST'
          : contextType === 'mistakes'
          ? 'KHO CÂU SAI'
          : contextType === 'exam'
          ? 'PHÒNG THI THỬ ALTKLAUSUREN'
          : 'MỤC LÝ THUYẾT'
      }):
${contextBlock || '(Học viên đang hỏi câu hỏi chung trong ngành Veranstaltungskaufmann)'}

NGUYÊN TẮC TRẢ LỜI BẮT BUỘC:
1. Đi thẳng vào vấn đề, dễ hiểu như người đi trước kèm 1-1; bám sát 100% ngữ cảnh mục đang học.
2. In đậm từ khóa/điều luật/tài khoản gốc tiếng Đức (VD: **§ 631 BGB**, **Deckungsbeitrag**, **Soll an Haben**, **Künstlersozialkasse (KSK)**, **MVStättV**).
3. Công thức toán dùng LaTeX chuẩn (\`$$...$$\` / \`$...$\`); bài tính toán luôn kèm **Bấm máy Casio fx-580VN X** trong backtick.
4. Nếu học viên yêu cầu hỏi ngược kiểm tra: ra đúng 1 câu, CHƯA tiết lộ đáp án cho tới lượt sau.
5. Khi học viên TÔ ĐEN một đoạn để hỏi: xoáy sâu đúng cụm từ / dòng tính / điều luật đó.
6. Độ dài vừa phải, chia mục rõ bằng gạch đầu dòng, chữ đậm và bảng khi cần.`;

      const safeHistory = (Array.isArray(history) ? history : [])
        .slice(-12)
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
        .map((m) => ({ role: m.role, content: m.content.slice(0, 2600) }));

      const formattedUserText = cleanQuote
        ? `[ĐOẠN HỌC VIÊN VỪA TÔ ĐEN]:\n"${cleanQuote}"\n\n[CÂU HỎI]:\n${
            cleanUserMsg || 'Hãy giải thích thật dễ hiểu đúng đoạn tôi vừa tô đen ở trên.'
          }`
        : cleanUserMsg;

      const latestUserContent = image?.base64
        ? [
            { type: 'text', text: formattedUserText || 'Hãy đọc kỹ ảnh bài làm / tài liệu này và giải thích chi tiết từng bước.' },
            { type: 'image_url', image_url: { url: `data:${image.mimeType || 'image/jpeg'};base64,${image.base64}` } },
          ]
        : formattedUserText;

      const chatMessages = [
        { role: 'system', content: systemPrompt },
        ...safeHistory,
        { role: 'user', content: latestUserContent },
      ];

      const isCalcChat =
        isMathOrAccountingContent(`${cleanUserMsg}\n${cleanQuote}\n${sectionContentDe.slice(0, 1200)}`, subjectName) ||
        /\b(tính|kết quả|đáp số|bấm|casio|sai số|kiểm tra lại|định khoản|chấm|công thức|t-konto|bilanz|guv|soll|haben)\b/i.test(
          `${cleanUserMsg} ${cleanQuote}`
        );

      const { data: replyText, model: usedModel, usage } = await callGeminiWithMeta({
        chatMessages,
        expectJson: false,
        preferReasoning: false,
        strictStrong: true,
        maxTokens: 3200,
        temperature: isCalcChat ? 0.08 : 0.28,
      });

      return res.status(200).json({
        data: { reply: String(replyText || '').trim(), _model: usedModel || '', _usage: usage || null },
      });
    }

    return res.status(400).json({ error: `Action không hợp lệ: ${action}` });
  } catch (err) {
    console.error('Gemini API error:', err);
    const msg = String(err?.message || '');
    const status =
      err?.statusCode ||
      (/\(413\)|request too large/i.test(msg)
        ? 413
        : /\(402\)|insufficient credits/i.test(msg)
        ? 402
        : /\(429\)|rate.?limit/i.test(msg)
        ? 429
        : 500);
    return res.status(status).json({ error: err.message || 'Lỗi máy chủ khi gọi AI.' });
  }
}
