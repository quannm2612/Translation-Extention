/*
 * Phân tích tin nhắn Soniox + phân loại lỗi — như bản Windows.
 *  - Token mang sẵn dấu cách → nối liền. "<end>" là tín hiệu, không phải nội dung.
 *  - 400/401/402/403: kết nối lại cũng không hết lỗi (sai cấu hình / sai key / hết tiền / không có quyền).
 */
export const NON_RETRYABLE = new Set([400, 401, 402, 403]);

export function isRetryable(code) {
  const n = parseInt(code, 10);
  return Number.isNaN(n) ? true : !NON_RETRYABLE.has(n);
}

export function parseSonioxMessage(data) {
  const out = { finalTokens: [], partial: "", endpoint: false, finished: !!data.finished, error: null };
  if (data.error_code || data.error_type) {
    out.error = {
      code: parseInt(data.error_code, 10) || null,
      message: `[${data.error_code ?? "?"} ${data.error_type ?? ""}] ${data.error_message ?? ""}`.trim(),
      retryable: isRetryable(data.error_code),
    };
    return out;
  }
  for (const t of data.tokens || []) {
    if (!t.text) continue;
    if (t.text === "<end>") {
      if (t.is_final) out.endpoint = true;
      continue;
    }
    if (t.is_final) out.finalTokens.push({ text: t.text, isFinal: true, language: t.language || null });
    else out.partial += t.text;
  }
  return out;
}

export function buildStartRequest({ language, strict = true, glossaryTerms = [] }) {
  const req = {
    model: "stt-rt-v5",
    audio_format: "pcm_s16le",
    sample_rate: 16000,
    num_channels: 1,
    enable_endpoint_detection: true,
  };
  if (language === "auto") {
    req.language_hints = ["ko", "vi"];
    req.enable_language_identification = true;
  } else {
    req.language_hints = [language];
    req.language_hints_strict = strict;
    req.enable_language_identification = true; // vẫn lấy nhãn ngôn ngữ cho từng token
  }
  // Lưu ý: chưa gửi từ khóa vào Soniox ở bản này (chưa kiểm chứng được schema "context"
  // trên phiên bản API hiện tại; gửi sai sẽ làm hỏng cả phiên). Từ khóa vẫn dùng khi dịch.
  void glossaryTerms;
  return req;
}
