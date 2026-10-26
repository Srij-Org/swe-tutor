#!/bin/sh
# Render the web app's icons and the iPhone launch screen from their SVGs (macOS: AppKit draws them).
#   sh scripts/make_icons.sh
# scripts/app-icon.svg -> Home Screen icon and PWA icons; scripts/splash.svg -> the iPhone 15 Pro
# launch screen. (scripts/icon.svg, the Dock icon, is rendered by make_launcher.sh.)
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/frontend/public"
render() { osascript -l JavaScript "$ROOT/scripts/render_icon.js" "$@"; }
render "$ROOT/scripts/app-icon.svg" "$OUT/apple-touch-icon.png" 180
render "$ROOT/scripts/app-icon.svg" "$OUT/icon-192.png" 192
render "$ROOT/scripts/app-icon.svg" "$OUT/icon-512.png" 512
render "$ROOT/scripts/splash.svg" "$OUT/splash-1179x2556.png" 1179 2556
echo "Icons and launch screen written to $OUT"
