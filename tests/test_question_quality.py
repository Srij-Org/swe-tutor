"""Whether a written question asks for everything it marks, and which key concept each question
tests (llm/quality.py): for new questions, and for the ones waiting unused in the bank."""

from datetime import UTC, datetime

import pytest

from swe_tutor.db.base import session_scope
from swe_tutor.db.models import Attempt, Item, StudySession
from swe_tutor.engine import session
from swe_tutor.llm import generate, quality
from swe_tutor.llm.client import LLMError, llm
from swe_tutor.llm.schemas import ConceptTag, ConceptTags, GeneratedItem, ItemBatch, RubricCheck, RubricRepair

TOPIC = "db-indexes"
CODE = "```python\nprint(1)\n```"


def _short(prompt="In a sentence, what does an index speed up?", rubric=("finds rows faster", "costs writes"), **kw):
    fields = {"kind": "short", "difficulty": 1, "prompt": prompt, "choices": [], "answer_index": -1, "expected_output": "",
              "parsons_lines": [], "starter_code": "", "tests": "", "reference_answer": "It finds rows faster.",
              "rubric": list(rubric), "explanation": "e", "concepts": []}
    return GeneratedItem(**{**fields, **kw})


@pytest.fixture
def claude(monkeypatch):
    """Canned replies by purpose, each used in turn (the last one repeats); an exception is raised."""
    replies: dict[str, list] = {}
    asked: list[str] = []

    def fake(purpose, system, prompt, output, **kw):
        asked.append(purpose)
        queue = replies[purpose]
        got = queue.pop(0) if len(queue) > 1 else queue[0]
        if isinstance(got, Exception):
            raise got
        return got

    monkeypatch.setattr(quality, "CHECK", True)
    quality._done.clear()
    monkeypatch.setattr(llm, "structured", fake)
    return replies, asked


FAIR = RubricCheck(unasked=[], why="")
UNFAIR = RubricCheck(unasked=[2], why="the cost to writes isn't asked for")
FIXED = "In a sentence or two, what does an index speed up, and what does it slow down?"


def _repair(prompt=FIXED, rubric=("finds rows faster", "costs writes"), unasked=(2,)):
    return RubricRepair(unasked=list(unasked), why="writes", prompt=prompt, rubric=list(rubric))


def test_a_fair_question_is_kept_as_it_is_after_one_fast_check(db, claude):
    replies, asked = claude
    replies["check_rubric"] = [FAIR]
    kept = generate.validate_item(_short())
    assert kept.prompt.startswith("In a sentence, what") and asked == ["check_rubric"]
    assert generate._to_row(TOPIC, 1, kept, "m").data["rubric_checked"] == quality.RULES


def test_the_stronger_model_can_overrule_the_fast_one(db, claude):
    replies, asked = claude
    replies.update(check_rubric=[UNFAIR], check_rubric_confirm=[_repair(prompt="", rubric=(), unasked=())])
    kept = generate.validate_item(_short())
    assert kept.prompt.startswith("In a sentence, what") and asked == ["check_rubric", "check_rubric_confirm"]


def test_a_question_marking_what_it_never_asked_for_is_reworded_once(db, claude):
    replies, _ = claude
    replies.update(check_rubric=[UNFAIR, FAIR], check_rubric_confirm=[_repair()])
    assert generate.validate_item(_short()).prompt == FIXED


def test_a_question_still_unfair_after_its_repair_is_dropped(db, claude):
    replies, _ = claude
    replies.update(check_rubric=[UNFAIR], check_rubric_confirm=[_repair()])
    assert generate.validate_item(_short()) is None


@pytest.mark.parametrize("repair", [
    _repair(prompt=""),  # nothing to ask
    _repair(rubric=()),  # nothing to mark
    _repair(prompt="What does this print, and why?"),  # lost the code it's about
    _repair(prompt=f"{CODE}\nSay that it prints one because print writes its argument to the terminal."),  # tells you
])
def test_a_repair_that_breaks_the_question_is_not_used(db, claude, repair):
    replies, _ = claude
    replies.update(check_rubric=[UNFAIR, FAIR], check_rubric_confirm=[repair])
    question = _short(f"{CODE}\nWhat does this print?",
                      reference_answer="It prints one because print writes its argument to the terminal.")
    assert generate.validate_item(question) is None


def test_a_question_is_kept_unmarked_when_the_check_cant_run(db, claude, monkeypatch):
    replies, _ = claude
    monkeypatch.setattr(quality, "_done", {"rubrics", "concepts"})
    replies["check_rubric"] = [LLMError("no credits")]
    kept = generate.validate_item(_short())
    assert kept is not None and "rubric_checked" not in generate._to_row(TOPIC, 1, kept, "m").data
    assert "rubrics" in quality._done  # the next start tries it: a call that keeps failing isn't paid for every 5 minutes


