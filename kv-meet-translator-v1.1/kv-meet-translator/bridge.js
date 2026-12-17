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
  const STATUS_COLORS = { recording: "#10B981", reconnecting: "#F59E0B", warning: "#F59E0B", overload: "#F59E0B", error: "#EF4444", paused: "#9CA3AF" };
  const BADGES = {
    number_mismatch: ["⚠ Con số không khớp", "#F87171"],
    incomplete: ["Chưa trọn câu", "#FBBF24"],
    unknown_lang: ["Ngôn ngữ không hỗ trợ", "#9CA3AF"],
    translation_error: ["Chưa dịch", "#F87171"],
  };
  const LANGS = [["auto", "Tự động 2 chiều"], ["ko", "Tiếng Hàn"], ["vi", "Tiếng Việt"]];

  let settings = null;
  let paused = false;
  const items = new Map(); // id -> item
  const partials = { remote: "", mic: "" };
  const sessionOpened = {};
  let started = false;
  let stick = true;

  // ---------------- Cổng tới background ----------------
  let port = null;
  const streamOnFlags = { remote: false, mic: false };
  function connect() {
    try { port = chrome.runtime.connect({ name: NS }); } catch (_) { setTimeout(connect, 2000); return; }
    port.onMessage.addListener(onBg);
    port.onDisconnect.addListener(() => {
      port = null;
      setTimeout(() => { connect(); if (started && !paused) send({ type: "start" }); }, 800);
    });
  }
  const send = (m) => { try { port?.postMessage(m); } catch (_) {} };
  const toPage = (type, data = {}) => window.postMessage({ ns: NS, dir: "ext", type, ...data }, "*");

  function onBg(msg) {
    switch (msg.type) {
      case "hello":
        settings = msg.settings;
        paused = msg.paused;
        ui.applySettings();
        ui.setPaused(paused);
        if (!msg.hasKeys.soniox) ui.status("warning", "Chưa có Soniox API key — bấm ☰ → ⚙ Cài đặt");
        else if (!msg.hasKeys.translator) ui.status("warning", `Chưa có API key ${msg.providerName} — bấm ☰ → ⚙ Cài đặt`);
        break;
      case "settings":
        settings = msg.settings;
        ui.applySettings();
        ui.render();
        break;
      case "status":
        ui.status(msg.code, msg.text);
        break;
      case "item": {
        items.set(msg.item.id, msg.item);
        if (items.size > 200) {
          const oldest = [...items.values()].sort((a, b) => a.order - b.order)[0];
          items.delete(oldest.id);
        }
        ui.scheduleRender();
        if (msg.item.final && msg.item.totalMs > 0) ui.latency(msg.item.totalMs, msg.item.latencyMs);
        break;
      }
      case "partial":
        partials[msg.stream] = msg.text || "";
        ui.renderPartials();
        break;
      case "paused":
        paused = msg.paused;
        ui.setPaused(paused);
        if (paused) { for (const s of ["remote", "mic"]) toPage("set_on", { stream: s, on: false }); }
        else syncStreamFlags();
        break;
      case "session":
        sessionOpened[msg.stream] = msg.openedAt;
        break;
      default: break;
    }
  }

  function syncStreamFlags() {
    for (const stream of ["remote", "mic"]) {
      const on = started && !paused && !!settings?.streams[stream].enabled;
      if (on !== streamOnFlags[stream]) { streamOnFlags[stream] = on; toPage("set_on", { stream, on }); }
    }
  }

  // ---------------- Tin từ main_hook ----------------
  window.addEventListener("message", (ev) => {
    const m = ev.data;
    if (ev.source !== window || !m || m.ns !== NS || m.dir !== "page") return;
    if (m.type === "pcm") send({ type: "pcm", stream: m.stream, b64: m.b64 });
    else if (m.type === "level") ui.level(m.stream, m.level);
    else if (m.type === "remote_count") ui.remoteCount(m.count);
    else if (m.type === "error") ui.status("error", `${m.where}: ${m.message}`.slice(0, 140));
    else if (m.type === "audio_ready") {
      ui.status("recording", `Âm thanh sẵn sàng (${m.engine}, ${m.sampleRate} Hz)`);
      syncStreamFlags();
      send({ type: "start" });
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
  .head{display:flex;align-items:center;gap:6px;padding:8px 10px;background:#1F2937;cursor:move;user-select:none;touch-action:none}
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
  .ital{color:#6B7280;font-style:italic}
  .hl{color:#F87171;font-weight:700;text-decoration:underline}
  .foot{border-top:1px solid rgba(75,85,99,.6);padding:6px 10px;display:flex;gap:8px;align-items:flex-end}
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
    panel.append(head, body, foot);

    const fab = el("button", "fab", "💬");
    fab.title = "Hiện phụ đề";
    shadow.append(panel, fab);

    // Kéo thả (Pointer Events: chuột + cảm ứng + S-Pen)
    let drag = null;
    head.addEventListener("pointerdown", (e) => {
      if (e.target.tagName === "BUTTON") return;
      const r = panel.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      head.setPointerCapture(e.pointerId);
    });
    head.addEventListener("pointermove", (e) => {
      if (!drag) return;
      panel.style.left = `${Math.max(0, Math.min(innerWidth - 80, e.clientX - drag.dx))}px`;
      panel.style.top = `${Math.max(0, Math.min(innerHeight - 50, e.clientY - drag.dy))}px`;
      panel.style.right = "auto";
    });
    head.addEventListener("pointerup", () => { drag = null; });
    head.addEventListener("pointercancel", () => { drag = null; });

    body.addEventListener("scroll", () => {
      stick = body.scrollTop + body.clientHeight >= body.scrollHeight - 8;
      jump.style.display = stick ? "none" : "block";
    });
    jump.addEventListener("click", () => { stick = true; body.scrollTop = body.scrollHeight; jump.style.display = "none"; });

    btnCollapse.addEventListener("click", () => { panel.style.display = "none"; fab.style.display = "flex"; });
    fab.addEventListener("click", () => { fab.style.display = "none"; panel.style.display = "flex"; });
    btnPause.addEventListener("click", () => send({ type: "pause_toggle" }));
    btnFontMinus.addEventListener("click", () => changeFont(-1));
    btnFontPlus.addEventListener("click", () => changeFont(+1));
    btnCopy.addEventListener("click", copyLatestKorean);

    function changeFont(d) {
      if (!settings) return;
      const s = Math.max(9, Math.min(40, settings.fontSource + d));
      const t = Math.max(9, Math.min(44, settings.fontTarget + d));
      settings.fontSource = s; settings.fontTarget = t;
      chrome.storage.local.set({ settings });
      api.render(); api.renderPartials();
    }

    async function copyLatestKorean() {
      const last = [...items.values()].filter((i) => i.targetLang === "ko" && i.translatedText).sort((a, b) => b.order - a.order)[0];
      if (!last) { api.status("warning", "Chưa có bản dịch tiếng Hàn nào"); return; }
      try { await navigator.clipboard.writeText(last.translatedText); api.status("recording", "Đã chép — dán vào khung chat Meet"); }
      catch (_) { api.status("warning", "Không chép được (trình duyệt chặn)"); }
    }

    // Menu ☰
    let menuEl = null;
    btnMenu.addEventListener("click", () => {
      if (menuEl) { menuEl.remove(); menuEl = null; return; }
      menuEl = el("div", "menu");
      const add = (text, fn, checked = null) => {
        const b = el("button", checked === null ? null : checked ? "check" : "nocheck", text);
        b.addEventListener("click", () => { fn(); menuEl?.remove(); menuEl = null; });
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
      add("Xóa phụ đề trên màn hình", () => { items.clear(); api.render(); });
      add("Tải biên bản (.md)", downloadTranscript);
      add("⚙ Cài đặt (key, model, từ khóa...)", () => send({ type: "open_options" }));
      const r = panel.getBoundingClientRect();
      menuEl.style.top = `${r.top + 44}px`;
      menuEl.style.left = `${Math.max(8, r.right - 250)}px`;
      shadow.append(menuEl);
    });

    function downloadTranscript() {
      const ordered = [...items.values()].sort((a, b) => a.order - b.order);
      const lines = [`# Hội thoại ${new Date().toLocaleString("vi-VN")}`, ""];
      for (const i of ordered) {
        lines.push(`**${i.speaker}** (${i.sourceLang}${i.targetLang ? "→" + i.targetLang : ""}): ${i.sourceText}`);
        if (i.translatedText) lines.push(`> ${i.translatedText}`);
        if (i.flags.length) lines.push(`> _${i.flags.map((f) => BADGES[f]?.[0] || f).join(", ")}_`);
        lines.push("");
      }
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/markdown" }));
      a.download = `hoi-thoai-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.md`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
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
    const api = {
      applySettings() { api.render(); api.renderPartials(); },
      status(code, text) { st.textContent = text; dot.style.color = STATUS_COLORS[code] || "#9CA3AF"; },
      latency(totalMs, claudeMs) {
        lat.textContent = `⏱ ${(totalMs / 1000).toFixed(1)}s`;
        lat.title = `Từ lúc người nói dừng đến khi dịch xong. Riêng bước dịch: ${claudeMs} ms`;
      },
      level() {},
      remoteCount(n) { if (!items.size) st.textContent = `${n} luồng âm thanh người tham gia`; },
      setPaused(p) { btnPause.textContent = p ? "▶" : "⏸"; if (p) { partials.remote = partials.mic = ""; api.renderPartials(); } },
      scheduleRender() { if (!renderTimer) renderTimer = setTimeout(() => { renderTimer = 0; api.render(); }, 50); },
      render() {
        if (!settings) return;
        const ordered = [...items.values()].sort((a, b) => a.order - b.order);
        body.replaceChildren();
        for (const i of ordered) {
          const box = el("div", "item");
          const color = STREAM_COLORS[i.stream] || "#E5E7EB";
          const meta = el("div", "meta", `${i.speaker} · ${(i.sourceLang || "?").toUpperCase()}${i.targetLang ? " → " + i.targetLang.toUpperCase() : ""}`);
          meta.style.color = color;
          meta.style.fontSize = `${Math.max(10, settings.fontSource - 2)}px`;
          for (const f of i.flags) {
            if (!BADGES[f]) continue;
            const b = el("span", null, ` [${BADGES[f][0]}]`);
            b.style.color = BADGES[f][1];
            meta.append(b);
          }
          const src = el("div", "src");
          src.style.fontSize = `${settings.fontSource}px`;
          spanify(src, i.sourceText, i.sourceSpans, "hl");
          box.append(meta, src);
          const tgt = el("div", i.translatedText ? "tgt" : "ital");
          tgt.style.fontSize = `${i.translatedText ? settings.fontTarget : settings.fontSource}px`;
          if (i.translatedText) { tgt.style.color = color; tgt.textContent = i.translatedText + (i.final ? "" : " …"); }
          else tgt.textContent = i.final ? `(${i.error || "chưa dịch"})` : "đang dịch…";
          box.append(tgt);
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
    ui.status("paused", "Bấm ⏸/▶ hoặc chạm vào trang để bắt đầu dịch");
    const once = () => {
      if (started) return;
      started = true;
      toPage("init_audio");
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
      ui.status("recording", `Đang nghe · phiên ${((Date.now() - Math.min(...opened)) / 60000).toFixed(1)} phút`);
    }
  }, 5000);
})();
