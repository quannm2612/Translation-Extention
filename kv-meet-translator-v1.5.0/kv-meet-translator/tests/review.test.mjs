/*
 * Test hồi quy cho các lỗi tìm thấy khi đánh giá v1.2 (mỗi test = MỘT lỗi) + phần mới của v1.3.
 * Test viết theo hành vi ĐÚNG mong muốn. v1.4: mọi lỗi đã sửa, không còn test todo.
 *
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { SegmentBuilder } from "../core/segment_builder.js";
import { checkNumbers } from "../core/number_check.js";
import { pickRealtimeModels, buildStartRequest, DEFAULT_SONIOX_MODEL, KEEPALIVE_MESSAGE } from "../core/soniox.js";

// ---------------------------------------------------------------- Giả lập môi trường service worker
const wsInstances = [];
class FakeWebSocket {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  constructor(url, protocols) { this.readyState = 0; this.sent = []; this.closed = false; wsInstances.push(this); }
  send(x) { if (this.readyState !== 1) throw new Error("InvalidStateError"); this.sent.push(x); }
  close() { if (this.closed) return; this.closed = true; this.readyState = 3; this.onclose?.({ code: 1000 }); }
  open() { this.readyState = 1; this.onopen?.(); }
  message(obj) { this.onmessage?.({ data: JSON.stringify(obj) }); }
}
const storage = { sonioxKey: "k", anthropicKey: "a" };
const sessionStorage = {}; // chrome.storage.session: còn nguyên khi service worker khởi động lại
const changeListeners = [];
const area = (obj, name) => ({
  get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((k) => [k, obj[k]])),
  set: async (o) => {
    Object.assign(obj, JSON.parse(JSON.stringify(o)));
    const changes = Object.fromEntries(Object.keys(o).map((k) => [k, { newValue: o[k] }]));
    for (const f of changeListeners) f(changes, name);
  },
});
const connectCbs = [];
globalThis.chrome = {
  storage: { local: area(storage, "local"), session: area(sessionStorage, "session"), onChanged: { addListener: (f) => changeListeners.push(f) } },
  runtime: { onConnect: { addListener: (cb) => connectCbs.push(cb) }, openOptionsPage: () => {} },
};
globalThis.WebSocket = FakeWebSocket;
const apiCalls = []; // các yêu cầu dịch gửi tới Claude/GPT
globalThis.fetch = async (url, opts) => {
  if (url.includes("temporary-api-key")) return { ok: true, status: 200, json: async () => ({ api_key: "t" }), text: async () => "" };
  apiCalls.push({ url, body: JSON.parse(opts.body) });
  const chunks = [new TextEncoder().encode(`data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "Xin chào." } })}\n\ndata: {"type":"message_stop"}\n\n`)];
  let i = 0;
  return { ok: true, status: 200, body: { getReader: () => ({ read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }) }) } };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function makePort() {
  const p = { name: "kv-meet", got: [], postMessage: (m) => p.got.push(m),
    onMessage: { addListener: (f) => { p.msg = f; } }, onDisconnect: { addListener: (f) => { p.disc = f; } } };
  return p;
}
/** Nạp background.js như một service worker MỚI (mô phỏng SW bị trình duyệt tắt rồi bật lại). */
async function bootWorker(tag) {
  const before = connectCbs.length;
  await import(`../background.js?sw=${tag}`);
  const port = makePort();
  connectCbs[before](port);
  port.connectAnother = async () => { const p = makePort(); connectCbs[before](p); await wait(20); return p; };
  await wait(20);
  return port;
}
const ports = [];
after(() => { for (const p of ports) p.disc?.(); setTimeout(() => process.exit(0), 50); });

