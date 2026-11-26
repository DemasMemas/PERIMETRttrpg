"""Переименовать снаряжатель магазина в каталоге и сохранённых предметах."""

import re

import sqlalchemy as sa
from alembic import op


revision = '1b9e7c36a240'
down_revision = '7687e69c80f1'
branch_labels = None
depends_on = None


forms = {
    'подавач': 'снаряжатель магазина', 'подавача': 'снаряжателя магазина',
    'подавачу': 'снаряжателю магазина', 'подавачом': 'снаряжателем магазина',
    'подаваче': 'снаряжателе магазина', 'подавачи': 'снаряжатели магазина',
    'подавачей': 'снаряжателей магазина', 'подавачам': 'снаряжателям магазина',
    'подавачами': 'снаряжателями магазина', 'подавачах': 'снаряжателях магазина',
}
old_word = re.compile(r'\b(?:' + '|'.join(forms) + r')\b', re.IGNORECASE)


def rename(value):
    if isinstance(value, str):
        def replacement(match):
            word = match[0]
            result = forms[word.casefold()]
            return result.capitalize() if word[0].isupper() else result
        return old_word.sub(replacement, value)
    if isinstance(value, list):
        return [rename(entry) for entry in value]
    if isinstance(value, dict):
        updated = {key: rename(entry) for key, entry in value.items()}
        if value.get('category') in {'misc', 'magazine'} and str(value.get('name') or '').strip().casefold() == 'подавач':
            updated['category'] = 'magazine'
            updated['subcategory'] = 'Инструмент зарядки'
            attrs = updated['attributes'] = dict(updated.get('attributes') or {})
            for key in ('capacity', 'caliber', 'universalLoader', 'loadingDevice', 'isLoader'):
                attrs.pop(key, None)
            attrs['loadingTool'] = 'feeder'
        return updated
    return value


def upgrade():
    bind = op.get_bind()
    for name in ('item_templates', 'lobby_item_templates'):
        table = sa.table(name, sa.column('id', sa.Integer), sa.column('name', sa.String),
                         sa.column('category', sa.String), sa.column('subcategory', sa.String),
                         sa.column('description', sa.Text), sa.column('attributes', sa.JSON))
        columns = tuple(column for column in table.c if column.name != 'id')
        for row in bind.execute(sa.select(table)).mappings():
            values = {column.name: row[column.name] for column in columns}
            updated = rename(values)
            if updated != values:
                bind.execute(table.update().where(table.c.id == row['id']).values(**updated))

    for name, field in (('lobby_characters', 'data'), ('location_objects', 'properties'), ('world_stashes', 'properties')):
        table = sa.table(name, sa.column('id', sa.Integer), sa.column(field, sa.JSON))
        if name == 'lobby_characters':
            table.append_column(sa.column('revision', sa.Integer))
        column = table.c[field]
        # Сравниваем декодированный JSON, одинаково для кириллицы и Unicode-последовательностей.
        statement = sa.select(table.c.id, column)
        for identity, value in bind.execute(statement):
            updated = rename(value)
            if updated != value:
                changes = {field: updated}
                if name == 'lobby_characters':
                    changes['revision'] = table.c.revision + 1
                bind.execute(table.update().where(table.c.id == identity).values(**changes))


def downgrade():
    pass
