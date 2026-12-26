"""Background preparation: the worker pool, what gets prepared, serving what's ready, and batches."""

import json
import threading
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest

from swe_tutor.db.models import Item, Lesson, LLMBatch, LLMCall, StudySession
from swe_tutor.engine import diagnostic, mastery, prepare, scheduler
from swe_tutor.engine import session as sess
from swe_tutor.engine.prepare import Preparer
from swe_tutor.llm.client import NoCredits, RateLimited

# ---------------------------------------------------------------- the worker pool


def test_jobs_run_most_urgent_first_and_dedup():
    p, ran = Preparer(), []
    assert p.submit(("a",), lambda: ran.append("a"), 5)
    assert p.submit(("b",), lambda: ran.append("b"), 1)
    assert p.submit(("c",), lambda: ran.append("c"), 3)
    assert not p.submit(("a",), lambda: ran.append("a2"), 9)  # already queued, not more urgent
    assert p.drain() == 3
    assert ran == ["b", "c", "a"]


def test_a_more_urgent_submit_bumps_the_queued_job():
    p, ran = Preparer(), []
    p.submit(("x",), lambda: ran.append("x"), 10)
    p.submit(("y",), lambda: ran.append("y"), 5)
    assert p.submit(("x",), lambda: ran.append("x-bumped"), 1)
    p.drain()
    assert ran == ["x-bumped", "y"]


def test_wait_for_takes_over_a_queued_job():
    p, ran = Preparer(), []
    p.submit(("k",), lambda: ran.append("k"), 1)
    p.wait_for(("k",))  # returns at once: the caller will make it itself
    assert p.drain() == 0 and ran == []


def test_wait_for_waits_for_a_running_job():
    p = Preparer()
    started, release, finished = threading.Event(), threading.Event(), []

    def slow():
        started.set()
        release.wait(5)
        finished.append(True)

    p.submit(("k",), slow, 1)
    p.start(1)
    try:
        assert started.wait(5)
        waiter = threading.Thread(target=p.wait_for, args=(("k",),))
        waiter.start()
        waiter.join(0.2)
        assert waiter.is_alive(), "should wait while the job runs"
        release.set()
        waiter.join(5)
        assert not waiter.is_alive() and finished == [True]
    finally:
        p.stop()


def test_no_credits_stops_preparation_until_unblocked():
    p, ran = Preparer(), []

    def broke():
        raise NoCredits("no credits")

    p.submit(("a",), broke, 1)
    p.submit(("b",), lambda: ran.append("b"), 2)
    p.drain()
    assert ran == [] and p.status()["last_error"] == "no credits"
    assert not p.submit(("c",), lambda: ran.append("c"), 1)
    p.unblock()
    assert p.submit(("c",), lambda: ran.append("c"), 1)
    p.drain()
    assert ran == ["c"] and p.status()["last_error"] is None


def test_rate_limit_retries_once():
    p, tries = Preparer(), []

    def limited():
        tries.append(1)
        raise RateLimited("slow down")

    p.submit(("a",), limited, 1)
    p.drain()
    assert len(tries) == 2 and "slow down" in p.status()["last_error"]


# ---------------------------------------------------------------- what gets prepared


def test_preparing_a_session_means_serving_it_never_calls_claude(db, graph, fake_llm):
    s = sess.start_focus(db, "py-running-code")
    db.commit()
    assert prepare.prepare_session(s.id) == 3  # the pretest question, the lesson, questions for practice
    prepare.preparer.drain()
    # The pretest's questions (2: one and a spare) also stock practice, which only needs 2 more.
    assert sorted(fake_llm) == [("items", "py-running-code", 1, 2), ("items", "py-running-code", 1, 2), ("lesson",)]
    fake_llm.clear()
    assert sess.current(db, s)["context"] == "pretest"
    sess.submit(db, s, {"choice": 1}, 2, 20_000)
    assert sess.advance(db, s)["type"] == "lesson"
    for _ in range(2):  # a third miss would stop the level for today (tests/test_struggle_and_coast.py)
        step = sess.advance(db, s)
        if step["type"] != "item":
            break
        sess.submit(db, s, {"choice": 1}, 2, 20_000)
    assert fake_llm == []
    db.commit()
    # Wrong answers added another practice step, and a re-test of the idea at the end; preparing
    # tops the bank up for the one and writes the other's new question.
    assert [st["type"] for st in s.state["queue"]] == ["practice", "practice", "retest"]
    assert prepare.prepare_session(s.id) == 2
    prepare.preparer.drain()
    assert ("retest",) in fake_llm
    assert prepare.prepare_session(s.id) == 0  # stocked: nothing more to do


