"""Ограничения магазинов из книги действуют и при старых пустых списках ID."""
from flask import g, has_request_context
import re

from app.models.templates import ItemTemplate
from app.services.equipment_importer import _equipment_alias, _weapon_aliases, active_magazine_weapon_names
from app.services.inventory import normalize_caliber


def _caliber(value):
    text = normalize_caliber(value or '')
    numeric = re.match(r'^\d+x\d+', text)
    return numeric.group() if numeric else text


def compatible_weapon_ids(attributes):
    """None означает отсутствие ограничений; пустое множество — нет подходящих моделей."""
    explicit = attributes.get('compatible_weapons') or []
    names = attributes.get('compatible_weapon_names') or []
    if explicit and (not names or attributes.get('import_source') != 'equipment_workbook'):
        return {str(value) for value in explicit}
    if not names:
        return None
    names = active_magazine_weapon_names(names)
    aliases = getattr(g, '_magazine_weapon_aliases', None) if has_request_context() else None
    if aliases is None:
        aliases = {}
        for weapon in ItemTemplate.query.filter_by(category='weapon').all():
            for alias in _weapon_aliases(weapon.name):
                aliases.setdefault(alias, set()).add((str(weapon.id), _caliber((weapon.attributes or {}).get('caliber'))))
        if has_request_context():
            g._magazine_weapon_aliases = aliases
    caliber = _caliber(attributes.get('caliber'))
    return {weapon_id for name in names
            for weapon_id, weapon_caliber in aliases.get(_equipment_alias(name), ())
            if not caliber or not weapon_caliber or caliber == weapon_caliber}


def serialize_magazine_compatibility(data):
    if data.get('category') != 'magazine':
        return data
    attributes = data.get('attributes') or {}
    ids = compatible_weapon_ids(attributes)
    if ids is not None:
        data = {**data, 'attributes': {**attributes,
            'compatible_weapons': sorted(int(value) for value in ids if str(value).lstrip('-').isdigit()),
            'compatible_weapons_restricted': True}}
        if attributes.get('import_source') == 'equipment_workbook' and attributes.get('compatible_weapon_names'):
            names = active_magazine_weapon_names(attributes['compatible_weapon_names'])
            if names != attributes['compatible_weapon_names']:
                from app.services.catalog_descriptions import describe_template
                data['attributes']['compatible_weapon_names'] = names
                data['description'] = describe_template(data)
    return data
