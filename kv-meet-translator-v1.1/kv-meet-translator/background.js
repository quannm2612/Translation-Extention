/*
 * Service worker — toàn bộ phần xử lý của extension (tương đương AppBackend của bản Windows):
 *   âm thanh từ trang Meet → phiên Soniox (tự kết nối lại) → SegmentBuilder → hàng đợi dịch
 *   (song song 3 câu, streaming) → NumberCheck → phụ đề gửi về trang Meet.
 *
 * Xác thực Soniox kiểu trình duyệt: key tạm thời (REST) + protocol ["soniox-api-key", key].
 * Phân loại lỗi như bản Windows: 400/401/402/403 (Soniox) và 400-hết-credit/401/403/404 (Claude)
 * là lỗi không tự hết → dừng thử lại / tự tạm dừng. Còn lại: thử lại có giãn thời gian chờ.
 */
import { SegmentBuilder } from "./core/segment_builder.js";
import { checkNumbers } from "./core/number_check.js";
import { parseGlossaryCsv, findInText } from "./core/glossary.js";
import { translationDirection, buildSystemPrompt, buildUserMessage } from "./core/prompt.js";
import { parseSonioxMessage, buildStartRequest } from "./core/soniox.js";
import { providerOf, buildRequest, readStreamEvent, classifyHttpError, PROVIDER_NAMES } from "./core/providers.js";

const SONIOX_WS = "wss://stt-rt.soniox.com/transcribe-websocket";
const SONIOX_TEMP_KEY = "https://api.soniox.com/v1/auth/temporary-api-key";
const AUDIO_BUFFER_CHUNKS = 100; // 10 giây × 10 khung/giây
const MAX_BACKOFF_S = 30;

export const DEFAULT_SETTINGS = {
  streams: {
    remote: { enabled: true, language: "ko", label: "Đối tác" },
    mic: { enabled: true, language: "vi", label: "Tôi" },
  },
  register: "haeyo",
  model: "claude-haiku-5-5",
  maxConcurrent: 3,
  fontSource: 14,
  fontTarget: 18,
  glossaryCsv: "",
  saveTranscript: true,
};

let settings = structuredClone(DEFAULT_SETTINGS);
let glossaryEntries = [];
const ports = new Set();
const sessions = {}; // stream -> Session
let paused = false;
let fatalReported = false;
let orderCounter = 0;

// ---------------------------------------------------------------- Tiện ích
const nowS = () => Date.now() / 1000;

function broadcast(msg) {
  for (const p of ports) { try { p.postMessage(msg); } catch (_) {} }
}
const status = (code, text) => broadcast({ type: "status", code, text });

async function loadState() {
  const data = await chrome.storage.local.get(["settings"]);
  settings = { ...structuredClone(DEFAULT_SETTINGS), ...(data.settings || {}) };
  settings.streams = {
    remote: { ...DEFAULT_SETTINGS.streams.remote, ...(data.settings?.streams?.remote || {}) },
    mic: { ...DEFAULT_SETTINGS.streams.mic, ...(data.settings?.streams?.mic || {}) },
  };
  glossaryEntries = parseGlossaryCsv(settings.glossaryCsv).entries;
}
loadState();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.settings) {
    loadState().then(() => broadcast({ type: "settings", settings }));
  }
});

