"""Audit Claude's marking of your written answers in a Claude Code session (the `grading-audit` skill).

    uv run python scripts/grading_audit.py --export --last 40   # answers to re-judge, no model calls
    uv run python scripts/grading_audit.py --summarise data/backups/grading-audit-<time>.json
    uv run python scripts/grading_audit.py --second-marks data/second-marks.json   # calls Claude

--export writes the most recent answers Claude marked point by point (short answers, scenarios,
designs, code reviews), plus every one you disputed, to data/backups/grading-audit-<time>.json.
The Claude Code session fills in its own judgement of each; --summarise compares it with the
stored marking and simulates candidate scoring rules (llm/grading_audit.py), writing a summary
(.md) beside the report.

--second-marks marks past near misses (60-79%) again, on your Claude subscription and never API
credits, and adds the marks to that file. Answers already in it are skipped, so run it again to carry
on after a usage limit. --since YYYY-MM-DD leaves out older answers. It works on a temporary copy.

It reads the app's own database, or while that's the shared one (TUTOR_DATABASE_URL in .env) its
latest backup in data/backups, to spare Supabase's monthly egress: --live reads the shared one, and
--database PATH_OR_URL any other. It never migrates and never writes it. The database address is
never printed.
"""

import argparse
import json
import shutil
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path

from sqlalchemy.engine import make_url

from swe_tutor.db.base import database_url, init_engine, session_scope
from swe_tutor.db.models import Attempt
from swe_tutor.db.settings_store import set_setting
from swe_tutor.db.snapshot import backups_dir, reading_source
from swe_tutor.llm import claude_code, grading_audit
from swe_tutor.llm.client import LLMError


def second_marks(source: Path, out: Path, since: datetime | None) -> int:
    """Mark the near misses in `source` that aren't in `out` yet, saving each as it comes."""
    done = {m["id"]: m for m in json.loads(out.read_text(encoding="utf-8"))["attempts"]} if out.exists() else {}

    def mark(attempt_id: int) -> dict:
        with session_scope() as db:
            return grading_audit.mark_again(db.get(Attempt, attempt_id))

    with tempfile.TemporaryDirectory(prefix="tutor-second-marks-") as tmp:
        copy = Path(tmp) / "tutor.db"  # each call is logged in the database it reads
        shutil.copyfile(source, copy)
        init_engine(copy)
        with session_scope() as db:
            set_setting(db, "claude_backend", "subscription")
            set_setting(db, "subscription_fallback", False)
            todo = [a.id for a in grading_audit.near_misses(db, since) if a.id not in done]
        problem = None
        with ThreadPoolExecutor(claude_code.CONCURRENCY) as pool:
            for job in as_completed([pool.submit(mark, i) for i in todo]):
                try:
                    got = job.result()
                except LLMError as e:
                    problem = e
                    pool.shutdown(cancel_futures=True)
                    break
                done[got["id"]] = got
                out.write_text(json.dumps({"attempts": [done[i] for i in sorted(done)]}, indent=1), encoding="utf-8", newline="\n")
    left = sum(i not in done for i in todo)
    print(f"Marked {len(todo) - left} of {len(todo)} near misses again, in {out}."
          + (f" Stopped: {problem} Run it again for the other {left}." if problem else ""))
    return 1 if problem else 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--database", help="a SQLite file or database URL (default: the app's own)")
    parser.add_argument("--live", action="store_true", help="read the shared database, not its latest backup")
    parser.add_argument("--last", type=int, default=40, help="how many recent answers to export (default 40)")
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--export", action="store_true", help="write the answers to re-judge")
    action.add_argument("--summarise", type=Path, metavar="REPORT", help="summarise a filled-in report")
    action.add_argument("--second-marks", type=Path, metavar="FILE", help="mark past near misses again (calls Claude)")
    parser.add_argument("--since", type=datetime.fromisoformat, help="with --second-marks: answers from this day on")
    args = parser.parse_args()

    source, said = (args.database, "that database") if args.database else reading_source(args.live)
    if args.second_marks:
        url = make_url(database_url(source))
        if url.get_backend_name() != "sqlite":
            parser.error("--second-marks reads a backup, not the shared database")
        print(f"Reading {said}.")
        return second_marks(Path(url.database), args.second_marks, args.since)
    init_engine(source, migrate=False)
    print(f"Reading {said}.")
    folder = backups_dir()
    with session_scope() as db:
        if args.export:
            rows = grading_audit.export_rows(db, args.last)
        else:
            history = grading_audit.history_points(db)
        db.rollback()  # read only, whatever happened
    if args.export:
        if not rows:
            print("No answers marked point by point yet.")
            return 0
        folder.mkdir(parents=True, exist_ok=True)
        out = folder / f"grading-audit-{datetime.now():%Y%m%d-%H%M%S}.json"
        out.write_text(json.dumps(rows, indent=1), encoding="utf-8", newline="\n")
        print(f"Wrote {len(rows)} answers to re-judge to {out}")
        return 0
    report = json.loads(args.summarise.read_text(encoding="utf-8"))
    md = args.summarise.with_suffix(".md")
    md.write_text(grading_audit.summarise(report, history), encoding="utf-8", newline="\n")
    print(f"{sum(bool(r.get('judged')) for r in report)} of {len(report)} judged. Read {md}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
