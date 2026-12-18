"""Help on a lesson part ("Help me get this", engine/lesson_help.py): writing a card of one kind,
rewriting it when it's still not clear, and keeping, archiving and expiring cards."""

from datetime import UTC, datetime, timedelta

import pytest

from swe_tutor.db.models import Item, Lesson, LessonHelp
from swe_tutor.db.settings_store import set_setting
from swe_tutor.engine import lesson_help
from swe_tutor.engine.graph import load_graph
from swe_tutor.llm import prompts
from swe_tutor.llm.schemas import Chart, ChartSeries, GeneratedItem, HelpCard, Trace, TraceStep

PART = {
    "skill": "Appending with >>",
    "explanation_md": "`>>` adds to the end of a file.",
    "worked_example": {"problem": "Log a line", "steps": [{"step": "echo hi >> log.txt"}], "final_answer": "done"},
}

CHECK = GeneratedItem(
    kind="short",
    difficulty=1,
    prompt="What does `>>` do to an existing file?",
    choices=[],
    answer_index=-1,
    expected_output="",
    parsons_lines=[],
    starter_code="",
    tests="",
    reference_answer="It adds to the end.",
    rubric=["adds to the end, keeping what's there"],
    explanation="`>` replaces; `>>` appends.",
    concepts=[],

)

TRACE = Trace(
    title="Two appends",
    columns=["command", "log.txt"],
    steps=[
        TraceStep(label="start", state={"command": "", "log.txt": "(missing)"}, note="No file yet."),
        TraceStep(
            label="first",
            state={"command": "echo a >> log.txt", "log.txt": "a"},
            note="Created.",
            predict="What's in log.txt after this?",
        ),
    ],
)

CHART = Chart(
    kind="line",
    x_label="n",
    y_label="steps",
    series=[ChartSeries(name="n", points=[(1, 1), (2, 2)])],
    notice="Straight line.",
)


def card(**kw) -> HelpCard:
    return HelpCard(
        **{
            "fits": True,
            "title": "Appending, pictured",
            "body_md": '```mermaid\nflowchart LR\n  A["echo"] --> B["log.txt"]\n```',
            "check": CHECK,
            **kw,
        }
    )


@pytest.fixture
def written(monkeypatch):
    """Claude replaced: records what it was asked, answers with the next card queued (or a default)."""
    seen: list[dict] = []
    queue: list[HelpCard] = []

    def structured(purpose, system, prompt, output, **kw):
        assert output is HelpCard
        seen.append({"purpose": purpose, "system": system, "prompt": prompt})
        return queue.pop(0) if queue else card()

    monkeypatch.setattr(lesson_help.llm, "structured", structured)
    return seen, queue


def _lesson(db, parts=(PART,)):
    lesson = Lesson(
        topic_id="tool-shell",
        level=1,
        style="worked",
        content={"title": "Redirection", "hook": "", "parts": list(parts), "key_takeaways": [], "common_mistakes": []},
    )
    db.add(lesson)
    db.flush()
    return lesson


def _write(db, lesson, kind="picture", **kw):
    return lesson_help.write(db, load_graph(db), {}, lesson, 0, kind, **kw)


def test_a_card_is_written_from_the_part_and_lasts_30_days(db, written):
    seen, _ = written
    lesson = _lesson(db)
    help_ = _write(db, lesson, "picture", focus="  adds to the end  ")
    asked = seen[0]
    assert asked["purpose"] == "lesson_help"
    assert asked["system"] == prompts.LESSON_HELPER  # one stable system prompt for every kind (the cache prefix)
    assert "`>>` adds to the end of a file." in asked["prompt"] and "echo hi >> log.txt" in asked["prompt"]
    assert prompts.HELP_KINDS["picture"] in asked["prompt"]
    assert "adds to the end" in asked["prompt"].split("Focus")[1]
    assert (help_.topic_id, help_.level, help_.part, help_.kind, help_.focus, help_.round) == (
        "tool-shell",
        1,
        "Appending with >>",
        "picture",
        "adds to the end",
        0,
    )
    assert not help_.kept and not help_.archived
    assert timedelta(days=29) < help_.expires_at - datetime.now(UTC) <= timedelta(days=30)
    assert help_.content["body_md"].startswith("```mermaid") and "check" not in help_.content

    check = db.get(Item, help_.item_id)  # the quick question written with the card, a normal question
    assert check.kind == "short" and check.topic_id == "tool-shell" and check.level == 1
    assert check.data["lesson_help"] == help_.id and check.data["skill"] == "Appending with >>"
    out = lesson_help.as_dict(help_)
    assert out["kind"] == "picture" and out["item_id"] == check.id and out["title"] == "Appending, pictured"


