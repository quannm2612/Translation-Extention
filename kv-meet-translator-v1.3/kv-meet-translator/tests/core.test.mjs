import { test } from "node:test";
import assert from "node:assert/strict";
import { SegmentBuilder } from "../core/segment_builder.js";
import { checkNumbers, extractNumbers } from "../core/number_check.js";
import { parseGlossaryCsv, findInText, sttTerms } from "../core/glossary.js";
import { translationDirection, buildSystemPrompt, buildUserMessage } from "../core/prompt.js";
import { parseSonioxMessage, buildStartRequest, isRetryable } from "../core/soniox.js";

const tok = (text, language = null) => ({ text, isFinal: true, language });
const feed = (sb, texts, t0, lang = null) => {
  let now = t0, done = null;
  for (const x of texts) { done = sb.addToken(tok(x, lang), now) || done; now += 0.1; }
  return { now, done };
};

// ---------------- SegmentBuilder ----------------
test("ko: nối token không chèn dấu cách, chốt NGAY khi <end>", () => {
  const sb = new SegmentBuilder({ language: "ko" });
  const { now } = feed(sb, ["안", "녕", "하", "세", "요", ".", " 반", "갑", "습니다", "."], 100);
  const done = sb.addToken(tok("<end>"), now);
  assert.ok(done && !done.isFallback);
  assert.equal(done.text, "안녕하세요. 반갑습니다.");
});

test("ko: dừng ở liên từ thì <end> KHÔNG chốt; abandon chốt với cờ incomplete", () => {
  const sb = new SegmentBuilder({ language: "ko", abandonS: 4 });
  const { now } = feed(sb, ["회의", "는", " 내일", "인데"], 200);
  assert.equal(sb.addToken(tok("<end>"), now), null);
  assert.equal(sb.checkSilence(now + 1), null);           // im lặng 1s: vẫn chờ
  const done = sb.checkSilence(now + 4.2);                 // bỏ dở → gửi đi
  assert.ok(done && done.isFallback && done.text === "회의는 내일인데");
});

test("ko: chưa có <end> → chốt bằng im lặng + đuôi câu", () => {
  const sb = new SegmentBuilder({ language: "ko", silenceS: 0.7 });
  const { now } = feed(sb, ["좋", "아", "요", "."], 300);
  assert.equal(sb.checkSilence(now + 0.3), null);
  const done = sb.checkSilence(now + 0.8);
  assert.ok(done && !done.isFallback && done.text === "좋아요.");
});

test("vi: <end> chốt ngay cả khi không có dấu câu", () => {
  const sb = new SegmentBuilder({ language: "vi" });
  const { now } = feed(sb, ["Tôi", " đồng", " ý"], 400);
  const done = sb.addToken(tok("<end>"), now);
  assert.ok(done && !done.isFallback && done.text === "Tôi đồng ý");
  assert.equal(done.speechEndS, now - 0.1 + 0);
});

test("câu 1 từ: <end> không chốt (minWords), im lặng + dấu câu thì chốt", () => {
  const sb = new SegmentBuilder({ language: "ko", minWords: 2 });
  const { now } = feed(sb, ["네", "."], 500);
  assert.equal(sb.addToken(tok("<end>"), now), null);
  const done = sb.checkSilence(now + 0.8);
  assert.ok(done && done.text === "네.");
});

test("auto: nhãn ngôn ngữ theo đa số token; đổi ngôn ngữ (≥ 3 từ liên tiếp) → chốt câu cũ", () => {
  // v1.4: một từ lạ đơn lẻ (tên riêng) không cắt câu; từ thứ 3 liên tiếp của ngôn ngữ mới mới cắt
  const sb = new SegmentBuilder({ language: "auto" });
  feed(sb, ["회의", "가"], 600, "ko");
  assert.equal(sb.addToken(tok(" Vâng,", "vi"), 601), null);
  assert.equal(sb.addToken(tok(" được", "vi"), 601.1), null);
  const done = sb.addToken(tok(" ạ", "vi"), 601.2);
  assert.ok(done && done.language === "ko" && done.text === "회의가");
  assert.equal(done.speechEndS, 601);
  assert.equal(sb.currentText, "Vâng, được ạ");
  assert.equal(sb.detectedLanguage(), "vi");
});

test("câu quá dài bị cắt với cờ incomplete", () => {
  const sb = new SegmentBuilder({ language: "ko", maxS: 20 });
  let now = 700, done = null;
  for (let i = 0; i < 300 && !done; i++) { done = sb.addToken(tok("말"), now); now += 0.1; }
  assert.ok(done && done.isFallback);
});

