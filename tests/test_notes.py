"""Notes in your own words, and the Progress tab's history."""

from datetime import timedelta

from swe_tutor.db.models import Attempt, Item, LearnerNote, ProgressEvent
from swe_tutor.engine import mastery, scheduler, stats
from swe_tutor.engine import notes as learner_notes
from swe_tutor.engine import session as sess
from swe_tutor.engine.prepare import preparer


def _attempt(db, feedback, topic="tool-shell", level=2, score=0.4):
    item = Item(topic_id=topic, level=level, kind="short", prompt="What does `>` do to an existing file?",
                model="fake", data={"explanation": "It replaces the file. `>>` appends instead.", "rubric": []})
    db.add(item)
    db.flush()
    a = Attempt(item_id=item.id, context="practice", response={"text": "adds a line"}, score=score, feedback=feedback)
    db.add(a)
    db.flush()
    return a


def test_note_prompts_are_the_points_you_missed(db):
    points = [{"point": "`>` truncates the file first", "met": "no", "note": ""},
              {"point": "the old contents are gone", "met": "partly", "note": ""},
              {"point": "it writes stdout to the file", "met": "yes", "note": ""}]
    assert learner_notes.note_prompts(_attempt(db, {"points": points})) == [
        "`>` truncates the file first", "the old contents are gone"]
    # Without rubric points (multiple choice, code): the explanation's key idea.
    assert learner_notes.note_prompts(_attempt(db, {})) == ["It replaces the file."]


def test_a_note_is_checked_and_listed_by_level(db, graph, fake_llm):
    a = _attempt(db, {})
    wrong = learner_notes.create(db, "tool-shell", 2, "WRONG: > appends to the file", a.id)
    right = learner_notes.create(db, "tool-shell", 1, "pwd prints where I am")
    db.commit()
    learner_notes.check_later(wrong.id)
    learner_notes.check_later(right.id)
    preparer.drain()
    db.expire_all()
    assert db.get(LearnerNote, wrong.id).check["ok"] is False
    assert "appends" in db.get(LearnerNote, wrong.id).check["comment"]
    assert db.get(LearnerNote, right.id).check == {**db.get(LearnerNote, right.id).check, "ok": True}
    assert [n.level for n in learner_notes.notes_for(db, "tool-shell")] == [1, 2]  # lower levels first
    assert [n.level for n in learner_notes.notes_for(db, "tool-shell", 1)] == [1]
    # Claude builds on them when writing a lesson or a re-test.
    from swe_tutor.llm import generate

    assert "pwd prints where I am" in generate.lesson_request(db, graph, {}, "tool-shell", 2)
    assert "pwd prints where I am" in generate.retest_request(db, graph, a)[0]


def test_a_note_says_whether_its_check_is_coming(db, graph, fake_llm):
    note = learner_notes.create(db, "tool-shell", 1, "pwd prints where I am")
    db.commit()
    learner_notes.check_later(note.id)
    assert learner_notes.as_dict(db, note)["checking"]
    preparer.clear()  # as with no API key or no credits: what's queued is dropped, and nothing tries again
    assert learner_notes.as_dict(db, note)["check"] is None and not learner_notes.as_dict(db, note)["checking"]
    learner_notes.check_now(db, note)
    checked = learner_notes.as_dict(db, note)
    assert checked["check"]["ok"] and not checked["checking"]


def test_checking_now_takes_over_the_queued_check(db, graph, fake_llm):
    note = learner_notes.create(db, "tool-shell", 1, "pwd prints where I am")
    db.commit()
    learner_notes.check_later(note.id)
    learner_notes.check_now(db, note)
    preparer.drain()
    assert fake_llm.count(("note_check",)) == 1  # paid for once


def test_a_note_edited_while_it_is_checked_is_checked_again(db, graph, fake_llm, monkeypatch):
    from swe_tutor.db.base import session_scope
    from swe_tutor.llm.client import llm

    note = learner_notes.create(db, "tool-shell", 1, "WRONG: pwd prints my name")
    db.commit()
    first = llm.structured

    def while_you_edit(*a, **kw):
        out = first(*a, **kw)
        if fake_llm.count(("note_check",)) == 1:
            with session_scope() as other:
                learner_notes.update(other, other.get(LearnerNote, note.id), text="pwd prints where I am")
        return out

    monkeypatch.setattr(llm, "structured", while_you_edit)
    learner_notes.check(note.id)
    db.refresh(note)
    assert note.check["ok"]  # the check is of the words it says now


def test_your_note_comes_back_after_you_answer_and_peeking_counts_as_a_hint(db, graph, fake_llm):
    mastery.infer_known(db, "py-running-code", 1)
    learner_notes.create(db, "py-running-code", 1, "print shows output; a script runs top to bottom")
    s = sess.start_focus(db, "py-running-code")
    assert sess.current(db, s)["type"] == "lesson"
    lesson = sess.current(db, s)
    assert [n["text"] for n in lesson["my_notes"]] == ["print shows output; a script runs top to bottom"]
    sess.advance(db, s)
    step = sess.current(db, s)
    assert step["context"] == "practice" and step["has_notes"]
    assert sess.open_notes(db, s)[0]["level"] == 1
    result = sess.submit(db, s, {"choice": 1}, 3, 20_000)  # wrong
    assert db.get(Attempt, result["attempt_id"]).hints_used == 1  # opening notes was help
    assert result["your_note"]["text"].startswith("print shows output")
    assert result["note_prompts"] == ["because"]  # the explanation's key idea


