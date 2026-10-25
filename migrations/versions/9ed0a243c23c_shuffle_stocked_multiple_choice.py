"""shuffle stocked multiple choice

Multiple-choice questions used to keep the order Claude wrote them in, which put the right
answer first most of the time (llm/generate.py now shuffles every new one). This shuffles the
options of stocked questions you haven't answered yet, and retires those that give their answer
away (an explanation naming options by position, or an answer much longer than the rest).
Answered questions keep their order, so the answers you gave still point at the right option.
Self-contained on purpose: it repeats the rules it needs instead of importing app code.

Revision ID: 9ed0a243c23c
Revises: 9997b3c35b52
Create Date: 2026-10-07 14:19:59.426436

"""
import json
import random
import re
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '9ed0a243c23c'
down_revision: Union[str, Sequence[str], None] = '9997b3c35b52'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

POSITIONAL = re.compile(
    r"\b(?:[Oo]ption|[Cc]hoice|[Aa]nswer)s?\s+\(?[A-E1-5]\b(?!')"
    r"|(?<![A-Za-z_])\([A-E]\)"
    r"|\b(?:[Ff]irst|[Ss]econd|[Tt]hird|[Ff]ourth|[Ff]ifth|[Ll]ast)\s+(?:option|choice|answer)s?\b"
)


def upgrade() -> None:
    conn = op.get_bind()
    if conn.dialect.name != "sqlite":
        return  # only data that existed in SQLite needs this; Postgres starts empty and is copied into
    rows = conn.execute(sa.text(
        "SELECT id, data FROM items WHERE kind = 'mcq' AND retired = 0 "
        "AND id NOT IN (SELECT item_id FROM attempts)"
    )).all()
    for item_id, raw in rows:
        data = json.loads(raw) if isinstance(raw, str) else dict(raw)
        choices, answer = data.get("choices") or [], data.get("answer_index", -1)
        if not 0 <= answer < len(choices):
            continue
        others = [len(c) for i, c in enumerate(choices) if i != answer]
        cued = (POSITIONAL.search(f"{data.get('explanation', '')}\n{data.get('reference_answer', '')}")
                or (others and len(choices[answer]) > 1.5 * max(others)))
        if cued:
            conn.execute(sa.text("UPDATE items SET retired = 1 WHERE id = :id"), {"id": item_id})
            continue
        order = list(range(len(choices)))
        random.Random(item_id).shuffle(order)
        data["choices"], data["answer_index"] = [choices[i] for i in order], order.index(answer)
        conn.execute(sa.text("UPDATE items SET data = :d WHERE id = :id"), {"d": json.dumps(data), "id": item_id})


def downgrade() -> None:
    """Nothing to undo: a shuffled question is as valid as the original."""
