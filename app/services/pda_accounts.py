"""Регистрация и вход в КПК в пределах одного мира."""
import re
import unicodedata
from uuid import uuid4

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm.attributes import flag_modified

from app.extensions import db
from app.models import LobbyCharacter, PdaAccount, PdaAccountLogin
from app.services.character import CharacterService
from app.services.exceptions import ConflictError, NotFoundError, PermissionDenied, ValidationError
from app.services.transaction import atomic_operation


def _character(character_id, user_id, *, edit=False):
    character = db.session.get(LobbyCharacter, character_id)
    if character is None:
        raise NotFoundError('Персонаж не найден')
    CharacterService.check_access(character, user_id, edit=edit)
    return character


def _login(payload):
    login = unicodedata.normalize('NFKC', str(payload.get('login') or '')).strip()
    if not re.fullmatch(r'[\w.-]{3,32}', login, re.UNICODE):
        raise ValidationError('Логин должен содержать от 3 до 32 букв, цифр, точек, дефисов или подчёркиваний')
    return login, login.casefold()


def _password(payload):
    password = payload.get('password')
    if not isinstance(password, str) or not 6 <= len(password) <= 128:
        raise ValidationError('Пароль должен содержать от 6 до 128 символов')
    return password


def _devices(character):
    from app.services.portable_lights import walk,definition
    return [(path,item) for path,item in walk(character.data or {}) if definition(item)=='pda']


def _device(character,payload):
    if payload is None or 'item_path' not in payload:return None
    device=next((item for path,item in _devices(character) if path==payload['item_path']),None)
    if not device or payload.get('item_id') is not None and device.get('id')!=payload['item_id']:
        raise ConflictError('КПК перемещён. Откройте его заново.')
    if device.get('quantity',1)!=1:raise ValidationError('Выберите один физический КПК')
    return device


def account_for_device(character,item,*,accounts=None,legacy=None,guards=None):
    from app.services.pda_heartbeat import guard
    protection = guards.get(item.get('id')) if guards is not None else guard(character.lobby_id, item)
    if protection and (protection.status != 'attached' or protection.carrier_id != character.id):
        return None
    network=item.get('pdaNetwork') or {}
    if not isinstance(network,dict):network={}
    if 'account_id' in network:
        from app.services.pda_profiles import account_id
        identity=account_id(item)
    elif legacy is not None:identity=legacy.get(character.id)
    else:
        old=db.session.get(PdaAccountLogin,character.id);identity=old.account_id if old else None
    if type(identity) is not int:return None
    account=accounts.get(identity) if accounts is not None else db.session.get(PdaAccount,identity)
    return account if account and account.lobby_id==character.lobby_id else None


def _account(character,device):
    if device is None:device=next((item for _,item in _devices(character)),None)
    if device is not None:return account_for_device(character,device)
    old=db.session.get(PdaAccountLogin,character.id)
    return db.session.get(PdaAccount,old.account_id) if old else None


def _assign(character,device,account):
    from app.services.pda_heartbeat import bind
    if device is None and account:
        device = next((item for _, item in _devices(character)), None)
    def network(item):
        if not isinstance(item.get('pdaNetwork'),dict):item['pdaNetwork']={}
        return item['pdaNetwork']
    old=db.session.get(PdaAccountLogin,character.id)
    if device is not None:
        # Сохраняем прежний вход на остальных старых КПК до удаления общей записи.
        if old:
            for _,other in _devices(character):network(other).setdefault('account_id',old.account_id)
            db.session.delete(old)
        if not device.get('id'):device['id']=str(uuid4())
        from app.services.pda_profiles import assign
        network(device)
        assign(device,account.id if account else None)
        bind(character, device, account)
    else:
        # Совместимость прежнего API без выбора устройства.
        if account:
            if old:old.account_id=account.id
            else:db.session.add(PdaAccountLogin(character_id=character.id,account_id=account.id))
        elif old:db.session.delete(old)
        for _,other in _devices(character):network(other)['account_id']=account.id if account else None
    flag_modified(character,'data')


