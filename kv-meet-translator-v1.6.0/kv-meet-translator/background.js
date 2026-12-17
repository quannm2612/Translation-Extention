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
import { parseSonioxMessage, buildStartRequest, DEFAULT_SONIOX_MODEL, KEEPALIVE_MESSAGE } from "./core/soniox.js";
import { providerOf, buildRequest, readStreamEvent, classifyHttpError, PROVIDER_NAMES, KEY_FIELDS, SONIOX_TRANSLATE_MODEL } from "./core/providers.js";

const SONIOX_WS = "wss://stt-rt.soniox.com/transcribe-websocket";
const SONIOX_TEMP_KEY = "https://api.soniox.com/v1/auth/temporary-api-key";
const AUDIO_BUFFER_CHUNKS = 100; // 10 giây × 10 khung/giây
const MAX_BACKOFF_S = 30;
const KEEPALIVE_AFTER_MS = 8000; // Soniox đóng phiên sau 20 s không nhận gì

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
  sonioxModel: DEFAULT_SONIOX_MODEL,
  sonioxStrict: true, // model có hỗ trợ language_hints_strict không (lấy từ danh sách model)
  followMeetMute: true, // tắt micro trong Meet → không gửi giọng bạn đi dịch
  // Yêu cầu dịch treo (mạng chập chờn, máy chủ không trả lời) thì bỏ để hàng đợi không bị đứng
  translateIdleMs: 10000, // tối đa bao lâu không nhận thêm dữ liệu nào
  translateTotalMs: 30000, // tối đa cho cả một câu
  // Chế độ Soniox tự dịch: thời gian chờ token dịch chốt theo sau câu gốc
  sonioxSettleMs: 350,
  sonioxWaitMs: 2500,
};

let settings = structuredClone(DEFAULT_SETTINGS);
let glossaryEntries = [];
const ports = new Set();
const sessions = {}; // stream -> Session
let paused = false;
let fatalReported = false;
// Bắt đầu từ thời điểm hiện tại (không phải 0): service worker bị trình duyệt tắt rồi bật lại
// vẫn sinh id/thứ tự câu MỚI, không đè lên câu cũ đang hiện trong trang Meet.
let orderCounter = Date.now();

// Trạng thái tạm dừng lưu trong storage.session: còn nguyên khi service worker khởi động lại,
// tự xóa khi đóng trình duyệt.
const sessionStore = () => chrome.storage.session || null;
const pausedReady = (async () => {
  try { paused = !!(await sessionStore()?.get("paused"))?.paused; } catch (_) {}
})();
function savePaused() {
  try { sessionStore()?.set({ paused }); } catch (_) {}
}

// ---------------------------------------------------------------- Tiện ích
const nowS = () => Date.now() / 1000;

// Mỗi lúc chỉ dịch MỘT tab Meet (owner). Mở 2 tab Meet thì âm thanh không bị trộn vào cùng một phiên;
// tab kia hiện "Đang dịch ở tab Meet khác — bấm ▶ để dịch ở tab này".
let owner = null;

function broadcast(msg) {
  for (const p of ports) { try { p.postMessage(msg); } catch (_) {} }
}
function toOwner(msg) {
  if (owner) { try { owner.postMessage(msg); } catch (_) {} }
}
const status = (code, text) => toOwner({ type: "status", code, text });

// Vài câu ngay trước của cùng người nói → gửi kèm làm ngữ cảnh (tiếng Hàn hay lược chủ ngữ)
const CONTEXT_SENTENCES = 2;
const recent = { remote: [], mic: [] };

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
    const beforeModel = `${settings.sonioxModel}|${settings.sonioxStrict}|${providerOf(settings.model) === "soniox"}`;
    loadState().then(() => {
      broadcast({ type: "settings", settings });
      const modelChanged = `${settings.sonioxModel}|${settings.sonioxStrict}|${providerOf(settings.model) === "soniox"}` !== beforeModel;
      // Đổi model Soniox, bật/tắt tự dịch Soniox, hoặc đổi ngôn ngữ trong Cài đặt → áp dụng ngay cho phiên đang chạy
      for (const [stream, s] of Object.entries(sessions)) {
        const nextLang = settings.streams[stream].language;
        if (nextLang !== s.language) s.setLanguage(nextLang);
        else if (modelChanged) s.restart();
      }
    });
  }
});

