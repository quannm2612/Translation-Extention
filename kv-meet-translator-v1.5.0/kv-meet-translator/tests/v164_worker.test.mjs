// v1.6.4 (ghép trong service worker): mở lại phiên kẹt, model dự phòng, bản dịch hỏng, tiếng loa lọt vào micro.
import { test, after } from "node:test";
import assert from "node:assert/strict";

const wsInstances = [];
class FakeWebSocket {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  constructor() { this.readyState = 0; this.sent = []; wsInstances.push(this); setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; this.onopen?.(); } }, 2); }
  send(x) { if (this.readyState !== 1) throw new Error("InvalidStateError"); this.sent.push(x); }
  close() { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.({ code: 1000 }); }
  message(obj) { this.onmessage?.({ data: JSON.stringify(obj) }); }
  get config() { return JSON.parse(this.sent[0]); }
  get audio() { return this.sent.filter((x) => typeof x !== "string").length; }
}
const storage = {
  sonioxKey: "k", anthropicKey: "a", openaiKey: "o",
  settings: { model: "claude-haiku-5-5", fallbackModel: "gpt-5.6-luna", translateFirstTokenMs: 80, knownNames: "Tuấn (뚜언)" },
};
const changed = [];
const area = (obj) => ({
  get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((k) => [k, obj[k]])),
  set: async (o) => {
    const c = Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { oldValue: obj[k], newValue: v }]));
    Object.assign(obj, JSON.parse(JSON.stringify(o)));
    for (const f of changed) f(c, "local");
  },
  remove: async (k) => { delete obj[k]; },
});
const connectCbs = [];
globalThis.chrome = {
  storage: { local: area(storage), session: { get: async () => ({}), set: async () => {} }, onChanged: { addListener: (f) => changed.push(f) } },
  runtime: { onConnect: { addListener: (cb) => connectCbs.push(cb) }, openOptionsPage: () => {} },
};
globalThis.WebSocket = FakeWebSocket;

// LLM giả: mỗi hãng trả theo `reply[hãng]`: chuỗi = bản dịch, số = mã lỗi HTTP, "hang" = treo
const reply = { anthropic: "Bản dịch Claude", openai: "Bản dịch GPT" };
const calls = [];
globalThis.fetch = async (url, opts) => {
  if (url.includes("temporary-api-key")) return { ok: true, status: 200, json: async () => ({ api_key: "t" }), text: async () => "" };
  const who = url.includes("openai") ? "openai" : "anthropic";
  calls.push(who);
  const r = reply[who];
  if (typeof r === "number") return { ok: false, status: r, text: async () => "{}" };
  if (r === "hang") return new Promise((_, rej) => opts.signal.addEventListener("abort", () => rej(new Error("abort"))));
  const events = who === "openai"
    ? [{ type: "response.output_text.delta", delta: r }, { type: "response.completed" }]
    : [{ type: "content_block_delta", delta: { type: "text_delta", text: r } }, { type: "message_stop" }];
  const chunks = [new TextEncoder().encode(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""))];
  let i = 0;
  return { ok: true, status: 200, body: { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }), cancel: async () => {} }) } };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const port = { name: "kv-meet", got: [], postMessage: (m) => port.got.push(structuredClone(m)),
  onMessage: { addListener: (f) => { port.msg = f; } }, onDisconnect: { addListener: (f) => { port.disc = f; } } };
await import("../background.js");
connectCbs[0](port);
await wait(20);
await port.msg({ type: "start", claim: "auto" });
await wait(40);
after(() => { port.disc?.(); setTimeout(() => process.exit(0), 50); });

let [remote, mic] = wsInstances;
const say = (ws, text, language) => ws.message({ tokens: [{ text, is_final: true, language }, { text: "<end>", is_final: true }] });
const items = () => port.got.filter((m) => m.type === "item").map((m) => m.item);
const lastOf = (text) => items().filter((i) => i.sourceText === text).at(-1);
const pcm = (amp, ms = 100) => Buffer.from(new Int16Array(ms * 16).map((_, i) => (i % 2 ? amp : -amp)).buffer).toString("base64");

// ---------------------------------------------------------------- Model dự phòng
test("model chính treo → quá giờ chữ đầu thì chuyển dự phòng, ghi đúng model đã dịch", async () => {
  reply.anthropic = "hang";
  calls.length = 0;
  say(remote, "첫 번째 안건입니다.", "ko");
  await wait(200);
  const it = lastOf("첫 번째 안건입니다.");
  assert.deepEqual(calls, ["anthropic", "openai"]);
  assert.equal(it.translatedText, "Bản dịch GPT");
  assert.equal(it.model, "gpt-5.6-luna");
  const bench = port.got.filter((m) => m.type === "bench").at(-1).entry;
  assert.equal(bench.attemptType, "fallback");
  assert.equal(bench.fallbackFrom, "claude-haiku-5-5");
});
test("model chính kèm lời giải thích → dự phòng dịch lại; cả hai đều hỏng → vẫn hiện, có cảnh báo", async () => {
  reply.anthropic = "I'll go with this translation: maybe xin chào";
  say(remote, "두 번째 안건입니다.", "ko");
  await wait(60);
  assert.equal(lastOf("두 번째 안건입니다.").translatedText, "Bản dịch GPT");
  reply.openai = "The translation would be: chào";
  say(remote, "세 번째 안건입니다.", "ko");
  await wait(1200); // thử lại lần cuối sau 1 giây
  const it = lastOf("세 번째 안건입니다.");
  assert.ok(it.final && it.translatedText && it.flags.includes("suspicious"), JSON.stringify(it));
  assert.ok(!it.error);
  reply.openai = "Bản dịch GPT";
});
test("model chính sai key → không tạm dừng, các câu sau đi thẳng dự phòng; sửa cài đặt thì thử lại model chính", async () => {
  reply.anthropic = 401;
  say(remote, "네 번째 안건입니다.", "ko");
  await wait(60);
  calls.length = 0;
  say(remote, "다섯 번째 안건입니다.", "ko");
  await wait(60);
  assert.deepEqual(calls, ["openai"]);
  assert.equal(lastOf("다섯 번째 안건입니다.").translatedText, "Bản dịch GPT");
  assert.ok(!port.got.some((m) => m.type === "paused" && m.paused));
  assert.ok(port.got.some((m) => m.type === "status" && /model dự phòng/.test(m.text)));
  reply.anthropic = "Bản dịch Claude";
  await chrome.storage.local.set({ anthropicKey: "key mới" });
  await wait(20);
  say(remote, "여섯 번째 안건입니다.", "ko");
  await wait(60);
  assert.equal(lastOf("여섯 번째 안건입니다.").translatedText, "Bản dịch Claude");
});

