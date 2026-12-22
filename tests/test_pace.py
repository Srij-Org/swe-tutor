"""Keeping new learning moving: every session of 30 minutes or more teaches something new, a level
that won't settle rests and comes back with a new lesson, coding answers can't unlearn a level,
and questions move to concepts not yet asked."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

from swe_tutor.db.models import Attempt, Item, Lesson, ProgressEvent, StudySession
from swe_tutor.engine import mastery, pace
from swe_tutor.engine import session as sess
from swe_tutor.llm import generate

NOW = datetime(2026, 10, 29, 12, tzinfo=UTC)


def _plan(reviews: int) -> list[dict]:
    """A planned day: two re-tests, reviews, the coding block, a started topic's practice and a new topic."""
    retests = [{"type": "retest", "topic_id": "m", "level": 1, "of": i} for i in range(2)]
    rev = [{"type": "review", "topic_id": f"r{i}", "level": 1} for i in range(reviews)]
    coding = [{"type": "coding", "topic_id": "c", "level": 2, "stage": s} for s in ("predict", "modify", "make")]
    started = [{"type": "practice", "topic_id": "s", "level": 2}] * 3
    new = [
        {"type": t, "topic_id": "n", "level": 1, "fresh": True}
        for t in ("pretest", "lesson", "practice", "practice", "practice")
    ]
    return retests + rev[:5] + coding + started + rev[5:10] + new + rev[10:]


def test_half_an_hour_with_many_reviews_due_still_teaches_a_new_topic():
    steps = sess.fit_to_minutes(_plan(15), 30)
    new = [s["type"] for s in steps if s["topic_id"] == "n"]
    assert new == ["pretest", "lesson", "practice", "practice", "practice"]
    assert not any(s["topic_id"] == "s" for s in steps)  # more practice on a started one waits instead
    assert [s["type"] for s in steps][:2] == ["retest", "retest"]
    assert sum(sess._step_minutes(s) for s in steps) <= 30 * sess.FIT_SLACK


def test_a_quarter_hour_teaches_a_little_only_when_few_reviews_are_due():
    light = sess.fit_to_minutes(_plan(2), 15)
    assert [s["type"] for s in light if s["topic_id"] == "n"] == ["lesson"]  # two re-tests and two reviews first
    assert [s["type"] for s in light].count("review") == 2
    roomy = sess.fit_to_minutes([s for s in _plan(2) if s["type"] != "retest"], 15)
    assert [s["type"] for s in roomy if s["topic_id"] == "n"] == ["pretest", "lesson", "practice"]
    heavy = sess.fit_to_minutes(_plan(10), 15)
    assert not any(s["topic_id"] == "n" for s in heavy)


# ---------------------------------------------------------------- resting


def _practice(db, topic, level, when, session=None, score=0.5, n=1, context="practice"):
    item = Item(topic_id=topic, level=level, kind="short", prompt=f"q {topic} {when}", model="fake", data={})
    db.add(item)
    db.flush()
    for _ in range(n):
        db.add(
            Attempt(
                item_id=item.id,
                session_id=session,
                context=context,
                response={},
                score=score,
                feedback={},
                created_at=when,
            )
        )
    db.flush()


def _session(db, when):
    s = StudySession(kind="daily", started_at=when, state={}, summary={})
    db.add(s)
    db.flush()
    return s.id


def test_a_level_practised_in_two_sessions_without_settling_rests_then_returns_for_a_reteach(db):
    for days_ago in (2, 1):
        _practice(db, "tool-shell", 3, NOW - timedelta(days=days_ago), _session(db, NOW - timedelta(days=days_ago)))
    resting, reteach = pace.levels(db, {"tool-shell": 2}, NOW)
    assert resting[("tool-shell", 3)] == pace.Rest(NOW - timedelta(days=1) + pace.REST, "struggle")
    assert not reteach
    later = NOW + timedelta(days=3)
    resting, reteach = pace.levels(db, {"tool-shell": 2}, later)
    assert not resting and reteach[("tool-shell", 3)] == (NOW - timedelta(days=1)).isoformat()
    # Learned in the meantime: nothing to rest or re-teach.
    assert pace.levels(db, {"tool-shell": 3}, NOW) == ({}, {})


