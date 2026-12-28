/*
 * Nhận ra lúc phiên Soniox bị kẹt để mở phiên mới (chuyển từ app KoVi Talk 5.34 / 5.44, đo với Soniox thật):
 *  - SilentGuard: có tiếng nói mà Soniox không ra chữ nào (hay gặp sau đoạn ồn / gió to).
 *  - RepeatGuard: Soniox lặp đi lặp lại một câu và bỏ mất lời nói thật.
 */

/** Độ to của một mẩu PCM 16-bit, 0..1 (0 = dưới -60 dBFS, 1 = 0 dBFS; 0,1 = 6 dB). */
export function pcmLevel(bytes) {
  const n = bytes.byteLength >> 1;
  if (!n) return 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let sum = 0;
  for (let i = 0; i < n; i++) { const s = view.getInt16(i * 2, true); sum += s * s; }
  const rms = Math.sqrt(sum / n);
  if (rms < 1) return 0;
  return Math.min(1, Math.max(0, (20 * Math.log10(rms / 32768) + 60) / 60));
}

/** Cùng một câu `limit` lần liền, câu sau bắt đầu cách câu trước không quá `maxGapMs` → kẹt. */
export class RepeatGuard {
  constructor({ limit = 4, maxGapMs = 1200 } = {}) {
    this.limit = limit;
    this.maxGapMs = maxGapMs;
    this.reset();
  }

  reset() { this.text = ""; this.startMs = null; this.last = ""; this.lastStartMs = 0; this.count = 0; }

  addToken(tok) {
    if (tok.text.trim() && this.startMs == null) this.startMs = Number.isFinite(tok.startMs) ? tok.startMs : null;
    this.text += tok.text;
  }

  /** Gặp dấu hết câu. Trả về câu bị lặp nếu vừa phát hiện kẹt, không thì null. */
  endpoint() {
    const text = this.text.trim();
    const start = this.startMs;
    this.text = "";
    this.startMs = null;
    if (!text || start == null) return null;
    this.count = text === this.last && start - this.lastStartMs <= this.maxGapMs ? this.count + 1 : 1;
    this.last = text;
    this.lastStartMs = start;
    return this.count >= this.limit ? text : null;
  }
}

/** Thời gian tính theo âm thanh đã gửi, không theo đồng hồ. */
export class SilentGuard {
  constructor({
    voiceNeedMs = 4000, windowMs = 15000, // tiếng nói ít nhất chừng này trong cửa sổ gần nhất mà không ra chữ
    firstWaitMs = 10000, maxWaitMs = 60000, // chờ từ chữ cuối cùng; mở lại mà vẫn im thì chờ gấp đôi
    margin = 0.1, minLevel = 0.25, // tiếng nói: to hơn nền 6 dB, tối thiểu -45 dBFS
    loudLevel = 0.5, loudShare = 0.8, loudWaitMs = 20000, // ồn to liên tục: không tách được tiếng nói khỏi nền
  } = {}) {
    Object.assign(this, { voiceNeedMs, windowMs, firstWaitMs, maxWaitMs, margin, minLevel, loudLevel, loudShare, loudWaitMs });
    this.recent = []; // [ms, độ to, có phải tiếng nói]
    this.recentMs = 0;
    this.sinceMs = 0;
    this.waitMs = firstWaitMs;
  }

  /** Soniox vừa ra chữ (hoặc phiên mới vì lý do khác): tính lại từ đầu. */
  words() {
    this.sinceMs = 0;
    this.waitMs = this.firstWaitMs;
    for (const x of this.recent) x[2] = false;
  }

  /** Vừa mở phiên mới vì im: lần sau chờ lâu gấp đôi. */
  restarted() {
    const next = Math.min(this.maxWaitMs, this.waitMs * 2);
    this.words();
    this.waitMs = next;
  }

  /** Thêm một mẩu âm thanh; true = nên mở phiên mới. */
  add(ms, level) {
    const levels = [];
    for (let i = this.recent.length - 1, t = 0; i >= 0 && t < 10000; i--) { t += this.recent[i][0]; levels.push(this.recent[i][1]); }
    levels.sort((a, b) => a - b);
    const floor = levels.length >= 10 ? levels[Math.floor(levels.length * 0.2)] : 1;
    this.recent.push([ms, level, level >= Math.max(this.minLevel, floor + this.margin)]);
    this.recentMs += ms;
    while (this.recentMs - this.recent[0][0] >= this.windowMs) this.recentMs -= this.recent.shift()[0];
    this.sinceMs += ms;
    if (this.sinceMs < this.waitMs) return false;
    const sum = (f) => this.recent.reduce((a, x) => a + (f(x) ? x[0] : 0), 0);
    if (sum((x) => x[2]) >= this.voiceNeedMs) return true;
    if (this.sinceMs < this.loudWaitMs || this.recentMs < this.windowMs) return false;
    return sum((x) => x[1] >= this.loudLevel) >= this.recentMs * this.loudShare;
  }
}