test("flush chốt câu dở khi dừng luồng", () => {
  const sb = new SegmentBuilder({ language: "vi" });
  feed(sb, ["Chúng", " ta"], 800);
  const done = sb.flush(801);
  assert.ok(done && done.isFallback && done.text === "Chúng ta");
});

// ---------------- NumberCheck ----------------
test("5천만 ↔ 50 triệu: khớp", () => {
  const r = checkNumbers("예산은 5천만 원이에요", "ko", "Ngân sách là 50 triệu won", "vi");
  assert.ok(r.ok);
});

test("1.000 (vi) ↔ 1,000 (ko): khớp; thiếu số → gắn cờ kèm vị trí", () => {
  assert.ok(checkNumbers("1,000개 주문했어요", "ko", "Đã đặt 1.000 cái", "vi").ok);
  const r = checkNumbers("가격은 3만 5천 원이에요", "ko", "Giá là 30 nghìn won", "vi");
  assert.ok(!r.ok && r.sourceSpans.length >= 1);
});

test("số mơ hồ giữ cả hai cách hiểu: 1.5 trong tiếng Việt", () => {
  const vals = extractNumbers("tăng 1.5 lần", "vi")[0].values.sort((a, b) => a - b);
  assert.deepEqual(vals, [1.5, 15]);
  assert.ok(checkNumbers("1.5배 늘었어요", "ko", "tăng 1.5 lần", "vi").ok);
});

test("phần trăm chỉ so với phần trăm", () => {
  assert.ok(checkNumbers("20% 할인이에요", "ko", "Giảm giá 20%", "vi").ok);
  assert.ok(!checkNumbers("20% 할인이에요", "ko", "Giảm giá 20 nghìn", "vi").ok);
});

// ---------------- Glossary ----------------
test("glossary: parse CSV, khớp Hàn bỏ khoảng trắng, Việt trọn từ", () => {
  const { entries, warnings } = parseGlossaryCsv("ko,vi,ghi_chu\n전력 변환기,bộ biến đổi điện,\nKAIST,KAIST,tên trường\nhỏng_dòng\n");
  assert.equal(entries.length, 2);
  assert.equal(warnings.length, 1);
  assert.equal(findInText(entries, "전력변환기 효율이 좋아요", "ko").length, 1);
  assert.equal(findInText(entries, "Bộ biến đổi điện của KAIST", "vi").length, 2);
  assert.equal(findInText(entries, "KAISTX không phải", "vi").length, 0);
  assert.ok(sttTerms(entries, ["ko", "vi"]).includes("전력 변환기"));
});

// ---------------- Prompt ----------------
test("prompt: hướng dịch, thẻ <text>, văn phong 해요체", () => {
  assert.deepEqual(translationDirection("ko"), ["ko", "vi"]);
  assert.deepEqual(translationDirection("vi"), ["vi", "ko"]);
  assert.throws(() => translationDirection("en"));
  const sys = buildSystemPrompt("vi", "ko", { register: "haeyo", glossary: [{ ko: "회의", vi: "cuộc họp", note: "" }] });
  assert.ok(sys.includes("해요체") && sys.includes("회의 = cuộc họp") && !sys.includes("합니다체"));
  assert.equal(buildUserMessage("xin chào"), "<text>\nxin chào\n</text>");
});

// ---------------- Soniox parse ----------------
test("soniox: <end> là tín hiệu, token nối liền, lỗi phân loại đúng", () => {
  const msg = parseSonioxMessage({ tokens: [
    { text: "안", is_final: true, language: "ko" },
    { text: "녕", is_final: true, language: "ko" },
    { text: "<end>", is_final: true },
    { text: "하세", is_final: false },
  ] });
  assert.equal(msg.finalTokens.map((t) => t.text).join(""), "안녕");
  assert.ok(msg.endpoint);
  assert.equal(msg.partial, "하세");
  const err = parseSonioxMessage({ error_code: 401, error_type: "unauthenticated", error_message: "bad key" });
  assert.ok(err.error && !err.error.retryable);
  assert.ok(isRetryable(429) && isRetryable(500) && !isRetryable(402));
});

test("soniox: gói cấu hình đầu phiên không chứa api_key", () => {
  const req = buildStartRequest({ language: "ko", strict: true });
  assert.equal(req.api_key, undefined);
  assert.deepEqual(req.language_hints, ["ko"]);
  assert.ok(req.language_hints_strict && req.enable_endpoint_detection);
  const auto = buildStartRequest({ language: "auto" });
  assert.deepEqual(auto.language_hints, ["ko", "vi"]);
  assert.ok(auto.enable_language_identification && auto.language_hints_strict === undefined);
});
