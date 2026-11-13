"""Your own interview questions, "My questions" (engine/own_questions.py): pasted, reviewed, prepared
now with the API or saved for Claude Code, then drilled on the ladder or asked in full."""

import textwrap

import pytest
import yaml
from sqlalchemy import select
from test_interview_drills import Marker

from swe_tutor.db.models import Item, JobApplication
from swe_tutor.engine import interview, interview_import, ladder, own_questions
from swe_tutor.engine import session as study
from swe_tutor.engine.prepare import preparer
from swe_tutor.llm.schemas import InterviewFollowUp, InterviewPoint, InterviewQuestion, OwnQuestion


def question(prompt: str, kind: str = "short", **kw) -> InterviewQuestion:
    return InterviewQuestion(
        **{
            "kind": kind,
            "difficulty": 2,
            "prompt": prompt,
            "choices": [],
            "answer_index": -1,
            "expected_output": "",
            "parsons_lines": [],
            "starter_code": "",
            "tests": "",
            "reference_answer": "model answer",
            "rubric": [],
            "explanation": "e",
            "concepts": [],
            "minutes": 8,
            "points": [InterviewPoint(point="Core idea", dimension="accuracy", topic_id="", tier=1)],
            "follow_ups": [
                InterviewFollowUp(
                    question="What breaks first?",
                    answer="The database.",
                    points=[InterviewPoint(point="Names it", dimension="scaling", topic_id="", tier=1)],
                )
            ],
            **kw,
        }
    )


GOOD_CODE = dict(
    kind="code",
    starter_code="def pair_sum(nums, target):\n    pass\n",
    tests="from solution import *\n\ndef test_found():\n    assert pair_sum([2, 7, 11], 9) == [0, 1]\n\n"
    "def test_missing():\n    assert pair_sum([1, 2], 9) == []\n",
    reference_answer="def pair_sum(nums, target):\n    seen = {}\n    for i, n in enumerate(nums):\n"
    "        if target - n in seen:\n            return [seen[target - n], i]\n"
    "        seen[n] = i\n    return []\n",
)


class Writer(Marker):
    """The fake Claude, also preparing pasted questions: `own` decides what it returns."""

    def __init__(self):
        super().__init__()
        self.own_requests: list[str] = []
        self.own = lambda request: OwnQuestion(
            behavioural=False,
            tidied="Design a URL shortener.",
            topic_id="ds-caching",
            ml=False,
            items=[question(f"Design a URL shortener: stage {i}") for i in range(5)],
        )

    def __call__(self, purpose, system, prompt, output, **kw):
        if output is OwnQuestion:
            self.calls.append(purpose)
            self.own_requests.append(prompt)
            return self.own(prompt)
        return super().__call__(purpose, system, prompt, output, **kw)


@pytest.fixture
def writer(monkeypatch):
    from swe_tutor.llm.client import llm

    w = Writer()
    monkeypatch.setattr(llm, "structured", w)
    return w


def climb(db, design: int = 1, coding: int = 1, needed: int = 0) -> None:
    """Place the learner on the ladders with the technique lessons had; at design rung 1, the
    sections before `needed` already done well."""
    state = ladder.new_state()
    state = ladder.jump(ladder.jump(state, "design", design), "coding", coding)
    state["design"]["sections"] = [0.9 if i < needed else None for i in range(ladder.SECTIONS)]
    state["taught"] = [*ladder.SECTION_TOPICS, ladder.ML_TOPIC, *interview.CODING_TECHNIQUE.values()]
    state["placed"] = True
    interview.save_ladder(db, state)


def own_items(db) -> list[Item]:
    app = own_questions.own_app(db)
    return list(db.scalars(select(Item).where(Item.application_id == app.id).order_by(Item.id)))


# ---------------------------------------------------------------- splitting a paste


def test_a_numbered_list_is_one_question_per_item_with_its_round_guessed():
    rows = own_questions.split(
        textwrap.dedent("""\
        Questions from my onsite:
        1. Design a URL shortener that handles 100M links a day.
        2. Given an array of integers, return the indices of two numbers that add up to a target.
        3) Why would you pick Postgres over DynamoDB for an orders table?
           They cared about transactions.
        4. Tell me about a time you disagreed with your manager""")
    )
    assert [r["round"] for r in rows] == ["design", "coding", "knowledge", "knowledge"]
    assert rows[0]["original"] == "Design a URL shortener that handles 100M links a day."
    # The line before the list is about all of them; a line under an item is part of that item (unindented).
    assert all(r["context"] == "Questions from my onsite" for r in rows)
    assert rows[2]["original"].endswith("table?\nThey cared about transactions.")
    # A behavioural question is flagged for you to remove (it's never prepared).
    assert [bool(r.get("behavioural")) for r in rows] == [False, False, False, True]


