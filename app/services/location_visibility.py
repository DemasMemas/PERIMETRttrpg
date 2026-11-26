"""Выдача состояния подлокации с учётом наблюдателей конкретного игрока."""

from app.extensions import socketio
from app.models import LocationCharacter
from app.services.character_stealth import hidden_from


def _placements(location_id):
    return LocationCharacter.query.filter_by(location_id=location_id).all()


def visible_ids(placements, user_id):
    from app.services.combat import CombatService

    if not placements:
        return set()
    gm_id = placements[0].location.lobby.gm_id
    if gm_id == user_id:
        return {actor.id for actor in placements}
    controlled = [actor for actor in placements if not actor.gm_hidden
                  and CombatService._can_end_turn_for_character(actor, user_id)]
    teams = {actor.team_name.strip().casefold() for actor in controlled if actor.team_name}
    observers = [actor for actor in placements
                 if (actor in controlled or (actor.team_name or '').strip().casefold() in teams)
                 and not actor.gm_hidden
                 and CombatService._location_character_condition(actor)['state'] not in {'dead', 'critical'}]
    return {
        actor.id for actor in placements if not actor.gm_hidden and (
            not actor.stealth or actor in controlled or any(not hidden_from(actor, watcher) for watcher in observers)
        )
    }


def project_state(state, user_id, placements=None):
    if not isinstance(state, dict) or not state.get('location_id') or 'turn_order' not in state:
        return state
    characters = state.get('characters') or []
    if placements is None and not any(c.get('stealth') or c.get('gm_hidden') for c in characters):
        return state
    if placements is None:
        placements = _placements(state['location_id'])
    by_id = {actor.id: actor for actor in placements}
    gm_id = placements[0].location.lobby.gm_id if placements else None
    if gm_id == user_id:
        return state
    visible = visible_ids(placements, user_id)
    hidden_characters = {actor.character_id for actor in placements if actor.id not in visible}

    def character_view(entry):
        if not entry or entry.get('location_character_id') not in visible:
            return None
        actor = by_id.get(entry.get('location_character_id'))
        if actor and actor.character and user_id not in {actor.character.owner_id, actor.controlled_by}:
            entry = {key: value for key, value in entry.items() if key != 'stealth'}
        return entry

    current = character_view(state.get('current_character'))
    current_id = current.get('location_character_id') if current else None
    order = [identity for identity in state['turn_order'] if identity in visible]
    concealed = {actor.id for actor in placements if actor.id not in visible and actor.stealth and not actor.gm_hidden}
    concealed_names = {entry['location_character_id']: entry.get('name') or 'Участник'
                       for entry in characters if entry.get('location_character_id') in concealed}
    personal = {actor.id for actor in placements
                if actor.character and user_id in {actor.controlled_by, actor.character.owner_id}}
    discovered = [
        {'character_id': actor.character_id, 'x': actor.pos_x, 'y': actor.pos_y,
         'level': actor.floor_level or 0}
        for actor in placements if actor.id in visible and actor.stealth and
        personal.intersection(actor.stealth.get('revealed', []))
    ]
    heard_stealth_positions = []
    heard_landings = []
    memory = []
    listeners = sorted(map(str, personal))
    for actor in placements:
        if actor.stealth and not actor.gm_hidden:
            if actor.id in concealed:
                origins = actor.stealth.get('located_by_sound', {})
                if heard := next((origins[identity] for identity in listeners if identity in origins), None):
                    if heard not in heard_stealth_positions:
                        heard_stealth_positions.append(heard)
            landings = actor.stealth.get('landing_sounds', {})
            if landing := next((landings[identity] for identity in listeners if identity in landings), None):
                if landing not in heard_landings:
                    heard_landings.append(landing)
        if actor.id not in concealed:
            continue
        snapshots = actor.stealth.get('last_seen', {})
        last_seen = next((snapshots[str(identity)] for identity in sorted(personal) if str(identity) in snapshots), None)
        if last_seen:
            memory.append(last_seen)
    pending_explosives = []
    for event in state.get('pending_explosives', []):
        view = dict(event)
        if view.get('actor_id') not in visible:
            view.pop('actor_id', None)
        profile = view.get('profile') or {}
        if profile.get('source_character_id') in hidden_characters:
            view['profile'] = {key: value for key, value in profile.items() if key != 'source_character_id'}
        for key in ('gm_choices', 'remaining_actor_ids', 'excluded_actor_ids', 'redirect_refused_actor_ids'):
            if key in view:
                view[key] = [identity for identity in view[key] if identity in visible]
        view['awaiting_gm'] = bool(event.get('gm_choices'))
        pending_explosives.append(view)
    return {
        **state,
        'characters': [view for entry in characters if (view := character_view(entry))],
        'turn_order': order,
        'initiative_entries': [
            {'location_character_id': identity} if identity in visible else {'name': concealed_names[identity]}
            for identity in dict.fromkeys(state['turn_order']) if identity in visible or identity in concealed_names
        ],
        'turn_index': order.index(current_id) if current_id in order else 0,
        'current_character': current,
        'current_location_character_id': current_id,
        'current_turn_name': concealed_names.get(state.get('current_location_character_id')),
        'available_actions': state.get('available_actions', []) if current else [],
        'reaction': {key: value if value in visible else None for key, value in (state.get('reaction') or {}).items()},
        'pending_explosives': pending_explosives,
        'area_effects': [dict(area, source_character_id=None) if area.get('source_character_id') in hidden_characters
                         else area for area in state.get('area_effects', [])],
        'artifact_clouds': [cloud for cloud in state.get('artifact_clouds', [])
                            if cloud.get('character_id') not in hidden_characters],
        'discovered_stealth_positions': discovered,
        'heard_stealth_positions': heard_stealth_positions,
        'heard_landings': heard_landings,
        'stealth_memory': memory,
    }


