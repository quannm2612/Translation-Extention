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
import { parseGlossaryCsv, findInText, sttTerms } from "./core/glossary.js";
import { translationDirection, buildSystemPrompt, buildUserMessage } from "./core/prompt.js";
import { parseSonioxMessage, buildStartRequest, DEFAULT_SONIOX_MODEL, KEEPALIVE_MESSAGE } from "./core/soniox.js";
import { providerOf, buildRequest, readStreamEvent, classifyHttpError, isThinkingParamError, PROVIDER_NAMES, KEY_FIELDS } from "./core/providers.js";
import { buildBenchEntry } from "./core/bench_log.js";
import { placeTerms } from "./core/places.js";
import { knownNameTerms } from "./core/names.js";
import { pcmLevel, SilentGuard, RepeatGuard } from "./core/stt_guard.js";
import { CrosstalkFilter } from "./core/crosstalk.js";
import { suspiciousTranslation } from "./core/translation_check.js";

const SONIOX_WS = "wss://stt-rt.soniox.com/transcribe-websocket";
const SONIOX_TEMP_KEY = "https://api.soniox.com/v1/auth/temporary-api-key";
const AUDIO_BUFFER_CHUNKS = 100; // 10 giây × 10 khung/giây
const PCM_BYTES_PER_MS = 32; // 16 kHz, 16 bit, một kênh
const MAX_BACKOFF_S = 30;
const STABLE_SESSION_MS = 10000; // phiên Soniox mở được chừng này thì coi là chạy tốt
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
  allowForeignTerms: false, // bật khi họp kỹ thuật có chêm tiếng Anh → tắt strict để không phiên âm ép sang Hangul
  // Phân tách nhiều người nói trên luồng người tham gia. Mặc định TẮT: diarization thời gian thực của Soniox
  // kém chính xác khi bật phát hiện điểm dừng; họp 1-1 không cần.
  diarizeRemote: false,
  meetingContext: "", // bối cảnh chuyên ngành & quan hệ xưng hô (gửi cho cả Soniox lẫn LLM)
  enableBenchLog: true, // ghi log JSONL chi tiết (trong trang Meet) để đối chiếu độ chính xác & benchmark độ trễ
  // Lưu dự phòng 500 câu gần nhất xuống bộ nhớ trình duyệt: nội dung họp nằm lại trên máy → mặc định TẮT
  benchPersist: false,
  followMeetMute: true, // tắt micro trong Meet → không gửi giọng bạn đi dịch
  // Micro cho phụ đề: "own" = micro riêng ít xử lý (Meet khử vọng + lọc ồn mạnh khi đang họp làm nhận dạng
  // kém hẳn), "meet" = bản sao micro của Meet như các bản trước
  micCapture: "own",
  micEchoCancel: true, // khử tiếng vọng cho micro riêng: cần khi nghe bằng loa; đeo tai nghe thì tắt
  // Xưng hô tiếng Việt: anh/chị/em... vừa có thể là "tôi" vừa có thể là "bạn" → khai báo để dịch đúng người
  pronounSelf: "", // tôi xưng là (ví dụ: anh)
  pronounPartner: "", // tôi gọi đối tác là (ví dụ: em)
  knownNames: "", // tên người, nơi hay nhắc tới: "Tuấn (뚜언), Minji (민지)" → Soniox + prompt dịch
  // Model dự phòng: "" = không dùng. Model chính lỗi hoặc quá translateFirstTokenMs chưa ra chữ → câu đó gửi model này
  fallbackModel: "",
  translateFirstTokenMs: 4000,
  dropCrosstalk: true, // bỏ câu ở micro khi đó là tiếng đối tác lọt từ loa (câu vẫn hiện, bấm ↻ để dịch)
  // Yêu cầu dịch treo (mạng chập chờn, máy chủ không trả lời) thì bỏ để hàng đợi không bị đứng
  translateIdleMs: 10000, // tối đa bao lâu không nhận thêm dữ liệu nào
  translateTotalMs: 30000, // tối đa cho cả một câu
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

