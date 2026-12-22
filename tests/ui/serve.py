"""The app the browser tests drive (`make test-ui`, frontend/e2e/): this checkout's frontend, freshly built, over a
made-up learner, all in a temp folder that goes when it stops.

Nothing of yours is read or written: not the database, the data folder, the vault, `.env` or `frontend/dist`. Claude is
switched off. What was made for the tests (session ids, by name) is at /seed.json.
"""

import importlib.util
import json
import os
import signal
import socket
import subprocess
import sys
import tempfile
from datetime import UTC, datetime, timedelta
from pathlib import Path

import uvicorn

ROOT = Path(__file__).resolve().parents[2]


def isolate(home: Path) -> None:
    """Move every place the app reads or writes under `home`. Before anything else of the app is imported."""
    os.environ.update({
        "ANTHROPIC_API_KEY": "", "SUPABASE_SESSION_URL": "", "TUTOR_DATABASE_URL": "", "TUTOR_MODE": "local",
        "TUTOR_DATA_DIR": str(home / "data"), "TUTOR_VAULT_DIR": str(home / "vault"),
        "TUTOR_VAULT_GIT_DIR": str(home / "vault.git"), "TUTOR_VAULT_SYNC_ON_START": "false",
        "TUTOR_FRONTEND_DIST": str(home / "dist"),
    })
    from swe_tutor import config

    config.ENV_FILE = home / ".env"  # where a pasted API key goes
    config.Settings.model_config["env_file"] = None


def seed() -> dict[str, int]:
    """A few weeks of a made-up learner (scripts/dev_seed.py), and the sessions the tests open, by name."""
    spec = importlib.util.spec_from_file_location("dev_seed", ROOT / "scripts/dev_seed.py")
    dev_seed = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(dev_seed)
    dev_seed.seed(progress=True)

    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import StudySession

    now = datetime.now(UTC)
    learned = [{"topic_id": t, "level": 1} for t in ("py-values-types", "net-tcp-udp", "math-vectors")]
    summary = {"questions": 12, "correct": 10, "minutes": 25, "topics": [x["topic_id"] for x in learned],
               "learned": learned, "confirmed": []}
    with session_scope() as db:
        finished = StudySession(kind="daily", started_at=now - timedelta(minutes=25), ended_at=now, state={}, summary=summary)
        db.add(finished)
        db.flush()
        return {"finished": finished.id}


class Server(uvicorn.Server):
    """Says which port it's on once it answers (frontend/playwright.config.ts waits for that line)."""

    async def startup(self, sockets: list[socket.socket] | None = None) -> None:
        await super().startup(sockets=sockets)
        print(f"ready on port {sockets[0].getsockname()[1]}", flush=True)


def main() -> None:
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))  # stopping still clears the temp folder
    with tempfile.TemporaryDirectory(prefix="tutor-ui-") as tmp:
        home = Path(tmp)
        isolate(home)
        build = subprocess.Popen(["pnpm", "-C", "frontend", "exec", "vite", "build", "--outDir", str(home / "dist"),
                                  "--logLevel", "error"], cwd=ROOT)
        made = seed()  # while it builds
        if build.wait():
            sys.exit("the frontend didn't build")
        (home / "dist/seed.json").write_text(json.dumps(made), encoding="utf-8")
        from swe_tutor.api.app import create_app

        free = socket.create_server(("127.0.0.1", 0))
        Server(uvicorn.Config(create_app(), log_level="warning")).run(sockets=[free])


if __name__ == "__main__":
    main()
