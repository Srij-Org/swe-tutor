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
    assert attempt_evidence(1.0, hints_used=2).score < 1.0
    assert attempt_evidence(1.0, confidence=1).weight < attempt_evidence(1.0, confidence=3).weight
    assert attempt_evidence(1.0, context="try_first").weight < attempt_evidence(1.0).weight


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
    pick = (lambda: rng.choice(diagnostic.acceptable(graph, state) or [None])) if any_acceptable else (
        lambda: diagnostic.choose_next(graph, state))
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
    now = scheduler.now_utc()
    unit = scheduler.ensure_unit(db, "py-loops", 3, now)
    assert scheduler._as_utc(unit.due) > now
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


def test_interleave_alternates_tracks(db, graph):
    now = scheduler.now_utc()
    units = [
        scheduler.ensure_unit(db, t, 1, now)
        for t in ["py-loops", "py-functions", "py-lists", "tool-shell", "tool-git-basics"]
    ]
    order = [graph.topics[u.topic_id].track_id for u in scheduler.interleave(units, graph)]
    assert order[:4] == ["python", "tooling", "python", "tooling"]