// Ngữ cảnh hội thoại 2 chiều (cả Đối tác lẫn Tôi) chụp ngay trước lúc gọi LLM để không bị rỗng khi nói liên tục
// Đo ở app KoVi Talk (27/12/2026): 4 → 12 câu trong 3 phút thì câu có đầu mối ở xa dịch đúng 26/48 → 42/48,
// câu khác không kém đi. Chỉ gửi câu GỐC: một câu dịch sai không kéo sai các câu sau.
const CONTEXT_SENTENCES = 12;
const CONTEXT_WINDOW_MS = 3 * 60 * 1000;
const CONTEXT_LINE_CHARS = 200; // câu dài: giữ phần cuối
const DIALOGUE_HISTORY_MAX = 40;
const recentDialogue = [];
const crosstalk = new CrosstalkFilter();
let currentSessionId = `sess-${Date.now().toString(36)}`;

// Bộ đệm log benchmark lưu phòng hờ vào storage.local (tối đa 500 câu gần nhất) phòng khi đóng tab Meet quên tải.
// Chỉ khi bật benchPersist. Ghi thưa (15 s/lần, và khi tạm dừng / đóng tab) vì mỗi lần ghi là cả khối ~0,7 MB.
const BENCH_RECENT_MAX = 500;
const BENCH_SAVE_EVERY_MS = 15000;
let recentBenchRing = [];
let benchSaveTimer = null;
let benchDirty = false;
(async () => {
  try {
    const d = await chrome.storage.local.get(["benchLogRecent"]);
    // Gộp (không ghi đè) những câu đã ghi trong lúc đang đọc
    if (Array.isArray(d?.benchLogRecent)) recentBenchRing = [...d.benchLogRecent, ...recentBenchRing].slice(-BENCH_RECENT_MAX);
  } catch (_) {}
})();

function flushBenchSave() {
  clearTimeout(benchSaveTimer);
  benchSaveTimer = null;
  if (!benchDirty) return;
  benchDirty = false;
  try { chrome.storage.local.set({ benchLogRecent: recentBenchRing }); } catch (_) {}
}

function persistBenchEntry(entry, targetPort) {
  if (settings.enableBenchLog === false) return;
  if (targetPort && ports.has(targetPort)) {
    try { targetPort.postMessage({ type: "bench", entry }); } catch (_) {}
  }
  if (settings.benchPersist !== true) return;
  recentBenchRing.push(entry);
  if (recentBenchRing.length > BENCH_RECENT_MAX) recentBenchRing.splice(0, recentBenchRing.length - BENCH_RECENT_MAX);
  benchDirty = true;
  if (!benchSaveTimer) {
    benchSaveTimer = setTimeout(flushBenchSave, BENCH_SAVE_EVERY_MS);
    benchSaveTimer.unref?.();
  }
}

function updateActionBadge() {
  try {
    if (!chrome.action?.setBadgeText) return;
    if (!owner || !ports.has(owner)) {
      chrome.action.setBadgeText({ text: "" });
      return;
    }
    if (fatalReported) {
      chrome.action.setBadgeBackgroundColor?.({ color: "#EF4444" });
      chrome.action.setBadgeText({ text: "!" });
    } else if (paused) {
      chrome.action.setBadgeBackgroundColor?.({ color: "#6B7280" });
      chrome.action.setBadgeText({ text: "||" });
    } else {
      chrome.action.setBadgeBackgroundColor?.({ color: "#10B981" });
      chrome.action.setBadgeText({ text: "ON" });
    }
  } catch (_) {}
}

const sttFingerprint = (s) =>
  `${s.sonioxModel}|${s.sonioxStrict}|${!!s.allowForeignTerms}|${s.diarizeRemote !== false}|${(s.meetingContext || "").trim()}|${(s.glossaryCsv || "").trim()}|${(s.knownNames || "").trim()}`;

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
  if (area === "local" && changes.benchLogRecent && !changes.benchLogRecent.newValue) {
    recentBenchRing = [];
    benchDirty = false;
  }
  // Đổi key hoặc cài đặt → thử lại các model từng báo lỗi cấu hình
  if (area === "local" && (changes.settings || Object.values(KEY_FIELDS).some((k) => changes[k]))) disabledModels.clear();
  if (area === "local" && changes.settings) {
    const beforeStt = sttFingerprint(settings);
    loadState().then(() => {
      broadcast({ type: "settings", settings });
      const sttChanged = sttFingerprint(settings) !== beforeStt;
      // Đổi cấu hình Soniox (model, strict, từ khóa, bối cảnh, diarization) hoặc ngôn ngữ → áp dụng ngay
      for (const [stream, s] of Object.entries(sessions)) {
        const nextLang = settings.streams[stream].language;
        if (nextLang !== s.language) s.setLanguage(nextLang);
        else if (sttChanged) s.restart();
      }
    });
  }
});

