const ADMIN_EMAIL = 'ngoctaixs@gmail.com';

// =============================================================================
// 1. OPENROUTER ENGINE (ƯU TIÊN SỐ 1 — NẠP TRẢ TRƯỚC 5–10$, 1M CONTEXT, KHÔNG 413!)
// Có thể ghi đè bất kỳ tầng nào qua biến môi trường trên Vercel nếu muốn đổi model sau này.
// =============================================================================
const OPENROUTER_VISION_MODELS = [
  process.env.OPENROUTER_VISION_MODEL,
  'google/gemini-2.5-flash',
  'openai/gpt-4.1-mini',
  'google/gemini-2.0-flash-001',
].filter(Boolean);

const OPENROUTER_REASONING_MODELS = [
  process.env.OPENROUTER_REASONING_MODEL,
  'google/gemini-2.5-pro',
  'openai/o4-mini',
  'anthropic/claude-3.7-sonnet',
  'google/gemini-2.5-flash',
].filter(Boolean);

const OPENROUTER_STRONG_MODELS = [
  process.env.OPENROUTER_STRONG_MODEL,
  'google/gemini-2.5-flash',
  'openai/gpt-4.1-mini',
  'deepseek/deepseek-chat',
].filter(Boolean);

const OPENROUTER_FAST_MODELS = [
  process.env.OPENROUTER_FAST_MODEL,
  'google/gemini-2.5-flash-lite',
  'google/gemini-2.5-flash',
  'openai/gpt-4.1-mini',
].filter(Boolean);

// Bảng ước tính giá dự phòng ($ / 1 triệu token) phòng trường hợp nhà cung cấp không trả sẵn usage.cost
const FALLBACK_COST_PER_1M = {
  'google/gemini-2.5-pro': { in: 1.25, out: 10.0 },
  'google/gemini-2.5-flash': { in: 0.3, out: 2.5 },
  'google/gemini-2.5-flash-lite': { in: 0.1, out: 0.4 },
  'google/gemini-2.0-flash-001': { in: 0.1, out: 0.4 },
  'openai/o4-mini': { in: 1.1, out: 4.4 },
  'openai/gpt-4.1-mini': { in: 0.4, out: 1.6 },
  'anthropic/claude-3.7-sonnet': { in: 3.0, out: 15.0 },
  'deepseek/deepseek-chat': { in: 0.27, out: 1.1 },
};

// =============================================================================
// 2. DỰ PHÒNG (KHI CHƯA GẮN OPENROUTER_API_KEY) — ĐÃ GỠ MODEL 404 (llama-3.3-70b-versatile)!
// =============================================================================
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