def test_only_written_questions_are_checked_and_never_files_from_outside(db, claude):
    _, asked = claude
    assert generate.validate_item(_short(kind="design")) and generate.validate_item(_short(), offline=True)
    assert generate.validate_item(_short(), rubric=False) and asked == []


def test_a_concept_is_matched_to_the_topics_own_wording():
    concepts = ["event loop", "thread", "Big-O", "best/worst case"]
    assert quality.match("The event loop", concepts) == "event loop"
    assert quality.match("Threads", concepts) == "thread"
    assert quality.match("big o", concepts) == "Big-O"
    assert quality.match("promises", concepts) == "" == quality.match("", concepts)


def test_new_questions_without_a_concept_are_tagged_as_they_are_stored(db, graph, claude):
    replies, asked = claude
    concepts = graph.topics[TOPIC].key_concepts
    replies.update(check_rubric=[FAIR], tag_concepts=[ConceptTags(tags=[ConceptTag(index=1, key_concept=concepts[1])])])
    batch = ItemBatch(items=[_short(key_concept=concepts[0].upper()), _short(key_concept="something else")])
    rows = generate.store_items(db, TOPIC, 1, ["short"], batch, "m")
    assert [r.data["key_concept"] for r in rows] == [concepts[0], concepts[1]]
    assert asked.count("tag_concepts") == 1


def test_a_retest_keeps_the_concept_of_the_question_it_retests(db, graph, claude, monkeypatch):
    replies, _ = claude
    concept = graph.topics[TOPIC].key_concepts[0]
    missed = Item(topic_id=TOPIC, level=1, kind="short", prompt="q", data={"rubric": ["r"], "key_concept": concept})
    db.add(missed)
    db.flush()
    attempt = Attempt(item_id=missed.id, context="practice", response={"text": "?"}, score=0.0, confidence=1, feedback={})
    db.add(attempt)
    db.flush()
    replies.update(check_rubric=[FAIR], generate_items=[ItemBatch(items=[_short()])], tag_concepts=[LLMError("off")])
    assert generate.write_retest(db, graph, attempt)[0].data["key_concept"] == concept


def test_a_lesson_is_asked_to_cover_the_key_concepts(db, graph):
    text = generate.lesson_request(db, graph, {}, TOPIC, 1)
    assert "key_concept" in text and all(f"- {c}" in text for c in graph.topics[TOPIC].key_concepts)


# ---------------------------------------------------------------- the bank


def _bank(**kw) -> int:
    with session_scope() as db:
        data = {"rubric": ["finds rows faster", "costs writes"], "reference_answer": "It finds rows faster.",
                "key_concept": "B-tree", **kw.pop("data", {})}
        item = Item(**{"topic_id": TOPIC, "level": 1, "kind": "short", "prompt": "What does an index speed up?", **kw}, data=data)
        db.add(item)
        db.flush()
        return item.id


def _get(item_id: int) -> tuple[str, dict, bool]:
    with session_scope() as db:
        item = db.get(Item, item_id)
        return item.prompt, dict(item.data), item.retired


def test_an_unused_question_in_the_bank_is_repaired_and_keeps_what_it_said(db, claude):
    db.commit()
    replies, asked = claude
    item = _bank()
    replies.update(check_rubric=[UNFAIR, FAIR], check_rubric_confirm=[_repair()])
    assert quality.check_bank() == 1
    prompt, data, retired = _get(item)
    assert prompt == FIXED and data["rubric_checked"] and not retired
    assert data["before_repair"]["prompt"] == "What does an index speed up?"
    asked.clear()
    assert quality.check_bank() == 0 and asked == []  # once each


def test_an_unused_question_that_cant_be_repaired_is_retired(db, claude):
    db.commit()
    replies, _ = claude
    item = _bank()
    replies.update(check_rubric=[UNFAIR], check_rubric_confirm=[_repair()])
    quality.check_bank()
    assert _get(item)[2] is True


def test_questions_answered_or_on_screen_or_drills_are_left_alone(db, claude):
    db.commit()
    _, asked = claude
    answered, showing = _bank(), _bank()
    _bank(topic_id="iv-design-high-level")  # interview drills have their own rules
    with session_scope() as s:
        s.add(Attempt(item_id=answered, context="practice", response={"text": "x"}, score=1.0, confidence=3, feedback={}))
        s.add(StudySession(kind="daily", state={"current": {"type": "check", "item_id": showing}, "queue": []}))
    assert quality.check_bank() == 0 and asked == []


