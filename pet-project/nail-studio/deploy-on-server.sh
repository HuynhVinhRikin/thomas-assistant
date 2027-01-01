#!/usr/bin/env bash
# CHẠY TRÊN SERVER (root). Lần đầu và mọi lần cập nhật đều dùng lệnh này:
#   cd /tmp && rm -rf thomas-new && git clone --depth 1 https://github.com/HuynhVinhRikin/thomas-assistant.git thomas-new
#   bash thomas-new/pet-project/nail-studio/deploy-on-server.sh
# Chỉ đụng /opt/nail, service nail-studio và (nếu dùng Caddy) thêm một khối vào Caddyfile. Giữ nguyên .env và data/ đã cài đặt.
set -euo pipefail
SRC="$(cd "$(dirname "$0")" && pwd)"
DIR=/opt/nail; SVC=nail-studio; PORT=3320; DOMAIN=nail.v-servia.id.vn
die() { printf '\nLỖI: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "cần chạy bằng root"
NODE="$(command -v node)" || die "server chưa có node"
[ "$("$NODE" -p 'process.versions.node.split(".")[0]')" -ge 22 ] || die "cần Node >= 22 (đang $("$NODE" -v))"
if ! systemctl is-active --quiet $SVC && ss -ltn | grep -q ":$PORT "; then die "cổng $PORT đang có chương trình khác dùng"; fi

id nail >/dev/null 2>&1 || useradd -r -M -s /usr/sbin/nologin nail
mkdir -p $DIR/data
if [ -f $DIR/server.js ]; then mkdir -p /root/backups; tar czf "/root/backups/nail-$(date +%F-%H%M).tgz" -C $DIR .; fi
cp -r "$SRC/lib" "$SRC/public" "$SRC/sheet" "$SRC/server.js" "$SRC/package.json" "$SRC/.env.example" $DIR/
cp "$SRC/data/shop.json" $DIR/data/shop.json
[ -f $DIR/.env ] || : > $DIR/.env
chown -R root:root $DIR; chown -R nail:nail $DIR/data; chmod 600 $DIR/.env

cat > /etc/systemd/system/$SVC.service <<UNIT
[Unit]
Description=Tiem Mong May (landing + chat dat lich)
After=network.target

[Service]
User=nail
WorkingDirectory=$DIR
ExecStart=$NODE server.js
Environment=HOST=127.0.0.1
Environment=PORT=$PORT
EnvironmentFile=$DIR/.env
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=$DIR/data
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable $SVC >/dev/null 2>&1
systemctl restart $SVC
for _ in 1 2 3 4 5 6 7 8; do curl -fsS --max-time 3 http://127.0.0.1:$PORT/api/health 2>/dev/null && break; sleep 1; done
echo
curl -fsS --max-time 3 http://127.0.0.1:$PORT/api/health >/dev/null || die "service không lên, xem: journalctl -u $SVC -n 50 --no-pager"
echo "OK: web đang chạy ở 127.0.0.1:$PORT"

echo
echo "== Tên miền $DOMAIN"
if systemctl is-active --quiet caddy && [ -f /etc/caddy/Caddyfile ]; then
  if grep -q "$DOMAIN" /etc/caddy/Caddyfile; then echo "Caddyfile đã có $DOMAIN"; else
    cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.bak.$(date +%F-%H%M%S)"
    BAK="$(ls -t /etc/caddy/Caddyfile.bak.* | head -1)"
    printf '\n%s {\n\treverse_proxy 127.0.0.1:%s\n}\n' "$DOMAIN" "$PORT" >> /etc/caddy/Caddyfile
    caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1 || { cp "$BAK" /etc/caddy/Caddyfile; die "Caddyfile không hợp lệ, đã trả lại bản cũ"; }
    systemctl reload caddy
    echo "Đã thêm $DOMAIN vào Caddy."
  fi
  echo "KIEU=caddy"
else
  echo "Server không dùng Caddy. Gửi lại mấy dòng dưới đây để biết cách gắn tên miền:"
  systemctl list-units --type=service --state=running --no-legend | grep -iE 'caddy|nginx|apache|cloudflared|traefik' || echo "(không thấy caddy/nginx/cloudflared)"
fi
echo
echo "Mật khẩu trang /admin:"
"$NODE" -p "require('$DIR/data/settings.json').ADMIN_PASSWORD || '(đặt trong $DIR/.env)'"