def test_each_kind_keeps_only_its_own_picture(db, written):
    seen, queue = written
    lesson = _lesson(db)
    queue.append(card(trace=TRACE, chart=CHART))
    traced = _write(db, lesson, "trace")
    assert seen[0]["purpose"] == "lesson_help_trace"  # traces get the stronger model
    assert seen[0]["system"] == prompts.LESSON_HELPER
    assert traced.content["trace"]["columns"] == ["command", "log.txt"] and traced.content["chart"] is None

    queue.append(card(trace=TRACE, chart=CHART))
    charted = _write(db, lesson, "chart")
    assert seen[1]["purpose"] == "lesson_help"
    assert charted.content["chart"]["series"][0]["name"] == "n" and charted.content["trace"] is None

    queue.append(card(trace=TRACE, chart=CHART))
    example = _write(db, lesson, "example")
    assert example.content["trace"] is None and example.content["chart"] is None


def test_still_not_clear_rewrites_twice_from_a_new_angle_then_points_to_a_catch_up(db, written):
    seen, queue = written
    lesson = _lesson(db)
    first = _write(db, lesson, "example")
    queue.append(card(title="A second example"))
    second = _write(db, lesson, "example", previous=first, unclear="why does the file get created?")
    assert second.round == 1 and second.kind == "example"
    assert "Appending, pictured" in seen[1]["prompt"]  # the card that didn't work
    assert "why does the file get created?" in seen[1]["prompt"]
    third = _write(db, lesson, "example", previous=second)
    assert third.round == 2
    with pytest.raises(ValueError, match="catch-up"):
        _write(db, lesson, "example", previous=third)
    with pytest.raises(ValueError, match="same kind"):
        _write(db, lesson, "picture", previous=first)


def test_a_kind_that_does_not_fit_says_what_would_and_asks_nothing(db, written):
    _, queue = written
    lesson = _lesson(db)
    queue.append(card(fits=False, better_kind="trace", title="No numbers here", body_md="Nothing to chart."))
    help_ = _write(db, lesson, "chart")
    assert help_.item_id is None and help_.content["fits"] is False and help_.content["better_kind"] == "trace"
    assert db.query(Item).count() == 0


def test_a_check_question_of_a_kind_the_level_does_not_use_is_dropped(db, written):
    _, queue = written
    lesson = _lesson(db)
    queue.append(card(check=CHECK.model_copy(update={"kind": "design"})))
    help_ = _write(db, lesson, "deeper")
    assert help_.item_id is None and help_.content["title"]  # the card is kept without a question


def test_unknown_kinds_parts_and_lessons_are_refused(db, written):
    lesson = _lesson(db)
    graph = load_graph(db)
    with pytest.raises(ValueError, match="kind"):
        lesson_help.write(db, graph, {}, lesson, 0, "dance")
    with pytest.raises(ValueError, match="part"):
        lesson_help.write(db, graph, {}, lesson, 3, "picture")
    assert written[0] == []  # nothing was asked of Claude


def test_say_it_differently_draws_on_the_tracks_you_are_strong_in(db, written):
    seen, _ = written
    set_setting(db, "strong_tracks", ["maths"])
    lesson = _lesson(db)
    _write(db, lesson, "differently")
    maths = load_graph(db).tracks["maths"].name
    assert maths in seen[0]["prompt"]
    _write(db, lesson, "picture")
    assert maths not in seen[1]["prompt"]  # only the reframe uses your background