async function getKeys() {
  const fields = [...new Set(["sonioxKey", ...Object.values(KEY_FIELDS)])];
  const d = await chrome.storage.local.get(fields);
  const keys = { soniox: (d.sonioxKey || "").trim() };
  for (const [provider, field] of Object.entries(KEY_FIELDS)) keys[provider] = (d[field] || "").trim();
  return keys;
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
    this.silenceTimer = setInterval(() => this._tick(), 100);
    this.retryTimer = null;
    this.gen = 0; // mỗi lần kết nối có một số thế hệ; kết nối của thế hệ cũ tự bỏ
    this.lastSentAt = 0;
    this.draft = "";
    this.draftSince = 0;
    this.nativeTranslate = false;
    this.transFinal = "";
    this.transPartial = "";
    this.pendingNative = null;
    this._connect();
  }

  get label() { return settings.streams[this.stream].label; }

  /** Bỏ kết nối hiện tại (đang mở HOẶC đang kết nối dở) mà không kích hoạt tự kết nối lại. */
  _detach() {
    this.gen++;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this._finishNative(true);
    this.transFinal = "";
    this.transPartial = "";
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
    if (ws.readyState === WebSocket.OPEN) { try { ws.send(""); } catch (_) {} }
    try { ws.close(); } catch (_) {}
  }

  /** Mở lại phiên (đổi ngôn ngữ / đổi model Soniox / bật-tắt tự dịch Soniox): đúng MỘT kết nối mới. */
  restart() {
    if (!this.running) return;
    this._detach();
    this.fatal = false;
    this.attempt = 0;
    this._connect();
  }

  async _connect() {
    if (!this.running) return;
    const gen = ++this.gen;
    const stale = () => !this.running || gen !== this.gen;
    const keys = await getKeys();
    if (stale()) return;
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
      if (!stale()) this._scheduleRetry(`không lấy được key tạm thời (${err.message || err})`);
      return;
    }
    if (stale()) return;

    let ws;
    try { ws = new WebSocket(SONIOX_WS, ["soniox-api-key", tempKey]); }
    catch (err) { this._scheduleRetry(String(err)); return; }
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    ws.onopen = () => {
      if (stale() || this.ws !== ws) { try { ws.close(); } catch (_) {} return; }
      this.openedAt = Date.now();
      this.draft = "";
      this.draftSince = 0;
      this.attempt = 0;
      this.nativeTranslate = providerOf(settings.model) === "soniox";
      this.transFinal = "";
      this.transPartial = "";
      ws.send(JSON.stringify(buildStartRequest({
        language: this.language,
        model: settings.sonioxModel || DEFAULT_SONIOX_MODEL,
        strict: settings.sonioxStrict !== false,
        translate: this.nativeTranslate,
      })));
      this.lastSentAt = Date.now();
      // Gửi bù âm thanh giữ tạm trong lúc mất kết nối
      const buffered = this.buffer.splice(0);
      for (const chunk of buffered) { try { ws.send(chunk); } catch (_) { break; } }
      const langText = { ko: "tiếng Hàn", vi: "tiếng Việt", auto: "tự động 2 chiều" }[this.language];
      status("recording", `${this.label}: đang nghe (${langText}${this.nativeTranslate ? " · Soniox tự dịch" : ""})`);
      toOwner({ type: "session", stream: this.stream, openedAt: this.openedAt });
    };

    ws.onmessage = (ev) => {
      if (this.ws !== ws || typeof ev.data !== "string") return;
      let parsed;
      try { parsed = parseSonioxMessage(JSON.parse(ev.data)); } catch (_) { return; }
      if (parsed.error) {
        if (!parsed.error.retryable) { this._fatalError(`Soniox: ${parsed.error.message}`); try { ws.close(); } catch (_) {} }
        else { try { ws.close(); } catch (_) {} } // onclose sẽ tự kết nối lại
        return;
      }
      const t = nowS();
      if (this.nativeTranslate) {
        this.transPartial = parsed.translatedPartial;
        if (parsed.translatedFinalTokens.length) {
          const chunk = parsed.translatedFinalTokens.map((x) => x.text).join("");
          if (this.pendingNative && !this.builder.currentText) {
            this.pendingNative.translated += chunk;
            this.pendingNative.item.translatedText = this.pendingNative.translated.trim();
            pushItem(this.pendingNative.item, this.pendingNative.targetPort);
            this._armNativeTimer();
          } else {
            this.transFinal += chunk;
          }
        }
        // Câu mới bắt đầu phát token gốc → chốt dứt khoát câu dịch Soniox đang chờ trước đó
        if (parsed.finalTokens.length && this.pendingNative) this._finishNative(true);
      }
      if (parsed.partial !== this.draft || parsed.finalTokens.length || parsed.endpoint) {
        this.draft = parsed.partial;
        this.draftSince = this.draft.trim() ? Date.now() : 0;
      }
      for (const token of parsed.finalTokens) this._emit(this.builder.addToken(token, t));
      if (parsed.endpoint) this._emit(this.builder.addToken({ text: "<end>", isFinal: true }, t));
      toOwner({ type: "partial", stream: this.stream, text: (this.builder.currentText + (parsed.partial || "")).trim() });
    };

    ws.onclose = () => {
      if (this.ws !== ws) return; // kết nối cũ đã bị thay — không đụng tới kết nối hiện tại
      this.ws = null;
      this._finishNative(true);
      if (!this.running || this.fatal) return;
      const minutes = this.openedAt ? ((Date.now() - this.openedAt) / 60000).toFixed(1) : "0";
      this._scheduleRetry(`mất kết nối sau ${minutes} phút`);
    };
    ws.onerror = () => {};
  }

  _scheduleRetry(reason) {
    if (!this.running || this.fatal) return;
    clearTimeout(this.retryTimer);
    const delay = Math.min(MAX_BACKOFF_S, 1 * 2 ** this.attempt);
    this.attempt++;
    status("reconnecting", `${this.label}: ${reason} — thử lại sau ${delay.toFixed(0)} giây`);
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this._connect(); }, delay * 1000);
  }

  _fatalError(message) {
    this.fatal = true;
    this.buffer.length = 0;
    status("error", `${this.label}: ${message} (đã dừng thử lại)`);
  }

  _tick() {
    // Chỉ xin chốt một lần khi bản nháp đứng yên. Không tự dịch chữ Soniox còn có thể sửa.
    if (this.draftSince && Date.now() - this.draftSince >= 5000 && this.ws?.readyState === WebSocket.OPEN) {
      this.draftSince = 0;
      try { this.ws.send(JSON.stringify({ type: "finalize" })); } catch (_) {}
    }
    this._emit(this.builder.checkSilence(nowS()));
    // Không có âm thanh (micro tắt, chưa ai vào họp) → gửi keepalive để Soniox không đóng phiên
    if (this.ws && this.ws.readyState === WebSocket.OPEN && Date.now() - this.lastSentAt > KEEPALIVE_AFTER_MS) {
      try { this.ws.send(KEEPALIVE_MESSAGE); this.lastSentAt = Date.now(); } catch (_) {}
    }
  }

  _armNativeTimer() {
    const p = this.pendingNative;
    if (!p) return;
    clearTimeout(p.timer);
    const ms = p.translated.trim()
      ? (settings.sonioxSettleMs || 350)
      : (settings.sonioxWaitMs || 2500);
    p.timer = setTimeout(() => this._finishNative(true), ms);
  }

  _finishNative(usePartialFallback = false) {
    const p = this.pendingNative;
    if (!p) return;
    this.pendingNative = null;
    clearTimeout(p.timer);
    const { item, sentence, targetPort } = p;
    let text = p.translated.trim();
    if (!text && usePartialFallback && this.transPartial.trim()) {
      text = this.transPartial.trim();
      this.transPartial = "";
    }
    item.final = true;
    delete item.progress;
    if (text) {
      item.translatedText = text;
      const [src, tgt] = translationDirection(sentence.language);
      const numbers = checkNumbers(sentence.text, src, text, tgt);
      if (!numbers.ok) { item.flags.push("number_mismatch"); item.sourceSpans = numbers.sourceSpans; }
      item.latencyMs = Math.max(0, Date.now() - p.startedAt);
      const prev = (recent[sentence.stream] ||= []);
      prev.push(item);
      if (prev.length > 5) prev.shift();
    } else {
      item.translatedText = "";
      item.flags.push("translation_error");
      item.error = "Soniox không trả về bản dịch cho câu này";
    }
    item.totalMs = Math.max(0, Date.now() - item.speechEndMs);
    pushItem(item, targetPort);
  }

  _emitNative(sentence) {
    this._finishNative(true);
    const order = ++orderCounter;
    const targetPort = owner;
    const item = makeItem(sentence, order, { model: SONIOX_TRANSLATE_MODEL });
    try { item.targetLang = translationDirection(sentence.language)[1]; } catch (_) {}
    const translated = this.transFinal.trim();
    this.transFinal = "";
    item.translatedText = translated;
    if (!translated) item.progress = "Đang dịch…";
    pushItem(item, targetPort);
    this.pendingNative = {
      item,
      sentence,
      targetPort,
      translated,
      startedAt: Date.now(),
      timer: null,
    };
    this._armNativeTimer();
  }

  _emit(sentence) {
    if (!sentence) return;
    if (sentence.language !== "ko" && sentence.language !== "vi") {
      if (this.nativeTranslate) this.transFinal = "";
      const targetPort = owner;
      pushItem(makeItem(sentence, ++orderCounter, { flags: ["unknown_lang"], final: true, error: "Không phải tiếng Hàn/Việt" }), targetPort);
      return;
    }
    if (this.nativeTranslate && providerOf(settings.model) === "soniox") this._emitNative(sentence);
    else enqueueTranslation(sentence);
    toOwner({ type: "partial", stream: this.stream, text: (this.builder.currentText + this.draft).trim() });
  }

  sendAudio(b64) {
    if (this.fatal || !this.running) return;
    const bytes = base64ToBytes(b64);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try { this.ws.send(bytes); this.lastSentAt = Date.now(); return; } catch (_) {}
    }
    this.buffer.push(bytes);
    if (this.buffer.length > AUDIO_BUFFER_CHUNKS) this.buffer.shift();
  }

  setLanguage(language) {
    this.language = language;
    const leftover = this.builder.flush(nowS());
    this._emit(leftover);
    this.builder = new SegmentBuilder({ language, stream: this.stream, speaker: this.label });
    this.restart();
  }

  stop() {
    this._emit(this.builder.flush(nowS()));
    this._detach(); // gửi khung rỗng (= hết âm thanh) rồi đóng; không tự kết nối lại
    this.running = false;
    clearInterval(this.silenceTimer);
    toOwner({ type: "partial", stream: this.stream, text: "" });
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

function pushItem(item, targetPort = owner) {
  // Gửi BẢN SAO: phụ đề "câu gốc hiện ngay" không bị ghi đè khi item được cập nhật sau đó
  if (targetPort && ports.has(targetPort)) {
    try { targetPort.postMessage({ type: "item", item: { ...item, flags: [...item.flags], sourceSpans: [...(item.sourceSpans || [])] } }); } catch (_) {}
  }
}

function enqueueTranslation(sentence) {
  const order = ++orderCounter;
  const targetPort = owner;
  const item = makeItem(sentence, order);
  try { item.targetLang = translationDirection(sentence.language)[1]; } catch (_) {}
  pushItem(item, targetPort); // câu gốc hiện NGAY, bản dịch "đang dịch..."
  // Ngữ cảnh: các câu ngay trước của cùng người nói, cùng ngôn ngữ gốc (bản dịch nếu đã xong)
  const prev = (recent[sentence.stream] ||= []);
  const context = prev
    .filter((p) => p.sourceLang === item.sourceLang)
    .slice(-CONTEXT_SENTENCES)
    .map((p) => ({ src: p.sourceText, tgt: p.final && !p.error ? p.translatedText : "" }));
  prev.push(item);
  if (prev.length > 5) prev.shift();
  schedule({ sentence, item, context, targetPort, model: settings.model });
}

// Mỗi lần thử chiếm một chỗ. Lúc chờ thử lại, nhường chỗ cho câu mới.
const jobs = new Map();
function finishJob(job, error = "") {
  const { item, targetPort } = job;
  clearTimeout(job.timer);
  jobs.delete(item.id);
  item.final = true;
  delete item.progress;
  if (error) {
    item.translatedText = "";
    item.flags.push("translation_error");
    item.error = error;
  }
  item.totalMs = Math.max(0, Date.now() - item.speechEndMs);
  pushItem(item, targetPort);
}

function schedule(job) {
  if (!ports.has(job.targetPort) || paused) {
    finishJob(job, "Đã dừng dịch");
    return;
  }
  jobs.set(job.item.id, job);
  queue.push(job);
  job.timer = setTimeout(() => {
    const pos = queue.indexOf(job);
    if (pos < 0) return;
    queue.splice(pos, 1);
    finishJob(job, "Chờ dịch quá lâu. Hãy thử lại khi mạng ổn định.");
  }, 30000);
  pump();
  if (queue.includes(job)) {
    job.item.progress = "Đang chờ đến lượt dịch…";
    pushItem(job.item, job.targetPort);
  }
}

function pump() {
  while (!paused && activeWorkers < (settings.maxConcurrent || 3) && queue.length) {
    const job = queue.shift();
    clearTimeout(job.timer);
    activeWorkers++;
    job.item.progress = job.retried ? "Đang thử lại…" : "Đang dịch…";
    pushItem(job.item, job.targetPort);
    translateJob(job).finally(() => { activeWorkers--; pump(); });
  }
}

function stopPending(port) {
  for (const job of jobs.values()) {
    if (port && job.targetPort !== port) continue;
    if (job.controller) {
      job.controller.abort();
      continue;
    }
    const pos = queue.indexOf(job);
    if (pos >= 0) queue.splice(pos, 1);
    finishJob(job, "Đã dừng dịch");
  }
}

function retryItem(port, original) {
  if (!original || jobs.has(original.id) || !["ko", "vi"].includes(original.sourceLang) ||
      !["mic", "remote"].includes(original.stream) || typeof original.sourceText !== "string" ||
      !Number.isSafeInteger(original.order) || original.id !== `${original.stream}-${original.order}`) return;
  const sentence = {
    stream: original.stream, language: original.sourceLang, text: original.sourceText,
    speaker: original.speaker, speechEndS: nowS(), isFallback: original.flags?.includes("incomplete"),
  };
  const item = makeItem(sentence, original.order, { speaker: original.speaker, targetLang: translationDirection(sentence.language)[1] });
  if (port !== owner || paused) {
    finishJob({ item, targetPort: port }, "Bấm ▶ ở tab này rồi dịch lại");
    return;
  }
  if (providerOf(settings.model) === "soniox") {
    finishJob({ item, targetPort: port }, "Soniox chỉ dịch trực tiếp khi nghe — chọn Gemini/Claude/GPT trong Cài đặt để dịch lại");
    return;
  }
  // Chỉ gửi lại câu được chọn, tránh trộn ngữ cảnh hiện tại vào câu cũ.
  schedule({ sentence, item, context: [], targetPort: port, model: settings.model });
}

async function translateStream(sentence, item, context, targetPort, model, ctrl) {
  const provider = providerOf(model);
  const started = Date.now();
  // Giới hạn thời gian: không có giới hạn này, vài yêu cầu bị treo là cả hàng đợi dịch đứng vĩnh viễn
  // (câu gốc vẫn hiện, bản dịch mãi "đang dịch…").

  let timedOut = null;
  const timeout = new Promise((_, reject) => {
    ctrl.signal.addEventListener("abort", () => reject(timedOut || ctrl.signal.reason), { once: true });
  });
  timeout.catch(() => {});
  const giveUp = (why) => {
    if (ctrl.signal.aborted) return;
    timedOut = Object.assign(new Error(`Máy chủ dịch không phản hồi (${why})`), { fatal: false, timeout: true });
    ctrl.abort();
  };
  const idleMs = settings.translateIdleMs || 10000;
  let idleTimer = setTimeout(() => giveUp(`${Math.round(idleMs / 1000)} s không có dữ liệu`), idleMs);
  const kick = () => { clearTimeout(idleTimer); idleTimer = setTimeout(() => giveUp(`${Math.round(idleMs / 1000)} s không có dữ liệu`), idleMs); };
  const totalMs = settings.translateTotalMs || 30000;
  const totalTimer = setTimeout(() => giveUp(`quá ${Math.round(totalMs / 1000)} s`), totalMs);
  let reader;
  try {
    const keys = await Promise.race([getKeys(), timeout]);
    const apiKey = keys[provider];
    if (!apiKey) throw Object.assign(new Error(`Chưa nhập API key ${PROVIDER_NAMES[provider]} (mở ⚙ Cài đặt)`), { fatal: true });
    const [src, tgt] = translationDirection(sentence.language);
    const glossary = findInText(glossaryEntries, sentence.text, src);
    const req = buildRequest(provider, {
      model, apiKey,
      system: buildSystemPrompt(src, tgt, { register: settings.register, glossary, isIncomplete: sentence.isFallback, hasContext: context.length > 0 }),
      userText: buildUserMessage(sentence.text, context),
    });
    ctrl.signal.throwIfAborted();
    const res = await Promise.race([fetch(req.url, { method: "POST", headers: req.headers, body: JSON.stringify(req.body), signal: ctrl.signal }), timeout]);
    kick();
    if (!res.ok) {
      const text = await Promise.race([res.text(), timeout]);
      const cls = classifyHttpError(provider, res.status, text);
      throw Object.assign(new Error(cls.message), { fatal: cls.fatal });
    }
    if (!res.body) throw new Error("Máy chủ không trả về dữ liệu");
    reader = res.body.getReader();
    const decoder = new TextDecoder();
    let pending = "", out = "", lastEmit = 0;
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), timeout]);
      pending += decoder.decode(value, { stream: !done });
      const lines = pending.split("\n");
      pending = done ? "" : lines.pop();
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        let ev;
        try { ev = JSON.parse(data); } catch { throw new Error("Dữ liệu bản dịch bị lỗi"); }
        const r = readStreamEvent(provider, ev);
        if (!r) continue;
        if (r.error) throw Object.assign(new Error(r.error), { noRetry: r.noRetry });
        if (r.delta) {
          kick(); // ping hoặc metadata không kéo dài thời gian chờ
          out += r.delta;
        }
        if (r.complete) {
          if (!out.trim()) throw new Error("Máy chủ trả về bản dịch trống");
          item.latencyMs = Date.now() - started;
          item.model = model;
          return out.trim();
        }
        if (r.delta && Date.now() - lastEmit > 90) {
          lastEmit = Date.now();
          item.translatedText = out.trim();
          pushItem(item, targetPort);
        }
      }
      if (done) throw new Error("Bản dịch bị ngắt giữa chừng");
    }
  } catch (err) {
    if (ctrl.signal.aborted && timedOut) throw timedOut;
    throw err;
  } finally {
    clearTimeout(idleTimer);
    clearTimeout(totalTimer);
    reader?.cancel?.().catch(() => {});
  }
}

