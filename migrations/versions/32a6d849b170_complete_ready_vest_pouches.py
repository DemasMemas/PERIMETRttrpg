"""Восстановить штатные комплекты готовых разгрузок."""

from collections import Counter
from copy import deepcopy

import sqlalchemy as sa
from alembic import op


revision = '32a6d849b170'
down_revision = '1b9e7c36a240'
branch_labels = None
depends_on = None


# Строки листа «Разгрузочные системы»: тип, число подсумков, вместимость.
MED, MAG, AMMO, GRENADE, UTILITY = 'Медицинский', 'Магазинный', 'Патронный', 'Гранатный', 'Вещевой'
ALLOWED = {MED: ['med'], MAG: ['magazine'], AMMO: ['ammo'], GRENADE: ['grenade'], UTILITY: []}
STOCK = {
    'Разгрузка 4В77': [(MED, 1, 1), (MAG, 4, 2)],
    'Жилет "Взломщик"': [(MED, 1, 2), (GRENADE, 2, 1), (MAG, 2, 2)],
    'Жилет "Стрелок"': [(AMMO, 1, 3), (GRENADE, 1, 1), (MED, 1, 2), (MAG, 3, 2)],
    'Разгрузка 4В227': [(MED, 2, 2), (MAG, 2, 3), (MAG, 1, 4), (GRENADE, 2, 2)],
    'Разгрузка ВиТ-101': [(GRENADE, 2, 1), (MED, 2, 2), (MAG, 4, 2), (MAG, 2, 3)],
    'Жилет "Охотник"': [(MAG, 1, 4), (MED, 2, 2), (MAG, 2, 2), (AMMO, 1, 4)],
    'Жилет "Гора"': [(GRENADE, 3, 2), (MED, 3, 2), (MAG, 1, 6)],
    'Разгрузка "Тактик"': [(GRENADE, 4, 2), (MAG, 4, 2), (MED, 2, 3)],
    'Разгрузка "Черногорец"': [(MED, 4, 2), (UTILITY, 1, 4), (MAG, 3, 2), (GRENADE, 1, 1)],
    'Разгрузка ВиТ-404': [(GRENADE, 2, 1), (MED, 1, 2), (MAG, 2, 2), (MAG, 1, 3), (MAG, 3, 5)],
    'Разгрузка СБДЖ': [(UTILITY, 2, 5), (MAG, 4, 3), (GRENADE, 2, 2), (MED, 2, 3)],
}
LOADER = {'Разгрузка 4В227', 'Разгрузка "Тактик"', 'Разгрузка ВиТ-404'}


def stock_attributes(name, attributes):
    pouches = [
        {'name': kind, 'capacity': capacity, 'internalVolume': capacity,
         'allowed_categories': ALLOWED[kind], 'contents': []}
        for kind, count, capacity in STOCK[name] for _ in range(count)
    ]
    updated = {**(attributes or {}), 'pouches': pouches, 'modular': False}
    if name in LOADER:
        updated['loader_attachment'] = True
    return updated


def description(name):
    composition = ', '.join(f'{kind.lower()} ×{count} (вместимость {capacity})'
                            for kind, count, capacity in STOCK[name])
    text = 'В комплекте подсумки: ' + composition + '.'
    if name in LOADER:
        text += ' Разгрузка с креплением для снаряжателя магазина.'
    return text


def signature(pouch):
    label = str(pouch.get('subcategory') or pouch.get('name') or '').strip().casefold()
    kind = next((name for name in ALLOWED if label.startswith(name.casefold())), None)
    try:
        capacity = float(pouch.get('internalVolume', pouch.get('capacity')))
    except (TypeError, ValueError):
        capacity = None
    return kind, capacity


def restore_items(value, vest_names):
    if isinstance(value, list):
        return [restore_items(entry, vest_names) for entry in value]
    if not isinstance(value, dict):
        return value
    result = {key: restore_items(entry, vest_names) for key, entry in value.items()}
    name = vest_names.get(str(result.get('templateId') or result.get('model')))
    if not name or result.get('category') not in (None, 'vest'):
        return result
    attributes = stock_attributes(name, result.get('attributes'))
    current = result.get('pouches', (result.get('attributes') or {}).get('pouches'))
    current = list(current) if isinstance(current, list) else []
    existing = Counter(signature(pouch) for pouch in current if isinstance(pouch, dict))
    # Сохраняем индексы, содержимое и установленные модули старых подсумков.
    for pouch in attributes['pouches']:
        key = signature(pouch)
        if existing[key]:
            existing[key] -= 1
        else:
            current.append(deepcopy(pouch))
    result.update(pouches=current, attributes=attributes, description=description(name))
    return result


def upgrade():
    bind = op.get_bind()
    templates = sa.table('item_templates', sa.column('id', sa.Integer), sa.column('name', sa.String),
                         sa.column('category', sa.String), sa.column('attributes', sa.JSON),
                         sa.column('description', sa.Text))
    vest_names = {}
    rows = bind.execute(sa.select(templates).where(templates.c.category == 'vest', templates.c.name.in_(list(STOCK)))).mappings()
    for row in rows:
        if (row['attributes'] or {}).get('modular') is True:
            continue
        name = row['name']
        vest_names[str(row['id'])] = name
        bind.execute(templates.update().where(templates.c.id == row['id']).values(
            attributes=stock_attributes(name, row['attributes']), description=description(name)))
    if not vest_names:
        return
    for name, field in (('lobby_characters', 'data'), ('location_objects', 'properties'), ('world_stashes', 'properties')):
        table = sa.table(name, sa.column('id', sa.Integer), sa.column(field, sa.JSON))
        if name == 'lobby_characters':
            table.append_column(sa.column('revision', sa.Integer))
        for identity, value in bind.execute(sa.select(table.c.id, table.c[field])):
            updated = restore_items(value, vest_names)
            if updated != value:
                changes = {field: updated}
                if name == 'lobby_characters':
                    changes['revision'] = table.c.revision + 1
                bind.execute(table.update().where(table.c.id == identity).values(**changes))


def downgrade():
    pass
