"""Move your data from the SQLite file into the shared Postgres (Supabase), once.

    uv run python scripts/copy_to_postgres.py --switch

Quit the app first. The target is SUPABASE_SESSION_URL from .env (Supabase's "Session pooler"
connection string: paste it there yourself, so the database password never appears anywhere
else). The SQLite file is backed up to data/backups/pre-postgres-<time>.db and left in place.
Both databases are migrated to the latest schema, every row is copied, and the row counts are
checked. --switch then adds TUTOR_DATABASE_URL to .env (same value), so the app uses Supabase
from its next start; going back is removing that line.
"""

import argparse
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

import httpx
from sqlalchemy import create_engine

from swe_tutor.config import get_settings
from swe_tutor.db.base import database_url
from swe_tutor.db.copy import copy_all
from swe_tutor.db.migrate import migrate


def main() -> int:
    settings = get_settings()
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    from dotenv import dotenv_values

    from swe_tutor.config import PROJECT_ROOT

    env_file = PROJECT_ROOT / ".env"
    parser.add_argument("--source", type=Path, default=settings.db_path)
    parser.add_argument("--target-env", default="SUPABASE_SESSION_URL",
                        help="the .env variable holding the Postgres URL")
    parser.add_argument("--switch", action="store_true", help="afterwards, point the app at it (TUTOR_DATABASE_URL)")
    args = parser.parse_args()
    target_url = dotenv_values(env_file).get(args.target_env) or ""
    if not target_url.startswith(("postgres://", "postgresql")):
        print(f"No Postgres URL: paste Supabase's Session pooler connection string into .env as {args.target_env}=...")
        return 2
    try:
        httpx.get(f"http://{settings.host}:{settings.port}/api/status", timeout=1)
        print("Personal Tutor is running. Quit it first, so nothing changes while the data is copied.")
        return 2
    except httpx.HTTPError:
        pass
    if not args.source.exists():
        print(f"No database at {args.source}.")
        return 2

    backup = settings.data_dir / "backups" / f"pre-postgres-{datetime.now():%Y%m%d-%H%M%S}.db"
    backup.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(args.source) as src, sqlite3.connect(backup) as dst:
        src.backup(dst)
    print(f"Backed up {args.source} to {backup}")

    migrate(args.source)
    target = create_engine(database_url(target_url))
    migrate(target)
    report = copy_all(create_engine(database_url(args.source)), target)
    print(f"Copied {sum(report.rows.values())} rows:")
    for table, n in report.rows.items():
        print(f"  {table:20} {n}")
    if report.cleaned:
        print(f"{len(report.cleaned)} values Postgres can't store were cleaned (NUL characters, NaN):")
        for where in report.cleaned[:20]:
            print(f"  {where}")
    if args.switch:
        text = env_file.read_text(encoding="utf-8")
        if "TUTOR_DATABASE_URL=" not in text:
            env_file.write_text(text.rstrip("\n") + f"\n# The shared database (Supabase). Remove this line to go back to data/tutor.db.\n"
                                f"TUTOR_DATABASE_URL={target_url}\n", encoding="utf-8", newline="\n")
        print("Done. The app uses Supabase from its next start.")
    else:
        print("Done. Run again with --switch (or set TUTOR_DATABASE_URL in .env) to use it.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
