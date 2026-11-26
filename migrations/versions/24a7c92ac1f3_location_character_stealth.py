"""Хранить результат скрытности отдельно для каждого размещения."""

from alembic import op
import sqlalchemy as sa

revision = '24a7c92ac1f3'
down_revision = '73cb1462e950'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('location_characters', sa.Column('stealth', sa.JSON(), nullable=True))


def downgrade():
    op.drop_column('location_characters', 'stealth')
