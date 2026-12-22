"""Database tables.

SQLite is the source of truth for everything the tutor measures (attempts, mastery,
review schedules, spend). The Obsidian vault is a readable projection of it.
"""

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import JSON, Boolean, DateTime, Float, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.types import TypeDecorator

from swe_tutor.db.base import Base


def utcnow() -> datetime:
    return datetime.now(UTC)


class UTCDateTime(TypeDecorator):
    """Stored as naive UTC (SQLite has no time zones); always returned timezone-aware in UTC."""

    impl = DateTime
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is not None and value.tzinfo is not None:
            value = value.astimezone(UTC).replace(tzinfo=None)
        return value

    def process_result_value(self, value, dialect):
        return value.replace(tzinfo=UTC) if value is not None else None


# ---------------------------------------------------------------- curriculum


class Subject(Base):
    """What's being learned, above tracks (curriculum/subjects.py). Written from the subject files
    on every sync; `data` is the subject.yaml as read, so the phone can rebuild a subject the
    learner added on the Mac."""

    __tablename__ = "subjects"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    name: Mapped[str]
    description: Mapped[str] = mapped_column(Text, default="", server_default="")
    style: Mapped[str] = mapped_column(String, default="hands-on", server_default="hands-on")
    order_index: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    builtin: Mapped[bool] = mapped_column(Boolean, default=True, server_default="1")
    data: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)


class Track(Base):
    __tablename__ = "tracks"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    # The subject this track belongs to (software engineering for every track before subjects).
    subject_id: Mapped[str] = mapped_column(String, default="swe", server_default="swe", index=True)
    name: Mapped[str]
    description: Mapped[str] = mapped_column(Text, default="")
    weight: Mapped[float] = mapped_column(Float, default=1.0)
    order_index: Mapped[int] = mapped_column(Integer, default=0)
    # Level asked by the diagnostic: 3 (apply) for hands-on tracks, 2 (explain) otherwise.
    diagnostic_level: Mapped[int] = mapped_column(Integer, default=2)
    # The programming language this track's code is written in ("python", "javascript"), if any,
    # and whether this is the track that teaches it (curriculum/README.md, "Adding a language").
    language: Mapped[str | None] = mapped_column(String, nullable=True)
    teaches_language: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")

    topics: Mapped[list["Topic"]] = relationship(back_populates="track", order_by="Topic.order_index")


class Topic(Base):
    __tablename__ = "topics"

    id: Mapped[str] = mapped_column(String, primary_key=True)
    track_id: Mapped[str] = mapped_column(ForeignKey("tracks.id"))
    name: Mapped[str]
    summary: Mapped[str] = mapped_column(Text, default="")
    # {"1": "Recall ...", ..., "5": "Design ..."}: what each depth level means for this topic.
    levels: Mapped[dict[str, str]] = mapped_column(JSON, default=dict)
    key_concepts: Mapped[list[str]] = mapped_column(JSON, default=list)
    # Depth at which the topic counts as done for the user's goals.
    target_level: Mapped[int] = mapped_column(Integer, default=3)
    # Repo files the topic teaches from (the codebase-reading track), relative to the project root.
    files: Mapped[list[str]] = mapped_column(JSON, default=list)
    order_index: Mapped[int] = mapped_column(Integer, default=0)
    # Topics added after the track files: the day (YYYY-MM-DD) and why ("Research: ...",
    # "New to you in a question on ..."). None for the curriculum's own topics.
    added_on: Mapped[str | None] = mapped_column(String, nullable=True)
    added_from: Mapped[str | None] = mapped_column(Text, nullable=True)
    # A hands-on lab that practises it (curriculum `lab:`, one of loader.LABS): its questions run
    # for real, e.g. SQL on a throwaway database. None for most topics.
    lab: Mapped[str | None] = mapped_column(String, nullable=True)
    # Overrides its track's language: "none" for a topic with no code in it (HTML and CSS).
    language: Mapped[str | None] = mapped_column(String, nullable=True)

    track: Mapped[Track] = relationship(back_populates="topics")


class Prerequisite(Base):
    """`prereq_id` must reach `required_level` before `topic_id` unlocks.

    `weight` is how much of the prerequisite is practised implicitly when working on the
    dependent topic (Math Academy's "encompassing" weight); it drives implicit review credit.
    """

    __tablename__ = "prerequisites"

    topic_id: Mapped[str] = mapped_column(ForeignKey("topics.id"), primary_key=True)
    prereq_id: Mapped[str] = mapped_column(ForeignKey("topics.id"), primary_key=True)
    required_level: Mapped[int] = mapped_column(Integer, default=2)
    weight: Mapped[float] = mapped_column(Float, default=0.5)


