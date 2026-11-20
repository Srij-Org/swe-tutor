"""Retire bank questions stored more than once, keeping the oldest copy (db/duplicates.py).

    uv run python scripts/retire_duplicates.py              # dry run: lists what it would retire
    uv run python scripts/retire_duplicates.py --apply      # copies the database, then retires them
    uv run python scripts/retire_duplicates.py --undo data/backups/retired-duplicates-<time>.txt

It works on the app's own database (TUTOR_DATABASE_URL from .env, else data/tutor.db), or on
--database PATH_OR_URL, and never migrates it. --apply first copies the whole database to
data/backups/pre-dedupe-<time>.db, then writes the retired ids to
data/backups/retired-duplicates-<time>.txt for --undo. Only a flag changes: nothing is deleted,
and the app (Mac or phone) can stay open. The database address is never printed.
"""

import argparse
import sys
from datetime import datetime
from pathlib import Path

from swe_tutor.config import get_settings
from swe_tutor.db import duplicates
from swe_tutor.db.base import get_engine, init_engine, session_scope
from swe_tutor.db.snapshot import backups_dir, export_sqlite


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--database", help="a SQLite file or database URL (default: the app's own)")
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--apply", action="store_true", help="copy the database, then retire the copies")
    action.add_argument("--undo", type=Path, metavar="IDS_FILE", help="put back the questions a run retired")
    args = parser.parse_args()

    target = args.database or get_settings().db_url
    init_engine(target, migrate=False)
    shared = "://" in str(target) and not str(target).startswith("sqlite")
    where = "your shared database" if shared and not args.database else str(target) if not shared else "that database"

    if args.undo:
        ids = [int(x) for x in args.undo.read_text(encoding="utf-8").split() if x.strip().isdigit()]
        with session_scope() as db:
            n = duplicates.restore(db, ids)
        print(f"Put back {n} of {len(ids)} questions in {where}.")
        return 0

    with session_scope() as db:
        groups = duplicates.find(db)
    total = sum(len(g.retire) for g in groups)
    for g in groups:
        kept = f"; {len(g.referenced)} more kept (something refers to them)" if g.referenced else ""
        print(
            f"{g.topic_id} L{g.level} {g.kind}: keep #{g.keep}, retire {len(g.retire)}{kept}\n"
            f"    {' '.join(g.prompt.split())[:90]}"
        )
    print(f"{total} copies of {len(groups)} questions to retire in {where}.")
    if not args.apply or not total:
        if total:
            print("Dry run: nothing changed. Run again with --apply to retire them.")
        return 0

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    folder = backups_dir()
    copy = export_sqlite(get_engine(), folder / f"pre-dedupe-{stamp}.db")
    print(f"Copied the database to {copy}")
    with session_scope() as db:
        ids = duplicates.retire(db, duplicates.find(db))  # (found again: the copy took a moment)
    ids_file = folder / f"retired-duplicates-{stamp}.txt"
    ids_file.write_text("\n".join(map(str, ids)) + "\n", encoding="utf-8", newline="\n")
    print(
        f"Retired {len(ids)} copies. To put them back:\n"
        f"    uv run python scripts/retire_duplicates.py --undo {ids_file}"
        + (f" --database {args.database}" if args.database else "")
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
