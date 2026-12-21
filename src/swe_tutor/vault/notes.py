"""Render tutor data into vault notes that are worth coming back to.

What goes in, and why (see docs/ARCHITECTURE.md, "The vault"):
- Questions are written as self-tests: the question is visible and the answer is folded, so
  reviewing a note means retrieving, not rereading. Practice testing is one of the most
  effective study techniques; rereading and highlighting are among the least.
- Wrong answers get their own log (Mistakes), confident errors first: errors followed by
  corrective feedback are learned well, and confident ones best of all (hypercorrection).
- Your own explanations are kept prominently: explaining in your own words deepens learning.
- Progress is visible at a glance on the dashboard: monitoring progress helps reach goals.
- Nothing generic: level descriptions, empty sections and boilerplate are left out.

Note types: the dashboard, topics, lessons, core concepts, tracks, daily study logs, mistakes,
resources and projects. Topics link to their prerequisites, the topics they unlock and their
core concepts, so Obsidian's graph view is a map of what you know; status tags colour it.
"""

import functools
import json
import logging
import random
import re
from collections import Counter
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import frontmatter
import yaml
from sqlalchemy import func, select
from sqlalchemy.orm import Session, load_only, object_session, selectinload

from swe_tutor import scope
from swe_tutor.config import get_settings
from swe_tutor.curriculum import subjects
from swe_tutor.curriculum.concepts import Concept, concepts_by_topic, read_concepts
from swe_tutor.curriculum.subjects import LEVEL_TEMPLATES, SWE_ID, SWE_LEVELS
from swe_tutor.db.models import (
    Attempt,
    Catchup,
    ChatMessage,
    Explanation,
    Item,
    Lesson,
    Mastery,
    Project,
    Resource,
    ReviewUnit,
    StudySession,
    Topic,
    Track,
)
from swe_tutor.engine import hard, scheduler, stats
from swe_tutor.engine import mastery as mastery_mod
from swe_tutor.engine import notes as learner_notes
from swe_tutor.engine.frontier import compute_frontier
from swe_tutor.engine.graph import Graph, load_graph
from swe_tutor.llm import code_notes
from swe_tutor.vault import heatmap
from swe_tutor.vault.writer import MY_NOTES_HEADING, MY_NOTES_PLACEHOLDER, Vault, now_iso, quote, safe_filename

log = logging.getLogger(__name__)

LEVEL_NAMES = {1: "Recall", 2: "Explain", 3: "Apply", 4: "Analyse", 5: "Design"}
STATUS_LABEL = {"done": "at target", "learning": "learning", "to-learn": "to learn", "not-started": "not started"}
# The same colours as the graph view (see writer.GRAPH_GROUPS).
STATUS_ICON = {"done": "🟢", "learning": "🟡", "to-learn": "🔴", "not-started": "⚪"}
VERDICT_LABEL = {"correct": "Right", "partially_correct": "Partly right", "incorrect": "Wrong",
                 "dont_know": "Didn't know yet", "unfamiliar": "New to me"}
CONTEXT_LABEL = {"practice": "practice", "try_first": "try-first", "review": "review", "diagnostic": "diagnostic",
                 "remediation": "catch-up", "recall": "recall", "coding": "coding", "testout": "test out",
                 "retest": "re-test", "check": "lesson check"}
SESSION_LABEL = {"daily": "Daily session", "focus": "Focus session", "diagnostic": "Diagnostic",
                 "interview": "Interview drill", "custom": "Chosen session"}
RIGHT = mastery_mod.CORRECT_SCORE  # a score at or above this counts as right, as everywhere
MAX_CODE_LINES = 80
MAX_CHAT_CHARS = 2000
# A topic note should be scannable in a minute: every question still to get right, and a few
# recent right ones to re-test yourself on. The full history stays in the database.
OPEN_QUESTIONS_SHOWN = 6
RIGHT_QUESTIONS_SHOWN = 3
MISTAKES_SHOWN = 15
MISCONCEPTIONS_SHOWN = 5
# Misconceptions worded this alike (word overlap) are the same belief noted twice.
SAME_MISCONCEPTION = 0.3
ANSWER_CHARS = 600
FEEDBACK_CHARS = 600
TOPIC_QUESTIONS_SHOWN = 5


def get_vault() -> Vault:
    from swe_tutor.capabilities import caps
    from swe_tutor.vault.writer import NullVault

    settings = get_settings()
    return Vault(settings.vault_dir, settings.vault_git_dir) if caps()["vault"] else NullVault(settings.vault_dir)


def private_topics(db: Session) -> set[str]:
    """The topics of codebases marked private: the vault (synced to your phone through iCloud) keeps
    their structure and reasoning, never their questions, answers, lessons or code."""
    from swe_tutor.db.models import Repo

    tracks = [f"repo-{slug}" for slug in db.scalars(select(Repo.slug).where(Repo.private.is_(True)))]
    return set(db.scalars(select(Topic.id).where(Topic.track_id.in_(tracks)))) if tracks else set()


# ---------------------------------------------------------------- names & links


# Each subject is its own space, with a top-level folder of its own in the vault, named for it:
# its topics, lessons, tracks, concepts and day logs, and its own dashboard, Mistakes, Resources,
# curriculum map and study views. Projects, interviews and codebases are software engineering's.
# Note names stay unique across subjects (topic and concept names are), so plain [[links]] resolve;
# the notes every subject has one of (00 Dashboard, Mistakes, a day's log) are linked by full path.
HOME_REL = "00 Home.md"
DASHBOARD = "00 Dashboard"


@functools.lru_cache(maxsize=64)
def _folder_named(subject_id: str, _curriculum: str, _data: str) -> str:
    return safe_filename(subjects.find(subject_id).name) or subject_id


def subject_folder(subject_id: str | None) -> str:
    """The vault folder of a subject: its name, as a folder."""
    settings = get_settings()
    return _folder_named(subject_id or SWE_ID, str(settings.curriculum_dir), str(settings.data_dir))


def in_subject(subject_id: str | None, rel: str) -> str:
    return f"{subject_folder(subject_id)}/{rel}"


def subject_of_track(db: Session | None, track_id: str) -> str:
    track = db.get(Track, track_id) if db is not None else None
    return (track.subject_id if track is not None else None) or SWE_ID


def topic_subject(topic: Topic) -> str:
    return subject_of_track(object_session(topic), topic.track_id)


def topic_rel(topic: Topic) -> str:
    return in_subject(topic_subject(topic), f"Topics/{safe_filename(topic.name)}.md")


def track_rel(track: Track) -> str:
    return in_subject(track.subject_id, f"Tracks/{safe_filename(track.name)}.md")


def concept_rel(concept: Concept) -> str:
    return in_subject(concept.subject, f"Concepts/{safe_filename(concept.name)}.md")


def lesson_name(topic: Topic, level: int) -> str:
    return safe_filename(f"{topic.name} (L{level})")


def lesson_rel(topic: Topic, level: int) -> str:
    return in_subject(topic_subject(topic), f"Lessons/{lesson_name(topic, level)}.md")


def project_rel(project: Project) -> str:
    return in_subject(SWE_ID, f"Projects/{safe_filename(project.title)}.md")


def graph_subjects(graph: Graph) -> list[str]:
    """The subjects a graph shows, in a steady order (software engineering first)."""
    ids = {t.subject_id or SWE_ID for k, t in graph.tracks.items() if k not in graph.idle}
    return sorted(ids, key=lambda s: (s != SWE_ID, s))


def _each_subject[F: Callable[..., Any]](write: F) -> F:
    """For the notes every subject has its own of (the dashboard, Mistakes, the map, a day's log):
    `write(db, graph, ...)` for the graph's subject, under that subject's scope (its streak, time
    and sessions are its own); for each subject in turn when the graph spans several (work with no
    subject scope: a sync, the phone's catch-up). Returns the sum of what each returned, if numbers."""

    @functools.wraps(write)
    def run(db: Session, graph: Graph, *args: Any, **kwargs: Any) -> Any:
        if (sid := graph.studying()) is not None:
            with scope.use(sid):
                return write(db, graph, *args, **kwargs)
        total = 0
        for sid in graph_subjects(graph):
            with scope.use(sid):
                total += write(db, load_graph(db, subject=sid).shown(), *args, **kwargs) or 0
        return total

    return run  # type: ignore[return-value]


def link(topic: Topic) -> str:
    return f"[[{safe_filename(topic.name)}]]"


def concept_link(concept: Concept) -> str:
    return f"[[{safe_filename(concept.name)}]]"


def aliased(target: str, text: str, in_table: bool = False) -> str:
    """[[target|text]]. Inside a table the pipe must be escaped, or it starts a new column."""
    return f"[[{target}{'\\|' if in_table else '|'}{text}]]"


def ordered_tracks(graph: Graph, track_ids: Iterable[str] | None = None) -> list[Track]:
    """Tracks in learning order. Tracks can share an order (frontend and javascript do): the id
    breaks the tie, so a note lists them the same way every time instead of being rewritten."""
    tracks = graph.tracks.values() if track_ids is None else [graph.tracks[t] for t in set(track_ids)]
    return sorted(tracks, key=lambda t: (t.order_index, t.id))


def track_link(track: Track, in_table: bool = False) -> str:
    return aliased(track_rel(track)[:-3], track.name, in_table)


def _concepts() -> tuple[list[Concept], dict[str, list[Concept]]]:
    settings = get_settings()
    concepts = read_concepts(settings.curriculum_dir, settings.added_topics_path)
    return concepts, concepts_by_topic(concepts)


# ---------------------------------------------------------------- small formatting helpers


def bar(fraction: float, width: int = 10) -> str:
    filled = round(max(0.0, min(1.0, fraction)) * width)
    return "▰" * filled + "▱" * (width - filled)


def day_label(dt: datetime) -> str:
    d = scheduler._as_utc(dt).astimezone()
    return f"{d:%a} {d.day} {d:%b}"


def ago(dt: datetime, now: datetime) -> str:
    days = (now.astimezone().date() - scheduler._as_utc(dt).astimezone().date()).days
    if days <= 0:
        return "today"
    if days == 1:
        return "yesterday"
    return f"{days} days ago"


def until(dt: datetime, now: datetime) -> str:
    days = (scheduler._as_utc(dt).astimezone().date() - now.astimezone().date()).days
    return "today" if days <= 0 else "tomorrow" if days == 1 else f"in {days} days"


def duration(minutes: int) -> str:
    return f"{minutes} min" if minutes < 60 else f"{minutes // 60} h {minutes % 60:02d} min"


def gist(text: str, limit: int = 90) -> str:
    """The first meaningful line of a question, as plain text, for one-line lists."""
    for line in text.splitlines():
        line = line.strip().lstrip("#>").strip()
        if line and not line.startswith(("```", "~~~")):
            plain = " ".join(line.replace("**", "").replace("`", "").split())
            if len(plain) <= limit:
                return plain
            cut = plain[: limit - 1]
            if cut.count("$") % 2:  # never cut inside $maths$: it would break the rendering
                cut = cut[: cut.rfind("$")]
            return cut.rstrip(" ,;:") + "…"
    return "(question)"


def _clip(text: str, limit: int = MAX_CHAT_CHARS) -> str:
    text = text.strip()
    return text if len(text) <= limit else text[:limit] + " …"


def _fence(code: str, lang: str = "python") -> str:
    lines = code.rstrip().splitlines()
    if len(lines) > MAX_CODE_LINES:
        lines = lines[:MAX_CODE_LINES] + ["# ... (truncated)"]
    return f"```{lang}\n" + "\n".join(lines) + "\n```"


def callout(kind: str, title: str, body: str, folded: bool = True) -> str:
    """An Obsidian callout; folded ones show only their title until clicked."""
    head = f"> [!{kind}]{'-' if folded else ''} {title}"
    return head + ("\n" + quote(body) if body.strip() else "")


def _level_text(topic: Topic, level: int) -> str:
    """What a level means for this topic, without the 'Recall: ' style prefix; "" when the
    curriculum only has the generic wording (which says nothing about this topic)."""
    text = topic.levels.get(str(level), "").strip()
    if any(level in t and text == t[level].format(name=topic.name) for t in (SWE_LEVELS, *LEVEL_TEMPLATES.values())):
        return ""
    name = LEVEL_NAMES.get(level, "")
    return text[len(name) + 1:].strip() if text.lower().startswith(name.lower() + ":") else text


# ---------------------------------------------------------------- status


def status_of(levels: dict[int, Mastery], target: int) -> tuple[str, int]:
    """(status, edge): done / learning / to-learn (only failed or "don't know" so far) / not-started."""
    edge = mastery_mod.edge_level(levels)
    if edge >= target:
        return "done", edge
    seen = [m for m in levels.values() if mastery_mod.evidence(m) > 0]
    if edge > 0 or any(mastery_mod.mean(m) >= 0.5 for m in seen):
        return "learning", edge
    if seen:
        return "to-learn", edge
    return "not-started", edge