# ---------------------------------------------------------------- learner model


class Mastery(Base):
    """Beta(alpha, beta) belief that the learner passes items for (topic, level)."""

    __tablename__ = "mastery"

    topic_id: Mapped[str] = mapped_column(ForeignKey("topics.id"), primary_key=True)
    level: Mapped[int] = mapped_column(Integer, primary_key=True)
    alpha: Mapped[float] = mapped_column(Float, default=1.0)
    beta: Mapped[float] = mapped_column(Float, default=1.0)
    direct_attempts: Mapped[int] = mapped_column(Integer, default=0)
    # Correct answers in a row at this level, up to the latest (engine/mastery.py STREAK_TO_MASTER).
    streak: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    # True when the belief came only from inference (diagnostic implication), not direct answers.
    inferred: Mapped[bool] = mapped_column(Boolean, default=False)
    # A learned level whose last answer was a miss: still learned; a second miss in a row loses it.
    lapsed: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    # When a level's belief crossed the line, if that doesn't learn it yet: a hard level, or L4 and L5 right
    # on one day only, counts as learned once it's answered right on a later day (engine/award.py rules).
    provisional_since: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True)
    # A right answer you produced (written, traced, worked out or run: mastery.PRODUCED_KINDS) at
    # this level or deeper. A level that asks for one isn't learned on picked answers alone.
    produced: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    # The rest of what a level asks for besides right answers (mastery.Gate), shown at this level or
    # deeper: a right answer outside a lesson, one that applies the idea, and the topic's key concepts:
    # {concept: "right" | "waived" | how many times writing a question on it failed}. The concepts are
    # only read when asked for: every page reads every belief, and they'd double what that costs.
    practised: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    applied: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    covered: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, server_default="{}", deferred=True)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


class ReviewLog(Base):
    """Every review of a (topic, level), for fitting the review scheduler to your memory
    (engine/scheduler.py fit_parameters). implicit: credited by other work, not asked."""

    __tablename__ = "review_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    topic_id: Mapped[str] = mapped_column(String, index=True)
    level: Mapped[int] = mapped_column(Integer)
    rating: Mapped[int] = mapped_column(Integer)  # fsrs.Rating: 1 Again, 2 Hard, 3 Good, 4 Easy
    implicit: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    reviewed_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


class LearnerNote(Base):
    """A note in your own words on a topic and level, usually written right after a mistake
    (engine/notes.py). `check`: Claude's accuracy check, {"ok", "comment", "checked_at"}."""

    __tablename__ = "learner_notes"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    topic_id: Mapped[str] = mapped_column(String, index=True)
    level: Mapped[int] = mapped_column(Integer)
    text: Mapped[str] = mapped_column(Text)
    attempt_id: Mapped[int | None] = mapped_column(
        ForeignKey("attempts.id", name="fk_learner_notes_attempt_id_attempts"), nullable=True
    )
    item_id: Mapped[int | None] = mapped_column(
        ForeignKey("items.id", name="fk_learner_notes_item_id_items"), nullable=True
    )
    part: Mapped[str] = mapped_column(String, default="", server_default="")  # a lesson part's skill
    check: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    archived: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


class Clarification(Base):
    """Something in a lesson part that wasn't obvious, asked of the tutor and kept ("Add to the
    lesson", engine/clarifications.py): shown folded under that part from then on. Keyed by topic,
    level and the part's skill, so a rewritten lesson keeps it."""

    __tablename__ = "clarifications"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    topic_id: Mapped[str] = mapped_column(String, index=True)
    level: Mapped[int] = mapped_column(Integer)
    part: Mapped[str] = mapped_column(String, default="", server_default="")  # "" : a lesson without parts
    question: Mapped[str] = mapped_column(Text)
    answer: Mapped[str] = mapped_column(Text)
    archived: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