async function getKeys() {
  const d = await chrome.storage.local.get(["sonioxKey", "anthropicKey", "openaiKey"]);
  return {
    soniox: (d.sonioxKey || "").trim(),
    anthropic: (d.anthropicKey || "").trim(),
    openai: (d.openaiKey || "").trim(),
  };
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// ---------------------------------------------------------------- Phiên Soniox cho MỘT luồng
class Session {
  constructor(stream) {
    this.stream = stream;
    this.cfg = settings.streams[stream];
    this.language = this.cfg.language;
    this.ws = null;
    this.running = true;
    this.fatal = false;
    this.attempt = 0;
    this.openedAt = 0;
    this.buffer = []; // âm thanh giữ tạm khi mất kết nối (tối đa 10 giây)
    this.builder = new SegmentBuilder({ language: this.language, stream, speaker: this.cfg.label });
    this.silenceTimer = setInterval(() => this._tickSilence(), 100);
    this.retryTimer = null;
    this._connect();
  }

  get label() { return settings.streams[this.stream].label; }

  async _connect() {
    if (!this.running) return;
    const keys = await getKeys();
    if (!keys.soniox) { this._fatalError("Chưa nhập Soniox API key (mở ⚙ Cài đặt)"); return; }
    status("reconnecting", `${this.label}: đang kết nối...`);
    let tempKey;
    try {
      const res = await fetch(SONIOX_TEMP_KEY, {
        method: "POST",
        headers: { Authorization: `Bearer ${keys.soniox}`, "Content-Type": "application/json" },
        body: JSON.stringify({ usage_type: "transcribe_websocket", expires_in_seconds: 60 }),
      });
      if (!res.ok) {
        const body = (await res.text()).slice(0, 150);
        if ([400, 401, 402, 403].includes(res.status)) {
          this._fatalError(`Soniox từ chối key (HTTP ${res.status}): ${body}`);
          return;
        }
        throw new Error(`HTTP ${res.status}: ${body}`);
      }
      tempKey = (await res.json()).api_key;
      if (!tempKey) throw new Error("Phản hồi không có api_key");
    } catch (err) {
      this._scheduleRetry(`không lấy được key tạm thời (${err.message || err})`);
      return;
    }
    if (!this.running) return;

    let ws;
    try { ws = new WebSocket(SONIOX_WS, ["soniox-api-key", tempKey]); }
    catch (err) { this._scheduleRetry(String(err)); return; }
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    ws.onopen = () => {
      if (!this.running) { ws.close(); return; }
      this.openedAt = Date.now();
      this.attempt = 0;
      ws.send(JSON.stringify(buildStartRequest({ language: this.language })));
      // Gửi bù âm thanh giữ tạm trong lúc mất kết nối
      const buffered = this.buffer.splice(0);
      for (const chunk of buffered) { try { ws.send(chunk); } catch (_) { break; } }
      status("recording", `${this.label}: đang nghe (${{ ko: "tiếng Hàn", vi: "tiếng Việt", auto: "tự động 2 chiều" }[this.language]})`);
      broadcast({ type: "session", stream: this.stream, openedAt: this.openedAt });
    };

    ws.onmessage = (ev) => {
      if (typeof ev.data !== "string") return;
      let parsed;
      try { parsed = parseSonioxMessage(JSON.parse(ev.data)); } catch (_) { return; }
      if (parsed.error) {
        if (!parsed.error.retryable) { this._fatalError(`Soniox: ${parsed.error.message}`); try { ws.close(); } catch (_) {} }
        else { try { ws.close(); } catch (_) {} } // onclose sẽ tự kết nối lại
        return;
      }
      const t = nowS();
      for (const token of parsed.finalTokens) this._emit(this.builder.addToken(token, t));
      if (parsed.endpoint) this._emit(this.builder.addToken({ text: "<end>", isFinal: true }, t));
      broadcast({ type: "partial", stream: this.stream, text: (this.builder.currentText + (parsed.partial || "")).trim() });
    };

    ws.onclose = () => {
      this.ws = null;
      if (!this.running || this.fatal) return;
      const minutes = this.openedAt ? ((Date.now() - this.openedAt) / 60000).toFixed(1) : "0";
      this._scheduleRetry(`mất kết nối sau ${minutes} phút`);
    };
    ws.onerror = () => {};
  }

  _scheduleRetry(reason) {
    if (!this.running || this.fatal) return;
    const delay = Math.min(MAX_BACKOFF_S, 1 * 2 ** this.attempt);
    this.attempt++;
    status("reconnecting", `${this.label}: ${reason} — thử lại sau ${delay.toFixed(0)} giây`);
    this.retryTimer = setTimeout(() => this._connect(), delay * 1000);
  }

  _fatalError(message) {
    this.fatal = true;
    this.buffer.length = 0;
    status("error", `${this.label}: ${message} (đã dừng thử lại)`);
  }

  _tickSilence() {
    this._emit(this.builder.checkSilence(nowS()));
  }

  _emit(sentence) {
    if (!sentence) return;
    if (sentence.language !== "ko" && sentence.language !== "vi") {
      pushItem(makeItem(sentence, ++orderCounter, { flags: ["unknown_lang"], final: true, error: "Không phải tiếng Hàn/Việt" }));
      return;
    }
    enqueueTranslation(sentence);
    broadcast({ type: "partial", stream: this.stream, text: this.builder.currentText });
  }

  sendAudio(b64) {
    if (this.fatal || !this.running) return;
    const bytes = base64ToBytes(b64);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try { this.ws.send(bytes); return; } catch (_) {}
    }
    this.buffer.push(bytes);
    if (this.buffer.length > AUDIO_BUFFER_CHUNKS) this.buffer.shift();
  }

  setLanguage(language) {
    this.language = language;
    const leftover = this.builder.flush(nowS());
    this._emit(leftover);
    this.builder = new SegmentBuilder({ language, stream: this.stream, speaker: this.label });
    this.fatal = false;
    this.attempt = 0;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) { try { this.ws.send(""); this.ws.close(); } catch (_) {} }
    else if (!this.retryTimer) this._connect();
  }

  stop() {
    this.running = false;
    clearInterval(this.silenceTimer);
    clearTimeout(this.retryTimer);
    this._emit(this.builder.flush(nowS()));
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) {
      try { this.ws.send(""); } catch (_) {} // khung văn bản rỗng = hết âm thanh
      const ws = this.ws;
      setTimeout(() => { try { ws.close(); } catch (_) {} }, 1200);
    }
    broadcast({ type: "partial", stream: this.stream, text: "" });
  }
}

