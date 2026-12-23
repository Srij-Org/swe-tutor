"""Project proposals and milestone code reviews."""

import subprocess
from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.curriculum.loader import is_drill_track, is_repo_track
from swe_tutor.db.models import Milestone, Project
from swe_tutor.engine import award, mastery
from swe_tutor.engine.frontier import compute_frontier
from swe_tutor.engine.graph import Graph
from swe_tutor.llm import prompts
from swe_tutor.llm.client import LLMError, llm
from swe_tutor.llm.schemas import CodeReview, ProjectProposals

CODE_EXTENSIONS = {".py", ".ts", ".tsx", ".js", ".jsx", ".md", ".toml", ".json", ".yaml", ".yml", ".sql",
                   ".html", ".css", ".sh", ".cfg", ".ini", ".txt"}
SPECIAL_FILES = {"Dockerfile", "Makefile", "docker-compose.yml", "compose.yaml"}
SKIP_DIRS = {".git", ".venv", "venv", "node_modules", "__pycache__", "dist", "build", ".mypy_cache", ".pytest_cache", ".ruff_cache"}
MAX_REPO_CHARS = 150_000
MAX_FILE_CHARS = 20_000
# The learner's build log, in the repo beside the code.
LOG_NAMES = ("log.md", "devlog.md", "build_log.md")
# Every review can credit the writing in the repo, whatever the milestone's own topics.
WRITING_TOPIC = "tool-writing-code"


def propose(db: Session, graph: Graph, hours_per_week: int = 20) -> list[Project]:
    edges = mastery.topic_edges(db)
    # A codebase's own topics aren't project material, nor is interview technique.
    own = {t for t, topic in graph.topics.items() if is_repo_track(topic.track_id) or is_drill_track(topic.track_id)}
    known = sorted((tid for tid, e in edges.items() if e >= 2 and tid in graph.topics and tid not in own),
                   key=lambda t: graph.topics[t].order_index)
    frontier = [f.topic_id for f in compute_frontier(graph, edges) if f.topic_id not in own][:25]
    past = [p.title for p in db.scalars(select(Project))]

    def describe(ids: list[str]) -> str:
        return "\n".join(f"- {t}: {graph.topics[t].name} (edge L{edges.get(t, 0)})" for t in ids) or "- (none yet)"

    prompt = (
        f"Topics the learner has at L2 or above:\n{describe(known)}\n\n"
        f"Current frontier topics (ready to learn next):\n{describe(frontier)}\n\n"
        f"Time budget: about {hours_per_week // 2} hours per week for project work.\n"
        f"Projects already proposed or done (don't repeat): {', '.join(past) or 'none'}\n\n"
        "Propose 3 projects of increasing ambition. The first should be finishable in about a week."
    )
    db.commit()  # never hold the database during a Claude call
    proposals = llm.structured("projects", prompts.PROJECT_PLANNER, prompt, ProjectProposals)
    # They take the place of the last ones you didn't start, so the list stays short.
    for stale in db.scalars(select(Project).where(Project.status == "proposed")):
        db.delete(stale)
    rows = []
    for spec in proposals.projects:
        valid_topics = [t for t in spec.topic_ids if t in graph.topics]
        project = Project(title=spec.title, pitch=spec.pitch + "\n\n" + spec.why_this_helps, status="proposed",
                          topic_ids=valid_topics, est_hours=spec.est_hours, scale_challenges=spec.scale_challenges,
                          stack=spec.stack)
        for i, m in enumerate(spec.milestones):
            project.milestones.append(Milestone(order_index=i, title=m.title, description=m.description,
                                                acceptance=m.acceptance,
                                                topic_ids=[t for t in m.topic_ids if t in graph.topics]))
        db.add(project)
        rows.append(project)
    db.flush()
    return rows


def _repo_files(root: Path) -> list[Path]:
    try:
        out = subprocess.run(["git", "ls-files"], cwd=root, capture_output=True, text=True, timeout=10)
        if out.returncode == 0 and out.stdout.strip():
            return [root / line for line in out.stdout.splitlines()]
    except (OSError, subprocess.TimeoutExpired):
        pass
    files = []
    for path in root.rglob("*"):
        if any(part in SKIP_DIRS for part in path.relative_to(root).parts):
            continue
        if path.is_file():
            files.append(path)
    return files


