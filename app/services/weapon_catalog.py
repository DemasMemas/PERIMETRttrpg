"""Совместимость старых оружейных шаблонов с правилами навесных модулей."""

from copy import deepcopy
from datetime import datetime, timedelta
import re


SHOOTING_KNIFE = 'Нож стреляющий'
SHOOTING_KNIFE_MELEE = {'damage': 50, 'accuracy': 1, 'armor_piercing': 25, 'bleeding': 'Среднее',
                       'weight_class': 'Лёгкое', 'allowed_attacks': ['Колющий', 'Режущий']}
_SHOOTING_KNIFE_FIREARM = {'damage': 95, 'accuracy': 1, 'noise': 0, 'range': 8, 'ergonomics': 100,
                          'min_strength': 5, 'caliber': 'СП-4', 'fixedMagazine': True, 'magazine_size': 1,
                          'fire_modes': {'single_shot_options': [1]}}


def is_shooting_knife(item):
    return isinstance(item, dict) and str(item.get('name') or item.get('model') or '').strip().casefold() in {
        SHOOTING_KNIFE.casefold(), 'стреляющий нож'}


def shooting_knife_attributes(item, attributes):
    if not is_shooting_knife(item):
        return attributes
    values = {**_SHOOTING_KNIFE_FIREARM, **attributes}
    if item.get('category') == 'melee_weapon' or attributes.get('damage') == SHOOTING_KNIFE_MELEE['damage'] and not attributes.get('caliber'):
        values.update(_SHOOTING_KNIFE_FIREARM)
    values.update(knife_melee=deepcopy(SHOOTING_KNIFE_MELEE), allowed_attacks=SHOOTING_KNIFE_MELEE['allowed_attacks'][:],
                  fixedMagazine=True, magazine_size=1)
    return values


def normalize_shooting_knife(item):
    if not is_shooting_knife(item):
        return
    legacy = item.get('category') == 'melee_weapon' or str(item.get('subcategory') or '').casefold() == 'оружие ближнего боя'
    attributes = shooting_knife_attributes(item, item.get('attributes') or {})
    if legacy:
        for key in ('damage', 'accuracy', 'noise', 'range', 'ergonomics', 'caliber'):
            item[key] = _SHOOTING_KNIFE_FIREARM[key]
        from flask import has_app_context
        if has_app_context():
            from app.models.templates import ItemTemplate
            template = ItemTemplate.query.filter_by(name=SHOOTING_KNIFE, category='weapon').order_by(ItemTemplate.id).first()
            if template:
                item['templateId'] = template.id
    item.update(category='weapon', subcategory='Пистолеты', attributes=attributes, fixedMagazine=True)


def is_standard_nvg(item):
    name = re.sub(r'\s+', '', str((item or {}).get('name') or '')).casefold()
    return name in {'пнв-1п', 'сидр-1г', 'supernova', 'очкипнв-1п', 'монокулярсидр-1г', 'пнвsupernova'}


def parse_weapon_size(value):
    raw = str(value if value is not None else "").strip().replace(",", ".")
    # Excel превращает размеры вроде 8/7 в дату 8 июля. В XML остаётся
    # серийный номер; для оружейного размера восстанавливаем день/месяц.
    try:
        serial = float(raw)
        if serial.is_integer() and 20000 <= serial <= 80000:
            date = datetime(1899, 12, 30) + timedelta(days=int(serial))
            raw = f"{date.day}/{date.month}"
    except ValueError:
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}(?:T.*)?", raw):
            try:
                date = datetime.fromisoformat(raw)
                raw = f"{date.day}/{date.month}"
            except ValueError:
                pass
    pair = re.fullmatch(r"(\d+(?:\.\d+)?)\s*/\s*(\d+(?:\.\d+)?)", raw)
    if pair:
        options = [float(part) for part in pair.groups()]
        return {"size": options[0], "size_raw": raw, "size_options": options}
    try:
        return {"size": float(raw), "size_raw": raw}
    except ValueError:
        return {"size": 0, "size_raw": raw}


def _repair_size_fields(item):
    attributes = item.get("attributes")
    attributes = attributes if isinstance(attributes, dict) else {}
    for container in (item, attributes):
        for field in ("volume", "size"):
            if container.get(field) is None:
                continue
            profile = parse_weapon_size(container[field])
            # Числовые значения и ручные размеры не переписываем.
            if "size_options" in profile:
                container[field] = profile["size"]
                attributes.update(profile)
    if attributes:
        item["attributes"] = attributes
    return item


def repair_shotgun_description(item):
    if str(item.get('name') or item.get('model') or '').strip().casefold() != 'дробовик ремень 787':
        return item
    # В исходной таблице заголовок следующего раздела попал в ячейку примечания.
    stray_heading = r'(?:^|(?<=[.!?])\s+)Пулем[её]ты\.?\s*$'
    if isinstance(item.get('description'), str):
        item['description'] = re.sub(stray_heading, '', item['description'], flags=re.I)
    attributes = item.get('attributes')
    if isinstance(attributes, dict):
        for key in ('special_rules', 'source_description'):
            if isinstance(attributes.get(key), str):
                attributes[key] = re.sub(stray_heading, '', attributes[key], flags=re.I)
    return item


def normalize_character_weapons(data):
    """Меняет только переданный снимок снаряжения, не исходную запись БД."""
    def visit(value, weapon=False):
        if isinstance(value, list):
            for child in value:
                visit(child, weapon)
        elif isinstance(value, dict):
            normalize_shooting_knife(value)
            if is_standard_nvg(value):value.update(weight=1,volume=1)
            if weapon or value.get("category") == "weapon":
                _repair_size_fields(value)
                repair_shotgun_description(value)
            for key in ("contents", "pouches", "installedModules", "storedItem", "installedMagazine"):
                visit(value.get(key))
    visit(data.get("weapons"), True)
    inventory = data.get("inventory") or {}
    visit(inventory.get("backpack"))
    visit(inventory.get("pockets"))
    visit(inventory.get("held"))
    for item in (data.get("equipment") or {}).values():
        visit(item)
    return data


def attachment_slots(subcategory, configured=None):
    slots = deepcopy(configured) if isinstance(configured, list) else [
        {"type": "scope", "label": "Прицел", "maxItems": 1},
        {"type": "barrel", "label": "Ствол", "maxItems": 1},
        {"type": "handguard", "label": "Цевье", "maxItems": 1},
    ]
    if re.search(r"гранатом[её]т|grenade.launcher", str(subcategory or ""), re.I):
        slots = [slot for slot in slots if slot.get("type") != "barrel"]
    return slots


def normalize_template(data):
    if is_standard_nvg(data):data={**data,'weight':1,'volume':1}
    if data.get('category') == 'weapon_module':
        from app.services.weapon_modules import normalize_module_template
        return normalize_module_template(data)
    if data.get("category") != "weapon":
        return data
    data = deepcopy(data)
    _repair_size_fields(data)
    attributes = data.get("attributes") or {}
    attributes = shooting_knife_attributes(data, attributes)
    data["attributes"] = attributes
    attributes["slots"] = attachment_slots(data.get("subcategory"), attributes.get("slots"))
    return repair_shotgun_description(data)
