"""Rules that keep you moving: recent evidence counts most, partly right is progress, one slip
doesn't unlearn a level, sessions don't loop, the frontier moves, and testing out."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from swe_tutor.db.models import Attempt, Item, Mastery, StudySession
from swe_tutor.engine import mastery, scheduler
from swe_tutor.engine import session as sess
from swe_tutor.engine.frontier import FrontierItem

W = mastery.DIRECT_WEIGHT


def _row(db, topic="py-loops", level=1):
    return db.get(Mastery, (topic, level))


def _answer(db, score, topic="py-loops", level=1):
    return mastery.record_direct(db, topic, level, mastery.Evidence(score, W))


def test_old_misses_fade_so_recent_success_counts(db):
    for _ in range(15):
        _answer(db, 0.0)
    for _ in range(20):
        _answer(db, 1.0)
    row = _row(db)
    assert row.alpha + row.beta - 2 <= mastery.EVIDENCE_CAP + 1e-9
    # Without the cap: 40 right-weight against 30 wrong would still be at 0.57.
    assert mastery.is_mastered(row)


def test_the_cap_keeps_the_mean():
    row = Mastery(
        topic_id="t", level=1, alpha=40.0, beta=14.0, direct_attempts=30, streak=0, inferred=False, lapsed=False
    )
    before = (row.alpha - 1) / (row.beta - 1)
    mastery._add(row, mastery.Evidence(0.5, 0.0))  # no new evidence: just the cap
    assert pytest.approx((row.alpha - 1) / (row.beta - 1)) == before


def test_partly_right_keeps_the_streak_and_a_learned_level(db):
    _answer(db, 1.0)
    _answer(db, 0.7)  # missed a point
    assert _row(db).streak == 1
    _answer(db, 1.0)
    _answer(db, 1.0)
    assert mastery.is_mastered(_row(db))
    for _ in range(5):
        _answer(db, 0.65)
    assert mastery.is_mastered(_row(db))  # partly right never pulls it down
    _answer(db, 0.3)
    assert _row(db).streak == 0


def test_one_slip_keeps_a_level_two_in_a_row_lose_it(db):
    for _ in range(3):
        _answer(db, 1.0)
    assert mastery.is_mastered(_row(db))
    _answer(db, 0.0)
    assert mastery.is_mastered(_row(db)) and _row(db).lapsed
    _answer(db, 1.0)
    assert not _row(db).lapsed  # put right: the slip is forgiven
    _answer(db, 0.0)
    _answer(db, 0.0)
    assert not mastery.is_mastered(_row(db)) and not _row(db).lapsed


def test_partly_right_adds_no_retest(db, graph, fake_llm):
    s = StudySession(kind="focus", state={"queue": [], "current": None, "history": []})
    db.add(s)
    db.flush()
    item = Item(topic_id="py-loops", level=1, kind="short", prompt="Q", data={})
    db.add(item)
    db.flush()
    step = {"type": "practice", "topic_id": "py-loops", "level": 1}
    sess._queue_retest(s, step, Attempt(item_id=item.id, score=0.7, dont_know=False, feedback={}))
    assert s.state["queue"] == []
    sess._queue_retest(s, step, Attempt(item_id=item.id, score=0.3, dont_know=False, feedback={}))
    assert [st["type"] for st in s.state["queue"]] == ["retest"]


def test_an_idea_is_asked_at_most_twice_in_a_session(db, graph, fake_llm):
    s = StudySession(
        kind="focus",
        state={
            "queue": [],
            "current": None,
            "history": [
                {"type": "review", "topic_id": "py-loops", "level": 1},
                {"type": "retest", "topic_id": "py-loops", "level": 1},
            ],
        },
    )
    db.add(s)
    db.flush()
    item = Item(topic_id="py-loops", level=1, kind="mcq", prompt="Q", data={})
    db.add(item)
    db.flush()
    sess._queue_retest(
        s,
        {"type": "practice", "topic_id": "py-loops", "level": 1},
        Attempt(item_id=item.id, score=0.0, dont_know=False, feedback={}),
    )
    assert s.state["queue"] == []


def test_every_session_starts_a_new_topic_early(graph):
    def f(tid, started):
        return FrontierItem(tid, 2 if started else 1, graph.topics[tid].track_id, 1.0, started)

    frontier = [
        f("py-running-code", True),
        f("tool-shell", True),
        f("net-internet-basics", True),
        f("tool-editor", False),
        f("math-vectors", False),
    ]
    picks = sess.pick_topics(graph, frontier, 3, minutes=30)
    assert [p.topic_id for p in picks][0] == "tool-editor"  # new first, so it comes early
    assert sum(not p.in_progress for p in picks) == 1
    full = sess.pick_topics(graph, frontier, 3)
    assert sum(not p.in_progress for p in full) == 2
    only_new = sess.pick_topics(graph, [f("tool-editor", False), f("math-vectors", False)], 3)
    assert len(only_new) == 2


def test_a_topic_deep_enough_to_unlock_others_stops_jumping_the_queue(db, graph):
    from swe_tutor.engine.frontier import compute_frontier

    # Started and at L2, which is what its dependents need: no more priority boost for L3.
    needed = max(e.required_level for e in graph.dependents["tool-shell"])
    edges = {"tool-shell": needed}
    boosted = {f.topic_id: f.priority for f in compute_frontier(graph, edges, {"tool-shell"})}
    plain = {f.topic_id: f.priority for f in compute_frontier(graph, edges, set())}
    assert boosted["tool-shell"] == plain["tool-shell"]


def test_sessions_left_open_overnight_are_ended(db, graph, fake_llm):
    old = StudySession(
        kind="daily",
        state={"queue": [], "current": None, "history": []},
        started_at=scheduler.now_utc() - timedelta(hours=20),
    )
    fresh = StudySession(kind="daily", state={"queue": [], "current": None, "history": []})
    db.add_all([old, fresh])
    db.flush()
    assert sess.end_stale(db) == 1
    assert old.ended_at is not None and fresh.ended_at is None


def test_writing_code_from_scratch_comes_every_other_day(db, graph, fake_llm):
    for lvl in (1, 2):
        mastery.infer_known(db, "py-running-code", lvl)
    stages = [st["stage"] for st in sess.coding_block(db, graph)]
    assert stages == ["predict", "modify", "make"]
    item = Item(topic_id="py-running-code", level=2, kind="code", prompt="Write it", data={})
    db.add(item)
    db.flush()
    db.add(Attempt(item_id=item.id, context="coding", score=1.0, response={}, feedback={}))
    db.flush()
    assert [st["stage"] for st in sess.coding_block(db, graph)] == ["predict", "modify"]


def _testout(db, graph, scores):
    s = sess.start_testout(db, "py-loops")
    results = []
    for score in scores:
        step = sess.current(db, s)
        assert step["type"] == "item" and step["context"] == "testout", step
        results.append(sess.submit(db, s, {"choice": 0 if score else 1}, 3, 20_000))
        sess.advance(db, s)
    return s, results


def test_testing_out_marks_the_levels_known(db, graph, fake_llm):
    target = graph.topics["py-loops"].target_level
    s, results = _testout(db, graph, [1, 1])
    assert results[0]["testout"]["passed"] is None and results[1]["testout"]["passed"] is True
    assert mastery.topic_edges(db).get("py-loops") == target
    assert all(db.get(scheduler.ReviewUnit, ("py-loops", lvl)) for lvl in range(1, target + 1))


def test_a_missed_test_out_leads_into_the_normal_block(db, graph, fake_llm):
    s, results = _testout(db, graph, [0])
    assert results[0]["testout"]["passed"] is False
    assert mastery.topic_edges(db).get("py-loops", 0) == 0
    queue = s.state["queue"]
    assert not any(st["type"] == "testout" for st in queue)
    assert {st["type"] for st in queue} >= {"lesson", "practice"}


def test_rescoring_history_credits_what_it_earns(db, graph, no_gates):
    from swe_tutor.engine import rescore

    item = Item(topic_id="py-loops", level=1, kind="short", prompt="Q", data={})
    db.add(item)
    db.flush()
    # Partly right, then right twice: learned under the current rules...
    for score in (1.0, 0.7, 1.0, 1.0):
        db.add(Attempt(item_id=item.id, context="practice", score=score, response={}, feedback={}))
    # ...while the record (old rules) says not yet; another topic is known from the diagnostic.
    db.add(
        Mastery(
            topic_id="py-loops", level=1, alpha=3.0, beta=3.0, direct_attempts=4, streak=0, inferred=False, lapsed=False
        )
    )
    mastery.infer_known(db, "py-conditionals", 2)
    db.flush()
    assert rescore.run_once(db, None) == [("py-loops", 1)]
    assert mastery.is_mastered(db.get(Mastery, ("py-loops", 1)))
    assert mastery.topic_edges(db)["py-conditionals"] == 2  # inferred knowledge untouched
    assert rescore.run_once(db, None) == []  # once


def test_the_whole_record_is_replayed_both_ways(db, graph, no_gates):
    """What a diagnostic inferred is replayed, so a slip after it is forgiven again once the
    answer that pushed it under no longer counts; a level the record doesn't earn is no longer
    learned (and says so on the Progress tab)."""
    from swe_tutor.db.models import ProgressEvent
    from swe_tutor.engine import rescore

    diag = StudySession(kind="diagnostic", state={"diagnostic": {"known": ["math-derivatives"], "probe_level": 2}})
    db.add(diag)
    q = Item(topic_id="math-derivatives", level=2, kind="mcq", prompt="d/dx?", data={})
    essay = Item(topic_id="math-derivatives", level=2, kind="short", prompt="Explain.", data={})
    printed = Item(topic_id="py-loops", level=1, kind="predict_output", prompt="Prints?", data={})
    db.add_all([q, essay, printed])
    db.flush()
    t0 = datetime.now(UTC) - timedelta(days=5)
    db.add(
        Attempt(
            item_id=q.id, context="diagnostic", session_id=diag.id, score=1.0, response={}, feedback={}, created_at=t0
        )
    )
    db.add(
        Attempt(item_id=q.id, context="review", score=0.0, response={}, feedback={}, created_at=t0 + timedelta(days=1))
    )
    db.add(
        Attempt(
            item_id=essay.id,
            context="review",
            score=0.3,
            response={},
            feedback={},
            discounted=True,
            created_at=t0 + timedelta(days=2),
        )
    )
    for i, score in enumerate((1.0, 0.0, 0.0, 1.0)):
        db.add(
            Attempt(
                item_id=printed.id,
                context="practice",
                score=score,
                response={},
                feedback={},
                created_at=t0 + timedelta(days=3, minutes=i),
            )
        )
    # The record: derivatives L2 lost to the essay; loops L1 learned (credited under older rules).
    db.add_all(
        [
            Mastery(
                topic_id="math-derivatives",
                level=2,
                alpha=3.0,
                beta=2.0,
                direct_attempts=3,
                streak=0,
                inferred=False,
                lapsed=False,
            ),
            Mastery(
                topic_id="py-loops",
                level=1,
                alpha=9.0,
                beta=2.0,
                direct_attempts=4,
                streak=1,
                inferred=False,
                lapsed=False,
            ),
        ]
    )
    db.flush()
    rescore.run_once(db, None)
    assert mastery.is_mastered(_row(db, "math-derivatives", 2))
    assert not mastery.is_mastered(_row(db, "py-loops", 1))
    kinds = {(e.topic_id, e.level): e.kind for e in db.scalars(select(ProgressEvent))}
    assert kinds[("math-derivatives", 2)] == "learned" and kinds[("py-loops", 1)] == "lost"


def test_maths_essays_are_discounted_retired_and_never_count(db, graph, no_gates):
    from swe_tutor.db.settings_store import get_setting, set_setting
    from swe_tutor.engine import rescore, stats
    from swe_tutor.vault import notes

    essay = Item(topic_id="math-derivatives", level=2, kind="short", prompt="Explain the chain rule.", data={})
    mcq = Item(topic_id="math-derivatives", level=2, kind="mcq", prompt="d/dx sin(x^2)?", data={})
    stock = Item(topic_id="math-vectors", level=2, kind="short", prompt="Explain norms.", data={})
    elsewhere = Item(topic_id="py-loops", level=1, kind="short", prompt="Explain loops.", data={})
    db.add_all([essay, mcq, stock, elsewhere])
    db.flush()
    misses = [
        Attempt(item_id=essay.id, context="review", score=0.4, response={}, feedback={"misconceptions": ["wording"]})
        for _ in range(4)
    ]
    rights = [Attempt(item_id=mcq.id, context="practice", score=1.0, response={}, feedback={}) for _ in range(3)]
    loop_miss = Attempt(item_id=elsewhere.id, context="practice", score=0.3, response={}, feedback={})
    db.add_all([*misses, *rights, loop_miss])
    db.flush()
    set_setting(
        db,
        "follow_ups",
        [
            {
                "attempt_id": misses[0].id,
                "topic_id": "math-derivatives",
                "level": 2,
                "reason": "mistake",
                "due": "2026-01-01T00:00:00+00:00",
            }
        ],
    )
    # The record before: dragged down by the essays.
    db.add(
        Mastery(
            topic_id="math-derivatives",
            level=2,
            alpha=4.0,
            beta=5.0,
            direct_attempts=7,
            streak=0,
            inferred=False,
            lapsed=False,
        )
    )
    db.flush()
    rescore.run_once(db, None)
    assert all(a.discounted for a in misses) and not loop_miss.discounted and not any(a.discounted for a in rights)
    assert essay.retired and stock.retired and not elsewhere.retired
    assert mastery.is_mastered(db.get(Mastery, ("math-derivatives", 2)))  # the three right answers stand
    assert get_setting(db, "follow_ups") == []
    assert {m.attempt.item_id for m in notes.find_mistakes(db)} == {elsewhere.id}
    assert all(not a.discounted for a in stats._scored(list(db.scalars(select(Attempt)))))


def test_no_explain_step_after_mastering(db, graph, fake_llm):
    s = StudySession(kind="focus", state={"queue": [], "current": None, "history": [], "practice_counts": {}})
    db.add(s)
    db.flush()
    sess._after_practice(db, s, graph, "math-derivatives", 2, True)
    sess._after_practice(db, s, graph, "py-loops", 2, True)
    assert not any(st["type"] == "explain" for st in s.state["queue"])


def test_answers_marked_wrong_by_a_faulty_key_are_put_right(db, graph):
    from swe_tutor.db.models import ReviewLog
    from swe_tutor.db.settings_store import get_setting, set_setting
    from swe_tutor.engine import rescore, scheduler

    working = "At t=1, u=4. du/dt=3, dv/du=2u=8, ds/dv=5. Product: 3*8*5 = 120."
    item = Item(
        topic_id="math-derivatives",
        level=2,
        kind="numeric",
        prompt="ds/dt at t = 1?",
        data={"expected_output": "240", "reference_answer": working, "explanation": "3 * 8 * 5 = 120."},
    )
    unsure = Item(
        topic_id="math-vectors",
        level=1,
        kind="numeric",
        prompt="?",
        data={"expected_output": "-11", "reference_answer": "Sum = -14.", "explanation": "No number."},
    )
    printed = Item(
        topic_id="tool-shell",
        level=2,
        kind="predict_output",
        prompt="What does it print?",
        data={"expected_output": "gamma\ndelta"},
    )
    db.add_all([item, unsure, printed])
    db.flush()
    then = datetime.now(UTC) - timedelta(days=3)
    unit = scheduler.ensure_unit(db, "math-derivatives", 2, when=then)
    s = StudySession(kind="daily", state={"queue": [], "current": None, "history": [], "requeued": []})
    db.add(s)
    db.flush()
    miss = Attempt(
        item_id=item.id,
        context="review",
        score=0.0,
        confidence=4,
        response={"text": "120"},
        feedback={"verdict": "incorrect"},
        session_id=s.id,
        duration_ms=30_000,
    )
    explained = Attempt(
        item_id=printed.id,
        context="practice",
        score=0.5,
        confidence=3,
        response={"output": "gamma\ndelta\n\nthis is because > overwrites and >> appends"},
        feedback={},
    )
    db.add_all([miss, explained])
    db.flush()
    scheduler.review(db, unit, scheduler.Rating.Again, when=miss.created_at)
    s.state = {
        **s.state,
        "requeued": ["math-derivatives:2"],
        "queue": [
            {"type": "review", "topic_id": "math-derivatives", "level": 2},
            {"type": "retest", "topic_id": "math-derivatives", "level": 2, "of": miss.id},
        ],
    }
    set_setting(
        db,
        "follow_ups",
        [
            {
                "attempt_id": miss.id,
                "topic_id": "math-derivatives",
                "level": 2,
                "reason": "mistake",
                "due": "2026-01-01T00:00:00+00:00",
            }
        ],
    )
    db.flush()
    rescore.run_once(db, None)
    assert item.data["expected_output"] == "120" and miss.score == 1.0 and explained.score == 1.0
    assert unsure.retired  # its explanation doesn't back the working: not trusted either way
    ratings = [r.rating for r in db.scalars(select(ReviewLog).where(ReviewLog.topic_id == "math-derivatives"))]
    assert scheduler.Rating.Again not in ratings and unit.lapses == 0  # the review counts as passed
    assert s.state["queue"] == [] and s.state["requeued"] == []  # no re-ask, no re-test
    assert get_setting(db, "follow_ups") == []


def test_output_questions_that_contradict_their_model_answer_are_retired_and_remarked(db, graph):
    """The stored output came from running the code as a script, though the question asked about
    importing it: the model answer says "A", the marking key "A, B"."""
    from swe_tutor.db.settings_store import set_setting
    from swe_tutor.engine import rescore

    def question(expected, reference):
        item = Item(topic_id="py-modules", level=1, kind="predict_output", prompt="Prints?",
                    data={"expected_output": expected, "reference_answer": reference})
        db.add(item)
        db.flush()
        return item

    def answer(item, output, score, **kw):
        a = Attempt(item_id=item.id, context="check", score=score, response={"output": output},
                    feedback={"verdict": "incorrect", "expected_output": item.data["expected_output"]}, **kw)
        db.add(a)
        return a

    bad = question("A\nB\n", "```text\nA\n```")
    fine = [question("A\nB\n", "A\nB"), question("3\n", "The loop runs three times."), question("3\n", ""),
            question("3\n", "3\n\nbecause the loop body runs three times")]
    right, wrong, unknown = answer(bad, "A ", 0.25), answer(bad, "B", 0.25), answer(bad, "", 0.0, dont_know=True)
    other = answer(fine[0], "A", 0.25)
    db.add(Mastery(topic_id="py-modules", level=1, alpha=1.0, beta=4.0, direct_attempts=4, streak=0,
                   inferred=False, lapsed=False))
    db.flush()
    set_setting(db, "rescore_version", 8)
    rescore.run_once(db, None)

    assert bad.retired and not any(i.retired for i in fine)
    assert right.score == 1.0
    assert right.feedback["verdict"] == "correct" and right.feedback["expected_output"] == "A"
    assert (wrong.score, unknown.score, other.score) == (0.5, 0.0, 0.5)  # half the lines (version 10)
    assert mastery.mean(_row(db, "py-modules", 1)) > 0.2
    assert rescore.fix_contradicting_outputs(db) == []  # nothing left to change


def test_past_output_answers_are_marked_again_value_by_value(db, graph):
    """1 for 1.0 scored nothing and set off a miss: marked again, it's partly right and the miss is
    undone. A wrong value stays a miss, and nothing is ever marked down."""
    from swe_tutor.db.models import ReviewLog
    from swe_tutor.db.settings_store import get_setting, set_setting
    from swe_tutor.engine import rescore, scheduler

    item = Item(topic_id="py-loops", level=1, kind="predict_output", prompt="Prints?", data={"expected_output": "1.0\n"})
    pair = Item(topic_id="py-loops", level=1, kind="predict_output", prompt="Prints?", data={"expected_output": "a\nb\n"})
    db.add_all([item, pair])
    db.flush()

    def answer(output, score, of=item, **kw):
        a = Attempt(item_id=of.id, score=score, response={"output": output}, confidence=3,
                    feedback={"verdict": "incorrect"}, **{"context": "practice", **kw})
        db.add(a)
        db.flush()
        return a

    then = datetime.now(UTC) - timedelta(days=3)
    unit = scheduler.ensure_unit(db, "py-loops", 1, when=then)
    slip = answer("1", 0.0, context="review")
    scheduler.review(db, unit, scheduler.Rating.Again, when=slip.created_at)
    trailing, share = answer("a \nb", 0.5, of=pair), answer("a\nc", 0.25, of=pair)
    wrong, kind = answer("2", 0.0), answer("2", 0.7)
    unknown, erased = answer("", 0.0, dont_know=True), answer("1", 0.0, discounted=True)
    set_setting(db, "follow_ups", [{"attempt_id": a.id, "topic_id": "py-loops", "level": 1, "reason": "mistake",
                                    "due": "2026-01-01T00:00:00+00:00"} for a in (slip, share)])
    db.add(Mastery(topic_id="py-loops", level=1, alpha=1.0, beta=9.0, direct_attempts=4, streak=0,
                   inferred=False, lapsed=False))
    db.flush()
    set_setting(db, "rescore_version", 9)
    rescore.run_once(db, None)

    assert slip.score == 0.75 and slip.feedback["verdict"] == "partially_correct" and slip.feedback["output_note"]
    assert trailing.score == 1.0 and (share.score, share.feedback["verdict"]) == (0.5, "incorrect")
    assert (wrong.score, kind.score, unknown.score, erased.score) == (0.0, 0.7, 0.0, 0.0)
    rating = db.scalar(select(ReviewLog.rating).where(ReviewLog.topic_id == "py-loops", ReviewLog.implicit.is_(False))
                       .order_by(ReviewLog.id.desc()))
    assert rating == scheduler.Rating.Hard and unit.lapses == 0  # the review counts as remembered
    assert [e["attempt_id"] for e in get_setting(db, "follow_ups")] == [share.id]  # a miss keeps its re-test
    assert mastery.mean(_row(db, "py-loops", 1)) > 0.1
    assert rescore.remark_outputs(db) == []  # nothing left to change
