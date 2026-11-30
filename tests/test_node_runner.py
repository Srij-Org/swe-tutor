import socket

import pytest

from swe_tutor.runner import node_runner
from swe_tutor.runner.code_runner import extract_code

pytestmark = pytest.mark.skipif(not node_runner.available(), reason="Node isn't installed")

TESTS = """import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as s from './solution.mjs';
test('adds', () => { assert.equal(s.add(1, 2), 3) });
test('adds negatives', () => { assert.equal(s.add(-1, -2), -3) });
"""


def test_runs_a_program_and_captures_what_it_prints():
    r = node_runner.run_js("const xs = [1, 2, 3].map(x => x * 2);\nconsole.log(xs.join(','), 1 == '1', 1 === '1');")
    assert (r.stdout, r.returncode, r.timed_out) == ("2,4,6 true false\n", 0, False)


def test_reports_an_error_with_its_type_and_reads_stdin():
    r = node_runner.run_js("throw new TypeError('boom')")
    assert r.returncode != 0 and "TypeError: boom" in r.stderr
    assert "tutor-js-" not in r.stderr  # the temp folder is left out
    echoed = node_runner.run_js("process.stdin.on('data', d => console.log('got', String(d).trim()))", stdin="hi")
    assert echoed.stdout == "got hi\n"


def test_an_endless_loop_times_out():
    r = node_runner.run_js("while (true) {}", timeout=1)
    assert r.timed_out


def test_the_network_and_writes_are_refused(tmp_path):
    target = tmp_path / "escaped.txt"
    with socket.create_server(("127.0.0.1", 0)) as server:  # something real to connect to
        port = server.getsockname()[1]
        code = f"""import fs from 'node:fs';
try {{ fs.writeFileSync({str(target)!r}, 'x'); console.log('wrote') }} catch (e) {{ console.log('write', e.code) }}
try {{ await fetch('http://127.0.0.1:{port}/'); console.log('fetched') }} catch (e) {{ console.log('net refused') }}
"""
        r = node_runner.run_js(code, timeout=5)
    assert "write ERR_ACCESS_DENIED" in r.stdout and "net refused" in r.stdout
    assert not target.exists()


def test_tests_report_each_case():
    passing = node_runner.run_js_tests("export function add(a, b) { return a + b }", TESTS)
    assert (passing.passed, passing.total, passing.error) == (2, 2, "")
    wrong = node_runner.run_js_tests("export function add(a, b) { console.log('debug'); return a - b }", TESTS)
    assert (wrong.passed, wrong.total) == (0, 2)
    assert "debug" in wrong.output and "strictly equal" in wrong.cases[0].message


def test_code_that_cannot_load_is_an_import_error_not_a_failed_test():
    broken = node_runner.run_js_tests("export function add(a, b) { return a + }", TESTS)
    assert broken.total == 0 and broken.error.startswith("Your code couldn't be imported")
    assert "SyntaxError" in broken.error


def test_tests_time_out():
    r = node_runner.run_js_tests("export function add(a, b) { while (true) {} }", TESTS, timeout=2)
    assert r.timed_out


def test_javascript_blocks_are_extracted_by_either_label():
    assert extract_code("x\n```javascript\nconsole.log(1)\n```", "javascript") == "console.log(1)\n"
    assert extract_code("```js\nconsole.log(2)\n```", "javascript") == "console.log(2)\n"