// ---------------------------------------------------------------- background.js
test("BUG: đổi ngôn ngữ lúc WebSocket đang kết nối → không được mở 2 kết nối song song", async () => {
  const port = await bootWorker("lang");
  ports.push(port);
  const start = wsInstances.length;
  await port.msg({ type: "start" });
  await wait(30);
  const remoteWs = wsInstances[start]; // vẫn CONNECTING
  await port.msg({ type: "set_language", stream: "remote", language: "auto" });
  await wait(30);
  remoteWs.open(); // kết nối cũ mở ra muộn
  // Đúng: kết nối cũ bị bỏ (đóng, không gửi gì), chỉ còn MỘT kết nối remote mới còn sống.
  // v1.2: kết nối cũ vẫn mở, gửi cấu hình phiên → 2 phiên Soniox song song cho cùng luồng.
  const micWs = wsInstances[start + 1];
  const liveRemote = wsInstances.slice(start).filter((w) => w !== micWs && !w.closed);
  assert.ok(remoteWs.closed, "kết nối cũ chưa bị đóng");
  assert.equal(remoteWs.sent.length, 0, "kết nối cũ vẫn gửi cấu hình phiên khi mở muộn");
  assert.equal(liveRemote.length, 1, `luồng remote có ${liveRemote.length} kết nối Soniox còn sống`);
  port.disc();
});

test("BUG: SW khởi động lại → id câu (remote-1...) lặp lại, đè câu cũ trong khung phụ đề", async () => {
  const idsOf = (p) => p.got.filter((m) => m.type === "item").map((m) => m.item.id);
  const say = async (p) => {
    const n = wsInstances.length;
    await p.msg({ type: "start" });
    await wait(30);
    const ws = wsInstances.slice(n)[0];
    ws.open();
    ws.message({ tokens: [{ text: "안녕하세요 여러분.", is_final: true, language: "ko" }, { text: "<end>", is_final: true }] });
    await wait(40);
  };
  const p1 = await bootWorker("a"); ports.push(p1); await say(p1);
  p1.disc(); // SW bị tắt
  const p2 = await bootWorker("b"); ports.push(p2); await say(p2);
  const a = new Set(idsOf(p1)), b = new Set(idsOf(p2));
  const dup = [...b].filter((x) => a.has(x));
  assert.deepEqual(dup, [], `id trùng sau khi SW khởi động lại: ${dup.join(", ")}`);
});

test("BUG: SW khởi động lại khi đang tạm dừng → hello báo paused:false (mất trạng thái tạm dừng)", async () => {
  const p1 = await bootWorker("p1"); ports.push(p1);
  await p1.msg({ type: "pause_toggle" });
  assert.ok(p1.got.some((m) => m.type === "paused" && m.paused === true));
  p1.disc();
  const p2 = await bootWorker("p2"); ports.push(p2);
  const hello = p2.got.find((m) => m.type === "hello");
  assert.equal(hello.paused, true, "người dùng đã tạm dừng nhưng SW mới báo đang chạy");
  // Bỏ tạm dừng cho các test sau; trạng thái mới cũng phải được lưu lại
  await p2.msg({ type: "pause_toggle" });
  assert.equal(sessionStorage.paused, false);
  p2.disc();
});

// ---------------------------------------------------------------- v1.3: model Soniox + keepalive
test("v1.3: model Soniox lấy từ Cài đặt; model không hỗ trợ strict thì không gửi language_hints_strict", async () => {
  storage.settings = { sonioxModel: "stt-rt-v9", sonioxStrict: false };
  const port = await bootWorker("model"); ports.push(port);
  const n = wsInstances.length;
  await port.msg({ type: "start" });
  await wait(30);
  const ws = wsInstances[n];
  ws.open();
  const cfg = JSON.parse(ws.sent[0]);
  assert.equal(cfg.model, "stt-rt-v9");
  assert.equal(cfg.language_hints_strict, undefined);
  port.disc();
  delete storage.settings;
});

test("v1.3: đổi model trong Cài đặt → phiên đang chạy mở lại đúng một kết nối với model mới", async () => {
  for (const p of ports) p.disc?.(); // các service worker giả lập ở test trước cũng nghe storage — ngắt hết
  const port = await bootWorker("swap"); ports.push(port);
  const n = wsInstances.length;
  await port.msg({ type: "start" });
  await wait(30);
  wsInstances.slice(n).forEach((w) => w.open());
  const before = wsInstances.length;
  await chrome.storage.local.set({ settings: { sonioxModel: "stt-rt-v6-next" } });
  await wait(40);
  const fresh = wsInstances.slice(before);
  assert.equal(fresh.length, 2, "mỗi luồng (remote, mic) mở lại đúng 1 kết nối");
  fresh.forEach((w) => w.open());
  assert.ok(fresh.every((w) => JSON.parse(w.sent[0]).model === "stt-rt-v6-next"));
  assert.ok(wsInstances.slice(n, before).every((w) => w.closed || w.onmessage === null), "kết nối cũ phải được bỏ");
  port.disc();
  delete storage.settings;
});

