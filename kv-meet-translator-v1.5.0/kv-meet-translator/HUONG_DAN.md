# KV Meet Translator — Dịch họp Hàn–Việt cho Google Meet (v1.6.4)

**Có gì mới ở v1.6.4**
- **Soniox bị kẹt thì tự mở phiên mới:** khi có tiếng nói mà khoảng 10 giây không ra chữ nào, hoặc khi Soniox lặp mãi một câu.
  Vẫn im thì thử lại sau 20, 40 rồi 60 giây một lần.
- **Ô "Tên người, nơi hay nhắc tới":** ghi cả hai cách viết, ví dụ `Tuấn (뚜언), Minji (민지)`. Gửi cho Soniox và model dịch.
  Chỉ ghi tên; ghi thêm chủ đề dễ làm các câu khác bị dịch lệch theo chủ đề đó.
- **Model dự phòng (mặc định không dùng):** câu nào model chính báo lỗi, quá 4 giây chưa ra chữ hoặc trả bản dịch hỏng thì
  gửi sang model dự phòng. Cần có API key của hãng đó; nên chọn hãng khác với model chính.
- **Chặn bản dịch hỏng:** model kèm lời giải thích hoặc dịch luôn cả câu trước thì được dịch lại. Dịch lại vẫn hỏng thì hiện
  với nhãn "Bản dịch có thể sai".
- **Nghe bằng loa không bị dịch hai lần:** tiếng đối tác lọt vào micro không được dịch nữa. Câu bị bỏ vẫn hiện với nhãn
  "Tiếng loa lọt vào micro"; nếu thật ra là bạn nói thì bấm ↻. Bỏ nhầm nhiều thì tắt trong Cài đặt.
- **Thêm địa danh có sẵn:** Icheon, Haeundae, Hongdae, Myeongdong, Itaewon, Gangneung, Hội An, Phú Quốc, Sài Gòn…

**Có gì mới ở v1.6.3**
- **Claude dịch không "suy nghĩ" trước:** Haiku 5.5 mặc định có thể suy nghĩ rồi mới trả lời, làm chữ đầu hiện chậm.
  Nay tắt hẳn ở Haiku 5.5, Sonnet 5, Sonnet 5.5; Opus 5.5 và các đời mới hơn không tắt được nên đặt mức thấp nhất.
- **Ngữ cảnh dài hơn:** gửi kèm tối đa 12 câu trong 3 phút gần nhất (trước là 4), chỉ câu gốc, không kèm bản dịch cũ,
  để một câu dịch sai không kéo sai các câu sau. Nên điền ô **Tôi xưng là** / **Tôi gọi đối tác là** để xưng hô nhất quán.
- **Soniox bận thì nối lại giãn dần** (1, 2, 4… tối đa 30 giây) thay vì mỗi giây một lần; âm thanh chưa được nghe
  (tối đa 10 giây gần nhất) được gửi lại.
- **Sửa dấu hết câu bị hỏng của Soniox:** câu được chốt ngay, không dính ký tự lạ.
- **Bớt báo nhầm "sai số":** "2개" → "hai cái", "2 máy" → "두 기기", "1 triệu 322.400" → "132만 2,400" không còn bị tô đỏ.

**Có gì mới ở v1.6.2**
- **Thu âm micro rõ hơn khi đang họp:** trước đây extension dùng bản sao micro của Meet. Khi đã vào họp,
  micro này bị khử tiếng vọng và lọc ồn mạnh (giọng bị nén, méo, mất âm cuối) nên Soniox nghe kém hơn hẳn lúc
  chưa vào họp. Nay extension mở **micro riêng cho phụ đề**: tắt lọc ồn, tự chỉnh âm lượng, khử tiếng vọng tùy chọn.
  - Đeo tai nghe: vào Cài đặt, **tắt "Khử tiếng vọng"** để giọng rõ nhất.
  - Nghe bằng loa: giữ "Khử tiếng vọng" bật để giọng đối tác không lọt vào micro.
  - Không mở được micro riêng thì tự dùng micro của Meet. Có thể chọn lại "Dùng chung micro của Meet" trong Cài đặt.
  - Thanh trạng thái và đầu biên bản .md ghi rõ micro đang dùng (khử vọng / lọc ồn bật hay tắt) để đối chiếu.
