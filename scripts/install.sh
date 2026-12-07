#!/bin/bash
# Sets Personal Tutor up from scratch, for someone who has never used a terminal: run it through
# "Install Personal Tutor.command" (see START-HERE.md). Safe to run again: it updates what changed.
#
# It needs no admin password. Its tools go in .tools/ inside this folder: uv (which fetches Python)
# and Node.js with pnpm (which build the app's screens), each a pinned version checked against the
# checksum below. Outside this folder it adds only: Apple's command line developer tools (git; macOS
# asks first), the Personal Tutor app in ~/Applications with a shortcut on the Desktop, and the usual
# caches of uv and pnpm. Tools you already have (uv, Node 22.13+, pnpm) are used instead.
#
#   --no-start   set everything up, but don't open the tutor at the end
#   --with-ml    also install the machine-learning extra (PyTorch). The choice is saved in
#                .tools/extras, and later runs keep it, because a plain `uv sync` would remove it.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOOLS="$ROOT/.tools"
# Pinned versions and download checksums, shared with install.ps1 (Windows).
lock() { awk -F= -v k="$1" '$1 == k { print $2 }' "$ROOT/scripts/tools.lock"; }
UV_VERSION="$(lock uv)"
NODE_VERSION="$(lock node)"
uv_sha256() { lock "uv-$1.tar.gz"; }
node_sha256() { lock "node-v$NODE_VERSION-$1.tar.gz"; }
START=1
WITH_ML=0
ML_FLAG=0
for arg in "$@"; do
    case "$arg" in
        --no-start) START=0 ;;
        --with-ml) ML_FLAG=1 ;;
        *) echo "Unknown option: $arg (they are --no-start and --with-ml)"; exit 2 ;;
    esac
done

# ------------------------------------------------------------------ output

if [ -t 1 ]; then
    BOLD=$'\033[1m' RED=$'\033[31m' GREEN=$'\033[32m' RESET=$'\033[0m'
else
    BOLD="" RED="" GREEN="" RESET=""
fi
STEP=0
TOTAL=6
step() { STEP=$((STEP + 1)); printf '\n%s[%d/%d] %s%s\n' "$BOLD" "$STEP" "$TOTAL" "$1" "$RESET"; }
say() { printf '      %s\n' "$@"; }
fail() {
    trap - ERR
    printf '\n%sSetup stopped: %s%s\n' "$RED" "$1" "$RESET" >&2
    printf 'Nothing is broken. Once that is sorted out, run the installer again.\n' >&2
    exit 1
}
on_error() {
    printf '\n%sSomething went wrong (step %d of %d, %s line %s).%s\n' "$RED" "$STEP" "$TOTAL" \
        "$(basename "${BASH_SOURCE[0]}")" "$1" "$RESET" >&2
    printf 'Nothing is broken: you can run the installer again. If it stops in the same place, send a\n' >&2
    printf 'screenshot of this window to whoever gave you Personal Tutor.\n' >&2
}
trap 'on_error $LINENO' ERR

# Yes or no from the person at the keyboard; no when nobody is there to answer.
ask() {
    local answer=""
    [ -t 0 ] || return 1
    printf '      %s [Y/n] ' "$1"
    read -r answer || return 1
    case "$answer" in [Nn]*) return 1 ;; *) return 0 ;; esac
}

# The same, defaulting to no.
ask_no() {
    local answer=""
    [ -t 0 ] || return 1
    printf '      %s [y/N] ' "$1"
    read -r answer || return 1
    case "$answer" in [Yy]*) return 0 ;; *) return 1 ;; esac
}

# version_at_least 22.14.0 22.13 → true. Compares up to three numeric parts.
version_at_least() {
    local IFS=.
    local -a have=($1) need=($2)
    local i h n
    for i in 0 1 2; do
        h="${have[i]:-0}"; h="${h%%[!0-9]*}"; h="${h:-0}"
        n="${need[i]:-0}"
        if [ "$h" -gt "$n" ]; then return 0; fi
        if [ "$h" -lt "$n" ]; then return 1; fi
    done
    return 0
}