def test_one_session_of_struggle_doesnt_rest_but_many_answers_in_a_day_do(db):
    today = _session(db, NOW)
    _practice(db, "tool-shell", 3, NOW - timedelta(hours=1), today, n=pace.DAILY_CAP - 1)
    assert pace.levels(db, {}, NOW) == ({}, {})
    _practice(db, "tool-shell", 3, NOW - timedelta(minutes=5), today)
    resting, _ = pace.levels(db, {}, NOW)
    assert resting[("tool-shell", 3)].reason == "today"


def test_the_daily_plan_leaves_a_resting_level_out_and_reteaches_it_after(db, graph):
    def struggle(days_ago):
        when = datetime.now(UTC) - timedelta(days=days_ago)
        for _ in range(3):
            mastery.record_direct(db, "py-running-code", 1, mastery.Evidence(0.3, 2.0))
        _practice(db, "py-running-code", 1, when, _session(db, when))

    struggle(2)
    struggle(1)
    assert not any(
        s["topic_id"] == "py-running-code" and s["type"] in sess.BLOCK_TYPES
        for s in sess.plan_daily(db, graph, consume_recall=False)
    )

    for a in db.query(Attempt):  # three days on: the rest is over (struggle is counted by days)
        a.created_at = a.created_at - timedelta(days=3)
    db.flush()
    steps = [s for s in sess.plan_daily(db, graph, consume_recall=False) if s["topic_id"] == "py-running-code"]
    assert steps[0]["type"] == "lesson" and steps[0]["reteach"]
    assert [s["type"] for s in steps[1:]] == ["practice"] * 3


def test_a_reteach_needs_a_lesson_written_after_the_struggle(db):
    since = NOW - timedelta(days=4)
    db.add(
        Lesson(
            topic_id="tool-shell",
            level=3,
            style="worked",
            content={"parts": [{}]},
            created_at=since - timedelta(days=1),
        )
    )
    db.flush()
    assert generate.cached_lesson(db, "tool-shell", 3) is not None
    assert generate.cached_lesson(db, "tool-shell", 3, since=since.isoformat()) is None
    db.add(Lesson(topic_id="tool-shell", level=3, style="worked", content={"parts": [{}]}, created_at=NOW))
    db.flush()
    assert generate.cached_lesson(db, "tool-shell", 3, since=since.isoformat()).created_at is not None


def test_a_reteach_lesson_asks_for_another_way(db, graph):
    assert generate.RETEACH not in generate.lesson_request(db, graph, {}, "tool-shell", 3)
    assert generate.RETEACH in generate.lesson_request(db, graph, {}, "tool-shell", 3, since=NOW.isoformat())


# ---------------------------------------------------------------- coding answers


def test_coding_misses_cant_unlearn_a_level_but_practice_misses_can(db):
    for topic in ("py-values-types", "py-loops"):
        for _ in range(3):
            mastery.record_direct(db, topic, 2, mastery.attempt_evidence(1.0, confidence=3))
        assert mastery.is_mastered(db.get(mastery.Mastery, (topic, 2)))
    for _ in range(3):
        mastery.record_direct(db, "py-values-types", 2, mastery.attempt_evidence(0.0, context="coding"))
        mastery.record_direct(db, "py-loops", 2, mastery.attempt_evidence(0.0, context="practice"))
    assert mastery.is_mastered(db.get(mastery.Mastery, ("py-values-types", 2)))
    assert not mastery.is_mastered(db.get(mastery.Mastery, ("py-loops", 2)))
    assert mastery.attempt_evidence(1.0, context="coding").weight == mastery.DIRECT_WEIGHT * 0.5


# ---------------------------------------------------------------- concepts


def _item(db, concept, answered=0, prompt=None):
    item = Item(
        topic_id="tool-shell",
        level=2,
        kind="mcq",
        prompt=prompt or f"A question about {concept} {id(object())}",
        model="fake",
        data={"key_concept": concept, "choices": ["a", "b"], "answer_index": 0},
    )
    db.add(item)
    db.flush()
    for _ in range(answered):
        db.add(Attempt(item_id=item.id, context="practice", response={}, score=1.0, feedback={}))
    db.flush()
    return item


