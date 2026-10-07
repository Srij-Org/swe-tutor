"""Session flow tests with Claude replaced by a deterministic fake."""

from swe_tutor.db.models import Explanation, Item, ReviewUnit
from swe_tutor.engine import mastery, scheduler
from swe_tutor.engine import session as sess


def _kinds(steps):
    return [s["type"] for s in steps]


def answer(db, s, correct=True, confidence=3):
    step = sess.current(db, s)
    assert step["type"] == "item", step
    return sess.submit(db, s, {"choice": 0 if correct else 1}, confidence, 20_000)


def test_new_learner_daily_plan_starts_with_lessons_on_roots(db, graph, fake_llm):
    steps = sess.plan_daily(db, graph)
    assert _kinds(steps)[:4] == ["lesson", "practice", "practice", "practice"]
    first_topics = {s["topic_id"] for s in steps}
    for t in first_topics:
        assert not graph.prereqs.get(t), f"{t} is not a root topic"


def test_practice_until_mastered_then_review_unit_created(db, graph, fake_llm):
    s = sess.start_focus(db, "py-running-code")
    assert sess.current(db, s)["type"] == "lesson"
    sess.advance(db, s)
    r1 = answer(db, s)
    assert not r1["newly_mastered"]
    sess.advance(db, s)
    r2 = answer(db, s)
    assert r2["newly_mastered"]
    assert db.get(ReviewUnit, ("py-running-code", 1)) is not None
    # Remaining practice for the mastered level is dropped; L1 needs no explanation.
    nxt = sess.advance(db, s)
    assert nxt["type"] == "complete"


def test_mastering_level_two_asks_for_an_explanation(db, graph, fake_llm):
    mastery.infer_known(db, "py-running-code", 1)
    s = sess.start_focus(db, "py-running-code")
    assert sess.current(db, s)["type"] == "lesson"
    sess.advance(db, s)
    answer(db, s)
    sess.advance(db, s)
    answer(db, s)
    step = sess.advance(db, s)
    assert step["type"] == "explain"
    result = sess.submit(db, s, {"text": "Python runs code top to bottom ..."}, None, 60_000)
    assert result["score"] == 0.9
    assert db.query(Explanation).count() == 1


def test_explanation_is_asked_once_per_topic(db, graph, fake_llm):
    """Explained at L2 already: mastering L3 goes straight on, with no second write-up."""
    mastery.infer_known(db, "py-running-code", 2)
    db.add(Explanation(topic_id="py-running-code", level=2, text="t", score=0.6, feedback={}))
    db.flush()
    s = sess.start_focus(db, "py-running-code")
    assert sess.current(db, s)["type"] == "lesson"
    sess.advance(db, s)
    answer(db, s)
    sess.advance(db, s)
    r = answer(db, s)
    assert r["newly_mastered"]
    assert sess.advance(db, s)["type"] == "complete"


def test_explain_step_queued_before_explaining_is_skipped(db, graph, fake_llm):
    """A session planned before the once-per-topic rule may still hold a second explain step."""
    db.add(Explanation(topic_id="py-running-code", level=2, text="t", score=0.6, feedback={}))
    s = sess.start_focus(db, "py-running-code")
    s.state = {**s.state, "queue": [{"type": "explain", "topic_id": "py-running-code", "level": 3}]}
    db.flush()
    assert sess.current(db, s)["type"] == "complete"


def test_explanation_counts_at_the_level_asked(db, graph, fake_llm):
    s = sess.start_focus(db, "py-running-code")
    s.state = {**s.state, "queue": [], "current": {"type": "explain", "topic_id": "py-running-code", "level": 3}}
    db.flush()
    result = sess.submit(db, s, {"text": "Python runs a file top to bottom ..."}, None, 60_000)
    assert result["mastery"]["level"] == 3
    assert db.get(mastery.Mastery, ("py-running-code", 3)).direct_attempts == 1
    assert db.get(mastery.Mastery, ("py-running-code", 2)).direct_attempts == 0  # only the usual credit below


def test_a_studied_lesson_is_not_shown_again(db, graph, fake_llm):
    s = sess.start_focus(db, "py-running-code")
    assert sess.current(db, s)["type"] == "lesson"
    sess.advance(db, s)
    first = sess.current(db, s)
    assert first["context"] == "practice" and first["has_lesson"]
    sess.end(db, s)

    again = sess.start_focus(db, "py-running-code")
    assert [st["type"] for st in again.state["queue"]] == ["practice"] * 3
    step = sess.current(db, again)
    assert step["type"] == "item" and step["has_lesson"]
    # Planned sessions skip it too.
    assert all(st["type"] != "lesson" or st["topic_id"] != "py-running-code" for st in sess.plan_daily(db, graph))


def test_steps_for_a_level_mastered_since_planning_are_dropped(db, graph, fake_llm):
    s = sess.start_focus(db, "py-running-code")
    mastery.infer_known(db, "py-running-code", 1)  # e.g. learned elsewhere in the meantime
    assert sess.current(db, s)["type"] == "complete"