sha256_of() {
    if command -v shasum > /dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1
    elif command -v sha256sum > /dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
    else openssl dgst -sha256 "$1" | sed 's/.*= *//'
    fi
}

# download URL SHA256 FILE: fetch it and check it's exactly the file the release published.
download() {
    curl -fL --retry 3 --progress-bar -o "$3" "$1" \
        || fail "couldn't download $(basename "$1"). Check that you're online, then run the installer again."
    if [ "$(sha256_of "$3")" != "$2" ]; then
        rm -f "$3"
        fail "the download of $(basename "$1") came through damaged. Run the installer again."
    fi
}

# ------------------------------------------------------------------ 1. this computer

step "Checking this computer"
case "$(uname -s)" in
    Darwin) OS=mac ;;
    Linux) OS=linux ;;
    *) fail "this installer is for a Mac or Linux. On Windows, double-click \"Install Personal Tutor.cmd\" instead." ;;
esac
case "$(uname -m)" in
    arm64 | aarch64) ARCH=arm64 ;;
    x86_64 | amd64) ARCH=x64 ;;
    *) fail "this computer's processor ($(uname -m)) isn't supported." ;;
esac
# An Apple silicon Mac whose Terminal runs under Rosetta still gets the native tools.
if [ "$OS" = mac ] && [ "$(sysctl -in hw.optional.arm64 2>/dev/null)" = 1 ]; then ARCH=arm64; fi
command -v curl > /dev/null 2>&1 || fail "this computer has no curl, which the installer needs to download things."

if [ "$OS" = mac ]; then
    MACOS="$(sw_vers -productVersion)"
    version_at_least "$MACOS" 13 \
        || fail "Personal Tutor needs macOS 13 (Ventura) or newer; this Mac has $MACOS. Update it in System Settings → General → Software Update."
fi

