/*
 * worklet.js — AudioWorkletProcessor chạy ngoài luồng chính của Google Meet.
 * Trộn kênh + lọc FIR chống răng cưa + hạ tần số lấy mẫu về 16 kHz + đóng khung 100 ms (1600 mẫu).
 */
const TARGET_RATE = 16000;
const CHUNK = 1600;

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

class KvTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.rs = new Resampler(sampleRate);
    this.pcm = new Int16Array(CHUNK);
    this.fill = 0;
  }
  process(inputs) {
    const ch = inputs[0];
    if (ch && ch.length && ch[0].length) {
      const n = ch[0].length, x = new Float32Array(n);
      for (let c = 0; c < ch.length; c++) { const d = ch[c]; for (let i = 0; i < n; i++) x[i] += d[i] / ch.length; }
      const y = this.rs.process(x);
      for (let j = 0; j < y.length; j++) {
        const v = Math.max(-1, Math.min(1, y[j]));
        this.pcm[this.fill++] = v < 0 ? v * 0x8000 : v * 0x7fff;
        if (this.fill === CHUNK) {
          this.port.postMessage(this.pcm, [this.pcm.buffer]);
          this.pcm = new Int16Array(CHUNK);
          this.fill = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor("kv-tap", KvTap);
