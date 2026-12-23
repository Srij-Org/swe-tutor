# Sets Personal Tutor up from scratch on Windows, for someone who has never used a terminal: run it by
# double-clicking "Install Personal Tutor.cmd" (see START-HERE.md). Safe to run again: it updates what
# changed. The Windows twin of scripts/install.sh, step for step.
#
# It needs no admin password. Its tools go in .tools\ inside this folder: uv (which fetches Python)
# and Node.js with pnpm (which build the app's screens), each a pinned version checked against the
# checksum in scripts\tools.lock. Outside this folder it adds only: Git for Windows if you have no
# git (it asks first), Personal Tutor in the Start menu and on the Desktop, and the usual caches of uv
# and pnpm. Tools you already have (uv, Node 22.13+, pnpm) are used instead.
#
#   -NoStart       set everything up, but don't open the tutor at the end
#   -NoShortcuts   don't add Personal Tutor to the Start menu and Desktop
#   -FreshTools    download the pinned tools even if you have your own (CI uses this)
#   -WithMl        also install the machine-learning extra (PyTorch). The choice is saved in
#                  .tools\extras, and later runs keep it, because a plain `uv sync` would remove it.
#
# Keep this file plain ASCII: Windows PowerShell 5.1 reads a file without a byte-order mark in the
# system's legacy code page, so any other character would come out garbled.
param([switch]$NoStart, [switch]$NoShortcuts, [switch]$FreshTools, [switch]$WithMl)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'  # Invoke-WebRequest is many times slower drawing progress
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Root = Split-Path -Parent $PSScriptRoot
$Tools = Join-Path $Root '.tools'
$Lock = @{}
foreach ($line in Get-Content (Join-Path $PSScriptRoot 'tools.lock')) {
    if ($line -match '^\s*([^#=\s][^=]*)=(.+)$') { $Lock[$Matches[1].Trim()] = $Matches[2].Trim() }
}
$UvVersion = $Lock['uv']
$NodeVersion = $Lock['node']

# ------------------------------------------------------------------ output

$script:Step = 0
$Total = 6
function Step($text) { $script:Step++; Write-Host ''; Write-Host "[$script:Step/$Total] $text" -ForegroundColor White }
function Say($text) { Write-Host "      $text" }
function Fail($text) {
    Write-Host ''
    Write-Host "Setup stopped: $text" -ForegroundColor Red
    Write-Host 'Nothing is broken. Once that is sorted out, run the installer again.'
    exit 1
}
trap {
    Write-Host ''
    Write-Host "Something went wrong (step $script:Step of $Total): $_" -ForegroundColor Red
    Write-Host 'Nothing is broken: you can run the installer again. If it stops in the same place, send a'
    Write-Host 'screenshot of this window to whoever gave you Personal Tutor.'
    exit 1
}

# Yes or no from the person at the keyboard; no when nobody is there to answer.
function Ask($question) {
    if (-not [Environment]::UserInteractive -or [Console]::IsInputRedirected) { return $false }
    $answer = Read-Host "      $question [Y/n]"
    return -not ($answer -match '^[Nn]')
}

function AskNo($question) {
    if (-not [Environment]::UserInteractive -or [Console]::IsInputRedirected) { return $false }
    $answer = Read-Host "      $question [y/N]"
    return $answer -match '^[Yy]'
}

# Run a program and stop if it fails (a native program's exit code doesn't stop PowerShell). No
# param block, so flags like -C reach the program instead of being taken as this function's own.
function Run {
    $exe = $args[0]
    $rest = @($args | Select-Object -Skip 1)
    & $exe @rest
    if ($LASTEXITCODE -ne 0) { throw "$(Split-Path -Leaf $exe) $($rest -join ' ') failed (exit code $LASTEXITCODE)" }
}

function VersionAtLeast($have, $need) {
    $h = ($have -replace '[^0-9.].*$', '').Split('.') + @('0', '0', '0')
    $n = $need.Split('.') + @('0', '0', '0')
    for ($i = 0; $i -lt 3; $i++) {
        if ([int]$h[$i] -gt [int]$n[$i]) { return $true }
        if ([int]$h[$i] -lt [int]$n[$i]) { return $false }
    }
    return $true
}

