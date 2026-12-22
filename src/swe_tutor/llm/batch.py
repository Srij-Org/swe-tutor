"""Overnight stock-up: the next session's questions and lessons, written at half price.

The Message Batches API runs requests asynchronously (usually within an hour) at 50% of the
normal price. When a session ends, `submit_stockup` sends one batch with what the next sessions
are likely to need: questions for reviews due within REVIEW_HORIZON, and lessons and questions for
the next STOCKUP_NEW_TOPICS frontier topics. `collect_batches` (on start, then every 10 minutes) stores the
results through the same validation as live generation.

Batches don't take betas or server-side fallbacks, so these requests use plain structured
output (a JSON schema). Anything that fails is simply written live when it's needed.
"""

import json
import logging
import time
from datetime import UTC, datetime, timedelta
from typing import Any

import anthropic
from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.config import get_settings
from swe_tutor.curriculum import subjects
from swe_tutor.db.base import session_scope
from swe_tutor.db.models import LLMBatch
from swe_tutor.db.settings_store import get_setting
from swe_tutor.engine import mastery, scheduler
from swe_tutor.engine.graph import Graph, load_graph
from swe_tutor.llm import generate, prompts
from swe_tutor.llm.client import _price, budget_status, friendly_error, llm, subscription_on, text_of
from swe_tutor.llm.schemas import ItemBatch, LessonContent

log = logging.getLogger(__name__)

# Half price, so it writes further ahead than the next session: about two sessions' new topics and
# the reviews due over the next few days (what's written stays in the bank until it's asked).
MAX_REQUESTS = 80
STOCKUP_NEW_TOPICS = 8
REVIEW_HORIZON = timedelta(days=3)
BATCH_PRICE = 0.5
PENDING_FOR = timedelta(hours=24)  # batches expire after a day
# A batch whose collecting breaks this many times (not the API: something storing it) is given up:
# what it would have written is written live when it's needed.
MAX_BAD_PASSES = 5


# Phone review questions are written ahead for reviews due within this long.
PHONE_HORIZON = timedelta(days=3)
SCOPES = ("mac", "phone")


def pending(db: Session, scope: str | None = None) -> bool:
    """Is a stock-up batch (of this scope) still being written?"""
    since = datetime.now(UTC) - PENDING_FOR
    q = select(LLMBatch.id).where(LLMBatch.status == "in_progress", LLMBatch.created_at >= since)
    if scope is not None:
        q = q.where(LLMBatch.scope == scope)
    return db.scalar(q) is not None


def recently_collected(db: Session) -> dict[str, Any] | None:
    """What the last stock-up added, if it was collected within the last day."""
    row = db.execute(
        select(LLMBatch.collected_at, LLMBatch.result)
        .where(LLMBatch.status == "collected", LLMBatch.collected_at >= datetime.now(UTC) - timedelta(days=1))
        .order_by(LLMBatch.collected_at.desc()).limit(1)
    ).first()
    if row is None or not (row.result.get("items") or row.result.get("lessons")):
        return None
    return {"items": row.result.get("items", 0), "lessons": row.result.get("lessons", 0),
            "collected_at": row.collected_at.isoformat()}


# ---------------------------------------------------------------- submitting


def stockup_steps(db: Session, graph: Graph, scope: str = "mac") -> list[dict[str, Any]]:
    """mac: the next sessions' likely steps, plus reviews that fall due within REVIEW_HORIZON. phone:
    phone-format reviews for what falls due within PHONE_HORIZON."""
    from swe_tutor.engine.session import phone_step, plan_daily, review_formats, review_step

    if scope == "phone":
        from swe_tutor.db.models import ReviewUnit
        from swe_tutor.llm.generate import phone_eligible

        soon = datetime.now(UTC) + PHONE_HORIZON
        top: dict[str, ReviewUnit] = {}
        for u in db.scalars(select(ReviewUnit).where(ReviewUnit.due <= soon).order_by(ReviewUnit.due)):
            if graph.active(u.topic_id) and phone_eligible(graph.topics[u.topic_id].track_id, u.level):
                if u.topic_id not in top or u.level > top[u.topic_id].level:
                    top[u.topic_id] = u
        return [phone_step(graph, u.topic_id, u.level) for u in list(top.values())[:MAX_REQUESTS]]

    steps = plan_daily(db, graph, STOCKUP_NEW_TOPICS, consume_recall=False)
    seen = {(s["topic_id"], s["level"]) for s in steps if s["type"] == "review"}
    extra = []
    for unit in scheduler.due_units(db, when=datetime.now(UTC) + REVIEW_HORIZON, limit=MAX_REQUESTS):
        if (unit.topic_id, unit.level) not in seen and graph.active(unit.topic_id):
            seen.add((unit.topic_id, unit.level))
            extra.append(review_step(graph, unit))  # transfer reviews' questions too
    return [*steps, *review_formats(db, graph, extra)]


