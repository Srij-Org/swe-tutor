"""Subjects above tracks (curriculum/subjects.py): software engineering is one subject among others,
each with its own wording in the prompts, and only the subjects you're studying reach sessions."""

from pathlib import Path

import pytest
import yaml
from sqlalchemy import select

from swe_tutor.config import PROJECT_ROOT, get_settings
from swe_tutor.curriculum import subjects
from swe_tutor.curriculum.loader import read_subjects, read_tracks, sync_to_db
from swe_tutor.db.models import Subject, Track
from swe_tutor.db.settings_store import set_setting
from swe_tutor.engine.graph import load_graph
from swe_tutor.llm import prompts
from swe_tutor.llm.client import LLM

CURRICULUM = PROJECT_ROOT / "curriculum"
# The prompts that serve every subject, and the ones only software engineering uses.
GENERIC = ("EXPLAIN_GRADER", "RESOURCE_FINDER", "CURRICULUM_RESEARCHER", "ITEM_WRITER", "GRADER", "LESSON_WRITER", "TUTOR", "LESSON_HELPER", "CLARIFIER", "CATCHUP_PLANNER")
SWE_ONLY = ("INTERVIEWER", "INTERVIEW_WRITER", "LEETCODE_REVIEWER", "PROJECT_PLANNER", "CODE_REVIEWER")


def write_subject(folder: Path, sid: str = "psych", style: str = "theory", tracks: dict | None = None) -> Path:
    """A small subject: one track of two topics, the second building on the first."""
    (folder / "tracks").mkdir(parents=True)
    (folder / "subject.yaml").write_text(yaml.safe_dump({"id": sid, "name": "Psychology", "style": style}))
    track = tracks or {
        "id": f"{sid}-memory",
        "name": "Memory",
        "topics": [
            {"id": f"{sid}-encoding", "name": "Depth of processing", "concepts": ["levels of processing"]},
            {"id": f"{sid}-forgetting", "name": "Forgetting curves", "prereqs": [f"{sid}-encoding@2"]},
        ],
    }
    (folder / "tracks" / "01-memory.yaml").write_text(yaml.safe_dump(track))
    return folder


def data_dir() -> Path:
    return get_settings().data_dir


# ---------------------------------------------------------------- prompts


def test_software_engineering_wording_is_what_the_prompts_always_said():
    swe = subjects.find(subjects.SWE_ID)
    assert swe.field == "software-engineering" and not swe.theory
    for name in GENERIC + SWE_ONLY:
        filled = prompts.with_learner(getattr(prompts, name), "")
        assert not any(p in filled for p in ("{{field}}", "{{explain}}", "{{depth_ladder}}", "{{learner_profile}}")), name
    assert "a personal software-engineering tutor" in prompts.with_learner(prompts.ITEM_WRITER, "")
    assert "Explain software concepts from first principles" in prompts.with_learner(prompts.LEARNER, "")
    assert "L3 Apply - use it to solve a concrete problem or write/trace code." in prompts.with_learner(
        prompts.ITEM_WRITER, ""
    )
    assert prompts.with_learner(prompts.LEARNER, "").endswith("shows mastery of the prerequisite topics.")
    assert prompts.DEFAULT_PROFILE == swe.goal


def test_a_theory_subject_gets_its_own_wording_everywhere_but_software_only_prompts():
    psych = subjects.parse_subject({"id": "psych", "name": "Psychology", "style": "theory"})
    for name in GENERIC:
        filled = prompts.with_learner(getattr(prompts, name), "", psych)
        assert "software-engineering" not in filled and "{{field}}" not in filled, name
        assert "psychology" in filled and "engineer" not in filled.replace("engineering writing", "").replace("engineering estimates", ""), name
    lesson = prompts.with_learner(prompts.LESSON_WRITER, "", psych)
    assert "L4 Analyse - weigh the evidence" in lesson and "write/trace code" not in lesson
    assert "I want to understand psychology well." in prompts.with_learner(prompts.LEARNER, "", psych)
    for name in SWE_ONLY:  # interviews, LeetCode, projects: software engineering's own
        assert "software-engineering" in prompts.with_learner(getattr(prompts, name), "", psych), name


