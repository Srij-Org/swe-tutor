import pytest

from swe_tutor.config import PROJECT_ROOT
from swe_tutor.curriculum.loader import CurriculumError, language_gaps, parse_track, read_tracks, validate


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


def test_every_topic_in_a_language_builds_on_its_basics():
    tracks = read_tracks(PROJECT_ROOT / "curriculum")
    assert language_gaps(tracks) == []
    taught = {t.language for t in tracks if t.teaches_language}
    assert {"python", "javascript"} <= taught


def test_language_gaps_names_a_topic_that_skips_the_basics():
    basics = parse_track({"id": "go", "name": "Go", "language": "go", "teaches_language": True,
                          "topics": [{"id": "go-syntax", "name": "Go syntax"}]})
    web = parse_track({"id": "web", "name": "Web", "language": "go",
                       "topics": [{"id": "web-a", "name": "Handlers", "prereqs": ["go-syntax"]},
                                  {"id": "web-b", "name": "Routers", "prereqs": ["web-a"]},
                                  {"id": "web-c", "name": "Templates"}]})
    assert language_gaps([basics, web]) == ["web-c is in go but builds on nothing in 'go'"]
    assert language_gaps([web]) == ["track 'web' is in go, taught by 0 tracks (needs 1)"]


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


def test_streak_migration_backfills_from_past_answers(tmp_path):
    """Levels whose history shows three correct in a row (and a correct latest answer) become learned."""
    import sqlite3

    from alembic import command
    from alembic.config import Config

    db = tmp_path / "t.db"
    cfg = Config(str(PROJECT_ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(PROJECT_ROOT / "migrations"))
    cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db}")
    cfg.attributes["configure_logger"] = False
    command.upgrade(cfg, "c1564a936d9f")  # just before the streak column

    histories = {"t-learned": [0, 0, 0, 0, 1, 1, 1], "t-slipped": [1, 1, 1, 0], "t-recovered": [1, 1, 1, 0, 1]}
    con = sqlite3.connect(db)
    for topic, scores in histories.items():
        con.execute("INSERT INTO mastery (topic_id, level, alpha, beta, direct_attempts, inferred, updated_at) "
                    "VALUES (?, 2, 4.0, 9.0, ?, 0, '2026-10-01')", (topic, len(scores)))
        item = con.execute("INSERT INTO items (topic_id, level, kind, prompt, data, difficulty, model, times_used, "
                           "retired, created_at) VALUES (?, 2, 'short', 'q', '{}', 1, 'm', 0, 0, '2026-10-01')",
                           (topic,)).lastrowid
        for score in scores:
            con.execute("INSERT INTO attempts (item_id, context, response, dont_know, score, feedback, hints_used, "
                        "assisted, graded_by, disputed, created_at) VALUES (?, 'practice', '{}', 0, ?, '{}', 0, 0, "
                        "'auto', 0, '2026-10-01')", (item, float(score)))
    con.commit()
    con.close()

    command.upgrade(cfg, "head")
    con = sqlite3.connect(db)
    rows = {t: (a, b, s) for t, a, b, s in con.execute("SELECT topic_id, alpha, beta, streak FROM mastery")}
    con.close()
    assert rows["t-learned"] == (5.0, 1.0, 3)
    assert rows["t-slipped"] == (4.0, 9.0, 0)  # latest answer wrong: still practising
    assert rows["t-recovered"] == (5.0, 1.0, 1)


def test_stocked_multiple_choice_is_shuffled_unless_answered(tmp_path):
    import json
    import sqlite3

    from alembic import command
    from alembic.config import Config

    db = tmp_path / "t.db"
    cfg = Config(str(PROJECT_ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(PROJECT_ROOT / "migrations"))
    cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db}")
    cfg.attributes["configure_logger"] = False
    command.upgrade(cfg, "9997b3c35b52")

    con = sqlite3.connect(db)
    choices = ["right", "wrong one", "wrong two", "wrong three"]

    def add(explanation):
        data = {"choices": choices, "answer_index": 0, "explanation": explanation}
        return con.execute("INSERT INTO items (topic_id, level, kind, prompt, data, difficulty, model, times_used, "
                           "retired, created_at) VALUES ('t', 1, 'mcq', 'q', ?, 1, 'm', 0, 0, '2026-10-01')",
                           (json.dumps(data),)).lastrowid

    stocked = [add("fine") for _ in range(12)]
    answered, cued = add("fine"), add("Option B is the usual mix-up.")
    con.execute("INSERT INTO attempts (item_id, context, response, dont_know, score, feedback, hints_used, assisted, "
                "graded_by, disputed, created_at) VALUES (?, 'practice', '{\"choice\": 0}', 0, 1, '{}', 0, 0, 'auto', 0, "
                "'2026-10-01')", (answered,))
    con.commit()
    con.close()

    command.upgrade(cfg, "head")
    con = sqlite3.connect(db)
    rows = {i: (json.loads(d), r) for i, d, r in con.execute("SELECT id, data, retired FROM items")}
    con.close()
    for i in stocked:
        data, _ = rows[i]
        assert data["choices"][data["answer_index"]] == "right"
    assert {rows[i][0]["answer_index"] for i in stocked} != {0}
    assert rows[answered][0]["answer_index"] == 0  # your answer still points at the right option
    assert rows[cued][1] == 1  # retired


