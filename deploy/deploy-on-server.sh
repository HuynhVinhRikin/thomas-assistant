#!/usr/bin/env bash
# Deploy lên server, CHẠY TRÊN SERVER (root). Một lệnh, lần nào cũng giống nhau:
#
#   cd /tmp && rm -rf thomas-new && git clone --depth 1 https://github.com/HuynhVinhRikin/thomas-assistant.git thomas-new
#   bash thomas-new/deploy/deploy-on-server.sh all          # hoặc: platform | herevt | classifier
#
# Cấu trúc server (đã xác nhận):
#   platform   /opt/thomas   service thomas         cổng 3000   (thomas.v-servia.id.vn)
#   chat+CRM   /opt/herevt   service herevt-agent   cổng 3200   (herevt-chat.v-servia.id.vn), CRM Here nhúng trong cùng tiến trình
#   PhoBERT    /opt/thomas/classifier   service thomas-classifier   cổng 3100, chỉ 127.0.0.1 (cài một lần: deploy-on-server.sh classifier)
# Không bao giờ đụng: .env, data/ (SQLite, KB, khóa API, cài đặt), node_modules. Luôn sao lưu trước khi ghi đè.
set -euo pipefail

WHAT="${1:-all}"
SRC="$(cd "$(dirname "$0")/.." && pwd)"
STAMP="$(date +%F-%H%M)"
BAK=/root/backups; mkdir -p "$BAK"

PLATFORM_DIR="${PLATFORM_DIR:-/opt/thomas}";  PLATFORM_SVC="${PLATFORM_SVC:-thomas}";       PLATFORM_PORT="${PLATFORM_PORT:-3000}"
HEREVT_DIR="${HEREVT_DIR:-/opt/herevt}";      HEREVT_SVC="${HEREVT_SVC:-herevt-agent}";     HEREVT_PORT="${HEREVT_PORT:-3200}"

say() { printf '\n== %s\n' "$*"; }
die() { printf '\nLỖI: %s\nDừng lại, chưa chạy tiếp. Bản sao lưu ở %s\n' "$*" "$BAK" >&2; exit 1; }

want_version() { node -p "require('$1/package.json').version"; }

# chờ service lên rồi đọc /api/health; so version với package.json vừa đưa lên
verify() { # $1 tên  $2 cổng  $3 version mong đợi
  local out="" i
  for i in 1 2 3 4 5 6 7 8; do out="$(curl -fsS --max-time 3 "http://127.0.0.1:$2/api/health" 2>/dev/null || true)"; [ -n "$out" ] && break; sleep 2; done
  [ -n "$out" ] || die "$1: không gọi được /api/health ở cổng $2. Xem log: journalctl -u $4 -n 50 --no-pager"
  echo "   health: $out"
  echo "$out" | grep -q "\"version\":\"$3\"" || die "$1: health không báo version $3 (đang chạy bản khác)"
  echo "   OK: $1 đang chạy phiên bản $3"
}

deploy_platform() {
  say "Platform → $PLATFORM_DIR"
  [ -d "$PLATFORM_DIR" ] || die "không có $PLATFORM_DIR"
  tar czf "$BAK/thomas-$STAMP.tgz" -C "$PLATFORM_DIR" --exclude=node_modules . && echo "   sao lưu: $BAK/thomas-$STAMP.tgz"
  # --delete chỉ dọn file thừa trong phần code; data/ và .env được loại trừ nên không bị xóa
  rsync -az --delete --exclude '.git' --exclude '.github' --exclude 'test' --exclude 'pet-project' --exclude 'data' --exclude '.env' --exclude 'node_modules' --exclude 'classifier/venv' "$SRC/" "$PLATFORM_DIR/"
  (cd "$PLATFORM_DIR" && npm ci --omit=dev --no-audit --no-fund)
  systemctl restart "$PLATFORM_SVC"
  if systemctl is-enabled --quiet thomas-classifier 2>/dev/null; then systemctl restart thomas-classifier && echo "   đã khởi động lại thomas-classifier (code mới)"; fi
  verify platform "$PLATFORM_PORT" "$(want_version "$SRC")" "$PLATFORM_SVC"
}

