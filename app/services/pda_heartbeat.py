"""Датчик сердцебиения, защищённый вход и восстановление аккаунта КПК."""

from secrets import compare_digest, token_hex

from sqlalchemy import event, inspect, or_, select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from app.extensions import db
from app.models import (Lobby, LobbyCharacter, PdaAccount, PdaAccountLogin, PdaContact, PdaContactLabel,
                        PdaDelivery, PdaDeviceGuard, PdaTransmission, PdaTransmissionIdentity, WorldFactionConfig)
from app.services.exceptions import ValidationError


WEEK_MINUTES = 7 * 24 * 60


def guard(lobby_id, item):
    identity = (item or {}).get('id')
    return db.session.get(PdaDeviceGuard, (lobby_id, identity)) if isinstance(identity, str) else None


def now(lobby):
    return (lobby.game_day or 1) * 1440 + (lobby.game_time_minutes or 0)


def _dead(character):
    from app.services.combat import CombatService

    return CombatService._character_condition(character.data or {})['state'] == 'dead'


def linked(lobby_id, item, carrier_id):
    row = guard(lobby_id, item)
    return row is None or row.status == 'attached' and row.carrier_id == carrier_id


def public(lobby_id, item):
    row = guard(lobby_id, item)
    if not row:
        return None
    if row.status == 'attached':
        return {'status': 'attached'}
    account = db.session.get(PdaAccount, row.account_id)
    if not account:
        return None
    return {'status': row.status, 'group_recovery': row.status == 'confirmed' and bool(account.group_id),
            'expires_at_minute': row.expires_at_minute}


def bind(character, item, account):
    if not item or not item.get('id'):
        return
    row = guard(character.lobby_id, item)
    if not account:
        if row and row.status == 'attached' and row.carrier_id == character.id:
            db.session.delete(row)
        return
    if _dead(character):
        raise ValidationError('Носитель мёртв. Переложите КПК, чтобы войти в аккаунт')
    if row is None:
        row = PdaDeviceGuard(lobby_id=character.lobby_id, device_id=item['id'])
        db.session.add(row)
    row.account_id, row.carrier_id, row.status = account.id, character.id, 'attached'
    row.expires_at_minute = None
    for pending in PdaDeviceGuard.query.filter_by(account_id=account.id).filter(
            PdaDeviceGuard.expires_at_minute.is_not(None)).all():
        pending.expires_at_minute = None


def detach(row, character=None, item=None):
    from app.services.pda_access import _queue

    row.status, row.carrier_id = 'detached', None
    _queue(row.lobby_id)
    if character is None or item is None:
        return
    from app.services.pda_profiles import assign

    profile_accounts = (item.get('pdaNetwork') or {}).get('profile_accounts')
    if isinstance(profile_accounts, dict):
        profile_accounts.clear()
    assign(item, None)
    flag_modified(character, 'data')


def group_options(lobby_id):
    config = db.session.get(WorldFactionConfig, lobby_id)
    return [{'id': entry['id'], 'name': entry['name']} for entry in (config.groups or [])] if config else []


def sync_codes(config):
    current = config.pda_recovery_codes or {}
    used = set(current.values())
    codes = {}
    for entry in config.groups or []:
        group_id = entry['id']
        code = current.get(group_id)
        if not code:
            code = token_hex(6)
            while code in used:
                code = token_hex(6)
            used.add(code)
        codes[group_id] = code
    if codes != current:
        config.pda_recovery_codes = codes


def confirm(character, item):
    row = guard(character.lobby_id, item)
    if not row or row.status != 'detached':
        raise ValidationError('КПК не ожидает признания владельца мёртвым')
    account = db.session.get(PdaAccount, row.account_id)
    if not account:
        raise ValidationError('Аккаунт КПК уже удалён')
    row.status = 'confirmed'
    if not account.group_id:
        row.expires_at_minute = now(character.lobby) + WEEK_MINUTES
    from app.services.pda_access import _queue, invalidate_connections

    invalidate_connections(character.lobby_id)
    _queue(character.lobby_id)