def _writing_first(root: Path, path: Path) -> tuple[int, str]:
    """README and the log go first, so the size budget never drops them."""
    rel = path.relative_to(root)
    top = len(rel.parts) == 1 and (rel.name.lower() in LOG_NAMES or rel.name.lower().startswith("readme"))
    return (0 if top else 1, rel.as_posix())


def find_log(repo_path: str) -> Path | None:
    """The learner's build log (LOG.md or similar) at the top of the repo, if there is one."""
    root = Path(repo_path).expanduser()
    if not root.is_dir():
        return None
    for path in sorted(root.iterdir()):
        if path.is_file() and path.name.lower() in LOG_NAMES:
            return path
    return None


def read_commits(repo_path: str, n: int = 30) -> str:
    """The repo's latest commit messages, newest first ("" if it isn't a git repo)."""
    root = Path(repo_path).expanduser()
    try:
        out = subprocess.run(["git", "log", f"-n{n}", "--format=%h %s%n%b"], cwd=root, capture_output=True,
                             text=True, timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        return ""
    return out.stdout.strip() if out.returncode == 0 else ""


def read_repo(repo_path: str) -> str:
    """Concatenate the project's source files (read-only), within a size budget."""
    root = Path(repo_path).expanduser().resolve()
    if not root.is_dir():
        raise LLMError(f"Folder not found: {root}")
    chunks, total = [], 0
    for path in sorted(_repo_files(root), key=lambda p: _writing_first(root, p)):
        if not path.is_file() or (path.suffix not in CODE_EXTENSIONS and path.name not in SPECIAL_FILES):
            continue
        if any(part in SKIP_DIRS for part in path.relative_to(root).parts):
            continue
        try:
            text = path.read_text(errors="replace", encoding="utf-8")
        except OSError:
            continue
        if len(text) > MAX_FILE_CHARS:
            text = text[:MAX_FILE_CHARS] + "\n... (file truncated)"
        chunk = f"=== {path.relative_to(root).as_posix()} ===\n{text}\n"
        if total + len(chunk) > MAX_REPO_CHARS:
            chunks.append("=== (remaining files omitted: size limit) ===")
            break
        chunks.append(chunk)
        total += len(chunk)
    if not chunks:
        raise LLMError("No source files found in that folder.")
    return "\n".join(chunks)


def review_milestone(db: Session, graph: Graph, milestone: Milestone, repo_path: str, notes: str) -> CodeReview:
    project = milestone.project
    code = read_repo(repo_path)
    commits = read_commits(repo_path)
    topic_ids = [t for t in milestone.topic_ids if t in graph.topics]
    if WRITING_TOPIC in graph.topics and WRITING_TOPIC not in topic_ids:
        topic_ids.append(WRITING_TOPIC)
    topics = "\n".join(f"- {t}: {graph.topics[t].name}" for t in topic_ids)
    before = [m for m in project.milestones if m.order_index < milestone.order_index]
    asked = (before[-1].review or {}).get("design_questions", []) if before else []
    prompt = (
        f"Project: {project.title}\n{project.pitch}\n\n"
        f"Milestone: {milestone.title}\n{milestone.description}\n"
        f"Acceptance criteria:\n" + "\n".join(f"{i + 1}. {c}" for i, c in enumerate(milestone.acceptance)) +
        f"\n\nCurriculum topics this milestone exercises:\n{topics or '- none listed'}\n\n"
        + (("Design questions from the last milestone's review (does the log answer them?):\n"
            + "\n".join(f"- {q}" for q in asked) + "\n\n") if asked else "")
        + f"Learner's notes on what they did:\n{notes or '(none)'}\n\n"
        f"Commit messages, newest first:\n{commits or '(none: not a git repo, or no commits yet)'}\n\nCode:\n{code}"
    )
    db.commit()  # never hold the database during a Claude call
    review = llm.structured("code_review", prompts.CODE_REVIEWER, prompt, CodeReview)
    for m in project.milestones:  # you may have marked others done meanwhile
        db.refresh(m)
    # reviewed_at tells this review from the milestone's last one (llm/lesson_suggestions.py).
    milestone.review = review.model_dump() | {"reviewed_at": datetime.now(UTC).isoformat()}
    milestone.notes = notes
    project.repo_path = repo_path
    if review.passed:
        milestone.status = "done"
    for ev in review.topic_evidence:
        if ev.topic_id in graph.topics and 1 <= ev.level <= 5:
            award.record(db, graph, ev.topic_id, ev.level, award.built(ev.score))
    if all(m.status == "done" for m in project.milestones):
        project.status = "done"
    db.flush()
    return review