async function translateJob(job) {
  const { sentence, item, context, targetPort, model } = job;
  const ctrl = job.controller = new AbortController();
  try {
    const translated = await translateStream(sentence, item, context, targetPort, model, ctrl);
    ctrl.signal.throwIfAborted();
    item.translatedText = translated;
    const [src, tgt] = translationDirection(sentence.language);
    const numbers = checkNumbers(sentence.text, src, translated, tgt);
    if (!numbers.ok) { item.flags.push("number_mismatch"); item.sourceSpans = numbers.sourceSpans; }
    finishJob(job);
  } catch (err) {
    if (ctrl.signal.aborted && !err?.timeout) {
      finishJob(job, "Đã dừng dịch");
      return;
    }
    const message = String(err?.message || err).slice(0, 160);
    if (!job.retried && !err?.fatal && !err?.noRetry && !paused && ports.has(targetPort)) {
      job.retried = true;
      job.controller = null;
      item.translatedText = "";
      item.progress = "Đang thử lại…";
      pushItem(item, targetPort);
      job.timer = setTimeout(() => schedule(job), 1000);
      return;
    }
    finishJob(job, message);
    if (targetPort === owner && model === settings.model && !paused) {
      if (err?.fatal) onFatalTranslate(message);
      else status("error", `Lỗi dịch: ${message}`);
    }
  }
}

