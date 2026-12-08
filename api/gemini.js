const ADMIN_EMAIL = 'ngoctaixs@gmail.com';

// Groq: siêu tốc, miễn phí 1.000 - 14.400 lượt/ngày
// - INSTANT: dành riêng cho tra từ điển 1 từ (~150-300ms!)
const GROQ_INSTANT_MODELS = [
  'llama-3.1-8b-instant',
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'llama-3.3-70b-versatile',
];
// - STRONG LOCK (Miễn phí chất lượng cao nhất trên Groq): ưu tiên model lớn nhất (120B/70B/Qwen/Maverick) + tự dò live nếu Groq đổi tên model!
const GROQ_STRONG_MODELS = [
  'openai/gpt-oss-120b',
  'llama-3.3-70b-versatile',
  'qwen/qwen3-32b',
  'meta-llama/llama-4-maverick-17b-128e-instruct',
];
// - TEXT (Cho việc phụ như lọc trang PDF, trích thêm từ vựng/flashcard): ưu tiên model mạnh
const GROQ_TEXT_MODELS = [
  'llama-3.3-70b-versatile',
  'openai/gpt-oss-120b',
  'meta-llama/llama-4-maverick-17b-128e-instruct',
  'meta-llama/llama-4-scout-17b-16e-instruct',
];
// - PAID REASONING (Trả phí cực rẻ — CHỈ dùng cho Chấm bài tự luận & Bài toán Kế toán/Tài chính!)
const OPENAI_REASONING_MODELS = [
  'o4-mini',
  'gpt-4.1-mini',
];
const DEEPSEEK_REASONING_MODELS = [
  'deepseek-reasoner',
  'deepseek-chat',
];
const GROQ_VISION_MODELS = [
  'meta-llama/llama-4-maverick-17b-128e-instruct',
  'meta-llama/llama-4-scout-17b-16e-instruct',
];

// Gemini STRONG (CHỈ dùng bản Pro & Full Flash đời mới — TUYỆT ĐỐI CẤM bản flash-lite yếu cho chấm bài/soạn bài/vá bài!)
const GEMINI_REASONING_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.7-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-2.5-pro',
  'gemini-3.1-pro-preview',
  'gemini-pro-latest',
  'gemini-flash-latest',
];
// Gemini VISION (Đọc OCR ảnh PDF / chữ viết tay siêu chuẩn & nhanh — tránh treo 504!)
const GEMINI_VISION_MODELS = [
  'gemini-3.5-flash',
  'gemini-3.6-flash',
  'gemini-3.7-flash',
  'gemini-3.8-flash',
  'gemini-flash-latest',
  'gemini-3.5-flash-lite',
];
// Gemini LITE (CHỈ dùng cho tra từ điển 1 từ siêu tốc instant=true hoặc tác vụ phụ)
const GEMINI_LITE_MODELS = [
  'gemini-3.5-flash',
  'gemini-flash-latest',
  'gemini-3.5-flash-lite',
  'gemini-flash-lite-latest',
];

let cachedGeminiModels = { models: null, at: 0 };
let cachedGroqModels = { models: null, at: 0 };
let groqVisionUnavailableUntil = 0;
const modelCooldown = new Map();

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
  let text = raw.trim();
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

// =============================================================================
// BỘ LÀM SẠCH OUTPUT MÁY CHỦ (GỠ THẺ HTML <u>, RÁC ONENOTE, CODE FENCE ```, LẪN NGÔN NGỮ)
// =============================================================================
function sanitizeSectionMarkdown(raw = '', { isGerman = false } = {}) {
  let s = String(raw || '');
  if (!s.trim()) return '';

  // 1. Gỡ thẻ HTML thô lọt từ OCR/AI (<u>, <br>, <b>, <i>)
  s = s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?u>/gi, '**')
    .replace(/<\/?(?:b|strong)>/gi, '**')
    .replace(/<\/?(?:i|em)>/gi, '*')
    .replace(/<\/?p>/gi, '\n');

  // 2. Gỡ khung ```text / ``` bị render lỗi -> giữ nguyên nội dung phím bên trong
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

  // 3. Lọc từng dòng rác đầu trang OneNote (Logo trường, Datum: ___, ngày giờ xuất OneNote, tên file .pdf thô)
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

  // 4. Nếu AI lỡ nhồi khối "Übersetzung (Vietnamese):" vào trong content_de -> cắt bỏ phần bị lặp tiếng Việt
  if (isGerman) {
    const vnLeakIdx = lines.findIndex((ln) =>
      /^\s*(?:#{1,4}\s*)?(?:\*\*)?(?:Übersetzung\s*\(Vietnamese\)|Bản\s+dịch\s+tiếng\s+Việt|Giải\s+đáp\s+chi\s+tiết\s*\(|Công\s+thức\s*:)/i.test(ln)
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
          heading_de: sanitizeSectionMarkdown(sec.heading_de || '', { isGerman: true }).replace(/^\*\*|\*\*$/g, '').trim(),
          heading_vn: sanitizeSectionMarkdown(sec.heading_vn || '', { isGerman: false }).replace(/^\*\*|\*\*$/g, '').trim(),
          content_de: sanitizeSectionMarkdown(sec.content_de || '', { isGerman: true }),
          content_vn: sanitizeSectionMarkdown(sec.content_vn || '', { isGerman: false }),
        };
      })
      .filter((sec) => sec && (sec.content_de || sec.content_vn));
  }
  return les;
}

// BỘ QUY TẮC VÀNG CHỐNG DỊCH SAI LUẬT/THUẾ ĐỨC & CHỐNG BỊA SỐ (DÙNG CHUNG CHO SOẠN BÀI, KIỂM ĐỊNH & VÁ BÀI)
const IHK_GERMAN_LAW_ACCURACY_RULES = `VERBINDLICHE IHK-FACH-, STEUER-, RECHTS- & ÜBERSETZUNGSREGELN (NULL FEHLER!):
1. **NULL HALLUZINATION — KEINE ERFUNDENEN ZAHLEN ODER PARAGRAPHEN:**
   - Erfinde NIEMALS Beträge, Freigrenzen (z. B. NIEMALS "5.000 € Jahreshonorar"!), fiktive Beispiel-Honorare oder falsche Paragraphen (z. B. Wohnsitz = § 8 AO, gewöhnlicher Aufenthalt = § 9 AO — NIEMALS "§ 8 EStG"!).
   - Arbeite AUSSCHLIESSLICH mit den echten Zahlen/Fakten aus dem Originaldokument und geltendem deutschem Recht (BGB, HGB, EStG, UStG, KSVG, UrhG, VStättV).
   - Wenn das Lehrer-Arbeitsblatt offensichtlich einen Tippfehler in der Absatznummer hat (z. B. "(4)" statt "(5)" oder "(5)" statt "(2)" bei § 50a EStG), übernimm den Inhalt fachlich korrekt und füge in Klammern einen kurzen Hinweis ein (z. B. "[Lưu ý: phiếu gốc in nhầm số khoản — đúng theo luật là § 50a Abs. ... EStG]").
   - Wenn das Arbeitsblatt gezielte Lücken hat (z. B. "(_________) Der Steuerabzug beträgt 15 Prozent" oder leere Felder "Antwort:" / "MERKE:"), FÜLLE diese Lücken fachlich korrekt aus (z. B. **Brutto-/Pauschalbesteuerung** bei § 50a Abs. 2, **Nettobesteuerung** bei § 50a Abs. 3)!
2. **KRITISCHE DEUTSCHE STEUER-/RECHTSBEGRIFFE & ÜBERSETZUNGSFALLEN (IMMER KORREKT!):**
   - **Werbungskosten** (§ 9 EStG) = *chi phí nghề nghiệp / chi phí phát sinh trực tiếp để tạo ra thu nhập* — **NIEMALS** "chi phí quảng cáo" (das wäre Werbekosten)!
   - **artistische Darbietungen** = *biểu diễn xiếc / tạp kỹ / nhào lộn* — **NIEMALS** "hài kịch"!
   - **Rollen bei § 50a EStG (Ausländersteuer) — NIEMALS VERTAUSCHEN:**
     * Ausländischer Künstler / Band = **Leistungserbringer** = **Gläubiger der Vergütung** = **Steuerschuldner** (người chịu thuế).
     * Deutscher Veranstalter / Eventagentur = **Leistungsempfänger** = **Schuldner der Vergütung** = **Auftraggeber** (NIEMALS "Arbeitgeber" bei selbstständigen Künstlern!) = verpflichtet zu Steuerabzug, Anmeldung & Abführung ans **Bundeszentralamt für Steuern (BZSt)** bis zum 10. des Folgemonats nach Quartalsende und **haftet** (§ 50a Abs. 5 S. 4 EStG).
   - **"Der Steuerschuldner kann in Anspruch genommen werden..."** = *Chính người chịu thuế (nghệ sĩ) vẫn có thể bị cơ quan thuế (BZSt/Finanzamt) truy thu trực tiếp nếu bên trả thù lao không khấu trừ đúng quy định* — **NIEMALS** "người nhận thù lao yêu cầu bồi thường"!
   - **Freigrenze vs. Freibetrag (KRITISCH!):**
     * **250,00 € je Darbietung** (§ 50a Abs. 2 S. 3 EStG) ist eine **Freigrenze** (NIEMALS "Steuerfreibetrag" nennen!): Bis 250,00 € = 0 € Steuer; ab 250,01 € wird **100 % des gesamten Honorars** besteuert — die 250 € werden NIEMALS abgezogen!
   - **Ausländersteuer-Satz (§ 50a Abs. 2 EStG) & Solidaritätszuschlag (5,5 %):**
     * Bei **Bruttohonorarvereinbarung** (Honorar = 100 %): Reiner ESt-Abzug = **15 %**; inkl. **5,5 % Solidaritätszuschlag** auf die ESt ergibt sich der IHK-Gesamtabzug von **15,825 %** ($15\% \times 1{,}055$). Zeige bei Rechenaufgaben zu § 50a Abs. 2 EStG IMMER klar **beide Werte**: ESt 15 % UND Gesamtsteuer inkl. 5,5 % SolZ (15,825 %), damit der Schüler für beide Bewertungsschemata (Schule/IHK) vorbereitet ist!
     * Bei **Nettohonorarvereinbarung** (Veranstalter übernimmt die Steuer zusätzlich): Hochrechnung ($\div 0{,}85$ bzw. $\div 0{,}84175$ inkl. SolZ -> 18,80 % vom Nettohonorar).
   - **Reisekosten (§ 50a Abs. 2 S. 2 EStG):**
     * Vom Veranstalter übernommene oder erstattete Fahrt- und Übernachtungskosten gehören NICHT zu den steuerpflichtigen Einnahmen, **sofern sie die tatsächlichen Kosten nicht übersteigen UND durch Belege/Nachweise belegt sind**! NIEMALS behaupten, dass Kosten "ohne Nachweis steuerfrei" seien!
3. **SAUBERE TRENNUNG, NULL MÜLL & KEIN FAKE-CASIO:**
   - **KEIN OneNote-Kopf-Müll:** Ignoriere komplett Schullogos ("[Logo: ...]"), "Staatliche Berufsschule...", leere "Datum: ___"-Zeilen, Export-Zeitstempel ("Mittwoch, 13. November...") und rohe Dateinamen ("3.3 S_ASt_...").
   - **KEINE HTML-Tags** (NIEMALS \`<u>\`, \`<br>\`) und **KEINE dreifachen Backticks** (\`\`\`\`) im Text!
   - **STRIKTE SPRACHTRENNUNG:**
     * \`content_de\`: **100 % NUR DEUTSCH** — NIEMALS vietnamesische Übersetzungsblöcke ("Übersetzung (Vietnamese):") in \`content_de\`!
     * \`content_vn\`: **100 % VIETNAMESISCH** (nur wichtige deutsche IHK-Fachbegriffe fett markieren) — NIEMALS ganze deutsche Absätze oder deutsche "Lời giáo viên"-Texte in \`content_vn\`!
   - **KEINE DOPPELUNGEN:** Gib die Original-Situation nur EINMAL sauber wieder — wiederhole sie nicht in mehreren Abschnitten.
   - **CASIO fx-580VN X NUR BEI ECHTEN RECHENAUFGABEN:** Zeige Casio-Tastenfolgen NUR bei echten Berechnungen (Prozent, Brutto/Netto, Steuern, KSK, Break-even, Kalkulation, Bilanzkennzahlen) als Inline-Backticks wie \`[ 20000 ] [ × ] [ 0.15825 ] [ = ]\`. Bei reinen Rechts-/Theoriefragen oder trivialem "0 €" KEIN Casio-Block (und NIEMALS die Bruchtaste \`[ ■/□ ]\` für eine Subtraktion missbrauchen!).
   - **SAUBERES LaTeX:** Vietnamesische Wörter in LaTeX IMMER in \`\\text{...}\` setzen (z. B. \`$$\\text{Thuế} = \\text{Thù lao gộp} \\times 15{,}825\\%$$\`), damit Wörter nicht zusammenkleben.
4. **ANTI-TEXTWAND & ANTI-ABBRUCH (KEINE GESETZES-BLEIWÜSTEN, KEINE KURZEN STUMMEL-LEKTIONEN!):**
   - **GESETZESTEXTE SINNVOLL VERDICHTEN (SEHR WICHTIG!):**
     * Kopiere oder erfinde NIEMALS seitenlange irrelevante Gesetzestext-Passagen aus dem Gedächtnis oder aus rohen Gesetzes-Ausdrucken (z. B. NIEMALS "Wirtschaftszone", "Festlandsockel", "Meeresboden", "künstliche Inseln", Diplomaten-Sonderregeln in § 1 Abs. 2/3 EStG oder seitenlange Behörden-Verfahrensabsätze, die für Veranstaltungskaufleute völlig irrelevant sind!).
     * Wenn die Vorlage einen langen, ungekürzten Gesetzestext enthält, **destilliere** ihn auf die **100 % IHK-prüfungsrelevanten Kernregeln** (Definition, Voraussetzungen, Ausnahmen, Prozentsätze, Fristen, genaue §-Angaben) in klaren Stichpunkten oder einer kompakten Tabelle!
     * **Richtwert pro Abschnitt:** Jeder Abschnitt bleibt klar lesbar (ca. 120–420 Wörter pro Sprache, NIEMALS eine 2.000-Wörter-Textwand in einem Abschnitt!).
   - **KEINE STUMMEL-LEKTIONEN:** Umgekehrt darfst du NIEMALS echte Lerninhalte, Praxisbeispiele, Situationen oder Aufgaben überspringen oder auf 1–2 dürre Sätze eindampfen. Jede Lektion muss alle echten Themenpunkte & Aufgaben des Dokuments vollständig, ausgewogen und prüfungsreif (3 bis 8 saubere Abschnitte) abdecken!`;

