import { test } from "node:test";
import assert from "node:assert/strict";
import { MODELS, providerOf, buildRequest, readStreamEvent, classifyHttpError } from "../core/providers.js";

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
