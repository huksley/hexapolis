#!/bin/bash
# Before/after ground shots at 1x and 2x, day and night, same town and framing
# each time. Usage: tools/shot-compare.sh <prefix>   (server on $PORT)
# Writes <prefix>-1x-day.png, <prefix>-2x-day.png, <prefix>-1x-night.png, <prefix>-2x-night.png
set -e
cd "$(dirname "$0")/.."
PREFIX="$1"
OUT="${2:-$TMPDIR/shots}"
mkdir -p "$OUT"
URL="http://localhost:${PORT:-43669}/"
for zoom in 1 2; do
  for night in 0 1; do
    JS="$(sed -e "s/__ZOOM__/$zoom/" -e "s/__NIGHT__/$night/" tools/shot-ground.js)"
    node tools/shot.js "$URL" "$OUT/$PREFIX-${zoom}x-$([ $night = 0 ] && echo day || echo night).png" "$JS" 2>&1 | grep -v '^pre:' | tail -1
  done
done
ls -la "$OUT/$PREFIX"-*.png
