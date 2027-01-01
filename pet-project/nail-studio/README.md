# Tiệm Móng Mây: landing page + chatbot đặt lịch

Trang mẫu cho tiệm nail nhỏ. Tên tiệm, địa chỉ, số điện thoại, giá đều là dữ liệu ví dụ.

## Chạy
    npm start        # http://localhost:3320   (Node 22+, không cần npm install)
    npm test

## Cấu hình cho khách: trang /admin
Mở `http://DOMAIN/admin`. Mật khẩu là `ADMIN_PASSWORD` trong `.env`, để trống thì lấy ở `data/settings.json`.
Điền API key, link Google Sheet, website được nhúng, bấm thử rồi lưu; không cần khởi động lại.
Giá trị lưu ở đây được ưu tiên hơn `.env`.

Khách mới: chép cả thư mục (bỏ `.env` và các file `data/bookings.json`, `data/settings.json`), sửa `data/shop.json`,
đổi `PORT`, tạo **API key riêng** cho khách ở Thomas Platform rồi điền ở `/admin`.

## Gắn chat vào website khách
    <script src="https://DOMAIN-CHAT/widget.js" async></script>
Website khách khác domain thì thêm địa chỉ của họ vào `WIDGET_ALLOWED_ORIGINS`. Đổi màu: thêm `data-color="#9d3b52"`.

## Nối Google Sheet (CRM)
**Ghi thẳng (khuyên dùng):** để khóa service account ở `data/google-key.json` (không commit; lên server thì chép riêng vào
`/opt/nail/data/`, chủ là `nail`, quyền 600), chia sẻ file Sheet cho email của service account, dán link file Sheet ở `/admin`.

**Cách khác, Apps Script:**
1. Mở file Sheet của tiệm → Tiện ích mở rộng → Apps Script, dán `sheet/Code.gs`.
2. Đổi `SECRET` thành chuỗi ngẫu nhiên dài.
3. Chọn hàm `setup` → Chạy (cấp quyền).
4. Triển khai → Tùy chọn triển khai mới → Ứng dụng web. Thực thi: **Tôi**. Quyền truy cập: **Bất kỳ ai**.
5. `cp .env.example .env`, điền `SHEET_URL` (địa chỉ ứng dụng web) và `SHEET_SECRET`, chạy lại `npm start`.

Chủ tiệm dùng tab `LichHen`:
- Đổi cột Trạng thái sang "Đã hủy" thì giờ đó được mở lại.
- Khách vãng lai: gõ thêm một dòng với Ngày (5/1/2027), Giờ (15:00), Số phút. Chat sẽ tính là đã có người.

Chưa nối Sheet thì lịch nằm ở `data/bookings.json`.

## Model AI
Đặt lịch, giá, giờ trống, chính sách chạy bằng code. Chỉ câu ngoài các mục đó mới gọi model qua Thomas Platform
(`LLM_API_KEY`). Câu trả lời có giá lạ hoặc tự nhận "đã đặt" bị bỏ.

## Thợ
Khách chọn đúng thợ hoặc “ai cũng được” (giao cho thợ rảnh đang ít lịch nhất). Lịch trống tính theo từng thợ, mọi thợ nhận mọi dịch vụ.
Sheet có cột `Thợ`; dòng gõ tay không ghi thợ vẫn tính là một người bận.

Mỗi lượt chat (kể cả lượt trả lời bằng luật) được gửi sang Platform (`/v1/turns`), tên và số điện thoại đã che.

## Sửa menu, giờ mở cửa, thợ
`data/shop.json`, rồi chạy lại.

## Zalo (làm sau)
Lõi hội thoại ở `lib/chat.js`: `reply('zalo:<user id>', tin nhắn)` trả `{ reply, quick }`. Còn thiếu webhook Zalo OA
(xác thực chữ ký, gửi tin trả lời).

## Chạy trên server
Xem đầu file `deploy-on-server.sh`. `start.sh`/`stop.sh` là để chạy thử trên máy Mac qua Cloudflare Tunnel.
