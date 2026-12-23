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
COUNT_WORDS = """def count_words(text):
    counts = {{}}
    for w in {}.split():
        counts[w] = counts.get(w, 0) + 1
    return counts
"""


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

    from sqlalchemy import select

    from swe_tutor.config import get_settings
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Item, LeetCodeProblem, StudySession
    from swe_tutor.engine import leetcode

    now = datetime.now(UTC)
    learned = [{"topic_id": t, "level": 1} for t in ("py-values-types", "net-tcp-udp", "math-vectors")]
    summary = {"questions": 12, "correct": 10, "minutes": 25, "topics": [x["topic_id"] for x in learned],
               "learned": learned, "confirmed": []}
    change = Item(topic_id="py-running-code", level=2, kind="modify", model="dev-seed",
                  prompt="Change `count_words` so it ignores upper and lower case.",
                  data={"starter_code": COUNT_WORDS.format("text"), "reference_answer": COUNT_WORDS.format("text.lower()"),
                        "tests": "from solution import *\n\ndef test_case():\n    assert count_words('A a') == {'a': 2}\n",
                        "explanation": "Lower-case the text before splitting it."})

    def asking(item: Item) -> StudySession:
        step = {"type": "recall", "topic_id": item.topic_id, "level": item.level, "item_id": item.id}
        return StudySession(kind="focus", started_at=now, state={"queue": [step], "current": None, "history": [], "requeued": [],
                                                                 "practice_counts": {}})

    with session_scope() as db:
        db.add(change)
        db.flush()
        leetcode.load_problems(db, get_settings().curriculum_dir)
        for problem in db.scalars(select(LeetCodeProblem).order_by(LeetCodeProblem.order_index).limit(3)):
            problem.status, problem.review, problem.due = "solved", {"score": 0.85}, now - timedelta(days=1)
        choices = db.scalars(select(Item).where(Item.kind == "mcq")).first()
        made = {
            "finished": StudySession(kind="daily", started_at=now - timedelta(minutes=25), ended_at=now, state={}, summary=summary),
            "choices": asking(choices),
            "untouched": asking(choices),  # by the test that answers the one above
            "change": asking(change),
            "editor": asking(change),  # only looked at
            "answered": asking(change),  # with code, not "I don't know"
            "order": asking(db.scalars(select(Item).where(Item.kind == "parsons")).first()),
        }
        db.add_all(made.values())
        db.flush()
        return {name: session.id for name, session in made.items()}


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