def test_what_the_learner_writes_is_never_read_as_a_placeholder():
    psych = subjects.parse_subject({"id": "psych", "name": "Psychology"})
    filled = prompts.with_learner(prompts.TUTOR, "I like {{field}} and {{depth_ladder}}.", psych)
    assert "I like {{field}} and {{depth_ladder}}." in filled


def test_the_client_fills_in_the_subject_of_the_topic_a_call_is_about(db):
    write_subject(data_dir() / "subjects" / "psych")
    sync_to_db(db, read_tracks(CURRICULUM, additions=data_dir() / "added-topics.yaml"))
    db.commit()
    assert "personal psychology tutor" in LLM._system(prompts.ITEM_WRITER, "psych-encoding")
    assert "personal software-engineering tutor" in LLM._system(prompts.ITEM_WRITER, "py-functions")
    assert "personal software-engineering tutor" in LLM._system(prompts.ITEM_WRITER)  # no topic: software engineering


def test_many_topics_subjects_are_found_in_one_query(db):
    from swe_tutor.db import metrics

    topics = ["psy-science", "psy-ethics", "mth-sets", "py-functions", "no-longer-there"]
    with metrics.counting() as cost:
        found = subjects.of_topics(db, topics)
    assert cost.queries == 1
    assert found == {t: subjects.of_topic(db, t) for t in topics}
    assert set(found.values()) == {"psychology", "mathematics", "swe"}


# ---------------------------------------------------------------- curriculum


def test_the_curriculum_folder_is_software_engineering_and_the_others_ship_beside_it(db):
    by_subject = {t.id: t.subject_id for t in read_tracks(CURRICULUM)}
    assert {s for t, s in by_subject.items() if not t.startswith(("psy-", "mth-"))} == {subjects.SWE_ID}
    assert {s for t, s in by_subject.items() if t.startswith("mth-")} == {"mathematics"}
    assert {s for t, s in by_subject.items() if t.startswith("psy-")} == {"psychology"}
    assert {t.subject_id for t in db.scalars(select(Track))} == {subjects.SWE_ID, "psychology", "mathematics"}
    assert not any(t.startswith("psy-") for t in load_graph(db).shown().tracks)  # not studied: not shown
    row = db.get(Subject, subjects.SWE_ID)
    assert row.name == "Software engineering" and row.style == "hands-on" and row.builtin


def test_a_subject_folder_brings_its_tracks_with_theory_defaults(tmp_path):
    curriculum = tmp_path / "curriculum"
    (curriculum / "tracks").mkdir(parents=True)
    (curriculum / "tracks" / "01-a.yaml").write_text(
        yaml.safe_dump({"id": "a", "name": "A", "topics": [{"id": "a-one", "name": "One"}]})
    )
    write_subject(curriculum / "subjects" / "psych")

    tracks = {t.id: t for t in read_tracks(curriculum)}
    assert tracks["a"].subject_id == "swe" and tracks["psych-memory"].subject_id == "psych"
    encoding = tracks["psych-memory"].topics[0]
    assert encoding.language == "none"  # nothing to run in a theory subject
    assert encoding.levels["3"] == "Apply: use Depth of processing to explain a new, concrete case or everyday situation."
    assert tracks["a"].topics[0].language is None
    assert [s.id for s in read_subjects(curriculum)] == ["psych", "swe"]  # by order, then id (both 0)


def test_a_hands_on_subject_keeps_its_topics_languages(tmp_path):
    curriculum = tmp_path / "curriculum"
    (curriculum / "tracks").mkdir(parents=True)
    (curriculum / "tracks" / "01-a.yaml").write_text(
        yaml.safe_dump({"id": "a", "name": "A", "topics": [{"id": "a-one", "name": "One"}]})
    )
    write_subject(curriculum / "subjects" / "chem", sid="chem", style="hands-on")
    chem = next(t for t in read_tracks(curriculum) if t.subject_id == "chem")
    assert chem.topics[0].language is None and chem.topics[0].levels["5"].startswith("Design:")


