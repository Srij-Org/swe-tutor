"""Thin wrapper around the Anthropic SDK.

Responsibilities:
- pick the model and effort for each *purpose* (configurable on the Settings page)
- structured outputs via Pydantic, streaming for chat, web search for resource finding
- server-side refusal fallbacks (on by default; can be switched off in Settings)
- log every call's tokens and cost, and enforce the monthly budget
- on the Mac, optionally answer through Claude Code on the learner's Claude subscription instead
  of API credits (`claude_backend` setting, llm/claude_code.py), falling back to the API or pausing
"""

import logging
import time
from collections.abc import Iterator
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, TypeVar

import anthropic
from pydantic import BaseModel, ValidationError
from sqlalchemy import func, null, select

from swe_tutor import scope
from swe_tutor.config import get_settings
from swe_tutor.curriculum import subjects
from swe_tutor.db.base import session_scope
from swe_tutor.db.models import LLMCall
from swe_tutor.db.settings_store import get_setting
from swe_tutor.llm import claude_code, prompts

log = logging.getLogger(__name__)

T = TypeVar("T", bound=BaseModel)

FALLBACK_BETA = "server-side-fallback-2026-07-01"

# USD per million tokens: (input, output, cache read, cache write 5m)
PRICES: dict[str, tuple[float, float, float, float]] = {
    "claude-opus-5-5": (4.0, 20.0, 0.20, 5.0),
    "claude-sonnet-5-5": (2.0, 10.0, 0.10, 2.5),
    "claude-haiku-5-5": (0.10, 0.50, 0.01, 0.125),
    "claude-opus-5": (5.0, 25.0, 0.50, 6.25),
    "claude-opus-4-8": (5.0, 25.0, 0.50, 6.25),
    "claude-sonnet-5": (2.0, 10.0, 0.20, 2.5),
    "claude-haiku-4-5": (1.0, 5.0, 0.10, 1.25),
}
WEB_SEARCH_USD = 10.0 / 1000

EFFORT: dict[str, str] = {
    # Question writing runs at low effort for speed; every generated item is still validated.
    "generate_items": "low",
    "generate_diagnostic": "low",
    "lesson": "medium",
    "tutor": "low",
    "grade": "low",
    "grade_deep": "medium",
    "resources": "medium",
    "resources_extract": "low",
    "projects": "high",
    "code_review": "high",
    "lesson_suggestions": "medium",
    "curriculum_research": "high",
    "subject_builder": "high",
    "breakdown": "low",
    "catchup_plan": "medium",
    "note_check": "low",
    "misconception_match": "low",
    "clarify": "low",
    # Answer keys are checked carefully: a wrong key teaches the wrong thing.
    "check_key": "medium",
    "check_key_confirm": "medium",
    "check_rubric": "low",
    "check_rubric_confirm": "medium",
    "tutor_help_kind": "low",
    "tag_concepts": "low",
    "open_book": "low",
    "run_learner_prompt": "low",
    "delegate_impl": "low",
    "interview_research": "high",
    "interview_structure": "low",
    "interview_write": "low",
    "interview_own": "medium",
    "interview_breakdown": "low",
    "interview_followup": "low",
    "interviewer": "low",
    "grade_interview": "medium",
    "interview_pair": "low",
    "grade_ai_round": "medium",
    "codebase_topup": "low",
    "code_notes": "low",
    "lesson_help": "medium",
    "lesson_help_trace": "medium",
}


# Purposes that stop working once the monthly budget is spent. Studying (grading, tutoring,
# generating practice) keeps working so a session is never cut off halfway; the UI warns.
NON_ESSENTIAL = {"misconception_match", "resources", "resources_extract", "projects", "code_review", "lesson_suggestions", "curriculum_research", "subject_builder", "interview_research",
                 "interview_structure", "interview_own", "open_book", "codebase_topup",
                 "code_notes", "check_rubric", "check_rubric_confirm"}


class LLMError(Exception):
    """Something the UI should show to the user. `code` tells the page which it is (its link to Settings or billing), in a
    request's reply (with `status`) and in a job that failed (engine/jobs.py)."""

    code, status = "llm", 502