def topic_statuses(db: Session, graph: Graph) -> dict[str, tuple[str, int]]:
    by_topic: dict[str, dict[int, Mastery]] = {}
    for (tid, level), m in mastery_mod.mastery_map(db).items():
        by_topic.setdefault(tid, {})[level] = m
    return {tid: status_of(by_topic.get(tid, {}), t.target_level) for tid, t in graph.topics.items()}


def concept_status(concept: Concept, statuses: dict[str, tuple[str, int]]) -> str:
    states = [statuses.get(t, ("not-started", 0))[0] for t in concept.topics]
    if states and all(s == "done" for s in states):
        return "done"
    if any(s in ("done", "learning") for s in states):
        return "learning"
    if any(s == "to-learn" for s in states):
        return "to-learn"
    return "not-started"


def _depth(edge: int, target: int) -> str:
    return f"{bar(edge / target, target)} L{edge} of {target}"


# ---------------------------------------------------------------- questions as self-tests


# Maths once written as Python lists ("A = [[1, 2], [3, 4]]"), shown as maths. New questions are
# written in LaTeX; this converts older ones (the app does the same: components/math/notation.ts).
_KEEP = re.compile(r"(```[\s\S]*?```|`[^`\n]*`|\$\$[\s\S]*?\$\$|\$[^$\n]+\$)")
_MATRIX = re.compile(r"\[\s*\[[^\[\]]*\](?:\s*,\s*\[[^\[\]]*\])*\s*\]")
_ENTRY = re.compile(r"[-+−]?[\w.^/]+")


def _matrix_latex(m: re.Match) -> str:
    rows = [[e.strip() for e in r.split(",")] for r in re.findall(r"\[([^\[\]]*)\]", m.group(0))]
    width = len(rows[0])
    if not width or any(len(r) != width or not all(_ENTRY.fullmatch(e) for e in r) for r in rows):
        return m.group(0)
    return "$\\begin{pmatrix} " + " \\\\ ".join(" & ".join(r) for r in rows) + " \\end{pmatrix}$"


def latex_matrices(text: str) -> str:
    """`[[1, 2], [3, 4]]` as a LaTeX matrix, outside code and existing maths. Lists of anything
    but plain numbers and names (strings, calls) are left alone."""
    return "".join(part if i % 2 else _MATRIX.sub(_matrix_latex, part) for i, part in enumerate(_KEEP.split(text)))


def _maths(item: Item) -> bool:
    db = object_session(item)
    topic = db.get(Topic, item.topic_id) if db is not None else None
    return topic is not None and subjects.is_maths(topic.track_id)


def _question_md(item: Item) -> str:
    """The question as asked, including what's needed to answer it (choices, lines, starter)."""
    md = _question_parts(item)
    return latex_matrices(md) if _maths(item) else md


def _question_parts(item: Item) -> str:
    parts = [_clip(item.prompt, 2500)]
    if item.kind in ("mcq", "two_tier"):
        parts.append("\n".join(f"{chr(65 + i)}. {c}" for i, c in enumerate(item.data.get("choices", []))))
    if item.kind == "two_tier":
        # Lettered, as in the app.
        parts.append("_Why?_\n" + "\n".join(f"{chr(65 + i)}. {r}" for i, r in enumerate(item.data.get("reasons", []))))
    elif item.kind == "contrast":
        parts.append("_Which fits:_ " + " · ".join(item.data.get("choices", [])))
        parts.append("\n".join(f"{i + 1}. {c['text']}" for i, c in enumerate(item.data.get("contrast_cases", []))))
    elif item.kind == "parsons":
        lines = list(item.data.get("lines", []))
        random.Random(item.id).shuffle(lines)
        parts.append("_Put these lines in order:_\n" + _fence("\n".join(lines)))
    elif item.kind in ("code", "modify", "fix", "delegate") and item.data.get("starter_code"):
        parts.append(_fence(item.data["starter_code"]))
    elif item.kind == "planted_bug":
        from swe_tutor.llm.grade import bug_code

        parts.append("_Which line was changed?_\n" + bug_code(item))
    elif item.kind == "prompt":
        examples = [c for c in item.data.get("cases", []) if c.get("visible")]
        if examples:
            def cell(text: str, limit: int) -> str:
                return " ".join(text.split())[:limit].replace("|", "\\|")
            parts.append("| Input | Expected |\n|---|---|\n" + "\n".join(
                f"| {cell(c['input'], 200)} | {cell(c['expected'], 120)} |" for c in examples))
    return "\n\n".join(parts)


def _right_answer_md(item: Item) -> str:
    """The right answer and why: the folded half of a self-test question."""
    md = _right_answer_parts(item)
    return latex_matrices(md) if _maths(item) else md


def _right_answer_parts(item: Item) -> str:
    d = item.data
    parts = []
    if item.kind in ("mcq", "two_tier"):
        choices, i = d.get("choices", []), d.get("answer_index", -1)
        if 0 <= i < len(choices):
            parts.append(f"**{chr(65 + i)}.** {choices[i]}")
        reasons, r = d.get("reasons", []), d.get("reason_index", -1)
        if item.kind == "two_tier" and 0 <= r < len(reasons):
            parts.append(f"**Because ({chr(65 + r)}):** {reasons[r]}")
    elif item.kind in ("predict_output", "numeric"):
        parts.append(_fence(d.get("expected_output", ""), "text"))
    elif item.kind == "contrast":
        labels = d.get("choices", [])
        parts.append("\n".join(f"{i + 1}. **{labels[c['answer_index']]}**" + (f": {c['why']}" if c.get("why") else "")
                               for i, c in enumerate(d.get("contrast_cases", [])) if 0 <= c["answer_index"] < len(labels)))
    elif item.kind == "parsons":
        parts.append(_fence("\n".join(d.get("lines", [])), d.get("language") or "python"))
    elif d.get("reference_answer"):
        ref = d["reference_answer"]
        lang = {"shell": "bash", "sql": "sql"}.get(item.kind, d.get("language") or "python")
        parts.append(_fence(ref, lang) if item.kind in ("code", "modify", "fix", "shell", "sql") and "```" not in ref
                     else _clip(ref, 4000))
    if d.get("rubric") and item.kind in ("short", "scenario", "design", "review_diff", "critique", "argue"):
        parts.append("**Key points:**\n" + "\n".join(f"- {r}" for r in d["rubric"]))
    if d.get("explanation"):
        parts.append(f"**Why:** {_clip(d['explanation'], 1500)}")
    return "\n\n".join(parts)


def _your_answer_md(item: Item, a: Attempt) -> str:
    """What the learner answered, and the tutor's feedback on it."""
    if a.dont_know:
        return "_You said you didn't know yet._"
    r, parts = a.response, []
    if item.kind in ("mcq", "two_tier"):
        choices, choice = item.data.get("choices", []), r.get("choice")
        if isinstance(choice, int) and 0 <= choice < len(choices):
            parts.append(f"**{chr(65 + choice)}.** {choices[choice]}")
        reasons, reason = item.data.get("reasons", []), r.get("reason")
        if item.kind == "two_tier" and isinstance(reason, int) and 0 <= reason < len(reasons):
            parts.append(f"**Because ({reason + 1}):** {reasons[reason]}")
    elif item.kind == "predict_output":
        parts.append(_fence(r.get("output", ""), "text"))
    elif item.kind == "contrast":
        labels = item.data.get("choices", [])
        parts.append("\n".join(f"{i + 1}. {labels[x] if isinstance(x, int) and 0 <= x < len(labels) else '(none)'}"
                               for i, x in enumerate(r.get("answers") or [])))
    elif item.kind in ("code", "modify", "fix"):
        parts.append(f"{a.feedback.get('passed', 0)}/{a.feedback.get('total', 0)} tests passed\n\n{_fence(r.get('code', ''))}")
        if a.feedback.get("error"):
            parts.append(f"**Error:** {_clip(a.feedback['error'], 600)}")
    elif item.kind == "parsons":
        parts.append(_fence("\n".join(r.get("lines", []))))
    elif item.kind in ("prompt", "delegate"):
        what = "test cases" if item.kind == "prompt" else "tests (the agent's code)"
        parts.append(f"{a.feedback.get('passed', 0)}/{a.feedback.get('total', 0)} {what} passed\n\n"
                     + _fence(r.get("text", ""), "text"))
    else:
        parts.append(_clip(r.get("text", ""), ANSWER_CHARS) or "_(blank)_")
    if a.feedback.get("feedback"):
        parts.append(f"**Feedback:** {_clip(a.feedback['feedback'], FEEDBACK_CHARS)}")
    return "\n\n".join(parts)


def _source_md(source: Resource | None) -> str:
    return f"on [{source.title}]({source.url})" if source is not None else ""


def _self_test(item: Item, history: list[Attempt], chat: list[ChatMessage], source: Resource | None = None,
               caught_up: str = "") -> str:
    """One question for review: the question visible, the answer folded. `history` is newest
    first. Your answer and its feedback are kept only while it's still to get right; earlier
    tries are one line."""
    latest = history[0]
    right = latest.score >= RIGHT
    verdict = VERDICT_LABEL.get("unfamiliar" if latest.feedback.get("unfamiliar") else latest.feedback.get("verdict", ""),
                                "Right" if right else "Wrong")
    meta = [f"L{item.level} {LEVEL_NAMES.get(item.level, '')}", day_label(latest.created_at)]
    if source is not None:
        meta.append(_source_md(source))
    if not right and (latest.confidence or 0) >= 3:
        meta.append("⚠️ you were sure")
    icon = "✅" if right else "🧩" if latest.feedback.get("unfamiliar") else "❌"
    parts = [f"**{icon} {verdict}** · " + " · ".join(meta)]
    if len(history) > 1:
        earlier = history[1:]
        last_right = next((a for a in earlier if a.score >= RIGHT), None)
        parts.append(f"_{len(earlier)} earlier {'try' if len(earlier) == 1 else 'tries'}"
                     + (f", last right {day_label(last_right.created_at)}" if last_right else ", none right") + "_")
    if caught_up:
        parts.append(f"_Caught up via {caught_up} first._")
    parts.append(_question_md(item))
    if not right:
        parts.append(callout("failure", "Your answer", _your_answer_md(item, latest)))
    parts.append(callout("success", "Answer", _right_answer_md(item)))
    if chat:
        parts.append(f"_You talked it through with the tutor ({len(chat)} messages): the conversation is in the app._")
    return "\n\n".join(parts)


def _caught_up_topics(c: Catchup) -> list[str]:
    """The topics a catch-up taught (not the question or lesson part it went back to)."""
    return [st["topic_id"] for st in c.steps if st["type"] != "retry" and not st.get("revisit") and not st.get("waiting")]


def catchup_part_name(lesson: Lesson | None, part: int | None) -> str:
    from swe_tutor.engine.catchup import part_name

    return part_name(lesson, part)


def _lesson_catchups_md(db: Session, graph: Graph, topic_id: str) -> list[str]:
    """Lesson parts that were new to you, and the topics caught up on for them."""
    rows = []
    for c in db.scalars(select(Catchup).where(Catchup.topic_id == topic_id, Catchup.lesson_id.is_not(None))
                        .order_by(Catchup.created_at)):
        lesson = db.get(Lesson, c.lesson_id)
        topics = [graph.topics[t] for t in dict.fromkeys(_caught_up_topics(c)) if t in graph.topics]
        if lesson is None or not topics:
            continue
        where = f"Part {c.part + 1} ({catchup_part_name(lesson, c.part)})" if c.part is not None else "The lesson"
        rows.append(f"- **L{lesson.level}** · {where} was new to you: caught up on {', '.join(link(t) for t in topics)}")
    return ["", "## 🧩 New to me in its lessons", *rows] if rows else []


def _caught_up_links(db: Session, graph: Graph, attempt_ids: list[int]) -> dict[int, str]:
    """{attempt id: links to the topics its catch-up taught} for "New to me" answers."""
    out = {}
    for c in db.scalars(select(Catchup).where(Catchup.attempt_id.in_(attempt_ids))):
        topics = dict.fromkeys(t for t in _caught_up_topics(c) if t in graph.topics)
        out[c.attempt_id] = ", ".join(link(graph.topics[t]) for t in topics)
    return out


def _chats(db: Session, threads: list[str]) -> dict[str, list[ChatMessage]]:
    out: dict[str, list[ChatMessage]] = {}
    if not threads:
        return out
    for m in db.scalars(select(ChatMessage).where(ChatMessage.thread.in_(threads)).order_by(ChatMessage.created_at)):
        out.setdefault(m.thread, []).append(m)
    return out


