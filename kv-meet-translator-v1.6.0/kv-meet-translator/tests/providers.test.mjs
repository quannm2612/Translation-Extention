import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MODELS,
  SONIOX_TRANSLATE_MODEL,
  providerOf,
  buildRequest,
  buildListModelsRequest,
  pickProviderModels,
  readStreamEvent,
  classifyHttpError,
} from "../core/providers.js";

test("Gemini dùng header riêng, streaming, prompt và ngữ cảnh tách biệt", () => {
  const model = "gemini-3.8-flash";
  assert.equal(providerOf(model), "gemini");
  const req = buildRequest("gemini", { model, system: "SYS", userText: "câu", apiKey: "fake-secret" });
  assert.equal(req.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse");
  assert.equal(req.headers["x-goog-api-key"], "fake-secret");
  assert.equal(req.body.systemInstruction.parts[0].text, "SYS");
  assert.equal(req.body.contents[0].parts[0].text, "câu");
  assert.deepEqual(req.body.generationConfig.thinkingConfig, { thinkingLevel: "low" });
  assert.ok(!JSON.stringify(req.body).includes("fake-secret"));
  assert.ok(classifyHttpError("gemini", 400, "API_KEY_INVALID").fatal);
  assert.ok(!classifyHttpError("gemini", 429, "RESOURCE_EXHAUSTED").fatal);
});

test("Tín hiệu bị cắt và chặn nội dung không thể kết thúc thành công", () => {
  assert.ok(readStreamEvent("openai", { type: "response.incomplete" }).error);
  assert.ok(readStreamEvent("anthropic", { type: "message_delta", delta: { stop_reason: "max_tokens" } }).error);
  assert.ok(readStreamEvent("gemini", { candidates: [{ finishReason: "MAX_TOKENS" }] }).error);
  assert.ok(readStreamEvent("gemini", { promptFeedback: { blockReason: "SAFETY" } }).noRetry);
});

test("nhận diện nhà cung cấp theo tên model (bao gồm Soniox tự dịch và Gemma)", () => {
  assert.equal(providerOf(SONIOX_TRANSLATE_MODEL), "soniox");
  assert.equal(providerOf("claude-haiku-5-5"), "anthropic");
  assert.equal(providerOf("gpt-5.6-luna"), "openai");
  assert.equal(providerOf("gpt-6-astra"), "openai"); // model GPT mới, chưa có trong danh sách
  assert.equal(providerOf("gemma-4-27b-it"), "gemini");
  assert.ok(MODELS.filter((m) => m.provider === "openai").length >= 3);
  assert.ok(MODELS.some((m) => m.id === SONIOX_TRANSLATE_MODEL && m.provider === "soniox"));
});

test("yêu cầu GPT: Responses API, tự thích ứng reasoning theo từng dòng model", () => {
  const r = buildRequest("openai", { model: "gpt-5.6-luna", system: "SYS", userText: "<text>\nxin chào\n</text>", apiKey: "sk-x" });
  assert.equal(r.url, "https://api.openai.com/v1/responses");
  assert.equal(r.headers.authorization, "Bearer sk-x");
  assert.equal(r.body.instructions, "SYS");
  assert.equal(r.body.input, "<text>\nxin chào\n</text>");
  assert.deepEqual(r.body.reasoning, { effort: "none" });
  assert.equal(r.body.store, false);
  assert.equal(r.body.stream, true);
  assert.equal(r.body.temperature, undefined);

  // Model không có reasoning (gpt-4o, gpt-4.1, *-chat-latest) → bỏ trường reasoning
  const r4 = buildRequest("openai", { model: "gpt-4o-mini", system: "SYS", userText: "U", apiKey: "sk-x" });
  assert.equal(r4.body.reasoning, undefined);

  // Model reasoning bắt buộc tối thiểu low (o3, gpt-6.3-astra, gpt-6.2-sol)
  const rAstra = buildRequest("openai", { model: "gpt-6.3-astra", system: "SYS", userText: "U", apiKey: "sk-x" });
  assert.deepEqual(rAstra.body.reasoning, { effort: "low" });
  assert.ok(rAstra.body.max_output_tokens >= 2048);

  const rO3 = buildRequest("openai", { model: "o3-mini", system: "SYS", userText: "U", apiKey: "sk-x" });
  assert.deepEqual(rO3.body.reasoning, { effort: "low" });
});

test("yêu cầu Gemini tự thích ứng thinkingConfig theo từng đời model", () => {
  const r35 = buildRequest("gemini", { model: "gemini-3.5-flash-lite", system: "S", userText: "U", apiKey: "k" });
  assert.deepEqual(r35.body.generationConfig.thinkingConfig, { thinkingLevel: "minimal" });

  const r38 = buildRequest("gemini", { model: "gemini-3.8-flash", system: "S", userText: "U", apiKey: "k" });
  assert.deepEqual(r38.body.generationConfig.thinkingConfig, { thinkingLevel: "low" });

  const r25 = buildRequest("gemini", { model: "gemini-2.5-flash", system: "S", userText: "U", apiKey: "k" });
  assert.deepEqual(r25.body.generationConfig.thinkingConfig, { thinkingBudget: 0 });

  const r20 = buildRequest("gemini", { model: "gemini-2.0-flash", system: "S", userText: "U", apiKey: "k" });
  assert.equal(r20.body.generationConfig.thinkingConfig, undefined);

  const rGemma = buildRequest("gemini", { model: "gemma-4-27b-it", system: "S", userText: "U", apiKey: "k" });
  assert.equal(rGemma.body.generationConfig.thinkingConfig, undefined);
});

test("yêu cầu Claude giữ nguyên như trước", () => {
  const r = buildRequest("anthropic", { model: "claude-haiku-5-5", system: "SYS", userText: "U", apiKey: "k" });
  assert.equal(r.url, "https://api.anthropic.com/v1/messages");
  assert.equal(r.headers["anthropic-dangerous-direct-browser-access"], "true");
  assert.equal(r.body.system, "SYS");
  assert.equal(r.body.temperature, undefined);
});

test("tải và lọc danh sách model từ Gemini, Anthropic, OpenAI", () => {
  assert.equal(buildListModelsRequest("gemini", "gk").headers["x-goog-api-key"], "gk");
  assert.equal(buildListModelsRequest("anthropic", "ak").headers["anthropic-dangerous-direct-browser-access"], "true");
  assert.equal(buildListModelsRequest("openai", "ok").headers.authorization, "Bearer ok");

  const gem = pickProviderModels("gemini", {
    models: [
      { name: "models/gemini-3.8-flash", displayName: "Gemini 3.8 Flash", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-3.5-flash-lite", displayName: "Gemini 3.5 Flash-Lite", supportedGenerationMethods: ["generateContent"] },
      { name: "models/gemini-3.1-flash-image", displayName: "Image", supportedGenerationMethods: ["generateContent"] },
      { name: "models/text-embedding-004", displayName: "Embed", supportedGenerationMethods: ["embedContent"] },
      { name: "models/gemini-transcribe-live-1", displayName: "STT", supportedGenerationMethods: ["generateContent"] },
    ],
  });
  assert.deepEqual(gem.map((m) => m.id), ["gemini-3.8-flash", "gemini-3.5-flash-lite"]);

  const claude = pickProviderModels("anthropic", {
    data: [
      { id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5", created_at: "2026-10-07T00:00:00Z" },
      { id: "claude-sonnet-5-5", display_name: "Claude Sonnet 5.5", created_at: "2026-11-01T00:00:00Z" },
      { id: "not-claude", display_name: "Other", created_at: "2026-12-01T00:00:00Z" },
    ],
  });
  assert.deepEqual(claude.map((m) => m.id), ["claude-sonnet-5-5", "claude-haiku-5-5"]);

  const oai = pickProviderModels("openai", {
    data: [
      { id: "gpt-5.6-luna", created: 100 },
      { id: "gpt-6-luna", created: 200 },
      { id: "gpt-4o-realtime-preview", created: 300 },
      { id: "gpt-4o-transcribe", created: 300 },
      { id: "whisper-1", created: 50 },
      { id: "o3-mini", created: 150 },
    ],
  });
  assert.deepEqual(oai.map((m) => m.id), ["gpt-6-luna", "o3-mini", "gpt-5.6-luna"]);
});

test("đọc sự kiện streaming của cả hai hãng", () => {
  assert.deepEqual(readStreamEvent("openai", { type: "response.output_text.delta", delta: "Xin " }), { delta: "Xin " });
  assert.equal(readStreamEvent("openai", { type: "response.created" }), null);
  assert.ok(readStreamEvent("openai", { type: "response.failed", response: { error: { message: "x" } } }).error);
  assert.deepEqual(readStreamEvent("anthropic", { type: "content_block_delta", delta: { type: "text_delta", text: "a" } }), { delta: "a" });
});

test("phân loại lỗi: hết quota OpenAI là fatal, 429 thường thì thử lại", () => {
  assert.ok(classifyHttpError("openai", 429, '{"error":{"code":"insufficient_quota"}}').fatal);
  assert.ok(!classifyHttpError("openai", 429, '{"error":{"code":"rate_limit_exceeded"}}').fatal);
  assert.ok(classifyHttpError("openai", 401, "").fatal);
  assert.ok(classifyHttpError("openai", 404, "").fatal);
  assert.ok(!classifyHttpError("openai", 500, "").fatal);
  assert.ok(classifyHttpError("anthropic", 400, "credit balance is too low").fatal);
});
