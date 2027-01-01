#!/bin/bash
# Bật web + đường hầm https://nail.v-servia.id.vn (chạy lại sau khi máy khởi động lại). Tắt: ./stop.sh
cd "$(dirname "$0")" || exit 1
alive() { [ -f "$1" ] && ps -p "$(cat "$1")" -o command= 2>/dev/null | grep -q "$2"; }
alive server.pid "server.js" || { PORT=3320 nohup node --env-file-if-exists=.env server.js >> server.log 2>&1 & echo $! > server.pid; }
alive tunnel.pid "nail-studio" || { nohup cloudflared tunnel --config ~/.cloudflared/nail-studio.yml run nail-studio >> tunnel.log 2>&1 & echo $! > tunnel.pid; }
echo "https://nail.v-servia.id.vn"
