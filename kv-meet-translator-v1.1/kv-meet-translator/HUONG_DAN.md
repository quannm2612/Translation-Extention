# KV Meet Translator — Dịch họp Hàn–Việt cho Google Meet (v1.1)

Phụ đề dịch hai chiều ngay trong trang Google Meet: giọng người tham gia (mặc định tiếng Hàn → tiếng Việt)
và giọng của bạn qua micro (mặc định tiếng Việt → tiếng Hàn). Chạy trên Edge/Chrome máy tính
và Edge trên máy tính bảng Android.

## 1. Cài đặt

**Máy tính (Edge hoặc Chrome):**
1. Giải nén, vào `edge://extensions` (hoặc `chrome://extensions`), bật **Developer mode**.
2. **Load unpacked** → chọn thư mục `kv-meet-translator`.

**Máy tính bảng (Edge):** đóng gói `.crx` trên máy tính (edge://extensions → **Pack extension**,
dùng lại file `.pem` cũ nếu có), chép sang máy tính bảng, rồi cài qua
*Cài đặt Edge → Developer options → Extension install by crx* (bật Developer options bằng cách
chạm 5 lần vào số phiên bản trong *Giới thiệu về Microsoft Edge*). Nếu đã cài bản T0 thì gỡ đi.

## 2. Nhập API key và chọn model (một lần cho mỗi thiết bị)
Bấm vào biểu tượng extension → **Cài đặt** (hoặc ☰ → ⚙ trong trang Meet) → dán **Soniox API key**
và key của hãng dịch bạn dùng → **Lưu**. Key chỉ nằm trong trình duyệt của thiết bị đó.

| Model dịch | Cần key | Giá (USD / 1 triệu token vào / ra) |
|---|---|---|
| Claude Haiku 5.5 (mặc định) | Anthropic | 0,10 / 0,50 |
| Claude Sonnet 5.5 · Opus 5.5 | Anthropic | 2 / 10 · 4 / 20 |
| GPT-5.6 Luna | OpenAI | 0,20 / 1,20 |
| GPT-5.6 Terra · Sol | OpenAI | 2 / 12 · 4 / 20 |

Đổi model trong Cài đặt là áp dụng ngay từ câu tiếp theo, không cần tải lại trang Meet.
Model GPT chạy ở mức suy nghĩ `none` (nhanh nhất) và không lưu nội dung trên máy chủ OpenAI (`store: false`).

## 3. Dùng trong cuộc họp
1. Vào `meet.google.com` **trong trình duyệt** và tham gia họp (máy tính bảng: nếu bị đẩy sang
   app Meet, bấm ⋯ → *Trang web dành cho máy tính*).
2. Khung phụ đề hiện ở góc phải. Chạm vào trang một lần để bắt đầu (trình duyệt yêu cầu).
3. Chấm trạng thái: xanh = đang nghe · vàng = đang kết nối lại · đỏ = lỗi · xám = tạm dừng.

| Nút | Chức năng |
|---|---|
| A− / A+ | Cỡ chữ (lưu lại cho lần sau) |
| ⏸ / ▶ | Tạm dừng (đóng phiên Soniox — không tốn phí) / tiếp tục |
| 📋 | Chép bản dịch tiếng Hàn mới nhất → dán vào khung chat Meet cho đối tác đọc |
| ☰ | Ngôn ngữ từng luồng, bật/tắt luồng, xóa phụ đề, tải biên bản .md, Cài đặt |
| – | Thu gọn thành nút tròn 💬 (vẫn dịch); kéo thanh tiêu đề để di chuyển |

Lăn/vuốt để xem lại câu cũ; nút **⤓ Mới nhất** quay về cuối. Dòng 🎙 dưới cùng là chữ đang nghe.
Đóng tab Meet là mọi phiên dừng, không tốn phí.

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
- Máy tính bảng: giữ màn hình sáng trong lúc họp để Android không tạm dừng trình duyệt.
