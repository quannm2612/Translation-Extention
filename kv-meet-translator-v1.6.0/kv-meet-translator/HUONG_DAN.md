# KV Meet Translator — Dịch họp Hàn–Việt cho Google Meet (v1.6.0)

**Có gì mới ở v1.6.0**
- **Tự động tải & chọn tự do model dịch** từ cả 3 hãng **Gemini (Google)**, **Claude (Anthropic)**, **GPT (OpenAI)**: mở **☰ → ⚙ Cài đặt**, nhập API key hãng bạn dùng rồi bấm **Tải danh sách model** (hoặc nhập tay bất kỳ Model ID nào). Extension tự điều chỉnh tham số (`thinkingConfig` / `reasoning.effort`) tương thích từng đời model.
- **Tự dịch trực tiếp bằng Soniox (`Soniox – tự dịch trực tiếp`)**: chỉ cần duy nhất 1 Soniox API key, không cần thêm key hãng khác. Soniox nghe và dịch ngay trên cùng luồng WebSocket, chốt câu và kiểm tra số như khi dùng LLM; đổi qua lại giữa Soniox và LLM trong Cài đặt có hiệu lực ngay.

**Bắt đầu với Gemini / Claude / GPT hoặc Soniox tự dịch**

1. Tải biên bản đang cần giữ trước khi cập nhật. Nếu dùng Load unpacked, tắt bản cũ để tránh chạy hai bản cùng lúc. Khi đổi thư mục cài đặt, trình duyệt có thể coi đây là extension mới và yêu cầu nhập lại key.
2. Tải lại tab Meet sau khi cập nhật. Mở **☰ → ⚙ Cài đặt**. Nhập key Soniox (và key Gemini/Claude/GPT nếu muốn dịch bằng LLM), bấm **Tải danh sách model** để lấy toàn bộ model hiện có từ tài khoản của bạn, chọn model ưa thích (hoặc chọn **Soniox – tự dịch trực tiếp**) rồi bấm **Lưu**. Nếu đang tạm dừng, bấm ▶.
3. Thử nói một câu ngắn, ví dụ “Hôm nay chúng ta họp lúc ba giờ”. Có thể đổi tự do giữa Soniox, Gemini, Claude hoặc GPT bất cứ lúc nào trong Cài đặt.

Soniox nhận âm thanh. Khi chọn LLM, chỉ hãng dịch được chọn nhận văn bản, từ khóa liên quan và tối đa hai câu ngữ cảnh cùng luồng. Không tự đổi hãng khi lỗi. Câu đã xếp hàng tiếp tục dùng model đã chọn khi chốt câu.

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
