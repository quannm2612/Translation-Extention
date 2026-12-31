/*
 * SegmentBuilder — chuyển từ bản Windows (Python) sang JavaScript, giữ nguyên các quy tắc:
 *  - Token "<end>" của Soniox = endpoint ngữ nghĩa → chốt câu NGAY, trừ khi câu dừng ở liên từ.
 *  - Token nối liền nhau, KHÔNG chèn dấu cách (token tự mang dấu cách).
 *  - Ngưỡng im lặng chỉ dùng khi chưa có "<end>"; câu bỏ dở gửi đi sau abandonS giây (cờ incomplete).
 *  - Câu dài quá maxS giây bị cắt (cờ incomplete).
 *  - Chế độ "auto": lấy ngôn ngữ theo đa số token; đổi ngôn ngữ giữa chừng (từ switchWords từ liên tiếp
 *    trở lên) → chốt câu cũ. Một tên riêng/từ mượn ngắn của ngôn ngữ kia KHÔNG cắt câu.
 * Thời gian tính bằng giây (truyền từ ngoài vào để kiểm thử được).
 */
// Liên từ: câu dừng ở đây nghĩa là người nói còn nói tiếp. Các đuôi có "요" (-는데요, -고요, -구요)
// là đuôi KẾT THÚC lịch sự rất hay dùng trong hội thoại → không nằm trong danh sách này.
export const KO_CONNECTORS = [
  "고", "는데", "은데", "인데", "ㄴ데", "지만", "면서", "라서", "아서", "어서", "니까", "려고", "거나",
  "으면", "시면", "다면", "려면", "자면", "거면", "때문에", "더라도", "도록", "자마자", "는데도", "은데도", "인데도", "으며", "고자",
];
// Danh từ hay gặp trong họp có âm cuối "고" — KHÔNG phải liên từ -고 (보고 = báo cáo, 재고 = tồn kho, 로고 = logo...).
// Chỉ dùng khi Soniox đã báo <end>: câu dừng ở các từ này được chốt ngay thay vì chờ 4 giây.
export const KO_GO_NOUNS = [
  "최고", "보고", "재고", "창고", "광고", "참고", "경고", "신고", "원고", "사고", "잔고", "금고",
  "선고", "공고", "출고", "입고", "비고", "초고", "연고", "회고", "예고", "권고", "로고",
];
// Loại bỏ "지" và "네" đơn lẻ không dấu câu để tránh cắt nhầm giữa câu ở danh từ như 에너지, 패키지, 메시지.
export const KO_TERMINALS = ["다", "요", "죠", "니다", "세요", "네요", "군요", "래요", "까요", "지요", "래", "까"];
const PUNCT_END = /[.?!…。？！]\s*$/;

export class SegmentBuilder {
  constructor({ language = "auto", silenceS = 0.7, maxS = 20, abandonS = 4, minWords = 2, switchWords = 3, speakerWords = 2, stream = "", speaker = "" } = {}) {
    this.language = language;
    this.switchWords = switchWords;
    // Diarization thời gian thực hay gán nhầm nhãn cho 1 mảnh token: chỉ coi là đổi người nói khi
    // người mới nói liền ít nhất speakerWords từ (không cắt vụn câu vì 1 nhãn nhiễu)
    this.speakerWords = speakerWords;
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
    this.switch = null; // đoạn ngôn ngữ khác đang theo dõi (chưa chắc là đổi ngôn ngữ thật)
    this.activeSpeaker = null; // nhãn speaker diarization từ Soniox (nếu bật)
    this.spk = null; // người nói mới đang theo dõi (chưa chắc là đổi người thật)
  }

  get currentText() { return this.text.trim(); }

  detectedLanguage() {
    if (this.language !== "auto") return this.language;
    // Khi đang có đoạn lạ chưa xác nhận: ngôn ngữ của câu vẫn là ngôn ngữ phần trước nó
    const { ko, vi } = this.switch ? this.switch.votes : this.votes;
    if (ko === 0 && vi === 0) return "unknown";
    return ko >= vi ? "ko" : "vi";
  }

