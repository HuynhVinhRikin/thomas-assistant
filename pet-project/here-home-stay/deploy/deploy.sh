#!/usr/bin/env bash
# Deploy chat homestay lên VPS bằng một lệnh (chạy từ máy anh).
#   DEPLOY_HOST=1.2.3.4 ./deploy/deploy.sh          # deploy thật
#   DEPLOY_HOST=1.2.3.4 ./deploy/deploy.sh --dry    # chỉ liệt kê file sẽ đẩy, không đổi gì
#
# Biến (đều có mặc định, ghi đè khi cần):
#   DEPLOY_HOST   (bắt buộc) IP/tên server
#   DEPLOY_USER   user SSH              mặc định: thomas
#   DEPLOY_PORT   cổng SSH              mặc định: 22
#   DEPLOY_PATH   thư mục trên server   mặc định: /opt/thomas/pet-project/here-home-stay
#   SERVICE       tên service systemd   mặc định: homestay-chat
#   HEALTH_URL    URL kiểm tra sau deploy  mặc định: http://127.0.0.1:3200/api/health
#
# KHÔNG đụng tới: .env, data/ (SQLite lịch sử chat, KB, cài đặt), node_modules trên server.
set -euo pipefail
cd "$(dirname "$0")/.."

: "${DEPLOY_HOST:?Thiếu DEPLOY_HOST (vd: DEPLOY_HOST=1.2.3.4 ./deploy/deploy.sh)}"
DEPLOY_USER=${DEPLOY_USER:-thomas}
DEPLOY_PORT=${DEPLOY_PORT:-22}
DEPLOY_PATH=${DEPLOY_PATH:-/opt/thomas/pet-project/here-home-stay}
SERVICE=${SERVICE:-homestay-chat}
HEALTH_URL=${HEALTH_URL:-http://127.0.0.1:3200/api/health}
DRY=""; [ "${1:-}" = "--dry" ] && DRY="--dry-run"

SSH="ssh -p $DEPLOY_PORT"
TARGET="$DEPLOY_USER@$DEPLOY_HOST"

echo "== 1. Kiểm tra local (typecheck + test)"
npm run typecheck
npm test >/dev/null && echo "   test OK"

echo "== 2. Đẩy code lên $TARGET:$DEPLOY_PATH ${DRY:+(DRY RUN)}"
# KHÔNG dùng --delete cho data/ và .env: chỉ đẩy mã nguồn
rsync -az $DRY --itemize-changes -e "$SSH" \
  --exclude '.env' --exclude 'data/*.sqlite*' --exclude 'node_modules' --exclude 'dist' \
  --exclude 'deploy' --exclude 'tests' --exclude 'here-vt-crm' --exclude '.git' \
  ./ "$TARGET:$DEPLOY_PATH/"
[ -n "$DRY" ] && { echo "Dry run xong, chưa đổi gì."; exit 0; }

echo "== 3. Build + restart trên server"
$SSH "$TARGET" "set -e; cd '$DEPLOY_PATH'
  node -v | grep -qE '^v(2[4-9]|[3-9][0-9])' || { echo 'Server cần Node >= 24'; exit 1; }
  npm ci --no-audit --no-fund
  npm run build
  npm prune --omit=dev --no-audit --no-fund
  sudo systemctl restart '$SERVICE'
  sleep 2
  curl -fsS '$HEALTH_URL' && echo
  systemctl is-active '$SERVICE'"

echo "== Xong. Mở https://herevt-chat.v-servia.id.vn/admin.html (Ctrl+Shift+R) → tab 'Hội thoại'."