def test_planned_preview_does_not_consume_the_recall_queue(db, graph):
    from swe_tutor.db.settings_store import get_setting, set_setting

    set_setting(db, "recall_queue", ["py-loops"])
    steps = sess.plan_daily(db, graph, consume_recall=False)
    assert steps[0]["type"] == "recall"
    assert get_setting(db, "recall_queue") == ["py-loops"]


def test_diagnostic_prepares_the_likely_next_questions_first(db, graph, fake_llm):
    s = sess.start_diagnostic(db, "python")
    db.commit()
    d = s.state["diagnostic"]
    near = diagnostic.likely_next(graph, d)
    assert near[0] == diagnostic.choose_next(graph, d) and 3 <= len(near) <= 7
    prepare.prepare_session(s.id)
    queued = sorted(prepare.preparer._queued.values())
    first = [j.key[1] for j in queued[:len(near)]]
    assert first == near and all(j.priority >= prepare.PRIORITY_DIAGNOSTIC_REST for j in queued[len(near):])
    assert all(j.key[0] == "items" for j in queued)
    prepare.preparer.drain()
    assert {c[3] for c in fake_llm} == {2}  # two questions per topic: one to ask, one spare
    fake_llm.clear()
    step = sess.current(db, s)
    assert step["type"] == "item" and fake_llm == []


# ---------------------------------------------------------------- serving what's ready


def _lesson(db, topic_id, level):
    db.add(Lesson(topic_id=topic_id, level=level, style="worked", content={"parts": [{"skill": "s", "item_ids": []}]}))


def _items(db, topic_id, level, n=2):
    for i in range(n):
        db.add(Item(topic_id=topic_id, level=level, kind="mcq", prompt=f"{topic_id} {i}",
                    data={"choices": ["a", "b"], "answer_index": 0}))
    db.flush()


def _daily(db, queue):
    s = StudySession(kind="daily", state={"queue": queue, "current": None, "history": [], "requeued": [],
                                          "practice_counts": {}})
    db.add(s)
    db.flush()
    return s


def _block(topic_id, level=1):
    base = {"topic_id": topic_id, "level": level}
    return [{"type": "lesson", "style": "worked", **base}] + [{"type": "practice", **base} for _ in range(3)]


def test_an_unprepared_block_lets_a_ready_block_go_first_whole(db, graph):
    _lesson(db, "tool-shell", 1)
    queue = _block("py-running-code") + _block("tool-shell")
    s = _daily(db, queue)
    step, rest = sess._take_next(db, graph, s, queue)
    assert (step["type"], step["topic_id"]) == ("lesson", "tool-shell")
    # tool-shell's practice stays right after its lesson; py-running-code's block is intact.
    assert [(x["type"], x["topic_id"]) for x in rest] == [("practice", "tool-shell")] * 3 + [
        ("lesson", "py-running-code")] + [("practice", "py-running-code")] * 3


def test_mid_block_only_reviews_move_forward(db, graph):
    _lesson(db, "tool-shell", 1)
    mastery.infer_known(db, "math-vectors", 2)
    _items(db, "math-vectors", 2)
    review = {"type": "review", "topic_id": "math-vectors", "level": 2}
    queue = [{"type": "practice", "topic_id": "py-running-code", "level": 1}] + _block("tool-shell") + [review]
    s = _daily(db, queue)
    step, rest = sess._take_next(db, graph, s, queue)
    assert step == review
    assert rest == queue[:-1]


def test_a_ready_first_step_is_always_served_first(db, graph):
    _lesson(db, "py-running-code", 1)
    _lesson(db, "tool-shell", 1)
    queue = _block("py-running-code") + _block("tool-shell")
    s = _daily(db, queue)
    assert sess._take_next(db, graph, s, queue) == (queue[0], queue[1:])


