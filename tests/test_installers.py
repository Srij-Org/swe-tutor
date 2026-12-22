"""The installers (START-HERE.md) agree with each other and with CI: one list of pinned tool versions
and checksums (scripts/tools.lock), read by install.sh (Mac, Linux) and install.ps1 (Windows).
The Windows installer itself runs in CI (.github/workflows/test.yml, windows-install)."""

import os
import re
import signal
import socket
import struct
import subprocess
import sys

import pytest

from swe_tutor.config import PROJECT_ROOT

SCRIPTS = PROJECT_ROOT / "scripts"
SHA256 = re.compile(r"\b[0-9a-f]{64}\b")


def lock() -> dict[str, str]:
    out = {}
    for line in (SCRIPTS / "tools.lock").read_text(encoding="utf-8").splitlines():
        if line.strip() and not line.startswith("#"):
            key, value = line.split("=", 1)
            out[key.strip()] = value.strip()
    return out


def test_every_download_the_installers_make_has_a_checksum():
    tools = lock()
    uv, node = tools["uv"], tools["node"]
    wanted = [
        f"uv-{t}.tar.gz"
        for t in (
            "aarch64-apple-darwin",
            "x86_64-apple-darwin",
            "x86_64-unknown-linux-gnu",
            "aarch64-unknown-linux-gnu",
        )
    ]
    wanted += [f"uv-{t}.zip" for t in ("x86_64-pc-windows-msvc", "aarch64-pc-windows-msvc")]
    wanted += [f"node-v{node}-{p}.tar.gz" for p in ("darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64")]
    wanted += [f"node-v{node}-{p}.zip" for p in ("win-x64", "win-arm64")]
    assert re.fullmatch(r"\d+\.\d+\.\d+", uv) and re.fullmatch(r"\d+\.\d+\.\d+", node)
    for name in wanted:
        assert SHA256.fullmatch(tools.get(name, "")), f"tools.lock: no sha256 for {name}"
    assert not set(tools) - set(wanted) - {"uv", "node"}, "tools.lock has entries no installer uses"


def test_versions_and_checksums_live_only_in_the_lock():
    for name in ("install.sh", "install.ps1"):
        text = (SCRIPTS / name).read_text(encoding="utf-8")
        assert "tools.lock" in text
        assert not SHA256.search(text), f"{name} has its own checksum: put it in scripts/tools.lock"
        assert lock()["uv"] not in text and lock()["node"] not in text, f"{name} pins a version itself"


def test_ci_uses_the_installers_node():
    workflow = (PROJECT_ROOT / ".github" / "workflows" / "test.yml").read_text(encoding="utf-8")
    assert set(re.findall(r"node-version: ([\d.]+)", workflow)) == {lock()["node"]}


def test_windows_scripts_are_plain_ascii():
    # Windows PowerShell 5.1 reads a file without a byte-order mark in the legacy code page.
    for path in [*SCRIPTS.glob("*.ps1"), PROJECT_ROOT / "Install Personal Tutor.cmd"]:
        data = path.read_bytes()
        assert data.isascii(), f"{path.name} has a non-ASCII character"


def test_the_windows_icon_holds_every_size():
    from importlib.util import module_from_spec, spec_from_file_location

    spec = spec_from_file_location("png_to_ico", SCRIPTS / "png_to_ico.py")
    assert spec is not None and spec.loader is not None
    png_to_ico = module_from_spec(spec)
    spec.loader.exec_module(png_to_ico)
    data = (SCRIPTS / "icon.ico").read_bytes()
    reserved, kind, count = struct.unpack("<HHH", data[:6])
    sizes = [data[6 + 16 * i] or 256 for i in range(count)]
    assert (reserved, kind) == (0, 1) and sizes == [16, 32, 48, 256]
    # The packer round-trips: one 1x1 PNG in, a one-entry icon out.
    one = b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + struct.pack(">II", 1, 1) + b"\x08\x06\x00\x00\x00"
    assert png_to_ico.pack([one])[:6] == struct.pack("<HHH", 0, 1, 1)


def test_the_ml_extra_is_opt_in_remembered_and_kept_off_the_phone_and_ci():
    """PyTorch is asked for ([y/N]), saved in .tools/extras, and passed to every later uv sync.
    CI and the Vercel build install the plain set, so a pull request never downloads it."""
    sh = (SCRIPTS / "install.sh").read_text(encoding="utf-8")
    ps = (SCRIPTS / "install.ps1").read_text(encoding="utf-8")
    assert "--with-ml" in sh and "[y/N]" in sh and "extras" in sh and "--extra ml" in sh
    assert "-WithMl" in ps and "[y/N]" in ps and "extras" in ps and "--extra ml" in ps
    setup = (PROJECT_ROOT / "Makefile").read_text(encoding="utf-8")
    assert ".tools/extras" in setup and "--extra ml" in setup
    pyproject = (PROJECT_ROOT / "pyproject.toml").read_text(encoding="utf-8")
    assert 'ml = ["torch>=' in pyproject and 'fit = ["swe-tutor[ml]"]' in pyproject
    for name in ("scripts/vercel_build.sh", ".github/workflows/test.yml", ".github/workflows/installer.yml"):
        assert "--extra" not in (PROJECT_ROOT / name).read_text(encoding="utf-8"), name