def _topic_qa(chat: list[ChatMessage]) -> str:
    """Question/answer pairs from the topic's Ask-the-tutor thread, newest last."""
    pairs, question = [], None
    for m in chat:
        if m.role == "user":
            question = m
        elif question is not None:
            title = " ".join(question.content.split())[:120]
            pairs.append(callout("question", title, f"{_clip(m.content, 1000)}\n\n_{day_label(m.created_at)}_"))
            question = None
    return "\n\n".join(pairs[-TOPIC_QUESTIONS_SHOWN:])


# ---------------------------------------------------------------- mistakes


@dataclass
class Mistake:
    attempt: Attempt  # from find_mistakes, only its light columns: see with_content
    fixed_at: datetime | None  # when that topic's level was next answered right
    misconceptions: list[str] | None = None  # None: read them from the answer's feedback

    @property
    def beliefs(self) -> list[str]:
        if self.misconceptions is not None:
            return self.misconceptions
        return self.attempt.feedback.get("misconceptions", [])


# What find_mistakes reads of every answer: never its text or the question's. They're read only for
# the few mistakes a note shows (with_content), as every answer's would be megabytes from the shared
# database on each refresh (Supabase meters it: docs/PHONE.md "Egress").
_MISTAKE_COLUMNS = (Attempt.id, Attempt.item_id, Attempt.created_at, Attempt.score, Attempt.dont_know,
                    Attempt.context, Attempt.confidence, Attempt.discounted)


def find_mistakes(db: Session, topic_id: str | None = None) -> list[Mistake]:
    """Wrong and partly right answers, newest first. "Don't know" in a diagnostic isn't a mistake:
    it only says the topic is still ahead. Their answers carry only light columns (the rest loads
    when read; with_content loads it for a list in one query)."""
    # Interview answers are kept in their application's note (Interviews/), with the exchange.
    stmt = (select(Attempt, Attempt.feedback["unfamiliar"].as_boolean(), Attempt.feedback["misconceptions"])
            .join(Item).where(Attempt.discounted.is_(False), Item.application_id.is_(None))
            .options(load_only(*_MISTAKE_COLUMNS), selectinload(Attempt.item).load_only(Item.id, Item.topic_id, Item.level))
            .order_by(Attempt.created_at, Attempt.id))
    if topic_id is not None:
        stmt = stmt.where(Item.topic_id == topic_id)
    rows = list(db.execute(stmt))
    hidden = private_topics(db)  # a private codebase's answers stay in the app
    rows = [r for r in rows if r[0].item.topic_id not in hidden] if hidden else rows
    rights: dict[tuple[str, int], list[datetime]] = {}
    for a, _, _ in rows:
        if a.score >= RIGHT:
            rights.setdefault((a.item.topic_id, a.item.level), []).append(a.created_at)
    out = []
    for a, unfamiliar, beliefs in rows:
        if a.score >= RIGHT or (a.dont_know and a.context == "diagnostic") or unfamiliar or a.context == "pretest":
            continue  # a diagnostic "don't know", "New to me" or a question before the lesson: a gap, not a mistake
        later = [t for t in rights.get((a.item.topic_id, a.item.level), []) if t > a.created_at]
        out.append(Mistake(a, min(later) if later else None, list(beliefs or [])))
    return out[::-1]


def with_content(db: Session, mistakes: list[Mistake]) -> list[Mistake]:
    """Load the answers' and questions' text for these mistakes (the ones a note shows), in one query."""
    ids = [m.attempt.id for m in mistakes]
    if ids:
        list(db.scalars(select(Attempt).where(Attempt.id.in_(ids)).options(selectinload(Attempt.item))
                        .execution_options(populate_existing=True)))
    return mistakes


def current_misconceptions(mistakes: list[Mistake]) -> tuple[list[tuple[str, str]], list[tuple[str, str]]]:
    """(still to fix, put right) misconceptions as (text, topic id), newest first, with
    near-duplicates merged. One is put right once that topic's level is answered right since."""
    from swe_tutor.llm.generate import _words, similarity

    def merged(rows: list[tuple[str, str]], seen: list[set[str]]) -> list[tuple[str, str]]:
        kept = []
        for text, topic_id in rows:
            words = _words(text)
            if not any(similarity(words, w) >= SAME_MISCONCEPTION for w in seen):
                kept.append((text, topic_id))
                seen.append(words)
        return kept

    still = [(mc, m.attempt.item.topic_id) for m in mistakes if m.fixed_at is None for mc in m.beliefs]
    fixed = [(mc, m.attempt.item.topic_id) for m in mistakes if m.fixed_at is not None for mc in m.beliefs]
    seen: list[set[str]] = []
    still = merged(still, seen)
    return still, merged(fixed, seen)  # a belief still showing elsewhere isn't put right


def _mistake_entry(db: Session, m: Mistake) -> str:
    a, item = m.attempt, m.attempt.item
    meta = [f"L{item.level} {LEVEL_NAMES.get(item.level, '')}", day_label(a.created_at), CONTEXT_LABEL.get(a.context, a.context)]
    if item.resource_id:
        meta.append(_source_md(db.get(Resource, item.resource_id)))
    if (a.confidence or 0) >= 3:
        meta.append("⚠️ you were sure")
    return "\n\n".join([
        f"_{' · '.join(meta)}_",
        _question_md(item),
        callout("failure", "Your answer", _your_answer_md(item, a)),
        callout("success", "Answer", _right_answer_md(item)),
    ])


MISTAKES_TEMPLATE = "{{mistakes}}\n\n" + MY_NOTES_HEADING + "\n" + MY_NOTES_PLACEHOLDER + "\n"


@_each_subject
def write_mistakes_note(db: Session, graph: Graph, vault: Vault | None = None) -> None:
    """The mistakes still to fix, as self-tests grouped by topic (topics with a confident mistake
    first). Fixed ones are counted per topic; their questions stay on the topic notes."""
    vault = vault or get_vault()
    mistakes = [m for m in find_mistakes(db) if m.attempt.item.topic_id in graph.topics]
    open_ = [m for m in mistakes if m.fixed_at is None]
    fixed = [m for m in mistakes if m.fixed_at is not None]
    sure = [m for m in open_ if (m.attempt.confidence or 0) >= 3]
    lines = [
        callout("tip", "How to use this page", (
            "Read each question and answer it in your head or on paper **before** opening the answer. "
            "Mistakes you were sure about come first: feedback corrects those best. A mistake leaves this page "
            "once you answer that topic at that level correctly."), folded=False),
        "",
        f"**{len(open_)} to fix** · {len(sure)} you were sure about · {len(fixed)} fixed so far",
    ]
    still, _ = current_misconceptions(mistakes)
    if still:
        lines += ["", "## Patterns to watch", "Wrong beliefs in answers you haven't put right yet:", ""]
        lines += [f"- {mc} ({link(graph.topics[t])})" for mc, t in still]
    lines += ["", "## To fix"]
    if open_:
        by_topic: dict[str, list[Mistake]] = {}
        for m in sorted(open_, key=lambda m: (m.attempt.confidence or 0) < 3):
            by_topic.setdefault(m.attempt.item.topic_id, []).append(m)
        shown = 0
        listed: list[Mistake] = []
        for ms in by_topic.values():
            listed += ms[:MISTAKES_SHOWN - len(listed)]
        with_content(db, listed)
        for topic_id, ms in by_topic.items():
            if shown >= MISTAKES_SHOWN:
                break
            lines += ["", f"### {link(graph.topics[topic_id])} ({len(ms)})", ""]
            lines.append("\n\n---\n\n".join(_mistake_entry(db, m) for m in ms[:MISTAKES_SHOWN - shown]))
            shown += min(len(ms), MISTAKES_SHOWN - shown)
        if len(open_) > shown:
            lines += ["", f"_…and {len(open_) - shown} more, on their topic notes._"]
    else:
        lines += ["", "_Nothing to fix right now. Wrong answers land here with the right answer, so you can learn from them._"]
    if fixed:
        per_topic = Counter(m.attempt.item.topic_id for m in fixed)
        rows = [f"- {link(graph.topics[t])}: {n}" for t, n in per_topic.most_common()]
        lines += ["", "## Fixed", "", callout("check", f"{len(fixed)} fixed, by topic", "\n".join(rows))]
    vault.write_note(in_subject(graph.studying(), "Mistakes.md"), {"tags": ["swe-tutor"], "cssclasses": ["swe-mistakes"], "updated": now_iso(),
                                   "open_mistakes": len(open_)},
                     MISTAKES_TEMPLATE, {"mistakes": "\n".join(lines)})


# ---------------------------------------------------------------- topic notes


# Obsidian shows a note's file name as its title, so the notes named for what they hold have no H1
# (it showed the title twice). Lessons, the dashboard and study logs keep theirs, and the notes
# snippet hides the file name there instead (obsidian.NOTES_CSS).
TOPIC_TEMPLATE = "{{topic}}\n\n" + MY_NOTES_HEADING + "\n" + MY_NOTES_PLACEHOLDER + "\n"


def _latest_per_level(lessons: list[Lesson]) -> list[Lesson]:
    latest: dict[int, Lesson] = {}
    for les in lessons:
        if les.level not in latest or les.created_at > latest[les.level].created_at:
            latest[les.level] = les
    return [latest[k] for k in sorted(latest)]


def _levels_table(topic: Topic, levels: dict[int, Mastery], units: dict[int, ReviewUnit] | None = None,
                  slower: dict[int, str] | None = None) -> list[str]:
    """Mastery per level, up to the target (and beyond it only where there's evidence). ✅ a
    learned level that has passed a spaced review; ☑️ learned, its first review still to come; 🐢 a
    level taking it slower (engine/hard.py; `slower`: level -> why)."""
    units, slower = units or {}, slower or {}
    top = max([topic.target_level] + [lvl for lvl, m in levels.items() if mastery_mod.evidence(m) > 0])
    rows = ["| Level | | Mastery |", "|---|:-:|---|"]
    pending = []
    for lvl in range(1, top + 1):
        m = levels.get(lvl)
        p = mastery_mod.mean(m) if m is not None and mastery_mod.evidence(m) > 0 else None
        name = f"L{lvl} {LEVEL_NAMES[lvl]}" + (" 🎯" if lvl == topic.target_level else "")
        shown = f"{bar(p, 8)} {p:.0%}" if p is not None else "–"
        mark = "🐢" if lvl in slower else ""
        if mastery_mod.is_mastered(m):
            mark = "✅" if scheduler.confirmed(units.get(lvl)) else "☑️"
            if mark == "☑️" and lvl in units:
                due = units[lvl].due.astimezone()
                pending.append(f"L{lvl} on {due.day} {due:%b}")  # not %-d: Windows has no %-d
        rows.append(f"| {name} | {mark} | {shown} |")
    if pending:
        rows += ["", f"☑️ learned, not yet confirmed: first spaced review {', '.join(pending)}."]
    if slower:
        why = "; ".join(f"L{lvl}: {reason}" for lvl, reason in sorted(slower.items()))
        rows += ["", f"🐢 taking it slower ({why}): re-taught after one bad day, in smaller steps, and learned once "
                     "it's right again on a later day."]
    return rows


def _aliases(topic: Topic) -> list[str]:
    """Other names Obsidian's quick switcher and link suggestions find the note by: its key terms
    ("MLE", "p-value") and id. Long phrases are left out: an alias is something you'd type."""
    def distinctive(term: str) -> bool:  # "p-value", "MLE", "least squares"; not "return" or "def"
        return any(c in term for c in " -_0123456789") or term != term.lower() or len(term) >= 8

    names = [k for k in topic.key_concepts if len(k) <= 40 and k.lower() != topic.name.lower() and distinctive(k)]
    return list(dict.fromkeys([*names, topic.id]))


# Node radius in Extended Graph's graph (it reads graph_size; its default is 100): topics grow with how
# many topics build on them, so the curriculum's backbone stands out; tracks are the biggest hubs.
TRACK_GRAPH_SIZE = 200


def topic_graph_size(unlocks: int) -> int:
    return 90 + 20 * min(unlocks, 6)


