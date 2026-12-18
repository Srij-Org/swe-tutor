"""What a review asks: first what its level was learned without, then a produced answer and a picked one in
turn, on a key concept not shown yet if there is one; and a right pick never counts as easy."""

from datetime import timedelta

from fsrs import Rating

from swe_tutor.db.models import Attempt, Item, Mastery
from swe_tutor.engine import gates, mastery, prepare, scheduler
from swe_tutor.engine import session as sess
from swe_tutor.llm import batch

TOPIC = "db-indexes"


def _learned(db, level, topic=TOPIC, **shown):
    mastery.infer_known(db, topic, level)
    row = db.get(Mastery, (topic, level))
    for name, value in {"produced": True, "applied": True, **shown}.items():
        setattr(row, name, value)
    db.flush()
    return row


def _item(db, kind, level=1, concept=""):
    item = Item(topic_id=TOPIC, level=level, kind=kind, prompt=f"q{db.query(Item).count()}", model="fake",
                data={"key_concept": concept, "rubric": ["r"], "choices": ["a", "b"], "answer_index": 0})
    db.add(item)
    db.flush()
    return item


def _reviewed(db, kind, level=1, context="review"):
    db.add(Attempt(item_id=_item(db, kind, level).id, context=context, response={}, score=1.0, feedback={}))
    db.flush()


def _review(db, graph, level=1, **extra):
    [step] = sess.review_formats(db, graph, [{"type": "review", "topic_id": TOPIC, "level": level, **extra}])
    return step


def test_a_first_review_asks_for_an_answer_you_produce_then_formats_take_turns(db, graph):
    _learned(db, 1)
    _reviewed(db, "mcq", context="practice")  # only its own reviews count
    assert set(_review(db, graph)["kinds"]) <= mastery.PRODUCED_KINDS
    _reviewed(db, "short")
    assert set(_review(db, graph)["kinds"]) <= mastery.RECOGNITION_KINDS
    _reviewed(db, "mcq")
    assert set(_review(db, graph)["kinds"]) <= mastery.PRODUCED_KINDS
    _reviewed(db, "short", level=2)  # another level's review changes nothing here
    assert set(_review(db, graph)["kinds"]) <= mastery.PRODUCED_KINDS


def test_a_review_first_asks_for_what_the_level_was_learned_without(db, graph):
    _learned(db, 3, applied=False)
    step = _review(db, graph, level=3)
    assert step["transfer"] and step["kinds"] and set(step["kinds"]) <= mastery.APPLIED_KINDS
    _learned(db, 2, produced=False)
    _reviewed(db, "short", level=2)
    assert _review(db, graph, level=2)["prove"]


def test_transfer_contrast_and_phone_reviews_keep_their_kinds(db, graph):
    _learned(db, 1)
    for extra in ({"kinds": ["fix"], "transfer": True}, {"kinds": ["contrast"], "contrast": "x"}, {"phone": True}):
        assert _review(db, graph, **extra) == {"type": "review", "topic_id": TOPIC, "level": 1, **extra}


def test_a_review_asks_about_a_concept_not_shown_yet(db, graph):
    concepts = graph.topics[TOPIC].key_concepts
    mastery.show(db, TOPIC, 1, mastery.Evidence(1.0, 1.0, concept=concepts[0]))
    _learned(db, 1)
    shown = _item(db, "short", concept=concepts[0])
    step = _review(db, graph)
    [need] = prepare.needs(db, graph, [step], set())  # while one on a missing concept is written ahead
    assert need.concepts == tuple(concepts[1:])
    assert prepare.readiness(db, graph, [step], set()) == [True]  # asked with what's waiting, never held up
    assert sess._resolve_item(db, graph, step, set()).id == shown.id
    gap = _item(db, "short", concept=concepts[2])
    assert sess._resolve_item(db, graph, step, set()).id == gap.id
    assert not gates.aimed({**step, "phone": True}) and not gates.aimed({**step, "contrast": "x"})


def test_a_right_pick_is_never_rated_easy():
    sure = {"confidence": 4, "hints_used": 0, "assisted": False, "slow": False}
    assert scheduler.rating_for(1.0, **sure, kind="mcq") == Rating.Good
    assert scheduler.rating_for(1.0, **sure, kind="short") == Rating.Easy
    assert scheduler.rating_for(0.0, **sure, kind="mcq") == Rating.Again


def test_the_overnight_stock_up_writes_the_kind_the_review_will_ask(db, graph):
    _learned(db, 1)
    scheduler.ensure_unit(db, TOPIC, 1).due = scheduler.now_utc() + timedelta(hours=30)  # not due today
    _reviewed(db, "short")
    [step] = [st for st in batch.stockup_steps(db, graph) if st["type"] == "review" and st["topic_id"] == TOPIC]
    assert set(step["kinds"]) <= mastery.RECOGNITION_KINDS
