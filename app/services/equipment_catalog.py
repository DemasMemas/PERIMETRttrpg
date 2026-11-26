"""Полный каталог из книги и принятых игровых правил; без изменения исходного XLSX."""
from copy import deepcopy
import json
import re
from functools import lru_cache
from pathlib import Path

from app.services.catalog_descriptions import clean_description, describe_template, glove_name
from app.services.magazine import MAGAZINE_FEEDER_ALIASES
from app.services.equipment_importer import (
    LEGACY_HEADWEAR_NAME, _normalize_equipment_name, expand_headwear_templates, parse_equipment_templates,
)


def _json_keys(value):
    if isinstance(value, dict):
        return {str(key): _json_keys(child) for key, child in value.items()}
    if isinstance(value, list):
        return [_json_keys(child) for child in value]
    return value


WATER_VARIANTS = (
    ('Болотная вода', 10, 2),
    ('Дождевая вода', 5, 1),
    ('Радиоактивная вода', 3, 0.5),
)

CRAFT_MOLD_PRICES = {'recipe-v38': 200, 'recipe-v41': 650}


def approved_component_templates():
    """Компоненты №200, которым автор явно запретил самостоятельное применение."""
    from app.services.catalog_import import template
    return [template(name, 'crafting_material', price, weight, volume,
        'Компонент для изготовления предметов. Самостоятельного применения нет.',
        'Материалы для создания', {'import_source': 'author_answers_2026_11_07',
            'craft_material': True, 'source_recipe_id': recipe_id})
        for name, price, weight, volume, recipe_id in (
            ('Датчик', 300, .1, .1, 'recipe-f13'),
            ('Смесь Дымовая', 600, .25, .25, 'recipe-v39'),
        )]


def portable_station_templates():
    from app.services.portable_stations import templates
    return templates()


def crafted_cover_templates():
    from app.services.crafted_covers import templates
    return templates()


def trap_templates():
    from app.services.trap_catalog import templates
    return templates()


def electronic_templates():
    from app.services.electronics import templates,controller_templates
    return templates()+controller_templates()


def improvised_explosive_templates():
    from app.services.improvised_explosives import templates
    return templates()


def craft_mold_templates(creation):
    """Формы из книги создания с параметрами, утверждёнными автором."""
    from app.services.catalog_import import template

    recipes = {item['id']: item for item in creation['recipes']}
    result = []
    for recipe_id, price in CRAFT_MOLD_PRICES.items():
        name = recipes[recipe_id]['output_name']
        result.append(template(name, 'crafting_material', price, .25, .25,
            'Расходуемая форма для изготовления боеприпасов.', 'Материалы для создания',
            {'import_source': 'creation_workbook', 'craft_material': True,
             'consumed_on_use': True, 'source_recipe_id': recipe_id}))
    return result


def retired_catalog_template(template):
    category = template.category if hasattr(template, 'category') else template.get('category')
    name = template.name if hasattr(template, 'name') else template.get('name')
    attributes = template.attributes if hasattr(template, 'attributes') else template.get('attributes')
    from app.services.weapon_catalog import is_shooting_knife
    return (((attributes or {}).get('craft_workbench') is True)
            or category in {'helmet_module', 'modification'}
            or category == 'melee_weapon' and is_shooting_knife({'name': name})
            or (category == 'helmet' and _normalize_equipment_name(name) == LEGACY_HEADWEAR_NAME)
            or (category == 'gloves' and _normalize_equipment_name(name) in {
                'спортивные', 'спортивные перчатки', 'перчатки спортивные'})
            or (category == 'misc' and (name or '').casefold().startswith(
                ('лента на ', 'спидлоадер для ', *MAGAZINE_FEEDER_ALIASES)))
            or (category == 'ammo' and _is_legacy_grenade_ammo(name))
            or ((attributes or {}).get('import_source') == 'equipment_workbook'
                and (attributes or {}).get('book_kind') == 'skill'
                and name in {'Как не страдать от больной спины к концу жизни?',
                             'Как договориться, чтобы прожить эту жизнь легче?', 'Как жить эту жизнь?'})
            or (category == 'weapon_module' and (
                name == 'Укорочение ствола' or (attributes or {}).get('moduleRuleId') == 'short_barrel'))
            or (category == 'container' and name in {'Блок-А', 'Барьер', 'Щит', 'Стена'}
                and (attributes or {}).get('artifact_container_kind') == 'storage'))