def test_a_question_picked_before_but_never_answered_is_still_checked(db, claude):
    """Picked for a session that ended first, it was skipped for good and came back with 5 points (2026-12-19)."""
    db.commit()
    replies, _ = claude
    picked, queued = _bank(times_used=1), _bank()
    with session_scope() as s:
        s.add(StudySession(kind="daily", state={"current": None, "queue": [{"type": "check", "item_id": queued}]}))
    replies.update(check_rubric=[FAIR, FAIR])
    assert quality.check_bank() == 2
    assert {_get(i)[1]["rubric_checked"] for i in (picked, queued)} == {quality.RULES}


def test_one_left_on_screen_is_checked_once_its_session_ends(db, claude):
    db.commit()
    replies, asked = claude
    showing = _bank()
    with session_scope() as s:
        s.add(StudySession(id=77, kind="daily", state={"current": {"type": "practice", "item_id": showing}, "queue": []}))
    assert quality.check_bank() == 0 and asked == []
    with session_scope() as s:
        s.get(StudySession, 77).ended_at = datetime.now(UTC)
    replies["check_rubric"] = [FAIR]
    assert quality.check_bank() == 1


def test_what_your_session_has_coming_up_is_checked_first(db, graph, claude, monkeypatch):
    db.commit()
    replies, _ = claude
    _bank()
    other = next(t for t in sorted(graph.topics) if t > TOPIC and not t.startswith("iv-"))
    coming = _bank(topic_id=other)
    with session_scope() as s:
        s.add(StudySession(kind="daily", state={"current": None, "queue": [{"type": "practice", "topic_id": other, "level": 1}]}))
    monkeypatch.setattr(quality, "RUBRICS_AT_ONCE", 1)
    replies["check_rubric"] = [FAIR]
    quality.check_bank()
    assert _get(coming)[1].get("rubric_checked") == quality.RULES


def test_a_case_with_too_many_points_is_asked_only_if_theres_nothing_else(db, graph, claude):
    db.commit()
    long = _bank(kind="scenario", level=4, data={"rubric": ["a", "b", "c", "d", "e"]})
    pick = lambda **kw: generate.select_item(db, graph, {}, TOPIC, 4, ["scenario"], generate=False, **kw).id  # noqa: E731
    assert pick() == long
    fine = _bank(kind="scenario", level=4, prompt="Another case", data={"rubric": ["a", "b", "c", "d"]})
    assert pick() == fine


def test_a_question_answered_while_claude_was_checking_it_is_not_changed(db, claude, monkeypatch):
    db.commit()
    item = _bank()

    def answered_meanwhile(w, topic):
        with session_scope() as s:
            s.add(Attempt(item_id=item, context="practice", response={"text": "x"}, score=1.0, confidence=3, feedback={}))
        return quality.Written("short", FIXED, ["finds rows faster"], w.reference, checked=True)

    monkeypatch.setattr(quality, "fair", answered_meanwhile)
    quality.check_bank()
    assert _get(item)[0] == "What does an index speed up?"


def test_untagged_bank_questions_of_any_kind_are_tagged_once(db, graph, claude):
    concept = graph.topics[TOPIC].key_concepts[0]
    db.commit()
    replies, asked = claude
    blank = _bank(kind="mcq", data={"key_concept": ""})
    none_fits = _bank(kind="mcq", data={"key_concept": ""}, prompt="Something else")
    replies["tag_concepts"] = [ConceptTags(tags=[ConceptTag(index=1, key_concept=concept), ConceptTag(index=2, key_concept="")])]
    quality.check_bank()
    assert _get(blank)[1]["key_concept"] == concept and _get(none_fits)[1]["key_concept"] == ""
    asked.clear()
    quality.check_bank()
    assert asked == []


def test_the_bank_waits_when_claude_cant_run_the_budget_is_spent_or_reads_are_saved(db, claude, monkeypatch):
    db.commit()
    replies, asked = claude
    item = _bank()
    replies["check_rubric"] = [LLMError("no credits")]
    quality.check_bank()
    assert "rubric_checked" not in _get(item)[1] and asked == ["check_rubric"]  # tried, and tried again next time
    asked.clear()
    from swe_tutor.db import meter
    from swe_tutor.llm import client

    with monkeypatch.context() as m:
        m.setattr(meter, "saving", lambda: True)
        quality.check_bank()
    with monkeypatch.context() as m:
        m.setattr(client, "budget_status", lambda *a: {"exceeded": True})
        quality.check_bank()
    assert asked == []


def test_a_bank_question_with_no_points_listed_is_left_as_it_is(db, claude):
    db.commit()
    _, asked = claude
    item = _bank(data={"rubric": []})
    quality.check_bank()
    assert _get(item)[2] is False and asked == []


# ---------------------------------------------------------------- case questions

THREE = ["commits each step", "runs the eval after each", "says what it costs"]
LABELS = ["how you'd set it up", "when you'd run the eval", "what that costs you"]


