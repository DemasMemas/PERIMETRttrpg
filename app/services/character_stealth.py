"""Скрытность на подлокации и результат поиска со стороны наблюдателя."""

from copy import deepcopy
import math
from types import SimpleNamespace
from uuid import uuid4

from app.extensions import db
from app.models import LocationCharacter, LocationCombatState, LocationObject
from app.services.character_traits import facial_profile
from app.services.exceptions import NotFoundError, PermissionDenied, ValidationError
from app.services.transaction import atomic_operation
from app.utils.defaults import CHARACTER_SIGHT_RANGE


COVER_BONUS = {'half': 2, 'three_quarters': 3}
VOICE = {'speak': (20, 3), 'shout': (50, 5)}
SHOT_HEARING_METRES_PER_NOISE = 5
BUILDING_HEARING_DIVISOR = 5
MOVEMENT_SOUND = {'prone': (2, 1), 'sitting': (4, 2), 'walk': (8, 3), 'run': (15, 5)}
ITEM_SOUND = {'food': (2, 1), 'drink': (3, 1), 'medicine': (4, 2)}
ACTIONS = {'hide': 'Скрыться', 'enhance': 'Усилить скрытность', 'search': 'Поиск скрывшихся',
           'speak': 'Обычная речь', 'shout': 'Крик'}
COSTS = {'enhance': 5, 'search': 2}


def allied(left, right):
    from app.services.combat import CombatService

    if left.character_id == right.character_id:
        return True
    if left.team_name and right.team_name:
        return not CombatService._are_opponents(left, right)
    gm_id = left.location.lobby.gm_id
    left_owner = left.controlled_by or (left.character.owner_id if left.character else None)
    right_owner = right.controlled_by or (right.character.owner_id if right.character else None)
    return left_owner == right_owner and left_owner not in (None, gm_id)


def _plant(kind, name, properties):
    labels = ' '.join(str(value or '') for value in
                      (kind, name, properties.get('visual_asset'), properties.get('model'))).casefold()
    if any(key in labels for key in ('bush', 'shrub', 'куст')):
        return 'bush'
    if any(key in labels for key in ('tall_grass', 'высокая трава')):
        return 'tall_grass'
    return None


def _opponents(actor, characters):
    from app.services.combat import CombatService
    return [
        other for other in characters if other.character and not allied(actor, other)
        and CombatService._location_character_condition(other)['state'] not in {'dead', 'critical'}
    ]


def _vegetation(actor, objects):
    from app.services.combat import CombatService, POSTURE_BODY_HEIGHTS
    from app.services.location_navigation import contains, level_of, number

    x, y = math.floor(actor.pos_x), math.floor(actor.pos_y)
    level = actor.floor_level or 0
    posture = CombatService._posture_key(actor)
    tiles = actor.location.tiles_data or []
    embedded = []
    if level == 0 and 0 <= y < len(tiles) and isinstance(tiles[y], list) and 0 <= x < len(tiles[y]):
        tile = tiles[y][x]
        if isinstance(tile, dict):
            for raw in tile.get('objects') or []:
                if isinstance(raw, dict):
                    plant = CombatService._embedded_movement_object(raw, x, y)
                    plant.name = raw.get('name')
                    embedded.append(plant)
    for item in (*embedded, *objects):
        properties = item.properties or {}
        kind = _plant(item.type, item.name, properties)
        if not kind or level_of(item) != level or not contains(item, actor.pos_x + .5, actor.pos_y + .5):
            continue
        if kind == 'tall_grass' and posture == 'prone':
            return True
        if kind == 'bush' and CombatService._object_height(item) + number(properties.get('elevation'), 0) >= POSTURE_BODY_HEIGHTS[posture]:
            return True
    return False


def _near(left, right):
    return math.hypot(left.pos_x - right.pos_x, left.pos_y - right.pos_y) <= CHARACTER_SIGHT_RANGE


def _cover(observer, target, objects):
    from app.services.combat import CombatService
    return CombatService._cover_analysis(target.location_id, observer, target, objects=objects)['grade']


