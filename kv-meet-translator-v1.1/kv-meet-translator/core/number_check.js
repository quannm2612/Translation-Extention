/*
 * NumberCheck — chuyển từ bản Windows: so con số giữa câu gốc và bản dịch.
 *  - Quy ước Việt: 1.000 = một nghìn, 1,5 = thập phân. Hàn/Anh: ngược lại.
 *  - Trường hợp mơ hồ (1.5 trong tiếng Việt, 1,5 trong tiếng Hàn): giữ CẢ HAI cách hiểu.
 *  - Đơn vị: 천/만/억/조 và trăm/nghìn/ngàn/triệu/tỷ; phần trăm so riêng với phần trăm.
 *  - Chỉ gắn cờ khi số ở câu GỐC không tìm thấy trong bản dịch; trả về vị trí để tô đỏ.
 */
const KO_UNITS = { "천": 1e3, "만": 1e4, "억": 1e8, "조": 1e12 };
const VI_UNITS = { "trăm": 100, "nghìn": 1e3, "ngàn": 1e3, "triệu": 1e6, "tỷ": 1e9, "tỉ": 1e9 };
const NUM_RE = /(\d+(?:[.,]\d+)*)(\s*)((?:[천만억조])+|%|(?:trăm|nghìn|ngàn|triệu|tỷ|tỉ)\b)?/giu;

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

function unitFactor(unit) {
  if (!unit || unit === "%") return 1;
  const u = unit.trim().toLowerCase();
  if (VI_UNITS[u]) return VI_UNITS[u];
  let f = 1;
  for (const ch of unit) f *= KO_UNITS[ch] || 1;
  return f;
}

export function extractNumbers(text, lang) {
  const out = [];
  NUM_RE.lastIndex = 0;
  let m;
  while ((m = NUM_RE.exec(text)) !== null) {
    const [whole, raw, , unit] = m;
    const isPct = unit === "%";
    const factor = unitFactor(isPct ? null : unit);
    const values = literalCandidates(raw, lang).map((v) => v * factor);
    if (!values.length) continue;
    out.push({ values, isPct, start: m.index, end: m.index + whole.trimEnd().length, raw: whole.trim() });
  }
  return out;
}

const close = (a, b) => Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b)) * 1e-9 + 1e-9;

export function checkNumbers(sourceText, sourceLang, targetText, targetLang) {
  const src = extractNumbers(sourceText, sourceLang);
  const tgt = extractNumbers(targetText, targetLang);
  const missing = src.filter((s) =>
    !tgt.some((t) => t.isPct === s.isPct && s.values.some((sv) => t.values.some((tv) => close(sv, tv)))));
  return { ok: missing.length === 0, missing, sourceSpans: missing.map((x) => [x.start, x.end]) };
}
