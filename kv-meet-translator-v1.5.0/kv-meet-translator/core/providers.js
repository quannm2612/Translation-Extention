/*
 * Nhà cung cấp model dịch: Anthropic (Claude), OpenAI (GPT), Google (Gemini).
 * Phần này KHÔNG gọi mạng — chỉ dựng yêu cầu, đọc sự kiện streaming và phân loại lỗi,
 * để kiểm thử được trong Node. background.js lo phần fetch.
 *
 *  - Claude: POST /v1/messages, stream:true, sự kiện content_block_delta / text_delta.
 *  - GPT-5.6: POST /v1/responses (Responses API), stream:true, sự kiện response.output_text.delta.
 *    reasoning.effort mặc định của GPT-5.6 là "medium" → đặt "none": dịch từng câu không cần
 *    suy nghĩ dài, đặt none để nhanh và rẻ.
 */
export const MODELS = [
  { id: "gemini-3.8-flash", provider: "gemini", label: "Gemini 3.8 Flash" },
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
  if (/^gemini-/i.test(model)) return "gemini";
  return /^(gpt-|o\d|chatgpt-)/i.test(model || "") ? "openai" : "anthropic";
}

export const PROVIDER_NAMES = { anthropic: "Claude (Anthropic)", openai: "GPT (OpenAI)", gemini: "Gemini (Google)" };
export const KEY_FIELDS = { anthropic: "anthropicKey", openai: "openaiKey", gemini: "geminiKey" };

/**
 * Giảm "suy nghĩ" của Claude: không gửi gì thì Claude 5.x tự suy nghĩ trước khi trả lời (chữ đầu hiện chậm, và phần
 * suy nghĩ tính vào max_tokens nên bản dịch có thể bị cắt). Mỗi đời nhận một giá trị khác nhau, gửi sai là lỗi 400
 * (platform.claude.com → Thinking configuration, 12/2026):
 *  - Haiku 5.5, Sonnet 5, Opus 5: tắt hẳn được. Sonnet 5.5: "between_tools".
 *  - Opus 5.5+, Sonnet 5.6+, Fable/Mythos 5.x: không tắt được → mức thấp nhất.
 *  - Đời cũ (tự tắt sẵn) hoặc model lạ → không gửi gì.
 */
export function claudeThinkingParams(model = "") {
  const m = String(model).toLowerCase();
  if (/haiku-5-5/.test(m) || /(?:sonnet|opus)-5(?!-\d(?!\d))/.test(m)) return { thinking: { type: "disabled" } };
  if (/sonnet-5-5/.test(m)) return { thinking: { type: "between_tools" } };
  if (/(?:sonnet|opus)-5-[5-9]/.test(m) || /(?:fable|mythos)-5/.test(m)) return { output_config: { effort: "low" } };
  return {};
}

/** Claude từ chối (HTTP 400) vì chính tham số suy nghĩ → gọi lại không kèm tham số đó thay vì báo lỗi. */
export function isThinkingParamError(provider, status, body = "") {
  return provider === "anthropic" && status === 400 && /thinking|effort|output_config/i.test(body);
}

export function buildRequest(provider, { model, system, userText, apiKey, maxTokens = 512, thinkingParams = true }) {
  if (provider === "gemini") {
    const genCfg = { maxOutputTokens: Math.max(2048, maxTokens) };
    if (/^gemini-([3-9]|\d{2})/i.test(model || "")) {
      genCfg.thinkingConfig = { thinkingLevel: "low" };
    }
    return {
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: userText }] }],
        generationConfig: genCfg,
      },
    };
  }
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
        store: false,
      },
    };
  }
  const thinking = thinkingParams ? claudeThinkingParams(model) : {};
  // Chỉ 512 token khi chắc chắn model không suy nghĩ; còn lại chừa chỗ cho phần suy nghĩ
  const noThinking = ["disabled", "between_tools"].includes(thinking.thinking?.type);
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
      max_tokens: noThinking ? maxTokens : Math.max(2048, maxTokens),
      stream: true,
      ...thinking,
      system,
      messages: [{ role: "user", content: userText }],
    },
  };
}

/**
 * Đọc MỘT sự kiện streaming (đã JSON.parse từ dòng "data:").
 * Gemini có thể trả chữ cuối và tín hiệu hoàn tất trong cùng sự kiện.
 */
export function readStreamEvent(provider, ev) {
  if (!ev || typeof ev !== "object") return null;
  if (provider === "gemini") {
    if (ev.error) return { error: `Gemini báo lỗi ${ev.error.status || ev.error.code || "stream"}` };
    if (ev.promptFeedback?.blockReason) return { error: "Gemini chặn nội dung câu này", noRetry: true };
    const c = ev.candidates?.[0];
    if (!c) return null;
    if (c.finishReason && c.finishReason !== "STOP") {
      return { error: `Gemini dừng dịch (${c.finishReason})`, noRetry: c.finishReason !== "MAX_TOKENS" };
    }
    const delta = (c.content?.parts || []).filter(p => !p.thought && typeof p.text === "string").map(p => p.text).join("");
    return { delta, complete: c.finishReason === "STOP" };
  }
  if (provider === "openai") {
    if (ev.type === "response.completed") return { complete: true };
    if (ev.type === "response.incomplete") return { error: "GPT trả về bản dịch chưa hoàn chỉnh" };
    if (ev.type === "response.refusal.delta") return { error: "GPT từ chối dịch câu này", noRetry: true };
    if (ev.type === "response.output_text.delta" && typeof ev.delta === "string") return { delta: ev.delta };
    if (ev.type === "error") return { error: ev.message || ev.error?.message || "stream error" };
    if (ev.type === "response.failed") return { error: ev.response?.error?.message || "response failed" };
    return null;
  }
  if (ev.type === "message_stop") return { complete: true };
  if (ev.type === "message_delta" && ev.delta?.stop_reason && !["end_turn", "stop_sequence"].includes(ev.delta.stop_reason)) {
    return { error: `Claude dừng dịch (${ev.delta.stop_reason})`, noRetry: ev.delta.stop_reason === "refusal" };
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
  if (provider === "gemini" && status === 400) {
    return { fatal: true, message: /API_KEY_INVALID|API key not valid/i.test(body)
      ? "API key Gemini không hợp lệ" : "Gemini từ chối cấu hình yêu cầu (HTTP 400)" };
  }
  if (provider === "openai" && status === 429 && /insufficient_quota|billing_hard_limit_reached/i.test(body)) {
    return { fatal: true, message: "Tài khoản OpenAI hết hạn mức/credit" };
  }
  if (provider === "anthropic" && status === 400 && /credit/i.test(body)) {
    return { fatal: true, message: "Tài khoản Anthropic hết credit" };
  }
  if (status === 429) return { fatal: false, message: `${name} đang giới hạn yêu cầu hoặc hết hạn mức (429)` };
  if (provider === "gemini") return { fatal: false, message: `Gemini HTTP ${status}` };
  if (status === 400) return { fatal: true, message: `${name} từ chối yêu cầu: ${body.slice(0, 120)}` };
  return { fatal: false, message: `${name} HTTP ${status}: ${body.slice(0, 120)}` };
}
