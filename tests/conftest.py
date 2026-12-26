import itertools
from collections.abc import Iterator

import pytest
from sqlalchemy.orm import Session

from swe_tutor.config import PROJECT_ROOT
from swe_tutor.curriculum.loader import load_curriculum
from swe_tutor.db.base import init_engine, session_scope
from swe_tutor.engine.graph import Graph, load_graph


@pytest.fixture(autouse=True)
def offline(request, monkeypatch, tmp_path):
    """Every test except `-m live` ones runs with Claude switched off, even if .env has a key, and
    never on your data: not the shared database, the data folder or the vault (and its git
    history) that .env may point at."""
    from swe_tutor.config import get_settings
    from swe_tutor.engine.prepare import preparer
    from swe_tutor.llm.client import _call_subject, llm

    monkeypatch.setenv("TUTOR_DATABASE_URL", "")
    monkeypatch.setenv("TUTOR_MODE", "local")
    monkeypatch.setenv("TUTOR_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("TUTOR_VAULT_DIR", str(tmp_path / "SWE Brain"))
    monkeypatch.setenv("TUTOR_VAULT_GIT_DIR", str(tmp_path / "data" / "vault.git"))
    # Starting the app writes a new vault in a thread, which would outlive its test and use the next one's database.
    monkeypatch.setenv("TUTOR_VAULT_SYNC_ON_START", "false")
    from swe_tutor import config

    monkeypatch.setattr(config, "ENV_FILE", tmp_path / ".env")  # a pasted test key never reaches your .env
    from swe_tutor.db.settings_store import DEFAULTS

    # Software engineering is on in tests; a new install has nothing on (tests/test_fresh_install.py).
    monkeypatch.setitem(DEFAULTS, "active_subjects", ["swe"])
    from swe_tutor.engine import frontier, switch_on

    monkeypatch.setattr(frontier, "BEGINNER_TOPICS", 0)  # nobody's a beginner (tests/test_beginners.py turns it on)
    monkeypatch.setattr(switch_on, "WRITE_NOTES", False)  # a thread that could outlive its test
    if request.node.get_closest_marker("live") is None:
        monkeypatch.setenv("ANTHROPIC_API_KEY", "")
        from swe_tutor.llm import generate

        monkeypatch.setattr(generate, "CHECK_KEYS", False)  # test questions have no real answers to check
        from swe_tutor.llm import open_book, quality

        monkeypatch.setattr(quality, "CHECK", False)  # nor written questions to judge
        monkeypatch.setattr(open_book, "JUDGE", False)  # nor anything to judge open-book
    from swe_tutor import desktop
    from swe_tutor.engine import jobs

    monkeypatch.setattr(jobs, "RUN_IN_THREAD", False)  # a long job is finished when its request is
    monkeypatch.setattr(desktop, "OBSIDIAN_CONFIG", tmp_path / "obsidian.json")  # not this computer's Obsidian
    get_settings.cache_clear()
    llm.reset()
    _call_subject.set(None)  # not the subject of the last test's call
    preparer.reset()
    from swe_tutor.vault import notes

    notes._summaries_written.clear()  # each test's answers rewrite Mistakes and the dashboard afresh
    yield
    from swe_tutor.db import private

    private.reset_stores()  # each test's private codebases live in its own data folder
    preparer.reset()  # queued jobs must never leak into another test's database
    from swe_tutor.engine import prepare

    prepare._code_notes_gave_up.clear()  # lesson ids repeat from one test's database to the next
    get_settings.cache_clear()
    llm.reset()


@pytest.fixture
def db() -> Iterator[Session]:
    """A fresh in-memory database with the real curriculum loaded."""
    init_engine(":memory:")
    with session_scope() as session:
        load_curriculum(session, PROJECT_ROOT / "curriculum")
        yield session


@pytest.fixture
def graph(db: Session) -> Graph:
    return load_graph(db)


@pytest.fixture
def no_concepts(monkeypatch):
    """For questions that name no key concept and apply nothing: levels don't ask for either here
    (tests/test_gates.py has those rules on). A right practice answer is still needed."""
    from swe_tutor.engine import gates, mastery

    monkeypatch.setattr(gates, "concepts", lambda _topic, _level: ())
    monkeypatch.setattr(mastery, "APPLIED_FROM", mastery.MAX_LEVEL + 1)


@pytest.fixture
def no_gates(monkeypatch):
    """Right answers alone learn a level: for replays of records from before gates (engine/gates.py)."""
    from swe_tutor.engine import gates, mastery

    monkeypatch.setattr(gates, "gate", lambda *_a: mastery.NO_GATE)


@pytest.fixture
def fake_llm(monkeypatch, tmp_path, no_concepts):
    """Items are MCQs whose correct answer is choice 0; lessons and explanation grades are canned.

    Returns a list recording each Claude call: ("items", topic_id, level, n) or ("lesson",).
    """
    from swe_tutor.db.models import Item
    from swe_tutor.engine import session as sess
    from swe_tutor.llm import generate
    from swe_tutor.llm.schemas import (
        GeneratedItem,
        GradeResult,
        ItemBatch,
        LessonContent,
        LessonPart,
        NoteCheck,
        WorkedExample,
    )

    calls = []
    written = itertools.count()
    # Its questions are all multiple choice, which never counts as an answer you produce: with the
    # rule on, no level could be learned here. The rule has its own tests (test_produced_mastery.py).
    monkeypatch.setattr(generate, "written_kinds", lambda *_a, **_kw: [])

    def fake_generate(db, graph, edges, topic_id, level, kinds, n=3, purpose="generate_items", **_kw):
        calls.append(("items", topic_id, level, n))
        rows = []
        for i in range(n):
            # Each question its own situation, as the writer is asked to (near copies count as seen).
            k = next(written)
            situation = " ".join(f"case{k}{part}" for part in "abcd")
            row = Item(
                topic_id=topic_id,
                level=level,
                kind="mcq",
                prompt=f"Q{i} about {topic_id} L{level}: {situation}",
                data={
                    "choices": ["right", "wrong"],
                    "answer_index": 0,
                    "explanation": "because",
                    "reference_answer": "right",
                },
                model="fake",
            )
            db.add(row)
            rows.append(row)
        db.flush()
        return rows

    def fake_structured(purpose, system, prompt, output, **kw):
        if output is LessonContent:
            calls.append(("lesson",))
            # One part and no check questions, so a lesson is one step (tests of parts set their own).
            return LessonContent(
                title="t",
                hook="h",
                parts=[
                    LessonPart(
                        skill="s",
                        explanation_md="e",
                        worked_example=WorkedExample(problem="p", steps=[], final_answer="a"),
                        questions=[],
                    )
                ],
                key_takeaways=[],
                common_mistakes=[],
            )
        if output is NoteCheck:
            calls.append(("note_check",))
            wrong = "WRONG" in prompt
            return NoteCheck(ok=not wrong, comment="`>` replaces the file; `>>` appends." if wrong else "")
        if output is ItemBatch:  # e.g. a re-test of a missed question
            calls.append(("retest",))
            k = next(written)
            return ItemBatch(
                items=[
                    GeneratedItem(
                        kind="mcq",
                        difficulty=2,
                        prompt=f"Retest {k}: case{k}x case{k}y case{k}z",
                        answer_index=0,
                        choices=[f"right {k}", f"wrong {k}a", f"wrong {k}b", f"wrong {k}c"],
                        expected_output="",
                        parsons_lines=[],
                        starter_code="",
                        tests="",
                        reference_answer="",
                        rubric=[],
                        explanation="e",
                        concepts=[],
                    )
                ]
            )
        return GradeResult(score=0.9, verdict="correct", feedback="good", rubric_hits=[], missing=[], misconceptions=[])

    def fake_resource_items(db, graph, resource, n=4):
        rows = [
            Item(
                topic_id=resource.topic_id,
                level=1,
                kind="mcq",
                prompt=f"About {resource.title} {i}",
                model="fake",
                resource_id=resource.id,
                data={"choices": ["right", "wrong"], "answer_index": 0, "explanation": "e", "reference_answer": "a"},
            )
            for i in range(n)
        ]
        db.add_all(rows)
        db.flush()
        return rows

    monkeypatch.setattr(generate, "generate_items", fake_generate)
    monkeypatch.setattr(generate.llm, "structured", fake_structured)
    monkeypatch.setattr(sess.llm, "structured", fake_structured)
    monkeypatch.setattr(generate, "resource_items", fake_resource_items)
    # Keep vault writes out of the real vault.
    from swe_tutor.vault import notes
    from swe_tutor.vault.writer import Vault

    monkeypatch.setattr(notes, "get_vault", lambda: Vault(tmp_path / "vault"))
    return calls