def build_requests(db: Session, graph: Graph, scope: str = "mac") -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]]]:
    """Batch requests for everything the next session is missing, and what each one is for."""
    from swe_tutor.engine import prepare
    from swe_tutor.vault.notes import read_my_notes

    edges = mastery.topic_edges(db)
    requests, meta = [], {}
    # Questions on a finished resource need its page read first, and re-tests the answer they
    # re-test, so they're written live instead.
    batchable = [n for n in prepare.needs(db, graph, stockup_steps(db, graph, scope), set())
                 if n.kind in ("lesson", "items")]
    for need in batchable[:MAX_REQUESTS]:
        custom_id = f"r{len(requests) + 1:04d}"
        if need.kind == "lesson":
            notes = read_my_notes(graph.topics[need.topic_id])
            prompt = generate.lesson_request(db, graph, edges, need.topic_id, need.level, notes, since=need.since)
            params = llm.batch_params("lesson", prompts.LESSON_WRITER, prompt, LessonContent, topic=need.topic_id)
        else:
            n = max(prepare.MIN_BATCH, min(prepare.MAX_BATCH, need.want))
            prompt = generate.item_request(db, graph, edges, need.topic_id, need.level, need.kinds, n, phone=need.phone)
            params = llm.batch_params(need.purpose, prompts.ITEM_WRITER, prompt, ItemBatch, topic=need.topic_id)
        requests.append({"custom_id": custom_id, "params": params})
        meta[custom_id] = {"kind": need.kind, "topic_id": need.topic_id, "level": need.level, "kinds": need.kinds,
                           "purpose": need.purpose, "style": need.style, "phone": need.phone, "since": need.since,
                           "track_id": graph.topics[need.topic_id].track_id}
    return requests, meta


def submit_stockup() -> list[str]:
    """Send tonight's stock-up batches: on the Mac, the Mac's and the phone's; on the phone's
    deployment, the phone's. Returns the batch ids sent."""
    from swe_tutor.capabilities import cloud

    return [b for scope in (("phone",) if cloud() else SCOPES) if (b := _submit(scope))]


def _submit(scope: str) -> str | None:
    if not get_settings().anthropic_api_key:
        return None
    with session_scope() as db:
        if scope == "mac" and subscription_on(db):
            return None  # the Mac's questions are written on the subscription; the phone's still need the API
        if not get_setting(db, "overnight_batches") or pending(db, scope):
            return None
        if budget_status()["exceeded"]:
            return None
        requests, meta = build_requests(db, load_graph(db), scope)
    if not requests:
        return None
    try:
        created = llm.client.messages.batches.create(requests=requests)
    except anthropic.APIError as e:
        raise friendly_error(e) from e
    with session_scope() as db:
        db.add(LLMBatch(batch_id=created.id, requests=meta, scope=scope))
    log.info("submitted %s stock-up batch %s with %d requests", scope, created.id, len(requests))
    return created.id


# ---------------------------------------------------------------- collecting


def collect_batches(scope: str | None = None, budget_s: float | None = None) -> int:
    """Store the results of finished stock-up batches. Returns how many batches were collected.
    On the phone's deployment only phone batches (the Mac's need its code runners to check), and
    within `budget_s` seconds: a batch not finished in time carries on at the next call."""
    from swe_tutor.capabilities import cloud

    if not get_settings().anthropic_api_key:
        return 0
    scope = "phone" if cloud() else scope
    deadline = None if budget_s is None else time.monotonic() + budget_s
    with session_scope() as db:
        q = select(LLMBatch).where(LLMBatch.status == "in_progress")
        if scope is not None:
            q = q.where(LLMBatch.scope == scope)
        open_batches = [(b.id, b.batch_id) for b in db.scalars(q)]
    collected = 0
    for row_id, batch_id in open_batches:
        if deadline is not None and time.monotonic() > deadline:
            break
        try:
            remote = llm.client.messages.batches.retrieve(batch_id)
        except anthropic.NotFoundError:
            _finish(row_id, "failed", {"error": "batch not found"})
            continue
        except anthropic.APIError as e:
            raise friendly_error(e) from e
        if remote.processing_status != "ended":
            continue
        try:
            collected += _collect(row_id, batch_id, deadline)
        except anthropic.APIError as e:
            raise friendly_error(e) from e
        except Exception as e:
            log.exception("collecting stock-up batch %s failed", batch_id)
            _bad_pass(row_id, str(e))
    return collected


