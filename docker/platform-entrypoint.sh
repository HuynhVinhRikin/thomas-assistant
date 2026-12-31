#!/bin/sh
# Chạy mỗi lần container bật: việc nào làm rồi thì bỏ qua.
set -e
cd /app

# 1. Tài khoản đăng nhập /platform (chỉ tạo khi chưa có)
if [ ! -f data/admin.json ]; then
  ADMIN_PASSWORD="$ADMIN_PASSWORD" node cli.js admin "${ADMIN_USER:-admin}"
fi

# 2. Key cho homestay agent, ghi ra volume dùng chung để agent tự đọc. Key cũ không còn hợp lệ thì tạo lại.
mkdir -p /shared
if ! node --input-type=module -e "import fs from 'node:fs'; const k = await import('./lib/keys.js'); process.exit(k.verifyKey(fs.readFileSync('/shared/homestay.key','utf8').trim()) ? 0 : 1)" 2>/dev/null; then
  node cli.js key homestay | head -n1 > /shared/homestay.key
  echo "Đã tạo key cho homestay agent"
fi

exec node server.js
