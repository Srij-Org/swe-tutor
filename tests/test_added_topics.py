"""Topics added after the track files (curriculum research, catch-ups) join the map like the
curriculum's own: placed in order, linked both ways, in core concepts, marked new, removable, and
reachable through goals."""

import json
import shutil
from pathlib import Path

import pytest
import yaml
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from swe_tutor.config import PROJECT_ROOT, get_settings
from swe_tutor.curriculum.concepts import read_concepts
from swe_tutor.curriculum.loader import CurriculumError, read_tracks, sync_to_db
from swe_tutor.db.base import init_engine, session_scope
from swe_tutor.db.models import Mastery, Topic
from swe_tutor.engine.frontier import compute_frontier, path_order, path_to
from swe_tutor.engine.graph import load_graph
from swe_tutor.llm import curriculum_research
from swe_tutor.llm.client import CallResult, llm
from swe_tutor.llm.schemas import CurriculumProposal, RequiredBy, TopicProposal


@pytest.fixture
def curriculum(tmp_path) -> Path:
    """A copy of the curriculum without its added topics, to add to."""
    cdir = tmp_path / "curriculum"
    shutil.copytree(PROJECT_ROOT / "curriculum", cdir)
    (cdir / "custom" / "added-topics.yaml").unlink()
    return cdir


def _add(cdir: Path, *entries: dict) -> None:
    (cdir / "custom" / "added-topics.yaml").write_text(yaml.safe_dump({"topics": list(entries)}))


def _order(tracks, track_id: str) -> list[str]:
    return [t.id for t in next(tr for tr in tracks if tr.id == track_id).topics]


def test_an_added_topic_sits_after_what_it_builds_on_and_no_deeper_topics(curriculum):
    _add(curriculum,
         {"track": "systems", "id": "sys-a", "name": "A", "prereqs": ["sys-how-code-runs"]},
         {"track": "systems", "id": "sys-b", "name": "B", "prereqs": ["sys-a", "ai-rag"]},
         {"track": "systems", "id": "sys-c", "name": "C", "prereqs": ["sys-a"]})
    order = _order(read_tracks(curriculum), "systems")
    assert order.index("sys-a") > order.index("sys-how-code-runs")
    assert order.index("sys-a") < order.index("sys-performance")  # shallow: early in the track
    assert order.index("sys-a") < order.index("sys-c") < order.index("sys-b")
    assert order.index("sys-b") > order.index("sys-gpus")  # needs RAG: as deep as the track goes


def test_required_by_links_existing_topics_to_an_added_one_and_a_cycle_is_refused(curriculum):
    _add(curriculum, {"track": "mlops", "id": "ml-x", "name": "X", "prereqs": ["ml-pytorch"],
                      "required_by": [{"id": "ml-serving", "level": 1}]})
    serving = next(t for tr in read_tracks(curriculum) for t in tr.topics if t.id == "ml-serving")
    assert ("ml-x", 1) in [(p.prereq_id, p.required_level) for p in serving.prereqs]
    _add(curriculum, {"track": "mlops", "id": "ml-x", "name": "X", "prereqs": ["ml-serving"],
                      "required_by": [{"id": "ml-pytorch", "level": 1}]})
    with pytest.raises(CurriculumError, match="cycle"):
        read_tracks(curriculum)


def test_added_topics_join_core_concepts_and_remember_why_they_were_added(curriculum):
    _add(curriculum, {"track": "systems", "id": "sys-a", "name": "A", "prereqs": [],
                      "core_concepts": ["caching", "no-such-concept"], "added": "2026-10-27",
                      "because": "Research: speed"})
    caching = next(c for c in read_concepts(curriculum) if c.id == "caching")
    assert "sys-a" in caching.topics
    init_engine(":memory:")
    with session_scope() as db:
        sync_to_db(db, read_tracks(curriculum))
        row = db.get(Topic, "sys-a")
        assert (row.added_on, row.added_from) == ("2026-10-27", "Research: speed")
        assert db.get(Topic, "sys-gpus").added_on is None


def test_every_added_topic_in_the_repo_is_woven_in():
    """The curriculum's own added topics: each has key terms, levels and core concepts that exist."""
    entries = yaml.safe_load((PROJECT_ROOT / "curriculum/custom/added-topics.yaml").read_text())["topics"]
    concept_ids = {c.id for c in read_concepts(PROJECT_ROOT / "curriculum")}
    for e in entries:
        assert e.get("concepts") and len(e.get("levels", {})) == 5, e["id"]
        assert e.get("core_concepts") and set(e["core_concepts"]) <= concept_ids, e["id"]
        assert e.get("added") and e.get("because"), e["id"]


def _proposal(id: str, prereqs: list[str], **kw) -> TopicProposal:
    return TopicProposal(track_id=kw.pop("track_id", "mlops"), id=id, name=kw.pop("name", id.title()),
                         summary="s", prereq_ids=prereqs, rationale="r", **kw)


