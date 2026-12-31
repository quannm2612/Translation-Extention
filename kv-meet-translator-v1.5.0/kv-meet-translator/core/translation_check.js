/*
 * Nhận ra bản dịch hỏng (chuyển từ app KoVi Talk): model nhỏ đôi khi viết cả lời suy nghĩ / giải thích, hoặc dịch luôn
 * cả các câu ngữ cảnh. Giới hạn độ dài ở đây lớn hơn mọi bản dịch thật trong 1.063 câu nhật ký của app đó.
 */
const META = /\b(I'll|I will|I would|would be|translations?|translate|literal(?:ly)?|should I|maybe|keep it|go with|option(?:ally)?|alternatively|the source|the user|means)\b/gi;
const count = (s, re) => (s.match(re) || []).length;

/** Lý do bản dịch bị coi là hỏng (null = dùng được). */
export function suspiciousTranslation(source, translated, targetLang, { withContext = false } = {}) {
  const src = String(source || "").trim(), t = String(translated || "").trim();
  if (!t) return "bản dịch rỗng";
  if (t.length > src.length * 4 + 60) return "dài bất thường, có thể kèm lời giải thích";
  if (withContext && t.length > src.length * 5 + 25) return "dài bất thường, có thể dịch cả câu trước";
  if (count(t, META) >= 2 && !count(src, META)) return "kèm lời giải thích";
  if (targetLang === "ko") {
    const latin = count(t, /[A-Za-z]/g);
    if (latin > count(src, /[A-Za-z]/g) + 20 && latin > count(t, /[\uAC00-\uD7A3]/g)) return "lẫn nhiều chữ Latin";
  }
  return null;
}