def write_topic_note(db: Session, graph: Graph, topic_id: str, vault: Vault | None = None) -> None:
    vault = vault or get_vault()
    topic = graph.topics[topic_id]
    track = graph.tracks[topic.track_id]
    private = topic.track_id.startswith("repo-") and topic_id in private_topics(db)
    levels = {m.level: m for m in db.scalars(select(Mastery).where(Mastery.topic_id == topic_id))}
    status, edge = status_of(levels, topic.target_level)
    _, by_topic = _concepts()
    core = by_topic.get(topic_id, [])
    prereqs = [graph.topics[e.prereq_id] for e in graph.prereqs.get(topic_id, [])]
    unlocks = [graph.topics[e.topic_id] for e in graph.dependents.get(topic_id, [])]
    attempts = list(db.scalars(
        select(Attempt).join(Item).where(Item.topic_id == topic_id, Attempt.discounted.is_(False),
                                         Item.application_id.is_(None))
        .order_by(Attempt.created_at.desc()).limit(200)
    ))
    studied = stats.studied_lessons(db)
    lessons = [les for les in _latest_per_level(list(db.scalars(select(Lesson).where(Lesson.topic_id == topic_id))))
               if (topic_id, les.level) in studied]
    explanation = db.scalars(
        select(Explanation).where(Explanation.topic_id == topic_id).order_by(Explanation.created_at.desc())
    ).first()
    resources = list(db.scalars(select(Resource).where(Resource.topic_id == topic_id).order_by(Resource.created_at)))
    qa = _topic_qa(_chats(db, [f"topic:{topic_id}"]).get(f"topic:{topic_id}", []))
    started = status != "not-started" or bool(attempts)
    scored_all = attempts
    if private:
        # A private codebase: where you are, never its questions, your answers or its lessons' code.
        attempts, lessons, explanation, qa = [], [], None, ""

    out = [
        f"> {topic.summary}",
        "",
        f"{STATUS_ICON[status]} **{STATUS_LABEL[status].capitalize()}** · {track_link(track)} · "
        f"depth {_depth(edge, topic.target_level)}",
    ]
    if started:
        units = {u.level: u for u in db.scalars(select(ReviewUnit).where(ReviewUnit.topic_id == topic_id))}
        slower = {lvl: h.reason for (_, lvl), h in hard.levels(db, topic_id).items()}
        out += ["", *_levels_table(topic, levels, units, slower)]
    if edge < topic.target_level and _level_text(topic, edge + 1):
        out += ["", f"**Next, L{edge + 1} {LEVEL_NAMES[edge + 1]}:** {_level_text(topic, edge + 1)}"]
    out += [
        "",
        f"**Builds on:** {' · '.join(link(p) for p in prereqs) or 'nothing (a starting point)'}  ",
        f"**Unlocks:** {' · '.join(link(u) for u in unlocks) or 'nothing yet'}  ",
        f"**Core concepts:** {' · '.join(concept_link(c) for c in core) or '–'}  ",
        f"**Key terms:** {' · '.join(topic.key_concepts) or '–'}",
    ]

    if private:
        out += ["", "_A private codebase: its questions, your answers and its lessons stay in the app._"]
    fix_notes = [] if private else learner_notes.notes_for(db, topic_id)
    if fix_notes:
        out += ["", "## 📝 My fix notes", "_In your own words, mostly written after a mistake. Edit them in the app._"]
        for lvl in sorted({n.level for n in fix_notes}):
            out += ["", f"**L{lvl} {LEVEL_NAMES.get(lvl, '')}**"]
            for n in (n for n in fix_notes if n.level == lvl):
                checked = n.check or {}
                mark = "" if not checked else (" ✓" if checked.get("ok") else " ⚠️")
                out += ["", f"{n.text.strip()}{mark}"]
                if checked and not checked.get("ok") and checked.get("comment"):
                    out += ["", callout("warning", "The tutor's check", checked["comment"], folded=False)]
                source = db.get(Item, n.item_id) if n.item_id else None
                meta = f"_{day_label(n.created_at)}" + (f" · from a lesson part: {n.part}" if n.part else "") + "_"
                out += ["", callout("question", "The question it came from", source.prompt) if source else meta]
                if source:
                    out += ["", meta]

    mistakes = find_mistakes(db, topic_id)
    still, put_right = current_misconceptions(mistakes) if not private else ([], [])
    if still:
        out += ["", callout("warning", "Misconceptions to fix",
                            "\n".join(f"- {mc}" for mc, _ in still[:MISCONCEPTIONS_SHOWN]), folded=False)]
    if put_right:
        out += ["", callout("check", f"Put right ({len(put_right)})", "\n".join(f"- ~~{mc}~~" for mc, _ in put_right))]

    # What the lessons boiled down to: the page to reread before a review.
    takeaways = [(les.level, t) for les in lessons for t in les.content.get("key_takeaways", [])]
    if takeaways:
        out += ["", "## Key takeaways"]
        for lvl in sorted({lvl for lvl, _ in takeaways}):
            out += ["", f"**L{lvl} {LEVEL_NAMES.get(lvl, '')}** · {aliased(lesson_name(topic, lvl), 'lesson')}"]
            out += [f"- {t}" for level, t in takeaways if level == lvl]
    if not private:
        out += _lesson_catchups_md(db, graph, topic_id)

    if attempts:
        by_item: dict[int, list[Attempt]] = {}
        for a in attempts:
            by_item.setdefault(a.item_id, []).append(a)
        histories = list(by_item.values())  # most recently answered first
        # Still a mistake: wrong, and that level not answered right since (as on the Mistakes page).
        open_items = {m.attempt.item_id for m in mistakes if m.fixed_at is None}
        to_fix = sorted((h for h in histories if h[0].item_id in open_items and h[0].score < RIGHT),
                        key=lambda h: (h[0].confidence or 0) < 3)
        shown = to_fix[:OPEN_QUESTIONS_SHOWN] + [h for h in histories if h not in to_fix][:RIGHT_QUESTIONS_SHOWN]
        hidden = len(histories) - len(shown)
        chats = _chats(db, [f"item:{h[0].item_id}" for h in shown])
        sources = {r.id: r for r in resources}
        caught_up = _caught_up_links(db, graph, [a.id for h in shown for a in h])
        out += ["", "## Practice questions",
                "_Answer each one before you open its answer. Your open mistakes come first, then a few recent ones._"
                + (f" _{hidden} older ones are in the app._" if hidden > 0 else ""),
                "", "\n\n---\n\n".join(
                    _self_test(h[0].item, h, chats.get(f"item:{h[0].item_id}", []), sources.get(h[0].item.resource_id),
                               next((caught_up[a.id] for a in h if a.id in caught_up), ""))
                    for h in shown)]

    if explanation is not None:
        follow_up = explanation.feedback.get("feedback", "")
        out += ["", "## My explanation", explanation.text.strip(), "",
                f"_Written {day_label(explanation.created_at)} for L{explanation.level} · scored {explanation.score:.0%}_"]
        if follow_up:
            out += ["", callout("note", "Tutor's follow-up", follow_up)]
    elif started:
        out += ["", "## My explanation",
                "_Not written yet. Once you master L2, the tutor asks you to explain this topic in your own words, "
                "and your explanation is saved here._"]

    if lessons:
        out += ["", "## Lessons", *(
            f"- {aliased(lesson_name(topic, les.level), f'L{les.level} {LEVEL_NAMES.get(les.level, "")}: {les.content.get("title", topic.name)}')}"
            for les in lessons)]

    if resources:
        out += ["", "## Resources"]
        for r in resources:
            mins = f" · ~{r.est_minutes} min" if r.est_minutes else ""
            out.append(f"- [{'x' if r.status == 'done' else ' '}] [{r.title}]({r.url}) · {r.kind}{mins}")

    if qa:
        out += ["", "## Questions you asked the tutor", qa]

    scored = [a for a in scored_all if a.context not in ("pretest", "diagnostic") and not a.feedback.get("unfamiliar")]
    due = [u.due for u in db.scalars(select(ReviewUnit).where(ReviewUnit.topic_id == topic_id))]
    meta = {
        "tutor_id": topic.id,
        "order": topic.order_index,  # learning order, for sorting in Bases
        "aliases": _aliases(topic),
        "track": track_link(track),
        "status": STATUS_LABEL[status],
        "edge": edge,
        "target_level": topic.target_level,
        # For Bases views (vault/bases.py): sortable, filterable facts about where you are.
        "last_studied": f"{attempts[0].created_at.astimezone():%Y-%m-%d}" if attempts else None,
        "next_review": f"{min(due).astimezone():%Y-%m-%d}" if due else None,
        "open_mistakes": sum(1 for m in mistakes if m.fixed_at is None),
        "right_recent": round(sum(a.score >= RIGHT for a in scored[:10]) / len(scored[:10]), 2) if scored else None,
        "unlocks": len(unlocks),  # how many topics build on this one
        "graph_size": topic_graph_size(len(unlocks)),
        "concepts": [concept_link(c) for c in core],
        "prerequisites": [link(p) for p in prereqs],
        "tags": ["swe-tutor", f"track/{track.id}", f"status/{status}"]
        + (["needs-work"] if any(m.fixed_at is None for m in mistakes) else []),
        "cssclasses": ["swe-topic", f"swe-status-{status}"],
        "updated": now_iso(),
    }
    vault.adopt(topic_rel(topic), "tutor_id", (topic.id,))  # renamed: its old note, with your notes in it
    vault.write_note(topic_rel(topic), meta, TOPIC_TEMPLATE.replace("{title}", topic.name), {"topic": "\n".join(out)})


# ---------------------------------------------------------------- lesson notes


LESSON_TEMPLATE = "# {title}\n\n{{lesson}}\n\n" + MY_NOTES_HEADING + "\n" + MY_NOTES_PLACEHOLDER + "\n"


def write_lesson_note(db: Session, graph: Graph, lesson: Lesson, vault: Vault | None = None,
                      studied: set[tuple[str, int]] | None = None) -> None:
    vault = vault or get_vault()
    topic = graph.topics[lesson.topic_id]
    if topic.track_id.startswith("repo-") and topic.id in private_topics(db):
        return  # a private codebase's lessons quote its code: they stay in the app
    c = lesson.content
    level = lesson.level
    studied = stats.studied_lessons(db) if studied is None else studied
    nav = []
    if (topic.id, level - 1) in studied:
        nav.append(f"← {aliased(lesson_name(topic, level - 1), f'L{level - 1} {LEVEL_NAMES.get(level - 1, "")}')}")
    if (topic.id, level + 1) in studied:
        nav.append(f"{aliased(lesson_name(topic, level + 1), f'L{level + 1} {LEVEL_NAMES.get(level + 1, "")}')} →")
    parts = [
        f"**{link(topic)}** · L{level} {LEVEL_NAMES.get(level, '')} · {track_link(graph.tracks[topic.track_id])} · "
        f"{day_label(lesson.created_at)}" + (f"  \n{' · '.join(nav)}" if nav else ""),
    ]
    if c.get("key_takeaways"):
        parts += ["", callout("summary", "Key takeaways", "\n".join(f"- {t}" for t in c["key_takeaways"]), folded=False)]
    if c.get("hook"):
        parts += ["", f"_{c['hook'].strip()}_"]

    def md(text: str) -> str:
        """Lesson markdown, with each code block's explanation as a folded callout under it."""
        return code_notes.render_notes(text.strip(), lambda note: callout("note", "What this code does", note))

    def worked_example(worked: dict, heading: str) -> list[str]:
        if not worked.get("problem"):
            return []
        out = ["", heading, md(worked["problem"])]
        for i, step in enumerate(worked.get("steps", []), 1):
            label = f" _{step['subgoal'].strip()}_" if step.get("subgoal", "").strip() else ""
            out += ["", f"**Step {i}.**{label} {md(step.get('step', ''))}", "",
                    callout("question", " ".join(step.get("why_prompt", "").split()) or "Why?", step.get("why_answer", ""))]
        if worked.get("final_answer", "").strip():
            out += ["", f"**Result:** {md(worked['final_answer'])}"]
        return out

    # Lessons come in parts, one small skill each; older ones are one explanation and example.
    for i, part in enumerate(c.get("parts") or [], 1):
        parts += ["", f"## {i}. {part.get('skill', '').strip()}", "", md(part.get("explanation_md", ""))]
        parts += worked_example(part.get("worked_example", {}), "### Worked example")
    if not c.get("parts"):
        parts += ["", md(c.get("explanation_md", ""))]
        parts += worked_example(c.get("worked_example", {}), "## Worked example")
    faded = c.get("faded_example", {})
    if faded.get("problem"):
        parts += ["", "## Your turn", faded["problem"].strip(), "", faded.get("partial_solution", "").strip(), "",
                  callout("success", "Solution", faded.get("solution", ""))]
    if c.get("common_mistakes"):
        parts += ["", callout("warning", "Common mistakes", "\n".join(f"- {m}" for m in c["common_mistakes"]), folded=False)]
    # The lesson's own check questions, one per part: retrieval right after reading.
    check_ids = [i for part in c.get("parts") or [] for i in part.get("item_ids", [])[:1]]
    checks = [db.get(Item, i) for i in check_ids]
    checks = [it for it in checks if it is not None]
    if checks:
        parts += ["", "## Test yourself", "_Answer each before opening it._"]
        for n, it in enumerate(checks, 1):
            parts += ["", f"**{n}.** {_question_md(it)}", "", callout("success", "Answer", _right_answer_md(it))]
    parts += ["", f"More practice questions on {link(topic)}."]
    vault.write_note(
        lesson_rel(topic, level),
        {"topic": link(topic), "level": level, "track": track_link(graph.tracks[topic.track_id]),
         "skills": [p.get("skill", "").strip() for p in c.get("parts") or [] if p.get("skill", "").strip()],
         "tags": ["swe-tutor", "lesson", f"track/{topic.track_id}"], "cssclasses": ["swe-lesson"],
         "created": f"{lesson.created_at.astimezone():%Y-%m-%d}"},
        LESSON_TEMPLATE.replace("{title}", c.get("title") or f"{topic.name} (L{level})"),
        {"lesson": latex_matrices("\n".join(parts)) if subjects.is_maths(topic.track_id) else "\n".join(parts)},
    )


