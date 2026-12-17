import { test } from "node:test";
import assert from "node:assert/strict";
import { MODELS, providerOf, buildRequest, readStreamEvent, classifyHttpError } from "../core/providers.js";

test("Gemini dùng header riêng, streaming, prompt và ngữ cảnh tách biệt", () => {
  const model = "gemini-3.8-flash";
  assert.equal(providerOf(model), "gemini");
  const req = buildRequest("gemini", {model, system:"SYS", userText:"câu", apiKey:"fake-secret"});
  assert.equal(req.url,"https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse");
  assert.equal(req.headers["x-goog-api-key"], "fake-secret");
  assert.equal(req.body.systemInstruction.parts[0].text,"SYS");
  assert.equal(req.body.contents[0].parts[0].text,"câu");
  assert.ok(!JSON.stringify(req.body).includes("fake-secret"));
  assert.ok(classifyHttpError("gemini",400,"API_KEY_INVALID").fatal);
  assert.ok(!classifyHttpError("gemini",429,"RESOURCE_EXHAUSTED").fatal);
});

test("Tín hiệu bị cắt và chặn nội dung không thể kết thúc thành công", () => {
  assert.ok(readStreamEvent("openai",{type:"response.incomplete"}).error);
  assert.ok(readStreamEvent("anthropic",{type:"message_delta",delta:{stop_reason:"max_tokens"}}).error);
  assert.ok(readStreamEvent("gemini",{candidates:[{finishReason:"MAX_TOKENS"}]}).error);
  assert.ok(readStreamEvent("gemini",{promptFeedback:{blockReason:"SAFETY"}}).noRetry);
});

test("nhận diện nhà cung cấp theo tên model", () => {
  assert.equal(providerOf("claude-haiku-5-5"), "anthropic");
  assert.equal(providerOf("gpt-5.6-luna"), "openai");
  assert.equal(providerOf("gpt-6-astra"), "openai"); // model GPT mới, chưa có trong danh sách
  assert.ok(MODELS.filter((m) => m.provider === "openai").length === 3);
});

test("yêu cầu GPT: Responses API, reasoning none, không lưu, có thẻ <text>", () => {
  const r = buildRequest("openai", { model: "gpt-5.6-luna", system: "SYS", userText: "<text>\nxin chào\n</text>", apiKey: "sk-x" });
  assert.equal(r.url, "https://api.openai.com/v1/responses");
  assert.equal(r.headers.authorization, "Bearer sk-x");
  assert.equal(r.body.instructions, "SYS");
  assert.equal(r.body.input, "<text>\nxin chào\n</text>");
  assert.deepEqual(r.body.reasoning, { effort: "none" });
  assert.equal(r.body.store, false);
  assert.equal(r.body.stream, true);
  assert.equal(r.body.temperature, undefined);
});

test("yêu cầu Claude giữ nguyên như trước", () => {
  const r = buildRequest("anthropic", { model: "claude-haiku-5-5", system: "SYS", userText: "U", apiKey: "k" });
  assert.equal(r.url, "https://api.anthropic.com/v1/messages");
  assert.equal(r.headers["anthropic-dangerous-direct-browser-access"], "true");
  assert.equal(r.body.system, "SYS");
  assert.equal(r.body.temperature, undefined);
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