def test_diagnostic_asks_a_near_best_topic_that_is_ready(db, graph, fake_llm):
    s = sess.start_diagnostic(db, "python")
    d = s.state["diagnostic"]
    options = diagnostic.acceptable(graph, d)
    assert len(options) >= 2, "the python track should have near-best alternatives"
    alt = options[1]
    _items(db, alt, sess.diagnostic_step(graph, d, alt)["level"])
    step = sess.current(db, s)
    assert step["topic"]["id"] == alt and fake_llm == []


# ---------------------------------------------------------------- overnight batches


@pytest.fixture
def fake_batches(monkeypatch):
    """A fake Message Batches API (the real one is never called offline)."""
    from swe_tutor.config import get_settings
    from swe_tutor.llm.client import llm

    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key-not-real")
    get_settings.cache_clear()
    api = SimpleNamespace(created=[], results=[], status="ended")
    batches = SimpleNamespace(
        create=lambda requests: api.created.append(requests) or SimpleNamespace(id=f"msgbatch_test{len(api.created)}"),
        retrieve=lambda batch_id: SimpleNamespace(id=batch_id, processing_status=api.status),
        results=lambda batch_id: iter(api.results),
    )
    llm._client = SimpleNamespace(messages=SimpleNamespace(batches=batches))
    return api


def _message(data, model="claude-sonnet-5-5"):
    usage = SimpleNamespace(input_tokens=1000, output_tokens=2000, cache_read_input_tokens=0,
                            cache_creation_input_tokens=0, server_tool_use=None)
    return SimpleNamespace(model=model, usage=usage, stop_reason="end_turn",
                           content=[SimpleNamespace(type="text", text=json.dumps(data))])


def _succeeded(custom_id, data):
    return SimpleNamespace(custom_id=custom_id, result=SimpleNamespace(type="succeeded", message=_message(data)))


MCQ = {"kind": "mcq", "difficulty": 1, "prompt": "What does `print` do?", "choices": ["prints", "returns"],
       "answer_index": 0, "expected_output": "", "parsons_lines": [], "starter_code": "", "tests": "",
       "reference_answer": "It writes text to stdout.", "rubric": [], "explanation": "e",
       "concepts": [{"name": "stdout", "what": "Where a program's normal output goes", "phrase": "print"}]}
LESSON = {"title": "t", "hook": "h",
          "parts": [{"skill": "s", "explanation_md": "e", "worked_example": {"problem": "p", "steps": [], "final_answer": "a"},
                     "questions": [MCQ]}],
          "key_takeaways": [], "common_mistakes": []}


def test_stockup_requests_are_valid_batch_requests(db, graph, fake_llm, fake_batches):
    from swe_tutor.llm import batch

    mastery.infer_known(db, "py-loops", 2)
    scheduler.ensure_unit(db, "py-loops", 2).due = scheduler.now_utc()
    db.commit()
    # The Mac's next session, and phone-format questions for the reviews coming due.
    assert batch.submit_stockup() == ["msgbatch_test1", "msgbatch_test2"]
    requests, phone_requests = fake_batches.created
    assert 0 < len(requests) <= batch.MAX_REQUESTS
    ids = [r["custom_id"] for r in requests]
    assert len(set(ids)) == len(ids) and all(len(i) <= 64 for i in ids)
    for r in requests:
        params = r["params"]
        assert "betas" not in params and "fallbacks" not in params
        assert params["output_config"]["format"]["type"] == "json_schema"
        assert params["output_config"]["format"]["schema"]["type"] == "object"
    row = db.query(LLMBatch).filter_by(scope="mac").one()
    assert set(row.requests) == set(ids) and {m["kind"] for m in row.requests.values()} == {"items", "lesson"}
    assert any(m["topic_id"] == "py-loops" for m in row.requests.values()), "due reviews are stocked"
    phone = db.query(LLMBatch).filter_by(scope="phone").one()
    assert {(m["topic_id"], m["level"], m["phone"]) for m in phone.requests.values()} == {("py-loops", 2, True)}
    assert "on a phone" in phone_requests[0]["params"]["messages"][0]["content"]
    # One batch at a time; and Today's live warm-up leaves the batch's work to it.
    assert batch.submit_stockup() == []
    assert prepare.prepare_planned() == 0


