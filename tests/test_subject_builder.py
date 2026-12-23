"""Adding a subject: Claude drafts its map (llm/subject_builder.py), the app checks it
(curriculum/check.py), the learner trims it and adds it (api/subjects.py)."""

import pytest
import yaml

from swe_tutor.config import PROJECT_ROOT, get_settings
from swe_tutor.curriculum.check import check_subject
from swe_tutor.curriculum.loader import read_tracks
from swe_tutor.db.models import Subject, Track
from swe_tutor.db.settings_store import get_setting
from swe_tutor.engine import jobs
from swe_tutor.llm import subject_builder as builder
from swe_tutor.llm.client import LLMError, llm
from swe_tutor.llm.schemas import (
    DraftConcept,
    DraftMisconception,
    DraftPair,
    DraftPrereq,
    DraftTopic,
    DraftTrack,
    SubjectDraft,
)

CURRICULUM = PROJECT_ROOT / "curriculum"


def swe_topic_name() -> str:
    return next(t.name for tr in read_tracks(CURRICULUM) if tr.subject_id == "swe" for t in tr.topics)


def topic(tid: str, name: str, prereqs: tuple[str, ...] = ()) -> DraftTopic:
    return DraftTopic(
        id=tid,
        name=name,
        summary=f"{name}.",
        prereqs=[DraftPrereq(id=p, level=1) for p in prereqs],
        key_terms=["a term"],
        target_level=3,
    )


def draft(cycle: bool = False) -> SubjectDraft:
    """A small astronomy subject with the kinds of slip a writer makes: ids without the prefix, a
    topic named like a software-engineering one, a link to a topic that doesn't exist."""
    return SubjectDraft(
        name="Astronomy",
        description="The sky.",
        style="theory",
        field="astronomy",
        goal="I want to understand the sky.",
        prefix="ast",
        starts=["sky"],
        tracks=[
            DraftTrack(
                id="sky",
                name="The sky",
                description="What you see.",
                practice="",
                topics=[
                    topic("ast-stars", "Stars", ("ast-planets",) if cycle else ()),
                    topic("planets", swe_topic_name(), ("ast-stars", "ast-comets")),
                ],
            ),
            DraftTrack(
                id="ast-light",
                name="Light",
                description="How we know.",
                practice="numbers",
                topics=[
                    topic("ast-spectra", "Spectra", ("planets",)),
                ],
            ),
        ],
        concepts=[
            DraftConcept(
                id="gravity",
                name="Gravity",
                definition="It pulls.",
                topics=["ast-stars", "planets", "ast-spectra", "ast-nowhere"],
            )
        ],
        contrasts=[
            DraftPair(
                id="kinds",
                anchor="ast-stars",
                topics=["ast-stars", "planets"],
                labels=["Star", "Planet"],
                confused="Both shine.",
            )
        ],
        misconceptions=[
            DraftMisconception(
                id="seasons",
                topics=["planets"],
                belief="Summer is when Earth is closest.",
                why="The hemispheres have opposite seasons.",
                correct="Tilt causes seasons.",
            )
        ],
    )


def fake_claude(monkeypatch, *replies):
    """Claude returns these drafts in turn (an exception is raised instead); returns the calls."""
    calls = []

    def structured(purpose, system, prompt, output, **kw):
        calls.append(prompt)
        reply = replies[min(len(calls), len(replies)) - 1]
        if isinstance(reply, Exception):
            raise reply
        return reply.model_copy(deep=True)

    monkeypatch.setattr(llm, "structured", structured)
    return calls


def dirs():
    s = get_settings()
    return s.data_dir, s.curriculum_dir


# ---------------------------------------------------------------- the check


def test_the_psychology_pack_passes_the_check():
    assert check_subject(CURRICULUM / "subjects" / "psychology", CURRICULUM) == []