def test_paragraphs_split_and_a_note_after_a_question_is_its_context():
    rows = own_questions.split(
        "How does a B-tree index speed up a range query?\n\nAsked at a fintech, 10 minutes."
        "\n\nWhat happens when you type a URL into a browser?"
    )
    assert [r["original"] for r in rows] == [
        "How does a B-tree index speed up a range query?",
        "What happens when you type a URL into a browser?",
    ]
    assert rows[0]["context"] == "Asked at a fintech, 10 minutes." and rows[1]["context"] == ""


def test_a_single_question_is_kept_whole_even_without_a_question_mark():
    text = "Rate limiter for an API gateway\nper user and per IP, distributed"
    assert own_questions.split(text) == [{"original": text, "round": "knowledge", "context": ""}]
    assert own_questions.split("   ") == []


# ---------------------------------------------------------------- saving for Claude Code


def test_saving_for_claude_code_writes_the_inbox_and_waits(db, tmp_path):
    from swe_tutor.config import get_settings

    entries = own_questions.add(
        db,
        [
            {"original": "  Design a chat app.\n", "round": "design", "context": "Meta"},
            {"original": "", "round": "coding"},
        ],
        "file",
    )
    assert len(entries) == 1 and entries[0]["status"] == "saved"
    folder = own_questions.inbox_dir(get_settings().interviews_dir)
    saved = yaml.safe_load((folder / entries[0]["file"]).read_text())["questions"]
    assert saved == [
        {
            "id": entries[0]["id"],
            "round": "design",
            "original": "Design a chat app.",
            "context": "Meta",
            "added": entries[0]["added"],
        }
    ]
    # A second paste the same day joins the same file.
    own_questions.add(db, [{"original": "What is a bloom filter?", "round": "knowledge"}], "file")
    assert len(yaml.safe_load((folder / entries[0]["file"]).read_text())["questions"]) == 2
    listed = own_questions.listing(db)
    assert [p["status"] for p in listed["pending"]] == ["saved", "saved"] and listed["questions"] == []
    # The collection is checked from the start, every round type, and doesn't steer daily learning.
    app = own_questions.own_app(db)
    assert app.reviewed_at and interview.is_own(app) and interview.round_types(app) == ["coding", "design", "knowledge"]
    assert interview.steering(db, interview_graph(db), {}).held_back == set()


def interview_graph(db):
    from swe_tutor.engine.graph import load_graph

    return load_graph(db)


OWN_FILE = """\
company: My questions
role: Questions you've added
questions:
  - import_key: {id}-s0
    set: own-{id}
    stage: 0
    round: design
    topic_id: ds-design-process
    kind: short
    prompt: "Design a chat app. Start with the requirements."
    reference_answer: Who chats, 1:1 and groups, delivery receipts; out of scope video.
    interview:
      own_id: "{id}"
      original: Design a chat app.
      points: [{{point: Functional and non-functional requirements, dimension: requirements, tier: 1}}]
"""


def test_claude_codes_file_joins_my_questions_and_they_stop_waiting(db, graph, tmp_path):
    entry = own_questions.add(db, [{"original": "Design a chat app.", "round": "design"}], "file")[0]
    profiles = tmp_path / "profiles"
    profiles.mkdir()
    (profiles / "my-questions.yaml").write_text(OWN_FILE.format(id=entry["id"]))
    report = interview_import.import_profiles(db, graph, profiles)
    assert report.errors == [] and report.questions_added == 1 and report.updated == ["my-questions"]
    app = own_questions.own_app(db)
    assert app.profile["own"] and app.company == "My questions"  # its profile isn't the file's
    item = own_items(db)[0]
    meta = item.data["interview"]
    assert meta["provenance"] == "own" and meta["original"] == "Design a chat app." and meta["own_id"] == entry["id"]
    assert own_questions.listing(db)["pending"] == []
    # Importing again adds nothing; it's never listed with your applications.
    assert interview_import.import_profiles(db, graph, profiles).questions_added == 0
    assert len(db.scalars(select(JobApplication)).all()) == 1


# ---------------------------------------------------------------- preparing now