def test_a_subject_the_learner_added_is_synced_and_a_broken_one_left_out(db, caplog):
    write_subject(data_dir() / "subjects" / "psych")
    broken = data_dir() / "subjects" / "broken"
    write_subject(
        broken,
        sid="broken",
        tracks={"id": "b", "name": "B", "topics": [{"id": "b-one", "name": "One", "prereqs": ["no-such-topic"]}]},
    )
    tracks = read_tracks(CURRICULUM, additions=data_dir() / "added-topics.yaml")
    assert "psych-memory" in {t.id for t in tracks} and "b" not in {t.id for t in tracks}
    assert "subject broken left out" in caplog.text

    sync_to_db(db, tracks)
    row = db.get(Subject, "psych")
    assert row.style == "theory" and not row.builtin and row.data["name"] == "Psychology"
    assert db.get(Track, "psych-memory").subject_id == "psych"


def test_a_new_ready_made_subject_never_pushes_out_one_the_learner_made(db):
    """An app update can bring a subject the learner had already drafted: theirs, with their progress, stays."""
    tracks = {"id": "mine", "name": "Mine", "topics": [{"id": "mine-one", "name": "Mathematical induction"}]}
    write_subject(data_dir() / "subjects" / "sums", sid="sums", tracks=tracks)  # a topic of the same name
    by_id = {t.id: t for t in read_tracks(CURRICULUM, additions=data_dir() / "added-topics.yaml")}
    assert "mine" in by_id
    names = {t.id: t.name for tr in by_id.values() for t in tr.topics}
    assert names["mine-one"] == "Mathematical induction"
    assert names["mth-induction"] == "Mathematical induction (Mathematics)"

    write_subject(data_dir() / "subjects" / "mathematics", sid="mathematics")  # the same subject
    by_id = {t.id: t for t in read_tracks(CURRICULUM, additions=data_dir() / "added-topics.yaml")}
    assert "mathematics-memory" in by_id and "mth-proof" not in by_id
    assert not by_id["mathematics-memory"].subject.builtin
    assert subjects.find("mathematics").data["style"] == "theory"


def test_subject_files_are_checked(tmp_path):
    with pytest.raises(subjects.SubjectError, match="style"):
        subjects.parse_subject({"id": "x", "name": "X", "style": "lecture"})
    with pytest.raises(subjects.SubjectError, match="unknown features"):
        subjects.parse_subject({"id": "x", "name": "X", "features": ["teleport"]})
    with pytest.raises(subjects.SubjectError, match="five lines"):
        subjects.parse_subject({"id": "x", "name": "X", "ladder": ["only one"]})
    with pytest.raises(subjects.SubjectError, match="missing 'name'"):
        subjects.parse_subject({"id": "x"})
    root = tmp_path / "c"
    root.mkdir()
    (root / "subject.yaml").write_text(yaml.safe_dump({"id": "not-swe", "name": "Other"}))
    with pytest.raises(subjects.SubjectError, match="must have id 'swe'"):
        subjects.read_subject(root, root=True)


def test_the_phone_rebuilds_a_learner_subject_from_the_database(db):
    write_subject(data_dir() / "subjects" / "psych")
    sync_to_db(db, read_tracks(CURRICULUM, additions=data_dir() / "added-topics.yaml"))
    db.commit()
    for f in (data_dir() / "subjects" / "psych").rglob("*.yaml"):
        f.unlink()  # the phone has no learner files
    (data_dir() / "subjects" / "psych" / "tracks").rmdir()
    (data_dir() / "subjects" / "psych").rmdir()
    assert subjects.find("psych", db).field == "psychology"


# ---------------------------------------------------------------- what you're studying


