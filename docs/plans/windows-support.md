# Plan: Windows support (everything, not just the core)

Goal: someone on Windows installs SWE Tutor by double-clicking, and every feature that works on a
Mac works for them: drills, Python and shell questions, codebase change tasks, the Obsidian vault,
interviews, the Quit button and the shortcuts shown on screen. Linux comes along for free.

## Where it stands today (checked 2026-11-20)

- Done (d9999a4): the app starts on Windows (`resource` is optional), Python answers run (timeout
  only, `SYSTEMROOT` passed through), and `tutor` restarts itself in UTF-8 mode.
- Nothing has been run on a real Windows machine yet.
- 2026-11-21: phases 1-7 are done (PRs #5-#10); CI runs every test and the real installer on
  Windows. Not yet tried by hand on a Windows PC: installing Git through winget, the folder-location
  warning, the starting page in a browser, the shortcuts, Obsidian links, Controlled folder access.
- Still Mac- or Unix-only, found by reading the code:

| Area | Today | On Windows |
|---|---|---|
| Installer | `Install SWE Tutor.command` + `scripts/install.sh` (Mac and Linux tarballs) | Nothing to double-click |
| Launcher | `make_launcher.sh` builds an AppleScript `.app`; `make_icons.sh` renders with `osascript` | No Start menu entry, no icon |
| Shell questions | `bash` under `sandbox-exec` | `bash` may be missing or be WSL's `System32\bash.exe`; `shell_runner.available()` exists but nothing calls it, so shell questions are still asked and fail |
| Line endings | `Path.write_text` | Writes CRLF on Windows: bash scripts break (`$'\r': command not found`) and codebase diffs change on every line |
| Codebase test runs | `bash -c` under `sandbox-exec`; PATH joined with `:` | No bash, wrong PATH separator |
| Timeouts | `subprocess.run(timeout=)` | Kills only the top process; a child that keeps the pipes open makes the run hang |
| Open in Obsidian | `subprocess.run(["open", uri])` (`api/meta.py`) | `open` doesn't exist |
| Quit | `os.kill(pid, SIGINT)` | Ends the process outright, so shutdown never runs (workers, leases) |
| Vault folder | `~/Documents/Obsidian/SWE Brain`; errors explain macOS privacy settings | Documents is often moved into OneDrive; Controlled Folder Access gives a different error; `os.replace` fails while Obsidian or antivirus holds the file |
| Vault sync conflicts | `vault/conflicts.py` finds iCloud's `Name 2.md` | OneDrive names them `Name-PCNAME.md` |
| Paths shown or stored | `str(rel)` in places (shell folder listing, repo files) | Backslashes reach checks and the UI |
| Shortcut labels | `⌘` and `⌥M` hard-coded (ShortcutsOverlay, ItemStep, MathTextarea) | Handlers already take Ctrl and Alt; only the labels are wrong |
| Wording | About 92 "Mac" strings ("needs your Mac") | Should say "your computer"; the `mac_only` API error code stays, since the phone may run a commit behind |
| Dev commands | `Makefile` (`trap`, `pkill`) | No `make` |
| Tests | Mac only, no CI | Nothing checks Windows |

## Choices for you (recommendation first)

1. **Shell questions:** run them in Git Bash, which comes with Git for Windows (the installer
   already needs git), *or* keep them off on Windows. Recommended: Git Bash. It gives real bash
   with GNU tools, the same as Linux.
2. **How contained learner code is:** a Windows Job Object (CPU and memory caps, and the whole
   process tree killed on timeout) plus the temp folder. Windows has no light way to block network
   access or writes outside a folder (AppContainer and Windows Sandbox are heavy), so it gets
   Linux's level, not the Mac's. Recommended: accept that, and say so in the docs.
3. **Testing:** a GitHub Actions `windows-latest` job running `pytest` and `vitest` on each push.
   Windows minutes cost twice Linux minutes on private repos. Recommended: run it on PRs only.
4. **Installer form:** a PowerShell script started from `Install SWE Tutor.cmd` (double-click),
   matching the Mac flow, *or* a signed `.msi` / `.exe`. Recommended: the PowerShell script. An
   unsigned installer gets SmartScreen warnings either way, and the script is far less to keep up.

## Phases (each one ships on its own, with tests and docs)

### 1. Windows CI first
- `.github/workflows/test.yml` (since 2026-11: Linux always; macOS and Windows for platform-specific changes): `macos-latest`, `ubuntu-latest` and `windows-latest` running
  `uv run pytest` and `pnpm -C frontend test`.
- Mark tests that need `sandbox-exec` as Mac-only. Find every other test that assumes POSIX
  (paths, `bash`, signals) and fix it or mark it. Done: the Windows job is green, so every later
  phase is checked on real Windows.

### 2. Text and paths
- Every text read names `encoding="utf-8"`, and every write also names `newline="\n"` (scripts,
  vault notes, repo files, YAML), in `src/` and `scripts/`. `tests/test_text_files.py` walks the code
  and fails on any that don't. Ruff's `PLW1514` only sees calls on values it knows are Paths (8 of 71).
- So vault notes are LF too, and the vault's git history doesn't show every line as changed when the
  same vault is used from a Mac.
- `.gitattributes` checks text out as LF (landed in phase 1, since CI needed it).
- Paths that are shown or compared use `.as_posix()` (shell folder listing, repo file keys,
  `relative_to` results).
- Codebase checkouts: `git -c core.autocrlf=false` for `repo_runner` clones, so diffs match the
  pinned commit.

### 3. Running things: one cross-platform process helper
- `runner/proc.py`: `run_limited(cmd, timeout, cpu, memory, env, cwd)`.
  - POSIX: the current `preexec_fn` rlimits, plus `start_new_session` and `killpg` on timeout.
  - Windows: a Job Object through `ctypes` (no new dependency). `JOB_OBJECT_LIMIT_PROCESS_MEMORY`,
    a CPU-time limit and `KILL_ON_JOB_CLOSE`, so a timeout kills the whole tree and never hangs.
  - `code_runner`, `shell_runner` and `repo_runner` all go through it.
- `runner/bash.py`: `find_bash()`. On Windows it uses Git's own bash (`git --exec-path` → `..\..\bin\bash.exe`),
  never `System32\bash.exe` (WSL). PATH is built with `os.pathsep` and puts Git's `usr\bin` first.
- Shell and codebase runs use `find_bash()`. `sandbox-exec` stays Mac-only and the profile code
  doesn't change.
- Wire up `shell_runner.available()`: when there's no bash, shell question kinds are skipped when
  choosing kinds (`generate.kinds_for`), and a run says to install Git for Windows. Saying so on
  the Settings page moves to phase 7, with the other wording.
- Done on branch `claude/windows-runners` (2026-11-20).
- Tests: the timeout kills a grandchild that holds the pipe open; memory over the cap fails;
  `find_bash` skips a fake WSL `bash.exe`.

### 4. Opening, quitting, the vault
- `api/meta.vault_open`: `os.startfile(uri)` on Windows, `xdg-open` on Linux, `open` on the Mac
  (one `open_uri()` helper).
- `_stop_server`: `signal.raise_signal(SIGINT)` instead of `os.kill`. It runs uvicorn's own
  handler on every OS, so shutdown runs on Windows too.
- Default vault folder: the real Documents folder (`SHGetKnownFolderPath(FOLDERID_Documents)` on
  Windows, which follows OneDrive). Existing settings are never moved.
- `vault/writer._atomic_write`: retry `os.replace` a few times on `PermissionError` (Obsidian or
  antivirus holding the file).
- `record_error`: the message fits the OS. Windows: "Controlled folder access is blocking SWE
  Tutor: allow it in Windows Security → Ransomware protection". Mac: the current text.
- `vault/conflicts.py`: also find OneDrive's `Name-<PC name>.md` copies (and Dropbox's
  `Name (conflicted copy ...)`), still never deleting one.
