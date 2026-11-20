"""Codebases: a repo's git history (every commit, grouped into eras) and the questions on it."""

from pathlib import Path

import pytest
import yaml
from repo_fixture import bank, make_repo, profile, write_files
from sqlalchemy import select

from swe_tutor.config import PROJECT_ROOT, get_settings
from swe_tutor.db.models import Item, Topic
from swe_tutor.engine import codebase, repo_import

CURRICULUM = PROJECT_ROOT / "curriculum"


@pytest.fixture
def code(tmp_path) -> tuple[Path, str, str]:
    """A git repo with two commits ("first", then "validate qty"): (path, first sha, second sha)."""
    path = tmp_path / "tinyshop"
    first, second = make_repo(path)
    return path, first, second


def do_import(db, folder: Path) -> repo_import.ImportReport:
    return repo_import.import_repo(db, folder, CURRICULUM, get_settings().added_topics_path)


def history(*eras: tuple[str, list[str]]) -> dict:
    return {
        "summary": "Built in two steps.",
        "eras": [
            {
                "id": eid,
                "name": eid.title(),
                "summary": f"The {eid} era.",
                "decisions": ["sqlite", "nope"],
                "commits": [
                    {"sha": sha, "what": f"Did {i}.", "why": "Because.", "provenance": "history"}
                    for i, sha in enumerate(shas)
                ],
            }
            for eid, shas in eras
        ],
    }


def with_history(code, hist: dict, commit: str | None = None, **overrides) -> Path:
    path, _, second = code
    p = profile(path, commit or second)
    p["history"] = hist
    return write_files(get_settings().data_dir, path, commit or second, profile=p, **overrides)


def test_history_is_checked_against_git_and_filled_in_from_it(db, code):
    _, first, second = code
    report = do_import(db, with_history(code, history(("start", [first[:10]]), ("checks", [second, "f" * 40]))))
    assert any("ffffffff" in str(e) and "isn't in the repo" in str(e) for e in report.errors)
    assert any("decision 'nope'" in str(w) for w in report.warnings)
    h = codebase.by_slug(db, "tinyshop").profile["history"]
    assert h["summary"] == "Built in two steps." and [e["id"] for e in h["eras"]] == ["start", "checks"]
    c1 = h["eras"][0]["commits"][0]
    assert c1["sha"] == first and c1["subject"] == "first" and c1["date"]  # the full sha, from git
    assert c1["files"] == ["README.md", "app/api.py", "app/db.py", "app/orders.py"]  # the root commit too
    assert h["eras"][1]["commits"][0]["files"] == ["app/orders.py"] and h["eras"][0]["decisions"] == ["sqlite"]
    assert (h["covered"], h["total"]) == (2, 2)


def test_history_says_which_commits_it_leaves_out_and_refuses_later_ones(db, code):
    _, first, second = code
    report = do_import(db, with_history(code, history(("start", [first]))))
    assert any("1 of 2 commits" in str(w) for w in report.warnings), report.as_dict()["warnings"]
    report = do_import(db, with_history(code, history(("start", [first, first]))))
    assert any("listed twice" in str(e) for e in report.errors)
    # At the first commit, the second is in the future: not part of its history.
    report = do_import(db, with_history(code, history(("start", [first, second])), commit=first))
    assert any("after the pinned commit" in str(e) for e in report.errors)


def history_bank(first: str, second: str) -> dict:
    return {
        "questions": [
            {
                "import_key": "h1",
                "topic_id": "rp-tinyshop-orders",
                "level": 2,
                "kind": "commit_why",
                "prompt": "Why was this commit made, and what was wrong before it?",
                "commit": second,
                "rubric": ["A quantity below one was accepted and saved"],
                "key_concept": "place_order",
            },
            {
                "import_key": "h2",
                "topic_id": "rp-tinyshop-orders",
                "level": 3,
                "kind": "revert_impact",
                "prompt": "If this commit were reverted today, what would break?",
                "commit": second,
                "rubric": ["Orders with qty 0 or below are saved again"],
                "key_concept": "place_order",
            },
            {
                "import_key": "h3",
                "topic_id": "rp-tinyshop-orders",
                "level": 4,
                "kind": "evolution",
                "prompt": "How did order validation evolve, and would you do it in that order again?",
                "commits": [second, first],
                "rubric": ["Validation moved from the handler into place_order"],
                "key_concept": "place_order",
                "follow_ups": [
                    {
                        "question": "Why not validate in the handler?",
                        "answer": "Every caller is covered.",
                        "points": ["Every caller of place_order gets the check"],
                    }
                ],
            },
        ]
    }


