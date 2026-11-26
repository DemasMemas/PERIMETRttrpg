"""Публичная проекция внешности и поддерживаемых 3D-моделей экипировки."""

from base64 import b64decode
from binascii import Error as Base64Error, crc32
from functools import lru_cache
import json
from pathlib import Path
import re
import struct
import zlib

from app.services.helmet_compatibility import RESPIRATOR_NAME

GEAR_COLORS = {'charcoal', 'gray', 'brown', 'olive', 'khaki', 'navy', 'burgundy'}
ARMOR_MODELS = json.loads((Path(__file__).resolve().parents[1] / 'static' / 'models' /
                          'characters' / 'armor-visuals.json').read_text(encoding='utf-8'))
EMBLEM_PLACEMENTS = ('leftSleeve', 'rightSleeve', 'chest', 'back', 'leftHelmet', 'rightHelmet')
PNG_PREFIX = 'data:image/png;base64,'
APPEARANCE_OPTIONS = {
    'top': {'sweater', 'gorka', 'leather_coat', 'trench_coat'},
    'bottom': {'jeans', 'gorka', 'tactical', 'hunting'},
    'hair': {'short', 'bald'},
    'hairColor': {'black', 'brown', 'blond'},
    'sweaterColor': {'black', 'green', 'blue'},
    'leatherCoatColor': {'black', 'brown'},
    'trenchCoatColor': {'black', 'brown', 'navy'},
    'backpackColor': {'olive', 'khaki', 'brown', 'black', 'navy'},
    'jeansColor': {'black', 'green', 'blue'},
    'tacticalColor': {'charcoal', 'khaki'},
    'huntingColor': {'olive', 'brown'},
    'expression': {'calm', 'wounded'},
    'nvgPosition': {'down', 'up'},
    'visorPosition': {'down', 'up'},
    'armorColor': {'original', 'olive', 'sand', 'charcoal', 'brown', 'navy'},
    **dict.fromkeys(('beretColor', 'beanieColor', 'capColor', 'panamaColor'), GEAR_COLORS),
    **dict.fromkeys(('balaclavaColor', 'ghostMaskColor'), GEAR_COLORS | {'black', 'dark_gray'}),
    **dict.fromkeys((
        'vityazColor', 'udarnikColor', 'udarnikMColor', 'pervoprohodetsColor',
        'kysa2Color', 'gusarColor', 'shz13mColor', 'karbovanetsColor', 'volkAColor',
    ), {'green', 'sand', 'black', 'olive'}),
    'ushankaColor': {'gray', 'brown'},
    **dict.fromkeys(('respiratorColor', 'gp5Color', 'gp9vColor', 'gp7Color', 'sp10Color'), {'white', 'black'}),
    **dict.fromkeys(('workGlovesColor', 'leatherGlovesColor', 'fingerlessGlovesColor',
                    'militaryGlovesColor', 'militaryM2GlovesColor'), {'original', 'black', 'gray', 'brown', 'olive', 'khaki'}),
}


BRACELET_MODELS = ('right', 'left')

COSMETIC_MODELS = {
    'gloves': ('gloves', [('medical', 'Медицинские'), ('work', 'Рабочие'), ('leather', 'Кожаные'),
        ('fingerless', 'Без пальцев'), ('wraps', 'Обвязки на руки'), ('military', 'Военные'),
        ('military_m2', 'Военные М2')]),
    'glasses': ('glasses', [('deglass', 'Солнцезащитные очки ДеГласс'), ('caucasus', 'Солнцезащитные очки Кавказский Лик'),
        ('pilot', 'Солнцезащитные очки Пилот'), ('welding', 'Сварочные защитные очки'),
        ('stekiko', 'Противоосколочные очки СтекИКо'), ('armlife', 'Противоосколочные очки АрмЛайф'),
        ('spasbrat', 'Противоосколочные очки СпасБрат'), ('voenzhizn', 'Противоосколочные очки ВоенЖизнь')]),
    'headphones': ('headphones', [('gssh', 'ГСШ-01'), ('proushi', 'ПроУши'), ('strelok', 'Стрелок-2'),
        ('zashush', 'ЗащУш'), ('tactickit', 'ТактикКiт'), ('plugs', 'Беруши'), ('plugs_m', 'Беруши-М')]),
    'ring': ('ring', [('silver', 'Кольцо'), ('gold', 'Золотое Кольцо')]),
    'necklace': ('necklace', [('silver', 'Цепочка'), ('gold', 'Золотая цепочка'), ('heavy', 'Золотая цепь'),
        ('amulet', 'Амулет'), ('amulet_gold', 'Золотой амулет')]),
    'earrings': ('earrings', [('silver', 'Серьги'), ('gold', 'Золотые серьги')]),
    **{f'bracelet{i}': (f'bracelet_{side}', [('silver', 'Браслет'), ('gold', 'Золотой браслет')])
       for i, side in enumerate(BRACELET_MODELS, 1)},
}