class LessonHelp(Base):
    """One card of help on a lesson part ("Help me get this", engine/lesson_help.py): a picture, a
    trace, another example and so on. Keyed like Clarification (topic, level, the part's skill), so
    a rewritten lesson keeps it. Lasts 30 days unless kept (expires_at None)."""

    __tablename__ = "lesson_help"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    topic_id: Mapped[str] = mapped_column(String, index=True)
    level: Mapped[int] = mapped_column(Integer)
    part: Mapped[str] = mapped_column(String, default="", server_default="")  # "" : a lesson without parts
    kind: Mapped[str] = mapped_column(String)  # lesson_help.KINDS
    focus: Mapped[str] = mapped_column(Text, default="", server_default="")  # the bit asked about; "" : the part
    content: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)  # schemas.HelpCard without its check
    item_id: Mapped[int | None] = mapped_column(Integer, nullable=True)  # the check question written with it
    round: Mapped[int] = mapped_column(Integer, default=0, server_default="0")  # 1-2: a "Still not clear" rewrite
    kept: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    archived: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    expires_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


class Misconception(Base):
    """A wrong idea you've shown, kept across answers (engine/misconceptions.py): the same idea in
    other words is the same row. From its second time it gets its own spaced checks, and two right
    checks in a row count it as fixed. Never from codebase or interview answers."""

    __tablename__ = "misconceptions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    topic_id: Mapped[str] = mapped_column(String, index=True)
    level: Mapped[int] = mapped_column(Integer)
    text: Mapped[str] = mapped_column(Text)  # its first wording
    count: Mapped[int] = mapped_column(Integer, default=1)
    first_seen: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    last_seen: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    last_attempt_id: Mapped[int] = mapped_column(Integer)  # the latest answer that showed it: what a check re-tests
    due: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True, index=True)  # its next check
    rights: Mapped[int] = mapped_column(Integer, default=0, server_default="0")  # right checks in a row
    fixed_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True)


class LessonSuggestion(Base):
    """A lesson worth building, found in a project or LeetCode review (llm/lesson_suggestions.py).
    Only a suggestion until the learner builds it (engine/lesson_build.py). The same gap seen in
    a later review adds to `sources` rather than making a second row."""

    __tablename__ = "lesson_suggestions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    subject_id: Mapped[str] = mapped_column(String, default="swe", server_default="swe", index=True)
    title: Mapped[str] = mapped_column(Text)
    covers: Mapped[list[str]] = mapped_column(JSON, default=list)  # what the lesson would teach
    topic_id: Mapped[str | None] = mapped_column(String, nullable=True)  # the topic that teaches it; None: a new one
    level: Mapped[int] = mapped_column(Integer)
    # With no topic_id, the topic it would add: {track_id, name, summary, key_terms, prereq_ids}, and for
    # a follow-on, the ids of the suggestions it grew from (builds_on) and comes after (after).
    proposal: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    # What showed the gap, oldest first: {kind: milestone|leetcode|request|follow_on, id, title, why,
    # points, old}. request: the learner asked for it in their own words; follow_on: it takes the built
    # lesson with that id further. points: which of the review's points; old: that milestone has been reviewed again since.
    sources: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    status: Mapped[str] = mapped_column(String, default="suggested")  # suggested | dismissed | built | studied
    lesson_id: Mapped[int | None] = mapped_column(Integer, nullable=True)  # once built (engine/lesson_build.py)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    last_seen: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


class ProgressEvent(Base):
    """A level learned, confirmed by its first spaced review, or lost: the Progress tab's history.
    "inferred": a level the diagnostic found you knew; "forgotten": one only inferred, given up.
    engine/history.py works out the levels held from these and keeps them true."""

    __tablename__ = "progress_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    topic_id: Mapped[str] = mapped_column(String, index=True)
    level: Mapped[int] = mapped_column(Integer)
    kind: Mapped[str] = mapped_column(String)  # learned | inferred | confirmed | unconfirmed | lost | forgotten
    estimated: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")  # backfilled
    at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow, index=True)


class ReviewUnit(Base):
    """FSRS memory unit for one (topic, level). Each review draws a fresh item."""

    __tablename__ = "review_units"

    topic_id: Mapped[str] = mapped_column(ForeignKey("topics.id"), primary_key=True)
    level: Mapped[int] = mapped_column(Integer, primary_key=True)
    card: Mapped[dict[str, Any]] = mapped_column(JSON)
    due: Mapped[datetime] = mapped_column(UTCDateTime(), index=True)
    reps: Mapped[int] = mapped_column(Integer, default=0)
    lapses: Mapped[int] = mapped_column(Integer, default=0)
    implicit_reps: Mapped[int] = mapped_column(Integer, default=0)
    last_review: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True)


