"""Publish sheet changes only to subscribers who still have access."""

import logging

from flask import current_app
from sqlalchemy import event
from sqlalchemy.orm import Session

from app.extensions import db, socketio
from app.services.location_visibility import emit_location_combat_state, emit_location_actor_event
from app.models import Lobby, LobbyCharacter, LocationCharacter
from app.services.character import CharacterService
from app.services.exceptions import ServiceError
from app.services.character_appearance import public_character_appearance


_subscriptions = {}
logger = logging.getLogger(__name__)


def queue_witness_sheet_update(character_id):
    db.session.info.setdefault('witness_sheet_updates', set()).add(character_id)


@event.listens_for(Session, 'after_commit')
def _publish_witness_sheet_updates(session):
    if session.in_nested_transaction():
        return
    witnesses = session.info.pop('witness_sheet_updates', ())
    if not witnesses:
        return
    # Читаем сохранённый лист в отдельной сессии: SQL внутри завершённой транзакции недоступен.
    with current_app.app_context():
        for character_id in sorted(witnesses):
            try:
                emit_character_update({'character_id': character_id, 'updates': {'data': None},
                                       'source': 'witness_human_death'})
            except Exception:
                logger.exception('Не удалось отправить обновление листа свидетеля %s', character_id)


@event.listens_for(Session, 'after_rollback')
def _clear_witness_sheet_updates(session):
    session.info.pop('witness_sheet_updates', None)


def register_subscription(sid, character_id, user_id):
    _subscriptions.setdefault(sid, {})[character_id] = user_id


def forget_subscription(sid, character_id=None):
    if character_id is None:
        _subscriptions.pop(sid, None)
        return
    subscriptions = _subscriptions.get(sid, {})
    subscriptions.pop(character_id, None)
    if not subscriptions:
        _subscriptions.pop(sid, None)


def emit_character_update(payload, *, skip_sid=None, snapshot_projector=None):
    character_id = payload['character_id']
    character = db.session.get(LobbyCharacter, character_id)
    if character is None:
        return
    if 'data' in payload.get('updates', {}):
        snapshot = character.data_snapshot()
        if snapshot_projector is not None:
            snapshot = snapshot_projector(snapshot)
        payload = {**payload, 'updates': {**payload['updates'], 'data': snapshot}}
    room = f'character_{character_id}'
    participants = list(socketio.server.manager.get_participants('/', room))
    for sid, _ in participants:
        user_id = _subscriptions.get(sid, {}).get(character_id)
        try:
            CharacterService.check_access(character, user_id)
        except ServiceError:
            socketio.server.leave_room(sid, room, namespace='/')
            forget_subscription(sid, character_id)
    socketio.emit('character_data_updated', payload, room=room, skip_sid=skip_sid)
    data = character.data if isinstance(character.data, dict) else {}
    # Изменение снаряжения переносимого тела меняет штраф носильщика.
    # Начало/окончание переноски уже отправляет оба листа в своём обработчике.
    if 'data' in payload.get('updates', {}) and payload.get('source') not in {
        'body_transport', 'body_transport_target_updated',
    }:
        carrier_id = ((data.get('health') or {}).get('combatMeta') or {}).get('transportedBy')
        carrier = db.session.get(LobbyCharacter, carrier_id) if carrier_id else None
        link = ((((carrier.data or {}).get('health') or {}).get('combatMeta') or {}).get('bodyTransport') or {}) if carrier else {}
        if carrier and carrier.lobby_id == character.lobby_id and link.get('target_character_id') == character.id:
            emit_character_update({'character_id': carrier.id, 'updates': {'data': None},
                                   'source': 'body_transport_target_updated'})
    basic = data.get('basic') if isinstance(data.get('basic'), dict) else {}
    if 'data' not in payload.get('updates', {}) or not (
        data.get('is_mutant') or basic.get('is_mutant')
    ):
        return
    health = data.get('health') if isinstance(data.get('health'), dict) else {}
    lobby = db.session.get(Lobby, character.lobby_id)
    recipients = {character.owner_id, lobby.gm_id}
    recipients.update(character.visible_to or [])
    recipients.update(character.editable_to or [])
    recipients.update(
        model.controlled_by for model in LocationCharacter.query.filter_by(character_id=character.id).all()
        if model.controlled_by
    )
    health_update = {
        'lobby_id': character.lobby_id,
        'character_id': character.id,
        'health': {'current': health.get('current'), 'max': health.get('max')},
    }
    for user_id in recipients:
        try:
            CharacterService.check_access(character, user_id)
        except ServiceError:
            continue
        socketio.emit('mutant_health_updated', health_update, room=f'user_{user_id}')


def publish_character_appearance(character, placements=None):
    if placements is None:
        placements = LocationCharacter.query.filter_by(character_id=character.id).all()
    appearance = public_character_appearance(character.data)
    for model in placements:
        if not model.gm_hidden:
            emit_location_actor_event('location_character_appearance_updated', {
                'location_id': model.location_id,
                'character_id': character.id,
                'appearance': appearance,
            }, room=f'location_{model.location_id}')
    from app.models import WorldGroup
    from app.lobbies import _serialize_world_group
    for group in WorldGroup.query.filter_by(lobby_id=character.lobby_id).all():
        if character.id in (group.member_character_ids or []):
            socketio.emit('world_group_updated', _serialize_world_group(group),
                          room=f'lobby_{character.lobby_id}')


def publish_character_save(result, updates, user_id, *, skip_sid=None):
    character = result.character
    saved_updates = {key: value for key, value in updates.items() if key not in {'_manual_fields', '_save_id', '_base_data'}}
    for key in ('data', 'visible_to', 'editable_to', 'time_active'):
        if key in saved_updates:
            saved_updates[key] = getattr(character, key)
    if 'time_active' in saved_updates:
        saved_updates['data'] = character.data
    if 'editable_to' in saved_updates:
        saved_updates['visible_to'] = character.visible_to
    emit_character_update({
        'character_id': character.id,
        'updates': saved_updates,
        'updated_by': user_id,
        'save_id': updates.get('_save_id'),
    }, skip_sid=skip_sid)
    if 'time_active' in saved_updates:
        socketio.emit('world_group_character_eligibility_updated', {}, room=f'lobby_{character.lobby_id}')
    if 'data' not in updates:
        return

    from app.services.combat import CombatService

    lobby = db.session.get(Lobby, character.lobby_id)
    for posture_update in result.posture_updates:
        emit_location_actor_event('location_character_posture_updated', posture_update,
                      room=f"location_{posture_update['location_id']}")
    placements = LocationCharacter.query.filter_by(character_id=character.id).all()
    if result.appearance_changed:
        publish_character_appearance(character, placements)
    for model in placements:
        emit_location_combat_state(CombatService.get_state(model.location_id, lobby.gm_id),
                      room=f'location_{model.location_id}')
