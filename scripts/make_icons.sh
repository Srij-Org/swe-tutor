#!/bin/sh
# Render the web app's icons and the iPhone launch screen from their SVGs (macOS: AppKit draws them).
#   sh scripts/make_icons.sh
# scripts/app-icon.svg -> Home Screen icon and PWA icons; scripts/splash.svg -> the iPhone 15 Pro
# launch screen; scripts/icon.svg -> scripts/icon.ico for Windows. (On the Mac, make_launcher.sh
# renders icon.svg as the Dock icon.)
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/frontend/public"
render() { osascript -l JavaScript "$ROOT/scripts/render_icon.js" "$@"; }
render "$ROOT/scripts/app-icon.svg" "$OUT/apple-touch-icon.png" 180
render "$ROOT/scripts/app-icon.svg" "$OUT/icon-192.png" 192
render "$ROOT/scripts/app-icon.svg" "$OUT/icon-512.png" 512
render "$ROOT/scripts/splash.svg" "$OUT/splash-1179x2556.png" 1179 2556
# The Windows shortcuts' icon (scripts/install.ps1), committed so Windows needs nothing to draw it.
ICO_TMP="$(mktemp -d)"
render "$ROOT/scripts/icon.svg" "$ICO_TMP/icon-256.png" 256
for size in 16 32 48; do sips -z "$size" "$size" "$ICO_TMP/icon-256.png" --out "$ICO_TMP/icon-$size.png" > /dev/null; done
python3 "$ROOT/scripts/png_to_ico.py" "$ROOT/scripts/icon.ico" "$ICO_TMP/icon-16.png" "$ICO_TMP/icon-32.png" \
    "$ICO_TMP/icon-48.png" "$ICO_TMP/icon-256.png"
rm -r "$ICO_TMP"
echo "Icons and launch screen written to $OUT"