# ---------------------------------------------------------------- items & attempts


class Item(Base):
    """A question in the reusable bank.

    kind: mcq | short | predict_output | parsons | code | scenario | design | explain
    data holds kind-specific fields: choices/answer_index, expected_output, lines, tests,
    starter_code, rubric, reference_answer, explanation.
    """

    __tablename__ = "items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    topic_id: Mapped[str] = mapped_column(ForeignKey("topics.id"), index=True)
    level: Mapped[int] = mapped_column(Integer, index=True)
    kind: Mapped[str]
    prompt: Mapped[str] = mapped_column(Text)
    data: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    difficulty: Mapped[int] = mapped_column(Integer, default=2)  # 1 easy, 2 medium, 3 hard
    model: Mapped[str] = mapped_column(String, default="")
    times_used: Mapped[int] = mapped_column(Integer, default=0)
    last_used_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True)
    retired: Mapped[bool] = mapped_column(Boolean, default=False)
    # Set for questions about a resource the learner finished (asked in their next sessions).
    resource_id: Mapped[int | None] = mapped_column(ForeignKey("resources.id"), nullable=True, index=True)
    # Set for interview questions written for one job application: they're asked only in its
    # drills, never in daily, focus or phone sessions (generate.load_bank leaves them out).
    application_id: Mapped[int | None] = mapped_column(ForeignKey("applications.id"), nullable=True, index=True)
    # Set for questions about a codebase you're studying (engine/codebase.py). Their topic is always
    # one of that repo's own topics, so they never mix into a curriculum topic's bank.
    repo_id: Mapped[int | None] = mapped_column(
        ForeignKey("repos.id", name="fk_items_repo_id_repos"), nullable=True, index=True
    )
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


class Attempt(Base):
    __tablename__ = "attempts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    item_id: Mapped[int] = mapped_column(ForeignKey("items.id"), index=True)
    session_id: Mapped[int | None] = mapped_column(ForeignKey("study_sessions.id"), nullable=True)
    # diagnostic | lesson | review | practice | explain | remediation
    context: Mapped[str]
    response: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    dont_know: Mapped[bool] = mapped_column(Boolean, default=False)
    confidence: Mapped[int | None] = mapped_column(Integer, nullable=True)  # 1..4
    duration_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    score: Mapped[float] = mapped_column(Float, default=0.0)
    feedback: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    hints_used: Mapped[int] = mapped_column(Integer, default=0)
    assisted: Mapped[bool] = mapped_column(Boolean, default=False)
    graded_by: Mapped[str] = mapped_column(String, default="auto")
    disputed: Mapped[bool] = mapped_column(Boolean, default=False)
    # Not counted as evidence anywhere (mastery, stats, Mistakes): an answer to a kind of question
    # since retired as a poor measure, e.g. prose explanations in maths (engine/rescore.py).
    discounted: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    # A miss you marked as a silly mistake (a misread) while its result was on screen: what it set off
    # was put back, and it's discounted too. Kept so the slips on a topic can be counted (engine/slip.py).
    slip: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow, index=True)

    item: Mapped[Item] = relationship(lazy="selectin")  # loaded in one query for a list of answers


class StudySession(Base):
    __tablename__ = "study_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    kind: Mapped[str]  # daily | pocket | focus | diagnostic | interview
    track_id: Mapped[str | None] = mapped_column(String, nullable=True)
    started_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    ended_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True)
    # Queue of planned steps plus diagnostic state; see engine.session_planner / engine.diagnostic.
    state: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    summary: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    # The subject it was in (each subject is its own space, scope.py); None for one that spanned
    # several. Sessions from before subjects were all software engineering's.
    subject_id: Mapped[str | None] = mapped_column(String, nullable=True, server_default="swe")
    # Seconds the session page was open, visible and in use (input in the last two minutes), as the
    # page reports it: its study time. None for sessions from before, which keep the gap rule
    # (engine/stats.py session_minutes).
    active_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)


class Lesson(Base):
    """Cached generated lesson content for (topic, level, style)."""

    __tablename__ = "lessons"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    topic_id: Mapped[str] = mapped_column(ForeignKey("topics.id"), index=True)
    level: Mapped[int] = mapped_column(Integer)
    style: Mapped[str]  # worked | try_first
    content: Mapped[dict[str, Any]] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