def write_lesson_notes(db: Session, graph: Graph, topic_id: str, vault: Vault | None = None,
                       studied: set[tuple[str, int]] | None = None) -> None:
    studied = stats.studied_lessons(db) if studied is None else studied
    lessons = list(db.scalars(select(Lesson).where(Lesson.topic_id == topic_id)))
    for les in _latest_per_level(lessons):
        if (topic_id, les.level) in studied:
            write_lesson_note(db, graph, les, vault, studied)


# ---------------------------------------------------------------- concept notes


CONCEPT_TEMPLATE = "{{concept}}\n\n" + MY_NOTES_HEADING + "\n" + MY_NOTES_PLACEHOLDER + "\n"


def write_concept_note(graph: Graph, concept: Concept, statuses: dict[str, tuple[str, int]],
                       vault: Vault | None = None) -> None:
    vault = vault or get_vault()
    status = concept_status(concept, statuses)
    topics = [graph.topics[t] for t in concept.topics if t in graph.topics]
    done = sum(statuses.get(t.id, ("",))[0] == "done" for t in topics)
    lines = [f"> {concept.definition}", "",
             f"{STATUS_ICON[status]} **{STATUS_LABEL[status].capitalize()}** · {done} of {len(topics)} related topics "
             f"at target {bar(done / max(1, len(topics)))}", "",
             "## Where it shows up"]
    for track in ordered_tracks(graph, (t.track_id for t in topics)):
        lines += ["", f"**{track.name}**"]
        for t in topics:
            if t.track_id == track.id:
                st, edge = statuses.get(t.id, ("not-started", 0))
                lines.append(f"- {STATUS_ICON[st]} {link(t)} · L{edge} of {t.target_level}")
    vault.write_note(
        concept_rel(concept),
        {"concept_id": concept.id, "status": STATUS_LABEL[status],
         "tags": ["swe-tutor", "concept", f"status/{status}"], "cssclasses": ["swe-concept"], "updated": now_iso()},
        CONCEPT_TEMPLATE.replace("{title}", concept.name),
        {"concept": "\n".join(lines)},
    )


def write_concept_notes(db: Session, graph: Graph, topic_ids: set[str] | None = None,
                        vault: Vault | None = None) -> int:
    """Write the concept notes for these topics (all concepts if None). Returns how many."""
    concepts, _ = _concepts()
    statuses = topic_statuses(db, graph)
    n = 0
    for c in concepts:
        if topic_ids is None or topic_ids & set(c.topics):
            write_concept_note(graph, c, statuses, vault)
            n += 1
    return n


# ---------------------------------------------------------------- tracks


TRACK_TEMPLATE = "{{track}}\n\n" + MY_NOTES_HEADING + "\n" + MY_NOTES_PLACEHOLDER + "\n"
# Tracks whose id changed with their name: the old ids their notes may still carry.
FORMER_TRACK_IDS = {"judgement": ("founder",)}


def _track_depth(graph: Graph, track_id: str, statuses: dict[str, tuple[str, int]]) -> float:
    """Share of the track's target depth reached (levels, not just finished topics)."""
    tids = graph.track_topics(track_id)
    target = sum(graph.topics[t].target_level for t in tids)
    reached = sum(min(statuses[t][1], graph.topics[t].target_level) for t in tids)
    return reached / max(1, target)


def write_track_note(db: Session, graph: Graph, track_id: str, edges: dict[str, int], vault: Vault | None = None) -> None:
    vault = vault or get_vault()
    track = graph.tracks[track_id]
    statuses = topic_statuses(db, graph)
    tids = graph.track_topics(track_id)
    counts = Counter(statuses[t][0] for t in tids)
    depth = _track_depth(graph, track_id, statuses)
    lines = [f"> {track.description}", "",
             f"**Depth reached:** {bar(depth)} {depth:.0%} · **At target:** {counts['done']} of {len(tids)} · "
             f"**Learning:** {counts['learning']}", "",
             # A live view (Study.base): sort or filter by any column; in learning order to start with.
             f"![[{in_subject(track.subject_id, 'Study.base')}#This track]]"]
    vault.adopt(track_rel(track), "tutor_track", (track.id, *FORMER_TRACK_IDS.get(track.id, ())))
    vault.write_note(
        track_rel(track),
        {"tutor_track": track.id, "progress": f"{counts['done']}/{len(tids)}", "graph_size": TRACK_GRAPH_SIZE,
         "tags": ["swe-tutor", "track"],
         "cssclasses": ["swe-track"], "updated": now_iso()},
        TRACK_TEMPLATE.replace("{title}", track.name),
        {"track": "\n".join(lines)},
    )


# ---------------------------------------------------------------- the dashboard


DASHBOARD_TEMPLATE = "# Learning dashboard\n\n{{dashboard}}\n\n" + MY_NOTES_HEADING + "\n" + MY_NOTES_PLACEHOLDER + "\n"

VAULT_GUIDE = """- **This folder** is this subject's: each subject you study has its own, and **00 Home** lists them.
- **Topics/**: one note per topic. *Practice questions* are self-tests: answer before you open the answer.
- **Mistakes**: every wrong answer with the right one, confident mistakes first.
- **Lessons/**: each lesson you've studied, with worked examples and key takeaways.
- **Concepts/**: the big ideas that connect topics across tracks.
- **Tracks/**: progress through each area. **Sessions/**: what you did each day; Obsidian's *Open today's daily note* opens today's (in your first subject's folder), for your reflections.
- **Study views** (bookmarked): live tables you can sort and filter: *Continue*, *Due for review*, *Needs work*, *By track* and a *Board*. **Lessons** lists every lesson. For a topic's lessons beside it, drag *This topic.base* into the right sidebar.
- **Quick switcher** (⌘O) finds a topic by its key terms too ("p-value", "MLE").
- *My notes* sections are yours: the tutor never changes them, and reads them when writing your lessons.
- **Curriculum map** (a canvas): every track as a box, each topic to the right of what it builds on. Redrawn after each session.
- **Graph view**: opens on your first subject's knowledge map: topics around their track (stone), coloured like the app's brain from dim ash (not started) through deep red (to learn) and red-orange (learning) to bright orange (at target). Each subject has its own views (*Knowledge map*, *What I know*, *Needs work*, *Concept web*), and *Everything* shows every note: switch in the state menu at the top of the graph with Extended Graph, or the *Personal Tutor* bookmarks without it. Hover a note to light up its links. With Extended Graph, each node shows its icon, a topic is bigger the more topics build on it, arrows run from what a topic builds on to the topic, and the legends filter by status and track with a click. For one note's neighbourhood, run *Open local graph* once and drag it into the right sidebar.
- **Breadcrumbs** (optional community plugin): a trail at the top of each topic, from its track through what it builds on.
- Tidier notes: Settings → Editor → *Properties in document* → *Hidden* hides each note's metadata."""


def _last_studied(db: Session) -> dict[str, datetime]:
    """When each topic was last practised (diagnostic answers don't count as studying it)."""
    rows = db.execute(
        select(Item.topic_id, func.max(Attempt.created_at)).join(Attempt, Attempt.item_id == Item.id)
        .where(Attempt.context != "diagnostic").group_by(Item.topic_id)
    )
    return {tid: scheduler._as_utc(t) for tid, t in rows}


@_each_subject
def write_dashboard(db: Session, graph: Graph, edges: dict[str, int], vault: Vault | None = None) -> None:
    """The subject's dashboard (each subject has its own, in its folder: _each_subject)."""
    vault = vault or get_vault()
    sid = graph.studying()
    folder = subject_folder(sid)
    from swe_tutor.vault import bases

    bases.write_bases(vault, folder)  # the study views it embeds
    now = datetime.now(UTC)
    statuses = topic_statuses(db, graph)
    week_ago = now - timedelta(days=7)
    mine = select(Item.id).where(Item.topic_id.in_(list(graph.topics)))
    week = list(db.scalars(select(Attempt.score).where(Attempt.created_at >= week_ago, Attempt.discounted.is_(False),
                                                       Attempt.item_id.in_(mine))))
    week_minutes = sum(stats.minutes_by_session(db, list(db.scalars(
        select(StudySession).where(StudySession.started_at >= week_ago, StudySession.subject_id == sid)
        .options(load_only(*_SESSION_TIMES))))).values())
    right = sum(score >= RIGHT for score in week)
    due = [u for u in db.scalars(select(ReviewUnit).where(ReviewUnit.due <= now).order_by(ReviewUnit.due))
           if u.topic_id in graph.topics]
    streak = stats.streak(db)
    at_target = sum(st == "done" for st, _ in statuses.values())
    units = {(u.topic_id, u.level): u for u in db.scalars(select(ReviewUnit)) if u.topic_id in graph.topics}
    learned = [m for m in db.scalars(select(Mastery))
               if m.topic_id in graph.topics and m.direct_attempts > 0 and mastery_mod.is_mastered(m)]
    held = sum(scheduler.confirmed(units.get((m.topic_id, m.level))) for m in learned)

    out = [
        f"_Updated {now_iso()}_",
        "",
        "| 🔥 Streak | ⏱️ Last 7 days | ✍️ Questions | 🧠 Learned | 🔁 Reviews due | 🎯 At target |",
        "|:-:|:-:|:-:|:-:|:-:|:-:|",
        f"| **{streak} day{'' if streak == 1 else 's'}** | **{duration(week_minutes)}** | **{len(week)}** · "
        f"{f'{right / len(week):.0%} right' if week else '–'} | **{held}** confirmed · {len(learned) - held} awaiting "
        f"review | **{len(due)}** | **{at_target}** of {len(graph.topics)} topics |",
    ]

    out += ["", f"🗺️ {aliased(f'{folder}/{CANVAS_REL}', 'Curriculum map')}: every track at a glance, coloured by progress. "
            "For the graph's views, use the state menu at the top of the graph (Extended Graph), or the "
            "*Personal Tutor* bookmarks (left sidebar) without it."]

    last = {tid: at for tid, at in _last_studied(db).items() if tid in statuses}
    current = sorted((tid for tid in last if statuses[tid][0] != "done"), key=lambda t: last[t], reverse=True)[:8]
    out += ["", "## ▶️ Continue"]
    if current:
        out.append(f"![[{folder}/Study.base#Continue]]")  # live: sort by any column (more views in Study views)
    else:
        out.append("_Nothing in progress yet. Start a session in the app._")

    out += ["", "## 🔁 Due for review"]
    if due:
        levels_due: dict[str, list[int]] = {}
        for u in due:
            if u.topic_id in graph.topics:
                levels_due.setdefault(u.topic_id, []).append(u.level)
        fading = [f"{link(graph.topics[t])} ({', '.join(f'L{lvl}' for lvl in sorted(lv))})"
                  for t, lv in list(levels_due.items())[:8]]
        out += [f"**{len(due)}** due: start a session in the app to review them. Most overdue: {', '.join(fading)}"
                + (" …" if len(levels_due) > 8 else "")]
    else:
        nxt = db.scalars(select(ReviewUnit).order_by(ReviewUnit.due)).first()
        out.append(f"Nothing due. Next review {until(nxt.due, now)}." if nxt else "_No reviews yet: topics join the "
                   "review schedule once you master a level._")

    open_mistakes = [m for m in find_mistakes(db) if m.fixed_at is None and m.attempt.item.topic_id in graph.topics]
    if open_mistakes:
        out += ["", "## ❌ Mistakes to revisit"]
        for m in with_content(db, open_mistakes[:5]):
            item = m.attempt.item
            sure = " ⚠️" if (m.attempt.confidence or 0) >= 3 else ""
            out.append(f"- {link(graph.topics[item.topic_id])} L{item.level}{sure}: “{gist(item.prompt)}”")
        out.append(f"\n→ {aliased('Mistakes', f'All {len(open_mistakes)}, with the answers')}")

    frontier = compute_frontier(graph, edges)[:6]
    if frontier:
        out += ["", "## 🧭 Up next", "Ready to learn now: all their prerequisites are in place.", ""]
        out += [f"- {link(graph.topics[f.topic_id])} → L{f.level} {LEVEL_NAMES.get(f.level, '')} · "
                f"{graph.tracks[f.track_id].name}" for f in frontier]

    out += ["", "## 🗺️ Tracks", "| Track | Depth reached | At target | Learning |", "|---|---|:-:|:-:|"]
    for track in ordered_tracks(graph):
        tids = graph.track_topics(track.id)
        counts = Counter(statuses[t][0] for t in tids)
        depth = _track_depth(graph, track.id, statuses)
        out.append(f"| {track_link(track, in_table=True)} | {bar(depth)} {depth:.0%} | {counts['done']}/{len(tids)} | "
                   f"{counts['learning'] or ''} |")
    concepts = [c for c in _concepts()[0] if c.subject == sid]
    cstates = Counter(concept_status(c, statuses) for c in concepts)
    out += ["", f"**Core concepts:** {cstates['done']} solid · {cstates['learning']} in progress · "
            f"{cstates['to-learn'] + cstates['not-started']} ahead, of {len(concepts)}"]

    days = _study_days(db, graph, limit=7)
    today = datetime.now().astimezone().date()
    minutes = _minutes_by_day(db, sid, today - timedelta(weeks=heatmap.WEEKS))
    if days or minutes:
        out += ["", "## 📅 Recent study"]
    if minutes:  # a calendar of the last weeks, lit like the brain
        vault.write_file(f"{folder}/{HEATMAP_REL}", heatmap.svg(minutes, today, duration))
        out += [f"![[{folder}/{HEATMAP_REL}]]",
                f"_{duration(sum(minutes.values()))} in the last {heatmap.WEEKS} weeks, on {len(minutes)} day{'' if len(minutes) == 1 else 's'}_"]
    if days:
        out += ["", "| Day | Time | Questions | Right |", "|---|:-:|:-:|:-:|"]
        for day, (minutes, n, n_right) in days.items():
            label = f"{day:%a} {day.day} {day:%b}"
            if vault.path(f"{folder}/Sessions/{day:%Y-%m-%d}.md").exists():  # today's: written when a session ends
                label = aliased(f"{folder}/Sessions/{day:%Y-%m-%d}", label, in_table=True)
            out.append(f"| {label} | {duration(minutes)} | {n} | {f'{n_right / n:.0%}' if n else '–'} |")

    out += ["", callout("info", "How this vault works", VAULT_GUIDE)]
    vault.write_note(f"{folder}/{DASHBOARD}.md", {"tags": ["swe-tutor"], "cssclasses": ["swe-dashboard"], "updated": now_iso()},
                     DASHBOARD_TEMPLATE,
                     {"dashboard": "\n".join(out)})