# Fetch a file and check it's exactly the one the release published.
function Download($url, $file) {
    $name = Split-Path -Leaf $url
    $want = $Lock[$name]
    if (-not $want) { Fail "scripts\tools.lock has no checksum for $name." }
    try { Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $file }
    catch { Fail "couldn't download $name. Check that you're online, then run the installer again." }
    if ((Get-FileHash -Algorithm SHA256 $file).Hash.ToLower() -ne $want) {
        Remove-Item -Force $file
        Fail "the download of $name came through damaged. Run the installer again."
    }
}

function NewTemp() {
    $dir = Join-Path ([IO.Path]::GetTempPath()) ("swe-tutor-" + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $dir | Out-Null
    return $dir
}

# PATH as Windows has it now (an installer that just ran may have added to it).
function RefreshPath() {
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}

# ------------------------------------------------------------------ 1. this computer

Step 'Checking this computer'
if ([Environment]::OSVersion.Version.Major -lt 10) { Fail 'Personal Tutor needs Windows 10 or 11.' }
$arch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString()
switch ($arch) {
    'X64' { $Arch = 'x64' }
    'Arm64' { $Arch = 'arm64' }
    default { Fail "this computer's processor ($arch) isn't supported." }
}

# Where this folder lives. Downloads gets cleared out, and OneDrive (which often holds Desktop and
# Documents) can remove files to save space; the tutor's data and tools belong somewhere stable.
$risky = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('MyDocuments'),
    (Join-Path $HOME 'Downloads'), $env:OneDrive, $env:OneDriveConsumer, $env:OneDriveCommercial) | Where-Object { $_ }
foreach ($place in $risky) {
    if ($Root.StartsWith($place.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
        Say "This folder is at $Root."
        Say 'Downloads can get cleared out, and OneDrive (which often holds Desktop and Documents) can'
        Say 'remove files to save space. Your user folder is a safer place for it:'
        Say "move this folder to $(Join-Path $HOME 'swe-tutor') in File Explorer, then run the installer again there."
        if (-not (Ask 'Install here anyway?')) { Fail 'move the folder first.' }
        break
    }
}

$drive = (Get-Item $Root).PSDrive
$freeGb = if ($drive) { [math]::Floor($drive.Free / 1GB) } else { 99 }  # a network folder: can't tell
if ($freeGb -lt 3) { Fail "there's only about $freeGb GB free on drive $($drive.Name):; Personal Tutor needs about 3 GB. Free up some space first." }
Say "OK: Windows $([Environment]::OSVersion.Version), $Arch, $freeGb GB free."
New-Item -ItemType Directory -Force -Path (Join-Path $Tools 'bin') | Out-Null

# ------------------------------------------------------------------ 2. git (with Git Bash)

Step 'Git for Windows'
# git keeps your notes' history, and the tutor teaches it; Git Bash, which comes with it, runs the
# shell questions and a codebase's tests (src/swe_tutor/runner/bash.py).
if (Get-Command git -ErrorAction SilentlyContinue) {
    Say 'Already installed.'
} else {
    Say 'Personal Tutor needs Git for Windows (free). It includes Git Bash, which runs the shell questions.'
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if ($winget -and (Ask 'Install it now with winget? (it accepts Git''s licence, the GPL)')) {
        Run $winget.Source install --id Git.Git --exact --source winget --accept-package-agreements --accept-source-agreements
        RefreshPath
    }
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
        Fail 'install Git for Windows from https://git-scm.com/download/win (the default options are fine), then run the installer again.'
    }
    Say 'Installed.'
}

# ------------------------------------------------------------------ 3. uv, Python and packages