def test_the_check_lists_everything_wrong(tmp_path):
    folder = tmp_path / "astro"
    (folder / "tracks").mkdir(parents=True)
    (folder / "subject.yaml").write_text(yaml.safe_dump({"id": "astro", "name": "Astronomy", "starts": ["nope"]}))
    (folder / "tracks" / "01.yaml").write_text(
        yaml.safe_dump(
            {
                "id": "astro-sky",
                "name": "Sky",
                "topics": [
                    {"id": "astro-stars", "name": swe_topic_name()},
                    {"id": "astro-planets", "name": "Planets", "prereqs": ["astro-moons@1"]},
                ],
            }
        )
    )
    found = check_subject(folder, CURRICULUM)
    assert any("is used by another subject's topic" in p for p in found)
    assert any("unknown prerequisite astro-moons" in p for p in found)
    assert any("no core concept lists it" in p for p in found)
    assert "starts: nope isn't one of its tracks" in found


# ---------------------------------------------------------------- drafting


def test_a_draft_is_tidied_into_a_subject_that_fits(monkeypatch):
    calls = fake_claude(monkeypatch, draft())
    data_dir, curriculum_dir = dirs()
    slug = builder.start(data_dir, curriculum_dir, "Astronomy", why="Stargazing", depth="light")
    folder = builder.drafts_dir(data_dir) / slug
    shown = builder.preview(folder)
    assert shown["state"] == "ready", shown["problems"]
    assert len(calls) == 1 and "Stargazing" in calls[0] and "20-30 topics in all, no more" in calls[0]
    topics = {t["id"]: t for tr in shown["tracks"] for t in tr["topics"]}
    assert set(topics) == {"ast-stars", "ast-planets", "ast-spectra"}  # every id in the subject's namespace
    assert topics["ast-planets"]["name"] == f"{swe_topic_name()} (Astronomy)"  # no clash with software engineering
    track = yaml.safe_load((folder / "tracks" / "01-ast-sky.yaml").read_text())
    assert track["topics"][1]["prereqs"] == ["ast-stars@1"]  # the link to a missing topic dropped
    assert yaml.safe_load((folder / "tracks" / "02-ast-light.yaml").read_text())["practice"] == "numbers"
    assert check_subject(folder, curriculum_dir, data_dir) == []


def test_what_tidying_cant_fix_goes_back_to_claude_once(monkeypatch):
    calls = fake_claude(monkeypatch, draft(cycle=True), draft())
    data_dir, curriculum_dir = dirs()
    slug = builder.start(data_dir, curriculum_dir, "Astronomy")
    assert builder.preview(builder.drafts_dir(data_dir) / slug)["state"] == "ready"
    assert len(calls) == 2 and "cycle" in calls[1].lower()


def test_a_draft_claude_cant_fix_is_repaired_by_rule(monkeypatch):
    calls = fake_claude(monkeypatch, draft(cycle=True))
    data_dir, curriculum_dir = dirs()
    slug = builder.start(data_dir, curriculum_dir, "Astronomy")
    assert builder.preview(builder.drafts_dir(data_dir) / slug)["state"] == "ready"
    assert len(calls) == 2  # asked once to fix it, then prerequisites kept only on earlier topics


def test_a_failed_call_says_why(monkeypatch):
    fake_claude(monkeypatch, LLMError("Claude is busy. Try again."))
    data_dir, curriculum_dir = dirs()
    slug = builder.start(data_dir, curriculum_dir, "Astronomy")
    shown = builder.preview(builder.drafts_dir(data_dir) / slug)
    assert shown["state"] == "failed" and shown["error"] == "Claude is busy. Try again." and shown["subject"] is None
    [job] = jobs.listing()  # the header says so too, wherever you've gone
    assert (job["about"], job["title"], job["state"], job["error"]) == (slug, "Astronomy", "failed", shown["error"])


def test_the_cost_is_estimated_before_starting(db):
    light, deep = builder.estimate("light"), builder.estimate("deep")
    assert 0 < light["usd"] < deep["usd"] < 2 and not light["subscription"]
    with pytest.raises(builder.DraftError):
        builder.estimate("enormous")


# ---------------------------------------------------------------- the learner's changes, then adding it


