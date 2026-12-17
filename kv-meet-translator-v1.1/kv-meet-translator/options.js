import { MODELS, providerOf, PROVIDER_NAMES } from "./core/providers.js";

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
};
let stored = {};

function updateHint() {
  const provider = providerOf($("model").value);
  const keyField = provider === "openai" ? "openaiKey" : "anthropicKey";
  const has = !!stored[keyField] || !!$(keyField).value.trim();
  $("modelHint").textContent = has
    ? `Dùng key ${PROVIDER_NAMES[provider]}.`
    : `⚠ Model này cần API key ${PROVIDER_NAMES[provider]} — nhập ở mục API key phía trên.`;
  $("modelHint").style.color = has ? "#6B7280" : "#FBBF24";
}

async function load() {
  stored = await chrome.storage.local.get(["settings", "sonioxKey", "anthropicKey", "openaiKey"]);
  const s = { ...DEFAULTS, ...(stored.settings || {}) };
  s.streams = {
    remote: { ...DEFAULTS.streams.remote, ...(stored.settings?.streams?.remote || {}) },
    mic: { ...DEFAULTS.streams.mic, ...(stored.settings?.streams?.mic || {}) },
  };
  $("remoteLabel").value = s.streams.remote.label;
  $("micLabel").value = s.streams.mic.label;
  $("remoteLang").value = s.streams.remote.language;
  $("micLang").value = s.streams.mic.language;
  $("model").value = MODELS.some((m) => m.id === s.model) ? s.model : DEFAULTS.model;
  $("register").value = s.register;
  $("glossary").value = s.glossaryCsv;
  for (const k of ["sonioxKey", "anthropicKey", "openaiKey"]) {
    $(k).placeholder = stored[k] ? "•••••• (đã lưu — nhập để thay)" : "dán key tại đây";
  }
  updateHint();
  return s;
}

let current;
load().then((s) => { current = s; });
$("model").addEventListener("change", updateHint);
$("openaiKey").addEventListener("input", updateHint);
$("anthropicKey").addEventListener("input", updateHint);

$("save").addEventListener("click", async () => {
  current.streams.remote.label = $("remoteLabel").value.trim() || "Đối tác";
  current.streams.mic.label = $("micLabel").value.trim() || "Tôi";
  current.streams.remote.language = $("remoteLang").value;
  current.streams.mic.language = $("micLang").value;
  current.model = $("model").value;
  current.register = $("register").value;
  current.glossaryCsv = $("glossary").value;
  const update = { settings: current };
  for (const k of ["sonioxKey", "anthropicKey", "openaiKey"]) {
    if ($(k).value.trim()) update[k] = $(k).value.trim();
    $(k).value = "";
  }
  await chrome.storage.local.set(update);
  $("msg").textContent = "Đã lưu ✓";
  setTimeout(() => { $("msg").textContent = ""; }, 2500);
  current = await load();
});
