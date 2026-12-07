"""Each subject is its own space in the vault too: a top-level folder of its own with its topics,
lessons, study logs, dashboard, mistakes, map and views, and a Home note linking them. A vault from
before subjects had folders moves into them once, keeping everything you wrote."""

import subprocess
from datetime import datetime

import frontmatter
import pytest

from swe_tutor.db.models import Attempt, Item, StudySession
from swe_tutor.db.settings_store import set_setting
from swe_tutor.engine.graph import load_graph
from swe_tutor.vault import notes
from swe_tutor.vault.writer import Vault

SE, PSY = "Software engineering", "Psychology"


@pytest.fixture
def vault(tmp_path, monkeypatch):
    v = Vault(tmp_path / "vault")
    v.ensure()
    monkeypatch.setattr(notes, "get_vault", lambda: v)
    return v


@pytest.fixture
def both(db):
    set_setting(db, "active_subjects", ["swe", "psychology"])
    db.flush()


def answered(db, topic: str, subject: str, score: float) -> StudySession:
    s = StudySession(kind="daily", state={"history": []}, subject_id=subject)
    item = Item(
        topic_id=topic,
        level=1,
        kind="mcq",
        prompt=f"A question on {topic}?",
        data={"choices": ["a", "b"], "answer_index": 0},
    )
    db.add_all([s, item])
    db.flush()
    db.add(
        Attempt(item_id=item.id, session_id=s.id, context="practice", response={"choice": 1}, score=score, feedback={})
    )
    db.flush()
    return s


def test_each_subject_has_a_folder_of_its_own(db, vault, both):
    answered(db, "psy-science", "psychology", 0.0)
    answered(db, "py-loops", "swe", 0.0)
    notes.sync_all(db, commit=False)

    for folder in (SE, PSY):
        for rel in (
            "00 Dashboard.md",
            "Mistakes.md",
            "Resources.md",
            "Curriculum map.canvas",
            "Study.base",
            "Lessons.base",
        ):
            assert vault.path(f"{folder}/{rel}").exists(), f"{folder}/{rel}"
    for old in ("Topics", "Lessons", "Sessions", "00 Dashboard.md", "Mistakes.md"):
        assert not vault.path(old).exists()  # nothing at the root any more
    graph = load_graph(db)
    psy, loops = graph.topics["psy-science"].name, graph.topics["py-loops"].name
    assert vault.path(f"{PSY}/Topics/{psy}.md").exists() and vault.path(f"{SE}/Topics/{loops}.md").exists()

    # Each subject's notes hold that subject alone.
    mistakes = vault.path(f"{PSY}/Mistakes.md").read_text()
    assert f"[[{psy}]]" in mistakes and f"[[{loops}]]" not in mistakes
    day = f"{datetime.now().astimezone():%Y-%m-%d}"
    psy_day, se_day = (vault.path(f"{folder}/Sessions/{day}.md").read_text() for folder in (PSY, SE))
    assert f"[[{psy}]]" in psy_day and f"[[{loops}]]" not in psy_day and f"[[{PSY}/Mistakes|Mistakes]]" in psy_day
    assert f"[[{loops}]]" in se_day and f"[[{psy}]]" not in se_day
    assert f'file.inFolder("{PSY}/Topics")' in vault.path(f"{PSY}/Study.base").read_text()

    home = vault.path("00 Home.md").read_text()
    assert f"[[{SE}/00 Dashboard|Software engineering]]" in home and f"[[{PSY}/00 Dashboard|Psychology]]" in home


def test_a_session_writes_only_its_own_subjects_notes(db, vault, both):
    s = answered(db, "psy-science", "psychology", 1.0)
    graph = load_graph(db, subject="psychology")
    notes.write_session_log(db, graph, s, vault)
    notes.write_dashboard(db, graph, {}, vault)
    assert vault.path(f"{PSY}/00 Dashboard.md").exists() and not vault.path(SE).exists()


def _old(vault: Vault, rel: str, meta: dict, body: str) -> None:
    path = vault.path(rel)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(frontmatter.dumps(frontmatter.Post(body, **meta)) + "\n")


