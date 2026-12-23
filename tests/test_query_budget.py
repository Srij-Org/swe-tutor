"""Pages make a fixed number of queries, however much history there is.

On the shared Postgres every query is a trip across the internet (10-20 ms from the Mac), so a
page that loads each answer's question one at a time takes seconds once there are a few hundred
answers. Each page is measured with a small history and one three times bigger: the count must
not grow, and must stay within its budget.
"""

from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from swe_tutor.config import get_settings

BUDGETS = {
    "/api/today": 45,
    "/api/pulse": 15,
    "/api/labs": 16,  # +1 fixed: load_graph reads the shelved tracks and parked topics
    "/api/progress": 20,
    "/api/stats": 25,
    "/api/topics/py-loops": 20,
    "/api/progression": 20,
    # +2 fixed: the depth plan, and review units for new topics' prerequisites; +2 more: the
    # LeetCode problem (when one was last done, and the problems); +2 fixed: hard levels (lapse counts,
    # the un-flagged setting: engine/hard.py); +1 fixed: recent tracing answers (session.tracing_steps);
    # +1 fixed: due misconception checks (engine/misconceptions.py); +1 fixed: load_graph reads the
    # shelved tracks and parked topics. What you know is read once for all of it (tested below).
    # +1 fixed: the newest question, lesson and answer, to reuse the last answer when nothing changed;
    # +1 fixed: levels waiting for a later day (mastery.waiting).
    "/api/prepare/status": 34,
    "/api/leetcode": 8,  # mastery, problems, recommended, due, and load_graph (what opens locked sets)
    "/api/lesson-suggestions": 8,  # load_graph, levels known, and the suggestions
    "/api/curriculum/added": 2,  # which added topics are in use, in one query however many there are
    "/api/brain": 10,
    "/api/frontier": 16,  # Today's list of what's next (goals, applications, levels resting), for the Map's graph
    "/api/brain/history": 4,
    "/api/subjects": 5,  # subjects, settings (active, weights), topic counts, tracks
    "/api/interviews": 5,
    "/api/interviews/100": 14,  # (an id clear of the built-in practice entry made at start-up)
    "/api/codebases": 10,
    "/api/codebases/tinyshop": 20,
    # Help cards on a lesson: the cards, their check questions, your latest answers, the lesson
    # (when each part was last rewritten) and the requests per part (engine/lesson_help.as_dicts).
    "/api/topics/tool-shell/help?level=1": 6,
}
# A device says which subject it's in with every request (frontend/src/subjectStore.ts), so these do too.
DEVICE = {"X-Tutor-Subject": "swe"}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("TUTOR_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("TUTOR_VAULT_DIR", str(tmp_path / "SWE Brain"))
    monkeypatch.setenv("TUTOR_FRONTEND_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("TUTOR_VAULT_SYNC_ON_START", "false")
    monkeypatch.setenv("TUTOR_BACKGROUND_WORKERS", "false")
    get_settings.cache_clear()
    from swe_tutor.api.app import create_app

    with TestClient(create_app(), headers=DEVICE) as c:
        yield c
    get_settings.cache_clear()


def _seed(sessions: int) -> None:
    """`sessions` past sessions, each with six answers across a few topics and levels."""
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Attempt, InterviewCard, Item, JobApplication, LessonHelp, StudySession
    from swe_tutor.engine import mastery, scheduler

    topics = ["py-loops", "py-conditionals", "py-expressions", "tool-shell", "net-internet-basics"]
    with session_scope() as db:
        start = datetime.now(UTC) - timedelta(days=sessions)
        for n in range(sessions):
            at = start + timedelta(days=n)
            s = StudySession(kind="daily", started_at=at, ended_at=at + timedelta(minutes=20),
                             state={"queue": [], "current": None, "history": []})
            db.add(s)
            db.flush()
            for k in range(6):
                topic, level = topics[(n + k) % len(topics)], 1 + k % 2
                item = Item(topic_id=topic, level=level, kind="mcq", prompt=f"Q {n} {k} about {topic}", model="t",
                            data={"choices": ["a", "b"], "answer_index": 0})
                db.add(item)
                db.flush()
                db.add(Attempt(item_id=item.id, session_id=s.id, context="review", score=float(k % 3 != 0),
                               response={"choice": 0}, feedback={"verdict": "correct"},
                               created_at=at + timedelta(minutes=2 * k)))
                mastery.record_direct(db, topic, level, mastery.Evidence(1.0, mastery.DIRECT_WEIGHT))
                scheduler.ensure_unit(db, topic, level, when=at)
            # Help on a lesson part, with its check question answered.
            check = Item(topic_id="tool-shell", level=1, kind="mcq", prompt=f"Check {n}", model="t",
                         data={"choices": ["a", "b"], "answer_index": 0})
            db.add(check)
            db.flush()
            db.add(LessonHelp(topic_id="tool-shell", level=1, part="Appending", kind="example", item_id=check.id,
                              content={"fits": True, "title": f"Card {n}", "body_md": "b"}, created_at=at,
                              updated_at=at))
            db.add(Attempt(item_id=check.id, session_id=s.id, context="lesson_help", score=1.0, response={"choice": 0},
                           feedback={"verdict": "correct"}, created_at=at))
            # An interview drill's answers, with their re-solve schedules.
            app = db.get(JobApplication, 100) or JobApplication(
                id=100, company="Acme", role="SWE", reviewed_at=at, state={}, debriefs=[],
                profile={"rounds": [{"type": "coding", "minutes": 45, "format": {}}],
                         "focus": [{"topic_id": "dsa-arrays-hashing", "round": "coding", "why": ""}]})
            db.add(app)
            db.flush()
            # Answers on a codebase's questions.
            from sqlalchemy import select

            for item in db.scalars(select(Item).where(Item.repo_id.is_not(None))).all():
                db.add(Attempt(item_id=item.id, session_id=s.id, context="practice", score=1.0, response={},
                               feedback={"verdict": "correct"}, created_at=at))
            for k in range(2):
                item = Item(topic_id="dsa-arrays-hashing", level=3, kind="short", prompt=f"Interview {n} {k}", model="t",
                            application_id=100, data={"interview": {"round": "coding"}})
                db.add(item)
                db.flush()
                a = Attempt(item_id=item.id, session_id=s.id, context="interview", score=0.5, response={},
                            feedback={"verdict": "partially_correct"}, created_at=at)
                db.add(a)
                db.flush()
                db.add(InterviewCard(item_id=item.id, application_id=100, due=at, reps=1, lapses=0, last_score=0.5,
                                     last_attempt_id=a.id))


def _queries(client: TestClient) -> dict[str, int]:
    out = {}
    for path in BUDGETS:
        r = client.get(path)
        assert r.status_code == 200, (path, r.text)
        out[path] = int(r.headers["X-DB-Queries"])
    return out


def test_pages_make_a_fixed_number_of_queries(client, tmp_path):
    from repo_fixture import make_repo, write_files

    first, _ = make_repo(tmp_path / "tinyshop")
    write_files(get_settings().data_dir, tmp_path / "tinyshop", first)
    assert client.post("/api/codebases/import").json()["reports"][0]["created"]
    _seed(4)
    small = _queries(client)
    _seed(8)  # three times the history
    big = _queries(client)
    for path, budget in BUDGETS.items():
        assert big[path] <= budget, f"{path}: {big[path]} queries (budget {budget})"
        assert big[path] <= small[path] + 2, f"{path} grows with history: {small[path]} -> {big[path]} queries"


def test_an_open_custom_session_stays_within_the_budget(client):
    from swe_tutor.db.base import session_scope
    from swe_tutor.engine import custom

    _seed(4)
    with session_scope() as db:
        custom.start(db, ["db-sql-basics"], [], 180)
    for path in ("/api/pulse", "/api/today"):
        r = client.get(path)
        assert r.json()["open_session"]["goal"]["left"] > 2
        assert int(r.headers["X-DB-Queries"]) <= BUDGETS[path], path


# What the free Supabase plan meters is egress: every byte a query returns. Columns that hold an
# answer, its feedback or a question's text are most of the database, and these are asked for all
# the time (the menu every few minutes, the status bar), so they read only small columns. (A whole
# Attempt row also brings its question: the relationship is selectin.)
HEAVY = ("attempts.response", "attempts.feedback", "items.prompt", "items.data", "repos.profile,",
         "study_sessions.state")
FREQUENT = ("/api/pulse", "/api/status")


def test_frequent_calls_read_no_answers_or_questions(client):
    from sqlalchemy import event

    from swe_tutor.db.base import get_engine

    _seed(3)
    seen: list[str] = []
    listener = lambda conn, cursor, statement, *rest: seen.append(" ".join(statement.split()))  # noqa: E731
    event.listen(get_engine(), "before_cursor_execute", listener)
    try:
        for path in FREQUENT:
            seen.clear()
            assert client.get(path).status_code == 200
            # (the open session's state is one row, and needed to show where it's up to)
            heavy = [s for s in seen if any(col in s for col in HEAVY) and "study_sessions.ended_at IS NULL" not in s]
            assert heavy == [], f"{path} reads large columns: {heavy}"
    finally:
        event.remove(get_engine(), "before_cursor_execute", listener)


def test_planning_a_session_reads_what_you_know_once(client):
    """Half of a plan's parts ask what you know, a whole table each time: it's read once and handed on."""
    from sqlalchemy import event

    from swe_tutor.db.base import get_engine, session_scope
    from swe_tutor.engine import mastery

    _seed(4)
    with session_scope() as db:
        for level in (1, 1, 2, 2, 3, 3):  # you can write functions, so it looks for a build task too
            mastery.record_direct(db, "py-functions", level, mastery.attempt_evidence(1.0, confidence=3))
    seen: list[str] = []
    listener = lambda conn, cursor, statement, *rest: seen.append(" ".join(statement.split()))  # noqa: E731
    event.listen(get_engine(), "before_cursor_execute", listener)
    try:
        read = {}
        for method, path in (("GET", "/api/prepare/status"), ("GET", "/api/today"), ("POST", "/api/prepare")):
            seen.clear()
            assert client.request(method, path, json={} if method == "POST" else None).status_code == 200
            read[path] = sum("FROM mastery" in s and "WHERE" not in s for s in seen)
    finally:
        event.remove(get_engine(), "before_cursor_execute", listener)
    assert read == {"/api/prepare/status": 1, "/api/today": 1, "/api/prepare": 1}


def test_studied_lessons_sees_new_and_open_sessions_after_caching(client):
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import StudySession
    from swe_tutor.engine import stats

    now = datetime.now(UTC)
    with session_scope() as db:
        db.add(StudySession(kind="daily", started_at=now, ended_at=now,
                            state={"history": [{"type": "lesson", "topic_id": "py-loops", "level": 1}]}))
        open_one = StudySession(kind="daily", started_at=now, state={"history": [], "current": None})
        db.add(open_one)
        db.flush()
        open_id = open_one.id
    with session_scope() as db:
        assert stats.studied_lessons(db) == {("py-loops", 1)}
    with session_scope() as db:  # the open session moves on to a lesson; a new one ends with another
        db.get(StudySession, open_id).state = {"history": [], "current": {"type": "lesson", "topic_id": "py-conditionals",
                                                                          "level": 2}}
        db.add(StudySession(kind="daily", started_at=now, ended_at=now,
                            state={"history": [{"type": "lesson", "topic_id": "tool-shell", "level": 1}]}))
    with session_scope() as db:
        assert stats.studied_lessons(db) == {("py-loops", 1), ("py-conditionals", 2), ("tool-shell", 1)}
