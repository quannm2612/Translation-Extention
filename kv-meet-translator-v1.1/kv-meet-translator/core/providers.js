/*
 * Nhà cung cấp model dịch: Anthropic (Claude) và OpenAI (GPT).
 * Phần này KHÔNG gọi mạng — chỉ dựng yêu cầu, đọc sự kiện streaming và phân loại lỗi,
 * để kiểm thử được trong Node. background.js lo phần fetch.
 *
 *  - Claude: POST /v1/messages, stream:true, sự kiện content_block_delta / text_delta.
 *  - GPT-5.6: POST /v1/responses (Responses API), stream:true, sự kiện response.output_text.delta.
 *    reasoning.effort mặc định của GPT-5.6 là "medium" → đặt "none": dịch từng câu không cần
 *    suy nghĩ dài, đặt none để nhanh và rẻ.
 */
export const MODELS = [
  { id: "claude-haiku-5-5", provider: "anthropic", label: "Claude Haiku 5.5 – nhanh, rẻ nhất (mặc định)" },
  { id: "claude-sonnet-5-5", provider: "anthropic", label: "Claude Sonnet 5.5 – tốt hơn, chậm hơn" },
  { id: "claude-opus-5-5", provider: "anthropic", label: "Claude Opus 5.5 – cao nhất, đắt nhất" },
  { id: "gpt-5.6-luna", provider: "openai", label: "GPT-5.6 Luna – nhanh, rẻ" },
  { id: "gpt-5.6-terra", provider: "openai", label: "GPT-5.6 Terra – cân bằng" },
  { id: "gpt-5.6-sol", provider: "openai", label: "GPT-5.6 Sol – cao nhất, đắt nhất" },
];

export function providerOf(model) {
  const known = MODELS.find((m) => m.id === model);
  if (known) return known.provider;
  return /^(gpt-|o\d|chatgpt-)/i.test(model || "") ? "openai" : "anthropic";
}

export const PROVIDER_NAMES = { anthropic: "Claude (Anthropic)", openai: "GPT (OpenAI)" };
export const KEY_FIELDS = { anthropic: "anthropicKey", openai: "openaiKey" };

export function buildRequest(provider, { model, system, userText, apiKey, maxTokens = 512 }) {
  if (provider === "openai") {
    return {
      url: "https://api.openai.com/v1/responses",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: {
        model,
        instructions: system,
        input: userText,
        reasoning: { effort: "none" },
        max_output_tokens: maxTokens,
        stream: true,
        store: false, // không lưu nội dung cuộc họp trên máy chủ OpenAI
      },
    };
  }
  return {
    url: "https://api.anthropic.com/v1/messages",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: {
      model,
      max_tokens: maxTokens,
      stream: true,
      system,
      messages: [{ role: "user", content: userText }],
    },
  };
}

/**
 * Đọc MỘT sự kiện streaming (đã JSON.parse từ dòng "data:").
 * Trả về { delta } khi có chữ mới, { error } khi máy chủ báo lỗi giữa chừng, hoặc null.
 */
export function readStreamEvent(provider, ev) {
  if (!ev || typeof ev !== "object") return null;
  if (provider === "openai") {
    if (ev.type === "response.output_text.delta" && typeof ev.delta === "string") return { delta: ev.delta };
    if (ev.type === "error") return { error: ev.message || ev.error?.message || "stream error" };
    if (ev.type === "response.failed") return { error: ev.response?.error?.message || "response failed" };
    return null;
  }
  if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") return { delta: ev.delta.text };
  if (ev.type === "error") return { error: ev.error?.message || "stream error" };
  return null;
}

/** Phân loại lỗi HTTP: fatal = sửa cấu hình mới hết (tự tạm dừng), còn lại thử lại. */
export function classifyHttpError(provider, status, body = "") {
  const name = PROVIDER_NAMES[provider];
  if (status === 401) return { fatal: true, message: `API key ${name} không hợp lệ` };
  if (status === 403) return { fatal: true, message: `API key ${name} không có quyền dùng model này` };
  if (status === 404) return { fatal: true, message: `Sai tên model ${name} — kiểm tra trong ⚙ Cài đặt` };
  if (provider === "openai" && status === 429 && /insufficient_quota|quota|billing/i.test(body)) {
    return { fatal: true, message: "Tài khoản OpenAI hết hạn mức/credit" };
  }
  if (provider === "anthropic" && status === 400 && /credit/i.test(body)) {
    return { fatal: true, message: "Tài khoản Anthropic hết credit" };
  }
  if (status === 400) return { fatal: true, message: `${name} từ chối yêu cầu: ${body.slice(0, 120)}` };
  return { fatal: false, message: `${name} HTTP ${status}: ${body.slice(0, 120)}` };
}
