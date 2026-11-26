"""Метание обычных предметов по правилам ручного броска."""
from copy import deepcopy
import math
import random
from uuid import uuid4

from sqlalchemy.orm.attributes import flag_modified

from app.models import LocationCharacter
from app.services.character_traits import trait_count
from app.services.exceptions import ValidationError


def target_on_tile(actor, x, y, floor_level):
    width, height = actor.location.grid_width, actor.location.grid_height
    tile_x = min(width - 1, math.floor(x + .5))
    tile_y = min(height - 1, math.floor(y + .5))
    candidates = LocationCharacter.query.filter_by(location_id=actor.location_id).filter(
        LocationCharacter.id != actor.id,
        LocationCharacter.pos_x >= tile_x - .5,
        LocationCharacter.pos_x < (width if tile_x == width - 1 else tile_x + .5),
        LocationCharacter.pos_y >= tile_y - .5,
        LocationCharacter.pos_y < (height if tile_y == height - 1 else tile_y + .5),
    )
    return min((other for other in candidates if (other.floor_level or 0) == floor_level),
               key=lambda other: (math.hypot(other.pos_x - x, other.pos_y - y), other.id), default=None)


def weight_band(weight):
    if not isinstance(weight, (int, float)) or isinstance(weight, bool) or not math.isfinite(weight) or weight < 0:
        raise ValidationError('Масса предмета для метания не задана')
    for maximum, distance, difficulty, damage in (
        (.1, None, -5, 1), (.5, None, 0, 15), (2, 10, 3, 30),
        (5, 3, 6, 45), (15, 1, 8, 80),
    ):
        if weight <= maximum:
            return {'maximum_distance': distance, 'difficulty': difficulty, 'damage': damage}
    raise ValidationError('Предмет тяжелее 15 кг нельзя метнуть')


def prepare(location, actor, data, item_path, item_id, target_x, target_y, target_floor_level=None):
    from app.services.combat import CombatService
    from app.services.inventory_access import calculate_inventory_access
    from app.services.weapon_grip import held
    if not isinstance(item_path, list) or len(item_path) < 2 or item_path[0] not in {'inventory', 'weapons'}:
        raise ValidationError('Выберите предмет из инвентаря или оружие ближнего боя')
    attack_type = None
    if item_path[0] == 'weapons':
        if len(item_path) != 2 or type(item_path[1]) is not int or not 0 <= item_path[1] < len(data.get('weapons') or []):
            raise ValidationError('Оружие не найдено')
        item = data['weapons'][item_path[1]]
        if not held(actor, item_path[1]):
            raise ValidationError('Перед броском возьмите оружие в руку')
        if item.get('category') != 'melee_weapon':
            raise ValidationError('Метать из списка оружия можно только оружие ближнего боя')
        attrs = CombatService._template_attributes(item)
        attacks = {str(value).strip().casefold(): value for value in attrs.get('allowed_attacks') or []}
        attack_type = next((attacks[name] for name in ('рубящий', 'колющий', 'режущий', 'вспарывающий', 'дробящий')
                            if name in attacks), None)
        retrieval_cost = 0
    else:
        item = CombatService._inventory_item_at_path(data, item_path)
        if item.get('category') == 'grenade':
            raise ValidationError('Гранату метают через действие взрывной атаки')
        if item.get('category') == 'melee_weapon':
            raise ValidationError('Сначала возьмите оружие ближнего боя в руку')
        retrieval_cost = int(calculate_inventory_access(data, item_path, item)['retrieval_action_points'])
    if not isinstance(item, dict) or item.get('id') != item_id:
        raise ValidationError('Предмет перемещён. Выберите его заново')
    held_binding = next((binding for binding in
        (((data.get('health') or {}).get('combatMeta') or {}).get('portableLights') or [])
        if binding.get('id') == item_id and binding.get('mount') == 'hand'), None)
    already_held = bool(held_binding) or len(item_path) == 3 and item_path[:2] == ['inventory', 'held']
    if already_held:
        from app.services.weapon_grip import functional_arms
        if functional_arms(data) < 1:
            raise ValidationError('Для броска нужна действующая рука')
    if not CombatService._has_usable_free_hand(actor) and item_path[0] != 'weapons' and not already_held:
        raise ValidationError('Для броска нужна свободная действующая рука')
    if any(type(value) not in {int, float} or not math.isfinite(value) for value in (target_x, target_y)):
        raise ValidationError('Выберите клетку броска')
    x, y = float(target_x), float(target_y)
    if not 0 <= x < location.grid_width or not 0 <= y < location.grid_height:
        raise ValidationError('Точка броска вне локации')
    floor = (actor.floor_level or 0) if target_floor_level is None else target_floor_level
    if type(floor) is not int or floor != (actor.floor_level or 0):
        raise ValidationError('Выберите клетку на этаже метающего')
    attrs = CombatService._template_attributes(item)
    weight = item.get('weight', attrs.get('weight'))
    band = weight_band(weight)
    distance = CombatService._point_distance(actor.pos_x, actor.pos_y, x, y)
    if band['maximum_distance'] is not None and distance > band['maximum_distance'] + 1e-9:
        raise ValidationError('Предмет слишком тяжёлый для выбранной дальности')
    if not CombatService._is_in_facing_arc(actor, x, y):
        raise ValidationError('Точка вне поля зрения персонажа')
    check = CombatService._hand_throw_difficulty(
        location.id, actor, data, x, y, distance, band['difficulty'])
    from app.services.weather_rules import at_character as weather_at
    weather = weather_at(location, actor)
    weapon_throw_bonus = 3 * trait_count(data, 'Метатель оружия') if item_path[0] == 'weapons' else 0
    return {'item': item, 'path': item_path, 'item_name': item.get('name') or 'Предмет',
        'target_x': x, 'target_y': y, 'floor_level': floor, 'weight': weight, 'band': band,
        'difficulty': check['difficulty'] - weather['accuracy'], 'distance': distance,
        'disadvantage': weather['accuracy_disadvantage'], 'obstacle': check['obstacle'],
        'posture': check['posture'], 'action_points': 2 + retrieval_cost, 'attack_type': attack_type,
        'split_stack': item.get('quantity', 1) > 1, 'held_binding': bool(held_binding),
        'weapon_throw_bonus': weapon_throw_bonus}


