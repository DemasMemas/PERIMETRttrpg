"""Ремонт у размещённого станка по правилам набора инструментов."""
from copy import deepcopy

from sqlalchemy.orm.attributes import flag_modified
from sqlalchemy.orm.exc import StaleDataError

from app.extensions import db
from app.models import LocationObject
from app.models.templates import ItemTemplate
from app.services.action_journal import append_work
from app.services.crafting_rules import catalog
from app.services.equipment_repair import (
    ARMOR_CATEGORIES, WEAPON_CATEGORIES, _available_uses, _repair_profile,
    apply_equipment_repair, spend_repair_tool_use, preview_equipment_repair,
    gas_mask_repair_state, GAS_MASK_REPAIR_UNAVAILABLE,
)
from app.services.exceptions import ConflictError, NotFoundError, ValidationError
from app.services.item_template_lookup import resolve_item_template
from app.services.portable_lights import walk
from app.services.portable_stations import _actor, can_reach, station_name
from app.services.transaction import atomic_operation


BENCHES = {
    'станок оружейника': (
        WEAPON_CATEGORIES, 'weapon', 'Станок Оружейника',
        'Набор инструментов Оружейника (Расширенные) 40/40',
    ),
    'станок бронника': (
        ARMOR_CATEGORIES, 'armor', 'Станок Бронника',
        'Набор инструментов Бронника (Расширенные) 35/35',
    ),
}


def _bench(object_id, actor, *, lock=False):
    query = LocationObject.query.filter_by(id=object_id, location_id=actor.location_id)
    if lock:
        query = query.with_for_update().populate_existing()
    obj = query.first()
    bench = BENCHES.get(station_name(obj)) if obj else None
    if not bench or (obj.properties or {}).get('gm_hidden'):
        raise NotFoundError('Станок для ремонта недоступен')
    if not can_reach(actor, obj):
        raise ValidationError('Подойдите к станку на своём этаже, в пределах 3 м')
    return obj, bench


def _tools(properties, bench, lobby_id, *, include_empty=False):
    _, kind, station_label, kit_label = bench
    if properties.get('portable_station'):
        tools = [(tool, resolve_item_template(tool, lobby_id)) for tool in properties.get('station_tools') or []]
    else:
        station = next(entry for entry in catalog()['workbenches'] if entry['name'] == station_label)
        kit = ItemTemplate.query.filter_by(category='tool', name=kit_label).first()
        if not kit:
            return []
        maximum = station['uses']
        tools = [({'name': 'Расширенные инструменты станка', 'maxUses': maximum,
                   'uses': properties.get('station_repair_uses', maximum)}, kit)]
    eligible = []
    for tool, template in tools:
        profile = _repair_profile(tool, template)
        if profile and profile.get('kind') == kind and not profile.get('consumed_on_use') and (include_empty or _available_uses(tool)):
            eligible.append((tool, template))
    return eligible


def _targets(data, lobby_id, categories):
    for path, item in walk(data, all_items=True):
        if any(part in {'installedModules', 'installedMagazine', 'loadedGrenade', 'fixedAmmo', 'ammo'} for part in path):
            continue
        template = resolve_item_template(item, lobby_id)
        if str(item.get('category') or getattr(template, 'category', '')).lower() not in categories:
            continue
        yield path, item, template


def _plan(data, item, item_template, tools):
    if gas_mask_repair_state(item, item_template) is not None:
        raise ValidationError(GAS_MASK_REPAIR_UNAVAILABLE)
    if not tools:
        raise ValidationError('Нужны инструменты с оставшимися зарядами')
    for tool, tool_template in tools:
        repaired = deepcopy(item)
        try:
            result = apply_equipment_repair(
                data, tool, repaired, tool_template=tool_template, target_template=item_template,
            )
        except ValueError as error:
            reason = str(error)
            continue
        result['duration_minutes'] /= 2
        return tool, repaired, result
    raise ValidationError(reason)


def _outcome(result):
    if result['kind'] == 'weapon':
        text = (f"Прочность {result['before']:g} → {result['after']:g} "
                f"из {result['maximum_after']:g}")
    else:
        text = (f"Стадия {result['stage_before']} → {result['stage_after']}, "
                f"базовая прочность {result['durability_before']} → {result['durability_after']}")
    return f"{text} · {result['duration_minutes']:g} мин."


