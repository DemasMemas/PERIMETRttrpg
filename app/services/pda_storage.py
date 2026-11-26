"""Локальные файлы конкретного КПК с доступом через его носителя."""

from base64 import b64decode, b64encode
from binascii import Error as Base64Error
from uuid import UUID

from app.constants import CHUNK_SIZE
from app.extensions import db
from app.models import LobbyCharacter, LocationCharacter, PdaStorageEntry
from app.services.exceptions import NotFoundError, ValidationError
from app.services.pda_accounts import _character, _device
from app.services.pda_heartbeat import linked, now
from app.services.transaction import atomic_operation


PHOTO_LIMIT = 12
MARK_LIMIT = 48
PHOTO_BYTES = 280_000


def _select(character_id, user_id, payload, *, write=False):
    character = _character(character_id, user_id, edit=True)
    if write:
        character = db.session.get(LobbyCharacter, character_id, with_for_update=True, populate_existing=True)
        from app.services.combat import CombatService
        if CombatService._character_condition(character.data or {})['state'] != 'active':
            raise ValidationError('Персонаж не может использовать КПК')
    device = _device(character, payload)
    if not device or not isinstance(device.get('id'), str) or payload.get('item_id') != device['id']:
        raise ValidationError('Выберите физический КПК')
    from app.services.portable_lights import pda_state
    power = pda_state(device)
    if not power['on'] or power['charge_percent'] <= 0:
        raise ValidationError('Включите исправный заряженный КПК')
    if not linked(character.lobby_id, device, character.id):
        raise ValidationError('КПК заблокирован датчиком сердцебиения')
    return character, device['id']


def _entries(character, device_id):
    return PdaStorageEntry.query.filter_by(lobby_id=character.lobby_id, device_id=device_id)


def _public(entry):
    return {'id': entry.id, 'title': entry.title, 'game_minute': entry.game_minute, 'x': entry.x, 'y': entry.y}


def _identity(value):
    if not isinstance(value, str) or len(value) != 36:
        raise ValidationError('Выберите сохранённую запись')
    try:
        return str(UUID(value))
    except ValueError as exc:
        raise ValidationError('Выберите сохранённую запись') from exc


def _map_size(lobby):
    return {'width': lobby.chunks_width * CHUNK_SIZE, 'height': lobby.chunks_height * CHUNK_SIZE}


def snapshot(character_id, user_id, payload):
    character, device_id = _select(character_id, user_id, payload)
    query = _entries(character, device_id)
    if payload.get('photo_id') is not None:
        photo = query.filter_by(id=_identity(payload['photo_id']), kind='photo').first()
        if photo is None:
            raise NotFoundError('Снимок не найден')
        return {'photo': {**_public(photo), 'image': b64encode(photo.image).decode('ascii')}}
    entries = query.order_by(PdaStorageEntry.game_minute.desc(), PdaStorageEntry.id).all()
    return {'photos': [_public(entry) for entry in entries if entry.kind == 'photo'],
            'marks': [_public(entry) for entry in entries if entry.kind == 'mark'],
            'map': _map_size(character.lobby)}


@atomic_operation
def operate(character_id, user_id, payload):
    if not isinstance(payload, dict):
        raise ValidationError('Выберите действие КПК')
    character, device_id = _select(character_id, user_id, payload, write=True)
    identity = _identity(payload.get('entry_id'))
    query = _entries(character, device_id)
    prior = query.filter_by(id=identity).first()
    operation = payload.get('operation')
    if operation == 'delete':
        if prior is not None:
            db.session.delete(prior)
        return {'id': identity}
    if operation not in {'photo','mark'}:
        raise ValidationError('Выберите действие КПК')
    if prior:
        if prior.kind != operation:
            raise ValidationError('Запись уже существует')
        return _public(prior)
    limit = PHOTO_LIMIT if operation == 'photo' else MARK_LIMIT
    if query.filter_by(kind=operation).count() >= limit:
        raise ValidationError('Память заполнена. Удалите одну из сохранённых записей.')
    entry = PdaStorageEntry(lobby_id=character.lobby_id, device_id=device_id, id=identity,
                            kind=operation, game_minute=now(character.lobby))
    if operation == 'photo':
        location_id = payload.get('location_id')
        placement = LocationCharacter.query.filter_by(character_id=character.id, location_id=location_id).first() if type(location_id) is int else None
        if not placement or placement.location.lobby_id != character.lobby_id:
            raise ValidationError('Снимок можно сделать только на подлокации персонажа')
        encoded = payload.get('image')
        if not isinstance(encoded, str) or len(encoded) > (PHOTO_BYTES + 2) // 3 * 4:
            raise ValidationError('Снимок слишком большой')
        try:
            image = b64decode(encoded, validate=True)
        except (Base64Error, ValueError) as exc:
            raise ValidationError('Некорректный снимок') from exc
        if not image.startswith(b'\xff\xd8\xff') or not image.endswith(b'\xff\xd9') or len(image) > PHOTO_BYTES:
            raise ValidationError('Некорректный снимок JPEG')
        entry.title, entry.image = placement.location.name[:80], image
    else:
        x, y = payload.get('x'), payload.get('y')
        bounds = _map_size(character.lobby)
        if (type(x) is not int or type(y) is not int or not (0 <= x < bounds['width'] and 0 <= y < bounds['height'])):
            raise ValidationError('Координаты должны быть внутри сетки карты')
        title = payload.get('title', '')
        if not isinstance(title, str) or len(title.strip()) > 80:
            raise ValidationError('Название метки должно быть не длиннее 80 символов')
        entry.x, entry.y, entry.title = x, y, title.strip() or f'Метка {x}, {y}'
    db.session.add(entry)
    return _public(entry)
