"""A new install starts blank: nothing is switched on until the learner chooses it, and installs from
before then keep what they were studying."""

import json
import re
from types import SimpleNamespace

import pytest
import sqlalchemy as sa
from fastapi.testclient import TestClient

from swe_tutor.config import PROJECT_ROOT
from swe_tutor.curriculum.subjects import subject_dirs
from swe_tutor.db.settings_store import DEFAULTS, get_setting, set_setting


@pytest.fixture
def blank(monkeypatch):
    """The defaults a new install has (conftest switches software engineering on for other tests)."""
    monkeypatch.setitem(DEFAULTS, "active_subjects", [])


@pytest.fixture
def client(blank):
    from swe_tutor.api.app import create_app

    with TestClient(create_app(), base_url="http://127.0.0.1:8765") as c:
        yield c


def active(client) -> list[str]:
    return [s["id"] for s in client.get("/api/subjects").json()["subjects"] if s["active"]]


def test_nothing_is_on_until_you_choose(client):
    assert active(client) == []
    status = client.get("/api/status").json()
    assert (status["features"], status["onboarded"]) == ([], False)
    today = client.get("/api/today").json()
    assert (today["tracks"], today["frontier"], today["topics_total"], today["onboarded"]) == ([], [], 0, False)
    assert client.get("/api/graph").json()["topics"] == []


def test_your_first_subject_is_the_only_one_on(client):
    assert client.put("/api/subjects/psychology", json={"active": True}).json() == {"active_subjects": ["psychology"]}
    assert active(client) == ["psychology"]
    tracks = client.get("/api/today", headers={"X-Tutor-Subject": "psychology"}).json()["tracks"]
    assert tracks and all(t["id"].startswith("psy-") for t in tracks)


def test_a_choice_can_be_undone_while_setting_up_but_not_after(client):
    client.put("/api/subjects/psychology", json={"active": True})
    assert client.put("/api/subjects/psychology", json={"active": False}).json() == {"active_subjects": []}
    client.put("/api/subjects/psychology", json={"active": True})
    client.put("/api/settings", json={"settings": {"onboarded": True}}, headers={"X-Tutor-Subject": "psychology"})
    r = client.put("/api/subjects/psychology", json={"active": False})
    assert r.status_code >= 400 and "at least one" in r.json()["detail"]


def test_a_drafted_subject_can_be_your_first(blank, db, tmp_path):
    from swe_tutor.curriculum import subjects

    assert subjects.active(db) == [] and subjects.features(db) == []
    set_setting(db, "active_subjects", ["psychology"])
    assert subjects.active(db) == ["psychology"]


# ---------------------------------------------------------------- each subject only its own things

SWE_ONLY = re.compile(r"leetcode|software|codebase|python|\bgit\b|\bsql\b|terminal|engineer|two-sum|\bcoding\b", re.I)
# Everything the shared pages (Today, Map, Practice, Progress, Plan) load, and the lists of the
# pages only some subjects have.
PAGES = ("today", "graph", "goals", "progress", "stats", "resources", "curriculum/added", "open-topics", "pulse",
         "leetcode", "projects", "projects/path", "progression", "labs", "codebases", "interviews", "lesson-suggestions")
OTHERS = [s.id for s, _, builtin in subject_dirs(PROJECT_ROOT / "curriculum") if builtin and s.id != "swe"]


def words(client, page: str, subject: str) -> set[str]:
    r = client.get(f"/api/{page}", headers={"X-Tutor-Subject": subject})
    assert r.status_code == 200, (page, r.text)
    values: list[str] = []

    def walk(x) -> None:  # what's served, not the names of its fields
        if isinstance(x, dict):
            for v in x.values():
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)
        elif isinstance(x, str):
            values.append(x)

    walk(r.json())
    return {m.lower() for v in values for m in SWE_ONLY.findall(v)}


@pytest.mark.parametrize("subject", OTHERS)
@pytest.mark.parametrize("swe_too", [False, True])
def test_a_subject_shows_nothing_of_software_engineering(client, subject, swe_too):
    client.put(f"/api/subjects/{subject}", json={"active": True})
    if swe_too:
        client.put("/api/subjects/swe", json={"active": True})
    assert {p: found for p in PAGES if (found := words(client, p, subject))} == {}
    today = client.get("/api/today", headers={"X-Tutor-Subject": subject}).json()
    assert (today["path_next"], today["project"], today["leetcode_next"], today["codebases"]) == (None, None, [], [])


