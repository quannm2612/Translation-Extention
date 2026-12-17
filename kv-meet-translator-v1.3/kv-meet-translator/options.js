import { MODELS, providerOf, PROVIDER_NAMES } from "./core/providers.js";
import { SONIOX_MODELS, DEFAULT_SONIOX_MODEL, SONIOX_MODELS_URL, pickRealtimeModels } from "./core/soniox.js";

const LANGS = [["auto", "Tự động 2 chiều (Hàn ↔ Việt)"], ["ko", "Tiếng Hàn"], ["vi", "Tiếng Việt"]];
const $ = (id) => document.getElementById(id);

for (const id of ["remoteLang", "micLang"]) {
  for (const [v, label] of LANGS) {
    const o = document.createElement("option");
    o.value = v; o.textContent = label;
    $(id).append(o);
  }
}
// Menu model gom theo hãng
for (const provider of ["anthropic", "openai"]) {
  const group = document.createElement("optgroup");
  group.label = PROVIDER_NAMES[provider];
  for (const m of MODELS.filter((x) => x.provider === provider)) {
    const o = document.createElement("option");
    o.value = m.id; o.textContent = m.label;
    group.append(o);
  }
  $("model").append(group);
}

const DEFAULTS = {
  streams: { remote: { enabled: true, language: "ko", label: "Đối tác" }, mic: { enabled: true, language: "vi", label: "Tôi" } },
  register: "haeyo", model: "claude-haiku-5-5", maxConcurrent: 3, fontSource: 14, fontTarget: 18, glossaryCsv: "", saveTranscript: true,
  sonioxModel: DEFAULT_SONIOX_MODEL, sonioxStrict: true, followMeetMute: true,
};
let stored = {};
// Danh sách model Soniox: mặc định có sẵn; sau khi bấm "Tải danh sách" thì dùng danh sách thật từ Soniox
let sonioxModels = SONIOX_MODELS;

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
    h.textContent = "⚠ stt-rt-v5 sẽ bị Soniox gỡ ngày 15/12/2026 — nên chọn stt-rt-v6.";
    h.style.color = "#FBBF24";
  } else {
    h.textContent = "Đổi model là áp dụng ngay: phiên đang chạy tự mở lại với model mới.";
    h.style.color = "#6B7280";
  }
}

function updateHint() {
  const provider = providerOf($("model").value);
  const keyField = provider === "openai" ? "openaiKey" : "anthropicKey";
  const has = !!stored[keyField] || !!$(keyField).value.trim();
  $("modelHint").textContent = has
    ? `Dùng key ${PROVIDER_NAMES[provider]}.`
    : `⚠ Model này cần API key ${PROVIDER_NAMES[provider]} — nhập ở mục API key phía trên.`;
  $("modelHint").style.color = has ? "#6B7280" : "#FBBF24";
}

function mergeSettings(raw) {
  const s = { ...DEFAULTS, ...(raw || {}) };
  s.streams = {
    remote: { ...DEFAULTS.streams.remote, ...(raw?.streams?.remote || {}) },
    mic: { ...DEFAULTS.streams.mic, ...(raw?.streams?.mic || {}) },
  };
  return s;
}

async function load() {
  stored = await chrome.storage.local.get(["settings", "sonioxKey", "anthropicKey", "openaiKey", "sonioxModelList"]);
  if (Array.isArray(stored.sonioxModelList) && stored.sonioxModelList.length) sonioxModels = stored.sonioxModelList;
  const s = mergeSettings(stored.settings);
  $("remoteLabel").value = s.streams.remote.label;
  $("micLabel").value = s.streams.mic.label;
  $("remoteLang").value = s.streams.remote.language;
  $("micLang").value = s.streams.mic.language;
  $("model").value = MODELS.some((m) => m.id === s.model) ? s.model : DEFAULTS.model;
  $("register").value = s.register;
  $("glossary").value = s.glossaryCsv;
  $("followMute").checked = s.followMeetMute !== false;
  fillSonioxModels(s.sonioxModel);
  for (const k of ["sonioxKey", "anthropicKey", "openaiKey"]) {
    $(k).placeholder = stored[k] ? "•••••• (đã lưu — nhập để thay)" : "dán key tại đây";
  }
  updateHint();
}

load();
$("model").addEventListener("change", updateHint);
$("openaiKey").addEventListener("input", updateHint);
$("anthropicKey").addEventListener("input", updateHint);
$("sonioxModel").addEventListener("change", updateSonioxHint);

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
    h.textContent = `Đã tải ${list.length} model real-time từ Soniox. Bấm Lưu để áp dụng model đã chọn.`;
    h.style.color = "#10B981";
  } catch (err) {
    h.textContent = `⚠ Không tải được danh sách: ${err.message || err}`;
    h.style.color = "#F87171";
  }
});

$("save").addEventListener("click", async () => {
  // Đọc lại cài đặt mới nhất (cỡ chữ, ngôn ngữ có thể vừa đổi trong trang Meet) rồi mới ghi đè các ô ở đây
  const latest = mergeSettings((await chrome.storage.local.get("settings")).settings);
  latest.streams.remote.label = $("remoteLabel").value.trim() || "Đối tác";
  latest.streams.mic.label = $("micLabel").value.trim() || "Tôi";
  latest.streams.remote.language = $("remoteLang").value;
  latest.streams.mic.language = $("micLang").value;
  latest.model = $("model").value;
  latest.register = $("register").value;
  latest.glossaryCsv = $("glossary").value;
  latest.sonioxModel = $("sonioxModel").value || DEFAULT_SONIOX_MODEL;
  latest.sonioxStrict = (sonioxModels.find((m) => m.id === latest.sonioxModel)?.strict) !== false;
  latest.followMeetMute = $("followMute").checked;
  const update = { settings: latest };
  for (const k of ["sonioxKey", "anthropicKey", "openaiKey"]) {
    if ($(k).value.trim()) update[k] = $(k).value.trim();
    $(k).value = "";
  }
  await chrome.storage.local.set(update);
  $("msg").textContent = "Đã lưu ✓";
  setTimeout(() => { $("msg").textContent = ""; }, 2500);
  await load();
});
