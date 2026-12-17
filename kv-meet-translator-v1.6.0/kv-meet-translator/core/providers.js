/*
 * Nhà cung cấp model dịch: Soniox (dịch trực tiếp), Google (Gemini), Anthropic (Claude), OpenAI (GPT).
 * Phần này KHÔNG gọi mạng — chỉ dựng yêu cầu, lọc danh sách model, đọc sự kiện streaming và phân loại lỗi,
 * để kiểm thử được trong Node. background.js và options.js lo phần fetch.
 *
 *  - Soniox: dịch ngay trên cùng WebSocket STT (không gọi REST LLM).
 *  - Gemini: POST /v1beta/models/{model}:streamGenerateContent?alt=sse, tự điều chỉnh thinkingConfig theo đời model.
 *  - Claude: POST /v1/messages, stream:true, sự kiện content_block_delta / text_delta.
 *  - OpenAI: POST /v1/responses (Responses API), stream:true, tự điều chỉnh reasoning.effort theo đời model.
 */
export const SONIOX_TRANSLATE_MODEL = "soniox-native";

export const MODELS = [
  { id: SONIOX_TRANSLATE_MODEL, provider: "soniox", label: "Soniox – tự dịch trực tiếp (không cần key hãng khác)" },
  { id: "gemini-3.8-flash", provider: "gemini", label: "Gemini 3.8 Flash" },
  { id: "gemini-3.5-flash-lite", provider: "gemini", label: "Gemini 3.5 Flash-Lite – nhanh, tiết kiệm" },
  { id: "claude-haiku-5-5", provider: "anthropic", label: "Claude Haiku 5.5 – nhanh, rẻ nhất (mặc định)" },
  { id: "claude-sonnet-5-5", provider: "anthropic", label: "Claude Sonnet 5.5 – tốt hơn, chậm hơn" },
  { id: "claude-opus-5-5", provider: "anthropic", label: "Claude Opus 5.5 – cao nhất, đắt nhất" },
  { id: "gpt-6-luna", provider: "openai", label: "GPT-6 Luna – nhanh, rẻ nhất" },
  { id: "gpt-5.6-luna", provider: "openai", label: "GPT-5.6 Luna – nhanh" },
  { id: "gpt-5.6-terra", provider: "openai", label: "GPT-5.6 Terra – cân bằng" },
  { id: "gpt-5.6-sol", provider: "openai", label: "GPT-5.6 Sol – cao nhất, đắt nhất" },
];

export const LLM_PROVIDERS = ["gemini", "anthropic", "openai"];

export function providerOf(model) {
  const id = String(model || "").trim();
  if (id === SONIOX_TRANSLATE_MODEL || /^soniox\b/i.test(id)) return "soniox";
  const known = MODELS.find((m) => m.id === id);
  if (known) return known.provider;
  if (/^(gemini-|gemma-)/i.test(id)) return "gemini";
  if (/^(gpt-|o\d|chatgpt-)/i.test(id)) return "openai";
  return "anthropic";
}

export const PROVIDER_NAMES = {
  soniox: "Soniox (tự dịch trực tiếp)",
  gemini: "Gemini (Google)",
  anthropic: "Claude (Anthropic)",
  openai: "GPT (OpenAI)",
};

export const KEY_FIELDS = {
  soniox: "sonioxKey",
  gemini: "geminiKey",
  anthropic: "anthropicKey",
  openai: "openaiKey",
};

/** Dựng yêu cầu GET danh sách model từ API của từng hãng LLM. */
export function buildListModelsRequest(provider, apiKey) {
  if (provider === "gemini") {
    return {
      url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200",
      headers: { "x-goog-api-key": apiKey },
    };
  }
  if (provider === "openai") {
    return {
      url: "https://api.openai.com/v1/models",
      headers: { authorization: `Bearer ${apiKey}` },
    };
  }
  if (provider === "anthropic") {
    return {
      url: "https://api.anthropic.com/v1/models?limit=100",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true",
      },
    };
  }
  throw new Error(`Không hỗ trợ tải danh sách model cho: ${provider}`);
}

const GEMINI_SKIP_RE = /(embedding|imagen|veo|lyria|tts|transcribe|live|image|aqa|robotics|computer-use|deep-research|learnlm|audio|vision)/i;
const OPENAI_SKIP_RE = /(audio|realtime|transcribe|tts|image|dall-e|whisper|embedding|moderation|search|instruct|codex|sora|diarize)/i;

