"""Сохранить серверные версии шаблонов, включая исходные правила старых вещей."""
from datetime import datetime, timezone

from alembic import op
import sqlalchemy as sa


revision = '4fa8192d7c10'
down_revision = '32a6d849b170'
branch_labels = None
depends_on = None


def upgrade():
    history = op.create_table(
        'lobby_item_template_versions',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('lobby_id', sa.Integer(), sa.ForeignKey('lobbies.id', ondelete='CASCADE'), nullable=False),
        sa.Column('template_id', sa.Integer(), nullable=False),
        sa.Column('snapshot', sa.JSON(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
    )
    op.create_index('ix_lobby_template_versions_source', 'lobby_item_template_versions',
                    ['lobby_id', 'template_id', 'id'])
    connection = op.get_bind()
    source = sa.Table('lobby_item_templates', sa.MetaData(), autoload_with=connection)
    fields = ('name', 'category', 'subcategory', 'item_class', 'description',
              'price', 'weight', 'volume', 'attributes', 'compatible_ids')
    for row in connection.execute(sa.select(source).order_by(source.c.id)).mappings():
        connection.execute(history.insert().values(lobby_id=row['lobby_id'], template_id=row['id'],
                           snapshot={key: row[key] for key in fields}, created_at=datetime.now(timezone.utc)))


def downgrade():
    op.drop_index('ix_lobby_template_versions_source', table_name='lobby_item_template_versions')
    op.drop_table('lobby_item_template_versions')