def test_research_proposals_may_build_on_each_other_and_lose_only_what_does_not_fit(graph):
    topics = [
        _proposal("ml-a", ["ml-pytorch", "ml-nope"], required_by=[RequiredBy(id="ml-serving", level=4),
                                                                 RequiredBy(id="ml-gone", level=1)],
                  core_concepts=["caching", "made-up"], levels=["1", "2"], target_level=7),
        _proposal("ml-b", ["ml-a"], levels=["1", "2", "3", "4", "5"]),
        _proposal("ml-pytorch", []),  # already a topic
        _proposal("zz-c", [], track_id="no-track"),
    ]
    kept = curriculum_research.fit(graph, topics, {"caching"})
    assert [t.id for t in kept] == ["ml-a", "ml-b"]
    a, b = kept
    assert a.prereq_ids == ["ml-pytorch"] and [(r.id, r.level) for r in a.required_by] == [("ml-serving", 2)]
    assert a.core_concepts == ["caching"] and a.levels == [] and a.target_level == 4
    assert b.prereq_ids == ["ml-a"] and len(b.levels) == 5


def test_approving_writes_the_topics_woven_in_and_drops_a_link_that_would_make_a_cycle(db, curriculum):
    a = _proposal("ml-a", ["ml-pytorch"], required_by=[RequiredBy(id="ml-serving", level=1)],
                  key_terms=["k1", "k2"], levels=[f"L{i}" for i in range(1, 6)], target_level=2,
                  core_concepts=["caching"])
    b = _proposal("ml-b", ["ml-serving"], required_by=[RequiredBy(id="ml-pytorch", level=1)])  # a cycle
    counts = curriculum_research.approve(db, curriculum, [a, b], focus="  speeding  things up ")
    assert counts["added"] == 2
    entries = {e["id"]: e for e in yaml.safe_load((curriculum / "custom/added-topics.yaml").read_text())["topics"]}
    assert entries["ml-a"]["required_by"] == [{"id": "ml-serving", "level": 1}]
    assert entries["ml-a"]["levels"][3] == "L3" and entries["ml-a"]["core_concepts"] == ["caching"]
    assert entries["ml-a"]["because"] == "Research: speeding things up"
    assert "required_by" not in entries["ml-b"]
    g = load_graph(db)
    assert "ml-a" in {e.prereq_id for e in g.prereqs["ml-serving"]}
    assert g.topics["ml-a"].added_from == "Research: speeding things up"
    assert (curriculum / "custom/added-topics.yaml").read_text().startswith(curriculum_research.HEADER)


def test_an_added_topic_comes_out_with_its_links_unless_you_have_started_it(db, curriculum):
    _add(curriculum,
         {"track": "mlops", "id": "ml-a", "name": "A", "prereqs": ["ml-pytorch"]},
         {"track": "mlops", "id": "ml-b", "name": "B", "prereqs": ["ml-a@2", "ml-pytorch"]})
    sync_to_db(db, read_tracks(curriculum))
    assert [e["id"] for e in curriculum_research.added(curriculum)] == ["ml-a", "ml-b"]
    curriculum_research.remove(db, curriculum, "ml-a")
    left = yaml.safe_load((curriculum / "custom/added-topics.yaml").read_text())["topics"]
    assert [(e["id"], e["prereqs"]) for e in left] == [("ml-b", ["ml-pytorch"])]
    assert db.get(Topic, "ml-a") is None
    db.add(Mastery(topic_id="ml-b", level=1, direct_attempts=1))
    db.flush()
    with pytest.raises(CurriculumError, match="stays"):
        curriculum_research.remove(db, curriculum, "ml-b")
    with pytest.raises(CurriculumError):
        curriculum_research.remove(db, curriculum, "ml-pytorch")  # the curriculum's own


def test_a_goal_pulls_the_path_to_it_to_the_front_of_the_frontier(graph):
    goal = "ml-serving"
    need = path_to(graph, {}, goal)
    assert "ml-pytorch" in need and "math-vectors" in need and goal not in need
    order = path_order(graph, need)
    assert order.index("math-vectors") < order.index("math-matrices") < order.index("ml-fundamentals")
    plain = compute_frontier(graph, {})
    toward = compute_frontier(graph, {}, goals=[goal])
    assert not any(f.toward_goal for f in plain)
    assert toward[0].toward_goal and toward[0].topic_id in need
    assert {f.topic_id for f in toward if f.toward_goal} == {f.topic_id for f in plain if f.topic_id in need}