def test_collecting_a_batch_stores_validated_results_at_half_price(db, graph, fake_llm, fake_batches):
    from swe_tutor.llm import batch

    db.add(LLMBatch(batch_id="msgbatch_test", requests={
        "r0001": {"kind": "items", "topic_id": "py-running-code", "level": 1, "kinds": ["mcq", "short"],
                  "purpose": "generate_items", "style": "worked"},
        "r0002": {"kind": "lesson", "topic_id": "py-running-code", "level": 1, "kinds": [],
                  "purpose": "generate_items", "style": "worked"},
        "r0003": {"kind": "items", "topic_id": "py-loops", "level": 1, "kinds": ["mcq"],
                  "purpose": "generate_items", "style": "worked"},
    }))
    db.commit()
    bad_mcq = {**MCQ, "answer_index": 7}  # fails validation
    fake_batches.results = [
        _succeeded("r0001", {"items": [MCQ, MCQ, bad_mcq]}),
        _succeeded("r0002", LESSON),
        SimpleNamespace(custom_id="r0003", result=SimpleNamespace(type="errored")),
    ]
    fake_batches.status = "in_progress"
    assert batch.collect_batches() == 0 and batch.pending(db)
    fake_batches.status = "ended"
    assert batch.collect_batches() == 1
    db.expire_all()
    # Two questions, plus the lesson's check question on its one part.
    assert db.query(Item).filter_by(topic_id="py-running-code", model="claude-sonnet-5-5").count() == 3
    lesson = db.query(Lesson).filter_by(topic_id="py-running-code").one()
    check = db.get(Item, lesson.content["parts"][0]["item_ids"][0])
    assert check.data["lesson_id"] == lesson.id and check.data["part"] == 0
    assert "questions" not in lesson.content["parts"][0]
    row = db.query(LLMBatch).one()
    assert row.status == "collected" and row.result["items"] == 2 and row.result["lessons"] == 1
    assert row.result["errored"] == 1
    calls = db.query(LLMCall).filter_by(purpose="batch").all()
    full_price = (1000 * 2.0 + 2000 * 10.0) / 1_000_000
    assert len(calls) == 2 and all(c.cost_usd == pytest.approx(full_price / 2) for c in calls)
    assert batch.recently_collected(db)["items"] == 2 and not batch.pending(db)


def test_each_batch_results_cost_counts_for_its_topics_subject(db, fake_llm, fake_batches):
    """No prompt is built while a batch is collected, and the subject was taken from the last one built: costs
    went under no subject, or another one, so a subject's spending and its own limit came out too low."""
    from swe_tutor.llm import batch
    from swe_tutor.llm.client import _call_subject, month_spend

    topics = {"r0001": "psy-science", "r0002": "py-loops", "r0003": "psy-ethics"}
    db.add(LLMBatch(batch_id="msgbatch_test", requests={
        rid: {"kind": "items", "topic_id": topic, "level": 1, "kinds": ["mcq"], "purpose": "generate_items",
              "style": "worked"} for rid, topic in topics.items()}))
    db.commit()
    fake_batches.results = [_succeeded("r0001", {"items": [MCQ]}), _succeeded("r0002", {"items": [MCQ]}),
                            _succeeded("r0003", {"items": "cut off"})]  # nothing to store, but paid for
    _call_subject.set("mathematics")  # what this thread's last call was about
    assert batch.collect_batches() == 1
    db.expire_all()
    assert db.query(LLMBatch).one().result["errored"] == 1
    calls = db.query(LLMCall).filter_by(purpose="batch").order_by(LLMCall.id)
    assert [c.subject_id for c in calls] == ["psychology", "swe", "psychology"]
    each = (1000 * 2.0 + 2000 * 10.0) / 1_000_000 / 2
    assert month_spend("psychology") == pytest.approx(2 * each) and month_spend("swe") == pytest.approx(each)


