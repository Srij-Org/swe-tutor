"""Run SQL answers on a throwaway in-memory SQLite database (the SQL lab, question kind `sql`).

A question's `starter_code` is its setup (CREATE TABLE and INSERT); your answer is one query. Each
run is a fresh `python -I` child (runner/proc.py: timeout, CPU and memory limits) that builds the
database in memory and then runs your query read-only: `PRAGMA query_only`, an authorizer that
lets a query read and nothing else (no ATTACH, PRAGMA, VACUUM INTO or extension loading, no
random()), a cap on how much work SQLite may do and on how many rows come back. On macOS
`sandbox-exec` also denies the network and every file write. Nothing is ever written to disk.

Marking compares values, not column names: the reference query's result is worked out when the
question is written (`llm/generate.validate_item`), and order counts only when the reference sorts
at the top level (`sorts`).
"""

import json
import re
import shutil
import subprocess
import sys
import tempfile
from collections import Counter
from dataclasses import dataclass, field
from typing import Any

from swe_tutor.capabilities import need
from swe_tutor.runner import proc
from swe_tutor.runner.code_runner import _env

TIMEOUT = 5.0
MEMORY_LIMIT_BYTES = 256 * 1024 * 1024
MAX_ROWS = 500  # rows a query may return
WORK_LIMIT = 20_000  # SQLite progress callbacks (1,000 instructions each) before a query is stopped
SANDBOX = shutil.which("sandbox-exec")
PROFILE = (
    "(version 1)(allow default)(deny network*)"
    '(deny file-write* (require-not (require-any (literal "/dev/null") (literal "/dev/dtracehelper"))))'
)

# Runs in the child: the job (setup and query) arrives as JSON on stdin, the result leaves as JSON.
HARNESS = r"""
import json, sqlite3, sys

job = json.loads(sys.stdin.read())
MAX_ROWS, WORK_LIMIT = job["max_rows"], job["work_limit"]
VARYING = {"random", "randomblob", "load_extension"}


def say(**out):
    sys.stdout.write(json.dumps(out))
    sys.exit(0)


def cell(v):
    return v.hex() if isinstance(v, (bytes, bytearray)) else v


db = sqlite3.connect(":memory:")


def setup_rules(action, arg1, arg2, dbname, source):
    if action in (sqlite3.SQLITE_ATTACH, sqlite3.SQLITE_DETACH, sqlite3.SQLITE_PRAGMA):
        return sqlite3.SQLITE_DENY
    if action == sqlite3.SQLITE_FUNCTION and (arg2 or "").lower() in VARYING:
        return sqlite3.SQLITE_DENY
    return sqlite3.SQLITE_OK


db.set_authorizer(setup_rules)
try:
    db.executescript(job["setup"])
except sqlite3.Error as e:
    say(setup_error=str(e))
db.set_authorizer(None)
db.execute("PRAGMA query_only = ON")
READS = {sqlite3.SQLITE_SELECT, sqlite3.SQLITE_READ, sqlite3.SQLITE_RECURSIVE, sqlite3.SQLITE_FUNCTION}


def query_rules(action, arg1, arg2, dbname, source):
    if action not in READS:
        return sqlite3.SQLITE_DENY
    if action == sqlite3.SQLITE_FUNCTION and (arg2 or "").lower() in VARYING:
        return sqlite3.SQLITE_DENY
    return sqlite3.SQLITE_OK


db.set_authorizer(query_rules)
work = [0]


def progress():
    work[0] += 1
    return 1 if work[0] > WORK_LIMIT else 0


db.set_progress_handler(progress, 1000)
try:
    cur = db.execute(job["query"])
    rows = cur.fetchmany(MAX_ROWS + 1)
except sqlite3.OperationalError as e:
    say(error="Stopped: too much work (a query that never ends, or a huge join?)" if work[0] > WORK_LIMIT else str(e))
except (sqlite3.Error, ValueError) as e:
    say(error=str(e))
say(columns=[d[0] for d in cur.description or []], rows=[[cell(v) for v in r] for r in rows[:MAX_ROWS]],
    truncated=len(rows) > MAX_ROWS)
"""


@dataclass
class SqlRun:
    columns: list[str] = field(default_factory=list)
    rows: list[list[Any]] = field(default_factory=list)
    error: str = ""  # your query failed (or was refused)
    setup_error: str = ""  # the question's own tables failed to build
    truncated: bool = False
    timed_out: bool = False

    def as_dict(self) -> dict[str, Any]:
        return {
            "columns": self.columns,
            "rows": self.rows,
            "error": self.error or self.setup_error,
            "truncated": self.truncated,
        }