const GEMINI_REASONING_MODELS = [
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-pro-latest',
  'gemini-flash-latest',
];
const GEMINI_VISION_MODELS = [
  'gemini-2.5-flash',
  'gemini-flash-latest',
  'gemini-2.5-flash-lite',
];
const GEMINI_LITE_MODELS = [
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-flash-lite-latest',
];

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
      headers: {
        Authorization: `Bearer ${token}`,
        apikey: supabaseKey,
      },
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
    const rate = FALLBACK_COST_PER_1M[cleanId];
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
// BỘ LÀM SẠCH OUTPUT MÁY CHỦ (GỠ THẺ HTML <u>, RÁC ONENOTE, CODE FENCE ```, LẪN NGÔN NGỮ)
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
   - **UNSICHERHEITS-FLAG (STATT RATEN!):** Ist eine handschriftliche Zahl, Tabelle oder Rechenannahme im Original unleserlich oder unvollständig, rate NIEMALS — schreibe klar \`[Bitte im Original prüfen: ...]\` (DE) bzw. \`[Cần kiểm tra lại bản gốc: ...]\` (VN)!
   - Arbeite AUSSCHLIESSLICH mit den echten Zahlen/Fakten aus dem Originaldokument und geltendem deutschem Recht (BGB, HGB, EStG, UStG, KSVG, UrhG, MVStättV/VStättV).
   - Wenn das Lehrer-Arbeitsblatt offensichtlich einen Tippfehler in der Absatznummer hat (z. B. "(4)" statt "(5)" bei § 50a EStG), übernimm den Inhalt fachlich korrekt und füge in Klammern einen kurzen Hinweis ein.
   - Wenn das Arbeitsblatt gezielte Lücken hat (z. B. "(_________)" oder leere Felder "Antwort:" / "MERKE:"), FÜLLE diese Lücken fachlich korrekt aus!
2. **KRITISCHE DEUTSCHE STEUER-/RECHTSBEGRIFFE & ÜBERSETZUNGSFALLEN (IMMER KORREKT!):**
   - **Werbungskosten** (§ 9 EStG) = *chi phí nghề nghiệp / chi phí phát sinh trực tiếp để tạo ra thu nhập* — **NIEMALS** "chi phí quảng cáo"!
   - **artistische Darbietungen** = *biểu diễn xiếc / tạp kỹ / nhào lộn* — **NIEMALS** "hài kịch"!
   - **MVStättV / VStättV (Versammlungsstättenverordnung — § 1, § 7, § 10):**
     * § 1 Anwendungsbereich: Versammlungsräume > 200 Besucher (oder mehrere Räume mit gemeinsamen Rettungswegen > 200), im Freien > 1.000 Besucher (mit Szenenflächen/Tribünen), Sportstadien > 5.000 Besucher.
     * § 7 Rettungswege (lückensichere Fluchtwegbreiten: 1,20 m je 200 Personen im Gebäude, im Freien je 600 Personen; Mindestbreite 1,20 m) & § 10 Bestuhlung/Gänge — IMMER exakt nach Wortlaut der Verordnung trennen!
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

// =============================================================================
// BỘ CHUYỂN ĐỔI PARTS -> OPENAI/OPENROUTER MESSAGES
// =============================================================================
function partsToOpenAIContent(parts) {
  const hasImages = parts.some((p) => p.inlineData?.data);
  if (!hasImages) {
    return parts.map((p) => p.text || '').join('\n\n');
  }
  return parts.map((p) => {
    if (p.inlineData?.data) {
      const mime = p.inlineData.mimeType || 'image/jpeg';
      return {
        type: 'image_url',
        image_url: { url: `data:${mime};base64,${p.inlineData.data}` },
      };
    }
    return { type: 'text', text: p.text || '' };
  });
}

// =============================================================================
// OPENROUTER ENGINE (CHÍNH — 1 KEY DUY NHẤT, PHÂN TẦNG THÔNG MINH, ĐẾM TIỀN CHÍNH XÁC)
// =============================================================================
async function requestOpenRouterModel(
  orKey,
  model,
  parts,
  expectJson,
  { timeoutMs = 52000, maxTokens = 12000, temperature = 0.2, chatMessages = null } = {}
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

  const isReasoning = /o[134]-mini|gemini-2\.5-pro|deepseek-r1/i.test(model);
  const effectiveMaxTokens = isReasoning ? Math.min(16384, Math.max(maxTokens + 3000, 10000)) : maxTokens;

  const attempt = async (useJsonFormat) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const body = {
        model,
        messages,
        max_tokens: effectiveMaxTokens,
        usage: { include: true },
        ...(!/^openai\/o[134]/i.test(model) ? { temperature } : {}),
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

  if (!res.ok && res.status === 400 && expectJson && /json|response_format/i.test(data?.error?.message || '')) {
    const retry = await attempt(false);
    if (retry.netErr) {
      return { ok: false, status: 0, error: `[OpenRouter/${model}] Lỗi mạng/timeout: ${retry.netErr.message}` };
    }
    res = retry.res;
    data = retry.data;
  }

  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    if (res.status === 404) modelCooldown.set(`or:${model}`, Date.now() + 30 * 60 * 1000);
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

  const preferred = hasImages
    ? OPENROUTER_VISION_MODELS
    : instant || fastPack
    ? OPENROUTER_FAST_MODELS
    : preferReasoning
    ? OPENROUTER_REASONING_MODELS
    : OPENROUTER_STRONG_MODELS;

  const now = Date.now();
  const ready = preferred.filter((m) => (modelCooldown.get(`or:${m}`) || 0) <= now);
  const cooling = preferred.filter((m) => (modelCooldown.get(`or:${m}`) || 0) > now);
  const order = [...ready, ...cooling];

  const errors = [];
  const deadline = Date.now() + (instant ? 16000 : 54000);

  for (const model of order.slice(0, 3)) {
    const remaining = deadline - Date.now();
    if (remaining < 5000) break;

    const res = await requestOpenRouterModel(orKey, model, parts, expectJson, {
      timeoutMs: Math.min(instant ? 12000 : 50000, remaining),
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
  }

  return { ok: false, errors, outOfCredits: false };
}

// =============================================================================
// GROQ ENGINE (DỰ PHÒNG — ĐÃ GỠ 404 & TÁCH RÕ 413 KHỎI 429)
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
  { timeoutMs = 45000, maxTokens = 8000, temperature = 0.25, chatMessages = null } = {}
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
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${groqKey}`,
        },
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
  if (netErr) {
    return { ok: false, status: 0, error: `[Groq/${model}] Lỗi mạng/timeout: ${netErr.message}` };
  }

  if (
    !res.ok &&
    res.status === 400 &&
    initialMaxTokens > maxTokens &&
    /max_tokens|max_completion_tokens|context|exceeds/i.test(data?.error?.message || '')
  ) {
    const retryTok = await attempt(expectJson, Math.min(8000, maxTokens));
    if (retryTok.netErr) {
      return { ok: false, status: 0, error: `[Groq/${model}] Lỗi mạng/timeout: ${retryTok.netErr.message}` };
    }
    res = retryTok.res;
    data = retryTok.data;
  }

  if (!res.ok && res.status === 400 && expectJson && /json|response_format/i.test(data?.error?.message || '')) {
    const retry = await attempt(false, Math.min(8000, maxTokens));
    if (retry.netErr) {
      return { ok: false, status: 0, error: `[Groq/${model}] Lỗi mạng/timeout: ${retry.netErr.message}` };
    }
    res = retry.res;
    data = retry.data;
  }

  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    if (res.status === 404) modelCooldown.set(`groq:${model}`, Date.now() + 30 * 60 * 1000);
    else if (res.status === 429) modelCooldown.set(`groq:${model}`, Date.now() + 2 * 60 * 1000);
    else if (res.status === 503) modelCooldown.set(`groq:${model}`, Date.now() + 30 * 1000);
    return { ok: false, status: res.status, error: `[Groq/${model}] (${res.status}): ${msg}` };
  }

  const text = (data?.choices?.[0]?.message?.content || '').trim();
  const usage = estimateUsageCost(`groq/${model}`, data?.usage);
  if (!text) {
    return { ok: false, status: 200, error: `[Groq/${model}] Trả về nội dung trống.` };
  }

  if (!expectJson) return { ok: true, data: text, model: `groq/${model}`, usage };

  try {
    return { ok: true, data: JSON.parse(cleanJsonString(text)), model: `groq/${model}`, usage };
  } catch {
    return { ok: false, status: 200, error: `[Groq/${model}] JSON chưa chuẩn hoặc bị cắt.` };
  }
}

