"""A level counts as learned only once you've produced an answer to it (written, traced, worked out
or run), not only picked or arranged one; levels learned before this prove it at their next review;
and code tracing that keeps going wrong gets its own practice across Python topics."""

from datetime import UTC, datetime, timedelta

from swe_tutor.db.models import Attempt, Item, Mastery, StudySession
from swe_tutor.engine import mastery, scheduler
from swe_tutor.engine import session as sess
from swe_tutor.llm import generate

W = mastery.DIRECT_WEIGHT


def _right(db, topic, level, kind, n=1, needs=frozenset()):
    for _ in range(n):
        mastery.record_direct(db, topic, level, mastery.attempt_evidence(1.0, kind=kind),
                              gates={lv: mastery.Gate(written=True) for lv in needs})
    return db.get(Mastery, (topic, level))


# ---------------------------------------------------------------- the rule


def test_only_answers_you_produce_count_as_produced():
    assert mastery.attempt_evidence(1.0, kind="short").produced
    assert mastery.attempt_evidence(1.0, kind="predict_output").produced
    assert mastery.attempt_evidence(1.0, kind="numeric").produced
    for kind in ("mcq", "two_tier", "parsons", "modify", "fix"):
        assert not mastery.attempt_evidence(1.0, kind=kind).produced
    assert not mastery.attempt_evidence(0.5, kind="short").produced  # a wrong one proves nothing


def test_picking_and_arranging_alone_cant_learn_a_level_that_asks_for_more(db):
    row = _right(db, "py-loops", 1, "mcq", n=4, needs=frozenset({1}))
    assert not mastery.is_mastered(row) and mastery.mean(row) > 0.79
    row = _right(db, "py-loops", 1, "predict_output", needs=frozenset({1}))
    assert row.produced and mastery.is_mastered(row)


def test_a_produced_answer_at_a_deeper_level_counts_for_the_levels_below(db):
    _right(db, "py-loops", 3, "short")
    assert db.get(Mastery, ("py-loops", 1)).produced and db.get(Mastery, ("py-loops", 2)).produced


def test_a_level_with_no_written_kinds_learns_as_before(db):
    row = _right(db, "py-loops", 1, "mcq", n=3)
    assert mastery.is_mastered(row) and not row.produced


def test_which_levels_need_a_produced_answer(graph):
    assert generate.written_kinds(graph, "py-loops", 1)  # predict_output, short
    assert generate.written_kinds(graph, "net-dns", 1) == ["short"]
    assert generate.written_kinds(graph, "iv-design-requirements", 1) == []  # interview drills: their own rules


def _practice(db, graph, s, topic, level, kind, score=1.0):
    item = Item(topic_id=topic, level=level, kind=kind, prompt=f"q {id(object())}", model="fake", data={})
    db.add(item)
    db.flush()
    attempt = Attempt(item_id=item.id, context="practice", response={}, score=score, feedback={})
    db.add(attempt)
    db.flush()
    return sess.apply_learning(db, s, graph, {"type": "practice", "topic_id": topic, "level": level}, item, attempt)


def test_a_session_learns_a_level_only_after_a_produced_answer(db, graph, no_concepts):
    s = StudySession(kind="daily", state={"queue": [], "history": []}, summary={})
    db.add(s)
    for _ in range(3):
        _practice(db, graph, s, "net-dns", 1, "mcq")
    assert not mastery.is_mastered(db.get(Mastery, ("net-dns", 1)))
    assert sess.practice_kinds(db, graph, {"type": "practice", "topic_id": "net-dns", "level": 1}) == ["short"]
    assert _practice(db, graph, s, "net-dns", 1, "short")["newly_mastered"]
    assert sess.practice_kinds(db, graph, {"type": "practice", "topic_id": "net-dns", "level": 1}) is None


def test_practice_far_from_the_line_keeps_its_usual_mix(db, graph):
    assert sess.practice_kinds(db, graph, {"type": "practice", "topic_id": "net-dns", "level": 1}) is None