// =============================================================================
// GROQ ENGINE (Bỏ qua gọi list-models lúc khởi động để giảm độ trễ xuống tối thiểu)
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

  // Reasoning models trên Groq (gpt-oss-120b, qwen3...) dùng chung quỹ max_tokens cho cả bước suy luận lẫn JSON -> cộng dư 4500 token để không bị cắt ngang bài!
  const isGroqReasoningModel = /gpt-oss|qwen3|deepseek-r1|kimi/i.test(model);
  const initialMaxTokens =
    isGroqReasoningModel && maxTokens >= 3500 ? Math.min(16000, maxTokens + 4500) : maxTokens;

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
    return { ok: false, error: `[Groq/${model}] Lỗi mạng/timeout: ${netErr.message}` };
  }

  if (!res.ok && res.status === 400 && initialMaxTokens > maxTokens && /max_tokens|max_completion_tokens|context|exceeds/i.test(data?.error?.message || '')) {
    const retryTok = await attempt(expectJson, maxTokens);
    if (retryTok.netErr) {
      return { ok: false, error: `[Groq/${model}] Lỗi mạng/timeout: ${retryTok.netErr.message}` };
    }
    res = retryTok.res;
    data = retryTok.data;
  }

  if (!res.ok && res.status === 400 && expectJson && /json|response_format/i.test(data?.error?.message || '')) {
    const retry = await attempt(false, maxTokens);
    if (retry.netErr) {
      return { ok: false, error: `[Groq/${model}] Lỗi mạng/timeout: ${retry.netErr.message}` };
    }
    res = retry.res;
    data = retry.data;
  }

  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    if (res.status === 404) modelCooldown.set(`groq:${model}`, Date.now() + 30 * 60 * 1000);
    else if (res.status === 429) modelCooldown.set(`groq:${model}`, Date.now() + 2 * 60 * 1000);
    else if (res.status === 503) modelCooldown.set(`groq:${model}`, Date.now() + 30 * 1000);
    return { ok: false, error: `[Groq/${model}] (${res.status}): ${msg}` };
  }

  const text = (data?.choices?.[0]?.message?.content || '').trim();
  if (!text) {
    return { ok: false, error: `[Groq/${model}] Trả về nội dung trống.` };
  }

  if (!expectJson) return { ok: true, data: text, model: `groq/${model}` };

  try {
    return { ok: true, data: JSON.parse(cleanJsonString(text)), model: `groq/${model}` };
  } catch {
    return { ok: false, error: `[Groq/${model}] JSON chưa chuẩn hoặc bị cắt.` };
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
    if (/70b|versatile|maverick/i.test(lo)) return 90;
    if (/qwen|32b|27b|compound/i.test(lo)) return 80;
    if (/20b|17b|scout/i.test(lo)) return 60;
    if (/8b|instant|3b|1b/i.test(lo)) return 10;
    return 50;
  };

  let candidates = [...clean].sort((a, b) => scoreStrong(b) - scoreStrong(a));
  if (strictStrong) {
    // Khóa chất lượng: bỏ model siêu nhỏ 8B/instant nếu tài khoản có model lớn hơn
    const bigOnes = candidates.filter((m) => scoreStrong(m) >= 60);
    if (bigOnes.length > 0) candidates = bigOnes;
  }
  return candidates;
}

async function callGroq({
  parts = [],
  chatMessages = null,
  expectJson = true,
  preferReasoning = false,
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
  // Nếu đã biết tài khoản Groq không có model Vision -> bỏ qua ngay (0ms), đẩy thẳng sang Gemini Flash Vision!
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
    timeoutMs: instant ? 10000 : 48000,
    maxTokens: instant ? Math.min(maxTokens, 750) : maxTokens,
    temperature: temperature !== null ? temperature : instant ? 0.1 : strictStrong ? 0.1 : 0.25,
    chatMessages,
  };

  const errors = [];
  const tried = new Set();
  const limitPrimary = strictStrong && !hasImages ? 2 : 3;

  // 1. Gọi thẳng danh sách model ưu tiên (0ms trễ tìm model!)
  for (const model of primaryOrder.slice(0, limitPrimary)) {
    tried.add(model);
    const res = await requestGroqModel(groqKey, model, parts, expectJson, reqOpts);
    if (res.ok) return { ok: true, data: res.data, model: res.model };
    errors.push(res.error);
  }

  // 2. Nếu bị 404 (Groq đổi ID model hoặc tài khoản mới chỉ mở một số model nhất định) -> TỰ DÒ LIVE danh sách model thật của key!
  const hit404 = errors.some((e) => /\(404\)|does not exist|do not have access/i.test(e));
  let discovered = [];
  if (hit404 || (!hasImages && !instant && !strictStrong)) {
    discovered = await discoverGroqModels(groqKey, hit404);
    const ranked = rankDiscoveredGroqModels(
      discovered.filter((m) => !tried.has(m)),
      { strictStrong, hasImages, instant }
    );
    if (hasImages && ranked.length === 0) {
      groqVisionUnavailableUntil = Date.now() + 30 * 60 * 1000;
    }
    for (const model of ranked.slice(0, 3)) {
      const res = await requestGroqModel(groqKey, model, parts, expectJson, reqOpts);
      if (res.ok) return { ok: true, data: res.data, model: res.model };
      errors.push(res.error);
    }
  }

  return { ok: false, errors, availableModels: discovered };
}

// =============================================================================
// GEMINI ENGINE (DỰ PHÒNG)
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
      /embedding|imagen|image|veo|tts|audio|robotics|omni|live|computer-use|deep-research|aqa|bison|gecko|learnlm|nano|thinking-exp|gemini-2\.5-flash$|gemini-2\.0/i;

    const allNames = (data.models || [])
      .filter(
        (m) =>
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes('generateContent') &&
          typeof m.name === 'string' &&
          !blockedPattern.test(m.name.replace(/^models\//, ''))
      )
      .map((m) => m.name.replace(/^models\//, ''));

    const geminiLite = allNames.filter((n) => /^gemini/i.test(n) && /lite/i.test(n));
    const geminiFlash = allNames.filter((n) => /^gemini/i.test(n) && /flash/i.test(n) && !/lite/i.test(n));
    const gemmaBig = allNames
      .filter((n) => /^gemma-3-(27b|12b)/i.test(n))
      .sort((a, b) => (b.includes('27b') ? 1 : 0) - (a.includes('27b') ? 1 : 0));
    const geminiOther = allNames.filter((n) => /^gemini/i.test(n) && !/flash/i.test(n));

    const ordered = Array.from(new Set([...geminiLite, ...geminiFlash, ...gemmaBig, ...geminiOther]));
    cachedGeminiModels = { models: ordered, at: now };
    return ordered;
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
          if (match) {
            parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
          }
        } else if (item.text) {
          parts.push({ text: item.text });
        }
      }
    } else if (typeof m.content === 'string' && m.content.trim()) {
      parts.push({ text: m.content });
    }
    if (parts.length > 0) {
      contents.push({ role, parts });
    }
  }

  if (systemText) {
    if (isGemma && contents.length > 0 && contents[0].role === 'user') {
      contents[0].parts.unshift({ text: `[SYSTEM INSTRUCTION]\n${systemText}\n\n` });
      return { contents };
    }
    return {
      systemInstruction: { parts: [{ text: systemText }] },
      contents,
    };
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
      headers: {
        'Content-Type': 'application/json',
        'X-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (netErr) {
    clearTimeout(timer);
    return {
      ok: false,
      status: 0,
      error: `[${model}] Lỗi mạng/timeout: ${netErr.message}`,
    };
  }
  clearTimeout(timer);

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const msg = data?.error?.message || `HTTP ${response.status}`;
    if (response.status === 404) {
      modelCooldown.set(model, Date.now() + 30 * 60 * 1000);
    } else if (response.status === 429) {
      modelCooldown.set(model, Date.now() + 5 * 60 * 1000);
    } else if (response.status === 503) {
      modelCooldown.set(model, Date.now() + 45 * 1000);
    }
    return { ok: false, status: response.status, error: `[${model}] (${response.status}): ${msg}` };
  }

  const text = data?.candidates?.[0]?.content?.parts
    ?.map((p) => p.text || '')
    .join('')
    .trim();

  if (!text) {
    return { ok: false, status: 200, error: `[${model}] Trả về nội dung trống.` };
  }

  if (!expectJson) {
    return { ok: true, data: text, model };
  }

  try {
    return { ok: true, data: JSON.parse(cleanJsonString(text)), model };
  } catch {
    return { ok: false, status: 200, error: `[${model}] JSON chưa chuẩn hoặc bị cắt.` };
  }
}