def test_an_old_vault_moves_into_subject_folders_keeping_what_you_wrote(db, vault, both):
    graph = load_graph(db)
    loops, psy = graph.topics["py-loops"], graph.topics["psy-science"]
    _old(
        vault, f"Topics/{loops.name}.md", {"tutor_id": "py-loops", "tutor_version": 17}, "## My notes\nmy loops notes\n"
    )
    _old(
        vault,
        f"Topics/{psy.name}.md",
        {"tutor_id": "psy-science", "tutor_version": 17},
        "## My notes\nmy psychology notes\n",
    )
    _old(
        vault,
        f"Lessons/{notes.lesson_name(psy, 1)}.md",
        {"tags": ["swe-tutor", "lesson", f"track/{psy.track_id}"]},
        "a lesson\n",
    )
    _old(vault, "Sessions/2026-11-01.md", {"tags": ["swe-tutor", "session"]}, "## Reflections\na good day\n")
    _old(vault, "Mistakes.md", {"tags": ["swe-tutor"]}, "## My notes\nwatch the off-by-ones\n")
    vault.path("Study.base").write_text("filters: old\n")
    _old(vault, "Ideas.md", {}, f"See [[Topics/{psy.name}|this]], [[Mistakes]] and [[Sessions/2026-11-01]].\n\n"
         "| Day |\n|---|\n| [[Sessions/2026-11-01\\|1 Nov]] |\n")  # in a table, the pipe is escaped
    vault.commit("the vault as it was")

    notes.sync_all(db)

    assert "my loops notes" in vault.path(f"{SE}/Topics/{loops.name}.md").read_text()
    assert "my psychology notes" in vault.path(f"{PSY}/Topics/{psy.name}.md").read_text()
    assert vault.path(f"{PSY}/Lessons/{notes.lesson_name(psy, 1)}.md").exists()
    assert (
        "a good day" in vault.path(f"{SE}/Sessions/2026-11-01.md").read_text()
    )  # day logs were software engineering's
    assert "watch the off-by-ones" in vault.path(f"{SE}/Mistakes.md").read_text()
    assert vault.path(".trash/Study.base").exists() and "inFolder" in vault.path(f"{SE}/Study.base").read_text()
    ideas = vault.path("Ideas.md").read_text()  # links that named the old places by path follow the notes
    assert f"[[{PSY}/Topics/{psy.name}|this]]" in ideas and f"[[{SE}/Mistakes]]" in ideas
    assert f"[[{SE}/Sessions/2026-11-01]]" in ideas and f"[[{SE}/Sessions/2026-11-01\\|1 Nov]]" in ideas
    for old in ("Topics", "Lessons", "Sessions", "Mistakes.md", "Study.base"):
        assert not vault.path(old).exists(), old

    history = subprocess.run(["git", "log", "--format=%s"], cwd=vault.root, capture_output=True, text=True).stdout
    assert "tutor: notes moved into a folder per subject" in history  # its own commit, so it can be undone
    from swe_tutor.vault import layout

    assert layout.move_into_subject_folders(db, vault) == 0  # once is enough: nothing left to move


def test_a_note_written_in_its_new_place_before_the_move_gives_way_to_yours(db, vault, both):
    from swe_tutor.vault import layout

    loops = load_graph(db).topics["py-loops"]
    _old(vault, f"Topics/{loops.name}.md", {"tutor_id": "py-loops", "tutor_version": 17}, "## My notes\nmy loops notes\n")
    notes.write_topic_note(db, load_graph(db), "py-loops", vault)  # the phone's catch-up, say, got there first
    _old(vault, "Topics/Mine.md", {}, "## My notes\nmine\n")
    _old(vault, f"{SE}/Topics/Mine.md", {}, "## My notes\nalso mine\n")  # both yours: neither is lost

    layout.move_into_subject_folders(db, vault)
    assert "my loops notes" in vault.path(f"{SE}/Topics/{loops.name}.md").read_text()
    assert "also mine" in vault.path(f"{SE}/Topics/Mine.md").read_text() and vault.path("Topics/Mine.md").exists()
