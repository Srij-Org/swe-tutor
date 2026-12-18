"""How many bytes a day of the app reads from the shared database (Supabase egress), by source.

    uv run python scripts/egress_profile.py                    # on the newest data/backups snapshot
    uv run python scripts/egress_profile.py --database PATH    # on another SQLite copy

Supabase's free plan allows 5 GB of egress a month, and the Mac and the phone both read the
shared Postgres. This replays a day of both (db/egress.py) on a copy of a snapshot (never on
Supabase: the copy is a SQLite file in a temp folder, and no model is called) and prints the
biggest readers with a monthly estimate. Use it before and after changing anything that runs on
a timer, on start-up, on every page or on every answer.
"""

import argparse
import os
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def newest_snapshot() -> Path:
    snaps = sorted((ROOT / "data" / "backups").glob("tutor-2*.db"))
    if not snaps:
        sys.exit("no snapshot in data/backups (the Mac writes one while the data is on Supabase)")
    return snaps[-1]


def offline_env(tmp: Path, db: Path) -> None:
    """Point everything at the temp folder, away from Supabase, the real vault and Claude."""
    data = tmp / "data"
    data.mkdir()
    shutil.copy(db, data / "tutor.db")
    os.environ.update({
        "TUTOR_DATA_DIR": str(data), "TUTOR_VAULT_DIR": str(tmp / "vault"),
        "TUTOR_VAULT_GIT_DIR": str(tmp / "vault.git"), "TUTOR_DATABASE_URL": "",
        "SUPABASE_SESSION_URL": "", "ANTHROPIC_API_KEY": "", "TUTOR_MODE": "local",
        "TUTOR_BACKGROUND_WORKERS": "false", "TUTOR_VAULT_SYNC_ON_START": "false",
        "TUTOR_COUNT_BYTES": "1", "TUTOR_FRONTEND_DIST": str(tmp / "no-dist"),
    })


def main() -> int:
    from swe_tutor.db import egress

    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--database", type=Path, help="a SQLite snapshot (default: the newest in data/backups)")
    parser.add_argument("--open-hours", type=float, default=egress.OPEN_HOURS)
    parser.add_argument("--view-hours", type=float, default=egress.VIEW_HOURS)
    parser.add_argument("--answers", type=int, default=30, help="answers in the day's study session")
    args = parser.parse_args()
    db_file = args.database or newest_snapshot()
    tmp = Path(tempfile.mkdtemp(prefix="egress-"))
    try:
        offline_env(tmp, db_file)
        from fastapi.testclient import TestClient
        from sqlalchemy import create_engine

        from swe_tutor.api.app import create_app
        from swe_tutor.db import metrics
        from swe_tutor.db.base import get_engine
        from swe_tutor.db.copy import copy_all
        from swe_tutor.db.migrate import migrate

        def snapshot() -> None:
            target = tmp / "snap.db"
            target.unlink(missing_ok=True)
            migrate(target)
            eng = create_engine(f"sqlite:///{target}")
            copy_all(get_engine(), eng)
            eng.dispose()

        with TestClient(create_app()) as client:
            startup = sum(metrics.tally().values())
            rows = egress.replay_day(client, args.open_hours, args.view_hours, args.answers, snapshot)
        print(egress.report(rows, startup, f"\nSnapshot {db_file.name} ({db_file.stat().st_size / 1e6:.1f} MB); "
                                             f"Mac open {args.open_hours:g} h, in view {args.view_hours:g} h\n"))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