def available() -> bool:
    return True  # needs only Python's own sqlite3 (but `need("runners")`: never on the phone)


def run_query(setup: str, query: str, timeout: float = TIMEOUT) -> SqlRun:
    """Your query on a fresh copy of the question's tables."""
    need("runners", "Running SQL")
    if not query.strip():
        return SqlRun(error="No query to run.")
    job = json.dumps({"setup": setup, "query": query, "max_rows": MAX_ROWS, "work_limit": WORK_LIMIT})
    cmd = [sys.executable, "-I", "-c", HARNESS]
    if SANDBOX:
        cmd = [SANDBOX, "-p", PROFILE, *cmd]
    with tempfile.TemporaryDirectory(prefix="tutor-sql-") as tmp:
        try:
            ran = proc.run(
                cmd,
                cwd=tmp,
                input=job,
                timeout=timeout,
                env=_env(),
                cpu_seconds=int(timeout) + 1,
                memory_bytes=MEMORY_LIMIT_BYTES,
            )
        except subprocess.TimeoutExpired:
            return SqlRun(error=f"Stopped after {timeout:.0f}s.", timed_out=True)
    try:
        out = json.loads(ran.stdout)
    except json.JSONDecodeError:
        return SqlRun(error=(ran.stderr.strip().splitlines() or ["The query couldn't be run."])[-1])
    return SqlRun(
        columns=out.get("columns", []),
        rows=out.get("rows", []),
        error=out.get("error", ""),
        setup_error=out.get("setup_error", ""),
        truncated=out.get("truncated", False),
    )


# ---------------------------------------------------------------- what a query's text says

_STRINGS = re.compile(r"'(?:[^']|'')*'|\"(?:[^\"]|\"\")*\"")
_COMMENTS = re.compile(r"--[^\n]*|/\*.*?\*/", re.S)
_PARENS = re.compile(r"\([^()]*\)")


def _top_level(query: str) -> str:
    """The query with strings, comments and everything inside parentheses taken out, lowercased."""
    text = _STRINGS.sub("''", _COMMENTS.sub(" ", query))
    while _PARENS.search(text):
        text = _PARENS.sub(" ", text)
    return text.lower()


def sorts(query: str) -> bool:
    """Whether the result's order is part of the answer: an ORDER BY on the outer query (not inside a
    window function or a subquery)."""
    return re.search(r"\border\s+by\b", _top_level(query)) is not None


def reference_problem(query: str) -> str | None:
    """Why a reference query can't define one right answer, or None."""
    bare = _COMMENTS.sub(" ", query).lower()
    if re.search(r"\blimit\b", _top_level(query)) and not sorts(query):
        return "LIMIT without ORDER BY: which rows come back isn't defined"
    if re.search(r"\brandom(blob)?\s*\(", bare):
        return "random(): a different answer each run"
    if re.search(r"'now'|current_(date|time|timestamp)\b", bare):
        return "the current time: a different answer each day"
    return None


# ---------------------------------------------------------------- marking


@dataclass
class Comparison:
    same: bool
    note: str = ""


def _value(v: Any) -> Any:
    if isinstance(v, bool):
        return int(v)
    if isinstance(v, (int, float)):
        return round(float(v), 6)
    return v


def _row(r: list[Any]) -> tuple:
    return tuple(_value(v) for v in r)


def compare(expected: dict[str, Any], got: SqlRun, ordered: bool) -> Comparison:
    """Your result against the expected one, by value (1 and 1.0 match; column names don't count)."""
    want = [_row(r) for r in expected.get("rows", [])]
    have = [_row(r) for r in got.rows]
    width = len(expected.get("columns") or (want[0] if want else ()))
    if got.columns and width and len(got.columns) != width:
        return Comparison(False, f"Your result has {len(got.columns)} columns; the question wants {width}.")
    if ordered and want == have:
        return Comparison(True)
    if Counter(want) == Counter(have):
        if not ordered:
            return Comparison(True)
        return Comparison(False, "The right rows, in the wrong order.")
    missing = sum((Counter(want) - Counter(have)).values())
    extra = sum((Counter(have) - Counter(want)).values())
    parts = []
    if missing:
        parts.append(f"{missing} expected row{'s' if missing != 1 else ''} missing")
    if extra:
        parts.append(f"{extra} row{'s' if extra != 1 else ''} that shouldn't be there")
    return Comparison(False, ", and ".join(parts).capitalize() + ".")
