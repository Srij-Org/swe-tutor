#!/usr/bin/env bash
# Creates ~/Applications/Personal Tutor.app (and a shortcut to it on the Desktop): starts the tutor in
# the background (if it isn't running) and opens it in your browser. It stays in the Dock while the
# tutor runs; quit it there (or use Settings → About → Quit in the app, or `make stop`) to stop the tutor.
# Safe to re-run.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# The installer's own tools (scripts/install.sh) when there's no uv or pnpm of your own.
export PATH="$PATH:$ROOT/.tools/bin:$ROOT/.tools/node/bin:$ROOT/.tools/pnpm/node_modules/.bin"
UV="${UV:-$(command -v uv || true)}"
[ -n "$UV" ] || { echo "uv isn't installed: run scripts/install.sh first."; exit 1; }
# An install from before the rename keeps "SWE Tutor.app": Dock icons point at it, and macOS keeps its
# permission to use Documents under it (swe_tutor.config.launcher_name says the same).
NAME="Personal Tutor"
if [ -d "$HOME/Applications/SWE Tutor.app" ] && [ ! -d "$HOME/Applications/$NAME.app" ]; then NAME="SWE Tutor"; fi
APP="$HOME/Applications/$NAME.app"
mkdir -p "$HOME/Applications"
test -f "$ROOT/frontend/dist/index.html" || pnpm -C "$ROOT/frontend" build

# The port (TUTOR_PORT, default 8765) and the vault (or its nearest existing parent): touching it at
# launch makes macOS ask once whether the app may use that folder (Documents is privacy-protected),
# while the app is in front.
SETTINGS="$(cd "$ROOT" && "$UV" run --quiet python -c 'from swe_tutor.config import get_settings
s = get_settings()
print(s.port)
print(s.vault_dir)')"
PORT="$(sed -n 1p <<< "$SETTINGS")"
VAULT="$(sed -n 2p <<< "$SETTINGS")"
PROBE="$VAULT"
while [ ! -e "$PROBE" ] && [ "$PROBE" != "/" ]; do PROBE="$(dirname "$PROBE")"; done

# A stay-open app: it sits in the Dock while the tutor runs, quitting it stops the tutor (whoever
# started it), and it quits by itself once the tutor has stopped (e.g. Settings → About → Quit in the app).
SCRIPT="$(mktemp)"
cat > "$SCRIPT" <<OSA
property tutorURL : "http://127.0.0.1:$PORT"
property misses : 0
property pidFile : "/tmp/swe-tutor.pid"
property openedAt : missing value

on run
    try
        do shell script "ls " & quoted form of "$PROBE" & " > /dev/null"
    on error
        display dialog "$NAME can't open your Obsidian vault folder, so your notes won't update." & return & return & "In System Settings → Privacy & Security → Files and Folders, turn on the Documents Folder (or iCloud Drive, if your vault is there) for $NAME, then quit and reopen $NAME." buttons {"Continue anyway", "Open Settings"} default button 2 with icon caution
        if button returned of result is "Open Settings" then
            do shell script "open 'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders'"
        end if
    end try
    openTutor()
end run

-- Clicking the Dock icon while the app is open: start the tutor again if it was quit, and open it.
-- Clicks made while it was starting wait until the start is done, then arrive at once: the tab the
-- start opened is enough, so a click within a few seconds of it does nothing.
on reopen
    if openedAt is not missing value then
        if ((current date) - openedAt) < 10 then return
    end if
    openTutor()
end reopen

-- Start the tutor unless it's running or already starting, wait until it answers, then open it in
-- the browser. A start that migrates the database or re-scores past answers can take several
-- minutes, so give up only when the server has exited (or after 20 minutes of nothing).
on openTutor()
    if not serverUp() then
        try
            display notification "Starting… it opens in your browser when it's ready (a minute or so)." with title "$NAME"
        end try
        set misses to 0
        -- A tutor that's there but doesn't answer is starting, or still stopping after you quit it:
        -- wait to see which, and start another only once it has gone.
        set isUp to waitForTutor()
        if not isUp and not tutorStarting() then
            -- Only the server goes in the background, with all its input and output redirected:
            -- otherwise "do shell script" waits for it to exit and the app hangs. Its pid goes in
            -- the pid file, so a second click while it boots waits for it instead of starting another.
            do shell script "cd " & quoted form of "$ROOT" & " || exit 1; nohup " & quoted form of "$UV" & " run tutor --no-browser > /tmp/swe-tutor.log 2>&1 < /dev/null & echo \$! > " & pidFile
            set isUp to waitForTutor()
        end if
        if not isUp then
            display dialog "$NAME didn't start. The log at /tmp/swe-tutor.log says why." buttons {"OK", "Show log"} default button 2 with icon stop
            if button returned of result is "Show log" then do shell script "open -e /tmp/swe-tutor.log"
            return
        end if
    end if
    open location tutorURL
    set openedAt to current date
end openTutor

