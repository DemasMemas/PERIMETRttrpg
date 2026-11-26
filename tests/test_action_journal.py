"""Действие, отказ, долг, права и защита серверной истории."""
from copy import deepcopy

from app.extensions import db
from app.models import DeferredCombatAction
from app.services.action_journal import entries
from app.services.combat import CombatService
from test_grenade_rules import grenade_game


def action(client, case, headers, **changes):
    actor = case['actor_location']
    return client.post(f'/lobbies/{case["lobby"].id}/locations/{actor.location_id}/combat/action',
        headers=headers(case['actor_user']), json={'location_character_id':actor.id,
        'action_key':'narrative_action', 'narrative_action_name':'Проверочное действие',
        'action_points':2, **changes})


def test_completed_and_rejected_actions_keep_real_cost(client,grenade_game,auth_headers):
    actor = grenade_game['actor_location']
    before = actor.action_points_current
    response = action(client,grenade_game,auth_headers)
    assert response.status_code == 200, response.json
    journal = entries(actor.character)
    assert len(journal) == 1 and journal[0]['status'] == 'completed'
    assert journal[0]['action_points'] == 2 and actor.action_points_current == before-2
    response = action(client,grenade_game,auth_headers,action_key='unknown_action')
    assert response.status_code == 400
    journal = entries(actor.character)
    assert len(journal) == 2 and journal[-1]['status'] == 'rejected'
    assert journal[-1]['action_points'] == 0 and actor.action_points_current == before-2


def test_named_resource_payment_keeps_its_actual_cost(client, grenade_game, auth_headers):
    actor = grenade_game['actor_location']
    response = client.post(
        f'/lobbies/{actor.location.lobby_id}/locations/{actor.location_id}/combat/spend',
        headers=auth_headers(grenade_game['actor_user']),
        json={'location_character_id': actor.id, 'action_points': 1,
              'pending_action_label': '  Передёрнуть   затвор  '},
    )
    assert response.status_code == 200, response.json
    row, = entries(actor.character)
    assert (row['label'], row['action_points']) == ('Передёрнуть затвор', 1)


def test_instant_request_id_is_not_executed_twice_after_reload(client,grenade_game,auth_headers):
    actor=grenade_game['actor_location'];before=actor.action_points_current
    response=action(client,grenade_game,auth_headers,pending_action_id='instant-journal-receipt')
    assert response.status_code==200,response.json
    db.session.expire_all()
    assert action(client,grenade_game,auth_headers,pending_action_id='instant-journal-receipt').status_code==409
    assert actor.action_points_current==before-2
    assert len(entries(actor.character))==1
    receipt=db.session.get(DeferredCombatAction,'instant-journal-receipt')
    assert receipt.status=='completed' and receipt.remaining_action_points==0


def test_journal_revision_conflict_retries_only_journal_after_action(client, grenade_game, auth_headers, monkeypatch):
    from sqlalchemy.orm.exc import StaleDataError
    from app.services import action_journal

    actor = grenade_game['actor_location']
    points_before = actor.action_points_current
    record = action_journal.record
    attempts = []

    def record_after_conflict(*args, **kwargs):
        attempts.append(actor.action_points_current)
        if len(attempts) == 1:
            raise StaleDataError()
        return record(*args, **kwargs)

    monkeypatch.setattr(action_journal, 'record', record_after_conflict)
    response = action(client, grenade_game, auth_headers, pending_action_id='journal-race')

    assert response.status_code == 200, response.json
    assert attempts == [points_before - 2, points_before - 2]
    assert [(entry['id'], entry['action_points']) for entry in entries(actor.character)] == [('journal-race', 2)]


def test_rejected_then_corrected_request_keeps_real_payment(client,grenade_game,auth_headers):
    assert action(client,grenade_game,auth_headers,pending_action_id='corrected-journal',action_key='unknown_action').status_code==400
    assert action(client,grenade_game,auth_headers,pending_action_id='corrected-journal').status_code==200
    journal=entries(grenade_game['actor_location'].character)
    assert len(journal)==1
    assert journal[0]['status']=='completed' and journal[0]['action_points']==2
    assert 'reason' not in journal[0]


