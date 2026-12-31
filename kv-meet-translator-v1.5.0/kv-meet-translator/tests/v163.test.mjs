// v1.6.3: tắt suy nghĩ của Claude, ngữ cảnh 12 câu gốc, nối lại Soniox giãn dần, dấu hết câu hỏng, bớt báo sai số.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { buildRequest, claudeThinkingParams, isThinkingParamError } from "../core/providers.js";
import { parseSonioxMessage } from "../core/soniox.js";
import { checkNumbers } from "../core/number_check.js";

// ---------------------------------------------------------------- Suy nghĩ của Claude
test("Claude: mỗi đời model nhận đúng tham số suy nghĩ của nó", () => {
  const off = { thinking: { type: "disabled" } }, low = { output_config: { effort: "low" } };
  assert.deepEqual(claudeThinkingParams("claude-haiku-5-5"), off);
  assert.deepEqual(claudeThinkingParams("claude-sonnet-5"), off);
  assert.deepEqual(claudeThinkingParams("claude-opus-5-20260401"), off);
  assert.deepEqual(claudeThinkingParams("claude-sonnet-5-5"), { thinking: { type: "between_tools" } });
  for (const m of ["claude-opus-5-5", "claude-opus-5-6", "claude-sonnet-5-6", "claude-fable-5-2"]) assert.deepEqual(claudeThinkingParams(m), low, m);
  for (const m of ["claude-haiku-4-5-20251001", "claude-opus-4-8", "model-la", ""]) assert.deepEqual(claudeThinkingParams(m), {}, m);
});

test("Claude: model còn suy nghĩ được chừa thêm token; GPT / Gemini không nhận tham số của Claude", () => {
  const req = (provider, model, extra) => buildRequest(provider, { model, system: "s", userText: "u", apiKey: "k", ...extra }).body;
  assert.equal(req("anthropic", "claude-haiku-5-5").max_tokens, 512);
  assert.equal(req("anthropic", "claude-opus-5-5").max_tokens, 2048);
  const plain = req("anthropic", "claude-haiku-5-5", { thinkingParams: false });
  assert.equal(plain.thinking, undefined);
  assert.equal(plain.max_tokens, 2048);
  assert.equal(req("openai", "gpt-5.6-luna").thinking, undefined);
  assert.ok(isThinkingParamError("anthropic", 400, "thinking.type: disabled is not supported"));
  assert.ok(!isThinkingParamError("anthropic", 400, "credit balance is too low"));
  assert.ok(!isThinkingParamError("gemini", 400, "thinking"));
});

// ---------------------------------------------------------------- Dấu hết câu
test("Soniox: '\\uFFFD<end>' vẫn là dấu hết câu, không lọt ký tự lạ vào câu", () => {
  const bad = parseSonioxMessage({ tokens: [{ text: "\uFFFD<end>", is_final: true }] });
  assert.equal(bad.endpoint, true);
  assert.deepEqual(bad.finalTokens, []);
  const glued = parseSonioxMessage({ tokens: [{ text: " 네.<end>", is_final: true, language: "ko" }] });
  assert.equal(glued.endpoint, true);
  assert.equal(glued.finalTokens[0].text, " 네.");
  const draft = parseSonioxMessage({ tokens: [{ text: "안\uFFFD", is_final: false }, { text: "<end>", is_final: false }] });
  assert.equal(draft.partial, "안");
  assert.equal(draft.endpoint, false);
  assert.equal(parseSonioxMessage({ tokens: [{ text: " ", is_final: true }] }).finalTokens[0].text, " ", "dấu cách vẫn giữ");
});

// ---------------------------------------------------------------- Số
const ok = (s, sl, t, tl) => checkNumbers(s, sl, t, tl).ok;
test("Số: dịch đúng nhưng viết bằng chữ / viết liền thì không báo", () => {
  assert.ok(ok("2 máy bị lỗi", "vi", "두 기기에 문제가 있어요", "ko"));
  assert.ok(ok("2개 주세요", "ko", "Cho tôi hai cái", "vi"));
  assert.ok(ok("5시에 만나요", "ko", "Gặp nhau lúc năm giờ", "vi"));
  assert.ok(ok("25명 왔어요", "ko", "Hai mươi lăm người đã đến", "vi"));
  assert.ok(ok("20 tuổi", "vi", "스무 살", "ko"));
  assert.ok(ok("1 triệu 322.400 đồng", "vi", "132만 2,400동", "ko"));
  assert.ok(ok("5 triệu cho 300 người", "vi", "300명에 500만", "ko"));
});
test("Số: sai thật vẫn báo", () => {
  assert.ok(!ok("2개 주세요", "ko", "Cho tôi ba cái", "vi"));
  assert.ok(!ok("2 máy bị lỗi", "vi", "세 기기에 문제가 있어요", "ko"));
  assert.ok(!ok("2 cái", "vi", "이 제품이에요", "ko"), "'이' (này) không phải số 2");
  assert.ok(!ok("2 cái", "vi", "모두 가지고 가세요", "ko"), "'두' nằm giữa từ khác");
  assert.ok(!ok("1 triệu 322.400 đồng", "vi", "132만 3,400동", "ko"));
  assert.ok(!ok("1 triệu 322.400 đồng", "vi", "100만 동", "ko"));
  assert.ok(!ok("15% 할인", "ko", "giảm mười lăm nghìn", "vi"));
  assert.ok(!ok("5천만 원", "ko", "5 triệu won", "vi"));
});

