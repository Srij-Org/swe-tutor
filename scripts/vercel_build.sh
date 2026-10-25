#!/bin/sh
# Vercel's build: the frontend in phone mode, into public/ (served as static files).
# pnpm at the version frontend/package.json names (Vercel's own may not read the lockfile).
set -e
PNPM="npx --yes pnpm@$(sed -n 's/.*"packageManager": "pnpm@\([^"]*\)".*/\1/p' frontend/package.json)"
cd frontend
$PNPM install --frozen-lockfile
VITE_TUTOR_MODE=cloud $PNPM build
cd ..
rm -rf public
cp -R frontend/dist public
