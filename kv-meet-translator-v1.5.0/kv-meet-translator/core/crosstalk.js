/*
 * Nghe bằng loa: tiếng đối tác từ loa lọt vào micro → bị nghe và dịch lần thứ hai dưới tên "Tôi".
 *
 * Luồng đối tác là âm thanh số lấy thẳng từ Meet nên chỉ có một chiều lọt (loa → micro), và KHÔNG so được độ to
 * giữa hai luồng. Vì vậy chỉ xét câu ở micro, coi là tiếng lọt khi có một trong các dấu hiệu:
 *  1. gần giống câu của đối tác, nói cùng lúc;
 *  2. micro đặt một ngôn ngữ mà Soniox nghe ra ngôn ngữ của đối tác, đúng lúc đối tác đang nói;
 *  3. nhỏ hơn hẳn (9 dB) giọng thường ngày của chính người dùng, đúng lúc đối tác đang nói. Câu rất ngắn thì giữ:
 *     người ta hay đệm khẽ "ừ", "vâng" khi người kia nói.
 * Ngưỡng ở mục 3 là ước lượng, chưa đo trong họp thật → câu bị bỏ vẫn hiện trên màn hình, bấm ↻ để dịch.
 */
const SAME_END_MS = 1000;
const SAME_START_MS = 1500;
const SIMILAR = 0.6;
const QUIETER = 0.15; // 9 dB
const REMOTE_VOICE = 0.25; // -45 dBFS
const LEVEL_KEEP_MS = 40000;
const MIN_BASELINE = 3;

/** Độ giống nhau của hai câu (hệ số Dice trên cặp ký tự, bỏ dấu cách và dấu câu), 0..1. */
export function textSimilarity(a, b) {
  const norm = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const x = norm(a), y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length < 2 || y.length < 2) return 0;
  const counts = new Map();
  for (let i = 0; i < x.length - 1; i++) { const k = x.slice(i, i + 2); counts.set(k, (counts.get(k) || 0) + 1); }
  let common = 0;
  for (let i = 0; i < y.length - 1; i++) {
    const k = y.slice(i, i + 2), c = counts.get(k) || 0;
    if (c > 0) { common++; counts.set(k, c - 1); }
  }
  return (2 * common) / (x.length + y.length - 2);
}

const letters = (s) => String(s || "").replace(/[^\p{L}\p{N}]/gu, "").length;
const isShort = (s) => s.trim().split(/\s+/).length <= 3 && letters(s) <= 15;

export class CrosstalkFilter {
  constructor() { this.reset(); }

  reset() {
    this.levels = { mic: [], remote: [] }; // [ms, độ to]
    this.heard = { mic: [], remote: [] }; // câu vừa chốt ở mỗi luồng
    this.baseline = []; // độ to các câu người dùng nói lúc đối tác im
  }

  noteLevel(stream, atMs, level) {
    const list = this.levels[stream];
    list.push([atMs, level]);
    while (list.length && atMs - list[0][0] > LEVEL_KEEP_MS) list.shift();
  }

  _range(stream, fromMs, toMs) {
    return this.levels[stream].filter(([t]) => t >= fromMs && t <= toMs).map(([, l]) => l);
  }

  /** Độ to lúc đang nói trong khoảng: mức cao thứ 80% (bỏ qua chỗ nghỉ giữa các từ). */
  _speechLevel(stream, fromMs, toMs) {
    const l = this._range(stream, fromMs, toMs).sort((a, b) => a - b);
    return l.length ? l[Math.floor((l.length - 1) * 0.8)] : null;
  }

  _remoteTalking(fromMs, toMs) {
    const l = this._range("remote", fromMs, toMs);
    return l.length > 0 && l.filter((x) => x >= REMOTE_VOICE).length >= l.length * 0.5;
  }

  /**
   * Thêm một câu vừa chốt. Trả về { drop: lý do | null, withdraw: id câu micro đã gửi dịch trước đó | null }.
   * @param s { id, stream, text, startMs, endMs, heardLanguage } — heardLanguage: ngôn ngữ Soniox nghe ra
   * @param langs { mic, remote } ngôn ngữ đã đặt cho mỗi luồng ("auto" = tự nhận)
   */
  add(s, langs) {
    const mine = this.heard[s.stream];
    const near = (o) => Math.abs(o.endMs - s.endMs) <= SAME_END_MS && Math.abs(o.startMs - s.startMs) <= SAME_START_MS;
    const same = (o) => near(o) && letters(s.text) > 2 && textSimilarity(o.text, s.text) >= SIMILAR;
    const out = { drop: null, withdraw: null };
    if (s.stream === "remote") {
      const leak = this.heard.mic.find((o) => !o.dropped && same(o)); // câu ở micro được chốt trước
      if (leak) { leak.dropped = true; out.withdraw = leak.id; }
    } else {
      const from = s.startMs - 1000; // chữ tới sau tiếng khoảng 1 giây
      const talking = this._remoteTalking(from, s.endMs);
      const level = this._speechLevel("mic", from, s.endMs);
      const sorted = [...this.baseline].sort((a, b) => a - b);
      const usual = sorted.length >= MIN_BASELINE ? sorted[Math.floor(sorted.length / 2)] : null;
      if (this.heard.remote.some(same)) out.drop = "same_text";
      else if (talking && langs.mic !== "auto" && s.heardLanguage && s.heardLanguage !== langs.mic && s.heardLanguage === langs.remote) out.drop = "partner_language";
      else if (talking && !isShort(s.text) && level != null && usual != null && usual - level >= QUIETER) out.drop = "quiet";
      else if (level != null && !this._range("remote", from, s.endMs).some((x) => x >= REMOTE_VOICE)) {
        this.baseline.push(level);
        if (this.baseline.length > 10) this.baseline.shift();
      }
    }
    mine.push({ ...s, dropped: !!out.drop });
    if (mine.length > 6) mine.shift();
    return out;
  }
}