# ---------------------------------------------------------------- levels learned before the rule


def _attempt(db, topic, level, kind, score):
    item = Item(topic_id=topic, level=level, kind=kind, prompt=f"q {id(object())}", model="fake", data={})
    db.add(item)
    db.flush()
    db.add(Attempt(item_id=item.id, context="practice", response={}, score=score, feedback={}))
    db.flush()


def test_the_backfill_reads_produced_answers_from_history_and_runs_once(db):
    mastery.infer_known(db, "py-loops", 2)
    mastery.infer_known(db, "net-dns", 1)
    _attempt(db, "py-loops", 2, "short", 1.0)
    _attempt(db, "net-dns", 1, "mcq", 1.0)
    assert scheduler.backfill_produced(db) == 2  # py-loops L1 and L2
    assert db.get(Mastery, ("py-loops", 1)).produced and not db.get(Mastery, ("net-dns", 1)).produced
    assert mastery.is_mastered(db.get(Mastery, ("net-dns", 1)))  # still learned: proved at its next review
    assert scheduler.backfill_produced(db) == 0


def test_a_learned_level_not_yet_produced_is_reviewed_with_a_produced_answer(db, graph):
    mastery.infer_known(db, "net-dns", 1)
    mastery.infer_known(db, "py-loops", 1)
    db.get(Mastery, ("py-loops", 1)).produced = True
    for topic in ("net-dns", "py-loops"):
        scheduler.ensure_unit(db, topic, 1).due = scheduler.now_utc()
    steps = {
        st["topic_id"]: st
        for st in sess.plan_daily(db, graph, new_topics=0, consume_recall=False)
        if st["type"] == "review"
    }
    assert steps["net-dns"]["kinds"] == ["short"] and steps["net-dns"]["prove"]
    assert "prove" not in steps["py-loops"]


# ---------------------------------------------------------------- tracing practice


def _traces(db, right, wrong):
    for score in [1.0] * right + [0.0] * wrong:
        _attempt(db, "py-values-types", 2, "predict_output", score)


def _tracing_steps(db, graph):
    return [st for st in sess.plan_daily(db, graph, new_topics=0, consume_recall=False) if st.get("drill") == "tracing"]


def test_tracing_that_keeps_going_wrong_gets_its_own_practice(db, graph):
    for topic in ("py-loops", "py-conditionals", "py-expressions"):
        mastery.infer_known(db, topic, 2)
        scheduler.ensure_unit(db, topic, 2)
    _traces(db, right=6, wrong=6)
    steps = _tracing_steps(db, graph)
    assert len(steps) == sess.TRACING_STEPS
    assert all(st["type"] == "review" and st["kinds"] == ["predict_output"] for st in steps)
    assert len({(st["topic_id"], st["level"]) for st in steps}) == sess.TRACING_STEPS


def test_no_tracing_practice_when_tracing_is_going_well_or_there_are_too_few_answers(db, graph):
    for topic in ("py-loops", "py-conditionals"):
        mastery.infer_known(db, topic, 2)
        scheduler.ensure_unit(db, topic, 2)
    _traces(db, right=4, wrong=4)  # too few to say
    assert _tracing_steps(db, graph) == []
    _traces(db, right=12, wrong=0)
    assert _tracing_steps(db, graph) == []


def test_tracing_accuracy_looks_at_the_latest_answers(db):
    old = datetime.now(UTC) - timedelta(days=10)
    for _ in range(20):
        item = Item(
            topic_id="py-loops", level=2, kind="predict_output", prompt=f"q {id(object())}", model="fake", data={}
        )
        db.add(item)
        db.flush()
        db.add(Attempt(item_id=item.id, context="practice", response={}, score=0.0, feedback={}, created_at=old))
    db.flush()
    _traces(db, right=sess.TRACING_WINDOW, wrong=0)
    assert sess.tracing_accuracy(db) == 1.0