HEATMAP_REL = "Study heatmap.svg"

# A session's times, without its saved state (large: every step it held).
_SESSION_TIMES = (StudySession.id, StudySession.started_at, StudySession.ended_at, StudySession.active_seconds)


def _minutes_by_day(db: Session, sid: str, since: date) -> dict[date, int]:
    """{local date: active minutes} in the subject's sessions since then (days with study only),
    with one query for the sessions and one for their answer times."""
    start = datetime.combine(since, datetime.min.time()).astimezone()
    sessions = list(db.scalars(select(StudySession).where(StudySession.started_at >= start, StudySession.subject_id == sid)
                               .options(load_only(StudySession.id, StudySession.started_at, StudySession.ended_at,
                                                  StudySession.active_seconds))))
    days: dict[date, int] = {}
    by_session = stats.minutes_by_session(db, sessions)
    for s in sessions:
        if by_session[s.id]:
            day = scheduler._as_utc(s.started_at).astimezone().date()
            days[day] = days.get(day, 0) + by_session[s.id]
    return days


def _study_days(db: Session, graph: Graph, limit: int) -> dict:
    """{local date: (active minutes, questions, right)} for the most recent days with study in the
    graph's topics (a day's log has only its subject's sessions)."""
    days: dict = {}
    mine = select(Item.id).where(Item.topic_id.in_(list(graph.topics)))
    # Times and scores only, in two queries: a session's saved state is read (one by one) only for
    # sessions without answers, to see whether they had a lesson.
    sessions = list(db.scalars(select(StudySession).order_by(StudySession.started_at.desc()).limit(60)
                               .options(load_only(*_SESSION_TIMES))))
    answers: dict[int, list] = {}
    for session_id, at, score in db.execute(select(Attempt.session_id, Attempt.created_at, Attempt.score).where(
            Attempt.session_id.in_([s.id for s in sessions]), Attempt.item_id.in_(mine))):
        answers.setdefault(session_id, []).append(SimpleNamespace(created_at=at, score=score))
    for s in sessions:
        attempts = answers.get(s.id, [])
        if not attempts and not any(h.get("type") == "lesson" and h.get("topic_id") in graph.topics
                                    for h in s.state.get("history", [])):
            continue  # nothing studied, so no log note to link to
        day = scheduler._as_utc(s.started_at).astimezone().date()
        if day not in days and len(days) >= limit:
            break
        minutes, n, n_right = days.get(day, (0, 0, 0))
        days[day] = (minutes + stats.session_minutes(db, s, attempts), n + len(attempts),
                     n_right + sum(a.score >= RIGHT for a in attempts))
    return days


# ---------------------------------------------------------------- the curriculum map (a canvas)


CANVAS_REL = "Curriculum map.canvas"
CARD_W, CARD_H = 300, 90
COL_GAP, ROW_GAP = 80, 24
PAD = 40
GROUP_GAP_X, GROUP_GAP_Y = 140, 180
ROW_WIDTH = 4600
# Obsidian canvas colours: "1" red, "3" yellow, "4" green; not started stays neutral grey.
CANVAS_COLOUR = {"done": "4", "learning": "3", "to-learn": "1"}


def _track_columns(graph: Graph, track_id: str) -> list[list[str]]:
    """The track's topics in columns: each topic one column right of its deepest in-track prerequisite."""
    tids = graph.track_topics(track_id)
    in_track = set(tids)
    depth: dict[str, int] = {}

    def d(t: str) -> int:
        if t not in depth:
            prereqs = [e.prereq_id for e in graph.prereqs.get(t, []) if e.prereq_id in in_track]
            depth[t] = 1 + max(d(p) for p in prereqs) if prereqs else 0
        return depth[t]

    columns: list[list[str]] = []
    for t in tids:
        col = d(t)
        while len(columns) <= col:
            columns.append([])
        columns[col].append(t)
    return columns


def curriculum_canvas(db: Session, graph: Graph) -> dict[str, Any]:
    """A JSON Canvas: one group per track, laid out in rows; topics left to right by prerequisite
    depth, coloured by status; arrows for prerequisites within a track (the ones across tracks are
    on each topic note, and would turn the map into a tangle)."""
    statuses = topic_statuses(db, graph)
    nodes: list[dict[str, Any]] = [{
        "id": "title", "type": "text", "x": 0, "y": -260, "width": 1500, "height": 200,
        "text": ("# 🗺️ Curriculum map\n"
                 "Each box is a track; each topic sits to the right of what it builds on. 🟢 at target · "
                 "🟡 learning · 🔴 to learn · grey: not started. Click a topic to open it.\n\n"
                 "_The tutor redraws this after every session. To rearrange it yourself, duplicate it first._"),
    }]
    edges: list[dict[str, Any]] = []
    x = y = row_height = 0
    for track in ordered_tracks(graph):
        columns = _track_columns(graph, track.id)
        if not columns:
            continue
        width = 2 * PAD + len(columns) * CARD_W + (len(columns) - 1) * COL_GAP
        rows = max(len(c) for c in columns)
        height = 2 * PAD + rows * CARD_H + (rows - 1) * ROW_GAP
        if x > 0 and x + width > ROW_WIDTH:
            x, y, row_height = 0, y + row_height + GROUP_GAP_Y, 0
        tids = graph.track_topics(track.id)
        done = sum(statuses[t][0] == "done" for t in tids)
        nodes.append({"id": f"track-{track.id}", "type": "group", "x": x, "y": y, "width": width, "height": height,
                      "label": f"{track.name} · {done}/{len(tids)} at target"})
        for c, column in enumerate(columns):
            for r, tid in enumerate(column):
                topic = graph.topics[tid]
                st, edge = statuses[tid]
                node = {"id": f"topic-{tid}", "type": "text",
                        "x": x + PAD + c * (CARD_W + COL_GAP), "y": y + PAD + r * (CARD_H + ROW_GAP),
                        "width": CARD_W, "height": CARD_H,
                        "text": f"{STATUS_ICON[st]} {link(topic)}\n{bar(edge / topic.target_level, topic.target_level)} "
                                f"L{edge} of {topic.target_level}"}
                if st in CANVAS_COLOUR:
                    node["color"] = CANVAS_COLOUR[st]
                nodes.append(node)
        in_track = set(tids)
        for tid in tids:
            for e in graph.prereqs.get(tid, []):
                if e.prereq_id in in_track:
                    edges.append({"id": f"{e.prereq_id}->{tid}", "fromNode": f"topic-{e.prereq_id}", "fromSide": "right",
                                  "toNode": f"topic-{tid}", "toSide": "left"})
        x += width + GROUP_GAP_X
        row_height = max(row_height, height)
    return {"nodes": nodes, "edges": edges}


@_each_subject
def write_curriculum_canvas(db: Session, graph: Graph, vault: Vault | None = None) -> None:
    vault = vault or get_vault()
    vault.write_file(in_subject(graph.studying(), CANVAS_REL), json.dumps(curriculum_canvas(db, graph), indent=1, ensure_ascii=False) + "\n")


# ---------------------------------------------------------------- daily study logs


SESSION_TEMPLATE = "# Study log · {title}\n\n{{day}}\n\n## Reflections\n_What clicked today? What's still fuzzy?_\n"


def _session_section(db: Session, graph: Graph, s: StudySession) -> tuple[str, int, int, int] | None:
    """One session's part of the day's log, and its (minutes, questions, right)."""
    attempts = [a for a in db.scalars(select(Attempt).where(Attempt.session_id == s.id).order_by(Attempt.created_at))
                if a.item.topic_id in graph.topics]
    lessons = [h for h in s.state.get("history", []) if h.get("type") == "lesson" and h["topic_id"] in graph.topics]
    if not attempts and not lessons:
        return None
    minutes = max(1, stats.session_minutes(db, s, attempts))
    right = sum(a.score >= RIGHT for a in attempts)
    start = scheduler._as_utc(s.started_at).astimezone()
    lines = [f"## {start:%H:%M} · {SESSION_LABEL.get(s.kind, s.kind)} · {duration(minutes)}"]
    if attempts:
        lines.append(f"**{len(attempts)} questions · {right} right**")
    lines.append("")
    if lessons:
        lines.append("- **Lessons:** " + ", ".join(
            dict.fromkeys(f"[[{lesson_name(graph.topics[h['topic_id']], h['level'])}]]" for h in lessons)))
    per_topic: dict[str, list[Attempt]] = {}
    for a in attempts:
        per_topic.setdefault(a.item.topic_id, []).append(a)
    if per_topic and s.kind != "diagnostic":
        lines.append("- **Practised:** " + ", ".join(
            f"{link(graph.topics[t])} ({sum(a.score >= RIGHT for a in ats)}/{len(ats)})" for t, ats in per_topic.items()))
    if s.kind == "diagnostic" and s.summary:
        known, unknown = s.summary.get("known", []), [t for t in s.summary.get("unknown", []) if t in graph.topics]
        lines.append(f"- **Diagnostic:** {len(known)} topics already known, {len(unknown)} to learn"
                     + (": " + ", ".join(link(graph.topics[t]) for t in unknown) if unknown else ""))
    wrong = [a for a in attempts if a.score < RIGHT and not (a.dont_know and a.context == "diagnostic")
             and not a.feedback.get("unfamiliar")]
    if wrong:
        lines.append(f"- **Mistakes** (answers in {aliased(in_subject(graph.studying(), 'Mistakes'), 'Mistakes')}):")
        lines += [f"    - {link(graph.topics[a.item.topic_id])} L{a.item.level}"
                  f"{' ⚠️ you were sure' if (a.confidence or 0) >= 3 else ''}: “{gist(a.item.prompt)}”" for a in wrong[:8]]
    mcs = list(dict.fromkeys(m for a in attempts for m in a.feedback.get("misconceptions", [])))
    if mcs:
        lines.append("- **Misconceptions spotted:** " + "; ".join(mcs))
    for c in db.scalars(select(Catchup).where(Catchup.session_id == s.id)):
        topics = [graph.topics[t] for t in dict.fromkeys(_caught_up_topics(c)) if t in graph.topics]
        if c.item_id is None:  # from a lesson part: it comes back to be read again
            outcome = "✅ then read it again" if c.status == "done" else (
                "continues next session" if c.status == "pending" else "in progress")
            lesson = db.get(Lesson, c.lesson_id) if c.lesson_id else None
            what = f"the lesson part “{catchup_part_name(lesson, c.part)}”"
            if lesson is not None and lesson.topic_id in graph.topics:
                what += f" in {link(graph.topics[lesson.topic_id])}"
            lines.append(f"- **🧩 Caught up on** {', '.join(link(t) for t in topics)} for {what}: {outcome}")
            continue
        retry = next((a for a in reversed(attempts) if a.context == "retry" and a.item_id == c.item_id), None)
        outcome = "✅ then answered it" if retry and retry.score >= RIGHT else "retried, still learning" if retry else (
            "continues next session" if c.status == "pending" else "in progress")
        origin = db.get(Item, c.item_id)
        lines.append(f"- **🧩 Caught up on** {', '.join(link(t) for t in topics)} for “{gist(origin.prompt)}”: {outcome}")
    return "\n".join(lines), minutes, len(attempts), right