def test_progress_history_is_estimated_from_past_answers(tmp_path):
    import sqlite3

    from alembic import command
    from alembic.config import Config

    db = tmp_path / "t.db"
    cfg = Config(str(PROJECT_ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(PROJECT_ROOT / "migrations"))
    cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db}")
    cfg.attributes["configure_logger"] = False
    command.upgrade(cfg, "7f45e242b3c2")  # just before the history

    con = sqlite3.connect(db)
    con.execute("INSERT INTO mastery (topic_id, level, alpha, beta, direct_attempts, streak, inferred, updated_at) "
                "VALUES ('t', 1, 7.0, 1.0, 4, 4, 0, '2026-10-05')")
    item = con.execute("INSERT INTO items (topic_id, level, kind, prompt, data, difficulty, model, times_used, retired, "
                       "created_at) VALUES ('t', 1, 'mcq', 'q', '{}', 1, 'm', 0, 0, '2026-10-01')").lastrowid
    for day, score in (("01", 0.0), ("02", 1.0), ("03", 1.0), ("04", 1.0)):
        con.execute("INSERT INTO attempts (item_id, context, response, dont_know, score, feedback, hints_used, assisted, "
                    "graded_by, disputed, created_at) VALUES (?, 'practice', '{}', 0, ?, '{}', 0, 0, 'auto', 0, ?)",
                    (item, score, f"2026-10-{day} 10:00:00"))
    con.execute("INSERT INTO review_units (topic_id, level, card, due, reps, lapses, implicit_reps, last_review) "
                "VALUES ('t', 1, '{}', '2026-10-20', 2, 0, 0, '2026-10-08 09:00:00')")
    con.commit()
    con.close()

    command.upgrade(cfg, "head")
    con = sqlite3.connect(db)
    events = con.execute("SELECT kind, estimated, at FROM progress_events ORDER BY at").fetchall()
    con.close()
    # Learned when the answers first reached mastery (the third right in a row), confirmed by its review.
    assert events == [("learned", 1, "2026-10-04 10:00:00"), ("confirmed", 1, "2026-10-08 09:00:00")]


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


def test_a_track_can_word_its_own_levels():
    track = parse_track({"id": "t", "name": "T", "default_levels": {1: "Recall {name}", 3: "Do it"},
                         "topics": [{"id": "a", "name": "Alpha", "levels": {3: "own"}}]})
    levels = track.topics[0].levels
    assert (levels["1"], levels["3"]) == ("Recall Alpha", "own")  # a topic's own wording wins
    assert levels["2"].startswith("Explain") and "Alpha" in levels["2"]  # the generic ladder fills the rest


def test_contrast_pairs_name_real_topics_and_one_pair_per_anchor():
    from swe_tutor.curriculum import contrasts

    tracks = read_tracks(PROJECT_ROOT / "curriculum")
    topic_ids = {t.id for track in tracks for t in track.topics}
    pairs = contrasts.read(PROJECT_ROOT / "curriculum")
    assert len(pairs) >= 8
    assert contrasts.problems(pairs, topic_ids) == []
    bad = [contrasts.Pair("x", "nope", ("py-loops",), ("A",), ""), contrasts.Pair("x", "py-loops", ("py-loops",),
                                                                               ("A", "B"), "")]
    assert contrasts.problems(bad, topic_ids) == ["x: anchor nope isn't one of its topics",
                                                "x: needs 2-3 different labels", "x: id used twice"]
