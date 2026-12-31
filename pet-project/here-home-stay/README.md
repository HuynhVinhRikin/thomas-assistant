# Homestay Chat Agent

Chat agent tối giản cho homestay nhỏ (≤ 4 phòng). Một service Node.js: trang chat, widget nhúng, REST API, trang admin, SQLite. Độc lập, không phụ thuộc dịch vụ ngoài (trừ LLM provider nếu bật live).

Brief gốc: [README_Homestay_Chat_Agent.md](README_Homestay_Chat_Agent.md).

## Chạy local

Cần Node.js >= 24 (dùng `node:sqlite` có sẵn, không cần cài driver).

```bash
npm install
cp .env.example .env
npm run hash-password -- 'mat-khau-cua-ban'   # dán kết quả vào ADMIN_PASSWORD_HASH trong .env
npm run db:init -- --demo                      # dữ liệu DEMO; bỏ --demo để dùng mẫu trống
npm run dev
```

- Chat: http://localhost:3000/chat.html
- Thử nhúng widget: http://localhost:3000/demo-embed.html
- Admin: http://localhost:3000/admin.html

`npm test` · `npm run build` · `npm start` (chạy bản build).

Mặc định `LLM_MODE=mock`: trả lời theo dữ liệu bằng luật, giao diện ghi rõ "DEMO", không phải AI. Để dùng AI thật: `LLM_MODE=live`, đặt `LLM_PROVIDER` (`anthropic` hoặc `openai`, openai dùng được cho mọi API tương thích chat/completions qua `LLM_BASE_URL`), `LLM_MODEL`, `LLM_API_KEY`.

## Gắn vào hệ thống khác

| Cách | Dùng khi |
|---|---|
| `<script src="https://DOMAIN/widget.js" async></script>` | Website có sẵn: hiện nút chat nổi. `HomestayChat.open()/close()` để điều khiển. |
| `<iframe src="https://DOMAIN/chat.html?embed=1">` | Nhúng khung chat vào một trang. |
| REST API | Tự làm giao diện (Zalo bot, app...). Xem dưới. |
| Webhook | Hệ thống khác nhận booking mới. |

Domain được nhúng/gọi từ trình duyệt phải nằm trong `WIDGET_ALLOWED_ORIGINS` (iframe cũng bị CSP `frame-ancestors` giới hạn theo list này).

**Server-to-server:** đặt `INTEGRATION_API_KEY` (≥ 24 ký tự) rồi gửi `Authorization: Bearer <key>` hoặc `X-API-Key`.

```
POST /api/chat           {"conversationId": null, "message": "..."}  -> {conversationId, reply, state, bookingRequestId, handoff}
GET  /api/chat/:id       lịch sử phiên (id là mã bí mật của phiên)
POST /api/bookings       {checkIn, checkOut, guestCount, roomId?, customerName, contact, consent:true, conversationId?}
                         header Idempotency-Key để retry an toàn; trùng -> 200 {duplicate:true}
GET  /api/admin/bookings?status=pending      (API key hoặc cookie admin)
PATCH /api/admin/bookings/:id {"status":"contacted"}   pending | contacted | closed
GET  /api/public/config, GET /api/health
```

**Webhook:** đặt `BOOKING_WEBHOOK_URL`; mỗi booking mới/đổi trạng thái gửi `POST {event:"booking.created"|"booking.updated", sentAt, booking}`. Nếu có `BOOKING_WEBHOOK_SECRET`, header `X-Signature: sha256=<HMAC-SHA256 của body>`. Webhook lỗi không làm hỏng việc tạo booking và không được gửi lại.

## Dùng Google Sheet làm cơ sở dữ liệu (tùy chọn)

Chủ nhà xem và sửa thông tin ngay trên Google Sheet; app đọc/ghi qua một service account chỉ có quyền trên đúng sheet đó.

Sheet có 4 tab (đã có sẵn tiêu đề cột):

| Tab | Nội dung |
|---|---|
| `Homestay` | Bảng key/value: tên, địa chỉ, hotline, giờ nhận/trả phòng, màu, 5 chính sách |
| `Rooms` | Mỗi dòng một phòng (tối đa 4): id, name, maxGuests, priceFromVnd, amenities (cách nhau dấu phẩy), description, photos |
| `FAQ` | question, answer |
| `Bookings` | App ghi mỗi yêu cầu đặt phòng một dòng. Chủ đổi cột `status` (pending/contacted/closed) ngay trên sheet là app nhận lại |