def test_questions_on_the_least_asked_concept_come_first(db, graph):
    _item(db, "pipes", answered=1, prompt="pipes one")
    _item(db, "pipes", answered=1, prompt="pipes two, quite different wording here")
    _item(db, "PATH", answered=1, prompt="where does the shell look")
    unseen_pipes = _item(db, "pipes", prompt="sort then uniq then head")
    unseen_redirect = _item(db, "redirection", prompt="greater than sign and a file")
    unseen_old = _item(db, "", prompt="an older question without a concept")
    order = generate.unseen_items(db, "tool-shell", 2, ["mcq"])
    assert order == [unseen_redirect, unseen_pipes, unseen_old]
    picked = generate.select_item(db, graph, {}, "tool-shell", 2, ["mcq"], generate=False)
    assert picked.id == unseen_redirect.id


def test_the_writer_is_told_which_concepts_were_asked_least(db, graph):
    _item(db, "pipes", answered=2)
    prompt = generate.item_request(db, graph, {}, "tool-shell", 2, ["mcq"], 3)
    concepts = graph.topics["tool-shell"].key_concepts
    assert "- pipes: 2" in prompt and "set key_concept" in prompt
    assert prompt.index("- pipes: 2") > prompt.index(f"- {next(c for c in concepts if c != 'pipes')}: 0")


# ---------------------------------------------------------------- the week's pace


def test_the_week_counts_new_topics_and_levels(db):
    monday = datetime(2026, 10, 26, 9, tzinfo=UTC)
    db.add_all(
        [
            ProgressEvent(topic_id="net-dns", level=1, kind="learned", at=monday),
            ProgressEvent(topic_id="net-dns", level=2, kind="learned", at=monday + timedelta(days=1)),
            ProgressEvent(topic_id="tool-shell", level=1, kind="learned", at=monday - timedelta(days=20)),
            ProgressEvent(topic_id="tool-shell", level=3, kind="learned", at=monday + timedelta(days=1)),
            ProgressEvent(topic_id="tool-shell", level=3, kind="lost", at=monday + timedelta(days=2)),
        ]
    )
    db.flush()
    assert pace.week(db, NOW) == {"new_topics": 1, "levels": 2, "new_recently": True}
    assert pace.week(db, NOW + timedelta(days=14))["new_recently"] is False


# ---------------------------------------------------------------- what counts as started


def test_a_diagnostic_miss_doesnt_make_a_topic_started(db, graph):
    _practice(db, "agt-llm-classifiers", 2, NOW, context="diagnostic", score=0.0)
    _practice(db, "net-dns", 1, NOW, context="review")
    _practice(db, "tool-editor", 1, NOW, context="check")
    assert sess._in_progress_topics(db) == {"tool-editor"}


def test_a_new_topic_comes_before_the_coding_block(db, graph, monkeypatch):
    coding = [{"type": "coding", "topic_id": "py-running-code", "level": 1, "stage": "predict"}]
    monkeypatch.setattr(sess, "coding_block", lambda db, graph, edges: coding)
    types = [s["type"] for s in sess.plan_daily(db, graph, consume_recall=False)]
    assert types.index("lesson") < types.index("coding")


def test_the_rescore_gives_back_a_level_coding_misses_took(db, no_gates):
    from swe_tutor.db.settings_store import set_setting
    from swe_tutor.engine import rescore

    start = datetime.now(UTC) - timedelta(days=3)
    _practice(db, "py-values-types", 1, start, score=1.0, n=3)
    for i in range(2):
        _practice(db, "py-values-types", 1, start + timedelta(hours=1 + i), score=0.0, context="coding")
    row = mastery.get_or_create(db, "py-values-types", 1)
    row.alpha, row.beta, row.direct_attempts = 3.0, 4.0, 5  # unlearned under the old rule
    set_setting(db, "rescore_version", 4)
    assert ("py-values-types", 1) in rescore.run_once(db, None)
    assert mastery.is_mastered(db.get(mastery.Mastery, ("py-values-types", 1)))


def _two_point_answer(db, topic, level, when, met=("yes", "partly"), score=0.75):
    item = Item(
        topic_id=topic, level=level, kind="short", prompt=f"q {topic} {when}", model="fake", data={"rubric": ["a", "b"]}
    )
    db.add(item)
    db.flush()
    a = Attempt(
        item_id=item.id,
        context="practice",
        response={"text": "an answer"},
        score=score,
        created_at=when,
        graded_by="claude",
        feedback={
            "verdict": "partially_correct",
            "misconceptions": [],
            "points": [{"point": p, "met": m, "note": ""} for p, m in zip("ab", met, strict=True)],
        },
    )
    db.add(a)
    db.flush()
    return a


