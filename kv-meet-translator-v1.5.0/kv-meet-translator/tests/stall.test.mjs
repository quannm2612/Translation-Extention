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
// Thời gian chờ rút ngắn cho test (mặc định thật: 10 s không có dữ liệu / 30 s tổng)
const storage = {
  sonioxKey: "k", anthropicKey: "a", geminiKey: "fake-google", openaiKey:"fake-gpt",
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
  const chunks = [new TextEncoder().encode(`data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "Xin chào." } })}\n\ndata: {"type":"message_stop"}\n\n`)];
  let i = 0;
  return { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }), cancel: async () => {} }) };
};
// Kiểu treo cho từng yêu cầu dịch kế tiếp: "headers" = không bao giờ trả lời,
// "body" = trả lời 200 rồi im lặng mãi, "partial" = gửi nửa bản dịch rồi im lặng mãi
let hangPlan = [];
let translateCalls = 0;
const requests = [];
globalThis.fetch = async (url, opts) => {
  if (url.includes("temporary-api-key")) return { ok: true, status: 200, json: async () => ({ api_key: "t" }), text: async () => "" };
  translateCalls++;
  requests.push({url,opts});
  const mode = hangPlan.shift();
  if (mode === "cut") return new Response('data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Xin"}}\n');
  if (mode === "blank") return new Response('data: {"type":"message_stop"}\n');
  if (mode === "incomplete") return new Response('data: {"type":"response.output_text.delta","delta":"Tôi sẽ"}\n\ndata: {"type":"response.incomplete"}\n');
  if (mode === "google") return new Response('data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"skip"},{"text":"Xin "}]}}]}\r\n\r\ndata: {"candidates":[{"content":{"parts":[{"text":"chào."}]},"finishReason":"STOP"}]}');
  if (mode === "blocked") return new Response('data: {"promptFeedback":{"blockReason":"SAFETY"}}\n');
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
after(() => { port.disc?.(); });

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

test("Câu bị ngắt hoặc trống được thử lại, không giữ chỗ của câu mới", async () => {
  hangPlan = ["cut","blank","cut"];
  port.got.length = 0;
  for (const s of SENTENCES) say(s);
  await wait(100);
  assert.equal(finals().get(SENTENCES[3])?.translatedText,"Xin chào.");
  assert.equal(finals().size,1);
  await wait(1100);
  assert.equal(finals().size,4);
  for (const item of finals().values()) assert.equal(item.translatedText,"Xin chào.");
});

test("Soniox: bản nháp đứng 5 giây xin chốt đúng một lần, chỉ dịch chữ đã xác nhận", async () => {
  const before = translateCalls;
  const realNow = Date.now;
  try {
    remoteWs.message({tokens:[{text:"다음 안건",is_final:false}]});
    const t = Date.now();
    Date.now = () => t+5200;
    await wait(260);
    assert.equal(translateCalls,before);
    assert.equal(remoteWs.sent.filter(s => s === '{"type":"finalize"}').length,1);
  } finally { Date.now = realNow; }
  remoteWs.message({tokens:[{text:"다음 안건입니다.",language:"ko",is_final:true},{text:"<fin>",is_final:true}]});
  await wait(40);
  assert.equal(finals().get("다음 안건입니다.")?.translatedText,"Xin chào.");
});

async function changeModel(model) {
  storage.settings.model = model;
  const p = makePort();
  connectCbs[0](p);
  await wait(25);
  assert.equal(p.got.find(x=>x.type==="hello").hasKeys.translator,true);
  p.disc();
}

test("GPT báo incomplete hai lần: bỏ chữ dở, bấm dịch lại bằng Gemini thay đúng dòng", async () => {
  await changeModel("gpt-5.6-luna");
  port.got.length=0;
  hangPlan=["incomplete","incomplete","google"];
  say(SENTENCES[0]);
  await wait(1200);
  const failed=finals().get(SENTENCES[0]);
  assert.ok(failed.flags.includes("translation_error"));
  assert.equal(failed.translatedText,"");
  await changeModel("gemini-3.8-flash");
  await port.msg({type:"retry_translation",item:failed});
  await wait(50);
  const fixed=finals().get(SENTENCES[0]);
  assert.equal(fixed.id,failed.id);
  assert.equal(fixed.translatedText,"Xin chào.");
  assert.equal(fixed.model,"gemini-3.8-flash");
  assert.equal(requests.at(-1).opts.headers["x-goog-api-key"],"fake-google");
  assert.equal(requests.at(-1).opts.headers.authorization,undefined);
  assert.equal(fixed.error,undefined);
});

test("Gemini chặn một câu không dừng các câu sau",async()=>{
  port.got.length=0;
  hangPlan=["blocked","google"];
  say(SENTENCES[0]); say(SENTENCES[1]);
  await wait(80);
  assert.match(finals().get(SENTENCES[0]).error,/chặn/);
  assert.equal(finals().get(SENTENCES[1]).translatedText,"Xin chào.");
});

test("Pause hủy yêu cầu treo và không gửi câu xếp hàng",async()=>{
  port.got.length=0;
  hangPlan=["headers","body","partial","google"];
  const before=translateCalls;
  for (const s of SENTENCES) say(s);
  await wait(30);
  await port.msg({type:"pause_toggle"});
  await wait(1200);
  assert.equal(translateCalls-before,3);
  assert.equal(finals().size,4);
  assert.ok(requests.slice(-3).every(x=>x.opts.signal.aborted));
});
