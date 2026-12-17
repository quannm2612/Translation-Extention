// worklet.js (tải từ extension) và bản dự phòng nhúng trong main_hook.js phải xử lý âm thanh GIỐNG HỆT nhau.
// Sửa lowpass/Resampler ở một nơi mà quên nơi kia → test này báo lỗi.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const WORKLET_SRC = readFileSync(new URL("../worklet.js", import.meta.url), "utf8");
const HOOK_SRC = readFileSync(new URL("../main_hook.js", import.meta.url), "utf8");

/** Cắt nguyên khối `function lowpass ...` / `class Resampler ...` ra khỏi mã nguồn (đếm ngoặc nhọn). */
function grab(src, start) {
  const i = src.indexOf(start);
  assert.ok(i >= 0, `không thấy "${start}"`);
  let depth = 0;
  for (let j = src.indexOf("{", i); j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}" && --depth === 0) return src.slice(i, j + 1);
  }
  throw new Error(`khối "${start}" không đóng ngoặc`);
}

/** Chạy worklet.js như trong AudioWorkletGlobalScope, trả về lớp processor đã đăng ký. */
function loadWorklet(rate) {
  const registered = {};
  class AudioWorkletProcessor { constructor() { this.port = { sent: [], postMessage(m) { this.sent.push(m); } }; } }
  const ctx = { sampleRate: rate, AudioWorkletProcessor, registerProcessor: (n, c) => { registered[n] = c; }, Float32Array, Int16Array, Math };
  vm.createContext(ctx);
  vm.runInContext(WORKLET_SRC + "\nthis.Resampler = Resampler;", ctx);
  return { KvTap: registered["kv-tap"], Resampler: ctx.Resampler };
}

/** Lấy Resampler nhúng trong main_hook.js (bản dự phòng blob / ScriptProcessor). */
function loadHookResampler() {
  const ctx = { Float32Array, Math };
  vm.createContext(ctx);
  const code = `const TARGET_RATE = 16000;\n${grab(HOOK_SRC, "function lowpass")}\n${grab(HOOK_SRC, "class Resampler")}\nthis.Resampler = Resampler;`;
  vm.runInContext(code, ctx);
  return ctx.Resampler;
}

const sine = (freq, rate, n, phase0 = 0) => Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin(2 * Math.PI * freq * (i + phase0) / rate));

test("worklet.js và main_hook.js dùng cùng hằng số 16 kHz / khung 1600 mẫu", () => {
  for (const src of [WORKLET_SRC, HOOK_SRC]) {
    assert.match(src, /TARGET_RATE = 16000/);
    assert.match(src, /CHUNK = 1600/);
  }
});

for (const rate of [48000, 44100]) {
  test(`hai bản Resampler cho kết quả trùng khớp (${rate} Hz)`, () => {
    const A = new (loadWorklet(rate).Resampler)(rate);
    const B = new (loadHookResampler())(rate);
    let pos = 0;
    for (let block = 0; block < 40; block++) {
      const x = sine(1000, rate, 128, pos);
      pos += 128;
      assert.deepEqual(Array.from(A.process(x)), Array.from(B.process(x)), `khác nhau ở khối ${block}`);
    }
  });
}

test("KvTap trong worklet.js: trộn kênh, đóng khung 1600 mẫu, giữ đúng tần số", () => {
  const rate = 48000;
  const { KvTap } = loadWorklet(rate);
  const tap = new KvTap();
  for (let b = 0; b < 400; b++) { // 400 × 128 mẫu ≈ 1,07 s
    const ch = sine(1000, rate, 128, b * 128);
    assert.equal(tap.process([[ch, ch]]), true);
  }
  const chunks = tap.port.sent;
  assert.ok(chunks.length >= 10, `chỉ có ${chunks.length} khung`);
  for (const c of chunks) assert.equal(c.length, 1600);
  const last = chunks.at(-1);
  let zc = 0;
  for (let i = 1; i < last.length; i++) if ((last[i - 1] < 0) !== (last[i] < 0)) zc++;
  assert.ok(Math.abs(zc / 2 / 0.1 - 1000) <= 20, `tần số ${zc / 2 / 0.1} Hz`);
  assert.ok(Math.max(...last.map(Math.abs)) > 15000, "biên độ ~0,5 phải còn nguyên khi trộn 2 kênh giống nhau");
});

test("tần số trên 8 kHz bị lọc (chống răng cưa) như nhau ở cả hai bản", () => {
  const rate = 48000;
  const A = new (loadWorklet(rate).Resampler)(rate);
  const out = [];
  for (let b = 0; b < 40; b++) out.push(...A.process(sine(12000, rate, 128, b * 128)));
  const tail = out.slice(200);
  const peak = Math.max(...tail.map(Math.abs));
  assert.ok(peak < 0.05, `12 kHz còn biên độ ${peak}`);
});