def _visible(observer, target, objects, *, cover_grade=None):
    from app.services.artifact_jamming import for_actor
    from app.services.artifact_special import has_daylight_vision
    from app.services.artifact_targets import _blind
    from app.services.combat import CombatService
    from app.services.portable_lights import illumination
    from app.services.weapon_modules import uses_nvg

    if not _near(observer, target) or not CombatService._is_in_facing_arc(observer, target.pos_x, target.pos_y):
        return False
    data = observer.character.data or {}
    if _blind(data):
        return False
    if CombatService._is_dark_at_character(target.location, target, objects=objects):
        if not (has_daylight_vision(data) or uses_nvg(data, jammed_by=for_actor(observer))
                or illumination(target, objects=objects)['lit']):
            return False
    return (cover_grade if cover_grade is not None else _cover(observer, target, objects)) != 'full'


def _without_vegetation(objects):
    return [obj for obj in objects if not _plant(obj.type, obj.name, obj.properties or {})]


def _hide_opportunities(actor, opponents, objects):
    vegetation = _vegetation(actor, objects)
    solid = _without_vegetation(objects)
    candidates = []
    exposed = []
    for opponent in opponents:
        if not _near(opponent, actor):
            candidates.append((opponent, None))
            continue
        grade = _cover(opponent, actor, solid)
        if vegetation or grade in COVER_BONUS or grade == 'full' or not _visible(opponent, actor, solid, cover_grade=grade):
            candidates.append((opponent, grade))
        else:
            exposed.append(opponent)
    return candidates, exposed


def hidden_from(target, observer):
    if not target.stealth or not observer.character or allied(target, observer):
        return False
    return observer.id not in target.stealth.get('revealed', [])


def attack_from_surprise(attacker, opponent):
    from app.services.combat import CombatService

    if not isinstance(attacker, LocationCharacter) or not isinstance(opponent, LocationCharacter):
        return False
    if allied(attacker, opponent):
        return False
    heard = (attacker.stealth or {}).get('located_by_sound', {}).get(str(opponent.id))
    if heard and (math.floor(heard['x']), math.floor(heard['y']), heard['level']) == (
        math.floor(attacker.pos_x), math.floor(attacker.pos_y), attacker.floor_level or 0,
    ):
        return False
    return hidden_from(attacker, opponent) or not CombatService._is_in_facing_arc(opponent, attacker.pos_x, attacker.pos_y)


def _view_snapshot(actor, point, objects):
    from app.services.character_appearance import public_character_appearance
    from app.services.combat import CombatService

    data = actor.character.data or {}
    return {
        'characterId': actor.character_id, 'ownerId': actor.character.owner_id,
        'posX': point.pos_x, 'posY': point.pos_y,
        'height': CombatService.physical_position(point, objects=objects)['height'],
        'floorLevel': point.floor_level or 0, 'posture': point.posture,
        'proneOnBack': getattr(point, 'prone_on_back', False),
        'facingX': actor.facing_x, 'facingY': actor.facing_y,
        'mutantType': CombatService._mutant_profile_name(data) if CombatService._is_mutant_character(data) else '',
        'mutantVariant': CombatService._mutant_variant_name(data),
        'appearance': public_character_appearance(data),
    }


def _remember_view(actor, point, observers, objects):
    watchers = [watcher for watcher in observers if _visible(watcher, point, objects)]
    if not watchers:
        return {}
    snapshot = _view_snapshot(actor, point, objects)
    return {str(watcher.id): snapshot for watcher in watchers}


def _passive_visual(target, observers, objects, *, cover_removed=False):
    from app.services.combat import CombatService

    total = target.stealth.get('total')
    if total is None and not cover_removed:
        return False
    solid = _without_vegetation(objects)
    watchers = [watcher for watcher in observers if hidden_from(target, watcher)
                and (cover_removed or CombatService._skill_value(watcher.character.data or {}, 'skills.physical.awareness') > total)
                and _visible(watcher, target, solid)]
    if not watchers:
        return False
    target.stealth = {**target.stealth, 'revealed': sorted({*target.stealth['revealed'], *(watcher.id for watcher in watchers)}),
        'last_seen': {**target.stealth.get('last_seen', {}), **_remember_view(target, target, watchers, solid)}}
    return True


