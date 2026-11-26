"""Занятость рук, смена предметов и стоимость этих действий."""
from app.services.exceptions import ValidationError


def items(data):
    stored = ((data or {}).get('inventory') or {}).get('held')
    return stored if isinstance(stored, list) else []


SIDES = ('left', 'right')


def hand_layout(data, actor=None):
    from app.services.combat import CombatService
    from app.services.portable_lights import definition, walk
    from app.services.weapon_grip import functional_hand, hands, primary_hand

    meta = ((data.get('health') or {}).get('combatMeta') or {})
    weapons = data.get('weapons') or []
    primary = getattr(actor, 'drawn_weapon_index', data.get('activeWeaponIndex'))
    side = primary_hand(data)
    entries = []
    if type(primary) is int and 0 <= primary < len(weapons):
        weapon = weapons[primary]
        if isinstance(weapon, dict) and not (weapon.get('naturalWeapon') or CombatService._template_attributes(weapon).get('natural_weapon')):
            secondary_id = meta.get('secondaryWeaponId')
            secondary = next((index for index, item in enumerate(weapons)
                if index != primary and secondary_id and isinstance(item, dict) and item.get('id') == secondary_id), None)
            entries.append({'kind': 'weapon', 'index': primary, 'item': weapon, 'sides': SIDES if hands(data) == 2 and secondary is None else (side,)})
            if secondary is not None:
                entries.append({'kind': 'weapon', 'index': secondary, 'item': weapons[secondary], 'sides': ('left' if side == 'right' else 'right',)})
    carried = None
    def device(identity):
        nonlocal carried
        if carried is None:
            carried = {item.get('id'): item for _, item in walk(data)}
        return carried.get(identity)

    loose = []
    for key in ('heldPda', 'pdaDynamo', 'heldWaterItem'):
        state = meta.get(key)
        if not state or not state.get('id'):
            continue
        item = state if key == 'heldWaterItem' else device(state['id'])
        if not item:
            continue
        slots = SIDES if key == 'heldPda' else (state.get('hand'),)
        loose.append({'kind': key, 'item': item, 'sides': slots})
    for binding in meta.get('portableLights') or []:
        if binding.get('mount') == 'hand' and (item := device(binding.get('id'))) and definition(item):
            loose.append({'kind': 'light', 'item': item, 'sides': (binding.get('hand'),), 'binding': binding})
    item_hands = meta.get('heldItemHands') or {}
    reserved = {entry['item'].get('id') for entry in loose if entry['item'].get('id')}
    loose.extend({'kind': 'item', 'item': item, 'sides': (item_hands.get(item.get('id')),)}
                 for item in items(data) if item.get('id') not in reserved)
    explicit = [entry for entry in loose if all(side in SIDES for side in entry['sides'])]
    entries.extend(explicit)
    occupied = {side for entry in entries for side in entry['sides']}
    for entry in loose:
        if entry in explicit:
            continue
        # Old saves recorded occupancy but did not record a side.
        free = [side for side in ('right', 'left') if side not in occupied]
        side = next((side for side in free if functional_hand(data, side)), free[0] if free else 'right')
        entry['sides'] = (side,)
        entries.append(entry)
        occupied.add(side)
    return entries

def switch_cost(data, keep_id=None, *, sides=SIDES, actor=None):
    """Putting away an item costs 1 AP. Holstering weapons is free."""
    return sum(entry['kind'] != 'weapon' for entry in conflicts(data, sides, keep_id=keep_id, actor=actor))


def conflicts(data, sides, *, keep_id=None, actor=None):
    return [entry for entry in hand_layout(data, actor) if any(side in sides for side in entry['sides'])
            and (keep_id is None or entry['item'].get('id') != keep_id)]


def store_held(data, item):
    from app.services.inventory import store_removed_equipment

    detach_hand_state(data, item.get('id'))
    items(data).remove(item)
    store_removed_equipment(data, item)


def detach_hand_state(data, identity):
    """Снимает все привязки одной вещи к рукам, сохраняя её заряд и таймер."""
    from app.services.portable_lights import definition, power, walk

    if identity is None:
        return
    meta = data.setdefault('health', {}).setdefault('combatMeta', {})
    for binding in list(meta.get('portableLights') or []):
        if binding.get('id') == identity and binding.get('mount') == 'hand':
            meta['portableLights'].remove(binding)
            item = next((item for _, item in walk(data) if item.get('id') == identity), None)
            if item and definition(item) in {'hand', 'improved'} and 'scheduled_on' in power(item):
                power(item)['scheduled_on'] = False
    for key in ('heldPda', 'pdaDynamo', 'heldWaterItem'):
        if (meta.get(key) or {}).get('id') == identity:
            meta.pop(key, None)
    (meta.get('heldItemHands') or {}).pop(identity, None)