@pytest.fixture
def client(tmp_path, monkeypatch, curriculum, request):
    monkeypatch.setenv("TUTOR_CURRICULUM_DIR", str(curriculum))
    monkeypatch.setenv("TUTOR_FRONTEND_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("TUTOR_VAULT_SYNC_ON_START", "false")
    monkeypatch.setenv("TUTOR_BACKGROUND_WORKERS", "false")
    get_settings.cache_clear()
    from swe_tutor.api.app import create_app

    with TestClient(create_app()) as c:
        yield c
    get_settings.cache_clear()


def test_what_research_finds_is_kept_until_you_add_some_of_it(client, monkeypatch):
    found = CurriculumProposal(summary="Two gaps.", new_topics=[_proposal("ml-a", ["ml-pytorch"]), _proposal("ml-b", ["ml-a"])])
    monkeypatch.setattr(llm, "text", lambda *_a, **_kw: CallResult(text="Proposals", message=None))
    monkeypatch.setattr(llm, "structured", lambda *_a, **_kw: found)
    client.post("/api/curriculum/research", json={"focus": "speed"})
    [job] = client.get("/api/jobs").json()  # as the page finds it, however long after
    assert (job["kind"], job["state"], job["title"]) == ("curriculum_research", "done", "speed")
    topics = job["result"]["new_topics"]
    assert job["result"]["focus"] == "speed" and [t["id"] for t in topics] == ["ml-a", "ml-b"]

    wrong = {**topics[0], "track_id": "no-such-track"}
    assert client.post("/api/curriculum/approve", json={"topics": [wrong], "focus": "speed"}).status_code == 400
    assert len(client.get("/api/jobs").json()) == 1  # nothing was added: it's still there to add
    assert client.post("/api/curriculum/approve", json={"topics": topics[:1], "focus": "speed"}).status_code == 200
    assert client.get("/api/jobs").json() == []
    client.post("/api/curriculum/research", json={"focus": "speed"})
    assert client.delete("/api/curriculum/research").status_code == 200  # none of it is wanted
    assert client.get("/api/jobs").json() == []


def test_the_map_topic_page_and_today_show_new_topics_and_goals(client, curriculum):
    approve = {"focus": "speed", "topics": [_proposal("ml-a", ["ml-pytorch"]).model_dump()]}
    assert client.post("/api/curriculum/approve", json=approve).status_code == 200
    topics = {t["id"]: t for t in client.get("/api/graph").json()["topics"]}
    assert topics["ml-a"]["added_from"] == "Research: speed" and topics["ml-a"]["added_on"]
    assert topics["ml-pytorch"]["added_on"] is None

    page = client.get("/api/topics/ml-a").json()
    assert page["goal"] is False and page["added_from"] == "Research: speed"
    path = [p["id"] for p in page["path"]]
    assert path.index("math-vectors") < path.index("ml-pytorch") and path[-1] == "ml-pytorch"
    assert client.put("/api/topics/ml-a/goal", json={"on": True}).json() == {"goals": ["ml-a"]}
    assert client.get("/api/topics/ml-a").json()["goal"] is True
    today = client.get("/api/today").json()
    assert today["goals"][0]["id"] == "ml-a" and today["goals"][0]["to_go"] == len(path)
    assert today["frontier"][0]["toward_goal"]

    added = client.get("/api/curriculum/added").json()
    assert added == [{"id": "ml-a", "name": "Ml-A", "track_id": "mlops", "added_on": topics["ml-a"]["added_on"],
                      "because": "Research: speed", "removable": True}]
    assert client.delete("/api/curriculum/topics/ml-a").status_code == 200
    assert "ml-a" not in {t["id"] for t in client.get("/api/graph").json()["topics"]}
    assert client.get("/api/today").json()["goals"] == []  # a removed topic is no longer a goal
    assert client.delete("/api/curriculum/topics/ml-pytorch").status_code == 400


def test_an_added_topic_with_anything_of_yours_on_it_cant_be_removed(client, curriculum):
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Lesson
    from swe_tutor.engine import mastery

    approve = {"focus": "speed", "topics": [_proposal(f"ml-{x}", ["ml-pytorch"]).model_dump() for x in "abc"]}
    assert client.post("/api/curriculum/approve", json=approve).status_code == 200
    with session_scope() as db:
        mastery.infer_known(db, "ml-a", 1)
        db.add(Lesson(topic_id="ml-b", level=1, style="worked", content={}))
    removable = {t["id"]: t["removable"] for t in client.get("/api/curriculum/added").json()}
    assert removable == {"ml-a": False, "ml-b": False, "ml-c": True}
    assert client.delete("/api/curriculum/topics/ml-b").status_code == 400
    assert client.delete("/api/curriculum/topics/ml-c").status_code == 200


def test_the_founder_track_and_its_topics_get_their_new_ids_keeping_their_history(tmp_path):
    from alembic import command

    from swe_tutor.db.base import database_url
    from swe_tutor.db.migrate import alembic_config

    engine = create_engine(database_url(tmp_path / "t.db"))
    cfg = alembic_config()
    with engine.begin() as conn:
        cfg.attributes["connection"] = conn
        command.upgrade(cfg, "5364b23e4b66")
        conn.execute(text("INSERT INTO tracks (id, name, description, weight, order_index, diagnostic_level) "
                          "VALUES ('founder', 'Founding-engineer judgement', 'd', 0.9, 17, 2)"))
        conn.execute(text("INSERT INTO topics (id, track_id, name, summary, levels, key_concepts, target_level, "
                          "files, order_index) VALUES ('fdr-scoping', 'founder', 'Scoping an MVP', '', '{}', '[]', "
                          "4, '[]', 0)"))
        conn.execute(text("INSERT INTO study_sessions (kind, track_id, started_at, state, summary) "
                          "VALUES ('diagnostic', 'founder', '2026-10-01 10:00:00', '{}', '{}')"))
        command.upgrade(cfg, "a268638c48f9")
        conn.execute(text("INSERT INTO topics (id, track_id, name, summary, levels, key_concepts, target_level, "
                          "files, order_index) VALUES ('fdr-scoping-extra', 'judgement', 'Not one of ours', '', "
                          "'{}', '[]', 4, '[]', 1)"))
        conn.execute(text("INSERT INTO mastery (topic_id, level, alpha, beta, direct_attempts, streak, inferred, updated_at) "
                          "VALUES ('fdr-scoping', 1, 3, 1, 2, 1, 0, '2026-10-01 10:00:00')"))
        conn.execute(text("INSERT INTO prerequisites (topic_id, prereq_id, required_level, weight) "
                          "VALUES ('fdr-scoping-extra', 'fdr-scoping', 2, 0.5)"))
        conn.execute(text("INSERT INTO settings (key, value) VALUES "
                          "('goals', '[\"fdr-scoping\", \"fdr-scoping-extra\"]')"))
        conn.execute(text("INSERT INTO chat_messages (thread, role, content, created_at) "
                          "VALUES ('topic:fdr-scoping', 'user', 'what is fdr-scoping?', '2026-10-01 10:00:00')"))
        command.upgrade(cfg, "head")
        assert conn.execute(text("SELECT id, name, order_index FROM tracks")).all() == [
            ("judgement", "Engineering judgement", 17)]
        assert conn.execute(text("SELECT id, track_id FROM topics ORDER BY id")).all() == [
            ("eng-scoping", "judgement"), ("fdr-scoping-extra", "judgement")]
        assert conn.execute(text("SELECT track_id FROM study_sessions")).scalar_one() == "judgement"
        assert conn.execute(text("SELECT topic_id, direct_attempts FROM mastery")).one() == ("eng-scoping", 2)
        assert conn.execute(text("SELECT prereq_id FROM prerequisites")).scalar_one() == "eng-scoping"
        assert json.loads(conn.execute(text("SELECT value FROM settings WHERE key = 'goals'")).scalar_one()) == [
            "eng-scoping", "fdr-scoping-extra"]
        assert conn.execute(text("SELECT thread, content FROM chat_messages")).one() == (
            "topic:eng-scoping", "what is fdr-scoping?")  # what you wrote stays as written


def test_a_renamed_topic_keeps_its_note_and_your_links_follow_it(tmp_path):
    from swe_tutor.vault.writer import Vault

    vault = Vault(tmp_path / "vault")
    (vault.root / "Topics").mkdir(parents=True)
    (vault.root / "Topics" / "Old name.md").write_text("---\ntutor_id: fdr-x\n---\n## My notes\nmine\n")
    (vault.root / "Topics" / "Other.md").write_text("---\ntutor_id: other\n---\nsee [[Old name]], "
                                                    "[[Topics/Old name|that]] and [[Old name#Levels]], "
                                                    "not [[Old names]]\n")
    assert vault.adopt("Topics/New name.md", "tutor_id", ("fdr-x",))
    assert not (vault.root / "Topics" / "Old name.md").exists()
    assert "mine" in (vault.root / "Topics" / "New name.md").read_text()
    assert "see [[New name]], [[Topics/New name|that]] and [[New name#Levels]], not [[Old names]]" in \
        (vault.root / "Topics" / "Other.md").read_text()
    assert not vault.adopt("Topics/Brand new.md", "tutor_id", ("nothing",))


def test_approving_some_proposals_drops_links_to_the_ones_left_out(db, curriculum):
    a, b = _proposal("ml-a", ["ml-pytorch"]), _proposal("ml-b", ["ml-a", "ml-pytorch"])
    curriculum_research.approve(db, curriculum, [b])
    assert [e.prereq_id for e in load_graph(db).prereqs["ml-b"]] == ["ml-pytorch"]
    assert a.id not in load_graph(db).topics