def _bad_pass(row_id: int, error: str) -> None:
    """A pass that broke: counted, and after MAX_BAD_PASSES the batch is given up."""
    with session_scope() as db:
        row = db.get(LLMBatch, row_id)
        progress = dict(row.result or {})
        progress["bad_passes"] = progress.get("bad_passes", 0) + 1
        row.result = progress
        bad = progress["bad_passes"]
    if bad >= MAX_BAD_PASSES:
        _finish(row_id, "failed", {**progress, "error": error[:500]})


def _collect(row_id: int, batch_id: str, deadline: float | None = None) -> bool:
    """Store a finished batch's results; True when all are stored. Each result is stored, its cost
    logged and it's marked done (result["done"]) in one transaction, so a pass that stops part-way
    (out of time, or broken) never stores or logs a result twice: the next pass carries on."""
    with session_scope() as db:
        row = db.get(LLMBatch, row_id)
        meta = dict(row.requests)
        progress = dict(row.result or {})
        subject_of = subjects.of_topics(db, {info["topic_id"] for info in meta.values()})
    done = set(progress.get("done", []))
    counts = {k: progress.get(k, 0) for k in ("items", "lessons", "errored")}
    counts["cost_usd"] = progress.get("cost_usd", 0.0)
    with session_scope() as db:
        for result in llm.client.messages.batches.results(batch_id):
            if result.custom_id in done:
                continue
            if deadline is not None and time.monotonic() > deadline:
                return False  # (what's done is saved: the rest is stored next time)
            done.add(result.custom_id)
            info = meta.get(result.custom_id)
            if info is None or result.result.type != "succeeded":
                counts["errored"] += 1
            else:
                message = result.result.message
                try:
                    stored = _store(db, info, message)
                    counts["lessons" if info["kind"] == "lesson" else "items"] += stored
                except Exception as e:  # bad JSON, schema mismatch, cut off, or a check that broke
                    db.rollback()
                    log.info("unusable batch result %s: %s", result.custom_id, e)
                    counts["errored"] += 1
                # Paid for either way: logged with what it stored and its place in the batch.
                llm._log("batch", message.model, message, price_factor=BATCH_PRICE, db=db,
                         subject=subject_of[info["topic_id"]])
                counts["cost_usd"] += _price(message.model, message.usage) * BATCH_PRICE
            db.get(LLMBatch, row_id).result = {**counts, "cost_usd": round(counts["cost_usd"], 4), "done": sorted(done)}
            db.commit()  # keep write locks short: other threads write too
    counts["cost_usd"] = round(counts["cost_usd"], 4)
    _finish(row_id, "collected", counts)
    log.info("collected stock-up batch %s: %s", batch_id, counts)
    return True


def _store(db: Session, info: dict[str, Any], message: Any) -> int:
    """Validate and store one result; returns how many questions or lessons it added."""
    if message.stop_reason != "end_turn":
        raise ValueError(f"stopped with {message.stop_reason}")
    data = json.loads(text_of(message))
    if info["kind"] == "lesson":
        if generate.cached_lesson(db, info["topic_id"], info["level"], since=info.get("since")) is not None:
            return 0  # written live in the meantime
        generate.store_lesson(db, info["topic_id"], info["level"], info["style"], LessonContent.model_validate(data),
                              message.model)
        return 1
    batch = ItemBatch.model_validate(data)
    return len(generate.store_items(db, info["topic_id"], info["level"], info["kinds"], batch, message.model,
                                    phone=bool(info.get("phone")), track_id=info.get("track_id", "")))


def _finish(row_id: int, status: str, result: dict[str, Any]) -> None:
    with session_scope() as db:
        row = db.get(LLMBatch, row_id)
        row.status = status
        row.result = result
        row.collected_at = datetime.now(UTC)