class NoAPIKey(LLMError):
    code, status = "no_api_key", 400


class BudgetExceeded(LLMError):
    code, status = "budget", 402


class Refused(LLMError):
    code, status = "refused", 422


class NoCredits(LLMError):
    code, status = "billing", 402


class RateLimited(LLMError):
    pass


class SubscriptionUnavailable(LLMError):
    """The Claude subscription was chosen, but Claude Code can't answer (not installed or signed in)."""


def _api_message(e: anthropic.APIError) -> str:
    """The human-readable message inside an API error body (not the raw JSON)."""
    body = getattr(e, "body", None)
    if isinstance(body, dict) and isinstance(body.get("error"), dict):
        return str(body["error"].get("message") or e.message)
    return e.message


def friendly_error(e: anthropic.APIError) -> LLMError:
    """Translate an SDK error into a message the learner can act on."""
    msg = _api_message(e)
    if "credit balance" in msg.lower():
        return NoCredits(
            "Your Anthropic account has no API credits. Add credits at platform.claude.com → Settings → "
            "Billing (API billing is separate from a Claude.ai subscription), then try again."
        )
    if isinstance(e, anthropic.AuthenticationError):
        if get_settings().mode == "cloud":  # the phone has no Settings
            return NoAPIKey("The phone's Anthropic API key was rejected: replace ANTHROPIC_API_KEY in its deployment's "
                            "environment variables in Vercel, then redeploy.")
        return NoAPIKey("The Anthropic API key was rejected. Paste a working key in Settings → Claude.")
    if isinstance(e, anthropic.RateLimitError):
        return RateLimited("Rate limited by the Claude API. Wait a minute and try again.")
    if isinstance(e, anthropic.BadRequestError):
        return LLMError(f"Claude API rejected the request: {msg}")
    if isinstance(e, anthropic.APIStatusError):
        return LLMError(f"Claude API error ({e.status_code}): {msg}. Try again shortly.")
    if isinstance(e, anthropic.APIConnectionError):
        return LLMError("Couldn't reach the Claude API. Check your internet connection.")
    return LLMError(f"Claude API error: {msg}")


def check_key(key: str) -> bool:
    """Ask Anthropic whether `key` works, by listing models (free). True if it does, False if
    Anthropic couldn't be reached to say; raises NoAPIKey if it turns the key down."""
    try:
        anthropic.Anthropic(api_key=key, max_retries=1, timeout=15.0).models.list(limit=1)
    except (anthropic.AuthenticationError, anthropic.PermissionDeniedError) as e:
        raise NoAPIKey("Anthropic didn't accept that key. Copy it again from the Claude Console (it starts with "
                       "sk-ant-) and paste the whole thing.") from e
    except anthropic.APIError:
        return False
    return True


@dataclass
class CallResult:
    text: str
    message: Any


def _price(model: str, usage: Any) -> float:
    inp, out, cread, cwrite = PRICES.get(model, PRICES["claude-opus-5-5"])
    cost = (
        (usage.input_tokens or 0) * inp
        + (usage.output_tokens or 0) * out
        + (getattr(usage, "cache_read_input_tokens", 0) or 0) * cread
        + (getattr(usage, "cache_creation_input_tokens", 0) or 0) * cwrite
    ) / 1_000_000
    stu = getattr(usage, "server_tool_use", None)
    if stu is not None:
        cost += (getattr(stu, "web_search_requests", 0) or 0) * WEB_SEARCH_USD
    return cost


# The subject of the call being made, for its cost log row (LLMCall.subject_id): set when its system
# prompt is built (`LLMClient._system`, once per call, in the calling thread).
_call_subject: ContextVar[str | None] = ContextVar("llm_call_subject", default=None)


def _subject_of(topic: str | None) -> str | None:
    """A call's subject: its topic's, else the subject the request is in (scope.py)."""
    if not topic:
        return scope.requested()
    with session_scope() as db:
        return subjects.of_topics(db, [topic])[topic]


