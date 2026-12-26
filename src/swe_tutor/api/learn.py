"""Study sessions, diagnostics, tutor chat and the code runner."""

import json
import threading
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from swe_tutor.capabilities import MacOnly, cloud
from swe_tutor.curriculum.subjects import features
from swe_tutor.db.base import get_db
from swe_tutor.db.models import Attempt, Item, LearnerNote, StudySession
from swe_tutor.db.settings_store import set_setting
from swe_tutor.engine import languages, mastery, prepare, slip
from swe_tutor.engine import notes as learner_notes
from swe_tutor.engine import session as sess
from swe_tutor.llm import code_notes, generate, grade, tutor
from swe_tutor.llm.client import LLMError
from swe_tutor.runner import code_runner as runner
from swe_tutor.runner import shell_runner, sql_runner
from swe_tutor.runner.code_runner import run_python, run_tests

router = APIRouter()


def _session(db: Session, session_id: int) -> StudySession:
    # Locked for the rest of the request (Postgres): two taps at once would otherwise each read
    # the session's state and the second write would lose the first's.
    s = db.get(StudySession, session_id, with_for_update=True)
    if s is None:
        raise HTTPException(404, "Session not found")
    if cloud() and s.kind != "pocket":
        raise MacOnly("This session")  # lessons, code and the rest: the phone only does its reviews
    return s


class StartDaily(BaseModel):
    new_topics: int = sess.NEW_TOPICS_PER_SESSION
    minutes: int | None = None  # about how long (15: a minimum day); None: the full session
    more: bool = False  # "Keep going" after a session: no second coding block today


def _after_step(bg: BackgroundTasks, db: Session, session_id: int, step: dict[str, Any]) -> dict[str, Any]:
    """After serving a step, queue background work: prepare the rest of the session, find
    resources for a new topic, and stock up for next time once the session is complete.

    Commits first: background work uses its own DB sessions and must not wait on this one.
    """
    db.commit()
    bg.add_task(prepare.prepare_session, session_id)
    if step.get("type") == "lesson":
        bg.add_task(prepare.find_resources_later, step["topic"]["id"])
    if step.get("type") == "complete":
        bg.add_task(prepare.stock_up_later)
    return step


