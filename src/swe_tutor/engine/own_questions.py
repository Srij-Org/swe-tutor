"""Your own interview questions ("My questions"): pasted in, prepared, and drilled on the ladder.

You paste one question, a question with what you know about it, or several at once. `split`
turns the paste into a review list (no model calls); you check it, then for the whole paste choose:

- **Prepare now** (uses credits): one preparer job per question writes it with the API
  (`llm/interview.write_own`): the wording tidied only, a coding question checked by running its
  reference solution against its tests, a design question written as five sections so the ladder
  can ask it a section at a time. One retry, then it's marked "needs attention".
- **Save for Claude Code**: the questions go into `data/interviews/my-questions/inbox/<date>.yaml`;
  the `my-questions` skill writes them into `data/interviews/profiles/my-questions.yaml`, which the
  usual import (engine/interview_import.py) adds to this collection, free.

Until a question is ready it waits in the collection's state (`own_pending`): writing, saved for
Claude Code, or failed (with why). The original paste is always kept on the question and shown.

The collection is one JobApplication with slug `my-questions` (`interview.OWN_SLUG`): active and
checked from the start, never listed with your applications, with its own drill (on the ladder like
any other, and never mixing in past work). "Do it in full now" asks one question whole, timed and
unaided, without moving the ladder (`interview.apply` skips `full` steps).
"""

import logging
import re
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import yaml
from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import JobApplication
from swe_tutor.engine import interview, ladder

log = logging.getLogger(__name__)

MAX_QUESTIONS = 20  # in one paste
MAX_CHARS = 4000  # in one question
MAX_CONTEXT = 600
# One retry when a question can't be prepared (the writer's code failed its own tests, say).
WRITE_TRIES = 2
STATUSES = ("writing", "saved", "failed")

# ---------------------------------------------------------------- the collection


def own_app(db: Session) -> JobApplication | None:
    return db.scalars(select(JobApplication).where(JobApplication.slug == interview.OWN_SLUG)).first()


def ensure_own(db: Session) -> JobApplication:
    """The "My questions" collection, made the first time it's needed: every round type, checked."""
    from swe_tutor.engine.graph import load_graph

    app = own_app(db)
    if app is None:
        profile = interview.fit_profile(
            load_graph(db),
            {
                "summary": "Questions you've added yourself.",
                "own": True,
                "rounds": [{"type": "coding"}, {"type": "design"}, {"type": "knowledge"}],
            },
        ).profile
        app = JobApplication(
            slug=interview.OWN_SLUG,
            company="My questions",
            role="Questions you've added",
            job_description="",
            source="manual",
            profile=profile,
            state={},
            debriefs=[],
            reviewed_at=datetime.now(UTC),
        )
        db.add(app)
        db.flush()
    elif app.status != "active":
        app.status, app.archived_at = "active", None
    return app


def pending(app: JobApplication | None) -> list[dict[str, Any]]:
    return [dict(p) for p in ((app.state or {}).get("own_pending") or [])] if app else []


def _save_pending(app: JobApplication, entries: list[dict[str, Any]]) -> None:
    app.state = {**(app.state or {}), "own_pending": entries}


# ---------------------------------------------------------------- splitting a paste

_LIST_MARK = re.compile(r"^\s*(?:\d{1,2}[.)]|[-*•]|q\d{1,2}[:.)]?)\s+", re.I)
_ASKS = re.compile(
    r"^(design|implement|write|given|how|what|why|when|where|which|who|explain|build|find|describe|compare|can|could|"
    r"would|should|is|are|do|does|tell|walk|return|count|reverse|merge|sort|check|determine|create|model|estimate|"
    r"suppose|imagine|you('re| are)|let's|consider)\b",
    re.I,
)
_DESIGN = re.compile(
    # ("design Twitter", "design a feed"; not "design a function" or "the observer design pattern")
    r"\b(design\b(?!\s+(a\s+|an\s+|the\s+)?(function|class|method|algorithm|data structure|pattern))|"
    r"system design|"
    r"architect|scale (to|it)|millions of users|high[- ]level design)",
    re.I,
)
_CODING = re.compile(
    r"\b(implement|(write|design|build|code) (a|an) (function|method|program|class|data structure)|given (a|an|two)? ?(sorted |unsorted )?"
    r"(array|string|list|linked list|tree|binary tree|graph|integer|matrix|grid|number)|leetcode|"
    r"o\(n|return the|algorithm|subarray|substring|in-place|in place)\b",
    re.I,
)


def guess_round(text: str) -> str:
    """The round a question most likely belongs to, for the review list (you can change it)."""
    if _CODING.search(text) and not re.search(r"\bsystem design\b", text, re.I):
        return "coding"
    if _DESIGN.search(text):
        return "design"
    return "knowledge"