class ChatMessage(Base):
    __tablename__ = "chat_messages"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    thread: Mapped[str] = mapped_column(String, index=True)  # item:<id> | topic:<id> | general
    role: Mapped[str]  # user | assistant
    content: Mapped[str] = mapped_column(Text)
    hint_level: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


class Explanation(Base):
    """The learner's own graded explanation of a topic (Feynman check)."""

    __tablename__ = "explanations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    topic_id: Mapped[str] = mapped_column(ForeignKey("topics.id"), index=True)
    level: Mapped[int] = mapped_column(Integer)
    text: Mapped[str] = mapped_column(Text)
    score: Mapped[float] = mapped_column(Float)
    feedback: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


# ---------------------------------------------------------------- resources & projects


class Resource(Base):
    __tablename__ = "resources"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    topic_id: Mapped[str] = mapped_column(ForeignKey("topics.id"), index=True)
    url: Mapped[str]
    title: Mapped[str]
    kind: Mapped[str]  # article | video | book | docs | course | lab | leetcode
    why: Mapped[str] = mapped_column(Text, default="")
    est_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    level: Mapped[str] = mapped_column(String, default="beginner")
    free: Mapped[bool] = mapped_column(Boolean, default=True)
    author: Mapped[str] = mapped_column(String, default="")
    status: Mapped[str] = mapped_column(String, default="todo")  # todo | doing | done | skipped
    rating: Mapped[int | None] = mapped_column(Integer, nullable=True)
    validated: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    completed_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True)


class LeetCodeProblem(Base):
    __tablename__ = "leetcode_problems"

    slug: Mapped[str] = mapped_column(String, primary_key=True)
    title: Mapped[str]
    difficulty: Mapped[str]
    pattern: Mapped[str]
    premium: Mapped[bool] = mapped_column(Boolean, default=False)
    topic_id: Mapped[str | None] = mapped_column(ForeignKey("topics.id"), nullable=True)
    order_index: Mapped[int] = mapped_column(Integer, default=0)
    status: Mapped[str] = mapped_column(String, default="todo")  # todo | solved
    solution: Mapped[str] = mapped_column(Text, default="")
    review: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    card: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    due: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True)
    solved_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True)


class LeetCodeSubmission(Base):
    """One pasted solution and its review, kept so you can look back at every attempt (the
    problem itself holds only the latest, for scheduling)."""

    __tablename__ = "leetcode_submissions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    slug: Mapped[str] = mapped_column(ForeignKey("leetcode_problems.slug"), index=True)
    code: Mapped[str] = mapped_column(Text, default="")
    minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    used_help: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    review: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    submitted_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


class Project(Base):
    __tablename__ = "projects"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    title: Mapped[str]
    pitch: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String, default="proposed")  # proposed|active|done|dropped
    topic_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    est_hours: Mapped[int | None] = mapped_column(Integer, nullable=True)
    scale_challenges: Mapped[list[str]] = mapped_column(JSON, default=list)
    stack: Mapped[list[str]] = mapped_column(JSON, default=list)
    repo_path: Mapped[str] = mapped_column(String, default="")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)

    milestones: Mapped[list["Milestone"]] = relationship(
        back_populates="project", order_by="Milestone.order_index", cascade="all, delete-orphan"
    )


class Milestone(Base):
    __tablename__ = "milestones"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id"))
    order_index: Mapped[int] = mapped_column(Integer)
    title: Mapped[str]
    description: Mapped[str] = mapped_column(Text, default="")
    acceptance: Mapped[list[str]] = mapped_column(JSON, default=list)
    topic_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    status: Mapped[str] = mapped_column(String, default="todo")  # todo | doing | done
    review: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    notes: Mapped[str] = mapped_column(Text, default="", server_default="")  # the learner's, from Submit for review

    project: Mapped[Project] = relationship(back_populates="milestones")


# ---------------------------------------------------------------- ops


