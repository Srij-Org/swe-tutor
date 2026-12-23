# Start Personal Tutor (if it isn't running) and open it in your browser: what the Start menu and Desktop
# shortcuts run (scripts/install.ps1 makes them). The Windows twin of the Mac's Personal Tutor.app
# (scripts/make_launcher.sh). Quit stays in the app: Settings, About, Quit.
#
# Starting takes a few seconds (longer the first time, or with antivirus scanning), so a "starting"
# page opens at once and switches to the app when it answers. A second click while it starts just waits for the same start.
#
# Plain ASCII only (see install.ps1).
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Tools = Join-Path $Root '.tools'
$Python = Join-Path $Root '.venv\Scripts\python.exe'
New-Item -ItemType Directory -Force -Path $Tools | Out-Null

function Notice($text) {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show($text, 'Personal Tutor') | Out-Null
}

if (-not (Test-Path $Python)) { Notice 'Personal Tutor is not set up yet: double-click "Install Personal Tutor.cmd" first.'; exit 1 }

# The port (TUTOR_PORT, default 8765) as the app reads it.
$Port = (& $Python -c "from swe_tutor.config import get_settings; print(get_settings().port)").Trim()
$Url = "http://127.0.0.1:$Port"

function ServerUp() {
    # /api/status, as the Mac launcher asks (/api/health is the phone deployment's only).
    try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -Uri "$Url/api/status" | Out-Null; return $true }
    catch { return $false }
}

if (ServerUp) { Start-Process $Url; exit 0 }

# One launcher at a time: a second click while the first is starting the tutor does nothing more.
$mutex = New-Object System.Threading.Mutex($false, 'Local\SWETutorLauncher')
if (-not $mutex.WaitOne(0)) { exit 0 }
try {
    # A page that waits for the app and then opens it: it polls one of the app's own images, which
    # a file:// page may load from localhost (a fetch would be blocked).
    $starting = Join-Path $Tools 'starting.html'
    @"
<!doctype html><meta charset="utf-8"><title>Starting Personal Tutor</title>
<style>body{background:#0d0b0a;color:#e8ded6;font:16px system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0}
p{opacity:.8}</style>
<div><h1>Starting Personal Tutor&hellip;</h1><p>This page opens the app when it's ready.</p></div>
<script>
function ping(){var i=new Image();i.onload=function(){location.href='$Url'};i.onerror=function(){setTimeout(ping,1000)};i.src='$Url/icon-192.png?'+Date.now()}
ping()
</script>
"@ | Set-Content -Encoding ASCII $starting
    Start-Process $starting

    Start-Process -FilePath $Python -ArgumentList '-m', 'swe_tutor', '--no-browser' -WorkingDirectory $Root `
        -WindowStyle Hidden -RedirectStandardOutput (Join-Path $Tools 'tutor.log') `
        -RedirectStandardError (Join-Path $Tools 'tutor-errors.log')
    $deadline = (Get-Date).AddSeconds(180)
    while (-not (ServerUp)) {
        if ((Get-Date) -gt $deadline) {
            Notice "Personal Tutor didn't start. The log at $(Join-Path $Tools 'tutor-errors.log') says why."
            exit 1
        }
        Start-Sleep -Seconds 1
    }
} finally {
    $mutex.ReleaseMutex()
}