def test_public_roll_survives_journal_reload_without_chat_duplicates(client,grenade_game,auth_headers):
    from app.models import ChatMessage
    lobby=grenade_game['lobby'];user=grenade_game['actor_user']
    roll=ChatMessage(lobby_id=lobby.id,user_id=user['id'],username='System (Roll)',message='Проверка: d20 = 12')
    db.session.add_all([roll,ChatMessage(lobby_id=lobby.id,user_id=user['id'],username=user['username'],message='Обычный разговор')])
    db.session.commit()
    url=f'/lobbies/{lobby.id}/action-journal'
    for _ in range(2):
        response=client.get(url,headers=auth_headers(user))
        assert response.status_code==200
        journal=response.json['entries']
        assert len(journal)==1 and journal[0]['id']==f'chat:{roll.id}' and journal[0]['kind']=='roll'


def test_pending_replay_payment_and_cancel_update_one_entry(client,grenade_game,auth_headers):
    actor = grenade_game['actor_location']; actor.action_points_current = 1; db.session.commit()
    response = action(client,grenade_game,auth_headers,pending_action_id='journal-debt')
    assert response.status_code == 200, response.json
    entry = next(item for item in entries(actor.character) if item['id']=='journal-debt')
    assert entry['status'] == 'paying'
    count = len(entries(actor.character))
    assert action(client,grenade_game,auth_headers,pending_action_id='journal-debt').status_code == 409
    assert len(entries(actor.character)) == count
    row = db.session.get(DeferredCombatAction,'journal-debt')
    row.remaining_action_points = 0; row.status = 'ready'; db.session.commit()
    entry = next(item for item in entries(actor.character) if item['id']=='journal-debt')
    assert entry['status'] == 'ready' and entry['action_points'] == 2
    from app.services.deferred_action import cancel_deferred_action
    cancel_deferred_action(actor,row.id); db.session.commit()
    assert next(item for item in entries(actor.character) if item['id']=='journal-debt')['status'] == 'cancelled'


def test_journal_does_not_disclose_inaccessible_character(client,grenade_game,auth_headers):
    actor = grenade_game['actor_location']
    assert action(client,grenade_game,auth_headers).status_code == 200
    # Отзываем видимость, если общий стенд выдал её наблюдателю.
    actor.character.visible_to = []; actor.character.editable_to = []; db.session.commit()
    url = f'/lobbies/{grenade_game["lobby"].id}/action-journal'
    owner = client.get(url,headers=auth_headers(grenade_game['actor_user']))
    observer = client.get(url,headers=auth_headers(grenade_game['target_user']))
    assert owner.status_code == observer.status_code == 200
    assert len(owner.json['entries']) == 1 and observer.json['entries'] == []
    gm = client.get(url,headers=auth_headers(grenade_game['gm'])) if 'gm' in grenade_game else None
    if gm: assert len(gm.json['entries']) == 1


def test_sheet_save_cannot_forge_journal(client,grenade_game,auth_headers):
    actor = grenade_game['actor_location']
    assert action(client,grenade_game,auth_headers).status_code == 200
    snapshot = client.get(f'/lobbies/characters/{actor.character_id}',headers=auth_headers(grenade_game['actor_user'])).json['data']
    snapshot['health']['combatMeta']['actionJournal'] = []
    response = client.put(f'/lobbies/characters/{actor.character_id}',headers=auth_headers(grenade_game['actor_user']),json={'data':snapshot})
    assert response.status_code == 200, response.json
    assert len(entries(actor.character)) == 1


def test_end_turn_records_without_fake_action_payment(client,grenade_game,auth_headers):
    actor = grenade_game['actor_location']
    CombatService.end_turn(actor.location_id,grenade_game['lobby'].gm_id,actor.id)
    entry = entries(actor.character)[-1]
    assert entry['action'] == 'end_turn' and entry['action_points'] == 0


