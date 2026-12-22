"""The grading audit: which answers it exports, what it makes of a filled-in report, and near misses marked again."""

import importlib.util
import json
import sys
from datetime import datetime
from pathlib import Path

import pytest

from swe_tutor.curriculum.loader import load_curriculum
from swe_tutor.db.base import init_engine, session_scope
from swe_tutor.db.models import Attempt, Item
from swe_tutor.db.settings_store import get_setting
from swe_tutor.llm import claude_code, grade, grading_audit
from swe_tutor.llm.client import LLMError

ROOT = Path(__file__).parents[1]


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


# ---------------------------------------------------------------- near misses, marked again


def _misses(db):
    """Two near misses, and answers that aren't one, have been marked twice or never are."""
    near = [_answer(db), _answer(db, score=0.7, kind="scenario")]
    disputed, twice = _answer(db), _answer(db)
    disputed.disputed, twice.feedback = True, {**twice.feedback, "marks": [0.7, 0.8]}
    for other in ({"score": 0.8}, {"score": 0.55}, {"graded_by": "auto"}, {"context": "interview"}, {"context": "pretest"},
                  {"context": "lesson_help"}, {"kind": "debug"}):
        _answer(db, **other)
    _answer(db).discounted = True
    db.flush()
    return near


def test_near_misses_are_the_past_answers_a_second_mark_would_have_read_again(db):
    old, new = _misses(db)
    assert grading_audit.near_misses(db) == [old, new]
    old.created_at = datetime(2026, 11, 1)
    db.flush()
    assert grading_audit.near_misses(db, datetime(2026, 12, 5)) == [new]


def _script():
    spec = importlib.util.spec_from_file_location("audit_script", ROOT / "scripts/grading_audit.py")
    script = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(script)
    return script


def test_the_script_marks_near_misses_again_on_a_copy_and_carries_on_where_it_stopped(tmp_path, monkeypatch, capsys):
    source, out = tmp_path / "tutor.db", tmp_path / "second-marks.json"
    init_engine(source)
    with session_scope() as db:
        load_curriculum(db, ROOT / "curriculum")
        near = _misses(db)[0].id
    init_engine(":memory:")  # closes it, so everything is in the file
    before, backend, left = source.read_bytes(), [], [1.0, LLMError("usage limit"), 0.5]

    def mark(item, response, deep):
        with session_scope() as db:
            backend.append((get_setting(db, "claude_backend"), get_setting(db, "subscription_fallback"), deep, response["text"]))
        got = left.pop(0)
        if isinstance(got, Exception):
            raise got
        return grade.Outcome(got, "claude", {"points": [], "feedback": "again"})

    monkeypatch.setattr(grade, "grade_with_claude", mark)
    monkeypatch.setattr(claude_code, "CONCURRENCY", 1)
    argv = ["grading_audit.py", "--second-marks", str(out), "--database", str(source)]
    monkeypatch.setattr(sys, "argv", argv)
    assert _script().main() == 1 and "usage limit" in capsys.readouterr().out  # one marked, then it stopped
    assert _script().main() == 0 and left == []  # only the other one is left

    first, second = json.loads(out.read_text())["attempts"]
    assert first == {"id": near, "first": 0.75, "second": 1.0, "feedback": {"points": [], "feedback": "again"}}
    assert (second["first"], second["second"]) == (0.7, 0.5)
    assert set(backend) == {("subscription", False, True, "my answer")}  # never API credits
    assert source.read_bytes() == before


def test_the_script_marks_again_only_from_a_file(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(sys, "argv", ["grading_audit.py", "--second-marks", str(tmp_path / "x.json"), "--database", "postgresql://h/d"])
    with pytest.raises(SystemExit):
        _script().main()
    assert "backup" in capsys.readouterr().err
