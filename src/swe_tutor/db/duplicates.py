"""Bank questions stored more than once, and taking the extra copies out of use.

An overnight batch that broke part-way through collecting (fixed in llm/batch.py) stored its first
results again on every pass, ten minutes apart, for days: in October 2026 that left 14 questions
stored 34 times each. Copies inflate a topic's stock without adding a question you haven't seen.

A copy is a bank question (no application, no codebase, not a lesson's check question) with the
same topic, level, kind and wording as an older live one. The oldest stays; a later copy is
retired only when nothing refers to it: an answer, a catch-up, a note, a review card, a tutor or
pair chat, a session's steps, a lesson or a setting. Retiring is the flag a skipped broken
question gets, so it's undone by clearing it (`restore`). Changes go through the ORM, as
db/private.py requires. scripts/retire_duplicates.py runs this against your database.
"""

from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import (
    Attempt,
    Catchup,
    ChatMessage,
    InterviewCard,
    Item,
    LearnerNote,
    Lesson,
    Setting,
    StudySession,
)


@dataclass
class Group:
    topic_id: str
    level: int
    kind: str
    prompt: str
    keep: int
    retire: list[int] = field(default_factory=list)
    referenced: list[int] = field(default_factory=list)  # later copies left alone: something refers to them


def _ids_in(value: Any, out: set[int]) -> None:
    """Every item id in a JSON value: under keys `item_id` / `item_ids` (or ending in `item_id`)."""
    if isinstance(value, dict):
        for k, v in value.items():
            if isinstance(k, str) and (k.endswith("item_id") or k == "item_ids"):
                for x in v if isinstance(v, list) else [v]:
                    if isinstance(x, int) and not isinstance(x, bool):
                        out.add(x)
            _ids_in(v, out)
    elif isinstance(value, list):
        for v in value:
            _ids_in(v, out)


def referenced_ids(db: Session) -> set[int]:
    """Every item id something in the database refers to."""
    out: set[int] = set()
    for model in (Attempt, Catchup, LearnerNote, InterviewCard):
        out |= {i for i in db.scalars(select(model.item_id)) if i is not None}
    for thread in db.scalars(select(ChatMessage.thread).distinct()):
        tail = str(thread).rsplit(":", 1)[-1]
        if tail.isdigit():  # item:<id>, pair:<id>
            out.add(int(tail))
    for blob in db.scalars(select(StudySession.state)):
        _ids_in(blob, out)
    for blob in db.scalars(select(Lesson.content)):
        _ids_in(blob, out)
    for blob in db.scalars(select(Setting.value)):
        _ids_in(blob, out)
    return out


def find(db: Session) -> list[Group]:
    """Groups of the same bank question stored more than once, with the copies that can go."""
    rows = db.execute(
        select(Item.id, Item.topic_id, Item.level, Item.kind, Item.prompt, Item.data)
        .where(Item.application_id.is_(None), Item.repo_id.is_(None), Item.retired.is_(False))
        .order_by(Item.id)
    ).all()
    groups: dict[tuple, list[int]] = {}
    for item_id, topic_id, level, kind, prompt, data in rows:
        if (data or {}).get("lesson_id") is not None:
            continue  # a lesson's check question: part of its lesson
        groups.setdefault((topic_id, level, kind, prompt), []).append(item_id)
    repeated = {k: ids for k, ids in groups.items() if len(ids) > 1}
    if not repeated:
        return []
    used = referenced_ids(db)
    out = []
    for (topic_id, level, kind, prompt), ids in repeated.items():
        later = ids[1:]
        group = Group(
            topic_id,
            level,
            kind,
            prompt,
            keep=ids[0],
            retire=[i for i in later if i not in used],
            referenced=[i for i in later if i in used],
        )
        if group.retire:
            out.append(group)
    return out


def retire(db: Session, groups: list[Group]) -> list[int]:
    """Take the groups' spare copies out of use. Returns their ids (for `restore`)."""
    ids = [i for g in groups for i in g.retire]
    for item in db.scalars(select(Item).where(Item.id.in_(ids))):
        item.retired = True
    db.flush()
    return ids


def restore(db: Session, ids: list[int]) -> int:
    """Put retired copies back in use. Returns how many."""
    n = 0
    for item in db.scalars(select(Item).where(Item.id.in_(ids), Item.retired.is_(True))):
        item.retired = False
        n += 1
    db.flush()
    return n
