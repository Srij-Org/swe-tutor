"""Run learner (and generated) JavaScript with Node, the way code_runner runs Python.

Each run gets a fresh temp folder and Node's permission model (`--permission`): it may read only
that folder, never write (tests write one report file), and has no network, child processes or
workers. On macOS `sandbox-exec` adds the same network-off, write-nowhere-else profile as pytest.
Time and CPU limits come from runner/proc.py; memory from V8's heap limit (an address-space limit
would stop V8 starting). Node is the one the installer puts in .tools/node, or any on PATH.
"""

import re
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

from swe_tutor.capabilities import need
from swe_tutor.runner import proc
from swe_tutor.runner.code_runner import SANDBOX, RunResult, TestCase, TestResult, _clip, _env, _profile

HEAP_MB = 256
# Runs the tests in this process (no child processes needed) and writes the JUnit report with
# writeFileSync: a file stream's fsync on close is refused under the permission model.
HARNESS = """import { run } from 'node:test';
import { junit } from 'node:test/reporters';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
let xml = '';
for await (const chunk of run({ files: [resolve('test_solution.mjs')], isolation: 'none' }).compose(junit)) xml += chunk;
writeFileSync(resolve('report.xml'), xml);
"""
_ERROR_LINE = re.compile(r"^\s*(\w*(?:Error|Exception)\b.*)$", re.MULTILINE)


def node() -> str | None:
    return shutil.which("node")


def available() -> bool:
    return node() is not None


def _cmd(root: Path, script: str, write: Path | None = None) -> list[str]:
    cmd = [node() or "node", "--permission", f"--allow-fs-read={root}", f"--max-old-space-size={HEAP_MB}"]
    if write is not None:
        cmd.append(f"--allow-fs-write={write}")
    cmd.append(script)
    return [SANDBOX, "-p", _profile(root), *cmd] if SANDBOX else cmd


def _tidy(text: str, root: Path) -> str:
    return _clip(text.replace(f"file://{root}/", "").replace(f"{root}/", ""))


def syntax_ok(code: str) -> bool:
    """Whether a program parses as an ES module (`node --check`, which runs nothing)."""
    with tempfile.TemporaryDirectory(prefix="tutor-js-") as tmp:
        root = Path(tmp).resolve()
        (root / "main.mjs").write_text(code, encoding="utf-8", newline="\n")
        try:
            ran = proc.run([node() or "node", "--check", "main.mjs"], cwd=root, timeout=5, env=_env(), cpu_seconds=5)
        except subprocess.TimeoutExpired:
            return False
        return ran.returncode == 0


def run_js(code: str, timeout: float = 5.0, stdin: str = "") -> RunResult:
    """Run a JavaScript program (an ES module) and capture what it prints."""
    need("runners", "Running code")
    with tempfile.TemporaryDirectory(prefix="tutor-js-") as tmp:
        root = Path(tmp).resolve()
        (root / "main.mjs").write_text(code, encoding="utf-8", newline="\n")
        try:
            ran = proc.run(
                _cmd(root, "main.mjs"), cwd=root, input=stdin, timeout=timeout, env=_env(), cpu_seconds=int(timeout) + 1
            )
        except subprocess.TimeoutExpired as e:
            return RunResult(_clip(e.stdout or ""), f"Timed out after {timeout:.0f}s (infinite loop?)", -1, True)
        return RunResult(_tidy(ran.stdout, root), _tidy(ran.stderr, root), ran.returncode, False)


def run_js_tests(solution: str, tests: str, timeout: float = 15.0) -> TestResult:
    """Run a node:test file (test_solution.mjs, importing ./solution.mjs) and report per-test results."""
    need("runners", "Running code")
    with tempfile.TemporaryDirectory(prefix="tutor-jstest-") as tmp:
        root = Path(tmp).resolve()
        (root / "solution.mjs").write_text(solution, encoding="utf-8", newline="\n")
        (root / "test_solution.mjs").write_text(tests, encoding="utf-8", newline="\n")
        (root / "harness.mjs").write_text(HARNESS, encoding="utf-8", newline="\n")
        report = root / "report.xml"
        try:
            ran = proc.run(
                _cmd(root, "harness.mjs", write=report),
                cwd=root,
                timeout=timeout,
                env=_env(),
                cpu_seconds=int(timeout) + 1,
            )
        except subprocess.TimeoutExpired:
            return TestResult(0, 0, [], "", True, f"Tests timed out after {timeout:.0f}s (infinite loop?)")
        output = _tidy(ran.stdout + ran.stderr, root)
        cases = _cases(report) if report.exists() else []
        if not cases or any(c.name.endswith(".mjs") for c in cases):
            # The test file couldn't load solution.mjs (a syntax error, a missing export): Node
            # reports that as one failing case named after the file, or not at all.
            detail = next((m.group(1).strip() for c in cases for m in [_ERROR_LINE.search(c.message)] if m), "")
            detail = detail or next((m.group(1).strip() for m in [_ERROR_LINE.search(output)] if m), "")
            error = "Your code couldn't be imported" + (f": {detail}" if detail else " - check for syntax errors.")
            return TestResult(0, 0, [], output, False, error)
        return TestResult(sum(c.passed for c in cases), len(cases), cases, output, False, "")


def _cases(report: Path) -> list[TestCase]:
    try:
        tree = ET.parse(report)
    except ET.ParseError:
        return []
    cases = []
    for tc in tree.iter("testcase"):
        if tc.find("skipped") is not None:
            continue
        problem = tc.find("failure")
        message = ""
        if problem is not None:
            # A failed assertion's message says it all; a file that couldn't load (named after the
            # file) has its error type ("SyntaxError: ...") only in the body.
            message = (problem.get("message") or "").strip()
            if not message or tc.get("name", "").endswith(".mjs"):
                message = (problem.text or "").strip()
            message = re.sub(r"\n{3,}", "\n\n", message)[:2000]
        cases.append(TestCase(tc.get("name", "test"), problem is None, message))
    return cases