/** Lọc phản hồi GET models của từng hãng → [{ id, provider, label }] để đưa vào menu chọn. */
export function pickProviderModels(provider, json) {
  if (provider === "gemini") {
    const list = Array.isArray(json?.models) ? json.models : [];
    const seen = new Set();
    return list
      .filter((m) => m && typeof m.name === "string" && Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes("generateContent"))
      .map((m) => {
        const id = m.name.replace(/^models\//, "");
        const display = typeof m.displayName === "string" && m.displayName.trim() && m.displayName.trim() !== id
          ? `${m.displayName.trim()} (${id})`
          : id;
        return { id, provider: "gemini", label: display };
      })
      .filter((m) => /^(gemini-|gemma-)/i.test(m.id) && !GEMINI_SKIP_RE.test(m.id) && !seen.has(m.id) && seen.add(m.id))
      .sort((a, b) => {
        const ga = a.id.startsWith("gemini-") ? 0 : 1;
        const gb = b.id.startsWith("gemini-") ? 0 : 1;
        if (ga !== gb) return ga - gb;
        return b.id.localeCompare(a.id, "en", { numeric: true });
      });
  }
  if (provider === "anthropic") {
    const list = Array.isArray(json?.data) ? json.data : [];
    const seen = new Set();
    return list
      .filter((m) => m && typeof m.id === "string" && /^claude-/i.test(m.id) && !seen.has(m.id) && seen.add(m.id))
      .map((m) => ({
        id: m.id,
        provider: "anthropic",
        label: typeof m.display_name === "string" && m.display_name.trim() && m.display_name.trim() !== m.id
          ? `${m.display_name.trim()} (${m.id})`
          : m.id,
        created: Date.parse(m.created_at || "") || 0,
      }))
      .sort((a, b) => (b.created - a.created) || b.id.localeCompare(a.id, "en", { numeric: true }))
      .map(({ id, provider: p, label }) => ({ id, provider: p, label }));
  }
  if (provider === "openai") {
    const list = Array.isArray(json?.data) ? json.data : [];
    const seen = new Set();
    return list
      .filter((m) => m && typeof m.id === "string" && /^(gpt-|o\d|chatgpt-)/i.test(m.id) && !OPENAI_SKIP_RE.test(m.id) && !seen.has(m.id) && seen.add(m.id))
      .map((m) => ({
        id: m.id,
        provider: "openai",
        label: m.id,
        created: typeof m.created === "number" ? m.created : 0,
      }))
      .sort((a, b) => (b.created - a.created) || b.id.localeCompare(a.id, "en", { numeric: true }))
      .map(({ id, provider: p, label }) => ({ id, provider: p, label }));
  }
  return [];
}

function geminiGenerationConfig(model, maxTokens) {
  const id = String(model || "").toLowerCase();
  if (/^(gemma-|gemini-(1|2\.0)\b)/.test(id)) {
    return { maxOutputTokens: maxTokens };
  }
  if (/^gemini-2\.5-/.test(id)) {
    return id.includes("pro")
      ? { maxOutputTokens: Math.max(2048, maxTokens) }
      : { maxOutputTokens: maxTokens, thinkingConfig: { thinkingBudget: 0 } };
  }
  if (/^gemini-3\.[0-6]\b/.test(id) && /flash/i.test(id)) {
    return { maxOutputTokens: Math.max(1024, maxTokens), thinkingConfig: { thinkingLevel: "minimal" } };
  }
  return { maxOutputTokens: Math.max(2048, maxTokens), thinkingConfig: { thinkingLevel: "low" } };
}

function openaiReasoningConfig(model, maxTokens) {
  const id = String(model || "").toLowerCase();
  if (/^(gpt-4|chatgpt-)/.test(id) || /-chat(-latest)?$/.test(id)) {
    return { max_output_tokens: maxTokens };
  }
  if (/^o\d/.test(id) || /astra/.test(id) || /^gpt-6(?:\.\d+)?-sol/.test(id)) {
    return { reasoning: { effort: "low" }, max_output_tokens: Math.max(2048, maxTokens) };
  }
  return { reasoning: { effort: "none" }, max_output_tokens: maxTokens };
}

export function buildRequest(provider, { model, system, userText, apiKey, maxTokens = 512 }) {
  if (provider === "gemini") {
    return {
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: userText }] }],
        generationConfig: geminiGenerationConfig(model, maxTokens),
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
        ...openaiReasoningConfig(model, maxTokens),
        stream: true,
        store: false,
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
  const name = PROVIDER_NAMES[provider] || provider;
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
