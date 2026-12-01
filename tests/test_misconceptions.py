"""Recurring misconceptions (engine/misconceptions.py): the same wrong idea seen again is merged into
one tracked misconception; from its second time it gets its own spaced checks (a re-test of the
latest answer that showed it), and two right checks in a row count it as fixed."""

from datetime import timedelta

import pytest

from swe_tutor.db.models import Attempt, Item, Misconception, Repo, StudySession
from swe_tutor.engine import misconceptions as mc
from swe_tutor.engine import scheduler
from swe_tutor.engine import session as sess
from swe_tutor.llm import misconception_match
from swe_tutor.llm.client import BudgetExceeded


@pytest.fixture
def matcher(monkeypatch):
    """The matcher, faked: say which open misconception each new wording repeats (by text)."""
    calls = []
    same: dict[str, str] = {}

    def fake(topic_name, known, new):
        calls.append((topic_name, [t for _, t in known], list(new)))
        by_text = {t: i for i, t in known}
        return [misconception_match.Match(by_text.get(same.get(text, text))) for text in new]

    monkeypatch.setattr(misconception_match, "match", fake)
    return calls, same


def _miss(db, topic, level, wrong_ideas, score=0.3, repo=False):
    item = Item(topic_id=topic, level=level, kind="short", prompt=f"q {id(object())}", model="fake", data={})
    db.add(item)
    db.flush()
    if repo:
        r = Repo(slug=f"r{item.id}", name="a codebase")
        db.add(r)
        db.flush()
        item.repo_id = r.id
    a = Attempt(
        item_id=item.id, context="practice", response={}, score=score, feedback={"misconceptions": list(wrong_ideas)}
    )
    db.add(a)
    db.flush()
    return a


def _rows(db):
    return db.query(Misconception).order_by(Misconception.id).all()


def test_a_first_misconception_is_kept_without_asking_claude(db, graph, matcher):
    calls, _ = matcher
    mc.record(db, graph, [_miss(db, "tool-shell", 2, ["Bare commands are looked up in the current folder"])])
    (row,) = _rows(db)
    assert (row.topic_id, row.level, row.count, row.due) == ("tool-shell", 2, 1, None)
    assert calls == []  # nothing open on the topic to compare with


def test_the_same_idea_again_is_merged_and_gets_a_check_a_day_later(db, graph, matcher):
    calls, same = matcher
    first = _miss(db, "tool-shell", 2, ["Bare commands are looked up in the current folder"])
    mc.record(db, graph, [first])
    same["cd into the folder makes a bare command name work"] = "Bare commands are looked up in the current folder"
    again = _miss(db, "tool-shell", 3, ["cd into the folder makes a bare command name work"])
    mc.record(db, graph, [again])
    (row,) = _rows(db)
    assert row.count == 2 and row.last_attempt_id == again.id
    assert (
        scheduler.now_utc() + timedelta(hours=23) < scheduler._as_utc(row.due) <= scheduler.now_utc() + mc.CHECK_GAPS[0]
    )
    assert len(calls) == 1 and calls[0][1] == ["Bare commands are looked up in the current folder"]


def test_a_different_idea_is_kept_separately(db, graph, matcher):
    mc.record(db, graph, [_miss(db, "tool-shell", 2, ["cp makes missing folders"])])
    mc.record(db, graph, [_miss(db, "tool-shell", 2, ["~ reaches ls unexpanded"])])
    assert [r.count for r in _rows(db)] == [1, 1]


def test_right_answers_codebases_and_interviews_are_left_out(db, graph, matcher):
    mc.record(
        db,
        graph,
        [_miss(db, "tool-shell", 2, ["a slip"], score=0.9), _miss(db, "tool-shell", 2, ["private code"], repo=True)],
    )
    assert _rows(db) == []