def test_prepare_now_writes_a_design_question_as_five_sections_keeping_yours(db, writer):
    entry = own_questions.add(
        db, [{"original": "desing a url shortner", "round": "design", "context": "Bitly"}], "now"
    )[0]
    db.commit()
    assert own_questions.prepare_later(entry["id"]) and preparer.drain() == 1
    items = own_items(db)
    assert [i.data["interview"]["stage"] for i in items] == [0, 1, 2, 3, 4]
    assert {i.data["interview"]["set"] for i in items} == {f"own-{entry['id']}"}
    assert all(i.data["interview"]["original"] == "desing a url shortner" for i in items)
    assert items[4].topic_id == "ds-caching" and items[0].topic_id == "ds-design-process"
    assert "desing a url shortner" in writer.own_requests[0] and "Bitly" in writer.own_requests[0]
    listed = own_questions.listing(db)
    assert listed["pending"] == [] and len(listed["questions"]) == 1
    assert listed["questions"][0]["sections"] == 5 and listed["questions"][0]["original"] == "desing a url shortner"


def test_tidied_wording_that_rewrites_the_question_is_replaced_by_yours(db, writer):
    writer.own = lambda r: OwnQuestion(
        behavioural=False,
        tidied="Explain consistent hashing in distributed caches.",
        topic_id="ds-caching",
        ml=False,
        items=[question("anything")],
    )
    original = "whats the diff between a process and thread"
    entry = own_questions.add(db, [{"original": original, "round": "knowledge"}], "now")[0]
    db.commit()
    own_questions.prepare_one(entry["id"])
    assert [i.prompt for i in own_items(db)] == [original]


def test_a_behavioural_question_is_declined_without_a_retry(db, writer):
    writer.own = lambda r: OwnQuestion(
        behavioural=True, tidied="Tell me about a conflict.", topic_id="", ml=False, items=[]
    )
    entry = own_questions.add(db, [{"original": "Tell me about a conflict.", "round": "knowledge"}], "now")[0]
    db.commit()
    own_questions.prepare_one(entry["id"])
    waiting = own_questions.listing(db)["pending"]
    assert waiting[0]["status"] == "failed" and "behavioural" in waiting[0]["error"]
    assert writer.calls.count("interview_own") == 1 and own_items(db) == []


def test_coding_is_checked_by_running_it_with_one_retry_then_retry_by_hand(db, writer):
    broken = {**GOOD_CODE, "reference_answer": "def pair_sum(nums, target):\n    return []\n"}
    writer.own = lambda r: OwnQuestion(
        behavioural=False,
        tidied="Two numbers that add up to a target.",
        topic_id="dsa-arrays-hashing",
        ml=False,
        items=[question("Find two numbers that add up to a target.", **broken)],
    )
    entry = own_questions.add(db, [{"original": "two numbers that add up to a target", "round": "coding"}], "now")[0]
    db.commit()
    own_questions.prepare_one(entry["id"])
    waiting = own_questions.listing(db)["pending"][0]
    assert waiting["status"] == "failed" and "tests" in waiting["error"]
    assert writer.calls.count("interview_own") == own_questions.WRITE_TRIES and own_items(db) == []
    # Retry: this time the reference passes its tests.
    writer.own = lambda r: OwnQuestion(
        behavioural=False,
        tidied="Two numbers that add up to a target.",
        topic_id="dsa-arrays-hashing",
        ml=False,
        items=[question("Find two numbers that add up to a target.", **GOOD_CODE)],
    )
    own_questions.retry(db, entry["id"])
    db.commit()
    own_questions.prepare_one(entry["id"])
    [item] = own_items(db)
    assert item.kind == "code" and item.data["interview"]["provenance"] == "own"
    assert own_questions.listing(db)["pending"] == []


# ---------------------------------------------------------------- drilling


def prepared_design(db, writer) -> JobApplication:
    entry = own_questions.add(db, [{"original": "Design a URL shortener.", "round": "design"}], "now")[0]
    db.commit()
    own_questions.prepare_one(entry["id"])
    return own_questions.own_app(db)


def test_at_the_first_rung_your_design_question_is_asked_a_section_at_a_time(db, writer):
    app = prepared_design(db, writer)
    climb(db, design=1, needed=2)  # requirements and estimates done: API and data model next
    s = interview.start_drill(db, app)
    step = study.current(db, s)
    info = step["interview"]
    assert info["ladder"]["rung"] == 1 and info["ladder"]["section_name"] == "API and data model"
    assert info["original"] == "Design a URL shortener." and info["provenance"] == "own"
    assert info["ladder"]["context"]  # the earlier sections' model answers are given