class LLMCall(Base):
    __tablename__ = "llm_calls"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    purpose: Mapped[str] = mapped_column(String, index=True)
    model: Mapped[str]
    input_tokens: Mapped[int] = mapped_column(Integer, default=0)
    output_tokens: Mapped[int] = mapped_column(Integer, default=0)
    cache_read_tokens: Mapped[int] = mapped_column(Integer, default=0)
    cache_write_tokens: Mapped[int] = mapped_column(Integer, default=0)
    web_searches: Mapped[int] = mapped_column(Integer, default=0)
    cost_usd: Mapped[float] = mapped_column(Float, default=0.0)
    ok: Mapped[bool] = mapped_column(Boolean, default=True)
    error: Mapped[str] = mapped_column(Text, default="")
    # How long the call took, so slow purposes (e.g. grading while you wait) can be found.
    duration_ms: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow, index=True)
    # The subject the call was for (its topic's, else the request's: scope.py), so spend can be
    # counted per subject; None for one about no subject. Calls from before subjects: software
    # engineering's.
    subject_id: Mapped[str | None] = mapped_column(String, nullable=True, server_default="swe")


class Catchup(Base):
    """A detour to learn the ideas a question or a lesson part relied on that the learner had
    never met.

    Created from "New to me": the unfamiliar concepts become lessons and practice on existing
    or newly added topics, then the original question (or lesson part) comes back.
    """

    __tablename__ = "catchups"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    session_id: Mapped[int | None] = mapped_column(ForeignKey("study_sessions.id"), nullable=True)
    # The question it came from, or None for one from a lesson part (lesson_id, part).
    item_id: Mapped[int | None] = mapped_column(ForeignKey("items.id"), nullable=True)
    lesson_id: Mapped[int | None] = mapped_column(ForeignKey("lessons.id"), nullable=True)
    part: Mapped[int | None] = mapped_column(Integer, nullable=True)  # None: a lesson without parts
    attempt_id: Mapped[int | None] = mapped_column(ForeignKey("attempts.id"), nullable=True)
    topic_id: Mapped[str] = mapped_column(ForeignKey("topics.id"))
    # [{"name", "what", "unknown", "topic_id", "level", "new"}]
    concepts: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    extra: Mapped[str] = mapped_column(Text, default="")
    # The steps it adds to a session, so a pending catch-up can lead the next one.
    steps: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    # active (in a session) | pending (waiting for the next session) | done | dismissed
    status: Mapped[str] = mapped_column(String, default="active", index=True)
    depth: Mapped[int] = mapped_column(Integer, default=1)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    completed_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True)


class LLMBatch(Base):
    """A Message Batches API job that stocks up questions and lessons at half price."""

    __tablename__ = "llm_batches"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    batch_id: Mapped[str] = mapped_column(String, unique=True)
    # in_progress -> collected | failed
    status: Mapped[str] = mapped_column(String, default="in_progress", index=True)
    # custom_id -> what the request asks for: {"kind", "topic_id", "level", "kinds", "purpose", "style"}
    requests: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    # After collection: {"items": n, "lessons": n, "errored": n, "cost_usd": x}
    result: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    collected_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True)
    # mac: questions and lessons for the Mac's next session. phone: phone-format review questions
    # (the phone's deployment collects only these; the Mac's need code runners to check).
    scope: Mapped[str] = mapped_column(String, default="mac", server_default="mac")


class Setting(Base):
    __tablename__ = "settings"

    key: Mapped[str] = mapped_column(String, primary_key=True)
    value: Mapped[Any] = mapped_column(JSON)


class PrepLease(Base):
    """Who is writing a preparation job right now (engine/prepare, db/leases): the Mac's workers
    and the phone's deployment share one database, and mustn't both write the same questions.
    A job that keeps failing backs off (failed_until) instead of being retried on every tick."""

    __tablename__ = "prep_leases"

    key: Mapped[str] = mapped_column(String, primary_key=True)
    holder: Mapped[str] = mapped_column(String, default="")
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    failures: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    failed_until: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True)


class LoginAttempt(Base):
    """Sign-ins to the phone's deployment, for rate limiting (api/auth)."""

    __tablename__ = "login_attempts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow, index=True)
    ip_hash: Mapped[str] = mapped_column(String, default="")
    ok: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")


# ---------------------------------------------------------------- interview prep


class JobApplication(Base):
    """A job you're preparing to interview for: a company and a role, its interview profile
    (rounds, format, focus topics, reported questions, the bar; engine/interview.py), and how your
    drills for it are going.

    source: imported (a profile file written outside the app, engine/interview_import.py) |
    researched (the in-app web research) | manual. status: active | archived; an active one with a
    reviewed profile steers daily learning toward its focus topics.
    state: per round, the strictness stage and recent marks; the hash of the last imported file,
    and whether the profile was edited in the app since.
    """

    __tablename__ = "applications"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    slug: Mapped[str | None] = mapped_column(String, nullable=True, unique=True)
    source: Mapped[str] = mapped_column(String, default="manual", server_default="manual")
    company: Mapped[str]
    role: Mapped[str]
    job_description: Mapped[str] = mapped_column(Text, default="", server_default="")
    status: Mapped[str] = mapped_column(String, default="active", server_default="active")
    profile: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    state: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    debriefs: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    researched_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    archived_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True)


