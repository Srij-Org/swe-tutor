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
        "resources": SONNET,
        "projects": OPUS,
        "code_review": OPUS,
        "curriculum_research": OPUS,
        "breakdown": SONNET,  # the ideas a question relies on ("New to me")
        "catchup_plan": OPUS,  # mapping those ideas to topics, or designing new ones
        "note_check": SONNET,  # is a note in your own words accurate?
        "check_key": SONNET,  # answering each new multiple-choice question blind, to check its key
        # Prompt problems run your prompt as written, on a fast cheap model: what you'd use for
        # classification and extraction at volume (llm/prompt_runner.py).
        "run_learner_prompt": HAIKU,
        # Delegate questions: an agent implements your spec (llm/prompt_runner.py).
        "delegate_impl": SONNET,
    },
    "monthly_budget_usd": 100.0,
    # A weekly target, not a daily one: a missed day doesn't break it (habits survive missed
    # days, Lally et al., 2010). 420 is about an hour a day.
    "weekly_target_minutes": 420,
    "server_side_fallbacks": True,
    "vault_git_autocommit": True,
    # Search for resources in the background when a new topic's lesson starts.
    "auto_find_resources": True,
    # How many questions/lessons are written in parallel ahead of time.
    "generation_concurrency": 3,
    # After a session, write the next session's questions with the Message Batches API (half price).
    "overnight_batches": True,
    "onboarded": False,
    # Topics to quiz at the start of the next session (after finishing a resource).
    "recall_queue": [],
    # Answers to re-test next session with a new question on the same idea (engine/session.py).
    "follow_ups": [],
    # How many levels you'd learned when you last did a build task (engine/session.py).
    "learned_at_last_build": 0,
    # The review scheduler fitted to your own reviews (engine/scheduler.py fit_parameters); None: defaults.
    "fsrs_parameters": None,
    "fsrs_fitted_reviews": 0,
    # Past answers re-scored under the current mastery rules (engine/rescore.py), crediting only.
    "rescore_version": 0,
    # The most the phone's deployment spends writing questions in a day (engine/prepare.py).
    "cloud_daily_generation_usd": 2.0,
    # Bumped by "Sign out everywhere": every phone sign-in from before stops working (api/auth.py).
    "auth_epoch": 0,
    # How far the Mac has written the vault for changes made elsewhere (vault/catchup_sync.py).
    "vault_sync": {},
    # Topics you've chosen to work toward: the daily plan takes the path to them first (engine/frontier.py).
    "goals": [],
}


def get_setting(db: Session, key: str) -> Any:
    row = db.get(Setting, key)
    if row is None:
        return DEFAULTS.get(key)
    if isinstance(DEFAULTS.get(key), dict) and isinstance(row.value, dict):
        # New default keys (e.g. a new model purpose) appear without a migration.
        return {**DEFAULTS[key], **row.value}
    return row.value


def set_setting(db: Session, key: str, value: Any) -> None:
    row = db.get(Setting, key)
    if row is None:
        db.add(Setting(key=key, value=value))
    else:
        row.value = value


def all_settings(db: Session) -> dict[str, Any]:
    return {key: get_setting(db, key) for key in DEFAULTS}