@_each_subject
def write_session_log(db: Session, graph: Graph, session: StudySession, vault: Vault | None = None) -> None:
    """Write the log note for the day this session was on (every session that day in the subject: each
    subject's days are in its own Sessions folder)."""
    vault = vault or get_vault()
    day = scheduler._as_utc(session.started_at).astimezone().date()
    sections = []
    # That day's sessions (a day either side in the query, for time zones; the exact day below).
    start = datetime.combine(day, datetime.min.time()).astimezone().astimezone(UTC)
    near = StudySession.started_at.between(start - timedelta(days=1), start + timedelta(days=2))
    for s in db.scalars(select(StudySession).where(near).order_by(StudySession.started_at)):
        if scheduler._as_utc(s.started_at).astimezone().date() == day:
            part = _session_section(db, graph, s)
            if part:
                sections.append(part)
    if not sections:
        return
    minutes = sum(p[1] for p in sections)
    questions = sum(p[2] for p in sections)
    right = sum(p[3] for p in sections)
    summary = (f"**{duration(minutes)}** studied · **{questions}** questions"
               + (f" · **{right / questions:.0%}** right" if questions else ""))
    body = summary + "\n\n" + "\n\n".join(p[0] for p in sections)
    vault.write_note(in_subject(graph.studying(), f"Sessions/{day:%Y-%m-%d}.md"), {"tags": ["swe-tutor", "session"], "cssclasses": ["swe-session"], "date": f"{day:%Y-%m-%d}"},
                     SESSION_TEMPLATE.replace("{title}", f"{day:%A} {day.day} {day:%B %Y}"), {"day": body})


@_each_subject
def write_all_session_logs(db: Session, graph: Graph, vault: Vault | None = None) -> int:
    seen = set()
    for s in db.scalars(select(StudySession).order_by(StudySession.started_at).options(load_only(*_SESSION_TIMES))):
        day = scheduler._as_utc(s.started_at).astimezone().date()
        if day not in seen:
            seen.add(day)
            write_session_log(db, graph, s, vault)
    return len(seen)


# ---------------------------------------------------------------- projects & resources


PROJECT_TEMPLATE = "{{project}}\n\n## Build log\n_Decisions, problems and what you learned._\n\n" + MY_NOTES_HEADING + "\n" + MY_NOTES_PLACEHOLDER + "\n"


MAX_LOG_CHARS = 30_000


def _demote(markdown: str, by: int = 2) -> str:
    """Headings pushed down a level or two, so a pasted file sits under one of the note's own."""
    out, fenced = [], False
    for line in markdown.splitlines():
        if line.lstrip().startswith(("```", "~~~")):
            fenced = not fenced
        elif not fenced and re.match(r"#{1,6} ", line):
            hashes = len(line) - len(line.lstrip("#"))
            line = "#" * min(6, hashes + by) + line[hashes:]
        out.append(line)
    return "\n".join(out)


def project_log(project: Project) -> list[str]:
    """The build log from the project's repo (LOG.md), as lines for its note; none if there isn't one."""
    from swe_tutor.llm.projects import find_log

    path = find_log(project.repo_path) if project.repo_path else None
    if path is None:
        return []
    try:
        text = path.read_text(errors="replace", encoding="utf-8").strip()
    except OSError:
        return []
    if not text:
        return []
    if len(text) > MAX_LOG_CHARS:
        text = text[:MAX_LOG_CHARS] + "\n\n_(the rest is in the repo)_"
    return ["", f"## Log (from {path.name})", "_Copied from your repo; edit it there._", "", _demote(text)]


def write_project_note(db: Session, graph: Graph, project: Project, vault: Vault | None = None) -> None:
    vault = vault or get_vault()
    ms = []
    for m in project.milestones:
        box = "x" if m.status == "done" else " "
        crit = "\n".join(f"    - {c}" for c in m.acceptance)
        topics = ", ".join(link(graph.topics[t]) for t in m.topic_ids if t in graph.topics)
        review = ""
        if m.review:
            review = f"\n    - _Review:_ {m.review.get('summary', '')}"
        mine = ""
        if m.notes.strip():
            mine = "\n    - _Your notes:_ " + "\n      ".join(m.notes.strip().splitlines())
        ms.append(f"- [{box}] **{m.title}** - {m.description}\n{crit}\n    - Topics: {topics}{review}{mine}")
    body = "\n".join([
        f"> {project.pitch}",
        "",
        f"**Status:** {project.status} · **Estimate:** ~{project.est_hours or '?'} h · **Stack:** {', '.join(project.stack)}",
        f"**Repo:** `{project.repo_path}`" if project.repo_path else "",
        f"**Topics:** {', '.join(link(graph.topics[t]) for t in project.topic_ids if t in graph.topics)}",
        "",
        "## Milestones",
        *ms,
        "",
        "## Scale challenges",
        *[f"- {c}" for c in project.scale_challenges],
        *project_log(project),
    ])
    vault.write_note(project_rel(project),
                     {"tags": ["swe-tutor", "project"], "status": project.status, "updated": now_iso()},
                     PROJECT_TEMPLATE.replace("{title}", project.title), {"project": body})


INTERVIEW_TEMPLATE = "{{interview}}\n\n" + MY_NOTES_HEADING + "\n" + MY_NOTES_PLACEHOLDER + "\n"
INTERVIEW_QUESTIONS_SHOWN = 12


def interview_rel(app) -> str:
    return in_subject(SWE_ID, f"Interviews/{safe_filename(f'{app.company} - {app.role}')}.md")


def _exchange_text(item: Item, exchange: list[dict[str, Any]]) -> str:
    from swe_tutor.llm.interview import answer_text

    lines = []
    for t in exchange:
        if t["by"] == "interviewer":
            lines.append(f"**Follow-up:** {t['text']}")
        else:
            lines.append(answer_text(item, t.get("response") or {}) or "_(I don't know)_")
    return "\n\n".join(lines)


def write_interview_note(db: Session, graph: Graph, app, vault: Vault | None = None) -> None:
    """One note per job application (Interviews/): its profile, readiness and its questions as
    self-tests (the question visible; your exchange and the model answer folded). Never the CV or
    the job description: the vault syncs to your phone through iCloud."""
    from swe_tutor.engine import interview

    vault = vault or get_vault()
    p = app.profile or {}
    edges = mastery_mod.topic_edges(db)
    ready = interview.readiness(graph, app, edges)
    out = [f"**{app.role}** · {app.status} · profile {app.source}", ""]
    if p.get("summary"):
        out += [f"> {p['summary']}", ""]
    out += ["## Rounds"]
    for r in p.get("rounds", []):
        fmt = r.get("format", {})
        bits = [f"{r['minutes']} min"] + (["code can be run"] if r["type"] == "coding" and fmt.get("can_run_code") else []) \
            + (["AI allowed"] if fmt.get("ai_allowed") else []) + (["ML/AI"] if r.get("ml") else [])
        rd = ready.get(r["type"], {})
        score = f" · readiness {round(rd['score'] * 100)}%" if rd.get("score") is not None else ""
        out.append(f"- **{interview.ROUND_NAMES[r['type']]}** ({', '.join(bits)}){score}")
        if p.get("bar", {}).get(r["type"]):
            out.append(f"    - _The bar:_ {p['bar'][r['type']]}")
    focus = [graph.topics[f["topic_id"]] for f in p.get("focus", []) if f["topic_id"] in graph.topics]
    if focus:
        out += ["", "## Focus topics", ", ".join(link(t) for t in focus)]
    reported = p.get("reported", [])
    if reported:
        out += ["", "## Reported questions"]
        for q in reported:
            title = f"[{q['title']}]({q['url']})" if q.get("url") else q["title"]
            src = f"[{q['source_title'] or 'source'}]({q['source_url']})" if q.get("source_url") else q.get("source_title", "")
            when = f", {q['reported_on']}" if q.get("reported_on") else ""
            out.append(f"- {interview.ROUND_NAMES.get(q['round'], q['round'])}: {title}" + (f" ({src}{when})" if src or when else ""))
    rows = db.execute(select(Attempt, Item).join(Item, Attempt.item_id == Item.id).where(Item.application_id == app.id)
                      .order_by(Attempt.created_at.desc())).all()
    latest: dict[int, tuple[Attempt, Item]] = {}
    for a, i in rows:
        latest.setdefault(i.id, (a, i))
    shown = sorted(latest.values(), key=lambda ai: (ai[0].score >= RIGHT, -ai[0].created_at.timestamp()))
    if shown:
        misses = sum(a.score < RIGHT for a, _ in latest.values())
        out += ["", "## Questions",
                f"_Answer each one before you open it. Still to get right first ({misses})._"]
        for a, i in shown[:INTERVIEW_QUESTIONS_SHOWN]:
            meta = i.data.get("interview") or {}
            mark = "✅" if a.score >= RIGHT else "🟡" if a.score >= mastery_mod.PARTLY_SCORE else "🔴"
            fb = a.feedback or {}
            model = fb.get("reference_answer") or i.data.get("reference_answer", "")
            if i.kind in ("code", "modify", "fix", "linkout") and model and "```" not in model:
                model = f"```python\n{model.rstrip()}\n```"
            model += "".join(f"\n\n**{f['question']}**\n{f['answer']}" for f in fb.get("follow_up_answers", []))
            out += ["", f"### {mark} {interview.ROUND_NAMES.get(meta.get('round', 'knowledge'), '')} · "
                        f"{a.created_at:%Y-%m-%d} · {round(a.score * 100)}%", i.prompt.strip(), "",
                    callout("question", "My answer", _exchange_text(i, (a.response or {}).get("exchange", []))), "",
                    callout("success", "Model answer", model)]
    if app.debriefs:
        out += ["", "## Debriefs"]
        for d in app.debriefs:
            out += [f"- **{d.get('held_on', '')}**"] + [f"    - {interview.ROUND_NAMES.get(q['round'], q['round'])}: {q['text']}"
                                                         for q in d.get("questions", [])]
    vault.write_note(interview_rel(app), {"tags": ["swe-tutor", "interview"], "company": app.company, "role": app.role,
                                          "status": app.status, "updated": now_iso(),
                                          "cssclasses": ["swe-interview"]},
                     INTERVIEW_TEMPLATE, {"interview": "\n".join(out)})


CODEBASE_TEMPLATE = "{{codebase}}\n\n" + MY_NOTES_HEADING + "\n" + MY_NOTES_PLACEHOLDER + "\n"
PROVENANCE_LABEL = {"documented": "documented", "history": "from history", "inferred": "inferred"}
_FENCED = re.compile(r"```[\s\S]*?```")


def codebase_rel(repo) -> str:
    return in_subject(SWE_ID, f"Codebases/{safe_filename(repo.name)}.md")


def _ref_text(r: dict[str, Any]) -> str:
    if r.get("commit"):
        return f"commit `{r['commit'][:10]}`"
    if r.get("pr") or r.get("url"):
        return f"[{r.get('note') or 'link'}]({r.get('pr') or r.get('url')})"
    lines = f":{r['start']}-{r['end']}" if r.get("start") else ""
    return f"`{r.get('file', '')}{lines}`" + (f" `{r['symbol']}`" if r.get("symbol") else "")