@router.post("/sessions/daily")
def start_daily(body: StartDaily, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    minutes = max(10, min(180, body.minutes)) if body.minutes else None
    s = sess.start_daily(db, max(0, min(6, body.new_topics)), minutes, more=body.more)
    db.commit()
    bg.add_task(prepare.prepare_session, s.id)
    return {"session_id": s.id, "steps": len(s.state["queue"])}


class StartFocus(BaseModel):
    topic_id: str


def _not_drill_only(topic_id: str) -> None:
    """Interview technique is taught inside interview drills, section by section (engine/ladder.py)."""
    from swe_tutor.curriculum.loader import is_drill_topic

    if is_drill_topic(topic_id):
        raise HTTPException(409, "This is taught inside interview drills: start one from the Interviews page.")


@router.post("/sessions/focus")
def start_focus(body: StartFocus, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    _not_drill_only(body.topic_id)
    s = sess.start_focus(db, body.topic_id)
    db.commit()
    bg.add_task(prepare.prepare_session, s.id)
    return {"session_id": s.id}


class CustomPick(BaseModel):
    topics: list[str] = []
    tracks: list[str] = []
    minutes: int = 30
    style: str = "mixed"


class StartCustom(CustomPick):
    make_goals: bool = False
    save_as: str | None = None


@router.post("/sessions/custom/preview")
def preview_custom(body: CustomPick, db: Session = Depends(get_db)) -> dict[str, Any]:
    """What a custom session on these picks would do: the path, and how much of it fits."""
    from swe_tutor.engine import custom
    from swe_tutor.engine.graph import load_graph

    return custom.preview(db, load_graph(db), body.topics, body.tracks, body.minutes)


@router.post("/sessions/custom")
def start_custom(body: StartCustom, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Study something specific: the picks' prerequisites, then as deep as they go (engine/custom.py)."""
    from swe_tutor.engine import custom

    try:
        s = custom.start(db, body.topics, body.tracks, body.minutes, body.style, body.make_goals,
                         (body.save_as or "").strip() or None)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    db.commit()
    bg.add_task(prepare.prepare_session, s.id)
    return {"session_id": s.id, "goal": len(s.state["custom"]["goal"])}


@router.post("/lesson-suggestions/{suggestion_id}/study")
def study_built_lesson(suggestion_id: int, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    """A session on a lesson you built: what it needs first, then the lesson (engine/lesson_build.py)."""
    from swe_tutor.engine import lesson_build

    s = lesson_build.study(db, suggestion_id)
    db.commit()
    bg.add_task(prepare.prepare_session, s.id)
    return {"session_id": s.id}


@router.get("/sessions/custom/picks")
def custom_picks(db: Session = Depends(get_db)) -> dict[str, Any]:
    """Recent and saved picks in this subject, each with what's left of it."""
    from swe_tutor.engine import custom
    from swe_tutor.engine.graph import load_graph

    return custom.saved_picks(db, load_graph(db))


@router.delete("/sessions/custom/picks/{name}")
def forget_custom_pick(name: str, db: Session = Depends(get_db)) -> dict[str, Any]:
    from swe_tutor.engine import custom

    custom.forget_pick(db, name)
    return {"ok": True}


class StartLab(BaseModel):
    lab: str
    minutes: int | None = None


@router.get("/labs")
def labs(db: Session = Depends(get_db)) -> dict[str, Any]:
    """Practice -> Labs: each lab, its topics and how deep you are in each, its questions so far,
    and whether a session has anything to do yet."""
    from sqlalchemy import func, select

    from swe_tutor.curriculum.loader import LABS
    from swe_tutor.engine.graph import load_graph

    if "labs" not in features(db):
        return {"labs": []}
    graph = load_graph(db)
    edges = mastery.topic_edges(db)
    out = []
    for lab, name in LABS.items():
        topics = sess.lab_topics(graph, lab)
        questions = db.scalar(select(func.count(Item.id)).where(
            Item.kind.in_(sess.LAB_KINDS[lab]), Item.topic_id.in_([t.id for t in topics]),
            Item.application_id.is_(None), Item.retired.is_(False))) or 0
        out.append({"id": lab, "name": name, "questions": questions, "ready": bool(sess.plan_lab(db, graph, lab)),
                    "topics": [{"id": t.id, "name": t.name, "edge": edges.get(t.id, 0),
                                "target": min(t.target_level, sess.LAB_LEVEL_CAP)} for t in topics]})
    return {"labs": out}


@router.post("/sessions/lab")
def start_lab(body: StartLab, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    """A lab session: hands-on questions on its learned topics, then the next one to learn."""
    if body.lab not in sess.LAB_KINDS:
        raise HTTPException(404, "No such lab")
    s = sess.start_lab(db, body.lab, body.minutes if body.minutes in (15, 30, 45) else None)
    db.commit()
    bg.add_task(prepare.prepare_session, s.id)
    return {"session_id": s.id, "steps": len(s.state["queue"])}


@router.post("/sessions/testout")
def start_testout(body: StartFocus, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    _not_drill_only(body.topic_id)
    s = sess.start_testout(db, body.topic_id)
    db.commit()
    bg.add_task(prepare.prepare_session, s.id)
    return {"session_id": s.id}


@router.post("/sessions/relearn")
def start_relearn(body: StartFocus, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    _not_drill_only(body.topic_id)
    s = sess.start_relearn(db, body.topic_id)
    db.commit()
    bg.add_task(prepare.prepare_session, s.id)
    return {"session_id": s.id}


class StartDiagnostic(BaseModel):
    track_id: str
    from_scratch: bool = False


@router.post("/sessions/diagnostic")
def start_diagnostic(body: StartDiagnostic, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    from swe_tutor.curriculum.loader import is_drill_track, is_repo_track

    if is_repo_track(body.track_id):
        raise HTTPException(400, "A codebase's own topics start unknown: its page checks the concepts it uses instead.")
    if is_drill_track(body.track_id):
        raise HTTPException(400, "Interview technique is taught inside interview drills, which place you themselves.")
    s = sess.start_diagnostic(db, body.track_id, body.from_scratch)
    set_setting(db, "onboarded", True)
    db.commit()
    if s.ended_at is None:
        bg.add_task(prepare.prepare_session, s.id)
    return {"session_id": s.id, "ended": s.ended_at is not None}


@router.get("/sessions/{session_id}/current")
def current(session_id: int, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    return _after_step(bg, db, session_id, sess.current(db, _session(db, session_id)))


class Answer(BaseModel):
    response: dict[str, Any] = {}
    confidence: int | None = None
    duration_ms: int | None = None
    dont_know: bool = False
    hints_used: int = 0
    # "New to me": some ideas in the question are new; the answer is held back for the retry.
    unfamiliar: bool = False


_answering: dict[int, threading.Lock] = {}
_answering_guard = threading.Lock()


def _answer_lock(session_id: int) -> threading.Lock:
    """One answer at a time per session. Marking commits before it calls Claude (so the row lock
    doesn't cover it), and SQLite has no row locks: without this, an answer sent again while the
    first is being marked would be marked twice. (The phone runs one answer per request anyway.)"""
    with _answering_guard:
        return _answering.setdefault(session_id, threading.Lock())


@router.post("/sessions/{session_id}/answer")
def answer(session_id: int, body: Answer, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    if body.confidence is not None and not 1 <= body.confidence <= 4:
        raise ValueError("confidence must be 1-4")
    with _answer_lock(session_id):
        s = _session(db, session_id)  # read once the answer before it is done
        kept = sess.kept_reply(s)
        if kept is not None:
            return kept  # sent again: the first mark, not a second
        result = sess.submit(db, s, body.response, body.confidence, body.duration_ms, body.dont_know,
                             body.hints_used, unfamiliar=body.unfamiliar, refresh_notes=False)
        from swe_tutor.engine import mock

        result = mock.hold(s, result)  # a timed mock's marks wait for its debrief
        sess.keep_reply(s, result)
        db.commit()
    # Obsidian notes (topic, mistakes, dashboard) after the reply: up to a second you'd otherwise wait.
    if result.get("item_id"):
        bg.add_task(_refresh_notes, result["item_id"])
    bg.add_task(prepare.prepare_session, session_id)
    return result


def _refresh_notes(item_id: int) -> None:
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Item
    from swe_tutor.engine.graph import load_graph

    with session_scope() as db:
        item = db.get(Item, item_id)
        if item is not None:
            sess._update_notes(db, load_graph(db), item.topic_id)


@router.post("/sessions/{session_id}/next")
def next_step(session_id: int, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    return _after_step(bg, db, session_id, sess.advance(db, _session(db, session_id)))


@router.post("/sessions/{session_id}/testout")
def take_testout(session_id: int, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Take the test-out offered after a lesson that all went right: its first question."""
    return _after_step(bg, db, session_id, sess.take_testout(db, _session(db, session_id)))


@router.post("/sessions/{session_id}/skip")
def skip_step(session_id: int, bg: BackgroundTasks, retire: bool = True,
              db: Session = Depends(get_db)) -> dict[str, Any]:
    """retire: a bad question, taken out of the bank; `?retire=false` is "Not now", kept for later."""
    return _after_step(bg, db, session_id, sess.skip(db, _session(db, session_id), retire=retire))


class LeetCodeAnswer(BaseModel):
    code: str
    minutes: int | None = None
    used_help: bool = False


@router.post("/sessions/{session_id}/leetcode")
def leetcode_answer(session_id: int, body: LeetCodeAnswer, bg: BackgroundTasks,
                    db: Session = Depends(get_db)) -> dict[str, Any]:
    """The session's LeetCode problem, solved there and pasted back: reviewed, then shown with its review."""
    if cloud():
        raise MacOnly("LeetCode reviews")
    if not body.code.strip():
        raise ValueError("Paste your solution first.")
    s = _session(db, session_id)
    return _after_step(bg, db, session_id, sess.submit_leetcode(db, s, body.code, body.minutes, body.used_help))


class BreakDown(BaseModel):
    answer: dict[str, Any] = {}  # your draft so far, given back when the design question returns


@router.post("/sessions/{session_id}/break-down")
def break_down(session_id: int, body: BreakDown, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    """A design question you're stuck on, as small questions on its section first (engine/interview.py)."""
    from swe_tutor.engine import interview

    try:
        step = interview.break_down(db, _session(db, session_id), body.answer)
    except interview.CantBreakDown as e:
        raise HTTPException(400, str(e)) from e
    return _after_step(bg, db, session_id, step)


class AiRoundRun(BaseModel):
    files: dict[str, str] = {}
    tests: str = ""  # tests you wrote, run with the visible ones


@router.post("/sessions/{session_id}/ai-round/run")
def run_ai_round(session_id: int, body: AiRoundRun, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Run an AI-allowed round's visible tests on your files (doesn't submit; each run is marked)."""
    from swe_tutor.engine import interview

    out = interview.run_ai_round(db, _session(db, session_id), body.files, body.tests)
    db.commit()
    return out


@router.get("/sessions/{session_id}/past/{index}")
def past_step(session_id: int, index: int, db: Session = Depends(get_db)) -> dict[str, Any]:
    """A step you've already done, to look back at (read-only)."""
    step = sess.past_step(db, _session(db, session_id), index)
    if step is None:
        raise HTTPException(404, "No such step in this session")
    return step


@router.post("/sessions/{session_id}/reveal")
def reveal(session_id: int, db: Session = Depends(get_db)) -> dict[str, Any]:
    return sess.reveal_solution(db, _session(db, session_id))


@router.post("/sessions/{session_id}/end")
def end_session(session_id: int, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    s = sess.end(db, _session(db, session_id))
    db.commit()
    bg.add_task(prepare.stock_up_later)
    return {"summary": s.summary}


# A report covers about a minute of study (the page sends one a minute and on leaving); more is a
# clock that jumped or a page put to sleep, so it counts for no more than this.
MAX_ACTIVE_REPORT = 300


class ActiveTime(BaseModel):
    seconds: int


@router.post("/sessions/{session_id}/active")
def session_active(session_id: int, body: ActiveTime, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Time the session page was open and in use since its last report: the session's study time."""
    s = db.get(StudySession, session_id)  # no lock: an addition, and it never reads the state
    if s is None:
        raise HTTPException(404, "Session not found")
    s.active_seconds = (s.active_seconds or 0) + min(max(body.seconds, 0), MAX_ACTIVE_REPORT)
    db.commit()
    return {"active_seconds": s.active_seconds}


class Prepare(BaseModel):
    session_id: int | None = None


@router.post("/prepare")
def prepare_ahead(body: Prepare, bg: BackgroundTasks) -> dict[str, bool]:
    """Write what you're about to do while you look at Today, so it starts at once: the rest of the session you left
    open, or (without one) the start of the one Start would make. It costs money, so only an open page asks."""
    if body.session_id is None:
        bg.add_task(prepare.prepare_planned)
    else:
        bg.add_task(prepare.prepare_session, body.session_id)
    return {"ok": True}


@router.get("/prepare/status")
def prepare_status(session_id: int | None = None, minutes: int | None = None, more: bool = False) -> dict[str, Any]:
    """How much of a session (or, without one, the one Start would create at this length) is ready to
    serve, and about how long the planned one takes."""
    return prepare.status(session_id, minutes, more)


@router.get("/lessons/{topic_id}/{level}")
def lesson(topic_id: str, level: int, db: Session = Depends(get_db)) -> dict[str, Any]:
    """A lesson you studied before, to reread while practising (never written on demand)."""
    found = generate.cached_lesson(db, topic_id, level, any_format=True)
    if found is None:
        raise HTTPException(404, "No lesson for this topic and level yet")
    if code_notes.lesson_unexplained(found.content):
        prepare.explain_later(found.id)  # from before code notes: shown with them next time
    return {"lesson": found.content, "lesson_id": found.id}


# ---------------------------------------------------------------- notes in your own words


class NewNote(BaseModel):
    topic_id: str
    level: int
    text: str
    attempt_id: int | None = None
    part: str = ""


class NoteEdit(BaseModel):
    text: str | None = None
    archived: bool | None = None


def _note(db: Session, note_id: int) -> LearnerNote:
    note = db.get(LearnerNote, note_id)
    if note is None:
        raise HTTPException(404, "Note not found")
    return note


def _refresh_topic_note(db: Session, topic_id: str) -> None:
    from swe_tutor.engine.graph import load_graph
    from swe_tutor.vault.notes import write_topic_note

    try:
        graph = load_graph(db)
        if topic_id in graph.topics:
            write_topic_note(db, graph, topic_id)
    except OSError:
        pass  # the vault is a projection


@router.get("/topics/{topic_id}/notes")
def topic_notes(topic_id: str, up_to: int | None = None, archived: bool = False,
                db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    return [learner_notes.as_dict(db, n) for n in learner_notes.notes_for(db, topic_id, up_to, archived)]


@router.post("/notes")
def add_note(body: NewNote, db: Session = Depends(get_db)) -> dict[str, Any]:
    if not body.text.strip():
        raise HTTPException(400, "A note needs some text")
    if not 1 <= body.level <= 5:
        raise HTTPException(400, "Level must be 1-5")
    note = learner_notes.create(db, body.topic_id, body.level, body.text, body.attempt_id, body.part)
    db.commit()
    learner_notes.check_later(note.id)
    _refresh_topic_note(db, note.topic_id)
    return learner_notes.as_dict(db, note)


@router.get("/notes/{note_id}")
def get_note(note_id: int, db: Session = Depends(get_db)) -> dict[str, Any]:
    checking = learner_notes.being_checked(note_id)
    return learner_notes.as_dict(db, _note(db, note_id), checking)


@router.post("/notes/{note_id}/check")
def check_note(note_id: int, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Claude's check now, for a note it never reached (no key or no credits at the time)."""
    note = _note(db, note_id)
    learner_notes.check_now(db, note)
    _refresh_topic_note(db, note.topic_id)
    return learner_notes.as_dict(db, note)


@router.patch("/notes/{note_id}")
def edit_note(note_id: int, body: NoteEdit, db: Session = Depends(get_db)) -> dict[str, Any]:
    note = _note(db, note_id)
    if body.text is not None and not body.text.strip():
        raise HTTPException(400, "A note needs some text")
    changed = learner_notes.update(db, note, body.text, body.archived)
    db.commit()
    if changed:
        learner_notes.check_later(note.id)
    _refresh_topic_note(db, note.topic_id)
    return learner_notes.as_dict(db, note)


# ---------------------------------------------------------------- tutor answers kept in a lesson


class ClarifyDraftBody(BaseModel):
    message_id: int  # the tutor's reply
    lesson_id: int | None = None
    part: int | None = None


class NewClarification(BaseModel):
    topic_id: str
    level: int
    part: str = ""  # the lesson part's skill ("" : a lesson without parts)
    question: str
    answer: str


class ClarificationEdit(BaseModel):
    question: str | None = None
    answer: str | None = None
    archived: bool | None = None


@router.post("/clarifications/draft")
def draft_clarification(body: ClarifyDraftBody, db: Session = Depends(get_db)) -> dict[str, str]:
    """A tutor reply as a clear question and answer, to edit before keeping it (nothing saved)."""
    from swe_tutor.engine import clarifications

    return clarifications.draft(db, body.message_id, body.lesson_id, body.part)


@router.post("/clarifications")
def add_clarification(body: NewClarification, db: Session = Depends(get_db)) -> dict[str, Any]:
    from swe_tutor.engine import clarifications

    if not 1 <= body.level <= 5:
        raise HTTPException(400, "Level must be 1-5")
    c = clarifications.create(db, body.topic_id, body.level, body.part, body.question, body.answer)
    db.commit()
    return clarifications.as_dict(c)


@router.patch("/clarifications/{clarification_id}")
def edit_clarification(clarification_id: int, body: ClarificationEdit, db: Session = Depends(get_db)) -> dict[str, Any]:
    from swe_tutor.db.models import Clarification
    from swe_tutor.engine import clarifications

    c = db.get(Clarification, clarification_id)
    if c is None:
        raise HTTPException(404, "Not found")
    clarifications.update(db, c, body.question, body.answer, body.archived)
    db.commit()
    return clarifications.as_dict(c)


@router.get("/topics/{topic_id}/clarifications")
def topic_clarifications(topic_id: str, level: int | None = None, db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    from swe_tutor.engine import clarifications

    return [clarifications.as_dict(c) for c in clarifications.for_lesson(db, topic_id, level)]


# ---------------------------------------------------------------- help on a lesson part ("Help me get this")


class HelpBody(BaseModel):
    part: int | None = None  # None: a lesson without parts
    kind: str
    focus: str = ""  # the bit of the part asked about
    unclear: str = ""  # with previous_id: what was still unclear
    previous_id: int | None = None  # the card that didn't make it click


class HelpEdit(BaseModel):
    kept: bool | None = None
    archived: bool | None = None


@router.post("/lessons/{lesson_id}/help")
def lesson_help_card(lesson_id: int, body: HelpBody, db: Session = Depends(get_db)) -> dict[str, Any]:
    """One card of help on a lesson part: a picture, a trace, another example... (engine/lesson_help.py)."""
    from swe_tutor.db.models import Lesson, LessonHelp
    from swe_tutor.engine import lesson_help
    from swe_tutor.engine.graph import load_graph

    lesson = db.get(Lesson, lesson_id)
    if lesson is None:
        raise HTTPException(404, "Lesson not found")
    previous = None
    if body.previous_id is not None:
        previous = db.get(LessonHelp, body.previous_id)
        if previous is None:
            raise HTTPException(404, "That card wasn't found")
    h = lesson_help.write(db, load_graph(db), mastery.topic_edges(db), lesson, body.part, body.kind, body.focus,
                          body.unclear, previous)
    db.commit()
    return lesson_help.as_dicts(db, [h])[0]



@router.get("/topics/{topic_id}/help")
def topic_help(topic_id: str, level: int, db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    from swe_tutor.engine import lesson_help

    return lesson_help.as_dicts(db, lesson_help.for_lesson(db, topic_id, level))



@router.patch("/lesson-help/{help_id}")
def edit_lesson_help(help_id: int, body: HelpEdit, db: Session = Depends(get_db)) -> dict[str, Any]:
    from swe_tutor.db.models import LessonHelp
    from swe_tutor.engine import lesson_help

    h = db.get(LessonHelp, help_id)
    if h is None:
        raise HTTPException(404, "Not found")
    lesson_help.update(db, h, body.kept, body.archived)
    db.commit()
    return lesson_help.as_dicts(db, [h])[0]


@router.post("/lessons/{lesson_id}/parts/{part}/rewrite")
def rewrite_lesson_part(lesson_id: int, part: int, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Write one lesson part again with what its help showed you needed (offered after 3 requests)."""
    from swe_tutor.db.models import Lesson
    from swe_tutor.engine import lesson_help
    from swe_tutor.engine.graph import load_graph

    lesson = db.get(Lesson, lesson_id)
    if lesson is None:
        raise HTTPException(404, "Lesson not found")
    out = lesson_help.rewrite_part(db, load_graph(db), mastery.topic_edges(db), lesson, part)
    db.commit()
    return out


class HelpCheck(BaseModel):

    response: dict[str, Any] = {}
    dont_know: bool = False
    session_id: int | None = None
    duration_ms: int | None = None


@router.post("/lesson-help/{help_id}/check")
def check_lesson_help(help_id: int, body: HelpCheck, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Your answer to a help card's check question, graded as usual (it doesn't count towards mastery)."""
    from swe_tutor.db.models import LessonHelp
    from swe_tutor.engine import lesson_help

    h = db.get(LessonHelp, help_id)
    if h is None:
        raise HTTPException(404, "Not found")
    out = lesson_help.check(db, h, body.response, body.dont_know, body.session_id, body.duration_ms)
    db.commit()
    return out




@router.post("/sessions/{session_id}/notes-opened")
def notes_opened(session_id: int, db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    """Your notes for the current practice question (opening them counts like a hint)."""
    s = _session(db, session_id)
    out = sess.open_notes(db, s)
    db.commit()
    return out


# ---------------------------------------------------------------- "New to me" catch-ups


@router.get("/items/{item_id}/breakdown")
def item_breakdown(item_id: int, db: Session = Depends(get_db)) -> dict[str, Any]:
    """The ideas a question relies on, for picking which are new to you."""
    from swe_tutor.engine.graph import load_graph
    from swe_tutor.llm import generate

    item = db.get(Item, item_id)
    if item is None:
        raise HTTPException(404, "Question not found")
    db.commit()  # never hold a write lock during a Claude call
    return {"concepts": generate.breakdown(db, load_graph(db), item)}


@router.get("/lesson-breakdown/{lesson_id}")
def lesson_breakdown(lesson_id: int, part: int | None = None, db: Session = Depends(get_db)) -> dict[str, Any]:
    """The ideas a lesson part takes for granted, for picking which are new to you (no `part`:
    a lesson written before lessons came in parts)."""
    from swe_tutor.db.models import Lesson
    from swe_tutor.engine.graph import load_graph
    from swe_tutor.llm import generate

    lesson = db.get(Lesson, lesson_id)
    if lesson is None:
        raise HTTPException(404, "Lesson not found")
    db.commit()  # never hold a write lock during a Claude call
    concepts = generate.lesson_breakdown(db, load_graph(db), lesson, part)
    db.commit()
    return {"concepts": concepts}


class CatchupBody(BaseModel):
    """From a question (attempt_id) or from a lesson part (lesson_id, and part unless the lesson
    has none)."""

    attempt_id: int | None = None
    lesson_id: int | None = None
    part: int | None = None
    unknown: list[str] = []
    extra: str = ""


@router.post("/sessions/{session_id}/catchup")
def start_catchup(session_id: int, body: CatchupBody, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Plan a catch-up on the ideas that were new to you and put it at the front of the session."""
    from swe_tutor.db.models import Lesson
    from swe_tutor.engine import catchup
    from swe_tutor.engine.graph import load_graph

    s = _session(db, session_id)
    if body.attempt_id is not None:
        attempt = db.get(Attempt, body.attempt_id)
        if attempt is None or attempt.session_id != s.id:
            raise HTTPException(404, "Answer not found in this session")
        c = catchup.create(db, s, attempt, body.unknown, body.extra)
    elif body.lesson_id is not None:
        lesson = db.get(Lesson, body.lesson_id)
        if lesson is None:
            raise HTTPException(404, "Lesson not found")
        c = catchup.create_for_lesson(db, s, lesson, body.part, body.unknown, body.extra)
    else:
        raise HTTPException(400, "Say which answer or lesson part was new to you")
    graph = load_graph(db)
    plan = catchup.describe(db, graph, c)
    db.commit()
    bg.add_task(prepare.prepare_session, s.id)
    bg.add_task(_notes_after_catchup, c.id)
    return plan


def _notes_after_catchup(catchup_id: int) -> None:
    """New topics, the question's topic (which now builds on them), their tracks, the map."""
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Catchup
    from swe_tutor.engine.graph import load_graph
    from swe_tutor.vault import notes

    with session_scope() as db:
        c = db.get(Catchup, catchup_id)
        graph = load_graph(db)
        topics = {c.topic_id} | {st["topic_id"] for st in c.steps}
        for tid in topics & set(graph.topics):
            notes.write_topic_note(db, graph, tid)
        for track_id in {graph.topics[t].track_id for t in topics if t in graph.topics}:
            notes.write_track_note(db, graph, track_id, mastery.topic_edges(db))
        notes.write_curriculum_canvas(db, graph)
        notes.write_dashboard(db, graph, mastery.topic_edges(db))


@router.post("/attempts/{attempt_id}/reveal")
def reveal_attempt_answer(attempt_id: int, db: Session = Depends(get_db)) -> dict[str, Any]:
    """The answer to a question you marked "New to me" (normally held back for the retry)."""
    from swe_tutor.engine.session import REVEAL_KEYS

    attempt = db.get(Attempt, attempt_id)
    if attempt is None:
        raise HTTPException(404, "Answer not found")
    return {k: attempt.feedback[k] for k in REVEAL_KEYS if k in attempt.feedback}


@router.get("/catchups")
def list_catchups(status: str = "pending", db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    from sqlalchemy import select

    from swe_tutor.db.models import Catchup
    from swe_tutor.engine import catchup
    from swe_tutor.engine.graph import load_graph

    graph = load_graph(db)
    return [catchup.describe(db, graph, c) | {"concepts": [x["name"] for x in c.concepts if x.get("unknown")]}
            for c in db.scalars(select(Catchup).where(Catchup.status == status).order_by(Catchup.created_at))]


class Dispute(BaseModel):
    reason: str


@router.post("/attempts/{attempt_id}/dispute")
def dispute(attempt_id: int, body: Dispute, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Ask Opus to re-grade a free-text answer, considering the learner's argument. The answer then counts
    at its new mark as if it had been marked so from the start (session.regrade). `reply`: the page's new
    result for the answer on screen (None for an earlier one)."""
    attempt = db.get(Attempt, attempt_id)
    if attempt is None:
        raise HTTPException(404, "Attempt not found")
    if attempt.item.kind in grade.AUTO_KINDS:
        raise ValueError("Auto-graded answers can't be disputed: they're checked mechanically.")
    if attempt.context == "interview":
        raise ValueError("Interview answers can't be disputed yet: they're marked as a whole exchange.")
    old = attempt.score
    outcome = grade.regrade_disputed(attempt.item, attempt.response, body.reason)
    attempt.disputed = True
    attempt.score = outcome.score
    attempt.feedback = {**outcome.feedback, "regraded_from": old, "dispute": body.reason}
    if attempt.context == "lesson_help":  # a help card's check question: never counted, nothing to correct
        return {"score": outcome.score, "previous": old, "feedback": attempt.feedback, "reply": None}
    with _answer_lock(attempt.session_id or 0):  # not alongside an answer to the same session
        reply = sess.regrade(db, attempt, old)
        db.commit()
    bg.add_task(_refresh_notes, attempt.item_id)  # its topic's Mistakes note
    return {"score": outcome.score, "previous": old, "feedback": attempt.feedback, "reply": reply}


@router.post("/attempts/{attempt_id}/slip")
def silly_mistake(attempt_id: int, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    """A miss you misread, still on screen: put back what it set off and move on, as if it was never
    asked (engine/slip.py). Returns `slips`: how many you've marked on its topic. The page then asks for
    the next step (`/next`), so a failure writing it leaves the answer erased and can be retried."""
    attempt = db.get(Attempt, attempt_id)
    if attempt is None:
        raise HTTPException(404, "Attempt not found")
    result = slip.undo(db, attempt_id)
    db.commit()
    bg.add_task(_refresh_notes, attempt.item_id)  # its topic's Mistakes note drops the answer
    return result


class ChatBody(BaseModel):
    thread: str
    message: str
    draft: str = ""
    hint_level: int = 0
    # On a lesson step: the lesson and part on screen, which the tutor is shown.
    lesson_id: int | None = None
    part: int | None = None


@router.post("/tutor/chat")
def chat(body: ChatBody) -> StreamingResponse:
    """Server-sent events: `data: {"text": ...}` chunks, then `data: {"done": true, "message_id": ...}`
    (the stored reply, which "Add to the lesson" refers to)."""

    def events():
        saved: dict[str, Any] = {}
        try:
            for chunk in tutor.chat(body.thread, body.message, body.draft, max(0, min(4, body.hint_level)),
                                    lesson_id=body.lesson_id, part=body.part, saved=saved):
                yield f"data: {json.dumps({'text': chunk})}\n\n"
        except LLMError as e:
            yield f"data: {json.dumps({'error': str(e)})}\n\n"
        yield f"data: {json.dumps({'done': True, **saved})}\n\n"

    return StreamingResponse(events(), media_type="text/event-stream")


@router.get("/tutor/history")
def chat_history(thread: str, db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    return [{"id": m.id, "role": m.role, "content": m.content, "created_at": m.created_at.isoformat()}
            for m in tutor.history(db, thread)]


class RunBody(BaseModel):
    code: str
    item_id: int | None = None
    language: str = "python"  # without an item: "python" or "javascript"


class ShellBody(BaseModel):
    item_id: int
    commands: str


@router.post("/shell/run")
def run_shell(body: ShellBody, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Try your commands in a fresh copy of a shell question's starting folder (doesn't submit)."""
    item = db.get(Item, body.item_id)
    if item is None or item.kind != "shell":
        raise HTTPException(404, "Not a shell question")
    run, files, repo = shell_runner.run_commands(item.data.get("starter_code", ""), body.commands)
    return {"stdout": run.stdout, "stderr": run.stderr, "returncode": run.returncode, "timed_out": run.timed_out,
            "files": files, "repo": repo}


class DebugBody(BaseModel):
    item_id: int
    files: dict[str, str]


@router.post("/debug/run")
def run_debug(body: DebugBody, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Run a debugging question's tests with your edits (doesn't submit)."""
    from swe_tutor.runner import code_runner, repo_runner

    item = db.get(Item, body.item_id)
    if item is None or item.kind != "debug":
        raise HTTPException(404, "Not a debugging question")
    start = item.data.get("files") or {}
    edits = {p: t for p, t in body.files.items() if p in start}
    run = code_runner.run_project({**start, **edits}, item.data["tests"])
    return {"ran": run.total > 0, "passed": run.total > 0 and run.passed == run.total and not run.error,
            "returncode": None, "timed_out": run.timed_out, "output": run.output[-3000:], "error": run.error,
            "diff": repo_runner.plain_diff(item, edits)}


class SqlBody(BaseModel):
    item_id: int
    query: str


@router.post("/sql/run")
def run_sql(body: SqlBody, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Try your query on a fresh copy of an SQL question's tables (doesn't submit)."""
    item = db.get(Item, body.item_id)
    if item is None or item.kind != "sql":
        raise HTTPException(404, "Not an SQL question")
    return sql_runner.run_query(item.data.get("starter_code", ""), body.query).as_dict()


class PromptBody(BaseModel):
    item_id: int
    prompt: str


@router.post("/prompt/run")
def run_prompt(body: PromptBody, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Try your prompt on a prompt problem's visible examples (doesn't submit)."""
    from swe_tutor.llm import prompt_runner

    item = db.get(Item, body.item_id)
    if item is None or item.kind != "prompt":
        raise HTTPException(404, "Not a prompt problem")
    visible = [c for c in item.data.get("cases", []) if c.get("visible")]
    db.commit()  # never hold a write lock during Claude calls
    results = prompt_runner.run_cases(body.prompt, visible, item.data.get("check", "label"), item.topic_id)
    return {"results": [{"input": r.input, "expected": r.expected, "output": r.output, "passed": r.passed,
                         "error": r.error} for r in results]}


def _run_interview_code(db: Session, item: Item, code: str) -> dict[str, Any]:
    """Run in an interview drill: only if the company's interviews run code, and only on the
    visible examples (never the hidden tests the answer is marked on)."""
    from swe_tutor.db.models import JobApplication
    from swe_tutor.engine import interview

    app = db.get(JobApplication, item.application_id)
    if app is not None and not interview.round_info(app, "coding")["can_run_code"]:
        raise HTTPException(403, f"{app.company}'s coding interviews don't run code: reason it through instead.")
    examples = (item.data.get("interview") or {}).get("example_tests") or ""
    if examples.strip():
        result = run_tests(code, examples)
        return {"mode": "tests", "passed": result.passed, "total": result.total, "error": result.error,
                "tests": [{"name": c.name, "passed": c.passed, "message": c.message} for c in result.cases],
                "output": result.output[-4000:], "timed_out": result.timed_out, "examples_only": True}
    r = run_python(code, timeout=10)
    return {"mode": "run", "stdout": r.stdout, "stderr": r.stderr, "returncode": r.returncode, "timed_out": r.timed_out}


@router.post("/code/run")
def run_code(body: RunBody, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Run code from the editor. With an item_id, also run that exercise's tests (without grading)."""
    if body.item_id is not None:
        item = db.get(Item, body.item_id)
        if item is not None and item.application_id is not None:
            return _run_interview_code(db, item, body.code)
        if item is not None and item.kind in ("code", "modify", "fix"):
            result = run_tests(body.code, item.data["tests"], language=languages.of_item(item))
            return {"mode": "tests", "passed": result.passed, "total": result.total, "error": result.error,
                    "tests": [{"name": c.name, "passed": c.passed, "message": c.message} for c in result.cases],
                    "output": result.output[-4000:], "timed_out": result.timed_out}
    item = db.get(Item, body.item_id) if body.item_id is not None else None
    language = languages.of_item(item) if item is not None else body.language
    if language not in ("python", "javascript"):
        raise HTTPException(422, f"Can't run {language}")
    r = runner.run_code(body.code, language, timeout=10)
    return {"mode": "run", "stdout": r.stdout, "stderr": r.stderr, "returncode": r.returncode, "timed_out": r.timed_out}
