# Deploy

CI chạy trên mọi push/PR (`npm run check` + `npm test`, Node 20 và 22).
Push vào `main` và test qua thì tự deploy lên server qua SSH (rsync + `systemctl restart thomas`).
`data/` (tài khoản, API key) và `.env` nằm trên server, không bị ghi đè.

## Cài server một lần
```bash
# trên server (Ubuntu/Debian)
curl -fsSL https://ollama.com/install.sh | sh        # Ollama
sudo apt install -y nodejs rsync                      # Node >= 20
sudo useradd -r -m -d /opt/thomas thomas
sudo mkdir -p /opt/thomas/data && sudo chown -R thomas: /opt/thomas
sudo cp deploy/thomas.service /etc/systemd/system/    # sau lần deploy đầu, hoặc copy tay
sudo systemctl enable thomas

# cho user deploy được restart service mà không cần mật khẩu
echo 'thomas ALL=(root) NOPASSWD: /bin/systemctl restart thomas' | sudo tee /etc/sudoers.d/thomas

# lần đầu: đặt tài khoản đăng nhập và tải model
cd /opt/thomas && sudo -u thomas npm run admin:set && sudo -u thomas npm run model:pull
```

## Secrets cần thêm (GitHub → Settings → Secrets and variables → Actions)
| Secret | Giá trị |
|---|---|
| `DEPLOY_HOST` | IP/tên miền server |
| `DEPLOY_USER` | user SSH (vd `thomas`) |
| `DEPLOY_PATH` | `/opt/thomas` |
| `DEPLOY_SSH_KEY` | private key **riêng cho deploy** (`ssh-keygen -t ed25519 -f deploy_key`, public key thêm vào `~/.ssh/authorized_keys` của server) |
| `DEPLOY_KNOWN_HOSTS` | kết quả `ssh-keyscan -t ed25519 <host>` |
| `DEPLOY_PORT` | (tuỳ chọn) cổng SSH, mặc định 22 |

Chưa có `DEPLOY_HOST` thì job deploy tự bỏ qua, CI vẫn chạy bình thường.
Nên đặt HTTPS (Cloudflare Tunnel / nginx) trước server vì có đăng nhập bằng password.

## Demo homestay trên server (landing + agent + platform)

**DNS (Cloudflare)** — 3 bản ghi **A**, Target = IP server, Proxied bật:

| Name | Target |
|---|---|
| `herevt-demo` | `<IP_SERVER>` |
| `herevt-chat` | `<IP_SERVER>` |
| `api` | `<IP_SERVER>` |

Cloudflare → SSL/TLS → **Full (strict)**. Trên server cài Caddy rồi dùng [deploy/Caddyfile](deploy/Caddyfile) (chia tên miền về đúng cổng).

**Biến môi trường trên server:**

| Dịch vụ | Biến |
|---|---|
| Platform `.env` | `TRUST_PROXY=1` |
| Homestay agent `.env` | `APP_ORIGIN=https://herevt-chat.v-servia.id.vn`<br>`WIDGET_ALLOWED_ORIGINS=https://herevt-demo.v-servia.id.vn`<br>`LLM_BASE_URL=http://127.0.0.1:3000/v1` (gọi nội bộ, không ra internet)<br>`TRUST_PROXY=true`, `SECURE_COOKIES=true`, `PORT=3200` |
| Landing `here-vt-crm/.env` | `PORT=3314`, `PUBLIC_URL=https://herevt-demo.v-servia.id.vn`, `WIDGET_ORIGIN=https://herevt-chat.v-servia.id.vn` |

Link gửi khách: `https://herevt-demo.v-servia.id.vn`. Khi bán API cho khách ngoài: `https://api.v-servia.id.vn/v1` + key riêng.
