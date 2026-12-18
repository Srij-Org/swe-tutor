"""What a level needs besides right answers (engine/gates.py): a practice answer, an applied one from
L3, and every key concept, however the answers arrive."""

import pytest

from swe_tutor.db.models import Attempt, Item, Mastery, ProgressEvent, StudySession
from swe_tutor.engine import gates, hard, mastery, pace, prepare, rescore
from swe_tutor.engine import session as sess
from swe_tutor.llm import generate, quality
from swe_tutor.llm.schemas import ConceptTag, ConceptTags, ItemBatch

TOPIC = "db-indexes"  # B-tree, composite index, covering index, selectivity, index write cost


@pytest.fixture
def concepts(graph):
    return graph.topics[TOPIC].key_concepts


def _item(db, level=1, kind="short", concept="", topic=TOPIC, **kw):
    item = Item(topic_id=topic, level=level, kind=kind, prompt=f"q{db.query(Item).count()} {concept}", model="fake",
                data={"key_concept": concept, "rubric": ["r"]}, **kw)
    db.add(item)
    db.flush()
    return item


def _answer(db, graph, context="practice", score=1.0, step=None, **kw):
    """One answer, applied the way a session applies it. Returns its effects."""
    item = _item(db, **kw)
    s = db.query(StudySession).first() or StudySession(kind="focus", state={"queue": [], "history": []})
    db.add(s)
    attempt = Attempt(item_id=item.id, item=item, context=context, response={}, score=score, confidence=3, feedback={})
    db.add(attempt)
    db.flush()
    effects = sess.apply_learning(db, s, graph, step or {"type": context, "topic_id": item.topic_id, "level": item.level,
                                                         "item_id": item.id}, item, attempt)
    return {**effects, "attempt": attempt, "session": s}


def _learned(db, level=1, topic=TOPIC):
    return mastery.is_mastered(db.get(Mastery, (topic, level)))


def test_a_level_is_learned_once_every_key_concept_is_right(db, graph, concepts):
    for c in concepts[:-1]:
        assert not _answer(db, graph, concept=c)["newly_mastered"]
    assert not _answer(db, graph, concept=concepts[0])["newly_mastered"]  # the same idea again shows nothing new
    assert not _answer(db, graph, concept=concepts[-1], score=0.7)["newly_mastered"]  # partly right isn't right
    assert _answer(db, graph, concept=concepts[-1])["newly_mastered"]


def test_a_lessons_checks_cover_concepts_but_never_learn_the_level_alone(db, graph, concepts):
    for c in concepts:
        _answer(db, graph, "check", concept=c)
    assert not _learned(db)
    assert _answer(db, graph, concept=concepts[0])["newly_mastered"]


def test_level_three_needs_an_applied_answer(db, graph, concepts):
    for c in concepts:
        _answer(db, graph, level=3, kind="short", concept=c)
    assert not _learned(db, 3) and _learned(db, 1)  # deeper answers show the levels below
    assert _answer(db, graph, level=3, kind="scenario", concept=concepts[0])["newly_mastered"]


def test_credit_from_an_advanced_topic_cant_learn_a_level_still_missing_something(db, graph, concepts):
    _answer(db, graph, concept=concepts[0])
    row = db.get(Mastery, (TOPIC, 1))
    strong = mastery.Evidence(1.0, 40.0)
    mastery.credit_prerequisite(db, TOPIC, 1, strong, 1.0, gates.gate(graph, TOPIC, 1))
    assert not mastery.is_mastered(row)


def test_levels_already_learned_or_placed_stay_learned(db, graph, concepts):
    mastery.infer_known(db, TOPIC, 2)
    _answer(db, graph, "review", level=2, concept=concepts[0])
    assert _learned(db, 1) and _learned(db, 2)


def test_drills_and_codebases_keep_their_own_rules(graph):
    assert gates.gate(graph, "iv-design-requirements", 1) == mastery.NO_GATE
    assert gates.gate(graph, "no-such-topic", 1) == mastery.NO_GATE


def test_covering_a_wide_topic_isnt_mistaken_for_struggling(db, graph, concepts):
    key = f"{TOPIC}:1"
    for c in concepts:
        got = _answer(db, graph, concept=c)
        assert got["attempt"].feedback["new_concept"] is True
    assert got["session"].state["practice_counts"][key] == 0
    assert "new_concept" not in _answer(db, graph, concept=concepts[0])["attempt"].feedback
    row = db.get(Mastery, (TOPIC, 1))
    row.alpha, row.beta, row.direct_attempts = 2.0, 2.0, hard.HARD_ANSWERS + len(concepts) - 1
    assert hard.is_hard(db, TOPIC, 1) is None
    row.direct_attempts += 1
    assert hard.is_hard(db, TOPIC, 1) is not None


def test_the_daily_cap_leaves_out_new_concepts(db, graph, concepts):
    for i in range(pace.DAILY_CAP):
        item = _item(db, concept=concepts[i % 5])
        db.add(Attempt(item_id=item.id, context="practice", response={}, score=1.0, confidence=3,
                       feedback={"new_concept": True} if i else {}))
    db.flush()
    assert pace.levels(db, {})[0] == {}


