"""Codebases: "Own every line", questions on code you built with AI help (walk me through it, why
this library, what you'd write differently now), with an interviewer's follow-ups from L3."""

from pathlib import Path

import pytest
from repo_fixture import bank, make_repo, write_files
from sqlalchemy import select

from swe_tutor.config import PROJECT_ROOT, get_settings
from swe_tutor.db.models import Item
from swe_tutor.engine import codebase, repo_import

CURRICULUM = PROJECT_ROOT / "curriculum"


@pytest.fixture
def code(tmp_path) -> tuple[Path, str, str]:
    path = tmp_path / "tinyshop"
    first, second = make_repo(path)
    return path, first, second


def do_import(db, b: dict, code) -> repo_import.ImportReport:
    path, first, _ = code
    folder = write_files(get_settings().data_dir, path, first, bank=b)
    return repo_import.import_repo(db, folder, CURRICULUM, get_settings().added_topics_path)


def probes() -> list[dict]:
    return [
        {
            "import_key": "o1",
            "topic_id": "rp-tinyshop-orders",
            "level": 2,
            "kind": "short",
            "mode": "authorship",
            "prompt": "Walk me through place_order line by line, as if you wrote it.",
            "snippets": [{"file": "app/orders.py", "start": 13, "end": 16}],
            "rubric": [
                "Builds the order with a placeholder id",
                "save inserts it and returns the row id",
                "The id is set after saving, so the order exists without one for a moment",
            ],
            "key_concept": "place_order",
        },
        {
            "import_key": "o2",
            "topic_id": "rp-tinyshop-orders",
            "level": 3,
            "kind": "scenario",
            "mode": "authorship",
            "decision": "sqlite",
            "prompt": "Why SQLite here, and not Postgres? Would you choose it again?",
            "rubric": [
                {
                    "point": "One process serves everything, so one embedded database is enough",
                    "topic_id": "be-persistence",
                }
            ],
            "key_concept": "place_order",
            "follow_ups": [
                {
                    "question": "What would make you move to Postgres?",
                    "answer": "A second writer process.",
                    "points": ["Names concurrent writers or a second process"],
                }
            ],
        },
    ]


def test_own_every_line_questions_quote_the_code_and_grill_from_l3(db, code):
    b = bank()
    b["questions"] += probes()
    report = do_import(db, b, code)
    assert not report.errors and not report.warnings, report.as_dict()
    repo = codebase.by_slug(db, "tinyshop")
    items = {
        i.data["import_key"]: i
        for i in db.scalars(select(Item).where(Item.repo_id == repo.id))
        if i.data.get("import_key")
    }
    walk, why = items["o1"], items["o2"]
    assert walk.data["mode"] == why.data["mode"] == "authorship"
    assert "def place_order" in walk.prompt
    assert codebase.questions_by_mode(db, repo)["authorship"] == 2
    # An exchange one rung earlier than other codebase questions: being asked "why" comes early.
    assert codebase.is_exchange(why) and not codebase.is_exchange(walk)
    assert not codebase.eligible(walk, repo)
    codebase.set_modes(db, repo, ["breakdown", "authorship"])
    assert codebase.eligible(walk, repo) and codebase.target_for(repo.modes) == 4


@pytest.mark.parametrize(
    "q, message",
    [
        ({"kind": "mcq", "choices": ["a", "b"], "answer_index": 0}, "answered in words"),
        ({"kind": "short"}, "the code it asks about"),
    ],
)
def test_own_every_line_questions_are_in_words_about_real_code(db, code, q, message):
    b = bank()
    b["questions"].append(
        {
            "import_key": "x1",
            "topic_id": "rp-tinyshop-orders",
            "level": 2,
            "mode": "authorship",
            "prompt": "Q?",
            "rubric": ["x"],
            **q,
        }
    )
    report = do_import(db, b, code)
    assert any(message in str(e) for e in report.errors), report.as_dict()["errors"]


def test_other_codebase_questions_still_wait_for_l4_to_be_an_exchange(db, code):
    b = bank()
    b["questions"].append({**probes()[1], "import_key": "x2", "mode": "defend"})
    report = do_import(db, b, code)
    assert any("follow-ups are asked from L4" in str(w) for w in report.warnings), report.as_dict()
    item = db.scalars(select(Item).where(Item.data["import_key"].as_string() == "x2")).one()
    assert not codebase.is_exchange(item)


def test_linked_past_work_brings_its_own_every_line_exchanges_into_drills(db, code):
    from swe_tutor.db.models import JobApplication
    from swe_tutor.engine import interview, scheduler

    b = bank()
    b["questions"] += probes()
    assert not do_import(db, b, code).errors
    repo = codebase.by_slug(db, "tinyshop")
    past = JobApplication(company="Tinyshop", role="Past experience: an order API", profile={"experience": True},
                          state={}, debriefs=[], reviewed_at=scheduler.now_utc())
    job = JobApplication(company="Acme", role="Backend", state={}, debriefs=[], reviewed_at=scheduler.now_utc(),
                         profile={"rounds": [{"type": "knowledge", "minutes": 30, "format": {}}]})
    db.add_all([past, job])
    db.flush()
    codebase.link_past_work(db, repo, past.id)
    why = db.scalars(select(Item).where(Item.data["import_key"].as_string() == "o2")).one()
    assert [st["item_id"] for st in interview.experience_steps(db, job, set())] == [why.id]