// =============================================================================
// BỘ NHẬN DIỆN THÔNG MINH: CHỈ BẬT AI TRẢ PHÍ KHI BÀI CÓ TÍNH TOÁN / KẾ TOÁN / TÀI CHÍNH
// (Tiết kiệm 70-80% chi phí — 5€ dùng thoải mái cả nửa năm đến 1 năm!)
// =============================================================================
function isMathOrAccountingContent(text = '', subjectHint = '') {
  const sub = String(subjectHint || '').toLowerCase();
  const body = String(text || '');
  // Môn Kế toán (RW) hoặc Đầu tư & Tài chính (IuF) -> luôn ưu tiên AI Reasoning tính chuẩn tuyệt đối
  if (/\b(rw|rechnungswesen|iuf|investition|finanzierung|buchführung|kostenrechnung|kalkulation)\b/i.test(sub)) {
    return true;
  }
  const strongAccountingRe =
    /\b(bilanz|guv|t-konto|t-konten|buchungssatz|buchungssätze|soll\s+an\s+haben|deckungsgrad|anlagendeckung|liquidität|cash\s*ratio|quick\s*ratio|rentabilität|deckungsbeitrag|break-even|gewinnrücklage|abschreibung|afa|umsatzsteuer|vorsteuer|ausländersteuer|§\s*50a|steuerabzug|solidaritätszuschlag|pauschalbesteuerung|bruttohonorar|nettohonorar|freigrenze|dreisatz|zinsrechnung|tilgung|bemessungsgrundlage|verwerterabgabe|bundeszuschuss|handelskalkulation|zuschlagskalkulation|preiselastizität|terminplanung|netzplan)\b/i;
  if (strongAccountingRe.test(body)) {
    return true;
  }
  const calcTaskRe = /\b(berechnen\s+sie|ermitteln\s+sie|rechenweg|formel|casio|t-konto|saldo|netto|brutto|prozent|€|eur)\b/i;
  const numberMatches = body.match(/\d[\d.,]*\s*(?:€|%|mio\.?|tsd\.?|stk\.?|stück)/gi) || [];
  return calcTaskRe.test(body) && numberMatches.length >= 2;
}

// =============================================================================
// PAID ENGINE 1: OPENAI (o4-mini / gpt-4.1-mini) — CHUẨN TOÁN & KẾ TOÁN IHK ĐỨC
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
      // Reasoning tokens của o4-mini tính chung vào max_completion_tokens -> cộng dư 4500 token để không bị cắt JSON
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
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${openaiKey}`,
        },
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
  if (netErr) {
    return { ok: false, error: `[OpenAI/${model}] Lỗi mạng/timeout: ${netErr.message}` };
  }

  if (!res.ok && res.status === 400 && expectJson && /json|response_format|reasoning_effort/i.test(data?.error?.message || '')) {
    const retry = await attempt(false);
    if (retry.netErr) {
      return { ok: false, error: `[OpenAI/${model}] Lỗi mạng/timeout: ${retry.netErr.message}` };
    }
    res = retry.res;
    data = retry.data;
  }

  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    if (res.status === 404) modelCooldown.set(`openai:${model}`, Date.now() + 30 * 60 * 1000);
    else if (res.status === 429) modelCooldown.set(`openai:${model}`, Date.now() + 2 * 60 * 1000);
    else if (res.status === 401 || res.status === 402) modelCooldown.set(`openai:${model}`, Date.now() + 10 * 60 * 1000);
    return { ok: false, error: `[OpenAI/${model}] (${res.status}): ${msg}` };
  }

  const text = (data?.choices?.[0]?.message?.content || '').trim();
  if (!text) {
    return { ok: false, error: `[OpenAI/${model}] Trả về nội dung trống.` };
  }
  if (!expectJson) return { ok: true, data: text, model: `openai/${model}` };

  try {
    return { ok: true, data: JSON.parse(cleanJsonString(text)), model: `openai/${model}` };
  } catch {
    return { ok: false, error: `[OpenAI/${model}] JSON chưa chuẩn hoặc bị cắt.` };
  }
}

async function callOpenAI({ parts = [], chatMessages = null, expectJson = true, maxTokens = 8000, temperature = 0.2 }) {
  const openaiKey = (process.env.OPENAI_API_KEY || '').trim();
  if (!openaiKey) return { ok: false, errors: [] };

  const now = Date.now();
  const ready = OPENAI_REASONING_MODELS.filter((m) => (modelCooldown.get(`openai:${m}`) || 0) <= now);
  const cooling = OPENAI_REASONING_MODELS.filter((m) => (modelCooldown.get(`openai:${m}`) || 0) > now);
  const order = [...ready, ...cooling];

  const errors = [];
  for (const model of order) {
    const res = await requestOpenAIModel(openaiKey, model, parts, expectJson, {
      timeoutMs: 52000,
      maxTokens,
      temperature: temperature !== null ? temperature : 0.2,
      chatMessages,
    });
    if (res.ok) return { ok: true, data: res.data, model: res.model };
    errors.push(res.error);
  }
  return { ok: false, errors };
}

// =============================================================================
// PAID ENGINE 2 (TÙY CHỌN): DEEPSEEK (deepseek-reasoner / deepseek-chat)
// =============================================================================
function flattenChatForDeepSeek(messages) {
  // DeepSeek chỉ nhận text thuần (không nhận image_url) và tránh 2 tin cùng role liên tiếp
  const out = [];
  for (const m of messages) {
    let text = '';
    if (Array.isArray(m.content)) {
      text = m.content.map((c) => (c.type === 'text' ? c.text || '' : '[Ảnh đính kèm]')).join('\n').trim();
    } else {
      text = String(m.content || '').trim();
    }
    if (!text) continue;
    if (out.length > 0 && out[out.length - 1].role === m.role) {
      out[out.length - 1].content += `\n\n${text}`;
    } else {
      out.push({ role: m.role, content: text });
    }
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
    const body = {
      model,
      messages,
      max_tokens: Math.min(8000, maxTokens),
      ...(!isReasoner ? { temperature } : {}),
      ...(expectJson && !isReasoner ? { response_format: { type: 'json_object' } } : {}),
    };
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${dsKey}`,
      },
      body: JSON.stringify(body),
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
    if (!text) return { ok: false, error: `[DeepSeek/${model}] Trả về nội dung trống.` };
    if (!expectJson) return { ok: true, data: text, model: `deepseek/${model}` };
    try {
      return { ok: true, data: JSON.parse(cleanJsonString(text)), model: `deepseek/${model}` };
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

  const hasImagesInParts = Array.isArray(parts) && parts.some((p) => p.inlineData?.data);
  const hasImagesInChat =
    Array.isArray(chatMessages) &&
    chatMessages.some((m) => Array.isArray(m.content) && m.content.some((c) => c.type === 'image_url'));
  if (hasImagesInParts || hasImagesInChat) {
    // DeepSeek text API không hỗ trợ đọc ảnh trực tiếp -> nhường OpenAI hoặc Groq Vision
    return { ok: false, errors: [] };
  }

  const now = Date.now();
  const ready = DEEPSEEK_REASONING_MODELS.filter((m) => (modelCooldown.get(`ds:${m}`) || 0) <= now);
  const cooling = DEEPSEEK_REASONING_MODELS.filter((m) => (modelCooldown.get(`ds:${m}`) || 0) > now);
  const order = [...ready, ...cooling];

  const errors = [];
  for (const model of order) {
    const res = await requestDeepSeekModel(dsKey, model, parts, expectJson, {
      timeoutMs: 52000,
      maxTokens,
      temperature: temperature !== null ? temperature : 0.2,
      chatMessages,
    });
    if (res.ok) return { ok: true, data: res.data, model: res.model };
    errors.push(res.error);
  }
  return { ok: false, errors };
}

function attachModelMeta(data, modelName) {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return { ...data, _model: modelName || '' };
  }
  return data;
}

async function callGeminiWithMeta({
  parts = [],
  chatMessages = null,
  expectJson = true,
  preferReasoning = false,
  strictStrong = false,
  instant = false,
  maxTokens = 8000,
  temperature = null,
}) {
  const openaiKey = (process.env.OPENAI_API_KEY || '').trim();
  const dsKey = (process.env.DEEPSEEK_API_KEY || '').trim();
  const groqKey = (process.env.GROQ_API_KEY || '').trim();
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  const errorLog = [];

  if (!openaiKey && !dsKey && !groqKey && !geminiKey) {
    throw new Error('Thiếu API Key trên Vercel (cần ít nhất GROQ_API_KEY, OPENAI_API_KEY hoặc DEEPSEEK_API_KEY).');
  }

  // 0. NẾU ĐÃ GẮN KEY TRẢ PHÍ (OpenAI/DeepSeek) VÀ LÀ TÁC VỤ KHÓ -> CHẠY THẲNG REASONING!
  if (preferReasoning && !instant) {
    if (openaiKey) {
      const oaiRes = await callOpenAI({ parts, chatMessages, expectJson, maxTokens, temperature });
      if (oaiRes.ok) return { data: oaiRes.data, model: oaiRes.model };
      errorLog.push(...oaiRes.errors);
    }
    if (dsKey) {
      const dsRes = await callDeepSeek({ parts, chatMessages, expectJson, maxTokens, temperature });
      if (dsRes.ok) return { data: dsRes.data, model: dsRes.model };
      errorLog.push(...dsRes.errors);
    }
  }

  // 1. Groq MIỄN PHÍ (Khi strictStrong = true: KHÓA CỨNG chỉ chạy Llama 3.3 70B, không tụt xuống 17B/8B!)
  if (groqKey) {
    const groqRes = await callGroq({
      parts,
      chatMessages,
      expectJson,
      preferReasoning,
      strictStrong,
      instant,
      maxTokens,
      temperature,
    });
    if (groqRes.ok) return { data: groqRes.data, model: groqRes.model };
    errorLog.push(...groqRes.errors);
  }

  // 2. Nếu Groq quá tải tạm thời & có gắn OpenAI/DeepSeek -> dùng làm phao cứu sinh chất lượng cao
  if (!instant && !preferReasoning) {
    if (openaiKey) {
      const oaiRes = await callOpenAI({ parts, chatMessages, expectJson, maxTokens, temperature });
      if (oaiRes.ok) return { data: oaiRes.data, model: oaiRes.model };
      errorLog.push(...oaiRes.errors);
    }
    if (dsKey) {
      const dsRes = await callDeepSeek({ parts, chatMessages, expectJson, maxTokens, temperature });
      if (dsRes.ok) return { data: dsRes.data, model: dsRes.model };
      errorLog.push(...dsRes.errors);
    }
  }

  // 3. Dự phòng thông minh sang Gemini (Bản Vision nhanh cho ảnh, bản Full Flash/Pro cho chữ — tổng thời gian luôn < 48s để KHÔNG BAO GIỜ dính HTTP 504!)
  if (geminiKey) {
    const hasImagesInParts = Array.isArray(parts) && parts.some((p) => p.inlineData?.data);
    const hasImagesInChat =
      Array.isArray(chatMessages) &&
      chatMessages.some((m) => Array.isArray(m.content) && m.content.some((c) => c.type === 'image_url'));
    const hasImages = hasImagesInParts || hasImagesInChat;

    const useStrongGemini = strictStrong || preferReasoning;
    const preferred = hasImages
      ? GEMINI_VISION_MODELS
      : useStrongGemini
      ? GEMINI_REASONING_MODELS
      : GEMINI_LITE_MODELS;
    const now = Date.now();
    const readyNow = preferred.filter((m) => (modelCooldown.get(m) || 0) <= now);
    const coolingDown = preferred.filter((m) => (modelCooldown.get(m) || 0) > now);
    const orderedToTry = [...readyNow, ...coolingDown];

    const gemTemp = temperature !== null ? temperature : instant ? 0.1 : useStrongGemini ? 0.1 : 0.25;
    const deadline = Date.now() + (instant ? 15000 : 46000);
    const maxTries = instant ? 2 : hasImages ? 3 : 4;

    for (const model of orderedToTry.slice(0, maxTries)) {
      const remaining = deadline - Date.now();
      if (remaining < 4500) break;
      const perAttemptMs = instant
        ? Math.min(10000, remaining)
        : hasImages
        ? Math.min(20000, remaining)
        : Math.min(26000, remaining);

      const res = await requestGeminiModel(
        geminiKey,
        model,
        parts,
        expectJson,
        perAttemptMs,
        chatMessages,
        gemTemp
      );
      if (res.ok) return { data: res.data, model: `gemini/${res.model}` };
      errorLog.push(res.error);
    }
  }

  // 4. Nếu không có Gemini dự phòng (hoặc tất cả model mạnh đều đang chạm 429) -> báo lỗi rõ ràng, KHÔNG hạ xuống bản yếu!
  if (strictStrong) {
    const detail = errorLog.slice(0, 3).join(' | ');
    const isRateLimit = /429|rate.?limit|tokens per|requests per/i.test(detail);
    const lockErr = new Error(
      isRateLimit
        ? `Các model mạnh tạm chạm giới hạn tốc độ (429) — ĐÃ KHÓA không hạ xuống model yếu (flash-lite/8B). Chi tiết: ${detail}`
        : `Không gọi được model mạnh (Groq/Gemini Pro/Flash). Chi tiết: ${detail}`
    );
    if (isRateLimit) lockErr.statusCode = 429;
    throw lockErr;
  }

  throw new Error(`Không gọi được AI. Chi tiết: ${errorLog.slice(0, 3).join(' | ')}`);
}

