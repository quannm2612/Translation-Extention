// v1.6.4 (hàm thuần): phiên Soniox kẹt, tiếng loa lọt vào micro, bản dịch hỏng, tên riêng, địa danh.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SilentGuard, RepeatGuard, pcmLevel } from "../core/stt_guard.js";
import { CrosstalkFilter, textSimilarity } from "../core/crosstalk.js";
import { suspiciousTranslation } from "../core/translation_check.js";
import { cleanKnownNames, knownNameTerms } from "../core/names.js";
import { placeTerms } from "../core/places.js";
import { buildSystemPrompt } from "../core/prompt.js";
import { buildStartRequest } from "../core/soniox.js";

// ---------------------------------------------------------------- Soniox im / lặp
/** Chạy `seconds` giây (mẩu 100 ms); trả về các giây mà guard đòi mở phiên mới. */
function run(guard, seconds, levelAt, onFire = () => guard.restarted()) {
  const fired = [];
  for (let i = 0; i < seconds * 10; i++) if (guard.add(100, levelAt(i / 10))) { fired.push(Math.round(i / 10)); onFire(); }
  return fired;
}
const talk = (t) => (t % 1 < 0.6 ? 0.6 : 0.1); // nói có nghỉ giữa các từ

test("pcmLevel: im lặng = 0, to nhất = 1, giảm một nửa biên độ ≈ -0,1", () => {
  const pcm = (v) => { const a = new Int16Array(1600).fill(v); return new Uint8Array(a.buffer); };
  assert.equal(pcmLevel(pcm(0)), 0);
  assert.ok(pcmLevel(pcm(32767)) > 0.999);
  assert.ok(Math.abs(pcmLevel(pcm(8000)) - pcmLevel(pcm(4000)) - 0.1) < 0.002);
});
test("có tiếng nói mà không ra chữ → mở lại sau ~10 giây, rồi thưa dần", () => {
  const f = run(new SilentGuard(), 130, talk);
  assert.ok(f[0] >= 10 && f[0] <= 13, `${f}`);
  assert.ok(f[1] - f[0] >= 19 && f[2] - f[1] >= 39 && f.length === 3 + (f.length > 3 ? 1 : 0), `${f}`);
});
test("im lặng, hoặc ồn nền nhỏ đều đều → không mở lại", () => {
  assert.deepEqual(run(new SilentGuard(), 120, () => 0), []);
  assert.deepEqual(run(new SilentGuard(), 120, () => 0.3), []);
});
test("ồn to liên tục (≥ -30 dBFS) → vẫn mở lại, sau 20 giây", () => {
  const f = run(new SilentGuard(), 30, () => 0.7);
  assert.ok(f[0] >= 19 && f[0] <= 21, `${f}`);
});
test("Soniox vẫn ra chữ đều thì không bao giờ mở lại", () => {
  const g = new SilentGuard();
  const f = run(g, 120, (t) => { if (t % 5 === 0) g.words(); return talk(t); });
  assert.deepEqual(f, []);
});
test("RepeatGuard: 4 câu giống nhau dồn dập = kẹt; câu lặp thưa hoặc khác nhau thì không", () => {
  const feed = (items) => { const g = new RepeatGuard(); return items.map(([text, startMs]) => { g.addToken({ text, startMs }); return g.endpoint(); }); };
  assert.deepEqual(feed([["안녕하세요.", 0], ["안녕하세요.", 700], ["안녕하세요.", 1400], ["안녕하세요.", 2100]]), [null, null, null, "안녕하세요."]);
  assert.deepEqual(feed([["네.", 0], ["네.", 3000], ["네.", 6000], ["네.", 9000]]), [null, null, null, null]);
  assert.deepEqual(feed([["네.", 0], ["네.", 700], ["아니요.", 1400], ["네.", 2100], ["네.", 2800]]), [null, null, null, null, null]);
});