def test_points_rejudged_as_mostly_raise_past_answers_and_their_level(db, tmp_path, no_concepts):
    import json

    from swe_tutor.db.settings_store import set_setting
    from swe_tutor.engine import rescore

    start = datetime.now(UTC) - timedelta(days=3)
    answers = [_two_point_answer(db, "net-http", 2, start + timedelta(hours=i)) for i in range(3)]
    for a in answers:
        mastery.record_direct(db, "net-http", 2, mastery.attempt_evidence(a.score, kind="short"))
    assert not mastery.is_mastered(db.get(mastery.Mastery, ("net-http", 2)))  # three 0.75s aren't enough
    # A level the replay would see less of than you've earned (here: no answers at all) is left alone.
    held = mastery.get_or_create(db, "net-dns", 1)
    held.alpha, held.beta = 9.0, 1.0
    other = _two_point_answer(db, "net-dns", 1, start, met=("yes", "yes"), score=1.0)
    judged = tmp_path / "rejudged-points.json"
    judged.write_text(
        json.dumps(
            {
                "attempts": [
                    *({"id": a.id, "points": [1], "why": "idea there"} for a in answers),
                    {"id": other.id, "points": [0], "why": "a point already met is never lowered"},
                    {"id": 999999, "points": [0], "why": "an answer that isn't there"},
                ]
            }
        )
    )
    set_setting(db, "rescore_version", 5)

    assert ("net-http", 2) in rescore.run_once(db, None, rejudged=judged)
    for a in answers:
        assert a.score == 0.925 and a.feedback["verdict"] == "correct"
        assert [p["met"] for p in a.feedback["points"]] == ["yes", "mostly"]
    assert other.score == 1.0 and other.feedback["points"][0]["met"] == "yes"
    row = db.get(mastery.Mastery, ("net-http", 2))
    assert mastery.is_mastered(row) and row.produced
    assert (held.alpha, held.beta) == (9.0, 1.0)
    assert rescore.run_once(db, None, rejudged=judged) == []  # once


def test_answers_added_to_the_rejudged_file_later_are_applied_and_earlier_ones_left(db, tmp_path):
    import json

    from swe_tutor.db.settings_store import set_setting
    from swe_tutor.engine import rescore

    start = datetime.now(UTC) - timedelta(days=1)
    done = _two_point_answer(db, "net-http", 2, start, met=("yes", "mostly"), score=0.925)  # applied by version 6
    later = _two_point_answer(db, "net-http", 2, start + timedelta(hours=1))
    judged = tmp_path / "rejudged-points.json"
    judged.write_text(
        json.dumps(
            {"attempts": [{"id": done.id, "points": [1], "why": ""}, {"id": later.id, "points": [1], "why": ""}]}
        ),
        encoding="utf-8",
    )
    set_setting(db, "rescore_version", 6)

    rescore.run_once(db, None, rejudged=judged)
    assert later.score == 0.925 and later.feedback["verdict"] == "correct"
    assert done.score == 0.925 and [p["met"] for p in done.feedback["points"]] == ["yes", "mostly"]


def test_has_lesson_agrees_with_cached_lesson_without_reading_lessons(db, monkeypatch):
    since = (NOW - timedelta(days=4)).isoformat()

    def agree(topic, level, since=None):
        return generate.has_lesson(db, topic, level, since) == (generate.cached_lesson(db, topic, level, since=since) is not None)

    db.add_all([
        Lesson(topic_id="tool-shell", level=1, style="worked", content={"text": "before lessons came in parts"}),
        Lesson(topic_id="tool-shell", level=2, style="worked", content={"parts": []}),
        Lesson(topic_id="tool-shell", level=3, style="worked", content={"parts": [{}]}, created_at=NOW - timedelta(days=5)),
    ])
    db.flush()
    for level in (1, 2, 3, 4):
        assert agree("tool-shell", level) and agree("tool-shell", level, since)
    assert generate.has_lesson(db, "tool-shell", 3) and not generate.has_lesson(db, "tool-shell", 3, since)
    # A private codebase's lesson is a placeholder in the shared database: its content decides.
    db.add(Lesson(topic_id="py-loops", level=1, style="worked", content={"private": "secret", "ref": "lesson-1"}))
    db.flush()
    monkeypatch.setattr(generate, "cached_lesson", lambda db, t, lvl, **kw: SimpleNamespace(id=7) if t == "py-loops" else None)
    assert generate.has_lesson(db, "py-loops", 1)
