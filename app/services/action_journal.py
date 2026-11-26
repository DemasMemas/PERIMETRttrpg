"""Личный серверный журнал последних действий; результаты боя не пересчитываются."""
from copy import deepcopy
from datetime import datetime, timezone
from functools import wraps
from inspect import signature
from uuid import uuid4

from sqlalchemy.orm.attributes import flag_modified
from sqlalchemy.orm.exc import StaleDataError

from app.extensions import db, socketio
from app.models import LobbyCharacter, LocationCharacter, DeferredCombatAction, ChatMessage, Location
from app.services.exceptions import ServiceError

LIMIT = 100
STATUSES = {'paying':'Ожидает доплаты', 'ready':'Оплачено, ожидает исполнения',
            'completed':'Исполнено', 'cancelled':'Отменено', 'rejected':'Отклонено',
            'blocked':'Сорвано'}
REASONS={'Unknown action':'Неизвестное действие','Not enough action points':'Недостаточно ОД',
    'Draw this weapon first':'Сначала возьмите оружие в руки','Weapon not found':'Оружие не найдено',
    'The target is outside the character\'s field of view':'Цель вне поля зрения',
    'Target character not found':'Цель не найдена','It is not this character\'s turn':'Сейчас ход другого персонажа',
    'Invalid action point cost':'Неверная стоимость действия','Access denied':'Нет доступа',
    'The weapon is not loaded':'Оружие не заряжено','Clear the weapon jam before firing':'Сначала устраните клин',
    'Cycle the weapon action before firing':'Сначала досылайте патрон или передёрните затвор'}


def _location(entry,lobby_id=None):
    from flask import has_app_context
    if entry.get('location_id') and not entry.get('location_name') and has_app_context():
        query=db.session.query(Location.name).filter_by(id=entry['location_id'])
        if lobby_id is not None:query=query.filter(Location.lobby_id==lobby_id)
        name=query.scalar()
        if name:entry['location_name']=name


def append_trade(data, request_id, character_id, other_name, *, given, received, money_given, money_received,
                 action_points=0, location_id=None, merchant=False):
    """Записывает результат в тот же снимок, что вещи и деньги; без отдельного commit."""
    history = data.setdefault('health', {}).setdefault('combatMeta', {}).setdefault('actionJournal', [])
    entry_id = f'trade:{request_id}:{character_id}'
    if any(entry.get('id') == entry_id for entry in history):
        return
    def describe(items, amount):
        parts = [f"{item['name']} ×{item['amount']}" for item in items]
        if amount:
            parts.append(f'{amount} ₽')
        return ', '.join(parts) or 'ничего'
    history.append({'id':entry_id, 'timestamp':datetime.now(timezone.utc).isoformat(),
        'action':'trade', 'kind':'trade', 'label':('Торговля' if merchant else 'Обмен') + f' с {other_name}',
        'status':'completed', 'location_id':location_id, 'action_points':action_points,
        'movement_points':0, 'free_actions':0,
        'outcome':f'Передано: {describe(given, money_given)}. Получено: {describe(received, money_received)}.',
        'money_given':money_given, 'money_received':money_received})
    _location(history[-1])
    data['health']['combatMeta']['actionJournal'] = history[-LIMIT:]


