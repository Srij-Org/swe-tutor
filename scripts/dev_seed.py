"""Development only: seed a throwaway database with hand-written items and a lesson.

Lets you click through every question type in the UI without an API key. Never point this at
your real data directory; use it like:

    TUTOR_DATA_DIR=/tmp/tutor-demo/data TUTOR_VAULT_DIR="/tmp/tutor-demo/Personal Tutor Brain" \
        uv run python scripts/dev_seed.py [--progress]

`--progress` adds a few weeks of a plausible learner (levels learned and confirmed, reviews due,
answers with confidence), so Today, Progress, Stats and the Map have something to show: the
visual check before and after a UI change uses it.
"""

import random
import sys
from datetime import UTC, datetime, timedelta

from sqlalchemy import select

from swe_tutor.api.app import startup
from swe_tutor.config import get_settings
from swe_tutor.db.base import session_scope
from swe_tutor.db.models import Item, Lesson
from swe_tutor.db.settings_store import set_setting

LESSON = {
    "title": "Running Python code",
    "hook": "Every program you'll ever ship starts with the interpreter reading a file top to bottom.",
    "explanation_md": "Python runs your file **line by line, top to bottom**.\n\n```python\nprint('hello')\nprint(2 + 3)\n```\n\nprints `hello` then `5`.",
    "worked_example": {
        "problem": "What does `print(1); print(1 + 1)` show?",
        "steps": [{"step": "The first `print` shows `1`.", "why_prompt": "Why first?", "why_answer": "Statements run in order."},
                  {"step": "`1 + 1` is evaluated to `2`, then printed.", "why_prompt": "When is `1 + 1` computed?",
                   "why_answer": "Arguments are evaluated before the function is called."}],
        "final_answer": "`1` then `2` on separate lines.",
    },
    "faded_example": {"problem": "Print your name, then 10 * 4.", "partial_solution": "```python\nprint('Ada')\nprint(____)\n```",
                      "solution": "```python\nprint('Ada')\nprint(10 * 4)\n```"},
    "key_takeaways": ["Code runs top to bottom", "print() writes a line to the terminal"],
    "common_mistakes": ["Forgetting quotes around text", "Expecting `print(1 + 1)` to show `1 + 1`"],
}

ITEMS = [
    ("mcq", 1, "Which command runs the file `hello.py`?", {
        "choices": ["python hello.py", "run hello.py", "open hello.py", "hello.py --python"], "answer_index": 0,
        "explanation": "`python <file>` asks the interpreter to execute the file.", "reference_answer": "python hello.py"}),
    ("predict_output", 1, "What does this print?\n\n```python\nx = 3\nprint(x * 2)\nprint('x')\n```", {
        "expected_output": "6\nx\n", "explanation": "`x * 2` is 6; `'x'` is the text x, not the variable.", "reference_answer": ""}),
    ("parsons", 1, "Arrange the lines so the program prints `Hello` then `Bye`.", {
        "lines": ["greeting = 'Hello'", "print(greeting)", "print('Bye')"], "explanation": "Assign before use; statements run in order.",
        "reference_answer": ""}),
    ("code", 1, "Write `double(n)` that returns twice `n`.", {
        "starter_code": "def double(n):\n    \"\"\"double(3) == 6\"\"\"\n    pass\n",
        "tests": "from solution import *\n\ndef test_small():\n    assert double(3) == 6\n\ndef test_zero():\n    assert double(0) == 0\n",
        "reference_answer": "def double(n):\n    return 2 * n\n", "explanation": "Multiply by two and return it."}),
    ("short", 1, "In one or two sentences: what is the difference between printing a value and returning it?", {
        "rubric": ["print shows output to the user", "return hands a value back to the caller"],
        "reference_answer": "print writes to the terminal; return gives the value back to the code that called the function.",
        "explanation": ""}),
]


# (topic, highest level learned), roughly in the order they were learned.
LEARNED = [("py-running-code", 3), ("py-values-types", 2), ("py-expressions", 1), ("tool-shell", 2),
           ("tool-git-basics", 1), ("net-tcp-udp", 1), ("math-vectors", 2), ("math-distributions", 1),
           ("dsa-arrays-hashing", 1), ("agt-prompting", 1), ("ai-llm-basics", 1)]


def seed_progress(db) -> None:
    from fsrs import Rating

    from swe_tutor.db.models import Attempt, Mastery, ProgressEvent, StudySession
    from swe_tutor.engine import scheduler
    from swe_tutor.llm.grade import _verdict

    rng = random.Random(7)
    now = datetime.now(UTC)
    set_setting(db, "onboarded", True)
    for n, (topic_id, top) in enumerate(LEARNED):
        for level in range(1, top + 1):
            when = now - timedelta(days=26 - 2 * n - level)
            db.add(Mastery(topic_id=topic_id, level=level, alpha=9.0, beta=1.0, direct_attempts=3, streak=3))
            db.add(ProgressEvent(topic_id=topic_id, level=level, kind="learned", at=when))
            unit = scheduler.ensure_unit(db, topic_id, level, when)
            if n % 3:  # two in three have passed their first spaced review
                scheduler.review(db, unit, Rating.Good, when + timedelta(days=3))
                confirmed = db.scalars(select(ProgressEvent).where(ProgressEvent.topic_id == topic_id,
                                                                   ProgressEvent.level == level,
                                                                   ProgressEvent.kind == "confirmed")).one()
                confirmed.at = when + timedelta(days=3)
    items = list(db.scalars(select(Item).where(Item.topic_id == "py-running-code")))
    for day in range(21, 0, -1):
        if rng.random() < 0.35:
            continue  # a day off
        start = now - timedelta(days=day, hours=rng.randint(0, 4))
        session = StudySession(kind="daily", started_at=start, ended_at=start + timedelta(minutes=45), state={},
                               summary={})
        db.add(session)
        db.flush()
        at = start
        for _ in range(rng.randint(6, 14)):
            at += timedelta(minutes=rng.randint(2, 4))
            confidence = rng.randint(1, 4)
            score = 1.0 if rng.random() < 0.45 + 0.12 * confidence else rng.choice([0.0, 0.5, 0.7])
            db.add(Attempt(item_id=rng.choice(items).id, session_id=session.id, context="practice", response={},
                           confidence=confidence, duration_ms=rng.randint(30, 240) * 1000, score=score,
                           feedback={"verdict": _verdict(score)}, created_at=at))


def seed(progress: bool = False) -> None:
    """The demo lesson and questions, with software engineering switched on (a new install has nothing on)."""
    startup()
    with session_scope() as db:
        set_setting(db, "active_subjects", ["swe"])
        db.add(Lesson(topic_id="py-running-code", level=1, style="worked", content=LESSON))
        for kind, level, prompt, data in ITEMS:
            base = {"choices": [], "answer_index": -1, "expected_output": "", "lines": [], "starter_code": "", "tests": "",
                    "reference_answer": "", "rubric": [], "explanation": ""}
            db.add(Item(topic_id="py-running-code", level=level, kind=kind, prompt=prompt, data={**base, **data}, model="dev-seed"))
        if progress:
            db.flush()
            seed_progress(db)


def main() -> None:
    settings = get_settings()
    assert "tutor.db" in str(settings.db_path) and "/Documents/" not in str(settings.data_dir), "use a temp TUTOR_DATA_DIR"
    progress = "--progress" in sys.argv
    seed(progress)
    extra = " and a few weeks of progress" if progress else ""
    print(f"Seeded demo lesson and {len(ITEMS)} items{extra} into {settings.db_path}")


if __name__ == "__main__":
    main()
