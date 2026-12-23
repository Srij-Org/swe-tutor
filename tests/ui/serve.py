"""The app the browser tests drive (`make test-ui`, frontend/e2e/): this checkout's frontend, freshly built, over a
made-up learner, all in a temp folder that goes when it stops. The phone's app runs beside it, over the same learner.

Nothing of yours is read or written: not the database, the data folder, the vault, `.env` or `frontend/dist`. Claude is
switched off. What was made for the tests (session ids, by name, and the phone's port) is at /seed.json.
"""

import importlib.util
import json
import logging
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
PHONE_PASSWORD = "made up for the tests"  # frontend/e2e/phone.spec.ts signs in with it
COUNT_WORDS = """def count_words(text):
    counts = {{}}
    for w in {}.split():
        counts[w] = counts.get(w, 0) + 1
    return counts
"""


def isolate(home: Path, **other: str) -> None:
    """Move every place the app reads or writes under `home`. Before anything else of the app is imported."""
    os.environ.update({
        "ANTHROPIC_API_KEY": "", "SUPABASE_SESSION_URL": "", "TUTOR_DATABASE_URL": "", "TUTOR_MODE": "local",
        "TUTOR_DATA_DIR": str(home / "data"), "TUTOR_VAULT_DIR": str(home / "vault"),
        "TUTOR_VAULT_GIT_DIR": str(home / "vault.git"), "TUTOR_VAULT_SYNC_ON_START": "false",
        "TUTOR_FRONTEND_DIST": str(home / "dist"), **other,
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
    from swe_tutor.engine import leetcode, session
    from swe_tutor.engine.graph import load_graph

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
        for unit in session.pocket_units(db, load_graph(db))[0]:  # what's due that a phone can ask
            db.add(Item(topic_id=unit.topic_id, level=unit.level, kind="mcq", model="dev-seed", prompt="Which of these is true?",
                        data={"format": "phone", "choices": ["This one", "Not this one", "Nor this one"], "answer_index": 0,
                              "explanation": "The first one is.", "reference_answer": "This one"}))
        db.flush()
        return {name: s.id for name, s in made.items()}


class Server(uvicorn.Server):
    """Says which port it's on once it answers (frontend/playwright.config.ts waits for that line)."""

    async def startup(self, sockets: list[socket.socket] | None = None) -> None:
        await super().startup(sockets=sockets)
        print(f"ready on port {sockets[0].getsockname()[1]}", flush=True)


def build(dist: Path, **env: str) -> subprocess.Popen:
    return subprocess.Popen(["pnpm", "-C", "frontend", "exec", "vite", "build", "--outDir", str(dist), "--logLevel", "error"],
                            cwd=ROOT, env={**os.environ, **env})


def phone(home: Path, port: int) -> None:
    """The phone's app (docs/PHONE.md), in a process of its own since its settings are. `port`: an open socket's number."""
    isolate(home, TUTOR_MODE="cloud", TUTOR_DATABASE_URL=f"sqlite:///{home / 'data/tutor.db'}",
            TUTOR_DATA_DIR=str(home / "phone"), TUTOR_FRONTEND_DIST=str(home / "phone-dist"), TUTOR_AUTH_USERNAME="me",
            TUTOR_SESSION_SECRET="made up too")
    from swe_tutor.api.auth import hash_password

    os.environ["TUTOR_AUTH_PASSWORD_HASH"] = hash_password(PHONE_PASSWORD)
    from swe_tutor.api.app import app

    logging.disable(logging.WARNING)  # that it can't write questions ahead, with Claude switched off
    uvicorn.Server(uvicorn.Config(app, log_level="warning")).run(sockets=[socket.socket(fileno=port)])


def main() -> None:
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))  # stopping still clears the temp folder
    with tempfile.TemporaryDirectory(prefix="tutor-ui-") as tmp:
        home = Path(tmp)
        isolate(home)
        builds = [build(home / "dist"), build(home / "phone-dist", VITE_TUTOR_MODE="cloud")]
        made = seed()  # while they build
        if any([b.wait() for b in builds]):
            sys.exit("the frontend didn't build")
        for_phone = socket.create_server(("127.0.0.1", 0))  # a request that comes before it's ready waits
        beside = subprocess.Popen([sys.executable, __file__, tmp, str(for_phone.fileno())], pass_fds=[for_phone.fileno()])
        made["phone"] = for_phone.getsockname()[1]
        (home / "dist/seed.json").write_text(json.dumps(made), encoding="utf-8")
        from swe_tutor.api.app import create_app

        free = socket.create_server(("127.0.0.1", 0))
        try:
            Server(uvicorn.Config(create_app(), log_level="warning")).run(sockets=[free])
        finally:
            beside.terminate()
            beside.wait()


if __name__ == "__main__":
    phone(Path(sys.argv[1]), int(sys.argv[2])) if len(sys.argv) > 1 else main()
