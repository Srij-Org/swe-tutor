"""The desktop bits on every OS (docs/plans/windows-support.md, phase 4): opening Obsidian, quitting
cleanly, the Documents folder, and the vault surviving Windows file locks and sync conflict copies."""

import asyncio
import errno
import os
import signal
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

from swe_tutor import desktop
from swe_tutor.vault import conflicts, writer


@pytest.mark.parametrize(
    ("platform", "expect"),
    [("darwin", ["open", "obsidian://x"]), ("linux", ["xdg-open", "obsidian://x"]), ("win32", "startfile")],
)
def test_open_uri_uses_the_os_opener(monkeypatch, platform, expect):
    ran, started = [], []
    monkeypatch.setattr(desktop.subprocess, "run", lambda cmd, **kw: ran.append(cmd))
    monkeypatch.setattr(os, "startfile", lambda uri: started.append(uri), raising=False)
    desktop.open_uri("obsidian://x", platform=platform)
    assert (started == ["obsidian://x"] and not ran) if expect == "startfile" else (ran == [expect] and not started)


def test_quit_goes_through_python_s_own_ctrl_c_handler(monkeypatch):
    # os.kill(pid, SIGINT) on Windows ends the process outright, so uvicorn never shuts down cleanly.
    from swe_tutor.api import meta

    got = []
    old = signal.signal(signal.SIGINT, lambda *_: got.append(True))
    try:
        t = threading.Thread(target=meta._stop_server)  # as the app does: from a background task
        t.start()
        t.join()
        deadline = time.monotonic() + 2
        while not got and time.monotonic() < deadline:
            time.sleep(0.01)
    finally:
        signal.signal(signal.SIGINT, old)
    assert got == [True]


# `uv run tutor` with a request that never ends, as when the shared database has stopped answering.
STUCK = """
import sys, threading, time, types, urllib.request

import fastapi

import swe_tutor

port = int(sys.argv[1])
app = fastapi.FastAPI()

@app.get("/")
def stuck():
    print("stuck", flush=True)
    time.sleep(60)

def ask():
    while True:
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{port}")
        except OSError:
            time.sleep(0.05)

threading.Thread(target=ask, daemon=True).start()
sys.modules["swe_tutor.api.app"] = types.SimpleNamespace(app=app)
swe_tutor.STOP_WAIT_S = 0.5
sys.argv = ["tutor", "--no-browser"]
swe_tutor.main()
"""


@pytest.mark.skipif(sys.platform == "win32", reason="Windows has no such signals to send")
@pytest.mark.parametrize("how", [signal.SIGTERM, signal.SIGINT], ids=["make stop, the Dock", "Quit in the app, Ctrl+C"])
def test_a_request_that_never_ends_does_not_keep_the_app_from_stopping(how):
    """One stuck on the shared database kept the app there for minutes after `make stop`, so it couldn't be opened
    again (2026-12-24): uvicorn waits for a running request, and after Ctrl+C Python waits for its thread too."""
    with socket.socket() as free:
        free.bind(("127.0.0.1", 0))
        port = str(free.getsockname()[1])
    app = subprocess.Popen([sys.executable, "-c", STUCK, port], env={**os.environ, "TUTOR_PORT": port},
                           stdout=subprocess.PIPE, text=True)
    try:
        assert any(line.strip() == "stuck" for line in app.stdout)
        app.send_signal(how)
        app.wait(timeout=10)
    finally:
        app.kill()
        app.communicate()


def test_a_database_that_stopped_answering_does_not_keep_the_app_from_stopping(monkeypatch):
    """The last thing it does is store, in that database, how much it has read."""
    from swe_tutor.api import app
    from swe_tutor.db import meter

    monkeypatch.setattr(app, "startup", lambda: None)
    monkeypatch.setattr(app, "LAST_WRITE_S", 0.1)
    asked, answered = threading.Event(), threading.Event()
    monkeypatch.setattr(meter, "flush", lambda: (asked.set(), answered.wait(5)))

    async def start_and_stop():
        async with app.lifespan(app.app):
            pass

    began = time.monotonic()
    asyncio.run(start_and_stop())
    took = time.monotonic() - began
    answered.set()
    assert asked.is_set() and took < 4


def test_documents_folder():
    docs = desktop.documents_dir()
    assert docs.is_absolute()
    if sys.platform != "win32":
        assert docs == Path.home() / "Documents"