Step "Python and the tutor's Python packages"
$localUv = Join-Path $Tools 'bin\uv.exe'
$ownUv = Get-Command uv -ErrorAction SilentlyContinue
$ownUvVersion = if ($ownUv) { ([string](& $ownUv.Source --version)).Split(' ')[1] } else { '0' }
if ((Test-Path $localUv) -and ((& $localUv --version) -match " $([regex]::Escape($UvVersion))")) {
    $Uv = $localUv
} elseif ($ownUv -and -not $FreshTools -and (VersionAtLeast $ownUvVersion '0.12')) {
    $Uv = $ownUv.Source
} else {
    $target = if ($Arch -eq 'arm64') { 'aarch64-pc-windows-msvc' } else { 'x86_64-pc-windows-msvc' }
    Say "Downloading uv $UvVersion (it installs Python for the tutor)..."
    $tmp = NewTemp
    Download "https://github.com/astral-sh/uv/releases/download/$UvVersion/uv-$target.zip" (Join-Path $tmp 'uv.zip')
    Expand-Archive -Path (Join-Path $tmp 'uv.zip') -DestinationPath $tmp -Force
    foreach ($exe in 'uv.exe', 'uvx.exe', 'uvw.exe') { Move-Item -Force (Join-Path $tmp $exe) (Join-Path $Tools 'bin') }
    Remove-Item -Recurse -Force $tmp
    $Uv = $localUv
}
# The machine-learning extra is opt-in, and the answer is remembered: uv sync is exact, so a
# later run without --extra ml would uninstall PyTorch.
$Extras = Join-Path $Tools 'extras'
$saved = Test-Path $Extras
$with = $false
if ($saved -and (Select-String -Path $Extras -Pattern '^ml$' -Quiet)) { $with = $true }
if ($WithMl) { $with = $true }
$interactive = [Environment]::UserInteractive -and -not [Console]::IsInputRedirected
if (-not $saved -and -not $WithMl -and $interactive) {
    if (AskNo 'Also install the machine-learning extra (PyTorch, a large download)? It lets the review scheduler learn from your own reviews.') {
        $with = $true
    }
    New-Item -ItemType Directory -Force -Path $Tools | Out-Null
    if ($with) { Set-Content -Path $Extras -Value 'ml' -Encoding ascii } else { Set-Content -Path $Extras -Value '' -Encoding ascii }
} elseif ($WithMl) {
    New-Item -ItemType Directory -Force -Path $Tools | Out-Null
    Set-Content -Path $Extras -Value 'ml' -Encoding ascii
}
Say 'Installing Python and packages (the first time takes a few minutes)...'
if ($with) {
    Say 'Including the machine-learning extra.'
    Run $Uv sync --directory $Root --extra ml
} else {
    Run $Uv sync --directory $Root
}
$Python = Join-Path $Root '.venv\Scripts\python.exe'
Say "Done: $(& $Python --version)."

# ------------------------------------------------------------------ 4. Node.js and pnpm

Step "Node.js (it builds the app's screens)"
$localNode = Join-Path $Tools 'node\node.exe'
$ownNode = Get-Command node -ErrorAction SilentlyContinue
$ownNodeVersion = if ($ownNode) { ([string](& $ownNode.Source --version)) -replace '^v', '' } else { '0' }
if ((Test-Path $localNode) -and ((& $localNode --version) -eq "v$NodeVersion")) {
    $NodeDir = Split-Path $localNode
} elseif ($ownNode -and -not $FreshTools -and (VersionAtLeast $ownNodeVersion '22.13')) {
    $NodeDir = Split-Path $ownNode.Source
} else {
    $platform = "win-$Arch"
    Say "Downloading Node.js $NodeVersion..."
    $tmp = NewTemp
    Download "https://nodejs.org/dist/v$NodeVersion/node-v$NodeVersion-$platform.zip" (Join-Path $tmp 'node.zip')
    Expand-Archive -Path (Join-Path $tmp 'node.zip') -DestinationPath $tmp -Force
    foreach ($old in 'node', 'pnpm') { $p = Join-Path $Tools $old; if (Test-Path $p) { Remove-Item -Recurse -Force $p } }
    Move-Item (Join-Path $tmp "node-v$NodeVersion-$platform") (Join-Path $Tools 'node')
    Remove-Item -Recurse -Force $tmp
    $NodeDir = Join-Path $Tools 'node'
    & $localNode --version | Out-Null
    if ($LASTEXITCODE -ne 0) { Fail "Node.js doesn't run on this computer." }
}
$env:Path = "$NodeDir;$env:Path"

