"""Сохранённые снимки и координаты КПК."""

from alembic import op
import sqlalchemy as sa


revision = 'ef42f5c10d63'
down_revision = 'cbb4a16839f0'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('pda_storage_entries',
        sa.Column('lobby_id', sa.Integer(), sa.ForeignKey('lobbies.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('device_id', sa.String(100), primary_key=True),
        sa.Column('id', sa.String(36), primary_key=True),
        sa.Column('kind', sa.String(8), nullable=False),
        sa.Column('title', sa.String(80), nullable=False),
        sa.Column('game_minute', sa.Integer(), nullable=False),
        sa.Column('x', sa.Integer()),
        sa.Column('y', sa.Integer()),
        sa.Column('image', sa.LargeBinary()))


def downgrade():
    op.drop_table('pda_storage_entries')