def test_only_a_stock_up_from_the_last_day_is_reported(db):
    from swe_tutor.llm import batch

    def collected(hours_ago, **result):
        db.add(LLMBatch(batch_id=f"msgbatch_{hours_ago}", status="collected", result=result,
                        collected_at=datetime.now(UTC) - timedelta(hours=hours_ago)))
        db.flush()

    assert batch.recently_collected(db) is None
    collected(25, items=9)
    assert batch.recently_collected(db) is None  # more than a day ago
    collected(5, items=4, lessons=1)
    collected(8, items=7)
    db.add(LLMBatch(batch_id="msgbatch_failed", status="failed", result={"items": 3}, collected_at=datetime.now(UTC)))
    found = batch.recently_collected(db)
    assert (found["items"], found["lessons"]) == (4, 1)  # the newest that was stored
    collected(1, items=0, lessons=0)
    assert batch.recently_collected(db) is None  # the last one added nothing


def test_a_result_that_breaks_while_stored_is_logged_and_stored_once(db, graph, fake_llm, fake_batches, monkeypatch):
    """The ledger showed batch calls logged twice: a result whose storing raised anything but
    ValueError stopped the whole pass with nothing saved, so the next pass (ten minutes later) logged
    every result's cost again and stored the ones already committed again."""
    from swe_tutor.llm import batch, generate

    db.add(LLMBatch(batch_id="msgbatch_test", requests={
        "r0001": {"kind": "items", "topic_id": "py-running-code", "level": 1, "kinds": ["mcq"],
                  "purpose": "generate_items", "style": "worked"},
        "r0002": {"kind": "lesson", "topic_id": "py-running-code", "level": 1, "kinds": [],
                  "purpose": "generate_items", "style": "worked"},
        "r0003": {"kind": "items", "topic_id": "py-loops", "level": 1, "kinds": ["mcq"],
                  "purpose": "generate_items", "style": "worked"},
    }))
    db.commit()
    fake_batches.results = [_succeeded("r0001", {"items": [MCQ]}), _succeeded("r0002", LESSON),
                            _succeeded("r0003", {"items": [MCQ]})]

    def broken(*a, **kw):
        raise RuntimeError("the code runner fell over")

    monkeypatch.setattr(generate, "store_lesson", broken)
    batch.collect_batches()
    batch.collect_batches()  # (nothing left: it's collected)
    db.expire_all()
    row = db.query(LLMBatch).one()
    assert row.status == "collected" and row.result["items"] == 2 and row.result["errored"] == 1
    # Every result was paid for, once.
    assert db.query(LLMCall).filter_by(purpose="batch").count() == 3
    assert db.query(Item).filter_by(model="claude-sonnet-5-5").count() == 2


def test_a_batch_that_keeps_failing_to_collect_is_given_up_on(db, fake_batches):
    from swe_tutor.llm import batch

    db.add(LLMBatch(batch_id="msgbatch_test", requests={}))
    db.commit()

    def broken(batch_id):
        raise RuntimeError("results stream broke")

    fake_batches.results = None
    from swe_tutor.llm.client import llm

    llm._client.messages.batches.results = broken
    for _ in range(batch.MAX_BAD_PASSES - 1):
        assert batch.collect_batches() == 0
    db.expire_all()
    assert db.query(LLMBatch).one().status == "in_progress"
    batch.collect_batches()
    db.expire_all()
    row = db.query(LLMBatch).one()
    assert row.status == "failed" and "results stream broke" in row.result["error"]


# ---------------------------------------------------------------- question variety


def _question(db, prompt):
    row = Item(topic_id="tool-shell", level=2, kind="short", prompt=prompt, data={}, model="fake")
    db.add(row)
    db.flush()
    return row


def test_near_copies_of_answered_questions_count_as_seen(db):
    from swe_tutor.db.models import Attempt
    from swe_tutor.llm import generate

    done = _question(db, 'You run `echo "hello" > log.txt` and then `echo "world" > log.txt`. What does `cat log.txt` print, and why?')
    reworded = _question(db, 'You run `echo "first" > log.txt` and then `echo "second" > log.txt`. What does `cat log.txt` print, and why?')
    related = _question(db, "You run `ls missing_folder > out.txt` and still see the error on screen. Why?")
    fresh = _question(db, "Your PATH lists two folders that both hold a `python3`. Which one runs, and how is it chosen?")
    db.add(Attempt(item_id=done.id, context="practice", response={}, score=1.0, feedback={}))
    db.flush()
    unseen = generate.unseen_items(db, "tool-shell", 2, ["short"])
    assert reworded not in unseen and done not in unseen
    assert unseen == [fresh, related]  # least like what you've answered first


