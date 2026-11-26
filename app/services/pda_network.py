"""Направленная радиосвязь физических КПК и контакты аккаунта внутри мира."""
import hashlib
import json
import math
import unicodedata
from copy import deepcopy
from datetime import timezone

from sqlalchemy import inspect,or_,select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm.attributes import flag_modified
from app.extensions import db
from app.models import LobbyCharacter,LocationCharacter,WorldGroup,PdaAccount,PdaAccountLogin,PdaContact,PdaTransmission,PdaDelivery
from app.services.character import CharacterService
from app.services.equipment_modifications import installed
from app.services.portable_lights import walk,definition,pda_state
from app.services.transaction import atomic_operation
from app.services.exceptions import ValidationError,ConflictError,NotFoundError
from app.services.world_travel_events import TILE_METERS

BASE_RANGE=300
ENHANCED_RANGE=1000
JAMMER_RANGE=25


def enabled():
    connection=inspect(db.session.connection())
    return all(connection.has_table(name) for name in ('pda_contacts','pda_transmissions','pda_deliveries'))


def mods(item):return {entry['ruleId'] for entry in installed(item)}


def signal_id(character,path,item):
    return hashlib.sha256(json.dumps([character.lobby_id,character.id,item.get('id') or path],ensure_ascii=False).encode()).hexdigest()


def _position(character,location_id,groups,all_models):
    models=[model for model in all_models if model.character_id==character.id]
    local=next((model for model in models if model.location_id==location_id),None) if location_id else None
    group=next((group for group in groups
        if character.id in {int(value) for value in group.member_character_ids or [] if str(value).isdigit()}),None)
    if not local and group:return {'world_x':(group.tile_x+.5)*TILE_METERS,'world_y':(group.tile_y+.5)*TILE_METERS,
        'tile_x':group.tile_x,'tile_y':group.tile_y,'height':0,'location_id':None,'group_id':group.id}
    local=local or (models[0] if models else None)
    if not local:return None
    from app.services.location_navigation import ground
    location=local.location
    return {'world_x':(location.world_tile_x+.5)*TILE_METERS-location.grid_width/2+local.pos_x+.5,
        'world_y':(location.world_tile_z+.5)*TILE_METERS-location.grid_height/2+local.pos_y+.5,
        'height':ground(location,local.pos_x,local.pos_y)+(local.floor_level or 0)*2.4,
        'tile_x':location.world_tile_x,'tile_y':location.world_tile_z,
        'location_id':local.location_id,'x':local.pos_x,'y':local.pos_y,'level':local.floor_level or 0}


def distance(first,last):
    vertical=first['height']-last['height'] if first['location_id'] and first['location_id']==last['location_id'] else 0
    return math.sqrt((first['world_x']-last['world_x'])**2+(first['world_y']-last['world_y'])**2+vertical**2)


def registry(lobby_id,location_id=None):
    from app.services.artifact_jamming import for_position, position_sources
    sessions={row.character_id:account.id for row,account in db.session.query(PdaAccountLogin,PdaAccount).join(
        PdaAccount,PdaAccount.id==PdaAccountLogin.account_id).join(LobbyCharacter,LobbyCharacter.id==PdaAccountLogin.character_id).filter(LobbyCharacter.lobby_id==lobby_id).all()}
    accounts={account.id:account for account in PdaAccount.query.filter_by(lobby_id=lobby_id).all()}
    from app.models import PdaDeviceGuard
    guards = {row.device_id: row for row in PdaDeviceGuard.query.filter_by(lobby_id=lobby_id)}
    from app.services.pda_accounts import account_for_device
    groups=WorldGroup.query.filter_by(lobby_id=lobby_id).order_by(WorldGroup.id).all()
    all_models=LocationCharacter.query.join(LobbyCharacter,LobbyCharacter.id==LocationCharacter.character_id).filter(
        LobbyCharacter.lobby_id==lobby_id).order_by(LocationCharacter.last_action.desc(),LocationCharacter.id.desc()).all()
    people=LobbyCharacter.query.filter_by(lobby_id=lobby_id).all()
    def position_of(character):return _position(character,location_id,groups,all_models)
    jammers=position_sources(people,position_of)
    result=[]
    for character in people:
        devices=[(path,item) for path,item in walk(character.data or {}) if definition(item)=='pda'
            and item.get('quantity',1)==1 and pda_state(item)['on'] and pda_state(item)['charge_percent']>0]
        if not devices:continue
        position=position_of(character)
        if not position:continue
        for path,item in devices:
            account=account_for_device(character,item,accounts=accounts,legacy=sessions,guards=guards)
            rules=mods(item)
            result.append({'character':character,'item':item,'path':path,'position':position,'account':account,
                'signal_id':signal_id(character,path,item),'mods':rules,
                'jammed_by':for_position(position,jammers),
                'range':ENHANCED_RANGE if 'pda-b10' in rules else BASE_RANGE})
    return result


