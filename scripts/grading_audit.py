"""Audit Claude's marking of your written answers in a Claude Code session (the `grading-audit` skill).

    uv run python scripts/grading_audit.py --export --last 40   # answers to re-judge, no model calls
    uv run python scripts/grading_audit.py --summarise data/backups/grading-audit-<time>.json

--export writes the most recent answers Claude marked point by point (short answers, scenarios,
designs, code reviews), plus every one you disputed, to data/backups/grading-audit-<time>.json.
The Claude Code session fills in its own judgement of each; --summarise compares it with the
stored marking and simulates candidate scoring rules (llm/grading_audit.py), writing a summary
(.md) beside the report.

It reads the app's own database, or while that's the shared one (TUTOR_DATABASE_URL in .env) its
latest backup in data/backups, to spare Supabase's monthly egress: --live reads the shared one, and
--database PATH_OR_URL any other. It never migrates and never writes it. The database address is
never printed.
"""

import argparse
import json
import sys
from datetime import datetime
from pathlib import Path

from swe_tutor.db.base import init_engine, session_scope
from swe_tutor.db.snapshot import backups_dir, reading_source
from swe_tutor.llm import grading_audit


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--database", help="a SQLite file or database URL (default: the app's own)")
    parser.add_argument("--live", action="store_true", help="read the shared database, not its latest backup")
    parser.add_argument("--last", type=int, default=40, help="how many recent answers to export (default 40)")
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--export", action="store_true", help="write the answers to re-judge")
    action.add_argument("--summarise", type=Path, metavar="REPORT", help="summarise a filled-in report")
    args = parser.parse_args()

    source, said = (args.database, "that database") if args.database else reading_source(args.live)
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