// ---------------------------------------------------------------- Hàng đợi dịch (song song, streaming)
const queue = [];
let activeWorkers = 0;

function makeItem(sentence, order, extra = {}) {
  return {
    id: `${sentence.stream}-${order}`,
    order,
    stream: sentence.stream,
    speaker: settings.streams[sentence.stream]?.label || sentence.speaker,
    sourceLang: sentence.language,
    targetLang: null,
    sourceText: sentence.text,
    translatedText: "",
    flags: sentence.isFallback ? ["incomplete"] : [],
    sourceSpans: [],
    final: false,
    speechEndMs: sentence.speechEndS * 1000,
    latencyMs: 0,
    totalMs: 0,
    ...extra,
  };
}

function pushItem(item) {
  // Gửi BẢN SAO: phụ đề "câu gốc hiện ngay" không bị ghi đè khi item được cập nhật sau đó
  broadcast({ type: "item", item: { ...item, flags: [...item.flags], sourceSpans: [...(item.sourceSpans || [])] } });
}

function enqueueTranslation(sentence) {
  const order = ++orderCounter;
  const item = makeItem(sentence, order);
  try { item.targetLang = translationDirection(sentence.language)[1]; } catch (_) {}
  pushItem(item); // câu gốc hiện NGAY, bản dịch "đang dịch..."
  queue.push({ sentence, item });
  pump();
}

function pump() {
  while (activeWorkers < (settings.maxConcurrent || 3) && queue.length) {
    const job = queue.shift();
    activeWorkers++;
    translateJob(job).finally(() => { activeWorkers--; pump(); });
  }
  if (queue.length > 10) status("overload", `Quá tải: ${queue.length} câu đang chờ dịch`);
}

async function translateStream(sentence, item) {
  const provider = providerOf(settings.model);
  const keys = await getKeys();
  const apiKey = keys[provider];
  if (!apiKey) {
    throw Object.assign(new Error(`Chưa nhập API key ${PROVIDER_NAMES[provider]} (mở ⚙ Cài đặt)`), { fatal: true });
  }
  const [src, tgt] = translationDirection(sentence.language);
  const glossary = findInText(glossaryEntries, sentence.text, src);
  const req = buildRequest(provider, {
    model: settings.model,
    system: buildSystemPrompt(src, tgt, { register: settings.register, glossary, isIncomplete: sentence.isFallback }),
    userText: buildUserMessage(sentence.text),
    apiKey,
  });
  const started = Date.now();
  const res = await fetch(req.url, { method: "POST", headers: req.headers, body: JSON.stringify(req.body) });
  if (!res.ok) {
    const text = await res.text();
    const cls = classifyHttpError(provider, res.status, text);
    throw Object.assign(new Error(cls.message), { fatal: cls.fatal });
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let out = "";
  let lastEmit = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    pending += decoder.decode(value, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:")) continue; // bỏ qua dòng "event:" và dòng trống
      let ev;
      try { ev = JSON.parse(line.slice(5)); } catch (_) { continue; }
      const r = readStreamEvent(provider, ev);
      if (!r) continue;
      if (r.error) throw Object.assign(new Error(r.error), { fatal: false });
      out += r.delta;
      if (Date.now() - lastEmit > 90) {
        lastEmit = Date.now();
        item.translatedText = out.trim();
        pushItem(item);
      }
    }
  }
  item.latencyMs = Date.now() - started;
  item.model = settings.model;
  return out.trim();
}