def test_software_engineerings_content_loads_when_you_choose_it(client):
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Item, LeetCodeProblem

    def held() -> tuple[bool, bool]:
        with session_scope() as db:
            return tuple(db.scalar(sa.select(sa.func.count()).select_from(m)) > 0 for m in (LeetCodeProblem, Item))

    client.put("/api/subjects/psychology", json={"active": True})
    assert held() == (False, False)
    client.put("/api/subjects/swe", json={"active": True})
    assert held() == (True, True)
    assert client.get("/api/today", headers={"X-Tutor-Subject": "swe"}).json()["path_next"]["key"] == "notes-cli"
    assert client.get("/api/leetcode", headers={"X-Tutor-Subject": "swe"}).json()["problems"]


def test_the_vault_has_only_the_subjects_you_chose(blank, db):
    from swe_tutor.vault import notes

    def folders() -> list[str]:
        return sorted(p.name for p in notes.get_vault().root.iterdir() if p.is_dir() and not p.name.startswith("."))

    notes.sync_all(db)
    assert folders() == []
    set_setting(db, "active_subjects", ["psychology"])
    notes.sync_all(db)
    assert folders() == ["Psychology"]


def test_research_reads_only_the_subject_youre_in(blank, db, monkeypatch):
    from swe_tutor.engine.graph import load_graph
    from swe_tutor.llm import curriculum_research
    from swe_tutor.llm.client import llm
    from swe_tutor.llm.schemas import CurriculumProposal

    asked: list[str] = []
    monkeypatch.setattr(llm, "text", lambda _p, _s, messages, **_kw: asked.append(messages[0]["content"]) or SimpleNamespace(text="ok"))
    monkeypatch.setattr(llm, "structured", lambda *_a, **_kw: CurriculumProposal(summary="", new_topics=[]))
    set_setting(db, "active_subjects", ["swe", "psychology"])
    curriculum_research.research(load_graph(db, "psychology"))
    assert "psy-methods" in asked[0] and "distributed" not in asked[0]


# ---------------------------------------------------------------- installs from before

BEFORE = "0a08033aecc3"  # the last migration before new installs started blank


@pytest.mark.parametrize(
    ("rows", "session", "expected"),
    [
        ({}, False, []),  # never used: starts blank
        ({"onboarded": False}, False, []),
        ({"onboarded": True}, False, ["swe"]),  # relied on the old default
        ({}, True, ["swe"]),
        ({"onboarded": True, "active_subjects": ["psychology"]}, True, ["psychology"]),
    ],
)
def test_an_install_in_use_keeps_software_engineering(blank, tmp_path, rows, session, expected):
    from alembic import command

    from swe_tutor.db.base import init_engine, session_scope
    from swe_tutor.db.migrate import alembic_config

    path = tmp_path / "old.db"
    engine = sa.create_engine(f"sqlite:///{path}")
    with engine.begin() as conn:
        cfg = alembic_config()
        cfg.attributes["connection"] = conn
        command.upgrade(cfg, BEFORE)
        for key, value in rows.items():
            conn.execute(sa.text("INSERT INTO settings (key, value) VALUES (:k, :v)"), {"k": key, "v": json.dumps(value)})
        if session:
            conn.execute(sa.text("INSERT INTO study_sessions (kind, state, summary, started_at) "
                                 "VALUES ('daily', '{}', '{}', '2026-12-01 10:00:00')"))
    engine.dispose()
    init_engine(path)
    with session_scope() as db:
        assert get_setting(db, "active_subjects") == expected


def test_a_call_made_in_no_subject_counts_for_none(blank, db):
    """Drafting your first subject isn't software engineering's spending."""
    from swe_tutor.db.models import LLMCall
    from swe_tutor.llm.client import llm

    llm._log("subject_builder", "claude-opus-5-5", db=db)
    db.flush()
    db.expire_all()
    assert db.scalars(sa.select(LLMCall.subject_id)).all() == [None]
