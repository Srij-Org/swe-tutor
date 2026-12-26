"""A new learner's first days, replayed through the real engine in each ready-made subject: a made-up learner with
nothing learned, who gets every fifth answer wrong. Claude is faked; the plan, gates, reviews and rests are real."""

import itertools
import re
from datetime import datetime, timedelta

import pytest
import sqlalchemy as sa

from swe_tutor.db import models
from swe_tutor.db.models import Item, Lesson
from swe_tutor.db.settings_store import set_setting
from swe_tutor.engine import frontier, mastery, misconceptions, pace
from swe_tutor.engine import session as sess
from swe_tutor.engine.graph import load_graph
from swe_tutor.llm import generate, grade

SUBJECTS = ("swe", "psychology", "mathematics")
CURRICULUM = {"topics", "tracks", "subjects", "prerequisites", "leetcode_problems"}


@pytest.fixture
def new_learner(db, monkeypatch):
    """Questions and lessons written on the spot, each question naming one of its topic's key concepts."""
    monkeypatch.setattr(frontier, "BEGINNER_TOPICS", 3)
    written = itertools.count()

    def question(topic_id, level, kind, concept, difficulty):
        n = next(written)
        item = Item(topic_id=topic_id, level=level, kind=kind, prompt=f"c{n}a c{n}b c{n}c c{n}d", difficulty=difficulty, model="fake",
                    data={"key_concept": concept, "choices": ["a", "b"], "answer_index": 0, "explanation": "e", "reference_answer": "r"})
        db.add(item)
        db.flush()
        return item

    def items(_db, graph, _edges, topic_id, level, kinds, n=3, concepts=None, **_kw):
        names = list(concepts or graph.topics[topic_id].key_concepts or [""])
        return [question(topic_id, level, kinds[i % 2 % len(kinds)], names[i % len(names)], 1 + i % 3) for i in range(n)]

    def lesson(_db, graph, _edges, topic_id, level, style, *_a, **kw):
        if kept := generate.cached_lesson(db, topic_id, level, since=kw.get("since")):
            return kept
        topic = graph.topics[topic_id]
        names, kind = topic.key_concepts or [""], generate.check_kinds(topic.track_id, level)[0]
        parts = [{"skill": f"s{i}", "explanation_md": "", "worked_example": {},
                  "item_ids": [question(topic_id, level, kind, names[i % len(names)], 2).id for _ in range(2)]} for i in range(3)]
        out = Lesson(topic_id=topic_id, level=level, style=style, content={"title": "t", "parts": parts})
        db.add(out)
        db.flush()
        return out

    monkeypatch.setattr(generate, "generate_items", items)
    monkeypatch.setattr(generate, "get_lesson", lesson)
    monkeypatch.setattr(generate, "select_retest", lambda *_a, **_kw: None)
    monkeypatch.setattr(grade, "grade", lambda item, response, dont_know=False: grade.Outcome(response["score"], "auto", {"verdict": "x"}))
    monkeypatch.setattr(grade, "second_mark", lambda _item, _response, outcome: outcome)
    monkeypatch.setattr(misconceptions, "record_later", lambda *_a, **_kw: None)
    monkeypatch.setattr(sess, "_write_lesson_to_vault", lambda *_a: None)
    monkeypatch.setattr(sess, "_update_notes", lambda *_a: None)
    monkeypatch.setattr(sess, "_reteach_card", lambda *_a: {"id": 1})
    return db


def _a_day_passes(db):
    """Everything on record happened a day earlier."""
    db.commit()
    day = timedelta(days=1)
    for table in models.Base.metadata.sorted_tables:
        if table.name in CURRICULUM:
            continue
        dates = [c for c in table.c if isinstance(c.type, sa.DateTime) or "DateTime" in type(c.type).__name__]
        keys = list(table.primary_key.columns)
        cards = [table.c.card] if table.name == "review_units" else []
        if not dates and not cards:
            continue
        for row in db.execute(sa.select(*{c.name: c for c in [*keys, *dates, *cards]}.values())).mappings().all():
            new = {c.name: row[c.name] - day for c in dates if row[c.name] is not None}
            for c in cards:
                new[c.name] = {k: (datetime.fromisoformat(v) - day).isoformat() if isinstance(v, str) and re.match(r"\d{4}-\d\d-\d\dT", v) else v
                               for k, v in (row[c.name] or {}).items()}
            if new:
                db.execute(table.update().where(*[k == row[k.name] for k in keys]).values(**new))
    db.commit()
    db.expire_all()


def _study(db, minutes, answers):
    """One daily session, to its end: (the lessons it gave as (topic, level), whether its plan had anything due)."""
    s = sess.start_daily(db, minutes=minutes)
    due = sess.any_due(s.state["queue"])
    lessons, step = [], sess.current(db, s)
    for _ in range(300):
        if step["type"] == "complete":
            break
        if step["type"] == "leetcode":
            step = sess.skip(db, s)
            continue
        if step["type"] == "lesson" and not step["step"].get("part"):
            lessons.append((step["step"]["topic_id"], step["step"]["level"]))
        if step["type"] == "item":
            sess.submit(db, s, {"score": float(next(answers) % 5 != 4)}, 3, 60_000)
        step = sess.advance(db, s)
    if s.ended_at is None:
        sess.end(db, s)
    return lessons, due


@pytest.mark.parametrize("subject", SUBJECTS)
def test_half_an_hour_a_day_reaches_level_two_in_four_days(new_learner, subject):
    db = new_learner
    set_setting(db, "active_subjects", [subject])
    db.commit()
    answers, days = itertools.count(), []
    for _ in range(5):
        days.append(_study(db, 30, answers)[0])
        _a_day_passes(db)
    assert all(days), days  # every session of 30 minutes or more teaches
    assert any(level == 2 for day in days[:4] for _, level in day), days
    graph = load_graph(db)
    first = days[0][0][0]
    assert graph.topics[first].track_id in graph.starts
    assert any(edge >= 1 for edge in mastery.topic_edges(db).values())


def test_a_quarter_hour_a_day_asks_what_is_due_and_teaches_when_nothing_is(new_learner):
    db = new_learner
    set_setting(db, "active_subjects", ["psychology"])
    db.commit()
    answers, days = itertools.count(), []
    for _ in range(6):
        days.append(_study(db, 15, answers))
        _a_day_passes(db)
    assert all(bool(lessons) != due for lessons, due in days), days
    assert {due for _, due in days} == {True, False}, days


def test_a_first_day_of_misses_moves_on_rather_than_grinding(new_learner):
    db = new_learner
    set_setting(db, "active_subjects", ["psychology"])
    db.commit()
    first = _study(db, 30, itertools.repeat(4))[0][0]  # every answer wrong
    asked = db.scalar(sa.select(sa.func.count()).select_from(models.Attempt).join(Item, Item.id == models.Attempt.item_id)
                      .where(models.Attempt.context == "practice", Item.topic_id == first[0]))
    assert asked == pace.STOP_MISSES + sess.EASED_QUESTIONS
    assert first not in _study(db, 30, itertools.repeat(4))[0]  # nor in another session the same day