test("v1.3: không có âm thanh > 8 giây → gửi keepalive để Soniox không đóng phiên (20 s)", async () => {
  const port = await bootWorker("ka"); ports.push(port);
  const n = wsInstances.length;
  await port.msg({ type: "start" });
  await wait(30);
  const ws = wsInstances[n];
  ws.open();
  const realNow = Date.now;
  Date.now = () => realNow() + 9000;
  try { await wait(250); } finally { Date.now = realNow; }
  assert.ok(ws.sent.includes(KEEPALIVE_MESSAGE), "chưa gửi keepalive");
  port.disc();
});

test("v1.3: danh sách model từ GET /v1/models chỉ lấy model real-time, mới nhất lên đầu", () => {
  const list = pickRealtimeModels({ models: [
    { id: "stt-async-v6", transcription_mode: "async" },
    { id: "stt-rt-v5", transcription_mode: "real_time", supports_language_hints_strict: true },
    { id: "stt-rt-v6", transcription_mode: "real_time", supports_language_hints_strict: true },
    { id: "stt-rt-v4", transcription_mode: "real_time", aliased_model_id: "stt-rt-v5" },
    { id: "stt-rt-x", transcription_mode: "real_time", supports_language_hints_strict: false },
  ] });
  assert.deepEqual(list.map((m) => m.id), ["stt-rt-x", "stt-rt-v6", "stt-rt-v5", "stt-rt-v4"]);
  assert.equal(list.find((m) => m.id === "stt-rt-x").strict, false);
  assert.equal(DEFAULT_SONIOX_MODEL, "stt-rt-v6");
  assert.equal(buildStartRequest({ language: "ko" }).model, "stt-rt-v6");
  assert.deepEqual(pickRealtimeModels(null), []);
});

// ---------------------------------------------------------------- v1.4: ngữ cảnh dịch + nhiều tab Meet
test("v1.4: câu sau được dịch kèm câu trước của cùng người nói làm ngữ cảnh (thẻ <context>)", async () => {
  for (const p of ports) p.disc?.();
  const port = await bootWorker("ctx"); ports.push(port);
  const n = wsInstances.length;
  await port.msg({ type: "start", claim: "auto" });
  await wait(30);
  const ws = wsInstances[n];
  ws.open();
  const before = apiCalls.length;
  ws.message({ tokens: [{ text: "김 대표님이 내일 오세요.", is_final: true, language: "ko" }, { text: "<end>", is_final: true }] });
  await wait(60);
  ws.message({ tokens: [{ text: "회의실 예약했어요.", is_final: true, language: "ko" }, { text: "<end>", is_final: true }] });
  await wait(60);
  const [first, second] = apiCalls.slice(before).map((c) => c.body);
  assert.ok(!first.messages[0].content.includes("<context>"), "câu đầu không có ngữ cảnh");
  const msg = second.messages[0].content;
  assert.ok(msg.includes("<context>") && msg.includes("김 대표님이 내일 오세요."), msg);
  assert.ok(!msg.includes("Xin chào."), "từ v1.6.3 chỉ gửi câu gốc, không gửi bản dịch cũ");
  assert.ok(msg.trim().endsWith("<text>\n회의실 예약했어요.\n</text>"));
  assert.match(second.system, /Do NOT translate, repeat or answer the context/);
  port.disc();
});