class LearnerDocument(Base):
    """Long text about you that the interview writer reads: kind "cv". Kept out of the settings
    table, which the phone's allowlist serves."""

    __tablename__ = "learner_documents"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    kind: Mapped[str] = mapped_column(String, unique=True)
    text: Mapped[str] = mapped_column(Text, default="")
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


class InterviewCard(Base):
    """An interview problem's own review schedule (FSRS), so it comes back to be re-solved from
    scratch, as LeetCode problems do."""

    __tablename__ = "interview_cards"

    item_id: Mapped[int] = mapped_column(ForeignKey("items.id"), primary_key=True)
    application_id: Mapped[int] = mapped_column(ForeignKey("applications.id"), index=True)
    card: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    due: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True, index=True)
    reps: Mapped[int] = mapped_column(Integer, default=0)
    lapses: Mapped[int] = mapped_column(Integer, default=0)
    last_score: Mapped[float | None] = mapped_column(Float, nullable=True)
    last_attempt_id: Mapped[int | None] = mapped_column(Integer, nullable=True)


class KeyTerm(Base):
    """A key term in the shared catalogue (engine/key_terms.py): one idea a design question leans
    on, the same in every drill, so a term got in one is got in all. Its check questions are items
    with `interview.term` naming it (by its id or one of its aliases)."""

    __tablename__ = "key_terms"

    id: Mapped[str] = mapped_column(String(80), primary_key=True)
    name: Mapped[str] = mapped_column(String(160))
    card: Mapped[str] = mapped_column(Text)
    # Other ids that mean the same idea (an older or another profile's name for it).
    aliases: Mapped[list[str]] = mapped_column(JSON, default=list)
    topic_id: Mapped[str | None] = mapped_column(String(80), nullable=True)
    # builtin (curriculum/key-terms.yaml) | profile | written | mistakes
    source: Mapped[str] = mapped_column(String(20), default="builtin", server_default="builtin")
    # The application whose file or drill added it (none for builtin terms).
    application_id: Mapped[int | None] = mapped_column(ForeignKey("applications.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)


# ---------------------------------------------------------------- codebases


class Repo(Base):
    """A codebase you're studying (engine/codebase.py, docs/CODEBASES.md): a repo folder or a
    GitHub clone, pinned to one commit, with its breakdown, its own track of topics and a bank of
    questions, all written by a Claude Code run and imported with no model calls.

    source: path (read where it is) | url (shallow-cloned into data/repos/<slug>/clone). modes:
    what you want from it (engine/codebase.py MODES). private: the code and anything quoting it stay
    on this Mac (engine/repo_store.py): `profile` is then empty and the breakdown lives in the
    repo's local store. state: the import's hash, topics whose questions ran out, and the like.
    """

    __tablename__ = "repos"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    slug: Mapped[str] = mapped_column(String, unique=True)
    name: Mapped[str]
    source: Mapped[str] = mapped_column(String, default="path", server_default="path")
    location: Mapped[str] = mapped_column(String, default="", server_default="")  # the path or URL you gave
    path: Mapped[str] = mapped_column(String, default="", server_default="")  # where the code is read from
    commit_sha: Mapped[str] = mapped_column(String, default="", server_default="")  # the analysed commit
    scope: Mapped[str] = mapped_column(String, default="", server_default="")  # a folder, for big repos
    owner: Mapped[str] = mapped_column(String, default="others", server_default="others")  # me | others
    modes: Mapped[list[str]] = mapped_column(JSON, default=list)
    private: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    status: Mapped[str] = mapped_column(String, default="active", server_default="active")  # active | archived
    profile: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    state: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    # Your own project, linked to an interview past-work entry (its Defend questions join those drills).
    application_id: Mapped[int | None] = mapped_column(
        ForeignKey("applications.id", name="fk_repos_application_id_applications"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow)
    imported_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True)
    archived_at: Mapped[datetime | None] = mapped_column(UTCDateTime(), nullable=True)