def account_status(character_id, user_id,payload=None, *, include_note_files=False):
    character = _character(character_id, user_id, edit=True)
    device = _device(character,payload)
    status = device_status(character,device,user_id)
    if include_note_files:
        from app.services.pda_notes import files
        status['note_files'] = files(_account(character,device)) if device and status.get('account') else []
    return status


def device_status(character,device,user_id):
    from app.services.artifact_effects import device_block_reason
    from app.services.artifact_jamming import for_character
    reason=device_block_reason(character.data or {},device,jammed_by=for_character(character) if device else None)
    if reason:return {'account':None,'unavailable':reason}
    account = _account(character,device)
    from app.services.pda_heartbeat import group_options, public as heartbeat_status
    from app.services.pda_profiles import owner_id, public
    profiles=public(device) if device else {}
    if profiles and owner_id(device) != character.id:
        profiles.pop('profiles',None)
        if owner_id(device) is None and character.lobby.gm_id == user_id:
            profiles['can_bind_profile_owner'] = True
    heartbeat = heartbeat_status(character.lobby_id, device)
    heartbeat_fields = {'heartbeat': heartbeat} if heartbeat else {}
    if not account or account.lobby_id != character.lobby_id:
        return {'account': None, **(heartbeat_fields if heartbeat and heartbeat['status'] != 'attached' else {}), **profiles}
    return {'account': {'id': account.id, 'login': account.login, 'notes': account.notes or '',
                        'group_id': account.group_id}, 'groups': group_options(character.lobby_id),
            **heartbeat_fields, **profiles}