$PnpmVersion = ((Get-Content -Raw (Join-Path $Root 'frontend\package.json') | ConvertFrom-Json).packageManager -replace '^pnpm@', '')
$localPnpm = Join-Path $Tools 'pnpm\node_modules\.bin\pnpm.cmd'
$ownPnpm = Get-Command pnpm -ErrorAction SilentlyContinue
$ownPnpmVersion = if ($ownPnpm) { [string](& $ownPnpm.Source --version) } else { '0' }
if ((Test-Path $localPnpm) -and ((& $localPnpm --version) -eq $PnpmVersion)) {
    $Pnpm = $localPnpm
} elseif ($ownPnpm -and -not $FreshTools -and (VersionAtLeast $ownPnpmVersion '10')) {
    $Pnpm = $ownPnpm.Source  # it switches itself to the version package.json names
} else {
    Say "Installing pnpm $PnpmVersion..."
    $p = Join-Path $Tools 'pnpm'
    if (Test-Path $p) { Remove-Item -Recurse -Force $p }
    Run (Join-Path $NodeDir 'npm.cmd') install --prefix $p --no-fund --no-audit --loglevel=error "pnpm@$PnpmVersion"
    $Pnpm = $localPnpm
}
Say "Done: Node.js $((& (Join-Path $NodeDir 'node.exe') --version) -replace '^v', ''), pnpm $(& $Pnpm --version)."

# ------------------------------------------------------------------ 5. the app's screens

Step 'Building the app'
Say "Installing the app's building blocks (a few minutes the first time)..."
$env:CI = 'true'
Run $Pnpm -C (Join-Path $Root 'frontend') install --frozen-lockfile --config.confirmModulesPurge=false
Say 'Building...'
$buildLog = Join-Path $Tools 'build.log'
# PowerShell 5.1 turns a redirected program's warnings into stopping errors under 'Stop'.
$ErrorActionPreference = 'Continue'
& $Pnpm -C (Join-Path $Root 'frontend') run build *> $buildLog
$built = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
if ($built -ne 0) {
    Get-Content $buildLog -Tail 20 | Write-Host
    Fail 'building the app failed (the full log is in .tools\build.log).'
}
Say 'Done.'

# ------------------------------------------------------------------ 6. shortcuts, then start it

Step 'Adding Personal Tutor to the Start menu and your Desktop'
if ($NoShortcuts) {
    Say 'Skipped (-NoShortcuts).'
} else {
    $shell = New-Object -ComObject WScript.Shell
    $places = @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))
    # An install from before the rename keeps its SWE Tutor shortcuts (pinned ones point at them).
    $appName = 'Personal Tutor'
    $programs = $places[0]
    if ((Test-Path (Join-Path $programs 'SWE Tutor.lnk')) -and -not (Test-Path (Join-Path $programs "$appName.lnk"))) { $appName = 'SWE Tutor' }
    foreach ($place in $places) {
        $link = $shell.CreateShortcut((Join-Path $place "$appName.lnk"))
        $link.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $link.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$(Join-Path $PSScriptRoot 'launch.ps1')`""
        $link.WorkingDirectory = $Root
        $link.IconLocation = Join-Path $PSScriptRoot 'icon.ico'
        $link.WindowStyle = 7  # minimised: no window flashes up while it starts the tutor
        $link.Description = "Start $appName and open it in your browser"
        $link.Save()
    }
    Say 'Added.'
}

Write-Host ''
Write-Host 'All set!' -ForegroundColor Green
if (-not $NoStart) {
    & (Join-Path $PSScriptRoot 'launch.ps1')
    Say 'Personal Tutor is opening in your web browser.'
}
Say 'Next time, open Personal Tutor from the Start menu or your Desktop.'
Say 'To stop it, use Quit in its Settings, under About.'
Say 'You can close this window.'