function onFatalTranslate(message) {
  if (fatalReported) return;
  fatalReported = true;
  setPaused(true, true);
  status("error", `${message}. Đã tạm dừng — sửa trong ⚙ Cài đặt rồi bấm ▶.`);
}

// ---------------------------------------------------------------- Bật / tắt
function startStreams() {
  if (!owner) return; // chưa có tab Meet nào nhận phụ đề
  for (const stream of ["remote", "mic"]) {
    if (settings.streams[stream].enabled && !sessions[stream]) sessions[stream] = new Session(stream);
  }
}
function stopStreams() {
  for (const stream of Object.keys(sessions)) { sessions[stream].stop(); delete sessions[stream]; }
}
function setPaused(value, silent = false) {
  paused = value;
  savePaused();
  if (paused) { stopStreams(); stopPending(); }
  else { fatalReported = false; startStreams(); }
  broadcast({ type: "paused", paused });
  if (paused && !silent) status("paused", "Đã tạm dừng. Bấm ▶ để tiếp tục.");
}

/** Chuyển việc dịch sang tab Meet `port`; tab đang dịch trước đó được báo là không còn dịch. */
function takeOwnership(port) {
  if (owner === port) return;
  const previous = owner;
  stopStreams(); // câu dở của tab cũ được chốt và gửi về tab cũ
  owner = port;
  for (const k of Object.keys(recent)) recent[k] = [];
  if (previous && ports.has(previous)) { try { previous.postMessage({ type: "inactive" }); } catch (_) {} }
  try { port.postMessage({ type: "active" }); } catch (_) {}
}
const ownerAlive = () => !!owner && ports.has(owner);