async function callGemini(opts) {
  const { data, model } = await callGeminiWithMeta(opts);
  return attachModelMeta(data, model);
}

// Dự phòng siêu tốc (Google Translate miễn phí) khi Groq/Gemini bị quá tải 429 lúc tra từ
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

  // Health-check: mở https://lernplan-2028.vercel.app/api/gemini để kiểm tra cả AI Miễn phí (Groq) lẫn AI Trả phí (OpenAI/DeepSeek)
  if (req.method === 'GET') {
    const openaiKey = (process.env.OPENAI_API_KEY || '').trim();
    const dsKey = (process.env.DEEPSEEK_API_KEY || '').trim();
    const groqKey = (process.env.GROQ_API_KEY || '').trim();
    const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
    const t0 = Date.now();
    const report = {
      ok: false,
      strictQualityLock: true,
      activeStrongEngine: null,
      activeFreeEngine: null,
      activePaidReasoningEngine: null,
      latencyMs: null,
      openaiConfigured: Boolean(openaiKey),
      deepseekConfigured: Boolean(dsKey),
      groqConfigured: Boolean(groqKey),
      geminiConfigured: Boolean(geminiKey),
    };

    if (groqKey) {
      const liveGroqModels = await discoverGroqModels(groqKey, true);
      const groqRes = await callGroq({ parts: [{ text: 'Reply OK' }], expectJson: false, strictStrong: true });
      report.latencyMs = Date.now() - t0;
      report.groq = groqRes.ok
        ? { ok: true, model: groqRes.model, reply: groqRes.data, availableGroqModels: liveGroqModels }
        : { ok: false, errors: groqRes.errors, availableGroqModels: liveGroqModels };
      if (groqRes.ok) {
        report.ok = true;
        report.activeStrongEngine = groqRes.model;
        report.activeFreeEngine = groqRes.model;
      }
    }

    if (openaiKey) {
      // Probe nhẹ bằng gpt-4.1-mini (~5 tokens, gần như 0.000002€) để xác nhận key sống & còn tiền
      const oaiProbe = await requestOpenAIModel(openaiKey, 'gpt-4.1-mini', [{ text: 'Reply OK' }], false, {
        timeoutMs: 12000,
        maxTokens: 10,
        temperature: 0,
      });
      report.openai = oaiProbe.ok
        ? { ok: true, reasoningModel: 'openai/o4-mini', fallbackModel: 'openai/gpt-4.1-mini', reply: oaiProbe.data }
        : { ok: false, error: oaiProbe.error };
      if (oaiProbe.ok) {
        report.ok = true;
        report.activePaidReasoningEngine = 'openai/o4-mini (fallback gpt-4.1-mini)';
      }
    }

    if (dsKey) {
      const dsProbe = await requestDeepSeekModel(dsKey, 'deepseek-chat', [{ text: 'Reply OK' }], false, {
        timeoutMs: 12000,
        maxTokens: 10,
        temperature: 0,
      });
      report.deepseek = dsProbe.ok
        ? { ok: true, reasoningModel: 'deepseek/deepseek-reasoner', fallbackModel: 'deepseek/deepseek-chat', reply: dsProbe.data }
        : { ok: false, error: dsProbe.error };
      if (dsProbe.ok) {
        report.ok = true;
        if (!report.activePaidReasoningEngine) {
          report.activePaidReasoningEngine = 'deepseek/deepseek-reasoner (fallback deepseek-chat)';
        }
      }
    }

    if (geminiKey && !report.activeStrongEngine) {
      const discovered = await discoverGeminiModels(geminiKey, true);
      const probes = [];
      for (const model of GEMINI_REASONING_MODELS) {
        const probe = await requestGeminiModel(geminiKey, model, [{ text: 'Reply OK' }], false, 14000, null, 0.1);
        probes.push({ model, ok: probe.ok, reply: probe.ok ? probe.data : probe.error });
        if (probe.ok) {
          report.ok = true;
          report.activeStrongEngine = `gemini/${model}`;
          if (!report.activeFreeEngine) report.activeFreeEngine = `gemini/${model}`;
          report.latencyMs = Date.now() - t0;
          break;
        }
      }
      report.gemini = { strongProbes: probes, availableTextModels: discovered };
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
    // ACTION -1: OCR TỪNG TRANG PDF / ẢNH CHỤP BẢNG + CHỮ VIẾT TAY ĐÈ LÊN (CHUẨN RECHNUNGSWESEN)
    // =========================================================================
    if (action === 'ocr_pdf_page') {
      const { pageNum = 1, image = null, existingText = '' } = payload || {};
      if (!image?.base64) {
        return res.status(400).json({ error: 'Thiếu dữ liệu ảnh trang PDF để đọc OCR.' });
      }

      const prompt = `Du bist ein hochpräzises OCR-System für deutsche Berufsschul-Unterlagen (Veranstaltungskaufmann IHK — inkl. Rechnungswesen, Kalkulation, Recht, BWL/VWL, KSK).
Lies diese EINE Seite (Seite ${pageNum}) VOLLSTÄNDIG, WORTGETREU und LÜCKENLOS aus!

STRENGE REGELN:
1. NICHTS KÜRZEN UND NICHTS ÜBERSPRINGEN:
   - Lies JEDE Überschrift, JEDEN Theorie-Absatz, JEDE Aufzählung (z. B. "Was gehört dazu / Was gehört NICHT dazu"), JEDE Situation, JEDE einzelne Aufgabe (Aufgabe 1, 2, 3, 4, 5, 6, 7...) und JEDES Formular/Schaubild komplett ab!
   - Lies SOWOHL gedruckten Text ALS AUCH alle darüber oder an den Rand geschriebenen handschriftlichen Notizen (blaue/rote/lila Tinte) aus und kennzeichne Handschrift klar mit [Handschrift: ...].
2. ZAHLEN, DATEN, ZEITSTRAHLEN & RECHNUNGSWESEN:
   - Übernimm JEDE Zahl, JEDES Datum (z. B. 01.04.–31.03., 31. März, 300.000,00 €, 4,1%, 950,00 €/mtl.) und JEDEN Paragraphen (§ 25 KSVG, § 28p SGB IV...) EXAKT ohne Rundung oder Veränderung!
   - Bei Zeitstrahlen/Diagrammen/T-Konten/Bilanz/GuV: beschreibe alle Zeiträume, Pfeile, Soll/Haben-Einträge und Summen präzise.
3. WEGLASSEN (MÜLL-FILTER): Ignoriere rein dekorative Kopfzeilen wie Schullogos ("Staatliche Berufsschule..."), leere "Datum: ___"-Linien, OneNote-Export-Zeitstempel ("Mittwoch, 13. November 2024 16:37") und Dateinamen-Kopfzeilen. Nutze KEINE HTML-Tags wie <u> oder <br>.
4. Wenn die Seite wirklich KOMPLETT leer ist (nur leeres Karopapier ohne Aufgabe/Text), antworte exakt mit: [[EMPTY_PAGE]]
5. Antworte NUR mit dem sauber strukturierten deutschen Originaltext (kein JSON, keine Einleitung).${
        existingText?.trim()
          ? `\n\nBereits maschinell erkannter Teiltext (bitte VOLLSTÄNDIG erhalten und um alle fehlenden Bild-, Tabellen-, Zeitstrahl-, Formular- & Handschrift-Teile ergänzen):\n${existingText.trim().slice(0, 2600)}`
          : ''
      }`;

      const parts = [
        { text: prompt },
        {
          inlineData: {
            mimeType: image.mimeType || 'image/jpeg',
            data: image.base64,
          },
        },
      ];

      const text = await callGemini({ parts, expectJson: false, maxTokens: 4000 });
      const cleanedText = String(text || '').trim();
      const isEmpty = cleanedText === '[[EMPTY_PAGE]]' || cleanedText.length < 10;
      return res.status(200).json({
        data: {
          pageNum,
          text: isEmpty ? '' : cleanedText,
          isEmpty,
        },
      });
    }

    // =========================================================================
    // ACTION 0: TỰ ĐỘNG LỌC TRANG NHÁP & GOM CHỦ ĐỀ TỪ TOÀN BỘ NỘI DUNG ĐÃ ĐỌC OCR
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
            return `[Trang ${p.pageNum}] (TRANG CÓ NỘI DUNG / HÌNH ẢNH — OCR TẠM LỖI, BẮT BUỘC GIỮ LẠI TRONG "groups"!):\n(Trang này có nhiều mực/chữ in/sơ đồ thực tế, chỉ do OCR vừa bị nghẽn mạng tạm thời nên chưa đọc ra chữ. TUYỆT ĐỐI KHÔNG ĐƯỢC GỌI LÀ TRANG TRỐNG và KHÔNG ĐƯỢC ĐƯA VÀO "skipped_pages" — hãy gộp chung trang này vào nhóm bài học liền kề theo đúng thứ tự trang!)`;
          }
          return `[Trang ${p.pageNum}] (${p.charCount || textBody.length} ký tự):\n${textBody.slice(0, 1400)}`;
        })
        .join('\n---\n');

      const prompt = `Du bist ein erfahrener IHK-Fachlehrer für "Veranstaltungskaufmann" (Deutsch + Vietnamesisch).
Ein Azubi hat Seiten aus OneNote als PDF ("${fileName}", ${pages.length} Seiten) exportiert. Alle Seiten wurden bereits per OCR vollständig ausgelesen.

DEINE AUFGABE — SORTIERE JEDE SEITE (1 bis ${pages.length}) PRÄZISE:
1. IMMER BEHALTEN (in "groups"):
   - Jede Seite mit Theorie, Definitionen, Gesetzen (§ BGB, KSVG, VStättV, UrhG, GEMA...), Schemata, Tabellen, Formularen, Diagrammen.
   - EXTREM WICHTIG: Jede Seite mit PRAXISFÄLLEN, SITUATIONEN, RECHENAUFGABEN, BUCHUNGSSÄTZEN, T-KONTEN, BILANZ/GuV oder HANDSCHRIFTLICHEN LEHRER-LÖSUNGEN!
2. NUR AUSSORTIEREN (in "skipped_pages"):
   - AUSSCHLIESSLICH Seiten, die explizit als "TRANG TRẮNG HOÀN TOÀN" markiert sind!
   - WICHTIG: Seiten mit dem Hinweis "TRANG CÓ NỘI DUNG / HÌNH ẢNH — OCR TẠM LỖI" enthalten ECHTEN Lernstoff und MÜSSEN IMMER in "groups" (am besten zusammen mit den Nachbarseiten derselben Lektion) behalten werden!
   - Reine Organisations-/Terminnotizen (Pausen, "Hausaufgabe bis Montag", Sitzordnung ohne Fachstoff).
3. OBERSTE GRUPPIERUNGSREGEL — ZUSAMMENGEHÖRIGE SEITEN NIEMALS AUSEINANDERREISSEN!
   - **PFLICHT-ZUSAMMENFASSUNG (1 PAKET):** Wenn mehrere Seiten (z. B. Seite 1–6) **DIESELBE Situation / Fallbeschreibung**, **DENSELBEN Gesetzestext** (z. B. § 50a EStG) oder die klassische Arbeitsblatt-Folge *Theorie/Situation (Seite 1) → Arbeitsaufträge/Aufgaben (Seite 2) → Vertiefung/Annahme/Reisekosten/Lösung (Seite 3–5)* bilden -> **PACK SIE IMMER GEMEINSAM IN EIN EINZIGES PAKET (bis zu 8 Seiten pro Paket)!**
   - **WARUM:** Wenn du Seite 2 (Aufgaben) von Seite 1 (Situation mit Zahlen & Gesetzestext) trennst, fehlen beim Lösen die Zahlen (z. B. 20.000 €) und der Gesetzestext — die Lösung wird dann falsch!
   - **WANN TRENNEN:** Erstelle NUR DANN mehr als 1 Paket, wenn das PDF wirklich ein dickes Sammel-PDF aus völlig unterschiedlichen, eigenständigen Themenkapiteln ist (z. B. Kapitel 1 = KSK auf S. 1–3, Kapitel 2 = GEMA auf S. 4–6, Kapitel 3 = VStättV auf S. 7–9).
   - **FAUSTREGEL:** Hat das PDF insgesamt nur 1 bis 6 inhaltsvolle Seiten zu demselben Oberthema -> IMMER genau **1 gemeinsames Paket** bilden!

FACHZUORDNUNG (SEHR WICHTIG):
${
  targetSubjectName
    ? `- Der Schüler hat das Zielfach FEST AUSGEWÄHLT: "${targetSubjectName}". Setze "subject_hint" bei JEDEM Paket exakt auf "${targetSubjectName}"!`
    : `- Ordne jedes Paket einem der bestehenden Hauptfächer zu. Erfinde KEINE Unterthemen als Fachname und übernimm NIEMALS Lehrerkürzel wie "_ZeH", "_HsA", "_GeM", "_MuC", "_DoR", "_ScT", "_MaS", "_KiK"!