def write_codebase_note(db: Session, graph: Graph, repo, vault: Vault | None = None) -> None:
    """One note per codebase you study (Codebases/): its breakdown (architecture, flows, decisions
    with where each reason came from, risks, the review checklist) linked to its concept and topic
    notes. A private one keeps the structure and reasoning, never its code."""
    from swe_tutor.engine import codebase

    vault = vault or get_vault()
    p = repo.profile or {}

    def text(t: Any) -> str:
        t = str(t or "").strip()
        return _FENCED.sub("_(code left out: a private codebase)_", t) if repo.private else t

    ov = p.get("overview") or {}
    out = [f"**{repo.location}** at `{repo.commit_sha[:10]}`" + (" · private" if repo.private else ""), ""]
    if ov.get("one_line"):
        out += [f"> {ov['one_line']}", ""]
    if ov.get("what_it_does"):
        out += [text(ov["what_it_does"]), ""]
    if ov.get("stack"):
        out += ["## Built with"] + [f"- **{s['name']}**: {s.get('why', '')}" for s in ov["stack"]] + [""]
    arch = p.get("architecture") or {}
    if arch:
        out += ["## Architecture", text(arch.get("summary")), ""]
        if arch.get("diagram"):
            out += ["```mermaid", arch["diagram"].strip(), "```", ""]
        for m in arch.get("modules", []):
            out += [f"### {m['name']}", f"_{' · '.join(m.get('paths', []))}_", "", text(m.get("role")), ""]
            if m.get("deep_dive"):
                out += [callout("abstract", "Inside it", text(m["deep_dive"])), ""]
        if arch.get("reading_order"):
            names = {m["id"]: m["name"] for m in arch.get("modules", [])}
            out += ["**Where to start reading:**"] + [
                f"{i}. {names.get(r['module'], '') if r.get('module') else _ref_text(r)}" + (f": {r['why']}" if r.get("why") else "")
                for i, r in enumerate(arch["reading_order"], 1)] + [""]
    if p.get("flows"):
        out += ["## Flows"]
        for f in p["flows"]:
            out += [f"### {f['name']}", f"_{f.get('trigger', '')}_", ""] + [
                f"{i}. {s.get('what', '')} ({_ref_text(s)})" for i, s in enumerate(f.get("steps", []), 1)] + [""]
    if p.get("decisions"):
        out += ["## Decisions", "_Each reason says where it came from: documented, from history, or inferred "
                "(the code suggests it; no one wrote it down)._", ""]
        for d in p["decisions"]:
            out += [f"### {d['title']} ({PROVENANCE_LABEL.get(d.get('provenance'), 'inferred')})", text(d.get("decision")),
                    "", f"**Why:** {text(d.get('why'))}"]
            if d.get("alternatives"):
                out.append(f"**Instead of:** {' · '.join(d['alternatives'])}")
            if d.get("tradeoffs"):
                out += [f"- {t}" for t in d["tradeoffs"]]
            if d.get("evidence"):
                out.append(f"_Evidence: {', '.join(_ref_text(e) for e in d['evidence'])}_")
            out.append("")
    if p.get("risks"):
        out += ["## Risks"] + [f"- **{r['title']}** ({r.get('severity', 'medium')}): {r.get('why', '')}"
                               + (f" Check: {r['what_to_check']}" if r.get("what_to_check") else "") for r in p["risks"]] + [""]
    if p.get("review_checklist"):
        out += ["## Reviewing a change to it"] + [f"- [ ] {c}" for c in p["review_checklist"]] + [""]
    concepts = [graph.topics[t] for t in codebase.concept_topics(graph, repo)]
    if concepts:
        out += ["## The ideas it uses", " · ".join(link(t) for t in concepts), ""]
    own = [graph.topics[t] for t in codebase.repo_topics(graph, repo)]
    if own:
        out += ["## Its topics", " · ".join(link(t) for t in own), ""]
    vault.write_note(codebase_rel(repo), {"tags": ["swe-tutor", "codebase"], "commit": repo.commit_sha[:10],
                                          "status": repo.status, "updated": now_iso(), "cssclasses": ["swe-codebase"]},
                     CODEBASE_TEMPLATE, {"codebase": "\n".join(out).rstrip()})


@_each_subject
def write_resources_index(db: Session, graph: Graph, vault: Vault | None = None) -> None:
    vault = vault or get_vault()
    by_topic: dict[str, list[Resource]] = {}
    for r in db.scalars(select(Resource).order_by(Resource.created_at)):
        if r.topic_id in graph.topics:
            by_topic.setdefault(r.topic_id, []).append(r)
    done = sum(r.status == "done" for rs in by_topic.values() for r in rs)
    total = sum(len(rs) for rs in by_topic.values())
    lines = [f"**{total - done} to do · {done} done.** Mark them done in the app (Library); this page follows."] if total else []
    for track in ordered_tracks(graph):
        topics = [t for t in graph.track_topics(track.id) if t in by_topic]
        if not topics:
            continue
        lines += ["", f"## {track.name}"]
        for tid in topics:
            lines += ["", f"**{link(graph.topics[tid])}**"]
            for r in by_topic[tid]:
                mins = f" · ~{r.est_minutes} min" if r.est_minutes else ""
                lines.append(f"- [{'x' if r.status == 'done' else ' '}] [{r.title}]({r.url}) · {r.kind}{mins}")
    vault.write_note(in_subject(graph.studying(), "Resources.md"), {"tags": ["swe-tutor"], "updated": now_iso()},
                     "{{resources}}\n",
                     {"resources": "\n".join(lines) or "_None yet. The tutor finds videos and articles as topics reach your "
                      "frontier._"})


# ---------------------------------------------------------------- home: the subjects' folders


HOME_TEMPLATE = "# Personal Tutor\n\n{{home}}\n"


def write_home(db: Session, graph: Graph, vault: Vault | None = None) -> None:
    """The note the vault opens on: each subject you study, with its dashboard. Each subject is its
    own space, with a folder of its own; Obsidian's bookmarks have a group for each."""
    vault = vault or get_vault()
    statuses = topic_statuses(db, graph)
    lines = ["Each subject you study has a folder of its own here, with its dashboard, topics, lessons and "
             "study log. Open one:", ""]
    shown = []
    for sid in graph_subjects(graph):
        spec = subjects.find(sid, db)
        folder = subject_folder(sid)
        tids = [t for t, topic in graph.topics.items() if (graph.tracks[topic.track_id].subject_id or SWE_ID) == sid]
        done = sum(statuses[t][0] == "done" for t in tids)
        lines.append(f"- **{aliased(f'{folder}/{DASHBOARD}', spec.name)}** · {done} of {len(tids)} topics at target")
        shown.append((folder, spec.name))
    if not shown:
        lines = ["Choose what to learn in Personal Tutor, and its notes appear here: a folder for each subject."]
    vault.write_note(HOME_REL, {"tags": ["swe-tutor"], "cssclasses": ["swe-dashboard"], "updated": now_iso()},
                     HOME_TEMPLATE, {"home": "\n".join(lines)})
    setup_obsidian(db, graph, vault)


def setup_obsidian(db: Session, graph: Graph, vault: Vault | None = None) -> None:
    """Obsidian's graph views and bookmarks, and Extended Graph's states if it's installed, for the
    subjects the graph shows. Each checks its own marker, so this is cheap when nothing changed."""
    from swe_tutor.vault import obsidian

    vault = vault or get_vault()
    shown = [(subject_folder(sid), subjects.find(sid, db).name) for sid in graph_subjects(graph)]
    obsidian.setup_subjects(vault.root, shown)
    obsidian.setup_extended_graph(vault.root, shown)


# ---------------------------------------------------------------- reading & syncing


def read_my_notes(topic: Topic, vault: Vault | None = None) -> str:
    vault = vault or get_vault()
    try:
        return vault.read_section(topic_rel(topic), MY_NOTES_HEADING)
    except Exception:  # a malformed note shouldn't break a lesson
        log.exception("couldn't read notes for %s", topic.id)
        return ""


# Mistakes and the dashboard read much of your history (megabytes from the shared database, which
# Supabase meters), so during a session they're rewritten at most this often; the session's end
# rewrites them anyway.
SUMMARY_NOTES_EVERY = timedelta(minutes=5)
_summaries_written: dict[str | None, datetime] = {}


def refresh_after_answer(db: Session, graph: Graph, topic_id: str, vault: Vault | None = None) -> None:
    """Keep the notes you'd look at during a session current: the topic after every answer;
    Mistakes and the dashboard every few minutes."""
    vault = vault or get_vault()
    write_topic_note(db, graph, topic_id, vault)
    now = datetime.now(UTC)
    last = _summaries_written.get(graph.studying())
    if last is not None and now - last < SUMMARY_NOTES_EVERY:
        return
    _summaries_written[graph.studying()] = now
    write_mistakes_note(db, graph, vault)
    write_dashboard(db, graph, mastery_mod.topic_edges(db), vault)


def _frontmatter(path) -> dict[str, Any]:
    try:
        return frontmatter.load(path).metadata
    except (OSError, yaml.YAMLError):
        return {}


def retire_stale_notes(graph: Graph, vault: Vault) -> int:
    """Topic, lesson, concept and track notes the curriculum no longer has (removed, or renamed
    before `Vault.adopt` moved notes along) go to Obsidian's trash, unless you wrote in them.
    Only the tutor's notes are looked at: they carry its id, lessons its `lesson` tag."""
    concepts, _ = _concepts()
    current = {
        "Topics": ("tutor_id", {topic_rel(t) for t in graph.topics.values()}),
        "Concepts": ("concept_id", {concept_rel(c) for c in concepts}),
        "Tracks": ("tutor_track", {track_rel(t) for t in graph.tracks.values()}),
    }
    stale = []
    for folder, (key, rels) in current.items():  # in every subject's folder
        for path in sorted(vault.root.glob(f"*/{folder}/*.md")):
            rel = path.relative_to(vault.root).as_posix()
            if rel not in rels and _frontmatter(path).get(key):
                stale.append(rel)
    # A lesson's note is "<topic> (L<level>)"; one for a topic still there stays, studied or not.
    topic_names = {safe_filename(t.name) for t in graph.topics.values()}
    for path in sorted(vault.root.glob("*/Lessons/*.md")):
        named = re.fullmatch(r"(.*) \(L\d+\)", path.stem)
        if not (named and named.group(1) in topic_names) and "lesson" in (_frontmatter(path).get("tags") or []):
            stale.append(path.relative_to(vault.root).as_posix())
    return sum(vault.retire(rel) for rel in stale)


def sync_all(db: Session, commit: bool = True) -> dict[str, int]:
    """Write every note of every subject you study, each in its folder: all topics (so the graph shows
    the whole curriculum), concepts, lessons, tracks, daily logs, mistakes, the dashboard, resources
    and projects, and the home note that links the subjects. Whichever subject a request is in."""
    with scope.use(None):
        return _sync_all(db, commit)


def _sync_all(db: Session, commit: bool) -> dict[str, int]:
    vault = get_vault()
    vault.ensure()
    from swe_tutor.vault import layout

    layout.move_into_subject_folders(db, vault)  # once: notes from before subjects had folders
    everything = load_graph(db)
    graph = everything.shown()  # notes for the subjects you study; others' notes are left alone
    edges = mastery_mod.topic_edges(db)
    studied = stats.studied_lessons(db)
    for tid in graph.topics:
        write_topic_note(db, graph, tid, vault)
        write_lesson_notes(db, graph, tid, vault, studied)
    n_concepts = write_concept_notes(db, graph, None if graph is everything else set(graph.topics), vault)
    for track_id in graph.tracks:
        write_track_note(db, graph, track_id, edges, vault)
    n_days = write_all_session_logs(db, graph, vault)
    write_mistakes_note(db, graph, vault)
    write_curriculum_canvas(db, graph, vault)
    write_dashboard(db, graph, edges, vault)
    write_resources_index(db, graph, vault)
    for project in db.scalars(select(Project).where(Project.status != "proposed")):
        write_project_note(db, graph, project, vault)
    from swe_tutor.db.models import JobApplication

    for app in db.scalars(select(JobApplication).where(JobApplication.status != "builtin")):
        write_interview_note(db, graph, app, vault)
    from swe_tutor.db.models import Repo

    for repo in db.scalars(select(Repo)):
        write_codebase_note(db, graph, repo, vault)
    retire_stale_notes(everything, vault)
    write_home(db, graph, vault)
    vault.mark_upgraded()
    if commit:
        vault.commit(f"tutor: sync {now_iso()}")
    return {"topics": len(graph.topics), "concepts": n_concepts, "tracks": len(graph.tracks), "days": n_days}