function rankDiscoveredGroqModels(ids = [], { strictStrong = false, hasImages = false, instant = false } = {}) {
  const clean = (ids || []).filter((id) => typeof id === 'string' && id.trim());
  if (!clean.length) return [];

  if (hasImages) {
    return clean.filter((id) => /vision|maverick|scout|llama-4|multimodal|vl/i.test(id));
  }
  if (instant) {
    return [...clean].sort((a, b) => {
      const score = (m) => (/instant|8b|mini|small/i.test(m) ? 30 : /scout|20b|17b/i.test(m) ? 20 : 10);
      return score(b) - score(a);
    });
  }

  const scoreStrong = (m) => {
    const lo = m.toLowerCase();
    if (/405b|120b|kimi|deepseek-r1|reasoning/i.test(lo)) return 100;
    if (/70b|maverick/i.test(lo)) return 90;
    if (/qwen|32b|27b|compound/i.test(lo)) return 80;
    if (/20b|17b|scout/i.test(lo)) return 60;
    if (/8b|instant|3b|1b/i.test(lo)) return 10;
    return 50;
  };

  let candidates = [...clean].sort((a, b) => scoreStrong(b) - scoreStrong(a));
  if (strictStrong) {
    const bigOnes = candidates.filter((m) => scoreStrong(m) >= 60);
    if (bigOnes.length > 0) candidates = bigOnes;
  }
  return candidates;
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

  const hasImagesInParts = Array.isArray(parts) && parts.some((p) => p.inlineData?.data);
  const hasImagesInChat =
    Array.isArray(chatMessages) &&
    chatMessages.some((m) => Array.isArray(m.content) && m.content.some((c) => c.type === 'image_url'));
  const hasImages = hasImagesInParts || hasImagesInChat;

  const now = Date.now();
  if (hasImages && groqVisionUnavailableUntil > now) {
    return { ok: false, errors: [], availableModels: [] };
  }

  const preferred = hasImages
    ? GROQ_VISION_MODELS
    : instant
    ? GROQ_INSTANT_MODELS
    : strictStrong
    ? GROQ_STRONG_MODELS
    : GROQ_TEXT_MODELS;

  const ready = preferred.filter((m) => (modelCooldown.get(`groq:${m}`) || 0) <= now);
  const cooling = preferred.filter((m) => (modelCooldown.get(`groq:${m}`) || 0) > now);
  const primaryOrder = [...ready, ...cooling];

  const reqOpts = {
    timeoutMs: instant ? 10000 : 45000,
    maxTokens: instant ? Math.min(maxTokens, 750) : Math.min(maxTokens, 8000),
    temperature: temperature !== null ? temperature : instant ? 0.1 : strictStrong ? 0.1 : 0.25,
    chatMessages,
  };

  const errors = [];
  const tried = new Set();

  for (const model of primaryOrder.slice(0, 3)) {
    tried.add(model);
    const res = await requestGroqModel(groqKey, model, parts, expectJson, reqOpts);
    if (res.ok) return { ok: true, data: res.data, model: res.model, usage: res.usage };
    errors.push(res.error);
  }

  const hit404 = errors.some((e) => /\(404\)|does not exist|do not have access/i.test(e));
  let discovered = [];
  if (hit404) {
    discovered = await discoverGroqModels(groqKey, true);
    const ranked = rankDiscoveredGroqModels(
      discovered.filter((m) => !tried.has(m)),
      { strictStrong, hasImages, instant }
    );
    if (hasImages && ranked.length === 0) {
      groqVisionUnavailableUntil = Date.now() + 30 * 60 * 1000;
    }
    for (const model of ranked.slice(0, 2)) {
      const res = await requestGroqModel(groqKey, model, parts, expectJson, reqOpts);
      if (res.ok) return { ok: true, data: res.data, model: res.model, usage: res.usage };
      errors.push(res.error);
    }
  }

  return { ok: false, errors, availableModels: discovered };
}

