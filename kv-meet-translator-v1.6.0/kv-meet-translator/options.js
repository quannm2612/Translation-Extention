import {
  MODELS,
  LLM_PROVIDERS,
  SONIOX_TRANSLATE_MODEL,
  providerOf,
  PROVIDER_NAMES,
  KEY_FIELDS,
  buildListModelsRequest,
  pickProviderModels,
} from "./core/providers.js";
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

const keyFields = [...new Set(["sonioxKey", ...Object.values(KEY_FIELDS)])];

const DEFAULTS = {
  streams: { remote: { enabled: true, language: "ko", label: "Đối tác" }, mic: { enabled: true, language: "vi", label: "Tôi" } },
  register: "haeyo", model: "claude-haiku-5-5", maxConcurrent: 3, fontSource: 14, fontTarget: 18, glossaryCsv: "", saveTranscript: true,
  sonioxModel: DEFAULT_SONIOX_MODEL, sonioxStrict: true, followMeetMute: true,
  translateIdleMs: 10000, translateTotalMs: 30000, sonioxSettleMs: 350, sonioxWaitMs: 2500,
};
let stored = {};
// Danh sách model Soniox: mặc định có sẵn; sau khi bấm "Tải danh sách" thì dùng danh sách thật từ Soniox
let sonioxModels = SONIOX_MODELS;
// Danh sách model dịch tải từ API từng hãng: { gemini?: [...], anthropic?: [...], openai?: [...] }
let translatorModelLists = {};

function effectiveModel() {
  return $("customModel").value.trim() || $("model").value || DEFAULTS.model;
}

function getProviderKey(provider) {
  const field = KEY_FIELDS[provider];
  if (!field) return "";
  return $(field)?.value.trim() || stored[field] || "";
}

function fillTranslatorModels(selected) {
  const sel = $("model");
  sel.replaceChildren();
  const seen = new Set();

  for (const provider of Object.keys(PROVIDER_NAMES)) {
    const group = document.createElement("optgroup");
    const cached = provider !== "soniox" && Array.isArray(translatorModelLists[provider]) && translatorModelLists[provider].length
      ? translatorModelLists[provider]
      : null;
    group.label = cached ? `${PROVIDER_NAMES[provider]} (${cached.length} model từ API)` : PROVIDER_NAMES[provider];
    const list = cached || MODELS.filter((x) => x.provider === provider);
    for (const m of list) {
      if (!m?.id || seen.has(m.id)) continue;
      seen.add(m.id);
      const o = document.createElement("option");
      o.value = m.id;
      o.textContent = m.label || m.id;
      group.append(o);
    }
    if (group.children.length) sel.append(group);
  }

  const target = selected || DEFAULTS.model;
  if (!seen.has(target)) {
    const group = document.createElement("optgroup");
    group.label = `${PROVIDER_NAMES[providerOf(target)] || "Khác"} (đang dùng)`;
    const o = document.createElement("option");
    o.value = target;
    o.textContent = `${target} (tùy chọn đang dùng)`;
    group.append(o);
    sel.append(group);
  }
  sel.value = target;
  updateHint();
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
    h.textContent = "Đổi model là áp dụng ngay: phiên đang chạy tự mở lại với model mới.";
    h.style.color = "#6B7280";
  }
}

