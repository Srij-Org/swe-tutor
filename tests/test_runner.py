from swe_tutor.runner.code_runner import extract_code, run_python, run_tests

TESTS = """\
from solution import *

def test_basic():
    assert add(2, 3) == 5

def test_negative():
    assert add(-1, 1) == 0
"""


def test_run_python_captures_output():
    r = run_python("print(sum(range(5)))")
    assert r.stdout.strip() == "10" and r.returncode == 0 and not r.timed_out


def test_run_python_reports_errors():
    r = run_python("1/0")
    assert r.returncode != 0 and "ZeroDivisionError" in r.stderr


def test_run_python_times_out_on_infinite_loop():
    r = run_python("while True: pass", timeout=1.5)
    assert r.timed_out


def test_run_tests_all_pass():
    result = run_tests("def add(a, b):\n    return a + b\n", TESTS)
    assert (result.passed, result.total) == (2, 2)
    assert result.score == 1.0


def test_run_tests_partial_failure_has_messages():
    result = run_tests("def add(a, b):\n    return a + b if a > 0 else 99\n", TESTS)
    assert (result.passed, result.total) == (1, 2)
    failed = [c for c in result.cases if not c.passed]
    assert failed and "assert" in failed[0].message


def test_run_tests_syntax_error():
    result = run_tests("def add(a, b)\n    return a + b\n", TESTS)
    assert result.total == 0 and result.error


def test_extract_code():
    md = "What does this print?\n\n```python\nx = 1\nprint(x)\n```\n"
    assert extract_code(md) == "x = 1\nprint(x)\n"


def test_torch_answers_run_single_threaded_and_get_longer():
    from swe_tutor.runner import code_runner

    env = code_runner._env()
    assert env["OMP_NUM_THREADS"] == env["MKL_NUM_THREADS"] == env["OPENBLAS_NUM_THREADS"] == "1"
    assert code_runner.uses_torch("import torch\n") and code_runner.uses_torch("from torch import nn\n")
    assert not code_runner.uses_torch("import tortoise\n")
    assert code_runner.torch_timeout(5, "import torch\n") == code_runner.TORCH_TIMEOUT
    assert code_runner.torch_timeout(5, "print(1)\n") == 5
