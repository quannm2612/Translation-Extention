/*
 * NumberCheck — chuyển từ bản Windows: so con số giữa câu gốc và bản dịch.
 *  - Quy ước Việt: 1.000 = một nghìn, 1,5 = thập phân. Hàn/Anh: ngược lại.
 *  - Trường hợp mơ hồ (1.5 trong tiếng Việt, 1,5 trong tiếng Hàn): giữ CẢ HAI cách hiểu.
 *  - Đơn vị: 십/백/천/만/억/조 và trăm/nghìn/ngàn/triệu/tỷ; phần trăm (%, 퍼센트, 프로, phần trăm)
 *    so riêng với phần trăm.
 *  - Số ghép được cộng lại: 1억 2천만 = 120 triệu; 1 triệu 500 nghìn = 150만.
 *  - "rưỡi" / "반" sau số = thêm một nửa (2 triệu rưỡi = 2,5 triệu; 2시간 반 = 2,5 giờ);
 *    "3 giờ rưỡi" / "3시 반" còn hiểu là 3 giờ 30 phút.
 *  - Chỉ gắn cờ khi số ở câu GỐC không tìm thấy trong bản dịch; trả về vị trí để tô đỏ.
 */
const KO_UNITS = { "십": 10, "백": 100, "천": 1e3, "만": 1e4, "억": 1e8, "조": 1e12 };
const VI_UNITS = { "trăm": 100, "nghìn": 1e3, "ngàn": 1e3, "triệu": 1e6, "tỷ": 1e9, "tỉ": 1e9 };
// Lưu ý: \b của JavaScript chỉ hiểu chữ ASCII ("tỷ", "tỉ" có dấu sẽ không khớp) → dùng (?![\p{L}\p{N}])
const NOT_LETTER = "(?![\\p{L}\\p{N}])";
const PCT_WORDS = `%|퍼센트|프로(?!젝트|그램|세스|필|모션|듀서|토콜|포즈|야구)|phần\\s+trăm${NOT_LETTER}`;
const UNIT_WORDS = `(?:[십백천만억조])+|(?:trăm|nghìn|ngàn|triệu|tỷ|tỉ)${NOT_LETTER}`;
const NUM_RE = new RegExp(`(\\d+(?:[.,]\\d+)*)(\\s*)(${PCT_WORDS}|${UNIT_WORDS})?`, "giu");
// Một nửa ngay sau số (+ đơn vị/lượng từ ngắn): "2 tiếng rưỡi", "3 giờ rưỡi", "2시간 반", "1년 반"
const HALF_VI = /^\s*(?:(giờ|tiếng|năm|tháng|tuần|ngày|lần|[\p{L}]{1,6})\s+)?rưỡi(?![\p{L}\p{N}])/iu;
const HALF_KO = /^\s*(시간|시|년|개월|달|주|일|배|[가-힣]{1,2})?\s*반(?![가-힣])/u;

// Số viết bằng chữ phổ biến khi dịch tự nhiên: "천만 원" (không có số 1 đầu), "만원", "một triệu", "mười triệu", "nửa triệu"
const KO_BARE_UNIT_RE = /(?<![\d가-힣])(십만|백만|천만|십억|백억|천억|만|억|조|천|백)(?=$|[\s.,?!%)]|(?:원|동|달러|유로|엔|개|명|분|건|번|회|차|배|년|개월)(?=$|[\s.,?!%)]|(?:은|는|이|가|을|를|의|에|에서|로|으로|와|과|도|만|부터|까지|쯤|정도|이에요|예요|입니다|입니까|이고|이나)(?![가-힣])))/gu;
const VI_WORD_DIGITS = {
  "một": 1, "hai": 2, "ba": 3, "bốn": 4, "tư": 4, "năm": 5, "lăm": 5,
  "sáu": 6, "bảy": 7, "tám": 8, "chín": 9, "mười": 10, "nửa": 0.5,
};
const VI_WORD_NUM_RE = /(?<![\p{L}\p{N}])(một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười|nửa)\s+(trăm\s+triệu|trăm\s+nghìn|trăm\s+ngàn|trăm|nghìn|ngàn|triệu|tỷ|tỉ)(?:\s+(rưỡi))?(?![\p{L}\p{N}])/giu;