def month_spend(subject: str | None = None) -> float:
    """What Claude has cost this month: in all, or for one subject's calls."""
    start = datetime.now(UTC).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    stmt = select(func.coalesce(func.sum(LLMCall.cost_usd), 0.0)).where(LLMCall.created_at >= start)
    if subject:
        stmt = stmt.where(LLMCall.subject_id == subject)
    with session_scope() as db:
        total = db.scalar(stmt)
    return float(total or 0.0)


def budget_status(subject: str | None = None) -> dict[str, Any]:
    """This month's spend against the overall budget and, for a subject (`subject`, else the one the
    request is in) with a limit of its own, against that: `exceeded` when either is reached."""
    with session_scope() as db:
        budget = float(get_setting(db, "monthly_budget_usd"))
        sid = subject or scope.current(db)
        cap = get_setting(db, "subject_budget_usd", subject=sid) if sid else None
    spent = month_spend()
    out: dict[str, Any] = {"spent": round(spent, 4), "budget": budget, "warn": spent >= 0.8 * budget,
                           "exceeded": spent >= budget, "subject": None}
    if sid:
        own = month_spend(sid)
        hit = cap is not None and own >= float(cap)
        out["subject"] = {"id": sid, "spent": round(own, 4), "budget": cap,
                          "warn": cap is not None and own >= 0.8 * float(cap), "exceeded": hit}
        out["exceeded"] = out["exceeded"] or hit
        out["warn"] = out["warn"] or out["subject"]["warn"]
    return out


def subscription_on(db: Any = None) -> bool:
    """Calls go through Claude Code on the learner's subscription (Settings), never on the phone's
    deployment (Vercel has no Claude Code)."""
    from swe_tutor.capabilities import cloud

    if cloud():
        return False
    if db is None:
        with session_scope() as own:
            return get_setting(own, "claude_backend") == "subscription"
    return get_setting(db, "claude_backend") == "subscription"


def claude_ready(db: Any) -> bool:
    """Claude can be asked: an API key, or the subscription chosen."""
    return bool(get_settings().anthropic_api_key) or subscription_on(db)


def text_of(message: Any) -> str:
    return "".join(b.text for b in message.content if getattr(b, "type", None) == "text")