def test_do_it_in_full_asks_the_whole_question_timed_and_leaves_the_ladder(db, writer):
    app = prepared_design(db, writer)
    climb(db, design=1)
    first = own_questions.listing(db)["questions"][0]["item_id"]
    s = own_questions.do_in_full(db, first)
    queue = [st for st in s.state["queue"] if st["type"] == "interview"]
    assert [st.get("section") for st in queue[:5]] == [0, 1, 2, 3, 4]
    assert all(st["full"] and st["rung"] == ladder.TOP for st in queue[:5])
    step = study.current(db, s)
    assert step["interview"]["ladder"]["timed"] and step["interview"]["ladder"]["help"] is None
    before = interview.ladder_state(db)["design"]
    study.submit(db, s, {"text": "my requirements"}, 3, 60_000)
    after = interview.ladder_state(db)["design"]
    assert after["rung"] == 1 and after["sections"] == before["sections"] and after["good"] == before["good"]
    assert app.id == interview.application_of(db, s).id


def test_removing_a_question_takes_out_all_its_sections(db, writer):
    prepared_design(db, writer)
    first = own_questions.listing(db)["questions"][0]["item_id"]
    own_questions.remove(db, first)
    assert all(i.retired for i in own_items(db)) and own_questions.listing(db)["questions"] == []
    with pytest.raises(KeyError):
        own_questions.remove(db, first)


# ---------------------------------------------------------------- the routes


def test_the_routes_split_save_list_and_hide_the_collection(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from swe_tutor.config import get_settings

    monkeypatch.setenv("TUTOR_FRONTEND_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("TUTOR_VAULT_SYNC_ON_START", "false")
    monkeypatch.setenv("TUTOR_BACKGROUND_WORKERS", "false")
    get_settings.cache_clear()
    from swe_tutor.api.app import create_app

    with TestClient(create_app()) as c:
        rows = c.post("/api/interviews/own/split", json={"text": "1. Design Twitter\n2. What is a mutex?"}).json()
        assert [r["round"] for r in rows["questions"]] == ["design", "knowledge"]
        assert c.post("/api/interviews/own", json={"questions": [], "mode": "file"}).status_code == 422
        listed = c.post("/api/interviews/own", json={"questions": rows["questions"], "mode": "file"}).json()
        assert [p["status"] for p in listed["pending"]] == ["saved", "saved"]
        entry = listed["pending"][0]["id"]
        assert c.delete(f"/api/interviews/own/pending/{entry}").json()["pending"][0]["id"] != entry
        assert c.get("/api/interviews").json()["applications"] == []
        assert c.get("/api/interviews/own").json()["application_id"] is not None
        assert c.post("/api/interviews/own/999/full").status_code == 404
    get_settings.cache_clear()


def test_your_coding_question_comes_before_an_easier_practice_one(db, graph):
    """Seen in the browser: at coding rung 1 (easy problems) the drill opened with a built-in practice
    problem, because nearness to the rung's difficulty ranked before whose question it is."""
    app = own_questions.ensure_own(db)
    climb(db, coding=1)

    def problem(app_id: int | None, difficulty: int, provenance: str) -> Item:
        return Item(id=900 + difficulty, application_id=app_id, topic_id="dsa-arrays-hashing", level=3, kind="code",
                    prompt="p", difficulty=difficulty, data={"interview": {"round": "coding", "provenance": provenance}})

    practice, yours = problem(None, 1, "general"), problem(app.id, 2, "own")
    picked = interview.ladder_pick(db, app, "coding", [practice, yours], interview.ladder_state(db), False)
    assert picked is yours


def test_a_question_the_writer_wont_take_says_so_instead_of_preparing_forever(db):
    """Seen in the browser: with no API key the preparer pauses, refuses the job, and the question
    showed "Preparing" for good."""
    import time

    preparer.last_error = "No API key: add one in Settings."
    with preparer._cv:
        preparer._blocked_until = time.monotonic() + 60
    entries = own_questions.add(db, [{"original": "What is a write-ahead log?", "round": "knowledge"}], "now")
    own_questions.start_preparing(db, entries)
    [waiting] = own_questions.listing(db)["pending"]
    assert waiting["status"] == "failed" and "No API key" in waiting["error"]
    # Once it's fixed, Retry queues it.
    preparer.unblock()
    own_questions.retry(db, waiting["id"])
    own_questions.start_preparing(db, [waiting])
    assert own_questions.listing(db)["pending"][0]["status"] == "writing"
    assert preparer.pending(own_questions.job_key(waiting["id"]))