def _is_legacy_grenade_ammo(name):
    from app.services.equipment_importer import _looks_like_grenade_ammo
    return _looks_like_grenade_ammo({'A': name or '', 'L': name or '', 'K': '', 'V': '', 'P': '', 'S': ''})


@lru_cache(maxsize=1)
def _canonical_identity():
    entries = load_catalog()
    by_key = {(item['category'], _normalize_equipment_name(item['name'])): item for item in entries}
    return by_key, {name for _, name in by_key}


def public_catalog_description(item):
    description = item.get('description') or ''
    if clean_description(description):
        return description
    category = item.get('category')
    if not category or not item.get('name'):
        return description
    if category in {'weapon', 'magazine'}:
        return describe_template(item)
    by_key, _ = _canonical_identity()
    source = by_key.get((category, _normalize_equipment_name(item['name'])))
    return source['description'] if source else description


def canonical_catalog_templates(templates):
    """Скрыть старые дубли при новых выдачах, сохранив записи и существующие вещи."""
    by_key, known_names = _canonical_identity()
    canonical_grenades = {
        item['attributes'].get('explosive_key') for item in by_key.values()
        if item['category'] == 'grenade' and item['attributes'].get('explosive_key')
    }
    # Старый импорт называл гранаты без префикса и не сохранял explosive_key.
    def grenade_name(value):
        return _normalize_equipment_name(re.sub(
            r'^(?:(?:подствольная|светошумовая|зажигательная|термобарическая|химическая|дымовая)\s+)?граната\s+',
            '', str(value or ''), flags=re.I))
    grenade_names = {grenade_name(item['name']) for item in by_key.values() if item['category'] == 'grenade'}
    selected = {}
    order = []
    def field(item, name):
        return item.get(name) if isinstance(item, dict) else getattr(item, name, None)
    for item in templates:
        if retired_catalog_template(item):
            continue
        category = field(item, 'category')
        name = field(item, 'name')
        if category == 'gloves':
            name = glove_name(name)
        key = category, _normalize_equipment_name(name)
        attrs = field(item, 'attributes') or {}
        # Старые варианты подсумков остаются в сохранениях, но новые выдачи идут по каталогу.
        if category == 'pouch' and key not in by_key:
            continue
        if key not in by_key:
            if category == 'grenade' and grenade_name(name) in grenade_names:
                continue
            if category == 'grenade' and attrs.get('explosive_key') in canonical_grenades:
                continue
            if category == 'container' and any(name == f'Контейнер для ношения {alias}' for alias in ('Блок-А', 'Барьер', 'Щит', 'Стена')):
                continue
        world_artifact = category == 'artifact' and attrs.get('import_source') == 'world_rules'
        if key[1] in known_names and key not in by_key and not world_artifact:
            continue
        source = by_key.get(key)
        expected = (source or {}).get('attributes') or {}
        matches = sum(field(item, name) == source.get(name)
                      for name in ('price', 'weight', 'volume', 'item_class', 'subcategory')) if source else 0
        matches += sum(attrs.get(name) == value for name, value in expected.items()
                       if name not in {'source_order', 'source_description', 'raw_description'})
        score = (matches, len(attrs), -(field(item, 'id') or 0))
        if key not in selected:
            order.append(key)
        if key not in selected or score > selected[key][0]:
            selected[key] = score, item
    return [selected[key][1] for key in order]


