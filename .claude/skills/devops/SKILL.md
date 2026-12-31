---
name: devops
description: Deploy và vận hành server production của Thomas platform và Here VT (chat + CRM): đưa code lên, kiểm tra, khôi phục, xử lý cache. Dùng mỗi khi anh nói deploy, build lên server, restart, "chưa thấy thay đổi trên web", hoặc đưa lệnh SSH.
---

# DevOps: Thomas platform + Here VT

Mục tiêu: **một cách deploy duy nhất, lần nào cũng giống nhau.** Không đưa lệnh rsync rời rạc, không đoán đường dẫn. Cấu trúc dưới đây đã được xác nhận trên server thật (2027-01-01); thấy khác thì kiểm tra lại bằng `systemctl cat <service>` rồi sửa file này.

## Cấu trúc server (một VPS Linux, user root, systemd)

| Thành phần | Thư mục | Service | Cổng | Domain |
|---|---|---|---|---|
| Thomas platform (API OpenAI-compat, /platform: tab Phòng lab, Monitor, thông số tốc độ) | /opt/thomas | thomas | 3000 | thomas.v-servia.id.vn |
| Chat Here VT + admin CRM nhúng (mã nguồn = `pet-project/here-home-stay`) | /opt/herevt | herevt-agent (`node dist/src/server.js`) | 3200 | herevt-chat.v-servia.id.vn |
| Landing + CRM Here riêng (cũ) | chưa xem | herevt-crm | 3314 | herevt-live-demo.v-servia.id.vn |

- Ollama chạy trên server; model đang dùng chọn ở /platform (Tổng quan → Model local), lưu `data/model.json`. Server chạy `qwen3:1.7b`, khác `.env` trên Mac.
- Admin của chat (`/admin.html`) **là** giao diện CRM Here, có nhóm "Trợ lý AI" nhúng iframe `/chat-admin.html?embed=1`. CRM nhúng cần thư mục `here-vt-crm/` nằm ngay trong `/opt/herevt`.
- Repo: github.com/HuynhVinhRikin/thomas-assistant, nhánh `main`. CI (`.github/workflows/ci-cd.yml`) chạy test nhưng **bước deploy bị bỏ qua** vì chưa có secret `DEPLOY_HOST`. Deploy đang làm tay qua SSH. `pet-project/here-home-stay/deploy/deploy.sh` KHÔNG khớp server thật (đường dẫn và tên service khác), đừng dùng.
- Claude không có SSH vào server: Claude đưa lệnh, anh dán chạy và dán kết quả lại. Không bao giờ tự `ssh`.

## Quy trình deploy chuẩn

1. **Trước khi đưa lệnh:** đảm bảo code đã `git push origin main`, `npm test` ở cả hai chỗ (gốc repo và `pet-project/here-home-stay`) và `npm run typecheck` đều xanh. Nâng `version` trong package.json nếu có thay đổi đáng kể, ghi CHANGELOG.
2. **Anh chạy trên server (root):**
   ```bash
   cd /tmp && rm -rf thomas-new && git clone --depth 1 https://github.com/HuynhVinhRikin/thomas-assistant.git thomas-new
   bash thomas-new/deploy/deploy-on-server.sh all        # hoặc: platform | herevt
   ```
   Script (`deploy/deploy-on-server.sh`) tự: sao lưu vào /root/backups, chép code (giữ `.env`, `data/`, `node_modules`), `npm ci`, build, restart, rồi kiểm tra `/api/health` báo đúng version. Sai version thì dừng và báo lỗi.
3. **Kiểm tra từ ngoài** (Claude chạy được, không cần SSH):
   ```bash
   curl -s https://herevt-chat.v-servia.id.vn/api/health        # có "version"
   curl -s https://herevt-chat.v-servia.id.vn/chat.js | grep -c addCards   # > 0
   curl -s -o /dev/null -w "%{http_code}" https://herevt-chat.v-servia.id.vn/admin-app.js   # 200
   curl -s https://thomas.v-servia.id.vn/api/health             # có "version"
   ```
4. **Nhờ anh kiểm bằng mắt** (Ctrl+Shift+R): `/platform` có tab; `/admin.html` ra giao diện CRM với nhóm "Trợ lý AI"; chat trên landing hiện thẻ phòng khi hỏi "xem các phòng".
5. **Chạy lại kịch bản chat** nếu đổi chat/model: `cd pet-project/here-home-stay && npx tsx scripts/scenarios.ts --base https://herevt-chat.v-servia.id.vn`. Cảnh báo: kịch bản 1 tạo một đơn thật "Test Kich Ban", phải xóa ở admin sau đó.

## Khôi phục

`tar xzf /root/backups/<file>.tgz -C <thư mục> && systemctl restart <service>`. Dữ liệu (`data/`) không bị script đụng nên thường chỉ cần khôi phục code.

## Bẫy đã gặp (đọc trước khi chẩn đoán "chưa cập nhật")

- **Cache Cloudflare 4 giờ cho .js/.css** dù origin trả maxAge 0. Sau deploy anh vẫn thấy giao diện cũ hoặc khung bị lỗi một nửa (HTML mới + JS cũ). Đã xử lý ở phía chat: trang HTML trả `no-cache` và gắn `?v=<băm>` vào .js/.css. `widget.js` nhúng ở website khác thì không gắn được, có thể mất tới 4 giờ mới thấy bản mới (hoặc Cloudflare → Caching → Purge). Platform (`platform.html`) là một file HTML `no-store` nên không dính.
- **Thiếu `here-vt-crm/`** trong `/opt/herevt` thì admin CRM nhúng không chạy. Script đã chép thư mục này; không loại nó khỏi rsync.
- **Cần Node >= 24** cho chat (dùng `node:sqlite`). Script kiểm tra.
- **CI xanh không có nghĩa là đã deploy**: bước deploy đang `skipped` (thiếu secret). Luôn xác nhận bằng `/api/health` có đúng version.
- **Giữ nguyên `.env` và `data/`**: chứa khóa API, SQLite lịch sử chat, KB, dữ liệu Here VT đã nạp, `tuning.json`, `model.json`. Không bao giờ `rsync --delete` lên chúng.
- **Đổi num_ctx** ở /platform làm Ollama nạp lại model, lượt kế tiếp chậm. Chỉnh lúc ít khách.
- **Không lưu bí mật** (mật khẩu admin, token, IP) vào file này, vào memory hay vào repo.

## Việc dài hạn chưa làm

- Thêm secret `DEPLOY_HOST/USER/PATH/SSH_KEY/KNOWN_HOSTS` để CI tự deploy; sửa workflow cho khớp `/opt/herevt` và `herevt-agent`.
- Nối webhook hoặc kiểm tra đơn chat tự vào CRM (admin CRM gộp đã làm; cần kiểm lại trên server).
- Quyết định bỏ hay giữ `herevt-crm` (landing + CRM cũ ở cổng 3314).
