"""Run a codebase's own tests on your change, sandboxed (Codebases change tasks, docs/CODEBASES.md).

A change task gives you real files to edit. To see whether your change works, the repo's own
tests run on it, with the task's hidden checks beside them:

- `prepare(repo)`, only when you press Prepare on its page: a checkout of the pinned commit in
  `data/repos/<slug>/env/work` (sharing the repo's objects), then the profile's `tests.setup`
  (installing dependencies, so with network) with every write kept inside `env/`.
- `run(item, files)`: that checkout reset to the commit (keeping what setup installed:
  `tests.keep`), your files written, the diff taken, the hidden checks added, then
  `tests.command` with no network, HOME and TMPDIR inside `env/`, and a timeout. Then it's reset
  again. One run at a time per repo.

On macOS `sandbox-exec` enforces the network and write limits (as for shell questions,
runner/shell_runner.py); elsewhere only the folder, timeout and CPU and memory limits apply
(runner/proc.py). On Windows the bash is Git Bash (runner/bash.py). The repo is the
learner's own choice of code, and its tests are its own: this keeps a test that misbehaves from
reaching anything but its folder.
"""

import difflib
import json
import os
import shutil
import subprocess
import threading
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from swe_tutor.capabilities import need
from swe_tutor.db.models import Item, Repo
from swe_tutor.engine import codebase
from swe_tutor.runner import bash, proc
from swe_tutor.runner.code_runner import MEMORY_LIMIT_BYTES

SANDBOX = shutil.which("sandbox-exec")
SETUP_TIMEOUT = 900
MAX_OUTPUT = 6000
_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


@dataclass
class Prepared:
    ok: bool
    output: str


@dataclass
class RepoRun:
    ran: bool = False
    passed: bool = False
    returncode: int | None = None
    timed_out: bool = False
    output: str = ""
    diff: str = ""
    error: str = ""

    def as_dict(self) -> dict[str, Any]:
        return {
            "ran": self.ran,
            "passed": self.passed,
            "returncode": self.returncode,
            "timed_out": self.timed_out,
            "output": self.output,
            "error": self.error,
        }


def _lock(slug: str) -> threading.Lock:
    with _locks_guard:
        return _locks.setdefault(slug, threading.Lock())


def env_dir(slug: str) -> Path:
    return codebase.repo_dir(slug) / "env"


def _meta(slug: str) -> dict[str, Any] | None:
    path = env_dir(slug) / "prepared.json"
    try:
        return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
    except (OSError, ValueError):
        return None


def status(repo: Repo) -> dict[str, Any]:
    """Whether change tasks can run its tests: it names them, and they're prepared at its commit."""
    tests = (repo.profile or {}).get("tests")
    meta = _meta(repo.slug)
    current = bool(meta and meta.get("commit") == repo.commit_sha and tests and meta.get("command") == tests["command"])
    return {
        "configured": bool(tests),
        "prepared": current,
        "command": tests["command"] if tests else "",
        "setup": tests["setup"] if tests else "",
        "prepared_at": meta.get("prepared_at") if meta else None,
        "stale": bool(meta) and not current,
    }


def _profile(writable: Path, network: bool) -> str:
    return (
        "(version 1)(allow default)"
        + ("" if network else "(deny network*)")
        + f'(deny file-write* (require-not (require-any (subpath "{writable}") (literal "/dev/null") '
        '(literal "/dev/tty") (literal "/dev/dtracehelper") (regex #"^/dev/fd/"))))'
    )


def _env(env: Path) -> dict[str, str]:
    home, tmp = env / "home", env / "tmp"
    home.mkdir(parents=True, exist_ok=True)
    tmp.mkdir(parents=True, exist_ok=True)
    if os.name == "nt":  # Git Bash's tools, then Windows' own PATH (python, uv, node)
        found = bash.bash()
        dirs = [*(bash.extra_path(found) if found else []), os.environ.get("PATH", "")]
    else:
        dirs = [os.environ.get("PATH", ""), str(Path.home() / ".local" / "bin"), "/opt/homebrew/bin", "/usr/local/bin",
                "/usr/bin", "/bin"]
    return {
        **bash.windows_env(),
        "PATH": os.pathsep.join(dirs),
        "HOME": str(home),
        "USERPROFILE": str(home),
        "TMPDIR": str(tmp),
        "TMP": str(tmp),
        "TEMP": str(tmp),
        "LANG": "en_US.UTF-8",
        "TERM": "dumb",
        "CI": "1",
        "PYTHONDONTWRITEBYTECODE": "1",
        "GIT_CONFIG_NOSYSTEM": "1",
    }


def _shell(command: str, cwd: Path, env: Path, timeout: int, network: bool) -> tuple[int | None, str, bool]:
    """(returncode, output, timed out) for a command run in the repo's checkout."""
    bash_exe = bash.bash()
    if bash_exe is None:
        return 127, bash.MISSING, False
    cmd = [bash_exe, "-c", command]
    if SANDBOX:
        cmd = [SANDBOX, "-p", _profile(env.resolve(), network), *cmd]
    try:
        ran = proc.run(cmd, cwd=cwd, timeout=timeout, env=_env(env), cpu_seconds=timeout + 1,
                       memory_bytes=MEMORY_LIMIT_BYTES)
    except subprocess.TimeoutExpired as e:
        return None, ((e.stdout or "") + f"\nTimed out after {timeout}s")[-MAX_OUTPUT:], True
    return ran.returncode, (ran.stdout + ran.stderr)[-MAX_OUTPUT:], False