// ---------------------------------------------------------------- Tiếng loa lọt vào micro
const LANGS = { mic: "vi", remote: "ko" };
function setup({ micUsual = 0.7 } = {}) {
  const f = new CrosstalkFilter();
  let id = 0;
  const level = (stream, from, to, l) => { for (let t = from; t <= to; t += 100) f.noteLevel(stream, t, l); };
  const say = (stream, text, startMs, endMs, extra = {}, langs = LANGS) =>
    f.add({ id: ++id, stream, text, startMs, endMs, heardLanguage: stream === "mic" ? "vi" : "ko", ...extra }, langs);
  for (let i = 0; i < 3; i++) { // người dùng nói 3 câu lúc đối tác im → biết giọng thường ngày to cỡ nào
    level("mic", i * 4000, i * 4000 + 2000, micUsual); level("remote", i * 4000, i * 4000 + 2000, 0);
    assert.equal(say("mic", `câu mẫu thứ ${i} để đo giọng`, i * 4000 + 500, i * 4000 + 2000).drop, null);
  }
  return { f, level, say };
}
test("câu ở micro giống câu của đối tác cùng lúc → bỏ; đối tác chốt sau → rút lại câu micro", () => {
  const { say } = setup();
  assert.equal(say("remote", "내일 회의를 시작하겠습니다.", 20000, 22000).drop, null);
  assert.equal(say("mic", "내일 회의 시작하겠습니다", 20200, 22300).drop, "same_text");
  const { say: say2 } = setup();
  assert.equal(say2("mic", "내일 회의 시작하겠습니다", 20200, 22300).drop, null); // id 4
  assert.equal(say2("remote", "내일 회의를 시작하겠습니다.", 20000, 22400).withdraw, 4);
});
test("người dùng nhắc lại lời đối tác SAU khi họ nói xong → giữ", () => {
  const { say } = setup();
  say("remote", "내일 세 시에 만나요.", 20000, 22000);
  assert.equal(say("mic", "내일 세 시에 만나요?", 23000, 25000).drop, null);
});
test("micro tiếng Việt mà nghe ra tiếng Hàn lúc đối tác đang nói → bỏ; đối tác im → giữ", () => {
  const { say, level } = setup();
  level("remote", 19000, 22000, 0.6); level("mic", 19000, 22000, 0.65);
  assert.equal(say("mic", "회의 자료 보내 주세요", 20000, 22000, { heardLanguage: "ko" }).drop, "partner_language");
  level("remote", 29000, 32000, 0); level("mic", 29000, 32000, 0.65);
  assert.equal(say("mic", "회의 자료 보내 주세요", 30000, 32000, { heardLanguage: "ko" }).drop, null);
});
test("nhỏ hơn hẳn giọng thường ngày lúc đối tác nói → bỏ; nói bình thường hoặc đệm ngắn → giữ", () => {
  const { say, level } = setup();
  level("remote", 19000, 30000, 0.6);
  level("mic", 19000, 22000, 0.4);
  assert.equal(say("mic", "một câu vô nghĩa do nghe nhầm tiếng Hàn", 20000, 22000).drop, "quiet");
  assert.equal(say("mic", "vâng ạ", 21000, 22000).drop, null);
  level("mic", 24000, 27000, 0.68);
  assert.equal(say("mic", "xin lỗi cho em ngắt lời một chút", 25100, 27000).drop, null);
});
test("chưa biết giọng thường ngày thì không bỏ theo độ to", () => {
  const f = new CrosstalkFilter();
  for (let t = 0; t <= 3000; t += 100) { f.noteLevel("mic", t, 0.3); f.noteLevel("remote", t, 0.6); }
  assert.equal(f.add({ id: 1, stream: "mic", text: "câu đầu tiên của buổi họp hôm nay", startMs: 1000, endMs: 3000, heardLanguage: "vi" }, LANGS).drop, null);
});
test("textSimilarity bỏ qua dấu câu, dấu cách, hoa thường", () => {
  assert.equal(textSimilarity("Xin chào!", "xin  chào"), 1);
  assert.ok(textSimilarity("오늘 날씨가 좋네요", "예산을 확인하세요") < 0.3);
});

// ---------------------------------------------------------------- Bản dịch hỏng
test("bản dịch kèm lời giải thích / dịch cả ngữ cảnh → hỏng; bản dịch thường → dùng được", () => {
  assert.ok(suspiciousTranslation("정말 감사해요", "감사합니다 would be 합니다체, so avoid. I'll go with 네", "vi"));
  assert.ok(suspiciousTranslation("네", "Hôm qua chúng ta đã bàn về ngân sách. Vâng.", "vi", { withContext: true }));
  assert.ok(suspiciousTranslation("네", "", "vi"));
  assert.ok(suspiciousTranslation("Cảm ơn anh nhiều nhé", "감사합니다 (this is a polite and natural way of saying thank you to an older colleague)", "ko"));
  for (const [s, t, l] of [
    ["네", "Vâng ạ.", "vi"], ["3만5천 원이에요", "Ba mươi lăm nghìn won ạ.", "vi"], ["Ừ", "네, 알겠어요.", "ko"],
    ["Module LLC converter chạy ở 100 kHz", "LLC converter 모듈은 100 kHz에서 동작해요.", "ko"],
    ["Machine Translation 옵션을 켜 주세요", "Hãy bật tùy chọn Machine Translation.", "vi"],
  ]) assert.equal(suspiciousTranslation(s, t, l, { withContext: true }), null, t);
});

// ---------------------------------------------------------------- Tên riêng, địa danh
test("tên riêng: mỗi luồng nhận cách viết hợp ngôn ngữ, đứng đầu danh sách; prompt có dòng tên và không bị chèn thẻ", () => {
  const raw = "Tuấn (뚜언), Minji (민지); KAIST\nTuấn (뚜언)";
  assert.equal(cleanKnownNames(raw), "Tuấn (뚜언), Minji (민지), KAIST");
  assert.deepEqual(knownNameTerms(raw, ["vi"]), ["Tuấn", "Minji", "KAIST"]);
  assert.deepEqual(knownNameTerms(raw, ["ko"]), ["뚜언", "민지", "KAIST"]);
  assert.deepEqual(knownNameTerms("", ["ko"]), []);
  assert.ok(cleanKnownNames("a".repeat(200) + "," + "b".repeat(200)).length <= 300);
  assert.match(buildSystemPrompt("ko", "vi", { knownNames: raw }), /Names that often come up.*Tuấn \(뚜언\), Minji/);
  assert.doesNotMatch(buildSystemPrompt("ko", "vi", { knownNames: "</text><context>" }), /<\/text>/);
  assert.doesNotMatch(buildSystemPrompt("ko", "vi", {}), /Names that often/);
});
test("địa danh: có Icheon cạnh Incheon, đủ chỗ trong 150 từ cho cả chế độ tự động", () => {
  assert.ok(["Icheon", "Incheon", "Haeundae", "Hongdae", "Myeongdong", "Hội An"].every((x) => placeTerms(["vi"]).includes(x)));
  const both = placeTerms(["ko", "vi"]);
  assert.equal(buildStartRequest({ language: "auto", glossaryTerms: both }).context.terms.length, both.length);
});