def _asks(chunk: str) -> bool:
    first = chunk.strip().splitlines()[0] if chunk.strip() else ""
    return chunk.rstrip().endswith("?") or "?" in first or bool(_ASKS.match(first.strip()))


_BEHAVIOURAL = re.compile(
    r"\b(tell me about a time|(describe|give( me)? an example of) a (time|situation)|a time (when )?you|"
    r"how do you (handle|deal with) (conflict|disagreement|pressure|feedback)|why do you want to work|"
    r"your (greatest )?(strengths|weaknesses)|where do you see yourself)\b", re.I)


def is_behavioural(text: str) -> bool:
    """A behavioural question (conduct, teamwork, conflict): flagged in the review list, since interview
    prep covers technical rounds only (Prepare now declines them; the skill skips them)."""
    return bool(_BEHAVIOURAL.search(text))


def _row(text: str) -> dict[str, Any]:
    row: dict[str, Any] = {"original": text[:MAX_CHARS], "round": guess_round(text), "context": ""}
    if is_behavioural(text):
        row["behavioural"] = True
    return row


def split(text: str) -> list[dict[str, Any]]:
    """A paste as a review list: a numbered or bulleted list is one question per item, else one per
    paragraph. A paragraph that doesn't ask anything is context for the question above it (or, at
    the top, for all of them). Local only: nothing is sent anywhere."""
    text = text.replace("\r\n", "\n").strip()
    if not text:
        return []
    lines = text.split("\n")
    chunks: list[str] = []
    if sum(bool(_LIST_MARK.match(line)) for line in lines) >= 2:
        lead: list[str] = []
        for line in lines:
            if _LIST_MARK.match(line):
                chunks.append(_LIST_MARK.sub("", line, count=1))
            elif chunks:
                chunks[-1] += "\n" + line.strip()  # (a line under an item, without the list's indent)
            else:
                lead.append(line)
        chunks = ["\n".join(lead).strip()] + chunks if "\n".join(lead).strip() else chunks
    else:
        chunks = [c for c in re.split(r"\n\s*\n", text)]
    chunks = [c.strip() for c in chunks if c.strip()]
    out: list[dict[str, Any]] = []
    shared = ""
    for i, chunk in enumerate(chunks):
        if len(chunks) > 1 and not _asks(chunk):
            if out:
                out[-1]["context"] = (out[-1]["context"] + " " + " ".join(chunk.split())).strip()
            elif i == 0:
                shared = " ".join(chunk.split()).rstrip(":").strip()  # ("From my onsite:")
            continue
        out.append(_row(chunk))
    if not out:  # nothing looked like a question: the paste is one
        out = [_row(text)]
    for q in out:
        if shared:
            q["context"] = (shared + (" " + q["context"] if q["context"] else ""))[:MAX_CONTEXT]
    return out[:MAX_QUESTIONS]


# ---------------------------------------------------------------- adding