  _words() { return this.text.trim().split(/\s+/).filter(Boolean).length; }

  _endsConnector() {
    if (this.detectedLanguage() === "vi") return false;
    const t = this.text.trim().replace(/[.?!…]+$/, "");
    const hit = KO_CONNECTORS.filter((c) => t.endsWith(c));
    if (!hit.length) return false;
    // Chỉ khớp mỗi "고" và từ cuối là danh từ trong danh sách → không phải liên từ
    if (hit.every((c) => c === "고") && KO_GO_NOUNS.some((n) => t.endsWith(n))) return false;
    return true;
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
    if (tok.text === "<end>" || tok.text === "<fin>") {
      if (!this.currentText) return null;
      if (this._words() >= this.minWords && !this._endsConnector()) return this._finalize(nowS, false, "endpoint");
      this.pendingConnector = true; // dừng ở liên từ / quá ngắn: chờ nói tiếp hoặc abandon
      return null;
    }

    // Diarization: Soniox báo nhãn người nói khác trên cùng luồng (2 người phía đối tác nói nối nhau).
    // Chưa cắt ngay — chỉ theo dõi; cắt tại chỗ người mới bắt đầu khi họ nói liền đủ speakerWords từ.
    // Token chỉ có dấu câu không mang nhãn (dấu chấm cuối câu không bị đẩy sang câu người sau).
    let speakerCut = null;
    const isPunctOnly = /^[\s.,?!…。？！]+$/.test(tok.text);
    const tokSpeaker = !isPunctOnly && tok.speaker != null && tok.speaker !== "" ? String(tok.speaker) : null;
    if (tokSpeaker) {
      if (!this.activeSpeaker || !this.currentText) { this.activeSpeaker = tokSpeaker; this.spk = null; }
      else if (tokSpeaker === this.activeSpeaker) this.spk = null; // nhãn lạ vừa rồi chỉ là nhiễu
      else if (!this.spk || this.spk.tag !== tokSpeaker) {
        this.spk = { tag: tokSpeaker, pos: this.text.length, at: nowS, votes: { ...this.votes }, words: 0, newVotes: { ko: 0, vi: 0, other: 0 } };
      }
    }

    let done = null;
    const lang = tok.language === "ko" || tok.language === "vi" ? tok.language : tok.language ? "other" : null;
    if (this.language === "auto" && this.currentText && (lang === "ko" || lang === "vi")) {
      const cur = this.detectedLanguage();
      if ((cur === "ko" || cur === "vi") && lang !== cur) {
        // Gặp ngôn ngữ khác: chưa cắt ngay — có thể chỉ là tên riêng (김민수) hay từ mượn
        if (!this.switch) {
          this.switch = { pos: this.text.length, at: nowS, votes: { ...this.votes }, lang, words: 0, newVotes: { ko: 0, vi: 0, other: 0 } };
        }
      } else if (this.switch && lang === cur) {
        this.switch = null; // quay lại ngôn ngữ cũ → đoạn lạ là một phần của câu
      }
    }
    if (!this.text) this.first = nowS;
    this.text += tok.text; // nối liền, không thêm dấu cách
    this.last = nowS;
    if (lang) this.votes[lang]++;
    this.pendingConnector = false;
    const sw = this.switch;
    if (sw) {
      if (lang) sw.newVotes[lang]++;
      if (lang === sw.lang && (/^\s/.test(tok.text) || sw.words === 0)) sw.words++;
      if (sw.words >= this.switchWords) done = this._splitAtSwitch(); // đổi ngôn ngữ thật → chốt câu cũ
    }
    const sp = this.spk;
    if (sp && tokSpeaker === sp.tag) {
      if (lang) sp.newVotes[lang]++;
      if (/^\s/.test(tok.text) || sp.words === 0) sp.words++;
      if (sp.words >= this.speakerWords && !done) speakerCut = this._splitAtSpeaker(); // đổi người nói thật
    }
    if (speakerCut) return speakerCut;
    if (done) return done;
    if (nowS - this.first >= this.maxS) return this._finalize(nowS, true, "max_duration");
    return null;
  }

