/*
 * Từ khóa (glossary): CSV "ko,vi,ghi_chu" — hỗ trợ cả cột bọc trong dấu ngoặc kép "...".
 *  - So khớp tiếng Hàn / thuật ngữ pha tiếng Anh: bỏ khoảng trắng + không phân biệt hoa thường.
 *  - So khớp tiếng Việt: trọn từ Unicode, không phân biệt hoa thường.
 *  - Chỉ các từ khóa xuất hiện trong câu mới được đưa vào prompt dịch; toàn bộ danh sách (tối đa 150 từ)
 *    được gửi vào Soniox context.terms để nhận dạng giọng nói chuẩn tên riêng / chuyên ngành.
 */
function splitCsvLine(line) {
  const cols = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (ch === "," && !inQuotes) {
      cols.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}

export function parseGlossaryCsv(csv) {
  const entries = [];
  const warnings = [];
  const lines = (csv || "").replace(/^\uFEFF/, "").split(/\r?\n/);
  lines.forEach((line, i) => {
    const t = line.trim();
    if (!t || t.startsWith("#")) return;
    const cols = splitCsvLine(t);
    if (i === 0 && /^ko$/i.test(cols[0] || "")) return; // dòng tiêu đề
    if (cols.length < 2 || !cols[0] || !cols[1]) {
      warnings.push(`Dòng ${i + 1} thiếu cột: "${t.slice(0, 40)}"`);
      return;
    }
    entries.push({ ko: cols[0], vi: cols[1], note: cols.slice(2).join(", ").trim() });
  });
  return { entries, warnings };
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function findInText(entries, text, lang) {
  if (!text || !entries?.length) return [];
  if (lang === "ko") {
    const squashed = text.replace(/\s+/g, "").toLowerCase();
    return entries.filter((e) => e.ko && squashed.includes(e.ko.replace(/\s+/g, "").toLowerCase()));
  }
  const lower = text.toLowerCase();
  return entries.filter((e) => {
    if (!e.vi) return false;
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])${esc(e.vi.toLowerCase())}($|[^\\p{L}\\p{N}])`, "u");
    return re.test(lower);
  });
}

export function sttTerms(entries, langs, maxTerms = 150) {
  const terms = [];
  for (const e of entries || []) {
    if (langs.includes("ko") && e.ko) terms.push(e.ko.trim());
    if (langs.includes("vi") && e.vi) terms.push(e.vi.trim());
  }
  return [...new Set(terms.filter((t) => t.length >= 2))].slice(0, maxTerms);
}
