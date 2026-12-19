import copy
import random
from datetime import timedelta

from swe_tutor.engine import diagnostic, frontier, mastery, scheduler
from swe_tutor.engine.mastery import Evidence, attempt_evidence


def _master(db, topic_id, up_to):
    mastery.infer_known(db, topic_id, up_to)


# ---------------------------------------------------------------- mastery


def test_two_clean_successes_master_a_level(db):
    ev = attempt_evidence(1.0, confidence=3)
    mastery.record_direct(db, "py-loops", 2, ev)
    assert not mastery.is_mastered(db.get(mastery.Mastery, ("py-loops", 2)))
    mastery.record_direct(db, "py-loops", 2, ev)
    assert mastery.is_mastered(db.get(mastery.Mastery, ("py-loops", 2)))


def test_three_correct_in_a_row_master_a_level_whatever_came_before(db):
    """Misses from before it clicked don't keep you practising (Beta alone would need ~20 more)."""
    for score in [0.0, 0.1, 0.3, 0.0, 0.2, 0.0, 0.4, 0.0]:
        mastery.record_direct(db, "tool-shell", 2, attempt_evidence(score, confidence=3))
    row = db.get(mastery.Mastery, ("tool-shell", 2))
    for score in [0.9, 0.85]:
        mastery.record_direct(db, "tool-shell", 2, attempt_evidence(score, confidence=3))
    assert row.streak == 2 and not mastery.is_mastered(row)
    mastery.record_direct(db, "tool-shell", 2, attempt_evidence(1.0, confidence=3))
    assert row.streak == 3 and mastery.is_mastered(row)
    assert mastery.mean(row) >= 5 / 6 - 1e-9


def test_a_miss_restarts_the_streak(db):
    for score in [0.0, 0.0, 0.0, 1.0, 1.0, 0.5, 1.0, 1.0]:
        mastery.record_direct(db, "tool-shell", 2, attempt_evidence(score, confidence=3))
    row = db.get(mastery.Mastery, ("tool-shell", 2))
    assert row.streak == 2 and not mastery.is_mastered(row)
    # "I don't know" and seeing the solution first aren't correct answers either.
    mastery.record_direct(db, "tool-shell", 2, attempt_evidence(1.0, dont_know=True))
    assert row.streak == 0
    mastery.record_direct(db, "tool-shell", 2, attempt_evidence(1.0, assisted=True))
    assert row.streak == 0


def test_failure_does_not_propagate_to_lower_levels(db):
    mastery.record_direct(db, "py-loops", 3, attempt_evidence(0.0))
    assert db.get(mastery.Mastery, ("py-loops", 1)) is None


def test_success_credits_lower_levels(db):
    mastery.record_direct(db, "py-loops", 3, attempt_evidence(1.0))
    low = db.get(mastery.Mastery, ("py-loops", 1))
    assert low is not None and mastery.mean(low) > 0.5


def test_evidence_modifiers():
    assert attempt_evidence(1.0, dont_know=True).score == 0.0
    assert attempt_evidence(1.0, assisted=True).score <= 0.3
    assert attempt_evidence(1.0, hints_used=2).weight < attempt_evidence(1.0).weight
    assert attempt_evidence(1.0, confidence=1).weight < attempt_evidence(1.0, confidence=3).weight
    assert attempt_evidence(1.0, context="try_first").weight < attempt_evidence(1.0).weight


def test_dont_know_never_counts_more_than_a_wrong_answer():
    # Before the lesson (try-first) and in a lesson's checks a miss weighs less: so does "I don't know".
    for context in ("practice", "review", "try_first", "check"):
        assert (
            attempt_evidence(0.0, dont_know=True, context=context).weight
            < attempt_evidence(0.0, context=context).weight
        )
    assert attempt_evidence(0.0, dont_know=True).weight == attempt_evidence(0.0).weight * 0.75


def test_inferred_mastery_can_be_overturned(db):
    _master(db, "py-functions", 3)
    assert mastery.is_mastered(db.get(mastery.Mastery, ("py-functions", 3)))
    for _ in range(2):
        mastery.record_direct(db, "py-functions", 3, attempt_evidence(0.0))
    assert not mastery.is_mastered(db.get(mastery.Mastery, ("py-functions", 3)))