def launcher_script(root: str, uv: str = "/usr/bin/false", port: int = 1) -> str:
    """The AppleScript scripts/make_launcher.sh compiles into Personal Tutor.app, as the shell renders it."""
    sh = (SCRIPTS / "make_launcher.sh").read_text(encoding="utf-8")
    body = sh.split("<<OSA\n", 1)[1].split("\nOSA\n", 1)[0]
    values = {"ROOT": root, "UV": uv, "PORT": str(port), "PROBE": "/", "NAME": "Personal Tutor"}
    body = re.sub(r"(?<!\\)\$(ROOT|UV|PORT|PROBE|NAME)\b", lambda m: values[m.group(1)], body)
    return body.replace("\\$", "$")


def test_an_install_from_before_the_rename_keeps_its_app_and_shortcut_names():
    """New installs are Personal Tutor; an existing SWE Tutor.app or Start-menu shortcut keeps its name,
    so pinned Dock and taskbar icons keep working and macOS keeps the app's permission to use Documents."""
    keep = 'if [ -d "$HOME/Applications/SWE Tutor.app" ] && [ ! -d "$HOME/Applications/$NAME.app" ]; then NAME="SWE Tutor"; fi'
    for script in ("make_launcher.sh", "install.sh"):
        text = (SCRIPTS / script).read_text(encoding="utf-8")
        assert 'NAME="Personal Tutor"' in text and keep in text, script
    launcher = (SCRIPTS / "make_launcher.sh").read_text(encoding="utf-8")
    assert 'APP="$HOME/Applications/$NAME.app"' in launcher and 'DESKTOP_LINK="$HOME/Desktop/$NAME"' in launcher
    assert '"local.swe-tutor.launcher"' in launcher  # the same bundle id either way: permissions are kept by it
    ps1 = (SCRIPTS / "install.ps1").read_text(encoding="utf-8")
    assert "'SWE Tutor.lnk'" in ps1 and "$appName = 'SWE Tutor'" in ps1 and '"$appName.lnk"' in ps1
    assert (PROJECT_ROOT / "Install Personal Tutor.command").exists() and (PROJECT_ROOT / "Install Personal Tutor.cmd").exists()


def _handler(script: str, name: str) -> str:
    return script.split(f"on {name}", 1)[1].split(f"end {name}", 1)[0]


def test_the_mac_launcher_waits_out_a_slow_start_and_never_starts_two():
    """A start that re-scores past answers took 139 s and 185 s (2026-12-04), so a two-minute wait
    said "didn't start" while it was still starting. The app waits as long as the server is still
    starting (up to 20 minutes), gives up early only when it has exited, and a Dock click while it
    boots doesn't start another server."""
    script = launcher_script("/x")
    wait = _handler(script, "waitForTutor()")
    tries, delay = re.search(r"repeat (\d+) times", wait).group(1), re.search(r"delay ([\d.]+)", wait).group(1)
    assert int(tries) * float(delay) >= 20 * 60
    assert "if not tutorStarting() then return serverUp()" in wait
    open_tutor = _handler(script, "openTutor()")
    assert open_tutor.index("not tutorStarting()") < open_tutor.index("nohup")
    assert 'echo $! > " & pidFile' in open_tutor and "/tmp/swe-tutor.log" in open_tutor
    assert "display notification" in open_tutor  # says it's starting, without a dialog to dismiss


def test_quitting_the_mac_launcher_always_stops_the_tutor_and_a_late_click_opens_one_tab():
    """Quit in the Dock stops the tutor even when the app didn't start it (it was already running), and
    a Dock click queued while it started (clicks wait until the start is done) doesn't open a second tab."""
    script = launcher_script("/x")
    quit_handler = _handler(script, "quit\n")
    assert "startedHere" not in script
    assert "pkill -if " in quit_handler and "/x/.venv/bin/tutor" in quit_handler
    reopen = _handler(script, "reopen\n")
    assert "openedAt" in reopen and reopen.index("openedAt") < reopen.index("openTutor()")


def test_make_stop_finds_the_tutor_whatever_the_folder_s_capitals():
    """The folder can be reached as ~/code or ~/Code (macOS ignores case); pkill doesn't."""
    stop = (PROJECT_ROOT / "Makefile").read_text(encoding="utf-8").split("\nstop:", 1)[1].split("\n\n", 1)[0]
    assert "pkill -if" in stop


