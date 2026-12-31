#!/bin/bash
cd "$(dirname "$0")" || exit 1
[ -f server.pid ] && ps -p "$(cat server.pid)" -o command= 2>/dev/null | grep -q "server.js" && kill "$(cat server.pid)"; rm -f server.pid