def test_a_locked_note_is_retried(monkeypatch, tmp_path: Path):
    # Windows refuses to replace a file Obsidian or antivirus has open, for a moment.
    calls = []
    real = os.replace

    def flaky(src, dst):
        calls.append(1)
        if len(calls) < 3:
            raise PermissionError(errno.EACCES, "in use")
        real(src, dst)

    monkeypatch.setattr(writer.os, "replace", flaky)
    monkeypatch.setattr(writer, "RETRY_DELAYS", (0, 0, 0, 0))
    note = tmp_path / "n.md"
    writer._atomic_write(note, "hello\n")
    assert note.read_text(encoding="utf-8") == "hello\n" and len(calls) == 3


def test_a_note_locked_for_good_raises_and_leaves_no_temp_file(monkeypatch, tmp_path: Path):
    def locked(src, dst):
        raise PermissionError(errno.EACCES, "in use")

    monkeypatch.setattr(writer.os, "replace", locked)
    monkeypatch.setattr(writer, "RETRY_DELAYS", (0, 0))
    with pytest.raises(PermissionError):
        writer._atomic_write(tmp_path / "n.md", "x")
    assert list(tmp_path.iterdir()) == []


def test_vault_errors_explain_the_os_setting():
    mac = writer.error_message(PermissionError(errno.EPERM, "nope"), platform="darwin")
    win = writer.error_message(PermissionError(errno.EACCES, "nope"), platform="win32")
    other = writer.error_message(OSError(errno.ENOSPC, "full"), platform="win32")
    assert "Privacy & Security" in mac
    assert "Controlled folder access" in win and sys.executable in win
    assert "Couldn't write to your Obsidian vault" in other


def _note(path: Path) -> None:
    path.write_text("---\ntutor_version: 1\n---\nbody\n", encoding="utf-8", newline="\n")


def test_onedrive_and_dropbox_conflict_copies_are_found(tmp_path: Path):
    topics = tmp_path / "Topics"
    topics.mkdir()
    for name in ("Loops", "Loops-DESKTOP-4F2K9JQ", "Loops (Sam's conflicted copy 2026-11-20)", "Loops 2"):
        _note(topics / f"{name}.md")
    _note(topics / "Big-O.md")  # a hyphen in a real note's name, with no "Big.md" beside it
    assert conflicts.scan(tmp_path) == [
        "Topics/Loops (Sam's conflicted copy 2026-11-20).md",
        "Topics/Loops 2.md",
        "Topics/Loops-DESKTOP-4F2K9JQ.md",
    ]


@pytest.mark.parametrize(
    ("platform", "tail"),
    [
        ("darwin", "Library/Application Support/obsidian/obsidian.json"),
        ("linux", ".config/obsidian/obsidian.json"),
    ],
)
def test_obsidian_keeps_its_vault_list_in_the_os_config_folder(monkeypatch, platform, tail):
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    assert desktop.obsidian_config_file(platform) == Path.home() / tail


def _obsidian_knows(monkeypatch, tmp_path: Path, *folders: Path) -> None:
    import json

    config = tmp_path / "obsidian.json"
    config.write_text(json.dumps({"vaults": {f"id{i}": {"path": str(f)} for i, f in enumerate(folders)}}))
    monkeypatch.setattr(desktop, "OBSIDIAN_CONFIG", config)


def test_a_vault_obsidian_has_never_opened_is_explained(monkeypatch, tmp_path: Path):
    vault = tmp_path / "SWE Brain"
    _obsidian_knows(monkeypatch, tmp_path, tmp_path / "SWE Brain (moved)")
    problem = desktop.obsidian_problem(vault)
    assert problem and "Open folder as vault" in problem and str(vault) in problem


def test_a_vault_obsidian_knows_is_fine(monkeypatch, tmp_path: Path):
    vault = tmp_path / "SWE Brain"
    vault.mkdir()
    _obsidian_knows(monkeypatch, tmp_path, tmp_path / "other", vault)
    assert desktop.obsidian_problem(vault) is None


def test_no_obsidian_list_means_nothing_to_say(monkeypatch, tmp_path: Path):
    # Not installed, never opened, or a list we can't read: say nothing rather than guess.
    monkeypatch.setattr(desktop, "OBSIDIAN_CONFIG", tmp_path / "missing.json")
    assert desktop.obsidian_problem(tmp_path / "SWE Brain") is None
    (tmp_path / "bad.json").write_text("{not json")
    monkeypatch.setattr(desktop, "OBSIDIAN_CONFIG", tmp_path / "bad.json")
    assert desktop.obsidian_problem(tmp_path / "SWE Brain") is None