def test_the_writer_is_shown_every_situation_already_used(db, graph):
    from swe_tutor.llm import generate

    for i in range(12):
        _question(db, f"Situation {i}: its own command and context")
    prompt = generate.item_request(db, graph, {}, "tool-shell", 2, ["short"], 3)
    assert all(f"Situation {i}:" in prompt for i in range(12))
    assert "not a rewording" in prompt


def _mcq(choices, answer=0, explanation="Because it is."):
    from swe_tutor.llm.schemas import GeneratedItem

    return GeneratedItem(kind="mcq", difficulty=1, prompt="Which one?", choices=choices, answer_index=answer,
                         expected_output="", parsons_lines=[], starter_code="", tests="", reference_answer="",
                         rubric=[], explanation=explanation, concepts=[])


def test_multiple_choice_is_shuffled_and_gives_nothing_away():
    import random

    from swe_tutor.llm import generate

    random.seed(3)
    positions = set()
    for _ in range(40):
        item = generate.validate_item(_mcq(["right one", "wrong one", "wrong two", "wrong three"]))
        assert item.choices[item.answer_index] == "right one"
        positions.add(item.answer_index)
    assert positions == {0, 1, 2, 3}  # the right answer isn't always first
    # Explanations that name options by position break when shuffled; a far longer answer is a giveaway.
    assert generate.validate_item(_mcq(["a", "b", "c", "d"], explanation="Option B confuses pipes with redirection.")) is None
    assert generate.validate_item(_mcq(["a", "b", "c", "d"], explanation="The second option is the usual mix-up.")) is None
    long_answer = ["the right answer, explained at length with every caveat", "short", "brief", "terse"]
    assert generate.validate_item(_mcq(long_answer)) is None
    # Event notation such as P(A) isn't a reference to an option.
    assert generate.validate_item(_mcq(["a", "b", "c", "d"], explanation="P(A) = P(A|B)P(B) here.")) is not None



def test_a_ready_question_is_served_without_waiting_for_background_writing(db, graph, fake_llm, monkeypatch):
    """Spares for the same topic being written in the background mustn't hold up the next step."""
    from swe_tutor.engine import prepare
    from swe_tutor.engine import session as sess
    s = sess.start_focus(db, "py-running-code")
    s.state = {**s.state, "queue": [{"type": "review", "topic_id": "py-running-code", "level": 1}]}
    db.flush()
    sess.current(db, s)  # writes the bank for this topic (fake), serving one
    waited = []
    monkeypatch.setattr(prepare, "wait_for", lambda key, timeout=120.0: waited.append(key))
    s.state = {**s.state, "current": None, "queue": [{"type": "review", "topic_id": "py-running-code", "level": 1}]}
    db.flush()
    step = sess.current(db, s)
    assert step["type"] == "item" and waited == []  # ready: no waiting
    # Nothing ready for a topic not yet written: then it waits for a worker that may be writing it.
    fresh = {"type": "practice", "topic_id": "py-values-types", "level": 1}
    assert prepare.readiness(db, graph, [fresh], set()) == [False]
    s.state = {**s.state, "current": None, "queue": [fresh]}
    db.flush()
    served = sess.current(db, s)
    assert served["type"] == "item" and served["topic"]["id"] == "py-values-types"
    assert waited and waited[0][1] == "py-values-types"


def test_resources_are_found_on_request_unless_you_ask_for_them_automatically(db):
    """Costs: a web search per new topic adds up, so it waits for the topic page's Find button."""
    from swe_tutor.db.settings_store import set_setting

    db.commit()
    prepare.find_resources_later("py-loops")
    assert not prepare.preparer.pending(("resources", "py-loops"))
    set_setting(db, "auto_find_resources", True)
    db.commit()
    prepare.find_resources_later("py-loops")
    assert prepare.preparer.pending(("resources", "py-loops"))


def test_todays_warm_up_writes_only_the_start_of_the_session_live(db, graph, monkeypatch):
    """Costs: the rest is written once you start, or tonight at half price if you don't."""
    topics = [t for t in graph.topics if t.startswith("py-")][:9]
    steps = [{"type": "review", "topic_id": t, "level": 1} for t in topics]
    monkeypatch.setattr(prepare, "planned_steps", lambda db, graph: steps)
    db.commit()
    assert prepare.prepare_planned() == len(prepare.needs(db, graph, steps[:prepare.WARM_STEPS], set()))
    assert len(prepare.needs(db, graph, steps, set())) > prepare.preparer.status()["queued"]