def stow_entry(data, entry):
    item = entry['item']
    stored = next((held for held in items(data) if held is item or item.get('id') and held.get('id') == item['id']), None)
    if stored is not None:
        store_held(data, stored)
    else:
        detach_hand_state(data, item.get('id'))


def stow_for_switch(data, keep_id=None, *, sides=SIDES, actor=None):
    from app.services.portable_lights import definition

    was_lit = False
    for entry in conflicts(data, sides, keep_id=keep_id, actor=actor):
        kind, item = entry['kind'], entry['item']
        if kind == 'light':
            was_lit |= definition(item) in {'hand', 'improved'} and bool(entry['binding'].get('on'))
        if kind != 'weapon':
            stow_entry(data, entry)
    return was_lit


def validate_take(data, actor=None, *, required_hands=1, hand=None):
    from app.services.weapon_grip import functional_hand

    meta = ((data.get('health') or {}).get('combatMeta') or {})
    if meta.get('bodyTransport') or getattr(actor, 'grapple_target_id', None):
        raise ValidationError('Рука занята переноской или захватом')
    available = [side for side in ('right', 'left') if functional_hand(data, side)]
    if len(available) < required_hands:
        raise ValidationError('Нужны две действующие руки' if required_hands == 2 else 'Нужна действующая рука')
    if hand is not None and hand not in available:
        raise ValidationError('Выбранная рука не действует')
    return tuple(available) if required_hands == 2 else (hand or available[0],)


def stow_weapons(data, placements, *, sides=SIDES, actor=None):
    from app.services.combat import CombatService

    drawn = [entry for entry in hand_layout(data, actor) if entry['kind'] == 'weapon']
    if not any(side in sides for entry in drawn for side in entry['sides']):
        return
    remaining = next((entry for entry in drawn if not any(side in sides for side in entry['sides'])), None)
    meta = data.setdefault('health', {}).setdefault('combatMeta', {})
    meta.pop('secondaryWeaponId', None)
    if remaining:
        index = remaining['index']
        data['activeWeaponIndex'] = index
        meta.update(weaponGripHands=1, weaponPrimaryHand=remaining['sides'][0])
    else:
        index = None
        data.pop('activeWeaponIndex', None)
    for placement in placements:
        if placement.drawn_weapon_index != index:
            placement.drawn_weapon_index = index
            CombatService._clear_aim(placement)


def draw_weapon(data, index, sides, placements, *, actor=None):
    from uuid import uuid4
    from app.services.combat import CombatService

    other = next((entry for entry in hand_layout(data, actor) if entry['kind'] == 'weapon'
                  and entry['index'] != index and not set(sides).intersection(entry['sides'])), None)
    stow_for_switch(data, sides=sides, actor=actor)
    meta = data.setdefault('health', {}).setdefault('combatMeta', {})
    meta.pop('secondaryWeaponId', None)
    if other:
        other['item'].setdefault('id', uuid4().hex)
        meta['secondaryWeaponId'] = other['item']['id']
    meta.update(weaponGripHands=len(sides), weaponPrimaryHand=sides[0])
    data['activeWeaponIndex'] = index
    for placement in placements:
        placement.drawn_weapon_index = index
        CombatService._clear_aim(placement)


def layout_snapshot(data, actor=None):
    from app.services.portable_lights import walk
    from app.services.weapon_grip import functional_hand

    carried = {item.get('id'): (path, item) for path, item in walk(data, all_items=True) if item.get('id')}
    result = []
    for entry in hand_layout(data, actor):
        item = entry['item']
        path, stored = carried.get(item.get('id'), (None, item))
        if entry['kind'] == 'weapon':
            path, stored = ['weapons', entry['index']], item
        result.append({'kind': entry['kind'], 'id': item.get('id'), 'name': item.get('name') or 'Предмет',
                       'sides': list(entry['sides']), 'path': path, 'quantity': stored.get('quantity', 1),
                       'uses': stored.get('uses'), 'max_uses': stored.get('maxUses')})
    result.extend(reservations(data, actor))
    occupied = {side for entry in result for side in entry['sides']}
    result.extend({'kind': 'unavailable', 'id': None, 'path': None, 'name': 'Рука не действует', 'sides': [side]}
                  for side in SIDES if side not in occupied and not functional_hand(data, side))
    return result