// =============================================================================
// GEMINI DIRECT ENGINE (DỰ PHÒNG)
// =============================================================================
async function discoverGeminiModels(apiKey, forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedGeminiModels.models && now - cachedGeminiModels.at < 10 * 60 * 1000) {
    return cachedGeminiModels.models;
  }
  try {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', {
      headers: { 'X-goog-api-key': apiKey },
    });
    if (!res.ok) return [];
    const data = await res.json().catch(() => ({}));
    const blockedPattern =
      /embedding|imagen|image|veo|tts|audio|robotics|omni|live|computer-use|deep-research|aqa|bison|gecko|learnlm|nano/i;
    const allNames = (data.models || [])
      .filter(
        (m) =>
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes('generateContent') &&
          typeof m.name === 'string' &&
          !blockedPattern.test(m.name.replace(/^models\//, ''))
      )
      .map((m) => m.name.replace(/^models\//, ''));
    cachedGeminiModels = { models: allNames, at: now };
    return allNames;
  } catch {
    return [];
  }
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
        } else if (item.text) {
          parts.push({ text: item.text });
        }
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

async function requestGeminiModel(apiKey, model, parts, expectJson, timeoutMs = 45000, chatMessages = null, temperature = 0.25) {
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
    else if (response.status === 503) modelCooldown.set(model, Date.now() + 45 * 1000);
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

// =============================================================================
// BỘ NHẬN DIỆN THÔNG MINH: CHỈ BẬT MODEL SUY LUẬN CAO (PRO/o4-mini) KHI CẦN TOÁN/LUẬT KHÓ
// =============================================================================
function isMathOrAccountingContent(text = '', subjectHint = '') {
  const sub = String(subjectHint || '').toLowerCase();
  const body = String(text || '');
  if (/\b(rw|rechnungswesen|iuf|investition|finanzierung|buchführung|kostenrechnung|kalkulation)\b/i.test(sub)) {
    return true;
  }
  const strongAccountingRe =
    /\b(bilanz|guv|t-konto|t-konten|buchungssatz|buchungssätze|soll\s+an\s+haben|deckungsgrad|anlagendeckung|liquidität|cash\s*ratio|quick\s*ratio|rentabilität|deckungsbeitrag|break-even|gewinnrücklage|abschreibung|afa|umsatzsteuer|vorsteuer|ausländersteuer|§\s*50a|steuerabzug|solidaritätszuschlag|pauschalbesteuerung|bruttohonorar|nettohonorar|freigrenze|dreisatz|zinsrechnung|tilgung|bemessungsgrundlage|verwerterabgabe|bundeszuschuss|handelskalkulation|zuschlagskalkulation|preiselastizität|terminplanung|netzplan|mvstättv|vstättv)\b/i;
  if (strongAccountingRe.test(body)) {
    return true;
  }
  const calcTaskRe = /\b(berechnen\s+sie|ermitteln\s+sie|rechenweg|formel|casio|t-konto|saldo|netto|brutto|prozent|€|eur)\b/i;
  const numberMatches = body.match(/\d[\d.,]*\s*(?:€|%|mio\.?|tsd\.?|stk\.?|stück)/gi) || [];
  return calcTaskRe.test(body) && numberMatches.length >= 2;
}

// =============================================================================
// PAID ENGINE DỰ PHÒNG: OPENAI & DEEPSEEK DIRECT
// =============================================================================
async function requestOpenAIModel(
  openaiKey,
  model,
  parts,
  expectJson,
  { timeoutMs = 52000, maxTokens = 8000, temperature = 0.2, chatMessages = null } = {}
) {
  const url = 'https://api.openai.com/v1/chat/completions';
  const isReasoningModel = /^o[134]|^gpt-5/i.test(model);
  const messages =
    Array.isArray(chatMessages) && chatMessages.length > 0
      ? chatMessages
      : [
          ...(expectJson
            ? [{ role: 'system', content: 'Respond with valid JSON only. No markdown fences or extra text.' }]
            : []),
          { role: 'user', content: partsToOpenAIContent(parts) },
        ];

  const buildBody = (useJsonFormat) => {
    const payload = {
      model,
      messages,
      ...(useJsonFormat ? { response_format: { type: 'json_object' } } : {}),
    };
    if (isReasoningModel) {
      payload.max_completion_tokens = Math.min(16000, Math.max(maxTokens + 4500, 10000));
      payload.reasoning_effort = 'medium';
    } else {
      payload.max_completion_tokens = maxTokens;
      payload.temperature = temperature;
    }
    return payload;
  };

  const attempt = async (useJsonFormat) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${openaiKey}` },
        body: JSON.stringify(buildBody(useJsonFormat)),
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
  if (netErr) return { ok: false, error: `[OpenAI/${model}] Lỗi mạng/timeout: ${netErr.message}` };
  if (!res.ok && res.status === 400 && expectJson && /json|response_format|reasoning_effort/i.test(data?.error?.message || '')) {
    const retry = await attempt(false);
    if (retry.netErr) return { ok: false, error: `[OpenAI/${model}] Lỗi mạng/timeout: ${retry.netErr.message}` };
    res = retry.res;
    data = retry.data;
  }
  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    if (res.status === 404) modelCooldown.set(`openai:${model}`, Date.now() + 30 * 60 * 1000);
    else if (res.status === 429) modelCooldown.set(`openai:${model}`, Date.now() + 2 * 60 * 1000);
    return { ok: false, error: `[OpenAI/${model}] (${res.status}): ${msg}` };
  }
  const text = (data?.choices?.[0]?.message?.content || '').trim();
  const usage = estimateUsageCost(`openai/${model}`, data?.usage);
  if (!text) return { ok: false, error: `[OpenAI/${model}] Trả về nội dung trống.` };
  if (!expectJson) return { ok: true, data: text, model: `openai/${model}`, usage };
  try {
    return { ok: true, data: JSON.parse(cleanJsonString(text)), model: `openai/${model}`, usage };
  } catch {
    return { ok: false, error: `[OpenAI/${model}] JSON chưa chuẩn hoặc bị cắt.` };
  }
}

async function callOpenAI({ parts = [], chatMessages = null, expectJson = true, maxTokens = 8000, temperature = 0.2 }) {
  const openaiKey = (process.env.OPENAI_API_KEY || '').trim();
  if (!openaiKey) return { ok: false, errors: [] };
  const now = Date.now();
  const order = [
    ...OPENAI_REASONING_MODELS.filter((m) => (modelCooldown.get(`openai:${m}`) || 0) <= now),
    ...OPENAI_REASONING_MODELS.filter((m) => (modelCooldown.get(`openai:${m}`) || 0) > now),
  ];
  const errors = [];
  for (const model of order) {
    const res = await requestOpenAIModel(openaiKey, model, parts, expectJson, {
      timeoutMs: 52000,
      maxTokens,
      temperature: temperature !== null ? temperature : 0.2,
      chatMessages,
    });
    if (res.ok) return { ok: true, data: res.data, model: res.model, usage: res.usage };
    errors.push(res.error);
  }
  return { ok: false, errors };
}

function flattenChatForDeepSeek(messages) {
  const out = [];
  for (const m of messages) {
    const text = Array.isArray(m.content)
      ? m.content.map((c) => (c.type === 'text' ? c.text || '' : '[Ảnh đính kèm]')).join('\n').trim()
      : String(m.content || '').trim();
    if (!text) continue;
    if (out.length > 0 && out[out.length - 1].role === m.role) out[out.length - 1].content += `\n\n${text}`;
    else out.push({ role: m.role, content: text });
  }
  return out;
}

async function requestDeepSeekModel(
  dsKey,
  model,
  parts,
  expectJson,
  { timeoutMs = 52000, maxTokens = 8000, temperature = 0.2, chatMessages = null } = {}
) {
  const url = 'https://api.deepseek.com/chat/completions';
  const isReasoner = /reasoner/i.test(model);
  const rawMessages =
    Array.isArray(chatMessages) && chatMessages.length > 0
      ? chatMessages
      : [
          ...(expectJson
            ? [{ role: 'system', content: 'Respond with valid JSON only. No markdown fences or extra text.' }]
            : []),
          { role: 'user', content: parts.map((p) => p.text || '').join('\n\n') },
        ];
  const messages = flattenChatForDeepSeek(rawMessages);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${dsKey}` },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: Math.min(8000, maxTokens),
        ...(!isReasoner ? { temperature } : {}),
        ...(expectJson && !isReasoner ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error?.message || `HTTP ${res.status}`;
      if (res.status === 429 || res.status === 402) modelCooldown.set(`ds:${model}`, Date.now() + 3 * 60 * 1000);
      return { ok: false, error: `[DeepSeek/${model}] (${res.status}): ${msg}` };
    }
    const text = (data?.choices?.[0]?.message?.content || '').trim();
    const usage = estimateUsageCost(`deepseek/${model}`, data?.usage);
    if (!text) return { ok: false, error: `[DeepSeek/${model}] Trả về nội dung trống.` };
    if (!expectJson) return { ok: true, data: text, model: `deepseek/${model}`, usage };
    try {
      return { ok: true, data: JSON.parse(cleanJsonString(text)), model: `deepseek/${model}`, usage };
    } catch {
      return { ok: false, error: `[DeepSeek/${model}] JSON chưa chuẩn hoặc bị cắt.` };
    }
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, error: `[DeepSeek/${model}] Lỗi mạng/timeout: ${err.message}` };
  }
}

async function callDeepSeek({ parts = [], chatMessages = null, expectJson = true, maxTokens = 8000, temperature = 0.2 }) {
  const dsKey = (process.env.DEEPSEEK_API_KEY || '').trim();
  if (!dsKey) return { ok: false, errors: [] };
  const hasImages =
    (Array.isArray(parts) && parts.some((p) => p.inlineData?.data)) ||
    (Array.isArray(chatMessages) &&
      chatMessages.some((m) => Array.isArray(m.content) && m.content.some((c) => c.type === 'image_url')));
  if (hasImages) return { ok: false, errors: [] };

  const now = Date.now();
  const order = [
    ...DEEPSEEK_REASONING_MODELS.filter((m) => (modelCooldown.get(`ds:${m}`) || 0) <= now),
    ...DEEPSEEK_REASONING_MODELS.filter((m) => (modelCooldown.get(`ds:${m}`) || 0) > now),
  ];
  const errors = [];
  for (const model of order) {
    const res = await requestDeepSeekModel(dsKey, model, parts, expectJson, {
      timeoutMs: 52000,
      maxTokens,
      temperature: temperature !== null ? temperature : 0.2,
      chatMessages,
    });
    if (res.ok) return { ok: true, data: res.data, model: res.model, usage: res.usage };
    errors.push(res.error);
  }
  return { ok: false, errors };
}

function attachModelMeta(data, modelName, usage = null) {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return { ...data, _model: modelName || '', ...(usage ? { _usage: usage } : {}) };
  }
  return data;
}