def _viewpoint(actor, x, y, level, posture):
    return SimpleNamespace(id=actor.id, character_id=actor.character_id, character=actor.character,
        location=actor.location, location_id=actor.location_id, posture=posture,
        facing_x=actor.facing_x, facing_y=actor.facing_y,
        pos_x=x, pos_y=y, floor_level=level)


def _revealed_by_noise(actor, observer, amount):
    from app.services.combat import CombatService
    data = observer.character.data or {}
    from app.services.noise import hearing_modifier
    headphones = (data.get('equipment') or {}).get('headphones') or {}
    attrs = CombatService._template_attributes(headphones)
    equipment = CombatService._coerce_int(headphones.get('awarenessBonus', headphones.get('awareness_bonus', attrs.get('awareness_bonus'))), 0)
    penalty = hearing_modifier(CombatService._deafness_level(data)) + facial_profile(data)['hearing']
    return CombatService._skill_value(data, 'skills.physical.awareness') + amount + equipment + penalty > actor.stealth['total']


def _heard_bonus(heard):
    return heard.get('shots', 0) + heard.get('speech', 0) + heard.get('activity', 0)


def note_sound(actor, volume, count, recipients, *, speech_bonus=0, activity_bonus=0, position=None):
    """Звук раскрывает только тому, кто способен услышать источник."""
    from app.services.combat import CombatService

    if not actor.stealth or count < 1:
        return
    listeners = [observer for observer in _opponents(actor, recipients)
                 if CombatService._deafness_level(observer.character.data or {}) < 90
                 and facial_profile(observer.character.data or {})['ears'] != 2]
    if not listeners:
        return
    state = deepcopy(actor.stealth)
    if state.get('total') is None:
        check = CombatService._narrative_skill_check(deepcopy(actor.character.data or {}), 'skills.other.stealth',
                    actor=actor, darkness=CombatService._is_dark_at_character(actor.location, actor))
        state['total'] = check['total']
        actor.stealth = state
    sounds = state.setdefault('sound', {})
    x, y, level = position or (actor.pos_x, actor.pos_y, actor.floor_level or 0)
    for observer in listeners:
        heard = sounds.setdefault(str(observer.id), {'shots': 0, 'speech': 0})
        heard['shots'] += volume * count
        heard['speech'] = max(heard['speech'], speech_bonus)
        if activity_bonus:
            heard['activity'] = max(heard.get('activity', 0), activity_bonus)
        heard['position'] = {'x': x, 'y': y, 'level': level}
        if _revealed_by_noise(actor, observer, _heard_bonus(heard)):
            state.setdefault('located_by_sound', {})[str(observer.id)] = heard['position']
    actor.stealth = state


def _sound_listeners(actor, objects, candidates, radius, *, position=None):
    from app.services.explosion_geometry import distance
    from app.services.noise import space

    x, y, level = position or (actor.pos_x, actor.pos_y, actor.floor_level or 0)
    inside = None
    for other in candidates:
        separation = distance(actor.location, objects, x, y, level, other)
        if separation > radius:
            continue
        if separation > radius / BUILDING_HEARING_DIVISOR:
            if inside is None:
                inside = space(actor.location, objects, x, y, level)['kind'] != 'open'
            listener_inside = space(actor.location, objects, other.pos_x, other.pos_y,
                                    other.floor_level or 0)['kind'] != 'open'
            if inside != listener_inside:
                continue
        yield other


def emit_sound(actor, radius, *, volume=0, count=1, activity_bonus=0, landing=None):
    if not actor or not actor.stealth or actor.gm_hidden or radius <= 0:
        return
    objects = LocationObject.query.filter_by(location_id=actor.location_id).all()
    candidates = LocationCharacter.query.filter_by(location_id=actor.location_id).all()
    listeners = _sound_listeners(actor, objects, _opponents(actor, candidates), radius, position=landing)
    if landing is None:
        note_sound(actor, volume, count, listeners, activity_bonus=activity_bonus)
        return
    from app.services.combat import CombatService

    hints = dict(actor.stealth.get('landing_sounds', {}))
    point = {'id': uuid4().hex, 'x': landing[0], 'y': landing[1], 'level': landing[2]}
    for listener in listeners:
        data = listener.character.data or {}
        if CombatService._deafness_level(data) < 90 and facial_profile(data)['ears'] != 2:
            hints[str(listener.id)] = point
    if hints != actor.stealth.get('landing_sounds', {}):
        actor.stealth = {**actor.stealth, 'landing_sounds': hints}