def reservations(data, actor=None):
    """Занятость действием, которую нельзя отменить убиранием предмета."""
    from app.services.effects import manual_bleeding_pressure

    result = []
    pressure = manual_bleeding_pressure(data.get('health') or {})
    if pressure:
        result.append({'kind': 'reservation', 'id': None, 'path': None, 'name': 'Перекрывает кровотечение', 'sides': [pressure['hand']]})
    meta = ((data.get('health') or {}).get('combatMeta') or {})
    # Эти действия уже запрещают взятие предметов обеими руками в validate_take().
    if meta.get('bodyTransport') or getattr(actor, 'grapple_target_id', None):
        result.append({'kind': 'reservation', 'id': None, 'path': None, 'name': 'Переноска тела' if meta.get('bodyTransport') else 'Захват',
                       'sides': list(SIDES)})
    return result


def free_sides(data, actor, *, functional=True):
    from app.services.weapon_grip import functional_hand

    occupied = {side for entry in hand_layout(data, actor) for side in entry['sides']}
    occupied.update(side for entry in reservations(data, actor) for side in entry['sides'])
    return [side for side in SIDES if side not in occupied and (not functional or functional_hand(data, side))]


def operation(character_id, user_id, payload):
    from copy import deepcopy
    from uuid import uuid4

    from sqlalchemy.orm.attributes import flag_modified
    from app.models import LobbyCharacter, LocationCharacter
    from app.services.character import CharacterService
    from app.services.combat import CombatService
    from app.services.exceptions import ConflictError, NotFoundError, PermissionDenied
    from app.services.inventory_access import calculate_inventory_access
    from app.services.portable_lights import definition

    if not isinstance(payload, dict) or set(payload) - {'operation', 'path', 'item_id', 'hand', 'character_revision', 'quote'}:
        raise ValidationError('Некорректные параметры предмета в руке')
    character = LobbyCharacter.query.filter_by(id=character_id).with_for_update().populate_existing().first()
    if not character:
        raise NotFoundError('Персонаж не найден')
    CharacterService.check_access(character, user_id, edit=True)
    if payload.get('character_revision') != character.revision:
        raise ConflictError()
    active = CombatService.active_combat_placements({character_id}, for_update=True)
    if len(active) > 1:
        raise ValidationError('Персонаж участвует в нескольких боях')
    actor, state = active[0] if active else (None, None)
    if actor:
        is_gm = CombatService._ensure_access(actor.location, user_id)
        if state.current_location_character_id != actor.id or not CombatService._can_end_turn_for_character(actor, user_id, is_gm=is_gm):
            raise PermissionDenied('Менять предметы в руках можно только в свой ход')
        CombatService.ensure_character_can_act(actor)
    data = deepcopy(character.data or {})
    if CombatService._character_condition(data)['state'] != 'active':
        raise ValidationError('Персонаж не может менять предметы в руках')
    mode, path = payload.get('operation'), payload.get('path')
    hand = payload.get('hand')
    item_id = payload.get('item_id')
    if mode == 'stow':
        entry = next((entry for entry in hand_layout(data, actor) if item_id and entry['item'].get('id') == item_id), None)
        if entry is None:
            raise NotFoundError('Предмета уже нет в руках')
        item = entry['item']
        cost = int(bool(actor) and entry['kind'] != 'weapon')
    elif mode == 'release':
        if hand not in SIDES:
            raise ValidationError('Выберите руку')
        sides = (hand,)
        held = conflicts(data, sides, actor=actor)
        item = {'name': 'Рука свободна' if not held else ', '.join(entry['item'].get('name') or 'Предмет' for entry in held)}
        cost = switch_cost(data, sides=sides, actor=actor) if actor else 0
    elif mode == 'take':
        if not isinstance(path, list) or not (path[:1] == ['inventory'] or path[:1] == ['equipment'] and 'pouches' in path):
            raise ValidationError('Выберите предмет из инвентаря')
        item = CombatService._inventory_item_at_path(data, path)
        if item.get('id') != item_id:
            raise ConflictError('Предмет перемещён. Выберите его заново')
        kind = definition(item)
        if kind == 'pda':
            raise ValidationError('КПК берётся двумя руками через «Приборы»')
        weapon = item.get('category') in {'weapon', 'melee_weapon'}
        if hand not in SIDES and not (weapon and hand == 'both'):
            raise ValidationError('Выберите руку')
        sides = validate_take(data, actor, required_hands=2 if hand == 'both' else 1, hand=None if hand == 'both' else hand)
        if weapon:
            from app.services.weapon_grip import validate_load
            validate_load(data, item, sides)
        already_held = path[:2] == ['inventory', 'held']
        current_entry = next((entry for entry in hand_layout(data, actor)
                              if item_id and entry['item'].get('id') == item_id), None)
        cost = 0
        if actor:
            access = CombatService._weapon_ergonomics_profile(actor, item)['draw_action_points'] if weapon else (
                0 if already_held or current_entry else max(1, int(calculate_inventory_access(data, path, item)['retrieval_action_points'])))
            cost = access + switch_cost(data, item_id, sides=sides, actor=actor)
    else:
        raise ValidationError('Выберите, взять предмет или убрать')
    result = {'operation': mode, 'action_points': cost, 'in_combat': bool(actor), 'name': item.get('name') or 'Предмет'}
    if mode == 'release':
        result['already_free'] = not held
        from app.services.weapon_grip import functional_hand
        result['usable'] = functional_hand(data, hand) and not any(hand in entry['sides'] for entry in reservations(data, actor))
    if payload.get('quote') is True:
        return character, actor, {**result, 'quote': True}
    if actor and actor.action_points_current < cost:
        raise ValidationError(f'Недостаточно ОД: нужно {cost}')
    if mode == 'stow':
        if entry['kind'] == 'weapon':
            placements = [actor] if actor else LocationCharacter.query.filter_by(character_id=character_id).all()
            stow_weapons(data, placements, sides=entry['sides'], actor=actor)
        else:
            stow_entry(data, entry)
    elif mode == 'release':
        if held:
            placements = [actor] if actor else LocationCharacter.query.filter_by(character_id=character_id).all()
            stow_for_switch(data, sides=sides, actor=actor)
            stow_weapons(data, placements, sides=sides, actor=actor)
    else:
        quantity = CombatService._coerce_int(item.get('quantity'), 1)
        amount = quantity if item.get('category') == 'consumable' else 1
        special_held = not weapon and current_entry and current_entry['kind'] != 'item'
        taken = item if (already_held or special_held) and not weapon else CombatService._take_inventory_item(data, path, amount)
        if taken.get('id') is None or quantity > amount and not already_held and not special_held:
            taken['id'] = f'item_{uuid4().hex}'
        placements = [actor] if actor else LocationCharacter.query.filter_by(character_id=character_id).all()
        if weapon:
            weapons = data.setdefault('weapons', [])
            weapons.append(taken)
            draw_weapon(data, len(weapons) - 1, sides, placements, actor=actor)
        else:
            stow_for_switch(data, item_id, sides=sides, actor=actor)
            stow_weapons(data, placements, sides=sides, actor=actor)
            if not already_held and not special_held:
                data.setdefault('inventory', {}).setdefault('held', []).append(taken)
            meta = data.setdefault('health', {}).setdefault('combatMeta', {})
            binding = next((binding for binding in meta.get('portableLights') or [] if binding.get('id') == taken['id']), None)
            if binding:
                binding.update(mount='hand', hand=sides[0])
                binding.pop('weapon_id', None)
            if current_entry and current_entry['kind'] == 'heldWaterItem':
                meta['heldWaterItem']['hand'] = sides[0]
            if taken in items(data):
                meta.setdefault('heldItemHands', {})[taken['id']] = sides[0]
    if actor:
        actor.action_points_current -= cost
    character.data = data
    flag_modified(character, 'data')
    return character, actor, result


def preserve(current, incoming):
    inventory = incoming.setdefault('inventory', {})
    previous = items(current)
    if 'held' not in inventory:
        if previous:
            inventory['held'] = previous.copy()
    known = {item['id']: item for item in previous}
    requested = inventory.get('held', [])
    if not isinstance(requested, list) or any(
        not isinstance(item, dict) or not isinstance(item.get('id'), str) or known.get(item['id']) != item
        for item in requested
    ) or len({item['id'] for item in requested}) != len(requested):
        raise ValidationError('Предметы в руках изменились. Обновите лист')
    old_meta = ((current or {}).get('health') or {}).get('combatMeta') or {}
    old_hands = old_meta.get('heldItemHands') or {}
    new_meta = incoming.setdefault('health', {}).setdefault('combatMeta', {})
    if old_hands:
        new_meta['heldItemHands'] = {item['id']: old_hands[item['id']] for item in requested if item['id'] in old_hands}
    else:
        new_meta.pop('heldItemHands', None)
