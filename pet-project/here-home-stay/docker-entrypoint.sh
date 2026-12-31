#!/bin/sh
set -e
cd /app

# Chờ platform tạo key cho agent này (tối đa 90 giây)
i=0; while [ ! -s /shared/homestay.key ] && [ $i -lt 90 ]; do sleep 1; i=$((i+1)); done
[ -s /shared/homestay.key ] || { echo "Không thấy key từ platform"; exit 1; }
export LLM_API_KEY="$(cat /shared/homestay.key)"

# Mật khẩu trang /admin.html: băm từ ADMIN_PASSWORD nếu chưa đặt sẵn mã băm
if [ -z "$ADMIN_PASSWORD_HASH" ] && [ -n "$ADMIN_PASSWORD" ]; then
  export ADMIN_PASSWORD_HASH="$(node dist/scripts/hash-password.js "$ADMIN_PASSWORD")"
fi
[ -n "$SESSION_SECRET" ] || export SESSION_SECRET="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"

# Nạp dữ liệu Here Vũng Tàu lần đầu (lần sau đã có dữ liệu nên bỏ qua)
mkdir -p /data
node dist/scripts/db-init.js --file data/homestay.herevt.json 2>/dev/null || true

exec node dist/src/server.js
