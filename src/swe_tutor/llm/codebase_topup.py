"""More questions on a codebase, written in the app (purpose `codebase_topup`, docs/CODEBASES.md).

A repo's questions usually come from Claude Code (the `codebase-profile` skill), which reads the
whole repo. When a topic level runs out, or a task type you're preparing for has none, "Write
more" asks Claude for a few here instead. It sees the topic, the real code with line numbers
(its module's files and the files its questions already quote), the decisions or history the task
needs, the questions it already has (to avoid) and two of the repo's own questions as examples.

Nothing it writes is trusted: each question goes through the import's own checks
(`repo_import.build_item`: every file, symbol, line and commit at the pinned commit, and its
kind's checks). Those that pass are added to `bank/app-topups.yaml` in the repo's folder, then
the folder is imported as usual, so they're checked twice and kept like any other. Change tasks,
lessons and PR capstones are left to Claude Code: a hidden test can't be checked here.
"""

import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml
from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Item, Repo
from swe_tutor.engine import codebase, codebase_prep, mastery
from swe_tutor.engine.graph import Graph
from swe_tutor.llm import prompts
from swe_tutor.llm.client import llm
from swe_tutor.llm.schemas import TopupQuestions

TOPUP_FILE = "app-topups.yaml"
QUESTIONS = 3
MAX_FILE_LINES = 400
MAX_CONTEXT_LINES = 1500
# What each task type's questions are, written here. None: Codebase mastery (a topic level's gap).
TASK_KINDS: dict[str | None, tuple[str, ...]] = {
    None: ("mcq", "two_tier", "short", "locate", "trace", "scenario", "impact"),
    "navigate": ("impact", "locate", "trace"),
    "review": ("planted_bug", "review_diff"),
    "defend": ("scenario", "design"),
    "authorship": ("short", "scenario"),
    "history": ("commit_why", "revert_impact", "evolution"),
}
TASK_MODE = {
    "navigate": "navigate",
    "review": "review",
    "defend": "defend",
    "authorship": "authorship",
    "history": "history",
}
WRITABLE_TASKS = tuple(t for t in TASK_KINDS if t is not None)


class TopupError(ValueError):
    """Something to show beside the button."""


@dataclass
class Topup:
    topic_id: str
    level: int
    task: str | None
    added: int = 0
    rejected: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return {
            "topic_id": self.topic_id,
            "level": self.level,
            "task": self.task,
            "added": self.added,
            "rejected": self.rejected,
        }


def target(db: Session, graph: Graph, repo: Repo, task: str) -> tuple[str, int] | None:
    """Where a task type's new questions go: the topic (in reading order) with the fewest of them
    at the level you're ready for (one above where you are), at least L3 for an exchange's sake
    when the task is about defending or authorship and the topic goes that deep."""
    edges = mastery.topic_edges(db)
    items, _ = codebase_prep._bank(db, repo)
    count: dict[tuple[str, int], int] = {}
    for i in items:
        if codebase_prep.task_of(i) == task:
            count[(i.topic_id, i.level)] = count.get((i.topic_id, i.level), 0) + 1
    floor = {"defend": 4, "authorship": 2, "history": 1, "review": 3, "navigate": 3}.get(task, 1)
    options = []
    for n, t in enumerate(codebase.repo_topics(graph, repo)):
        cap = graph.topics[t].target_level
        level = max(1, min(cap, max(edges.get(t, 0) + 1, floor)))
        options.append((count.get((t, level), 0), n, t, level))
    return (min(options)[2], min(options)[3]) if options else None


def _numbered(lines: list[str], limit: int) -> str:
    return "\n".join(f"{n:>4}  {line}" for n, line in enumerate(lines[:limit], start=1))


