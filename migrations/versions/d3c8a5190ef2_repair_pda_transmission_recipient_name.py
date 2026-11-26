"""Добавить имя адресата для баз, обновлённых до правки первой миграции КПК."""

from alembic import op
import sqlalchemy as sa


revision = 'd3c8a5190ef2'
down_revision = '24a7c92ac1f3'
branch_labels = None
depends_on = None


def upgrade():
    columns = sa.inspect(op.get_bind()).get_columns('pda_transmission_identities')
    if 'recipient_name' not in {column['name'] for column in columns}:
        op.add_column('pda_transmission_identities', sa.Column('recipient_name', sa.String(100)))


def downgrade():
    # Предыдущая схема уже предусматривает столбец, а сохранённые имена нужны истории.
    pass