def test_grenade_journal_keeps_check_ammunition_real_cost_and_location(grenade_game,monkeypatch):
    from test_grenade_rules import throw,dice
    actor=grenade_game['actor_location'];points=actor.action_points_current
    dice(monkeypatch,[20])
    result=throw(grenade_game)
    row=entries(actor.character)[-1]
    assert row['location_name']==grenade_game['location'].name
    assert row['location_id']==actor.location_id
    assert row['action_points']==points-actor.action_points_current>0
    assert row['ammunition']==[{'name':'Граната РГД-5','quantity':1}]
    assert row['checks'][0]['rolls']==[20]
    assert row['checks'][0]['difficulty']==result['explosive']['difficulty']
    assert 'РГД-5' in row['outcome'] and 'СЛ' in row['outcome']
    old_name=row['location_name'];grenade_game['location'].name='Новое имя';db.session.commit()
    assert entries(actor.character)[-1]['location_name']==old_name


def test_journal_collects_nested_checks_hits_and_trauma_without_echoing_state():
    from app.services.journal_details import collect
    details=collect({'check':{'rolls':[3,17],'roll':17,'total':19,'difficulty':18,'success':True},
        'anomaly':{'name':'Электра','check':{'roll':4,'total':6,'difficulty':15,'success':False},
            'target_name':'Пострадавший','zone':'left_arm','damage':20,
            'additional_traumas':[{'type':'fracture','area':'left_arm'}]},
        'state':{'check':{'roll':999,'difficulty':999}},
        'character':{'data':{'actionJournal':[{'roll':888}]}}})
    assert [row['rolls'] for row in details['checks']]==[[3,17],[4]]
    hit=details['hit_details'][0]
    assert hit['zone']=='левая рука' and hit['damage']==20
    assert hit['traumas']==['Перелом · левая рука']
    assert collect({'materials':{1:{'name':'Материал','quantity':2}}})=={'checks':[],'hit_details':[]}
    blast=collect({'name':'Цель','blast_damage':50,'concussion':True,
        'blast_traumas':[{'type':'fracture','areas':['left_arm','right_leg']}]})['hit_details'][0]
    assert blast['zone']=='тело' and blast['blast_damage']==50
    assert blast['traumas']==['Перелом · левая рука, правая нога','Контузия']


def test_journal_shows_all_three_spent_resources(grenade_game):
    actor=grenade_game['actor_location'];actor.movement_points_current=4;db.session.commit()
    CombatService.spend_resources(actor.location_id,grenade_game['lobby'].gm_id,actor.id,
        action_points=2,movement_points=1,free_actions=1)
    row=entries(actor.character)[-1]
    assert (row['action_points'],row['movement_points'],row['free_actions'])==(2,1,1)


def test_ammunition_snapshot_counts_mixed_loaded_rounds_and_underbarrel_once():
    from app.services.journal_details import ammunition
    data={'weapons':[{'name':'Автомат','ammo':5,'installedMagazine':{'ammo':[
        {'name':'Бронебойный','quantity':2},{'name':'Обычный','quantity':3}]},
        'installedModules':[{'loadedGrenade':{'name':'ВОГ-25'}}]}],
        'inventory':{'belt':{'slots':[{'name':'РГД-5','category':'grenade','quantity':2}]}}}
    assert dict(ammunition(data))=={'Бронебойный':2,'Обычный':3,'ВОГ-25':1,'РГД-5':2}


