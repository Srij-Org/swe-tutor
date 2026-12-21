"""Open-book questions: ones asked with a short reference card beside them.

Most questions are answered from memory, because retrieving an idea is what makes it stick. A few
lean on a fact engineers look up every time (a flag, a signature, a constant), where memorising
it is worth nothing and the skill is applying it. A judge (prompts.OPEN_BOOK_JUDGE) picks those
and writes their card; the item keeps it in `data["open_book"] = {"reference", "why"}`, and the
session shows it beside the question (engine/session.item_payload). Answers count in full: the
card isn't a hint.

A question stays closed-book whenever the judge can't run, the budget is spent, or its card would
give the answer away (`leaks`). New questions are judged as they're stored
(llm/generate.store_items); the bank was judged once by scripts/open_book.py.
"""

import logging
import re

from swe_tutor.curriculum.loader import REPO_TRACK_PREFIX, is_drill_topic, is_drill_track
from swe_tutor.db.models import Item
from swe_tutor.llm import prompts
from swe_tutor.llm.client import LLMError, llm
from swe_tutor.llm.schemas import OpenBookVerdict, OpenBookVerdicts

log = logging.getLogger(__name__)

JUDGE = True  # tests switch it off (conftest): their questions have nothing to judge
MAX_REFERENCE_CHARS = 1500
SHARED_WORDS = 8  # a card sharing this many words in a row with the model answer gives it away
LETTERS = "ABCDEFGH"


def eligible(item: Item, track_id: str = "") -> bool:
    """Whether a question may be judged at all. Interview questions have their own guides,
    codebase questions already show their code, drills stay as written, and phone questions
    have no room for a card."""
    if item.application_id is not None or item.repo_id is not None:
        return False
    if item.kind == "contrast":
        return False  # telling ideas apart is the point: a card would do it for you
    if is_drill_topic(item.topic_id) or is_drill_track(track_id) or track_id.startswith(REPO_TRACK_PREFIX):
        return False
    return (item.data or {}).get("format") != "phone"


def reference(item: Item) -> str:
    """The card shown beside an open-book question, or '' for a closed-book one."""
    ob = (item.data or {}).get("open_book") or {}
    return ob.get("reference") or ""