def context(db: Session, graph: Graph, repo: Repo, files: Any, topic_id: str, level: int, task: str | None) -> str:
    """What the writer sees: the topic, the code, what the task needs, what to avoid, examples."""
    from swe_tutor.engine.repo_import import CodeAtCommit

    profile = repo.profile or {}
    topic = graph.topics[topic_id]
    extras = next((t for t in profile.get("topics", []) if t.get("id") == topic_id), {})
    modules = {m["id"]: m for m in (profile.get("architecture") or {}).get("modules", [])}
    module = modules.get(extras.get("module") or "")
    on_topic = list(
        db.scalars(select(Item).where(Item.repo_id == repo.id, Item.topic_id == topic_id, Item.retired.is_(False)))
    )
    paths: list[str] = []
    if module:
        paths += [k["file"] for k in module.get("key_files", [])] + [
            p for p in module.get("paths", []) if not p.endswith("/")
        ]
        paths += [s["file"] for s in module.get("snippets", [])]
    for i in on_topic:
        data = i.data or {}
        paths += [s.get("file") for s in data.get("snippets") or [] if isinstance(s, dict)]
        paths += list((data.get("files") or {}).keys())
    code = CodeAtCommit(Path(repo.path), repo.commit_sha)
    shown, budget = [], MAX_CONTEXT_LINES
    for path in dict.fromkeys(p for p in paths if p):
        lines = code.lines(path)
        if not lines or budget <= 0:
            continue
        take = min(len(lines), MAX_FILE_LINES, budget)
        budget -= take
        more = (
            f"\n     ... ({len(lines) - take} more lines not shown: don't refer to them)" if take < len(lines) else ""
        )
        shown.append(f"### {path}\n```\n{_numbered(lines, take)}{more}\n```")
    parts = [
        f"Codebase: {repo.name}. {(profile.get('overview') or {}).get('one_line', '')}",
        f"Topic: {topic_id} ({topic.name}): {topic.summary}",
        f"Its concepts (key_concept is one of these, exactly): {', '.join(topic.key_concepts or [])}",
        f"Level: {level}. Write {QUESTIONS} questions, kinds from: {', '.join(TASK_KINDS[task])}."
        + (f" Each has mode: {TASK_MODE[task]}." if task in TASK_MODE else ""),
    ]
    if module:
        parts.append(f"Its module, {module['name']}: {module.get('role', '')}")
    if task in ("defend", "authorship") or any(k in TASK_KINDS[task] for k in ("scenario", "design")):
        decisions = [
            f"- {d['id']} ({d['provenance']}): {d['title']}. {d.get('why', '')}" for d in profile.get("decisions", [])
        ]
        if decisions:
            parts.append("Decisions (use `decision: <id>` to ask about one):\n" + "\n".join(decisions))
    if task == "history":
        commits = [
            f"- {c['sha'][:10]} {c['date'][:10]} {c['subject']}: {c.get('what', '')}"
            for e in (profile.get("history") or {}).get("eras", [])
            for c in e.get("commits", [])
        ][-80:]
        if not commits:
            raise TopupError("Its profile has no history yet: add it in Claude Code (/codebase-profile update).")
        parts.append("Commits you may ask about (use these shas):\n" + "\n".join(commits))
    if on_topic:
        parts.append(
            "Questions it already has (don't repeat them):\n"
            + "\n".join(f"- L{i.level} {i.kind}: {i.prompt[:200]}" for i in on_topic[:30])
        )
    examples = [q for _, q in files.questions if q.get("kind") in TASK_KINDS[task]][:2]
    if examples:
        parts.append(
            "Two of its existing questions, for the format:\n```yaml\n"
            + yaml.safe_dump({"questions": examples}, sort_keys=False, allow_unicode=True)
            + "```"
        )
    parts.append(
        "The code (at the pinned commit; line numbers on the left):\n\n"
        + ("\n\n".join(shown) or "(none found for this topic)")
    )
    return "\n\n".join(parts)