def test_a_draft_is_trimmed_then_added_and_studied(db, monkeypatch):
    fake_claude(monkeypatch, draft())
    data_dir, curriculum_dir = dirs()
    folder = builder.drafts_dir(data_dir) / builder.start(data_dir, curriculum_dir, "Astronomy")

    builder.remove_topic(folder, "ast-stars", curriculum_dir, data_dir)
    shown = builder.preview(folder)
    assert shown["state"] == "ready", shown["problems"]
    assert "ast-stars" not in {t["id"] for tr in shown["tracks"] for t in tr["topics"]}
    assert shown["counts"]["contrasts"] == 0  # its pair went with it
    builder.change_depth(folder, "deeper", curriculum_dir, data_dir)
    assert {t["target_level"] for tr in builder.preview(folder)["tracks"] for t in tr["topics"]} == {4}
    builder.rename(folder, "Stars and planets", curriculum_dir, data_dir)

    out = builder.add(db, folder, curriculum_dir, data_dir)
    assert out["id"] == folder.name and not folder.exists()
    assert (data_dir / "subjects" / folder.name / "subject.yaml").exists()
    assert db.get(Subject, folder.name).name == "Stars and planets"
    assert db.get(Track, "ast-light").subject_id == folder.name
    assert get_setting(db, "active_subjects") == ["swe", folder.name]


def test_removing_the_last_topic_is_refused(monkeypatch):
    fake_claude(monkeypatch, draft())
    data_dir, curriculum_dir = dirs()
    folder = builder.drafts_dir(data_dir) / builder.start(data_dir, curriculum_dir, "Astronomy")
    for tid in ("ast-spectra", "ast-planets"):
        builder.remove_topic(folder, tid, curriculum_dir, data_dir)
    with pytest.raises(builder.DraftError, match="last topic"):
        builder.remove_topic(folder, "ast-stars", curriculum_dir, data_dir)


# ---------------------------------------------------------------- the API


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


def test_adding_a_subject_through_the_api(client, monkeypatch):
    fake_claude(monkeypatch, draft())
    assert client.get("/api/subjects/estimate", params={"depth": "light"}).json()["usd"] > 0
    started = client.post("/api/subjects/drafts", json={"what": "Astronomy", "depth": "light"}).json()
    slug = started["slug"]
    assert started["state"] == "ready" and started["subject"]["name"] == "Astronomy"
    assert client.get("/api/subjects").json()["drafts"] == [{"slug": slug, "state": "ready", "what": "Astronomy"}]

    changed = client.patch(f"/api/subjects/drafts/{slug}", json={"remove_topic": "ast-spectra", "depth": "lighter"})
    assert changed.status_code == 200 and changed.json()["counts"]["topics"] == 2
    assert client.patch(f"/api/subjects/drafts/{slug}", json={"remove_topic": "nope"}).status_code == 400

    assert client.post(f"/api/subjects/drafts/{slug}/add").status_code == 200
    listed = {s["id"]: s for s in client.get("/api/subjects").json()["subjects"]}
    assert listed[slug]["active"] and listed[slug]["topics"] == 2 and not listed[slug]["builtin"]
    assert not listed["psychology"]["active"] and listed["swe"]["active"]

    assert client.put(f"/api/subjects/{slug}", json={"active": False}).json()["active_subjects"] == ["swe"]
    client.put("/api/settings", json={"settings": {"onboarded": True}})
    assert client.put("/api/subjects/swe", json={"active": False}).status_code == 400  # set up: keep one
    assert client.put("/api/subjects/astrology", json={"active": True}).status_code == 400


def test_a_draft_can_be_thrown_away(client, monkeypatch):
    fake_claude(monkeypatch, draft())
    slug = client.post("/api/subjects/drafts", json={"what": "Astronomy"}).json()["slug"]
    assert client.delete(f"/api/subjects/drafts/{slug}").json() == {"ok": True}
    assert client.get(f"/api/subjects/drafts/{slug}").status_code == 400
    assert client.get("/api/subjects/drafts/..%2Fsubjects").status_code in (400, 404)
