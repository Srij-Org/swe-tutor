"""Tutor answers kept in a lesson ("Add to the lesson"): drafting, keeping, and who sees them."""

import pytest

from swe_tutor.db.models import ChatMessage, Clarification, Lesson
from swe_tutor.engine import clarifications
from swe_tutor.engine import notes as learner_notes
from swe_tutor.llm.schemas import ClarificationDraft

PART = {"skill": "Appending with >>", "explanation_md": "`>>` adds to the end of a file.",
        "worked_example": {"problem": "Log a line", "steps": [{"step": "echo hi >> log.txt"}], "final_answer": "done"}}


@pytest.fixture
def drafted(monkeypatch):
    """Claude's tidying replaced: records what it was shown."""
    seen = []

    def structured(purpose, system, prompt, output, **kw):
        assert purpose == "clarify" and output is ClarificationDraft
        seen.append(prompt)
        return ClarificationDraft(question="  What does >> do if the file is missing?  ", answer_md="It creates it. ")

    monkeypatch.setattr(clarifications.llm, "structured", structured)
    return seen


def _lesson(db, parts=(PART,)):
    lesson = Lesson(topic_id="tool-shell", level=1, style="worked",
                    content={"title": "Redirection", "hook": "", "parts": list(parts), "key_takeaways": [],
                             "common_mistakes": []})
    db.add(lesson)
    db.flush()
    return lesson


def _chat(db, *turns):
    rows = [ChatMessage(thread="topic:tool-shell", role=role, content=text) for role, text in turns]
    db.add_all(rows)
    db.flush()
    return rows


def test_a_draft_reads_the_exchange_and_the_part_and_saves_nothing(db, drafted):
    lesson = _lesson(db)
    rows = _chat(db, ("user", "earlier question"), ("assistant", "earlier answer"),
                 ("user", "what if log.txt doesn't exist?"), ("user", "and with >?"), ("assistant", "Both create it."))
    out = clarifications.draft(db, rows[-1].id, lesson.id, 0)
    assert out == {"question": "What does >> do if the file is missing?", "answer": "It creates it."}
    prompt = drafted[0]
    assert "`>>` adds to the end" in prompt and "echo hi >> log.txt" in prompt  # the part being read
    assert "what if log.txt doesn't exist?" in prompt and "and with >?" in prompt and "Both create it." in prompt
    assert "earlier question" not in prompt  # only what led to this reply
    assert db.query(Clarification).count() == 0
    with pytest.raises(ValueError, match="wasn't found"):
        clarifications.draft(db, rows[2].id)  # a learner message isn't a reply


def test_kept_answers_are_edited_archived_and_listed_oldest_first(db):
    first = clarifications.create(db, "tool-shell", 1, "Appending with >>", "Q1?", "A1")
    clarifications.create(db, "tool-shell", 1, "", "Q2?", "A2")
    clarifications.create(db, "tool-shell", 2, "Pipes", "Q3?", "A3")
    assert [c.question for c in clarifications.for_lesson(db, "tool-shell", 1)] == ["Q1?", "Q2?"]
    clarifications.update(db, first, answer="  A1, better ")
    assert first.answer == "A1, better" and first.question == "Q1?"
    clarifications.update(db, first, archived=True)
    assert [c.question for c in clarifications.for_lesson(db, "tool-shell", 1)] == ["Q2?"]
    with pytest.raises(ValueError, match="both a question and an answer"):
        clarifications.create(db, "tool-shell", 1, "", "  ", "A")


def test_lesson_and_question_writers_see_what_you_kept(db):
    clarifications.create(db, "tool-shell", 1, "Appending with >>", "What does >> do if the file is missing?",
                          "It creates it.")
    clarifications.create(db, "tool-shell", 3, "", "Later level?", "Not yet.")
    text = learner_notes.for_claude(db, "tool-shell", 2)
    assert "weren't obvious to the learner" in text and "(Appending with >>)" in text and "It creates it." in text
    assert "Later level?" not in text
    learner_notes.create(db, "tool-shell", 1, "`>` replaces the file")
    both = learner_notes.for_claude(db, "tool-shell", 2)
    assert "`>` replaces the file" in both and "It creates it." in both
