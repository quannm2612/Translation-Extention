import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSonioxMessage, buildStartRequest } from "../core/soniox.js";
import { SONIOX_TRANSLATE_MODEL } from "../core/providers.js";

// ---------------- Unit test core/soniox.js ----------------
test("soniox: buildStartRequest gắn khối translation đúng chế độ one_way / two_way", () => {
  const ko = buildStartRequest({ language: "ko", translate: true });
  assert.deepEqual(ko.translation, { type: "one_way", target_language: "vi" });

  const vi = buildStartRequest({ language: "vi", translate: true });
  assert.deepEqual(vi.translation, { type: "one_way", target_language: "ko" });

  const auto = buildStartRequest({ language: "auto", translate: true });
  assert.deepEqual(auto.translation, { type: "two_way", language_a: "ko", language_b: "vi" });

  const off = buildStartRequest({ language: "ko", translate: false });
  assert.equal(off.translation, undefined);
});

test("soniox: parseSonioxMessage tách token gốc và token dịch theo translation_status", () => {
  const msg = parseSonioxMessage({
    tokens: [
      { text: "오늘", is_final: true, language: "ko", translation_status: "original" },
      { text: " 회의", is_final: true, language: "ko", translation_status: "original" },
      { text: "Hôm nay", is_final: true, language: "vi", source_language: "ko", translation_status: "translation" },
      { text: " họp", is_final: false, language: "vi", source_language: "ko", translation_status: "translation" },
      { text: "입니다", is_final: false, language: "ko", translation_status: "original" },
      { text: "<end>", is_final: true },
    ],
  });
  assert.equal(msg.finalTokens.map((t) => t.text).join(""), "오늘 회의");
  assert.equal(msg.partial, "입니다");
  assert.equal(msg.translatedFinalTokens.map((t) => t.text).join(""), "Hôm nay");
  assert.equal(msg.translatedPartial, " họp");
  assert.equal(msg.endpoint, true);
});

// ---------------- Integration test background.js với soniox-native ----------------
const wsInstances = [];
class FakeWebSocket {
  static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
  constructor(url, protocols) { this.readyState = 0; this.sent = []; this.closed = false; wsInstances.push(this); }
  send(x) { if (this.readyState !== 1) throw new Error("InvalidStateError"); this.sent.push(x); }
  close() { if (this.closed) return; this.closed = true; this.readyState = 3; this.onclose?.({ code: 1000 }); }
  open() { this.readyState = 1; this.onopen?.(); }
  message(obj) { this.onmessage?.({ data: JSON.stringify(obj) }); }
}

const storage = {
  sonioxKey: "sx-only",
  settings: {
    model: SONIOX_TRANSLATE_MODEL,
    sonioxSettleMs: 60,
    sonioxWaitMs: 150,
    streams: {
      remote: { enabled: true, language: "ko", label: "Đối tác" },
      mic: { enabled: false, language: "vi", label: "Tôi" },
    },
  },
};
const sessionStorage = {};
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
const llmCalls = [];
globalThis.fetch = async (url, opts) => {
  if (url.includes("temporary-api-key")) {
    return { ok: true, status: 200, json: async () => ({ api_key: "tmp-key" }), text: async () => "" };
  }
  llmCalls.push({ url, body: JSON.parse(opts.body) });
  const sse = `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "Bản dịch Gemini" }] }, finishReason: "STOP" }] })}\n\n`;
  return {
    ok: true,
    status: 200,
    body: new ReadableStream({
      start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); },
    }),
  };
};

await import("../background.js");

function makePort() {
  const msgs = [];
  const listeners = [];
  const disc = [];
  const port = {
    name: "kv-meet",
    msgs,
    postMessage: (m) => msgs.push(m),
    onMessage: { addListener: (f) => listeners.push(f) },
    onDisconnect: { addListener: (f) => disc.push(f) },
    emit: (m) => listeners.forEach((f) => f(m)),
    disconnect: () => disc.forEach((f) => f()),
  };
  connectCbs.forEach((cb) => cb(port));
  return port;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("soniox-native: chỉ cần Soniox key, tự dịch không gọi LLM, chốt câu + kiểm tra số, chuyển nóng sang Gemini", async () => {
  const port = makePort();
  try {
    await wait(40);
    const hello = port.msgs.find((m) => m.type === "hello");
    assert.ok(hello);
    assert.equal(hello.hasKeys.soniox, true);
    assert.equal(hello.hasKeys.translator, true);

    port.emit({ type: "start", claim: "auto" });
    await wait(40);
    assert.equal(wsInstances.length, 1);
    const ws1 = wsInstances[0];
    ws1.open();
    const startCfg = JSON.parse(ws1.sent[0]);
    assert.deepEqual(startCfg.translation, { type: "one_way", target_language: "vi" });

    // Trường hợp 1: câu gốc và <end> đến trước, token dịch đến ngay sau đó (có số bị lệch để test checkNumbers)
    ws1.message({
      tokens: [
        { text: "예산은", is_final: true, language: "ko", translation_status: "original" },
        { text: " 5천만 원이에요.", is_final: true, language: "ko", translation_status: "original" },
        { text: "<end>", is_final: true },
      ],
    });
    await wait(20);
    ws1.message({
      tokens: [
        { text: "Ngân sách là 30 triệu won.", is_final: true, language: "vi", source_language: "ko", translation_status: "translation" },
      ],
    });
    await wait(120);

    assert.equal(llmCalls.length, 0);
    const finals = port.msgs.filter((m) => m.type === "item" && m.item.final).map((m) => m.item);
    assert.equal(finals.length, 1);
    assert.equal(finals[0].sourceText, "예산은 5천만 원이에요.");
    assert.equal(finals[0].translatedText, "Ngân sách là 30 triệu won.");
    assert.equal(finals[0].model, SONIOX_TRANSLATE_MODEL);
    assert.ok(finals[0].flags.includes("number_mismatch"));

    // Nút Dịch lại trong chế độ soniox-native phải báo rõ thay vì crash
    port.emit({
      type: "retry_translation",
      item: {
        id: "remote-1",
        order: 1,
        stream: "remote",
        speaker: "Đối tác",
        sourceLang: "ko",
        sourceText: "테스트 문장입니다.",
        flags: ["translation_error"],
      },
    });
    await wait(30);
    const retryErr = port.msgs.find((m) => m.type === "item" && m.item.id === "remote-1" && m.item.final);
    assert.ok(retryErr && /Soniox chỉ dịch trực tiếp/i.test(retryErr.item.error));

    // Chuyển nóng từ soniox-native sang Gemini → WebSocket tự mở lại KHÔNG có khối translation và câu mới gọi Gemini
    await globalThis.chrome.storage.local.set({
      geminiKey: "gm-key",
      settings: { ...storage.settings, model: "gemini-3.8-flash" },
    });
    await wait(60);
    assert.equal(wsInstances.length, 2);
    const ws2 = wsInstances[1];
    ws2.open();
    const startCfg2 = JSON.parse(ws2.sent[0]);
    assert.equal(startCfg2.translation, undefined);

    ws2.message({
      tokens: [
        { text: "회의", is_final: true, language: "ko" },
        { text: " 시작합시다.", is_final: true, language: "ko" },
        { text: "<end>", is_final: true },
      ],
    });
    await wait(80);
    assert.equal(llmCalls.length, 1);
    assert.ok(llmCalls[0].url.includes("gemini-3.8-flash"));
  } finally {
    port.disconnect();
  }
});
