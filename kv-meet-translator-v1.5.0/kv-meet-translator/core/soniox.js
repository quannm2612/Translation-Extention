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
    finalTokens: [], partial: "", endpoint: false, finished: !!data.finished, error: null,
    procMs: Number.isFinite(data.total_audio_proc_ms) ? data.total_audio_proc_ms : null, // Soniox đã nghe tới đâu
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
    // Soniox đôi khi trả token hỏng dạng "\uFFFD<end>" (mảnh ký tự lỗi dính vào dấu hết câu): so đúng "<end>" thì
    // trượt, câu không được chốt và dính ký tự lạ → bỏ ký tự lỗi rồi tách dấu hết câu ở cuối token.
    let text = String(t.text || "").replaceAll("\uFFFD", "");
    const marker = /<(?:end|fin)>\s*$/.exec(text);
    if (marker) {
      if (t.is_final) out.endpoint = true;
      text = text.slice(0, marker.index);
      if (!text.trim()) continue;
    }
    if (!text) continue;
    if (t.is_final) {
      const tok = { text, isFinal: true, language: t.language || null };
      if (t.speaker != null && t.speaker !== "") tok.speaker = String(t.speaker);
      if (Number.isFinite(t.start_ms)) tok.startMs = t.start_ms;
      out.finalTokens.push(tok);
    }
    else out.partial += text;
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

export function buildStartRequest({
  language,
  model = DEFAULT_SONIOX_MODEL,
  strict = true,
  glossaryTerms = [],
  meetingContext = "",
  diarize = false,
  maxEndpointDelayMs = null,
}) {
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
    if (strict) req.language_hints_strict = true; // model không hỗ trợ hoặc bật chêm tiếng Anh thì tắt
    req.enable_language_identification = true; // vẫn lấy nhãn ngôn ngữ cho từng token
  }
  if (diarize) req.enable_speaker_diarization = true;
  if (Number.isFinite(maxEndpointDelayMs) && maxEndpointDelayMs >= 500 && maxEndpointDelayMs <= 3000) {
    req.max_endpoint_delay_ms = Math.round(maxEndpointDelayMs);
  }
  // Chuẩn Soniox Real-Time WebSocket context schema (stt-rt-v6): terms + text để tăng độ chính xác tên riêng / thuật ngữ
  const terms = [...new Set((glossaryTerms || []).map((t) => String(t || "").trim()).filter((t) => t.length >= 2))].slice(0, 150);
  const ctxText = String(meetingContext || "").trim().slice(0, 2000);
  if (terms.length || ctxText) {
    req.context = {};
    if (ctxText) req.context.text = ctxText;
    if (terms.length) req.context.terms = terms;
  }
  return req;
}