def recover(character, item, code):
    row = guard(character.lobby_id, item)
    account = db.session.get(PdaAccount, row.account_id) if row and row.status == 'confirmed' else None
    config = db.session.get(WorldFactionConfig, character.lobby_id)
    expected = (config.pda_recovery_codes or {}).get(account.group_id) if config and account and account.group_id else None
    if not expected or not isinstance(code, str) or not code.strip().isascii() or not compare_digest(expected, code.strip().lower()):
        raise ValidationError('Код не подходит к группировке заблокированного аккаунта')
    return account


def access_blocked(lobby_id, item, account=None):
    row = guard(lobby_id, item)
    if row is not None and row.status == 'confirmed':
        return True
    identity = account.id if account else row.account_id if row else None
    return identity is not None and PdaDeviceGuard.query.filter_by(
        lobby_id=lobby_id, account_id=identity, status='confirmed').first() is not None


def _expire(session, lobby):
    accounts = set(session.scalars(select(PdaDeviceGuard.account_id).where(
        PdaDeviceGuard.lobby_id == lobby.id, PdaDeviceGuard.expires_at_minute <= now(lobby))))
    if not accounts:
        return
    sent = select(PdaTransmission.id).where(PdaTransmission.sender_account_id.in_(accounts))
    session.query(PdaTransmissionIdentity).filter(PdaTransmissionIdentity.transmission_id.in_(sent)).delete(synchronize_session=False)
    session.query(PdaDelivery).filter(or_(PdaDelivery.account_id.in_(accounts),
                                         PdaDelivery.transmission_id.in_(sent))).delete(synchronize_session=False)
    session.query(PdaTransmission).filter(PdaTransmission.sender_account_id.in_(accounts)).delete(synchronize_session=False)
    for model in (PdaContactLabel, PdaContact):
        session.query(model).filter(or_(model.account_id.in_(accounts),
                                       model.target_account_id.in_(accounts))).delete(synchronize_session=False)
    session.query(PdaDeviceGuard).filter(PdaDeviceGuard.account_id.in_(accounts)).delete(synchronize_session='fetch')
    session.query(PdaAccountLogin).filter(PdaAccountLogin.account_id.in_(accounts)).delete(synchronize_session='fetch')
    session.query(PdaAccount).filter(PdaAccount.id.in_(accounts)).delete(synchronize_session='fetch')
    from app.services.pda_access import _queue

    _queue(lobby.id)


@event.listens_for(Session, 'before_flush')
def reconcile(session, flush_context, instances):
    from app.services.portable_lights import definition, walk
    from app.services.pda_profiles import account_id

    carriers = {row.id: row for row in session.dirty | session.deleted
                if isinstance(row, LobbyCharacter) and (row in session.deleted or inspect(row).attrs.data.history.has_changes())}
    clocks = [row for row in session.dirty if isinstance(row, Lobby)
              and any(inspect(row).attrs[key].history.has_changes() for key in ('game_day', 'game_time_minutes'))]
    if not carriers and not clocks:
        return
    with session.no_autoflush:
        if carriers:
            rows = session.scalars(select(PdaDeviceGuard).where(
                PdaDeviceGuard.carrier_id.in_(carriers), PdaDeviceGuard.status == 'attached')).all()
            devices = {}
            for row in rows:
                if row in session.deleted or row.status != 'attached':
                    continue
                character = carriers[row.carrier_id]
                if character.id not in devices:
                    devices[character.id] = {} if character in session.deleted else {
                        item.get('id'): item for _, item in walk(character.data or {}) if definition(item) == 'pda'}
                item = devices[character.id].get(row.device_id)
                if not item or _dead(character):
                    detach(row, character, item)
                elif (active_id := account_id(item)) and active_id != row.account_id:
                    row.account_id = active_id
        for lobby in clocks:
            _expire(session, lobby)