- Done on branch `claude/windows-vault` (2026-11-20). Quit is checked by calling `_stop_server` from a
  thread under a test SIGINT handler, rather than starting a real server in the test run (the Windows
  installer workflow starts the real server and quits it, and checks it exits cleanly).

### 5. Installer and launcher
- `Install SWE Tutor.cmd`: runs `scripts\install.ps1` with `-ExecutionPolicy Bypass` for that one
  run only (no system setting changed).
- `scripts/install.ps1` mirrors `install.sh` step by step: check git (if it's missing, point to Git
  for Windows, or `winget install Git.Git` when winget exists), then download pinned, checksummed
  uv (`x86_64`/`aarch64-pc-windows-msvc` zips) and Node (`win-x64`/`win-arm64` zips) into `.tools\`,
  then `uv sync`, `pnpm install`, `pnpm build`, then the launcher.
- Versions and checksums live in one shared file (`scripts/tools.lock`, read by both installers),
  so they can't drift apart. A test checks that it agrees with `.python-version`, `packageManager`
  and the Node engine range.
- Launcher: a Start menu and Desktop shortcut (`WScript.Shell` `.lnk`) to `scripts\launch.ps1`. That
  script starts `tutor --no-browser` hidden if nothing answers on the port, waits for `/api/health`,
  then opens the browser. Quit stays in Settings, since Windows has no Dock to quit from.
- Icon: generate `scripts/icon.ico` once from `icon.svg` and commit it, so Windows needs no
  renderer. `make_icons.sh` writes it alongside the Mac icons.
- Tested in CI: `install.ps1 -NoLauncher` on `windows-latest`, then `tutor` answers `/api/health`.
- Done on branch `claude/windows-installer` (2026-11-20). The flag is `-NoShortcuts` (plus `-NoStart` and
  `-FreshTools`); the CI check is its own workflow (`installer.yml`), run when installer files change.
  The launcher opens a "starting" page at once, and waits on `/api/status` (as the Mac launcher does).

### 6. Frontend labels
- `frontend/src/platform.ts`: `IS_MAC` (moved from `Layout.tsx`), `modKey()` (`⌘` or `Ctrl`) and
  `altKey()` (`⌥` or `Alt`). Used by ShortcutsOverlay, ItemStep, MathTextarea, CodeEditor and Layout.
- Test: with a Windows `navigator.platform` the overlay shows `Ctrl` + `↵`, and `Alt+M` opens the
  symbol search.
- Done on branch `claude/windows-shortcut-labels` (2026-11-20): `isMac()`, `modKey()`, `altChord(key)`.

### 7. Wording and docs
- User-facing "Mac" becomes "your computer" ("That needs your computer: it isn't available on the
  phone"). `MAC_ONLY`, `MacOnly` and the `mac_only` error code stay as they are: renaming them
  churns code, and the code is an API contract with the phone.
- START-HERE.md gets a Windows section (double-click `Install SWE Tutor.cmd`, the SmartScreen
  "More info → Run anyway" step, Git for Windows). README and GUIDE drop "on a Mac". The
  ARCHITECTURE sandbox section says what each OS enforces. CLAUDE.md's Installer section names both
  installers. PHONE.md covers a vault in OneDrive or iCloud for Windows.
- Dev on Windows: `scripts/dev.ps1` (API plus Vite, like `make dev`) and the plain `uv`/`pnpm`
  commands behind each `make` target, listed in ARCHITECTURE. The Makefile stays for Mac and Linux.
- Done on branch `claude/windows-wording` (2026-11-21): user-facing text says "your computer" (the
  macOS-only vault message stays, shown only on a Mac); Settings says why shell questions are off
  (`/api/status` `shell`) and how to start it again on this OS; START-HERE covers Windows step for
  step; README, GUIDE and PHONE updated; `scripts/dev.ps1`, with the other commands listed in the
  README rather than ARCHITECTURE. The installer workflow now requires Quit to exit cleanly.

## Not in scope
- A signed `.msi` or a Microsoft Store package.
- Blocking network access or writes for Windows code runs (see choice 2).
- The phone (Vercel) deployment, which doesn't depend on the desktop OS.

## Order and size
Phase 1 comes first, since every other phase leans on it. Phases 2-4 are mostly backend work with
tests (about a day each). Phase 5 is the biggest (two to three days, mostly checking in CI).
Phases 6-7 are small. 2, 4 and 6 can run in parallel. 3 needs 2 (scripts written with LF).
