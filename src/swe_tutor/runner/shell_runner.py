"""Run shell commands for tooling practice in a throwaway folder.

Shell skills are learned by doing them, so a `shell` question gives a starting folder (made by a
setup script), you type the commands, and a check script says whether the folder ended up right.
Everything runs in a fresh temp folder with HOME pointed at it. On macOS, `sandbox-exec` also
blocks writes anywhere else and all network access, so a mistyped `rm` can't reach your files.
Elsewhere only the temp folder, timeout and limits apply (as for the Python runner). On Windows the
bash is Git Bash (runner/bash.py); without one, shell questions aren't asked (`available`).
"""

import os
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

from swe_tutor.capabilities import need
from swe_tutor.runner import bash, proc
from swe_tutor.runner.code_runner import MEMORY_LIMIT_BYTES, _clip

TIMEOUT = 10.0
SANDBOX = shutil.which("sandbox-exec")


@dataclass
class ShellRun:
    stdout: str
    stderr: str
    returncode: int
    timed_out: bool


@dataclass
class ShellResult:
    passed: bool
    run: ShellRun  # your commands
    check_output: str  # what the check script said
    files: str  # the folder afterwards
    error: str = ""


def _profile(work: Path) -> str:
    return ("(version 1)(allow default)(deny network*)"
            f'(deny file-write* (require-not (require-any (subpath "{work}") (literal "/dev/null") '
            '(literal "/dev/tty") (literal "/dev/dtracehelper"))))')


def _env(work: Path, bash_exe: str) -> dict[str, str]:
    if os.name == "nt":  # Git Bash's own tools (ls, grep, sed) first, then Windows' (git, python)
        path = os.pathsep.join([*bash.extra_path(bash_exe), os.environ.get("PATH", "")])
    else:
        path = "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin"
    return {**bash.windows_env(), "PATH": path, "HOME": str(work), "LANG": "en_US.UTF-8",
            "TERM": "dumb", "GIT_AUTHOR_NAME": "Learner", "GIT_AUTHOR_EMAIL": "learner@example.com",
            "GIT_COMMITTER_NAME": "Learner", "GIT_COMMITTER_EMAIL": "learner@example.com",
            "GIT_CONFIG_NOSYSTEM": "1"}


def _bash(script: Path, work: Path, timeout: float = TIMEOUT) -> ShellRun:
    bash_exe = bash.bash()
    if bash_exe is None:
        return ShellRun("", bash.MISSING, 127, False)
    cmd = [bash_exe, bash.script_arg(script)]
    if SANDBOX:
        cmd = [SANDBOX, "-p", _profile(work), *cmd]
    try:
        ran = proc.run(cmd, cwd=work, timeout=timeout, env=_env(work, bash_exe), cpu_seconds=int(timeout) + 1,
                       memory_bytes=MEMORY_LIMIT_BYTES)
    except subprocess.TimeoutExpired as e:
        return ShellRun(_clip(e.stdout or ""), f"Timed out after {timeout:.0f}s", -1, True)
    return ShellRun(_clip(ran.stdout), _clip(ran.stderr), ran.returncode, False)


def _listing(work: Path) -> str:
    lines = []
    for path in sorted(work.rglob("*")):
        rel = path.relative_to(work)
        if rel.parts[0] == ".git" and len(rel.parts) > 1:
            continue
        lines.append(f"{rel.as_posix()}/" if path.is_dir() else rel.as_posix())
    return "\n".join(lines[:200]) or "(empty folder)"


def _workspace(tmp: str) -> tuple[Path, Path]:
    root = Path(tmp).resolve()
    work, scripts = root / "work", root / "scripts"
    work.mkdir()
    scripts.mkdir()
    return work, scripts


def run_commands(setup: str, commands: str) -> tuple[ShellRun, str]:
    """Your commands in the starting folder: what they printed, and the folder afterwards."""
    need("runners", "Running code")
    with tempfile.TemporaryDirectory(prefix="tutor-shell-") as tmp:
        work, scripts = _workspace(tmp)
        (scripts / "setup.sh").write_text(setup, encoding="utf-8", newline="\n")
        (scripts / "answer.sh").write_text(commands, encoding="utf-8", newline="\n")
        _bash(scripts / "setup.sh", work)
        run = _bash(scripts / "answer.sh", work)
        return run, _listing(work)


def run_task(setup: str, commands: str, check: str) -> ShellResult:
    """Set up the folder, run your commands, then the check script (exit 0: done)."""
    need("runners", "Running code")
    if bash.bash() is None:
        return ShellResult(False, ShellRun("", bash.MISSING, 127, False), "", "", error=bash.MISSING)
    with tempfile.TemporaryDirectory(prefix="tutor-shell-") as tmp:
        work, scripts = _workspace(tmp)
        for name, text in (("setup.sh", setup), ("answer.sh", commands), ("check.sh", check)):
            (scripts / name).write_text(text, encoding="utf-8", newline="\n")
        prepared = _bash(scripts / "setup.sh", work)
        if prepared.returncode != 0:
            return ShellResult(False, prepared, "", _listing(work), error=f"Setup failed: {prepared.stderr[-500:]}")
        run = _bash(scripts / "answer.sh", work)
        checked = _bash(scripts / "check.sh", work)
        return ShellResult(checked.returncode == 0 and not checked.timed_out, run,
                           (checked.stdout + checked.stderr).strip(), _listing(work))


def run_script(script: str) -> ShellRun:
    """A self-contained script in an empty folder (predict-the-output questions about the shell)."""
    need("runners", "Running code")
    with tempfile.TemporaryDirectory(prefix="tutor-shell-") as tmp:
        work, scripts = _workspace(tmp)
        (scripts / "main.sh").write_text(script, encoding="utf-8", newline="\n")
        return _bash(scripts / "main.sh", work)


def available() -> bool:
    """Whether shell questions can run here (a bash: Git Bash on Windows)."""
    return bash.bash() is not None