def additional_water_templates(entries):
    """Утверждённые виды воды используют тару и число порций обычной воды."""
    base = next(item for item in entries if item['category'] == 'consumable' and item['name'] == 'Вода')
    result = []
    for name, radiation, exhaustion in WATER_VARIANTS:
        item = deepcopy(base)
        item['name'] = name
        item['price'] = 0
        item['description'] = (f'+{radiation} радиации, +{exhaustion:g} уровня истощения, '
                               '-10 опьянения при питье. 3 использования.')
        attrs = item['attributes']
        attrs['catalog_name'] = name
        attrs.pop('source_order', None)
        attrs['not_for_sale'] = True
        attrs['unspecified_fields'] = ['price']
        attrs['raw_description'] = item['description']
        attrs['source_description'] = item['description']
        profile = attrs['consumable']
        profile['direct']['radiation_delta'] = radiation
        profile['direct']['exhaustion_delta'] = exhaustion
        profile['effects'] = [effect for effect in profile['effects'] if effect['type'] not in {'generic'}]
        for effect in profile['effects']:
            if effect['type'] == 'radiation':
                effect['value'] = radiation
            elif effect['type'] == 'exhaustion':
                effect['value'] = exhaustion
        attrs['effects'] = deepcopy(profile['effects'])
        result.append(item)
    return result


def parse_catalog(workbook_path):
    from app.services.consumable_importer import parse_consumable_templates_v2
    from app.services.portable_lights import missing_templates as missing_lights
    from app.services.weapon_modules import builtin_templates as weapon_modules
    from app.services.catalog_import import explosive_templates
    from app.services.equipment_importer import _read_sheet_rows
    entries = [*parse_equipment_templates(Path(workbook_path)),
               *parse_consumable_templates_v2(Path(workbook_path)),
               *explosive_templates(_read_sheet_rows(Path(workbook_path), 'Магазины и Патроны')), *weapon_modules()]
    entries.extend(missing_lights(entries))
    from app.services.flamethrower import templates as flame_templates
    entries.extend(flame_templates())
    creation_path = Path(__file__).resolve().parents[1] / 'data/creation_rules.json'
    if creation_path.is_file():
        from app.services.catalog_import import template
        creation=json.loads(creation_path.read_text(encoding='utf-8'))
        known_names={_normalize_equipment_name(item['name']) for item in entries}
        for material in creation.get('salvage_materials',[]):
            if _normalize_equipment_name(material['name']) in known_names:continue
            entries.append(template(material['name'],'crafting_material',material['price'] or 0,material.get('weight',0),material.get('volume',1),
                'Компонент для создания и разбора предметов.','Материалы для создания и ремонта',
                {'import_source':'creation_workbook','unspecified_fields':(['weight'] if 'weight' not in material else [])+(['price'] if material['price'] is None else [])}))
        for bench in creation['workbenches']:
            entries.append(template(bench['name'], 'tool', bench['price'], 0, 0,
                'Рабочий станок. Ремонт и модификация занимают вдвое меньше времени; имеется расширенный набор инструментов. Аренда: %s ₽/ч.' % bench['hourly_rent'],
                'Станки', {'craft_workbench': True, 'uses': 50, 'max_uses': 50, 'hourly_rent': bench['hourly_rent'],
                           'unspecified_fields': ['weight', 'volume']}))
        entries.extend(craft_mold_templates(creation))
    entries.extend(additional_water_templates(entries))
    from app.services.cooked_meat import templates as cooked_meat_templates
    from app.services.power_cells import templates as power_cell_templates
    entries.extend(cooked_meat_templates())
    return prepare_catalog([*entries, *approved_component_templates(), *portable_station_templates(), *crafted_cover_templates(), *trap_templates(), *electronic_templates(), *improvised_explosive_templates(), *power_cell_templates()])