def blocked(device,devices):
    from app.services.artifact_effects import device_block_reason
    character=device.get('character')
    reason=device_block_reason(getattr(character,'data',None) or {},device.get('item'),jammed_by=device.get('jammed_by'))
    if reason:return reason
    if 'pda-b5' in device['mods']:return None
    weather=device['character'].lobby.weather_settings or {}
    from app.services.weather_rules import profile
    if (weather.get('emission') or {}).get('enabled') or profile(weather)['storm']:return 'Сигнал подавлен погодой'
    if any('pda-b16' in peer['mods'] and (peer['item'].get('pdaNetwork') or {}).get('jammer_on')
            and not device_block_reason(getattr(peer.get('character'),'data',None) or {},peer['item'],jammed_by=peer.get('jammed_by'))
            and distance(device['position'],peer['position'])<=JAMMER_RANGE+1e-7 for peer in devices):return 'Сигнал подавлен глушилкой'
    return None


def reaches(source,target,devices):
    return not blocked(source,devices) and not blocked(target,devices) and distance(source['position'],target['position'])<=source['range']+1e-7


def _source(character_id,user_id,payload,edit=False):
    if not enabled():raise ValidationError('Сеть КПК пока недоступна. Обновите сервер.')
    character=db.session.get(LobbyCharacter,character_id)
    if not character:raise NotFoundError('Персонаж не найден')
    CharacterService.check_access(character,user_id,edit=True)
    if edit:
        from app.services.combat import CombatService
        if CombatService._character_condition(character.data or {})['state']!='active':raise ValidationError('Персонаж не может использовать КПК')
    if not isinstance(payload,dict):raise ValidationError('Выберите КПК')
    path=payload.get('item_path')
    if not isinstance(path,list) or not path or any(type(part) not in {str,int} for part in path):raise ValidationError('Выберите КПК')
    item=next((item for current,item in walk(character.data or {}) if current==path and definition(item)=='pda'),None)
    if not item or item.get('id')!=payload.get('item_id'):raise ConflictError('КПК перемещён')
    if item.get('quantity',1)!=1:raise ValidationError('Разделите стопку КПК')
    power=pda_state(item)
    if not power['on'] or power['charge_percent']<=0:raise ValidationError('Для связи нужен включённый исправный КПК с зарядом')
    location_id=payload.get('location_id')
    if location_id is not None and type(location_id) is not int:raise ValidationError('Некорректная подлокация')
    if location_id is not None and not LocationCharacter.query.filter_by(location_id=location_id,character_id=character.id).first():
        raise ValidationError('Персонаж отсутствует на этой подлокации')
    devices=registry(character.lobby_id,location_id)
    source=next((entry for entry in devices if entry['signal_id']==signal_id(character,path,item)),None)
    if not source:raise ValidationError('Нет положения персонажа на карте')
    if source.get('jammed_by'):
        from app.services.artifact_effects import require_device_available
        require_device_available(character.data or {},item,jammed_by=source['jammed_by'])
    return character,item,source,devices


def _account(source):
    account=source['account']
    if not account:raise ValidationError('Войдите в аккаунт КПК')
    return account


def _signals(source,devices):
    from app.services.pda_identity import display
    character=source['character']
    account=source['account'];contacts=PdaContact.query.filter_by(account_id=account.id).all() if account else []
    friends={contact.target_account_id for contact in contacts if contact.friendly}
    signals=[]
    for peer in devices:
        if peer['character'].id==character.id or 'pda-b9' in peer['mods'] or not reaches(peer,source,devices):continue
        peer_account=peer['account'];entry={'signal_id':peer['signal_id'],'login':display(peer['item'],peer_account),
            'account_id':peer_account.id if peer_account else None,'friendly':bool(peer_account and peer_account.id in friends),
            'can_send':reaches(source,peer,devices),'can_receive':True}
        if 'pda-b2' in source['mods']:
            position=peer['position']
            entry['position']=({key:position[key] for key in ('location_id','x','y','level')} if position['location_id']
                else {'tile_x':position['tile_x'],'tile_y':position['tile_y']})
        signals.append(entry)
    return signals


