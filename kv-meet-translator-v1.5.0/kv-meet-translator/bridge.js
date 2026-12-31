/*
 * bridge.js — content script: khung phụ đề nổi trong trang Meet + chuyển dữ liệu
 * giữa main_hook.js (âm thanh) và background.js (xử lý).
 * Giao diện như bản Windows: cuộn xem lại, ⤓ Mới nhất, A−/A+, kéo thả (chuột/ngón tay/S-Pen),
 * thu gọn, tạm dừng, menu ngôn ngữ từng luồng, nút chép bản dịch tiếng Hàn để dán vào chat Meet.
 * Không dùng innerHTML (Trusted Types).
 */
(() => {
  "use strict";
  const NS = "kv-meet";
  const STREAM_COLORS = { remote: "#FEF08A", mic: "#93C5FD" };
  const STATUS_COLORS = { recording: "#10B981", reconnecting: "#F59E0B", warning: "#F59E0B", overload: "#F59E0B", info: "#60A5FA", error: "#EF4444", paused: "#9CA3AF" };
  const BADGES = {
    number_mismatch: ["⚠ Con số không khớp", "#F87171"],
    incomplete: ["Chưa trọn câu", "#FBBF24"],
    unknown_lang: ["Ngôn ngữ không hỗ trợ", "#9CA3AF"],
    translation_error: ["Chưa dịch", "#F87171"],
    suspicious: ["⚠ Bản dịch có thể sai", "#FBBF24"],
    crosstalk: ["Tiếng loa lọt vào micro", "#9CA3AF"],
  };
  const LANGS = [["auto", "Tự động 2 chiều"], ["ko", "Tiếng Hàn"], ["vi", "Tiếng Việt"]];

  let settings = null;
  let paused = false;
  const items = new Map(); // id -> item: những câu đang HIỆN trên màn hình (tối đa 200)
  // Toàn bộ hội thoại để tải biên bản .md — không bị cắt theo khung hiển thị.
  const history = new Map();
  const benchLogs = []; // log chi tiết từng lần dịch (JSONL) để đối chiếu & benchmark
  let currentSessionId = "";
  const HISTORY_MAX = 20000;
  const partials = { remote: "", mic: "" };
  const sessionOpened = {};
  let started = false;
  let stick = true;
  let inactive = false; // một tab Meet khác đang được dịch

  // ---------------- Cổng tới background ----------------
  let port = null;
  const streamOnFlags = { remote: false, mic: false };
  function connect() {
    try { port = chrome.runtime.connect({ name: NS }); } catch (_) { setTimeout(connect, 2000); return; }
    port.onMessage.addListener(onBg);
    port.onDisconnect.addListener(() => {
      port = null;
      setTimeout(connect, 800); // service worker mới sẽ gửi "hello" → đồng bộ lại ở đó
    });
  }
  const targetOrigin = () => (window.location?.origin && window.location.origin !== "null" ? window.location.origin : "*");
  const send = (m) => { try { port?.postMessage(m); } catch (_) {} };
  // Nguồn micro cho phụ đề: micro riêng ít xử lý (mặc định) hoặc bản sao micro của Meet
  let micInfo = null;
  const syncMicMode = () => toPage("set_mic_mode", {
    mode: settings?.micCapture === "meet" ? "meet" : "own",
    echoCancellation: settings?.micEchoCancel !== false,
  });
  const onOff = (v) => (v === true ? "bật" : v === false ? "tắt" : "?");
  function describeMic(info) {
    if (!info) return "chưa có";
    const s = info.settings || {};
    const src = info.mode === "own" ? "micro riêng" : info.note ? "bản sao micro Meet (không mở được micro riêng)" : "bản sao micro Meet";
    return `${src} · khử vọng ${onOff(s.echoCancellation)} · lọc ồn ${onOff(s.noiseSuppression)} · tự chỉnh âm lượng ${onOff(s.autoGainControl)}`;
  }
  let audioWaiting = false; // AudioContext đang chờ người dùng chạm vào trang
  let audioInfo = "";
  let audioClaimed = false;
  function audioStarted() {
    if (!inactive) ui.status("recording", `Âm thanh sẵn sàng (${audioInfo})`);
    syncStreamFlags();
    // Chỉ lần đầu: tab Meet mới mở → được dịch (trừ khi đang tạm dừng). Âm thanh bị tạm ngưng rồi
    // chạy lại thì KHÔNG giành lại quyền dịch từ tab khác.
    if (!audioClaimed) { audioClaimed = true; send({ type: "start", claim: "auto" }); }
  }
  const toPage = (type, data = {}) => window.postMessage({ ns: NS, dir: "ext", type, ...data }, targetOrigin());

  function onBg(msg) {
    switch (msg.type) {
      case "hello":
        // Có thể là service worker vừa khởi động lại: đồng bộ lại trạng thái với nó.
        // Câu đang dịch dở thuộc service worker cũ sẽ không bao giờ có kết quả → đánh dấu, không để treo mãi.
        for (const it of history.values()) {
          if (it.final) continue;
          it.final = true;
          it.translatedText = "";
          it.error = "Phiên dịch bị gián đoạn";
          it.flags.push("translation_error");
          ui.touch(it.id);
        }
        settings = msg.settings;
        paused = msg.paused;
        ui.applySettings();
        ui.setPaused(paused || inactive);
        toPage("set_mic_follow", { follow: settings?.followMeetMute !== false });
        syncMicMode();
        syncStreamFlags();
        if (started && !paused && !inactive) send({ type: "start" }); // không giành tab khác
        if (!msg.hasKeys.soniox) ui.status("warning", "Chưa có Soniox API key — bấm ☰ → ⚙ Cài đặt");
        else if (!msg.hasKeys.translator) ui.status("warning", `Chưa có API key ${msg.providerName} — bấm ☰ → ⚙ Cài đặt`);
        break;
      case "settings": {
        const changed = JSON.stringify(settings) !== JSON.stringify(msg.settings);
        settings = msg.settings;
        toPage("set_mic_follow", { follow: settings?.followMeetMute !== false });
        syncMicMode();
        if (changed) {
          syncStreamFlags();
          ui.applySettings();
          ui.render();
        }
        break;
      }
      case "status":
        ui.status(msg.code, msg.text);
        break;
      case "item": {
        items.set(msg.item.id, msg.item);
        history.set(msg.item.id, msg.item);
        if (history.size > HISTORY_MAX) history.delete(history.keys().next().value);
        if (items.size > 200) {
          let oldest = null;
          for (const it of items.values()) if (!oldest || it.order < oldest.order) oldest = it;
          items.delete(oldest.id);
          ui.touch(oldest.id); // bỏ khỏi màn hình
        }
        ui.touch(msg.item.id);
        if (msg.item.final && msg.item.totalMs > 0) ui.latency(msg.item.totalMs, msg.item.latencyMs);
        break;
      }
      case "partial":
        partials[msg.stream] = msg.text || "";
        ui.renderPartials();
        break;
      case "inactive":
        inactive = true;
        ui.setPaused(true);
        syncStreamFlags(); // tab này không gửi âm thanh nữa
        ui.status("warning", "Đang dịch ở một tab Meet khác — bấm ▶ để dịch ở tab này");
        break;
      case "active":
        inactive = false;
        if (msg.sessionId) currentSessionId = msg.sessionId;
        ui.setPaused(paused);
        syncStreamFlags();
        break;
      case "bench":
        if (msg.entry) {
          benchLogs.push(msg.entry);
          if (benchLogs.length > HISTORY_MAX) benchLogs.shift();
        }
        break;
      case "command_copy_korean":
        ui.copyLatestKorean();
        break;
      case "paused":
        paused = msg.paused;
        ui.setPaused(paused || inactive);
        // Luôn đi qua syncStreamFlags để cờ bật/tắt luôn khớp với trang (trước đây tạm dừng
        // tắt luồng nhưng không cập nhật cờ → bấm ▶ lại không bật âm thanh nữa)
        syncStreamFlags();
        break;
      case "session":
        sessionOpened[msg.stream] = msg.openedAt;
        break;
      default: break;
    }
  }

  function syncStreamFlags() {
    for (const stream of ["remote", "mic"]) {
      const on = started && !paused && !inactive && !!settings?.streams[stream].enabled;
      if (on !== streamOnFlags[stream]) { streamOnFlags[stream] = on; toPage("set_on", { stream, on }); }
    }
  }

  // ---------------- Tin từ main_hook ----------------
  window.addEventListener("message", (ev) => {
    const m = ev.data;
    if (ev.source !== window || !m || m.ns !== NS || m.dir !== "page") return;
    if (m.type === "pcm") send({ type: "pcm", stream: m.stream, b64: m.b64 });
    else if (m.type === "remote_count") ui.remoteCount(m.count);
    else if (m.type === "mic_state") {
      if (settings?.followMeetMute !== false && streamOnFlags.mic) {
        if (!m.enabled || m.readyState !== "live") ui.status("info", "Micro đang tắt trong Meet — không dịch giọng bạn");
        else ui.status("recording", "Micro bật lại — đang dịch giọng bạn");
      }
    }
    else if (m.type === "mic_capture") {
      micInfo = { mode: m.mode, note: m.note || "", settings: m.settings || {}, meet: m.meet || {}, at: new Date().toISOString() };
      ui.info(`Micro phụ đề: ${describeMic(micInfo)}`);
    }
    else if (m.type === "error") ui.status("error", `${m.where}: ${m.message}`.slice(0, 140));
    else if (m.type === "audio_state") {
      if (m.state === "running" && audioWaiting) { audioWaiting = false; audioStarted(); }
      else if (m.state === "suspended" && !audioWaiting) { audioWaiting = true; ui.status("warning", "Chạm vào trang một lần để bật âm thanh"); }
    }
    else if (m.type === "audio_ready") {
      audioInfo = `${m.engine}, ${m.sampleRate} Hz`;
      // Chưa có tương tác → chưa mở phiên Soniox (không tốn phí), chờ người dùng chạm vào trang
      audioWaiting = m.state === "suspended";
      if (audioWaiting) ui.status("warning", "Chạm vào trang một lần để bật âm thanh");
      else audioStarted();
    }
  });

  // ---------------- Giao diện ----------------
  const CSS = `
  :host{all:initial}
  *{box-sizing:border-box;font-family:system-ui,'Segoe UI','Malgun Gothic',sans-serif}
  .panel{position:fixed;top:64px;right:10px;width:min(480px,95vw);height:min(46vh,420px);display:flex;flex-direction:column;
    background:rgba(17,24,39,.93);color:#E5E7EB;border-radius:14px;box-shadow:0 8px 30px rgba(0,0,0,.5);z-index:2147483647;overflow:hidden}
  .panel.collapsed{height:auto;width:auto}
  .panel.collapsed .body,.panel.collapsed .foot{display:none}
  .head{display:flex;align-items:center;gap:6px;padding:8px 10px;background:#1F2937;cursor:move;user-select:none;touch-action:none;flex-wrap:wrap}
  .st{min-width:60px}
  .grip{position:absolute;right:0;bottom:0;width:34px;height:34px;cursor:nwse-resize;touch-action:none;z-index:2;
    background:linear-gradient(135deg,transparent 55%,rgba(156,163,175,.75) 55%,rgba(156,163,175,.75) 62%,transparent 62%,transparent 72%,rgba(156,163,175,.75) 72%,rgba(156,163,175,.75) 79%,transparent 79%);
    border-bottom-right-radius:14px}
  .grip.left{right:auto;left:0;cursor:nesw-resize;transform:scaleX(-1);border-bottom-right-radius:14px}
  .grip:active{background-color:rgba(37,99,235,.35)}
  .resizing,.resizing *{user-select:none}
  .dot{font-size:13px}
  .st{flex:1;font-size:13px;color:#9CA3AF;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .lat{font-size:12px;color:#9CA3AF;white-space:nowrap}
  button{min-width:36px;min-height:36px;padding:4px 8px;border:0;border-radius:8px;background:rgba(55,65,81,.7);color:#E5E7EB;font-size:15px;cursor:pointer}
  button:active{background:#4B5563}
  .close:active{background:#DC2626}
  .body{flex:1;overflow-y:auto;overflow-x:hidden;padding:8px 12px;overscroll-behavior:contain;touch-action:pan-y}
  .body::-webkit-scrollbar{width:8px}.body::-webkit-scrollbar-thumb{background:rgba(156,163,175,.5);border-radius:4px}
  .item{margin-bottom:10px}
  .meta{font-size:12px;font-weight:600}
  .src{color:#D1D5DB;white-space:pre-wrap}
  .tgt{font-weight:700;white-space:pre-wrap}
  .ital{color:#B6C1D2;font-style:italic}
  .retry{margin-top:5px;color:#DBEAFE;background:#1E40AF;font-size:14px}
  .retry:disabled{opacity:.65}
  .retranslate{min-width:auto;min-height:auto;padding:1px 6px;margin-left:6px;font-size:11px;border-radius:5px;background:rgba(55,65,81,.55);color:#9CA3AF}
  .retranslate:hover{color:#F9FAFB;background:#2563EB}
  .retranslate:disabled{opacity:.45}
  .hl{color:#F87171;font-weight:700;text-decoration:underline}
  .foot{border-top:1px solid rgba(75,85,99,.6);padding:6px 38px 6px 38px;display:flex;gap:8px;align-items:flex-end}
  .partials{flex:1;font-size:13px;color:#9CA3AF;font-style:italic;min-height:18px;max-height:64px;overflow:hidden}
  .jump{display:none;background:#2563EB;color:#fff;font-size:13px;border-radius:8px}
  .menu{position:fixed;background:#1F2937;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.5);padding:6px;z-index:2147483647;min-width:230px}
  .menu button{display:block;width:100%;text-align:left;background:transparent;font-size:14px;padding:9px 10px;border-radius:6px}
  .menu button:active{background:#374151}
  .menu .sep{height:1px;background:#374151;margin:4px 0}
  .menu .check::before{content:"✓ "}
  .menu .nocheck::before{content:"\\00a0\\00a0\\00a0 "}
  .fab{position:fixed;top:64px;right:10px;width:48px;height:48px;border-radius:50%;background:#1F2937;color:#E5E7EB;
    font-size:20px;z-index:2147483647;box-shadow:0 4px 16px rgba(0,0,0,.5);display:none;align-items:center;justify-content:center}
  `;

  const ui = (() => {
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = CSS;
    shadow.append(style);

    const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

    const panel = el("div", "panel");
    const head = el("div", "head");
    const dot = el("span", "dot", "●");
    const st = el("span", "st", "Đang khởi động...");
    const lat = el("span", "lat", "");
    const btnFontMinus = el("button", null, "A−");
    const btnFontPlus = el("button", null, "A+");
    const btnPause = el("button", null, "⏸");
    const btnCopy = el("button", null, "📋");
    btnCopy.title = "Chép bản dịch tiếng Hàn mới nhất (dán vào chat Meet cho đối tác)";
    const btnMenu = el("button", null, "☰");
    const btnCollapse = el("button", null, "–");
    head.append(dot, st, lat, btnFontMinus, btnFontPlus, btnPause, btnCopy, btnMenu, btnCollapse);

    const body = el("div", "body");
    const foot = el("div", "foot");
    const partialBox = el("div", "partials");
    const jump = el("button", "jump", "⤓ Mới nhất");
    foot.append(partialBox, jump);
    const grip = el("div", "grip");
    const gripLeft = el("div", "grip left");
    grip.title = gripLeft.title = "Kéo để đổi kích thước khung";
    panel.append(head, body, foot, gripLeft, grip);

    const fab = el("button", "fab", "💬");
    fab.title = "Hiện phụ đề";
    shadow.append(panel, fab);

    // ---------- Vị trí và kích thước khung (lưu lại cho lần sau) ----------
    const MIN_W = 280, MIN_H = 150;
    const GEOM_KEY = "overlayGeom";
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

    function setGeom(g, save = true) {
      const w = clamp(Math.round(g.width), MIN_W, Math.max(MIN_W, innerWidth - 8));
      const h = clamp(Math.round(g.height), MIN_H, Math.max(MIN_H, innerHeight - 8));
      const x = clamp(Math.round(g.left), 0, Math.max(0, innerWidth - w));
      const y = clamp(Math.round(g.top), 0, Math.max(0, innerHeight - h));
      Object.assign(panel.style, { left: `${x}px`, top: `${y}px`, right: "auto", width: `${w}px`, height: `${h}px` });
      if (save) {
        try { chrome.storage.local.set({ [GEOM_KEY]: { left: x, top: y, width: w, height: h } }); } catch (_) {}
      }
      if (stick) body.scrollTop = body.scrollHeight;
    }
    const currentGeom = () => {
      const r = panel.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    };
    function resetGeom() {
      panel.style.cssText = panel.style.display === "none" ? "display:none" : "";
      try { chrome.storage.local.remove(GEOM_KEY); } catch (_) {}
    }
    // Các cỡ có sẵn trong menu ☰
    const PRESETS = [
      ["Cỡ nhỏ", () => ({ width: 360, height: 220 })],
      ["Cỡ vừa", () => ({ width: 480, height: 360 })],
      ["Cỡ lớn", () => ({ width: Math.min(760, innerWidth * 0.6), height: innerHeight * 0.55 })],
      ["Dải ngang dưới màn hình", () => ({ width: innerWidth - 24, height: Math.max(180, innerHeight * 0.3), left: 12, top: innerHeight * 0.7 - 12 })],
    ];
    function applyPreset(fn) {
      const cur = currentGeom();
      const p = fn();
      const left = p.left ?? clamp(cur.left + cur.width - p.width, 0, innerWidth - p.width); // giữ mép phải tại chỗ
      const top = p.top ?? cur.top;
      setGeom({ left, top, width: p.width, height: p.height });
    }

    try {
      chrome.storage.local.get(GEOM_KEY).then((d) => { if (d && d[GEOM_KEY]) setGeom(d[GEOM_KEY], false); }).catch(() => {});
    } catch (_) {}
    // Xoay máy tính bảng / đổi cỡ cửa sổ trình duyệt: kéo khung về lại trong màn hình
    addEventListener("resize", () => {
      if (panel.style.width && panel.style.display !== "none") setGeom(currentGeom(), false);
    });

    // Kéo thả bằng thanh tiêu đề (chuột, ngón tay, S-Pen)
    let drag = null;
    head.addEventListener("pointerdown", (e) => {
      if (e.target.tagName === "BUTTON") return;
      const r = panel.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, w: r.width, h: r.height };
      head.setPointerCapture(e.pointerId);
    });
    head.addEventListener("pointermove", (e) => {
      if (!drag) return;
      setGeom({ left: e.clientX - drag.dx, top: e.clientY - drag.dy, width: drag.w, height: drag.h }, false);
    });
    const endDrag = () => { if (drag) { drag = null; setGeom(currentGeom()); } };
    head.addEventListener("pointerup", endDrag);
    head.addEventListener("pointercancel", endDrag);

    // Kéo giãn bằng góc dưới bên phải (◢) hoặc dưới bên trái (◣)
    let rs = null;
    function startResize(e, side) {
      e.preventDefault();
      e.stopPropagation();
      const r = panel.getBoundingClientRect();
      rs = { side, x: e.clientX, y: e.clientY, w: r.width, h: r.height, left: r.left, top: r.top };
      e.currentTarget.setPointerCapture(e.pointerId);
      panel.classList.add("resizing");
    }
    function moveResize(e) {
      if (!rs) return;
      const dy = e.clientY - rs.y;
      const h = clamp(rs.h + dy, MIN_H, innerHeight - rs.top);
      if (rs.side === "right") {
        const w = clamp(rs.w + e.clientX - rs.x, MIN_W, innerWidth - rs.left);
        setGeom({ left: rs.left, top: rs.top, width: w, height: h }, false);
      } else {
        const right = rs.left + rs.w; // giữ mép phải đứng yên
        const w = clamp(rs.w - (e.clientX - rs.x), MIN_W, right);
        setGeom({ left: right - w, top: rs.top, width: w, height: h }, false);
      }
    }
    const endResize = () => { if (rs) { rs = null; panel.classList.remove("resizing"); setGeom(currentGeom()); } };
    for (const [g, side] of [[grip, "right"], [gripLeft, "left"]]) {
      g.addEventListener("pointerdown", (e) => startResize(e, side));
      g.addEventListener("pointermove", moveResize);
      g.addEventListener("pointerup", endResize);
      g.addEventListener("pointercancel", endResize);
    }

    // Ctrl + lăn chuột trên phụ đề = đổi cỡ chữ (máy tính)
    body.addEventListener("wheel", (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      changeFont(e.deltaY < 0 ? +1 : -1);
    }, { passive: false });

    body.addEventListener("scroll", () => {
      stick = body.scrollTop + body.clientHeight >= body.scrollHeight - 8;
      jump.style.display = stick ? "none" : "block";
    });
    jump.addEventListener("click", () => { stick = true; body.scrollTop = body.scrollHeight; jump.style.display = "none"; });

    btnCollapse.addEventListener("click", () => { panel.style.display = "none"; fab.style.display = "flex"; });
    fab.addEventListener("click", () => { fab.style.display = "none"; panel.style.display = "flex"; });
    btnPause.addEventListener("click", () => {
      // Tab này đang không được dịch (tab Meet khác đang dịch) → ▶ = chuyển việc dịch sang tab này
      if (inactive) send({ type: "start", claim: "user" });
      else send({ type: "pause_toggle" });
    });
    btnFontMinus.addEventListener("click", () => changeFont(-1));
    btnFontPlus.addEventListener("click", () => changeFont(+1));
    btnCopy.addEventListener("click", copyLatestKorean);

    async function changeFont(d) {
      if (!settings) return;
      const s = Math.max(9, Math.min(40, settings.fontSource + d));
      const t = Math.max(9, Math.min(44, settings.fontTarget + d));
      settings.fontSource = s; settings.fontTarget = t;
      api.render(); api.renderPartials();
      try {
        const stored = await chrome.storage.local.get("settings");
        const merged = { ...(stored?.settings || settings), fontSource: s, fontTarget: t };
        await chrome.storage.local.set({ settings: merged });
      } catch (_) {}
    }

    async function copyLatestKorean() {
      const last = [...items.values()].filter((i) => i.targetLang === "ko" && i.final && !i.error && i.translatedText).sort((a, b) => b.order - a.order)[0];
      if (!last) { api.status("warning", "Chưa có bản dịch tiếng Hàn nào"); return; }
      try { await navigator.clipboard.writeText(last.translatedText); api.status("recording", "Đã chép — dán vào khung chat Meet"); }
      catch (_) { api.status("warning", "Không chép được (trình duyệt chặn)"); }
    }

    // Menu ☰
    let menuEl = null;
    function onDocPointerDown(e) {
      if (!menuEl) return;
      const path = e.composedPath ? e.composedPath() : [];
      if (!path.includes(menuEl) && !path.includes(btnMenu)) closeMenu();
    }
    function closeMenu() {
      if (!menuEl) return;
      menuEl.remove();
      menuEl = null;
      document.removeEventListener("pointerdown", onDocPointerDown, true);
    }
    btnMenu.addEventListener("click", () => {
      if (!settings) return;
      if (menuEl) { closeMenu(); return; }
      menuEl = el("div", "menu");
      const add = (text, fn, checked = null) => {
        const b = el("button", checked === null ? null : checked ? "check" : "nocheck", text);
        b.addEventListener("click", () => { fn(); closeMenu(); });
        menuEl.append(b);
        return b;
      };
      for (const stream of ["mic", "remote"]) {
        const cfg = settings.streams[stream];
        menuEl.append(el("div", "meta", `${stream === "mic" ? "Micro" : "Người tham gia"} (${cfg.label})`));
        for (const [code, label] of LANGS) {
          add(label, () => { cfg.language = code; send({ type: "set_language", stream, language: code }); }, cfg.language === code);
        }
        add(cfg.enabled ? "Đang bật — bấm để tắt" : "Đang tắt — bấm để bật", () => {
          cfg.enabled = !cfg.enabled;
          send({ type: "set_stream_enabled", stream, enabled: cfg.enabled });
          syncStreamFlags();
        });
        menuEl.append(el("div", "sep"));
      }
      menuEl.append(el("div", "meta", "Kích thước khung (hoặc kéo góc ◣ ◢)"));
      for (const [label, fn] of PRESETS) add(label, () => applyPreset(fn));
      add("Đặt lại vị trí và kích thước", resetGeom);
      menuEl.append(el("div", "sep"));
      add("Xóa phụ đề trên màn hình", () => { items.clear(); api.render(); });
      add("Tải biên bản đối chiếu (.md)", downloadTranscript);
      add(`📊 Tải log benchmark (.jsonl${benchLogs.length ? ` · ${benchLogs.length}` : ""})`, downloadBenchmarkJsonl);
      add("⚙ Cài đặt (key, model, từ khóa, bối cảnh...)", () => send({ type: "open_options" }));
      const r = panel.getBoundingClientRect();
      menuEl.style.maxHeight = `${innerHeight - 16}px`;
      menuEl.style.overflowY = "auto";
      menuEl.style.left = `${clamp(r.right - 250, 8, innerWidth - 258)}px`;
      shadow.append(menuEl);
      const mh = menuEl.getBoundingClientRect().height;
      menuEl.style.top = `${clamp(r.top + 44, 8, innerHeight - mh - 8)}px`;
      document.addEventListener("pointerdown", onDocPointerDown, true);
    });

    function pct(sorted, p) {
      if (!sorted.length) return null;
      return Math.round(sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]);
    }

    function quickStats(allEntries) {
      const entries = allEntries.filter((e) => e.type !== "crosstalk"); // câu bị bỏ không phải lượt dịch
      const ok = entries.filter((e) => !e.error && !(e.flags || []).includes("translation_error"));
      const ttfts = ok.map((e) => e.metrics?.ttftMs).filter((v) => typeof v === "number" && v >= 0).sort((a, b) => a - b);
      const e2es = ok.map((e) => e.metrics?.totalE2eMs).filter((v) => typeof v === "number" && v >= 0).sort((a, b) => a - b);
      const models = [...new Set(entries.map((e) => e.model).filter(Boolean))];
      const numMismatch = entries.filter((e) => (e.flags || []).includes("number_mismatch")).length;
      const incomplete = entries.filter((e) => (e.flags || []).includes("incomplete")).length;
      return {
        total: entries.length,
        succeeded: ok.length,
        failed: entries.length - ok.length,
        models,
        numMismatch,
        incomplete,
        ttftP50: pct(ttfts, 50),
        ttftP95: pct(ttfts, 95),
        e2eP50: pct(e2es, 50),
        e2eP95: pct(e2es, 95),
      };
    }

    function downloadTranscript() {
      // Lấy từ toàn bộ lịch sử (không phải 200 câu đang hiện) — "Xóa phụ đề" cũng không làm mất biên bản
      const ordered = [...history.values()].sort((a, b) => a.order - b.order);
      const lines = [`# Hội thoại & Đối chiếu dịch thuật (${new Date().toLocaleString("vi-VN")})`, ""];
      if (benchLogs.length) {
        const stSummary = quickStats(benchLogs);
        lines.push(
          `- **Tổng lượt dịch:** ${stSummary.total} (thành công ${stSummary.succeeded}, lỗi ${stSummary.failed})`,
          `- **Model đã dùng:** ${stSummary.models.join(", ") || settings?.model || "?"} · **Soniox:** ${settings?.sonioxModel || "stt-rt-v6"}`,
          `- **Micro phụ đề:** ${describeMic(micInfo)}${micInfo?.meet ? ` · (micro Meet: khử vọng ${onOff(micInfo.meet.echoCancellation)}, lọc ồn ${onOff(micInfo.meet.noiseSuppression)})` : ""}`,
          `- **Độ trễ TTFT (p50 / p95):** ${stSummary.ttftP50 ?? "–"} ms / ${stSummary.ttftP95 ?? "–"} ms · **Tổng E2E (p50 / p95):** ${stSummary.e2eP50 ?? "–"} ms / ${stSummary.e2eP95 ?? "–"} ms`,
          `- **Cảnh báo:** lệch số ${stSummary.numMismatch} · câu chưa trọn ${stSummary.incomplete}`,
          "",
          "---",
          "",
        );
      }
      for (const i of ordered) {
        const tag = i.model ? ` [${i.model}${i.totalMs ? ` · ${(i.totalMs / 1000).toFixed(1)}s` : ""}]` : "";
        lines.push(`**${i.speaker}** (${i.sourceLang}${i.targetLang ? "→" + i.targetLang : ""})${tag}: ${i.sourceText}`);
        if (i.final && !i.error && i.translatedText) lines.push(`> ${i.translatedText}`);
        else if (!i.final) lines.push("> _Chưa dịch xong_");
        else if (i.skipped) lines.push(`> _(${i.skipped})_`);
        else if (i.error) lines.push(`> _(Lỗi: ${i.error})_`);
        if (i.flags.length) lines.push(`> _${i.flags.map((f) => BADGES[f]?.[0] || f).join(", ")}_`);
        lines.push("");
      }
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/markdown" }));
      a.download = `hoi-thoai-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.md`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }

    function downloadBenchmarkJsonl() {
      if (!benchLogs.length) {
        api.status("warning", "Chưa có dữ liệu log benchmark nào trong phiên này");
        return;
      }
      const summaryRow = {
        v: 1,
        type: "session_summary",
        sessionId: currentSessionId || null,
        exportedAt: new Date().toISOString(),
        stats: quickStats(benchLogs),
        mic: micInfo,
      };
      const payload = [JSON.stringify(summaryRow), ...benchLogs.map((e) => JSON.stringify(e))].join("\n") + "\n";
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([payload], { type: "application/x-ndjson" }));
      a.download = `kv-benchmark-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.jsonl`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      api.status("info", `Đã tải ${benchLogs.length} bản ghi benchmark (.jsonl)`);
    }

    // Hiển thị
    function spanify(parent, text, spans, cls) {
      if (!spans?.length) { parent.append(text); return; }
      let cur = 0;
      for (const [s, e] of [...spans].sort((a, b) => a[0] - b[0])) {
        if (s < cur) continue;
        parent.append(text.slice(cur, s));
        parent.append(el("span", cls, text.slice(s, e)));
        cur = e;
      }
      parent.append(text.slice(cur));
    }

    let renderTimer = 0;
    const nodes = new Map(); // id -> phần tử đang hiện
    const dirty = new Set(); // id câu cần vẽ lại
    let needFull = true;
    function buildBox(i) {
      const box = el("div", "item");
      box.dataset.order = String(i.order);
      const color = STREAM_COLORS[i.stream] || "#E5E7EB";
      const modelShort = i.model ? ` · ${i.model.replace(/^claude-|-5-5$|^gpt-|^gemini-/g, "")}` : "";
      const meta = el("div", "meta", `${i.speaker} · ${(i.sourceLang || "?").toUpperCase()}${i.targetLang ? " → " + i.targetLang.toUpperCase() : ""}${modelShort}`);
      meta.style.color = color;
      meta.style.fontSize = `${Math.max(10, settings.fontSource - 2)}px`;
      for (const f of i.flags) {
        if (!BADGES[f]) continue;
        const b = el("span", null, ` [${BADGES[f][0]}]`);
        b.style.color = BADGES[f][1];
        meta.append(b);
      }
      if (i.final && !i.flags.includes("translation_error") && !i.flags.includes("unknown_lang")) {
        const rebtn = el("button", "retranslate", "↻");
        rebtn.title = "Dịch lại câu này bằng model hiện tại (lưu cả hai bản vào log benchmark để đối chiếu)";
        rebtn.addEventListener("click", (event) => {
          if (!event.isTrusted || items.get(i.id) !== i) return;
          if (paused || inactive) { api.status("warning", "Bấm ▶ ở tab này rồi dịch lại"); return; }
          if (!port) { api.status("warning", "Đang kết nối lại, vui lòng thử sau"); return; }
          try {
            port.postMessage({ type: "retry_translation", item: i });
            rebtn.disabled = true;
            setTimeout(() => { rebtn.disabled = false; }, 2500);
          } catch { api.status("warning", "Chưa gửi được câu, vui lòng thử lại"); }
        });
        meta.append(rebtn);
      }
      const src = el("div", "src");
      src.style.fontSize = `${settings.fontSource}px`;
      spanify(src, i.sourceText, i.sourceSpans, "hl");
      box.append(meta, src);
      const tgt = el("div", i.translatedText ? "tgt" : "ital");
      tgt.style.fontSize = `${i.translatedText ? settings.fontTarget : settings.fontSource}px`;
      if (i.translatedText) { tgt.style.color = color; tgt.textContent = i.translatedText + (i.final ? "" : " …"); }
      else tgt.textContent = i.final ? `(${i.skipped || i.error || "chưa dịch"})` : i.progress || "Đang dịch…";
      box.append(tgt);
      if (i.final && i.flags.includes("translation_error")) {
        const retry = el("button", "retry", "↻ Dịch lại");
        retry.title = "Dịch lại câu này bằng model đang chọn";
        retry.addEventListener("click", (event) => {
          if (!event.isTrusted || items.get(i.id) !== i) return;
          if (paused || inactive) { api.status("warning", "Bấm ▶ ở tab này rồi dịch lại"); return; }
          if (!port) { api.status("warning", "Đang kết nối lại, vui lòng thử sau"); return; }
          try {
            port.postMessage({ type: "retry_translation", item: i });
            retry.disabled = true;
            setTimeout(() => { retry.disabled = false; }, 2500);
          } catch { api.status("warning", "Chưa gửi được câu, vui lòng thử lại"); }
        });
        box.append(retry);
      }
      return box;
    }
    const api = {
      copyLatestKorean,
      applySettings() { api.render(); api.renderPartials(); },
      lastCode: "",
      status(code, text) { api.lastCode = code; st.textContent = text; dot.style.color = STATUS_COLORS[code] || "#9CA3AF"; },
      // Thông tin phụ (số luồng, đồng hồ phiên) không được đè lên lỗi/cảnh báo đang hiện
      info(text) { if (api.lastCode !== "error" && api.lastCode !== "warning") st.textContent = text; },
      latency(totalMs, claudeMs) {
        lat.textContent = `⏱ ${(totalMs / 1000).toFixed(1)}s`;
        lat.title = `Từ lúc người nói dừng đến khi dịch xong. Riêng bước dịch: ${claudeMs} ms`;
      },
      remoteCount(n) { if (!items.size) api.info(`${n} luồng âm thanh người tham gia`); },
      setPaused(p) { btnPause.textContent = p ? "▶" : "⏸"; if (p) { partials.remote = partials.mic = ""; api.renderPartials(); } },
      // Chỉ vẽ lại những câu vừa đổi (bản dịch streaming cập nhật liên tục) thay vì cả 200 câu
      touch(id) { dirty.add(id); api.scheduleRender(); },
      scheduleRender() { if (!renderTimer) renderTimer = setTimeout(() => { renderTimer = 0; api.flush(); }, 50); },
      flush() {
        if (!settings) return;
        if (needFull) { api.render(); return; }
        for (const id of dirty) {
          const i = items.get(id);
          const old = nodes.get(id);
          if (!i) { old?.remove(); nodes.delete(id); continue; }
          const box = buildBox(i);
          if (old) old.replaceWith(box);
          else {
            // Chèn đúng thứ tự (thường là cuối cùng)
            const last = body.lastElementChild;
            if (!last || Number(last.dataset.order) < i.order) body.append(box);
            else {
              const after = [...body.children].find((c) => Number(c.dataset.order) > i.order);
              body.insertBefore(box, after || null);
            }
          }
          nodes.set(id, box);
        }
        dirty.clear();
        if (stick) body.scrollTop = body.scrollHeight;
      },
      /** Vẽ lại toàn bộ (đổi cỡ chữ, cài đặt, xóa phụ đề). */
      render() {
        if (!settings) { needFull = true; return; }
        needFull = false;
        dirty.clear();
        nodes.clear();
        const ordered = [...items.values()].sort((a, b) => a.order - b.order);
        body.replaceChildren();
        for (const i of ordered) {
          const box = buildBox(i);
          nodes.set(i.id, box);
          body.append(box);
        }
        if (stick) body.scrollTop = body.scrollHeight;
      },
      renderPartials() {
        partialBox.replaceChildren();
        for (const [stream, text] of Object.entries(partials)) {
          if (!text) continue;
          const line = el("div", null);
          line.style.fontSize = `${settings ? settings.fontSource - 1 : 13}px`;
          const who = el("span", null, `🎙 ${settings?.streams[stream].label || stream}: `);
          who.style.color = STREAM_COLORS[stream];
          line.append(who, text.length > 140 ? "…" + text.slice(-140) : text, " …");
          partialBox.append(line);
        }
      },
    };

    const mount = () => (document.body || document.documentElement).append(host);
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
    else mount();
    return api;
  })();

  // ---------------- Nút bắt đầu ----------------
  // Chrome yêu cầu một thao tác của người dùng trước khi AudioContext chạy → nút ▶ Bắt đầu dịch
  function armStart() {
    ui.status("paused", "Chạm vào trang một lần để bắt đầu dịch");
    const once = () => {
      if (started) return;
      started = true;
      const workletUrl = chrome.runtime?.getURL ? chrome.runtime.getURL("worklet.js") : "";
      toPage("init_audio", { workletUrl });
      document.removeEventListener("pointerdown", once, true);
    };
    document.addEventListener("pointerdown", once, true);
    setTimeout(once, 1500); // nếu trang đã có tương tác từ trước (vào họp), thử luôn
  }

  connect();
  armStart();
  // Đồng hồ phiên: hiện "⏱ X phút" khi chưa có câu nào (dùng cho bài kiểm tra 30 phút)
  setInterval(() => {
    toPage("ping");
    const opened = Object.values(sessionOpened).filter(Boolean);
    if (opened.length && !paused && items.size === 0) {
      ui.info(`Đang nghe · phiên ${((Date.now() - Math.min(...opened)) / 60000).toFixed(1)} phút`);
    }
  }, 5000);
})();
