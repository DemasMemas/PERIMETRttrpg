"""Apply the closed-visor modifiers to older catalog and inventory values."""

from alembic import op
import sqlalchemy as sa

from app.services.helmet_compatibility import visor_stat
from app.services.portable_lights import walk


revision = '7687e69c80f1'
down_revision = '31a5da35b5d9'
branch_labels = None
depends_on = None


def _update_fields(item, fields):
    changed = False
    for field in fields:
        value = item.get(field)
        corrected = visor_stat(value)
        if corrected != value:
            item[field] = corrected
            changed = True
    return changed


def upgrade():
    bind = op.get_bind()
    stats = ('accuracy_penalty', 'charisma_bonus')
    for name in ('item_templates', 'lobby_item_templates'):
        templates = sa.table(name, sa.column('id', sa.Integer), sa.column('category', sa.String),
                             sa.column('attributes', sa.JSON))
        rows = bind.execute(sa.select(templates).where(templates.c.category == 'helmet')).mappings()
        for row in rows:
            attrs = dict(row['attributes'] or {})
            if _update_fields(attrs, stats):
                bind.execute(templates.update().where(templates.c.id == row['id']).values(attributes=attrs))

    characters = sa.table('lobby_characters', sa.column('id', sa.Integer), sa.column('data', sa.JSON),
                          sa.column('revision', sa.Integer))
    for identity, data in bind.execute(sa.select(characters.c.id, characters.c.data)):
        if not isinstance(data, dict):
            continue
        changed = False
        for path, item in walk(data, all_items=True):
            if item.get('category') != 'helmet' and path != ['equipment', 'helmet']:
                continue
            if _update_fields(item, (*stats, 'accuracyPenalty', 'charismaBonus')):
                changed = True
            if isinstance(item.get('attributes'), dict) and _update_fields(item['attributes'], stats):
                changed = True
        if changed:
            bind.execute(characters.update().where(characters.c.id == identity)
                         .values(data=data, revision=characters.c.revision + 1))


def downgrade():
    pass
