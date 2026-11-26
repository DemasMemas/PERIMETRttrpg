"""Именованные заметки КПК и их вложения в радиосообщения."""

from alembic import op
import sqlalchemy as sa


revision = 'c87f6594e120'
down_revision = 'ef42f5c10d63'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('pda_accounts', sa.Column('note_files', sa.JSON(), nullable=False, server_default='[]'))
    op.add_column('pda_transmissions', sa.Column('note_attachment', sa.JSON(), nullable=True))


def downgrade():
    op.drop_column('pda_transmissions', 'note_attachment')
    op.drop_column('pda_accounts', 'note_files')
