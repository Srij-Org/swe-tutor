"""The optional in-app research (llm/interview_research.py): sources checked, fitted to the
curriculum, blocked over budget."""

from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from swe_tutor.config import get_settings
from swe_tutor.llm.client import CallResult, llm
from swe_tutor.llm.schemas import InterviewProfileDraft, ProfileFocus, ProfileReported, ProfileRound, TopicProposal


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("TUTOR_FRONTEND_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("TUTOR_VAULT_SYNC_ON_START", "false")
    monkeypatch.setenv("TUTOR_BACKGROUND_WORKERS", "false")
    get_settings.cache_clear()
    from swe_tutor.api.app import create_app

    with TestClient(create_app()) as c:
        yield c
    get_settings.cache_clear()


DRAFT = InterviewProfileDraft(
    summary="A screen, then two coding rounds.", level="graduate",
    rounds=[ProfileRound(type="coding", count=2, minutes=45, can_run_code=False, ai_allowed=True, editor="Google Doc",
                         ml=False, notes="Medium problems")],
    focus=[ProfileFocus(topic_id="dsa-graphs", round="coding", why="Graphs come up a lot"),
           ProfileFocus(topic_id="made-up-topic", round="coding", why="")],
    bar_coding="Optimal and tested", bar_design="", bar_knowledge="",
    reported=[ProfileReported(round="coding", title="Number of Islands", leetcode_slug="number-of-islands",
                              source_title="A write-up", source_url="https://example.test/seen", reported_on="2026-08"),
              ProfileReported(round="coding", title="Invented one", leetcode_slug="", source_title="?",
                              source_url="https://example.test/never-returned", reported_on="")],
    sources=["https://example.test/seen", "https://example.test/never-returned"],
    proposals=[TopicProposal(track_id="ai-eng", id="ai-structured-outputs", name="Structured outputs",
                             summary="JSON from models", prereq_ids=["ai-llm-apis"], rationale="Asked")],
)


def _fake(monkeypatch, asked: list):
    def text(purpose, system, messages, max_tokens=16000, tools=None):
        asked.append((purpose, tools))
        block = SimpleNamespace(type="web_search_tool_result",
                                model_dump=lambda: {"content": [{"url": "https://example.test/seen"}]})
        return CallResult(text="Research write-up", message=SimpleNamespace(content=[block]))

    def structured(purpose, system, prompt, output, **kw):
        asked.append((purpose, None))
        assert output is InterviewProfileDraft
        return DRAFT

    monkeypatch.setattr(llm, "text", text)
    monkeypatch.setattr(llm, "structured", structured)


def test_research_writes_a_profile_to_check(client, monkeypatch):
    asked: list = []
    _fake(monkeypatch, asked)
    app_id = client.post("/api/interviews", json={"company": "Beta", "role": "SWE", "job_description": "Graphs"}).json()["id"]
    r = client.post(f"/api/interviews/{app_id}/research")
    assert r.status_code == 200 and r.json()["state"] == "done", r.text
    assert (r.json()["about"], r.json()["title"]) == (str(app_id), "Beta")
    body = client.get(f"/api/interviews/{app_id}").json()
    assert [p for p, _ in asked] == ["interview_research", "interview_structure"]
    assert asked[0][1][0]["max_uses"] == 8  # with web search
    assert body["source"] == "researched" and not body["reviewed"] and body["edited_in_app"]
    assert [f["topic_id"] for f in body["profile"]["focus"]] == ["dsa-graphs"]
    rep = {q["title"]: q for q in body["profile"]["reported"]}
    assert rep["Number of Islands"]["source_url"] == "https://example.test/seen"
    assert rep["Number of Islands"]["url"] == "https://leetcode.com/problems/number-of-islands/"
    assert rep["Invented one"]["source_title"] == "unverified" and rep["Invented one"]["source_url"] == ""
    assert [s["url"] for s in body["profile"]["sources"]] == ["https://example.test/seen"]
    assert body["profile"]["proposals"][0]["status"] == "proposed"
    assert body["profile"]["rounds"][0]["format"] == {"can_run_code": False, "ai_allowed": True, "editor": "Google Doc"}
    warnings = r.json()["result"]["warnings"]
    assert any("unverified" in w for w in warnings) and any("made-up-topic" in w for w in warnings)


def test_research_stops_when_the_budget_is_spent(client, monkeypatch):
    from swe_tutor.llm import client as client_mod

    monkeypatch.setattr(client_mod, "budget_status", lambda *_a, **_k: {"spent": 101, "budget": 100, "warn": True, "exceeded": True})
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test")
    get_settings.cache_clear()
    app_id = client.post("/api/interviews", json={"company": "Beta", "role": "SWE"}).json()["id"]
    job = client.post(f"/api/interviews/{app_id}/research").json()
    assert job["state"] == "failed" and job["code"] == "budget"
    assert client.get(f"/api/interviews/{app_id}").json()["source"] == "manual"  # its profile is as it was


def test_research_is_non_essential():
    from swe_tutor.llm.client import NON_ESSENTIAL

    assert {"interview_research", "interview_structure"} <= NON_ESSENTIAL
    assert "grade_interview" not in NON_ESSENTIAL and "interview_followup" not in NON_ESSENTIAL