# Where this folder lives. Downloads gets cleared out, and Desktop and Documents are often synced to
# iCloud, which can remove files to save space; the tutor's data and tools belong somewhere stable.
case "$ROOT/" in
    "$HOME/Downloads/"* | "$HOME/Desktop/"* | "$HOME/Documents/"* | "$HOME/Library/Mobile Documents/"* | /Volumes/*)
        DEST="$HOME/swe-tutor"
        say "This folder is at $ROOT."
        say "Downloads can get cleared out, and Desktop and Documents are often synced to iCloud, which"
        say "can remove files to save space. Your home folder is a safer place for it."
        if [ -e "$DEST" ]; then
            say "($DEST already exists, so the folder stays where it is.)"
        elif ask "Move it to $DEST now?"; then
            trap - ERR
            mv "$ROOT" "$DEST" || fail "couldn't move the folder. Move it to your home folder in Finder, then run the installer again."
            say "Moved. Carrying on from there."
            exec /bin/bash "$DEST/scripts/install.sh" "$@"
        fi
        ;;
esac

FREE_GB=$(($(df -Pk "$ROOT" | awk 'NR == 2 { print $4 }') / 1024 / 1024))
if [ "$FREE_GB" -lt 3 ]; then
    fail "there's only about ${FREE_GB} GB free on this disk; Personal Tutor needs about 3 GB. Free up some space first."
fi
say "OK: $( [ "$OS" = mac ] && echo "macOS $MACOS" || echo Linux ), $ARCH, ${FREE_GB} GB free."
mkdir -p "$TOOLS/bin"

# ------------------------------------------------------------------ 2. developer tools (git)

step "Apple's command line developer tools"
if [ "$OS" = mac ]; then
    # git comes with them: the tutor keeps your notes' history with it, and teaches it.
    clt_ready() { local d; d="$(xcode-select -p 2>/dev/null)" && [ -x "$d/usr/bin/git" ]; }
    if clt_ready; then
        say "Already installed."
    else
        say "Your Mac needs Apple's free command line developer tools (they include git)."
        say "A window will ask to install them: click ${BOLD}Install${RESET}, then ${BOLD}Agree${RESET}."
        say "It can take 5 to 30 minutes. This window carries on by itself when they're in."
        say "(Closed that window by mistake? Press Control-C here, then run the installer again.)"
        xcode-select --install > /dev/null 2>&1 || true
        printf '      Waiting'
        waited=0
        until clt_ready; do
            sleep 10
            waited=$((waited + 10))
            printf '.'
            [ "$waited" -lt 5400 ] || { echo; fail "the developer tools still aren't installed after 90 minutes."; }
        done
        echo
        say "Installed."
    fi
else
    command -v git > /dev/null 2>&1 \
        || fail "install git first (for example: sudo apt install git), then run the installer again."
    say "git is installed."
fi

# ------------------------------------------------------------------ 3. uv, Python and packages

step "Python and the tutor's Python packages"
UV=""
if [ -x "$TOOLS/bin/uv" ] && "$TOOLS/bin/uv" --version 2>/dev/null | grep -q " $UV_VERSION"; then
    UV="$TOOLS/bin/uv"
elif command -v uv > /dev/null 2>&1 && version_at_least "$(uv --version | awk '{ print $2 }')" 0.12; then
    UV="$(command -v uv)"
else
    case "$OS-$ARCH" in
        mac-arm64) TARGET=aarch64-apple-darwin ;;
        mac-x64) TARGET=x86_64-apple-darwin ;;
        linux-arm64) TARGET=aarch64-unknown-linux-gnu ;;
        linux-x64) TARGET=x86_64-unknown-linux-gnu ;;
    esac
    say "Downloading uv $UV_VERSION (it installs Python for the tutor)..."
    TMP="$(mktemp -d)"
    download "https://github.com/astral-sh/uv/releases/download/$UV_VERSION/uv-$TARGET.tar.gz" \
        "$(uv_sha256 "$TARGET")" "$TMP/uv.tar.gz"
    tar -xzf "$TMP/uv.tar.gz" -C "$TMP"
    mv -f "$TMP/uv-$TARGET/uv" "$TMP/uv-$TARGET/uvx" "$TOOLS/bin/"
    rm -rf "$TMP"
    UV="$TOOLS/bin/uv"
fi
# The machine-learning extra is opt-in, and the answer is remembered: `uv sync` is exact, so a
# later run without --extra ml would uninstall PyTorch.
EXTRAS="$TOOLS/extras"
if [ -f "$EXTRAS" ] && grep -qx ml "$EXTRAS"; then WITH_ML=1; fi
if [ "$ML_FLAG" = 1 ]; then WITH_ML=1; fi
if [ ! -f "$EXTRAS" ] && [ "$ML_FLAG" = 0 ] && [ -t 0 ]; then
    if ask_no "Also install the machine-learning extra (PyTorch, a large download)? It lets the review scheduler learn from your own reviews."; then
        WITH_ML=1
    fi
    mkdir -p "$TOOLS"
    if [ "$WITH_ML" = 1 ]; then printf 'ml\n' > "$EXTRAS"; else : > "$EXTRAS"; fi
elif [ "$ML_FLAG" = 1 ]; then
    mkdir -p "$TOOLS"
    printf 'ml\n' > "$EXTRAS"
fi
say "Installing Python and packages (the first time takes a few minutes)..."
if [ "$WITH_ML" = 1 ]; then
    say "Including the machine-learning extra."
    "$UV" sync --directory "$ROOT" --extra ml
else
    "$UV" sync --directory "$ROOT"
fi
say "Done: $("$ROOT/.venv/bin/python" --version)."

# ------------------------------------------------------------------ 4. Node.js and pnpm

step "Node.js (it builds the app's screens)"
NODE_DIR=""
if [ -x "$TOOLS/node/bin/node" ] && [ "$("$TOOLS/node/bin/node" --version 2>/dev/null)" = "v$NODE_VERSION" ]; then
    NODE_DIR="$TOOLS/node/bin"
elif command -v node > /dev/null 2>&1 && version_at_least "$(node --version | tr -d v)" 22.13; then
    NODE_DIR="$(dirname "$(command -v node)")"
else
    case "$OS" in mac) PLATFORM="darwin-$ARCH" ;; linux) PLATFORM="linux-$ARCH" ;; esac
    say "Downloading Node.js $NODE_VERSION..."
    TMP="$(mktemp -d)"
    download "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-$PLATFORM.tar.gz" \
        "$(node_sha256 "$PLATFORM")" "$TMP/node.tar.gz"
    tar -xzf "$TMP/node.tar.gz" -C "$TMP"
    rm -rf "$TOOLS/node" "$TOOLS/pnpm"
    mv "$TMP/node-v$NODE_VERSION-$PLATFORM" "$TOOLS/node"
    rm -rf "$TMP"
    "$TOOLS/node/bin/node" --version > /dev/null 2>&1 || fail "Node.js doesn't run on this computer."
    NODE_DIR="$TOOLS/node/bin"
fi
export PATH="$NODE_DIR:$PATH"

PNPM_VERSION="$(sed -n 's/.*"packageManager": *"pnpm@\([0-9.]*\).*/\1/p' "$ROOT/frontend/package.json")"
LOCAL_PNPM="$TOOLS/pnpm/node_modules/.bin/pnpm"
if [ -x "$LOCAL_PNPM" ] && [ "$("$LOCAL_PNPM" --version 2>/dev/null)" = "$PNPM_VERSION" ]; then
    PNPM="$LOCAL_PNPM"