// =============================================================================
// BỘ ĐIỀU PHỐI TRUNG TÂM: OPENROUTER (#1) -> OPENAI/DEEPSEEK -> GEMINI -> GROQ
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
  const openaiKey = (process.env.OPENAI_API_KEY || '').trim();
  const dsKey = (process.env.DEEPSEEK_API_KEY || '').trim();
  const groqKey = (process.env.GROQ_API_KEY || '').trim();
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  const errorLog = [];

  if (!orKey && !openaiKey && !dsKey && !groqKey && !geminiKey) {
    throw new Error('Thiếu API Key trên Vercel. Hãy thêm OPENROUTER_API_KEY (khuyên dùng) hoặc GROQ_API_KEY / GEMINI_API_KEY.');
  }

  // 0. ƯU TIÊN TUYỆT ĐỐI: OPENROUTER (1 Key duy nhất, ngữ cảnh 1M token, phân tầng giá rẻ -> Pro chuẩn xác)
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
    errorLog.push(...orRes.errors);
  }

  // 1. Direct OpenAI / DeepSeek nếu có cấu hình riêng
  if (preferReasoning && !instant) {
    if (openaiKey) {
      const oaiRes = await callOpenAI({ parts, chatMessages, expectJson, maxTokens, temperature });
      if (oaiRes.ok) return { data: oaiRes.data, model: oaiRes.model, usage: oaiRes.usage };
      errorLog.push(...oaiRes.errors);
    }
    if (dsKey) {
      const dsRes = await callDeepSeek({ parts, chatMessages, expectJson, maxTokens, temperature });
      if (dsRes.ok) return { data: dsRes.data, model: dsRes.model, usage: dsRes.usage };
      errorLog.push(...dsRes.errors);
    }
  }

  // 2. Gemini Direct (ưu tiên trước Groq cho ảnh & bài dài vì Gemini không bị kẹt 8K TPM!)
  const hasImages =
    (Array.isArray(parts) && parts.some((p) => p.inlineData?.data)) ||
    (Array.isArray(chatMessages) &&
      chatMessages.some((m) => Array.isArray(m.content) && m.content.some((c) => c.type === 'image_url')));

  if (geminiKey) {
    const useStrongGemini = strictStrong || preferReasoning;
    const preferred = hasImages
      ? GEMINI_VISION_MODELS
      : useStrongGemini
      ? GEMINI_REASONING_MODELS
      : GEMINI_LITE_MODELS;
    const now = Date.now();
    const orderedToTry = [
      ...preferred.filter((m) => (modelCooldown.get(m) || 0) <= now),
      ...preferred.filter((m) => (modelCooldown.get(m) || 0) > now),
    ];
    const gemTemp = temperature !== null ? temperature : instant ? 0.1 : useStrongGemini ? 0.1 : 0.25;
    const deadline = Date.now() + (instant ? 15000 : 46000);
    for (const model of orderedToTry.slice(0, instant ? 2 : 3)) {
      const remaining = deadline - Date.now();
      if (remaining < 4500) break;
      const res = await requestGeminiModel(
        geminiKey,
        model,
        parts,
        expectJson,
        Math.min(hasImages ? 22000 : 28000, remaining),
        chatMessages,
        gemTemp
      );
      if (res.ok) return { data: res.data, model: `gemini/${res.model}`, usage: res.usage };
      errorLog.push(res.error);
    }
  }

  // 3. Groq dự phòng cuối cùng (chú ý giới hạn 8K TPM trên gói Free!)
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

  // Phân loại lỗi CHÍNH XÁC: tuyệt đối KHÔNG gắn nhầm 413 (Request Too Large) thành 429!
  const detail = errorLog.slice(0, 3).join(' | ');
  const isTooLarge = /\(413\)|request too large|context_length_exceeded/i.test(detail);
  const isOutOfCredits = /\(402\)|insufficient credits/i.test(detail);
  const isRateLimit = !isTooLarge && !isOutOfCredits && /\(429\)|rate.?limit|too many requests|requests per/i.test(detail);

  const err = new Error(
    isTooLarge
      ? `Gói tin vượt quá trần token của Groq Free (413 Request Too Large). Hãy thêm OPENROUTER_API_KEY trên Vercel để mở khóa 1.000.000 token không bao giờ lỗi 413! Chi tiết: ${detail}`
      : isOutOfCredits
      ? `Tài khoản AI trả phí tạm hết số dư (402). Chi tiết: ${detail}`
      : isRateLimit
      ? `AI đang chạm giới hạn tốc độ tạm thời (429). Chi tiết: ${detail}`
      : `Không gọi được AI. Chi tiết: ${detail}`
  );
  if (isTooLarge) err.statusCode = 413;
  else if (isOutOfCredits) err.statusCode = 402;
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

  // Health-check: mở https://lernplan-2028.vercel.app/api/gemini để kiểm tra OpenRouter + số dư credit!
  if (req.method === 'GET') {
    const orKey = (process.env.OPENROUTER_API_KEY || '').trim();
    const openaiKey = (process.env.OPENAI_API_KEY || '').trim();
    const dsKey = (process.env.DEEPSEEK_API_KEY || '').trim();
    const groqKey = (process.env.GROQ_API_KEY || '').trim();
    const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
    const t0 = Date.now();
    const report = {
      ok: false,
      version: 'v26-openrouter-3phase',
      activeEngine: null,
      openrouterConfigured: Boolean(orKey),
      openaiConfigured: Boolean(openaiKey),
      deepseekConfigured: Boolean(dsKey),
      groqConfigured: Boolean(groqKey),
      geminiConfigured: Boolean(geminiKey),
      latencyMs: null,
    };

    if (orKey) {
      let credits = null;
      try {
        const crRes = await fetch('https://openrouter.ai/api/v1/credits', {
          headers: { Authorization: `Bearer ${orKey}` },
        });
        if (crRes.ok) {
          const crJson = await crRes.json().catch(() => ({}));
          const total = Number(crJson?.data?.total_credits ?? 0);
          const used = Number(crJson?.data?.total_usage ?? 0);
          credits = {
            total_usd: Number(total.toFixed(4)),
            used_usd: Number(used.toFixed(4)),
            remaining_usd: Number((total - used).toFixed(4)),
          };
        }
      } catch {
        // ignore
      }
      const probe = await requestOpenRouterModel(orKey, OPENROUTER_FAST_MODELS[0], [{ text: 'Reply OK' }], false, {
        timeoutMs: 12000,
        maxTokens: 12,
        temperature: 0,
      });
      report.latencyMs = Date.now() - t0;
      report.openrouter = probe.ok
        ? {
            ok: true,
            visionModel: OPENROUTER_VISION_MODELS[0],
            strongModel: OPENROUTER_STRONG_MODELS[0],
            reasoningModel: OPENROUTER_REASONING_MODELS[0],
            fastPackModel: OPENROUTER_FAST_MODELS[0],
            credits,
            reply: probe.data,
          }
        : { ok: false, credits, error: probe.error };
      if (probe.ok) {
        report.ok = true;
        report.activeEngine = `openrouter (${OPENROUTER_STRONG_MODELS[0]} / ${OPENROUTER_REASONING_MODELS[0]})`;
      }
    }

    if (!report.ok && groqKey) {
      const liveGroqModels = await discoverGroqModels(groqKey, true);
      const groqRes = await callGroq({ parts: [{ text: 'Reply OK' }], expectJson: false, strictStrong: true });
      report.latencyMs = Date.now() - t0;
      report.groq = groqRes.ok
        ? { ok: true, model: groqRes.model, reply: groqRes.data, availableGroqModels: liveGroqModels }
        : { ok: false, errors: groqRes.errors, availableGroqModels: liveGroqModels };
      if (groqRes.ok) {
        report.ok = true;
        report.activeEngine = groqRes.model;
      }
    }

    if (!report.ok && geminiKey) {
      const probe = await requestGeminiModel(geminiKey, GEMINI_REASONING_MODELS[1], [{ text: 'Reply OK' }], false, 14000, null, 0.1);
      report.latencyMs = Date.now() - t0;
      report.gemini = { ok: probe.ok, model: GEMINI_REASONING_MODELS[1], reply: probe.ok ? probe.data : probe.error };
      if (probe.ok) {
        report.ok = true;
        report.activeEngine = `gemini/${GEMINI_REASONING_MODELS[1]}`;
      }
    }

    return res.status(200).json(report);
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  try {
    const bodyObj = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const { action, payload } = bodyObj;
    if (!action) {
      return res.status(400).json({ error: 'Thiếu tham số action.' });
    }

    const adminActions = [
      'ocr_pdf_page',
      'import_onenote',
      'audit_lesson_completeness',
      'fill_missing_sections',
      'generate_study_pack',
      'filter_pdf_pages',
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
    // PHA 1: OCR THUẦN NGUYÊN VĂN TỪNG TRANG (CHUẨN RECHNUNGSWESEN / LUẬT / CHỮ VIẾT TAY)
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
        maxTokens: 4500,
        temperature: 0.05,
      });
      const cleanedText = String(text || '').trim();
      const isEmpty = cleanedText === '[[EMPTY_PAGE]]' || cleanedText.length < 10;
      return res.status(200).json({
        data: {
          pageNum,
          text: isEmpty ? '' : cleanedText,
          isEmpty,
          _model: model || '',
          _usage: usage || null,
        },
      });
    }

    // =========================================================================
    // ACTION 0: LỌC TRANG NHÁP & GOM CHỦ ĐỀ (GIỮ LIỀN MẠCH TOÀN BÀI)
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
          if (trulyBlank) {
            return `[Trang ${p.pageNum}] (TRANG TRẮNG HOÀN TOÀN):\n(Trang giấy trắng hoàn toàn, không có chữ hay hình)`;
          }
          if (!textBody) {
            return `[Trang ${p.pageNum}] (TRANG CÓ NỘI DUNG / HÌNH ẢNH — OCR TẠM LỖI, BẮT BUỘC GIỮ LẠI TRONG "groups"!):\n(Trang có chữ/sơ đồ thực tế, gộp chung vào nhóm bài học liền kề theo đúng thứ tự trang!)`;
          }
          return `[Trang ${p.pageNum}] (${p.charCount || textBody.length} ký tự):\n${textBody.slice(0, 1400)}`;
        })
        .join('\n---\n');

      const prompt = `Du bist ein erfahrener IHK-Fachlehrer für "Veranstaltungskaufmann" (Deutsch + Vietnamesisch).
Ein Azubi hat Seiten aus OneNote als PDF ("${fileName}", ${pages.length} Seiten) exportiert. Alle Seiten wurden bereits per OCR vollständig ausgelesen.

DEINE AUFGABE — SORTIERE JEDE SEITE (1 bis ${pages.length}) PRÄZISE:
1. IMMER BEHALTEN (in "groups"): Jede Seite mit Theorie, Gesetzen, Tabellen, Formularen, Praxisfällen, Situationen, Rechenaufgaben, Buchungssätzen, T-Konten, Bilanz/GuV oder Handschrift-Lösungen.
2. NUR AUSSORTIEREN (in "skipped_pages"): AUSSCHLIESSLICH Seiten mit "TRANG TRẮNG HOÀN TOÀN" oder reine Termin-/Pausennotizen ohne Fachstoff.
3. OBERSTE GRUPPIERUNGSREGEL — ZUSAMMENGEHÖRIGE SEITEN NIEMALS AUSEINANDERREISSEN!
   - Gehören mehrere Seiten (z. B. Seite 1–6) zu derselben Situation, demselben Gesetzestext oder zur Folge Theorie → Aufgaben → Lösung -> IMMER genau 1 gemeinsames Paket (bis zu 10 Seiten)!
   - Hat das PDF insgesamt nur 1 bis 6 inhaltsvolle Seiten zu demselben Oberthema -> IMMER genau 1 Paket!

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
    {
      "pageNum": 3,
      "title_hint": "Mô tả ngắn trang bị bỏ",
      "reason_vn": "Lý do loại bỏ cụ thể"
    }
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
        ? `\n\nFACH-KONTEXT — BEREITS GELERNTE LEKTIONEN IM SELBEN FACH (NUR für sinnvolle Querverweise / Kontinuität bei Teil 1 ↔ Teil 2 oder verwandten §§ nutzen — KEINE erfundenen Fakten!):\n${String(
            relatedLessonsDigest
          ).slice(0, hasBigContext ? 3200 : 1200)}\n-> Wenn diese neue Lektion direkt auf eine frühere Lektion aufbaut (z. B. Teil 1 ↔ Teil 2, gleiche Formel, verwandter Paragraph), füge am Ende der passenden Sektion einen kurzen Querverweis ein: "**🔗 Verknüpfung:** ..." (in content_de) bzw. "**🔗 Liên kết bài liên quan:** ..." (in content_vn).`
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
  * **In "content_vn":** 1) 100% natürliche, fachlich exakte vietnamesische Übersetzung mit \`[Trang X]\`; 2) **Lời giáo viên (Hiểu bản chất & Mẹo thi IHK):** 2–3 sắc sảo giải thích bản chất & bẫy IHK.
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
          if (img?.base64) {
            parts.push({ inlineData: { mimeType: img.mimeType || 'image/jpeg', data: img.base64 } });
          }
        }
      }

      const isCalcLesson = isMathOrAccountingContent(rawText, targetSubjectName);
      const result = await callGemini({
        parts,
        expectJson: true,
        preferReasoning: isCalcLesson,
        strictStrong: true,
        maxTokens: hasBigContext ? 14000 : 8000,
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
    // ACTION 1C: KIỂM ĐẾM ĐỐI CHIẾU TỰ ĐỘNG (TỰ CO GIÃN TOKEN CHỐNG 413)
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
      // Nếu chạy OpenRouter/Gemini/OpenAI -> đọc trọn tới 24.000 ký tự không cắt cụt.
      // Nếu dự phòng Groq Free (8K TPM) -> tự co gọn dưới 8.000 ký tự (~2.600 token) để KHÔNG BAO GIỜ dính lỗi 413!
      const srcCap = hasBigContext ? 14000 : 4200;
      const curCap = hasBigContext ? 16000 : 4800;

      const hasSource = Boolean(sourceText && sourceText.trim().length >= 30);
      const prompt = `Du bist ein extrem strenger **IHK-Fachprüfer & Deutsch-Vietnamesisch-Fachlektor** für "Veranstaltungskaufmann".
