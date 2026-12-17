/*
 * Chạy thử background.js trong Node với chrome/WebSocket/fetch giả lập:
 *  - gói cấu hình Soniox đúng (không api_key, có hints), key tạm thời được xin trước;
 *  - tin Soniox → câu chốt → câu gốc hiện ngay → bản dịch streaming → final kèm NumberCheck;
 *  - lỗi Claude 404 → tự tạm dừng (fatal), không thử lại vô ích.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";

const wsInstances = [];
const sent = [];
let fetchMode = "ok";
let claudeCalls = 0;

class FakeWebSocket {
  static OPEN = 1;
  constructor(url, protocols) {
    this.url = url;
    this.protocols = protocols;
    this.readyState = 0;
    this.sent = [];
    wsInstances.push(this);
  }
  send(x) { this.sent.push(x); }
  close() { this.readyState = 3; this.onclose?.({ code: 1000 }); }
  open() { this.readyState = 1; this.onopen?.(); }
  message(obj) { this.onmessage?.({ data: JSON.stringify(obj) }); }
}

function sseBody(texts) {
  const events = texts.map((t) => `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: t } })}\n`);
  events.push(`data: ${JSON.stringify({ type: "message_stop" })}\n`);
  const chunks = events.map((e) => new TextEncoder().encode(e));
  let i = 0;
  return { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }) }) };
}

function openaiSse(texts) {
  const lines = [];
  lines.push("event: response.created\n", `data: ${JSON.stringify({ type: "response.created" })}\n`, "\n");
  for (const t of texts) {
    lines.push("event: response.output_text.delta\n", `data: ${JSON.stringify({ type: "response.output_text.delta", delta: t })}\n`, "\n");
  }
  lines.push(`data: ${JSON.stringify({ type: "response.completed" })}\n`);
  const chunks = lines.map((e) => new TextEncoder().encode(e));
  let i = 0;
  return { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }) }) };
}

const storage = { sonioxKey: "main-key", anthropicKey: "claude-key", openaiKey: "openai-key" };
const changeListeners = [];
const broadcasts = [];
let connectCb = null;
const listeners = { msg: null, disc: null };
const fakePort = {
  name: "kv-meet",
  postMessage: (m) => broadcasts.push(m),
  onMessage: { addListener: (f) => { listeners.msg = f; } },
  onDisconnect: { addListener: (f) => { listeners.disc = f; } },
};

before(async () => {
  globalThis.chrome = {
    storage: {
      local: {
        get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((k) => [k, storage[k]])),
        set: async (obj) => {
          Object.assign(storage, obj);
          const changes = Object.fromEntries(Object.keys(obj).map((k) => [k, { newValue: obj[k] }]));
          for (const f of changeListeners) f(changes, "local");
        },
      },
      onChanged: { addListener: (f) => changeListeners.push(f) },
    },
    runtime: { onConnect: { addListener: (cb) => { connectCb = cb; } }, openOptionsPage: () => {} },
  };
  globalThis.WebSocket = FakeWebSocket;
  globalThis.fetch = async (url, opts) => {
    sent.push({ url, opts });
    if (url.includes("temporary-api-key")) {
      return { ok: true, status: 200, json: async () => ({ api_key: "temp-key-123" }), text: async () => "" };
    }
    claudeCalls++;
    if (url.includes("api.openai.com")) {
      if (fetchMode === "quota") return { ok: false, status: 429, text: async () => '{"error":{"code":"insufficient_quota"}}' };
      return { ok: true, status: 200, body: openaiSse(["Xin chào ", "mọi người."]) };
    }
    if (fetchMode === "model404") return { ok: false, status: 404, text: async () => '{"error":{"message":"model not found"}}' };
    return { ok: true, status: 200, body: sseBody(["Ngân sách ", "là 50 triệu won."]) };
  };
  await import("../background.js");
  assert.ok(connectCb, "background phải đăng ký onConnect");
  connectCb(fakePort);
  await new Promise((r) => setTimeout(r, 30));
});

after(() => { listeners.disc?.(); });

const itemsOf = () => broadcasts.filter((b) => b.type === "item").map((b) => b.item);

test("khởi động: xin key tạm thời rồi mở WebSocket với protocol đúng; config không có api_key", async () => {
  await listeners.msg({ type: "start" });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(wsInstances.length, 2); // remote + mic
  const ws = wsInstances[0];
  assert.deepEqual(ws.protocols, ["soniox-api-key", "temp-key-123"]);
  ws.open();
  wsInstances[1].open();
  const cfg = JSON.parse(ws.sent[0]);
  assert.equal(cfg.api_key, undefined);
  assert.equal(cfg.model, "stt-rt-v6"); // v1.3: model mặc định mới nhất (v5 bị gỡ 15/12/2026)
  assert.deepEqual(cfg.language_hints, ["ko"]);
  assert.ok(sent.some((s) => s.url.includes("temporary-api-key") && s.opts.headers.Authorization === "Bearer main-key"));
});

test("câu gốc hiện ngay, bản dịch streaming, final có kiểm tra số và tổng độ trễ", async () => {
  const ws = wsInstances[0];
  ws.message({ tokens: [
    { text: "예산은", is_final: true, language: "ko" },
    { text: " 5천만", is_final: true, language: "ko" },
    { text: " 원이에요.", is_final: true, language: "ko" },
    { text: "<end>", is_final: true },
  ] });
  await new Promise((r) => setTimeout(r, 80));
  const items = itemsOf();
  assert.ok(items.length >= 2);
  const first = items[0];
  assert.equal(first.sourceText, "예산은 5천만 원이에요.");
  assert.equal(first.final, false);
  assert.equal(first.translatedText, "");
  assert.deepEqual([first.sourceLang, first.targetLang], ["ko", "vi"]);
  const final = items.at(-1);
  assert.ok(final.final);
  assert.equal(final.translatedText, "Ngân sách là 50 triệu won.");
  assert.ok(!final.flags.includes("number_mismatch"));
  assert.ok(final.totalMs >= 0 && final.latencyMs >= 0);
  assert.ok(items.some((i) => !i.final && i.translatedText && i.translatedText.length < final.translatedText.length), "phải có bản dịch dở dang (streaming)");
  const claudeReq = JSON.parse(sent.find((s) => s.url.includes("anthropic")).opts.body);
  assert.equal(claudeReq.model, "claude-haiku-5-5");
  assert.equal(claudeReq.temperature, undefined);
  assert.ok(claudeReq.messages[0].content.includes("<text>"));
});

test("lỗi Claude 404 (sai model) → không thử lại + tự tạm dừng", async () => {
  fetchMode = "model404";
  const callsBefore = claudeCalls;
  broadcasts.length = 0;
  const ws = wsInstances[0];
  ws.message({ tokens: [{ text: "안녕하세요 여러분.", is_final: true, language: "ko" }, { text: "<end>", is_final: true }] });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(claudeCalls - callsBefore, 1); // fatal: đúng 1 lần, không retry
  const final = itemsOf().at(-1);
  assert.ok(final.flags.includes("translation_error"));
  assert.ok(broadcasts.some((b) => b.type === "paused" && b.paused === true), "phải tự tạm dừng");
  assert.ok(broadcasts.some((b) => b.type === "status" && b.code === "error" && /model/i.test(b.text)));
});

test("đổi sang GPT-5.6 Luna: gọi Responses API, reasoning none, streaming ra bản dịch", async () => {
  fetchMode = "ok";
  await chrome.storage.local.set({ settings: { ...(storage.settings || {}), model: "gpt-5.6-luna" } });
  await new Promise((r) => setTimeout(r, 20));
  broadcasts.length = 0;
  const before = wsInstances.length;
  await listeners.msg({ type: "pause_toggle" }); // đang tạm dừng sau bài 404 → tiếp tục
  await new Promise((r) => setTimeout(r, 50));
  const fresh = wsInstances.slice(before);
  assert.equal(fresh.length, 2);
  fresh.forEach((w) => w.open());
  fresh[0].message({ tokens: [{ text: "안녕하세요 여러분.", is_final: true, language: "ko" }, { text: "<end>", is_final: true }] });
  await new Promise((r) => setTimeout(r, 80));
  const req = sent.filter((s) => s.url.includes("api.openai.com")).at(-1);
  assert.ok(req, "phải gọi OpenAI");
  assert.equal(req.opts.headers.authorization, "Bearer openai-key");
  const body = JSON.parse(req.opts.body);
  assert.equal(body.model, "gpt-5.6-luna");
  assert.deepEqual(body.reasoning, { effort: "none" });
  const final = itemsOf().at(-1);
  assert.ok(final.final);
  assert.equal(final.translatedText, "Xin chào mọi người.");
  assert.equal(final.model, "gpt-5.6-luna");
});

test("OpenAI hết quota (429 insufficient_quota) → tự tạm dừng, không thử lại", async () => {
  fetchMode = "quota";
  const callsBefore = claudeCalls;
  broadcasts.length = 0;
  const ws = wsInstances.at(-2);
  ws.message({ tokens: [{ text: "회의를 시작할게요.", is_final: true, language: "ko" }, { text: "<end>", is_final: true }] });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(claudeCalls - callsBefore, 1);
  assert.ok(broadcasts.some((b) => b.type === "paused" && b.paused === true));
  assert.ok(broadcasts.some((b) => b.type === "status" && /OpenAI/.test(b.text)));
});
