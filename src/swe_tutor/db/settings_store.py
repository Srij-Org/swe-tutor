"""User-editable settings stored in the `settings` table, with defaults."""

from typing import Any

from sqlalchemy.orm import Session

from swe_tutor.db.models import Setting

OPUS = "claude-opus-5-5"
SONNET = "claude-sonnet-5-5"
HAIKU = "claude-haiku-5-5"

DEFAULTS: dict[str, Any] = {
    # Which model handles each kind of LLM work. Editable on the Settings page.
    "models": {
        "generate_items": SONNET,
        "generate_diagnostic": SONNET,
        "lesson": SONNET,
        "tutor": SONNET,
        # Grading decides what counts as learned, so it gets the strongest model (cost so far is cents).
        "grade": OPUS,
        "grade_deep": OPUS,  # L3+ free response, design answers, explanations, disputes
        "resources": SONNET,  # searching the web for a topic's resources
        "resources_extract": HAIKU,  # turning that search into a list (mechanical)
        "projects": OPUS,
        "code_review": OPUS,
        "lesson_suggestions": OPUS,  # lessons worth building after a code review (llm/lesson_suggestions.py)
        "curriculum_research": OPUS,
        "subject_builder": OPUS,  # drafting a new subject's map (llm/subject_builder.py)
        "breakdown": SONNET,  # the ideas a question relies on ("New to me")
        "catchup_plan": OPUS,  # mapping those ideas to topics, or designing new ones
        "note_check": SONNET,  # is a note in your own words accurate?
        "misconception_match": SONNET,  # is this wrong idea one you've shown before? (engine/misconceptions.py)
        "clarify": SONNET,  # a tutor answer, tidied to keep in the lesson ("Add to the lesson")
        # Answering each new multiple-choice question blind, to check its key: a fast model, and when it
        # disagrees with the key, a stronger one before the question is dropped (llm/generate.py).
        "check_key": HAIKU,
        "check_key_confirm": SONNET,
        # Whether a written question asks for everything it marks: a fast model, and when it finds a point
        # that isn't asked for, a stronger one that decides and repairs the question (llm/quality.py).
        "check_rubric": HAIKU,
        "check_rubric_confirm": SONNET,
        "tutor_help_kind": HAIKU,  # was the tutor asked for help, or what the question means? (llm/tutor.py help_asked)
        "tag_concepts": HAIKU,  # the key concept a question tests, when its writer left it out (llm/quality.py)
        # Which questions are asked open-book, with a reference card beside them (llm/open_book.py).
        "open_book": SONNET,
        # Prompt problems run your prompt as written, on a fast cheap model: what you'd use for
        # classification and extraction at volume (llm/prompt_runner.py).
        "run_learner_prompt": HAIKU,
        # Delegate questions: an agent implements your spec (llm/prompt_runner.py).
        "delegate_impl": SONNET,
        # Interview prep (engine/interview.py). Profiles usually come from files written outside
        # the app (engine/interview_import.py); the in-app research is an optional button.
        "interview_research": OPUS,  # searching the web for a company's current interviews
        "interview_structure": SONNET,  # turning that research into a profile
        "interview_write": SONNET,  # interview questions, once an application's bank runs out
        "interview_own": SONNET,  # preparing a question you pasted in ("Prepare now")
        "interview_breakdown": SONNET,  # small questions on a design question you're stuck on ("Break it down")
        "interview_followup": SONNET,  # choosing the interviewer's next follow-up
        "interviewer": SONNET,  # answering your clarifying questions, in character
        "grade_interview": OPUS,  # marking a whole exchange
        "interview_pair": SONNET,  # the AI pair in AI-assisted coding drills
        "grade_ai_round": OPUS,  # marking an AI-allowed coding round: how you used the AI, and the result
        # Codebase questions written in the app when its bank runs out (llm/codebase_topup.py); most
        # come from Claude Code (the codebase-profile skill). Each is checked against the code.
        "codebase_topup": SONNET,
        # "What this code does" under each code block in a lesson, when the lesson writer left one
        # out or the lesson is from before them (llm/code_notes.py).
        "code_notes": SONNET,
        # "Help me get this" on a lesson part (engine/lesson_help.py): a picture, another example, more
        # depth...; a step-by-step trace gets the stronger model, since every state in it must be right.
        "lesson_help": SONNET,
        "lesson_help_trace": OPUS,
    },

    # Who's learning, in their own words: background, goals, how much they study. Every system
    # prompt includes it (llm/prompts.py LEARNER). Empty: a learner with no particular background.
    "learner_profile": "",
    # Tracks where you already have a strong background: their lessons from L2 up have you try first
    # (engine/session.py choose_style).
    "strong_tracks": [],
    # The subjects you're studying (curriculum/subjects.py): the others' tracks are left alone, like
    # shelved ones (engine/graph.py), and their pages hidden. Empty: a new install, before its Welcome page.
    "active_subjects": [],
    # How much time each subject gets when you study several: {subject id: 0.5 a little, 1 balanced, 2 mostly}.
    "subject_weights": {},
    # The most Claude may cost in a month, across every subject.
    "monthly_budget_usd": 100.0,
    # A subject's own monthly limit (per subject, below), inside the overall one. None: only the overall.
    "subject_budget_usd": None,
    # A subject's accent colour (per subject): one of the app's presets. None: the subject's own.
    "accent": None,
    # The settings of each subject but software engineering, whose are the plain rows above, as
    # before subjects: {subject id: {key in PER_SUBJECT: value}}.
    "subject_settings": {},
    # The subject a device was last in (scope.py), for work done with no request (writing ahead).
    "last_subject": None,
    # A weekly target, not a daily one: a missed day doesn't break it (habits survive missed
    # days, Lally et al., 2010). 420 is about an hour a day.
    "weekly_target_minutes": 420,
    "server_side_fallbacks": True,
    # "subscription": on the Mac, Claude answers through Claude Code signed in to your Claude
    # account (llm/claude_code.py), not API credits. "api": the API key in .env.
    "claude_backend": "api",
    # When the subscription can't answer (usage limit, signed out), use API credits if there's a key;
    # off: wait until it can.
    "subscription_fallback": True,
    "vault_git_autocommit": True,
    # Search for resources in the background when a new topic's lesson starts. Off by default: the
    # topic page's Find resources button searches when you want them (each search is $0.05-0.10).
    "auto_find_resources": False,
    # How many questions/lessons are written in parallel ahead of time.
    "generation_concurrency": 3,
    # After a session, write the next session's questions with the Message Batches API (half price).
    "overnight_batches": True,
    "onboarded": False,
    # Topics to quiz at the start of the next session (after finishing a resource).
    "recall_queue": [],
    # Answers to re-test next session with a new question on the same idea (engine/session.py).
    "follow_ups": [],
    # Levels the learner un-flagged as hard ("topic:level", engine/hard.py).
    "hard_dismissed": [],
    # Set once the produced-answer marks were read from history (scheduler.backfill_produced).
    "produced_backfilled": False,
    # Set once what past answers show at each level was read from history (gates.backfill).
    "gates_backfilled": False,
    # The last answer whose misconceptions were read (engine/misconceptions.py); None: none yet.
    "misconceptions_through": None,
    # Tracks frozen for now (no lessons, no reviews) and open topics set aside (engine/graph.py).
    "shelved_tracks": [],
    "parked_topics": [],
    # Topics a session parked for you (on) and ones you've picked up again (off), and when: {topic id:
    # {"on", "at"}} (engine/pace.py quiet).
    "park_log": {},
    # How many levels you'd learned when you last did a build task (engine/session.py).
    "learned_at_last_build": 0,
    # When a daily session's LeetCode problem was last solved or skipped (engine/session.py leetcode_step).
    "leetcode_step_at": None,
    # The review scheduler fitted to your own reviews (engine/scheduler.py fit_parameters); None: defaults.
    "fsrs_parameters": None,
    "fsrs_fitted_reviews": 0,
    # Past answers re-scored under the current mastery rules (engine/rescore.py), crediting only.
    "rescore_version": 0,
    # Confirmations recorded under the rule before this (engine/scheduler.py reconcile_confirmed).
    "confirm_rule": 0,
    # The learner's T-shape (curriculum/depth.py): deep tracks, levels, and how many topics may be
    # open before new ones wait. None: the curriculum's own targets and no limit.
    "depth_plan": None,
    # When the daily calendar reminder goes off, your local time (GET /api/reminder.ics).
    "reminder_time": "19:00",
    # When each contrast pair was last practised (engine/session.py contrast_reviews): {pair id: ISO time}.
    "contrast_log": {},
    # The most the phone's deployment spends writing questions in a day (engine/prepare.py).
    "cloud_daily_generation_usd": 2.0,
    # Bumped by "Sign out everywhere": every phone sign-in from before stops working (api/auth.py).
    "auth_epoch": 0,
    # What the phone's last scheduled tick planned from; an unchanged tick skips planning (api/cloud.py).
    "cloud_tick_mark": {},
    # What's been read from the shared database this billing month, which starts on `day` (db/meter.py).
    "egress_meter": {"day": 2},
    # How far the Mac has written the vault for changes made elsewhere (vault/catchup_sync.py).
    "vault_sync": {},
    # Topics you've chosen to work toward: the daily plan takes the path to them first (engine/frontier.py).
    "goals": [],
    # Recent and saved picks for custom sessions (engine/custom.py): {name?, topics, tracks, minutes, style}.
    "custom_picks": [],
    # What today's interviews don't ask, left out of interview questions. While an application is
    # active, the listed topics you haven't started aren't offered as new topics in daily sessions
    # (engine/interview.py steering). `unless`: when the exclusion doesn't apply.
    "interview_exclusions": [
        {"label": "Shell and terminal commands", "topic_ids": ["tool-shell", "tool-http-cli"], "unless": ""},
        {"label": "Tool trivia (git commands, editor and IDE features, CLI tools)",
         "topic_ids": ["tool-editor", "tool-git-basics", "tool-git-branching", "tool-github", "tool-linting"],
         "unless": ""},
        {"label": "Exact syntax and API recall (library function names, signatures, flags)", "topic_ids": [],
         "unless": ""},
        {"label": "Maths derivations and proofs", "topic_ids": [],
         "unless": "the role is ML-heavy and the research says they're asked"},
    ],
    # Round types whose technique primer you've read (engine/interview.py PRIMERS).
    "interview_primers_seen": [],
    # Where you are on the interview ladders, and the technique lessons you've had (engine/ladder.py).
    "interview_ladder": {},
}


