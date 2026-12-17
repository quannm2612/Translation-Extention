// Kiểm tra main_hook.js KHÔNG làm thay đổi API WebRTC/getUserMedia mà Meet nhìn thấy
// (nguyên nhân nghi gây lỗi chia sẻ màn hình trên Edge), nhưng vẫn bắt được luồng âm thanh.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const SRC = readFileSync(new URL("../main_hook.js", import.meta.url), "utf8");

function makePage() {
  const posted = [];
  const fakeTrack = (id) => ({ kind: "audio", id, label: "mic", enabled: true, muted: false, readyState: "live", addEventListener() {} });

  class RTCPeerConnection extends EventTarget {
    static generateCertificate() { return "cert"; }
    setRemoteDescription(desc) {
      const ev = new Event("track");
      ev.track = fakeTrack(desc?.trackId || "remote-1");
      this.dispatchEvent(ev);
      return Promise.resolve();
    }
  }
  const gumResults = [];
  class MediaDevices {
    getUserMedia(constraints) {
      const p = Promise.resolve({ getAudioTracks: () => [fakeTrack("mic-1")] });
      gumResults.push(p);
      return p;
    }
  }
  const window = {
    RTCPeerConnection,
    MediaDevices,
    postMessage: (m) => posted.push(m),
    addEventListener() {},
  };
  const ctx = {
    window,
    document: { createElement: () => ({ play: () => Promise.resolve() }) },
    MediaStream: class { constructor(t) { this.t = t; } },
    setInterval: () => 0,
    Event, EventTarget, Promise, Object, Error, WeakSet, Map, Math, String, Float32Array, Int16Array, Uint8Array,
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return { window, posted, gumResults, RTCPeerConnection, MediaDevices };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

test("RTCPeerConnection gốc được giữ nguyên, kế thừa (extends) vẫn đúng", () => {
  const { window, RTCPeerConnection } = makePage();
  assert.equal(window.RTCPeerConnection, RTCPeerConnection);
  assert.equal(window.RTCPeerConnection.generateCertificate(), "cert");
  class Sub extends window.RTCPeerConnection { extra() { return 42; } }
  const s = new Sub();
  assert.ok(s instanceof Sub);
  assert.equal(s.extra(), 42);
  assert.equal(RTCPeerConnection.prototype.setRemoteDescription.name, "setRemoteDescription");
});

test("vẫn bắt được luồng âm thanh người tham gia qua setRemoteDescription (không gắn trùng)", async () => {
  const { window, posted } = makePage();
  const pc = new window.RTCPeerConnection();
  await pc.setRemoteDescription({ trackId: "a" });
  await pc.setRemoteDescription({ trackId: "b" });
  const counts = posted.filter((m) => m.type === "remote_count").map((m) => m.count);
  assert.deepEqual(counts, [1, 2]);
});

test("getUserMedia trả về đúng promise gốc và vẫn nhận micro", async () => {
  const { window, posted, gumResults } = makePage();
  const md = new window.MediaDevices();
  const p = md.getUserMedia({ audio: true });
  assert.equal(p, gumResults[0]);
  await p; await flush();
  assert.ok(posted.some((m) => m.type === "mic_found"));
});

test("getUserMedia kiểu chụp màn hình (chromeMediaSource) không bị coi là micro", async () => {
  const { window, posted } = makePage();
  const md = new window.MediaDevices();
  await md.getUserMedia({ audio: { mandatory: { chromeMediaSource: "desktop" } }, video: { mandatory: { chromeMediaSource: "desktop" } } });
  await flush();
  assert.ok(!posted.some((m) => m.type === "mic_found"));
});
