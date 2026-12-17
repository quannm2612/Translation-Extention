/*
 * Từ khóa (glossary): CSV "ko,vi,ghi_chu" — như bản Windows.
 *  - So khớp tiếng Hàn: bỏ mọi khoảng trắng ở cả hai phía trước khi so.
 *  - So khớp tiếng Việt: trọn từ, không phân biệt hoa thường.
 *  - Chỉ các từ khóa xuất hiện trong câu mới được đưa vào prompt dịch.
 */
export function parseGlossaryCsv(csv) {
  const entries = [];
  const warnings = [];
  const lines = (csv || "").replace(/^\uFEFF/, "").split(/\r?\n/);
  lines.forEach((line, i) => {
    const t = line.trim();
    if (!t || t.startsWith("#")) return;
    const cols = t.split(",").map((c) => c.trim());
    if (i === 0 && /^ko$/i.test(cols[0] || "")) return; // dòng tiêu đề
    if (cols.length < 2 || !cols[0] || !cols[1]) {
      warnings.push(`Dòng ${i + 1} thiếu cột: "${t.slice(0, 40)}"`);
      return;
    }
    entries.push({ ko: cols[0], vi: cols[1], note: cols[2] || "" });
  });
  return { entries, warnings };
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function findInText(entries, text, lang) {
  if (!text) return [];
  if (lang === "ko") {
    const squashed = text.replace(/\s+/g, "");
    return entries.filter((e) => e.ko && squashed.includes(e.ko.replace(/\s+/g, "")));
  }
  const lower = text.toLowerCase();
  return entries.filter((e) => {
    if (!e.vi) return false;
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])${esc(e.vi.toLowerCase())}($|[^\\p{L}\\p{N}])`, "u");
    return re.test(lower);
  });
}

export function sttTerms(entries, langs) {
  const terms = [];
  for (const e of entries) {
    if (langs.includes("ko") && e.ko) terms.push(e.ko);
    if (langs.includes("vi") && e.vi) terms.push(e.vi);
  }
  return [...new Set(terms)].slice(0, 100);
}