def test_edge_level_requires_contiguous_levels(db):
    _master(db, "py-loops", 2)
    # Level 4 mastered but level 3 never seen: the edge stays at 2.
    db.add(mastery.Mastery(topic_id="py-loops", level=4, alpha=9.0, beta=1.0, direct_attempts=4))
    db.flush()
    assert mastery.topic_edges(db)["py-loops"] == 2


def test_high_level_success_credits_level_below(db):
    _master(db, "py-loops", 2)
    mastery.record_direct(db, "py-loops", 4, Evidence(1.0, 10))
    assert mastery.topic_edges(db)["py-loops"] == 4


# ---------------------------------------------------------------- frontier


def test_new_learner_frontier_contains_only_roots(db, graph):
    items = frontier.compute_frontier(graph, {})
    ids = {i.topic_id for i in items}
    assert "py-running-code" in ids
    assert "py-functions" not in ids
    for i in items:
        assert not graph.prereqs.get(i.topic_id), f"{i.topic_id} has prerequisites"


def test_frontier_unlocks_after_prereqs_mastered(db, graph):
    for t in ["py-running-code", "py-values-types", "py-expressions", "py-conditionals"]:
        _master(db, t, 3)
    edges = mastery.topic_edges(db)
    ids = {i.topic_id for i in frontier.compute_frontier(graph, edges)}
    assert "py-loops" in ids and "py-strings" in ids
    assert "py-running-code" not in ids  # already at target level
    assert "py-functions" not in ids  # needs py-loops first


def test_pick_spaced_avoids_directly_related_topics(graph):
    items = [
        frontier.FrontierItem("py-loops", 1, "python", 3.0, False),
        frontier.FrontierItem("py-functions", 1, "python", 2.0, False),
        frontier.FrontierItem("tool-shell", 1, "tooling", 1.0, False),
    ]
    picked = frontier.pick_spaced(graph, items, 2)
    assert [p.topic_id for p in picked] == ["py-loops", "tool-shell"]


# ---------------------------------------------------------------- diagnostic


def _simulate(graph, track_id, hidden_known, noise, rng, any_acceptable=False):
    state = diagnostic.new_state(graph, track_id, {})
    # any_acceptable: ask a random near-best topic, as when only that one's question is written yet.
    pick = (
        (lambda: rng.choice(diagnostic.acceptable(graph, state) or [None]))
        if any_acceptable
        else (lambda: diagnostic.choose_next(graph, state))
    )
    while (topic := pick()) is not None:
        correct = topic in hidden_known
        if rng.random() < noise:
            correct = not correct
        diagnostic.record_result(graph, state, topic, correct)
    return state


