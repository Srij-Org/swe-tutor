# `make dev` for Windows, which has no make: the API with auto-reload on :8765 plus the Vite dev
# server on :5173 (open that one). Ctrl+C stops both.
#   powershell -ExecutionPolicy Bypass -File scripts\dev.ps1
# Plain ASCII only (see install.ps1).
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
# The installer's own tools (scripts/install.ps1) when there's no uv or pnpm of your own.
$env:Path = "$env:Path;$Root\.tools\bin;$Root\.tools\node;$Root\.tools\pnpm\node_modules\.bin"

$api = Start-Process uv -ArgumentList 'run', 'tutor', '--no-browser', '--reload' -WorkingDirectory $Root -NoNewWindow -PassThru
try {
    & pnpm -C (Join-Path $Root 'frontend') dev
} finally {
    taskkill /PID $api.Id /T /F | Out-Null  # the API and the processes it started (reload, workers)
}