Prüfe die ERSTELLTE LEKTION ("${lessonTitle}") gnadenlos auf **ALLE 6 QUALITÄTSKRITERIEN**:

1. **VOLLSTÄNDIGKEIT vs. ORIGINALMATERIAL**${hasSource ? '' : ' (Kein Originalmaterial angehängt — prüfe Punkte 2–6 streng!)'}:
   - Fehlt irgendein nummerierter Punkt, eine Tabelle, eine Aufgabe, eine Zusatzfrage oder eine nicht ausgefüllte Lücke ("(_____)", "Antwort:", "MERKE:")?
2. **FACH-, RECHTS-, STEUER- & RECHENKORREKTHEIT (KRITISCH!):**
   - Prüfe JEDE Zahl, JEDEN Paragraphen (§) und JEDE Formel!
   - Kritischer Fehler ("has_factual_or_translation_errors": true, "needs_full_rewrite": true) bei:
     * Erfundenen Zahlen/Freigrenzen (z. B. "5.000 € Jahreshonorar") oder falschen Paragraphen ("§ 8 EStG" statt AO).
     * Verwechslung von Freigrenze (250 € § 50a EStG) und Freibetrag; Vertauschung Leistungserbringer vs. Leistungsempfänger.
     * Falschen Aussagen zu Reisekosten-Belegen ("ohne Nachweis steuerfrei").
     * Rechenfehlern, Widersprüchen zwischen DE und VN, fehlendem Hinweis auf 5,5 % SolZ (15,825 %) bei § 50a Abs. 2 EStG, oder fehlerhaften Casio-Tastenfolgen.