class LLM:
    def __init__(self) -> None:
        self._client: anthropic.Anthropic | None = None

    # ------------------------------------------------------------ plumbing

    @property
    def client(self) -> anthropic.Anthropic:
        if self._client is None:
            key = get_settings().anthropic_api_key
            if not key:
                if get_settings().mode == "cloud":
                    raise NoAPIKey("The phone's deployment has no Anthropic API key: add ANTHROPIC_API_KEY to its "
                                   "environment variables in Vercel, then redeploy.")
                raise NoAPIKey("No Anthropic API key yet. Paste yours in Settings → Claude.")
            self._client = anthropic.Anthropic(api_key=key, max_retries=3)
        return self._client

    def reset(self) -> None:
        self._client = None

    def _config(self, purpose: str) -> tuple[str, str, bool]:
        with session_scope() as db:
            model = get_setting(db, "models")[purpose]
            fallbacks = bool(get_setting(db, "server_side_fallbacks"))
        return model, EFFORT.get(purpose, "medium"), fallbacks

    @staticmethod
    def _system(system: str, topic: str | None = None) -> str:
        """The system prompt with the wording of the subject the call is about (the topic's;
        software engineering when there's none) and the learner's own description (the
        `learner_profile` setting) in it."""
        if "{{" not in system:
            _call_subject.set(_subject_of(topic))
            return system
        with session_scope() as db:
            # The subject's own wording and your own "About you" for it: the topic's subject, else
            # the one the request is in, else software engineering.
            sid = subjects.of_topics(db, [topic])[topic] if topic else (scope.current(db) or subjects.SWE_ID)
            profile = get_setting(db, "learner_profile", subject=sid) or ""
            spec = subjects.find(sid, db)
        _call_subject.set(sid if topic else scope.requested())
        return prompts.with_learner(system, profile, spec)

    def _check_budget(self, purpose: str, topic: str | None = None) -> None:
        from swe_tutor.capabilities import cloud

        if purpose not in NON_ESSENTIAL:
            return
        place = "on your computer (Settings → Spending)" if cloud() else "in Settings → Spending"  # the phone has no Settings
        status = budget_status(_subject_of(topic) if topic else None)
        own = status.get("subject")
        if own and own["exceeded"]:
            raise BudgetExceeded(
                f"This subject's monthly limit of ${own['budget']:.0f} is reached (spent ${own['spent']:.2f}). "
                f"Raise it {place}, while in this subject, to use this feature."
            )
        if status["exceeded"]:
            raise BudgetExceeded(
                f"Monthly budget of ${status['budget']:.0f} reached (spent ${status['spent']:.2f}). "
                f"Raise it {place} to use this feature."
            )

    def _log(self, purpose: str, model: str, message: Any = None, error: str = "", price_factor: float = 1.0,
             started: float | None = None, db: Any = None, subject: str | None = None) -> None:
        """Record a call's tokens and cost. db: in that session's transaction (a batch result is
        logged with what it stored, so it's never logged twice); otherwise in its own. subject: the
        call's, for one logged away from where its prompt was built (a batch result, a streamed
        reply); otherwise the one `_system` noted."""
        if db is None:
            with session_scope() as own:
                self._log(purpose, model, message, error, price_factor, started, db=own, subject=subject)
            return
        usage = getattr(message, "usage", None)
        served_model = getattr(message, "model", model) or model
        db.add(
            LLMCall(
                purpose=purpose,
                model=served_model,
                input_tokens=getattr(usage, "input_tokens", 0) or 0,
                output_tokens=getattr(usage, "output_tokens", 0) or 0,
                cache_read_tokens=getattr(usage, "cache_read_input_tokens", 0) or 0,
                cache_write_tokens=getattr(usage, "cache_creation_input_tokens", 0) or 0,
                web_searches=getattr(getattr(usage, "server_tool_use", None), "web_search_requests", 0) or 0,
                cost_usd=_price(served_model, usage) * price_factor if usage else 0.0,
                ok=not error,
                error=error[:2000],
                subject_id=subject or _call_subject.get() or null(),  # a plain None would take the column's default, SWE
                duration_ms=int((time.perf_counter() - started) * 1000) if started is not None else 0,
            )
        )

    def _common(self, purpose: str, system: str, max_tokens: int, topic: str | None = None) -> tuple[str, dict[str, Any]]:
        self._check_budget(purpose, topic)
        model, effort, fallbacks = self._config(purpose)
        kwargs: dict[str, Any] = {
            "model": model,
            "max_tokens": max_tokens,
            # The system prompt is stable per purpose, so it is the cache prefix.
            "system": [{"type": "text", "text": self._system(system, topic), "cache_control": {"type": "ephemeral"}}],
            "output_config": {"effort": effort},
        }
        if fallbacks:
            kwargs["betas"] = [FALLBACK_BETA]
            kwargs["fallbacks"] = "default"
        return model, kwargs

    def _check_stop(self, message: Any) -> None:
        if message.stop_reason == "refusal":
            details = getattr(message, "stop_details", None)
            why = getattr(details, "explanation", None) or "the request was declined by the model's safety checks"
            raise Refused(f"Claude declined this request: {why}. Try rephrasing.")

    def _call(self, fn, purpose: str, model: str, kwargs: dict[str, Any]):
        started = time.perf_counter()
        try:
            message = fn(**kwargs)
        except anthropic.BadRequestError as e:
            if "fallbacks" in kwargs and "fallback" in str(e).lower():
                # Account or model without server-side fallback support: retry without it.
                log.warning("fallbacks rejected, retrying without: %s", e)
                kwargs = {k: v for k, v in kwargs.items() if k not in ("fallbacks", "betas")}
                return self._call(fn, purpose, model, kwargs)
            self._log(purpose, model, error=str(e), started=started)
            raise friendly_error(e) from e
        except anthropic.APIError as e:
            self._log(purpose, model, error=str(e), started=started)
            raise friendly_error(e) from e
        self._log(purpose, model, message, started=started)
        self._check_stop(message)
        return message

    # ------------------------------------------------------------ Claude subscription

    def _route(self) -> tuple[bool, bool]:
        """(use the subscription, fall back to the API when it can't answer)."""
        with session_scope() as db:
            on = subscription_on(db)
            fallback = bool(get_setting(db, "subscription_fallback"))
        return on, fallback

    def _unavailable(self, purpose: str, model: str, fallback: bool, e: Exception, started: float) -> None:
        """The subscription couldn't answer: return to use the API instead, or raise."""
        self._log(purpose, model, error=f"subscription: {e}", started=started)
        if fallback and get_settings().anthropic_api_key:
            log.info("subscription unavailable for %s, using the API: %s", purpose, e)
            return
        if isinstance(e, claude_code.UsageLimit):
            raise RateLimited(f"{e} To carry on now, switch Settings → Claude to API credits.") from e
        raise SubscriptionUnavailable(
            f"{e} Run `claude auth login` in Terminal to sign in to your Claude account, or switch "
            "Settings → Claude back to API credits.") from e

    def _log_subscription(self, purpose: str, model: str, result: dict[str, Any], started: float,
                          subject: str | None = None) -> None:
        """Tokens as Claude Code reports them, at no cost: the subscription pays."""
        u = result.get("usage") or {}
        usage = SimpleNamespace(
            input_tokens=u.get("input_tokens", 0), output_tokens=u.get("output_tokens", 0),
            cache_read_input_tokens=u.get("cache_read_input_tokens", 0),
            cache_creation_input_tokens=u.get("cache_creation_input_tokens", 0), server_tool_use=None)
        self._log(purpose, model, SimpleNamespace(usage=usage, model=model), price_factor=0.0, started=started,
                  subject=subject)

    def _subscription(self, purpose: str, fallback: bool, call) -> Any:
        """Run `call(model, effort)` (which returns (value, result)) on the subscription. None:
        it couldn't answer and the API should."""
        model, effort, _ = self._config(purpose)
        started = time.perf_counter()
        try:
            value, result = call(model, effort)
        except claude_code.Unavailable as e:
            self._unavailable(purpose, model, fallback, e, started)
            return None
        except claude_code.Refusal as e:
            self._log(purpose, model, error=f"refused: {e}", started=started)
            raise Refused(f"Claude declined this request: {e}. Try rephrasing.") from e
        except claude_code.CallFailed as e:
            self._log(purpose, model, error=str(e), started=started)
            raise LLMError(f"Claude Code: {e}") from e
        self._log_subscription(purpose, model, result, started)
        return value

    def batch_params(self, purpose: str, system: str, prompt: str, output: type[BaseModel],
                     max_tokens: int = 16000, topic: str | None = None) -> dict[str, Any]:
        """Message params for one Message Batches request: same model, effort and system prompt as a
        live call, structured output via a JSON schema, and no betas (batches don't take them)."""
        model, effort, _ = self._config(purpose)
        return {
            "model": model,
            "max_tokens": max_tokens,
            "system": [{"type": "text", "text": self._system(system, topic), "cache_control": {"type": "ephemeral"}}],
            "messages": [{"role": "user", "content": prompt}],
            "output_config": {"effort": effort,
                              "format": {"type": "json_schema", "schema": anthropic.transform_schema(output)}},
        }

    # ------------------------------------------------------------ public API

    def structured(
        self,
        purpose: str,
        system: str,
        prompt: str,
        output: type[T],
        max_tokens: int = 16000,
        messages: list[dict[str, Any]] | None = None,
        topic: str | None = None,
    ) -> T:
        """One request whose reply is validated against a Pydantic model. `topic`: the id of the
        topic it's about, whose subject's wording goes in the system prompt (curriculum/subjects.py)."""
        on, fallback = self._route()
        if on:
            convo = messages or [{"role": "user", "content": prompt}]
            schema = anthropic.transform_schema(output)
            got = self._subscription(purpose, fallback, lambda model, effort: claude_code.structured(
                model, effort, self._system(system, topic), convo, schema))
            if got is not None:
                try:
                    return output.model_validate(got)
                except ValidationError as e:
                    raise LLMError("Claude's reply was cut off or malformed. Try again.") from e
        model, kwargs = self._common(purpose, system, max_tokens, topic)
        kwargs["messages"] = messages or [{"role": "user", "content": prompt}]
        kwargs["output_format"] = output
        message = self._call(self.client.beta.messages.parse, purpose, model, kwargs)
        if message.stop_reason == "max_tokens" or message.parsed_output is None:
            raise LLMError("Claude's reply was cut off or malformed. Try again.")
        return message.parsed_output

    def text(self, purpose: str, system: str, messages: list[dict[str, Any]], max_tokens: int = 16000, tools: list[dict] | None = None,
             topic: str | None = None) -> CallResult:
        """A plain-text request, optionally with server tools (e.g. web search).

        Server-tool turns can pause mid-way (stop_reason "pause_turn"); we resume them by
        sending the paused assistant turn back, up to a few times. With server tools it always uses
        the API, whose search results callers read from the message (the subscription has none).
        """
        on, fallback = self._route()
        if on and not tools:
            def call(model: str, effort: str) -> tuple[str, dict[str, Any]]:
                result = claude_code.run(model, effort, self._system(system, topic), messages)
                return str(result.get("result") or ""), result

            got = self._subscription(purpose, fallback, call)
            if got is not None:
                return CallResult(text=got, message=None)
        model, kwargs = self._common(purpose, system, max_tokens, topic)
        if tools:
            kwargs["tools"] = tools
        convo = list(messages)
        message = None
        for _ in range(4):
            kwargs["messages"] = convo
            message = self._call(self.client.beta.messages.create, purpose, model, kwargs)
            if message.stop_reason != "pause_turn":
                break
            convo = convo + [{"role": "assistant", "content": message.content}]
        return CallResult(text=text_of(message), message=message)

    def stream(self, purpose: str, system: str, messages: list[dict[str, Any]], max_tokens: int = 8000,
               topic: str | None = None) -> Iterator[str]:
        """Stream text chunks (for the tutor chat and lessons). A server asks for each in a context of its
        own, so the call's subject is kept here for its log row: by then `_call_subject` is unset."""
        on, fallback = self._route()
        if on:
            model, effort, _ = self._config(purpose)
            started = time.perf_counter()
            done: list[dict[str, Any]] = []
            sent = False
            prompt = self._system(system, topic)
            subject = _call_subject.get()
            try:
                for chunk in claude_code.stream(model, effort, prompt, messages, done):
                    sent = True
                    yield chunk
            except claude_code.Unavailable as e:
                if sent:
                    self._log(purpose, model, error=f"subscription: {e}", started=started, subject=subject)
                    raise LLMError(f"Claude Code stopped part-way: {e}") from e
                self._unavailable(purpose, model, fallback, e, started)  # returns only to use the API
            except claude_code.Refusal as e:
                self._log(purpose, model, error=f"refused: {e}", started=started, subject=subject)
                yield "\n\n_(Claude declined to continue this reply. Try rephrasing your question.)_"
                return
            except claude_code.CallFailed as e:
                self._log(purpose, model, error=str(e), started=started, subject=subject)
                raise LLMError(f"Claude Code: {e}") from e
            else:
                self._log_subscription(purpose, model, done[0] if done else {}, started, subject)
                return
        model, kwargs = self._common(purpose, system, max_tokens, topic)
        subject = _call_subject.get()
        kwargs["messages"] = messages
        started = time.perf_counter()
        try:
            with self.client.beta.messages.stream(**kwargs) as stream:
                yield from stream.text_stream
                final = stream.get_final_message()
        except anthropic.APIError as e:
            self._log(purpose, model, error=str(e), started=started, subject=subject)
            raise friendly_error(e) from e
        self._log(purpose, model, final, started=started, subject=subject)
        if final.stop_reason == "refusal":
            yield "\n\n_(Claude declined to continue this reply. Try rephrasing your question.)_"


llm = LLM()
