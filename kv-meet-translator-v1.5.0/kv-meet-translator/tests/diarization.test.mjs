// Diarization thời gian thực của Soniox hay gán nhầm nhãn người nói cho từng mảnh token (nhất là khi bật
// phát hiện điểm dừng). Bộ cắt câu không được cắt vụn câu của MỘT người vì một nhãn nhiễu.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SegmentBuilder } from "../core/segment_builder.js";

function run(sb, toks, { end = true, t0 = 10 } = {}) {
  const out = [];
  let t = t0;
  for (const [text, speaker, language = "ko"] of toks) {
    const s = sb.addToken({ text, isFinal: true, language, speaker }, (t += 0.2));
    if (s) out.push(s);
  }
  if (end) {
    const s = sb.addToken({ text: "<end>", isFinal: true }, (t += 0.2));
    if (s) out.push(s);
  }
  return out;
}

test("1 mảnh token bị gán nhầm người nói giữa câu → vẫn là MỘT câu, giữ nhãn người nói gốc", () => {
  const sb = new SegmentBuilder({ language: "ko" });
  const out = run(sb, [["다음", "1"], [" 주", "1"], ["까지", "1"], [" 보고", "1"], ["서를", "2"], [" 제출", "1"], ["해", "1"], [" 주세요", "1"], [".", "1"]]);
  assert.equal(out.length, 1, out.map((s) => s.text).join(" | "));
  assert.equal(out[0].text, "다음 주까지 보고서를 제출해 주세요.");
  assert.equal(out[0].speakerTag, "1");
});

test("nhãn nhiễu kéo dài 1 từ (nhiều mảnh) rồi quay lại người cũ → không cắt", () => {
  const sb = new SegmentBuilder({ language: "ko" });
  const out = run(sb, [["회의를", "1"], [" 시작", "2"], ["하겠", "2"], ["습니다", "2"], [" 여러분", "1"], [".", "1"]]);
  assert.equal(out.length, 1);
  assert.equal(out[0].text, "회의를 시작하겠습니다 여러분.");
});

test("người thứ hai nói liền ≥ 2 từ → cắt đúng tại chỗ người đó bắt đầu, không mất chữ", () => {
  const sb = new SegmentBuilder({ language: "ko" });
  const out = run(sb, [["예산은", "1"], [" 확정", "1"], ["됐습니다", "1"], [".", "2"], [" 그럼", "2"], [" 일정은", "2"], [" 어떻게", "2"], [" 되나요", "2"], ["?", "2"]]);
  assert.deepEqual(out.map((s) => [s.text, s.speakerTag, s.reason]), [
    ["예산은 확정됐습니다.", "1", "speaker_change"],
    ["그럼 일정은 어떻게 되나요?", "2", "endpoint"],
  ]);
  assert.ok(out[0].speechEndS <= out[1].startS, "câu trước kết thúc trước khi câu sau bắt đầu");
});

test("chế độ tự nhận ngôn ngữ: đổi người nói kèm đổi ngôn ngữ → câu tách đúng ngôn ngữ", () => {
  const sb = new SegmentBuilder({ language: "auto" });
  const out = run(sb, [
    ["감사", "1", "ko"], ["합니다", "1", "ko"], [".", "1", "ko"],
    [" Dạ", "2", "vi"], [" vâng", "2", "vi"], [" ạ", "2", "vi"], [".", "2", "vi"],
  ]);
  assert.deepEqual(out.map((s) => [s.text, s.language, s.speakerTag]), [
    ["감사합니다.", "ko", "1"],
    ["Dạ vâng ạ.", "vi", "2"],
  ]);
});

test("không bật diarization (token không có nhãn) → hành vi cũ giữ nguyên", () => {
  const sb = new SegmentBuilder({ language: "ko" });
  const out = run(sb, [["안녕", null], ["하세요", null], [" 여러분", null], [".", null]]);
  assert.equal(out.length, 1);
  assert.equal(out[0].text, "안녕하세요 여러분.");
  assert.equal(out[0].speakerTag, null);
});
