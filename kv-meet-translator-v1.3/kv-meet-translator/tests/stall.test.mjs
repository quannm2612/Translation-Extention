/*
 * Lỗi "đứng bản dịch": nhận giọng nói bình thường, câu gốc vẫn hiện, nhưng bản dịch không bao giờ hiện.
 * Nguyên nhân: yêu cầu dịch (Claude/GPT) bị treo — mạng chập chờn trên máy tính bảng, máy chủ không trả
 * lời hoặc luồng trả lời dừng giữa chừng — mà không có giới hạn thời gian chờ. Chỉ cần 3 yêu cầu treo
 * (maxConcurrent = 3) là hàng đợi dịch đứng vĩnh viễn: mọi câu sau đó mãi "đang dịch…".
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";

// ---------------------------------------------------------------- Giả lập service worker
const wsInstances = [];
class FakeWebSocket {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  constructor() { this.readyState = 0; this.sent = []; this.closed = false; wsInstances.push(this); }
  send(x) { if (this.readyState !== 1) throw new Error("InvalidStateError"); this.sent.push(x); }
  close() { if (this.closed) return; this.closed = true; this.readyState = 3; this.onclose?.({ code: 1000 }); }
  open() { this.readyState = 1; this.onopen?.(); }
  message(obj) { this.onmessage?.({ data: JSON.stringify(obj) }); }
}
// Thời gian chờ rút ngắn cho test (mặc định thật: 8 s không có dữ liệu / 30 s tổng)
const storage = {
  sonioxKey: "k", anthropicKey: "a",
  settings: { translateIdleMs: 150, translateTotalMs: 600 },
};
const area = (obj) => ({
  get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((k) => [k, obj[k]])),
  set: async (o) => { Object.assign(obj, JSON.parse(JSON.stringify(o))); },
});
const connectCbs = [];
globalThis.chrome = {
  storage: { local: area(storage), session: area({}), onChanged: { addListener: () => {} } },
  runtime: { onConnect: { addListener: (cb) => connectCbs.push(cb) }, openOptionsPage: () => {} },
};
globalThis.WebSocket = FakeWebSocket;

const okBody = () => {
  const chunks = [new TextEncoder().encode(`data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "Xin chào." } })}\n`)];
  let i = 0;
  return { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }), cancel: async () => {} }) };
};
// Kiểu treo cho từng yêu cầu dịch kế tiếp: "headers" = không bao giờ trả lời,
// "body" = trả lời 200 rồi im lặng mãi, "partial" = gửi nửa bản dịch rồi im lặng mãi
let hangPlan = [];
let translateCalls = 0;
globalThis.fetch = async (url) => {
  if (url.includes("temporary-api-key")) return { ok: true, status: 200, json: async () => ({ api_key: "t" }), text: async () => "" };
  translateCalls++;
  const mode = hangPlan.shift();
  if (mode === "headers") return new Promise(() => {});
  if (mode === "body") return { ok: true, status: 200, body: { getReader: () => ({ read: () => new Promise(() => {}), cancel: async () => {} }) } };
  if (mode === "partial") {
    let sent = false;
    const half = new TextEncoder().encode(`data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "Xin" } })}\n`);
    return { ok: true, status: 200, body: { getReader: () => ({ read: () => (sent ? new Promise(() => {}) : (sent = true, Promise.resolve({ done: false, value: half }))), cancel: async () => {} }) } };
  }
  return { ok: true, status: 200, body: okBody() };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function makePort() {
  const p = { name: "kv-meet", got: [], postMessage: (m) => p.got.push(m),
    onMessage: { addListener: (f) => { p.msg = f; } }, onDisconnect: { addListener: (f) => { p.disc = f; } } };
  return p;
}
await import("../background.js");
const port = makePort();
connectCbs[0](port);
await wait(20);
after(() => { port.disc?.(); setTimeout(() => process.exit(0), 50); });

await port.msg({ type: "start", claim: "auto" });
await wait(30);
const remoteWs = wsInstances[0];
remoteWs.open();
wsInstances[1].open();

const SENTENCES = ["첫 번째 문장입니다.", "두 번째 문장입니다.", "세 번째 문장입니다.", "네 번째 문장입니다."];
function say(text) {
  remoteWs.message({ tokens: [{ text, is_final: true, language: "ko" }, { text: "<end>", is_final: true }] });
}
/** Bản cuối cùng (final) của từng câu mà khung phụ đề nhận được, theo câu gốc. */
function finals() {
  const out = new Map();
  for (const m of port.got) if (m.type === "item" && m.item.final) out.set(m.item.sourceText, m.item);
  return out;
}

test("3 yêu cầu dịch bị treo không được làm đứng hàng đợi: câu thứ 4 vẫn được dịch", async () => {
  hangPlan = ["headers", "body", "partial"];
  port.got.length = 0;
  for (const s of SENTENCES) { say(s); await wait(5); }
  await wait(2500);
  const f = finals();
  for (const s of SENTENCES) {
    const it = f.get(s);
    assert.ok(it, `câu "${s}" mãi ở trạng thái "đang dịch…" (không bao giờ có bản cuối)`);
  }
  assert.equal(f.get(SENTENCES[3]).translatedText, "Xin chào.", "câu thứ 4 phải được dịch bình thường");
  // Câu bị treo được thử lại 1 lần (lần sau mạng ổn) → vẫn có bản dịch
  for (const s of SENTENCES.slice(0, 3)) assert.equal(f.get(s).translatedText, "Xin chào.", `câu "${s}" không được thử lại`);
});

test("yêu cầu treo cả 2 lần → câu hiện lỗi rõ ràng thay vì treo mãi, câu sau vẫn dịch", async () => {
  hangPlan = ["body", "body"];
  port.got.length = 0;
  say("다섯 번째 문장입니다.");
  await wait(1700); // lần 1 treo (150 ms) + chờ 1 s + lần 2 treo (150 ms)
  say("여섯 번째 문장입니다.");
  await wait(800);
  const f = finals();
  const stuck = f.get("다섯 번째 문장입니다.");
  assert.ok(stuck, "câu bị treo 2 lần vẫn mãi \"đang dịch…\"");
  assert.ok(stuck.flags.includes("translation_error"));
  assert.match(stuck.error, /không phản hồi/);
  assert.equal(f.get("여섯 번째 문장입니다.")?.translatedText, "Xin chào.");
});
