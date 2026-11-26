"""Очистка контактов и личной переписки текущего аккаунта КПК."""

from sqlalchemy import event, select
from sqlalchemy.orm import Session

from app.extensions import db, socketio
from app.models import LobbyCharacter, LocationObject, PdaContact, PdaContactLabel, PdaDelivery, PdaTransmission
from app.services.equipment_modifications import installed
from app.services.exceptions import ConflictError, ValidationError


@event.listens_for(Session, 'after_rollback')
def _rollback(session):
    session.info.pop('pda_wipe_updates', None)


def publish(lobby_id):
    """Оповещает носителя или наблюдателей хранилища после сохранения."""
    from app.schemas.location import LocationObjectSchema
    from app.services.character_events import emit_character_update

    updates = db.session.info.get('pda_wipe_updates', {}).pop(lobby_id, {})
    for identity in updates.get('characters', ()):
        character = db.session.get(LobbyCharacter, identity)
        if character:
            emit_character_update({'character_id': identity, 'updates': {'data': character.data_snapshot()},
                                   'source': 'pda_wipe'})
    for identity in updates.get('objects', ()):
        obj = db.session.get(LocationObject, identity)
        if obj:
            socketio.emit('location_object_updated', {'location_id': obj.location_id,
                'object': LocationObjectSchema().dump(obj)}, room=f'location_{obj.location_id}')


def validate(item):
    if not any(mod['ruleId'] == 'pda-b14' for mod in installed(item)):
        raise ValidationError('На КПК нет «Чистой записи»')
    if item.get('quantity', 1) != 1:
        raise ValidationError('Выберите один физический КПК')


def erase(lobby_id, item, *, account=None):
    from app.services import pda_devices
    from app.services.pda_identity import contact_labels_enabled

    validate(item)
    own = next((record for record in pda_devices.registry(lobby_id) if record['id'] == item.get('id')), None)
    if not own or own['ambiguous']:
        raise ConflictError('Нельзя однозначно определить очищаемый КПК')
    account = account or pda_devices.account(own)
    if not account:
        raise ValidationError('Войдите в аккаунт КПК, данные которого нужно очистить')

    if contact_labels_enabled():
        PdaContactLabel.query.filter_by(account_id=account.id).delete(synchronize_session='fetch')
    contacts = PdaContact.query.filter_by(account_id=account.id).delete(synchronize_session='fetch')
    private_ids = select(PdaTransmission.id).where(PdaTransmission.lobby_id == lobby_id,
                                                   PdaTransmission.target_login.is_not(None))
    received = PdaDelivery.query.filter(PdaDelivery.account_id == account.id,
                                        PdaDelivery.transmission_id.in_(private_ids)).delete(synchronize_session='fetch')
    sent = PdaTransmission.query.filter(PdaTransmission.lobby_id == lobby_id,
        PdaTransmission.sender_account_id == account.id, PdaTransmission.target_login.is_not(None),
        PdaTransmission.sender_hidden.is_(False)).update({PdaTransmission.sender_hidden: True}, synchronize_session='fetch')

    item['modifications'] = [mod for mod in item.get('modifications', [])
                             if not isinstance(mod, dict) or mod.get('ruleId') != 'pda-b14']
    if own['item'] is not item:
        own['item']['modifications'] = item['modifications']
    pda_devices.save(own)
    kind = 'characters' if own['character'] else 'objects'
    db.session.info.setdefault('pda_wipe_updates', {}).setdefault(lobby_id, {}).setdefault(kind, set()).add(own['owner'].id)
    return {'deleted_contacts': contacts, 'deleted_private_messages': received + sent}
