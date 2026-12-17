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
  const out = {
    finalTokens: [],
    partial: "",
    translatedFinalTokens: [],
    translatedPartial: "",
    endpoint: false,
    finished: !!data.finished,
    error: null,
  };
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
    if (t.text === "<end>" || t.text === "<fin>") {
      if (t.is_final) out.endpoint = true;
      continue;
    }
    if (t.translation_status === "translation") {
      if (t.is_final) {
        out.translatedFinalTokens.push({
          text: t.text,
          isFinal: true,
          language: t.language || null,
          sourceLanguage: t.source_language || null,
        });
      } else {
        out.translatedPartial += t.text;
      }
      continue;
    }
    if (t.is_final) out.finalTokens.push({ text: t.text, isFinal: true, language: t.language || null });
    else out.partial += t.text;
  }
  return out;
}

/*
 * Model nhận dạng giọng nói (real-time) — theo docs.soniox.com/stt/models (12/2026):
 *  - stt-rt-v6: mới nhất, thay thẳng cho v5 (chỉ đổi tên model).
 *  - stt-rt-v5: Soniox gỡ ngày 15/12/2026 (sau đó tự chuyển sang v6).
 * Trang Cài đặt có nút tải danh sách model trực tiếp từ GET /v1/models để chọn model mới hơn.
 */
export const DEFAULT_SONIOX_MODEL = "stt-rt-v6";
export const SONIOX_MODELS = [
  { id: "stt-rt-v6", label: "stt-rt-v6 – mới nhất (khuyên dùng)", strict: true },
  { id: "stt-rt-v5", label: "stt-rt-v5 – cũ, Soniox gỡ ngày 15/12/2026", strict: true },
];
export const SONIOX_MODELS_URL = "https://api.soniox.com/v1/models";

/** Lọc phản hồi GET /v1/models → danh sách model real-time { id, label, strict }. */
export function pickRealtimeModels(json) {
  const list = Array.isArray(json?.models) ? json.models : [];
  return list
    .filter((m) => m && typeof m.id === "string" && m.transcription_mode === "real_time")
    .map((m) => ({
      id: m.id,
      label: m.aliased_model_id ? `${m.id} → ${m.aliased_model_id}` : `${m.id}${m.name && m.name !== m.id ? ` – ${m.name}` : ""}`,
      strict: m.supports_language_hints_strict !== false,
      alias: !!m.aliased_model_id,
    }))
    .sort((a, b) => Number(a.alias) - Number(b.alias) || b.id.localeCompare(a.id, "en", { numeric: true }));
}

/** Giữ phiên sống khi không có âm thanh (micro tắt, chưa ai vào họp): Soniox đóng sau 20 s im. */
export const KEEPALIVE_MESSAGE = JSON.stringify({ type: "keepalive" });

export function buildStartRequest({ language, model = DEFAULT_SONIOX_MODEL, strict = true, translate = false, glossaryTerms = [] }) {
  const req = {
    model: model || DEFAULT_SONIOX_MODEL,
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
    if (strict) req.language_hints_strict = true; // model không hỗ trợ thì bỏ hẳn trường này
    req.enable_language_identification = true; // vẫn lấy nhãn ngôn ngữ cho từng token
  }
  if (translate) {
    if (language === "ko") req.translation = { type: "one_way", target_language: "vi" };
    else if (language === "vi") req.translation = { type: "one_way", target_language: "ko" };
    else req.translation = { type: "two_way", language_a: "ko", language_b: "vi" };
  }
  // Lưu ý: chưa gửi từ khóa vào Soniox ở bản này (chưa kiểm chứng được schema "context"
  // trên phiên bản API hiện tại; gửi sai sẽ làm hỏng cả phiên). Từ khóa vẫn dùng khi dịch LLM.
  void glossaryTerms;
  return req;
}