async function translateJob({ sentence, item }) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const translated = await translateStream(sentence, item);
      item.translatedText = translated;
      const [src, tgt] = translationDirection(sentence.language);
      const numbers = checkNumbers(sentence.text, src, translated, tgt);
      if (!numbers.ok) { item.flags = [...item.flags, "number_mismatch"]; item.sourceSpans = numbers.sourceSpans; }
      break;
    } catch (err) {
      item.translatedText = "";
      if (err.fatal) {
        item.flags = [...item.flags, "translation_error"];
        item.error = err.message;
        onFatalTranslate(err.message);
        break;
      }
      if (attempt === 2) {
        item.flags = [...item.flags, "translation_error"];
        item.error = String(err.message || err).slice(0, 160);
        status("error", `Lỗi dịch: ${item.error}`);
      } else {
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }
  item.final = true;
  if (item.speechEndMs) item.totalMs = Math.max(0, Date.now() - item.speechEndMs);
  pushItem(item);
}

function onFatalTranslate(message) {
  if (fatalReported) return;
  fatalReported = true;
  setPaused(true, true);
  status("error", `${message}. Đã tạm dừng — sửa trong ⚙ Cài đặt rồi bấm ▶.`);
}

// ---------------------------------------------------------------- Bật / tắt
function startStreams() {
  for (const stream of ["remote", "mic"]) {
    if (settings.streams[stream].enabled && !sessions[stream]) sessions[stream] = new Session(stream);
  }
}
function stopStreams() {
  for (const stream of Object.keys(sessions)) { sessions[stream].stop(); delete sessions[stream]; }
}
function setPaused(value, silent = false) {
  paused = value;
  if (paused) stopStreams();
  else { fatalReported = false; startStreams(); }
  broadcast({ type: "paused", paused });
  if (paused && !silent) status("paused", "Đã tạm dừng (không tốn phí). Bấm ▶ để tiếp tục.");
}

// ---------------------------------------------------------------- Cổng tới trang Meet
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "kv-meet") return;
  ports.add(port);
  (async () => {
    await loadState();
    const keys = await getKeys();
    const provider = providerOf(settings.model);
    port.postMessage({
      type: "hello", settings, paused,
      hasKeys: { soniox: !!keys.soniox, translator: !!keys[provider] },
      providerName: PROVIDER_NAMES[provider],
    });
  })();

  port.onMessage.addListener(async (msg) => {
    try {
      switch (msg.type) {
        case "pcm":
          if (!paused && sessions[msg.stream]) sessions[msg.stream].sendAudio(msg.b64);
          break;
        case "start":
          if (!paused) startStreams();
          break;
        case "pause_toggle":
          setPaused(!paused);
          break;
        case "set_language": {
          settings.streams[msg.stream].language = msg.language;
          await chrome.storage.local.set({ settings });
          if (sessions[msg.stream]) sessions[msg.stream].setLanguage(msg.language);
          break;
        }
        case "set_stream_enabled": {
          settings.streams[msg.stream].enabled = msg.enabled;
          await chrome.storage.local.set({ settings });
          if (!msg.enabled && sessions[msg.stream]) { sessions[msg.stream].stop(); delete sessions[msg.stream]; status("recording", `Đã tắt luồng ${settings.streams[msg.stream].label}`); }
          else if (msg.enabled && !paused) startStreams();
          break;
        }
        case "open_options":
          chrome.runtime.openOptionsPage();
          break;
        default:
          break;
      }
    } catch (err) {
      status("error", `Lỗi hệ thống: ${err}`);
    }
  });

  port.onDisconnect.addListener(() => {
    ports.delete(port);
    if (ports.size === 0) stopStreams(); // trang Meet đóng → dừng để không tốn phí
  });
});
