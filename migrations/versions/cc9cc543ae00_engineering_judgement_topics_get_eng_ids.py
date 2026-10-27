"""engineering judgement topics get eng- ids

The track was renamed from "founder" in a268638c48f9; its topics' ids (fdr-*) follow, with
everything that refers to them: the columns that hold a topic id, ids inside JSON (session
queues, settings, catch-ups, projects, batches, answers) and tutor chat threads. Each topic row
is copied under its new id, the references move, then the old row goes, so foreign keys hold at
every step. A database without these topics (a new one, or tests) is left alone.

Revision ID: cc9cc543ae00
Revises: a268638c48f9
Create Date: 2026-10-27 18:40:12.000000

"""
import json
import re
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'cc9cc543ae00'
down_revision: Union[str, Sequence[str], None] = 'a268638c48f9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

NAMES = ("scoping", "design-docs", "build-vs-buy", "tech-debt", "shipping", "product-metrics", "compliance", "team")
RENAMED = {f"fdr-{n}": f"eng-{n}" for n in NAMES}
# An old id as a whole token: not part of a longer id or word.
OLD_ID = re.compile(r"(?<![\w-])fdr-(" + "|".join(re.escape(n) for n in NAMES) + r")(?![\w-])")

TOPIC_COLUMNS = ("track_id", "name", "summary", "levels", "key_concepts", "target_level", "files", "order_index",
                 "added_on", "added_from")
# Columns holding a topic id (foreign keys and plain ones).
ID_COLUMNS = (("prerequisites", "topic_id"), ("prerequisites", "prereq_id"), ("mastery", "topic_id"),
              ("review_units", "topic_id"), ("items", "topic_id"), ("lessons", "topic_id"),
              ("explanations", "topic_id"), ("resources", "topic_id"), ("leetcode_problems", "topic_id"),
              ("catchups", "topic_id"), ("review_logs", "topic_id"), ("learner_notes", "topic_id"),
              ("progress_events", "topic_id"))
# JSON columns that can mention topic ids, by table, with the table's key column.
JSON_COLUMNS = {
    "items": ("id", ("data",)),
    "attempts": ("id", ("response", "feedback")),
    "study_sessions": ("id", ("state", "summary")),
    "learner_notes": ("id", ("check",)),
    "explanations": ("id", ("feedback",)),
    "projects": ("id", ("topic_ids",)),
    "milestones": ("id", ("topic_ids", "review")),
    "catchups": ("id", ("concepts", "steps")),
    "llm_batches": ("id", ("requests", "result")),
    "settings": ("key", ("value",)),
}


def _rename_in_json(conn, table: str, key: str, columns: tuple[str, ...]) -> None:
    t = sa.table(table, sa.column(key), *(sa.column(c, sa.JSON) for c in columns))
    for row in conn.execute(sa.select(t)).mappings().all():
        changed = {}
        for c in columns:
            if row[c] is None:
                continue
            raw = json.dumps(row[c])
            if OLD_ID.search(raw):
                changed[c] = json.loads(OLD_ID.sub(lambda m: "eng-" + m.group(1), raw))
        if changed:
            conn.execute(sa.update(t).where(t.c[key] == row[key]).values(**changed))


def upgrade() -> None:
    conn = op.get_bind()
    present = [old for old in RENAMED
               if conn.execute(sa.text("SELECT 1 FROM topics WHERE id = :id"), {"id": old}).first()]
    if not present:
        return
    cols = ", ".join(TOPIC_COLUMNS)
    for old in present:
        conn.execute(sa.text(f"INSERT INTO topics (id, {cols}) SELECT :new, {cols} FROM topics WHERE id = :old"),
                     {"old": old, "new": RENAMED[old]})
    for table, column in ID_COLUMNS:
        for old in present:
            conn.execute(sa.text(f"UPDATE {table} SET {column} = :new WHERE {column} = :old"),
                         {"old": old, "new": RENAMED[old]})
    for old in present:
        conn.execute(sa.text("UPDATE chat_messages SET thread = :new WHERE thread = :old"),
                     {"old": f"topic:{old}", "new": f"topic:{RENAMED[old]}"})
        conn.execute(sa.text("DELETE FROM prep_leases WHERE key LIKE :pattern"), {"pattern": f"%{old}%"})
    for table, (key, columns) in JSON_COLUMNS.items():
        _rename_in_json(conn, table, key, columns)
    for old in present:
        conn.execute(sa.text("DELETE FROM topics WHERE id = :old"), {"old": old})


def downgrade() -> None:
    """Downgrade schema (the topics keep their new ids)."""