def test_when_claude_cant_be_asked_nothing_is_merged_or_lost_twice(db, graph, monkeypatch, matcher):
    mc.record(db, graph, [_miss(db, "tool-shell", 2, ["cp makes missing folders"])])

    def broke(*_a, **_kw):
        raise BudgetExceeded("over budget")

    monkeypatch.setattr(misconception_match, "match", broke)
    mc.record(db, graph, [_miss(db, "tool-shell", 2, ["cp creates the destination folders"])])
    assert [r.count for r in _rows(db)] == [1]  # skipped, not stored as a duplicate


def _due(db, graph, text="Bare commands are looked up in the current folder"):
    a = _miss(db, "tool-shell", 2, [text])
    mc.record(db, graph, [a])
    b = _miss(db, "tool-shell", 2, [text])
    mc.record(db, graph, [b])
    row = _rows(db)[-1]
    row.due = scheduler.now_utc() - timedelta(minutes=1)
    db.flush()
    return row, b


def test_due_checks_are_retests_of_the_latest_answer_that_showed_it(db, graph, matcher):
    row, latest = _due(db, graph)
    steps = mc.check_steps(db, graph, set())
    assert steps == [
        {
            "type": "retest",
            "topic_id": "tool-shell",
            "level": 2,
            "of": latest.id,
            "reason": "misconception",
            "misconception": row.id,
        }
    ]
    assert mc.check_steps(db, graph, {latest.id}) == []  # already re-tested as a follow-up


def test_a_daily_plan_carries_due_checks_up_to_its_limit(db, graph, matcher):
    for text in ("one wrong idea", "another wrong idea", "a third wrong idea"):
        _due(db, graph, text)
    planned = [st for st in sess.plan_daily(db, graph, new_topics=0, consume_recall=False) if st.get("misconception")]
    assert len(planned) == mc.MAX_CHECKS


def test_two_right_checks_in_a_row_fix_it_and_a_miss_starts_again(db, graph, matcher):
    row, _ = _due(db, graph)
    mc.record_check(db, row.id, 1.0)
    assert row.rights == 1 and row.fixed_at is None
    assert scheduler._as_utc(row.due) > scheduler.now_utc() + mc.CHECK_GAPS[1] - timedelta(minutes=1)
    mc.record_check(db, row.id, 0.2)
    assert row.rights == 0 and scheduler._as_utc(row.due) <= scheduler.now_utc() + mc.CHECK_GAPS[0]
    mc.record_check(db, row.id, 0.9)
    mc.record_check(db, row.id, 1.0)
    assert row.fixed_at is not None and row.due is None


def test_a_fixed_misconception_seen_again_is_reopened(db, graph, matcher):
    row, _ = _due(db, graph)
    for _ in range(2):
        mc.record_check(db, row.id, 1.0)
    mc.record(db, graph, [_miss(db, "tool-shell", 2, [row.text])])
    assert row.fixed_at is None and row.rights == 0 and row.count == 3 and row.due is not None


def test_answering_a_check_in_a_session_scores_it(db, graph, matcher):
    row, latest = _due(db, graph)
    s = StudySession(kind="daily", state={"queue": [], "history": []}, summary={})
    db.add(s)
    item = Item(
        topic_id="tool-shell", level=2, kind="short", prompt="a check", model="fake", data={"retest_of": latest.id}
    )
    db.add(item)
    db.flush()
    attempt = Attempt(item_id=item.id, context="retest", response={}, score=1.0, feedback={})
    db.add(attempt)
    db.flush()
    step = {"type": "retest", "topic_id": "tool-shell", "level": 2, "of": latest.id, "misconception": row.id}
    sess.apply_learning(db, s, graph, step, item, attempt)
    assert row.rights == 1


def test_ending_a_session_records_its_misconceptions(db, graph, matcher):
    s = StudySession(kind="daily", state={"queue": [], "history": []}, summary={})
    db.add(s)
    db.flush()
    a = _miss(db, "tool-shell", 2, ["cp makes missing folders"])
    a.session_id = s.id
    db.flush()
    sess.end(db, s)
    assert _rows(db) == []  # read after the session, by a preparation worker
    mc.record_pending(db, graph)
    assert [r.text for r in _rows(db)] == ["cp makes missing folders"]
    mc.record_pending(db, graph)  # read once
    assert len(_rows(db)) == 1