3. **ÜBERSETZUNGSQUALITÄT (DE -> VN) & SPRACHTRENNUNG:**
   - Werbungskosten ≠ "chi phí quảng cáo", artistische ≠ "hài kịch", in Anspruch genommen ≠ "yêu cầu bồi thường".
   - Kein VN-Block im \`[DE]\`-Teil und keine deutschen Absätze im \`[VN]\`-Teil.
4. **SAUBERKEIT & KEINE DOPPELUNGEN:** Keine HTML-Tags (\`<u>\`, \`<br>\`), keine \`\`\`, kein OneNote-Kopf-Müll, keine doppelte "Ergänzung:".
5. **ENGLISCH-VERBOT:** Keine englischen Begriffe in Überschriften oder im \`[Diagramm JSON]\`.
6. **ANTI-TEXTWAND & ANTI-STUMMEL:** Keine seitenweisen irrelevanten Gesetzestexte (Wirtschaftszone/Festlandsockel/Meeresboden) und keine verdächtig kurzen 1–2-Abschnitt-Stummel.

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
  "critical_errors": [
    "Mô tả ngắn gọn, chính xác từng lỗi luật/toán/dịch/rác phát hiện được bằng tiếng Việt"
  ],
  "missing_items": [
    {
      "heading_de": "Name des fehlenden Punkts aus dem Original",
      "missing_details_vn": "Mô tả chính xác ý nào đang bị thiếu"
    }
  ],
  "summary_vn": "Đánh giá ngắn gọn 1 câu bằng tiếng Việt"
}`;

      const result = await callGemini({
        parts: [{ text: prompt }],
        expectJson: true,
        strictStrong: true,
        maxTokens: 2400,
        temperature: 0.05,
      });
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // ACTION 1D: VÁ BÙ PHẪU THUẬT CÁC Ý THIẾU (KÈM [Seite X] / [Trang X])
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
- Konkreter deutscher Fachtitel (NICHT den gesamten Lektionstitel wiederholen!).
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
      "video_keywords": [
        {"label": "Video giải thích ngắn", "query": "deutsche YouTube Suchanfrage"}
      ]
    }
  ]
}`;

      const isCalcFill = isMathOrAccountingContent(sourceText, lessonTitle);
      const result = await callGemini({
        parts: [{ text: prompt }],
        expectJson: true,
        preferReasoning: isCalcFill,
        strictStrong: true,
        maxTokens: 6000,
        temperature: isCalcFill ? 0.05 : 0.15,
      });
      if (result && Array.isArray(result.sections)) {
        sanitizeLessonObject(result);
      }
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // PHA 3: TẠO TRỌN BỘ LUYỆN TẬP (TỪ VỰNG + FLASHCARDS + TEST) — CHẠY TẦNG NHANH/SIÊU RẺ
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
      "options": [
        {"de": "Option A", "vn": "Dịch A"},
        {"de": "Option B", "vn": "Dịch B"},
        {"de": "Option C", "vn": "Dịch C"},
        {"de": "Option D", "vn": "Dịch D"}
      ],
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

      const result = await callGemini({
        parts: [{ text: prompt }],
        expectJson: true,
        fastPack: true,
        maxTokens: 7500,
      });
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // ACTION 2: NẠP ĐỀ THI CŨ (ALTKLAUSUREN)
    // =========================================================================
    if (action === 'import_exam_batch') {
      const { rawText = '', images = [], examTitle = '', startNumber = 1 } = payload || {};
      if (!rawText.trim() && (!Array.isArray(images) || images.length === 0)) {
        return res.status(400).json({ error: 'Vui lòng dán nội dung đề thi hoặc tải ảnh trang đề thi.' });
      }

      const prompt = `Du digitalisierst echte IHK-Altklausuren für den Beruf "Veranstaltungskaufmann" (Deutsch + Vietnamesisch).