def append_work(data,operation_id,action,result):
    history=data.setdefault('health',{}).setdefault('combatMeta',{}).setdefault('actionJournal',[])
    job_id=result.get('job_id') or (result.get('id') if action in {'start','modify','read_book','salvage'} else None)
    entry_id='crafting-job:'+job_id if job_id else 'crafting:'+operation_id
    existing=next((entry for entry in history if entry['id']==entry_id),None)
    label={'start':'Создание предмета','salvage':'Разбор предмета','modify':'Установка модификации','read_book':'Чтение книги','request_tool':'Заявка на условие рецепта',
        'approve_tool':'Решение ГМа по условию рецепта','unlock_slot':'Открытие слота',
        'station_repair':'Ремонт на станке'}.get(action,(existing or {}).get('label','Работа'))
    text=result.get('name') or result.get('recipe_name') or ''
    if action in {'start','modify','read_book','salvage'}:
        if result.get('preparation_remaining'):
            text+=f" · подготовка {result['preparation_remaining']/60:g} мин, работа аппарата {result['processing_seconds']/60:g} мин"
        else:
            text+=f" · {max(0,result['ready_at']-result['started_at'])/60:g} мин"
    elif action in {'finish','cancel'}:
        text+=' · '+('отменено' if result.get('cancelled') else 'готово' if result.get('success') else 'неудача')
        if result.get('roll') is not None:
            text+=(f" · к100 {result['roll']} + {result['bonus']} = {result['total']}" if result.get('kind')=='salvage'
                else f" · к100 {result['roll']}, СЛ {result['difficulty']}")
        if result.get('materials'):text+=' · получено: '+', '.join(f"{i['name']} ×{i['quantity']}" for i in result['materials'])
        if result.get('lost_items'):text+=' · потеряно: '+', '.join(f"{i['name']} ×{i['amount']}" for i in result['lost_items'])
    elif action=='unlock_slot':text=f"2500 ₽ · открыто {result['slots']['available']} слотов"
    elif action=='approve_tool':text+=' · '+('одобрено' if result.get('status')=='approved' else 'отклонено')
    entry={'id':entry_id,'timestamp':(existing or {}).get('timestamp') or datetime.now(timezone.utc).isoformat(),
        'action':'crafting','kind':'crafting','label':label,'status':'cancelled' if action=='cancel' else 'completed',
        'action_points':0,'movement_points':0,'free_actions':0,'location_id':result.get('location_id'),'outcome':text}
    from app.services.journal_details import collect
    entry.update(collect(result))
    entry['location_id']=entry['location_id'] or (existing or {}).get('location_id')
    if existing and existing.get('location_name'):entry['location_name']=existing['location_name']
    _location(entry)
    if existing:existing.update(entry)
    else:history.append(entry)
    data['health']['combatMeta']['actionJournal']=history[-LIMIT:]


def append_result(data,identity,action,label,result,*,location_id=None,outcome=''):
    """Итог фоновой проверки в той же транзакции, что её последствия."""
    history=data.setdefault('health',{}).setdefault('combatMeta',{}).setdefault('actionJournal',[])
    if any(entry.get('id')==identity for entry in history):return
    from app.services.journal_details import collect
    entry={'id':identity,'timestamp':datetime.now(timezone.utc).isoformat(),
        'action':action,'label':label,'status':'completed','action_points':0,
        'movement_points':0,'free_actions':0,'location_id':location_id,'outcome':outcome,
        **collect(result)}
    _location(entry)
    history.append(entry)
    data['health']['combatMeta']['actionJournal']=history[-LIMIT:]


def preserve(current, incoming):
    old = (((current or {}).get('health') or {}).get('combatMeta') or {})
    meta = incoming.setdefault('health', {}).setdefault('combatMeta', {})
    if 'actionJournal' in old:
        meta['actionJournal'] = deepcopy(old['actionJournal'])
    else:
        meta.pop('actionJournal', None)


