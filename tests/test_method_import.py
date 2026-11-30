"""The interview ladder's content (curriculum/interview/, engine/method_import.py): lessons and
practice questions written ahead, imported with no model calls."""

import shutil

import pytest
from sqlalchemy import select

from swe_tutor.config import PROJECT_ROOT
from swe_tutor.db.models import Item, JobApplication, Lesson
from swe_tutor.engine import guides, interview, method_import
from swe_tutor.llm import generate

SHIPPED = PROJECT_ROOT / "curriculum" / "interview"


@pytest.fixture
def no_model(monkeypatch):
    from swe_tutor.llm.client import llm

    def refuse(*a, **kw):
        raise AssertionError("the import must make no model calls")

    monkeypatch.setattr(llm, "structured", refuse)


def test_the_shipped_content_imports_cleanly_once(db, graph, no_model):
    report = method_import.import_method(db, graph, SHIPPED)
    assert report.errors == [] and report.warnings == []
    technique = [t for t in graph.topics if t.startswith("iv-")]
    assert report.lessons_added == len(technique)  # a lesson for every technique topic
    assert all(generate.cached_lesson(db, t, interview.LESSON_LEVEL) for t in technique)
    practice = interview.practice_app(db)
    items = db.scalars(select(Item).where(Item.application_id == practice.id)).all()
    assert len(items) == report.questions_added >= 60
    meta = [i.data["interview"] for i in items]
    for section in range(5):  # every section of the first rung has questions to start from
        assert sum(m.get("section") == section and not m.get("set") for m in meta) >= 4
    assert {m["round"] for m in meta} == {"design", "coding", "knowledge"}
    # The only knowledge questions are key-term checks (engine/key_terms.py), asked before design units.
    assert all(m.get("term") for m in meta if m["round"] == "knowledge")
    assert {i.difficulty for i in items if i.data["interview"]["round"] == "coding"} >= {1, 2}

    again = method_import.import_method(db, graph, SHIPPED)
    assert (again.lessons_added, again.questions_added, again.lessons_unchanged) == (0, 0, len(technique))
    assert guides.problems() == []


def test_the_practice_entry_is_never_listed_or_drilled(db, graph):
    from fastapi import HTTPException

    from swe_tutor.api.interviews import _app, list_applications

    app = method_import.practice_app(db)
    assert app.status == interview.BUILTIN and app.reviewed_at is None
    assert app not in interview.active(db)
    assert list_applications(db)["applications"] == []
    with pytest.raises(HTTPException):
        _app(db, app.id)
    with pytest.raises(ValueError):
        interview.start_drill(db, app)
    assert method_import.practice_app(db).id == app.id  # made once


def test_a_changed_lesson_replaces_the_old_one_and_its_checks(db, graph, tmp_path):
    folder = tmp_path / "interview"
    (folder / "lessons").mkdir(parents=True)
    path = folder / "lessons" / "requirements.yaml"
    shutil.copy(SHIPPED / "lessons" / "design-1-requirements.yaml", path)
    method_import.import_method(db, graph, folder)
    old = generate.cached_lesson(db, "iv-design-requirements", 2)
    old_checks = [i for p in old.content["parts"] for i in p["item_ids"]]
    assert old_checks and old.content["title"] == "Scoping a design question"

    path.write_text(path.read_text().replace("title: Scoping a design question", "title: Scoping the question"))
    report = method_import.import_method(db, graph, folder)
    assert report.lessons_added == 1
    new = generate.cached_lesson(db, "iv-design-requirements", 2)
    assert new.id != old.id and new.content["title"] == "Scoping the question"
    assert all(db.get(Item, i).retired for i in old_checks)
    assert not any(db.get(Item, i).retired for p in new.content["parts"] for i in p["item_ids"])
    assert len(db.scalars(select(Lesson).where(Lesson.topic_id == "iv-design-requirements")).all()) == 2


def test_what_fails_its_checks_is_reported_not_imported(db, graph, tmp_path):
    folder = tmp_path / "interview"
    (folder / "practice").mkdir(parents=True)
    (folder / "practice" / "bad.yaml").write_text("""
questions:
  - import_key: bad-section
    round: coding
    topic_id: dsa-arrays-hashing
    kind: code
    prompt: x
    interview: {section: 1}
  - import_key: bad-code
    round: coding
    topic_id: dsa-arrays-hashing
    kind: code
    prompt: Return one.
    reference_answer: "def one():\\n    return 2\\n"
    tests: "from solution import *\\ndef test_one():\\n    assert one() == 1\\n"
  - import_key: half-set
    round: design
    set: half
    stage: 0
    topic_id: ds-design-process
    kind: short
    prompt: Requirements?
    interview: {points: [{point: Lists them, dimension: requirements, tier: 1}]}
""")
    report = method_import.import_method(db, graph, folder)
    wheres = " ".join(str(e) for e in report.errors)
    assert "bad-section" in wheres and "bad-code" in wheres and "set half" in wheres
    assert report.questions_added == 1  # only the half set's one stage got in (and is reported)


def test_the_check_command_touches_nothing(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv("TUTOR_DATA_DIR", str(tmp_path / "data"))
    folder = tmp_path / "interview"
    (folder / "lessons").mkdir(parents=True)
    shutil.copy(SHIPPED / "lessons" / "design-2-estimates.yaml", folder / "lessons")
    assert method_import.main(["--check", str(folder)]) == 0
    assert "1 lessons" in capsys.readouterr().out
    assert not list((tmp_path / "data").glob("*.db"))  # an in-memory database only


def test_a_curriculum_without_the_technique_track_imports_nothing(db, graph, monkeypatch):
    monkeypatch.delitem(graph.topics, "iv-design-requirements")
    report = method_import.import_method(db, graph, SHIPPED)
    assert (report.lessons_added, report.questions_added) == (0, 0)
    assert db.scalars(select(JobApplication)).first() is None


def test_every_code_block_in_the_shipped_lessons_is_explained(db, graph, no_model):
    from swe_tutor.llm import code_notes

    method_import.import_method(db, graph, SHIPPED)
    lessons = db.scalars(select(Lesson).where(Lesson.topic_id.like("iv-%"))).all()
    assert lessons
    assert [lesson.topic_id for lesson in lessons if code_notes.lesson_unexplained(lesson.content)] == []