def options(lobby_id, location_id, object_id, user_id, character_id):
    actor = _actor(lobby_id, location_id, user_id, character_id, action_name='Ремонтировать снаряжение')
    obj, bench = _bench(object_id, actor)
    character = actor.character
    data = character.data or {}
    tools = _tools(obj.properties or {}, bench, lobby_id)
    all_tools = _tools(obj.properties or {}, bench, lobby_id, include_empty=True)
    targets = []
    for path, item, template in _targets(data, lobby_id, bench[0]):
        name = item.get('name') or getattr(template, 'name', 'Снаряжение')
        source = {'weapons': 'Оружие персонажа', 'equipment': 'Экипировка'}.get(path[0], 'Инвентарь')
        entry = {'path': path, 'id': item.get('id'), 'name': name, 'source': source}
        selected_tool = all_tools[0] if all_tools else None
        try:
            tool, _, result = _plan(data, item, template, tools)
            selected_tool = next(pair for pair in tools if pair[0] is tool)
            entry.update(preview=_outcome(result), tool=result['tool_name'], charges=result['tool_uses'], result=result)
        except ValidationError as error:
            entry['error'] = str(error)
        tool, tool_template = selected_tool if selected_tool else ({}, None)
        if not selected_tool:
            tool = {'name': bench[3], 'maxUses': 1, 'uses': 0}
            tool_template = ItemTemplate.query.filter_by(category='tool', name=bench[3]).first()
        preview = preview_equipment_repair(data, tool, item, tool_template=tool_template, target_template=template)
        entry['before'] = preview['before']
        if 'requirements' in preview:
            entry['requirements'] = preview['requirements']
        if entry.get('error') and preview.get('result'):
            entry['result'] = preview['result']
            entry['result']['duration_minutes'] /= 2
        targets.append(entry)
    return {'name': bench[2], 'character_revision': character.revision, 'object_revision': obj.revision,
            'targets': targets, 'has_tools': bool(tools)}


@atomic_operation
def perform(lobby_id, location_id, object_id, user_id, payload):
    if not isinstance(payload, dict):
        raise ValidationError('Некорректные параметры ремонта')
    operation_id = payload.get('operation_id')
    if not isinstance(operation_id, str) or not 1 <= len(operation_id) <= 100:
        raise ValidationError('Укажите идентификатор операции')
    actor = _actor(lobby_id, location_id, user_id, payload.get('character_id'), action_name='Ремонтировать снаряжение')
    obj, bench = _bench(object_id, actor, lock=True)
    character = actor.character
    db.session.refresh(character)
    data = deepcopy(character.data or {})
    receipts = data.setdefault('crafting', {}).setdefault('station_repair_receipts', [])
    selection = [object_id, payload.get('item_path'), payload.get('item_id')]
    previous = next((entry for entry in receipts if entry['id'] == operation_id), None)
    if previous:
        if previous['selection'] != selection:
            raise ConflictError('Идентификатор ремонта уже использован')
        return character, obj, {**previous['result'], 'replayed': True}
    if type(payload.get('character_revision')) is not int or payload['character_revision'] != character.revision:
        raise ConflictError('Снаряжение изменилось. Обновите список для ремонта')
    if type(payload.get('object_revision')) is not int or payload['object_revision'] != obj.revision:
        raise ConflictError('Станок изменился. Обновите список для ремонта')
    target = next(((item, template) for path, item, template in _targets(data, lobby_id, bench[0])
                   if path == selection[1] and item.get('id') == selection[2]), None)
    if target is None:
        raise ValidationError('Выберите подходящее снаряжение персонажа')
    item, template = target
    properties = deepcopy(obj.properties or {})
    tool, repaired, result = _plan(data, item, template, _tools(properties, bench, lobby_id))
    spend_repair_tool_use(data, tool, result)
    item.clear()
    item.update(repaired)
    if not properties.get('portable_station'):
        properties['station_repair_uses'] = result['tool_uses']
    obj.properties = properties
    result.update(name=f"{result['target_name']} · {_outcome(result)}",
                  location_id=location_id, station_name=bench[2], outcome=_outcome(result))
    append_work(data, 'station-repair:' + operation_id, 'station_repair', result)
    receipts.append({'id': operation_id, 'selection': selection, 'result': result})
    data['crafting']['station_repair_receipts'] = receipts[-50:]
    character.data = data
    flag_modified(character, 'data')
    try:
        db.session.flush()
    except StaleDataError as error:
        raise ConflictError('Снаряжение или станок изменились. Обновите список для ремонта') from error
    return character, obj, result
