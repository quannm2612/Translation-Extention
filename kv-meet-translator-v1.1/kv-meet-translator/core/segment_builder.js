/*
 * SegmentBuilder — chuyển từ bản Windows (Python) sang JavaScript, giữ nguyên các quy tắc:
 *  - Token "<end>" của Soniox = endpoint ngữ nghĩa → chốt câu NGAY, trừ khi câu dừng ở liên từ.
 *  - Token nối liền nhau, KHÔNG chèn dấu cách (token tự mang dấu cách).
 *  - Ngưỡng im lặng chỉ dùng khi chưa có "<end>"; câu bỏ dở gửi đi sau abandonS giây (cờ incomplete).
 *  - Câu dài quá maxS giây bị cắt (cờ incomplete).
 *  - Chế độ "auto": lấy ngôn ngữ theo đa số token; đổi ngôn ngữ giữa chừng → chốt câu cũ.
 * Thời gian tính bằng giây (truyền từ ngoài vào để kiểm thử được).
 */
export const KO_CONNECTORS = ["고", "는데", "은데", "인데", "ㄴ데", "지만", "면서", "라서", "아서", "어서", "니까", "려고", "거나", "는데요", "은데요", "인데요", "구요", "고요"];
const KO_TERMINALS = ["다", "요", "죠", "니다", "세요", "네", "래", "까", "지"];
const PUNCT_END = /[.?!…。？！]\s*$/;

export class SegmentBuilder {
  constructor({ language = "auto", silenceS = 0.7, maxS = 20, abandonS = 4, minWords = 2, stream = "", speaker = "" } = {}) {
    this.language = language;
    this.silenceS = silenceS;
    this.maxS = maxS;
    this.abandonS = abandonS;
    this.minWords = minWords;
    this.stream = stream;
    this.speaker = speaker;
    this._reset();
  }

  _reset() {
    this.text = "";
    this.first = 0;
    this.last = 0;
    this.votes = { ko: 0, vi: 0, other: 0 };
    this.pendingConnector = false;
  }

  get currentText() { return this.text.trim(); }

  detectedLanguage() {
    if (this.language !== "auto") return this.language;
    const { ko, vi } = this.votes;
    if (ko === 0 && vi === 0) return "unknown";
    return ko >= vi ? "ko" : "vi";
  }

  _words() { return this.text.trim().split(/\s+/).filter(Boolean).length; }

  _endsConnector() {
    if (this.detectedLanguage() === "vi") return false;
    const t = this.text.trim().replace(/[.?!…]+$/, "");
    return KO_CONNECTORS.some((c) => t.endsWith(c));
  }

  _hasSentenceEnd() {
    const t = this.text.trim();
    if (PUNCT_END.test(t)) return true;
    if (this.detectedLanguage() === "ko") {
      const bare = t.replace(/[.?!…]+$/, "");
      return KO_TERMINALS.some((e) => bare.endsWith(e)) && !this._endsConnector();
    }
    return false;
  }

  /** Token final từ Soniox. Trả về câu đã chốt hoặc null. */
  addToken(tok, nowS) {
    if (!tok || !tok.isFinal) return null;
    if (tok.text === "<end>") {
      if (!this.currentText) return null;
      if (this._words() >= this.minWords && !this._endsConnector()) return this._finalize(nowS, false);
      this.pendingConnector = true; // dừng ở liên từ / quá ngắn: chờ nói tiếp hoặc abandon
      return null;
    }
    let done = null;
    const lang = tok.language === "ko" || tok.language === "vi" ? tok.language : tok.language ? "other" : null;
    if (this.language === "auto" && this.currentText && (lang === "ko" || lang === "vi")) {
      const cur = this.detectedLanguage();
      if ((cur === "ko" || cur === "vi") && lang !== cur) done = this._finalize(nowS, false); // đổi ngôn ngữ → chốt câu cũ
    }
    if (!this.text) this.first = nowS;
    this.text += tok.text; // nối liền, không thêm dấu cách
    this.last = nowS;
    if (lang) this.votes[lang]++;
    this.pendingConnector = false;
    if (done) return done;
    if (nowS - this.first >= this.maxS) return this._finalize(nowS, true);
    return null;
  }

  /** Gọi định kỳ (~50–200 ms). Trả về câu đã chốt hoặc null. */
  checkSilence(nowS) {
    if (!this.currentText) return null;
    const idle = nowS - this.last;
    if (idle >= this.abandonS) return this._finalize(nowS, true);
    if (idle >= this.silenceS && this._hasSentenceEnd()) return this._finalize(nowS, false);
    return null;
  }

  /** Chốt nốt câu đang dở (khi dừng luồng). */
  flush(nowS) {
    if (!this.currentText) return null;
    return this._finalize(nowS, true);
  }

  _finalize(nowS, fallback) {
    const sentence = {
      text: this.currentText,
      language: this.detectedLanguage(),
      isFallback: fallback,
      stream: this.stream,
      speaker: this.speaker,
      startS: this.first,
      speechEndS: this.last || nowS,
    };
    this._reset();
    return sentence;
  }
}
