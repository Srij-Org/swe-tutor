"""What the app reads from the shared database in a day stays well inside Supabase's free plan.

The free plan allows 5 GB of egress a month, and everything the Mac and the phone read counts. In
December 2026 a few repeated reads (the vault refreshed after every answer, the graph and the
question bank loaded again at every step) reached 13 GB in two weeks. So db/egress.py replays a
day on a history about as big as a real one, with realistic text, and weighs it: a change that
adds a heavy read to something that happens all the time fails here. When it does, read the
columns you need, or keep what doesn't change, and look at what changed with
`uv run python scripts/egress_profile.py` (a real snapshot). Raise a budget only for a reason
worth its share of the month, and say it beside the number.
"""

import random
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from swe_tutor.config import get_settings
from swe_tutor.db import egress, metrics

# A day on the bigger history below, with 8 answers and the phone's day: about 0.6 GB a month.
DAY_BUDGET_MB = 20
# Asked for all the time, so they cost the same however long your history is, and little.
FREQUENT = (
    "GET /api/status",
    "GET /api/pulse",
    "GET /api/prepare/status",
    "job: vault catch-up",
    "job: collect batches",
    "phone: cron tick",
)
FREQUENT_BUDGET_KB = 120

TOPICS = ["py-loops", "py-conditionals", "py-expressions", "tool-shell", "net-internet-basics", "db-sql-basics"]
def _text(n: int, chars: int) -> str:
    """Text of about `chars`, its own for each n (near copies of answered questions aren't asked)."""
    rng = random.Random(n)
    return f"{n}: " + " ".join(f"word{rng.randrange(5000)}" for _ in range(chars // 9))


def _seed(sessions: int, spare: int = 0) -> None:
    """Past study sessions of 12 answers, with text the size of real questions and answers."""
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Attempt, Item, LLMBatch, StudySession
    from swe_tutor.engine import mastery, scheduler

    def question(n: int, topic: str, level: int, kind: str = "mcq") -> Item:
        data = {
            "choices": [_text(n + c, 120) for c in range(4)],
            "answer_index": 0,
            "explanation": _text(n, 600),
            "key_concept": f"idea {n % 7}",
            "rubric": [_text(n, 80)] * 2,
        }
        return Item(topic_id=topic, level=level, kind=kind, prompt=_text(n, 900), model="t", data=data)

    with session_scope() as db:
        start = datetime.now(UTC) - timedelta(days=sessions + 1)
        items, sessions_, n = [], [], 0
        for day in range(sessions):
            at = start + timedelta(days=day)
            sessions_.append(
                StudySession(
                    kind="daily",
                    started_at=at,
                    ended_at=at + timedelta(minutes=25),
                    state={
                        "queue": [],
                        "current": None,
                        "history": [
                            {"type": "practice", "topic_id": TOPICS[k % len(TOPICS)], "level": 1, "note": _text(k, 200)}
                            for k in range(12)
                        ],
                    },
                )
            )
            for k in range(12):
                items.append(question(n, TOPICS[(day + k) % len(TOPICS)], 1 + k % 3, "mcq" if k % 3 else "short"))
                n += 1
            # Its end sent a stock-up batch, kept with what each of its requests was for.
            asked = {f"r{k:04d}": {"kind": "items", "topic_id": TOPICS[k % len(TOPICS)], "level": 1, "kinds": ["mcq", "short"],
                                   "purpose": "generate_items", "style": "worked", "phone": False, "since": None,
                                   "track_id": "python"} for k in range(8)}
            db.add(LLMBatch(batch_id=f"msgbatch_{sessions}_{day}", status="collected", requests=asked,
                            result={"items": 20, "lessons": 0}, created_at=at, collected_at=at + timedelta(hours=1)))
        db.add_all(sessions_ + items)
        db.flush()
        for i, item in enumerate(items):
            s = sessions_[i // 12]
            right = i % 4 != 0
            db.add(
                Attempt(
                    item_id=item.id,
                    session_id=s.id,
                    context="practice" if i % 2 else "review",
                    score=1.0 if right else 0.3,
                    confidence=1 + i % 4,
                    duration_ms=60_000,
                    response={"text": _text(i, 500)},
                    created_at=s.started_at + timedelta(minutes=2 * (i % 12)),
                    feedback={
                        "verdict": "correct" if right else "incorrect",
                        "feedback": _text(i, 500),
                        "misconceptions": [] if right else [_text(i, 60)],
                    },
                )
            )
        for topic in TOPICS:
            for level in (1, 2):
                mastery.record_direct(db, topic, level, mastery.Evidence(1.0, mastery.DIRECT_WEIGHT))
                scheduler.ensure_unit(db, topic, level, when=datetime.now(UTC) - timedelta(days=2))
        db.add_all(question(10_000 + i, TOPICS[i % len(TOPICS)], 1 + i % 2) for i in range(spare))


@pytest.fixture
def client(tmp_path, monkeypatch):
    for name, value in {
        "TUTOR_DATA_DIR": tmp_path / "data",
        "TUTOR_VAULT_DIR": tmp_path / "vault",
        "TUTOR_FRONTEND_DIST": tmp_path / "no-dist",
        "TUTOR_VAULT_SYNC_ON_START": "false",
        "TUTOR_BACKGROUND_WORKERS": "false",
        "TUTOR_COUNT_BYTES": "1",
    }.items():
        monkeypatch.setenv(name, str(value))
    get_settings.cache_clear()
    from swe_tutor.api.app import create_app

    with TestClient(create_app()) as c:
        yield c
    get_settings.cache_clear()


def _of(rows: list[egress.Reading], start: str) -> int:
    return next(r.bytes for r in rows if r.what.startswith(start))


def test_a_day_stays_inside_the_free_plan_and_the_frequent_reads_dont_grow(client, fake_llm):
    _seed(sessions=40, spare=48)
    small = egress.replay_day(client, answers=8)
    _seed(sessions=80)  # three times the history, about the size of a real one
    metrics.take()
    big = egress.replay_day(client, answers=8)
    report = egress.report(big, 0, "the bigger history")
    session = next(r for r in big if r.what.startswith("a study session"))
    assert "(8 answers" in session.what, "the replay answered nothing: it isn't measuring a session"
    for start in FREQUENT:
        before, now = _of(small, start), _of(big, start)
        assert now <= before * 1.25 + 5_000, f"{start} grows with history: {before} -> {now} bytes\n{report}"
        assert now <= FREQUENT_BUDGET_KB * 1000, f"{start} reads {now} bytes each time\n{report}"
    day = sum(r.daily for r in big) / 1e6
    assert day <= DAY_BUDGET_MB, f"a day reads {day:.1f} MB (budget {DAY_BUDGET_MB} MB)\n{report}"


def test_only_the_last_stock_up_is_read(client):
    """A session asks what it added at every step (prepare.status), and every session's end sends another."""
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import LLMBatch
    from swe_tutor.llm import batch

    _seed(sessions=10)
    with session_scope() as db:
        db.query(LLMBatch).order_by(LLMBatch.id.desc()).first().collected_at = datetime.now(UTC)
    with session_scope() as db, metrics.counting() as cost:
        assert batch.recently_collected(db)["items"] == 20
    assert cost.bytes < 200


def test_bytes_are_counted_by_source(client):
    metrics.take()
    client.get("/api/subjects")
    by_source = metrics.take()
    assert by_source["GET /api/subjects"] > 0
    assert metrics.route_label("GET", "/api/topics/12/help") == "GET /api/topics/:id/help"
    assert metrics.take() == {}


# What the parts of GET /api/stats may read of 200 Claude calls and 120 answers: the columns they count by
# (about 60 bytes a row), never whole rows. Calibration is counted by the database, four rows however long
# your history is.
STATS_BYTES = {"spend": 200 * 80, "activity": 120 * 80, "calibration": 500}


def test_the_stats_page_reads_only_what_it_counts(client):
    """Settings, Progress's Memory and calibration and the phone's Stats all ask for it."""
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import LLMCall
    from swe_tutor.engine import stats

    def call(cost: float, days_ago: int = 0) -> LLMCall:
        return LLMCall(purpose="generate_items", model="claude-sonnet-5-5", input_tokens=2_000, output_tokens=900,
                       cache_read_tokens=4_000, cost_usd=cost, duration_ms=9_000,
                       created_at=datetime.now(UTC) - timedelta(days=days_ago))

    _seed(sessions=10)  # 120 answers: a quarter wrong, all of those guesses
    with session_scope() as db:
        db.add_all([call(0.0125) for _ in range(200)] + [call(99.0, days_ago=40)])  # the old one is never counted
    read, found = {}, {}
    for part in STATS_BYTES:
        with session_scope() as db, metrics.counting() as cost:
            found[part] = getattr(stats, part)(db)
        read[part] = cost.bytes

    spend = found["spend"]
    assert (spend["month_total"], spend["by_purpose"], spend["by_day"][-1]["usd"]) == (2.5, {"generate_items": 2.5}, 2.5)
    assert {k: sum(day[k] for day in found["activity"]) for k in ("questions", "correct", "reviews")} == {
        "questions": 120, "correct": 90, "reviews": 60}
    assert [(c["count"], c["accuracy"]) for c in found["calibration"]] == [(30, 0.3), (30, 1.0), (30, 1.0), (30, 1.0)]
    assert {part: n for part, n in read.items() if n > STATS_BYTES[part]} == {}  # what reads too much


def test_the_kept_curriculum_sees_changes(client):
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Topic
    from swe_tutor.engine.graph import load_graph

    def target() -> int:
        with session_scope() as db:
            return load_graph(db).topics["py-loops"].target_level

    before = target()
    with session_scope() as db, metrics.counting() as cost:
        load_graph(db)
    assert cost.bytes < 2_000  # only its settings: the rows were kept
    with session_scope() as db:
        load_graph(db).topics["py-loops"].target_level = before + 1  # a session's own objects save as usual
    assert target() == before + 1
    db_session = None
    try:
        from swe_tutor.db import base

        db_session = base._SessionLocal()
        db_session.get(Topic, "py-loops").target_level = 1
        db_session.flush()
        assert load_graph(db_session).topics["py-loops"].target_level == 1
        db_session.rollback()
    finally:
        db_session.close()
    assert target() == before + 1  # never what was rolled back


def test_the_kept_question_text_sees_edits(client):
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Item
    from swe_tutor.llm import generate

    pair = {("py-loops", 1)}
    with session_scope() as db:
        item = Item(topic_id="py-loops", level=1, kind="mcq", prompt="before", model="t", data={"choices": ["a", "b"]})
        db.add(item)
        db.flush()
        item_id = item.id
    with session_scope() as db:
        assert item_id in {i.id for i in generate.load_bank(db, pair)[("py-loops", 1)][0]}
    with session_scope() as db, metrics.counting() as cost:
        [again] = [i for i in generate.load_bank(db, pair)[("py-loops", 1)][0] if i.id == item_id]
        assert again.prompt == "before" and not db.dirty  # filled in, not changed
        again.data["choices"].append("c")  # an edit of its own copy
    assert cost.queries <= 2
    with session_scope() as db:
        item = db.get(Item, item_id)
        item.prompt, item.data = "after", {"choices": ["x"]}
    with session_scope() as db:
        [edited] = [i for i in generate.load_bank(db, pair)[("py-loops", 1)][0] if i.id == item_id]
        assert (edited.prompt, edited.data) == ("after", {"choices": ["x"]})


def test_the_kept_curriculum_never_overwrites_a_sessions_own_changes(client):
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Topic
    from swe_tutor.engine.graph import load_graph

    with session_scope() as other:
        load_graph(other)  # kept
    with session_scope() as db:
        topic = db.get(Topic, "py-loops")
        changed = topic.target_level + 1
        topic.target_level = changed  # not flushed yet
        assert load_graph(db).topics["py-loops"].target_level == changed
        db.flush()
        with session_scope() as other:
            load_graph(other)  # another request keeps the committed (old) rows meanwhile
        assert load_graph(db).topics["py-loops"].target_level == changed
    with session_scope() as db:
        assert load_graph(db).topics["py-loops"].target_level == changed