-- True once the tutor answers; false as soon as no tutor process is left, or after 20 minutes.
on waitForTutor()
    repeat 2400 times
        if serverUp() then return true
        if not tutorStarting() then return serverUp()
        delay 0.5
    end repeat
    return serverUp()
end waitForTutor

-- A tutor process for this checkout exists: the one in the pid file (uv, before it has started the
-- server too) or any "tutor" from this checkout's .venv (e.g. started from a terminal).
on tutorStarting()
    try
        do shell script "pid=\$(cat " & pidFile & " 2> /dev/null) && ps -p \$pid -o command= | grep -q 'tutor --no-browser' || pgrep -if " & quoted form of "$ROOT/.venv/bin/tutor" & " > /dev/null"
        return true
    on error
        return false
    end try
end tutorStarting

on serverUp()
    try
        do shell script "curl -sf --max-time 5 -o /dev/null " & tutorURL & "/api/status"
        return true
    on error
        return false
    end try
end serverUp

-- Every 15 s: once the tutor has stopped (no answer and no process: it was quit in the app or
-- crashed), the app quits too. A tutor that's still starting or restarting doesn't count as stopped.
on idle
    if serverUp() or tutorStarting() then
        set misses to 0
    else
        set misses to misses + 1
        if misses > 1 then quit
    end if
    return 15
end idle

on quit
    do shell script "pkill -if " & quoted form of "$ROOT/.venv/bin/tutor" & " || true; rm -f " & pidFile
    continue quit
end quit
OSA
# osacompile says "replacing existing signature" on every run: show what it says only if it fails.
osacompile -o "$APP" "$SCRIPT" 2> "$SCRIPT.err" || { cat "$SCRIPT.err" >&2; exit 1; }
rm -f "$SCRIPT" "$SCRIPT.err"

# Give it the app's icon (rendered from scripts/icon.svg; the default script icon if that fails).
ICONSET="$(mktemp -d)/SWETutor.iconset"
mkdir -p "$ICONSET"
if osascript -l JavaScript "$ROOT/scripts/render_icon.js" "$ROOT/scripts/icon.svg" "$ICONSET/icon_512x512@2x.png" 1024; then
    for size in 16 32 128 256 512; do
        sips -z "$size" "$size" "$ICONSET/icon_512x512@2x.png" --out "$ICONSET/icon_${size}x${size}.png" > /dev/null
        double=$((size * 2))
        [ "$size" = 512 ] || sips -z "$double" "$double" "$ICONSET/icon_512x512@2x.png" \
            --out "$ICONSET/icon_${size}x${size}@2x.png" > /dev/null
    done
    iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/applet.icns"
    # Newer macOS takes the icon from the asset catalog (the default script icon) over the
    # .icns file, so drop it.
    rm -f "$APP/Contents/Resources/Assets.car"
    plutil -remove CFBundleIconName "$APP/Contents/Info.plist" 2>/dev/null || true
fi
rm -rf "$(dirname "$ICONSET")"

# Stay open (osacompile's -s flag is ignored on recent macOS), then re-sign the changed bundle.
plutil -replace OSAAppletStayOpen -bool YES "$APP/Contents/Info.plist"
# osacompile leaves out the bundle identifier, and macOS records privacy permissions by it: without
# one, the app never appears in Privacy & Security → Files and Folders and can't be allowed to use
# the vault in Documents. (Rebuilding changes the ad-hoc signature, so macOS asks again after.)
plutil -replace CFBundleIdentifier -string "local.swe-tutor.launcher" "$APP/Contents/Info.plist"
codesign --force --sign - "$APP" 2>/dev/null || true
touch "$APP"

# A Desktop shortcut: a Finder alias, not a copy. A copy of the app keeps the version it was
# copied from (an old one hung while starting), and a Desktop synced to iCloud can offload it.
DESKTOP_LINK="$HOME/Desktop/$NAME"
if [ ! -e "$DESKTOP_LINK" ]; then
    osascript -l JavaScript - "$APP" "$DESKTOP_LINK" <<'JXA' > /dev/null || echo "Couldn't add the Desktop shortcut."
ObjC.import("Foundation");
function run([target, link]) {
    const opts = $.NSURLBookmarkCreationSuitableForBookmarkFile;
    const data = $.NSURL.fileURLWithPath(target)
        .bookmarkDataWithOptionsIncludingResourceValuesForKeysRelativeToURLError(opts, $(), $(), $());
    if (data.isNil() || !$.NSURL.writeBookmarkDataToURLOptionsError(data, $.NSURL.fileURLWithPath(link), opts, $()))
        throw new Error("alias not written");
}
JXA
fi

echo "Created $APP, with a shortcut on your Desktop. Find it with Spotlight or drag it to the Dock."
# Copies (e.g. one dragged to the Desktop) don't get these updates; point them out.
mdfind "kMDItemFSName == \"$NAME.app\"" 2>/dev/null | { grep -vxF "$APP" || true; } | while read -r copy; do
    echo "Note: an older copy is at $copy. Move it to the Trash and use the Desktop shortcut instead."
done