function updateHint() {
  const model = effectiveModel();
  const provider = providerOf(model);
  const has = !!getProviderKey(provider);
  const isSoniox = provider === "soniox";
  $("register").disabled = isSoniox;
  if (isSoniox) {
    $("modelHint").textContent = has
      ? "Dùng ngay Soniox API key để nghe và dịch trực tiếp (không tốn thêm key hãng khác; không áp dụng tùy chọn văn phong/từ khóa LLM)."
      : "⚠ Chế độ này cần Soniox API key — nhập ở mục API key phía trên.";
    $("modelHint").style.color = has ? "#10B981" : "#FBBF24";
    return;
  }
  $("modelHint").textContent = has
    ? `Model "${model}" dùng key ${PROVIDER_NAMES[provider]}.`
    : `⚠ Model "${model}" cần API key ${PROVIDER_NAMES[provider]} — nhập ở mục API key phía trên.`;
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

/** Tải danh sách model từ API của các hãng đã có key (hoặc chỉ một danh sách hãng chỉ định). */
async function refreshTranslatorModels({ providers = LLM_PROVIDERS, silentIfNone = false } = {}) {
  const h = $("translatorModelsHint");
  const targets = providers.filter((p) => !!getProviderKey(p));
  if (!targets.length) {
    if (!silentIfNone) {
      h.textContent = "⚠ Nhập ít nhất một API key (Gemini, Anthropic hoặc OpenAI) rồi bấm tải.";
      h.style.color = "#FBBF24";
    }
    return;
  }
  const btn = $("loadTranslatorModels");
  btn.disabled = true;
  h.textContent = `Đang tải danh sách model (${targets.map((p) => PROVIDER_NAMES[p].split(" ")[0]).join(", ")})...`;
  h.style.color = "#6B7280";

  const okParts = [];
  const errParts = [];
  let changed = false;

  await Promise.all(targets.map(async (provider) => {
    const shortName = PROVIDER_NAMES[provider].split(" ")[0];
    try {
      const req = buildListModelsRequest(provider, getProviderKey(provider));
      const res = await fetch(req.url, { headers: req.headers });
      if (!res.ok) {
        const msg = res.status === 401 || res.status === 403 ? "key không hợp lệ" : `HTTP ${res.status}`;
        errParts.push(`${shortName}: ${msg}`);
        return;
      }
      const list = pickProviderModels(provider, await res.json());
      if (!list.length) {
        errParts.push(`${shortName}: không có model phù hợp`);
        return;
      }
      translatorModelLists = { ...translatorModelLists, [provider]: list };
      okParts.push(`${shortName}: ${list.length}`);
      changed = true;
    } catch (err) {
      errParts.push(`${shortName}: ${err.message || err}`);
    }
  }));

  btn.disabled = false;
  if (changed) {
    await chrome.storage.local.set({ translatorModelLists });
    fillTranslatorModels($("model").value);
  }
  const summary = [];
  if (okParts.length) summary.push(`Đã tải ${okParts.join(" · ")} model`);
  if (errParts.length) summary.push(`Lỗi (${errParts.join(" · ")})`);
  h.textContent = summary.join(" — ");
  h.style.color = errParts.length && !okParts.length ? "#F87171" : errParts.length ? "#FBBF24" : "#10B981";
}

async function load({ autoFetch = false } = {}) {
  stored = await chrome.storage.local.get(["settings", ...keyFields, "sonioxModelList", "translatorModelLists"]);
  if (Array.isArray(stored.sonioxModelList) && stored.sonioxModelList.length) sonioxModels = stored.sonioxModelList;
  if (stored.translatorModelLists && typeof stored.translatorModelLists === "object") {
    translatorModelLists = stored.translatorModelLists;
  }
  const s = mergeSettings(stored.settings);
  $("remoteLabel").value = s.streams.remote.label;
  $("micLabel").value = s.streams.mic.label;
  $("remoteLang").value = s.streams.remote.language;
  $("micLang").value = s.streams.mic.language;
  $("register").value = s.register;
  $("glossary").value = s.glossaryCsv;
  $("followMute").checked = s.followMeetMute !== false;
  $("customModel").value = "";
  fillSonioxModels(s.sonioxModel);
  fillTranslatorModels(s.model || DEFAULTS.model);
  for (const k of keyFields) {
    $(k).placeholder = stored[k] ? "•••••• (đã lưu — nhập để thay)" : "dán key tại đây";
  }
  updateHint();

  // Tự động tải danh sách model cho các hãng đã có key nhưng chưa từng tải cache
  if (autoFetch) {
    const missingCache = LLM_PROVIDERS.filter((p) => !!getProviderKey(p) && !translatorModelLists[p]?.length);
    if (missingCache.length) refreshTranslatorModels({ providers: missingCache, silentIfNone: true });
  }
}

load({ autoFetch: true });
$("model").addEventListener("change", () => { $("customModel").value = ""; updateHint(); });
$("customModel").addEventListener("input", updateHint);
for (const k of keyFields) $(k).addEventListener("input", updateHint);
$("sonioxModel").addEventListener("change", updateSonioxHint);
$("loadTranslatorModels").addEventListener("click", () => refreshTranslatorModels());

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
  latest.model = effectiveModel() || SONIOX_TRANSLATE_MODEL;
  latest.register = $("register").value;
  latest.glossaryCsv = $("glossary").value;
  latest.sonioxModel = $("sonioxModel").value || DEFAULT_SONIOX_MODEL;
  latest.sonioxStrict = (sonioxModels.find((m) => m.id === latest.sonioxModel)?.strict) !== false;
  latest.followMeetMute = $("followMute").checked;
  const update = { settings: latest };
  const newlyAddedLlmProviders = [];
  for (const k of keyFields) {
    const val = $(k).value.trim();
    if (val) {
      update[k] = val;
      for (const p of LLM_PROVIDERS) if (KEY_FIELDS[p] === k) newlyAddedLlmProviders.push(p);
    }
    $(k).value = "";
  }
  await chrome.storage.local.set(update);
  $("msg").textContent = "Đã lưu ✓";
  setTimeout(() => { $("msg").textContent = ""; }, 2500);
  await load({ autoFetch: false });
  if (newlyAddedLlmProviders.length) {
    refreshTranslatorModels({ providers: newlyAddedLlmProviders, silentIfNone: true });
  }
});
