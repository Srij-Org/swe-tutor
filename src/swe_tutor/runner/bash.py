"""Which bash runs shell questions and a codebase's tests.

Mac and Linux: the bash on PATH. Windows: the one that comes with Git for Windows (Git Bash, real
bash with GNU tools), found from `git --exec-path`. Never `C:\\Windows\\System32\\bash.exe`: that's
WSL's launcher, which runs commands in a separate Linux system that can't see these folders.
"""

import os
import shutil
import subprocess
from collections.abc import Callable
from functools import lru_cache
from pathlib import Path, PureWindowsPath

MISSING = (
    "Shell questions need bash. On Windows, install Git for Windows (it includes Git Bash), then restart Personal Tutor."
)


def _git_exec_path() -> str | None:
    try:
        out = subprocess.run(["git", "--exec-path"], capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return out.stdout.strip() or None if out.returncode == 0 else None


def _is_wsl(path: str) -> bool:
    parts = [p.lower() for p in PureWindowsPath(path).parts]  # splits on \ and / alike
    return "system32" in parts or "windowsapps" in parts


def _git_root(bash_exe: Path) -> Path | None:
    """Git for Windows' folder, for a bash.exe in its bin\\ or usr\\bin\\."""
    for root in (bash_exe.parent.parent, bash_exe.parent.parent.parent):
        if (root / "usr" / "bin").is_dir() and (root / "bin").is_dir():
            return root
    return None


def find(
    platform: str = os.name,
    which: Callable[[str], str | None] = shutil.which,
    git_exec_path: str | None = None,
) -> str | None:
    """The bash to use, or None if there isn't one."""
    if platform != "nt":
        return which("bash")
    if git_exec_path:  # e.g. C:/Program Files/Git/mingw64/libexec/git-core
        for root in list(Path(git_exec_path).parents)[:4]:  # Git\mingw64\libexec\git-core -> Git
            for candidate in (root / "bin" / "bash.exe", root / "usr" / "bin" / "bash.exe"):
                if candidate.is_file():
                    return str(candidate)
    found = which("bash")
    return found if found and not _is_wsl(found) else None


@lru_cache(maxsize=1)
def bash() -> str | None:
    """This machine's bash (looked up once)."""
    return find(git_exec_path=_git_exec_path() if os.name == "nt" else None)


def extra_path(bash_exe: str) -> list[str]:
    """Folders to put first on PATH so Git Bash finds its own tools (ls, grep, sed...): none elsewhere."""
    root = _git_root(Path(bash_exe)) if bash_exe.lower().endswith(".exe") else None
    return [str(root / "usr" / "bin"), str(root / "bin")] if root else []


def script_arg(path: Path) -> str:
    """A script's path as bash takes it: forward slashes (Git Bash reads C:/... but not backslashes)."""
    return path.as_posix()


def windows_env() -> dict[str, str]:
    """What a Windows program needs from the environment to start at all (none elsewhere)."""
    if os.name != "nt":
        return {}
    return {k: os.environ[k] for k in ("SYSTEMROOT", "WINDIR", "PATHEXT", "COMSPEC") if k in os.environ}
