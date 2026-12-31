/*
 * main_hook.js — chạy TRONG trang Meet (world: MAIN), trước mọi script của Meet.
 * Thu 2 nguồn: (1) giọng người tham gia từ RTCPeerConnection, (2) bản sao micro Meet đang dùng.
 * Chuyển về PCM 16 kHz mono 16-bit, khung 100 ms, gửi sang bridge.js.
 *
 * SỬA LỖI MÁY TÍNH BẢNG (T0 báo cáo: bắt được luồng người tham gia nhưng toàn im lặng):
 * trên Chromium, luồng WebRTC từ xa chỉ "chảy" vào Web Audio khi nó đồng thời được gắn vào
 * một thẻ <audio>. Trên máy tính, Meet tự gắn; trên máy tính bảng thì không. Vì vậy mỗi luồng
 * được gắn thêm vào một thẻ <audio> ĐÃ TẮT TIẾNG của extension (không phát ra loa lần hai).
 *
 * Meet bật Trusted Types → không dùng innerHTML/eval.
 */
(() => {
  "use strict";
  if (window.__kvMeet) return;
  window.__kvMeet = true;

  const NS = "kv-meet";
  const TARGET_RATE = 16000;
  const CHUNK = 1600; // 100 ms

  const targetOrigin = () => (window.location?.origin && window.location.origin !== "null" ? window.location.origin : "*");
  const post = (type, data = {}) => {
    try { window.postMessage({ ns: NS, dir: "page", type, ...data }, targetOrigin()); } catch (_) {}
  };

  const state = {
    remote: new Map(), // trackId -> { track, source, sink }
    micOriginal: null, // track micro Meet đang dùng (để biết Meet bật/tắt micro, thiết bị nào)
    micTrack: null, // track extension thu để dịch: micro riêng (mặc định) hoặc bản sao micro của Meet
    micSource: null,
    // "own": tự mở micro riêng, ít xử lý hơn (Meet khử vọng + lọc ồn mạnh khi đang họp làm Soniox nghe kém);
    // "meet": dùng bản sao micro của Meet như các bản trước. Mở micro riêng lỗi → tự quay về "meet".
    micMode: "own",
    micEchoCancel: true, // khử tiếng vọng: cần khi nghe bằng loa; đeo tai nghe thì tắt cho giọng sạch nhất
    micGen: 0,
    origGum: null,
    ctx: null,
    engine: "",
    pipes: {},
    on: { remote: false, mic: false },
    followMute: true, // tắt micro trong Meet → không gửi giọng bạn đi (bản sao micro vẫn thu, nên phải chặn ở đây)
    lastMicState: "",
  };

  // ---------------- Hook nhẹ, KHÔNG thay thế hàm khởi tạo ----------------
  // Bản 1.1 thay hẳn window.RTCPeerConnection bằng một hàm tự viết → hỏng các chỗ Meet dùng
  // `class X extends RTCPeerConnection`, so `.constructor`/`.name`... (nghi gây lỗi chia sẻ màn hình
  // trên Edge). Bản này giữ nguyên RTCPeerConnection gốc, chỉ bọc phương thức trên prototype và
  // trả về ĐÚNG promise gốc.
  const wrapMethod = (proto, name, makeWrapper) => {
    const desc = Object.getOwnPropertyDescriptor(proto, name);
    if (!desc || typeof desc.value !== "function") throw new Error(`không có ${name}`);
    const wrapped = makeWrapper(desc.value);
    try { Object.defineProperty(wrapped, "length", { value: desc.value.length }); } catch (_) {}
    Object.defineProperty(proto, name, { ...desc, value: wrapped });
  };

  // Giọng người tham gia: sự kiện "track" chỉ phát ra trong lúc setRemoteDescription chạy,
  // nên gắn bộ nghe ngay TRƯỚC khi gọi hàm gốc là bắt đủ mọi luồng.
  const watchedPcs = new WeakSet();
  const onTrack = (ev) => {
    try { if (ev.track?.kind === "audio") addRemote(ev.track); } catch (err) { post("error", { where: "track", message: String(err) }); }
  };
  try {
    wrapMethod(window.RTCPeerConnection.prototype, "setRemoteDescription", (orig) => ({
      setRemoteDescription(...args) {
        try {
          if (!watchedPcs.has(this)) { watchedPcs.add(this); this.addEventListener("track", onTrack); }
        } catch (_) {}
        return orig.apply(this, args);
      },
    }).setRemoteDescription);
  } catch (err) { post("error", { where: "hook_rtc", message: String(err) }); }

  // Micro: chỉ lấy luồng micro thật (bỏ qua kiểu chụp màn hình cũ qua chromeMediaSource).
  const isScreenCapture = (c) => {
    const pick = (x) => !!x && typeof x === "object" && !!(x.mandatory?.chromeMediaSource || x.chromeMediaSource);
    return pick(c?.audio) || pick(c?.video);
  };
  try {
    wrapMethod(window.MediaDevices.prototype, "getUserMedia", (orig) => ({
      getUserMedia(...args) {
        if (!state.origGum) state.origGum = (c) => orig.call(navigator.mediaDevices, c);
        const p = orig.apply(this, args);
        if (!isScreenCapture(args[0]) && p && typeof p.then === "function") {
          p.then((stream) => {
            try { stream.getAudioTracks().forEach(setMic); } catch (err) { post("error", { where: "gum", message: String(err) }); }
          }, () => {});
        }
        return p; // trả về promise gốc, không bọc thêm
      },
    }).getUserMedia);
  } catch (err) { post("error", { where: "hook_gum", message: String(err) }); }

  function addRemote(track) {
    if (state.remote.has(track.id)) return;
    // Bản sửa máy tính bảng: gắn luồng vào <audio> tắt tiếng để âm thanh chảy vào Web Audio
    const sink = document.createElement("audio");
    sink.muted = true;
    sink.autoplay = true;
    sink.srcObject = new MediaStream([track]);
    sink.play?.().catch(() => {});
    state.remote.set(track.id, { track, source: null, sink });
    post("remote_count", { count: state.remote.size });
    track.addEventListener("ended", () => {
      const e = state.remote.get(track.id);
      if (e) { try { e.source?.disconnect(); } catch (_) {} try { e.sink.srcObject = null; } catch (_) {} }
      state.remote.delete(track.id);
      post("remote_count", { count: state.remote.size });
    });
    if (state.ctx) connectRemote(track.id);
  }

  function connectRemote(id) {
    const e = state.remote.get(id);
    if (!e || e.source || !state.ctx) return;
    try {
      e.source = state.ctx.createMediaStreamSource(new MediaStream([e.track]));
      e.source.connect(state.pipes.remote.mixer);
    } catch (err) { post("error", { where: "connectRemote", message: String(err) }); }
  }

  function setMic(track) {
    state.micOriginal = track;
    post("mic_found", { label: track.label || "" });
    if (state.ctx && state.on.mic) connectMic();
  }

  const settingsOf = (t) => {
    try {
      const s = t.getSettings ? t.getSettings() : {};
      return { echoCancellation: s.echoCancellation, noiseSuppression: s.noiseSuppression, autoGainControl: s.autoGainControl, sampleRate: s.sampleRate, channelCount: s.channelCount };
    } catch (_) { return {}; }
  };

  function stopMicTrack() {
    state.micGen++;
    state.micConnecting = false;
    try { state.micSource?.disconnect(); } catch (_) {}
    state.micSource = null;
    try { state.micTrack?.stop(); } catch (_) {}
    state.micTrack = null;
  }

  function useMicTrack(track, mode, note = "") {
    state.micTrack = track;
    track.enabled = true;
    state.micSource = state.ctx.createMediaStreamSource(new MediaStream([track]));
    state.micSource.connect(state.pipes.mic.mixer);
    // Chẩn đoán: xử lý âm thanh của micro phụ đề và của micro Meet (để so khi thu âm kém)
    post("mic_capture", { mode, note, settings: settingsOf(track), meet: settingsOf(state.micOriginal) });
  }

  async function connectMic() {
    if (!state.ctx || !state.micOriginal || state.micOriginal.readyState !== "live") return;
    stopMicTrack();
    const gen = state.micGen;
    const original = state.micOriginal;
    if (state.micMode === "own" && state.origGum) {
      state.micConnecting = true;
      try {
        const deviceId = original.getSettings?.().deviceId;
        const stream = await state.origGum({
          audio: {
            ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
            echoCancellation: state.micEchoCancel,
            noiseSuppression: false, // lọc ồn của trình duyệt làm méo/mất âm cuối → nhận dạng kém
            autoGainControl: true,
            channelCount: 1,
          },
          video: false,
        });
        const track = stream.getAudioTracks()[0];
        // Trong lúc chờ: đã tắt micro dịch, đổi chế độ hoặc Meet đổi thiết bị → bỏ track này
        if (gen !== state.micGen || original !== state.micOriginal || !state.on.mic || !track) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        useMicTrack(track, "own");
        return;
      } catch (err) {
        if (gen !== state.micGen) return;
        // Không mở được micro riêng (thiết bị bận, trình duyệt chặn...) → dùng bản sao micro của Meet
        try { useMicTrack(original.clone(), "meet", `fallback: ${err?.name || err}`); } catch (e) { post("error", { where: "connectMic", message: String(e) }); }
        return;
      } finally {
        if (gen === state.micGen) state.micConnecting = false;
      }
    }
    try { useMicTrack(original.clone(), "meet"); } catch (err) { post("error", { where: "connectMic", message: String(err) }); }
  }

  setInterval(() => {
    // AudioContext tạo trước khi người dùng chạm vào trang thì bị trình duyệt giữ ở "suspended":
    // bật lại ngay khi trang đã có tương tác (kể cả khi Meet chưa bao giờ mở micro)
    const activated = !navigator.userActivation || navigator.userActivation.hasBeenActive;
    if (state.ctx && state.ctx.state === "suspended" && activated) state.ctx.resume().catch(() => {});
    const t = state.micOriginal;
    if (!t) return;
    const s = `${t.enabled}|${t.muted}|${t.readyState}`;
    if (s !== state.lastMicState) {
      state.lastMicState = s;
      post("mic_state", { enabled: t.enabled, muted: t.muted, readyState: t.readyState });
    }
    // Meet dừng micro (rời họp, đổi thiết bị) → dừng luôn micro riêng của extension, không giữ micro mở
    if (t.readyState !== "live" && state.micTrack) stopMicTrack();
    if (state.ctx && state.on.mic && t.readyState === "live" && !state.micConnecting && (!state.micTrack || state.micTrack.readyState !== "live")) connectMic();
  }, 500);

  // ---------------- Hạ tần số lấy mẫu (FIR chống răng cưa + nội suy) ----------------
  function lowpass(numTaps, cutoff, rate) {
    const fc = cutoff / rate, taps = new Float32Array(numTaps), mid = (numTaps - 1) / 2;
    let sum = 0;
    for (let i = 0; i < numTaps; i++) {
      const n = i - mid;
      const sinc = n === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * n) / (Math.PI * n);
      taps[i] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (numTaps - 1)));
      sum += taps[i];
    }
    for (let i = 0; i < numTaps; i++) taps[i] /= sum;
    return taps;
  }

  class Resampler {
    constructor(inRate) {
      this.step = inRate / TARGET_RATE;
      this.taps = lowpass(63, 0.45 * TARGET_RATE, inRate);
      this.hist = new Float32Array(this.taps.length - 1);
      this.lastY = 0;
      this.pos = 1;
    }
    process(x) {
      const T = this.taps.length, N = x.length;
      const buf = new Float32Array(this.hist.length + N);
      buf.set(this.hist); buf.set(x, this.hist.length);
      const y = new Float32Array(N);
      for (let i = 0; i < N; i++) { let s = 0; for (let k = 0; k < T; k++) s += buf[i + k] * this.taps[k]; y[i] = s; }
      this.hist = buf.slice(N);
      const z = new Float32Array(N + 1);
      z[0] = this.lastY; z.set(y, 1);
      const out = [];
      while (this.pos + 1 < z.length) {
        const i = Math.floor(this.pos), f = this.pos - i;
        out.push(z[i] + (z[i + 1] - z[i]) * f);
        this.pos += this.step;
      }
      this.pos -= N;
      this.lastY = y[N - 1];
      return out;
    }
  }

  const b64 = (int16) => {
    const bytes = new Uint8Array(int16.buffer);
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };

  // Micro gốc của Meet còn bật? (Meet tắt micro bằng enabled=false hoặc dừng hẳn track)
  function micLiveInMeet() {
    const t = state.micOriginal;
    return !!t && t.enabled !== false && t.readyState === "live";
  }

  /** Một khung PCM 16 kHz (100 ms) đã sẵn sàng → gửi đi nếu luồng đang bật. */
  function sendChunk(stream, int16) {
    if (!state.on[stream]) return;
    if (stream === "mic" && state.followMute && !micLiveInMeet()) return;
    post("pcm", { stream, b64: b64(int16) });
  }

  // Dự phòng khi trình duyệt không có AudioWorklet: hạ tần số lấy mẫu ngay trên luồng chính
  function handleFloat(stream, samples) {
    const p = state.pipes[stream];
    if (!p) return;
    for (const v0 of p.resampler.process(samples)) {
      const v = Math.max(-1, Math.min(1, v0));
      p.pcm[p.fill++] = v < 0 ? v * 0x8000 : v * 0x7fff;
      if (p.fill === CHUNK) {
        sendChunk(stream, p.pcm);
        p.pcm = new Int16Array(CHUNK);
        p.fill = 0;
      }
    }
  }

  // AudioWorklet: trộn kênh + lọc FIR + hạ về 16 kHz + đóng khung 100 ms NGAY trên luồng âm thanh,
  // luồng chính của Meet chỉ nhận 10 khung/giây/luồng (trước đây ~375 tin/giây + lọc FIR trên luồng chính).
  // Dùng lại đúng mã lowpass/Resampler ở trên (Function.toString) để hai đường xử lý giống hệt nhau.
  const WORKLET = [
    `const TARGET_RATE = ${TARGET_RATE}; const CHUNK = ${CHUNK};`,
    lowpass.toString(),
    Resampler.toString(),
    "class KvTap extends AudioWorkletProcessor {",
    "  constructor() { super(); this.rs = new Resampler(sampleRate); this.pcm = new Int16Array(CHUNK); this.fill = 0; }",
    "  process(inputs) {",
    "    const ch = inputs[0];",
    "    if (ch && ch.length && ch[0].length) {",
    "      const n = ch[0].length, x = new Float32Array(n);",
    "      for (let c = 0; c < ch.length; c++) { const d = ch[c]; for (let i = 0; i < n; i++) x[i] += d[i] / ch.length; }",
    "      const y = this.rs.process(x);",
    "      for (let j = 0; j < y.length; j++) {",
    "        const v = Math.max(-1, Math.min(1, y[j]));",
    "        this.pcm[this.fill++] = v < 0 ? v * 0x8000 : v * 0x7fff;",
    "        if (this.fill === CHUNK) { this.port.postMessage(this.pcm, [this.pcm.buffer]); this.pcm = new Int16Array(CHUNK); this.fill = 0; }",
    "      }",
    "    }",
    "    return true;",
    "  }",
    "}",
    "registerProcessor('kv-tap', KvTap);",
  ].join("\n");

  async function loadWorklet(ctx, workletUrl) {
    if (workletUrl) {
      try { await ctx.audioWorklet.addModule(workletUrl); return true; } catch (_) {}
    }
    const blobUrl = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
    try { await ctx.audioWorklet.addModule(blobUrl); return true; }
    catch (_) { return false; }
    finally { URL.revokeObjectURL(blobUrl); }
  }

  async function initAudio(workletUrl = "") {
    if (state.ctx) {
      state.ctx.resume().catch(() => {});
      post("audio_ready", { engine: state.engine, sampleRate: state.ctx.sampleRate, state: state.ctx.state });
      return;
    }
    const ctx = new AudioContext();
    state.ctx = ctx;
    // KHÔNG chờ resume(): chưa có tương tác thì lời hứa này treo đến khi người dùng chạm vào trang.
    // Cứ dựng xong đường âm thanh, báo trạng thái để khung phụ đề nhắc "chạm vào trang".
    ctx.resume().catch(() => {});
    ctx.onstatechange = () => post("audio_state", { state: ctx.state });
    state.engine = (await loadWorklet(ctx, workletUrl)) ? "audioworklet" : "scriptprocessor";
    const silent = ctx.createGain();
    silent.gain.value = 0;
    silent.connect(ctx.destination);
    for (const stream of ["remote", "mic"]) {
      const mixer = ctx.createGain();
      let tap;
      if (state.engine === "audioworklet") {
        tap = new AudioWorkletNode(ctx, "kv-tap");
        tap.port.onmessage = (ev) => sendChunk(stream, ev.data);
      } else {
        tap = ctx.createScriptProcessor(4096, 1, 1);
        tap.onaudioprocess = (ev) => handleFloat(stream, ev.inputBuffer.getChannelData(0).slice());
      }
      mixer.connect(tap);
      tap.connect(silent);
      state.pipes[stream] = { mixer, resampler: new Resampler(ctx.sampleRate), pcm: new Int16Array(CHUNK), fill: 0 };
    }
    for (const id of state.remote.keys()) connectRemote(id);
    post("audio_ready", { engine: state.engine, sampleRate: ctx.sampleRate, state: ctx.state });
  }

  window.addEventListener("message", (ev) => {
    const m = ev.data;
    if (ev.source !== window || !m || m.ns !== NS || m.dir !== "ext") return;
    if (m.type === "init_audio") initAudio(m.workletUrl).catch((err) => post("error", { where: "initAudio", message: String(err) }));
    else if (m.type === "set_on") {
      state.on[m.stream] = !!m.on;
      if (m.stream === "mic") {
        if (m.on) { if (!state.micTrack || state.micTrack.readyState !== "live") connectMic(); }
        else stopMicTrack();
      }
    } else if (m.type === "set_mic_mode") {
      const mode = m.mode === "meet" ? "meet" : "own";
      const ec = m.echoCancellation !== false;
      if (mode !== state.micMode || ec !== state.micEchoCancel) {
        state.micMode = mode;
        state.micEchoCancel = ec;
        if (state.on.mic && state.ctx) connectMic(); // áp dụng ngay
      }
    } else if (m.type === "set_mic_follow") {
      state.followMute = m.follow !== false;
    } else if (m.type === "ping") {
      post("remote_count", { count: state.remote.size });
      if (state.micOriginal) post("mic_found", { label: state.micOriginal.label || "" });
    }
  });

  post("hook_loaded", {});
})();
