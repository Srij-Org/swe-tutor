"""Run learner (and generated) Python code in a subprocess with limits.

This executes code you write on your own machine, so the goal is containment of mistakes
(infinite loops, runaway memory), not a security sandbox: each run gets a fresh temp dir, a
wall-clock timeout, a CPU-time limit and (where the OS enforces it) a memory limit.
"""

import os
import re
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from pathlib import Path

from swe_tutor.capabilities import need

try:
    import resource
except ImportError:  # Windows: no rlimits, and subprocess rejects preexec_fn there
    resource = None

MEMORY_LIMIT_BYTES = 512 * 1024 * 1024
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


def _limits(cpu_seconds: int):
    """A preexec_fn setting CPU and memory limits, or None where the OS has none (the timeout still applies)."""
    rl = resource
    if rl is None:
        return None

    def apply() -> None:
        rl.setrlimit(rl.RLIMIT_CPU, (cpu_seconds, cpu_seconds + 1))
        try:
            rl.setrlimit(rl.RLIMIT_AS, (MEMORY_LIMIT_BYTES, MEMORY_LIMIT_BYTES))
        except (ValueError, OSError):
            pass  # macOS doesn't support RLIMIT_AS; the CPU limit and timeout still apply

    return apply


def _env() -> dict[str, str]:
    env = {
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONIOENCODING": "utf-8",
        "PYTHONHASHSEED": "0",
    }
    if "SYSTEMROOT" in os.environ:  # Windows: Python can't start without it
        env["SYSTEMROOT"] = os.environ["SYSTEMROOT"]
    return env


def _clip(text: str) -> str:
    return text if len(text) <= MAX_OUTPUT_CHARS else text[:MAX_OUTPUT_CHARS] + "\n... (output truncated)"


def run_python(code: str, timeout: float = 5.0, stdin: str = "") -> RunResult:
    need("runners", "Running code")
    with tempfile.TemporaryDirectory(prefix="tutor-run-") as tmp:
        path = Path(tmp) / "main.py"
        path.write_text(code, encoding="utf-8", newline="\n")
        try:
            proc = subprocess.run(
                [sys.executable, "-I", str(path)],
                cwd=tmp,
                input=stdin,
                capture_output=True,
                text=True,
                timeout=timeout,
                env=_env(),
                preexec_fn=_limits(int(timeout) + 1),
            )
        except subprocess.TimeoutExpired as e:
            return RunResult(_clip(e.stdout or ""), f"Timed out after {timeout:.0f}s (infinite loop?)", -1, True)
        stderr = proc.stderr.replace(str(path), "main.py")
        return RunResult(_clip(proc.stdout), _clip(stderr), proc.returncode, False)


def run_tests(solution: str, tests: str, timeout: float = 15.0) -> TestResult:
    """Run a pytest file against solution.py and report per-test results."""
    need("runners", "Running code")
    with tempfile.TemporaryDirectory(prefix="tutor-test-") as tmp:
        root = Path(tmp)
        (root / "solution.py").write_text(solution, encoding="utf-8", newline="\n")
        (root / "test_solution.py").write_text(tests, encoding="utf-8", newline="\n")
        report = root / "report.xml"
        try:
            proc = subprocess.run(
                [
                    sys.executable,
                    "-m",
                    "pytest",
                    "-q",
                    "-p",
                    "no:cacheprovider",
                    "--tb=short",
                    f"--junitxml={report}",
                    "test_solution.py",
                ],
                cwd=tmp,
                capture_output=True,
                text=True,
                timeout=timeout,
                env=_env(),
                preexec_fn=_limits(int(timeout) + 1),
            )
        except subprocess.TimeoutExpired:
            return TestResult(0, 0, [], "", True, f"Tests timed out after {timeout:.0f}s (infinite loop?)")
        output = _clip((proc.stdout + proc.stderr).replace(tmp + os.sep, ""))
        if not report.exists():
            return TestResult(0, 0, [], output, False, "Tests could not run")
        return _parse_junit(report, output)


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


def extract_code(markdown: str, language: str = "python") -> str:
    """The first fenced code block in a markdown string ('' if none). Python blocks may be
    unlabelled; for another language (e.g. "bash") the block must say so."""
    pattern = r"```(?:python|py)?\s*\n(.*?)```" if language == "python" else rf"```(?:{language}|sh)\s*\n(.*?)```"
    m = re.search(pattern, markdown, re.DOTALL)
    return m.group(1) if m else ""