def shot_sound(actor, volume, count=1):
    emit_sound(actor, volume * SHOT_HEARING_METRES_PER_NOISE, volume=volume, count=count)


def movement_sound(actor, movement_mode, surfaces):
    from app.services.combat import CombatService

    if not actor.stealth or actor.gm_hidden:
        return
    posture = CombatService._posture_key(actor)
    mode = posture if posture != 'standing' else 'run' if movement_mode in {'run', 'sprint'} else 'walk'
    radius, bonus = MOVEMENT_SOUND[mode]
    objects = LocationObject.query.filter_by(location_id=actor.location_id).all()
    candidates = _opponents(actor, LocationCharacter.query.filter_by(location_id=actor.location_id).all())
    points = [(node['x'], node['y'], node.get('level', actor.floor_level or 0)) for node in surfaces[1:]]
    for position in reversed(points or [(actor.pos_x, actor.pos_y, actor.floor_level or 0)]):
        listeners = list(_sound_listeners(actor, objects, candidates, radius, position=position))
        if not listeners:
            continue
        note_sound(actor, 0, 1, listeners, activity_bonus=bonus, position=position)
        heard = {watcher.id for watcher in listeners}
        candidates = [watcher for watcher in candidates if watcher.id not in heard]
        if not candidates:
            break


def check_after_motion(actor, *, moved=False, surfaces=(), previous_posture=None, origin=None):
    """Знание прежней клетки не раскрывает новую позицию за укрытием."""
    from app.services.combat import CombatService
    transition = previous_posture is not None or origin is not None
    if not transition and not actor.stealth and not LocationCharacter.query.filter(
        LocationCharacter.location_id == actor.location_id, LocationCharacter.stealth.is_not(None),
    ).first():
        return
    if moved and actor.stealth:
        actor._stealth_was_active = True
        actor._stealth_changed = True
    characters = CombatService._unique_location_characters(
        LocationCharacter.query.filter_by(location_id=actor.location_id).all()
    )
    concealed = [target for target in characters if target.stealth and
                 (target.id == actor.id or not allied(actor, target))]
    if not concealed and not transition:
        return
    objects = LocationObject.query.filter_by(location_id=actor.location_id).all()
    if transition and not actor.stealth and not actor.gm_hidden and actor.character:
        opponents = _opponents(actor, characters)
        solid = _without_vegetation(objects)
        covered = [watcher for watcher in opponents if _near(watcher, actor)
                   and CombatService._is_in_facing_arc(watcher, actor.pos_x, actor.pos_y)
                   and _cover(watcher, actor, solid) == 'full']
        if covered:
            x, y, level = origin or (actor.pos_x, actor.pos_y, actor.floor_level)
            posture = previous_posture or actor.posture
            previous = [_viewpoint(actor, x, y, level, posture)]
            previous.extend(_viewpoint(actor, point['x'], point['y'], point.get('level', level), posture)
                            for point in surfaces[1:-1])
            known = {}
            for point in reversed(previous):
                known.update(_remember_view(actor, point, [watcher for watcher in covered if str(watcher.id) not in known], objects))
                if len(known) == len(covered):
                    break
            visible = sorted(watcher.id for watcher in opponents if watcher not in covered and _visible(watcher, actor, solid))
            actor.stealth = {'total':None, 'enhanced':False, 'revealed':visible, 'sound':{}, 'last_seen':known}
            actor._stealth_changed = True
    for target in concealed:
        observers = _opponents(target, characters if target.id == actor.id else [actor])
        if target.id == actor.id and (moved or previous_posture is not None):
            candidates, exposed = _hide_opportunities(target, observers, objects)
            if exposed and not candidates:
                target.stealth = None
                actor._stealth_changed = True
                continue
            seen = set(target.stealth.get('revealed', []))
            to_hide = [watcher for watcher, _ in candidates if watcher.id in seen]
            known = dict(target.stealth.get('last_seen', {}))
            if to_hide and (origin is not None or previous_posture is not None):
                x, y, level = origin or (target.pos_x, target.pos_y, target.floor_level)
                previous = [_viewpoint(target, x, y, level, previous_posture or target.posture)]
                previous.extend(_viewpoint(target, point['x'], point['y'], point.get('level', target.floor_level),
                                           target.posture) for point in surfaces[1:-1])
                for point in reversed(previous):
                    snapshots = _remember_view(target, point, to_hide, objects)
                    known.update(snapshots)
                    to_hide = [watcher for watcher in to_hide if str(watcher.id) not in snapshots]
                    if not to_hide:
                        break
            target.stealth = {**target.stealth, 'revealed': sorted(watcher.id for watcher in exposed), 'last_seen': known}
            if moved:
                target.stealth = {key: value for key, value in target.stealth.items()
                                  if key not in {'located_by_sound', 'landing_sounds'}}
                target.stealth = {**target.stealth, 'sound': {}}
            actor._stealth_changed = True
        else:
            candidates, exposed = _hide_opportunities(target, observers, objects)
            if _passive_visual(target, exposed, objects, cover_removed=True):
                actor._stealth_changed = True
        if _passive_visual(target, (watcher for watcher, _ in candidates), objects):
            actor._stealth_changed = True


