"""Обновить бонусы и время работы каталожных биноклей."""

from alembic import op
import sqlalchemy as sa


revision = '31a5da35b5d9'
down_revision = 'd7ca9310e6f2'
branch_labels = None
depends_on = None

BINOCULARS = {
    'Бинокль': (15, 10, 'с 06:00 до 22:00', 'Позволяет осматривать территорию издалека'),
    'Бинокль Ночной': (15, 10, 'круглосуточно',
                      'Позволяет осматривать территорию издалека в любое время суток'),
    'Бинокль с дальномером и увеличенной кратностью': (
        25, 15, 'круглосуточно',
        'Позволяет осматривать территорию издалека в любое время суток. Бонус не +15, а +25',
    ),
}


def upgrade():
    templates = sa.table(
        'item_templates', sa.column('id', sa.Integer), sa.column('name', sa.String),
        sa.column('category', sa.String), sa.column('description', sa.Text),
        sa.column('attributes', sa.JSON),
    )
    bind = op.get_bind()
    rows = bind.execute(sa.select(templates).where(
        templates.c.category == 'misc', templates.c.name.in_(BINOCULARS),
    )).mappings()
    for row in rows:
        attrs = row['attributes'] or {}
        old_bonus, bonus, hours, old_description = BINOCULARS[row['name']]
        if attrs.get('import_source') != 'equipment_workbook' or attrs.get('scouting_bonus') != old_bonus:
            continue
        changes = {'attributes': {**attrs, 'scouting_bonus': bonus}}
        if (row['description'] or '').rstrip('. ') == old_description:
            changes['description'] = f'Даёт +{bonus} к осмотру территории. Работает {hours}.'
        bind.execute(templates.update().where(templates.c.id == row['id']).values(**changes))


def downgrade():
    # Описание и правки каталога, сделанные после обновления, сохраняются.
    pass
