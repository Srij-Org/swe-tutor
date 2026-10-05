"""Project proposals and milestone code reviews."""

import subprocess
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Milestone, Project
from swe_tutor.engine import mastery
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


def propose(db: Session, graph: Graph, hours_per_week: int = 20) -> list[Project]:
    edges = mastery.topic_edges(db)
    known = sorted((tid for tid, e in edges.items() if e >= 2), key=lambda t: graph.topics[t].order_index)
    frontier = [f.topic_id for f in compute_frontier(graph, edges)[:25]]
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
    proposals = llm.structured("projects", prompts.PROJECT_PLANNER, prompt, ProjectProposals)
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


def read_repo(repo_path: str) -> str:
    """Concatenate the project's source files (read-only), within a size budget."""
    root = Path(repo_path).expanduser().resolve()
    if not root.is_dir():
        raise LLMError(f"Folder not found: {root}")
    chunks, total = [], 0
    for path in sorted(_repo_files(root)):
        if not path.is_file() or (path.suffix not in CODE_EXTENSIONS and path.name not in SPECIAL_FILES):
            continue
        if any(part in SKIP_DIRS for part in path.relative_to(root).parts):
            continue
        try:
            text = path.read_text(errors="replace")
        except OSError:
            continue
        if len(text) > MAX_FILE_CHARS:
            text = text[:MAX_FILE_CHARS] + "\n... (file truncated)"
        chunk = f"=== {path.relative_to(root)} ===\n{text}\n"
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
    topics = "\n".join(f"- {t}: {graph.topics[t].name}" for t in milestone.topic_ids if t in graph.topics)
    prompt = (
        f"Project: {project.title}\n{project.pitch}\n\n"
        f"Milestone: {milestone.title}\n{milestone.description}\n"
        f"Acceptance criteria:\n" + "\n".join(f"{i + 1}. {c}" for i, c in enumerate(milestone.acceptance)) +
        f"\n\nCurriculum topics this milestone exercises:\n{topics or '- none listed'}\n\n"
        f"Learner's notes on what they did:\n{notes or '(none)'}\n\nCode:\n{code}"
    )
    review = llm.structured("code_review", prompts.CODE_REVIEWER, prompt, CodeReview)
    milestone.review = review.model_dump()
    project.repo_path = repo_path
    if review.passed:
        milestone.status = "done"
    for ev in review.topic_evidence:
        if ev.topic_id in graph.topics and 1 <= ev.level <= 5:
            mastery.record_direct(db, ev.topic_id, ev.level, mastery.Evidence(max(0.0, min(1.0, ev.score)), 1.5))
    if all(m.status == "done" for m in project.milestones):
        project.status = "done"
    db.flush()
    return review