// ---------------------------------------------------------------- Tiếng loa lọt vào micro
test("tiếng đối tác lọt vào micro: không dịch, vẫn hiện; bấm ↻ thì dịch; không vào ngữ cảnh", async () => {
  say(remote, "내일 회의를 시작하겠습니다.", "ko");
  say(mic, "내일 회의 시작하겠습니다.", "ko");
  await wait(60);
  const leak = lastOf("내일 회의 시작하겠습니다.");
  assert.equal(leak.stream, "mic");
  assert.ok(leak.final && leak.flags.includes("crosstalk") && leak.skipped && !leak.translatedText);
  assert.equal(port.got.filter((m) => m.type === "bench" && m.entry.type === "crosstalk").length, 1);
  await port.msg({ type: "retry_translation", item: leak });
  await wait(60);
  const again = lastOf("내일 회의 시작하겠습니다.");
  assert.equal(again.translatedText, "Bản dịch Claude");
  assert.deepEqual(again.flags, []);
  assert.equal(again.skipped, undefined);
});
test("câu micro chốt trước, đang dịch dở thì được rút lại khi câu của đối tác tới", async () => {
  reply.anthropic = "hang"; reply.openai = "hang";
  say(mic, "예산을 다시 확인해 주세요.", "ko");
  await wait(10);
  assert.ok(!lastOf("예산을 다시 확인해 주세요.").final);
  reply.anthropic = "Bản dịch Claude"; reply.openai = "Bản dịch GPT";
  say(remote, "예산을 다시 한번 확인해 주세요.", "ko");
  await wait(150);
  const it = lastOf("예산을 다시 확인해 주세요.");
  assert.ok(it.final && it.flags.includes("crosstalk") && !it.flags.includes("translation_error"), JSON.stringify(it));
  assert.equal(lastOf("예산을 다시 한번 확인해 주세요.").translatedText, "Bản dịch Claude");
});

// ---------------------------------------------------------------- Phiên Soniox kẹt
test("tên riêng đứng đầu context.terms, đúng cách viết của từng luồng", () => {
  assert.equal(remote.config.context.terms[0], "뚜언");
  assert.equal(mic.config.context.terms[0], "Tuấn");
});
test("Soniox nghe kịp mà không ra chữ → mở phiên mới; mạng chậm (nghe không kịp) thì không", async () => {
  const n = wsInstances.length;
  let sent = 0;
  const speak = async (sec, lagMs) => {
    for (let i = 0; i < sec * 10; i++) {
      await port.msg({ type: "pcm", stream: "remote", b64: pcm(i % 10 < 6 ? 8000 : 20) });
      sent += 100;
      const ws = wsInstances.at(-1);
      if (i % 5 === 0 && wsInstances.length === n) ws === mic ? remote.message({ tokens: [], total_audio_proc_ms: Math.max(0, sent - lagMs) }) : null;
    }
  };
  await speak(14, 5000);
  assert.equal(wsInstances.length, n, "mạng chậm: không mở lại");
  await speak(3, 100);
  await wait(30);
  assert.equal(wsInstances.length, n + 1, "mở đúng một phiên mới");
  assert.equal(remote.readyState, 3);
  remote = wsInstances.at(-1);
  assert.ok(remote.audio > 0, "âm thanh trong lúc nối được gửi bù");
  say(remote, "다시 들립니다 여러분.", "ko");
  await wait(60);
  assert.equal(lastOf("다시 들립니다 여러분.").translatedText, "Bản dịch Claude");
});
test("Soniox lặp một câu liên tục → mở phiên mới, dịch tối đa 3 lần câu lặp", async () => {
  const n = wsInstances.length, text = "반갑습니다 여러분 모두.";
  for (let i = 0; i < 4; i++) {
    remote.message({ tokens: [{ text, is_final: true, language: "ko", start_ms: 5000 + i * 700 }, { text: "<end>", is_final: true, start_ms: 5600 + i * 700 }] });
  }
  await wait(60);
  assert.equal(wsInstances.length, n + 1);
  assert.equal(new Set(items().filter((i) => i.sourceText === text).map((i) => i.id)).size, 3);
});
