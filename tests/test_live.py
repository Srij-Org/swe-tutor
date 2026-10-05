"""Real Claude calls (costs a few cents). Run with `make test-live` once your API key is set.

Everything runs against a temporary database; nothing touches your real data or vault.
"""

import pytest

from swe_tutor.config import get_settings

pytestmark = pytest.mark.live


@pytest.fixture(scope="session", autouse=True)
def preflight():
    """One tiny call first: if the key, credits or network are wrong, say so once and stop."""
    if not get_settings().anthropic_api_key:
        pytest.skip("ANTHROPIC_API_KEY not set")
    from swe_tutor.db.base import init_engine
    from swe_tutor.llm.client import LLMError, llm

    init_engine(":memory:")
    try:
        llm.text("tutor", "Reply with the single word OK.", [{"role": "user", "content": "ping"}], max_tokens=64)
    except LLMError as e:
        pytest.exit(f"Claude API check failed, so the live tests were not run:\n  {e}", returncode=1)


def test_generate_validated_items(db, graph):
    from swe_tutor.llm import generate

    items = generate.generate_items(db, graph, {}, "py-loops", 3, generate.kinds_for("python", 3), n=3)
    assert items, "no generated item survived validation"
    for it in items:
        assert it.kind in ("code", "parsons", "predict_output")


def test_grade_short_answer(db):
    from swe_tutor.db.models import Item
    from swe_tutor.llm.grade import grade

    item = Item(topic_id="db-indexes", level=2, kind="short", prompt="Why does an index speed up lookups?",
                data={"rubric": ["avoids scanning every row", "sorted structure such as a B-tree allows log-time search"],
                      "reference_answer": "It keeps keys sorted in a B-tree so lookups take O(log n) instead of a full scan.",
                      "explanation": ""})
    good = grade(item, {"text": "Instead of scanning every row, the B-tree keeps keys sorted so we find a row in about log n steps."})
    bad = grade(item, {"text": "Indexes compress the table so it is smaller."})
    assert good.score > bad.score
    assert good.score >= 0.7


def test_lesson(db, graph):
    from swe_tutor.llm.generate import get_lesson

    lesson = get_lesson(db, graph, {}, "py-functions", 1, "worked")
    assert lesson.content["worked_example"]["steps"]


def test_tutor_streams(db):
    from swe_tutor.llm.tutor import chat

    reply = "".join(chat("general", "In one sentence: what is a variable in Python?"))
    assert len(reply) > 10


def test_find_resources(db, graph):
    from swe_tutor.llm.resources import find_resources

    rows = find_resources(db, graph, "py-loops", 2)
    assert rows, "no resources found"
    assert all(r.url.startswith("http") for r in rows)


def test_preparing_a_focus_session_makes_every_step_ready(db, graph, tmp_path, monkeypatch):
    from swe_tutor.engine import prepare
    from swe_tutor.engine import session as sess
    from swe_tutor.vault import notes
    from swe_tutor.vault.writer import Vault

    monkeypatch.setattr(notes, "get_vault", lambda: Vault(tmp_path / "vault"))
    s = sess.start_focus(db, "py-running-code")
    db.commit()
    assert prepare.prepare_session(s.id) >= 2
    prepare.preparer.drain()
    status = prepare.status(s.id)
    assert status["last_error"] is None
    assert status["ready_steps"] == status["total_steps"], status


def test_stockup_request_format_works_on_the_messages_api(db, graph):
    """Batch requests use the plain Messages API params, so one live call checks their format."""
    from swe_tutor.llm import generate, prompts
    from swe_tutor.llm.client import llm, text_of
    from swe_tutor.llm.schemas import ItemBatch

    prompt = generate.item_request(db, graph, {}, "py-loops", 1, ["mcq"], 2)
    params = llm.batch_params("generate_items", prompts.ITEM_WRITER, prompt, ItemBatch)
    message = llm.client.messages.create(**params)
    assert message.stop_reason == "end_turn"
    assert ItemBatch.model_validate_json(text_of(message)).items


def test_questions_about_a_finished_resource(db, graph):
    from swe_tutor.db.models import Resource
    from swe_tutor.llm import generate

    r = Resource(topic_id="py-running-code", url="https://docs.python.org/3/tutorial/interpreter.html",
                 title="Using the Python Interpreter", kind="docs")
    db.add(r)
    db.flush()
    items = generate.resource_items(db, graph, r, n=3)
    assert items and all(i.resource_id == r.id and i.kind in ("mcq", "short") for i in items)


def test_new_to_me_breakdown_and_plan(db, graph):
    """A real question you couldn't start: its ideas, and how each would be taught."""
    from swe_tutor.db.models import Item
    from swe_tutor.engine import catchup
    from swe_tutor.llm import generate

    prompt = ("You fit a linear model by least squares, $\\hat{w} = \\arg\\min_w \\|Xw - y\\|^2$, where $X$ has an "
              "intercept column. After fitting, you compute the residual vector $r = y - X\\hat{w}$. Which statement "
              "about $r$ is always true?")
    item = Item(topic_id="math-linear-regression", level=2, kind="mcq", prompt=prompt, data={
        "choices": ["$r$ is orthogonal to every column of $X$", "Every entry of $r$ is zero", "$r$ is orthogonal to $y$"],
        "answer_index": 0})
    db.add(item)
    db.flush()
    concepts = generate.breakdown(db, graph, item)
    assert 2 <= len(concepts) <= 6 and all(c["name"] and c["what"] for c in concepts)
    assert any(c["phrase"] for c in concepts), "some ideas should be found in the question's own words"
    planned = catchup.plan(graph, item, concepts[:3])
    assert planned
    for p in planned:
        assert p.existing_topic_id in graph.topics or (p.new_name and p.new_track_id in graph.tracks), p