def test_explosion_journal_keeps_source_target_checks_and_each_damage_channel_together():
    from app.services.journal_details import collect
    result={'detonations':[{'explosion':{'profile':'rgd5','name':'РГД-5','source_name':'Метатель',
        'source_character_id':10,'epicenter':{'x':4,'y':6},'targets':[
        {'character_id':20,'name':'Первая цель','fragment_zone':'right_leg','fragment_zone_roll':2,
         'fragment_damage':272,'blast_damage':0,'concussion_roll':68,'concussion_chance':50,'concussion':False},
        {'character_id':21,'name':'Вторая цель','fragment_zone':'chest','fragment_zone_roll':4,
         'fragment_damage':100,'blast_damage':38,'concussion_roll':20,'concussion_chance':80,'concussion':True,
         'blast_traumas':[{'roll':1,'type':'hearing_damage'}],
         'fragment_checks':[{'rolls':[2,2,5,2],'total':11,'target_zone':'left_arm','zone_roll':1,
            'applied_damage':11,'traumas':[{'type':'additional_trauma','area':'leftArm','roll':4,'fracture':True}]}]}
        ]}}]}
    event,=collect(result)['events']
    assert event['source_name']=='Метатель' and event['title']=='Взрыв: РГД-5'
    first,second=event['targets']
    assert first['name']=='Первая цель' and first['damage_total']==272
    assert second['name']=='Вторая цель' and second['damage_total']==149
    assert [c['rolls'] for c in first['checks']]==[[2],[68]]
    assert not any(c.get('rolls')==[68] for c in second['checks'])
    assert second['hits'][0]['zone']=='грудь' and second['hits'][1]['zone']=='всё тело'
    assert second['hits'][-1]['zone']=='левая рука' and 'Перелом' in second['hits'][-1]['traumas'][0]
    assert 'additional_trauma' not in str(event)


def test_burst_journal_groups_one_target_without_repeating_damage():
    from app.services.journal_details import collect
    event,=collect({'attack':{'fire_mode':'burst','weapon_name':'Автомат','results':[
        {'target_character_id':2,'target_name':'Цель','hit':True,'roll':18,'difficulty':12,'zone':'chest','damage':10,'shot_number':1},
        {'target_character_id':2,'target_name':'Цель','hit':False,'roll':2,'difficulty':12,'shot_number':2}]}})['events']
    target,=event['targets']
    assert target['damage_total']==10 and target['outcome']=='Попаданий: 1 из 2'
    assert [c['rolls'] for c in target['checks']]==[[18],[2]]


def test_short_fuse_journal_groups_personal_reactions_by_real_grenade_id():
    from app.services.journal_details import collect
    def blast(identity,targets):
        return {'explosion':{'event_id':identity,'profile':'rgn','name':'РГН',
            'epicenter':{'x':4,'y':6},'targets':targets}}
    events=collect({'detonations':[blast('first',[{'name':'А','blast_damage':10}]),
        blast('first',[{'name':'Б','blast_damage':20}]),blast('first',[]),
        blast('second',[{'name':'А','blast_damage':30}])]})['events']
    assert len(events)==2
    assert [t['damage_total'] for t in events[0]['targets']]==[10,20]
    assert events[1]['targets'][0]['damage_total']==30


def test_legacy_hit_details_keep_concrete_additional_trauma():
    from app.services.journal_details import collect
    result=collect({'name':'Цель','zone':'right_arm','damage':23,'traumas':[
        {'type':'additional_trauma','area':'rightArm','fracture':True,'pain':2,
         'bleeding':{'kind':'external','stage':'light'}}]})
    text=result['hit_details'][0]['traumas'][0]
    assert 'Перелом' in text and 'Боль +2' in text and 'Внешнее кровотечение · лёгкое' in text
    assert 'правая рука' in text and 'additional_trauma' not in text


def test_blast_trauma_text_keeps_kind_severity_and_duration():
    from app.services.journal_events import trauma_text
    assert trauma_text({'type':'bleeding','kind':'internal','stage':'medium','area':'chest'})=='Внутреннее кровотечение · среднее · грудь'
    assert trauma_text({'type':'concussion','rounds':3,'exhaustion':1})=='Контузия · 3 раунд. · Истощение +1'
    assert trauma_text({'type':'hearing_damage','deafness':30,'hours':2})=='Повреждение слуха · Глухота 30% · 2 ч'