def project_attack(attack, full_state, player_state):
    if not isinstance(attack, dict) or not player_state or player_state is full_state:
        return attack
    known = {entry['character_id'] for entry in player_state.get('characters', [])}
    hidden = {entry['character_id'] for entry in full_state.get('characters', [])} - known
    if not hidden:
        return attack
    view = dict(hide_cover_continuations(attack, hidden))
    if 'noise_targets' in attack:
        view['noise_targets'] = [row for row in attack['noise_targets'] if row.get('character_id') not in hidden]
    if attack.get('blind_position'):
        view['results'] = [dict(row, target_character_id=None, target_name='Необнаруженная цель')
                           if row.get('target_character_id') in hidden else row
                           for row in view.get('results') or []]
    return view


def hide_cover_continuations(attack, identities=None):
    rows = []
    redacted = False
    for row in attack.get('results') or []:
        behind = row.get('target_behind_cover_id')
        if behind is not None and (identities is None or behind in identities):
            row = {key: value for key, value in row.items() if not key.startswith('target_behind_cover_')}
            row.update(damage=0, combined_damage=0)
            redacted = True
        rows.append(row)
    if not redacted:
        return attack
    return {**attack, 'results':rows, 'damage_total':sum(row.get('combined_damage', row.get('damage', 0)) for row in rows)}


def _subscribers(room):
    from app.sockets.auth import sid_to_user
    if not socketio.server:
        return
    for sid, _ in socketio.server.manager.get_participants('/', room):
        if (user_id := sid_to_user.get(sid)) is not None:
            yield sid, user_id


def emit_location_combat_state(state, *, room):
    if not state:
        return
    if not any(c.get('stealth') or c.get('gm_hidden') for c in state.get('characters') or []):
        socketio.emit('combat_state_updated', state, room=room)
        return
    placements = _placements(state['location_id'])
    for sid, user_id in _subscribers(room):
        socketio.emit('combat_state_updated', project_state(state, user_id, placements), room=sid)


def emit_location_actor_event(event, payload, *, room, protect_path=False):
    location_id = payload.get('location_id') or int(room.rsplit('_', 1)[1])
    actor = LocationCharacter.query.filter_by(
        location_id=location_id, character_id=payload.get('character_id'),
    ).order_by(LocationCharacter.id.desc()).first()
    if not actor or not (actor.stealth or actor.gm_hidden or protect_path):
        socketio.emit(event, payload, room=room)
        return
    placements = _placements(location_id)
    for sid, user_id in _subscribers(room):
        if actor.id in visible_ids(placements, user_id):
            visible_payload = payload
            if user_id not in {actor.location.lobby.gm_id, actor.character.owner_id, actor.controlled_by}:
                private = {'stealth', 'path', 'fall', 'slip_checks'} if protect_path else {'stealth'}
                visible_payload = {key: value for key, value in payload.items() if key not in private}
            socketio.emit(event, visible_payload, room=sid)