def _downward_closed_sample(graph, track_id, rng):
    """A plausible learner: knows some topics and, necessarily, all their prerequisites."""
    topics = graph.track_topics(track_id)
    seeds = rng.sample(topics, k=rng.randint(0, len(topics) // 2))
    known = set()
    for s in seeds:
        known |= {s} | (graph.ancestors(s) & set(topics))
    return known


def test_diagnostic_recovers_simulated_learners(graph):
    rng = random.Random(42)
    for track_id in ["python", "dsa", "databases", "ai-eng"]:
        topics = graph.track_topics(track_id)
        accuracies, lengths = [], []
        for _ in range(40):
            hidden = _downward_closed_sample(graph, track_id, rng)
            state = _simulate(graph, track_id, hidden, noise=0.0, rng=rng)
            known = set(state["known"]) & set(topics)
            correct = sum((t in known) == (t in hidden) for t in topics)
            accuracies.append(correct / len(topics))
            lengths.append(len(state["asked"]))
        assert min(accuracies) >= 0.9, (track_id, min(accuracies))
        assert max(lengths) <= 25, (track_id, max(lengths))
        assert sum(lengths) / len(lengths) < len(topics), (track_id, lengths)


def test_diagnostic_with_noise_stays_mostly_accurate(graph):
    rng = random.Random(7)
    topics = graph.track_topics("python")
    accs = []
    for _ in range(60):
        hidden = _downward_closed_sample(graph, "python", rng)
        state = _simulate(graph, "python", hidden, noise=0.05, rng=rng)
        known = set(state["known"]) & set(topics)
        accs.append(sum((t in known) == (t in hidden) for t in topics) / len(topics))
    assert sum(accs) / len(accs) >= 0.9


def test_asking_near_best_topics_stays_accurate(graph):
    rng = random.Random(11)
    for track_id in ["python", "dsa", "databases", "ai-eng"]:
        topics = graph.track_topics(track_id)
        accuracies, lengths = [], []
        for _ in range(40):
            hidden = _downward_closed_sample(graph, track_id, rng)
            state = _simulate(graph, track_id, hidden, noise=0.0, rng=rng, any_acceptable=True)
            known = set(state["known"]) & set(topics)
            accuracies.append(sum((t in known) == (t in hidden) for t in topics) / len(topics))
            lengths.append(len(state["asked"]))
        assert min(accuracies) >= 0.9, (track_id, min(accuracies))
        assert max(lengths) <= 25, (track_id, max(lengths))


def test_likely_next_follows_both_answers(graph):
    state = diagnostic.new_state(graph, "python", {})
    near = diagnostic.likely_next(graph, state, depth=2)
    first = diagnostic.choose_next(graph, state)
    children = []
    for correct in (True, False):
        branch = copy.deepcopy(state)
        diagnostic.record_result(graph, branch, first, correct)
        children.append(diagnostic.choose_next(graph, branch))
    assert near[0] == first and set(near[1:]) == {c for c in children if c}
    assert state["asked"] == [], "simulating must not change the real state"


def test_correct_answer_infers_ancestors(graph):
    state = diagnostic.new_state(graph, "python", {})
    inferred = diagnostic.record_result(graph, state, "py-functions", True)
    inferred_topics = {t for t, _ in inferred}
    assert {"py-functions", "py-loops", "py-running-code"} <= inferred_topics


# ---------------------------------------------------------------- scheduler


def test_review_unit_lifecycle_and_knockout(db, graph):
    from fsrs import Rating

    now = scheduler.now_utc()
    unit = scheduler.ensure_unit(db, "py-loops", 3, now)
    assert scheduler._as_utc(unit.due) > now
    scheduler.review(db, unit, Rating.Good, now)  # its own spaced review confirms it
    # Make it due tomorrow; working on a dependent topic should knock it out.
    unit.due = now + timedelta(days=1)
    edge = next(e for e in graph.prereqs["py-functions"] if e.prereq_id == "py-loops")
    assert edge.weight >= scheduler.KNOCKOUT_MIN_WEIGHT
    done = scheduler.knock_out_prerequisites(db, graph, "py-functions", now)
    assert ("py-loops", 3) in done
    assert unit.implicit_reps == 1
    assert scheduler._as_utc(unit.due) > now + timedelta(days=1)


def test_rating_mapping():
    from fsrs import Rating

    r = scheduler.rating_for
    assert r(0.3, confidence=4, hints_used=0, assisted=False, slow=False) == Rating.Again
    assert r(1.0, confidence=3, hints_used=0, assisted=True, slow=False) == Rating.Again
    assert r(0.9, confidence=2, hints_used=0, assisted=False, slow=False) == Rating.Hard
    assert r(1.0, confidence=4, hints_used=0, assisted=False, slow=False) == Rating.Easy
    assert r(1.0, confidence=3, hints_used=0, assisted=False, slow=False) == Rating.Good
    # One meaning of right: 0.8 is right everywhere, for reviews as on screen.
    assert r(0.8, confidence=3, hints_used=0, assisted=False, slow=False) == Rating.Good
    assert r(0.7, confidence=3, hints_used=0, assisted=False, slow=False) == Rating.Hard
    from swe_tutor.llm.grade import _verdict

    assert _verdict(0.8) == "correct" and _verdict(0.7) == "partially_correct"
    # Partly right on screen is the engine's partly right: below 0.6 it's scheduled as forgotten.
    assert _verdict(0.6) == "partially_correct" and _verdict(0.5) == "incorrect"
    assert r(0.5, confidence=3, hints_used=0, assisted=False, slow=False) == Rating.Again


def test_a_topic_is_reviewed_once_at_its_highest_due_level(db, graph):
    from fsrs import Rating

    now = scheduler.now_utc()
    units = {level: scheduler.ensure_unit(db, "py-loops", level, now) for level in (1, 2)}
    scheduler.review(db, units[1], Rating.Good, now)  # L1 confirmed by its own review
    for unit in units.values():
        unit.due = now - timedelta(hours=1)
    scheduler.ensure_unit(db, "tool-shell", 1, now).due = now - timedelta(hours=2)
    due = [(u.topic_id, u.level) for u in scheduler.due_units(db, now)]
    assert due == [("tool-shell", 1), ("py-loops", 2)]
    # Passing the L2 review reviews L1 too.
    scheduler.review(db, units[2], Rating.Good, now)
    done = scheduler.knock_out_prerequisites(db, graph, "py-loops", now, level=2)
    assert ("py-loops", 1) in done
    assert [(u.topic_id, u.level) for u in scheduler.due_units(db, now)] == [("tool-shell", 1)]


def test_every_learned_level_gets_a_review_schedule(db):
    from swe_tutor.db.models import ReviewUnit

    db.add(mastery.Mastery(topic_id="tool-shell", level=2, alpha=45.0, beta=9.0, direct_attempts=37, streak=8))
    db.add(mastery.Mastery(topic_id="py-loops", level=1, alpha=2.0, beta=2.0, direct_attempts=2, streak=0))
    db.flush()
    assert scheduler.ensure_units_for_learned(db) == [("tool-shell", 2)]
    assert db.get(ReviewUnit, ("tool-shell", 2)) is not None and db.get(ReviewUnit, ("py-loops", 1)) is None
    assert scheduler.ensure_units_for_learned(db) == []


def test_interleave_alternates_tracks(db, graph):
    now = scheduler.now_utc()
    units = [
        scheduler.ensure_unit(db, t, 1, now)
        for t in ["py-loops", "py-functions", "py-lists", "tool-shell", "tool-git-basics"]
    ]
    order = [graph.topics[u.topic_id].track_id for u in scheduler.interleave(units, graph)]
    assert order[:4] == ["python", "tooling", "python", "tooling"]


def test_programming_questions_read_before_write():
    from swe_tutor.llm.generate import kinds_for, kinds_for_step

    assert kinds_for("python", 1)[0] == "predict_output"  # tracing from the start
    assert "code" in kinds_for("python", 2) and kinds_for("python", 2)[0] == "parsons"
    assert kinds_for_step("python", "pretest", 1) == ["mcq", "short"]
    assert "numeric" in kinds_for("maths", 1) and kinds_for("maths", 2)[0] == "numeric"
    assert "modify" in kinds_for("python", 2) and "fix" in kinds_for("python", 3)
    assert kinds_for("tooling", 2)[0] == "shell"
    # Reviews are quick: no long write-ups or programs.
    assert set(kinds_for_step("backend", "review", 4)) <= {"mcq", "short", "predict_output", "parsons", "numeric"}
    assert "scenario" not in kinds_for_step("networking", "review", 3)


def test_written_answers_are_scored_point_by_point():
    from swe_tutor.llm.grade import rubric_score
    from swe_tutor.llm.schemas import RubricGrade, RubricPoint

    def graded(*met, misconceptions=(), score=0.5):
        return RubricGrade(
            score=score,
            verdict="correct",
            feedback="",
            rubric_hits=[],
            missing=[],
            misconceptions=list(misconceptions),
            points=[RubricPoint(point=f"p{i}", met=m, note="") for i, m in enumerate(met)],
        )

    assert rubric_score(graded("yes", "yes", "partly", "no")) == 0.625
    assert rubric_score(graded("yes", "yes")) == 1.0
    # Covering every point but also saying something wrong isn't right.
    assert rubric_score(graded("yes", "yes", misconceptions=["indexes compress the table"])) == 0.7
    assert rubric_score(graded(score=0.9)) == 0.9  # no rubric: Claude's own score


def test_a_point_mostly_met_still_counts_as_right():
    """On a two-point rubric a real gap in one point is partly right, but the idea with only a detail
    missing is right: the same slip shouldn't count differently because the rubric is short."""
    from swe_tutor.engine.mastery import CORRECT_SCORE, is_partly_right
    from swe_tutor.llm.grade import MISCONCEPTION_CAP, rubric_score
    from swe_tutor.llm.schemas import RubricGrade, RubricPoint

    def graded(*met, misconceptions=()):
        return RubricGrade(
            score=0.0,
            verdict="correct",
            feedback="",
            rubric_hits=[],
            missing=[],
            misconceptions=list(misconceptions),
            points=[RubricPoint(point=f"p{i}", met=m, note="") for i, m in enumerate(met)],
        )

    assert rubric_score(graded("yes", "mostly")) >= CORRECT_SCORE
    assert rubric_score(graded("mostly", "mostly")) >= CORRECT_SCORE
    assert is_partly_right(rubric_score(graded("yes", "partly")))
    assert rubric_score(graded("mostly", "partly")) < CORRECT_SCORE
    assert rubric_score(graded("yes", "mostly", misconceptions=["wrong"])) == MISCONCEPTION_CAP


def test_reviews_are_logged_and_the_scheduler_fits_to_them(db, monkeypatch):
    import sys
    import types

    from fsrs import Rating

    from swe_tutor.db.models import ReviewLog
    from swe_tutor.db.settings_store import get_setting

    now = scheduler.now_utc()
    unit = scheduler.ensure_unit(db, "py-loops", 1, now)
    scheduler.review(db, unit, Rating.Hard, now + timedelta(days=2))
    scheduler.review(db, unit, Rating.Good, now + timedelta(days=3), implicit=True)
    assert [(r.rating, r.implicit) for r in db.query(ReviewLog).order_by(ReviewLog.id)] == [
        (3, False),
        (2, False),
        (3, True),
    ]
    assert scheduler.fit_parameters(db) is None  # far too few reviews to beat the defaults

    from fsrs import Scheduler

    fitted = [0.25, *list(Scheduler().parameters)[1:]]  # the defaults, but remembering a first "Again" longer

    class FakeOptimizer:
        def __init__(self, logs):
            assert all(not getattr(log, "implicit", False) for log in logs)

        def compute_optimal_parameters(self):
            return fitted

    monkeypatch.setitem(sys.modules, "fsrs.optimizer", types.SimpleNamespace(Optimizer=FakeOptimizer))
    for i in range(scheduler.MIN_REVIEWS_TO_FIT + 2):
        db.add(ReviewLog(topic_id="py-loops", level=1, rating=3, implicit=False, reviewed_at=now + timedelta(days=i)))
    db.flush()
    try:
        assert scheduler.fit_parameters(db) == fitted
        assert get_setting(db, "fsrs_parameters") == fitted
        assert list(scheduler._scheduler.parameters) == fitted
        assert scheduler.fit_parameters(db) is None  # not again until REFIT_AFTER more reviews
    finally:
        scheduler.use_parameters(None)


def test_a_level_is_confirmed_by_its_first_spaced_review(db, graph):
    from fsrs import Rating

    now = scheduler.now_utc()
    unit = scheduler.ensure_unit(db, "py-loops", 1, now)
    assert not scheduler.confirmed(unit)  # learned, but only just
    scheduler.review(db, unit, Rating.Again, now + timedelta(days=2))
    assert not scheduler.confirmed(unit)  # forgotten: still not confirmed
    scheduler.review(db, unit, Rating.Good, now + timedelta(days=3))
    assert scheduler.confirmed(unit)


def test_implicit_credit_alone_never_confirms_a_level(db, graph):
    """Credit from a right answer elsewhere reschedules a level, but only a spaced review of the
    level itself shows it held up."""
    from fsrs import Rating

    now = scheduler.now_utc()
    unit = scheduler.ensure_unit(db, "py-loops", 1, now)
    scheduler.review(db, unit, Rating.Good, now + timedelta(days=2), implicit=True)
    assert unit.implicit_reps == 1
    assert not scheduler.confirmed(unit)


def test_an_unconfirmed_level_keeps_its_first_real_review(db, graph):
    """A free 'Good' from a dependent topic or a higher level would push the level's first spaced
    review further away; until that review has happened, it isn't given."""
    from fsrs import Rating

    now = scheduler.now_utc()
    prereq = scheduler.ensure_unit(db, "py-loops", 3, now)
    due = now + timedelta(days=1)
    prereq.due = due
    assert scheduler.knock_out_prerequisites(db, graph, "py-functions", now) == []
    assert prereq.implicit_reps == 0 and scheduler._as_utc(prereq.due) == due
    # The same for a topic's own lower level: a passed L2 review leaves L1 its own first review.
    units = {level: scheduler.ensure_unit(db, "tool-shell", level, now) for level in (1, 2)}
    for u in units.values():
        u.due = now - timedelta(hours=1)
    scheduler.review(db, units[2], Rating.Good, now)
    assert scheduler.knock_out_prerequisites(db, graph, "tool-shell", now, level=2) == []
    assert ("tool-shell", 1) in [(u.topic_id, u.level) for u in scheduler.due_units(db, now)]


def test_levels_confirmed_only_by_implicit_credit_are_unconfirmed_once(db, graph):
    from fsrs import Rating

    from swe_tutor.db.models import ProgressEvent
    from swe_tutor.engine import stats

    now = scheduler.now_utc()
    # Confirmed under the old rule by implicit credit alone (with the event that recorded it).
    implicit = scheduler.ensure_unit(db, "py-loops", 1, now)
    implicit.implicit_reps = 1
    db.add(ProgressEvent(topic_id="py-loops", level=1, kind="confirmed"))
    # Confirmed by its own spaced review: stays confirmed.
    real = scheduler.ensure_unit(db, "tool-shell", 1, now)
    scheduler.review(db, real, Rating.Good, now + timedelta(days=3))
    # Implicit credit but never confirmed: nothing to undo.
    scheduler.ensure_unit(db, "py-functions", 1, now).implicit_reps = 1
    db.flush()
    assert scheduler.reconcile_confirmed(db) == [("py-loops", 1)]
    assert scheduler.reconcile_confirmed(db) == []  # once per rule
    assert [e.kind for e in db.query(ProgressEvent).filter_by(topic_id="py-loops")] == ["confirmed", "unconfirmed"]
    assert stats.progress(db, graph)["hero"]["confirmed"] == 1
    # Its next passed review confirms it again.
    scheduler.review(db, implicit, Rating.Good, now + timedelta(days=4))
    assert scheduler.confirmed(implicit)
    assert stats.progress(db, graph)["hero"]["confirmed"] == 2


def test_fsrs_is_fitted_only_on_reviews_its_optimizer_learns_from(db, monkeypatch):
    """py-fsrs learns only from reviews a day or more after the card's previous one, and below 512
    of those it hands back its defaults: same-day repeats don't count, and defaults are never kept
    as if they were yours."""
    import sys
    import types

    from fsrs import Scheduler

    from swe_tutor.db.models import ReviewLog
    from swe_tutor.db.settings_store import get_setting

    now = scheduler.now_utc()
    for i in range(scheduler.MIN_REVIEWS_TO_FIT + 10):  # many reviews, all on one day
        db.add(
            ReviewLog(topic_id="py-loops", level=1, rating=3, implicit=False, reviewed_at=now + timedelta(minutes=i))
        )
    db.flush()
    assert scheduler.spaced_reviews(list(db.query(ReviewLog))) == 0
    assert scheduler.fit_parameters(db) is None

    class DefaultsOptimizer:
        def __init__(self, logs):
            pass

        def compute_optimal_parameters(self):
            return list(Scheduler().parameters)

    monkeypatch.setitem(sys.modules, "fsrs.optimizer", types.SimpleNamespace(Optimizer=DefaultsOptimizer))
    for i in range(scheduler.MIN_REVIEWS_TO_FIT + 2):
        db.add(ReviewLog(topic_id="tool-shell", level=1, rating=3, implicit=False, reviewed_at=now + timedelta(days=i)))
    db.flush()
    assert scheduler.fit_parameters(db) is None
    assert get_setting(db, "fsrs_parameters") is None