def prepare_catalog(entries):
    """Снимок содержит игровые данные, но не полные строки исходного документа."""
    result = []
    known = set()
    for original in expand_headwear_templates(entries):
        if retired_catalog_template(original):
            continue
        item = deepcopy(original)
        item.pop('id', None)
        if item['category'] == 'gloves':
            item['name'] = glove_name(item['name'])
        key = item['category'], _normalize_equipment_name(item['name'])
        if key in known:
            continue
        known.add(key)
        attrs = item['attributes'] = _json_keys(item.get('attributes') or {})
        attrs.pop('raw_row', None)
        missing=set(attrs.get('unspecified_fields') or [])
        if item['category']=='backpack':
            item['weight']=0
            item['volume']=attrs.get('limit',item.get('volume',1))
            missing.difference_update({'weight','volume'})
        elif item['category']=='armor_plate':
            item['volume']=4
            missing.discard('volume')
        elif 'volume' in missing:
            item['volume']=1
            missing.discard('volume')
        if attrs.get('book_kind'):
            item['volume']=0
            missing.discard('volume')
        if attrs.get('book_kind') or item['category'] in {'gloves','glasses','jewelry','headphones'}:
            item['weight']=0
            missing.discard('weight')
        if missing:attrs['unspecified_fields']=sorted(missing)
        else:attrs.pop('unspecified_fields',None)
        attrs.setdefault('source_description', item.get('description') or '')
        item['description'] = describe_template(item)
        result.append(item)
    return result


def load_catalog(path=None):
    source = Path(path) if path else Path(__file__).resolve().parents[1] / 'data' / 'equipment_catalog.json'
    payload = json.loads(source.read_text(encoding='utf-8'))
    if payload.get('version') != 1 or not isinstance(payload.get('templates'), list):
        raise ValueError('Неизвестный формат каталога снаряжения')
    entries = payload['templates']
    creation_path = Path(__file__).resolve().parents[1] / 'data' / 'creation_rules.json'
    if creation_path.is_file():
        entries = [*entries, *craft_mold_templates(json.loads(creation_path.read_text(encoding='utf-8')))]
    from app.services.cooked_meat import templates as cooked_meat_templates
    from app.services.power_cells import templates as power_cell_templates
    return prepare_catalog([*entries, *additional_water_templates(entries), *cooked_meat_templates(),
                            *approved_component_templates(), *portable_station_templates(), *crafted_cover_templates(), *trap_templates(), *electronic_templates(), *improvised_explosive_templates(), *power_cell_templates()])


def shifted_helmet_updates(previous,canonical):
    """Исправляет только доказуемый старый сдвиг столбцов; ручные поля не заменяются."""
    from app.services.equipment_importer import _normalize_text,_as_int,_as_float
    attrs=previous.get('attributes') or {};row=attrs.get('raw_row') or {}
    if previous.get('category') not in {'helmet','gas_mask'} or attrs.get('import_source')!='equipment_workbook':return None
    if _as_int(row.get('N'))<100 or _normalize_text(row.get('M')) not in {'1','2','3','Н','H'}:return None
    if str(previous.get('item_class'))!=_normalize_text(row.get('N')) or previous.get('price')!=_as_int(row.get('O')) or previous.get('volume')!=_as_float(row.get('J')):return None
    expected_charisma='1.5' if str(previous.get('name','')).casefold()=='ушанка' else _normalize_text(row.get('M'))
    if (str(attrs.get('accuracy_penalty'))!=_normalize_text(row.get('K')) or str(attrs.get('ergonomics_penalty'))!=_normalize_text(row.get('L'))
        or str(attrs.get('charisma_bonus'))!=expected_charisma or attrs.get('movement_penalty')!=_as_int(row.get('P'))):return None
    corrected=deepcopy(attrs)
    for key in ('accuracy_penalty','ergonomics_penalty','charisma_bonus','movement_penalty','integrated_visor','soft_headwear','modification_category'):
        corrected[key]=deepcopy(canonical['attributes'].get(key))
    return {'item_class':canonical['item_class'],'price':canonical['price'],'volume':canonical['volume'],'attributes':corrected}