function extractWordNumbers(text, lang) {
  const out = [];
  if (lang === "ko") {
    KO_BARE_UNIT_RE.lastIndex = 0;
    let m;
    while ((m = KO_BARE_UNIT_RE.exec(text)) !== null) {
      out.push({ values: [unitFactor(m[1])], isPct: false, optional: true, start: m.index, end: m.index + m[0].length, raw: m[1] });
    }
  } else if (lang === "vi") {
    VI_WORD_NUM_RE.lastIndex = 0;
    let m;
    while ((m = VI_WORD_NUM_RE.exec(text)) !== null) {
      const base = VI_WORD_DIGITS[m[1].toLowerCase()];
      const u = m[2].toLowerCase().replace(/\s+/g, " ");
      const factor = u === "trăm triệu" ? 1e8 : u === "trăm nghìn" || u === "trăm ngàn" ? 1e5 : (VI_UNITS[u] || 1);
      const val = (base + (m[3] ? 0.5 : 0)) * factor;
      out.push({ values: [val], isPct: false, optional: true, start: m.index, end: m.index + m[0].length, raw: m[0] });
    }
  }
  return out;
}

function literalCandidates(raw, lang) {
  const thousandSep = lang === "vi" ? "." : ",";
  const decimalSep = lang === "vi" ? "," : ".";
  const out = new Set();
  const plain = raw.replace(new RegExp(`\\${decimalSep}`, "g"), "#")
    .replace(new RegExp(`\\${thousandSep}`, "g"), "")
    .replace(/#/g, ".");
  if ((plain.match(/\./g) || []).length <= 1) out.add(parseFloat(plain));
  // Dấu phân cách "lạ" (dấu thập phân của ngôn ngữ kia): nếu không theo nhóm 3 chữ số → có thể là thập phân
  if (raw.includes(thousandSep) && !raw.includes(decimalSep)) {
    const parts = raw.split(thousandSep);
    const grouped = parts.slice(1).every((p) => p.length === 3);
    // Nhóm đủ 3 chữ số (1.000) → chắc chắn là phân cách nghìn.
    // Không đủ (1.5) → mơ hồ: giữ CẢ cách hiểu "15" lẫn "1,5".
    if (!grouped) out.add(parseFloat(parts[0] + "." + parts.slice(1).join("")));
  }
  return [...out].filter((v) => Number.isFinite(v));
}

const isPctUnit = (u) => !!u && /^(%|퍼센트|프로|phần\s+trăm)$/iu.test(u.trim());

function unitFactor(unit) {
  if (!unit || isPctUnit(unit)) return 1;
  const u = unit.trim().toLowerCase();
  if (VI_UNITS[u]) return VI_UNITS[u];
  let f = 1;
  for (const ch of unit) f *= KO_UNITS[ch] || 1;
  return f;
}

/** Các con số trong câu. Phần tử có `parts` là số ghép đã cộng; `optional` = chỉ dùng để so khớp. */
export function extractNumbers(text, lang) {
  const raw = [];
  NUM_RE.lastIndex = 0;
  let m;
  while ((m = NUM_RE.exec(text)) !== null) {
    const [whole, digits, , unit] = m;
    const isPct = isPctUnit(unit);
    const factor = unitFactor(isPct ? null : unit);
    const base = literalCandidates(digits, lang);
    if (!base.length) continue;
    let end = m.index + whole.trimEnd().length;
    const values = base.map((v) => v * factor);
    const rest = text.slice(m.index + whole.length);
    const half = (lang === "vi" ? HALF_VI : HALF_KO).exec(lang === "vi" ? rest : text.slice(end));
    const extra = [];
    if (half && !isPct) {
      for (const v of base) values.push((v + 0.5) * factor);
      const counter = (half[1] || "").toLowerCase();
      if (counter === "giờ" || counter === "시") {
        // 3 giờ rưỡi = 3:30 → thêm số 30 (chỉ để so khớp, không bắt buộc có trong bản dịch)
        extra.push({ values: [30], isPct: false, optional: true, start: end, end, raw: "30" });
      }
    }
    raw.push({ values, isPct, factor, start: m.index, end, raw: whole.trim() }, ...extra);
  }
  const merged = mergeCompounds(raw, text);
  return [...merged, ...extractWordNumbers(text, lang)];
}

// Ghép các số liền nhau có đơn vị giảm dần: [1억][2천만] → 1억 2천만 = 120.000.000
function mergeCompounds(list, text) {
  const out = [];
  for (const cur of list) {
    const prev = out[out.length - 1];
    const canMerge = prev && !cur.optional && !prev.optional && !prev.isPct && !cur.isPct &&
      // "1 triệu 322.400", "132만 2,400": phần sau không có đơn vị nhưng nhỏ hơn đơn vị trước → vẫn là một số
      prev.factor > 1 && (cur.factor > 1 || (/\d{3}/.test(cur.raw) && Math.max(...cur.values) < prev.factor)) &&
      /^\s*$/.test(text.slice(prev.end, cur.start)) &&
      Math.min(...prev.values) >= Math.max(...cur.values);
    if (!canMerge) { out.push(cur); continue; }
    const parts = prev.parts || [{ ...prev }];
    const values = [];
    for (const a of prev.values) for (const b of cur.values) values.push(a + b);
    out[out.length - 1] = {
      values, isPct: false, factor: cur.factor, start: prev.start, end: cur.end,
      raw: text.slice(prev.start, cur.end), parts: [...parts, { ...cur }],
    };
  }
  return out;
}

// ---------------------------------------------------------------- Số nhỏ viết bằng chữ trong bản dịch
// "2개" → "hai cái", "2 máy" → "두 기기", "5시" → "năm giờ": dịch đúng, không phải lệch số. Chỉ số 1–99 và chỉ khi
// bản dịch có ĐÚNG từ chỉ số đó; số lớn vẫn phải là chữ số.
const VI_ONES = ["", "một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "tám", "chín"];
const KO_SINO = ["", "일", "이", "삼", "사", "오", "육", "칠", "팔", "구"];
const KO_NATIVE = ["", "하나", "둘", "셋", "넷", "다섯", "여섯", "일곱", "여덟", "아홉"];
const KO_NATIVE_SHORT = ["", "한", "두", "세", "네", "다섯", "여섯", "일곱", "여덟", "아홉"];
const KO_NATIVE_TENS = ["", "열", "스물", "서른", "마흔", "쉰", "예순", "일흔", "여든", "아흔"];

function numberWords(n, lang) {
  if (!Number.isInteger(n) || n < 1 || n > 99) return [];
  const t = Math.floor(n / 10), o = n % 10;
  if (lang === "ko") {
    return [...new Set([
      `${t === 0 ? "" : t === 1 ? "십" : `${KO_SINO[t]}십`}${KO_SINO[o]}`,
      KO_NATIVE_TENS[t] + KO_NATIVE[o],
      KO_NATIVE_TENS[t] + KO_NATIVE_SHORT[o],
      ...(n === 20 ? ["스무"] : []),
    ])];
  }
  if (t === 0) return [VI_ONES[o], ...(o === 4 ? ["tư"] : [])];
  const head = t === 1 ? "mười" : `${VI_ONES[t]} mươi`;
  if (o === 0) return [head];
  return [
    `${head} ${VI_ONES[o]}`,
    ...(o === 1 && t > 1 ? [`${head} mốt`] : []),
    ...(o === 4 && t > 1 ? [`${head} tư`] : []),
    ...(o === 5 ? [`${head} lăm`, `${head} nhăm`] : []),
  ];
}

// Âm tiết Hàn một chữ ("이", "일", "네"…) có trong rất nhiều từ khác → chỉ nhận khi đứng đầu từ và ngay sau là từ đếm
const KO_COUNTER = "개|명|시|분|번|잔|병|장|권|살|달|일|월|층|호|원|동|인분|그릇|마리|대|주|년|가지|곳|사람|시간|번째|째";

function hasNumberWord(text, n, lang) {
  return numberWords(n, lang).some((w) => {
    let after = NOT_LETTER;
    if (lang === "ko") {
      after = w.length > 1 ? "" : `(?=\\s?(?:${KO_COUNTER}))`;
      if (w === "두" || w === "세") after = `(?=\\s?(?:${KO_COUNTER})|\\s[가-힣])`; // "두 기기": gần như luôn là số
    }
    return new RegExp(`(?<![\\p{L}\\p{N}])${w}${after}`, "iu").test(text);
  });
}

const close = (a, b) => Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b)) * 1e-9 + 1e-9;
const hit = (s, pool) => pool.some((t) => t.isPct === s.isPct && s.values.some((sv) => t.values.some((tv) => close(sv, tv))));

export function checkNumbers(sourceText, sourceLang, targetText, targetLang) {
  const src = extractNumbers(sourceText, sourceLang);
  const tgtEntries = extractNumbers(targetText, targetLang);
  // Bản dịch: cả số ghép lẫn từng phần của nó đều dùng để so
  const tgt = tgtEntries.flatMap((t) => (t.parts ? [t, ...t.parts] : [t]));
  const found = (s) => hit(s, tgt) || (!s.isPct && s.values.some((v) => hasNumberWord(targetText, v, targetLang)));
  const missing = src.filter((s) => !s.optional && !found(s) && !(s.parts && s.parts.every(found)));
  return { ok: missing.length === 0, missing, sourceSpans: missing.map((x) => [x.start, x.end]) };
}