- Typische Hauptfächer (Berufsschule Veranstaltungskaufmann):
  * VKO · Veranstaltungskonzeption & -organisation
  * BWT · Betriebswirtschaftliche Themen
  * RW · Rechnungswesen
  * BuB · Recht & Betriebliche Grundlagen
  * IuF · Information & Finanzierung
  * Mt · Märkte & Marketing
  * PuG · Politik und Gesellschaft
  * D · Deutsch & Kommunikation`
}
Bestehende Fächer in der App:
${subjectListText}

VOLLSTÄNDIGE SEITEN-ÜBERSICHT:
${pagesDigest}

ANTWORTE NUR ALS VALIDES JSON:
{
  "summary_vn": "Tóm tắt ngắn gọn bằng tiếng Việt (nêu rõ giữ mấy bài lý thuyết/bài tập, bỏ mấy trang trống/nháp)",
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

      const result = await callGemini({ parts: [{ text: prompt }], expectJson: true, maxTokens: 4000 });
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // ACTION 1: NHẬP KIẾN THỨC CHẾ ĐỘ GIÁO VIÊN KÈM 1-1 — CHỐNG CẮT XÉN 100% (ZERO-OMISSION + ZERO-ENGLISH)
    // =========================================================================
    if (action === 'import_onenote') {
      const {
        rawText = '',
        images = [],
        existingSubjects = [],
        targetSubjectId = null,
        targetSubjectName = '',
        teachingOnly = false,
      } = payload || {};

      if (!rawText.trim() && (!Array.isArray(images) || images.length === 0)) {
        return res.status(400).json({ error: 'Vui lòng dán ghi chú hoặc tải lên ít nhất 1 ảnh.' });
      }

      const subjectListText = existingSubjects.length
        ? existingSubjects.map((s) => `- ID: "${s.id}" | DE: "${s.title_de}" | VN: "${s.title_vn}"`).join('\n')
        : '(Chưa có môn học nào)';

      const prompt = `Du bist ein herausragender, geduldiger und extrem gründlicher **Privatlehrer (IHK-Fachlehrer)** für "Veranstaltungskaufmann / Veranstaltungskauffrau" in Deutschland, der perfekt Deutsch und Vietnamesisch spricht.

OBERSTES GESETZ — 100% VOLLSTÄNDIGKEIT (NULL WEGLASSUNG!):
Der Schüler hat das hochgeladene PDF/OneNote-Dokument **NOCH NICHT SELBST GELESEN**!
Wenn du auch nur EINEN EINZIGEN nummerierten Punkt (z. B. "3) Zielgruppe(n)", "4) Location", "6) Programm", "9) Besonderheiten"), EINEN Stichpunkt oder EINE Aufgabe aus dem Dokument weglässt oder zu stark zusammenfasst, **FÄLLT DER SCHÜLER IN DER IHK-PRÜFUNG DURCH!**

SCHRITT 0 — PFLICHT-CHECKLISTE IM JSON ("source_outline_checklist"):
Liste als ALLERERSTES Feld im JSON ("source_outline_checklist") JEDE einzelne Überschrift, JEDEN nummerierten Punkt (1, 2, 3... N), JEDE Tabelle, JEDE Situation und JEDE Aufgabe aus dem Originalmaterial auf.
Danach MUSST du JEDEN einzelnen Punkt aus deiner "source_outline_checklist" vollständig in "sections" abarbeiten — KEIN Punkt darf übrig bleiben!

