#!/bin/bash
# Bật CRM Here Vũng Tàu (bản chạy local, cổng trong .env). Tắt: ./stop.sh
cd "$(dirname "$0")" || exit 1
alive() { [ -f "$1" ] && ps -p "$(cat "$1")" -o command= 2>/dev/null | grep -q "$2"; }
alive server.pid "server.js" || { ( set -a; . ./.env; set +a; exec nohup node server.js ) >> server.log 2>&1 & echo $! > server.pid; }
sleep 1; curl -sf -m 3 "http://127.0.0.1:$(. ./.env; echo $PORT)/health" && echo