def test_the_vault_topic_note_lists_your_notes_by_level(db, graph, fake_llm, tmp_path):
    from swe_tutor.vault import notes
    from swe_tutor.vault.writer import Vault

    vault = Vault(tmp_path / "v")
    vault.ensure()
    note = learner_notes.create(db, "tool-shell", 2, "`>` replaces, `>>` appends")
    note.check = {"ok": False, "comment": "Close: `>` truncates first."}
    learner_notes.create(db, "tool-shell", 1, "pwd prints where I am")
    notes.write_topic_note(db, graph, "tool-shell", vault)
    text = vault.path(notes.topic_rel(graph.topics["tool-shell"])).read_text()
    assert "## 📝 My fix notes" in text
    assert text.index("**L1") < text.index("pwd prints") < text.index("**L2") < text.index("`>` replaces")
    assert "Close: `>` truncates first." in text


def test_progress_events_are_recorded(db, graph, fake_llm):
    from fsrs import Rating

    s = sess.start_focus(db, "py-running-code")
    sess.current(db, s)
    sess.submit(db, s, {"choice": 1}, 2, 10_000)  # the pretest: no evidence, no event
    assert db.query(ProgressEvent).count() == 0
    # The first passed spaced review confirms a level.
    unit = scheduler.ensure_unit(db, "py-loops", 1)
    scheduler.review(db, unit, Rating.Good, scheduler.now_utc() + timedelta(days=3))
    assert [(e.kind, e.topic_id) for e in db.query(ProgressEvent)] == [("confirmed", "py-loops")]


def test_learning_and_losing_a_level_are_recorded(db, graph, fake_llm):
    mastery.infer_known(db, "py-running-code", 1)
    s = sess.start_focus(db, "py-running-code")
    sess.current(db, s)
    sess.advance(db, s)
    for _ in range(2):
        sess.current(db, s)
        r = sess.submit(db, s, {"choice": 0}, 3, 20_000)
        sess.advance(db, s)
        if r["newly_mastered"]:
            break
    assert ("learned", "py-running-code", 2) in [(e.kind, e.topic_id, e.level) for e in db.query(ProgressEvent)]


def test_progress_numbers(db, graph, fake_llm):
    learner_notes.create(db, "tool-shell", 1, "note")
    for score in (1.0, 0.0, 0.0, 1.0):
        _attempt(db, {}, topic="math-statistics", level=2, score=score)
    db.add(ProgressEvent(topic_id="py-loops", level=1, kind="learned"))
    db.add(ProgressEvent(topic_id="py-loops", level=1, kind="confirmed"))
    db.add(mastery.Mastery(topic_id="py-loops", level=1, alpha=9.0, beta=1.0, direct_attempts=3, streak=3))
    db.flush()
    p = stats.progress(db, graph)
    assert p["hero"]["learned"] == 1 and p["hero"]["confirmed"] == 1
    assert p["growth"][-1] == {"day": p["growth"][-1]["day"], "learned": 1, "confirmed": 1}
    assert p["accuracy_weekly"][-1]["count"] == 4 and p["accuracy_weekly"][-1]["right"] == 0.5
    assert p["worst"][0]["name"] == graph.topics["math-statistics"].name and p["worst"][0]["misses"] == 2
    assert p["best"][0]["topic_id"] == "py-loops"
    assert {m["label"] for m in p["milestones"]} >= {"First level learned", "First note in your own words"}
    assert len(p["daily_minutes"]) >= 7 * (stats.PROGRESS_WEEKS - 1)


def test_the_note_shown_after_answering_is_about_that_question(db):
    def item(prompt, concept):
        row = Item(topic_id="tool-editor", level=1, kind="mcq", prompt=prompt, model="fake",
                   data={"concepts": [{"name": concept, "what": "", "phrase": ""}]})
        db.add(row)
        db.flush()
        return row

    def note_on(row, text, part=""):
        a = Attempt(item_id=row.id, context="check", response={}, score=0.0, feedback={})
        db.add(a)
        db.flush()
        return learner_notes.create(db, "tool-editor", 1, text, a.id, part=part)

    search, debug, again = item("Search every file?", "Workspace search"), item("Step over?", "Stepping"), \
        item("Find load_config everywhere?", "Workspace-wide search")
    on_search = note_on(search, "Cmd+Shift+F searches the project")
    on_debug = note_on(debug, "Step over runs the line without entering calls")  # the newest
    assert learner_notes.for_question(db, debug) == (on_debug, "question")
    assert learner_notes.for_question(db, again) == (on_search, "idea")
    from_lesson = learner_notes.create(db, "tool-editor", 1, "Search finds text", part="Searching")
    assert learner_notes.for_question(db, again, part="Searching") == (from_lesson, "part")
    other = item("What is an extension?", "Extensions")
    assert learner_notes.for_question(db, other) == (from_lesson, "latest")  # nothing closer: the newest, said so


def test_a_retest_after_i_dont_know_asks_for_the_answer_not_a_fixed_misconception(db, graph):
    from swe_tutor.llm import generate

    wrong = _attempt(db, {"misconceptions": ["`>` appends"]})
    assert "misconception is now fixed" in generate.retest_request(db, graph, wrong)[0]
    idk = _attempt(db, {"verdict": "dont_know"}, score=0.0)
    idk.dont_know, idk.response = True, {}
    prompt = generate.retest_request(db, graph, idk)[0]
    assert "they said they did not know" in prompt
    assert "misconception" not in prompt and "can now produce" in prompt