def test_practice_asks_about_a_concept_still_to_show(db, graph, concepts, monkeypatch):
    _answer(db, graph, concept=concepts[0])
    _item(db, concept=concepts[0])
    due = _item(db, concept=concepts[3])
    step = {"type": "practice", "topic_id": TOPIC, "level": 1}
    assert sess._resolve_item(db, graph, step, set()).id == due.id


def test_a_question_on_a_missing_concept_is_written_before_another_on_one_shown(db, graph, concepts, monkeypatch):
    _answer(db, graph, concept=concepts[0])
    _item(db, concept=concepts[0])
    step = {"type": "practice", "topic_id": TOPIC, "level": 1}
    assert prepare.readiness(db, graph, [step], set()) == [False]
    [need] = prepare.needs(db, graph, [step], set())
    assert need.concepts == tuple(concepts[1:])
    asked = []

    def write(db, graph, edges, topic_id, level, kinds, concepts=None, **kw):
        asked.append(list(concepts))
        return [_item(db, concept=concepts[0])]

    monkeypatch.setattr(generate, "generate_items", write)
    assert sess._resolve_item(db, graph, step, set()).data["key_concept"] == concepts[1]
    assert asked == [concepts[1:]]


def test_a_concept_no_question_can_be_written_on_stops_holding_the_level_back(db, graph, concepts, monkeypatch):
    monkeypatch.setattr(generate.llm, "structured", lambda *a, **kw: ItemBatch(items=[]))
    for _ in range(mastery.WRITE_TRIES):
        generate.generate_items(db, graph, {}, TOPIC, 1, ["short"], concepts=[concepts[4]])
    for c in concepts[:4]:
        last = _answer(db, graph, concept=c)
    assert last["newly_mastered"] and db.get(Mastery, (TOPIC, 1)).covered[concepts[4]] == "waived"


def test_the_countdown_says_what_is_left(db, graph, concepts):
    needs = gates.gate(graph, TOPIC, 3)
    fresh = mastery.right_to_learn(None, 3, needs=needs)
    assert (fresh["needed"], fresh["gate"], fresh["concepts_left"]) == (5, "concepts", 5)
    for c in concepts:
        _answer(db, graph, level=3, concept=c)
    left = mastery.right_to_learn(db.get(Mastery, (TOPIC, 3)), 3, needs=needs)
    assert (left["needed"], left["gate"], left["concepts_left"]) == (1, "applied", 0)


def test_near_the_line_practice_asks_for_the_kind_still_missing(db, graph, concepts):
    for c in concepts:
        _answer(db, graph, level=3, kind="short", concept=c)
    kinds = sess.practice_kinds(db, graph, {"type": "practice", "topic_id": TOPIC, "level": 3})
    assert kinds and set(kinds) <= mastery.APPLIED_KINDS


# ---------------------------------------------------------------- history


def test_the_backfill_reads_what_past_answers_show_and_moves_no_level(db, graph, concepts):
    mastery.infer_known(db, TOPIC, 2)
    for context, concept, score in (("check", concepts[0], 1.0), ("pretest", concepts[1], 1.0), ("practice", concepts[2], 0.5)):
        db.add(Attempt(item_id=_item(db, level=2, concept=concept).id, context=context, response={}, score=score,
                       confidence=3, feedback={}))
    db.flush()
    events = db.query(ProgressEvent).count()
    assert gates.backfill(db) == 1 and gates.backfill(db) == 0  # once
    row = db.get(Mastery, (TOPIC, 2))
    assert row.covered == {concepts[0]: "right"} and not row.practised
    assert _learned(db, 2) and db.query(ProgressEvent).count() == events


def test_an_answered_question_tagged_later_counts_for_its_concept(db, graph, concepts, monkeypatch):
    monkeypatch.setattr(quality, "CHECK", True)
    quality._done.clear()
    _answer(db, graph)  # right, on a question that named no concept
    db.commit()
    monkeypatch.setattr(quality.llm, "structured",
                        lambda *a, **kw: ConceptTags(tags=[ConceptTag(index=1, key_concept=concepts[2])]))
    assert quality._tag_bank() == 1
    db.expire_all()
    assert db.get(Mastery, (TOPIC, 1)).covered == {concepts[2]: "right"}


def test_a_remark_cant_learn_a_level_still_missing_something(db, graph, concepts):
    for _ in range(3):
        db.add(Attempt(item_id=_item(db, concept=concepts[0]).id, context="practice", response={}, score=1.0,
                       confidence=3, feedback={}))
    db.flush()
    learned, lost = rescore.adopt_replay(db, graph)
    assert (TOPIC, 1) not in learned and not _learned(db)


def test_new_to_me_forgets_what_a_placed_level_showed(db, graph, concepts):
    mastery.infer_known(db, TOPIC, 1)
    mastery.show(db, TOPIC, 1, mastery.Evidence(1.0, 1.0, concept=concepts[0], practised=True))
    mastery.mark_unfamiliar(db, TOPIC)
    row = db.get(Mastery, (TOPIC, 1))
    assert row.covered == {} and not row.practised