- **Địa danh Hàn – Việt có sẵn cho Soniox:** Seoul, Busan, Daejeon, Incheon, Hàn Quốc, Hà Nội, Đà Nẵng, KAIST…
  được gửi sẵn (sau từ khóa của bạn) để nhận dạng giọng nói viết đúng tên. Tên khác: thêm vào ô Từ khóa,
  ví dụ `서울,Seoul`.
- **Xưng hô anh/em:** thêm ô **Tôi xưng là** và **Tôi gọi đối tác là** (ví dụ: anh – em). Khi đó "Em ăn cơm chưa?"
  được dịch là hỏi đối tác (밥 먹었어요?), không còn thành "tôi ăn cơm chưa", và câu tiếng Hàn của đối tác được dịch
  sang tiếng Việt với "em" (đối tác) – "anh" (bạn). Để trống thì model tự suy theo câu: câu hỏi về việc của người
  nghe thì anh/em là "bạn".

**Có gì mới ở v1.6.1**
- **Sửa lỗi tách người nói cắt vụn câu:** Soniox đôi khi gán nhầm người nói cho một mảnh chữ giữa câu
  (ví dụ `다음 주까지 보고` / `서를` / `제출해 주세요.`), làm một câu bị dịch thành 3 mẩu rời. Nay câu chỉ được
  tách khi người mới nói liền **từ 2 từ trở lên**. Tách người nói **mặc định tắt**; chỉ bật khi phía đối tác
  có từ 2 người nói trở lên.
- **Log benchmark không còn tự lưu nội dung họp xuống máy:** log vẫn ghi trong tab Meet (☰ → 📊 để tải).
  Muốn có bản dự phòng 500 câu gần nhất trong trang Cài đặt, bật **Lưu dự phòng 500 câu gần nhất vào
  trình duyệt**. Khi bật, log được ghi 15 giây một lần và khi tạm dừng hoặc đóng tab, thay vì 1,2 giây một lần.
- Hướng dẫn: sửa phần dữ liệu gửi cho từng hãng và phần phím tắt cho đúng với bản hiện tại.

**Có gì mới ở v1.6.0 (Tối ưu độ chính xác, tốc độ & hệ thống log Benchmark)**
- **Đưa từ vựng & bối cảnh thẳng vào Soniox STT (`stt-rt-v6` `context`):** danh sách Từ khóa CSV (tối đa 150 từ, hỗ trợ cả ô bọc trong `"..."`) và ô **Bối cảnh cuộc họp & Quan hệ xưng hô** nay được gửi đồng thời vào Soniox STT (`context.terms` + `context.text`) và model dịch → giảm mạnh lỗi nghe nhầm tên riêng, thuật ngữ kỹ thuật, Konglish và loạn đại từ xưng hô (ví dụ *Thầy – em* trong họp nghiên cứu).
- **Tùy chọn họp kỹ thuật chêm tiếng Anh & tách nhiều người nói:** trong Cài đặt có thêm mục tắt ép cứng 1 ngôn ngữ (*Họp kỹ thuật có chêm tiếng Anh*) để Soniox không phiên âm cưỡng bức từ tiếng Anh sang Hangul sai nghĩa, và tùy chọn **Speaker Diarization** tách câu khi ≥ 2 người phía đối tác nói nối tiếp nhau (`Đối tác #1`, `Đối tác #2`; từ v1.6.1 mặc định tắt).
- **Ngữ cảnh hội thoại 2 chiều Just-In-Time (từ v1.6.3: 12 câu gốc trong 3 phút gần nhất):** gộp cả câu của Đối tác và Tôi theo đúng trình tự thời gian, chụp ngay thời điểm gửi yêu cầu dịch để câu trả lời ngắn luôn thấy câu hỏi trước đó mà không làm chậm tốc độ.
- **Cắt câu tiếng Hàn SOV & kiểm tra số chính xác hơn:** không cắt nhầm danh từ kết thúc bằng `지`/`네` (`에너지`, `패키지`, `메시지`) khi người nói ngập ngừng; giữ liền mệnh đề điều kiện/nguyên nhân (`-보시면`, `-있으면`, `-때문에`, `-더라도`, `-도록`); hiểu các cách viết tự nhiên không kèm chữ số `1` như `천만 원`, `만원`, `một triệu`, `nửa triệu`.
- **Ghi log đối chiếu & Benchmark (`.jsonl` + `.md`) + Dịch lại A/B bất kỳ câu nào:**
  - Mỗi câu hoàn tất có nút nhỏ **`↻`** cạnh nhãn người nói: bạn có thể đổi model trong Cài đặt rồi bấm `↻` trên bất kỳ câu nào để dịch lại và lưu **cả hai bản dịch** vào log.
  - Bấm `☰ → 📊 Tải log benchmark (.jsonl)` trong Meet (hoặc, nếu đã bật *Lưu dự phòng*, tải 500 câu gần nhất ngay trong trang **Cài đặt** kể cả khi đã lỡ đóng tab Meet). File `.jsonl` ghi đủ `ttftMs` (thời gian hiện chữ đầu), `llmLatencyMs`, `endpointDelayMs`, `queueWaitMs`, `totalE2eMs`, lý do chốt câu, ngữ cảnh và từ khóa khớp (không bao giờ lưu API key).
  - Công cụ tổng hợp báo cáo CLI: chạy `node tools/benchmark_report.mjs <file.jsonl>` để xuất bảng so sánh p50/p95 giữa các model và danh sách cặp câu A/B cần đối chiếu.