def proximity(character_id,user_id,location_id=None,lobby_id=None):
    character=db.session.get(LobbyCharacter,character_id)
    if not character:raise NotFoundError('Персонаж не найден')
    CharacterService.check_access(character,user_id,edit=True)
    if lobby_id is not None and character.lobby_id!=lobby_id:raise NotFoundError('Персонаж находится в другом мире')
    if location_id is not None and not LocationCharacter.query.filter_by(character_id=character_id,location_id=location_id).first():
        raise ValidationError('Персонаж отсутствует на подлокации')
    if not enabled() or not any(definition(item)=='pda' and 'pda-b8' in mods(item) and pda_state(item)['on'] and pda_state(item)['charge_percent']>0
            for _,item in walk(character.data or {})):return {'devices':[]}
    devices=registry(character.lobby_id,location_id);result=[]
    for source in devices:
        if source['character'].id!=character_id or 'pda-b8' not in source['mods']:continue
        result.append({'id':source['signal_id'],'name':source['item'].get('name') or 'КПК',
            'sound':(source['item'].get('pdaNetwork') or {}).get('proximity_sound',True),
            'signals':[{'id':signal['signal_id'],'login':signal['login']} for signal in _signals(source,devices) if not signal['friendly']]})
    return {'devices':result}


def snapshot(character_id,user_id,payload):
    character,item,source,devices=_source(character_id,user_id,payload)
    return snapshot_source(source,devices,contact_id=payload.get('contact_id'))


def snapshot_source(source,devices,*,masked_account=False,contact_id=None):
    from app.services.pda_instruments import readings
    from app.services.pda_identity import history,settings,display,contact_labels
    from app.services.pda_notes import files as note_files
    character=source['character'];item=source['item']
    account=source['account'];contacts=PdaContact.query.filter_by(account_id=account.id).all() if account else []
    signals=_signals(source,devices)
    messages=[]
    if contact_id is not None and not any(contact.target_account_id == contact_id for contact in contacts):
        raise NotFoundError('Контакт больше не сохранён')
    if account:
        delivered=select(PdaDelivery.transmission_id).where(PdaDelivery.account_id==account.id)
        outgoing=(PdaTransmission.sender_account_id == account.id) & PdaTransmission.sender_hidden.is_(False)
        incoming=PdaTransmission.id.in_(delivered)
        rows=PdaTransmission.query.filter(PdaTransmission.lobby_id==character.lobby_id)
        if contact_id is not None:
            peer_delivered = select(PdaDelivery.transmission_id).where(PdaDelivery.account_id == contact_id)
            outgoing &= PdaTransmission.id.in_(peer_delivered)
            incoming &= PdaTransmission.sender_account_id == contact_id
            rows = rows.filter(PdaTransmission.target_login.is_not(None))
        rows=rows.filter(or_(outgoing, incoming)).order_by(
                PdaTransmission.created_at.desc(),PdaTransmission.id.desc()).limit(100).all()
        names=history([row.id for row in rows])
        for row in reversed(rows):
            if row.sender_account_id!=account.id and account.id not in row.recipient_account_ids:continue
            sender=db.session.get(PdaAccount,row.sender_account_id)
            identity=names.get(row.id,{})
            recipient=identity.get('recipient') or row.target_login
            if masked_account and recipient==account.login:recipient=display(item,account)
            messages.append({'id':row.id,'sender':identity.get('sender',sender.login if sender else 'Удалённый аккаунт'),'text':row.text,'game_time':row.game_time,
                'sent_at':row.created_at.replace(tzinfo=timezone.utc).timestamp(),
                'outgoing':row.sender_account_id==account.id,'recipient':recipient,
                **({'note':row.note_attachment} if row.note_attachment else {})})
    saved=[]
    labels=contact_labels(account.id) if account else {}
    for contact in contacts:
        target=db.session.get(PdaAccount,contact.target_account_id)
        if not target or target.lobby_id!=character.lobby_id:continue
        label=labels.get(target.id)
        signal=next((signal for signal in signals if label and signal['signal_id']==label['signal_id']),None)
        name=signal['login'] if signal else label['name'] if label else target.login
        saved.append({'account_id':target.id,'login':name,'friendly':contact.friendly,
            'can_send':any(peer['account'] and peer['account'].id==target.id and 'pda-b9' not in peer['mods'] and reaches(source,peer,devices) for peer in devices)})
    if contact_id is None:
        messages.extend(deepcopy((item.get('pdaNetwork') or {}).get('spam_messages') or []))
    messages.sort(key=lambda message:message.get('sent_at',0))
    return {'instruments':readings(source),'account':{'id':account.id,'login':display(item,account) if masked_account else account.login} if account else None,'source':{'signal_id':source['signal_id'],
        **settings(source),'character_revision':getattr(character,'revision',None),'has_spam':'pda-b17' in source['mods'],
        'spam_remaining':int(((item.get('pdaNetwork') or {}).get('spam_job') or {}).get('remaining',0)),
        'transmit_range':source['range'],'blocked':blocked(source,devices),'jammer_on':bool((item.get('pdaNetwork') or {}).get('jammer_on')),
        'has_jammer':'pda-b16' in source['mods'],'has_proximity':'pda-b8' in source['mods'],
        'proximity_sound':(item.get('pdaNetwork') or {}).get('proximity_sound',True)},'signals':signals,'contacts':saved,
        'note_files':note_files(account, metadata_only=True),'messages':messages[-100:]}


