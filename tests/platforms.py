"""Marks for tests that need something only some operating systems have (docs/plans/windows-support.md)."""

import os

import pytest

# Codebase test runs call `bash -c`. Windows gets Git Bash in phase 3 of the Windows plan; until then, skip.
needs_bash = pytest.mark.skipif(os.name != "posix", reason="runs bash: not on Windows yet")
