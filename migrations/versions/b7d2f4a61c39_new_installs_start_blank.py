"""new installs start blank: ones in use keep software engineering on

Revision ID: b7d2f4a61c39
Revises: 0a08033aecc3
Create Date: 2026-12-21 16:30:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'b7d2f4a61c39'
down_revision: Union[str, Sequence[str], None] = '0a08033aecc3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

SETTINGS = sa.table('settings', sa.column('key', sa.String), sa.column('value', sa.JSON))


def upgrade() -> None:
    """Software engineering used to be on unless you chose otherwise, so an install in use may have
    no `active_subjects` row at all. The default is now nothing: write down what those had."""
    conn = op.get_bind()
    rows = {k: v for k, v in conn.execute(sa.select(SETTINGS.c.key, SETTINGS.c.value).where(
        SETTINGS.c.key.in_(['active_subjects', 'onboarded'])))}
    if rows.get('active_subjects'):
        return
    used = bool(rows.get('onboarded')) or any(
        conn.execute(sa.select(sa.literal(1)).select_from(sa.table(name)).limit(1)).first()
        for name in ('study_sessions', 'attempts'))
    if not used:
        return
    if 'active_subjects' in rows:
        conn.execute(SETTINGS.update().where(SETTINGS.c.key == 'active_subjects').values(value=['swe']))
    else:
        conn.execute(SETTINGS.insert().values(key='active_subjects', value=['swe']))


def downgrade() -> None:
    """Nothing to undo: the row says what the old default meant."""
