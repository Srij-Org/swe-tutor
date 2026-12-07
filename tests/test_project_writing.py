"""Writing about a project's code: the build log (LOG.md) and commit messages reach the review,
the learner's notes are kept, and the project's Obsidian note copies the log."""

import subprocess

from swe_tutor.db.models import Mastery, Milestone, Project
from swe_tutor.llm import projects
from swe_tutor.llm.schemas import CodeReview


def _git(root, *args):
    subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args], cwd=root, check=True,
                   capture_output=True)


def _repo(tmp_path, big: bool = False):
    root = tmp_path / "notes"
    root.mkdir()
    for i in range(12 if big else 1):
        (root / f"a{i:02}.py").write_text("x = 1\n" * (3_000 if big else 1))
    (root / "LOG.md").write_text("# Log\n\n## 2026-10-28 · Add and list\nDecision: plain text.\n"
                                 "```\n# not a heading\n```\n")
    (root / "README.md").write_text("# Notes\n")
    _git(root, "init", "-q")
    _git(root, "add", ".")
    _git(root, "commit", "-qm", "Add notes script")
    (root / "a00.py").write_text("x = 2\n")
    _git(root, "commit", "-qam", "Store notes as plain text", "-m", "One per line keeps it readable.")
    return root


def _project(db, repo=""):
    p = Project(title="Notes in the terminal", pitch="A notes app.", status="active", repo_path=repo)
    p.milestones = [
        Milestone(order_index=0, title="Add and list", acceptance=["It works"], topic_ids=["py-files"],
                  status="done", review={"summary": "ok", "design_questions": ["Why a text file?"]}),
        Milestone(order_index=1, title="Search and delete", acceptance=["Search works"], topic_ids=["py-strings"]),
    ]
    db.add(p)
    db.flush()
    return p


def test_commits_are_read_newest_first_and_a_plain_folder_has_none(tmp_path):
    root = _repo(tmp_path)
    commits = projects.read_commits(str(root))
    assert commits.index("Store notes as plain text") < commits.index("Add notes script")
    assert "One per line keeps it readable." in commits
    (tmp_path / "plain").mkdir()
    assert projects.read_commits(str(tmp_path / "plain")) == ""


def test_readme_and_log_come_first_so_the_size_cap_never_drops_them(tmp_path):
    code = projects.read_repo(str(_repo(tmp_path, big=True)))
    assert "remaining files omitted" in code
    assert code.index("=== LOG.md ===") < code.index("=== a00.py ===")
    assert "=== README.md ===" in code


def test_the_review_sees_the_log_commits_and_last_questions_and_keeps_your_notes(db, graph, tmp_path, monkeypatch):
    root = _repo(tmp_path)
    p = _project(db)
    seen = {}

    def fake(purpose, system, prompt, output, **kw):
        seen["prompt"] = prompt
        return CodeReview(summary="Good.", strengths=[], issues=[], design_questions=[], acceptance_met=[True],
                          passed=True, writing=['"Add notes script" could say why.'],
                          topic_evidence=[{"topic_id": "tool-writing-code", "level": 2, "score": 0.9}])

    monkeypatch.setattr(projects.llm, "structured", fake)
    m = p.milestones[1]
    projects.review_milestone(db, graph, m, str(root), "Search is case-insensitive.")
    prompt = seen["prompt"]
    assert "Store notes as plain text" in prompt and "Decision: plain text." in prompt
    assert "- Why a text file?" in prompt
    assert "tool-writing-code: Writing about code" in prompt
    assert m.notes == "Search is case-insensitive."
    assert m.review["writing"] == ['"Add notes script" could say why.']
    assert db.get(Mastery, ("tool-writing-code", 2)) is not None


def test_an_old_review_without_writing_notes_still_loads():
    old = {"summary": "ok", "strengths": [], "issues": [], "design_questions": [], "acceptance_met": [],
           "passed": True, "topic_evidence": []}
    assert CodeReview.model_validate(old).writing == []


def test_mark_done_keeps_your_notes_and_the_note_copies_the_log(db, tmp_path):
    from swe_tutor.api.content import MilestoneStatus, set_milestone_status
    from swe_tutor.config import get_settings

    root = _repo(tmp_path)
    p = _project(db, repo=str(root))
    set_milestone_status(p.milestones[1].id, MilestoneStatus(status="done", notes="Delete checks\nthe number."), db)
    assert p.milestones[1].notes == "Delete checks\nthe number."
    set_milestone_status(p.milestones[0].id, MilestoneStatus(status="done"), db)  # no notes sent: kept as they were
    assert p.milestones[1].notes == "Delete checks\nthe number."

    note = (get_settings().vault_dir / "Software engineering" / "Projects" / "Notes in the terminal.md").read_text()
    assert "    - _Your notes:_ Delete checks\n      the number." in note
    assert "## Log (from LOG.md)" in note
    assert "### Log\n" in note and "#### 2026-10-28 · Add and list" in note  # under the note's own headings
    assert "```\n# not a heading\n```" in note  # code blocks are left alone
    assert "## Build log" in note and "## My notes" in note  # yours, as before
