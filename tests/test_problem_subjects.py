"""Problems subjects (maths, physics): worked problems and proofs, never code. Their question kinds,
what their writers are told, and how their notation reaches the page."""

import pytest
import yaml
from sqlalchemy import select

from swe_tutor.config import PROJECT_ROOT, get_settings
from swe_tutor.curriculum import subjects
from swe_tutor.curriculum.check import check_subject
from swe_tutor.curriculum.loader import read_tracks, sync_to_db
from swe_tutor.db.models import Item
from swe_tutor.db.settings_store import set_setting
from swe_tutor.engine import mastery
from swe_tutor.engine.graph import load_graph
from swe_tutor.llm import generate, prompts

CURRICULUM = PROJECT_ROOT / "curriculum"
CODE = {"code", "predict_output", "parsons", "modify", "fix", "shell", "sql", "debug", "review_diff", "design", "delegate"}


@pytest.fixture
def physics(db):
    """A learner's own problems subject: one track that calculates, one that proves."""
    folder = get_settings().data_dir / "subjects" / "physics"
    (folder / "tracks").mkdir(parents=True)
    (folder / "subject.yaml").write_text(yaml.safe_dump({"id": "physics", "name": "Physics", "style": "problems"}))
    for n, (tid, practice) in enumerate((("ph-motion", "numbers"), ("ph-theory", "proofs")), 1):
        track = {"id": tid, "name": tid, "practice": practice, "topics": [{"id": f"{tid}-one", "name": f"{tid} one"}]}
        (folder / "tracks" / f"{n:02d}.yaml").write_text(yaml.safe_dump(track))
    sync_to_db(db, read_tracks(CURRICULUM, additions=get_settings().data_dir / "added-topics.yaml"))
    set_setting(db, "active_subjects", ["physics"])
    db.commit()
    return folder


@pytest.mark.parametrize("track", ["ph-motion", "ph-theory"])
def test_questions_are_problems_and_arguments_never_code(physics, track):
    for level in range(1, 6):
        kinds = generate.kinds_for(track, level)
        assert not CODE & set(kinds), level
        assert set(kinds) & mastery.PRODUCED_KINDS, level  # every level can be shown by producing an answer
        assert level < 3 or set(kinds) & mastery.APPLIED_KINDS, level
    assert generate.kinds_for(track, 4)[0] == "critique" and generate.kinds_for(track, 5)[0] == "argue"
    assert "short" not in generate.kinds_for(track, 2, diagnostic=True)


def test_calculating_and_proving_tracks_ask_differently(physics):
    assert generate.kinds_for("ph-motion", 3)[0] == "numeric"
    assert generate.kinds_for("ph-theory", 3)[0] == "scenario"


def test_the_levels_and_prompts_are_worded_for_problems(physics, db):
    topic = load_graph(db).topics["ph-motion-one"]
    assert topic.levels["3"].startswith("Apply: solve a problem") and topic.levels["5"].startswith("Prove:")
    assert topic.language == "none"
    writer = prompts.with_learner(prompts.ITEM_WRITER, "", subjects.find("physics"))
    assert "L5 Prove - build a full, rigorous argument." in writer
    assert "comparing methods" in writer and "scale/failure" not in writer


def test_writers_are_told_what_can_be_checked(physics, db):
    graph = load_graph(db)
    asked = generate.item_request(db, graph, {}, "ph-motion-one", 3, generate.kinds_for("ph-motion", 3), 3)
    assert "There is no code" in asked and "Never ask for a set" in asked and "- critique:" not in asked
    assert "one\n  real error" in generate.item_request(db, graph, {}, "ph-theory-one", 4, ["critique"], 2)
    assert "This is a theory subject" not in asked
    lesson = generate.lesson_request(db, graph, {}, "ph-theory-one", 2)
    assert "Motivate a definition before stating it" in lesson
    assert "There is no code" not in generate.lesson_request(db, graph, {}, "py-functions", 2)


def test_maths_goes_by_the_track_not_its_name(physics, db):
    assert all(subjects.is_maths(t) for t in ("maths", "ph-motion", "ph-theory"))
    assert not any(subjects.is_maths(t) for t in ("python", "psy-statistics"))
    # On the phone: shallow levels, multiple choice, and only questions written for it.
    assert generate.phone_eligible("ph-motion", 2) and not generate.phone_eligible("ph-motion", 3)
    assert set(generate.phone_kinds("ph-theory", 2)) <= {"mcq", "two_tier"}
    item = Item(topic_id="ph-motion-one", level=1, kind="mcq", prompt="Which?", data={"choices": ["a", "b"]})
    assert not generate.phone_fit(item, "ph-motion")
    assert db.scalars(select(Item)).all() == []


def test_explaining_is_to_anyone_and_a_hands_on_subject_isnt_code(physics, db):
    from swe_tutor.engine.session import explain_prompt

    set_setting(db, "active_subjects", ["physics", "swe"])
    graph = load_graph(db)
    assert "engineer" not in explain_prompt(graph, "ph-motion-one", 4)
    assert "to a junior engineer" in explain_prompt(graph, "py-functions", 4)
    pottery = subjects.parse_subject({"id": "pottery", "name": "Pottery", "style": "hands-on"})
    assert "code" not in " ".join([*pottery.ladder, *pottery.levels.values()])


def test_a_tracks_practice_is_checked(physics):
    path = physics / "tracks" / "01.yaml"
    path.write_text(path.read_text().replace("numbers", "sums"))
    assert any("practice must be one of" in p for p in check_subject(physics, CURRICULUM, get_settings().data_dir))


def test_a_topics_note_leaves_out_wording_that_says_nothing_of_it(physics, db):
    from swe_tutor.vault.notes import _level_text

    set_setting(db, "active_subjects", ["physics", "swe"])
    graph = load_graph(db)
    assert _level_text(graph.topics["ph-motion-one"], 5) == "" and _level_text(graph.topics["py-functions"], 5) == ""