test("v1.4: mở 2 tab Meet → chỉ MỘT tab được dịch, âm thanh không trộn; bấm ▶ ở tab kia để chuyển", async () => {
  for (const p of ports) p.disc?.();
  const a = await bootWorker("tabs"); ports.push(a);
  let n = wsInstances.length;
  await a.msg({ type: "start", claim: "auto" });
  await wait(30);
  const wsA = wsInstances.slice(n);
  wsA.forEach((w) => w.open());
  assert.equal(wsA.length, 2);

  // Tab B vừa mở họp → được dịch; tab A được báo "inactive", phiên của A đóng
  const b = await a.connectAnother(); ports.push(b);
  n = wsInstances.length;
  await b.msg({ type: "start", claim: "auto" });
  await wait(30);
  const wsB = wsInstances.slice(n);
  wsB.forEach((w) => w.open());
  assert.ok(a.got.some((m) => m.type === "inactive"), "tab A phải được báo không còn dịch");
  assert.ok(b.got.some((m) => m.type === "active"));
  assert.equal(wsB.length, 2);
  await wait(1300); // phiên cũ đóng sau khi gửi khung rỗng
  assert.ok(wsA.every((w) => w.closed));

  // Âm thanh từ tab A không được đưa vào phiên của tab B
  const sentBefore = wsB[0].sent.length;
  await a.msg({ type: "pcm", stream: "remote", b64: Buffer.alloc(3200).toString("base64") });
  assert.equal(wsB[0].sent.length, sentBefore, "âm thanh tab A bị trộn vào phiên tab B");
  await b.msg({ type: "pcm", stream: "remote", b64: Buffer.alloc(3200).toString("base64") });
  assert.equal(wsB[0].sent.length, sentBefore + 1);

  // Kết nối lại (không claim) từ tab A không giành lại; bấm ▶ (claim user) thì giành lại
  a.got.length = 0;
  await a.msg({ type: "start" });
  assert.ok(a.got.some((m) => m.type === "inactive"));
  b.got.length = 0;
  await a.msg({ type: "start", claim: "user" });
  await wait(30);
  assert.ok(b.got.some((m) => m.type === "inactive"), "tab B phải được báo không còn dịch");

  // Đóng tab đang dịch → dừng phiên (không tốn phí)
  const live = wsInstances.slice(n + 2);
  live.forEach((w) => w.open());
  a.disc();
  await wait(1300);
  assert.ok(live.every((w) => w.closed));
  b.disc();
});

// ---------------------------------------------------------------- NumberCheck: báo nhầm "con số không khớp"
const numCase = (name, src, sl, tgt, tl) => test(`BUG số: ${name}`, () => {
  const r = checkNumbers(src, sl, tgt, tl);
  assert.ok(r.ok, `bị gắn cờ sai, thiếu: ${r.missing.map((m) => m.raw).join(", ")}`);
});
numCase("1억 2천만 = 120 triệu", "예산은 1억 2천만 원입니다", "ko", "Ngân sách là 120 triệu won", "vi");
numCase("150만 = 1 triệu 500 nghìn", "150만 원이에요", "ko", "1 triệu 500 nghìn won", "vi");
numCase("50% = 50 phần trăm", "50% 늘었어요", "ko", "tăng 50 phần trăm", "vi");
numCase("3시 30분 = 3 giờ rưỡi", "3시 30분에 만나요", "ko", "Gặp nhau lúc 3 giờ rưỡi", "vi");
numCase("150만 ← 1 triệu 500 nghìn (chiều Việt → Hàn)", "1 triệu 500 nghìn đồng", "vi", "150만 동", "ko");
numCase("120 triệu = 1억 2천만 (chiều Việt → Hàn)", "120 triệu", "vi", "1억 2천만", "ko");
numCase("50프로 = 50%", "50프로 늘었어요", "ko", "tăng 50%", "vi");
numCase("3시 반 = 3 giờ 30 phút", "3시 반에 만나요", "ko", "Gặp lúc 3 giờ 30 phút", "vi");
numCase("2 triệu rưỡi = 250만", "2 triệu rưỡi", "vi", "250만", "ko");
numCase("2시간 반 = 2,5 tiếng", "2시간 반 걸려요", "ko", "Mất 2,5 tiếng", "vi");
numCase("BUG cũ: 'tỷ' (chữ có dấu) bị bỏ qua đơn vị → 5 tỷ = 50억", "Doanh thu 5 tỷ đồng", "vi", "매출 50억 동", "ko");
test("số sai vẫn bị gắn cờ (đối chứng)", () => {
  assert.ok(checkNumbers("5천만 원", "ko", "50 triệu won", "vi").ok);
  assert.ok(!checkNumbers("5천만 원", "ko", "5 triệu won", "vi").ok);
  assert.ok(!checkNumbers("Doanh thu 5 tỷ đồng", "vi", "매출 5억 동", "ko").ok);
  assert.ok(!checkNumbers("1억 2천만", "ko", "100 triệu", "vi").ok);
  assert.ok(!checkNumbers("가격은 3만 5천 원이에요", "ko", "Giá là 30 nghìn won", "vi").ok);
  assert.ok(!checkNumbers("20%", "ko", "20 nghìn", "vi").ok);
  // Từ có chữ "프로"/"반" nhưng không phải phần trăm / một nửa
  assert.ok(checkNumbers("프로젝트 2개", "ko", "2 dự án", "vi").ok);
  assert.ok(checkNumbers("반대합니다 3명", "ko", "3 người phản đối", "vi").ok);
});

