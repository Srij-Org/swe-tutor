"""Running code the same way on every OS (docs/plans/windows-support.md, phase 3): a timeout ends
everything a run started, memory is capped, and shell work finds a real bash (Git Bash on Windows,
never WSL's) or is left out."""

import os
import sys
import time
from pathlib import Path

import pytest

from swe_tutor.llm import generate
from swe_tutor.runner import bash, code_runner, proc, shell_runner


def _linger(pid_file: Path) -> str:
    """A program that starts a grandchild (which writes its pid, then holds the output pipe for 30s) and exits."""
    child = f"import os, time; open({str(pid_file)!r}, 'w').write(str(os.getpid())); time.sleep(30)"
    return f"import subprocess, sys\nsubprocess.Popen([sys.executable, '-c', {child!r}])\nprint('parent done', flush=True)\n"


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def test_a_timeout_ends_everything_the_run_started(tmp_path: Path):
    # subprocess.run(timeout=) kills only its own child: on Windows it then waits for the pipe (30s),
    # elsewhere it leaves the grandchild running.
    pid_file = tmp_path / "pid"
    start = time.monotonic()
    r = code_runner.run_python(_linger(pid_file), timeout=2)
    assert time.monotonic() - start < 15
    assert r.timed_out and isinstance(r.stdout, str) and "parent done" in r.stdout
    if os.name == "posix":
        pid = int(pid_file.read_text(encoding="utf-8"))
        deadline = time.monotonic() + 5
        while _alive(pid) and time.monotonic() < deadline:
            time.sleep(0.1)
        assert not _alive(pid)


def test_run_returns_like_subprocess_run():
    out = proc.run([sys.executable, "-c", "import sys; print(sys.stdin.read().upper())"], timeout=10, input="hi")
    assert out.returncode == 0 and out.stdout.strip() == "HI"


def test_run_raises_timeout_with_what_was_printed():
    with pytest.raises(proc.subprocess.TimeoutExpired) as e:
        proc.run([sys.executable, "-c", "print('so far', flush=True); import time; time.sleep(30)"], timeout=1)
    assert "so far" in (e.value.stdout or "")


@pytest.mark.skipif(sys.platform == "darwin", reason="macOS doesn't enforce a memory limit (RLIMIT_AS)")
def test_memory_over_the_cap_fails():
    out = proc.run(
        [sys.executable, "-c", "x = bytearray(1024 * 1024 * 1024); print('allocated')"],
        timeout=20,
        memory_bytes=256 * 1024 * 1024,
    )
    assert out.returncode != 0 and "allocated" not in out.stdout


def _git_layout(tmp_path: Path) -> tuple[Path, str]:
    root = tmp_path / "Git"
    (root / "mingw64" / "libexec" / "git-core").mkdir(parents=True)
    (root / "bin").mkdir()
    (root / "usr" / "bin").mkdir(parents=True)
    (root / "bin" / "bash.exe").write_bytes(b"")
    return root, (root / "mingw64" / "libexec" / "git-core").as_posix()


def test_windows_uses_git_bash_never_wsl(tmp_path: Path):
    root, exec_path = _git_layout(tmp_path)
    wsl = "C:\\Windows\\System32\\bash.exe"
    found = bash.find(platform="nt", which=lambda _: wsl, git_exec_path=exec_path)
    assert found == str(root / "bin" / "bash.exe")
    assert bash.extra_path(found) == [str(root / "usr" / "bin"), str(root / "bin")]


def test_windows_without_git_bash_has_no_bash(tmp_path: Path):
    assert bash.find(platform="nt", which=lambda _: "C:\\Windows\\System32\\bash.exe", git_exec_path=None) is None
    assert bash.find(platform="nt", which=lambda _: None, git_exec_path=str(tmp_path / "nowhere")) is None


def test_posix_uses_bash_on_path():
    assert bash.find(platform="posix", which=lambda _: "/bin/bash", git_exec_path=None) == "/bin/bash"


def test_no_bash_means_no_shell_questions(monkeypatch):
    track = next(iter(generate.SHELL_TRACKS))
    assert "shell" in generate.kinds_for(track, 2) or not shell_runner.available()
    monkeypatch.setattr(shell_runner, "available", lambda: False)
    assert "shell" not in generate.kinds_for(track, 2) and generate.kinds_for(track, 3)


def test_no_bash_says_so_instead_of_crashing(monkeypatch):
    monkeypatch.setattr(bash, "bash", lambda: None)
    result = shell_runner.run_task("", "ls", "true")
    assert not result.passed and "Git Bash" in result.error