async function getKeys() {
  const d = await chrome.storage.local.get(["sonioxKey", ...Object.values(KEY_FIELDS)]);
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
    this.builder = this._newBuilder();
    this.silenceTimer = setInterval(() => this._tick(), 100);
    this.retryTimer = null;
    this.gen = 0; // mỗi lần kết nối có một số thế hệ; kết nối của thế hệ cũ tự bỏ
    this.lastSentAt = 0;
    this.draft = "";
    this.draftSince = 0;
    this.seenSpeakers = new Set();
    this.confirmed = false; // Soniox đã trả lời bình thường trong kết nối này chưa
    this.silence = new SilentGuard();
    this.repeat = new RepeatGuard();
    this.rotated = false; // phiên tới được mở vì phiên trước bị kẹt
    this.sentMs = 0; // âm thanh đã gửi trong kết nối này, và Soniox đã nghe tới đâu
    this.procMs = null;
    this.procAt = 0;
    this.unconfirmed = []; // âm thanh đã gửi mà chưa được xác nhận → kết nối hỏng thì gửi lại
    this._connect();
  }

  get label() { return settings.streams[this.stream].label; }

  _newBuilder() { return new SegmentBuilder({ language: this.language, stream: this.stream, speaker: this.label }); }

  /** Bỏ kết nối hiện tại (đang mở HOẶC đang kết nối dở) mà không kích hoạt tự kết nối lại. */
  _detach() {
    this.gen++;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
    if (ws.readyState === WebSocket.OPEN) { try { ws.send(""); } catch (_) {} }
    try { ws.close(); } catch (_) {}
  }

  /** Mở lại phiên (đổi ngôn ngữ / đổi cấu hình Soniox): chốt nốt câu dở rồi mở đúng MỘT kết nối mới. */
  restart() {
    if (!this.running) return;
    this._emit(this.builder.flush(nowS()));
    this._detach();
    this.fatal = false;
    this.attempt = 0;
    this._connect();
  }

  /** Phiên đang mở nhưng bị kẹt → mở phiên mới. Âm thanh trong lúc nối được giữ lại rồi gửi bù. */
  _rotate(reason) {
    status("reconnecting", `${this.label}: ${reason} — đang mở phiên mới`);
    this.rotated = true;
    this.restart();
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
    let wsOpenedAt = 0; // riêng của kết nối này (this.openedAt có thể là của kết nối trước)

    ws.onopen = () => {
      if (stale() || this.ws !== ws) { try { ws.close(); } catch (_) {} return; }
      this.openedAt = wsOpenedAt = Date.now();
      this.draft = "";
      this.draftSince = 0;
      // KHÔNG đặt lại this.attempt ở đây: Soniox bận (429/503) vẫn nhận kết nối rồi đóng ngay, đặt lại lúc này thì
      // nối lại mỗi giây một lần mãi mãi. Chỉ đặt lại khi phiên đã chạy được (onmessage / onclose).
      this.confirmed = false;
      if (!this.rotated) this.silence.words();
      this.rotated = false;
      this.repeat.reset();
      this.procMs = null;
      // Mỗi phiên Soniox mới đánh số người nói lại từ đầu → không giữ nhãn của phiên trước
      this.seenSpeakers = new Set();
      const hintLangs = this.language === "auto" ? ["ko", "vi"] : [this.language];
      ws.send(JSON.stringify(buildStartRequest({
        language: this.language,
        model: settings.sonioxModel || DEFAULT_SONIOX_MODEL,
        strict: settings.sonioxStrict !== false && !settings.allowForeignTerms,
        // Tên riêng và từ khóa của người dùng trước (ưu tiên khi cắt ở 150 từ), sau đó là địa danh Hàn–Việt có sẵn
        glossaryTerms: [...knownNameTerms(settings.knownNames, hintLangs), ...sttTerms(glossaryEntries, hintLangs), ...placeTerms(hintLangs)],
        meetingContext: settings.meetingContext || "",
        diarize: this.stream === "remote" && settings.diarizeRemote !== false,
      })));
      this.lastSentAt = Date.now();
      // Gửi bù âm thanh giữ tạm trong lúc mất kết nối
      const buffered = this.buffer.splice(0);
      this.unconfirmed = [...buffered];
      this.sentMs = buffered.reduce((a, b) => a + b.length / PCM_BYTES_PER_MS, 0);
      for (const chunk of buffered) { try { ws.send(chunk); } catch (_) { break; } }
      status("recording", `${this.label}: đang nghe (${{ ko: "tiếng Hàn", vi: "tiếng Việt", auto: "tự động 2 chiều" }[this.language]})`);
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
      if (!this.confirmed) {
        this.confirmed = true;
        this.unconfirmed = [];
      }
      if (parsed.finalTokens.length || parsed.partial) this.attempt = 0; // ra chữ = phiên chạy tốt
      if (parsed.procMs != null) { this.procMs = parsed.procMs; this.procAt = Date.now(); }
      if (parsed.partial.trim() || parsed.finalTokens.some((x) => x.text.trim())) this.silence.words();
      for (const token of parsed.finalTokens) this.repeat.addToken(token);
      if (parsed.endpoint && this.repeat.endpoint()) {
        // Soniox lặp mãi một câu và bỏ mất lời nói thật: bỏ chữ của phiên này, mở phiên mới
        this.builder = this._newBuilder();
        this._rotate("Soniox bị kẹt, lặp một câu");
        return;
      }
      const t = nowS();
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
      if (!this.running || this.fatal) return;
      if (wsOpenedAt && !this.confirmed) {
        // Đóng khi chưa trả lời gì: âm thanh vừa gửi chưa được nghe → giữ lại cho lần nối sau
        this.buffer = [...this.unconfirmed, ...this.buffer].slice(-AUDIO_BUFFER_CHUNKS);
        this.unconfirmed = [];
      }
      const openMs = wsOpenedAt ? Date.now() - wsOpenedAt : 0;
      if (openMs >= STABLE_SESSION_MS) this.attempt = 0; // chạy lâu rồi mới rớt (kể cả lúc không ai nói)
      this._scheduleRetry(openMs < STABLE_SESSION_MS && !this.confirmed ? "Soniox chưa nhận phiên" : `mất kết nối sau ${(openMs / 60000).toFixed(1)} phút`);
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

  _emit(sentence) {
    if (!sentence) return;
    if (sentence.speakerTag) this.seenSpeakers.add(sentence.speakerTag);
    const speakerLabel = this.stream === "remote" && sentence.speakerTag && this.seenSpeakers.size > 1
      ? `${this.label} #${sentence.speakerTag}`
      : this.label;
    sentence.speaker = speakerLabel;
    if (sentence.language !== "ko" && sentence.language !== "vi") {
      const targetPort = owner;
      const enqueueAtMs = Date.now();
      const item = makeItem(sentence, ++orderCounter, { speaker: speakerLabel, flags: ["unknown_lang"], final: true, error: "Không phải tiếng Hàn/Việt" });
      pushItem(item, targetPort);
      persistBenchEntry(buildBenchEntry({
        sessionId: currentSessionId, item, sentence, settings,
        timings: { enqueueAtMs, doneAtMs: Date.now() },
      }), targetPort);
      return;
    }
    enqueueTranslation(sentence, this._isLeak(sentence));
    toOwner({ type: "partial", stream: this.stream, text: (this.builder.currentText + this.draft).trim() });
  }

  /** Câu này là tiếng đối tác từ loa lọt vào micro? Câu của đối tác tới sau thì rút lại câu lọt đã gửi dịch. */
  _isLeak(sentence) {
    if (settings.dropCrosstalk === false) return false;
    sentence.heardId = ++heardCounter;
    const r = crosstalk.add({
      id: sentence.heardId, stream: this.stream, text: sentence.text,
      startMs: sentence.startS * 1000, endMs: sentence.speechEndS * 1000, heardLanguage: sentence.heardLanguage,
    }, { mic: settings.streams.mic.language, remote: settings.streams.remote.language });
    if (r.withdraw != null) withdrawLeak(r.withdraw);
    return !!r.drop;
  }

  /** Có tiếng nói mà Soniox không ra chữ → mở phiên mới. Mạng chậm thì chữ chỉ tới muộn, không phải kẹt. */
  _watchSilence(ms, level) {
    if (!this.silence.add(ms, level)) return;
    if (this.procMs == null || Date.now() - this.procAt > 3000 || this.sentMs - this.procMs > 2000) return;
    this.silence.restarted();
    this._rotate("có tiếng nói mà Soniox không ra chữ");
  }

  sendAudio(b64) {
    if (this.fatal || !this.running) return;
    const bytes = base64ToBytes(b64);
    const level = pcmLevel(bytes);
    crosstalk.noteLevel(this.stream, Date.now(), level);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(bytes);
        this.lastSentAt = Date.now();
        if (!this.confirmed) {
          this.unconfirmed.push(bytes);
          if (this.unconfirmed.length > AUDIO_BUFFER_CHUNKS) this.unconfirmed.shift();
        }
        const ms = bytes.length / PCM_BYTES_PER_MS;
        this.sentMs += ms;
        this._watchSilence(ms, level);
        return;
      } catch (_) {}
    }
    this.buffer.push(bytes);
    if (this.buffer.length > AUDIO_BUFFER_CHUNKS) this.buffer.shift();
  }

  setLanguage(language) {
    this.language = language;
    const leftover = this.builder.flush(nowS());
    this._emit(leftover);
    this.builder = this._newBuilder();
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
let heardCounter = 0;
const LEAK_NOTE = "Nghe lại tiếng đối tác từ loa, không dịch — bấm ↻ nếu là bạn nói";

function makeItem(sentence, order, extra = {}) {
  return {
    id: `${sentence.stream}-${order}`,
    order,
    stream: sentence.stream,
    speaker: sentence.speaker || settings.streams[sentence.stream]?.label || "",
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

function buildLiveContext(forItem, refMs = forItem.speechEndMs) {
  return recentDialogue
    .filter((p) =>
      p.id !== forItem.id &&
      p.order < forItem.order &&
      !p.flags?.includes("unknown_lang") &&
      !p.flags?.includes("crosstalk") &&
      (!p.speechEndMs || !refMs || Math.abs(refMs - p.speechEndMs) < CONTEXT_WINDOW_MS),
    )
    .slice(-CONTEXT_SENTENCES)
    .map((p) => ({
      speaker: p.speaker,
      src: p.sourceText.length > CONTEXT_LINE_CHARS ? `…${p.sourceText.slice(-CONTEXT_LINE_CHARS)}` : p.sourceText,
    }));
}

function enqueueTranslation(sentence, isLeak = false) {
  const order = ++orderCounter;
  const targetPort = owner;
  const enqueueAtMs = Date.now();
  const item = makeItem(sentence, order);
  try { item.targetLang = translationDirection(sentence.language)[1]; } catch (_) {}
  item.heardId = sentence.heardId;
  if (isLeak) {
    finishJob({ item, sentence, targetPort, timings: { enqueueAtMs } }, "", LEAK_NOTE);
    return;
  }
  pushItem(item, targetPort); // câu gốc hiện NGAY, bản dịch "đang dịch..."
  recentDialogue.push(item);
  if (recentDialogue.length > DIALOGUE_HISTORY_MAX) recentDialogue.shift();
  schedule({ sentence, item, targetPort, model: settings.model, timings: { enqueueAtMs } });
}

// Mỗi lần thử chiếm một chỗ. Lúc chờ thử lại, nhường chỗ cho câu mới.
const jobs = new Map();
function finishJob(job, error = "", skipped = "") {
  const { item, sentence, targetPort } = job;
  clearTimeout(job.timer);
  jobs.delete(item.id);
  item.final = true;
  delete item.progress;
  if (error) {
    item.translatedText = "";
    if (!item.flags.includes("translation_error")) item.flags.push("translation_error");
    item.error = error;
  } else if (skipped) {
    item.translatedText = "";
    item.flags.push("crosstalk");
    item.skipped = skipped;
  }
  const doneAtMs = Date.now();
  item.totalMs = Math.max(0, doneAtMs - item.speechEndMs);
  pushItem(item, targetPort);
  if (sentence) {
    const timings = { ...(job.timings || {}), doneAtMs };
    const entry = buildBenchEntry({
      sessionId: currentSessionId,
      item,
      sentence,
      settings,
      contextUsed: job.contextUsed || [],
      glossaryMatched: job.glossaryMatched || [],
      timings,
      provider: job.model ? providerOf(job.model) : null,
      retried: !!(job.retried || job.manualRetry),
      attemptType: job.manualRetry ? "manual_retry" : job.usedFallback ? "fallback" : job.retried ? "auto_retry" : "initial",
    });
    if (skipped) entry.type = "crosstalk"; // không tính vào thống kê dịch
    if (job.usedFallback) entry.fallbackFrom = job.primaryModel;
    persistBenchEntry(entry, targetPort);
  }
}

/** Dừng một việc dịch đang chạy / đang chờ rồi kết thúc nó bằng `done`. */
function cancelJob(job, done) {
  if (job.controller) {
    job.onAbort = done;
    job.controller.abort();
    return;
  }
  const pos = queue.indexOf(job);
  if (pos >= 0) queue.splice(pos, 1);
  done(job);
}

function withdrawLeak(heardId) {
  const item = recentDialogue.find((p) => p.heardId === heardId);
  if (!item || item.flags.includes("crosstalk")) return;
  const job = jobs.get(item.id);
  if (job) { cancelJob(job, (j) => finishJob(j, "", LEAK_NOTE)); return; }
  item.flags.push("crosstalk"); // đã dịch xong: giữ bản dịch, chỉ gắn nhãn
  pushItem(item);
}

function schedule(job, first = false) {
  job.primaryModel ??= job.model;
  if (!ports.has(job.targetPort) || paused) {
    finishJob(job, "Đã dừng dịch");
    return;
  }
  jobs.set(job.item.id, job);
  if (first) queue.unshift(job); else queue.push(job);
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
    cancelJob(job, (j) => finishJob(j, "Đã dừng dịch"));
  }
}

function retryItem(port, original) {
  if (!original || jobs.has(original.id) || !["ko", "vi"].includes(original.sourceLang) ||
      !["mic", "remote"].includes(original.stream) || typeof original.sourceText !== "string" ||
      !Number.isSafeInteger(original.order) || original.id !== `${original.stream}-${original.order}`) return;
  const sentence = {
    stream: original.stream, language: original.sourceLang, text: original.sourceText,
    speaker: original.speaker,
    speechEndS: nowS(),
    contextRefMs: original.speechEndMs || Date.now(),
    isFallback: original.flags?.includes("incomplete"),
    reason: "manual_retry",
  };
  const baseFlags = (original.flags || []).filter((f) => !["translation_error", "number_mismatch", "suspicious", "crosstalk"].includes(f));
  const item = makeItem(sentence, original.order, {
    speaker: original.speaker,
    targetLang: translationDirection(sentence.language)[1],
    flags: baseFlags,
  });
  if (port !== owner || paused) {
    finishJob({ item, targetPort: port }, "Bấm ▶ ở tab này rồi dịch lại");
    return;
  }
  // Giữ bản ghi trong lịch sử hội thoại trùng với câu đang dịch lại
  const idx = recentDialogue.findIndex((p) => p.id === item.id);
  if (idx >= 0) recentDialogue[idx] = item;
  schedule({ sentence, item, targetPort: port, model: settings.model, manualRetry: true, timings: { enqueueAtMs: Date.now() } });
}

// Model Claude không nhận tham số tắt suy nghĩ (lỗi 400) → các câu sau không gửi nữa
const thinkingRejected = new Set();

// Model báo lỗi cấu hình (sai key, hết tiền, sai tên) → bỏ qua, dùng thẳng model dự phòng tới khi sửa cài đặt
const disabledModels = new Set();

/** Model dự phòng dùng được cho câu này (đã chọn, có key, chưa thử) hoặc null. */
async function fallbackFor(job) {
  const model = (settings.fallbackModel || "").trim();
  if (!model || job.usedFallback || model === job.model || disabledModels.has(model)) return null;
  return (await getKeys())[providerOf(model)] ? model : null;
}

/** @param hasFallback còn model dự phòng → không chờ lâu khi chưa có chữ đầu tiên */
async function translateStream(job, ctrl, hasFallback = false) {
  const { sentence, item, targetPort, model } = job;
  const provider = providerOf(model);
  const started = Date.now();
  job.timings = { ...(job.timings || {}), fetchStartMs: started, firstTokenAtMs: null };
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
  const firstMs = settings.translateFirstTokenMs || 4000;
  const firstTimer = hasFallback ? setTimeout(() => giveUp(`quá ${Math.round(firstMs / 1000)} s chưa có chữ đầu`), firstMs) : 0;
  const totalMs = settings.translateTotalMs || 30000;
  const totalTimer = setTimeout(() => giveUp(`quá ${Math.round(totalMs / 1000)} s`), totalMs);
  let reader;
  try {
    const keys = await Promise.race([getKeys(), timeout]);
    const apiKey = keys[provider];
    if (!apiKey) throw Object.assign(new Error(`Chưa nhập API key ${PROVIDER_NAMES[provider]} (mở ⚙ Cài đặt)`), { fatal: true });
    const [src, tgt] = translationDirection(sentence.language);
    const context = buildLiveContext(item, sentence.contextRefMs || item.speechEndMs);
    const glossary = findInText(glossaryEntries, sentence.text, src);
    job.contextUsed = context;
    job.glossaryMatched = glossary;
    const reqOptions = {
      model, apiKey,
      thinkingParams: !thinkingRejected.has(model),
      system: buildSystemPrompt(src, tgt, {
        register: settings.register,
        glossary,
        isIncomplete: sentence.isFallback,
        hasContext: context.length > 0,
        meetingContext: settings.meetingContext || "",
        speakerIsMe: sentence.stream === "mic",
        pronounSelf: settings.pronounSelf || "",
        pronounPartner: settings.pronounPartner || "",
        knownNames: settings.knownNames || "",
      }),
      userText: buildUserMessage(sentence.text, context),
    };
    const call = () => {
      ctrl.signal.throwIfAborted();
      const req = buildRequest(provider, reqOptions);
      return Promise.race([fetch(req.url, { method: "POST", headers: req.headers, body: JSON.stringify(req.body), signal: ctrl.signal }), timeout]);
    };
    let res = await call();
    kick();
    let errorText = null;
    if (!res.ok) {
      errorText = await Promise.race([res.text(), timeout]);
      if (reqOptions.thinkingParams && isThinkingParamError(provider, res.status, errorText)) {
        thinkingRejected.add(model);
        reqOptions.thinkingParams = false;
        res = await call();
        kick();
        errorText = res.ok ? null : await Promise.race([res.text(), timeout]);
      }
    }
    if (!res.ok) {
      const text = errorText;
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
          clearTimeout(firstTimer);
          if (!job.timings.firstTokenAtMs) job.timings.firstTokenAtMs = Date.now();
          out += r.delta;
        }
        if (r.complete) {
          if (!out.trim()) throw new Error("Máy chủ trả về bản dịch trống");
          item.latencyMs = Date.now() - started;
          item.model = model;
          return out.trim();
        }
        if (r.delta && Date.now() - lastEmit > 75) {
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
    clearTimeout(firstTimer);
    clearTimeout(totalTimer);
    reader?.cancel?.().catch(() => {});
  }
}

function completeJob(job, translated) {
  const { sentence, item } = job;
  item.translatedText = translated;
  const [src, tgt] = translationDirection(sentence.language);
  const numbers = checkNumbers(sentence.text, src, translated, tgt);
  if (!numbers.ok) {
    item.flags.push("number_mismatch");
    item.sourceSpans = numbers.sourceSpans;
    job.timings.missingNumbers = numbers.missing.map((m) => m.raw);
  }
  finishJob(job);
}

async function translateJob(job) {
  const { sentence, item, targetPort } = job;
  const ctrl = job.controller = new AbortController();
  let model = job.model;
  let fallback = null;
  try {
    fallback = await fallbackFor(job);
    ctrl.signal.throwIfAborted();
    if (fallback && disabledModels.has(model)) {
      model = job.model = fallback;
      job.usedFallback = true;
      fallback = null;
    }
    const translated = await translateStream(job, ctrl, !!fallback);
    ctrl.signal.throwIfAborted();
    const problem = suspiciousTranslation(sentence.text, translated, item.targetLang, { withContext: !!job.contextUsed?.length });
    if (problem) throw Object.assign(new Error(`Bản dịch hỏng (${problem})`), { suspicious: translated });
    completeJob(job, translated);
  } catch (err) {
    if (ctrl.signal.aborted && !err?.timeout) {
      if (job.onAbort) job.onAbort(job); else finishJob(job, "Đã dừng dịch");
      return;
    }
    const message = String(err?.message || err).slice(0, 160);
    const canRun = !paused && ports.has(targetPort);
    if (err?.suspicious) job.suspicious = { text: err.suspicious, model };
    const newlyDisabled = !!err?.fatal && !disabledModels.has(model);
    if (err?.fatal) disabledModels.add(model);
    if (fallback && canRun) {
      if (newlyDisabled && targetPort === owner) status("warning", `${message} — đang dùng model dự phòng ${fallback}`);
      job.primaryDead = !!(err?.fatal || err?.noRetry);
      job.model = fallback;
      job.usedFallback = true;
      job.controller = null;
      item.translatedText = "";
      item.progress = "Đang chuyển sang model dự phòng…";
      pushItem(item, targetPort);
      schedule(job, true); // câu này đã chờ rồi → dịch trước
      return;
    }
    // Lần cuối: đang ở model dự phòng thì quay lại model chính (nếu chính chỉ chậm / lỗi tạm thời)
    const backToPrimary = job.usedFallback && !job.primaryDead && !disabledModels.has(job.primaryModel);
    if (!job.retried && canRun && (backToPrimary || (!err?.fatal && !err?.noRetry))) {
      job.retried = true;
      job.controller = null;
      if (backToPrimary) job.model = job.primaryModel;
      item.translatedText = "";
      item.progress = "Đang thử lại…";
      pushItem(item, targetPort);
      job.timer = setTimeout(() => schedule(job), 1000);
      return;
    }
    if (job.suspicious) {
      // Dịch lại vẫn hỏng: hiện bản đã có kèm cảnh báo, hơn là không hiện gì
      item.flags.push("suspicious");
      item.model = job.suspicious.model;
      completeJob(job, job.suspicious.text);
      return;
    }
    finishJob(job, message);
    if (targetPort === owner && !paused && (model === settings.model || job.usedFallback)) {
      if (err?.fatal && disabledModels.has(settings.model)) onFatalTranslate(message);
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
  if (paused) { stopStreams(); stopPending(); flushBenchSave(); }
  else { fatalReported = false; disabledModels.clear(); startStreams(); }
  broadcast({ type: "paused", paused });
  updateActionBadge();
  if (paused && !silent) status("paused", "Đã tạm dừng. Bấm ▶ để tiếp tục.");
}

/** Chuyển việc dịch sang tab Meet `port`; tab đang dịch trước đó được báo là không còn dịch. */
function takeOwnership(port) {
  if (owner === port) return;
  const previous = owner;
  stopStreams(); // câu dở của tab cũ được chốt và gửi về tab cũ
  owner = port;
  recentDialogue.length = 0;
  crosstalk.reset();
  currentSessionId = `sess-${Date.now().toString(36)}`;
  if (previous && ports.has(previous)) { try { previous.postMessage({ type: "inactive" }); } catch (_) {} }
  try { port.postMessage({ type: "active", sessionId: currentSessionId }); } catch (_) {}
  updateActionBadge();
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
        case "clear_bench_log":
          recentBenchRing = [];
          benchDirty = false;
          try { await chrome.storage.local.remove("benchLogRecent"); } catch (_) {}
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
    if (port === owner) { stopStreams(); owner = null; updateActionBadge(); flushBenchSave(); }
  });
});

// Chuẩn MV3 hiện đại: bấm biểu tượng thanh công cụ mở Cài đặt; phím tắt toàn cục điều khiển nhanh
chrome.action?.onClicked?.addListener(() => {
  try { chrome.runtime.openOptionsPage(); } catch (_) {}
});
chrome.commands?.onCommand?.addListener((cmd) => {
  if (cmd === "toggle-pause" && ownerAlive()) setPaused(!paused);
  else if (cmd === "copy-latest-korean" && ownerAlive()) toOwner({ type: "command_copy_korean" });
});
