"""Retiring bank questions stored more than once (db/duplicates.py, scripts/retire_duplicates.py):
the oldest copy stays, and nothing anything refers to is touched."""

from swe_tutor.db import duplicates
from swe_tutor.db.models import Attempt, ChatMessage, Item, JobApplication, LearnerNote, StudySession


def question(db, prompt="What does `print` do?", topic="py-running-code", level=1, kind="short", **data) -> Item:
    row = Item(topic_id=topic, level=level, kind=kind, prompt=prompt, data=data, model="claude-sonnet-5-5")
    db.add(row)
    db.flush()
    return row


def test_copies_after_the_oldest_are_found(db):
    keep = question(db)
    copies = [question(db) for _ in range(3)]
    question(db, prompt="Something else")
    question(db, kind="mcq")  # same words, another kind: a different question
    question(db, level=2)
    [group] = duplicates.find(db)
    assert group.keep == keep.id and group.retire == [c.id for c in copies]
    assert duplicates.find(
        db,
    ) == [group]  # (finding changes nothing)


def test_anything_referred_to_is_left_alone(db):
    keep = question(db)
    answered, noted, chatted, queued, plain = (question(db) for _ in range(5))
    db.add(Attempt(item_id=answered.id, context="practice", response={}, score=1.0, feedback={}))
    db.add(LearnerNote(item_id=noted.id, topic_id="py-running-code", level=1, text="mine"))
    db.add(ChatMessage(thread=f"item:{chatted.id}", role="user", content="?"))
    db.add(StudySession(kind="daily", state={"queue": [{"type": "item", "item_id": queued.id}], "history": []}))
    db.flush()
    [group] = duplicates.find(db)
    assert group.keep == keep.id and group.retire == [plain.id]


def test_lesson_checks_interview_and_retired_questions_are_never_counted(db):
    question(db)
    question(db, lesson_id=24, part=0)  # a lesson's check question with the same words
    retired = question(db)
    retired.retired = True
    app = JobApplication(company="Acme", role="SWE", source="manual", profile={}, state={}, debriefs=[])
    db.add(app)
    db.flush()
    question(db).application_id = app.id
    db.flush()
    assert duplicates.find(db) == []


def test_retiring_and_undoing(db):
    question(db)
    copies = [question(db) for _ in range(2)]
    ids = duplicates.retire(db, duplicates.find(db))
    assert ids == [c.id for c in copies] and all(c.retired for c in copies)
    assert duplicates.find(db) == []  # done twice, nothing more
    assert duplicates.restore(db, ids) == 2 and not any(c.retired for c in copies)