def _case(rubric=THREE, **kw):
    return _short("A step broke the eval. How would you set this up, when would you run the eval, and what does it cost?",
                  rubric, **{"kind": "scenario", "reference_answer": "Commit after each step and run the eval there.", **kw})


def test_a_case_question_says_what_it_is_marked_on(db, claude):
    replies, _ = claude
    replies["check_rubric_confirm"] = [RubricRepair(unasked=[], marked_on=LABELS)]
    row = generate._to_row(TOPIC, 3, generate.validate_item(_case(), level=3), "m")
    row.id = 1
    payload = session.item_payload(row)
    assert payload["marked_on"] == LABELS and "rubric" not in payload


@pytest.mark.parametrize("labels", [
    LABELS[:2],  # not one for each point
    [*LABELS[:2], ""],
    [*LABELS[:2], "commit after each step and run the eval there"],  # the answer
    [*LABELS[:2], "x" * 200],
])
def test_labels_that_cant_be_shown_are_left_out(db, claude, labels):
    replies, _ = claude
    replies["check_rubric_confirm"] = [RubricRepair(unasked=[], marked_on=labels)]
    assert "marked_on" not in generate._to_row(TOPIC, 3, generate.validate_item(_case(), level=3), "m").data


def test_recall_questions_dont_say_what_they_are_marked_on(db, claude):
    replies, _ = claude
    replies["check_rubric"] = [RubricCheck(unasked=[], marked_on=["a", "b"])]
    replies["check_rubric_confirm"] = [RubricRepair(unasked=[], marked_on=["a", "b"])]
    assert generate.validate_item(_short(), level=3)._marked_on == []
    assert generate.validate_item(_case(["a", "b"]), level=2)._marked_on == []


def test_a_case_with_too_many_points_is_cut_down_or_dropped(db, claude):
    replies, asked = claude
    four = [*THREE, "undoes the bad step"]
    replies.update(check_rubric=[FAIR],
                   check_rubric_confirm=[RubricRepair(unasked=[], rubric=THREE, marked_on=LABELS)])
    kept = generate.validate_item(_case(four), level=3)
    assert kept.rubric == THREE and kept.prompt == _case().prompt and kept._marked_on == LABELS
    asked.clear()
    assert generate.validate_item(_case(four), level=4).rubric == four and asked == ["check_rubric_confirm"]  # four are fine at L4
    replies["check_rubric_confirm"] = [RubricRepair(unasked=[1], prompt="Shorter?", rubric=four)]
    assert generate.validate_item(_case(four), level=3) is None


def test_a_design_question_is_only_labelled(db, claude):
    replies, asked = claude
    replies["check_rubric"] = [RubricCheck(unasked=[1], marked_on=LABELS)]
    kept = generate.validate_item(_case(kind="design"), level=5)
    assert kept._marked_on == LABELS and asked == ["check_rubric"]


def test_the_bank_is_gone_through_again_under_new_rules_case_questions_first(db, claude, monkeypatch):
    db.commit()
    replies, _ = claude
    replies.update(check_rubric=[FAIR], check_rubric_confirm=[RubricRepair(unasked=[], marked_on=LABELS[:2])])
    recall = _bank(data={"rubric_checked": True})
    case = _bank(kind="scenario", level=3, data={"rubric_checked": True})
    monkeypatch.setattr(quality, "RUBRICS_AT_ONCE", 1)
    quality.check_bank()
    assert _get(case)[1]["marked_on"] == LABELS[:2] and _get(recall)[1]["rubric_checked"] is True
    quality.check_bank()
    assert _get(recall)[1]["rubric_checked"] == quality.RULES


# ---------------------------------------------------------------- marking


def _marked(monkeypatch, *points):
    from swe_tutor.llm import grade
    from swe_tutor.llm.schemas import AskedPoint, StudyGrade

    got = StudyGrade(points=[AskedPoint(asked_for=a, met=m, note="n") for a, m in points], misconceptions=[], feedback="f")
    monkeypatch.setattr(llm, "structured", lambda *_a, **_kw: got)
    item = Item(topic_id=TOPIC, level=4, kind="scenario", prompt="How would you find it?",
                data={"rubric": [f"point {n}" for n in range(len(points))]})
    return grade.grade_with_claude(item, {"text": "commit each step"}, deep=True)


def test_a_point_the_question_never_asked_for_is_left_out_of_the_marks(monkeypatch):
    out = _marked(monkeypatch, ("finding it", "yes"), ("None.", "no"))
    assert out.score == 1.0 and out.feedback["missing"] == []
    assert [p["asked"] for p in out.feedback["points"]] == [True, False]


def test_an_answer_is_never_marked_on_nothing(monkeypatch):
    out = _marked(monkeypatch, ("none", "no"), ("none", "partly"))
    assert out.score == 0.25 and all(p["asked"] for p in out.feedback["points"])
