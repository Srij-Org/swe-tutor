"""The grading audit: which answers it exports, and what it makes of a filled-in report."""

from swe_tutor.db.models import Attempt, Item
from swe_tutor.llm import grading_audit


def _answer(db, kind="short", score=0.75, met=("yes", "partly"), context="review", graded_by="claude", **item_extra):
    item = Item(
        topic_id="py-loops",
        level=2,
        kind=kind,
        prompt="Why?",
        model="t",
        data={"rubric": ["a", "b"], "reference_answer": "r"},
        **item_extra,
    )
    db.add(item)
    db.flush()
    a = Attempt(
        item_id=item.id,
        context=context,
        response={"text": "my answer"},
        score=score,
        graded_by=graded_by,
        feedback={
            "points": [{"point": p, "met": m} for p, m in zip(["a", "b"], met, strict=True)],
            "misconceptions": [],
        },
    )
    db.add(a)
    db.flush()
    return a


def test_it_exports_recent_written_answers_marked_by_claude_and_every_disputed_one(db):
    disputed = _answer(db)
    disputed.disputed = True
    recent = [_answer(db) for _ in range(3)]
    _answer(db, kind="mcq", graded_by="auto")  # marked mechanically: nothing to audit
    _answer(db, context="interview")  # marked as a whole exchange
    rows = grading_audit.export_rows(db, last=2)
    ids = [r["attempt_id"] for r in rows]
    assert ids[:2] == [recent[2].id, recent[1].id] and disputed.id in ids and len(ids) == 3
    assert rows[0]["answer"] == "my answer" and rows[0]["rubric"] == ["a", "b"] and rows[0]["judged"] is False


def test_the_candidate_rules_score_point_judgements():
    current, partly_06, one_partly = grading_audit.RULES.values()
    assert current(["yes", "partly"], False) == 0.75  # under the 0.8 line today
    assert partly_06(["yes", "partly"], False) == 0.8
    assert one_partly(["yes", "partly"], False) >= 0.8
    assert one_partly(["yes", "no"], False) == 0.5  # a missing point is still a miss
    assert one_partly(["yes", "partly"], True) <= 0.7  # and so is a misconception


def test_the_summary_compares_the_marking_with_the_sessions(db):
    a = _answer(db)
    report = grading_audit.export_rows(db)
    report[0].update(judged=True, met=["yes", "yes"], rubric_fits=True, verdict="too_strict", why="Both stated.")
    md = grading_audit.summarise(report, grading_audit.history_points(db))
    assert "1 of 1 answers judged" in md
    assert "Point judgements agreeing with the session's: 1 of 2" in md
    assert f"#{a.id} py-loops L2 short: Both stated." in md
    assert "| no miss, at most one partly | 1 of 1 | 1 of 1 | 1 of 1 |" in md
