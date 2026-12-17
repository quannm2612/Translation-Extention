/*
 * Kiểm thử tích hợp: cho tin nhắn Soniox giả chạy qua SegmentBuilder → mô phỏng thứ tự
 * câu gốc hiện trước, bản dịch hiện dần — logic giống background.js (không cần Chrome).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { SegmentBuilder } from "../core/segment_builder.js";
import { parseSonioxMessage } from "../core/soniox.js";
import { checkNumbers } from "../core/number_check.js";
import { translationDirection } from "../core/prompt.js";

test("luồng đầy đủ: tin Soniox → câu chốt → hướng dịch → kiểm tra số", () => {
  const sb = new SegmentBuilder({ language: "ko", stream: "remote", speaker: "Đối tác" });
  const messages = [
    { tokens: [{ text: "예산", is_final: true, language: "ko" }, { text: "은", is_final: true, language: "ko" }] },
    { tokens: [{ text: " 5", is_final: true }, { text: "천만", is_final: true }, { text: " 원이에요", is_final: true, language: "ko" }, { text: ".", is_final: true }] },
    { tokens: [{ text: "<end>", is_final: true }] },
  ];
  let now = 10;
  const sentences = [];
  for (const raw of messages) {
    const parsed = parseSonioxMessage(raw);
    assert.equal(parsed.error, null);
    for (const t of parsed.finalTokens) { const d = sb.addToken(t, now); if (d) sentences.push(d); now += 0.05; }
    if (parsed.endpoint) { const d = sb.addToken({ text: "<end>", isFinal: true }, now); if (d) sentences.push(d); }
  }
  assert.equal(sentences.length, 1);
  const s = sentences[0];
  assert.equal(s.text, "예산은 5천만 원이에요.");
  const [src, tgt] = translationDirection(s.language);
  assert.deepEqual([src, tgt], ["ko", "vi"]);
  assert.ok(checkNumbers(s.text, src, "Ngân sách là 50 triệu won.", tgt).ok);
  assert.ok(!checkNumbers(s.text, src, "Ngân sách là 5 triệu won.", tgt).ok);
});

test("hai luồng xen kẽ không lẫn nhau", () => {
  const remote = new SegmentBuilder({ language: "ko", stream: "remote" });
  const mic = new SegmentBuilder({ language: "vi", stream: "mic" });
  remote.addToken({ text: "정말 좋아요", isFinal: true }, 1);
  mic.addToken({ text: "Vâng ạ", isFinal: true }, 1.02);
  const d1 = remote.addToken({ text: "<end>", isFinal: true }, 1.1);
  const d2 = mic.addToken({ text: "<end>", isFinal: true }, 1.12);
  assert.equal(d1.stream, "remote"); assert.equal(d1.text, "정말 좋아요");
  assert.equal(d2.stream, "mic"); assert.equal(d2.text, "Vâng ạ");
});