def clean(questions: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The reviewed list as it's kept: text as you wrote it (only trimmed), a known round, short context."""
    out = []
    for q in questions[:MAX_QUESTIONS]:
        original = str(q.get("original") or "").strip()[:MAX_CHARS]
        if not original:
            continue
        rnd = q.get("round") if q.get("round") in interview.ROUNDS else guess_round(original)
        out.append(
            {"original": original, "round": rnd, "context": " ".join(str(q.get("context") or "").split())[:MAX_CONTEXT]}
        )
    return out


def add(db: Session, questions: list[dict[str, Any]], mode: str) -> list[dict[str, Any]]:
    """Add reviewed questions, to be prepared now ("now": the caller queues `prepare_later` for
    each) or by Claude Code ("file": written to the inbox). Returns the new waiting entries."""
    from swe_tutor.config import get_settings

    if mode not in ("now", "file"):
        raise ValueError("Choose Prepare now or Save for Claude Code.")
    kept = clean(questions)
    if not kept:
        raise ValueError("Add at least one question.")
    app = ensure_own(db)
    today = datetime.now(UTC).date().isoformat()
    entries = [
        {
            "id": uuid.uuid4().hex[:8],
            **q,
            "status": "writing" if mode == "now" else "saved",
            "error": "",
            "added": today,
        }
        for q in kept
    ]
    if mode == "file":
        path = write_inbox(get_settings().interviews_dir, entries)
        for e in entries:
            e["file"] = path.name
    _save_pending(app, pending(app) + entries)
    db.flush()
    return entries


def inbox_dir(interviews_dir: Path) -> Path:
    return interviews_dir / interview.OWN_SLUG / "inbox"


def write_inbox(interviews_dir: Path, entries: list[dict[str, Any]]) -> Path:
    """Append questions to today's inbox file for the my-questions skill."""
    folder = inbox_dir(interviews_dir)
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{entries[0]['added']}.yaml"
    data = (yaml.safe_load(path.read_text(encoding="utf-8")) or {}) if path.exists() else {}
    questions = list(data.get("questions") or [])
    questions += [{k: e[k] for k in ("id", "round", "original", "context", "added")} for e in entries]
    path.write_text(
        "# Questions saved in Personal Tutor for Claude Code to prepare: the my-questions skill writes them\n"
        '# into data/interviews/profiles/my-questions.yaml (docs/INTERVIEWS.md, "My questions").\n'
        + yaml.safe_dump({"questions": questions}, sort_keys=False, allow_unicode=True, width=100),
        encoding="utf-8",
        newline="\n",
    )
    return path


def imported(app: JobApplication, own_ids: set[str]) -> None:
    """Questions Claude Code prepared have been imported: they no longer wait."""
    if own_ids:
        _save_pending(app, [p for p in pending(app) if p["id"] not in own_ids])


# ---------------------------------------------------------------- preparing now


def job_key(entry_id: str) -> tuple:
    return ("own", entry_id)


def prepare_later(entry_id: str) -> bool:
    """Queue a question's preparation (a worker writes it; tests drain the queue)."""
    from functools import partial

    from swe_tutor.engine import prepare

    key = job_key(entry_id)
    return prepare.preparer.submit(key, partial(prepare_one, entry_id), prepare.PRIORITY_PLANNED) or \
        prepare.preparer.pending(key)


def start_preparing(db: Session, entries: list[dict[str, Any]]) -> None:
    """Queue questions to be prepared now. One the preparer won't take (it pauses after "no API key"
    or "no credits") says why at once, with Retry, rather than showing "Preparing" for good."""
    from swe_tutor.engine import prepare

    refused = {e["id"] for e in entries if not prepare_later(e["id"])}
    if not refused:
        return
    why = (prepare.preparer.last_error or "question writing is paused for a few minutes").rstrip(".")
    app = own_app(db)
    if app is not None:
        _save_pending(app, [{**p, "status": "failed", "error": f"Couldn't start preparing it: {why}. Retry once "
                                                                "that's sorted."} if p["id"] in refused else p
                            for p in pending(app)])
        db.commit()


def prepare_one(entry_id: str) -> None:
    """The preparer job: write the question, retrying once; the entry goes when it's ready, or says
    why it couldn't be."""
    from swe_tutor.db.base import session_scope
    from swe_tutor.engine.graph import load_graph
    from swe_tutor.llm import interview as writer
    from swe_tutor.llm.client import LLMError

    with session_scope() as db:
        app = own_app(db)
        entry = next((p for p in pending(app) if p["id"] == entry_id and p["status"] == "writing"), None)
        if app is None or entry is None:
            return
        graph = load_graph(db)
        error = ""
        for _ in range(WRITE_TRIES):
            try:
                writer.write_own(db, graph, app, entry)
                error = ""
                break
            except writer.OwnDeclined as e:
                error = str(e)
                break  # (asking again won't change what the question is)
            except writer.OwnNotPrepared as e:
                error = str(e)
            except LLMError as e:
                error = str(e)
                break
            except Exception:
                log.exception("preparing your question %s failed", entry_id)
                error = "Something went wrong preparing it."
                break
        if error:
            db.rollback()  # nothing half-written is kept
        else:
            db.commit()  # the question is in the collection
        db.refresh(app)  # (the waiting list read fresh: other questions may have finished meanwhile)
        rest = pending(app)
        if not error:
            _save_pending(app, [p for p in rest if p["id"] != entry_id])
        else:
            _save_pending(app, [{**p, "status": "failed", "error": error} if p["id"] == entry_id else p for p in rest])
        db.commit()


def retry(db: Session, entry_id: str) -> dict[str, Any]:
    app = own_app(db)
    entries = pending(app)
    entry = next((p for p in entries if p["id"] == entry_id), None)
    if app is None or entry is None:
        raise KeyError(entry_id)
    entry.update(status="writing", error="")
    _save_pending(app, entries)
    db.flush()
    return entry


def remove_pending(db: Session, entry_id: str) -> None:
    app = own_app(db)
    if app is None or not any(p["id"] == entry_id for p in pending(app)):
        raise KeyError(entry_id)
    _save_pending(app, [p for p in pending(app) if p["id"] != entry_id])
    db.flush()


def resume(db: Session) -> int:
    """At start-up: questions that were being written when the app stopped are queued again."""
    return sum(prepare_later(p["id"]) for p in pending(own_app(db)) if p["status"] == "writing")


# ---------------------------------------------------------------- the list


def listing(db: Session) -> dict[str, Any]:
    """The collection as the Interviews page shows it: ready questions (a design question once, by
    its first section) with how you've done, and the ones still waiting. Five queries."""
    from sqlalchemy import func

    from swe_tutor.db.models import Attempt, InterviewCard, Item, StudySession

    app = own_app(db)
    if app is None:
        return {"application_id": None, "questions": [], "pending": [], "open_session_id": None, "due": 0}
    items = list(
        db.scalars(
            select(Item)
            .where(Item.application_id == app.id, Item.retired.is_(False))
            .order_by(Item.id.desc())  # (newest first)
        )
    )
    stats = {
        row[0]: (row[1], row[2])
        for row in db.execute(
            select(Attempt.item_id, func.count(), func.max(Attempt.created_at))
            .join(Item, Attempt.item_id == Item.id)
            .where(Item.application_id == app.id)
            .group_by(Attempt.item_id)
        )
    }
    latest = dict(
        db.execute(
            select(InterviewCard.item_id, InterviewCard.last_score).where(InterviewCard.application_id == app.id)
        ).all()
    )
    due = (
        db.scalar(
            select(func.count())
            .select_from(InterviewCard)
            .where(InterviewCard.application_id == app.id, InterviewCard.due <= datetime.now(UTC))
        )
        or 0
    )
    drill = db.scalars(
        select(StudySession).where(StudySession.ended_at.is_(None), StudySession.kind == "interview")
    ).first()
    by_set: dict[str, list[Item]] = {}
    for i in items:
        if s := (i.data.get("interview") or {}).get("set"):
            by_set.setdefault(s, []).append(i)
    questions = []
    for i in items:
        meta = i.data.get("interview") or {}
        if meta.get("set") and meta.get("stage") not in (None, 0):
            continue
        parts = by_set.get(meta["set"], [i]) if meta.get("set") else [i]
        answered = sum(stats.get(p.id, (0, None))[0] for p in parts)
        questions.append(
            {
                "item_id": i.id,
                "round": meta.get("round", "knowledge"),
                "kind": i.kind,
                "prompt": " ".join(i.prompt.split())[:240],
                "original": meta.get("original") or i.prompt,
                "context": meta.get("context") or "",
                "sections": len(parts) if meta.get("set") else None,
                "answered": answered,
                "last_score": latest.get(i.id),
                "prepared_by": "Claude Code" if i.model == "claude-code" else "the app",
            }
        )
    return {
        "application_id": app.id,
        "questions": questions,
        "pending": pending(app),
        "open_session_id": drill.id
        if drill and (drill.state.get("interview") or {}).get("application_id") == app.id
        else None,
        "due": due,
    }


# ---------------------------------------------------------------- one question in full


def full_steps(db: Session, app: JobApplication, item: Any) -> list[dict[str, Any]]:
    """A question asked whole, as at the top of the ladder (timed, no help), not moving the ladder:
    a design question's five sections, a coding problem in full on the clock, or the question."""
    meta = item.data.get("interview") or {}
    kind = ladder.kind_of(meta.get("round", "knowledge"))
    if kind is None:
        return [interview._step(app, item, full=True)]
    if kind == "coding":
        return [interview._step(app, item, rung=ladder.TOP, mode="timed", full=True, unit_start=True, unit_end=True)]
    parts = [p for _, p in sorted(interview.set_items(db, item).items())] if meta.get("set") else [item]
    return [
        interview._step(
            app,
            p,
            rung=ladder.TOP,
            section=interview.section_of(p),
            full=True,
            unit_start=n == 0,
            unit_end=n == len(parts) - 1,
        )
        for n, p in enumerate(parts)
    ]


def question(db: Session, item_id: int) -> Any:
    """One of your questions (a design question by its first section), or KeyError."""
    from swe_tutor.db.models import Item

    app = own_app(db)
    item = db.get(Item, item_id)
    if app is None or item is None or item.application_id != app.id or item.retired:
        raise KeyError(item_id)
    meta = item.data.get("interview") or {}
    if meta.get("set") and meta.get("stage"):
        item = interview.set_items(db, item).get(0, item)
    return item


def do_in_full(db: Session, item_id: int) -> Any:
    """A new "My questions" drill that opens with this question whole (an open drill ends first,
    as Start drill does; a question left part-way is picked up later where you left it)."""
    from swe_tutor.engine import session as study

    item = question(db, item_id)
    app = ensure_own(db)
    s = interview.start_drill(db, app)
    steps = full_steps(db, app, item)
    ids = {st["item_id"] for st in steps}
    state = study._state(s)
    state["queue"] = steps + [st for st in state["queue"] if st.get("item_id") not in ids]
    study._save(s, state)
    db.flush()
    return s


def remove(db: Session, item_id: int) -> None:
    """Take a question out of the collection (all of a design question's sections). Answers you've
    given stay in your history."""
    item = question(db, item_id)
    meta = item.data.get("interview") or {}
    for part in interview.set_items(db, item).values() if meta.get("set") else [item]:
        part.retired = True
    db.flush()