@atomic_operation
def account_action(character_id, user_id, operation, payload):
    character = _character(character_id, user_id, edit=True)
    if not isinstance(payload,dict):raise ValidationError('Выберите действие с аккаунтом КПК')
    device=_device(character,payload)
    from app.services import pda_heartbeat
    if operation == 'bind_profile_owner':
        if character.lobby.gm_id != user_id:
            raise PermissionDenied('Владельца старого профиля назначает ГМ')
        if device is None:
            raise ValidationError('Выберите физический КПК')
        from app.services.pda_profiles import bind_legacy_owner
        bind_legacy_owner(device, character.id)
        flag_modified(character,'data')
        return device_status(character,device,user_id)
    if device is not None and operation in {'login','register','save_notes','switch_profile','move_file',
                                            'detach_heartbeat','confirm_death','recover_group','set_group','note_save','note_delete'}:
        from app.services.artifact_effects import require_device_available
        from app.services.artifact_jamming import for_character
        require_device_available(character.data or {},device,jammed_by=for_character(character))
        from app.services.portable_lights import pda_state
        power=pda_state(device)
        if not power['on'] or power['charge_percent']<=0:raise ValidationError('Включите исправный заряженный КПК')
    if operation in {'detach_heartbeat', 'confirm_death', 'recover_group', 'set_group'}:
        if device is None:
            raise ValidationError('Выберите физический КПК')
        row = pda_heartbeat.guard(character.lobby_id, device)
        if operation == 'detach_heartbeat':
            if not row or row.status != 'attached' or row.carrier_id != character.id:
                raise ValidationError('Датчик КПК уже отсоединён')
            pda_heartbeat.detach(row, character, device)
        elif operation == 'confirm_death':
            pda_heartbeat.confirm(character, device)
        elif operation == 'recover_group':
            _assign(character, device, pda_heartbeat.recover(character, device, payload.get('code')))
        else:
            account = _account(character, device)
            if not account:
                raise ValidationError('Сначала войдите в аккаунт КПК')
            group_id = payload.get('group_id')
            if group_id is not None and not any(group['id'] == group_id for group in pda_heartbeat.group_options(character.lobby_id)):
                raise ValidationError('Выберите группировку этого мира')
            account.group_id = group_id
        db.session.flush()
        return device_status(character, device, user_id)
    if device and operation in {'register','login','switch_profile'}:
        row = pda_heartbeat.guard(character.lobby_id, device)
        if row and row.status != 'attached':
            account = db.session.get(PdaAccount, row.account_id)
            if operation in {'register','login'} and (operation != 'login' or row.status == 'confirmed' and account.group_id):
                raise ValidationError('КПК заблокирован датчиком сердцебиения')
    if operation in {'switch_profile','move_file'}:
        if device is None:raise ValidationError('Выберите физический КПК')
        if operation=='switch_profile':
            from app.models import LocationCharacter,LocationCombatState
            if LocationCharacter.query.join(LocationCombatState,LocationCombatState.location_id==LocationCharacter.location_id).filter(
                    LocationCharacter.character_id==character.id,LocationCombatState.status=='active').first():
                raise ValidationError('В бою переключайте профиль действием КПК за 3 ОД')
        from app.services.pda_profiles import switch,assign_file,require_owner
        require_owner(device, character.id)
        if operation=='switch_profile':
            if not pda_heartbeat.linked(character.lobby_id, device, character.id):
                raise ValidationError('КПК заблокирован датчиком сердцебиения')
            # Материализуем старый общий вход перед первым переключением.
            current=_account(character,device)
            _assign(character,device,current)
            switch(device,payload.get('profile'))
        else:
            from app.services.portable_lights import walk
            file=next((item for _,item in walk({'inventory':{'device':device}},True)
                if item is not device and item.get('id')==payload.get('file_id')),None)
            if not file or (file.get('attributes') or {}).get('book_kind') not in {'skill','equipment'}:
                raise ValidationError('Выберите файл книги на этом КПК')
            assign_file(device,file['id'],payload.get('profile'))
        flag_modified(character,'data')
        return device_status(character,device,user_id)
    if operation == 'logout':
        _assign(character,device,None)
        db.session.flush()
        return device_status(character,device,user_id)
    if operation in {'note_save','note_delete'}:
        if device is None:
            raise ValidationError('Выберите физический КПК')
        from app.services.pda_notes import change, files

        account = _account(character, device)
        change(account, operation, payload)
        return {**device_status(character,device,user_id), 'note_files': files(account)}
    if operation == 'save_notes':
        account = _account(character,device)
        if not account or account.lobby_id != character.lobby_id:
            raise ValidationError('Сначала войдите в аккаунт КПК')
        notes = payload.get('notes') if isinstance(payload, dict) else None
        if not isinstance(notes, str) or len(notes) > 10000:
            raise ValidationError('Заметки должны содержать не более 10 000 символов')
        account.notes = notes
        return device_status(character,device,user_id)
    if operation not in {'register', 'login'} or not isinstance(payload, dict):
        raise ValidationError('Неизвестное действие с аккаунтом КПК')
    account = authenticate(character.lobby_id, operation, payload)
    if device and operation == 'login':
        row = pda_heartbeat.guard(character.lobby_id, device)
        if row and row.status != 'attached' and row.account_id != account.id:
            raise ValidationError('Введите данные заблокированного аккаунта')
    _assign(character,device,account)
    return device_status(character,device,user_id)


def authenticate(lobby_id, operation, payload):
    """Общие правила аккаунта для своего КПК и действующего сеанса доступа."""
    if operation not in {'register','login'}:raise ValidationError('Неизвестное действие с аккаунтом КПК')
    login, login_key = _login(payload)
    password = _password(payload)
    account = PdaAccount.query.filter_by(lobby_id=lobby_id, login_key=login_key).first()
    if operation == 'register':
        if account:
            raise ConflictError('Этот логин уже занят в данном мире')
        account = PdaAccount(lobby_id=lobby_id, login=login, login_key=login_key)
        account.set_password(password)
        db.session.add(account)
        try:
            db.session.flush()
        except IntegrityError as error:
            db.session.rollback()
            raise ConflictError('Этот логин уже занят в данном мире') from error
    elif not account or not account.check_password(password):
        raise ValidationError('Неверный логин или пароль', code=401)
    else:
        from app.models import PdaDeviceGuard
        for row in PdaDeviceGuard.query.filter_by(account_id=account.id).filter(
                PdaDeviceGuard.expires_at_minute.is_not(None)).all():
            row.expires_at_minute = None
    return account
