"""Временное отображение работы с КПК на подлокации."""

from app.extensions import socketio

_windows = {}


def using_pda(actor, *, objects=None, jammers=None):
    if actor.gm_hidden:
        return False
    items = {item_id for location_id, character_id, item_id in tuple(_windows.values())
             if location_id == actor.location_id and character_id == actor.character_id}
    if not items:
        return False

    from app.services.artifact_effects import device_block_reason
    from app.services.artifact_jamming import for_actor
    from app.services.combat import CombatService
    from app.services.portable_lights import definition, held_pda, pda_state, walk
    from app.services.weapon_grip import functional_arms

    data = actor.character.data or {}
    held = held_pda(data)
    if not CombatService._location_character_condition(actor)['can_act']:
        return False
    if held:
        if functional_arms(data) < 2 or actor.grapple_target_id or (data.get('health') or {}).get('combatMeta', {}).get('bodyTransport'):
            return False
    elif not CombatService._has_usable_free_hand(actor, reserved_hands=1):
        return False
    jammed_by = for_actor(actor, sources=jammers, objects=objects)
    for _, item in walk(data):
        if item.get('id') not in items or definition(item) != 'pda' or held and held is not item:
            continue
        state = pda_state(item)
        if state['on'] and state['charge_percent'] > 0 and not device_block_reason(data, item, jammed_by=jammed_by):
            return True
    return False


def publish(actor):
    socketio.emit('pda_screen_usage', {
        'location_id': actor.location_id, 'character_id': actor.character_id, 'active': using_pda(actor),
    }, to=f'location_{actor.location_id}')


def clear_pda_window(sid, location_id=None):
    previous = _windows.get(sid)
    if previous is None or location_id is not None and previous[0] != location_id:
        return
    from app.models import LocationCharacter

    _windows.pop(sid, None)
    old_location, character_id, _ = previous
    actor = LocationCharacter.query.filter_by(location_id=old_location, character_id=character_id).first()
    if actor:
        publish(actor)


def show_pda_window(sid, actor, item_id):
    session = (actor.location_id, actor.character_id, item_id)
    if _windows.get(sid) == session:
        return
    clear_pda_window(sid)
    _windows[sid] = session
    publish(actor)