@atomic_operation
def operate(character_id,user_id,payload):
    character,item,source,devices=_source(character_id,user_id,payload,edit=True)
    operation=payload.get('operation')
    if operation=='sender_name':
        revision=character.revision
        result=operate_source(source,devices,payload);cost=0
        if not result['replayed']:
            if payload.get('character_revision')!=revision:raise ConflictError('Лист изменился')
            if result['changed']:
                from app.services.pda_action_cost import charge
                cost=charge(character,user_id,item.get('id'),payload,result,'Замена имени')
        return character,{**result,'action_points':cost}
    if operation=='spam':
        revision=character.revision
        result=operate_source(source,devices,payload)
        cost=0
        if not result['replayed']:
            if payload.get('character_revision')!=revision:raise ConflictError('Лист изменился')
            from app.services.pda_spam import charge_start
            cost=charge_start(character,user_id,item.get('id'),payload,result)
        return character,{**result,'action_points':cost}
    if operation=='proximity_sound':
        if 'pda-b8' not in source['mods']:raise ValidationError('На КПК нет детектора приближения')
        if type(payload.get('enabled')) is not bool:raise ValidationError('Выберите состояние звукового сигнала')
        if (item.get('pdaNetwork') or {}).get('proximity_sound',True)!=payload['enabled']:
            if payload.get('character_revision')!=character.revision:raise ConflictError('Лист изменился')
            item.setdefault('pdaNetwork',{})['proximity_sound']=payload['enabled'];flag_modified(character,'data')
        return character,{'operation':operation}
    elif operation=='jammer':
        if 'pda-b16' not in source['mods']:raise ValidationError('На КПК нет глушилки')
        if type(payload.get('enabled')) is not bool:raise ValidationError('Выберите состояние глушилки')
        from app.services.portable_lights import operate as use_device
        character,actor,result=use_device(character_id,user_id,{'operation':'pda_jammer','path':payload['item_path'],
            'source_id':payload.get('item_id'),'character_revision':payload.get('character_revision'),'enabled':payload['enabled']})
        return character,result
    return character,operate_source(source,devices,payload)