// ---------------------------------------------------------------- SegmentBuilder
const tok = (text, language = null) => ({ text, isFinal: true, language });
test("BUG ngắt câu: '최고' (nhất) bị coi là liên từ -고 → <end> không chốt câu", () => {
  const sb = new SegmentBuilder({ language: "ko" });
  for (const t of ["이", " 제품이", " 최고"]) sb.addToken(tok(t), 10);
  assert.ok(sb.addToken(tok("<end>"), 10.1), "câu không được chốt, phải chờ 4 giây rồi gắn cờ 'Chưa trọn câu'");
});
test("v1.3: danh từ kinh doanh tận cùng '고' (보고, 재고, 창고) được chốt ngay khi có <end>", () => {
  for (const noun of ["보고", "재고", "창고", "광고"]) {
    const sb = new SegmentBuilder({ language: "ko" });
    for (const t of ["오늘은", " 월간", ` ${noun}`]) sb.addToken(tok(t), 10);
    assert.ok(sb.addToken(tok("<end>"), 10.1), `"${noun}" chưa được chốt`);
  }
});
test("v1.3: liên từ -고 thật (예: 확인하고) vẫn CHỜ người nói tiếp", () => {
  const sb = new SegmentBuilder({ language: "ko" });
  for (const t of ["자료를", " 확인하고"]) sb.addToken(tok(t), 10);
  assert.equal(sb.addToken(tok("<end>"), 10.1), null);
});
test("BUG ngắt câu: đuôi kết thúc lịch sự '-는데요' không có dấu câu → chờ 4 s + cờ incomplete", () => {
  const sb = new SegmentBuilder({ language: "ko" });
  for (const t of ["지금", " 회의", " 중인데요"]) sb.addToken(tok(t), 20);
  const atEnd = sb.addToken(tok("<end>"), 20.1);
  const afterSilence = sb.checkSilence(21);
  assert.ok(atEnd || afterSilence, "phải chốt ngay hoặc sau 0,7 s im lặng");
});
test("auto: tên riêng tiếng Hàn trong câu tiếng Việt làm câu bị cắt đôi", () => {
  const sb = new SegmentBuilder({ language: "auto" });
  let cut = null;
  for (const [t, l] of [["Hôm", "vi"], [" nay", "vi"], [" anh", "vi"], [" 김민수", "ko"], [" sẽ", "vi"], [" trình", "vi"], [" bày", "vi"]]) {
    cut = sb.addToken(tok(t, l), 30) || cut;
  }
  assert.equal(cut, null, `câu bị chốt sớm: "${cut?.text}"`);
  // Câu trọn vẹn vẫn mang nhãn tiếng Việt (tên riêng không đổi ngôn ngữ của câu)
  const done = sb.addToken(tok("<end>"), 31);
  assert.ok(done && done.language === "vi" && done.text === "Hôm nay anh 김민수 sẽ trình bày");
});
test("auto: tên + chức danh (2 từ) cũng không cắt câu; đổi ngôn ngữ thật (≥ 3 từ) thì cắt đúng chỗ", () => {
  const sb = new SegmentBuilder({ language: "auto" });
  let cut = null;
  const feedAll = (pairs) => { for (const [t, l] of pairs) cut = sb.addToken(tok(t, l), 40) || cut; };
  feedAll([["Em", "vi"], [" gặp", "vi"], [" 김", "ko"], [" 대표님", "ko"], [" rồi", "vi"]]);
  assert.equal(cut, null);
  feedAll([[" 네", "ko"], [" 알겠습니다", "ko"], [" 감사합니다", "ko"]]);
  assert.ok(cut && cut.language === "vi" && cut.text === "Em gặp 김 대표님 rồi", `cắt sai: "${cut?.text}"`);
  assert.equal(sb.currentText, "네 알겠습니다 감사합니다");
  assert.equal(sb.detectedLanguage(), "ko");
});

