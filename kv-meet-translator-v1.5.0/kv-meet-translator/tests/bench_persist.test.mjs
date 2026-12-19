// Log benchmark chứa nội dung cuộc họp: mặc định CHỈ gửi về tab Meet, không lưu xuống bộ nhớ trình duyệt.
// Bật "benchPersist" thì mới lưu (và ghi thưa, không ghi lại cả khối mỗi 1,2 giây).
import { test, after } from "node:test";
import assert from "node:assert/strict";

const wsInstances = [];
class FakeWebSocket {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  constructor() { this.readyState = 0; this.sent = []; this.closed = false; wsInstances.push(this); }
  send(x) { if (this.readyState !== 1) throw new Error("InvalidStateError"); this.sent.push(x); }
  close() { if (this.closed) return; this.closed = true; this.readyState = 3; this.onclose?.({ code: 1000 }); }
  open() { this.readyState = 1; this.onopen?.(); }
  message(obj) { this.onmessage?.({ data: JSON.stringify(obj) }); }
}
const storage = { sonioxKey: "k", anthropicKey: "a" };
const writes = []; // các lần ghi khóa benchLogRecent
const listeners = [];
const area = (obj, name) => ({
  get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((k) => [k, obj[k]])),
  set: async (o) => {
    if ("benchLogRecent" in o) writes.push(o.benchLogRecent.length);
    Object.assign(obj, JSON.parse(JSON.stringify(o)));
    for (const f of listeners) f(Object.fromEntries(Object.keys(o).map((k) => [k, { newValue: o[k] }])), name);
  },
  remove: async (k) => { delete obj[k]; },
});
const connectCbs = [];
globalThis.chrome = {
  storage: { local: area(storage, "local"), session: area({}, "session"), onChanged: { addListener: (f) => listeners.push(f) } },
  runtime: { onConnect: { addListener: (cb) => connectCbs.push(cb) }, openOptionsPage: () => {} },
};
globalThis.WebSocket = FakeWebSocket;
globalThis.fetch = async (url) => {
  if (url.includes("temporary-api-key")) return { ok: true, status: 200, json: async () => ({ api_key: "t" }), text: async () => "" };
  const chunks = [new TextEncoder().encode(`data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "Xin chào." } })}\n\ndata: {"type":"message_stop"}\n\n`)];
  let i = 0;
  return { ok: true, status: 200, body: { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }), cancel: async () => {} }) } };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const makePort = () => {
  const p = { name: "kv-meet", got: [], postMessage: (m) => p.got.push(m),
    onMessage: { addListener: (f) => { p.msg = f; } }, onDisconnect: { addListener: (f) => { p.disc = f; } } };
  return p;
};

await import("../background.js");
const port = makePort();
connectCbs[0](port);
await wait(20);
after(() => { port.disc?.(); setTimeout(() => process.exit(0), 50); });
await port.msg({ type: "start", claim: "auto" });
await wait(30);
wsInstances[0].open();
wsInstances[1].open();
const say = (text) => wsInstances.at(-2).message({ tokens: [{ text, is_final: true, language: "ko" }, { text: "<end>", is_final: true }] });

test("mặc định: log benchmark về tab Meet, KHÔNG ghi nội dung họp xuống bộ nhớ trình duyệt", async () => {
  say("첫 번째 문장입니다.");
  await wait(80);
  assert.ok(port.got.some((m) => m.type === "bench"), "tab Meet phải nhận bản ghi benchmark");
  await port.msg({ type: "pause_toggle" }); // tạm dừng = lúc lẽ ra phải ghi dự phòng
  await wait(30);
  assert.equal(storage.benchLogRecent, undefined);
  assert.deepEqual(writes, []);
  await port.msg({ type: "pause_toggle" });
  await wait(30);
});

test("bật benchPersist: lưu dự phòng, gộp nhiều câu vào MỘT lần ghi, ghi ngay khi tạm dừng", async () => {
  await chrome.storage.local.set({ settings: { benchPersist: true } });
  await wait(30);
  wsInstances.filter((w) => !w.closed && w.readyState === 0).forEach((w) => w.open());
  const remote = wsInstances.filter((w) => !w.closed).at(-2);
  for (const s of ["두 번째 문장입니다.", "세 번째 문장입니다.", "네 번째 문장입니다."]) {
    remote.message({ tokens: [{ text: s, is_final: true, language: "ko" }, { text: "<end>", is_final: true }] });
    await wait(40);
  }
  assert.deepEqual(writes, [], "không ghi ngay từng câu");
  await port.msg({ type: "pause_toggle" });
  await wait(30);
  assert.equal(writes.length, 1, "ghi đúng một lần khi tạm dừng");
  assert.equal(storage.benchLogRecent.length, 3);
  assert.deepEqual(storage.benchLogRecent.map((e) => e.sourceText), ["두 번째 문장입니다.", "세 번째 문장입니다.", "네 번째 문장입니다."]);
});