def entries(character,location_names=None):
    """Статус долга берётся из серверной записи, включая отмену на новом ходу."""
    data = character.data or {}
    result = deepcopy(((data.get('health') or {}).get('combatMeta') or {}).get('actionJournal') or [])
    if location_names is None:
        identities={entry['location_id'] for entry in result if entry.get('location_id') and not entry.get('location_name')}
        location_names=dict(db.session.query(Location.id,Location.name).filter(
            Location.id.in_(identities),Location.lobby_id==character.lobby_id).all()) if identities else {}
    for entry in result:
        if not entry.get('location_name') and entry.get('location_id') in location_names:
            entry['location_name']=location_names[entry['location_id']]
        if entry.get('deferred_id'):
            row = db.session.get(DeferredCombatAction, entry['deferred_id'])
            owner = db.session.get(LocationCharacter, row.location_character_id) if row else None
            if owner and owner.character_id == character.id:
                if entry['status'] != 'blocked' or row.status != 'completed':
                    entry['status'] = row.status
                entry['remaining_action_points'] = row.remaining_action_points
                entry['action_points'] = max(0, entry.get('total_action_points', 0) - row.remaining_action_points)
        entry['status_label'] = STATUSES.get(entry['status'], entry['status'])
        entry['character_id'] = character.id
        entry['character_name'] = character.name
    return result