def write(
    db: Session,
    graph: Graph,
    repo: Repo,
    topic_id: str | None = None,
    level: int | None = None,
    task: str | None = None,
) -> Topup:
    """Write a few questions, keep those that pass the import's checks, then import them."""
    from swe_tutor.config import get_settings
    from swe_tutor.engine import repo_import
    from swe_tutor.engine.repo_import import CodeAtCommit, Grounding, ImportReport

    if task is not None and task not in TASK_KINDS:
        raise TopupError(
            "Change tasks are written by Claude Code (/codebase-profile top-up): their hidden tests "
            "can't be checked here."
            if task in codebase_prep.CHANGE_TASKS
            else f"Unknown task '{task}'"
        )
    if topic_id is None:
        found = target(db, graph, repo, task) if task else None
        if found is None:
            raise TopupError("Say which topic level to write for.")
        topic_id, level = found
    own = set(codebase.repo_topics(graph, repo))
    if topic_id not in own or level is None or not 1 <= level <= graph.topics[topic_id].target_level:
        raise TopupError(f"{topic_id} L{level} isn't one of {repo.name}'s topic levels.")
    folder = codebase.repo_dir(repo)
    report = ImportReport()
    files = repo_import.read_files(folder, report)
    if files is None:
        raise TopupError("Its files couldn't be read: " + "; ".join(str(e) for e in report.errors))
    code = CodeAtCommit(Path(repo.path), repo.commit_sha)
    if (problem := code.valid()) is not None:
        raise TopupError(problem)
    prompt = context(db, graph, repo, files, topic_id, level, task)
    db.commit()  # never hold a write lock during a Claude call
    raw = llm.structured("codebase_topup", prompts.CODEBASE_TOPUP, prompt, TopupQuestions, max_tokens=12000)
    result = Topup(topic_id, level, task)
    try:
        written = (yaml.safe_load(raw.questions_yaml) or {}).get("questions") or []
    except (yaml.YAMLError, AttributeError) as e:
        raise TopupError(f"Its reply wasn't valid YAML ({e}); nothing was added.") from e
    caps = {
        t["id"]: int(t["max_level"]) if str(t.get("max_level") or "").isdigit() else 5
        for t in (repo.profile or {}).get("topics", [])
    }
    decisions = {d["id"]: d for d in (repo.profile or {}).get("decisions", [])}
    kept = []
    for q in written[: QUESTIONS + 2]:
        if not isinstance(q, dict):
            continue
        q = {
            **q,
            "topic_id": topic_id,
            "level": level,
            "import_key": f"app-{uuid.uuid4().hex[:10]}",
            **({"mode": TASK_MODE[task]} if task in TASK_MODE else {}),
        }
        if q.get("kind") not in TASK_KINDS[task]:
            result.rejected.append(f"{q.get('kind')}: not a kind written for this")
            continue
        check = ImportReport()
        row = repo_import.build_item(
            files,
            repo.id,
            q,
            f"bank/{TOPUP_FILE}",
            Grounding(code, check, f"bank/{TOPUP_FILE}"),
            caps,
            set(graph.topics),
            decisions,
        )
        if row is None:
            result.rejected += [f"{q.get('kind')}: {e.message}" for e in check.errors] or [f"{q.get('kind')}: failed"]
            continue
        kept.append(q)
    if kept:
        path = folder / "bank" / TOPUP_FILE
        existing = (yaml.safe_load(path.read_text(encoding="utf-8")) or {}) if path.exists() else {}
        existing["questions"] = [*(existing.get("questions") or []), *kept]
        path.write_text(yaml.safe_dump(existing, sort_keys=False, allow_unicode=True), encoding="utf-8", newline="\n")
        settings = get_settings()
        imported = repo_import.import_repo(db, folder, settings.curriculum_dir, settings.added_topics_path)
        result.added = imported.questions_added
        result.rejected += [str(e) for e in imported.errors if TOPUP_FILE in str(e)]
    return result
