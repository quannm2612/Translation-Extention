/*
 * Tên người, nơi hay nhắc tới (người dùng tự ghi), dạng "Tuấn (뚜언), Minji (민지)": vào context.terms của Soniox và một
 * dòng trong prompt dịch. Đo ở app KoVi Talk (27/12/2026): câu có tên bị nghe sai dịch đúng 5/18 → 12/12.
 * Chỉ ghi TÊN: thêm câu mô tả chủ đề thì các câu khác bị kéo theo chủ đề đó.
 */
const MAX_CHARS = 300;

export function cleanKnownNames(raw) {
  const parts = [];
  let length = 0;
  for (const p of String(raw || "").split(/[,;\n，、]/)) {
    const t = p.replace(/[<>"`{}]/g, " ").replace(/\s+/g, " ").trim();
    if (!t || parts.includes(t)) continue;
    if (length + t.length + 2 > MAX_CHARS) break;
    parts.push(t);
    length += t.length + 2;
  }
  return parts.join(", ");
}

/** Cách viết của từng tên hợp với ngôn ngữ của luồng: Hangul cho tiếng Hàn, Latin cho tiếng Việt; chỉ có một cách thì gửi cả hai. */
export function knownNameTerms(raw, langs) {
  const out = [];
  for (const entry of cleanKnownNames(raw).split(", ")) {
    const forms = entry.split(/[()/=]/).map((t) => t.trim()).filter((t) => t.length > 1);
    const ko = forms.filter((t) => /[\uAC00-\uD7A3]/.test(t)), other = forms.filter((t) => !ko.includes(t));
    if (langs.includes("ko")) out.push(...(ko.length ? ko : other));
    if (langs.includes("vi")) out.push(...(other.length ? other : ko));
  }
  return [...new Set(out)];
}