Prüfung: "${examTitle}"
Startnummer der Aufgaben: ${startNumber}

AUFGABE:
Extrahiere JEDE Aufgabe aus dem Text / den angehängten Klausurseiten sauber und vollständig.
- Behalte Tabellen (als Markdown-Tabellen), Zahlen, Paragraphen und Situationsbeschreibungen exakt bei!
- Multiple-Choice -> q_type: "mc" mit options und correct_index.
- Offene Text-, Rechen- oder Zeichnungsaufgabe -> q_type: "essay" mit ausführlicher IHK-Musterlösung (inkl. Rechenweg UND bei Rechenaufgaben mit Casio fx-580VN X Tastenfolge in model_answer_vn!).
- Schätze realistische IHK-Punkte (5, 10, 15 oder 20) oder übernimm Originalpunkte.
- Übersetze jede Aufgabe klar ins Vietnamesische (question_vn).

ANTWORTE NUR ALS VALIDES JSON:
{
  "questions": [
    {
      "section_label": "Aufgabe ${startNumber} · Thema",
      "q_type": "essay",
      "points": 10,
      "question_de": "Vollständige Originalaufgabe",
      "question_vn": "Bản dịch tiếng Việt rõ ràng",
      "options": [],
      "correct_index": null,
      "model_answer_de": "Vollständige IHK-Musterlösung mit Rechenweg",
      "model_answer_vn": "Bài mẫu tiếng Việt",
      "explanation_de": "Prüferhinweis DE",
      "explanation_vn": "Lưu ý ăn điểm / bẫy đề IHK VN",
      "diagram_json": null
    }
  ]
}

${rawText.trim() ? `KLAUSUR-TEXT:\n${rawText.trim()}` : 'Lies alle Aufgaben vollständig aus den angehängten Prüfungsseiten aus.'}`;

      const parts = [{ text: prompt }];
      if (Array.isArray(images)) {
        for (const img of images.slice(0, 3)) {
          if (img?.base64) parts.push({ inlineData: { mimeType: img.mimeType || 'image/jpeg', data: img.base64 } });
        }
      }

      const isCalcExam = isMathOrAccountingContent(rawText, examTitle);
      const result = await callGemini({
        parts,
        expectJson: true,
        preferReasoning: isCalcExam,
        strictStrong: true,
        temperature: isCalcExam ? 0.05 : 0.15,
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
      if (!essays.length) {
        return res.status(200).json({ data: { results: [] } });
      }

      const transcribedEssays = [];
      for (let idx = 0; idx < essays.length; idx++) {
        const e = essays[idx];
        let handwrittenTranscript = '';
        if (e.image_base64) {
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

        transcribedEssays.push({
          index: idx + 1,
          question_id: e.question_id,
          question_de: e.question_de || '',
          model_answer_de: e.model_answer_de || '',
          typed_answer: e.user_answer || '(Không gõ chữ)',
          handwritten_transcript: handwrittenTranscript || null,
        });
      }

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
        parts: [{ text: gradingPrompt }],
        expectJson: true,
        preferReasoning: true,
        strictStrong: true,
        maxTokens: 6500,
        temperature: 0.05,
      });
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // ACTION 5: TRA TỪ ĐIỂN SIÊU TỐC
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

    // =========================================================================
    // ACTION 5B: DỊCH NHANH CÂU NGẮN
    // =========================================================================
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

    // =========================================================================
    // ACTIONS 6, 7, 8: TẠO THÊM FLASHCARDS / QUIZ / VOCAB (TẦNG NHANH/SIÊU RẺ)
    // =========================================================================
    if (action === 'generate_more_cards') {
      const { lessonTitle, sectionsText, existingFronts = [] } = payload || {};
      const prompt = `Erstelle 5 NEUE, prüfungsrelevante zweisprachige Flashcards (Deutsch + Vietnamesisch) für "${lessonTitle}".
Vermeide Duplikate zu: ${JSON.stringify(existingFronts)}.

Inhalt:
${String(sectionsText || '').slice(0, 12000)}

ANTWORTE NUR ALS VALIDES JSON:
{
  "flashcards": [
    {
      "category": "Fachbegriff",
      "front_de": "Begriff DE",
      "hint_vn": "Dịch đầy đủ mặt trước sang tiếng Việt",
      "back_de": "IHK-Definition DE",
      "back_vn": "Định nghĩa VN",
      "example_de": "Beispiel DE",
      "example_vn": "Ví dụ VN"
    }
  ]
}`;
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
{
  "quiz_questions": [
    {
      "q_type": "mc",
      "question_de": "Frage DE",
      "question_vn": "Câu hỏi VN",
      "options": [{"de":"A","vn":"A"},{"de":"B","vn":"B"},{"de":"C","vn":"C"},{"de":"D","vn":"D"}],
      "correct_index": 0,
      "explanation_de": "Erklärung DE",
      "explanation_vn": "Giải thích VN"
    },
    {
      "q_type": "essay",
      "question_de": "Praxisfall DE",
      "question_vn": "Tình huống VN",
      "model_answer_de": "Musterlösung DE",
      "model_answer_vn": "Bài mẫu VN",
      "explanation_de": "Hinweis DE",
      "explanation_vn": "Lưu ý VN"
    }
  ]
}`;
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
{
  "vocabularies": [
    {
      "word_de": "Grundform ohne Artikel",
      "article": "der",
      "plural": "die ...",
      "word_type": "Nomen",
      "meaning_vn": "Nghĩa tiếng Việt",
      "example_de": "Beispielsatz DE",
      "example_vn": "Dịch ví dụ VN",
      "grammar_note_vn": "Ghi chú ngữ pháp"
    }
  ]
}`;
      const result = await callGemini({ parts: [{ text: prompt }], expectJson: true, fastPack: true });
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // ACTION 9: GIA SƯ AI RIÊNG (LERNPLAN 2028 IHK TUTOR)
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
            {
              type: 'text',
              text: formattedUserText || 'Hãy đọc kỹ ảnh bài làm / tài liệu này và giải thích chi tiết từng bước.',
            },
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
        preferReasoning: isCalcChat,
        strictStrong: true,
        maxTokens: 3200,
        temperature: isCalcChat ? 0.08 : 0.28,
      });

      return res.status(200).json({
        data: {
          reply: String(replyText || '').trim(),
          _model: usedModel || '',
          _usage: usage || null,
        },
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