def record(actor, values, before, result=None, error=None, *, character=None):
    from app.services.combat import ACTION_CATALOG
    if isinstance(result,tuple) and result and isinstance(result[-1],dict):result=result[-1]
    result = result if isinstance(result, dict) else getattr(result,'result',None)
    character = actor.character if actor is not None else character
    data = deepcopy(character.data or {})
    meta = data.setdefault('health', {}).setdefault('combatMeta', {})
    history = meta.setdefault('actionJournal', [])
    payload=values.get('payload') if isinstance(values.get('payload'),dict) else {}
    action_id = values.get('resume_pending_action_id') or values.get('pending_action_id') or payload.get('deferred_action_id') or payload.get('operation_id')
    existing = next((item for item in history if action_id and item['id'] == action_id), None)
    # Повторное исполнение уже принятого идентификатора не создаёт второй исход.
    if existing and (error or result and (result.get('duplicate') or result.get('replayed'))):
        return
    pending = bool(result and result.get('pending_action'))
    key = values.get('action_key') or ('move' if 'new_x' in values else values.get('_journal_kind', 'action'))
    label = next((item['label'] for item in ACTION_CATALOG if item['key'] == key),
                 {'move':'Перемещение','end_turn':'Конец хода','end_combat':'Конец боя',
                  'weapon_grip':'Смена хвата','consumable_use':'Применение предмета','medical_procedure':'Медицинская процедура',
        'equipment_care':'Обработка перчаток','auto_injector':'Автоинъектор','object_lock':'Вскрытие замка','skill_check':'Проверка навыка',
                  'spend_resources':'Расход ресурсов','portable_light':'Фонарь','body_transport':'Переноска'}.get(key, 'Действие'))
    if key=='portable_light':
        label={'pda_profile':'Переключение профиля КПК','pda_wipe':'Очистка КПК'}.get(payload.get('operation'),label)
    if key == 'spend_resources' and isinstance(values.get('pending_action_label'), str):
        label = ' '.join(values['pending_action_label'].split())[:160] or label
    if key == 'draw_weapon':
        draw = (result or {}).get('draw_weapon') or {}
        index = draw.get('weapon_index', values.get('weapon_index'))
        weapons = data.get('weapons') or []
        if type(index) is int and isinstance(weapons, list) and 0 <= index < len(weapons) and isinstance(weapons[index], dict):
            weapon = weapons[index]
            name = weapon.get('name') or weapon.get('model')
            if name:
                label = f'Достать оружие: {name}'
    if key=='belt_attachment':
        subject={'artifact':'артефакта','detector':'детектора','radio':'рации','grenade':'гранаты',
                 'dressing':'перевязки','syringe':'шприца','restraint':'хомутов или верёвки',
                 'cartridge':'патронов','holster':'оружия в кобуре'}.get(str(payload.get('kind')),'инструмента')
        if payload.get('operation')=='retrieve':label=f'Доставание {subject} с пояса'
        else:label=f'Снятие {subject} с пояса' if payload.get('operation')=='unmount' else f'Крепление {subject} на поясе'
    row = db.session.get(DeferredCombatAction, str(action_id)) if action_id else None
    after = (actor.action_points_current or 0, actor.movement_points_current or 0,
             actor.free_actions_current or 0) if actor is not None else (0, 0, 0)
    paid = max(0, before[0] - after[0]) if key not in {'end_turn','end_combat'} else 0
    previous_total=existing.get('total_action_points') if existing and existing.get('status')!='rejected' else None
    entry = existing or {'id':action_id or str(uuid4()), 'timestamp':datetime.now(timezone.utc).isoformat()}
    entry.update({'action':key, 'label':label, 'location_id':actor.location_id if actor is not None else None,
        'status':'rejected' if error else 'paying' if pending else 'completed',
        'action_points':paid, 'movement_points':max(0, round(before[1] - after[1], 3)),
        'free_actions':max(0, before[2] - after[2])})
    entry['location_id']=entry['location_id'] or values.get('location_id') or payload.get('location_id')
    if error and actor is None:entry['location_id']=None
    _location(entry,character.lobby_id)
    if key in {'end_turn','end_combat'}:
        entry['movement_points']=entry['free_actions']=0
    if row:
        entry['deferred_id'] = row.id
        pending_total = result.get('pending_action_total_points') if pending else None
        entry['total_action_points'] = pending_total if pending_total is not None else (
            previous_total if previous_total is not None else paid + row.remaining_action_points
        )
        entry['action_points'] = max(0,entry['total_action_points']-row.remaining_action_points)
    if error:
        entry['reason'] = REASONS.get(str(error),str(error))[:300]
        entry['action_points'] = entry['movement_points'] = entry['free_actions'] = 0
    else:
        entry.pop('reason',None)
    if result:
        from app.services.combat import CombatService
        from app.services.journal_details import collect,ammunition
        if result.get('attack') and isinstance(result.get('state'), dict):
            from app.services.location_visibility import project_attack, project_state
            state = result['state']
            result = {**result, 'attack':project_attack(result['attack'], state, project_state(state, values['user_id']))}
        attack=result.get('attack') or {}
        if isinstance(attack,dict):
            weapons=data.get('weapons') or []
            for shot in attack.get('results') or []:
                index=shot.get('weapon_index',attack.get('weapon_index'))
                if type(index) is int and 0<=index<len(weapons):
                    shot['weapon_name']=weapons[index].get('name') or weapons[index].get('model')
            index=attack.get('weapon_index')
            if type(index) is int and 0<=index<len(weapons) and not attack.get('paired_fire'):
                attack['weapon_name']=weapons[index].get('name') or weapons[index].get('model')
        entry.update(collect(result))
        summaries = [CombatService.format_attack_summary(result),CombatService.format_explosion_summary(result)]
        ammo_before=values.get('_journal_ammunition_before')
        if isinstance(ammo_before,dict):
            ammo_after=ammunition(data)
            entry['ammunition']=[{'name':name,'quantity':quantity-ammo_after.get(name,0)}
                for name,quantity in ammo_before.items() if quantity>ammo_after.get(name,0)]
            explosive=result.get('explosive') or {}
            if key=='explosive_attack' and not entry['ammunition'] and explosive.get('roll') is not None and explosive.get('item_name'):
                entry['ammunition']=[{'name':explosive['item_name'],'quantity':1}]
        if (result.get('must_do_it') or {}).get('declined'):
            entry['label']='Отказ от переброса'
            summaries.append('Переброс отклонён. Применён результат исходного броска.')
        elif (result.get('attack') or {}).get('awaiting_retry'):
            summaries.append('Случайное попадание ожидает решения о «Должен это сделать».')
        if key == 'place_gunpoint' and isinstance(result.get('gunpoint'), dict):
            gunpoint = result['gunpoint']
            target = gunpoint['target_name'] or 'цель'
            if gunpoint['automatic']:
                summaries.append(f'{target}: ствол приставлен без броска. Цель без сознания.')
            else:
                check = f"к20 {gunpoint['roll']} против СЛ {gunpoint['difficulty']}"
                outcome = 'ствол приставлен' if gunpoint['success'] else 'попытка не удалась'
                summaries.append(f'{target}: {check}, {outcome}.')
        if key=='object_lock':
            summaries.append(f"{result.get('object_name','Объект')}: к20 {result.get('roll','—')} против СЛ {result.get('difficulty','—')} · "
                +('замок открыт' if result.get('success') else 'попытка не удалась')
                +('; отмычка сломалась' if result.get('tool_broken') else '')+('; замок заклинило' if result.get('jammed') else ''))
        if key in {'medical_procedure','consumable_use'}:
            source=(payload.get('source') or {}).get('snapshot') or {}
            item_name=result.get('item_name') or source.get('name')
            if item_name:summaries.append(str(item_name))
            payment = result.get('payment_details') or {}
            if entry['action_points'] > 0 and 'discounted_treatment_action_points' in payment:
                retrieval = payment.get('retrieval_action_points', 0)
                treatment = payment['discounted_treatment_action_points']
                summaries.append(f'Доставание: {retrieval} ОД · применение: {treatment} ОД')
            if result.get('roll') is not None:
                summaries.append(f"d20 {result['roll']} против СЛ {result.get('difficulty','—')}: "
                    +('успех' if result.get('success') else 'провал'))
        narrative=result.get('narrative_action') or {}
        if narrative.get('blocked_by_will'):
            entry['status'] = 'blocked'
        if narrative.get('name'):
            if key=='narrative_action' or key.startswith('stealth_'):entry['label']=narrative['name']
            else:summaries.append(narrative['name'])
        if key == 'stealth_search':
            names = narrative.get('detected') or []
            summaries.append('Обнаружены ' + ', '.join(names) if names else 'Поиск ничего не обнаружил')
        elif key == 'stealth_enhance' and narrative.get('total') is not None:
            summaries.append(f"Итог скрытности {narrative['total']}")
        for check in narrative.get('checks') or [narrative.get('check')]:
            if isinstance(check,dict):
                if key.startswith('stealth_') and check.get('difficulty') is None:
                    summaries.append(f"к20 {check.get('roll','—')}, итог {check.get('total','—')}")
                    continue
                summaries.append(f"d20 {check.get('roll','—')}, итог {check.get('total','—')} против СЛ {check.get('difficulty','—')}: "
                    +('успех' if check.get('success') else 'провал'))
        entry['outcome'] = '\n'.join(text for text in summaries if text)[:4000]
    if not existing:
        history.append(entry)
    meta['actionJournal'] = history[-LIMIT:]
    character.data = data
    flag_modified(character, 'data')
    db.session.commit()
    if error:
        # Отказ тоже меняет ревизию листа из-за записи журнала.
        # Подписчики должны получить её до следующего сохранения/действия.
        from app.services.character_events import emit_character_update
        emit_character_update({'character_id':character.id,
            'updates':{'data':character.data_snapshot()},'source':'action_journal'})
    # Уведомление не содержит имён, координат и результатов скрытого действия.
    socketio.emit('action_journal_updated', {'lobby_id':character.lobby_id},
                  room=f'lobby_{character.lobby_id}')


