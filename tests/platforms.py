"""Marks for tests that need something only some operating systems have (docs/plans/windows-support.md)."""

import pytest

from swe_tutor.runner import bash

# Codebase test runs and shell questions call bash: Git Bash on Windows (runner/bash.py).
needs_bash = pytest.mark.skipif(bash.bash() is None, reason="runs bash, and there's none here")