def test_kept_cards_stay_archived_and_expired_ones_go(db, written):
    lesson = _lesson(db)
    kept, archived, expired, live = (_write(db, lesson, k) for k in ("picture", "example", "deeper", "compare"))
    lesson_help.update(db, kept, kept=True)
    assert kept.kept and kept.expires_at is None
    lesson_help.update(db, archived, archived=True)
    expired.expires_at = datetime.now(UTC) - timedelta(minutes=1)
    db.flush()
    assert [h.id for h in lesson_help.for_lesson(db, "tool-shell", 1)] == [kept.id, live.id]
    assert lesson_help.for_lesson(db, "tool-shell", 2) == []

    lesson_help.update(db, kept, kept=False)  # un-kept: another 30 days from now
    assert kept.expires_at is not None and kept.expires_at > datetime.now(UTC) + timedelta(days=29)
    assert lesson_help.prune_expired(db) == 1
    assert db.get(LessonHelp, expired.id) is None and db.get(LessonHelp, archived.id) is not None


def test_the_check_question_is_graded_as_usual_and_leaves_mastery_alone(db, written, monkeypatch):
    from swe_tutor.db.models import Attempt
    from swe_tutor.engine import mastery
    from swe_tutor.llm import grade

    marked = []

    def grade_with_claude(item, response, deep, context=None):
        marked.append((item.id, response))
        return grade.Outcome(0.5, "claude", {"verdict": "partially_correct", "explanation": "`>` replaces."})

    monkeypatch.setattr(grade, "grade_with_claude", grade_with_claude)
    lesson = _lesson(db)
    help_ = _write(db, lesson)
    before = mastery.get_or_create(db, "tool-shell", 1)
    alpha, beta = before.alpha, before.beta

    [shown] = lesson_help.as_dicts(db, [help_])
    assert shown["check"]["id"] == help_.item_id and shown["check"]["kind"] == "short"
    assert "reference_answer" not in shown["check"] and "rubric" not in shown["check"]  # never the answer
    assert shown["checked"] is None

    out = lesson_help.check(db, help_, {"text": "adds to it"})
    assert marked == [(help_.item_id, {"text": "adds to it"})]
    assert out["score"] == 0.5 and out["feedback"]["verdict"] == "partially_correct"
    attempt = db.get(Attempt, out["attempt_id"])
    assert attempt.context == "lesson_help" and attempt.item_id == help_.item_id and attempt.graded_by == "claude"
    after = mastery.get_or_create(db, "tool-shell", 1)
    assert (after.alpha, after.beta) == (alpha, beta)  # asking for help, and its check, don't touch mastery

    [shown] = lesson_help.as_dicts(db, [help_])  # answered: shown with its result when the card is reopened
    assert shown["checked"]["attempt_id"] == attempt.id and shown["checked"]["score"] == 0.5

    dont_know = lesson_help.check(db, help_, {}, dont_know=True)
    assert dont_know["score"] == 0.0 and dont_know["feedback"]["verdict"] == "dont_know"


def test_a_card_without_a_check_question_has_nothing_to_answer(db, written):
    _, queue = written
    queue.append(card(check=None))
    help_ = _write(db, _lesson(db))
    [shown] = lesson_help.as_dicts(db, [help_])
    assert shown["check"] is None
    with pytest.raises(ValueError, match="no check question"):
        lesson_help.check(db, help_, {"text": "x"})


def test_a_rescore_leaves_out_help_check_answers(db, written, monkeypatch):
    from swe_tutor.engine import rescore
    from swe_tutor.llm import grade

    monkeypatch.setattr(grade, "grade_with_claude", lambda *a, **k: grade.Outcome(1.0, "claude", {}))
    help_ = _write(db, _lesson(db))
    lesson_help.check(db, help_, {"text": "adds to the end"})
    assert [e for e in rescore._replay_events(db) if e[2] == "answer"] == []