  /** Chốt phần câu TRƯỚC đoạn ngôn ngữ mới; đoạn mới thành đầu câu tiếp theo. */
  _splitAtSwitch() {
    const sw = this.switch;
    this.switch = null;
    const before = this.text.slice(0, sw.pos).trim();
    if (!before) return null;
    const { ko, vi } = sw.votes;
    const sentence = {
      text: before,
      language: ko === 0 && vi === 0 ? "unknown" : ko >= vi ? "ko" : "vi",
      isFallback: false,
      reason: "lang_switch",
      speakerTag: this.activeSpeaker,
      stream: this.stream,
      speaker: this.speaker,
      startS: this.first,
      speechEndS: sw.at,
    };
    const oldLen = this.text.length;
    this.text = this.text.slice(sw.pos).replace(/^\s+/, "");
    if (this.spk) {
      // Người nói mới bắt đầu trong phần còn lại → dời vị trí; bắt đầu trước đó thì bỏ theo dõi
      const removed = oldLen - this.text.length;
      this.spk = this.spk.pos >= sw.pos ? { ...this.spk, pos: Math.max(0, this.spk.pos - removed) } : null;
    }
    this.first = sw.at;
    this.votes = { ...sw.newVotes };
    this.pendingConnector = false;
    return sentence;
  }

  /** Gọi định kỳ (~50–200 ms). Trả về câu đã chốt hoặc null. */
  /** Cắt câu tại chỗ người nói mới bắt đầu (đã xác nhận đủ speakerWords từ). */
  _splitAtSpeaker() {
    const sp = this.spk;
    this.spk = null;
    this.switch = null;
    const oldSpeaker = this.activeSpeaker;
    this.activeSpeaker = sp.tag;
    const before = this.text.slice(0, sp.pos).trim();
    if (!before) return null;
    const { ko, vi } = sp.votes;
    const sentence = {
      text: before,
      language: this.language !== "auto" ? this.language : ko === 0 && vi === 0 ? "unknown" : ko >= vi ? "ko" : "vi",
      isFallback: false,
      reason: "speaker_change",
      speakerTag: oldSpeaker,
      stream: this.stream,
      speaker: this.speaker,
      startS: this.first,
      speechEndS: sp.at,
    };
    this.text = this.text.slice(sp.pos).replace(/^\s+/, "");
    this.first = sp.at;
    this.votes = { ...sp.newVotes };
    this.pendingConnector = false;
    return sentence;
  }

  checkSilence(nowS) {
    if (!this.currentText) return null;
    const idle = nowS - this.last;
    if (idle >= this.abandonS) return this._finalize(nowS, true, "abandon");
    if (idle >= this.silenceS && this._hasSentenceEnd()) return this._finalize(nowS, false, "silence");
    return null;
  }

  /** Chốt nốt câu đang dở (khi dừng luồng). */
  flush(nowS) {
    if (!this.currentText) return null;
    return this._finalize(nowS, true, "flush");
  }

  _finalize(nowS, fallback, reason = "endpoint") {
    const { ko, vi, other } = this.votes;
    const sentence = {
      text: this.currentText,
      language: this.detectedLanguage(),
      // Ngôn ngữ Soniox nghe ra (có thể khác ngôn ngữ đã đặt cho luồng); null = không rõ
      heardLanguage: ko + vi > other && ko !== vi ? (ko > vi ? "ko" : "vi") : null,
      isFallback: fallback,
      reason,
      speakerTag: this.activeSpeaker,
      stream: this.stream,
      speaker: this.speaker,
      startS: this.first,
      speechEndS: this.last || nowS,
    };
    this._reset();
    return sentence;
  }
}