@pytest.mark.skipif(sys.platform != "darwin", reason="Personal Tutor.app is the Mac launcher")
def test_the_mac_launcher_sees_a_tutor_that_is_still_starting(tmp_path):
    compiled = tmp_path / "launcher.scpt"
    subprocess.run(["osacompile", "-o", compiled, "-e", launcher_script(str(tmp_path / "nowhere"))], check=True)
    pid_file = tmp_path / "tutor.pid"

    def starting() -> bool:
        ask = [
            f'set s to load script POSIX file "{compiled}"',
            f'set pidFile of s to "{pid_file}"',
            "tell s to tutorStarting()",
        ]
        out = subprocess.run(["osascript", *sum((["-e", line] for line in ask), [])], capture_output=True, text=True)
        return out.stdout.strip() == "true"

    assert not starting()  # no pid file, no tutor
    pid_file.write_text(f"{os.getpid()}\n")
    assert not starting()  # a pid reused by something else
    booting = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)", "tutor", "--no-browser"])
    try:
        pid_file.write_text(f"{booting.pid}\n")
        assert starting()
    finally:
        booting.kill()
        booting.wait()
    assert not starting()  # it exited: the app shows "didn't start" at once


@pytest.mark.skipif(sys.platform != "darwin", reason="Personal Tutor.app is the Mac launcher")
def test_the_mac_launcher_stays_open_while_the_tutor_is_starting(tmp_path):
    """It used to quit after two checks with no answer, stopping a tutor that was still starting."""
    compiled = tmp_path / "launcher.scpt"
    subprocess.run(["osacompile", "-o", compiled, "-e", launcher_script(str(tmp_path / "nowhere"))], check=True)
    pid_file = tmp_path / "tutor.pid"
    ask = [
        f'set s to load script POSIX file "{compiled}"',
        f'set pidFile of s to "{pid_file}"',
        "set misses of s to 0",
        "tell s to idle",
        "tell s to idle",
        "tell s to idle",
        "return misses of s",
    ]
    booting = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)", "tutor", "--no-browser"])
    try:
        pid_file.write_text(f"{booting.pid}\n")
        out = subprocess.run(["osascript", *sum((["-e", line] for line in ask), [])], capture_output=True, text=True)
        assert out.stdout.strip() == "0", out.stderr
    finally:
        booting.kill()
        booting.wait()


# A stand-in for the tutor: waits until a file exists (if it's given one), then answers or stops.
STAND_IN = """
import http.server, os, sys, time

class Up(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()

port, waits_for, then = sys.argv[1:4]
give_up = time.monotonic() + 20
while waits_for and not os.path.exists(waits_for) and time.monotonic() < give_up:
    time.sleep(0.05)
if then == "answers":
    http.server.HTTPServer(("127.0.0.1", int(port)), Up).serve_forever()
"""


@pytest.mark.skipif(sys.platform != "darwin", reason="Personal Tutor.app is the Mac launcher")
@pytest.mark.parametrize(("there", "new", "starts", "opens"), [
    ("stops", "answers", 1, True), ("stops", "stops", 1, False), ("answers", "answers", 0, True)])
def test_the_mac_launcher_starts_another_tutor_only_once_one_that_was_stopping_has_gone(tmp_path, there, new, starts, opens):
    """Quit and opened again at once, the app found the old tutor (its port closed, still stopping), waited for
    it as if it were starting, and then said "didn't start" without having started one (2026-12-22)."""
    with socket.socket() as free:
        free.bind(("127.0.0.1", 0))
        port = free.getsockname()[1]
    stand_in, uv, noticed, opened, started = (tmp_path / n for n in ("tutor.py", "uv", "noticed", "opened", "started"))
    stand_in.write_text(STAND_IN)
    uv.write_text(f'#!/bin/sh\necho once >> "{started}"\nexec "{sys.executable}" "{stand_in}" {port} "" {new} "$@"\n')
    uv.chmod(0o755)
    script = launcher_script(str(tmp_path), str(uv), port).replace("/tmp/swe-tutor.", f"{tmp_path}/swe-tutor.")
    for shown, instead in (("display notification .*", f'do shell script "touch {noticed}"'),
                           ('display dialog "Personal Tutor didn\'t start.*', 'error "didn\'t start"'),
                           ("open location tutorURL", f'do shell script "touch {opened}"')):
        script, n = re.subn(shown, lambda _, instead=instead: instead, script)
        assert n == 1, shown
    subprocess.run(["osacompile", "-o", tmp_path / "launcher.scpt", "-e", script], check=True)
    pid_file = tmp_path / "swe-tutor.pid"
    old = subprocess.Popen([sys.executable, stand_in, str(port), noticed, there, "tutor", "--no-browser"])
    try:
        pid_file.write_text(f"{old.pid}\n")
        ask = f'tell (load script POSIX file "{tmp_path / "launcher.scpt"}") to openTutor()'
        out = subprocess.run(["osascript", "-e", ask], capture_output=True, text=True, timeout=60)
        assert (out.returncode == 0, "didn't start" in out.stderr) == (opens, not opens), out.stderr
        assert opened.exists() == opens
        assert (started.read_text().split() if started.exists() else []) == ["once"] * starts
    finally:
        old.kill()
        old.wait()
        if started.exists() and new == "answers":
            os.kill(int(pid_file.read_text()), signal.SIGKILL)