def test_help_on_a_level_brings_its_first_review_sooner_without_touching_mastery(db, written):
    from swe_tutor.db.models import ReviewLog
    from swe_tutor.engine import scheduler

    when = scheduler.now_utc()
    _write(db, _lesson(db))  # help on tool-shell L1
    helped = scheduler.ensure_unit(db, "tool-shell", 1, when=when)
    plain = scheduler.ensure_unit(db, "tool-shell", 2, when=when)
    assert helped.due < plain.due
    ratings = {r.level: r.rating for r in db.query(ReviewLog).filter(ReviewLog.topic_id == "tool-shell")}
    assert ratings == {1: 2, 2: 3}  # FSRS Hard for the level you needed help on, Good otherwise


def test_kept_cards_go_to_the_lesson_and_question_writers(db, written):
    from swe_tutor.engine import notes

    lesson = _lesson(db)
    kept = _write(db, lesson, "example")
    kept.content = {**kept.content, "title": "Two appends", "body_md": "Run `echo a >> f` twice: f has two lines."}
    lesson_help.update(db, kept, kept=True)
    _write(db, lesson, "picture")  # not kept: not passed on
    told = notes.for_claude(db, "tool-shell", 1)
    assert "Two appends" in told and "f has two lines" in told and "Appending with >>" in told
    assert "Appending, pictured" not in told
    assert "Two appends" not in notes.for_claude(db, "tool-shell", 0)  # deeper levels stay out
    assert lesson_help.for_claude(db, "tool-shell", 1) in told


def test_the_nudge_after_a_miss_suggests_the_kind_of_help_the_part_suits():
    def part(text, steps=()):
        return {"skill": "x", "explanation_md": text, "worked_example": {"problem": "p", "steps": list(steps)}}

    assert lesson_help.nudge(part("Loop over it:\n\n```python\nfor x in xs:\n    total += x\n```")) == "trace"
    assert lesson_help.nudge(part("Run it.", [{"step": "`echo a >> log.txt`"}])) == "trace"  # code in the example
    assert lesson_help.nudge(part('```mermaid\nflowchart LR\n  A --> B\n```')) == "picture"
    assert lesson_help.nudge(part("The client sends a request, then the server replies.")) == "picture"
    assert lesson_help.nudge(part("Binary search is O(log n): doubling the input adds one step.")) == "chart"
    assert lesson_help.nudge(part("A variable is a name for a value.")) == "example"


def test_a_missed_lesson_question_comes_back_with_a_nudge(db, graph, fake_llm):
    from swe_tutor.engine import mastery
    from swe_tutor.engine import session as sess
    from swe_tutor.llm import generate
    from swe_tutor.llm.schemas import LessonContent, LessonPart, WorkedExample

    part = LessonPart(skill="Running a script", explanation_md="A script runs top to bottom.",
                      worked_example=WorkedExample(problem="Run it", steps=[], final_answer=""), questions=[CHECK])
    generate.store_lesson(db, "py-running-code", 2, "worked", LessonContent(
        title="t", hook="h", parts=[part], key_takeaways=[], common_mistakes=[]))
    mastery.infer_known(db, "py-running-code", 1)  # so the session teaches L2: a lesson first, no pretest
    s = sess.start_focus(db, "py-running-code")
    assert sess.current(db, s)["type"] == "lesson"
    sess.advance(db, s)
    step = sess._state(s)["current"]
    assert step["type"] == "check" and step["part"] == 0
    missed = sess.submit(db, s, {}, None, 20_000, dont_know=True)
    assert missed["score"] == 0
    assert missed["help_nudge"]["part"] == 0 and missed["help_nudge"]["kind"] in lesson_help.KINDS