// ---------------------------------------------------------------- Regression: sửa lỗi audit
test("BUG: đổi ngôn ngữ trong Cài đặt → phiên đang chạy mở lại ngay với ngôn ngữ mới", async () => {
  for (const p of ports) p.disc?.();
  delete storage.settings;
  const port = await bootWorker("opt-lang"); ports.push(port);
  const n = wsInstances.length;
  await port.msg({ type: "start", claim: "auto" });
  await wait(30);
  const [remoteWs, micWs] = wsInstances.slice(n);
  remoteWs.open();
  micWs.open();
  assert.deepEqual(JSON.parse(remoteWs.sent[0]).language_hints, ["ko"]);

  const before = wsInstances.length;
  await chrome.storage.local.set({
    settings: {
      streams: {
        remote: { enabled: true, language: "auto", label: "Đối tác" },
        mic: { enabled: true, language: "vi", label: "Tôi" },
      },
    },
  });
  await wait(40);
  const fresh = wsInstances.slice(before);
  assert.equal(fresh.length, 1, "chỉ mở lại đúng luồng remote đổi ngôn ngữ");
  fresh[0].open();
  assert.deepEqual(JSON.parse(fresh[0].sent[0]).language_hints, ["ko", "vi"]);
  assert.ok(remoteWs.closed, "phiên remote cũ phải đóng ngay");
  assert.ok(!micWs.closed, "phiên mic không đổi ngôn ngữ vẫn giữ nguyên");
  port.disc();
  delete storage.settings;
});

test("BUG: chuyển tab Meet khi câu đang dịch dở → câu cũ vẫn trả về tab cũ, không rò sang tab mới", async () => {
  for (const p of ports) p.disc?.();
  delete storage.settings;
  const tabA = await bootWorker("inflight-owner"); ports.push(tabA);
  const n = wsInstances.length;
  await tabA.msg({ type: "start", claim: "auto" });
  await wait(30);
  const [remoteWsA, micWsA] = wsInstances.slice(n);
  remoteWsA.open();
  micWsA.open();

  let releaseStream;
  const streamGate = new Promise((r) => { releaseStream = r; });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (url.includes("temporary-api-key")) return realFetch(url, opts);
    await streamGate;
    return realFetch(url, opts);
  };

  try {
    tabA.got.length = 0;
    remoteWsA.message({ tokens: [{ text: "잠시만요 확인해 볼게요.", is_final: true, language: "ko" }, { text: "<end>", is_final: true }] });
    await wait(30);

    // Tab B mở sau và giành quyền sở hữu trong lúc câu của Tab A đang dịch dở
    const tabB = await tabA.connectAnother(); ports.push(tabB);
    await tabB.msg({ type: "start", claim: "auto" });
    await wait(30);
    tabB.got.length = 0;

    releaseStream();
    await wait(60);

    const itemsA = tabA.got.filter((m) => m.type === "item" && m.item.final);
    const itemsB = tabB.got.filter((m) => m.type === "item");
    assert.equal(itemsA.length, 1, "tab A vẫn nhận bản dịch hoàn tất của chính nó");
    assert.equal(itemsA[0].item.translatedText, "Xin chào.");
    assert.equal(itemsB.length, 0, "tab B không được nhận câu dịch dở của tab A");
    tabB.disc();
  } finally {
    globalThis.fetch = realFetch;
    tabA.disc();
  }
});
