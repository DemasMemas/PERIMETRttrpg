"""Сохранить происхождение импортированной версии правил."""
from alembic import op
import sqlalchemy as sa

revision = '73cb1462e950'
down_revision = '4fa8192d7c10'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('lobby_item_template_versions', sa.Column('origin_key', sa.String(64), nullable=True))


def downgrade():
    op.drop_column('lobby_item_template_versions', 'origin_key')