def test_only_subjects_you_are_studying_reach_sessions(db):
    write_subject(data_dir() / "subjects" / "psych")
    sync_to_db(db, read_tracks(CURRICULUM, additions=data_dir() / "added-topics.yaml"))
    graph = load_graph(db)
    assert not graph.active("psych-encoding") and graph.active("py-functions")
    assert "psych-memory" in graph.idle and "psych-memory" not in graph.shelved

    set_setting(db, "active_subjects", ["psych"])
    graph = load_graph(db)
    assert graph.active("psych-encoding") and not graph.active("py-functions")


def test_without_software_engineering_there_are_no_coding_or_build_steps(db):
    from swe_tutor.engine import session as sess

    set_setting(db, "active_subjects", ["psych"])
    graph = load_graph(db)
    assert sess.coding_block(db, graph) == []
    assert sess.build_step(db, graph) is None
    assert sess.leetcode_step(db, graph, ["py-functions"]) is None


@pytest.fixture
def client(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    monkeypatch.setenv("TUTOR_FRONTEND_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("TUTOR_VAULT_SYNC_ON_START", "false")
    monkeypatch.setenv("TUTOR_BACKGROUND_WORKERS", "false")
    get_settings.cache_clear()
    from swe_tutor.api.app import create_app

    with TestClient(create_app()) as c:
        yield c
    get_settings.cache_clear()


def test_settings_check_the_subjects_you_study(client):
    assert client.get("/api/settings").json()["settings"]["active_subjects"] == ["swe"]
    assert client.put("/api/settings", json={"settings": {"active_subjects": []}}).status_code >= 400
    assert client.put("/api/settings", json={"settings": {"active_subjects": ["astrology"]}}).status_code >= 400
    assert client.put("/api/settings", json={"settings": {"active_subjects": ["swe"]}}).status_code == 200


def test_a_subject_given_more_of_your_time_comes_first_on_the_frontier(db):
    from swe_tutor.engine.frontier import compute_frontier

    set_setting(db, "active_subjects", ["swe", "psychology"])
    first = compute_frontier(load_graph(db), {})[0].topic_id
    mostly = "swe" if first.startswith("psy-") else "psychology"
    set_setting(db, "subject_weights", {mostly: 2.0, ("psychology" if mostly == "swe" else "swe"): 0.5})
    first = compute_frontier(load_graph(db), {})[0].topic_id
    assert first.startswith("psy-") == (mostly == "psychology")


def test_pages_hear_which_features_and_starts_your_subjects_have(client):
    assert client.get("/api/status").json()["features"] == sorted(subjects.FEATURES)
    listed = {s["id"]: s for s in client.get("/api/subjects").json()["subjects"]}
    assert [t["id"] for t in listed["psychology"]["starts"]] == ["psy-methods", "psy-learning", "psy-social"]
    assert listed["psychology"]["features"] == [] and listed["swe"]["accent"] == "orange"
    assert listed["mathematics"]["accent"] == "magenta"  # its own, so it takes no colour from the others
    assert listed["psychology"]["accent"] == "violet" and not listed["psychology"]["onboarded"]
    assert client.put("/api/settings", json={"settings": {"active_subjects": ["psychology"]}}).status_code == 200
    assert client.get("/api/status").json()["features"] == []  # no interviews, codebases, ... without swe
    assert client.put("/api/settings", json={"settings": {"subject_weights": {"psychology": 2.0}}}).status_code == 200
    assert client.put("/api/settings", json={"settings": {"subject_weights": {"psychology": 7}}}).status_code >= 400
    graph = client.get("/api/graph").json()
    assert {t["subject_id"] for t in graph["tracks"]} == {"psychology"}


def test_the_phone_can_see_and_switch_subjects_but_not_draft_one():
    from swe_tutor.capabilities import cloud_allows

    assert cloud_allows("GET", "/api/subjects") and cloud_allows("PUT", "/api/subjects/psychology")
    for method, path in [("POST", "/api/subjects/drafts"), ("GET", "/api/subjects/estimate"),
                         ("GET", "/api/subjects/drafts/astronomy"), ("PATCH", "/api/subjects/drafts/astronomy"),
                         ("POST", "/api/subjects/drafts/astronomy/add")]:
        assert not cloud_allows(method, path), (method, path)