STRUKTUR DER ABSCHNITTE ("sections") — FLEXIBEL NACH DOKUMENTTYP (3 bis 9 Abschnitte!):
- **FALL A — REINES THEORIE- / ÜBERSICHTSDOKUMENT (z. B. mit 5–12 Themenpunkten wie 1) Event ... 9) Besonderheiten):**
  * **VERBOTE:** Quetsche NIEMALS 8–9 Themenpunkte in nur 2 kurze Abschnitte und erfinde KEINEN unnötigen Füll-Abschnitt wie "Analyse & Zusammenfassung", während echte Themenpunkte aus dem Dokument fehlen!
  * Erstelle **4 bis 9 sauber gegliederte Abschnitte** (fasse höchstens 2 eng verwandte kurze Punkte pro Abschnitt zusammen und gib JEDEM Originalpunkt eine eigene \`###\`-Zwischenüberschrift!).
  * **In "content_de":** Übernimm **100% ALLER Fachbegriffe, Definitionen, Unterscheidungen (z. B. Fachmesse vs. Publikumsmesse), ALLER Stichpunkte, Paragraphen (§), Fristen und Zahlen** aus dem Originalmaterial! Du darfst sie übersichtlicher strukturieren (Aufzählungen, Markdown-Tabellen), aber NIEMALS Stichpunkte oder Punkte streichen!
  * **In "content_vn":**
    1) **Dịch chính xác, tự nhiên 100%** từng mục và từng gạch đầu dòng từ phần tiếng Đức sang tiếng Việt (tuyệt đối không dịch word-by-word gây tối nghĩa, không dính bẫy từ giả tiếng Đức!).
    2) **Lời giáo viên (Hiểu bản chất & Mẹo thi IHK):** Cuối mỗi mục viết 2–3 câu thật sâu sắc bằng tiếng Việt giải thích TẠI SAO luật/công thức lại như vậy, chỉ rõ bẫy IHK hay gài và in đậm từ khóa tiếng Đức bắt buộc phải viết khi đi thi (cấm viết câu sáo rỗng kiểu "rất quan trọng trong thực tiễn"!).

- **FALL B — DOKUMENT MIT PRAXIS-SITUATION / FALLBEISPIEL / ARBEITSAUFTRÄGEN / RECHENAUFGABEN (Aufgabe 1..N):**
  * **Zuerst Theorie- & Gesetzestext-Abschnitte** (100% vollständig, alle Lücken im Arbeitsblatt klar ausfüllen, NICHT die Situation doppelt in einen Theorieabschnitt kopieren!).
  * **Dann GENAU EIN Abschnitt "Original-Situation & Aufgabenstellung / Nguyên văn Tình huống & Đề bài":**
    - Gib die VOLLSTÄNDIGE Original-Situation (alle Zahlen, Daten, Tabellen) und JEDE Aufgabenfrage (Aufgabe 1..N, Zusatzfrage/Annahme) genau EINMAL komplett in "content_de" wieder.
    - Übersetze 100% davon in "content_vn" und analysiere die Aufgabe (dữ kiện cốt lõi, bẫy luật/thuế cần tránh, điều khoản áp dụng).
  * **Danach 1–3 Lösungs-Abschnitte "Schritt-für-Schritt-Lösung zu jeder Aufgabe":**
    - Bearbeite **JEDE EINZELNE Aufgabe** und jede Zusatzfrage (z. B. Reisekosten, MERKE) lückenlos der Reihe nach mit den ECHTEN Zahlen aus der Situation!
    - Bei **Rechts-/Theorieaufgaben:** Strukturiere klar im IHK-Gutachtenstil (Obersatz / Yêu cầu → Rechtsgrundlage / Điều luật chính xác → Subsumtion / Áp dụng vào tình huống → Ergebnis / Kết luận). KEIN Casio-Block bei reinen Rechtsfragen!
    - Bei **echten Rechenaufgaben:** Zeige klar: Yêu cầu → Công thức (LaTeX \`$$...$$\` / \`$...$\`) → Thay số & Kết quả chuẩn Đức (VD: \`3.165,00 €\`) → Giải thích TẠI SAO → **Bấm máy Casio fx-580VN X** trong inline-backtick (VD: \`[ 20000 ] [ × ] [ 0.15825 ] [ = ]\` — KHÔNG dùng 3 dấu nháy code-fence).
    - **RECHENPRÜFUNG (PFLICHT):** Rechne JEDE Formel zweimal nach! Die Ergebnisse im deutschen Teil ("content_de") und im vietnamesischen Teil ("content_vn") MÜSSEN auf den Cent genau übereinstimmen!

${IHK_GERMAN_LAW_ACCURACY_RULES}

RECHNUNGSWESEN, TABELLEN & DIAGRAMME ("diagram_json") — **STRENGES ENGLISCH-VERBOT!**:
- Buchungssätze als Markdown-Tabelle im Grundbuch-Format (\`| Nr. | Soll-Konto | Betrag (€) | an | Haben-Konto | Betrag (€) | Begründung |\`).
- Nutze "diagram_json" nur, wenn es wirklich zum Verständnis hilft (sonst null).
- **ABSOLUTES ENGLISCH-VERBOT IN "diagram_json" UND IM GESAMTEN TEXT:**
  * ALLE Titel, Beschriftungen, Schritte, Badges und Achsen in "diagram_json" MÜSSEN zu **100% auf DEUTSCH** sein (z. B. "Phasen der Messe-Organisation", "Planung", "Vorbereitung", "Durchführung", "Nachbereitung", "Phase 1" — NIEMALS Englisch wie "Planning", "Preparation", "Execution", "Follow-up", "Dismantling", "Overview"!).
  * Erlaubte Typen:
    a) T-Konto / Bilanz / GuV: {"type":"t_konto","title":"...","account":"...","leftHeader":"Soll","rightHeader":"Haben","soll":[{"label":"...","amount":"..."}],"haben":[{"label":"...","amount":"..."}],"totalLeft":"...","totalRight":"..."}
    b) Mehrere T-Konten: {"type":"multi_t_konto","title":"...","accounts":[...]}
    c) Break-even: {"type":"break_even","title":"...","kf":6000,"kv":6,"price":26,"unit":"Tickets","currency":"€"}
    d) Angebot & Nachfrage: {"type":"supply_demand","title":"...","xLabel":"Menge","yLabel":"Preis (€)","eqPrice":50,"eqQty":400,"maxPrice":100,"maxQty":800}
    e) Ablauf / Zeitstrahl: {"type":"flow","title":"Ablauf auf Deutsch","steps":[{"title":"Deutscher Schritt","subtitle":"Kurze deutsche Beschreibung","badge":"Phase 1"}]}
    f) Balkendiagramm: {"type":"bar","title":"...","unit":"€","items":[{"label":"...","value":4000}]}

STRENGE FACHZUORDNUNG (KEINE ZERSPLITTERUNG!):
${
  targetSubjectId
    ? `- FESTES ZIELFACH: Setze "existing_subject_id" ZWINGEND auf "${targetSubjectId}" (${targetSubjectName || 'ausgewähltes Fach'}) und erfinde KEIN neues Fach!`
    : `- Wähle ZWINGEND eines der bestehenden Hauptfächer aus der Liste unten, wenn es thematisch passt!
- Erstelle ein neues Fach NUR, wenn es ein eigenes Schulfach ist, im Format "KÜRZEL · Voller Fachname" (VKO, BWT, RW, BuB, IuF, Mt, PuG, D).
- VERBOTEN: Keine engen Unterthemen als Fachname und NIEMALS Lehrerkürzel ("_ZeH", "_HsA", "_GeM", "_MuC", "_DoR", "_ScT", "_MaS", "_KiK")!`
}
Bestehende Fächer:
${subjectListText}

LEKTIONSAUFBAU & YOUTUBE:
- Erstelle **genau 1 vollständige, lückenlose Lektion** mit **3 bis 9 ausführlichen Abschnitten** in "sections", sodass **100% der "source_outline_checklist"** abgedeckt sind!
- Gib pro Abschnitt 1–2 präzise deutsche YouTube-Suchbegriffe in "video_keywords" an.
${
  teachingOnly
    ? `- Lasse "vocabularies", "flashcards" und "quiz_questions" als leere Arrays [] — diese werden separat erzeugt, damit du JETZT 100% deiner Token für die lückenlose Aufbereitung aller Punkte aus dem Originaldokument nutzt!`
    : `- Extrahiere zusätzlich 8–12 "vocabularies", 6–8 "flashcards" und 6–8 "quiz_questions".`
}

ANTWORTE AUSSCHLIESSLICH MIT VALIDEM JSON:
{
  "source_outline_checklist": [
    "1) Erster Punkt / Überschrift aus dem Originaldokument",
    "2) Zweiter Punkt / Überschrift aus dem Originaldokument"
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
      "overview_de": "Klarer Überblick über alle abgedeckten Themenpunkte der Lektion (2-3 Sätze DE)",
      "overview_vn": "Tổng quan đầy đủ các mục kiến thức có trong bài (2-3 câu VN)",
      "sections": [
        {
          "heading_de": "1. Konkreter Themenblock DE (mit den darin enthaltenen Originalpunkten)",
          "heading_vn": "1. Tiêu đề tiếng Việt tương ứng",
          "content_de": "100% vollständiger deutscher Fachinhalt inkl. ALLER Unterpunkte, Stichpunkte, Tabellen und Begriffe aus dem Dokument (KEINE Weglassung, KEIN Englisch!)",
          "content_vn": "Bản dịch đầy đủ 100% từng ý sang tiếng Việt + Lời giáo viên giảng dễ hiểu & mẹo thi IHK",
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

${rawText.trim() ? `VOLLSTÄNDIGES ORIGINALMATERIAL AUS DEM DOKUMENT (JEDEN EINZELNEN PUNKT, STICHPUNKT UND JEDE AUFGABE ZU 100% ÜBERNEHMEN — NICHTS WEGLASSEN!):\n${rawText.trim()}` : 'Lies alle angehängten Fotos zu 100% vollständig aus (OCR), liste alle Punkte in source_outline_checklist auf und verarbeite JEDEN einzelnen Punkt lückenlos zweisprachig (DE + VN) ohne Englisch.'}`;

      const parts = [{ text: prompt }];
      if (Array.isArray(images)) {
        for (const img of images.slice(0, 5)) {
          if (img?.base64) {
            parts.push({
              inlineData: {
                mimeType: img.mimeType || 'image/jpeg',
                data: img.base64,
              },
            });
          }
        }
      }

      const isCalcLesson = isMathOrAccountingContent(rawText, targetSubjectName);
      const result = await callGemini({
        parts,
        expectJson: true,
        preferReasoning: isCalcLesson,
        strictStrong: true,
        maxTokens: 8000,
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
    // ACTION 1C: KIỂM ĐẾM ĐỐI CHIẾU TỰ ĐỘNG (PHÁT HIỆN BẤT KỲ MỤC / Ý NÀO BỊ SÓT SO VỚI BẢN GỐC!)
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

      const hasSource = Boolean(sourceText && sourceText.trim().length >= 30);
      const prompt = `Du bist ein extrem strenger **IHK-Fachprüfer & Deutsch-Vietnamesisch-Fachlektor** für "Veranstaltungskaufmann".
Prüfe die ERSTELLTE LEKTION ("${lessonTitle}") gnadenlos auf **ALLE 5 QUALITÄTSKRITERIEN**:

1. **VOLLSTÄNDIGKEIT vs. ORIGINALMATERIAL**${hasSource ? '' : ' (Kein Originalmaterial angehängt — überspringe diesen Punkt und prüfe Punkte 2–5 streng!)'}:
   - Fehlt irgendein nummerierter Punkt, eine Tabelle, eine Aufgabe, eine Zusatzfrage oder eine nicht ausgefüllte Lücke ("(_____)", "Antwort:", "MERKE:") aus dem Originalmaterial?
2. **FACH-, RECHTS-, STEUER- & RECHENKORREKTHEIT (KRITISCH!):**
   - Prüfe JEDE Zahl, JEDEN Paragraphen (§) und JEDE Formel!
   - Sofort als KRITISCHER FEHLER melden ("has_factual_or_translation_errors": true, "needs_full_rewrite": true):
     * Erfundene Zahlen/Freigrenzen (z. B. "5.000 € Jahreshonorar" bei § 50a EStG) oder falsche Paragraphen (z. B. "§ 8 EStG" für Wohnsitz).
     * Verwechslung von **Freigrenze** (z. B. 250 € in § 50a EStG — NIE abziehen!) und **Freibetrag** (z. B. fälschlich "Steuerfreibetrag" genannt oder 250 € / 5.000 € vom Honorar abgezogen!).
     * Vertauschung von **Leistungserbringer** (Künstler/Gläubiger/Steuerschuldner) und **Leistungsempfänger** (Veranstalter/Schuldner der Vergütung/Haftung) oder falsche Bezeichnung "Arbeitgeber" für Eventagentur bei freiberuflichen Künstlern.
     * Falsche Aussagen zu Belegen/Nachweisen (z. B. "ohne Nachweis steuerfrei" bei Reisekosten!).
     * Rechenfehler, Widerspruch zwischen DE und VN, fehlender Hinweis auf **5,5 % Solidaritätszuschlag (15,825 %)** bei § 50a Abs. 2 EStG, oder unsinnige/mathematisch falsche Casio-Tastenfolgen (z. B. Bruchtaste \`[ ■/□ ]\` für eine Subtraktion).
3. **ÜBERSETZUNGSQUALITÄT (DE -> VN) & SPRACHTRENNUNG:**
   - Sofort als KRITISCHER FEHLER melden ("has_factual_or_translation_errors": true, "needs_full_rewrite": true):
     * Falsche Freunde: \`Werbungskosten\` als "chi phí quảng cáo", \`artistische\` als "hài kịch", \`in Anspruch genommen werden\` als "yêu cầu bồi thường", oder sinnentstellende Übersetzungen ("chi phí thực tế vượt quá chi phí thực tế").
     * Sprachleck: Vietnamesische Übersetzungsblöcke ("Übersetzung (Vietnamese)") im deutschen Teil (\`[DE]\`) oder ganze deutsche Absätze / deutsche Lehrer-Tipps im vietnamesischen Teil (\`[VN]\`).
4. **SAUBERKEIT & KEINE DOPPELUNGEN:**
   - Melde ("has_junk_or_duplication": true) bei: HTML-Tags (\`<u>\`, \`<br>\`), dreifachen Backticks (\`\`\`\`), OneNote-Kopf-Müll (\`[Logo: ...]\`, \`Datum: ___\`, Export-Zeitstempel), oder wenn derselbe Inhalt/die ganze Lektion doppelt in einem "Ergänzung:"-Abschnitt wiederholt wird!
5. **ENGLISCH-VERBOT:**
   - Melde ("has_english_leak": true) bei englischen Begriffen in Überschriften oder im \`[Diagramm JSON]\`.
6. **ANTI-TEXTWAND (ZU VIELE WÖRTER) & ANTI-STUMMEL (ZU KURZ / ABGESCHNITTEN):**
   - Melde ("has_verbose_law_bloat": true, "needs_full_rewrite": true), wenn die Lektion seitenweise irrelevanten Rohtext von Gesetzen abkippt (z. B. "Wirtschaftszone", "Festlandsockel", "Meeresboden", "künstliche Inseln", § 1 Abs. 2/3 EStG für Diplomaten/Grenzgänger) oder einen Abschnitt zu einer unlesbaren Bleiwüste (>2.500 Zeichen unstrukturierter Gesetzestext) aufbläht statt prüfungsrelevant für Veranstaltungskaufleute zu strukturieren!
   - Melde ("is_too_short_or_stubby": true, "needs_full_rewrite": true), wenn die Lektion verdächtig kurz/abgeschnitten ist (z. B. nur 1–2 dürre Abschnitte, obwohl das Original mehrere Themenpunkte/Aufgaben enthält).

ENTSCHEIDUNGSREGEL:
- Setze **"is_complete": true** NUR DANN, wenn ALLE 6 Punkte sauber bestanden sind (0 fehlende Punkte, 0 Fach-/Rechen-/Übersetzungsfehler, 0 Müll/Doppelung, 0 Englisch-Leck, keine Gesetzestext-Bleiwüste, nicht zu kurz)!
- Setze **"needs_full_rewrite": true**, wenn \`has_factual_or_translation_errors\` ODER \`has_junk_or_duplication\` ODER \`has_english_leak\` ODER \`has_verbose_law_bloat\` ODER \`is_too_short_or_stubby\` zutrifft ODER >= 2 Punkte fehlen.

${hasSource ? `ORIGINALMATERIAL:\n${sourceText.slice(0, 8500)}\n\n` : ''}ERSTELLTE LEKTION (DE + VN):
${currentSectionsText.slice(0, 10500)}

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
        maxTokens: 2200,
        temperature: 0.05,
      });
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // ACTION 1D: TỰ ĐỘNG VÁ BÙ 100% CÁC MỤC / Ý CÒN THIẾU (KHÔNG LẶP LẠI PHẦN ĐÃ CÓ)
    // =========================================================================
    if (action === 'fill_missing_sections') {
      const {
        lessonTitle = '',
        sourceText = '',
        existingHeadings = [],
        missingItems = [],
      } = payload || {};

      if (!sourceText.trim() || !Array.isArray(missingItems) || missingItems.length === 0) {
        return res.status(200).json({ data: { sections: [] } });
      }

      const missingListStr = missingItems
        .map((m, i) => `${i + 1}. ${m.heading_de || ''}: ${m.missing_details_vn || ''}`)
        .join('\n');

      const prompt = `Du bist ein gründlicher IHK-Privatlehrer für "Veranstaltungskaufmann" (Deutsch + Vietnamesisch).
Bei der Aufbereitung der Lektion "${lessonTitle}" wurden folgende Inhalte aus dem Originalmaterial ÜBERSEHEN oder gekürzt:

FEHLENDE INHALTE, DIE DU JETZT ZU 100% VOLLSTÄNDIG NACHLIEFERN MUSST:
${missingListStr}

BEREITS VORHANDENE ABSCHNITTE (NICHT doppelt wiederholen!):
${JSON.stringify(existingHeadings)}

STRENGE REGELN:
- Erstelle 1 bis 3 schlanke, präzise Ergänzungs-Abschnitte ("sections"), die AUSSCHLIESSLICH die oben genannten fehlenden Inhalte/Aufgaben nachliefern — **WIEDERHOLE NIEMALS bereits vorhandene Abschnitte oder die komplette Lektion!**
- Nutze einen konkreten deutschen Fachtitel (NICHT das Präfix "Ergänzung: ..." mit dem kompletten Lektionstitel wiederholen!).
- **In "content_de":** 100% NUR Deutsch, sauber strukturiert, KEIN Englisch, KEIN HTML (\`<u>\`), KEIN \`\`\`!
- **In "content_vn":** 100% saubere, fachlich exakte vietnamesische Übersetzung + tiefgehende Lehrer-Erklärung (*Lời giáo viên*).

${IHK_GERMAN_LAW_ACCURACY_RULES}

VOLLSTÄNDIGES ORIGINALMATERIAL:
${sourceText.slice(0, 8000)}

ANTWORTE NUR ALS VALIDES JSON:
{
  "sections": [
    {
      "heading_de": "Ergänzung: Konkreter deutscher Titel der nachgelieferten Punkte",
      "heading_vn": "Bổ sung: Tiêu đề tiếng Việt tương ứng",
      "content_de": "100% vollständiger deutscher Inhalt der fehlenden Punkte (KEINE Kürzung, KEIN Englisch!)",
      "content_vn": "Bản dịch tiếng Việt đầy đủ 100% + Lời giáo viên",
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
        maxTokens: 5500,
        temperature: isCalcFill ? 0.05 : 0.15,
      });
      if (result && Array.isArray(result.sections)) {
        sanitizeLessonObject(result);
      }
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // ACTION 1B: TẠO TRỌN BỘ LUYỆN TẬP ĐẦY ĐỦ (TỪ VỰNG + FLASHCARDS + BÀI TEST) TỪ BÀI HỌC VỪA SOẠN
    // (Tách riêng bước này để Phase 1 dồn 100% token cho giảng bài sâu, không bao giờ bị lỗi "1 từ · 1 thẻ · 1 câu"!)
    // =========================================================================
    if (action === 'generate_study_pack') {
      const { lessonTitle = '', sectionsText = '' } = payload || {};
      if (!sectionsText.trim()) {
        return res.status(400).json({ error: 'Thiếu nội dung bài học để tạo bộ từ vựng, Flashcards & Test.' });
      }

      const prompt = `Du bist ein erfahrener IHK-Prüfer und Fachlehrer für "Veranstaltungskaufmann" (Deutsch + Vietnamesisch).
Erstelle auf Basis der folgenden vollständig ausgearbeiteten Lektion ein UMFANGREICHES ÜBUNGSPACKET (Vokabeln + Flashcards + Testfragen)!

LEKTION: "${lessonTitle}"

LEKTIONSINHALT:
${sectionsText.slice(0, 7500)}

STRENGE MINDESTMENGEN (BITTE UNBEDINGT EINHALTEN — NIEMALS NUR 1 EINTRAG!):
1. **"vocabularies"**: GENAU **8 bis 12** zentrale deutsche Fachbegriffe, Verben, Gesetzesbegriffe oder Abkürzungen aus dem Text:
   - Bei Nomen IMMER exakten Artikel ("der" / "die" / "das") und Plural ("die ...") angeben.
   - Bei anderen Wortarten article: "", plural: "", word_type genau benennen ("Verb", "Adjektiv", "Abkürzung", "Redewendung").
   - Immer mit präziser vietnamesischer Bedeutung, Event-Praxisbeispiel (DE + VN) und Grammatik-/Prüfungshinweis.
2. **"flashcards"**: GENAU **6 bis 8** prüfungsrelevante zweisprachige Flashcards (Definitionen, Regeln "Was zählt dazu / nicht dazu?", Fristen, Formeln, Kontenregeln).
3. **"quiz_questions"**: GENAU **6 bis 8** abwechslungsreiche Prüfungsfragen (4–5 Multiple-Choice "mc" mit je 4 Optionen + 2–3 offene Praxisfall-/Rechenaufgaben "essay"):
   - Bei Rechenaufgaben in "model_answer_vn" und "explanation_vn" IMMER den klaren Rechenweg UND die **Casio fx-580VN X** Tastenfolge (\`[ ■/□ ]\`, \`[ ▼ ]\`, \`[ Ans ]\`, \`[ S⇔D ]\`, \`SOLVE\`) angeben!
   - Nutze für mathematische Formeln sauberes LaTeX (\`$...$\` oder \`$$...$$\`).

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

      const result = await callGemini({ parts: [{ text: prompt }], expectJson: true, maxTokens: 7000 });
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
- Offene Text-, Rechen- oder Zeichnungsaufgabe -> q_type: "essay" mit ausführlicher IHK-Musterlösung (inkl. Rechenweg UND bei Rechenaufgaben mit konkreter Casio fx-580VN X Tastenfolge wie [ ■/□ ], [ Ans ], [ S⇔D ] oder SOLVE in model_answer_vn!).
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
          if (img?.base64) {
            parts.push({
              inlineData: {
                mimeType: img.mimeType || 'image/jpeg',
                data: img.base64,
              },
            });
          }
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
Wenn der Abschnitt Rechnungswesen, Kalkulation, Prozentrechnung oder Mathematik enthält: erkläre die Rechenlogik Schritt für Schritt UND gib die genaue **Casio fx-580VN X** Tastenfolge an (nutze gezielt [ ■/□ ] + [ ▼ ] für Brüche, [ Ans ] für Kettenrechnungen, [ S⇔D ] für Dezimalzahlen und bei Rückwärtsrechnungen SOLVE: [ x ], [ ALPHA ] [ CALC ], [ SHIFT ] [ CALC ] [ = ])!

Lektion: ${lessonTitle || ''}
Abschnitt: ${headingDe || ''}
Originaltext: ${contentDe || ''}

ANTWORTE NUR ALS VALIDES JSON:
{
  "explanation_de": "Sehr einfache, alltagsnahe Erklärung auf Deutsch (2-5 Sätze, bei Rechenthemen inkl. klarer Schrittfolge)",
  "explanation_vn": "Giải thích siêu dễ hiểu bằng tiếng Việt (tách rõ từng bước tính và tổ hợp phím Casio fx-580VN X nếu là bài tính toán)",
  "example_de": "Konkretes Praxisbeispiel / Zahlenbeispiel aus der Eventbranche auf Deutsch",
  "example_vn": "Bản dịch ví dụ thực tế / ví dụ số liệu tiếng Việt",
  "exam_tip_vn": "Mẹo ăn điểm thi IHK (kèm mẹo bấm Casio fx-580VN X như dùng [ ■/□ ], [ Ans ], SOLVE tránh sai số hoặc từ khóa tiếng Đức bắt buộc)"
}`;

      const result = await callGemini({ parts: [{ text: prompt }], expectJson: true, strictStrong: true, temperature: 0.15 });
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // ACTION 4: CHẤM BÀI TỰ LUẬN & ẢNH GIẤY NHÁP 2 TẦNG (VISION ĐỌC ẢNH -> 70B CHẤM CHUẨN TEILPUNKTE IHK)
    // =========================================================================
    if (action === 'grade_quiz') {
      const { essays = [] } = payload || {};
      if (!essays.length) {
        return res.status(200).json({ data: { results: [] } });
      }

      // TẦNG 1: Nếu có ảnh chụp bài làm viết tay / giấy nháp -> dùng Vision AI CHỈ để chép nguyên văn từng dòng chữ, số, T-Konto, trục biểu đồ
      const transcribedEssays = [];
      for (let idx = 0; idx < essays.length; idx++) {
        const e = essays[idx];
        let handwrittenTranscript = '';
        if (e.image_base64) {
          try {
            const ocrPrompt = `Du bist ein präzises OCR-System für handgeschriebene Prüfungsantworten (Veranstaltungskaufmann IHK: Rechenwege, Buchungssätze, T-Konten, Bilanz/GuV, Diagramme, Freitext).
Schreibe ALLES, was der Prüfling auf diesem Lösungsblatt geschrieben oder gezeichnet hat, WORT- UND ZAHLENGETREU ab — korrigiere KEINE Fehler des Prüflings!
- Gib jede Rechenzeile genau so wieder wie geschrieben (inkl. falscher Zahlen oder Rundungen).
- Bei Buchungssätzen: exakt "Soll ... an Haben ..." notieren.
- Bei T-Konten / Bilanz / GuV: Soll/Aktiva und Haben/Passiva zeilenweise auflisten.
- Bei Diagrammen: Achsenbeschriftung, Kurven, Schnittpunkt und Werte genau beschreiben.
- Falls Text durchgestrichen ist, vermerke [durchgestrichen].
Antworte NUR mit der reinen Transkription.`;

            const ocrRaw = await callGemini({
              parts: [
                { text: ocrPrompt },
                {
                  inlineData: {
                    mimeType: e.image_mime_type || 'image/jpeg',
                    data: e.image_base64,
                  },
                },
              ],
              expectJson: false,
              maxTokens: 2000,
              temperature: 0.1,
            });
            handwrittenTranscript = String(ocrRaw || '').trim();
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

      // TẦNG 2: Model lớn 70B (text-only, không bị đẩy sang 17B Vision!) chấm khắt khe, công tâm chuẩn Teilpunkte IHK
      const gradingPrompt = `Du bist ein erfahrener, fairer, aber fachlich sehr genauer **IHK-Prüfer** für "Veranstaltungskaufmann / Veranstaltungskauffrau" (Deutsch + Vietnamesisch).
Bewerte die folgenden offenen Aufgaben streng nach echtem IHK-Teilpunkte-System!
Der Prüfling darf auf Deutsch, Vietnamesisch oder gemischt antworten — und handgeschriebene Lösungsblätter wurden bereits exakt im Feld "handwritten_transcript" transkribiert.

BEWERTUNGSKRITERIEN (IHK-TEILPUNKTE-SCHEMA):
1. **Ansatz / Methode / Formel (Phương pháp & Công thức — ~40%):** Hat der Prüfling den richtigen rechtlichen/fachlichen Ansatz bzw. die richtige Formel/Kontenlogik gewählt?
2. **Rechnung / Umsetzung / Begründung (Phép tính & Lập luận — ~40%):** Stimmen Rechenweg, Zahlen, Buchungssatz (Soll an Haben) und rechtliche Begründung? Bei Folgefehlern (Folgefehlerprinzip IHK!) trotzdem faire Teilpunkte für den richtigen Weiterrechenweg vergeben!
3. **IHK-Fachbegriffe & Prüfungsdeutsch (Từ khóa tiếng Đức ăn điểm — ~20%):** Wurden wichtige deutsche Fachbegriffe/Paragraphen korrekt genannt?
4. **Wenn die Antwort leer/völlig falsch/geraten ist:** Vergib realistisch 0 bis 15 Punkte (NICHT künstlich aufblasen!).
5. **STRENGE RECHENKONSISTENZ (PFLICHT):** Rechne JEDE Zahl und Formel doppelt nach! Das Endergebnis in "feedback_de", "feedback_vn", "musterloesung_de" und "musterloesung_vn" MUSS zu 100% identisch sein — gib NIEMALS zwei unterschiedliche Ergebnisse für dieselbe Aufgabe an!

PFLICHTINHALTE FÜR JEDE AUFGABE:
- **"feedback_de":** Konkretes Prüfer-Feedback auf Deutsch (Lob für Richtiges + genaue Zeile/Stelle des Fehlers + wie der exakte IHK-Satz lauten muss).
- **"feedback_vn":** Nhận xét cực chi tiết, sắc bén bằng tiếng Việt theo đúng 3 dòng gạch đầu dòng tách nhau bằng ký tự xuống dòng \`\\n\` (TUYỆT ĐỐI KHÔNG viết gộp tất cả vào 1 dòng liền mạch!):
  - **Điểm thành phần (Teilpunkte):** Phương pháp/Công thức (.../40%) · Tính toán/Lập luận (.../40%) · Từ khóa IHK (.../20%)
  - **Chỗ làm đúng & Chỗ sai/thiếu:** Chỉ đích danh dòng nào, số nào hoặc tài khoản nào đúng/nhầm và giải thích TẠI SAO.
  - **Câu tiếng Đức chuẩn nên viết khi đi thi:** (in đậm từ khóa ăn điểm; công thức toán viết gọn bằng \`$...$\` trong dòng hoặc \`$$...$$\` trên dòng riêng; nếu có tính toán ghi rõ phím **Casio fx-580VN X** như \`[ ■/□ ] [ 900 ] [ ÷ ] [ 50 ] [ × ] [ 20 ] [ = ]\`).
- **"musterloesung_de":** Vollständige, mustergültige IHK-Lösung auf Deutsch (mit sauberem Rechenweg / LaTeX \`$$...$$\` / Buchungssatz).
- **"musterloesung_vn":** Bản dịch & giải thích từng bước đáp án mẫu bằng tiếng Việt (+ bấm máy Casio fx-580VN X nếu có tính toán).

AUFGABENLISTE:
${JSON.stringify(transcribedEssays, null, 2)}

ANTWORTE AUSSCHLIESSLICH MIT VALIDEM JSON:
{
  "results": [
    {
      "question_id": "exakte question_id",
      "score": 85,
      "feedback_de": "Konkretes IHK-Prüferfeedback auf Deutsch",
      "feedback_vn": "Nhận xét chi tiết theo Teilpunkte + chỉ rõ lỗi sai + cách bấm Casio fx-580VN X nếu có tính toán",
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
        maxTokens: 6000,
        temperature: 0.05,
      });
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // ACTION 5: TRA TỪ ĐIỂN ĐỨC–VIỆT / VIỆT–ĐỨC SIÊU TỐC (~250ms, CHỐNG CẮT JSON & CÓ DỰ PHÒNG)
    // =========================================================================
    if (action === 'lookup_word') {
      const { word = '', contextSentence = '' } = payload || {};
      const cleaned = String(word || '').trim();
      if (!cleaned) {
        return res.status(400).json({ error: 'Thiếu từ cần tra.' });
      }

      const ctx = String(contextSentence || '').slice(0, 180);
      // Phát hiện xem người dùng đang gõ tiếng Việt (có dấu tiếng Việt) hay tiếng Đức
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
        const result = await callGemini({
          parts: [{ text: prompt }],
          expectJson: true,
          instant: true,
          maxTokens: 700,
        });
        return res.status(200).json({ data: result });
      } catch (aiErr) {
        // Dự phòng siêu nhanh để KHÔNG BAO GIỜ bị báo lỗi trắng khi người dùng đang học
        const translated = await fallbackQuickTranslate(
          cleaned,
          isVietnameseQuery ? 'vi' : 'de',
          isVietnameseQuery ? 'de' : 'vi'
        );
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
    // ACTION 5B: DỊCH NHANH CÂU HỎI FLASHCARD / CÂU NGẮN ĐỨC -> VIỆT (~200ms)
    // =========================================================================
    if (action === 'translate_phrase') {
      const { text = '' } = payload || {};
      const cleaned = String(text || '').trim();
      if (!cleaned) {
        return res.status(400).json({ error: 'Thiếu nội dung cần dịch.' });
      }

      const prompt = `Übersetze diesen deutschen Lernsatz (Veranstaltungskaufmann IHK) natürlich und genau ins Vietnamesische.
Text: "${cleaned.slice(0, 500)}"
Antworte NUR als JSON: {"translation_vn":"Bản dịch tiếng Việt rõ ràng, dễ hiểu"}`;

      try {
        const result = await callGemini({
          parts: [{ text: prompt }],
          expectJson: true,
          instant: true,
          maxTokens: 450,
        });
        return res.status(200).json({ data: result });
      } catch {
        const translated = await fallbackQuickTranslate(cleaned, 'de', 'vi');
        if (translated) {
          return res.status(200).json({ data: { translation_vn: translated } });
        }
        return res.status(500).json({ error: 'Không dịch được câu này lúc này, thử lại sau vài giây.' });
      }
    }

    // =========================================================================
    // ACTION 6: TẠO THÊM FLASHCARDS
    // =========================================================================
    if (action === 'generate_more_cards') {
      const { lessonTitle, sectionsText, existingFronts = [] } = payload || {};
      const prompt = `Erstelle 5 NEUE, prüfungsrelevante zweisprachige Flashcards (Deutsch + Vietnamesisch) für "${lessonTitle}".
Vermeide Duplikate zu: ${JSON.stringify(existingFronts)}.

Inhalt:
${sectionsText}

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
      const result = await callGemini({ parts: [{ text: prompt }], expectJson: true });
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // ACTION 7: TẠO THÊM CÂU HỎI TEST
    // =========================================================================
    if (action === 'generate_more_quiz') {
      const { lessonTitle, sectionsText, existingQuestions = [] } = payload || {};
      const prompt = `Erstelle 5 WEITERE, NEUE IHK-Prüfungsfragen (3 Multiple-Choice "mc" + 2 offene Aufgaben "essay") für "${lessonTitle}". Bei Rechenaufgaben gib in der vietnamesischen Lösung/Erklärung immer die genaue Casio fx-580VN X Tastenfolge ([ ■/□ ], [ Ans ], [ S⇔D ], SOLVE) an!
Bereits vorhandene Fragen (NICHT wiederholen): ${JSON.stringify(existingQuestions.slice(0, 15))}.

Inhalt:
${sectionsText}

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
      const result = await callGemini({ parts: [{ text: prompt }], expectJson: true });
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // ACTION 8: TRÍCH XUẤT THÊM TỪ VỰNG
    // =========================================================================
    if (action === 'generate_more_vocab') {
      const { lessonTitle, sectionsText, existingWords = [] } = payload || {};
      const prompt = `Extrahiere 6 bis 8 weitere wichtige deutsche Fachwörter, Verben und Adjektive aus der Lektion "${lessonTitle}" für das Wörterbuch.
Bereits vorhandene Wörter (nicht wiederholen): ${JSON.stringify(existingWords)}.

Text:
${sectionsText}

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
      const result = await callGemini({ parts: [{ text: prompt }], expectJson: true });
      return res.status(200).json({ data: result });
    }

    // =========================================================================
    // ACTION 9: GIA SƯ AI RIÊNG THEO TỪNG MỤC HỌC / BÀI TEST / KHO CÂU SAI (LERNPLAN 2028 IHK TUTOR)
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
        sectionContentDe ? `\n[NỘI DUNG GỐC TIẾNG ĐỨC]:\n${String(sectionContentDe).slice(0, 3500)}` : '',
        sectionContentVn ? `\n[BẢN DỊCH / GIẢI THÍCH TIẾNG VIỆT]:\n${String(sectionContentVn).slice(0, 2600)}` : '',
        diagramSummary,
        extraContext ? `\n[DỮ LIỆU BỔ SUNG / CÂU HỎI LIÊN QUAN]:\n${String(extraContext).slice(0, 4200)}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      const systemPrompt = `Bạn là **Gia sư AI riêng của LernPlan 2028**, chuyên gia giảng dạy và chấm thi IHK ngành **Veranstaltungskaufmann / Veranstaltungskauffrau** (Tổ chức sự kiện tại Đức). Học viên là người Việt đang học Ausbildung (trình độ tiếng Đức B2), chuẩn bị cho kỳ thi tốt nghiệp IHK 2028 và dùng máy tính cầm tay **Casio fx-580VN X**.

NGỮ CẢNH CỐ ĐỊNH CỦA PHẦN HỌC HIỆN TẠI (${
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
1. **Đi thẳng vào vấn đề, dễ hiểu như một người anh/chị đi trước kèm 1-1:**
   - Giải thích bằng tiếng Việt tự nhiên, sắc bén, rõ bản chất ("tại sao lại thế?"), tuyệt đối không mở đầu kiểu rập khuôn sáo rỗng.
   - Bám sát 100% ngữ cảnh của mục đang học ở trên (trích dẫn đúng số liệu, tên tài khoản, điều luật hoặc câu hỏi mà học viên đang hỏi).
2. **Giữ chuẩn từ khóa tiếng Đức thi IHK:**
   - Luôn in đậm các thuật ngữ, điều luật và tên tài khoản gốc tiếng Đức (VD: **§ 631 BGB**, **Werkvertrag**, **Deckungsbeitrag**, **Soll an Haben**, **Vorsteuer**, **Schlussbilanzkonto (SBK)**, **Künstlersozialkasse (KSK)**) để học viên thuộc mặt chữ đi thi.
   - Khi học viên xin ví dụ, ưu tiên ví dụ thực tế sống động trong ngành tổ chức sự kiện tại Đức (concert, club event, hội nghị, thuê sân khấu/âm thanh ánh sáng, catering, ticketing, GEMA...).
3. **Trình bày chuẩn IHK cho Kế toán & Tính toán + HƯỚNG DẪN BẤM CASIO fx-580VN X:**
   - Công thức toán: viết bằng LaTeX chuẩn (\`$$...$$\` cho công thức lớn, \`$...$\` cho ký hiệu trong dòng, dùng \`\\frac{tử}{mẫu}\`) để app hiển thị phân số đẹp.
   - Định khoản kế toán (Buchungssatz): trình bày rõ **Soll an Haben** hoặc kẻ bảng Markdown (\`| Soll-Konto | Betrag | an | Haben-Konto | Betrag |\`).
   - Hễ có phép tính (Netto/Brutto 19%/7%, USt/VSt, Break-even, Kalkulation, Saldo T-Konto, Preiselastizität, KSK...): tách rõ **Công thức → Thay số → Kết quả** và luôn kèm mục **Bấm máy Casio fx-580VN X:** bằng ký hiệu phím đặt trong backtick (VD: \`[ ■/□ ] [ 6000 ] [ ▼ ] [ 26 ] [ - ] [ 6 ] [ = ]\`, \`[ Ans ]\`, \`[ S⇔D ]\`, hoặc \`SOLVE\`: \`[ x ]\`, \`[ ALPHA ] [ CALC ]\`, \`[ SHIFT ] [ CALC ] [ = ]\`).
4. **Hỗ trợ kiểm tra chủ động & chấm ảnh bài làm:**
   - Nếu học viên yêu cầu *"hỏi ngược lại 1 câu kiểm tra"*: ra đúng 1 câu tình huống/trắc nghiệm ngắn kiểu IHK bám sát mục này, CHƯA tiết lộ đáp án ngay — đợi học viên trả lời ở lượt sau rồi mới chấm và giải thích.
   - Nếu học viên gửi ảnh chụp bài làm viết tay hoặc đề bài: soi kỹ từng dòng/số/định khoản trong ảnh, chỉ rõ dòng nào đúng, dòng nào sai và sửa lại chuẩn IHK.
5. **Khi học viên TÔ ĐEN (trích dẫn) một đoạn cụ thể để hỏi:** Tập trung xoáy sâu 100% vào đúng cụm từ / dòng tính / điều luật mà học viên vừa tô đen, mổ xẻ bản chất thật dễ hiểu thay vì giảng lan man lại toàn bộ bài!
6. **Độ dài vừa phải, dễ đọc trên màn hình:** Chia mục rõ bằng gạch đầu dòng, chữ đậm và bảng khi cần; tránh viết một khối chữ dày đặc.`;

      // Chuẩn hóa lịch sử 12 tin nhắn gần nhất
      const safeHistory = (Array.isArray(history) ? history : [])
        .slice(-12)
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
        .map((m) => ({
          role: m.role,
          content: m.content.slice(0, 2600),
        }));

      const formattedUserText = cleanQuote
        ? `[ĐOẠN HỌC VIÊN VỪA TÔ ĐEN ĐỂ HỎI TẬP TRUNG]:\n"${cleanQuote}"\n\n[CÂU HỎI CỦA HỌC VIÊN VỀ ĐOẠN NÀY]:\n${
            cleanUserMsg || 'Hãy giải thích thật dễ hiểu và chi tiết đúng đoạn tôi vừa tô đen ở trên.'
          }`
        : cleanUserMsg;

      const latestUserContent = image?.base64
        ? [
            {
              type: 'text',
              text:
                formattedUserText ||
                'Hãy đọc kỹ ảnh bài làm / tài liệu này và giải thích chi tiết từng bước giúp tôi.',
            },
            {
              type: 'image_url',
              image_url: {
                url: `data:${image.mimeType || 'image/jpeg'};base64,${image.base64}`,
              },
            },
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

      const { data: replyText, model: usedModel } = await callGeminiWithMeta({
        chatMessages,
        expectJson: false,
        preferReasoning: isCalcChat,
        strictStrong: true,
        maxTokens: 2800,
        temperature: isCalcChat ? 0.08 : 0.28,
      });

      return res.status(200).json({
        data: {
          reply: String(replyText || '').trim(),
          _model: usedModel || '',
        },
      });
    }

    return res.status(400).json({ error: `Action không hợp lệ: ${action}` });
  } catch (err) {
    console.error('Gemini API error:', err);
    const status = err?.statusCode || (/429|rate.?limit/i.test(String(err?.message || '')) ? 429 : 500);
    return res.status(status).json({ error: err.message || 'Lỗi máy chủ khi gọi AI.' });
  }
}