# Settings each subject has its own of: each subject is its own space (scope.py). A request in a
# subject reads and writes that subject's; with no subject, or in software engineering, they're the
# plain rows. Lists of topic or track ids (goals, shelved tracks, ...) stay shared: every reader
# filters them to the subject it's in.
PER_SUBJECT = frozenset({"learner_profile", "weekly_target_minutes", "subject_budget_usd", "accent", "onboarded",
                         "depth_plan"})


def _subject_of(db: Session, key: str, subject: str | None) -> str | None:
    """The subject whose own value `key` is, if it's kept apart from the plain row: `subject` when
    given, else the subject the request is in. None: the plain row (software engineering's)."""
    if key not in PER_SUBJECT:
        return None
    from swe_tutor import scope
    from swe_tutor.curriculum.subjects import SWE_ID

    sid = subject or scope.current(db)
    return sid if sid and sid != SWE_ID else None


def get_setting(db: Session, key: str, subject: str | None = None) -> Any:
    """A setting's value. `subject`: that subject's own (a PER_SUBJECT key); default: the request's."""
    if (sid := _subject_of(db, key, subject)) is not None:
        own = (get_setting(db, "subject_settings") or {}).get(sid) or {}
        return own[key] if key in own else DEFAULTS.get(key)
    row = db.get(Setting, key)
    if row is None:
        return DEFAULTS.get(key)
    if isinstance(DEFAULTS.get(key), dict) and isinstance(row.value, dict):
        # New default keys (e.g. a new model purpose) appear without a migration.
        return {**DEFAULTS[key], **row.value}
    return row.value


def set_setting(db: Session, key: str, value: Any, subject: str | None = None) -> None:
    """Store a setting: for a PER_SUBJECT key, `subject`'s own (default: the request's)."""
    if (sid := _subject_of(db, key, subject)) is not None:
        everyone = dict(get_setting(db, "subject_settings") or {})
        everyone[sid] = {**(everyone.get(sid) or {}), key: value}
        set_setting(db, "subject_settings", everyone)
        return
    row = db.get(Setting, key)
    if row is None:
        db.add(Setting(key=key, value=value))
    else:
        row.value = value
    if key == "active_subjects":
        from swe_tutor import scope

        scope.check(value or [])  # the subject this request is in may have just been switched on or off


def all_settings(db: Session) -> dict[str, Any]:
    return {key: get_setting(db, key) for key in DEFAULTS}
