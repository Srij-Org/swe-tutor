"""Run learner (and generated) Python code in a subprocess with limits.

This executes code you write on your own machine, so the goal is containment of mistakes
(infinite loops, runaway memory), not a security sandbox: each run gets a fresh temp dir, a
wall-clock timeout that ends everything the run started, a CPU-time limit and (where the OS
enforces it) a memory limit (runner/proc.py). Tests also run with the network off (`_pytest`).
"""

import os
import re
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from pathlib import Path

from swe_tutor.capabilities import need
from swe_tutor.runner import proc

MEMORY_LIMIT_BYTES = 512 * 1024 * 1024
EXPLOIT_TEST = "test_exploit"
MAX_OUTPUT_CHARS = 20_000


@dataclass
class RunResult:
    stdout: str
    stderr: str
    returncode: int
    timed_out: bool


@dataclass
class TestCase:
    name: str
    passed: bool
    message: str = ""


@dataclass
class TestResult:
    passed: int
    total: int
    cases: list[TestCase] = field(default_factory=list)
    output: str = ""
    timed_out: bool = False
    error: str = ""

    @property
    def score(self) -> float:
        return self.passed / self.total if self.total else 0.0

    @property
    def attacks(self) -> list[TestCase]:
        """The security lab's exploit tests (test_exploit_...): each tries an attack and passes once
        the attack fails."""
        return [c for c in self.cases if c.name.split("[")[0].startswith(EXPLOIT_TEST)]


def _env() -> dict[str, str]:
    env = {
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONIOENCODING": "utf-8",
        "PYTHONHASHSEED": "0",
        # One thread: the CPU limit counts every thread, so a torch run on several would be stopped
        # while it still had wall-clock time left.
        "OMP_NUM_THREADS": "1",
        "MKL_NUM_THREADS": "1",
        "OPENBLAS_NUM_THREADS": "1",
    }
    if "SYSTEMROOT" in os.environ:  # Windows: Python can't start without it
        env["SYSTEMROOT"] = os.environ["SYSTEMROOT"]
    return env


def _clip(text: str) -> str:
    return text if len(text) <= MAX_OUTPUT_CHARS else text[:MAX_OUTPUT_CHARS] + "\n... (output truncated)"


# Importing torch is slow. An answer that does gets longer than the usual few seconds.
TORCH_TIMEOUT = 60.0
_TORCH_IMPORT = re.compile(r"(?m)^\s*(?:import torch\b|from torch\b)")


def uses_torch(*texts: str) -> bool:
    return any(_TORCH_IMPORT.search(t) for t in texts)


def torch_timeout(timeout: float, *texts: str) -> float:
    return max(timeout, TORCH_TIMEOUT) if uses_torch(*texts) else timeout


def run_code(code: str, language: str = "python", timeout: float = 5.0, stdin: str = "") -> RunResult:
    """Run a program in its language: Python here, JavaScript with Node (runner/node_runner.py)."""
    if language == "javascript":
        from swe_tutor.runner import node_runner

        return node_runner.run_js(code, timeout=timeout, stdin=stdin)
    return run_python(code, timeout=timeout, stdin=stdin)


def run_python(code: str, timeout: float = 5.0, stdin: str = "") -> RunResult:
    need("runners", "Running code")
    timeout = torch_timeout(timeout, code)
    with tempfile.TemporaryDirectory(prefix="tutor-run-") as tmp:
        path = Path(tmp) / "main.py"
        path.write_text(code, encoding="utf-8", newline="\n")
        try:
            ran = proc.run([sys.executable, "-I", str(path)], cwd=tmp, input=stdin, timeout=timeout, env=_env(),
                           cpu_seconds=int(timeout) + 1, memory_bytes=MEMORY_LIMIT_BYTES)
        except subprocess.TimeoutExpired as e:
            return RunResult(_clip(e.stdout or ""), f"Timed out after {timeout:.0f}s (infinite loop?)", -1, True)
        stderr = ran.stderr.replace(str(path), "main.py")
        return RunResult(_clip(ran.stdout), _clip(stderr), ran.returncode, False)


# Tests run with the network off. On macOS `sandbox-exec` denies it, and every write outside the
# run's folder; everywhere, a pytest plugin refuses connections and name lookups beyond this
# machine, so a question's code (a URL fetcher in the security lab, say) never reaches anything real.
SANDBOX = shutil.which("sandbox-exec")
GUARD_PLUGIN = "_tutor_no_network"
NETWORK_GUARD = '''import ipaddress
import socket

_connect, _connect_ex, _getaddrinfo = socket.socket.connect, socket.socket.connect_ex, socket.getaddrinfo
OFF = "The network is off while these tests run"


def _local(host):
    host = host.decode() if isinstance(host, bytes) else host
    if host in (None, "", "localhost"):
        return True
    try:
        return ipaddress.ip_address(str(host).split("%")[0]).is_loopback
    except ValueError:
        return False


def _check(sock, address):
    if sock.family in (socket.AF_INET, socket.AF_INET6) and not _local(address[0]):
        raise OSError(OFF)


def connect(self, address):
    _check(self, address)
    return _connect(self, address)


def connect_ex(self, address):
    _check(self, address)
    return _connect_ex(self, address)


def getaddrinfo(host, *args, **kwargs):
    name = host.decode() if isinstance(host, bytes) else host
    try:
        ipaddress.ip_address(str(name).split("%")[0])  # an address, not a name: nothing to look up
    except ValueError:
        if not _local(name):
            raise socket.gaierror(socket.EAI_NONAME, OFF) from None
    return _getaddrinfo(host, *args, **kwargs)


socket.socket.connect, socket.socket.connect_ex, socket.getaddrinfo = connect, connect_ex, getaddrinfo
socket.gethostbyname = lambda host: getaddrinfo(host, None, socket.AF_INET)[0][4][0]
'''