EQUIPMENT_MODELS = {
    'armor': tuple((f'armor_{key}', re.compile(
        f"^{re.escape(spec['name']).replace('е', '[её]')}$", re.IGNORECASE))
        for key, spec in ARMOR_MODELS.items()),
    'gasMask': tuple((model, re.compile(pattern, re.IGNORECASE)) for model, pattern in (
        ('mp50', r'(?<!\w)мп[\s\-–‑]*50(?!\w)'),
        ('gasmask_respirator', RESPIRATOR_NAME.pattern),
        ('gasmask_gp5', r'^(?:противогаз\s+)?гп[\s\-–‑]*5$'),
        ('gasmask_gp9v', r'^(?:противогаз\s+)?гп[\s\-–‑]*9[вv]$'),
        ('gasmask_gp7', r'^(?:противогаз\s+)?гп[\s\-–‑]*7$'),
        ('gasmask_sp10', r'^(?:противогаз\s+)?сп[\s\-–‑]*10$'),
    )),
    'helmet': tuple((model, re.compile(pattern, re.IGNORECASE)) for model, pattern in (
        ('helmet_68g', r'^советский\s+кот[её]лок\s+68г$'), ('headwear_beret', r'^берет$'),
        ('headwear_beanie', r'^шапка$'), ('headwear_cap', r'^кепка$'), ('headwear_panama', r'^панама$'),
        ('headwear_ushanka', r'^(?:прочее\s+)?ушанка$'),
        ('helmet_vityaz', r'^(?:шлем\s+)?витязь\s+4[вbv]76$'),
        ('helmet_udarnik', r'^(?:шлем\s+)?ударник$'),
        ('helmet_udarnik_m', r'^(?:шлем\s+)?ударник[\s\-–‑]+м$'),
        ('helmet_pervoprohodets', r'^(?:шлем\s+)?первопроходец$'),
        ('helmet_blockpost', r'^(?:шлем\s+)?блокпост$'),
        ('helmet_voevoda', r'^(?:шлем\s+)?воевода$'),
        ('helmet_kuznets', r'^(?:шлем\s+)?кузнец$'),
        ('helmet_kysa_2', r'^(?:шлем\s+)?кыса[\s\-–‑]+2$'),
        ('helmet_gusar', r'^(?:шлем\s+)?гусар$'),
        ('helmet_shz_13m', r'^(?:шлем\s+)?шз[\s\-–‑]+13м$'),
        ('helmet_karbovanets', r'^(?:шлем\s+)?карбованец$'),
        ('helmet_volk_a', r'^(?:шлем\s+)?волк[\s\-–‑]+а$'),
    )),
    'mask': (
        ('mask_balaclava', re.compile(r'^балаклава$', re.IGNORECASE)),
        ('mask_ghost', re.compile(r'^балаклава\s+призрак$', re.IGNORECASE)),
    ),
    'backpack': tuple((model, re.compile(f'^{re.escape(name)}$', re.IGNORECASE)) for model, name in (
        ('backpack_satchel', 'Сумка'), ('backpack_drawstring', 'Вещмешок'),
        ('backpack_sport', 'Спортивный рюкзак'), ('backpack_standard', 'Рюкзак'),
        ('backpack_load_bearing', 'Разгрузочный рюкзак'), ('backpack_large', 'Большой рюкзак'),
        ('backpack_bfrr', 'БФРР'),
    )),
    **{slot: tuple((f'{prefix}_{model}', re.compile(f'^{re.escape(name)}$', re.IGNORECASE))
                   for model, name in variants) for slot, (prefix, variants) in COSMETIC_MODELS.items()},
}


def equipment_visual(item, slot):
    if not isinstance(item, dict) or not (item.get('templateId') or item.get('model')):
        return None
    attributes = item.get('attributes')
    selected = attributes.get('appearance_model') if isinstance(attributes, dict) else None
    if slot in {'bracelet1','bracelet2'} and isinstance(selected,str):
        selected = re.sub(r'^bracelet_(?!right_|left_)', 'bracelet_right_' if slot=='bracelet1' else 'bracelet_left_', selected)
    if any(model==selected for model,_ in EQUIPMENT_MODELS[slot]):
        return selected
    names = (attributes.get('catalog_name') if isinstance(attributes, dict) else None,
             item.get('model'), item.get('name'))
    if slot == 'gloves':
        names = tuple(re.sub(r'(?:^перчатки\s+|\s+перчатки(?=\s|$))', '', name.strip(), flags=re.IGNORECASE)
                      for name in names if isinstance(name, str))
    return next((model for name in names if isinstance(name, str)
                 for model, pattern in EQUIPMENT_MODELS[slot] if pattern.search(name.strip())), None)


def allowed_equipment_models(category, attributes):
    if category=='vest':return {'vest_standard'}
    if category=='pouch':return {'pouch_'+kind for kind in ('plate','utility','medical','magazine','ammo','grenade')}
    slot={'armor':'armor','helmet':'helmet','gas_mask':'gasMask','backpack':'backpack',
          'gloves':'gloves','glasses':'glasses','headphones':'headphones','mask':'mask'}.get(category)
    if category=='jewelry':
        kind=attributes.get('slot_type')
        slot={'ring':'ring','necklace':'necklace','amulet':'necklace','earrings':'earrings','bracelet':'bracelet1'}.get(kind if isinstance(kind,str) else '', 'ring')
    models={model for model,_ in EQUIPMENT_MODELS.get(slot,())}
    return {model.replace('bracelet_right_','bracelet_') for model in models} if slot=='bracelet1' else models


