import pytest

from swe_tutor.config import PROJECT_ROOT
from swe_tutor.curriculum.loader import CurriculumError, parse_track, read_tracks, validate


def _track(topics):
    return parse_track({"id": "t", "name": "T", "topics": topics})


def test_real_curriculum_is_valid():
    tracks = read_tracks(PROJECT_ROOT / "curriculum")
    assert len(tracks) >= 16
    ids = [t.id for track in tracks for t in track.topics]
    assert len(ids) == len(set(ids))


def test_missing_levels_use_generic_ladder():
    track = _track([{"id": "a", "name": "Alpha", "levels": {4: "custom"}}])
    levels = track.topics[0].levels
    assert levels["4"] == "custom"
    assert "Alpha" in levels["1"] and set(levels) == {"1", "2", "3", "4", "5"}


def test_prereq_shorthand_parses_level():
    track = _track([{"id": "a", "name": "A"}, {"id": "b", "name": "B", "prereqs": ["a@4"]}])
    (p,) = track.topics[1].prereqs
    assert (p.prereq_id, p.required_level) == ("a", 4)


def test_rejects_unknown_prerequisite():
    with pytest.raises(CurriculumError, match="unknown prerequisite"):
        validate([_track([{"id": "a", "name": "A", "prereqs": ["nope"]}])])


def test_rejects_cycles():
    track = _track(
        [
            {"id": "a", "name": "A", "prereqs": ["c"]},
            {"id": "b", "name": "B", "prereqs": ["a"]},
            {"id": "c", "name": "C", "prereqs": ["b"]},
        ]
    )
    with pytest.raises(CurriculumError, match="cycle"):
        validate([track])


def test_rejects_duplicate_ids():
    with pytest.raises(CurriculumError, match="duplicate"):
        validate([_track([{"id": "a", "name": "A"}, {"id": "a", "name": "A2"}])])


def test_codebase_topics_reference_real_files():
    for track in read_tracks(PROJECT_ROOT / "curriculum"):
        for topic in track.topics:
            for rel in topic.files:
                assert (PROJECT_ROOT / rel).is_file(), f"{topic.id} references missing file {rel}"


def test_migrations_match_models(tmp_path):
    """Fails if models.py changed without a migration (`uv run alembic revision --autogenerate`)."""
    from alembic import command
    from alembic.config import Config

    from swe_tutor.db.migrate import migrate

    db = tmp_path / "t.db"
    migrate(db)
    cfg = Config(str(PROJECT_ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(PROJECT_ROOT / "migrations"))
    cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db}")
    cfg.attributes["configure_logger"] = False
    command.check(cfg)


def test_concepts_are_valid_and_cover_every_topic():
    from swe_tutor.curriculum.concepts import concepts_by_topic, read_concepts, validate_concepts

    tracks = read_tracks(PROJECT_ROOT / "curriculum")
    names = {t.id: t.name for track in tracks for t in track.topics}
    concepts = read_concepts(PROJECT_ROOT / "curriculum")
    validate_concepts(concepts, names)
    by_topic = concepts_by_topic(concepts)
    from swe_tutor.curriculum.loader import read_custom_topics

    added_later = {t["id"] for t in read_custom_topics(PROJECT_ROOT / "curriculum")}
    missing = [t for t in names if t not in by_topic and t not in added_later]
    assert not missing, f"topics without a core concept: {missing}"
    # The point of the layer is to connect topics: most concepts should span several tracks.
    track_of = {t.id: track.id for track in tracks for t in track.topics}
    cross_track = [c for c in concepts if len({track_of[t] for t in c.topics}) >= 2]
    assert len(cross_track) >= 0.6 * len(concepts)
