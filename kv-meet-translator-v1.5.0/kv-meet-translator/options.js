import { MODELS, providerOf, PROVIDER_NAMES, KEY_FIELDS } from "./core/providers.js";
import { SONIOX_MODELS, DEFAULT_SONIOX_MODEL, SONIOX_MODELS_URL, pickRealtimeModels } from "./core/soniox.js";
import { summarizeBenchLogs, formatBenchJsonl } from "./core/bench_log.js";

const LANGS = [["auto", "Tự động 2 chiều (Hàn ↔ Việt)"], ["ko", "Tiếng Hàn"], ["vi", "Tiếng Việt"]];
const CUSTOM_MODEL_VALUE = "__custom__";
const $ = (id) => document.getElementById(id);

for (const id of ["remoteLang", "micLang"]) {
  for (const [v, label] of LANGS) {
    const o = document.createElement("option");
    o.value = v; o.textContent = label;
    $(id).append(o);
  }
}
// Menu model gom theo hãng + tùy chọn nhập mã model mới
const keyFields = ["sonioxKey", ...Object.values(KEY_FIELDS)];
for (const provider of Object.keys(PROVIDER_NAMES)) {
  const group = document.createElement("optgroup");
  group.label = PROVIDER_NAMES[provider];
  for (const m of MODELS.filter((x) => x.provider === provider)) {
    const o = document.createElement("option");
    o.value = m.id; o.textContent = m.label;
    group.append(o);
  }
  $("model").append(group);
}
const customOpt = document.createElement("option");
customOpt.value = CUSTOM_MODEL_VALUE;
customOpt.textContent = "Khác — tự nhập mã model...";
$("model").append(customOpt);

// Model dự phòng: cùng danh sách, thêm "không dùng"
const noFallback = document.createElement("option");
noFallback.value = "";
noFallback.textContent = "Không dùng";
$("fallbackModel").append(noFallback, ...[...$("model").querySelectorAll("optgroup")].map((g) => g.cloneNode(true)));

const DEFAULTS = {
  streams: { remote: { enabled: true, language: "ko", label: "Đối tác" }, mic: { enabled: true, language: "vi", label: "Tôi" } },
  register: "haeyo", model: "claude-haiku-5-5", maxConcurrent: 3, fontSource: 14, fontTarget: 18,
  glossaryCsv: "", meetingContext: "", saveTranscript: true,
  sonioxModel: DEFAULT_SONIOX_MODEL, sonioxStrict: true, allowForeignTerms: false, diarizeRemote: false,
  enableBenchLog: true, benchPersist: false, followMeetMute: true,
  micCapture: "own", micEchoCancel: true, pronounSelf: "", pronounPartner: "",
  knownNames: "", fallbackModel: "", dropCrosstalk: true,
};
let stored = {};
let sonioxModels = SONIOX_MODELS;

function currentModelId() {
  return $("model").value === CUSTOM_MODEL_VALUE
    ? ($("customModel").value.trim() || DEFAULTS.model)
    : $("model").value;
}

function fillSonioxModels(selected) {
  const sel = $("sonioxModel");
  sel.replaceChildren();
  const list = sonioxModels.some((m) => m.id === selected) || !selected
    ? sonioxModels
    : [...sonioxModels, { id: selected, label: `${selected} (đang dùng — không có trong danh sách)`, strict: true }];
  for (const m of list) {
    const o = document.createElement("option");
    o.value = m.id; o.textContent = m.label;
    sel.append(o);
  }
  sel.value = selected || DEFAULT_SONIOX_MODEL;
  updateSonioxHint();
}

function updateSonioxHint() {
  const id = $("sonioxModel").value;
  const h = $("sonioxHint");
  if (id === "stt-rt-v5") {
    h.textContent = "⚠ stt-rt-v5 đã bị Soniox gỡ ngày 15/12/2026 — nên chọn stt-rt-v6.";
    h.style.color = "#FBBF24";
  } else {
    h.textContent = "Đổi model hoặc từ khóa/bối cảnh là áp dụng ngay cho phiên đang chạy.";
    h.style.color = "#6B7280";
  }
}

function updateHint() {
  const isCustom = $("model").value === CUSTOM_MODEL_VALUE;
  $("customModel").style.display = isCustom ? "block" : "none";
  const provider = providerOf(currentModelId());
  const keyField = KEY_FIELDS[provider];
  const has = !!stored[keyField] || !!$(keyField).value.trim();
  $("modelHint").textContent = has
    ? `Dùng key ${PROVIDER_NAMES[provider]}.`
    : `⚠ Model này cần API key ${PROVIDER_NAMES[provider]} — nhập ở mục API key phía trên.`;
  $("modelHint").style.color = has ? "#6B7280" : "#FBBF24";
  updateFallbackHint();
}