def grenade_model(item):
    from app.services.combat import CombatService, EXPLOSIVE_PROFILES

    attributes = item.get('attributes')
    key = attributes.get('explosive_key') if isinstance(attributes, dict) else None
    if isinstance(key, str) and key in EXPLOSIVE_PROFILES:
        return key
    return CombatService._explosive_key(item.get('name'))


def held_grenade_visuals(layout):
    visuals = {}
    occupied = set()
    for entry in layout:
        item = entry['item']
        for side in entry['sides']:
            if side not in occupied and entry['kind'] == 'item' and item.get('category') == 'grenade':
                if model := grenade_model(item):
                    visuals[side] = model
            occupied.add(side)
    return visuals


def _valid_emblem_png(url):
    if not isinstance(url, str) or not url.startswith(PNG_PREFIX) or len(url) > 52_000:
        return False
    return _decode_emblem_png(url)


@lru_cache(maxsize=128)
def _decode_emblem_png(url):
    try:
        png = b64decode(url[len(PNG_PREFIX):], validate=True)
        if not png.startswith(b'\x89PNG\r\n\x1a\n') or png[8:16] != b'\x00\x00\x00\rIHDR':
            return False
        width, height, depth, color, compress, filter_, interlace = struct.unpack_from('>IIBBBBB', png, 16)
        if (not 1 <= width <= 96 or not 1 <= height <= 96 or depth != 8 or color not in (2, 6)
                or compress or filter_ or interlace):
            return False
        offset = 8
        pixels = bytearray()
        while offset + 12 <= len(png):
            length = int.from_bytes(png[offset:offset + 4], 'big')
            end = offset + 8 + length
            if end + 4 > len(png) or crc32(png[offset + 4:end]) != int.from_bytes(png[end:end + 4], 'big'):
                return False
            kind = png[offset + 4:offset + 8]
            if kind == b'IDAT':
                pixels.extend(png[offset + 8:end])
            if kind == b'IEND':
                row = 1 + width * (4 if color == 6 else 3)
                decoder = zlib.decompressobj()
                decoded = decoder.decompress(pixels, row * height + 1)
                return (not length and end + 4 == len(png) and decoder.eof and not decoder.unused_data
                        and len(decoded) == row * height and all(value <= 4 for value in decoded[::row]))
            offset = end + 4
    except (Base64Error, struct.error, zlib.error):
        return False
    return False


def clean_emblems(value):
    if not isinstance(value, dict):
        return {}
    result = {}
    for slot in EMBLEM_PLACEMENTS:
        entry = value.get(slot)
        if not isinstance(entry, dict):
            continue
        name = entry.get('group')
        if _valid_emblem_png(entry.get('png')):
            result[slot] = {'png': entry['png']}
        elif isinstance(name, str) and 1 <= len(name.strip()) <= 100 and name.isprintable():
            result[slot] = {'group': name.strip()}
    return result


def public_character_appearance(data, *, include_belt=True):
    """Возвращает только известные параметры внешности и идентификаторы моделей."""
    if not isinstance(data, dict):
        return None
    appearance = data.get('appearance')
    if not isinstance(appearance, dict):
        appearance = {}
    clean = {
        key: value
        for key, allowed in APPEARANCE_OPTIONS.items()
        if isinstance((value := appearance.get(key)), str) and value in allowed
    }
    if emblems := clean_emblems(appearance.get('emblems')):
        clean['emblems'] = emblems
    equipment = data.get('equipment')
    if isinstance(equipment, dict):
        for slot in EQUIPMENT_MODELS:
            item = equipment.get(slot)
            if slot == 'mask' and not item:
                item = equipment.get('helmet')
            model = equipment_visual(item, slot)
            if model:
                gear = clean.setdefault('gear', [])
                gear.append(model)
                modifications = item.get('modifications')
                if model == 'headwear_ushanka' and isinstance(modifications, list) and any(
                    isinstance(modification, dict) and modification.get('ruleId') == 'armor-g7'
                    for modification in modifications
                ):
                    gear.append('headwear_ushanka_star')
    if include_belt:
        from app.services.belt_attachments import belt_visuals
        from app.services.held_items import hand_layout, items
        from app.services.vest_equipment import vest_visuals
        if belt := belt_visuals(data, (data.get('activeWeaponIndex'),)):
            clean['belt'] = belt
        if vest := vest_visuals(equipment):
            clean['vest'] = vest
        if any(isinstance(item, dict) and item.get('category') == 'grenade' for item in items(data)):
            if held := held_grenade_visuals(hand_layout(data)):
                clean['heldGrenades'] = held
    return clean or None