def _git(work: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", "-C", str(work), *args], capture_output=True, text=True, timeout=120, errors="replace"
    )


def prepare(repo: Repo) -> Prepared:
    """Make the repo's test environment at its pinned commit: a checkout, then its setup."""
    need("runners", "Running a codebase's tests")
    tests = (repo.profile or {}).get("tests")
    if not tests:
        return Prepared(False, "Its profile names no tests: add tests: {setup, command} in Claude Code.")
    env = env_dir(repo.slug)
    work = env / "work"
    with _lock(repo.slug):
        (env / "prepared.json").unlink(missing_ok=True)
        if not (work / ".git").exists():
            shutil.rmtree(work, ignore_errors=True)
            env.mkdir(parents=True, exist_ok=True)
            out = subprocess.run(
                # core.autocrlf=false: files stay as committed (Git for Windows would make them CRLF).
                ["git", "clone", "-q", "--no-checkout", "--shared", "-c", "core.autocrlf=false", repo.path, str(work)],
                capture_output=True,
                text=True,
                timeout=300,
            )
            if out.returncode != 0:
                return Prepared(False, f"Couldn't check the repo out: {out.stderr.strip()}")
        for args in (("checkout", "-q", "-f", "--detach", repo.commit_sha), ("clean", "-fdxq")):
            out = _git(work, *args)
            if out.returncode != 0:
                return Prepared(False, f"git {args[0]} failed: {out.stderr.strip()}")
        output = ""
        if tests.get("setup"):
            code, output, timed_out = _shell(tests["setup"], work, env, SETUP_TIMEOUT, network=True)
            if timed_out or code != 0:
                return Prepared(False, f"Setup failed:\n{output}")
        (env / "prepared.json").write_text(
            json.dumps(
                {
                    "commit": repo.commit_sha,
                    "command": tests["command"],
                    "timeout": tests["timeout"],
                    "keep": tests.get("keep") or [],
                    "prepared_at": datetime.now(UTC).isoformat(),
                }
            ),
            encoding="utf-8",
            newline="\n",
        )
        return Prepared(True, output)


def plain_diff(item: Item, files: dict[str, str]) -> str:
    """Your change against the files the task started from (a new file against nothing), made
    without the repo: for marking when its tests can't run."""
    start = item.data.get("files") or {}
    out = []
    for path in sorted(files):
        before, after = start.get(path, ""), files[path]
        if before.rstrip("\n") == after.rstrip("\n"):
            continue
        out += difflib.unified_diff(
            before.rstrip("\n").split("\n") if before else [],
            after.rstrip("\n").split("\n"),
            f"a/{path}",
            f"b/{path}",
            lineterm="",
        )
    return "\n".join(out)


def _clean_path(path: str) -> str | None:
    from swe_tutor.engine.repo_import import _repo_path

    return _repo_path(path)


def _reset(work: Path, commit: str, keep: list[str]) -> None:
    _git(work, "checkout", "-q", "-f", "--detach", commit)
    _git(work, "clean", "-fdxq", *[a for k in keep for a in ("-e", k)])


def run(item: Item, files: dict[str, str]) -> RepoRun:
    """Your files written into the repo at the task's commit, then its tests and the task's
    hidden checks run on them. Never runs without a prepared environment at that commit."""
    paths = {}
    for path, text in files.items():
        clean = _clean_path(path)
        if clean is None:
            return RepoRun(error=f"'{path}' isn't a file inside the repo")
        paths[clean] = text
    slug, commit = item.data.get("repo"), item.data.get("commit")
    meta = _meta(slug) if slug else None
    if not meta or meta.get("commit") != commit:
        why = (
            "its tests haven't been prepared: press Prepare test env on its page"
            if not meta
            else "its test env is for another commit: press Prepare test env on its page again"
        )
        return RepoRun(diff=plain_diff(item, paths), error=f"Not run: {why}.")
    need("runners", "Running a codebase's tests")
    env = env_dir(slug)
    work = env / "work"
    keep = list(meta.get("keep") or [])
    with _lock(slug):
        try:
            _reset(work, commit, keep)
            for path, text in paths.items():
                target = work / path
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(text if text.endswith("\n") else text + "\n", encoding="utf-8", newline="\n")
            if paths:
                _git(work, "add", "-N", "--", *paths)
            diff = _git(work, "diff", "--no-color").stdout.rstrip("\n")
            checks = item.data.get("checks")
            if checks:
                target = work / checks["file"]
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(checks["text"], encoding="utf-8", newline="\n")
            code, output, timed_out = _shell(meta["command"], work, env, int(meta.get("timeout") or 120), network=False)
        finally:
            _reset(work, commit, keep)
    return RepoRun(
        ran=True, passed=code == 0 and not timed_out, returncode=code, timed_out=timed_out, output=output, diff=diff
    )
