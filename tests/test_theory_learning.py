"""Theory subjects (psychology first): their question kinds, the rules their writers get, and the
psychology pack that ships in curriculum/subjects/psychology/."""

from swe_tutor.config import PROJECT_ROOT
from swe_tutor.curriculum import contrasts, misbeliefs
from swe_tutor.curriculum.concepts import read_concepts
from swe_tutor.curriculum.loader import read_tracks
from swe_tutor.engine.graph import load_graph
from swe_tutor.llm import generate
from swe_tutor.llm.schemas import LessonContent

CURRICULUM = PROJECT_ROOT / "curriculum"


def psychology_topics() -> set[str]:
    return {t.id for tr in read_tracks(CURRICULUM) if tr.subject_id == "psychology" for t in tr.topics}


# ---------------------------------------------------------------- the psychology pack


def test_the_psychology_pack_is_complete_and_valid():
    topics = psychology_topics()
    assert len(topics) >= 60
    covered = {t for c in read_concepts(CURRICULUM) for t in c.topics}
    assert topics <= covered, "every topic needs a core concept"
    all_topics = {t.id for tr in read_tracks(CURRICULUM) for t in tr.topics}
    assert contrasts.problems(contrasts.read(CURRICULUM), all_topics) == []
    found = misbeliefs.read(CURRICULUM)
    assert misbeliefs.problems(found, all_topics) == []
    found = [m for m in found if m.id.startswith("psym-")]
    assert len(found) >= 30 and all(set(m.topics) <= topics for m in found)


def test_misconceptions_are_found_by_topic():
    beliefs = [m.belief for m in misbeliefs.for_topic("psy-operant", CURRICULUM)]
    assert any("punishment" in b for b in beliefs)
    assert misbeliefs.for_topic("py-functions", CURRICULUM) == []


def test_misconception_files_are_checked(tmp_path):
    bad = [misbeliefs.Misbelief("x", (), "b", "", ""), misbeliefs.Misbelief("x", ("nope",), "b", "w", "c")]
    out = misbeliefs.problems(bad, {"real"})
    assert "x: names no topic" in out and "x: needs belief, why and correct" in out
    assert "x: id used twice" in out and "x: unknown topic nope" in out


# ---------------------------------------------------------------- question kinds


def test_theory_tracks_get_case_and_evidence_kinds():
    assert generate.kinds_for("psy-social", 1)[0] == "mcq"
    assert generate.kinds_for("psy-social", 3)[0] == "scenario"
    assert generate.kinds_for("psy-social", 4)[0] == "critique"
    assert generate.kinds_for("psy-social", 5)[0] == "argue"
    assert not {"code", "predict_output", "shell"} & {k for lvl in range(1, 6) for k in generate.kinds_for("psy-social", lvl)}
    assert set(generate.kinds_for("psy-social", 1, diagnostic=True)) <= {"mcq", "two_tier", "short"}


def test_a_track_with_numbers_gets_numeric_questions():
    assert "numeric" in generate.kinds_for("psy-statistics", 2)
    assert "numeric" in generate.kinds_for("psy-statistics", 1, diagnostic=True)
    assert "numeric" not in generate.kinds_for("psy-social", 2)


def test_software_engineering_kinds_are_unchanged():
    assert "critique" not in {k for lvl in range(1, 6) for k in generate.kinds_for("python", lvl)}


# ---------------------------------------------------------------- what the writers are told


def test_theory_rules_and_misconceptions_reach_only_theory_requests(db):
    graph = load_graph(db)
    psych = generate.item_request(db, graph, {}, "psy-operant", 4, ["critique", "scenario"], 3)
    assert "This is a theory subject" in psych and "- critique:" in psych and "- argue:" not in psych
    assert "Misconceptions people hold" in psych and "punishment" in psych.lower()
    swe = generate.item_request(db, graph, {}, "py-functions", 2, ["short"], 3)
    assert "This is a theory subject" not in swe and "Misconceptions people hold" not in swe

    stats = generate.item_request(db, graph, {}, "psy-inference", 2, generate.kinds_for("psy-statistics", 2), 3)
    assert "This track has calculations" in stats and "This track has calculations" not in psych

    lesson = generate.lesson_request(db, graph, {}, "psy-operant", 2)
    assert "open the part they belong to by stating the most common one" in lesson
    assert "Common misconceptions about this topic" in lesson
    assert "This is a theory subject" not in generate.lesson_request(db, graph, {}, "py-functions", 2)


def test_lessons_may_carry_findings_with_how_well_they_hold_up():
    fields = LessonContent.model_fields
    assert "findings" in fields and not fields["findings"].is_required()