def test_a_fast_key_check_that_disagrees_is_confirmed_before_the_question_goes(db, monkeypatch):
    """Costs: Haiku answers new multiple-choice questions blind; only when it disagrees with the key
    does Sonnet answer too, and only both disagreeing drops the question."""
    from swe_tutor.db.settings_store import get_setting, set_setting
    from swe_tutor.llm import generate
    from swe_tutor.llm.client import llm
    from swe_tutor.llm.schemas import KeyCheck

    answers: dict[str, str] = {}
    asked: list[str] = []

    def fake(purpose, system, prompt, output, **kw):
        asked.append(purpose)
        return KeyCheck(answer=answers[purpose])

    monkeypatch.setattr(llm, "structured", fake)
    question = _mcq(["right", "wrong"], answer=0)
    answers.update(check_key="A")
    assert generate.check_key(question, None) and asked == ["check_key"]
    asked.clear()
    answers.update(check_key="B", check_key_confirm="A")  # Haiku slipped: Sonnet keeps it
    assert generate.check_key(question, None) and asked == ["check_key", "check_key_confirm"]
    asked.clear()
    answers.update(check_key_confirm="B")  # both disagree: the key is wrong
    assert not generate.check_key(question, None)
    asked.clear()
    # With the first check on the stronger model already, a disagreement isn't asked twice.
    set_setting(db, "models", {**get_setting(db, "models"), "check_key": get_setting(db, "models")["check_key_confirm"]})
    db.commit()
    assert not generate.check_key(question, None) and asked == ["check_key"]


def test_a_lesson_is_saved_without_holding_the_database_through_its_answer_checks(tmp_path, monkeypatch):
    """Each check question's key is answered blind by Claude, and every call is logged in its own
    session. On a real SQLite file (not the tests' single shared in-memory connection) a lesson
    written before those checks would hold the write lock, and the log would wait until "database is
    locked"."""
    from swe_tutor.config import PROJECT_ROOT
    from swe_tutor.curriculum.loader import load_curriculum
    from swe_tutor.db.base import Base, get_engine, init_engine, session_scope
    from swe_tutor.db.models import Item, LLMCall
    from swe_tutor.llm import generate
    from swe_tutor.llm.client import llm
    from swe_tutor.llm.schemas import GeneratedItem, LessonContent, LessonPart, WorkedExample

    init_engine(tmp_path / "tutor.db", migrate=False)
    Base.metadata.create_all(get_engine())
    with session_scope() as db:
        load_curriculum(db, PROJECT_ROOT / "curriculum")
    monkeypatch.setattr(generate, "CHECK_KEYS", True)

    def structured(purpose, system, prompt, output, **kw):
        llm._log(purpose, "claude-haiku-5-5")  # logged in its own session, as every real call is
        right = next(line[0] for line in prompt.splitlines() if line.endswith(". Negative reinforcement"))
        return output(answer=right, reason="")  # the keyed option, wherever shuffling put it

    monkeypatch.setattr(llm, "structured", structured)
    question = GeneratedItem(
        kind="mcq", difficulty=2, prompt="Which consequence makes buckling up more likely?", answer_index=0,
        choices=["Negative reinforcement", "Positive punishment", "Negative punishment", "Extinction"],
        expected_output="", parsons_lines=[], starter_code="", tests="", reference_answer="", rubric=[],
        explanation="The buzzer stops.", concepts=[])
    content = LessonContent(title="t", hook="h", parts=[LessonPart(
        skill="s", explanation_md="e", worked_example=WorkedExample(problem="p", steps=[], final_answer="a"),
        questions=[question])], key_takeaways=[], common_mistakes=[])
    with session_scope() as db:
        lesson = generate.store_lesson(db, "psy-operant", 2, "worked", content)
        ids = lesson.content["parts"][0]["item_ids"]
    with session_scope() as db:
        assert len(ids) == 1 and db.get(Item, ids[0]).data["lesson_id"] == lesson.id
        assert db.query(LLMCall).filter_by(purpose="check_key").count() == 1