def test_three_requests_on_a_part_offer_a_rewrite_of_it(db, written):
    lesson = _lesson(db, parts=(PART, {**PART, "skill": "Truncating with >"}))
    first = _write(db, lesson, "picture")
    [shown] = lesson_help.as_dicts(db, [first])
    assert shown["part_requests"] == 1 and not shown["rewrite_offer"]
    archived = _write(db, lesson, "example")
    lesson_help.update(db, archived, archived=True)  # still a request
    lesson_help.write(db, load_graph(db), {}, lesson, 1, "deeper")  # another part: not counted
    third = _write(db, lesson, "compare")
    [shown] = lesson_help.as_dicts(db, [third])
    assert shown["part_requests"] == 3 and shown["rewrite_offer"]


def test_a_part_rewrite_builds_in_the_help_and_keeps_its_questions(db, monkeypatch, written):
    from swe_tutor.llm.schemas import PartRewrite, WorkedExample, WorkedStep

    lesson = _lesson(db, parts=({**PART, "item_ids": [5, 6], "concepts": [{"name": "stale"}]},))
    help_ = _write(db, lesson, "example")
    help_.content = {**help_.content, "title": "Two appends", "body_md": "Run it twice: two lines."}
    asked = []

    def structured(purpose, system, prompt, output, **kw):
        asked.append((purpose, system, prompt))
        assert output is PartRewrite
        return PartRewrite(explanation_md="`>>` opens the file at its end, so each run adds a line.",
                           worked_example=WorkedExample(problem="Log twice", steps=[WorkedStep(step="echo a >> log", why_prompt="Why >>?", why_answer="It appends.")],
                                                        final_answer="two lines"))

    monkeypatch.setattr(lesson_help.llm, "structured", structured)
    monkeypatch.setattr(lesson_help, "_explain_code", lambda *a: None)
    part = lesson_help.rewrite_part(db, load_graph(db), {}, lesson, 0)
    purpose, system, prompt = asked[0]
    assert purpose == "lesson" and system == prompts.LESSON_WRITER  # the lesson writer's own cached prompt
    assert "`>>` adds to the end of a file." in prompt and "Two appends" in prompt and "Appending with >>" in prompt
    assert part["skill"] == "Appending with >>" and part["item_ids"] == [5, 6]  # same skill, same questions
    assert part["explanation_md"].startswith("`>>` opens") and part["worked_example"]["problem"] == "Log twice"
    assert "concepts" not in part and part["rewritten_at"]  # its "New to me" ideas are worked out again
    assert db.get(Lesson, lesson.id).content["parts"][0] == part
    [shown] = lesson_help.as_dicts(db, [help_])
    assert shown["part_requests"] == 0  # counted again from the rewrite


def test_codebase_lessons_are_not_rewritten_in_the_app(db, written):
    import copy
    from types import SimpleNamespace

    graph = copy.copy(load_graph(db))
    graph.topics = {**graph.topics, "tool-shell": SimpleNamespace(id="tool-shell", name="x", track_id="repo-x")}
    with pytest.raises(ValueError, match="Claude Code"):
        lesson_help.rewrite_part(db, graph, {}, _lesson(db), 0)
    with pytest.raises(ValueError, match="part"):
        lesson_help.rewrite_part(db, load_graph(db), {}, _lesson(db), 3)


def test_nothing_is_held_unsaved_while_claude_checks_the_question(db, written, monkeypatch):
    """Checking a question can call Claude, whose cost is logged in another session: with the card already
    sent to the database, SQLite is locked and the whole card fails."""
    from sqlalchemy import event

    from swe_tutor.llm import generate

    lesson, sent = _lesson(db), []
    db.commit()
    event.listen(db.get_bind(), "before_cursor_execute", lambda _c, _cur, sql, *_a: sent.append(sql))
    real = generate.validate_item

    def checking(*a, **kw):
        assert not any(sql.lstrip().upper().startswith(("INSERT", "UPDATE", "DELETE")) for sql in sent)
        return real(*a, **kw)

    monkeypatch.setattr(generate, "validate_item", checking)
    assert _write(db, lesson).item_id is not None