def operate_source(source,devices,payload):
    character=source['character'];operation=payload.get('operation')
    if operation=='sender_name':
        from app.services.pda_identity import change
        return change(source,payload)
    if operation=='spam':
        from app.services.pda_spam import start
        return start(source,devices,payload)
    if operation=='contact':
        from app.services.pda_identity import save_contact_label
        account=_account(source);by_id='target_account_id' in payload
        if by_id:
            if type(payload['target_account_id']) is not int:raise ValidationError('Выберите аккаунт контакта')
            target=PdaAccount.query.filter_by(lobby_id=character.lobby_id,id=payload['target_account_id']).first()
        else:
            login=unicodedata.normalize('NFKC',str(payload.get('login') or '')).strip().casefold()
            target=PdaAccount.query.filter_by(lobby_id=character.lobby_id,login_key=login).first()
        if not target:raise NotFoundError('Аккаунт в этом мире не найден')
        if target.id==account.id:raise ValidationError('Это ваш аккаунт')
        if type(payload.get('friendly',True)) is not bool:raise ValidationError('Выберите отношение к контакту')
        contact=db.session.get(PdaContact,(account.id,target.id))
        signal=None
        if by_id:
            token=payload.get('target_signal_id')
            if token is not None and not isinstance(token,str):raise ValidationError('Выберите доступный сигнал')
            signal=next((s for s in _signals(source,devices) if s['account_id']==target.id and (token is None or s['signal_id']==token)),None)
            if not contact and not signal or token is not None and not signal:raise ValidationError('Этот контакт не найден в доступных сигналах')
        if contact:contact.friendly=payload.get('friendly',True)
        else:db.session.add(PdaContact(account_id=account.id,target_account_id=target.id,friendly=payload.get('friendly',True)))
        if signal or not by_id:save_contact_label(account.id,target.id,signal['login'] if signal else target.login,signal['signal_id'] if signal else None)
    elif operation=='remove_contact':
        from app.services.pda_identity import remove_contact_label
        account=_account(source)
        if type(payload.get('target_account_id')) is not int:raise ValidationError('Выберите контакт')
        contact=db.session.get(PdaContact,(account.id,payload['target_account_id']))
        remove_contact_label(account.id,payload['target_account_id'])
        if contact:db.session.delete(contact)
    elif operation in {'send', 'sos'}:
        account=_account(source)
        emergency = operation == 'sos'
        text = 'SOS' if emergency else payload.get('text', '')
        identity = payload.get('operation_id')
        note_id = None if emergency else payload.get('note_id')
        if note_id is not None and (not isinstance(note_id, str) or not 1 <= len(note_id) <= 36):
            raise ValidationError('Выберите заметку для вложения')
        if not isinstance(text,str) or len(text.strip())>2000 or not (text.strip() or note_id):
            raise ValidationError('Введите сообщение до 2000 символов или приложите заметку')
        if not isinstance(identity,str) or not 1<=len(identity)<=100:raise ValidationError('Нужен идентификатор сообщения')
        target_id = None if emergency else payload.get('target_account_id')
        if target_id is not None and type(target_id) is not int:raise ValidationError('Выберите контакт')
        target=PdaAccount.query.filter_by(id=target_id,lobby_id=character.lobby_id).first() if target_id is not None else None
        if target_id is not None and not target:raise NotFoundError('Аккаунт в этом мире не найден')
        signature_fields = [source['signal_id'], text, target_id]
        if emergency:
            signature_fields.append(operation)
        require_delivery = payload.get('require_delivery') is True and target is not None
        if require_delivery:
            signature_fields.append('direct_delivery')
        if note_id:
            signature_fields.extend(['note', note_id])
        signature = hashlib.sha256(json.dumps(signature_fields, ensure_ascii=False).encode()).hexdigest()

        def receipt(message, *, replayed):
            result = {'message_id': message.id, 'replayed': replayed}
            if emergency:
                result['recipient_count'] = len(message.recipient_account_ids)
            return result

        prior=db.session.get(PdaTransmission,identity)
        if prior:
            if prior.sender_account_id!=account.id or prior.signature!=signature:raise ConflictError('Идентификатор сообщения уже использован')
            return receipt(prior, replayed=True)
        reason=blocked(source,devices)
        if reason:raise ValidationError(reason)
        from app.services.pda_identity import alias,require_storage,recipient_name
        sender_name=alias(source['item'])
        recipient=recipient_name(source,devices,target)
        masked_recipient=bool(target and recipient!=target.login)
        if sender_name or masked_recipient:require_storage()
        recipients={peer['account'].id for peer in devices if peer['account'] and peer['account'].id!=account.id
            and (target_id is None or peer['account'].id==target_id) and reaches(source,peer,devices)}
        if emergency and not recipients:
            raise ValidationError('В радиусе передачи нет КПК, которые могут принять SOS.')
        if require_delivery and not recipients:
            raise ValidationError('Сообщение не передано. КПК контакта сейчас вне связи.')
        from app.services.pda_notes import attachment
        attached_note = attachment(account, note_id) if note_id else None
        message=PdaTransmission(id=identity,lobby_id=character.lobby_id,sender_account_id=account.id,
            source_signal_id=source['signal_id'],recipient_account_ids=sorted(recipients),text=text.strip(),
            note_attachment=attached_note,target_login=target.login if target else None,
            game_time=(character.lobby.game_day*1440+character.lobby.game_time_minutes)*60,signature=signature)
        db.session.add(message)
        try:db.session.flush()
        except IntegrityError:
            db.session.rollback();prior=db.session.get(PdaTransmission,identity)
            if prior and prior.sender_account_id==account.id and prior.signature==signature:return receipt(prior, replayed=True)
            raise ConflictError('Идентификатор сообщения уже использован')
        db.session.add_all(PdaDelivery(account_id=account_id,transmission_id=identity) for account_id in recipients)
        if sender_name or masked_recipient:
            from app.models import PdaTransmissionIdentity
            db.session.add(PdaTransmissionIdentity(transmission_id=identity,sender_name=sender_name or account.login,
                recipient_name=recipient if masked_recipient else None))
        return receipt(message, replayed=False)
    else:raise ValidationError('Неизвестное действие сети КПК')
    return {'operation':operation}