def describe(n: int, item: Item) -> str:
    """One question as the judge reads it: with its answer, so the judge can keep it off the card."""
    d = item.data or {}
    out = [f"## Question {n} ({item.kind}, depth L{item.level})", item.prompt.strip()]
    if d.get("choices"):
        out += ["Options:", *(f"{LETTERS[i]}. {c}" for i, c in enumerate(d["choices"][: len(LETTERS)]))]
        if 0 <= d.get("answer_index", -1) < len(d["choices"]):
            out.append(f"Correct option: {LETTERS[d['answer_index']]}")
    if d.get("expected_output"):
        out.append(f"Expected answer: {d['expected_output']}")
    if d.get("key_concept"):
        out.append(f"Key concept: {d['key_concept']}")
    if d.get("reference_answer"):
        out.append(f"Model answer:\n{d['reference_answer'].strip()[:2000]}")
    return "\n".join(out)


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[`*_]", "", text or "")).strip().lower()


def _words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9_]+", _norm(text))


def shared_run(answer: str, text: str) -> bool:
    """Whether the text repeats a long run of the answer's words."""
    words, mine = _words(answer), _words(text)
    runs = {" ".join(words[k : k + SHARED_WORDS]) for k in range(len(words) - SHARED_WORDS + 1)}
    return any(" ".join(mine[k : k + SHARED_WORDS]) in runs for k in range(len(mine) - SHARED_WORDS + 1))


def leaks(item: Item, card: str) -> str:
    """Why a card gives the answer away, or '' if it doesn't: the right option's text, the
    expected output or numeric answer, or a long run of the model answer's words."""
    d = item.data or {}
    text = _norm(card)
    choices = d.get("choices") or []
    i = d.get("answer_index", -1)
    if 0 <= i < len(choices) and len(_norm(choices[i])) >= 4 and _norm(choices[i]) in text:
        return "the right option"
    expected = _norm(d.get("expected_output") or "")
    if (
        expected
        and (len(expected) >= 3 or item.kind == "numeric")
        and re.search(rf"(?<![\w.]){re.escape(expected)}(?![\w.])", text)
    ):
        return "the expected answer"
    if shared_run(d.get("reference_answer") or "", card):
        return "the model answer"
    return ""


def card_problem(item: Item, card: str) -> str:
    """Why a card can't go beside its question ('' if it can): missing, too long, or giving the answer away."""
    card = (card or "").strip()
    if not card:
        return "no card"
    if len(card) > MAX_REFERENCE_CHARS:
        return "too long"
    why = leaks(item, card)
    return f"its card gives away {why}" if why else ""


def judge(items: list[Item]) -> list[OpenBookVerdict | None]:
    """A verdict for each question, in order (one request for the lot). None where there's no
    verdict: the judge couldn't run or skipped it. A card that leaks the answer, or is too long,
    turns its verdict closed-book."""
    if not items:
        return []
    text = "\n\n".join(describe(n, it) for n, it in enumerate(items, 1))
    try:
        got = llm.structured(
            "open_book", prompts.OPEN_BOOK_JUDGE, text, OpenBookVerdicts, max_tokens=1500 + 600 * len(items),
            topic=items[0].topic_id,
        )
    except LLMError as e:
        log.warning("couldn't judge which questions are open-book (%s); they stay closed-book", e)
        return [None] * len(items)
    out: list[OpenBookVerdict | None] = [None] * len(items)
    for v in got.verdicts:
        if not 1 <= v.index <= len(items) or out[v.index - 1] is not None:
            continue
        item = items[v.index - 1]
        v.reference = v.reference.strip()
        if v.open_book:
            why_not = card_problem(item, v.reference)
            if why_not:
                log.info("keeping a question closed-book: %s", why_not)
                v = v.model_copy(update={"open_book": False, "reference": "", "why": f"{v.why} (card: {why_not})"})
        out[v.index - 1] = v
    return out


def apply(item: Item, verdict: OpenBookVerdict | None) -> bool:
    """Mark the item open-book from a verdict (a new dict, so the ORM sees the change). Whether it is."""
    if verdict is None or not verdict.open_book or not verdict.reference:
        return False
    item.data = {**(item.data or {}), "open_book": {"reference": verdict.reference, "why": verdict.why}}
    return True


def tag(items: list[Item], track_id: str = "") -> int:
    """Judge new questions and mark the open-book ones. How many were."""
    if not JUDGE:
        return 0
    todo = [it for it in items if eligible(it, track_id)]
    return sum(apply(it, v) for it, v in zip(todo, judge(todo), strict=True))


# ---------------------------------------------------------------- judging the bank (scripts/open_book.py)

BATCH = 10  # questions per request: one system prompt read for ten verdicts


def candidates(db, topic: str | None = None, limit: int | None = None) -> list[tuple[Item, str]]:
    """Live bank questions that could be open-book and haven't been judged, with their track."""
    from sqlalchemy import select

    from swe_tutor.db.models import Topic

    q = (
        select(Item, Topic.track_id)
        .join(Topic, Topic.id == Item.topic_id)
        .where(Item.retired.is_(False), Item.application_id.is_(None), Item.repo_id.is_(None))
        .order_by(Item.id)
    )
    if topic:
        q = q.where(Item.topic_id == topic)
    out = [
        (it, track) for it, track in db.execute(q).all() if eligible(it, track) and "open_book" not in (it.data or {})
    ]
    return out[:limit] if limit else out


def estimate_usd(n: int) -> float:
    """A rough cost for judging n questions (about 700 tokens in and 150 out each)."""
    from swe_tutor.llm.client import PRICES

    price_in, price_out, _, _ = PRICES.get(llm._config("open_book")[0], (2.0, 10.0, 0, 0))
    return n * (700 * price_in + 150 * price_out) / 1e6


def _snapshot(item: Item) -> Item:
    """A detached copy the judge can read on another thread."""
    return Item(
        id=item.id,
        topic_id=item.topic_id,
        level=item.level,
        kind=item.kind,
        prompt=item.prompt,
        data=dict(item.data or {}),
    )


def judge_bank(rows: list[tuple[Item, str]], workers: int = 4, progress=None) -> list[dict]:
    """Verdicts for these questions, as report rows. The database isn't written."""
    from concurrent.futures import ThreadPoolExecutor

    shots = [(_snapshot(it), track) for it, track in rows]
    batches = [shots[k : k + BATCH] for k in range(0, len(shots), BATCH)]
    report: list[dict] = []

    def run(batch):
        return batch, judge([it for it, _ in batch])

    with ThreadPoolExecutor(max_workers=workers) as pool:
        for done, (batch, verdicts) in enumerate(pool.map(run, batches), 1):
            for (it, track), v in zip(batch, verdicts, strict=True):
                report.append(
                    {
                        "id": it.id,
                        "topic_id": it.topic_id,
                        "track": track,
                        "level": it.level,
                        "kind": it.kind,
                        "prompt": it.prompt,
                        "judged": v is not None,
                        "open_book": bool(v and v.open_book),
                        "why": v.why if v else "",
                        "reference": v.reference if v and v.open_book else "",
                    }
                )
            if progress:
                progress(min(done * BATCH, len(shots)), len(shots))
    return report


def apply_report(db, report: list[dict]) -> tuple[list[int], list[tuple[int, str]]]:
    """Mark the report's open-book questions. Whoever wrote the report (the API judge, or a Claude
    Code session with the `open-book` skill), every card is checked again here, and a question
    changed or gone since is skipped. The ids marked, and (id, why) for those refused."""
    from swe_tutor.llm.schemas import OpenBookVerdict

    marked: list[int] = []
    refused: list[tuple[int, str]] = []
    for row in report:
        if not row.get("open_book"):
            continue
        item = db.get(Item, row["id"])
        if item is None or item.retired or item.prompt != row.get("prompt"):
            refused.append((row["id"], "changed or gone since the report"))
            continue
        if "open_book" in (item.data or {}):
            continue
        why_not = card_problem(item, row.get("reference", ""))
        if why_not:
            refused.append((item.id, why_not))
            continue
        apply(item, OpenBookVerdict(index=1, open_book=True, why=row.get("why", ""), reference=row["reference"].strip()))
        marked.append(item.id)
    db.flush()
    return marked, refused


def spread(rows: list[tuple[Item, str]], n: int) -> list[tuple[Item, str]]:
    """A sample of n spread across tracks and levels: one from each (track, level) in turn."""
    from collections import defaultdict

    groups: dict[tuple[str, int], list[tuple[Item, str]]] = defaultdict(list)
    for it, track in rows:
        groups[(track, it.level)].append((it, track))
    queues = [groups[k] for k in sorted(groups)]
    out: list[tuple[Item, str]] = []
    while len(out) < n and any(queues):
        for q in queues:
            if q and len(out) < n:
                out.append(q.pop(0))
    return out


def export_rows(rows: list[tuple[Item, str]]) -> list[dict]:
    """The questions to judge outside the app (the `open-book` skill), as report rows still to fill in:
    `question` is what the judge reads; the skill sets `judged`, `open_book`, `why` and `reference`."""
    return [{"id": it.id, "topic_id": it.topic_id, "track": track, "level": it.level, "kind": it.kind,
             "prompt": it.prompt, "question": describe(it.id, it), "judged": False, "open_book": False,
             "why": "", "reference": ""} for it, track in rows]


def undo(db, ids: list[int]) -> int:
    """Make these questions closed-book again. How many were open-book."""
    n = 0
    for item in db.query(Item).filter(Item.id.in_(ids)):
        if "open_book" in (item.data or {}):
            item.data = {k: v for k, v in item.data.items() if k != "open_book"}
            n += 1
    db.flush()
    return n
