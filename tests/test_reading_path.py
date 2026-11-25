"""Phase 5c: the reading path. Eight chapters of 500 Lines or Less, then one real repository
chosen later. A chapter is read, traced and defended: git history and change tasks are refused."""

from pathlib import Path

import pytest
import yaml

from swe_tutor.config import PROJECT_ROOT
from swe_tutor.db.models import Repo
from swe_tutor.engine import codebase, reading_path, repo_import


def test_the_path_is_eight_real_chapters_then_one_repository_chosen_later(graph):
    path = reading_path.listing({t.id: t.name for t in graph.topics.values()}, [], {})
    chapters = path["chapters"]
    assert path["book"] == "500 Lines or Less"
    assert [c["id"] for c in chapters] == [
        "web-server",
        "data-store",
        "crawler",
        "ci",
        "cluster",
        "ocr",
        "template-engine",
        "interpreter",
        "later",
    ]
    first, later = chapters[0], chapters[-1]
    assert first["status"] == "next" and first["command"] == "/codebase-profile reading web-server"
    assert first["folder"] == "web-server" and first["topics"]
    assert all(t["name"] != t["id"] for t in first["topics"])  # mapped onto curriculum topics
    assert later["status"] == "later" and later["command"] is None
    assert [c["status"] for c in chapters[1:-1]] == ["waiting"] * 7
    raw = yaml.safe_load((PROJECT_ROOT / "curriculum" / "reading-path.yaml").read_text())
    known = {t.id for t in graph.topics.values()}
    missing = [t for c in raw["chapters"] for t in c["topics"] if t not in known]
    assert not missing


def test_an_imported_chapter_is_in_progress_and_the_rest_wait():
    summaries = [
        {"id": 1, "slug": "500lines-web-server", "status": "active", "progress": {"topics": {"total": 4, "done": 1}}}
    ]
    chapters = reading_path.listing({}, summaries, {1: {"reading": "web-server"}})["chapters"]
    by_id = {c["id"]: c for c in chapters}
    assert by_id["web-server"]["status"] == "reading"
    assert by_id["web-server"]["command"] == "/codebase-profile update 500lines-web-server"
    assert by_id["web-server"]["slug"] == "500lines-web-server"
    assert by_id["data-store"]["status"] == "waiting"
    done = [
        {"id": 1, "slug": "500lines-web-server", "status": "active", "progress": {"topics": {"total": 4, "done": 4}}}
    ]
    finished = reading_path.listing({}, done, {1: {}})["chapters"]
    assert finished[0]["status"] == "done" and finished[1]["status"] == "next"


def test_a_reading_chapter_is_refused_when_it_brings_history_or_a_change(db, tmp_path):
    folder = tmp_path / "500lines-web-server"
    bank = folder / "bank"
    bank.mkdir(parents=True)
    (folder / "profile.yaml").write_text(
        "repo:\n  name: A Simple Web Server\n  reading: web-server\n  modes: [breakdown, history]\n"
        "history:\n  summary: old\ntests:\n  command: pytest\n",
        encoding="utf-8",
    )
    (folder / "track.yaml").write_text("id: repo-500lines-web-server\nname: Web\ntopics: []\n", encoding="utf-8")
    (bank / "q.yaml").write_text(
        "questions:\n  - import_key: c1\n    kind: change\n    topic_id: x\n", encoding="utf-8"
    )
    report = repo_import.import_repo(db, folder, PROJECT_ROOT / "curriculum", None, write_files=False)
    text = " ".join(e.message for e in report.errors)
    assert "Git history" in text and "leave history out" in text and "leave tests out" in text
    assert "question c1" in text
    assert codebase.by_slug(db, "500lines-web-server") is None


def test_git_history_stays_off_once_a_chapter_is_imported(db):
    repo = Repo(
        slug="500lines-web-server",
        name="A Simple Web Server",
        state={"reading": "web-server"},
        modes=["breakdown", "concepts", "mastery"],
    )
    db.add(repo)
    db.flush()
    with pytest.raises(ValueError, match="Git history"):
        codebase.set_modes(db, repo, ["breakdown", "history"])
    assert "history" not in repo.modes


def test_the_yaml_folders_are_the_books_own():
    """The folder names are the directories in aosabook/500lines that hold these chapters."""
    raw = yaml.safe_load(Path(reading_path.PATH).read_text(encoding="utf-8"))
    assert [c["folder"] for c in raw["chapters"]] == [
        "web-server",
        "data-store",
        "crawler",
        "ci",
        "cluster",
        "ocr",
        "template-engine",
        "interpreter",
    ]
