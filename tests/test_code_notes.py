"""Every code block in a lesson is explained: an ```explain fence straight after it (llm/code_notes.py),
shown under the code as "What this code does". Lessons written without one get them added."""

from swe_tutor.db.models import Lesson
from swe_tutor.engine import prepare
from swe_tutor.llm import code_notes, generate
from swe_tutor.llm.schemas import CodeNotes, LessonContent, LessonPart, WorkedExample, WorkedStep

UDP = "```python\ns = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)\n```"
NOTE = "```explain\n- `AF_INET`: IPv4.\nWhat it shows: no connect step.\n```"


def test_finds_code_blocks_with_no_explanation_after_them():
    md = f"Intro.\n\n{UDP}\n\n{NOTE}\n\nMore.\n\n```bash\nls -la\n```\n\nEnd."
    assert code_notes.unexplained(md) == ["ls -la"]


def test_diagrams_and_explanations_are_not_code_to_explain():
    md = "```mermaid\nflowchart LR\n  a --> b\n```\n\n" + NOTE
    assert code_notes.unexplained(md) == []


def test_an_unlabelled_block_and_a_tilde_fence_are_code():
    md = "```\nplain\n```\n\n~~~js\nlet x = 1\n~~~"
    assert code_notes.unexplained(md) == ["plain", "let x = 1"]


def test_explanations_are_spliced_in_after_their_code_in_order():
    md = f"{UDP}\n\nThen:\n\n```bash\nls\n```"
    out = code_notes.splice(md, ["udp note", "ls note"])
    assert out == f"{UDP}\n\n```explain\nudp note\n```\n\nThen:\n\n```bash\nls\n```\n\n```explain\nls note\n```"
    assert code_notes.unexplained(out) == []


def test_a_note_holding_a_fence_gets_a_longer_one():
    out = code_notes.splice("```py\nx\n```", ["see ```this```"])
    assert "````explain\nsee ```this```\n````" in out


def _lesson(md: str, step: str = "Do it.") -> dict:
    return LessonContent(
        title="t",
        hook="h",
        key_takeaways=[],
        common_mistakes=[],
        parts=[
            LessonPart(
                skill="s",
                explanation_md=md,
                questions=[],
                worked_example=WorkedExample(
                    problem="p",
                    final_answer="a",
                    steps=[WorkedStep(subgoal="g", step=step, why_prompt="w", why_answer="a")],
                ),
            )
        ],
    ).model_dump()


def _notes(monkeypatch, notes):
    calls = []

    def fake(purpose, system, prompt, output, **kw):
        assert output is CodeNotes and purpose == "code_notes"
        calls.append(prompt)
        return CodeNotes(notes=notes)

    monkeypatch.setattr(code_notes.llm, "structured", fake)
    return calls


def test_a_lesson_gets_one_call_for_all_its_unexplained_code(monkeypatch):
    calls = _notes(monkeypatch, ["udp note", "step note"])
    content = _lesson(UDP, step="Run:\n\n```bash\nls\n```")
    assert code_notes.explain_lesson(content, "UDP sockets", 3, topic_id="py-running-code")
    assert len(calls) == 1 and "SOCK_DGRAM" in calls[0] and "ls" in calls[0]
    part = content["parts"][0]
    assert part["explanation_md"].endswith("```explain\nudp note\n```")
    assert part["worked_example"]["steps"][0]["step"].endswith("```explain\nstep note\n```")


def test_a_fully_explained_lesson_makes_no_call(monkeypatch):
    calls = _notes(monkeypatch, [])
    assert not code_notes.explain_lesson(_lesson(f"{UDP}\n\n{NOTE}"), "UDP", 3, topic_id="py-running-code")
    assert calls == []


def test_a_reply_with_the_wrong_number_of_notes_changes_nothing(monkeypatch):
    _notes(monkeypatch, ["only one"])
    content = _lesson(UDP, step="```bash\nls\n```")
    assert not code_notes.explain_lesson(content, "UDP", 3, topic_id="py-running-code")
    assert code_notes.lesson_unexplained(content)


def test_a_new_lesson_whose_writer_left_code_unexplained_is_patched_before_saving(db, graph, monkeypatch):
    calls = _notes(monkeypatch, ["udp note"])
    content = LessonContent.model_validate(_lesson(UDP))
    lesson = generate.store_lesson(db, "py-running-code", 1, "worked", content)
    assert len(calls) == 1
    assert "```explain\nudp note\n```" in lesson.content["parts"][0]["explanation_md"]


def test_a_lesson_is_still_saved_when_its_code_notes_fail(db, graph, monkeypatch):
    from swe_tutor.llm.client import BudgetExceeded

    def over(*a, **kw):
        raise BudgetExceeded("over budget")

    monkeypatch.setattr(code_notes.llm, "structured", over)
    lesson = generate.store_lesson(db, "py-running-code", 1, "worked", LessonContent.model_validate(_lesson(UDP)))
    assert lesson.id and code_notes.lesson_unexplained(lesson.content)


def _old_lesson(db) -> Lesson:
    content = _lesson(UDP)
    content["parts"][0]["item_ids"] = []
    old = Lesson(topic_id="py-running-code", level=1, style="worked", content=content)
    db.add(old)
    db.commit()
    return old


def test_an_old_lesson_gets_its_code_explained_when_it_is_next(db, graph, fake_llm, monkeypatch):
    old = _old_lesson(db)
    step = {"type": "lesson", "topic_id": "py-running-code", "level": 1}
    missing = prepare.needs(db, graph, [step], set())
    assert [n.kind for n in missing] == ["code_notes"]
    assert prepare.readiness(db, graph, [step], set()) == [True]  # the lesson can be shown meanwhile
    _notes(monkeypatch, ["udp note"])
    prepare.enqueue(missing, set(), lambda n: 1)
    prepare.preparer.drain()
    db.expire_all()
    part = db.get(Lesson, old.id).content["parts"][0]
    assert part["explanation_md"] == f"{UDP}\n\n```explain\nudp note\n```"
    assert part["worked_example"]["steps"][0]["step"] == "Do it."  # the rest of the lesson is untouched
    assert prepare.needs(db, graph, [step], set()) == []


def test_rereading_an_old_lesson_queues_its_code_notes(db, graph):
    from swe_tutor.api import learn

    old = _old_lesson(db)
    assert learn.lesson("py-running-code", 1, db)["lesson_id"] == old.id
    assert prepare.preparer.pending(prepare.code_notes_key(old.id))


def test_what_it_shows_gets_its_own_paragraph_after_the_list():
    out = code_notes.splice("```py\nx\n```", ["- `x`: a name.\nWhat it shows: names."])
    assert "- `x`: a name.\n\nWhat it shows: names.\n```" in out


def test_a_lesson_whose_notes_did_not_fit_is_not_paid_for_again(db, graph, fake_llm, monkeypatch):
    old = _old_lesson(db)
    step = {"type": "lesson", "topic_id": "py-running-code", "level": 1}
    calls = _notes(monkeypatch, ["one", "too many"])
    prepare.enqueue(prepare.needs(db, graph, [step], set()), set(), lambda n: 1)
    prepare.preparer.drain()
    assert len(calls) == 1
    assert prepare.needs(db, graph, [step], set()) == []
    prepare.explain_later(old.id)
    assert not prepare.preparer.pending(prepare.code_notes_key(old.id))