// ---------------------------------------------------------------- Cổng tới trang Meet
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "kv-meet") return;
  ports.add(port);
  const ready = (async () => {
    await pausedReady;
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
      if (msg.type !== "pcm") await ready; // chờ đọc xong trạng thái tạm dừng đã lưu
      switch (msg.type) {
        case "pcm":
          if (port === owner && !paused && sessions[msg.stream]) sessions[msg.stream].sendAudio(msg.b64);
          break;
        case "start":
          // claim "auto": trang Meet vừa sẵn sàng âm thanh (tab mới nhất được dịch, trừ khi đang tạm dừng)
          // claim "user": người dùng bấm ▶ ở tab không được dịch → chuyển sang tab này (và bỏ tạm dừng)
          // không claim: kết nối lại sau khi service worker khởi động lại → không giành tab khác
          if (msg.claim === "user") {
            takeOwnership(port);
            if (paused) setPaused(false); else startStreams();
          } else if (!ownerAlive() || (msg.claim === "auto" && !paused)) {
            takeOwnership(port);
            if (!paused) startStreams();
          } else if (owner !== port) {
            port.postMessage({ type: "inactive" });
          } else if (!paused) {
            startStreams();
          }
          break;
        case "retry_translation":
          retryItem(port, msg.item);
          break;
        case "pause_toggle":
          if (!ownerAlive()) takeOwnership(port);
          if (port !== owner) { port.postMessage({ type: "inactive" }); break; }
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
    stopPending(port);
    // Tab đang dịch bị đóng → dừng phiên để không tốn phí (tab khác bấm ▶ để dịch tiếp)
    if (port === owner) { stopStreams(); owner = null; }
  });
});