deploy_herevt() {
  say "Chat + CRM Here VT → $HEREVT_DIR"
  [ -d "$HEREVT_DIR" ] || die "không có $HEREVT_DIR"
  local APP="$SRC/pet-project/here-home-stay"
  [ -f "$APP/here-vt-crm/server.js" ] || die "thiếu here-vt-crm/server.js trong mã nguồn (CRM nhúng cần thư mục này)"
  local major; major="$(node -p 'process.versions.node.split(".")[0]')"
  [ "$major" -ge 24 ] || die "cần Node >= 24 (đang $(node -v)), vì dùng SQLite có sẵn của Node"
  tar czf "$BAK/herevt-$STAMP.tgz" -C "$HEREVT_DIR" --exclude=node_modules . && echo "   sao lưu: $BAK/herevt-$STAMP.tgz"
  # không --delete; loại trừ .env, data (mọi cấp, gồm here-vt-crm/data), dist (build lại), test, file chạy thử
  rsync -rlt --no-perms --exclude '.env' --exclude 'data' --exclude 'node_modules' --exclude 'dist' --exclude 'tests' --exclude 'scenario-runs' --exclude 'deploy' --exclude '*.log' --exclude '*.pid' "$APP/" "$HEREVT_DIR/"
  (cd "$HEREVT_DIR" && npm ci --no-audit --no-fund && npm run build && npm prune --omit=dev --no-audit --no-fund)
  systemctl restart "$HEREVT_SVC"
  verify chat "$HEREVT_PORT" "$(want_version "$APP")" "$HEREVT_SVC"
  [ -f "$HEREVT_DIR/public/admin-app.js" ] && [ -f "$HEREVT_DIR/here-vt-crm/server.js" ] || die "thiếu admin-app.js hoặc here-vt-crm/server.js sau khi chép"
  echo "   OK: admin CRM + thư mục here-vt-crm đã có"
}

# Service PhoBERT: chạy các bộ phân loại đã fine-tune (ONNX int8). Cài một lần, sau đó deploy platform tự khởi động lại nó.
deploy_classifier() {
  say "PhoBERT classifier → $PLATFORM_DIR/classifier (service thomas-classifier, cổng 3100, chỉ nghe 127.0.0.1)"
  [ -f "$PLATFORM_DIR/classifier/server.py" ] || die "chưa có $PLATFORM_DIR/classifier: chạy deploy-on-server.sh platform trước"
  command -v python3 >/dev/null || die "máy chưa có python3"
  python3 -c 'import venv, ensurepip' 2>/dev/null || { echo "   cài python3-venv…"; DEBIAN_FRONTEND=noninteractive apt-get install -y python3-venv >/dev/null || die "không cài được python3-venv"; }
  [ -x "$PLATFORM_DIR/classifier/venv/bin/python" ] || python3 -m venv "$PLATFORM_DIR/classifier/venv"
  "$PLATFORM_DIR/classifier/venv/bin/pip" install -q --upgrade pip
  "$PLATFORM_DIR/classifier/venv/bin/pip" install -q -r "$PLATFORM_DIR/classifier/requirements.txt" || die "pip install lỗi (xem thông báo phía trên)"
  mkdir -p "$PLATFORM_DIR/data/classifiers"
  cat > /etc/systemd/system/thomas-classifier.service <<UNIT
[Unit]
Description=Thomas classifier (PhoBERT ONNX) cho Platform
After=network.target

[Service]
WorkingDirectory=$PLATFORM_DIR
ExecStart=$PLATFORM_DIR/classifier/venv/bin/python classifier/server.py
Environment=CLASSIFIER_DIR=$PLATFORM_DIR/data/classifiers
Environment=CLASSIFIER_THREADS=1
Environment=HF_HUB_OFFLINE=1
Restart=always
RestartSec=3
Nice=5
MemoryMax=900M

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload
  systemctl enable --now thomas-classifier >/dev/null 2>&1
  systemctl restart thomas-classifier
  local out="" i
  for i in 1 2 3 4 5 6 7 8 9 10; do out="$(curl -fsS --max-time 3 http://127.0.0.1:3100/health 2>/dev/null || true)"; [ -n "$out" ] && break; sleep 2; done
  [ -n "$out" ] || die "thomas-classifier không lên. Xem log: journalctl -u thomas-classifier -n 50 --no-pager"
  echo "   health: $(echo "$out" | head -c 300)"
  echo "   OK: service PhoBERT chạy. Tải bộ phân loại (.tgz) lên ở /platform → Monitor → Bộ phân loại PhoBERT"
}

case "$WHAT" in
  platform) deploy_platform ;;
  herevt)   deploy_herevt ;;
  all)      deploy_platform; deploy_herevt ;;
  classifier) deploy_classifier ;;
  *) die "dùng: deploy-on-server.sh platform|herevt|all|classifier" ;;
esac

say "XONG. Việc cần kiểm tra bằng mắt (Ctrl+Shift+R từng trang):"
cat <<'E'
  [ ] thomas.v-servia.id.vn/platform         thấy tab: Tổng quan · Chat thử · Phòng lab · Monitor …
  [ ] herevt-chat…/admin.html                giao diện CRM Here, cuối thanh bên có nhóm "Trợ lý AI"
  [ ] herevt-live-demo…  (landing, bấm chat)   hỏi "xem các phòng" thấy thẻ phòng trượt ngang
  [ ] Admin → Trợ lý AI → Hội thoại          có cuộc chat vừa hỏi
  [ ] Rồi chạy bộ kịch bản:  npx tsx scripts/scenarios.ts --base https://herevt-chat.v-servia.id.vn
Lỗi thì khôi phục: tar xzf /root/backups/<file>.tgz -C <thư mục> && systemctl restart <service>
E
