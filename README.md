# Thomas — hướng dẫn chạy và test local

Gồm 4 phần chạy cùng nhau trên máy anh:

| Phần | Địa chỉ | Là gì |
|---|---|---|
| Landing cá nhân | http://localhost:3000 | Trang giới thiệu Thomas |
| Thomas Platform | http://localhost:3000/platform | Trang quản trị: tải model, tạo API key, xem usage |
| Homestay agent | http://localhost:3200 | Bộ não chat của homestay, gọi AI qua Platform |
| Landing Here Vũng Tàu | http://localhost:3314 | Web homestay có nút chat. CRM chủ nhà ở `/crm` |

## 1. Chuẩn bị (làm một lần)

Cần **Node.js 24 trở lên** và **Ollama** (chạy model AI trên máy).

```bash
brew install ollama

# cài và build homestay agent
cd pet-project/here-home-stay
npm install
npm run build
cd ../..
```

Thư mục gốc không cần `npm install`.

## 2. Tạo tài khoản đăng nhập Platform (làm một lần)

```bash
npm run admin:set
```

Nhập tên đăng nhập và mật khẩu. Dùng để vào `/platform`.

## 3. Bật tất cả

```bash
./demo.sh
```

Script tự bật Ollama, Platform (cổng 3000), Homestay agent (3200) và landing homestay (3314). Dòng nào có dấu `⚠` hoặc `✗` thì làm theo gợi ý ngay dòng đó.

Tắt: `./demo.sh stop`, rồi `pet-project/here-home-stay/here-vt-crm/stop.sh` để tắt landing homestay.

## 4. Tải model AI về (làm một lần, khoảng 523 MB)

Cách dễ nhất:

1. Mở http://localhost:3000/platform và đăng nhập.
2. Ở khung **Model**, bấm **⬇ Tải model về server**.
3. Chờ thanh tiến trình chạy hết, hai nhãn `Ollama` và `Model` chuyển xanh.

Hoặc dùng lệnh: `npm run model:pull`.

## 5. Cấp key cho homestay (làm một lần)

1. Ở `/platform`, mục **API keys**, nhập tên (ví dụ `here-vt`), bấm **Tạo key**.
2. **Copy key ngay** (dạng `th_...`), vì chỉ hiện một lần.
3. Mở `pet-project/here-home-stay/.env`, dán vào dòng `LLM_API_KEY=`.
4. Khởi động lại: `./demo.sh stop && ./demo.sh`.

## 6. Test homestay

Mở http://localhost:3314 (landing Here Vũng Tàu) rồi bấm nút chat góc dưới. Thử lần lượt:

| Anh gõ | Kết quả đúng |
|---|---|
| `Xin chào` | Chào lại |
| `Homestay có mấy phòng, phòng nào rẻ nhất?` | Trả lời theo dữ liệu phòng, không bịa |
| `Em muốn đặt phòng 15/1 đến 17/1 cho 2 người` | Hỏi tiếp từng bước: số khách, đồng ý, tên, số liên hệ |
| Làm đủ các bước đặt phòng | Báo đã ghi yêu cầu, **chờ chủ nhà xác nhận**. Bot không tự xác nhận phòng hay giá cuối |
| `Có cho mang thú cưng không?` | Báo chưa có thông tin chắc chắn, mời gọi hoặc nhắn Instagram, không tự nói có/không |

Xem đơn vừa đặt ở **CRM chủ nhà**: http://localhost:3314/crm (xác nhận đơn, ghi thu tiền, đổi ngày).

Xem lượng dùng: quay lại `/platform`, cột **Tháng này** ở bảng API keys sẽ tăng sau mỗi câu hỏi tới AI.

Nếu bot trả lời "đang gặp sự cố kỹ thuật": Model chưa tải xong, key sai hoặc chưa dán, hoặc quên khởi động lại sau bước 5. Xem log ở thư mục `.demo/` (`platform.log`, `homestay.log`).

### Trang admin của homestay (tuỳ chọn)

Để vào http://localhost:3200/admin.html, tạo mã băm mật khẩu rồi dán vào `ADMIN_PASSWORD_HASH=` trong `pet-project/here-home-stay/.env`:

```bash
cd pet-project/here-home-stay && npm run hash-password -- 'mat-khau-cua-anh'
```

## 7. Chạy test tự động

```bash
npm test                                         # Platform
cd pet-project/here-home-stay && npm test        # Homestay agent
```

Test của CRM cần bật server với ngày cố định, vì dữ liệu mẫu tính theo ngày hôm nay:

```bash
cd pet-project/here-home-stay/here-vt-crm
set -a; . ./.env; set +a
PORT=3399 DEMO_NOW=2026-12-29T10:00 DB_FILE=/tmp/crm-test.json node server.js &
node test.js http://127.0.0.1:3399      # kỳ vọng: 40 kiểm tra đều đạt
kill %1
```

## Đưa lên server thật

Xem [DEPLOY.md](DEPLOY.md). Push lên `main` thì GitHub tự test và deploy.