def _profile(root: Path) -> str:
    return ("(version 1)(allow default)(deny network*)"
            f'(deny file-write* (require-not (require-any (subpath "{root}") (literal "/dev/null") '
            '(literal "/dev/dtracehelper"))))')


def _pytest(root: Path, test_file: str, timeout: float) -> TestResult:
    """Run one pytest file in `root` (a fresh temp folder), with the limits and the network off."""
    root = root.resolve()
    (root / f"{GUARD_PLUGIN}.py").write_text(NETWORK_GUARD, encoding="utf-8", newline="\n")
    tmp = root / "tmp"  # pytest's tmp_path and tempfile land here, inside what may be written
    tmp.mkdir(exist_ok=True)
    report = root / "report.xml"
    cmd = [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "-p", GUARD_PLUGIN, "--tb=short",
           f"--junitxml={report}", test_file]
    if SANDBOX:
        cmd = [SANDBOX, "-p", _profile(root), *cmd]
    env = {**_env(), "TMPDIR": str(tmp), "TEMP": str(tmp), "TMP": str(tmp)}
    try:
        ran = proc.run(cmd, cwd=root, timeout=timeout, env=env, cpu_seconds=int(timeout) + 1,
                       memory_bytes=MEMORY_LIMIT_BYTES)
    except subprocess.TimeoutExpired:
        return TestResult(0, 0, [], "", True, f"Tests timed out after {timeout:.0f}s (infinite loop?)")
    output = _clip((ran.stdout + ran.stderr).replace(str(root) + os.sep, ""))
    if not report.exists():
        return TestResult(0, 0, [], output, False, "Tests could not run")
    return _parse_junit(report, output)


def run_tests(solution: str, tests: str, timeout: float = 15.0, language: str = "python") -> TestResult:
    """Run a pytest file against solution.py and report per-test results (for JavaScript, a
    node:test file against solution.mjs)."""
    need("runners", "Running code")
    if language == "javascript":
        from swe_tutor.runner import node_runner

        return node_runner.run_js_tests(solution, tests, timeout=timeout)
    timeout = torch_timeout(timeout, solution, tests)
    with tempfile.TemporaryDirectory(prefix="tutor-test-") as tmp:
        root = Path(tmp)
        (root / "solution.py").write_text(solution, encoding="utf-8", newline="\n")
        (root / "test_solution.py").write_text(tests, encoding="utf-8", newline="\n")
        return _pytest(root, "test_solution.py", timeout)


MAX_PROJECT_FILES = 8
_SAFE_PATH = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]*(/[A-Za-z0-9_][A-Za-z0-9_.-]*){0,3}")


def safe_path(path: str) -> bool:
    """A relative path inside the project folder: no leading /, no .., at most four parts."""
    return bool(_SAFE_PATH.fullmatch(path)) and ".." not in path.split("/")


def run_project(files: dict[str, str], tests: str, timeout: float = 20.0) -> TestResult:
    """A small package's files and a pytest file (test_debug.py beside them), run like run_tests."""
    need("runners", "Running code")
    if len(files) > MAX_PROJECT_FILES or not all(safe_path(p) for p in files):
        raise ValueError("files must be at most 8 relative paths inside the project")
    timeout = torch_timeout(timeout, tests, *files.values())
    with tempfile.TemporaryDirectory(prefix="tutor-project-") as tmp:
        root = Path(tmp)
        for path, text in files.items():
            (root / path).parent.mkdir(parents=True, exist_ok=True)
            (root / path).write_text(text, encoding="utf-8", newline="\n")
        (root / "test_debug.py").write_text(tests, encoding="utf-8", newline="\n")
        return _pytest(root, "test_debug.py", timeout)


def _parse_junit(report: Path, output: str) -> TestResult:
    tree = ET.parse(report)
    cases = []
    for tc in tree.iter("testcase"):
        failure = tc.find("failure")
        error = tc.find("error")
        skipped = tc.find("skipped")
        if skipped is not None:
            continue
        problem = failure if failure is not None else error
        message = ""
        if problem is not None:
            message = (problem.get("message") or "") + "\n" + (problem.text or "")
            message = re.sub(r"\n{3,}", "\n\n", message).strip()[:2000]
        cases.append(TestCase(tc.get("name", "test"), problem is None, message))
    # Collection errors (syntax errors, import errors) show up as one pseudo-case.
    collection = [c for c in cases if c.message.startswith("collection failure")]
    if collection or not cases:
        detail = _first_error_line(output)
        error = "Your code couldn't be imported" + (f": {detail}" if detail else " - check for syntax errors.")
        return TestResult(0, 0, [], output, False, error)
    return TestResult(sum(c.passed for c in cases), len(cases), cases, output, False, "")


def _first_error_line(output: str) -> str:
    for line in output.splitlines():
        if re.match(r"^E\s+\w+(Error|Exception)", line):
            return line[1:].strip()
    return ""


def without_blank_lines(lines: list[str]) -> list[str]:
    """A program's lines to put in order: a blank one is layout, and shows as an empty tile."""
    return [line for line in lines if line.strip()]


def extract_code(markdown: str, language: str = "python") -> str:
    """The first fenced code block in a markdown string ('' if none). Python blocks may be
    unlabelled; for another language (e.g. "bash") the block must say so."""
    labels = {"python": "(?:python|py)?", "javascript": "(?:javascript|js|mjs)"}.get(language, rf"(?:{language}|sh)")
    pattern = rf"```{labels}\s*\n(.*?)```"
    m = re.search(pattern, markdown, re.DOTALL)
    return m.group(1) if m else ""