def test_history_questions_show_the_real_commit(db, code):
    _, first, second = code
    folder = with_history(code, history(("all", [first, second])))
    (folder / "bank" / "history.yaml").write_text(yaml.safe_dump(history_bank(first, second)))
    report = do_import(db, folder)
    assert not report.errors and report.questions_added == 8, report.as_dict()
    repo = codebase.by_slug(db, "tinyshop")
    items = {
        i.data["import_key"]: i
        for i in db.scalars(select(Item).where(Item.repo_id == repo.id))
        if i.data.get("import_key")
    }
    why, revert, evo = items["h1"], items["h2"], items["h3"]
    # Stored as the written kinds the app already marks, the history ask kept beside.
    assert (why.kind, revert.kind, evo.kind) == ("short", "scenario", "scenario")
    assert {i.data["mode"] for i in (why, revert, evo)} == {"history"}
    assert why.data["history"] == {"ask": "commit_why", "commits": [second]}
    assert f"`{second[:7]}`" in why.prompt and "validate qty" in why.prompt and "+    if qty < 1:" in why.prompt
    assert "+    if qty < 1:" in revert.prompt and "`app/orders.py`" in revert.data["reference_answer"]
    # A timeline in the order the commits were made, whatever order they were listed in.
    assert evo.prompt.index(first[:7]) < evo.prompt.index(second[:7]) and "```diff" not in evo.prompt
    assert evo.data["history"]["commits"] == [first, second]
    assert evo.data["interview"]["follow_ups"][0]["question"] == "Why not validate in the handler?"
    assert codebase.questions_by_mode(db, repo)["history"] == 3
    assert not codebase.eligible(why, repo)  # History mode is off
    codebase.set_modes(db, repo, ["breakdown", "history"])
    assert codebase.eligible(why, repo) and db.get(Topic, "rp-tinyshop-orders").target_level == 4


@pytest.mark.parametrize(
    "q, message",
    [
        ({"kind": "commit_why"}, "needs commit"),
        ({"kind": "commit_why", "commit": "f" * 40}, "isn't in the repo"),
        ({"kind": "evolution", "commits": ["FIRST"]}, "at least two commits"),
        ({"kind": "revert_impact", "commit": "SECOND", "files": ["app/api.py"]}, "diff is empty"),
    ],
)
def test_history_questions_must_name_real_commits(db, code, q, message):
    _, first, second = code
    names = {"FIRST": first, "SECOND": second}
    q = {k: ([names.get(c, c) for c in v] if isinstance(v, list) else names.get(v, v)) for k, v in q.items()}
    b = bank()
    b["questions"].append(
        {"import_key": "x1", "topic_id": "rp-tinyshop-orders", "level": 3, "prompt": "Q?", "rubric": ["x"], **q}
    )
    report = do_import(db, with_history(code, history(("all", [first, second])), bank=b))
    assert any(message in str(e) for e in report.errors), report.as_dict()["errors"]


@pytest.fixture
def client(tmp_path, monkeypatch, code):
    """The app started with the codebase's files, history included, in its data folder."""
    from fastapi.testclient import TestClient

    monkeypatch.setenv("TUTOR_FRONTEND_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("TUTOR_VAULT_SYNC_ON_START", "false")
    monkeypatch.setenv("TUTOR_BACKGROUND_WORKERS", "false")
    get_settings.cache_clear()
    with_history(code, history(("all", [code[1], code[2]])))
    from swe_tutor.api.app import create_app

    with TestClient(create_app()) as c:
        yield c
    get_settings.cache_clear()


def test_the_api_serves_the_history_and_its_mode(client, code):
    h = client.get("/api/codebases/tinyshop").json()["breakdown"]["history"]
    assert [c["sha"] for c in h["eras"][0]["commits"]] == [code[1], code[2]]
    modes = {m["id"]: m for m in client.get("/api/codebases").json()["modes"]}
    assert modes["history"]["target"] == 4
