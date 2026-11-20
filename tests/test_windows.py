"""Windows support, checked on any OS by faking what Windows lacks."""

import sys

import swe_tutor
from swe_tutor.runner import code_runner


def test_no_resource_module_means_no_preexec_limits(monkeypatch):
    # Windows has no `resource` module and subprocess rejects preexec_fn there: the timeout applies alone.
    monkeypatch.setattr(code_runner, "resource", None)
    assert code_runner._limits(5) is None


def test_runs_python_without_resource_limits(monkeypatch):
    monkeypatch.setattr(code_runner, "resource", None)
    r = code_runner.run_python("print('ok')")
    assert r.stdout.strip() == "ok" and r.returncode == 0


def test_code_env_keeps_systemroot(monkeypatch):
    # Python on Windows can't start without SYSTEMROOT in its environment.
    monkeypatch.setenv("SYSTEMROOT", r"C:\Windows")
    assert code_runner._env()["SYSTEMROOT"] == r"C:\Windows"


def test_windows_relaunches_in_utf8_mode():
    argv = swe_tutor._utf8_relaunch(["--no-browser"], platform="nt", utf8_mode=0)
    assert argv == [sys.executable, "-X", "utf8", "-m", "swe_tutor", "--no-browser"]


def test_no_relaunch_when_already_utf8_or_not_windows():
    assert swe_tutor._utf8_relaunch([], platform="nt", utf8_mode=1) is None
    assert swe_tutor._utf8_relaunch([], platform="posix", utf8_mode=0) is None
