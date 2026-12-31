#!/bin/bash
# Chạy toàn bộ demo local:  ./demo.sh        (bật)   ./demo.sh stop   (tắt)
#   Thomas Platform (LLM)  http://localhost:3000/platform
#   Homestay agent         http://localhost:3200   (gọi LLM qua platform)
#   Landing page Here VT   http://localhost:3314   (có widget chat)
cd "$(dirname "$0")" || exit 1
D=.demo; mkdir -p $D
HS=pet-project/here-home-stay
stop_one() { [ -f $D/$1.pid ] && kill "$(cat $D/$1.pid)" 2>/dev/null; rm -f $D/$1.pid; }

if [ "$1" = stop ]; then stop_one platform; stop_one homestay; echo "Đã tắt platform + homestay (landing CRM tắt bằng $HS/here-vt-crm/stop.sh)"; exit 0; fi

up() { curl -sf -m 2 "$1" >/dev/null; }
up_port() { lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }

echo "== 1. Ollama"
if ! command -v ollama >/dev/null; then echo "✗ Chưa cài Ollama. Chạy: brew install ollama"; exit 1; fi
up http://127.0.0.1:11434/api/tags || { echo "  đang bật ollama serve…"; nohup ollama serve >$D/ollama.log 2>&1 & sleep 3; }
up http://127.0.0.1:11434/api/tags || { echo "✗ Ollama không chạy (xem $D/ollama.log)"; exit 1; }
ollama list | grep -q "qwen3:0.6b" || echo "  ⚠ Chưa có model. Chạy: npm run model:pull   (hoặc bấm nút Tải model ở /platform)"

echo "== 2. Thomas Platform :3000"
up_port 3000 && echo "  đã chạy sẵn" || { nohup node server.js >$D/platform.log 2>&1 & echo $! >$D/platform.pid; sleep 1; }

echo "== 3. Homestay agent :3200"
up_port 3200 && echo "  đã chạy sẵn" || { (cd $HS && nohup node dist/src/server.js >../../.demo/homestay.log 2>&1 & echo $! >../../.demo/homestay.pid); sleep 2; }

echo "== 4. Landing page :3314"
up_port 3314 && echo "  đã chạy sẵn" || $HS/here-vt-crm/start.sh

echo; curl -s localhost:3200/api/health | head -c 200; echo
echo "→ Landing:  http://localhost:3314"
echo "→ Platform: http://localhost:3000/platform"
