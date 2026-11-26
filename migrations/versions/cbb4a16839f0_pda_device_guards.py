"""Датчики КПК, коды разблокировки и две модели каталога."""

from collections import Counter
from secrets import token_hex

from alembic import op
import sqlalchemy as sa


revision = 'cbb4a16839f0'
down_revision = 'd3c8a5190ef2'
branch_labels = None
depends_on = None


def upgrade():
    from app.services.equipment_catalog import load_catalog

    op.add_column('pda_accounts', sa.Column('group_id', sa.String(80)))
    op.add_column('pda_transmissions', sa.Column('sender_hidden', sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column('world_faction_configs', sa.Column('pda_recovery_codes', sa.JSON(), nullable=False, server_default='{}'))
    guards = op.create_table('pda_device_guards',
        sa.Column('lobby_id', sa.Integer(), sa.ForeignKey('lobbies.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('device_id', sa.String(100), primary_key=True),
        sa.Column('account_id', sa.Integer(), sa.ForeignKey('pda_accounts.id', ondelete='CASCADE'), nullable=False),
        sa.Column('carrier_id', sa.Integer(), sa.ForeignKey('lobby_characters.id', ondelete='SET NULL')),
        sa.Column('status', sa.String(12), nullable=False),
        sa.Column('expires_at_minute', sa.Integer()))
    op.create_index('ix_pda_device_guards_account_id', guards.name, ['account_id'])
    op.create_index('ix_pda_device_guards_carrier_id', guards.name, ['carrier_id'])

    items = sa.table('item_templates', sa.column('name', sa.String), sa.column('category', sa.String),
        sa.column('subcategory', sa.String), sa.column('item_class', sa.String), sa.column('description', sa.Text),
        sa.column('price', sa.Integer), sa.column('weight', sa.Float), sa.column('volume', sa.Float),
        sa.column('attributes', sa.JSON), sa.column('compatible_ids', sa.JSON))
    connection = op.get_bind()
    _backfill(connection, guards)
    names = set(connection.execute(sa.select(items.c.name).where(items.c.category == 'misc')).scalars())
    for item in load_catalog():
        if item['attributes'].get('pda_variant') and item['name'] not in names:
            connection.execute(items.insert().values(**item))


def _backfill(connection, guards):
    from app.services.portable_lights import definition, walk

    factions = sa.table('world_faction_configs', sa.column('lobby_id', sa.Integer), sa.column('groups', sa.JSON),
                        sa.column('pda_recovery_codes', sa.JSON))
    for row in connection.execute(sa.select(factions.c.lobby_id, factions.c.groups)).all():
        codes = {}
        for group in row.groups or []:
            code = token_hex(6)
            while code in codes.values():
                code = token_hex(6)
            codes[group['id']] = code
        connection.execute(factions.update().where(factions.c.lobby_id == row.lobby_id).values(pda_recovery_codes=codes))

    characters = sa.table('lobby_characters', sa.column('id', sa.Integer), sa.column('lobby_id', sa.Integer),
                          sa.column('data', sa.JSON))
    accounts = sa.table('pda_accounts', sa.column('id', sa.Integer), sa.column('lobby_id', sa.Integer))
    logins = sa.table('pda_account_logins', sa.column('character_id', sa.Integer), sa.column('account_id', sa.Integer))
    worlds = dict(connection.execute(sa.select(accounts.c.id, accounts.c.lobby_id)).all())
    if not worlds:
        return
    legacy = dict(connection.execute(sa.select(logins.c.character_id, logins.c.account_id)).all())
    pending = []
    for row in connection.execute(sa.select(characters)).mappings():
        for _, item in walk(row['data'] or {}):
            identity = item.get('id')
            if not isinstance(identity, str) or len(identity) > 100 or definition(item) != 'pda' or item.get('quantity', 1) != 1:
                continue
            account = (item.get('pdaNetwork') or {}).get('account_id', legacy.get(row['id']))
            if type(account) is int and worlds.get(account) == row['lobby_id']:
                from app.services.combat import CombatService
                dead = CombatService._character_condition(row['data'] or {})['state'] == 'dead'
                pending.append({'lobby_id': row['lobby_id'], 'device_id': identity,
                                'carrier_id': None if dead else row['id'], 'account_id': account,
                                'status': 'detached' if dead else 'attached'})
    counts = Counter((entry['lobby_id'], entry['device_id']) for entry in pending)
    for row in pending:
        if counts[(row['lobby_id'], row['device_id'])] == 1:
            connection.execute(guards.insert().values(**row))


def downgrade():
    op.drop_table('pda_device_guards')
    op.drop_column('world_faction_configs', 'pda_recovery_codes')
    op.drop_column('pda_transmissions', 'sender_hidden')
    op.drop_column('pda_accounts', 'group_id')
