"""The desktop bits on every OS (docs/plans/windows-support.md, phase 4): opening Obsidian, quitting
cleanly, the Documents folder, and the vault surviving Windows file locks and sync conflict copies."""

import errno
import os
import signal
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