- **Chuẩn Chrome Extension Manifest V3 mới nhất:** bộ biểu tượng `16/48/128`, bấm biểu tượng trên thanh công cụ mở thẳng Cài đặt kèm huy hiệu trạng thái (`ON` / `||` / `!`), phím tắt **`Alt+Shift+P`** (tạm dừng/tiếp tục) và **`Alt+Shift+C`** (chép câu tiếng Hàn mới nhất) — chỉ chạy khi cửa sổ trình duyệt đang được chọn; nếu bấm không có tác dụng, mở `edge://extensions/shortcuts` (Chrome: `chrome://extensions/shortcuts`) để gán phím, CSP chặt và cho phép tự nhập mã model LLM mới.

**Bắt đầu với Gemini (từ v1.5.0)**

1. Tải biên bản đang cần giữ trước khi cập nhật. Nếu dùng Load unpacked, tắt bản cũ để tránh chạy hai bản cùng lúc. Khi đổi thư mục cài đặt, trình duyệt có thể coi đây là extension mới và yêu cầu nhập lại key.
2. Tải lại tab Meet sau khi cập nhật. Mở **☰ → Cài đặt**. Kiểm tra key Soniox, nhập [Gemini API key](https://aistudio.google.com/apikey), chọn **Gemini 3.8 Flash** ở mục Model dịch và bấm **Lưu**. Nếu đang tạm dừng, bấm ▶.
3. Thử nói một câu ngắn, ví dụ “Hôm nay chúng ta họp lúc ba giờ”. Có thể đổi lại Claude hoặc GPT trong Cài đặt.

Dữ liệu gửi đi: Soniox nhận âm thanh, toàn bộ danh sách từ khóa, ô *Tên người, nơi hay nhắc tới* và ô *Bối cảnh cuộc họp*. Chỉ hãng dịch được chọn nhận câu cần dịch, các từ khóa có trong câu, ô *Tên người, nơi hay nhắc tới*, ô *Bối cảnh cuộc họp* và tối đa 12 câu gốc trong 3 phút gần nhất của **cả hai bên** làm ngữ cảnh. Chỉ đổi sang hãng khác khi bạn đã chọn *Model dự phòng*: câu nào phải dùng dự phòng thì hãng đó cũng nhận đúng các dữ liệu trên. Câu đã xếp hàng tiếp tục dùng model đã chọn khi chốt câu.

**Khi nghe được nhưng chưa thấy bản dịch**

- Nếu chữ tạm ở dòng 🎙 đứng yên 5 giây, extension yêu cầu Soniox [chốt câu](https://soniox.com/docs/stt/rt/manual-finalization) một lần. Chỉ chữ đã được Soniox xác nhận mới chuyển sang khâu dịch.
- Mỗi lần thử có giới hạn 10 giây chờ chữ và 30 giây tổng cộng. Khi gặp lỗi tạm thời, phản hồi trống hoặc bị ngắt, extension tự thử lại một lần và nhường chỗ cho câu tiếp theo trong lúc chờ. Câu xếp hàng quá 30 giây hiện lỗi.
- Bấm **↻ Dịch lại** ngay dưới câu lỗi để dịch riêng câu đó với model đang chọn. Kết quả thay vào đúng dòng cũ. Thao tác này gửi lại văn bản và có thể phát sinh phí. Nếu thấy lỗi key, sửa trong Cài đặt rồi bấm ▶ trước.
- Khi bấm ⏸, yêu cầu đang chạy bị hủy và hàng đợi dừng. Nhà cung cấp vẫn có thể tính phí phần đã nhận. Bản dịch dở không đưa vào biên bản hoặc nút chép.

**Có gì mới ở v1.4.2**
- Sửa lỗi "đứng bản dịch": vẫn nhận giọng nói, câu gốc vẫn hiện nhưng bản dịch mãi "đang dịch…".
  Nguyên nhân là yêu cầu dịch bị treo (mạng chập chờn, máy chủ không trả lời) mà không có giới hạn
  thời gian, chỉ cần 3 câu treo là cả hàng đợi đứng. Nay: 10 s không có dữ liệu (hoặc 30 s cho một câu)
  thì bỏ và thử lại 1 lần; vẫn không được thì câu đó hiện lỗi "Máy chủ dịch không phản hồi", các câu sau
  dịch bình thường.
- Nếu phần nền của extension bị trình duyệt khởi động lại giữa chừng, câu đang dịch dở hiện
  "(bị gián đoạn, chưa dịch)" thay vì treo mãi.

**Có gì mới ở v1.4.1**
- Đổi ngôn ngữ trong trang Cài đặt là áp dụng ngay cho phiên đang dịch (trước đây phải tải lại Meet).
- Chuyển sang tab Meet khác khi một câu đang dịch dở: câu đó vẫn hiện ở tab cũ, không lẫn sang tab mới.
- Bộ xử lý âm thanh nạp từ file của extension (`worklet.js`), có phương án dự phòng nếu không nạp được.
- Menu ☰ tự đóng khi chạm ra ngoài; đổi cỡ chữ A−/A+ không ghi đè cài đặt vừa lưu ở trang Cài đặt.
- Nếu trình duyệt chưa cho phát âm thanh, khung phụ đề hiện "Chạm vào trang một lần để bật âm thanh"
  và chỉ mở phiên Soniox sau khi bạn chạm (không tốn phí lúc chờ).

**Có gì mới ở v1.4**
- Dịch có ngữ cảnh: mỗi câu được gửi kèm 2 câu ngay trước của cùng người nói, nên chủ ngữ bị lược
  (rất hay gặp trong tiếng Hàn) và đại từ được dịch đúng hơn.
- Mở Meet ở nhiều tab: chỉ một tab được dịch (tab mới mở). Tab kia hiện "Đang dịch ở một tab Meet
  khác — bấm ▶ để dịch ở tab này".
- Âm thanh xử lý bằng AudioWorklet (ngoài luồng chính của Meet) → Meet đỡ giật, nhất là trên máy tính bảng.
- Phụ đề chỉ vẽ lại câu vừa đổi thay vì cả 200 câu → mượt hơn khi họp lâu.
- Kiểm tra số: hiểu thêm "tỷ/tỉ", "rưỡi", "반", "퍼센트/프로", số ghép như "3억 5천만".
- Chế độ tự nhận ngôn ngữ: chỉ tách câu khi người nói chuyển hẳn sang ngôn ngữ kia (≥ 3 từ),
  không tách vì một từ chêm như "OK", "네".
- Lưu cài đặt ở trang Cài đặt không còn ghi đè cỡ chữ vừa chỉnh trong Meet.

**Có gì mới ở v1.3**
- Gộp bản sửa lỗi chia sẻ màn hình trên Edge (hook nhẹ, không thay `RTCPeerConnection`) với khung phụ đề kéo giãn của v1.2.
- Model Soniox mặc định **stt-rt-v6** (v5 bị Soniox gỡ ngày 15/12/2026). Chọn model trong Cài đặt,
  hoặc bấm **Tải danh sách từ Soniox** để lấy model mới nhất. Đổi model là áp dụng ngay.
- Tắt micro trong Meet thì không dịch giọng bạn (có thể bỏ chọn trong Cài đặt).
- Sửa: bấm ⏸ rồi ▶ không có phụ đề nữa; biên bản .md chỉ giữ 200 câu cuối; câu mới đè câu cũ và
  mất trạng thái tạm dừng khi trình duyệt khởi động lại phần nền của extension; đổi ngôn ngữ lúc
  đang kết nối mở 2 phiên Soniox; câu kết thúc bằng 보고/재고/창고… phải chờ 4 giây; thông báo lỗi
  bị che sau 5 giây. Phiên Soniox tự gửi keepalive khi không có âm thanh.

Phụ đề dịch hai chiều ngay trong trang Google Meet: giọng người tham gia (mặc định tiếng Hàn → tiếng Việt)
và giọng của bạn qua micro (mặc định tiếng Việt → tiếng Hàn). Chạy trên Edge/Chrome máy tính
và Edge trên máy tính bảng Android.

## 1. Cài đặt

**Máy tính (Edge hoặc Chrome):**
1. Giải nén, vào `edge://extensions` (hoặc `chrome://extensions`), bật **Developer mode**.
2. **Load unpacked** → chọn thư mục `kv-meet-translator`.

**Máy tính bảng (Edge):** dùng file `kv-meet-translator-v1.5.0.crx` có sẵn (hoặc tự đóng gói trên
máy tính: edge://extensions → **Pack extension**, chọn thư mục extension và file `kv-meet-translator.pem`),
chép sang máy tính bảng, rồi cài qua
*Cài đặt Edge → Developer options → Extension install by crx* (bật Developer options bằng cách
chạm 5 lần vào số phiên bản trong *Giới thiệu về Microsoft Edge*). Nếu đã cài bản T0 thì gỡ đi.
Giữ file `.pem` cẩn thận và **dùng lại nó cho mọi lần đóng gói sau**: cùng file `.pem` thì bản mới
cài đè lên bản cũ, giữ nguyên API key và cài đặt. Không gửi `.pem` cho người khác.

## 2. Nhập API key và chọn model (một lần cho mỗi thiết bị)
Bấm vào biểu tượng extension → **Cài đặt** (hoặc ☰ → ⚙ trong trang Meet) → dán **Soniox API key**
và key của hãng dịch bạn dùng → **Lưu**. Key chỉ nằm trong trình duyệt của thiết bị đó.

| Model dịch | Cần key | Giá (USD / 1 triệu token vào / ra) |
|---|---|---|
| [Gemini 3.8 Flash](https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash) | Google AI Studio | [Xem giá của Google](https://ai.google.dev/gemini-api/docs/pricing) |
| Claude Haiku 5.5 (mặc định) | Anthropic | 0,10 / 0,50 |
| Claude Sonnet 5.5 · Opus 5.5 | Anthropic | 2 / 10 · 4 / 20 |
| GPT-5.6 Luna | OpenAI | 0,20 / 1,20 |
| GPT-5.6 Terra · Sol | OpenAI | 2 / 12 · 4 / 20 |

Đổi model trong Cài đặt là áp dụng ngay từ câu tiếp theo, không cần tải lại trang Meet.
Model GPT dùng `store: false`. Xem [chính sách dữ liệu của OpenAI](https://developers.openai.com/api/docs/guides/your-data) về thời gian lưu nhật ký.

**Model nhận dạng giọng nói (Soniox):** mục *Nhận dạng giọng nói* trong Cài đặt. Mặc định `stt-rt-v6`.
Bấm **Tải danh sách từ Soniox** (cần Soniox API key) để lấy danh sách model real-time hiện có, chọn rồi
**Lưu** — phiên đang chạy tự mở lại với model mới.

## 3. Dùng trong cuộc họp
1. Vào `meet.google.com` **trong trình duyệt** và tham gia họp (máy tính bảng: nếu bị đẩy sang
   app Meet, bấm ⋯ → *Trang web dành cho máy tính*).
2. Khung phụ đề hiện ở góc phải. Chạm vào trang một lần để bắt đầu (trình duyệt yêu cầu).
3. Chấm trạng thái: xanh = đang nghe · vàng = đang kết nối lại · đỏ = lỗi · xám = tạm dừng.

| Nút | Chức năng |
|---|---|
| A− / A+ | Cỡ chữ (lưu lại cho lần sau) |
| ⏸ / ▶ | Tạm dừng hoặc tiếp tục |
| ↻ Dịch lại | Gửi lại một câu bị lỗi bằng model đang chọn |
| 📋 | Chép bản dịch tiếng Hàn mới nhất → dán vào khung chat Meet cho đối tác đọc |
| ☰ | Ngôn ngữ từng luồng, bật/tắt luồng, xóa phụ đề, tải biên bản .md, Cài đặt |
| – | Thu gọn thành nút tròn 💬 (vẫn dịch); kéo thanh tiêu đề để di chuyển |
| ◣ ◢ | Hai góc dưới của khung: kéo (chuột, ngón tay, S-Pen) để phóng to / thu nhỏ khung |
| ☰ → Kích thước khung | Cỡ nhỏ / vừa / lớn / dải ngang dưới màn hình; *Đặt lại* về mặc định |

Vị trí và kích thước khung được nhớ cho lần sau. Khung luôn nằm gọn trong màn hình, kể cả khi
xoay máy tính bảng. Trên máy tính: **Ctrl + lăn chuột** trên phụ đề để đổi cỡ chữ (như A− / A+).

Lăn/vuốt để xem lại câu cũ; nút **⤓ Mới nhất** quay về cuối. Dòng 🎙 dưới cùng là chữ đang nghe.
Đóng tab Meet đang dịch để dừng phiên.

## 4. Kiểm tra lại 2 điểm còn treo từ T0 (trên máy tính bảng)
1. **Giọng người tham gia trên máy tính bảng** (T0 báo im lặng — bản này đã sửa bằng cách gắn
   mỗi luồng vào một thẻ audio tắt tiếng): vào họp như T0, người kia nói → phụ đề vàng phải hiện.
2. **Bài 30 phút:** để chạy liên tục 30 phút (tắt màn hình 2 phút, chuyển app 2 phút ở giữa).
   Khi chưa có câu nào, thanh trạng thái hiện "phiên X.X phút". Sau 30 phút, báo lại:
   phụ đề có còn chạy không, có lần nào chấm chuyển vàng/đỏ không.

## 5. Giới hạn đã biết
- Đối tác không tự thấy phụ đề của bạn — dùng nút 📋 để gửi bản dịch qua chat Meet, hoặc chia sẻ màn hình.
- Vẫn nên đeo tai nghe: nghe bằng loa thì micro thu lại giọng đối tác (bị dịch 2 lần, gắn nhãn "Tôi").
- Mỗi lần vào họp phải chạm vào trang một lần để kích hoạt âm thanh.
- Từ khóa mới chỉ dùng ở bước dịch, chưa gửi vào Soniox.
- "Không dịch khi tắt micro" nhận biết khi Meet tắt hoặc dừng luồng micro; nếu vẫn thấy phụ đề giọng
  bạn khi đang tắt micro, hãy báo lại.
- Biên bản .md lưu trong trang Meet đang mở: tải về trước khi đóng hoặc tải lại tab.
- Máy tính bảng: giữ màn hình sáng trong lúc họp để Android không tạm dừng trình duyệt.