def test_reviews_dont_offer_the_lesson(db, graph, fake_llm):
    s = sess.start_focus(db, "py-running-code")
    sess.current(db, s)  # writes the lesson
    mastery.infer_known(db, "py-running-code", 1)
    unit = scheduler.ensure_unit(db, "py-running-code", 1)
    unit.due = scheduler.now_utc()
    review = sess.start_daily(db, new_topics=0)
    step = sess.current(db, review)
    assert step["context"] == "review" and not step["has_lesson"]


def test_wrong_answers_keep_practising_then_remediate(db, graph, fake_llm):
    for t in ["py-running-code", "py-values-types", "py-expressions"]:
        mastery.infer_known(db, t, 3)
    s = sess.start_focus(db, "py-conditionals")
    sess.advance(db, s)  # past the lesson
    seen_remediation = False
    for _ in range(12):
        step = sess.current(db, s)
        if step["type"] == "complete":
            break
        if step["type"] != "item":
            sess.advance(db, s)
            continue
        if step["context"] == "remediation":
            seen_remediation = True
            break
        sess.submit(db, s, {"choice": 1}, 2, 10_000)
        sess.advance(db, s)
    assert seen_remediation


def test_failed_review_is_requeued_once(db, graph, fake_llm):
    mastery.infer_known(db, "py-loops", 3)
    unit = scheduler.ensure_unit(db, "py-loops", 3)
    unit.due = scheduler.now_utc()
    s = sess.start_daily(db, new_topics=0)
    assert [st["type"] for st in s.state["queue"]] == ["review"]
    answer(db, s, correct=False)
    assert [st["type"] for st in s.state["queue"]] == ["review"]
    sess.advance(db, s)
    answer(db, s, correct=False)
    assert s.state["queue"] == []


def test_diagnostic_session_end_to_end(db, graph, fake_llm):
    s = sess.start_diagnostic(db, "python")
    asked = 0
    while True:
        step = sess.current(db, s)
        if step["type"] == "complete":
            break
        # Knows everything up to functions, nothing beyond.
        topic = step["topic"]["id"]
        knows = topic in {"py-running-code", "py-values-types", "py-expressions", "py-conditionals", "py-loops", "py-functions"}
        sess.submit(db, s, {"choice": 0 if knows else 1}, 3, 15_000)
        sess.advance(db, s)
        asked += 1
        assert asked < 30
    summary = s.summary
    assert "py-functions" in summary["known"]
    assert "py-classes" in summary["unknown"]
    edges = mastery.topic_edges(db)
    assert edges.get("py-loops", 0) >= 3
    assert edges.get("py-classes", 0) == 0


def test_diagnostic_from_scratch_ends_immediately(db, fake_llm):
    s = sess.start_diagnostic(db, "python", from_scratch=True)
    assert s.ended_at is not None
    assert sess.current(db, s)["type"] == "complete"


def test_item_payload_hides_answers(db, fake_llm):
    item = Item(topic_id="py-loops", level=3, kind="parsons", prompt="order", data={
        "lines": ["a = 1", "b = 2", "print(a + b)"], "reference_answer": "x", "tests": "t", "rubric": ["r"]})
    db.add(item)
    db.flush()
    p = sess.item_payload(item)
    assert "reference_answer" not in p and "tests" not in p and "rubric" not in p
    assert sorted(p["lines"]) == sorted(item.data["lines"]) and p["lines"] != item.data["lines"]


def test_timestamps_round_trip_timezone_aware(db, fake_llm):
    s = sess.start_diagnostic(db, "python", from_scratch=True)
    db.expire_all()
    s = db.get(type(s), s.id)
    assert s.started_at.tzinfo is not None and s.ended_at.tzinfo is not None
    # Ending an already-ended session (e.g. a double click) must not fail.
    sess.end(db, s)


def test_recall_queue_asks_now_then_a_week_later(db, graph):
    from datetime import UTC, datetime, timedelta

    from swe_tutor.db.models import Resource
    from swe_tutor.db.settings_store import get_setting, set_setting

    r = Resource(topic_id="py-loops", url="https://example.com", title="Loops", kind="article")
    db.add(r)
    db.flush()
    set_setting(db, "recall_queue", ["py-conditionals"])  # an entry in the old format
    sess.queue_resource_recall(db, r)
    preview = sess.recall_steps(db, {}, consume=False)
    assert [(s["topic_id"], s.get("resource_id")) for s in preview] == [
        ("py-conditionals", None), ("py-loops", r.id), ("py-loops", r.id)]
    assert len(get_setting(db, "recall_queue")) == 2  # a preview changes nothing
    assert len(sess.recall_steps(db, {})) == 3
    [follow_up] = get_setting(db, "recall_queue")
    due = datetime.fromisoformat(follow_up["due"])
    assert follow_up["round"] == 2 and due - datetime.now(UTC) > timedelta(days=6)
    assert sess.recall_steps(db, {}) == []  # not due yet


def test_page_text_skips_page_chrome():
    from swe_tutor.llm.resources import _PageText

    parser = _PageText()
    parser.feed('<html><head><meta name="description" content="How loops work"><script>var x</script></head>'
                '<body><nav>Home | About</nav><article><h1>Loops</h1><p>A loop repeats code.</p></article>'
                '<footer>(c) 2026</footer></body></html>')
    text = "".join(parser.parts)
    assert parser.description == "How loops work"
    assert "A loop repeats code." in text and "Home" not in text and "var x" not in text and "2026" not in text
