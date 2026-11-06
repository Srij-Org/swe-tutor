"""The learner's description ("About you") is a setting, filled into every system prompt when it's
sent: nothing about one learner is written into the code."""

import pytest

from swe_tutor.db.settings_store import set_setting
from swe_tutor.llm import prompts
from swe_tutor.llm.client import LLM


def test_every_prompt_that_describes_the_learner_gets_their_own_words(db):
    systems = [v for k, v in vars(prompts).items() if k.isupper() and isinstance(v, str) and prompts.LEARNER_PROFILE in v]
    assert len(systems) > 10  # the writers, graders and tutor alike
    assert "mathematics" not in prompts.LEARNER  # no one learner's background in the code

    assert prompts.DEFAULT_PROFILE in LLM._system(prompts.LEARNER)  # nothing set: no background assumed
    set_setting(db, "learner_profile", "I studied physics and write some C.")
    db.commit()
    system = LLM._system(systems[0])
    assert "I studied physics and write some C." in system and prompts.LEARNER_PROFILE not in system
    assert LLM._system("A prompt without the learner in it.") == "A prompt without the learner in it."


@pytest.fixture
def client(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from swe_tutor.config import get_settings

    monkeypatch.setenv("TUTOR_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("TUTOR_VAULT_DIR", str(tmp_path / "SWE Brain"))
    monkeypatch.setenv("TUTOR_FRONTEND_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("TUTOR_VAULT_SYNC_ON_START", "false")
    monkeypatch.setenv("TUTOR_BACKGROUND_WORKERS", "false")
    get_settings.cache_clear()
    from swe_tutor.api.app import create_app

    with TestClient(create_app()) as c:
        yield c
    get_settings.cache_clear()


def test_settings_save_the_profile_and_strong_tracks_and_check_them(client):
    defaults = client.get("/api/settings").json()["settings"]
    assert defaults["learner_profile"] == "" and defaults["strong_tracks"] == []
    saved = client.put("/api/settings", json={"settings": {"learner_profile": "Strong maths.", "strong_tracks": ["maths"]}})
    assert saved.json()["settings"]["strong_tracks"] == ["maths"]
    assert client.put("/api/settings", json={"settings": {"strong_tracks": ["no-such-track"]}}).status_code >= 400
    assert client.put("/api/settings", json={"settings": {"learner_profile": "x" * 2001}}).status_code >= 400
