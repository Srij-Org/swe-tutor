"""Codebases: more questions written in the app ("Write more", purpose codebase_topup). Claude
writes them; only those that pass the import's own checks against the code are kept, then
imported like the rest of the bank (llm/codebase_topup.py)."""

import pytest
import yaml
from sqlalchemy import select
from test_codebase_prep import client, code, covered_track, items, repo  # noqa: F401 (fixtures)

from swe_tutor.db.models import Item
from swe_tutor.engine import codebase, mastery
from swe_tutor.engine.graph import load_graph
from swe_tutor.llm import codebase_topup

WRITTEN = """questions:
  - kind: locate
    prompt: Which function builds an order before it's saved?
    answers: [app/orders.py:place_order]
    explanation: place_order builds the Order, then saves it.
    key_concept: place_order
  - kind: locate
    prompt: Where is a refund issued?
    answers: [app/orders.py:refund]
    explanation: There is no such function.
    key_concept: place_order
  - kind: planted_bug
    prompt: Not a kind written for mastery.
    key_concept: place_order
"""


@pytest.fixture
def writer(monkeypatch):
    from swe_tutor.llm.client import llm
    from swe_tutor.llm.schemas import TopupQuestions

    calls = []

    def fake(purpose, system, prompt, output, **_kw):
        calls.append((purpose, system, prompt))
        assert output is TopupQuestions
        return TopupQuestions(questions_yaml=WRITTEN)

    monkeypatch.setattr(llm, "structured", fake)
    return calls


def test_only_questions_that_pass_the_imports_checks_are_kept(db, repo, writer):  # noqa: F811
    before = {i.id for i in db.scalars(select(Item).where(Item.repo_id == repo.id))}
    result = codebase_topup.write(db, load_graph(db), repo, "rp-tinyshop-orders", 2)
    assert result.added == 1 and len(result.rejected) == 2
    assert any("refund" in r for r in result.rejected) and any("planted_bug" in r for r in result.rejected)
    new = [i for i in db.scalars(select(Item).where(Item.repo_id == repo.id)) if i.id not in before]
    assert len(new) == 1 and new[0].kind == "locate" and new[0].topic_id == "rp-tinyshop-orders" and new[0].level == 2
    assert new[0].data["import_key"].startswith("app-")
    # Kept in the repo's folder like the skill's files, so the next import keeps it.
    saved = yaml.safe_load((codebase.repo_dir(repo) / "bank" / codebase_topup.TOPUP_FILE).read_text())
    assert [q["kind"] for q in saved["questions"]] == ["locate"]
    purpose, system, prompt = writer[0]
    assert purpose == "codebase_topup" and "app/orders.py" in prompt and "   1  " in prompt  # numbered code
    assert "Questions it already has" in prompt and "What does place_order return?" in prompt


def test_a_task_type_with_no_questions_gets_its_own_topic_and_mode(db, repo, writer):  # noqa: F811
    for lvl in (1, 2):
        mastery.infer_known(db, "rp-tinyshop-architecture", lvl)
    found = codebase_topup.target(db, load_graph(db), repo, "authorship")
    assert found is not None and found[1] >= 2
    writer_prompt_task = codebase_topup.context(
        db, load_graph(db), repo, _files(repo), found[0], found[1], "authorship"
    )
    assert "mode: authorship" in writer_prompt_task and "Decisions" in writer_prompt_task


def test_change_tasks_and_history_without_a_history_are_left_to_claude_code(db, repo, writer):  # noqa: F811
    with pytest.raises(codebase_topup.TopupError, match="Claude Code"):
        codebase_topup.write(db, load_graph(db), repo, task="bugfix")
    with pytest.raises(codebase_topup.TopupError, match="no history"):
        codebase_topup.write(db, load_graph(db), repo, "rp-tinyshop-orders", 1, task="history")
    with pytest.raises(codebase_topup.TopupError, match="isn't one of"):
        codebase_topup.write(db, load_graph(db), repo, "be-api-design", 1)
    assert writer == []  # nothing asked of Claude


def test_codebase_topup_is_a_routed_purpose():
    from swe_tutor.db.settings_store import DEFAULTS
    from swe_tutor.llm.client import EFFORT, NON_ESSENTIAL

    assert "codebase_topup" in DEFAULTS["models"] and "codebase_topup" in EFFORT and "codebase_topup" in NON_ESSENTIAL


def test_the_topup_api(client, monkeypatch):  # noqa: F811
    from swe_tutor.llm.client import llm
    from swe_tutor.llm.schemas import TopupQuestions

    assert client.post("/api/codebases/tinyshop/topup", json={"task": "feature"}).status_code == 422
    monkeypatch.setattr(llm, "structured", lambda *a, **k: TopupQuestions(questions_yaml=WRITTEN))
    r = client.post("/api/codebases/tinyshop/topup", json={"topic_id": "rp-tinyshop-orders", "level": 2})
    assert r.status_code == 200 and r.json()["topup"]["added"] == 1 and r.json()["slug"] == "tinyshop"


def _files(r):
    from swe_tutor.engine.repo_import import ImportReport, read_files

    return read_files(codebase.repo_dir(r), ImportReport())