def journaled(operation=None,*,kind=None,actor_key=None):
    if operation is None:return lambda wrapped:journaled(wrapped,kind=kind,actor_key=actor_key)
    call_signature = signature(operation)

    @wraps(operation)
    def run(*args, **kwargs):
        from app.services.combat import CombatService
        values = dict(call_signature.bind(*args, **kwargs).arguments)
        # Автопропуск вложенного хода входит в итог внешнего действия.
        if operation.__name__=='end_turn' and values.get('_continue_pending'):
            return operation(*args, **kwargs)
        values['_journal_kind'] = kind or operation.__name__
        payload = values.get('payload') if isinstance(values.get('payload'), dict) else {}
        actor_id = values.get(actor_key or 'location_character_id')
        actor = db.session.get(LocationCharacter, actor_id) if actor_id else None
        character_id=values.get('character_id') or values.get('actor_id')
        if not actor and character_id:
            query=LocationCharacter.query.filter_by(character_id=character_id)
            location_id = values.get('location_id') or payload.get('combat_location_id') or payload.get('location_id')
            if type(location_id) is int and location_id > 0:
                query=query.filter_by(location_id=location_id)
            if type(payload.get('actor_location_character_id')) is int:
                query=query.filter_by(id=payload['actor_location_character_id'])
            placed=query.all()
            actor=placed[0] if len(placed)==1 else None
        if not actor and operation.__name__ in {'end_turn','end_combat'}:
            from app.models import LocationCombatState
            state = LocationCombatState.query.filter_by(location_id=values['location_id']).first()
            actor = db.session.get(LocationCharacter, state.current_location_character_id) if state and state.current_location_character_id else None
        character = actor.character if actor is not None else None
        allowed = False
        try:
            if actor is not None:
                is_gm = CombatService._ensure_access(actor.location, values['user_id'])
                allowed = CombatService._can_end_turn_for_character(actor, values['user_id'], is_gm=is_gm)
            elif character_id and values['_journal_kind'] in {'consumable_use', 'medical_procedure','skill_check'}:
                # Применение из листа не требует выбора произвольной модели на локации.
                from app.services.character import CharacterService
                character = db.session.get(LobbyCharacter, character_id)
                if character is not None:
                    CharacterService.check_access(character, values['user_id'], edit=True)
                    allowed = True
        except ServiceError:
            allowed = False
        if not allowed:
            return operation(*args, **kwargs)
        before = (actor.action_points_current or 0, actor.movement_points_current or 0,
                  actor.free_actions_current or 0) if actor is not None else (0, 0, 0)
        if actor is not None and values.get('action_key') in {'attack','gunpoint_shot','explosive_attack','must_do_it'}:
            from app.services.journal_details import ammunition
            values['_journal_ammunition_before']=dict(ammunition(actor.character.data or {}))
        try:
            result = operation(*args, **kwargs)
        except ServiceError as error:
            db.session.rollback()
            record(actor, values, before, error=error, character=character)
            raise
        try:
            record(actor, values, before, result=result, character=character)
        except StaleDataError:
            # Действие уже сохранено. Повторяем только запись журнала на свежей версии листа.
            db.session.rollback()
            record(actor, values, before, result=result, character=character)
        if values['_journal_kind']=='skill_check' and isinstance(result,dict):
            owner=actor.character if actor is not None else character
            if owner is not None:result['data']=owner.data_snapshot()
        return result
    return run


def read(lobby_id, user_id):
    from app.services.character import CharacterService
    result = []
    location_names=dict(db.session.query(Location.id,Location.name).filter_by(lobby_id=lobby_id).all())
    for character in LobbyCharacter.query.filter_by(lobby_id=lobby_id).all():
        try:
            CharacterService.check_access(character, user_id)
        except ServiceError:
            continue
        result.extend(entries(character,location_names))
    from sqlalchemy import or_
    rolls=ChatMessage.query.filter(ChatMessage.lobby_id==lobby_id,or_(ChatMessage.username=='System (Roll)',
        ChatMessage.message.startswith('/roll '),ChatMessage.message.startswith('🎲'))).order_by(ChatMessage.id.desc()).limit(200).all()
    for roll in rolls:
        result.append({'id':f'chat:{roll.id}','timestamp':roll.timestamp.replace(tzinfo=timezone.utc).isoformat(),
            'character_id':0,'character_name':roll.username,'label':'Бросок','status':'completed',
            'status_label':'Исполнено','outcome':roll.message,'kind':'roll'})
    return sorted(result, key=lambda entry:entry['timestamp'])[-200:]