def refresh_geometry(location_id):
    """Проверить сохранённое укрытие после изменения проёма или освещения."""
    from app.services.combat import CombatService
    if not LocationCharacter.query.filter(
        LocationCharacter.location_id == location_id, LocationCharacter.stealth.is_not(None),
    ).first():
        return False
    actors = CombatService._unique_location_characters(
        LocationCharacter.query.filter_by(location_id=location_id).all()
    )
    objects = LocationObject.query.filter_by(location_id=location_id).all()
    changed = False
    for target in actors:
        if not target.stealth:
            continue
        candidates, exposed = _hide_opportunities(target, _opponents(target, actors), objects)
        if _passive_visual(target, exposed, objects, cover_removed=True):
            changed = True
        if _passive_visual(target, (watcher for watcher, _ in candidates), objects):
            changed = True
    return changed


@atomic_operation
def operate(location, user_id, actor_id, action, *, sense='visual'):
    from sqlalchemy.orm.attributes import flag_modified
    from app.services.artifact_jamming import for_actor
    from app.services.artifact_targets import _blind
    from app.services.combat import CombatService
    from app.services.weather_rules import at_character

    if not isinstance(action, str) or action not in ACTIONS or type(actor_id) is not int:
        raise ValidationError('Выберите действие скрытности и персонажа')
    if sense not in ('visual', 'hearing'):
        raise ValidationError('Выберите поиск взглядом или на слух')
    is_gm = CombatService._ensure_access(location, user_id)
    actors = CombatService._unique_location_characters(LocationCharacter.query.filter_by(
        location_id=location.id).order_by(LocationCharacter.id).with_for_update().all())
    actor = next((candidate for candidate in actors if candidate.id == actor_id), None)
    if actor is None:
        raise NotFoundError('Персонаж отсутствует на подлокации')
    if not CombatService._can_end_turn_for_character(actor, user_id, is_gm=is_gm):
        raise PermissionDenied('Вы не управляете персонажем')
    CombatService.ensure_character_can_act(actor)
    CombatService._require_retry_decision(actor, f'stealth_{action}')
    state = LocationCombatState.query.filter_by(location_id=location.id).first()
    in_combat = bool(state and state.status == 'active')
    cost = COSTS.get(action, 0) if in_combat else 0
    if in_combat and action not in VOICE and state.current_location_character_id != actor.id:
        raise ValidationError('Дождитесь своего хода')
    if action == 'search' and not in_combat:
        raise ValidationError('Поиск скрывшихся доступен в бою за 2 ОД')
    if cost and actor.action_points_current < cost:
        raise ValidationError(f'Действие требует {cost} ОД в бою')
    objects = LocationObject.query.filter_by(location_id=location.id).all()
    opponents = _opponents(actor, actors)
    data = deepcopy(actor.character.data or {})
    result = {'action': action, 'name': ACTIONS[action], 'action_points': cost}
    if action == 'hide':
        if actor.stealth and actor.stealth.get('total') is not None:
            raise ValidationError('Персонаж уже скрывается')
        candidates, exposed = _hide_opportunities(actor, opponents, objects)
        if exposed and not candidates:
            raise ValidationError('Займите укрытие или выйдите из поля зрения хотя бы одного противника.')
        bonus = min((COVER_BONUS.get(grade, 0) for _, grade in candidates if grade not in (None, 'full')), default=0)
        check = CombatService._narrative_skill_check(data, 'skills.other.stealth', actor=actor, roll_bonus=bonus,
                    darkness=CombatService._is_dark_at_character(location, actor, objects=objects))
        last_seen = (actor.stealth or {}).get('last_seen', {}) or _remember_view(actor, actor, opponents, objects)
        actor.stealth = {'total':check['total'], 'enhanced':False, 'revealed':sorted(watcher.id for watcher in exposed),
                         'sound':{}, 'last_seen':last_seen}
        _passive_visual(actor, (watcher for watcher, _ in candidates), objects)
        check['cover_modifier'] = bonus
        result.update(check=check, total=check['total'])
    elif action == 'enhance':
        if not actor.stealth or actor.stealth.get('total') is None:
            raise ValidationError('Сначала скройтесь')
        if actor.stealth.get('enhanced'):
            raise ValidationError('Этот бросок Скрытности уже усилен')
        actor.stealth = {**actor.stealth, 'total':actor.stealth['total'] + 3, 'enhanced':True}
        result['total'] = actor.stealth['total']
    elif action in VOICE:
        if not actor.stealth:
            raise ValidationError('Персонаж не в скрытности')
        radius, bonus = VOICE[action]
        note_sound(actor, 0, 1, _sound_listeners(actor, objects, opponents, radius), speech_bonus=bonus)
        result['radius'] = radius
    else:
        detected = []
        positions = []
        if sense == 'visual' and _blind(data):
            raise ValidationError('Персонаж не видит')
        solid_objects = [obj for obj in objects if not _plant(obj.type, obj.name, obj.properties or {})]
        check = CombatService._narrative_skill_check(data, f'skills.physical.awareness.{sense}',
                    darkness=CombatService._is_dark_at_character(location, actor, objects=objects),
                    weather=at_character(location, actor), jammed_by=for_actor(actor))
        for other in opponents if not check['automatic_failure'] else ():
            if not hidden_from(other, actor) or other.stealth.get('total') is None:
                continue
            audio = other.stealth.get('sound', {}).get(str(actor.id))
            total = check['total']
            if sense == 'hearing':
                if not audio:
                    continue
                total += _heard_bonus(audio)
            elif not _visible(actor, other, solid_objects):
                continue
            if total >= other.stealth['total']:
                point = {'x': other.pos_x, 'y': other.pos_y, 'level': other.floor_level or 0}
                if sense == 'visual':
                    other.stealth = {**other.stealth, 'revealed': sorted({*other.stealth['revealed'], actor.id}),
                        'last_seen':{**other.stealth.get('last_seen', {}),
                                                                   str(actor.id):_view_snapshot(other, other, objects)}}
                else:
                    point = audio.get('position', point)
                    other.stealth = {**other.stealth, 'located_by_sound': {**other.stealth.get('located_by_sound', {}),
                        str(actor.id): point}}
                name = other.character.name if sense == 'visual' else 'Источник звука'
                detected.append(name)
                positions.append({'name': name, 'x': math.floor(point['x']),
                                  'y': math.floor(point['y']), 'level': point['level']})
        result.update(check=check, detected=detected, positions=positions)
    actor.action_points_current -= cost
    actor.character.data = data
    flag_modified(actor.character, 'data')
    return result