elif command -v pnpm > /dev/null 2>&1 && version_at_least "$(pnpm --version 2>/dev/null || echo 0)" 10; then
    PNPM="$(command -v pnpm)"  # it switches itself to the version package.json names
else
    say "Installing pnpm $PNPM_VERSION..."
    rm -rf "$TOOLS/pnpm"
    "$NODE_DIR/npm" install --prefix "$TOOLS/pnpm" --no-fund --no-audit --loglevel=error "pnpm@$PNPM_VERSION" > /dev/null
    PNPM="$LOCAL_PNPM"
fi
say "Done: Node.js $(node --version | tr -d v), pnpm $("$PNPM" --version)."

# ------------------------------------------------------------------ 5. the app's screens

step "Building the app"
say "Installing the app's building blocks (a few minutes the first time)..."
CI=true "$PNPM" -C "$ROOT/frontend" install --frozen-lockfile --config.confirmModulesPurge=false
say "Building..."
"$PNPM" -C "$ROOT/frontend" run build > "$TOOLS/build.log" 2>&1 || {
    tail -20 "$TOOLS/build.log" >&2
    fail "building the app failed (the full log is in .tools/build.log)."
}
say "Done."

# ------------------------------------------------------------------ 6. start it

if [ "$OS" = mac ]; then
    # The app's name: as in make_launcher.sh, an install from before the rename keeps Personal Tutor.
    NAME="Personal Tutor"
    if [ -d "$HOME/Applications/SWE Tutor.app" ] && [ ! -d "$HOME/Applications/$NAME.app" ]; then NAME="SWE Tutor"; fi
    step "Adding $NAME to Applications and your Desktop"
    UV="$UV" bash "$ROOT/scripts/make_launcher.sh" | sed 's/^/      /'
    APP="$HOME/Applications/$NAME.app"
    printf '\n%sAll set!%s\n' "$GREEN$BOLD" "$RESET"
    if [ "$START" = 1 ]; then
        open "$APP"
        say "$NAME is opening in your web browser. If your Mac asks whether $NAME may use"
        say "your Documents folder, click Allow: it keeps your notes there."
    fi
    say "Next time, double-click ${BOLD}$NAME${RESET} on your Desktop (or press ⌘ Space and type $NAME)."
    say "To stop it, right-click $NAME in the Dock and choose Quit."
    say "You can close this window."
else
    step "Starting Personal Tutor"
    printf '\n%sAll set!%s\n' "$GREEN$BOLD" "$RESET"
    say "To start it again later:  cd \"$ROOT\" && \"$UV\" run tutor"
    if [ "$START" = 1 ]; then
        say "Starting it now. Leave this window open while you use it; press Control-C to stop it."
        cd "$ROOT"
        exec "$UV" run tutor
    fi
fi