function updateFallbackHint() {
  const id = $("fallbackModel").value;
  const h = $("fallbackHint");
  const provider = id && providerOf(id);
  const has = id && (!!stored[KEY_FIELDS[provider]] || !!$(KEY_FIELDS[provider]).value.trim());
  let warn = "";
  if (id && id === currentModelId()) warn = "⚠ Trùng với model chính nên không có tác dụng — nên chọn model của hãng khác.";
  else if (id && !has) warn = `⚠ Cần API key ${PROVIDER_NAMES[provider]} thì model dự phòng mới chạy.`;
  h.textContent = warn || (id
    ? `Câu nào model chính không dịch được sẽ được gửi (kèm ngữ cảnh) cho ${PROVIDER_NAMES[provider]}.`
    : "Nên chọn model của hãng khác với model chính. Để trống thì chỉ thử lại model chính một lần.");
  h.style.color = warn ? "#FBBF24" : "#6B7280";
}

function mergeSettings(raw) {
  const s = { ...DEFAULTS, ...(raw || {}) };
  s.streams = {
    remote: { ...DEFAULTS.streams.remote, ...(raw?.streams?.remote || {}) },
    mic: { ...DEFAULTS.streams.mic, ...(raw?.streams?.mic || {}) },
  };
  return s;
}

function renderBenchSummary(entries = []) {
  const el = $("benchSummary");
  if (!entries.length) {
    el.textContent = "Chưa có bản ghi log nào trong bộ nhớ gần đây.";
    $("downloadBench").disabled = true;
    $("clearBench").disabled = true;
    return;
  }
  $("downloadBench").disabled = false;
  $("clearBench").disabled = false;
  const st = summarizeBenchLogs(entries);
  const models = Object.entries(st.byModel)
    .map(([m, v]) => `${m}: ${v.succeeded}/${v.total} câu, TTFT p50=${v.ttftMs.p50 ?? "–"}ms, E2E p50=${v.totalE2eMs.p50 ?? "–"}ms (p95=${v.totalE2eMs.p95 ?? "–"}ms)`)
    .join(" · ");
  el.textContent = `Đang lưu ${st.totalUtterances} lượt dịch gần nhất (lệch số: ${st.flags.number_mismatch || 0}, chưa trọn câu: ${st.flags.incomplete || 0}, lỗi: ${st.failed}). ${models}`;
}

async function load() {
  stored = await chrome.storage.local.get(["settings", ...keyFields, "sonioxModelList", "benchLogRecent"]);
  if (Array.isArray(stored.sonioxModelList) && stored.sonioxModelList.length) sonioxModels = stored.sonioxModelList;
  const s = mergeSettings(stored.settings);
  $("remoteLabel").value = s.streams.remote.label;
  $("micLabel").value = s.streams.mic.label;
  $("remoteLang").value = s.streams.remote.language;
  $("micLang").value = s.streams.mic.language;
  if (MODELS.some((m) => m.id === s.model)) {
    $("model").value = s.model;
    $("customModel").value = "";
  } else if (s.model) {
    $("model").value = CUSTOM_MODEL_VALUE;
    $("customModel").value = s.model;
  } else {
    $("model").value = DEFAULTS.model;
  }
  $("register").value = s.register;
  $("meetingContext").value = s.meetingContext || "";
  $("glossary").value = s.glossaryCsv;
  $("allowForeignTerms").checked = !!s.allowForeignTerms;
  $("diarizeRemote").checked = s.diarizeRemote === true;
  $("followMute").checked = s.followMeetMute !== false;
  $("micCapture").value = s.micCapture === "meet" ? "meet" : "own";
  $("micEchoCancel").checked = s.micEchoCancel !== false;
  $("pronounSelf").value = s.pronounSelf || "";
  $("pronounPartner").value = s.pronounPartner || "";
  $("knownNames").value = s.knownNames || "";
  $("fallbackModel").value = MODELS.some((m) => m.id === s.fallbackModel) ? s.fallbackModel : "";
  $("dropCrosstalk").checked = s.dropCrosstalk !== false;
  $("enableBenchLog").checked = s.enableBenchLog !== false;
  $("benchPersist").checked = s.benchPersist === true;
  fillSonioxModels(s.sonioxModel);
  for (const k of keyFields) {
    $(k).placeholder = stored[k] ? "•••••• (đã lưu — nhập để thay)" : "dán key tại đây";
  }
  updateHint();
  renderBenchSummary(Array.isArray(stored.benchLogRecent) ? stored.benchLogRecent : []);
}