Thiết lập một lần:
1. Google Cloud Console: tạo project, bật **Google Sheets API**, tạo **Service account**, tạo key dạng JSON và lưu ở một nơi **ngoài git** (vd `~/secrets/herevt-sheet.json`).
2. Mở Google Sheet, bấm **Chia sẻ**, thêm email của service account (dạng `xxx@xxx.iam.gserviceaccount.com`) với quyền **Người chỉnh sửa**. Không chia sẻ gì thêm.
3. Trong `.env`: `GOOGLE_SHEET_ID=<ID trong link>` và `GOOGLE_SERVICE_ACCOUNT_FILE=<đường dẫn file key>`. Khởi động lại server.

Cách đồng bộ: cấu hình trên sheet được kéo về mỗi `SHEET_SYNC_SECONDS` giây (mặc định 60) và khi bấm "Đồng bộ Sheet" trong admin. Sửa ở trang admin thì ghi lên sheet trước, thành công mới lưu (lỗi trả 502, hai nơi không lệch nhau). Nếu dữ liệu trong sheet sai (vd 5 phòng, thiếu tên), app giữ bản cũ và báo lỗi trong admin và `/api/health`. SQLite vẫn giữ bản sao và toàn bộ nội dung chat, nên chat vẫn chạy khi Google chậm hoặc lỗi. Nội dung hội thoại không đưa lên sheet.

## Cách hoạt động

- Backend giữ luật quan trọng, LLM chỉ trả lời câu hỏi: luồng đặt phòng (ngày → số khách → xin đồng ý → tên → liên hệ) chạy bằng code, validate ở server, chỉ tạo yêu cầu `pending`. Không có trạng thái `confirmed`.
- Chỉ lưu tên/liên hệ vào booking sau khi khách trả lời đồng ý.
- Câu trả lời của LLM bị chặn nếu khẳng định "đã xác nhận / còn phòng / đã nhận cọc".
- Lớp gọi LLM ([src/llm.ts](src/llm.ts)): timeout từng lần gọi (`LLM_TIMEOUT_MS`) và cả lượt (`LLM_TURN_DEADLINE_MS`); lỗi tạm (429/5xx/timeout) hoặc trả rỗng thì thử lại 1 lần; vẫn hỏng thì sang model dự phòng nếu đặt `LLM_FALLBACK_PROVIDER` + `LLM_FALLBACK_MODEL`; model lỗi 5 lần/60 giây bị bỏ qua 120 giây. Hỏng hết → thông báo thân thiện + nút gọi/Zalo. `/api/health` cho biết đang dùng model nào (không lộ khóa).
- Widget lấy màu và tên từ cấu hình homestay (không cần sửa code nhúng khi đổi màu). Chat trả thêm `quickReplies` (vd "Đồng ý / Không") để khách bấm thay vì gõ.
- Giới hạn: độ dài tin, số tin/phiên, số tin/ngày, rate limit theo IP, token ghi vào bảng `usage`. Hội thoại tự xóa sau `CONVERSATION_RETENTION_DAYS`.

## Deploy

Một tiến trình `npm run build && npm start`, đặt sau HTTPS (Caddy/nginx/Cloudflare Tunnel), `APP_ORIGIN` = URL công khai, `SECURE_COOKIES=true`, `TRUST_PROXY=1` nếu có proxy, đặt `SESSION_SECRET` dài. Thư mục chứa file SQLite (`DATABASE_PATH`) phải nằm trên ổ đĩa bền vững.

## Giới hạn hiện tại

- Chưa có lịch phòng: không bao giờ xác nhận phòng trống/giá cuối/thanh toán.
- Hiểu ngày dạng `15/6`, `15/6/2026`, `15 tháng 6`; chưa hiểu "cuối tuần", "mai".
- Mock mode chỉ trả lời theo từ khóa. Tin nhắn chat được lưu nguyên văn (kể cả nếu khách tự gõ SĐT trước khi đồng ý) cho đến khi hết hạn lưu trữ.
- `node:sqlite` còn ở trạng thái experimental (có cảnh báo khi chạy).
- Rate limit nằm trong bộ nhớ: chỉ đúng với 1 tiến trình.
- Giao diện chưa được kiểm thử trên trình duyệt thật/thiết bị di động (UI-01, UI-02 mới kiểm tra phần phục vụ file và CSP). Chưa test với LLM thật (cần key).

## Dùng LLM của Thomas Platform

Agent gọi LLM qua API tương thích OpenAI của Thomas Platform (Qwen3 0.6B), không cần nhà cung cấp ngoài. Chỉ cần 4 biến trong `.env` (xem `.env.example`):

```
LLM_MODE=live
LLM_PROVIDER=openai
LLM_MODEL=qwen3:0.6b
LLM_BASE_URL=https://<domain-platform>/v1
LLM_API_KEY=th_...            # key riêng cho khách này, tạo ở /platform → API keys
```

Mỗi khách một key để đếm usage và thu hồi độc lập. Nếu platform lỗi, agent tự trả lời "đang gặp sự cố" và chuyển sang hotline/Zalo như cũ.