def execute(location, actor, data, plan, round_number):
    from app.services.combat import CombatService
    from app.services.brigadier_order import boost_roll
    from app.services.container_transfer import ground_tile, put_on_ground
    rolls, roll, order_bonus = boost_roll(data, [], disadvantage=plan['disadvantage'])
    total = roll + order_bonus + plan['weapon_throw_bonus']
    failure = max(0, plan['difficulty'] - total)
    success = failure == 0
    target_x, target_y = plan['target_x'], plan['target_y']
    x, y = target_x, target_y
    if not success:
        x, y = CombatService._scatter_point(
            target_x, target_y, min(failure, plan['distance']),
            location.grid_width, location.grid_height, location=location, floor_level=plan['floor_level'],
        )
        target_tile = ground_tile(location, target_x, target_y)
        landing_tile = ground_tile(location, x, y)
        if math.dist(target_tile, landing_tile) > plan['distance'] + 1e-9:
            # Округление до ближайшей клетки может вывести бросок за допустимый радиус.
            x, y = (x + target_x) / 2, (y + target_y) / 2
            if math.dist(target_tile, ground_tile(location, x, y)) > plan['distance'] + 1e-9:
                x, y = target_x, target_y
    path = plan['path']
    if path[0] == 'weapons':
        from app.services.weapon_grip import remove_drawn
        item = remove_drawn(actor, data, path[1])
    else:
        item = CombatService._take_inventory_item(data, path, 1)
        if plan['held_binding']:
            bindings = data.setdefault('health', {}).setdefault('combatMeta', {}).get('portableLights') or []
            bindings[:] = [binding for binding in bindings if binding.get('id') != plan['item'].get('id')]
    item = deepcopy(item)
    if plan['split_stack'] or not item.get('id'):
        item['id'] = str(uuid4())
    ground, created = put_on_ground(location, x, y, plan['floor_level'], item)
    tile_x, tile_y = ground.tile_x, ground.tile_y
    from app.services.character_stealth import emit_sound
    emit_sound(actor, 5, landing=(tile_x, tile_y, plan['floor_level']))
    target = target_on_tile(actor, x, y, plan['floor_level']) if success else None
    hit = None
    edge_check = None
    if target:
        zone_roll = random.randint(1, 6)
        zone = {1: 'left_leg', 2: 'right_leg', 3: 'left_arm', 4: 'abdomen',
            5: 'chest', 6: 'head'}[zone_roll]
        damage = plan['band']['damage']
        profile = {'damage': damage, 'armor_piercing': 0, 'bleeding': '', 'accuracy': 0,
            'damage_type': 'physical', 'melee_damage_type': 'crushing', 'weight': plan['weight']}
        if path[0] == 'weapons' and plan['attack_type']:
            attrs = CombatService._template_attributes(item)
            agility = CombatService._base_skill_modifier(data, 'skills.physical.agility')
            weapon_bonus = CombatService._coerce_int(attrs.get('throwing_bonus', item.get('throwing_bonus', 0)), 0)
            edge_roll = random.randint(1, 20)
            edge_total = edge_roll + plan['weapon_throw_bonus']
            edge_difficulty = 10 - agility - weapon_bonus
            edge_check = {'roll': edge_roll, 'total': edge_total, 'difficulty': edge_difficulty,
                          'success': edge_total >= edge_difficulty}
            if edge_check['success']:
                primary = CombatService._weapon_damage_profile(item, plan['attack_type'])
                profile.update(damage=primary['damage'], armor_piercing=primary['armor_piercing'],
                    melee_damage_type=primary['melee_damage_type'], bleeding=primary.get('bleeding', ''))
        hit = CombatService._resolve_attack(target, actor,
            {'automatic_hit': True, 'round_number': round_number},
            melee=True, aimed_zone=zone, profile_override=profile, profile_adjusted=True)
        hit['zone_roll'] = zone_roll
        if hit.get('hit') and zone == 'head' and plan['weight'] > .1:
            from app.services.effects import apply_effect_to_health
            health = target.character.data.setdefault('health', {})
            apply_effect_to_health(health, {'type': 'concussion', 'name': 'Контузия',
                'remaining': 5, 'tick': 'round_end', 'source': 'thrown_item', 'roll_modifier': -3})
            flag_modified(target.character, 'data')
    return {'item_name': plan['item_name'], 'rolls': rolls, 'roll': roll, 'total': total,
        'weapon_throw_bonus': plan['weapon_throw_bonus'],
        'weapon_edge_check': edge_check,
        'difficulty': plan['difficulty'], 'success': success, 'failure': failure,
        'target': {'x': plan['target_x'], 'y': plan['target_y']},
        'landing': {'x': tile_x, 'y': tile_y}, 'damage': hit,
        'ground_object_id': ground.id, 'ground_object_event': 'created' if created else 'updated',
        'action_points': plan['action_points']}