load();
$("model").addEventListener("change", updateHint);
$("customModel").addEventListener("input", updateHint);
$("fallbackModel").addEventListener("change", updateFallbackHint);
for (const k of Object.values(KEY_FIELDS)) $(k).addEventListener("input", updateHint);
$("sonioxModel").addEventListener("change", updateSonioxHint);

chrome.storage.onChanged?.addListener((changes, area) => {
  if (area === "local" && changes.benchLogRecent) {
    const list = Array.isArray(changes.benchLogRecent.newValue) ? changes.benchLogRecent.newValue : [];
    stored.benchLogRecent = list;
    renderBenchSummary(list);
  }
});

$("downloadBench").addEventListener("click", async () => {
  const d = await chrome.storage.local.get(["benchLogRecent"]);
  const list = Array.isArray(d?.benchLogRecent) ? d.benchLogRecent : [];
  if (!list.length) return;
  const payload = formatBenchJsonl(list, { source: "options_recent_buffer" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([payload], { type: "application/x-ndjson" }));
  a.download = `kv-benchmark-recent-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.jsonl`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});

$("clearBench").addEventListener("click", async () => {
  await chrome.storage.local.remove("benchLogRecent");
  stored.benchLogRecent = [];
  renderBenchSummary([]);
});

// Tải danh sách model real-time trực tiếp từ Soniox (GET /v1/models)
$("loadModels").addEventListener("click", async () => {
  const key = $("sonioxKey").value.trim() || stored.sonioxKey;
  const h = $("sonioxHint");
  if (!key) { h.textContent = "⚠ Nhập Soniox API key trước."; h.style.color = "#FBBF24"; return; }
  h.textContent = "Đang tải danh sách model..."; h.style.color = "#6B7280";
  try {
    const res = await fetch(SONIOX_MODELS_URL, { headers: { Authorization: `Bearer ${key}` } });
    if (!res.ok) throw new Error(res.status === 401 ? "Soniox API key không hợp lệ" : `HTTP ${res.status}`);
    const list = pickRealtimeModels(await res.json());
    if (!list.length) throw new Error("Soniox không trả về model real-time nào");
    sonioxModels = list;
    await chrome.storage.local.set({ sonioxModelList: list });
    fillSonioxModels($("sonioxModel").value);
    h.textContent = `Đã tải ${list.length} model real-time từ Soniox. Bấm Lưu cài đặt để áp dụng.`;
    h.style.color = "#10B981";
  } catch (err) {
    h.textContent = `⚠ Không tải được danh sách: ${err.message || err}`;
    h.style.color = "#F87171";
  }
});

$("save").addEventListener("click", async () => {
  const latest = mergeSettings((await chrome.storage.local.get("settings")).settings);
  latest.streams.remote.label = $("remoteLabel").value.trim() || "Đối tác";
  latest.streams.mic.label = $("micLabel").value.trim() || "Tôi";
  latest.streams.remote.language = $("remoteLang").value;
  latest.streams.mic.language = $("micLang").value;
  latest.model = currentModelId();
  latest.register = $("register").value;
  latest.meetingContext = $("meetingContext").value.trim();
  latest.glossaryCsv = $("glossary").value;
  latest.sonioxModel = $("sonioxModel").value || DEFAULT_SONIOX_MODEL;
  latest.sonioxStrict = (sonioxModels.find((m) => m.id === latest.sonioxModel)?.strict) !== false;
  latest.allowForeignTerms = $("allowForeignTerms").checked;
  latest.diarizeRemote = $("diarizeRemote").checked;
  latest.followMeetMute = $("followMute").checked;
  latest.micCapture = $("micCapture").value === "meet" ? "meet" : "own";
  latest.micEchoCancel = $("micEchoCancel").checked;
  latest.pronounSelf = $("pronounSelf").value.trim().toLowerCase().slice(0, 12);
  latest.pronounPartner = $("pronounPartner").value.trim().toLowerCase().slice(0, 12);
  latest.knownNames = $("knownNames").value.trim().slice(0, 300);
  latest.fallbackModel = $("fallbackModel").value;
  latest.dropCrosstalk = $("dropCrosstalk").checked;
  latest.enableBenchLog = $("enableBenchLog").checked;
  latest.benchPersist = $("benchPersist").checked;
  const update = { settings: latest };
  for (const k of keyFields) {
    if ($(k).value.trim()) update[k] = $(k).value.trim();
    $(k).value = "";
  }
  await chrome.storage.local.set(update);
  $("msg").textContent = "Đã lưu ✓";
  setTimeout(() => { $("msg").textContent = ""; }, 2500);
  await load();
});
