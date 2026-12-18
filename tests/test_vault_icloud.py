"""The vault in iCloud: its git history outside it, no rewrites of unchanged notes, conflict
copies found (never deleted), and the Mac catching up with changes made on the phone."""

import os
import subprocess
from datetime import timedelta

import pytest

from swe_tutor.db.models import Attempt, Item, StudySession
from swe_tutor.engine import mastery
from swe_tutor.vault import catchup_sync, conflicts, notes
from swe_tutor.vault.writer import Vault


@pytest.fixture
def vault(tmp_path, monkeypatch):
    v = Vault(tmp_path / "iCloud" / "SWE Brain", git_dir=tmp_path / "data" / "vault.git")
    v.ensure()
    monkeypatch.setattr(notes, "get_vault", lambda: v)
    return v


def test_the_history_lives_outside_the_vault(db, graph, vault):
    assert not (vault.root / ".git").exists() and vault.git_dir.exists()
    notes.write_topic_note(db, graph, "py-loops", vault)
    assert vault.commit("first")
    log = subprocess.run(["git", f"--git-dir={vault.git_dir}", "log", "--oneline"], capture_output=True, text=True)
    assert "first" in log.stdout
    assert not vault.commit("nothing new")


def test_a_note_that_only_changed_its_time_stamp_is_left_alone(db, graph, vault):
    notes.write_dashboard(db, graph, mastery.topic_edges(db), vault)
    path = vault.path("Software engineering/00 Dashboard.md")
    before = path.read_text()
    os.utime(path, (1, 1))
    notes.write_dashboard(db, graph, mastery.topic_edges(db), vault)
    assert path.stat().st_mtime == 1 and path.read_text() == before  # not rewritten
    assert not list(vault.root.rglob(".*.swe-tmp"))


def test_conflict_copies_are_listed_never_deleted(db, graph, vault):
    notes.write_topic_note(db, graph, "py-loops", vault)
    real = vault.path(notes.topic_rel(graph.topics["py-loops"]))
    copy = real.with_name(real.stem + " 2.md")
    copy.write_text(real.read_text() + "\nmy phone edit\n")
    (vault.root / "Software engineering" / "Topics" / "Shopping 2.md").write_text("mine, not the tutor's")
    assert conflicts.scan(vault.root) == [copy.relative_to(vault.root).as_posix()]
    assert copy.exists()


def _answer(db, topic, level=1, session=None):
    item = Item(topic_id=topic, level=level, kind="mcq", prompt=f"q {topic}", model="t",
                data={"choices": ["a", "b"], "answer_index": 0})
    db.add(item)
    db.flush()
    db.add(Attempt(item_id=item.id, context="review", score=1.0, response={"choice": 0}, feedback={},
                   session_id=session.id if session else None))
    db.flush()


def test_the_mac_rewrites_only_what_changed_elsewhere(db, graph, vault, monkeypatch):
    assert catchup_sync.run(db) == {}  # first run: the watermark starts now
    written = []
    real = notes.write_topic_note
    monkeypatch.setattr(notes, "write_topic_note", lambda db, graph, t, v=None: written.append(t) or real(db, graph, t, v))
    assert catchup_sync.run(db) == {"topics": 0, "sessions": 0}
    s = StudySession(kind="pocket", state={"queue": [], "history": []})
    mac = StudySession(kind="daily", state={"queue": [], "history": []})
    db.add_all([s, mac])
    db.flush()
    _answer(db, "net-internet-basics", session=s)  # on the phone
    _answer(db, "py-loops", session=mac)  # on the Mac, which wrote its notes as you answered
    s.ended_at = s.started_at + timedelta(minutes=5)
    mac.ended_at = mac.started_at + timedelta(minutes=5)
    db.flush()
    assert catchup_sync.run(db) == {"topics": 1, "sessions": 1}
    assert written == ["net-internet-basics"]
    assert vault.path(notes.topic_rel(graph.topics["net-internet-basics"])).exists()
    # Ten minutes on, the same session (still inside the clocks' overlap) isn't written again.
    assert catchup_sync.run(db) == {"topics": 0, "sessions": 0}
    assert catchup_sync.waiting(db)["answers_waiting"] == 0
    _answer(db, "py-loops")
    assert catchup_sync.waiting(db)["answers_waiting"] == 1