// ---------------------------------------------------------------- Ghép trong service worker
const wsInstances = [];
class FakeWebSocket {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  constructor() { this.readyState = 0; this.sent = []; this.at = Date.now(); wsInstances.push(this); FakeWebSocket.onNew?.(this); }
  send(x) { if (this.readyState !== 1) throw new Error("InvalidStateError"); this.sent.push(x); }
  close() { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.({ code: 1000 }); }
  open() { this.readyState = 1; this.onopen?.(); }
  message(obj) { this.onmessage?.({ data: JSON.stringify(obj) }); }
}
const storage = {
  sonioxKey: "k", anthropicKey: "a",
  settings: { streams: { remote: { enabled: true, language: "ko", label: "Đối tác" }, mic: { enabled: false, language: "vi", label: "Tôi" } } },
};
const area = (obj) => ({
  get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((k) => [k, obj[k]])),
  set: async (o) => { Object.assign(obj, JSON.parse(JSON.stringify(o))); },
  remove: async (k) => { delete obj[k]; },
});
const connectCbs = [];
globalThis.chrome = {
  storage: { local: area(storage), session: area({}), onChanged: { addListener: () => {} } },
  runtime: { onConnect: { addListener: (cb) => connectCbs.push(cb) }, openOptionsPage: () => {} },
};
globalThis.WebSocket = FakeWebSocket;
const llm = [];
let rejectThinking = false;
globalThis.fetch = async (url, opts) => {
  if (url.includes("temporary-api-key")) return { ok: true, status: 200, json: async () => ({ api_key: "t" }), text: async () => "" };
  const body = JSON.parse(opts.body);
  llm.push(body);
  if (rejectThinking && body.thinking) return { ok: false, status: 400, text: async () => '{"error":{"message":"thinking.type: disabled is not supported"}}' };
  const chunks = [new TextEncoder().encode(`data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "Bản dịch cũ." } })}\n\ndata: {"type":"message_stop"}\n\n`)];
  let i = 0;
  return { ok: true, status: 200, body: { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }), cancel: async () => {} }) } };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const port = { name: "kv-meet", got: [], postMessage: (m) => port.got.push(m),
  onMessage: { addListener: (f) => { port.msg = f; } }, onDisconnect: { addListener: (f) => { port.disc = f; } } };
await import("../background.js");
connectCbs[0](port);
await wait(20);
after(() => { port.disc?.(); setTimeout(() => process.exit(0), 50); });
const say = async (ws, text) => {
  ws.message({ tokens: [{ text, is_final: true, language: "ko" }, { text: "\uFFFD<end>", is_final: true }] });
  await wait(20);
};

test("Soniox nhận rồi đóng ngay: nối lại giãn dần 1 → 2 → 4 giây, gửi lại âm thanh chưa được nghe; ra chữ thì tính lại từ đầu", async () => {
  FakeWebSocket.onNew = (ws) => setTimeout(() => {
    ws.open();
    if (wsInstances.length < 4) {
      if (wsInstances.length === 1) port.msg({ type: "pcm", stream: "remote", b64: Buffer.from([7, 7]).toString("base64") });
      setTimeout(() => ws.message({ error_code: 503, error_type: "unavailable", error_message: "busy" }), 10);
    }
  }, 5);
  await port.msg({ type: "start", claim: "auto" });
  await wait(7600);
  assert.equal(wsInstances.length, 4);
  const gaps = wsInstances.slice(1).map((w, i) => Math.round((w.at - wsInstances[i].at) / 1000));
  assert.deepEqual(gaps, [1, 2, 4]);
  const audio = wsInstances[3].sent.filter((x) => typeof x !== "string");
  assert.equal(audio.length, 1, "âm thanh gửi vào phiên hỏng được gửi lại đúng một lần");
  assert.deepEqual([...audio[0]], [7, 7]);

  await say(wsInstances[3], "안녕하세요 여러분.");
  wsInstances[3].close(); // rớt sau khi đã chạy tốt → nối lại sau 1 giây, không phải 8 giây
  await wait(1300);
  assert.equal(wsInstances.length, 5);
  assert.equal(wsInstances[4].sent.filter((x) => typeof x !== "string").length, 0, "âm thanh đã được nghe thì không gửi lại");
});

test("ngữ cảnh: 12 câu gốc gần nhất, không kèm bản dịch; model từ chối tham số suy nghĩ thì tự gọi lại", async () => {
  const ws = wsInstances.at(-1);
  assert.deepEqual(llm[0].thinking, { type: "disabled" });
  for (let i = 1; i <= 14; i++) await say(ws, `회의 안건 ${i}번을 봅시다.`);
  await say(ws, "마지막 질문입니다.");
  const msg = llm.at(-1).messages[0].content;
  const lines = msg.split("\n").filter((l) => l.startsWith("- "));
  assert.equal(lines.length, 12);
  assert.ok(lines[0].includes("안건 3번") && lines[11].includes("안건 14번"), "đúng thứ tự, mới nhất ở cuối");
  assert.ok(!msg.includes("Bản dịch cũ."));

  rejectThinking = true;
  const before = llm.length;
  await say(ws, "다음 주에 만나요.");
  assert.equal(llm.length - before, 2, "gọi lại đúng một lần");
  assert.equal(llm.at(-1).thinking, undefined);
  const item = port.got.filter((m) => m.type === "item" && m.item.final).at(-1).item;
  assert.equal(item.error, undefined);
  assert.equal(item.translatedText, "Bản dịch cũ.");
  await say(ws, "감사합니다 여러분.");
  assert.equal(llm.length - before, 3, "các câu sau không thử lại tham số đã bị từ chối");
});
