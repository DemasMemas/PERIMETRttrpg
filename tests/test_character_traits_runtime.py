"""Действующие черты: стоимость, маршруты, медицинские процедуры и сохранение."""
from copy import deepcopy
from helpers.journal_assertions import assert_same_game_state
from types import SimpleNamespace

import pytest

from app.extensions import db
from app.models import LocationCombatState
from app.services.character_creation import build_character
from app.services.character_traits import facial_profile
from app.services.combat import CombatService
from app.services.exceptions import ValidationError,ConflictError,NotFoundError
from test_character_creation import plan,trait
from test_grenade_rules import grenade_game
from test_consumable_use import pair


@pytest.mark.parametrize('intoxication,roll,expected',[(0,100,4),(60,40,4),(60,41,0),(100,1,0)])
def test_tolik_rolls_once_for_entire_pain_gain(monkeypatch,intoxication,roll,expected):
    from app.services.effects import apply_effect_to_health
    calls=[]
    monkeypatch.setattr('app.services.effects.random.randint',lambda a,b:(calls.append((a,b)) or roll))
    data={'basic':{'background':{'name':'Дядя Толик'}},'health':{'painLevel':0,'intoxication':intoxication}}
    apply_effect_to_health(data['health'],{'type':'pain','value':4},character_data=data)
    assert data['health']['painLevel']==expected
    assert len(calls)==(1 if 0<intoxication<100 else 0)


@pytest.mark.parametrize('posture,mode,goose,limit,cost',[
    ('standing','backward_sideways',False,10,4),('prone','walk',False,8,6),
    ('sitting','walk',False,10,4),('sitting','walk',True,20,2),('prone','walk',True,10,4),
])
def test_sprinter_doubles_posture_and_sideways_limits(posture,mode,goose,limit,cost):
    data={'basic':{'background':{'name':'Спринтер'}},'features':{'specialTraits':[{'name':'Гусь и гусеничка'}] if goose else []}}
    assert CombatService._movement_distance_limit(mode,posture,False,0,data)==limit
    assert CombatService._movement_route_cost({'distance':4,'cost':4},mode,posture,data)['movement_points']==cost


@pytest.mark.parametrize('trait_present,cost',[(False,4),(True,2)])
def test_standalone_evasion_cost_expiry_and_no_unreserved_offturn(grenade_game,trait_present,cost):
    from app.services.exceptions import PermissionDenied
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    data=deepcopy(actor.character.data);data['features']={'specialTraits':[{'name':'Уклонист'}] if trait_present else []}
    data['skills']['physical']['agility']['base']=14
    actor.character.data=data;db.session.commit()
    actor.action_points_current=cost-1
    db.session.commit()
    with pytest.raises(ValidationError,match='Not enough action points'):
        CombatService.perform_action(actor.location_id,grenade_game['lobby'].gm_id,actor.id,'evade')
    assert actor.action_points_current==cost-1
    assert 'standaloneEvasion' not in actor.character.data['health'].get('combatMeta',{})
    actor.action_points_current=5
    db.session.commit()
    CombatService.perform_action(actor.location_id,grenade_game['lobby'].gm_id,actor.id,'evade')
    assert actor.action_points_current==5-cost
    assert actor.character.data['health']['combatMeta']['standaloneEvasion']==7
    state=db.session.query(LocationCombatState).filter_by(location_id=actor.location_id).one();state.current_location_character_id=target.id;db.session.commit()
    with pytest.raises(PermissionDenied):CombatService.perform_action(actor.location_id,grenade_game['lobby'].gm_id,actor.id,'evade')
    assert actor.character.data['health']['combatMeta']['standaloneEvasion']==7
    CombatService._prepare_character_for_turn(actor)
    assert 'standaloneEvasion' not in actor.character.data['health']['combatMeta']


def test_standalone_evasion_uses_approved_reaction_reserve(grenade_game):
    actor, target = grenade_game['actor_location'], grenade_game['target_location']
    location_id = actor.location_id
    player = grenade_game['actor_user']['id']
    gm = grenade_game['lobby'].gm_id
    CombatService.reserve_reaction(location_id, player, actor.id, action_points=4, trigger='Уклонение')
    CombatService.end_turn(location_id, player, actor.id)
    CombatService.request_reaction(location_id, player, actor.id)
    CombatService.resolve_reaction_request(location_id, gm, approve=True)

    CombatService.perform_action(location_id, player, actor.id, 'evade')

    assert actor.action_points_current == 0
    assert actor.character.data['health']['combatMeta']['standaloneEvasion'] == 5
    state = CombatService.end_turn(location_id, player, actor.id)
    assert state['current_character']['character_id'] == target.character_id
    assert actor.character.data['health']['combatMeta']['standaloneEvasion'] == 5


def test_brigadier_order_is_paid_requires_response_and_consumed_once(grenade_game,monkeypatch):
    from app.services.character_interaction import CharacterInteractionService as I
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    data=deepcopy(actor.character.data);data['basic']={'background':{'name':'Бригадир'}};actor.character.data=data
    actor.team_name=target.team_name='Союз';db.session.commit()
    result=CombatService.perform_action(actor.location_id,grenade_game['lobby'].gm_id,actor.id,'brigadier_order',target_character_id=target.character_id,attribute_choice={'detailed':True,'text':'Проверь проход'})
    order=result['narrative_action']['order']
    assert actor.action_points_current==16 and order['status']=='pending'
    assert not target.character.data.get('health',{}).get('combatMeta',{}).get('brigadierOrder')
    I.respond(order['id'],grenade_game['lobby'].gm_id,'accept')
    rolls=iter([2,15,5]);monkeypatch.setattr('app.services.combat.random.randint',lambda a,b:next(rolls))
    first=CombatService._narrative_skill_check(target.character.data,'skills.other.engineering')
    assert first['advantage'] and first['rolls']==[2,15]
    second=CombatService._narrative_skill_check(target.character.data,'skills.other.engineering')
    assert not second['advantage'] and second['rolls']==[5]
    with pytest.raises(NotFoundError):I.respond(order['id'],grenade_game['lobby'].gm_id,'accept')


def test_brigadier_refusal_is_not_forced_by_strength(grenade_game):
    from app.services.character_interaction import CharacterInteractionService as I
    from app.services.brigadier_order import refusal
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    actor.character.data={**deepcopy(actor.character.data),'basic':{'background':{'name':'Бригадир'}}}
    actor.team_name=target.team_name='Союз';db.session.commit()
    result=CombatService.perform_action(actor.location_id,grenade_game['lobby'].gm_id,actor.id,'brigadier_order',target_character_id=target.character_id,attribute_choice={'detailed':False,'text':'Проверь проход'})
    response=I.respond(result['narrative_action']['order']['id'],grenade_game['lobby'].gm_id,'decline')
    assert response['status']=='rejected' and 'forced' not in response['result']
    assert refusal(actor,target.character_id,'provoke')['must_provoke']
    assert not refusal(actor,target.character_id,'provoked')['must_provoke']


@pytest.mark.parametrize('choice', ['stress', 'provoke'])
def test_brigadier_intimidation_bonus_is_spent_on_first_roll(grenade_game, monkeypatch, choice):
    from app.services.brigadier_order import refusal
    from app.services.character_interaction import CharacterInteractionService
    from app.services.social_check import preserve

    actor, target = social_case(grenade_game, 'Бригадир')
    actor.team_name = target.team_name = 'Союз'
    db.session.commit()
    order = CombatService.perform_action(
        actor.location_id, grenade_game['lobby'].gm_id, actor.id, 'brigadier_order',
        target_character_id=target.character_id, attribute_choice={'detailed': False, 'text': 'Проверь проход'},
    )['narrative_action']['order']
    CharacterInteractionService.respond(order['id'], grenade_game['target_user']['id'], 'decline')
    refusal(actor, target.character_id, choice)
    db.session.commit()
    old_sheet = deepcopy(actor.character.data)
    monkeypatch.setattr('app.services.combat.random.randint', lambda a, b: 10)

    first = social_roll(grenade_game, path='intimidation', difficulty=40)
    assert not first['check']['success']
    assert any('+15 уровней' in rule for rule in first['check']['rules'])
    assert social_roll(grenade_game, path='intimidation', difficulty=40)['replayed']

    preserve(actor.character.data, old_sheet)
    actor.character.data = old_sheet
    db.session.commit()
    second = social_roll(grenade_game, path='intimidation', operation='second-intimidation')
    assert not any('+15 уровней' in rule for rule in second['check']['rules'])
    if choice == 'provoke':
        assert not refusal(actor, target.character_id, 'provoked')['must_provoke']


def test_order_cancels_disadvantage_on_next_opposed_roll_with_one_die(monkeypatch):
    data={'skills':{'physical':{'strength':{'base':10}}},'health':{'combatMeta':{'brigadierOrder':{'advantage':True}}}}
    calls=[];monkeypatch.setattr('app.services.combat.random.randint',lambda a,b:(calls.append(1) or 8))
    first=CombatService._opposed_roll(data,'skills.physical.strength',disadvantage=True)
    assert first['rolls']==[8] and first['total']==11 and len(calls)==1
    assert 'brigadierOrder' not in data['health']['combatMeta']


def test_scout_records_actual_targets_and_observer_bonus_next_battle(grenade_game,monkeypatch):
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    target.pos_x,target.pos_y=actor.pos_x+4,actor.pos_y
    data=deepcopy(actor.character.data);data['basic']={'background':{'name':'Наблюдатель'}}
    data['weapons']=[{'range':50}];actor.character.data=data;actor.drawn_weapon_index=0
    state=LocationCombatState.query.filter_by(location_id=actor.location_id).one();state.status='idle';db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint',lambda a,b:20)
    result=CombatService.perform_action(actor.location_id,grenade_game['lobby'].gm_id,actor.id,'scout_location')
    assert result['narrative_action']['check']['success']
    assert [entry['character_id'] for entry in result['narrative_action']['targets']]==[target.character_id]
    CombatService.start_combat(actor.location_id,grenade_game['lobby'].gm_id,[actor.id,target.id])
    assert target.character_id in actor.character.data['health']['combatMeta']['observerTargets']
    assert 'locationScout' not in actor.character.data['health']['combatMeta']
    CombatService.end_combat(actor.location_id,grenade_game['lobby'].gm_id)
    assert 'observerTargets' not in actor.character.data['health']['combatMeta']
    CombatService.start_combat(actor.location_id,grenade_game['lobby'].gm_id,[actor.id,target.id])
    assert 'observerTargets' not in actor.character.data['health']['combatMeta']
    assert actor.character.data['health']['stress']==2


def test_observer_grants_accuracy_to_combat_teammate_only_for_scouted_targets(grenade_game, monkeypatch):
    from app.models import LobbyCharacter, LocationCharacter
    from app.services.location_scout import inspect

    observer, enemy = grenade_game['actor_location'], grenade_game['target_location']
    observer.character.data = {**observer.character.data, 'basic': {'background': {'name': 'Наблюдатель'}},
                               'weapons': [{'range': 50}]}
    observer.drawn_weapon_index = 0
    observer.team_name = 'Разведчики'
    enemy.pos_x, enemy.pos_y = 8, 5
    teammate = LobbyCharacter(lobby_id=observer.character.lobby_id, owner_id=observer.character.owner_id,
                              name='Союзник', data=deepcopy(enemy.character.data))
    db.session.add(teammate)
    db.session.flush()
    ally = LocationCharacter(location_id=observer.location_id, character_id=teammate.id,
                            pos_x=1, pos_y=5, team_name=observer.team_name)
    db.session.add(ally)
    state = LocationCombatState.query.filter_by(location_id=observer.location_id).one()
    state.status = 'idle'
    db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint', lambda a, b: b)

    assert [target['character_id'] for target in inspect(observer, {})['targets']] == [enemy.character_id]
    gm = grenade_game['lobby'].gm_id
    CombatService.start_combat(observer.location_id, gm, [observer.id, ally.id, enemy.id])
    assert teammate.data['health']['combatMeta']['observerTargets'] == [enemy.character_id]
    assert not enemy.character.data['health']['combatMeta'].get('observerTargets')
    CombatService.end_combat(observer.location_id, gm)
    assert not teammate.data['health']['combatMeta'].get('observerTargets')


def test_remote_scout_gm_point_without_placing_or_moving_character(grenade_game,client,auth_headers,monkeypatch):
    from app.services.location_scout import observation_point,remote_inspect
    from app.services.exceptions import PermissionDenied
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    state=LocationCombatState.query.filter_by(location_id=actor.location_id).one();state.status='idle'
    actor.character.data={**deepcopy(actor.character.data),'weapons':[{'name':'Оптика','range':200}], 'basic':{'background':{'name':'Наблюдатель'}}}
    target.pos_x,target.pos_y=12,5;target.gm_hidden=False;target.cover_object_id=None
    db.session.commit()
    point={'location_id':actor.location_id,'x':4,'y':5,'floor_level':0,'facing_x':1,'facing_y':0}
    url=f'/lobbies/characters/{actor.character_id}/location-scout'
    denied=client.put(url,json=point,headers=auth_headers(grenade_game['target_user']))
    assert denied.status_code==403
    response=client.put(url,json=point,headers=auth_headers(grenade_game['actor_user']))
    assert response.status_code==200
    assert observation_point(actor.character_id,actor.character.owner_id)['point']==point
    old=(actor.pos_x,actor.pos_y,actor.floor_level,actor.action_points_current,actor.drawn_weapon_index)
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:20)
    result=remote_inspect(actor.character_id,actor.character.owner_id,{'weapon_index':0})
    assert result['check']['success'] and [item['character_id'] for item in result['targets']]==[target.character_id]
    assert result['check']['item_bonus'] == 40
    awareness = CombatService._base_skill_modifier(actor.character.data, 'skills.physical.awareness')
    tactics = CombatService._base_skill_modifier(actor.character.data, 'skills.other.tactics')
    assert result['check']['difficulty'] == 12 - awareness - tactics - 40
    assert old==(actor.pos_x,actor.pos_y,actor.floor_level,actor.action_points_current,actor.drawn_weapon_index)
    target.pos_x=2;db.session.commit()
    assert remote_inspect(actor.character_id,actor.character.owner_id,{'weapon_index':0})['targets']==[]
    target.pos_x=12;target.gm_hidden=True;db.session.commit()
    assert remote_inspect(actor.character_id,actor.character.owner_id,{'weapon_index':0})['targets']==[]


def test_remote_scout_works_before_placement_and_does_not_allow_points_during_battle(grenade_game,monkeypatch):
    from app.services.location_scout import observation_point,remote_inspect
    from app.models import LocationCharacter
    actor=grenade_game['actor_location'];character=actor.character;location_id=actor.location_id
    state=LocationCombatState.query.filter_by(location_id=location_id).one()
    point={'location_id':location_id,'x':4,'y':5,'floor_level':0,'facing_x':1,'facing_y':0}
    with pytest.raises(ValidationError,match='до боя'):observation_point(character.id,grenade_game['lobby'].gm_id,point)
    state.status='idle';state.turn_order=[];state.current_location_character_id=None
    db.session.delete(actor);db.session.commit()
    observation_point(character.id,grenade_game['lobby'].gm_id,point)
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:20)
    result=remote_inspect(character.id,character.owner_id,{})
    assert result['point']==point and LocationCharacter.query.filter_by(character_id=character.id).count()==0


def test_scout_rebalances_legacy_binocular_without_using_item_bonus(grenade_game,monkeypatch):
    from app.services.location_scout import inspect
    from app.models.templates import ItemTemplate
    actor=grenade_game['actor_location']
    state=LocationCombatState.query.filter_by(location_id=actor.location_id).one();state.status='idle'
    template=ItemTemplate(name='Бинокль с дальномером и увеличенной кратностью',category='misc',
        price=100,attributes={'scouting_bonus':25})
    db.session.add(template);db.session.flush()
    data=deepcopy(actor.character.data)
    data.setdefault('inventory',{})['pockets']=[{'id':'binocular','templateId':template.id,
        'name':template.name,'category':'misc','scouting_bonus':100,'attributes':{'scouting_bonus':100}}]
    actor.character.data=data;db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:20)
    result=inspect(actor,{'item_path':['inventory','pockets',0]})
    assert result['check']['item_bonus']==15
    actor.character.data['inventory']['pockets'][0]['name']='Поддельный бинокль'
    with pytest.raises(ValidationError,match='из каталога'):
        inspect(actor,{'item_path':['inventory','pockets',0]})


@pytest.mark.parametrize('minute,ordinary_available', [(359,False),(360,True),(1319,True),(1320,False)])
def test_scout_binocular_hours_and_darkness_penalty(grenade_game,monkeypatch,minute,ordinary_available):
    from app.services.location_scout import inspect
    from app.models.templates import ItemTemplate
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    state=LocationCombatState.query.filter_by(location_id=actor.location_id).one();state.status='idle'
    actor.pos_x,actor.pos_y=4,5;actor.facing_x,actor.facing_y=1,0
    target.pos_x,target.pos_y=12,5;target.gm_hidden=False;target.cover_object_id=None
    templates=[ItemTemplate(name=name,category='misc',price=100,attributes={'scouting_bonus':bonus})
        for name, bonus in [('Бинокль',15), ('Бинокль Ночной',15),
                           ('Бинокль с дальномером и увеличенной кратностью',25)]]
    db.session.add_all(templates);db.session.flush()
    data=deepcopy(actor.character.data)
    data.setdefault('inventory',{})['pockets']=[{'id':f'binocular-{index}',
        'templateId':template.id,'name':template.name,'category':'misc'}
        for index,template in enumerate(templates)]
    actor.character.data=data
    actor.location.lobby.game_time_minutes = minute
    db.session.commit()
    monkeypatch.setattr(CombatService,'_is_dark_at_character',lambda *args:True)
    monkeypatch.setattr('app.services.combat.random.randint',lambda *args:20)
    darkness=[];original=CombatService._narrative_skill_check
    def checked(*args,**kwargs):
        darkness.append(kwargs['darkness'])
        return original(*args,**kwargs)
    monkeypatch.setattr(CombatService,'_narrative_skill_check',checked)
    if ordinary_available:
        ordinary=inspect(actor,{'item_path':['inventory','pockets',0]},remote=True)
        assert ordinary['check']['item_bonus']==10
        assert ordinary['targets']==[]
    else:
        with pytest.raises(ValidationError,match='с 06:00 до 22:00'):
            inspect(actor,{'item_path':['inventory','pockets',0]},remote=True)
    for index, bonus in [(1,10),(2,15)]:
        result=inspect(actor,{'item_path':['inventory','pockets',index]},remote=True)
        assert result['check']['item_bonus']==bonus
        assert [entry['character_id'] for entry in result['targets']]==[target.character_id]
    assert darkness==([True] if ordinary_available else [])+[False,False]


def test_hunter_daily_stress_accumulates_is_locked_and_does_not_duplicate():
    from app.services.character_rules import advance_hunter_days
    from app.services.effects import apply_effect_to_health,sync_health_derived_statuses
    data={'basic':{'background':{'name':'Охотник'}},'health':{'stress':0}}
    advance_hunter_days(data,1,4)
    assert data['health']['stress']==3 and data['health']['combatMeta']['hunterStressDebt']==3
    advance_hunter_days(data,1,4);assert data['health']['stress']==3
    apply_effect_to_health(data['health'],{'type':'stress','value':-10});sync_health_derived_statuses(data['health'])
    assert data['health']['stress']==3
    data['health']['combatMeta']['hunterActivityDay']=4
    advance_hunter_days(data,4,5);assert data['health']['stress']==3


def test_grenadir_rolls_only_when_can_explode_and_explosion_clears_obligation(grenade_game,monkeypatch):
    from app.services.character_rules import start_turn,explosion_occurred
    actor=grenade_game['actor_location'];actor.character.data['basic']={'background':{'name':'Гренадир'}}
    monkeypatch.setattr('app.services.combat.random.randint',lambda a,b:1)
    start_turn(actor)
    assert actor.character.data['health']['combatMeta']['grenadirMustExplode']
    explosion_occurred(actor.location_id)
    assert not actor.character.data['health']['combatMeta'].get('grenadirMustExplode')
    actor.character.data['health']['combatMeta'].pop('combatExplosionOccurred',None)
    actor.character.data['inventory']['pockets']=[]
    start_turn(actor)
    assert not actor.character.data['health']['combatMeta'].get('grenadirMustExplode')
    assert 'grenadirCheck' not in actor.character.data['health']['combatMeta']


@pytest.mark.parametrize('slot', ['storedItem', 'extraStoredItem'])
def test_grenadir_checks_will_with_only_a_grenade_on_the_belt(grenade_game, monkeypatch, slot):
    from app.services.character_rules import start_turn
    from app.services.equipment_catalog import load_catalog

    actor = grenade_game['actor_location']
    item = {**next(row for row in load_catalog() if row['name'] == 'Граната РГН'), 'quantity': 1}
    data = deepcopy(actor.character.data)
    data.update(basic={'background': {'name': 'Гренадир'}}, inventory={'pockets': []},
                equipment={'belt': {slot: {'type': 'grenade', 'savedAttributes': item} if slot == 'storedItem' else item}})
    actor.character.data = data
    monkeypatch.setattr(CombatService, '_narrative_skill_check', lambda *args, **kwargs: {'roll': 11, 'total': 11})
    start_turn(actor)
    check = actor.character.data['health']['combatMeta']['grenadirCheck']
    assert check['difficulty'] == 12 and not check['success']


def test_explosion_leaves_nonparticipant_in_same_location_unaffected(grenade_game):
    from app.services.character_rules import explosion_occurred, meta

    actor, spectator = grenade_game['actor_location'], grenade_game['target_location']
    state = LocationCombatState.query.filter_by(location_id=actor.location_id).one()
    state.turn_order = [actor.id]
    for character in (actor, spectator):
        meta(character).update(grenadirCheck={'difficulty': 12}, grenadirMustExplode=True)

    explosion_occurred(actor.location_id)

    assert meta(actor)['combatExplosionOccurred'] is True
    assert 'grenadirMustExplode' not in meta(actor)
    assert 'grenadirCheck' not in meta(actor)
    assert meta(spectator)['grenadirMustExplode'] is True
    assert 'combatExplosionOccurred' not in meta(spectator)


def test_grenadier_can_end_turn_after_arming_delayed_grenade(grenade_game, monkeypatch):
    from app.services.character_rules import before_end_turn, meta, start_turn

    actor, other = grenade_game['actor_location'], grenade_game['target_location']
    actor.character.data['basic'] = {'background': {'name': 'Гренадир'}}
    state = LocationCombatState.query.filter_by(location_id=actor.location_id).one()
    monkeypatch.setattr(CombatService, '_narrative_skill_check', lambda *args: {'total': 11})
    start_turn(actor)
    with pytest.raises(ValidationError, match='сначала устройте взрыв'):
        before_end_turn(actor, state)
    state.pending_explosives = [{'actor_id': other.id, 'profile': {'blast_base': 10}}]
    with pytest.raises(ValidationError, match='сначала устройте взрыв'):
        before_end_turn(actor, state)
    state.pending_explosives = [{'actor_id': actor.id, 'profile': {'blast_base': 10}}]
    before_end_turn(actor, state)
    assert meta(actor)['grenadirMustExplode'] is True
    assert 'combatExplosionOccurred' not in meta(actor)


def test_sprinter_cannot_end_while_can_spend_op_but_can_at_limit(grenade_game):
    from app.services.character_rules import before_end_turn
    actor=grenade_game['actor_location'];actor.character.data['basic']={'background':{'name':'Спринтер'}}
    actor.movement_mode_this_turn='sprint';actor.movement_points_current=5;actor.movement_points_max=10
    state=LocationCombatState.query.filter_by(location_id=actor.location_id).one()
    with pytest.raises(ValidationError,match='все ОП'):before_end_turn(actor,state)
    actor.movement_distance_this_turn=30
    before_end_turn(actor,state)


def test_breakthrough_counts_approach_to_any_enemy_and_failed_will_does_not_reroll(grenade_game,monkeypatch):
    from app.services.character_rules import before_end_turn,record_approach
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    actor.character.data['basic']={'background':{'name':'Прорывник'}}
    actor.movement_points_current=10;actor.movement_points_max=10
    state=LocationCombatState.query.filter_by(location_id=actor.location_id).one()
    monkeypatch.setattr('app.services.combat.random.randint',lambda a,b:1)
    with pytest.raises(ValidationError,match='сближение'):before_end_turn(actor,state)
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:pytest.fail('Воля не перебрасывается кнопкой конца хода'))
    with pytest.raises(ValidationError,match='сближение'):before_end_turn(actor,state)
    record_approach(actor,{'path':[(2,5),(7,5)]})
    assert actor.character.data['health']['combatMeta']['breakthroughProgress']==5
    before_end_turn(actor,state)


def test_breakthrough_half_received_op_is_enough_on_expensive_ground(grenade_game,monkeypatch):
    from app.services.character_rules import before_end_turn,record_approach
    actor=grenade_game['actor_location'];actor.character.data['basic']={'background':{'name':'Прорывник'}}
    actor.movement_points_max=10;actor.movement_points_current=5
    record_approach(actor,{'path':[(2,5),(4.5,5)],'distance':2.5},spent_cost=5)
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:pytest.fail('Половина ОП уже потрачена на сближение'))
    before_end_turn(actor,LocationCombatState.query.filter_by(location_id=actor.location_id).one())


@pytest.mark.parametrize('toward_cost,away_cost,satisfied', [(5, 1, True), (1, 5, False)])
def test_breakthrough_counts_only_actual_approach_cost_on_mixed_route(
    grenade_game, toward_cost, away_cost, satisfied,
):
    from app.services.character_rules import approach_satisfied, record_approach

    actor, enemy = grenade_game['actor_location'], grenade_game['target_location']
    actor.character.data['basic'] = {'background': {'name': 'Прорывник'}}
    actor.movement_points_max = 10
    enemy.pos_x, enemy.pos_y = 9, 5
    route = {'path': [(2, 5), (3, 5), (2, 5)], 'distance': 2, 'movement_segments': [
        {'start': {'x': 2, 'y': 5}, 'end': {'x': 3, 'y': 5}, 'distance': 1, 'cost': toward_cost},
        {'start': {'x': 3, 'y': 5}, 'end': {'x': 2, 'y': 5}, 'distance': 1, 'cost': away_cost},
    ]}
    record_approach(actor, route, toward_cost + away_cost, mode='walk')

    meta = actor.character.data['health']['combatMeta']
    assert meta['breakthroughProgress'] == 1
    assert meta['breakthroughProgressOP'] == toward_cost
    assert approach_satisfied(actor, 'walk') is satisfied


def test_breakthrough_can_end_when_no_approaching_route_exists(grenade_game, monkeypatch):
    from app.services.character_rules import before_end_turn, before_move

    actor = grenade_game['actor_location']
    actor.character.data['basic'] = {'background': {'name': 'Прорывник'}}
    actor.movement_points_current = actor.movement_points_max = 10
    monkeypatch.setattr(CombatService, '_find_movement_path', lambda *args, **kwargs: None)
    monkeypatch.setattr('app.services.combat.random.randint', lambda *args: pytest.fail('Доступного сближения нет'))
    state = LocationCombatState.query.filter_by(location_id=actor.location_id).one()

    before_move(actor, {'path': [(2, 5), (1, 5)], 'distance': 1}, 'walk')
    before_end_turn(actor, state)

    assert actor.character.data['health']['combatMeta']['breakthroughMovementImpossible']


def test_breakthrough_cannot_spend_everything_away_before_rolling_will(grenade_game,monkeypatch):
    from app.services.character_rules import before_move
    actor=grenade_game['actor_location'];actor.character.data['basic']={'background':{'name':'Прорывник'}}
    actor.movement_points_max=10;actor.movement_points_current=10
    monkeypatch.setattr('app.services.combat.random.randint',lambda a,b:1)
    with pytest.raises(ValidationError,match='в сторону противника'):
        before_move(actor,{'path':[(2.1,5.2),(1.1,5.2)],'distance':1},'backward_sideways')
    assert actor.movement_points_current==10


@pytest.mark.parametrize('category,falls',[('Лёгкая',True),('Тяжелая',False),('Экзоскелет',False)])
def test_heavy_load_respects_modification_category(grenade_game,monkeypatch,category,falls):
    from app.services.character_rules import shotgun_effects
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    actor.character.data['features']={'specialTraits':[{'name':'Тяжелая навеска'}]}
    target.character.data['equipment']={'armor':{'attributes':{'modification_category':category}}}
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:1)
    outcome=shotgun_effects(actor,target,{'subcategory':'Дробовики'},{'caliber':'12*70'},'chest',100,10)
    assert bool(outcome.get('heavy_load'))==falls
    assert (target.posture=='prone')==falls


@pytest.mark.parametrize('name,falls', [
    ('12x70 Пуля', True),
    ('12x70 Картечь', True),
    ('12x70 Газовый', False),
    ('12x70 Светошумовой', False),
])
def test_heavy_load_uses_catalog_ammo_profile(grenade_game, monkeypatch, name, falls):
    from app.models import LocationObject
    from app.services.character_rules import shotgun_effects
    from app.services.equipment_catalog import load_catalog

    actor, target = grenade_game['actor_location'], grenade_game['target_location']
    actor.character.data['features'] = {'specialTraits': [{'name': 'Тяжелая навеска'}]}
    target.character.data['weapons'] = [{'id': 'sidearm', 'name': 'Пистолет Зосимова'}]
    target.drawn_weapon_index = 0
    round_item = next(item for item in load_catalog() if item['name'] == name)
    weapon = {'fixedAmmo': [{**round_item, 'quantity': 1}]}
    profile, _ = CombatService._ranged_damage_profile(weapon)
    monkeypatch.setattr('app.services.combat.random.randint', lambda *args: 1)

    result = shotgun_effects(actor, target, weapon, profile, 'chest', 100, 10)

    if falls:
        check = result['heavy_load']
        assert check['difficulty'] == 12 and not check['success']
        assert target.posture == 'prone'
        assert target.character.data['weapons'] == []
        drop = check['drop_weapon']
        assert drop['ground_object_event'] == 'created'
        assert db.session.get(LocationObject, drop['ground_object_id']).properties['contents'][0]['id'] == 'sidearm'
    else:
        assert 'heavy_load' not in result
        assert target.posture != 'prone'
        assert target.drawn_weapon_index == 0


def test_torturer_scream_reaches_all_not_deaf_without_visibility(grenade_game,monkeypatch):
    from app.services.character_rules import shotgun_effects
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    actor.character.data['features']={'specialTraits':[{'name':'Чернобыльский пыточник'}]}
    target.character.data['health']['zones']={'leftArm':{'current':0,'max':100}}
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:1)
    heard=shotgun_effects(actor,target,{'subcategory':'Дробовики'},{},'left_arm',100,20)['torturer_scream']
    assert [entry['character_id'] for entry in heard]==[target.character_id]
    target.character.data['health']['deafness']=90
    assert shotgun_effects(actor,target,{'subcategory':'Дробовики'},{},'left_arm',100,20)['torturer_scream']==[]


@pytest.mark.parametrize('condition',['dead','critical','pain_shock','active'])
def test_torturer_checks_victim_after_damage(grenade_game,monkeypatch,condition):
    from app.services.character_rules import shotgun_effects
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    actor.character.data['features']={'specialTraits':[{'name':'Чернобыльский пыточник'}]}
    target.character.data['health']['zones']={'leftArm':{'current':0,'max':100}}
    original=CombatService._character_condition
    monkeypatch.setattr(CombatService,'_character_condition',lambda data:{'state':condition} if data is target.character.data else original(data))
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:1)
    outcome=shotgun_effects(actor,target,{'subcategory':'Дробовики'},{},'left_arm',100,20)
    assert ('torturer_scream' in outcome)==(condition in {'active','pain_shock'})


@pytest.mark.parametrize('in_combat',[False,True])
def test_torturer_shot_synchronizes_a_distant_listeners_sheet(client, grenade_game, auth_headers, monkeypatch,in_combat):
    from app.models import LobbyCharacter, LocationCharacter
    from app.services.health import apply_health_maximums

    game = grenade_game
    actor, target = game['actor_location'], game['target_location']
    target.pos_x, target.pos_y = 6, 5
    target_data = deepcopy(target.character.data)
    target_data['health'] = {'current': 700, 'max': 700, 'effects': []}
    apply_health_maximums(target_data)['zones']['leftArm']['current'] = 5
    target.character.data = target_data
    data = deepcopy(actor.character.data)
    data['features'] = {'specialTraits': [{'name': 'Чернобыльский пыточник'}]}
    data['weapons'] = [{'id': 'shotgun', 'name': 'Дробовик', 'subcategory': 'Дробовики', 'range': 20,
        'ergonomics': 100, 'durability': 100, 'maxDurability': 100, 'fixedMagazine': True, 'ammo': 3,
        'fixedAmmo': [{'name': '12×70', 'quantity': 3, 'attributes': {'damage': 20, 'caliber': '12x70'}}],
        'attributes': {'noise': 0, 'fire_rate': 5, 'magazine_size': 3}}]
    actor.character.data = data
    actor.drawn_weapon_index = 0
    listener = LobbyCharacter(lobby_id=game['lobby'].id, owner_id=game['target_user']['id'],
        name='Слушатель', data={'health': {'current': 700, 'max': 700, 'effects': [], 'stress': 0}})
    db.session.add(listener)
    db.session.flush()
    placed=LocationCharacter(location_id=actor.location_id, character_id=listener.id, pos_x=28, pos_y=28)
    db.session.add(placed);db.session.flush()
    if in_combat:
        state=LocationCombatState.query.filter_by(location_id=actor.location_id).one()
        state.turn_order=[*(state.turn_order or []),placed.id]
    db.session.commit()

    updates = []
    monkeypatch.setattr('app.lobbies.emit_character_update', lambda update: updates.append(update))
    monkeypatch.setattr('app.services.combat.random.randint', lambda a, b: 20 if (a, b) == (1, 20) else b)
    monkeypatch.setattr(CombatService, '_random_hit_zone', lambda *args: 'left_arm')
    monkeypatch.setattr(CombatService, '_narrative_skill_check', lambda *args, **kwargs: {'roll': 1, 'total': 1})
    response = client.post(f"/lobbies/{game['lobby'].id}/locations/{actor.location_id}/combat/action",
        headers=auth_headers(game['actor_user']), json={'location_character_id': actor.id,
        'action_key': 'attack', 'weapon_index': 0, 'fire_mode': 'unaimed', 'shot_count': 1,
        'action_points': 2, 'target_character_id': target.character_id})
    assert response.status_code == 200, response.json
    attack = response.json['attack']
    assert listener.id not in {entry['character_id'] for entry in attack.get('noise_targets', [])}
    check = next((check for check in attack['results'][0]['torturer_scream'] if check['character_id'] == listener.id),None)
    if in_combat:
        assert check['difficulty'] == 15 and not check['success']
        assert listener.data['health']['stress'] == 2
        assert any(update['character_id'] == listener.id and update['source'] == 'combat' for update in updates)
    else:
        assert check is None and listener.data['health']['stress']==0


def sniper_position_case(case):
    from app.models import LocationObject
    from app.services.character_rules import meta
    actor=case['actor_location'];state=LocationCombatState.query.filter_by(location_id=actor.location_id).one()
    state.status='active';state.round_number=4;state.turn_order=[actor.id,case['target_location'].id];state.current_location_character_id=actor.id
    actor.character.data['basic']={'background':{'name':'Снайпер'}}
    meta(actor)['sniperOldCover']={'id':None,'pending':True,'expires_after_round':5}
    from sqlalchemy.orm.attributes import flag_modified
    flag_modified(actor.character,'data')
    cover=LocationObject(location_id=actor.location_id,type='cover',tile_x=8,tile_y=5,properties={'dimensions':{'width':1,'depth':1,'height':2}})
    db.session.add(cover);db.session.commit()
    return actor,state,cover


def test_sniper_blocks_fire_without_charging_and_accepts_full_straight_move(grenade_game):
    from app.services.sniper_position import record_move, status, require_reposition
    actor, state, cover = sniper_position_case(grenade_game)
    assert status(actor, state) == {'blocked': True, 'expires_after_round': 5}
    before = deepcopy(actor.character.data)
    ap = actor.action_points_current
    with pytest.raises(ValidationError):
        CombatService.perform_action(actor.location_id, grenade_game['lobby'].gm_id, actor.id,
                                     'attack', fire_mode='unaimed', action_points=2)
    assert actor.action_points_current == ap
    assert_same_game_state(actor.character.data, before)
    actor.cover_object_id = cover.id
    actor.movement_points_max = 5
    record_move(actor, state, {'path': [(0, 0), (2, 0)]}, 'walk', 2)
    assert status(actor, state)['blocked']
    record_move(actor, state, {'path': [(2, 0), (5, 0)]}, 'walk', 3)
    require_reposition(actor, state)


def test_sniper_expiry_is_end_of_next_round_or_combat_end(grenade_game):
    from app.services.sniper_position import expire,status
    from app.services.character_rules import meta
    actor,state,cover=sniper_position_case(grenade_game)
    state.round_number=5;expire(actor.location_id,state)
    assert status(actor,state)['blocked']
    state.round_number=6;expire(actor.location_id,state)
    assert status(actor,state) is None
    meta(actor)['sniperOldCover']={'id':None,'pending':True,'expires_after_round':7}
    CombatService.end_combat(actor.location_id,grenade_game['lobby'].gm_id)
    assert 'sniperOldCover' not in meta(actor)


def test_sniper_full_movement_clears_requirement_through_movement_service(grenade_game):
    from app.services.sniper_position import status

    actor, state, _ = sniper_position_case(grenade_game)
    actor.pos_x, actor.pos_y = 2, 5
    actor.facing_x, actor.facing_y = 1, 0
    actor.movement_points_current = actor.movement_points_max = 2
    db.session.commit()
    CombatService.move_character(actor.location_id, grenade_game['lobby'].gm_id, actor.character_id,
                                 4, 5, movement_mode='walk')
    assert actor.movement_points_current == 0
    assert status(actor, state) is None


@pytest.mark.parametrize('end,mode', [((0, 0), 'walk'), ((4, 0), 'run'), ((2, 2), 'walk')])
def test_sniper_rejects_reverse_turn_or_mode_change(grenade_game, end, mode):
    from app.services.sniper_position import record_move, status

    actor, state, _ = sniper_position_case(grenade_game)
    actor.movement_points_max = 4
    record_move(actor, state, {'path': [(0, 0), (2, 0)]}, 'walk', 2)
    record_move(actor, state, {'path': [(2, 0), end]}, mode, 2)
    assert status(actor, state)['blocked']


def test_sniper_expiry_follows_real_turn_order(grenade_game):
    from app.services.character_rules import meta
    actor,state,_=sniper_position_case(grenade_game);other=grenade_game['target_location']
    gm=grenade_game['lobby'].gm_id
    for participant in (actor,other):CombatService.end_turn(actor.location_id,gm,participant.id)
    assert state.round_number==5 and meta(actor)['sniperOldCover']['pending']
    for participant in (actor,other):CombatService.end_turn(actor.location_id,gm,participant.id)
    assert state.round_number==6 and 'sniperOldCover' not in meta(actor)


def test_sniper_failed_kill_check_records_following_round(grenade_game,monkeypatch):
    from app.services.character_rules import after_kill,meta
    actor,state,_=sniper_position_case(grenade_game);target=grenade_game['target_location']
    target.character.data['health']['current']=0
    monkeypatch.setattr(CombatService,'_character_condition',lambda data:{'state':'dead'} if data is target.character.data else {'state':'active'})
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:1)
    after_kill(actor,target,True)
    assert meta(actor)['sniperOldCover']['expires_after_round']==5


@pytest.mark.parametrize('source',['team','world_group'])
def test_firefighter_straight_radius_requires_two_actual_allies(grenade_game,source):
    from app.models import LobbyCharacter,LocationCharacter,WorldGroup
    from app.services.character_rules import refresh_nearby
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    actor.character.data={**deepcopy(actor.character.data),'basic':{'background':{'name':'Пожарный'}}}
    actor.team_name=target.team_name='Один отряд';target.pos_x,target.pos_y=actor.pos_x+2,actor.pos_y
    third=LobbyCharacter(lobby_id=actor.character.lobby_id,owner_id=actor.character.owner_id,name='Союзник',data=deepcopy(target.character.data));db.session.add(third);db.session.flush()
    ally=LocationCharacter(character_id=third.id,location_id=actor.location_id,pos_x=actor.pos_x+3,pos_y=actor.pos_y,team_name='Один отряд');db.session.add(ally)
    if source=='world_group':
        actor.team_name=target.team_name=ally.team_name=None
        db.session.add(WorldGroup(lobby_id=actor.character.lobby_id,name='Группа',tile_x=0,tile_y=0,created_by=grenade_game['lobby'].gm_id,member_character_ids=[actor.character_id,target.character_id,third.id]))
    db.session.commit()
    refresh_nearby(actor.location_id)
    assert CombatService._skill_value(actor.character.data,'skills.physical.strength')==12
    ally.floor_level=7;refresh_nearby(actor.location_id)
    assert CombatService._skill_value(actor.character.data,'skills.physical.strength')==10
    ally.floor_level=0
    ally.pos_x=actor.pos_x+16;refresh_nearby(actor.location_id)
    assert CombatService._skill_value(actor.character.data,'skills.physical.strength')==10


@pytest.mark.parametrize('background,difficulty', [('Истинный пацифист', 15), ('Контрактник', 8)])
@pytest.mark.parametrize('fire_mode,cost', [('unaimed', 2), ('rapid', 1)])
def test_failed_will_spends_ap_without_ammo_then_allows_retry(grenade_game, monkeypatch, background, difficulty, fire_mode, cost):
    from app.services.action_journal import entries

    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    target.pos_x,target.pos_y=actor.pos_x+3,actor.pos_y
    target.character.data = {**deepcopy(target.character.data), 'basic': {'tags': ['Военный']}}
    actor.character.data={**deepcopy(actor.character.data),'basic':{'background':{'name':background}},
        'weapons':[{'id':'rifle','category':'weapon','subcategory':'Винтовки','accuracy':100,'ergonomics':100,'damage':1,'range':20,'ammo':10,'attributes':{'damage':1,'range':20,'min_strength':0}}]}
    actor.drawn_weapon_index=0;db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint',lambda low,high:1)
    def attack(mode=fire_mode, price=cost):
        return CombatService.perform_action(actor.location_id, grenade_game['lobby'].gm_id, actor.id, 'attack',
            weapon_index=0, fire_mode=mode, shot_count=1, action_points=price, target_character_id=target.character_id)
    before=actor.action_points_current;failed=attack()
    assert failed['narrative_action']['blocked_by_will']
    assert failed['narrative_action']['checks'][0]['difficulty'] == difficulty
    assert failed['narrative_action']['action_points'] == cost
    assert actor.action_points_current == before - cost
    assert actor.character.data['weapons'][0]['ammo']==10
    assert actor.rapid_fire_round is None
    entry = entries(actor.character)[-1]
    assert f'против СЛ {difficulty}' in entry['outcome']
    assert entry['status_label'] == 'Сорвано'
    assert entry['action_points'] == cost
    monkeypatch.setattr('app.services.combat.random.randint',lambda low,high:20)
    success=attack();assert success['attack']['hits']==1
    assert actor.character.data['weapons'][0]['ammo']==9
    assert target.character_id in actor.character.data['health']['combatMeta']['harmAllowedTargets']
    if fire_mode == 'rapid':
        assert actor.rapid_fire_round == 1
    def no_more_will_checks(*args, **kwargs):
        pytest.fail('Успешная проверка Воли уже сохранена для этой цели')
    monkeypatch.setattr(CombatService, '_narrative_skill_check', no_more_will_checks)
    assert attack('unaimed', 2)['attack']
    assert actor.character.data['weapons'][0]['ammo'] == 8


@pytest.mark.parametrize('background,will_bonus', [(None, 2), ('Контрактник', 4)])
def test_contractor_military_slang_and_pain_shock_checks(grenade_game, monkeypatch, background, will_bonus):
    from app.services.character_rules import harm_check
    from app.services.character_traits import passive_profile

    actor, target = grenade_game['actor_location'], grenade_game['target_location']
    data = deepcopy(actor.character.data)
    data['skills']['physical']['will'] = {'base': 14}
    data['skills']['physical']['shooting'] = {'base': 10}
    if background:
        data['basic'] = {'background': {'name': background}}
    actor.character.data = data
    assert passive_profile(data)['knows_military_slang'] is bool(background)
    assert harm_check(actor, target, True) is None
    for pain, expected in ((3, 0 if background else -3), (4, -1 if background else -4)):
        data['health']['painLevel'] = pain
        assert CombatService._health_roll_modifier(data, 'skills.physical.shooting') == expected
    data['health']['painLevel'] = 6
    monkeypatch.setattr('app.services.combat.random.randint', lambda a, b: 8)
    check = CombatService._resolve_pain_shock_check(actor, 1)
    assert check['will_bonus'] == will_bonus and check['difficulty'] == 12 - will_bonus
    assert check['success'] is bool(background)
    assert CombatService._pain_shock_recovery_difficulty(data, medicine_bonus=2) == (10 - will_bonus, will_bonus)


def test_pacifist_fails_will_before_throwing_an_item_at_a_human(grenade_game, monkeypatch):
    from app.models import LocationObject

    actor, target = grenade_game['actor_location'], grenade_game['target_location']
    target.pos_x, target.pos_y = 5.2, 4.9
    data = deepcopy(actor.character.data)
    data['basic'] = {'background': {'name': 'Истинный пацифист'}}
    stone = {'id': 'throw-stone', 'name': 'Камень', 'category': 'misc', 'quantity': 1, 'weight': .4}
    data['inventory'] = {'pockets': [stone]}
    actor.character.data = data
    db.session.commit()
    monkeypatch.setattr(CombatService, '_narrative_skill_check', lambda *args, **kwargs: {'roll': 14, 'total': 14})
    def fail_throw(*args, **kwargs):
        pytest.fail('Предмет не должен вылететь после провала Воли')
    monkeypatch.setattr('app.services.brigadier_order.boost_roll', fail_throw)
    result = CombatService.perform_action(actor.location_id, grenade_game['actor_user']['id'], actor.id,
        'throw_item', item_path=['inventory', 'pockets', 0], item_id=stone['id'], target_x=5, target_y=5)
    assert result['narrative_action']['blocked_by_will']
    # Два ОД за бросок и один за извлечение из кармана.
    assert result['narrative_action']['action_points'] == 3
    assert actor.action_points_current == 17
    assert actor.character.data['inventory']['pockets'] == [stone]
    assert not LocationObject.query.filter_by(location_id=actor.location_id, type='ground_item').first()


@pytest.mark.parametrize('background,traits,target_trait,expected', [
    ({}, [], 'Маленький размер. Точность при стрельбе -2', -2),
    ({'ruleId': 'background-av'}, [], 'Маленький размер. Точность при стрельбе -2', 0),
    ({'name': 'Утиный стрелок'}, [], 'Маленький размер. Точность при стрельбе -2', 0),
    ({}, [{'name': 'Утиный стрелок'}], 'Маленький размер. Точность при стрельбе -2', -2),
    ({}, [], 'Крошечный размер. Точность при стрельбе -5', -5),
    ({'ruleId': 'background-av'}, [], 'Крошечный размер. Точность при стрельбе -5', -3),
    ({'ruleId': 'background-av'}, [], 'Большой размер. Точность при стрельбе +4', 4),
    ({'ruleId': 'background-av'}, [], 'Особая защита. Точность при стрельбе -3', -3),
])
def test_duck_shooter_adjusts_small_and_tiny_targets_in_paid_shot(grenade_game, monkeypatch, background, traits, target_trait, expected):
    case = grenade_game
    actor, target = case['actor_location'], case['target_location']
    target.pos_x, target.pos_y = actor.pos_x + 3, actor.pos_y
    data = deepcopy(actor.character.data)
    data['basic'] = {'background': background}
    data['features'] = {'specialTraits': traits}
    data['weapons'] = [{'id': 'duck-rifle', 'category': 'weapon', 'subcategory': 'Винтовки',
                        'accuracy': 100, 'ergonomics': 100, 'damage': 1, 'range': 20, 'ammo': 10,
                        'attributes': {'damage': 1, 'range': 20, 'min_strength': 0}}]
    actor.character.data = data
    target.character.data = {**deepcopy(target.character.data), 'mutant': {'traits': [target_trait]}}
    actor.drawn_weapon_index = 0
    db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint', lambda *_: 20)
    before = actor.action_points_current
    result = CombatService.perform_action(actor.location_id, case['lobby'].gm_id, actor.id, 'attack',
        weapon_index=0, fire_mode='unaimed', shot_count=1, action_points=2,
        target_character_id=target.character_id, pending_action_id='duck-shot')
    assert result['attack']['mutant_target_accuracy_modifier'] == expected
    assert actor.action_points_current == before - 2
    assert actor.character.data['weapons'][0]['ammo'] == 9
    with pytest.raises(ConflictError, match='уже принято'):
        CombatService.perform_action(actor.location_id, case['lobby'].gm_id, actor.id, 'attack',
            weapon_index=0, fire_mode='unaimed', shot_count=1, action_points=2,
            target_character_id=target.character_id, pending_action_id='duck-shot')
    assert actor.action_points_current == before - 2
    assert actor.character.data['weapons'][0]['ammo'] == 9


def test_tolik_ignores_delayed_and_periodic_pain_too():
    from app.services.effects import apply_periodic_effects_to_health,advance_timed_effects
    data={'basic':{'background':{'name':'Дядя Толик'}},'health':{'painLevel':0,'intoxication':100}}
    effect={'type':'periodic_adjustment','remaining':1,'adjustments':[{'field':'painLevel','delta':4}]}
    apply_periodic_effects_to_health(data['health'],[effect],character_data=data)
    assert data['health']['painLevel']==0
    advance_timed_effects(data['health'],[{'type':'delayed_adjustment','remaining':1,'tick':'time_elapsed','time_unit':'minute','adjustments':[{'field':'painLevel','delta':3}]}],60,character_data=data)
    assert data['health']['painLevel']==0


@pytest.mark.parametrize('roll,accepted', [(20, True), (21, False)])
@pytest.mark.parametrize('source,pain', [
    ('damage', 4), ('trauma', 5), ('fire', 2), ('gas', 4), ('medicine', 2), ('artifact', 1),
])
def test_tolik_rolls_once_for_each_pain_source(grenade_game, monkeypatch, source, pain, roll, accepted):
    from app.services.artifact_effects import apply_artifact_world_movement
    from app.services.burning import ignite, tick
    from app.services.equipment_catalog import load_catalog
    from app.services.general_consumable import _apply_profile
    from app.services.sniper_trauma import apply_trauma
    from app.services.world_rules import artifact_catalog

    target = grenade_game['actor_location']
    data = deepcopy(target.character.data)
    data['basic'] = {'background': {'name': 'Дядя Толик'}}
    data['health'].update(intoxication=80, painLevel=0)
    target.character.data = data
    db.session.commit()
    data = target.character.data
    draws = []
    monkeypatch.setattr('app.services.effects.random', SimpleNamespace(
        randint=lambda low, high: draws.append((low, high)) or roll,
    ))
    if source == 'damage':
        CombatService._apply_damage_pain(data, 150, 1, 'combat_damage')
    elif source == 'trauma':
        data['health']['organs'] = {'leftLung': {'current': 40, 'max': 40}}
        rules = {'fracture': False, 'bleeding': None, 'pain': 0, 'shock': False,
                 'organ': 'leftLung', 'fall_or_drop': False}
        apply_trauma(target, data, {'area': 'chest'}, rules, 40, None, True)
        assert data['health']['organs']['leftLung']['current'] == 0
    elif source == 'fire':
        ignite(target, 1, source='Огонь', damage=10)
        tick(target, 1)
    elif source == 'gas':
        CombatService._apply_area_effect_to_character(
            {'type': 'gas', 'x': target.pos_x, 'y': target.pos_y, 'radius': 3, 'pain': 4}, target, 1,
        )
    elif source == 'artifact':
        artifact = next(row for row in artifact_catalog() if row['name'] == 'Отголосок')
        apply_artifact_world_movement(data, artifact={'name': artifact['name'], 'attributes': artifact})
    else:
        item = next(row for row in load_catalog() if row['name'] == 'Стимулятор Бык')
        profile = item['attributes']['consumable']
        _apply_profile(data['health'], profile, profile['direct'], item, in_combat=False, character_data=data)

    assert target.character.data['health']['painLevel'] == (pain if accepted else 0)
    assert draws == [(1, 100)]


def test_hunter_gets_credit_for_actual_fire_finisher_once(grenade_game,monkeypatch):
    from app.services.burning import ignite,tick
    from app.services.character_rules import advance_hunter_days
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    actor.character.data={**deepcopy(actor.character.data),'basic':{'background':{'name':'Охотник'}}}
    target.character.data={**deepcopy(target.character.data),'is_mutant':True,'health':{'current':1,'max':700,'effects':[]}}
    ignite(target,5,source='Молотов',source_character_id=actor.character_id)
    db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint',lambda a,b:b)
    tick(target,1)
    assert CombatService._character_condition(target.character.data)['state']=='dead'
    assert actor.character.data['health']['combatMeta']['hunterActivityDay']==1
    advance_hunter_days(actor.character.data,1,2)
    assert actor.character.data['health']['stress']==0


def test_hunter_gets_credit_when_a_catalog_grenade_detonates_on_later_turn(grenade_game):
    from app.services.character_rules import advance_hunter_days
    from app.services.equipment_catalog import load_catalog

    actor, target = grenade_game['actor_location'], grenade_game['target_location']
    actor.character.data = {**deepcopy(actor.character.data), 'basic': {'background': {'name': 'Охотник'}}}
    target.character.data = {**deepcopy(target.character.data), 'is_mutant': True,
                             'health': {'current': 1, 'max': 700, 'effects': []}}
    grenade = next(row for row in load_catalog() if row['name'] == 'Граната РГД-5')
    profile = CombatService._explosive_profile(grenade)
    assert profile['blast_base'] > 0
    state = LocationCombatState.query.filter_by(location_id=actor.location_id).one()
    state.pending_explosives = [{
        'id': 'hunter-grenade', 'actor_id': actor.id, 'item_name': grenade['name'],
        'trigger': 'actor_turn_start', 'round': state.round_number + 1,
        'x': target.pos_x, 'y': target.pos_y,
        'profile': {**profile, 'source_character_id': actor.character_id},
    }]
    db.session.commit()

    assert CombatService._process_pending_explosives(state, phase='actor_turn_start', actor_id=actor.id) == []
    assert 'hunterActivityDay' not in actor.character.data['health'].get('combatMeta', {})
    state.round_number += 1
    assert CombatService._process_pending_explosives(state, phase='actor_turn_start', actor_id=actor.id)
    assert CombatService._character_condition(target.character.data)['state'] == 'dead'
    assert actor.character.data['health']['combatMeta']['hunterActivityDay'] == 1
    advance_hunter_days(actor.character.data, 1, 2)
    assert actor.character.data['health']['stress'] == 0


def test_scout_cannot_reveal_territory_while_fully_blind(grenade_game,monkeypatch):
    from app.services.location_scout import inspect
    actor=grenade_game['actor_location']
    state=LocationCombatState.query.filter_by(location_id=actor.location_id).one();state.status='idle'
    actor.character.data['health']['effects']=[{'type':'blindness','value':100}]
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:pytest.fail('Слепой не бросает осмотр'))
    with pytest.raises(ValidationError,match='видеть'):inspect(actor,{})


def test_explicit_opposing_teams_override_old_world_group(grenade_game):
    from app.models import WorldGroup
    from app.services.character_rules import allied_ids
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    actor.team_name='Красные';target.team_name='Синие'
    db.session.add(WorldGroup(lobby_id=actor.character.lobby_id,name='Прежняя группа',tile_x=0,tile_y=0,created_by=grenade_game['lobby'].gm_id,member_character_ids=[actor.character_id,target.character_id]));db.session.commit()
    assert target.character_id not in allied_ids(actor)


@pytest.mark.parametrize('charges, skip_toolkits, expected_bonus', [(0, False, 3), (1, False, 6), (1, True, 3)])
def test_hunter_completed_butchering_removes_debt_and_spends_tool_charge(
        grenade_game, monkeypatch, charges, skip_toolkits, expected_bonus):
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    state=LocationCombatState.query.filter_by(location_id=actor.location_id).one();state.status='idle'
    data=deepcopy(actor.character.data);data['basic']={'background':{'name':'Охотник'}}
    data['weapons']=[{'id':'knife','name':'Охотничий нож','category':'melee_weapon','attributes':{'damage':20,'armor_piercing':100,'allowed_attacks':['Колющий']}}]
    data['health']['stress']=6;data['health']['combatMeta']={'hunterStressDebt':4}
    data.setdefault('inventory', {})['pockets'] = [
        {'name': 'Набор инструментов Охотника 50/50', 'category': 'tool', 'uses': charges, 'maxUses': 50},
    ]
    actor.character.data=data;actor.drawn_weapon_index=0
    target.character.data={**deepcopy(target.character.data),'is_mutant':True,'basic':{'mutant_type':'Кабан'},'health':{'current':0,'max':700,'effects':[{'type':'death'}]}}
    target.pos_x,target.pos_y=actor.pos_x+1,actor.pos_y;db.session.commit()
    args = actor.location_id, grenade_game['lobby'].gm_id, actor.id, target.character_id
    monkeypatch.setattr('app.services.combat.random.randint', lambda *_: pytest.fail('Предпросмотр бросил кубик'))
    before_roll = CombatService.butcher_mutant(*args, preview=True, skip_toolkits=skip_toolkits)
    assert before_roll['roll_already_made'] is False
    assert before_roll['weapon_bonus_without_toolkit'] == 3
    assert before_roll['weapon_bonus'] == expected_bonus
    assert bool(before_roll['toolkit']) == (expected_bonus == 6)
    assert not target.character.data['health'].get('combatMeta', {}).get('butcheringRoll')
    assert actor.character.data['inventory']['pockets'][0]['uses'] == charges
    monkeypatch.setattr('app.services.combat.random.randint', lambda a, b: 20)
    preview = CombatService.butcher_mutant(*args, confirmed_preview=before_roll, skip_toolkits=skip_toolkits)
    assert preview['roll']['weapon_bonus'] == expected_bonus
    assert bool(preview['roll'].get('toolkit')) == (expected_bonus == 6)
    assert CombatService.butcher_mutant(*args)['roll'] == preview['roll']
    assert actor.character.data['inventory']['pockets'][0]['uses'] == charges
    assert actor.character.data['health']['stress']==6
    result = CombatService.butcher_mutant(*args, allocation={})
    assert actor.character.data['inventory']['pockets'][0]['uses'] == (charges if skip_toolkits else 0)
    if expected_bonus == 6:
        assert result['roll']['toolkit']['charges_remaining'] == 0
    assert result['completed'] and actor.character.data['health']['stress']==2
    assert not actor.character.data['health']['combatMeta'].get('hunterStressDebt')


@pytest.mark.parametrize('risk,total', [(10, 0), (11, 22)])
def test_utilizer_butchering_points_and_risk_are_saved_before_selection(grenade_game, monkeypatch, risk, total):
    actor, target = grenade_game['actor_location'], grenade_game['target_location']
    LocationCombatState.query.filter_by(location_id=actor.location_id).one().status = 'idle'
    data = deepcopy(actor.character.data)
    data['basic'] = {'background': {'ruleId': 'background-o'}}
    data['skills']['other']['survival'] = {'base': 10, 'bonus': 0}
    data['weapons'] = [{'id': 'knife', 'name': 'Охотничий нож', 'category': 'melee_weapon',
                        'attributes': {'armor_piercing': 100, 'allowed_attacks': ['Колющий']}}]
    actor.character.data = data
    actor.drawn_weapon_index = 0
    target.character.data = {**deepcopy(target.character.data), 'is_mutant': True, 'basic': {'mutant_type': 'Кабан'},
                             'health': {'current': 0, 'max': 700, 'effects': [{'type': 'death'}]}}
    target.pos_x, target.pos_y = actor.pos_x + 1, actor.pos_y
    db.session.commit()
    calls = []
    def roll(lower, upper):
        calls.append((lower, upper))
        return risk if upper == 100 else 19
    monkeypatch.setattr('app.services.combat.random.randint', roll)
    args = actor.location_id, grenade_game['lobby'].gm_id, actor.id, target.character_id
    first = CombatService.butcher_mutant(*args)['roll']
    assert first['utilizer_risk_roll'] == risk
    assert first['total'] == total
    assert CombatService.butcher_mutant(*args)['roll'] == first
    if risk == 10:
        with pytest.raises(ValidationError, match='не хватает очков'):
            CombatService.butcher_mutant(*args, allocation={'meat': 1})
    assert calls == [(1, 20), (1, 100)]


def test_helper_deferred_payment_clears_penalty_only_when_fully_paid(grenade_game):
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    data=deepcopy(actor.character.data);data['basic']={'background':{'name':'Помощник'}}
    actor.character.data=data;actor.action_points_current=1
    state=LocationCombatState.query.filter_by(location_id=actor.location_id).one();state.round_number=4
    db.session.commit();CombatService._update_helper_penalties(state)
    CombatService.reserve_reaction(actor.location_id,grenade_game['actor_user']['id'],actor.id,action_points=4,
        kind='help',help_target_character_id=target.character_id,help_action_label='Действие',help_skill_path='skills.other.engineering')
    assert CombatService._health_roll_modifier(actor.character.data,'skills.other.engineering')==-3
    actor.action_points_current=2;CombatService._pay_turn_obligations(actor)
    assert CombatService._health_roll_modifier(actor.character.data,'skills.other.engineering')==-3
    actor.action_points_current=2;CombatService._pay_turn_obligations(actor)
    assert actor.action_points_current==1
    assert actor.character.data['health']['combatMeta']['lastPaidHelpRound']==4
    assert CombatService._health_roll_modifier(actor.character.data,'skills.other.engineering')==0


def test_polished_machine_gun_in_nested_backpack_restores_half_actual_loss(grenade_game):
    actor=grenade_game['actor_location'];data=deepcopy(actor.character.data)
    data['features']={'specialTraits':[{'name':'Протёрт до блеска'}]}
    gun={'id':'machine-gun','category':'weapon','subcategory':'Пулеметы','durability':100,'maxDurability':100}
    CombatService._apply_weapon_wear(gun,23)
    data['weapons']=[];data['inventory']['backpack']=[{'name':'Кейс','contents':[gun]}]
    actor.character.data=data;db.session.commit()
    CombatService.end_combat(actor.location_id,grenade_game['lobby'].gm_id)
    saved=actor.character.data['inventory']['backpack'][0]['contents'][0]
    assert saved['durability']==88 and '_combatDurabilityLoss' not in saved


def test_polished_catalog_machine_gun_restores_wear_from_actual_jam_in_nested_backpack(grenade_game, monkeypatch):
    from app.models.templates import ItemTemplate
    from app.services.character_starting_purchase import item_from_template
    from app.services.equipment_catalog import load_catalog

    names = ('Ручной пулемет Марьянова-39', 'Магазин Автоматный Марьянова 5.45x39', '5.45x39', 'Большой рюкзак')
    templates = {row['name']: ItemTemplate(**row) for row in load_catalog() if row['name'] in names}
    db.session.add_all(templates.values())
    db.session.flush()
    gun, magazine, ammo, backpack = (item_from_template(templates[name]) for name in names)
    ammo['quantity'] = 5
    magazine['ammo'] = [ammo]
    gun.update(durability=75, installedMagazine=magazine)
    actor, target = grenade_game['actor_location'], grenade_game['target_location']
    data = deepcopy(actor.character.data)
    data['features'] = {'specialTraits': [{'name': 'Протёрт до блеска'}]}
    data['skills']['physical']['strength']['base'] = gun['attributes']['min_strength']
    data['weapons'] = [gun]
    actor.character.data = data
    actor.drawn_weapon_index = 0
    target.pos_x, target.pos_y = 6, 5
    db.session.commit()

    def roll(low, high):
        if high == 20:
            return 1
        if high == 6:
            return 3
        return high

    monkeypatch.setattr('app.services.combat.random.randint', roll)
    CombatService.perform_action(
        actor.location_id, grenade_game['lobby'].gm_id, actor.id, 'attack',
        weapon_index=0, fire_mode='unaimed', shot_count=1, action_points=2,
        target_character_id=target.character_id,
    )
    data = deepcopy(actor.character.data)
    fired_gun = data['weapons'].pop()
    jam, = CombatService._weapon_jams(fired_gun)
    assert jam['result'] == 3 and jam['durability_loss_applied'] == 3
    assert fired_gun['durability'] == 70 and fired_gun['_combatDurabilityLoss'] == 5
    backpack['contents'] = [fired_gun]
    data['inventory']['backpack'] = [backpack]
    actor.character.data = data
    actor.drawn_weapon_index = None
    db.session.commit()

    CombatService.end_combat(actor.location_id, grenade_game['lobby'].gm_id)
    saved = actor.character.data['inventory']['backpack'][0]['contents'][0]
    assert saved['id'] == gun['id'] and saved['durability'] == 72
    assert '_combatDurabilityLoss' not in saved
    assert CombatService._weapon_jams(saved)[0]['id'] == jam['id']


@pytest.mark.parametrize('trait_owner, expected', [('giver', 74), ('recipient', 87)])
def test_polished_machine_gun_follows_current_holder_and_includes_combat_drop(grenade_game, trait_owner, expected):
    from app.services.container_transfer import ContainerTransferService

    giver, recipient = grenade_game['actor_location'], grenade_game['target_location']
    giver.pos_x, giver.pos_y = 2.1, 5.2
    recipient.pos_x, recipient.pos_y = 3, 5
    gun = {'id': 'passed-machine-gun', 'category': 'weapon', 'subcategory': 'Пулеметы',
           'quantity': 1, 'durability': 100, 'maxDurability': 100}
    CombatService._apply_weapon_wear(gun, 23)
    for label, actor in (('giver', giver), ('recipient', recipient)):
        data = deepcopy(actor.character.data)
        data['inventory']['backpack'] = [gun] if actor == giver else []
        if label == trait_owner:
            data['features'] = {'specialTraits': [{'name': 'Протёрт до блеска'}]}
        actor.character.data = data
    db.session.commit()

    _, ground, _ = ContainerTransferService.drop(grenade_game['lobby'].id, giver.location_id,
        grenade_game['actor_user']['id'], {'character_id': giver.character_id,
            'character_revision': giver.character.revision, 'item_path': ['inventory', 'backpack', 0],
            'amount': 1, 'expected_item': gun})
    assert (ground.tile_x, ground.tile_y) == (2, 5)
    assert ground.properties['contents'][0]['durability'] == 74
    CombatService.end_turn(giver.location_id, grenade_game['actor_user']['id'], giver.id)
    received = deepcopy(ground.properties['contents'][0])
    ContainerTransferService.transfer(grenade_game['lobby'].id, ground.id, grenade_game['target_user']['id'], {
        'character_id': recipient.character_id, 'character_revision': recipient.character.revision,
        'direction': 'to_character', 'item_path': ['contents', 0], 'amount': 1,
        'object_revision': ground.revision, 'expected_item': received,
    })
    CombatService.end_combat(giver.location_id, grenade_game['lobby'].gm_id)
    saved = recipient.character.data['inventory']['backpack'][0]
    assert saved['id'] == gun['id'] and saved['durability'] == expected
    assert '_combatDurabilityLoss' not in saved


def test_fast_hands_reduces_fixed_weapon_loading_but_not_inventory_magazines(app):
    from app.services.ammo_loading import load_ammunition
    data={'features':{'specialTraits':[{'name':'Быстрые руки'}]},'inventory':{'pockets':[
        {'id':'ammo','name':'Патрон','category':'ammo','quantity':6,'attributes':{'caliber':'9x19'}}]},
        'weapons':[{'id':'gun','name':'Оружие','subcategory':'Пистолеты','attributes':{'caliber':'9x19','fixedMagazine':True,'magazine_size':6}}],
        'combatMagazineLoading':{'targetType':'fixed','weaponIndex':0,'sourceId':'ammo'}}
    request={'source_path':['inventory','pockets',0],'weapon_index':0,'quantity':1,'action_points':1,'free_actions':0}
    result=load_ammunition(data,request,combat=True)
    assert result['quantity']==1 and data['inventory']['pockets'][0]['quantity']==5
    data['inventory']['pockets'].append({'id':'mag','name':'Магазин','category':'magazine','quantity':1,'attributes':{'caliber':'9x19','capacity':10},'ammo':[]})
    data['combatMagazineLoading']={'targetType':'inventory','targetId':'mag','sourceId':'ammo'}
    request.pop('weapon_index');request.update(target_path=['inventory','pockets',1],quantity=3)
    with pytest.raises(ValidationError,match='оплачена'):load_ammunition(data,request,combat=True)


@pytest.mark.parametrize('launcher,ammunition,wrong', [
    ('ВОГ-25', 'Подствольная граната Вог-25', 'Подствольная граната N-101-2'),
    ('N-101-2', 'Подствольная граната N-101-2', 'Подствольная граната Вог-25'),
    ('ВОГ-25', 'Подствольный дымовой', 'Граната РГД-5'),
])
def test_fast_hands_reduces_underbarrel_reload_without_discounting_retrieval(grenade_game, launcher, ammunition, wrong):
    actor=grenade_game['actor_location'];data=deepcopy(actor.character.data)
    data['features']={'specialTraits':[{'name':'Быстрые руки'}]}
    data['weapons']=[{'id':'rifle','installedModules':[{'attributes':{'type':'grenade_launcher','caliber':launcher}}]}]
    data['inventory']['pockets']=[{'id':'round','name':ammunition,'category':'grenade','quantity':1},
                                  {'id':'wrong-round','name':wrong,'category':'grenade','quantity':1}]
    actor.character.data=data;db.session.commit()
    before = actor.action_points_current
    with pytest.raises(ValidationError, match='Калибр гранаты не подходит'):
        CombatService.perform_action(actor.location_id,grenade_game['lobby'].gm_id,actor.id,'reload_underbarrel',
            weapon_index=0,item_path=['inventory','pockets',1])
    assert actor.action_points_current == before
    result=CombatService.perform_action(actor.location_id,grenade_game['lobby'].gm_id,actor.id,'reload_underbarrel',
        weapon_index=0,item_path=['inventory','pockets',0])
    assert result['reload_underbarrel']['action_points']==5
    assert result['reload_underbarrel']['inventory_retrieval_action_points']==1
    assert actor.character.data['weapons'][0]['installedModules'][0]['loadedGrenade']['name'] == ammunition


@pytest.mark.parametrize('posture,mode,cost,limit',[
    ('sitting','walk',4,10),('sitting','run',2,20),('prone','walk',8,5),('prone','backward_sideways',16,5),
])
@pytest.mark.parametrize('saved_trait', [
    {'name': 'Гусь и гусеничка'}, {'ruleId': 'trait-f22'}, {'templateId': -20030}, {'templateId': '-20030'},
])
def test_goose_changes_both_route_cost_and_distance_limit(posture,mode,cost,limit,saved_trait):
    data={'features':{'specialTraits':[saved_trait]}}
    CombatService._validate_posture_movement(posture,mode,data)
    assert CombatService._movement_route_cost({'distance':4,'cost':4},mode,posture,data)['movement_points']==cost
    assert CombatService._movement_distance_limit(mode,posture,False,0,data)==limit


def test_legacy_goose_from_seeded_template_respects_activity_and_trait_limit(grenade_game):
    from app.models.templates import ItemTemplate
    from app.services.character_creation import validate_trait_selection
    from app.services.character_traits import trait_count

    template = ItemTemplate(name='Гусь и гусеничка', category='special_trait', attributes={'ruleId': 'trait-f22'})
    db.session.add(template)
    db.session.flush()
    legacy = {'templateId': template.id}
    data = {'features': {'specialTraits': [legacy, {'templateId': -20030, 'active': False}]}}
    assert trait_count(data, 'Гусь и гусеничка') == 1
    with pytest.raises(ValidationError, match='Превышен лимит'):
        validate_trait_selection({}, {'features': {'specialTraits': [legacy, {'ruleId': 'trait-f22'}]}})


@pytest.mark.parametrize('mode',['walk','run'])
def test_sprinter_moves_on_ice_without_ap_or_slip_checks(grenade_game,monkeypatch,mode):
    actor=grenade_game['actor_location'];data=deepcopy(actor.character.data)
    data['basic']={'background':{'name':'Спринтер'}};actor.character.data=data
    actor.action_points_current=0;actor.movement_points_current=10
    location=grenade_game['location'];location.tiles_data=[[{'terrain':'ice','height':1} for _ in range(30)] for _ in range(30)]
    db.session.commit()
    monkeypatch.setattr('app.services.slippery_movement._check',lambda *args:pytest.fail('Спринтер не скользит при своей ходьбе'))
    CombatService.move_character(actor.location_id,grenade_game['lobby'].gm_id,actor.character_id,10.1,5.2,movement_mode=mode)
    assert actor.pos_x==pytest.approx(10.1) and actor.action_points_current==0
    assert actor.movement_points_current==pytest.approx(2)  # лёд — сложная местность: 8 м ×2 /2
    assert not actor.strenuous_movement_blocked_until_round
    assert CombatService._movement_distance_limit(mode,'standing',False,0,data)==20
    assert CombatService._shooting_movement_modifiers('run',character_data=data)['difficulty_penalty']==1


def test_breakthrough_requires_appropriate_weapon_actually_drawn(app):
    data=build_character('Имя',plan('Прорывник'))
    data['weapons']=[{'subcategory':'Штурмовые винтовки'},{'subcategory':'Пистолеты'}]
    actor=SimpleNamespace(character=SimpleNamespace(data=data),drawn_weapon_index=None,posture='standing')
    base=CombatService._movement_penalty(actor)
    actor.drawn_weapon_index=0;assert CombatService._movement_penalty(actor)==base-2
    actor.drawn_weapon_index=1;assert CombatService._movement_penalty(actor)==base


def test_facial_damage_changes_level_bonus_and_rolls_without_double_count(monkeypatch):
    data=build_character('Имя',plan())
    data['skills']['social']['charisma']['base']=15
    data['health'].update(organs={'leftEye':{'current':0},'nose':{'current':0}},effects=[{'type':'organ_loss','area':'leftEye'}])
    assert facial_profile(data)['charisma_level']==-10
    assert CombatService._skill_value(data,'skills.social.charisma')==5
    assert CombatService._health_roll_modifier(data,'skills.physical.shooting')==-3
    data['features']['specialTraits']=[{'name':'Вечно красив'}]
    assert facial_profile(data)['charisma_bonus']==2
    assert CombatService._base_skill_modifier(data,'skills.social.charisma')==4
    data['health']['organs'].update(leftEar={'current':0},rightEar={'current':0},rightEye={'current':0})
    monkeypatch.setattr('app.services.combat.random.randint',lambda *args:pytest.fail('Без ушей нет броска слуха'))
    assert CombatService._narrative_skill_check(data,'skills.physical.awareness.hearing')['automatic_failure']
    assert CombatService._health_roll_modifier(data,'skills.physical.melee')==-5
    assert CombatService._health_roll_modifier(data,'skills.physical.agility')==-3


def test_welder_glasses_replace_penalty_only_for_welder(monkeypatch):
    data=build_character('Имя',plan())
    data['equipment']={'glasses':{'name':'Очки Сварщика','charismaBonus':-1}}
    monkeypatch.setattr('app.services.combat.random.randint',lambda *args:10)
    assert CombatService._narrative_skill_check(data,'skills.social.charisma')['equipment_modifier']==-1
    data['features']['specialTraits']=[{'name':'Сварщик'}]
    assert CombatService._narrative_skill_check(data,'skills.social.charisma')['equipment_modifier']==1


@pytest.mark.parametrize('count,reduction',[(1,4),(2,6)])
def test_fine_work_doubles_payment_and_reduces_real_treatment_dc(client,pair,auth_headers,monkeypatch,count,reduction):
    from test_medical_procedure import install_item,selected_bleeding,payload,apply
    effect={'id':'bleed','type':'bleeding_external_light','area':'leftArm'}
    template,profile,item=install_item(pair,'Бинт','Останавливает Слабое кровотечение.',effects=[effect])
    profile['direct'].update(treatment_action_points=4,treatment_time_uses_medicine=False)
    template.attributes={**template.attributes,'consumable':profile}
    data=deepcopy(pair['actor_character'].data);data['features']={'specialTraits':[{'name':'Тонкая работа'}]*count}
    pair['actor_character'].data=data;db.session.commit()
    application={**selected_bleeding(profile,effect),'fineWork':True,'actionPoints':8}
    monkeypatch.setattr('app.services.medical_procedure.random.randint',lambda *args:20)
    result=apply(client,pair,auth_headers,payload(pair,item,application))
    assert result.status_code==200,result.json
    assert result.json['medical_result']['base_difficulty']==8-reduction
    assert result.json['medical_result']['payment_details']['treatment_action_points']==8


def surgeon_case(case,*,self_treatment=False):
    actor=case['actor_location'];target=actor if self_treatment else case['target_location']
    data=deepcopy(actor.character.data);data['basic']={'background':{'name':'Хирург'}};actor.character.data=data
    target.pos_x,target.pos_y=actor.pos_x+int(target!=actor),actor.pos_y
    data=deepcopy(target.character.data)
    data['health'].update(painLevel=0,zones={'leftArm':{'current':0,'max':100}})
    target.character.data=data;db.session.commit()
    consent=None
    if target!=actor:
        from app.services.character_interaction import CharacterInteractionService as Interaction
        request=Interaction.create_request(actor.location_id,case['lobby'].gm_id,actor.id,target.character_id,'treatment')
        Interaction.respond(request['id'],case['target_user']['id'],'accept');consent=request['id']
    return actor,target,{'target_character_id':target.character_id,'target_zone':'leftArm','attribute_choice':{'consentId':consent}}


@pytest.mark.parametrize('self_treatment',[True,False])
def test_surgeon_no_kit_no_dice_restores_one_hp_with_consent_and_patient_cooldown(grenade_game,monkeypatch,self_treatment):
    actor,target,arguments=surgeon_case(grenade_game,self_treatment=self_treatment)
    before=target.character.data['health']['current'];ap=actor.action_points_current
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:pytest.fail('Хирург не делает бросок'))
    result=CombatService.perform_action(actor.location_id,grenade_game['lobby'].gm_id,actor.id,'surgeon_reduction',**arguments)
    assert result['narrative_action']['roll_required'] is False
    assert actor.action_points_current==ap-2
    health=target.character.data['health']
    assert health['zones']['leftArm']['current']==1 and health['current']==min(health['max'],before+1)
    assert health['painLevel']==5 and health['combatMeta']['surgeonReductions']['leftArm']
    data=deepcopy(target.character.data);data['health']['zones']['leftArm']['current']=0;target.character.data=data;db.session.commit()
    with pytest.raises(ValidationError,match='8-часового'):CombatService.perform_action(actor.location_id,grenade_game['lobby'].gm_id,actor.id,'surgeon_reduction',**arguments)
    assert actor.action_points_current==ap-2


def test_surgeon_deferred_cancels_if_patient_walked_away(grenade_game):
    from app.models import DeferredCombatAction
    actor,target,arguments=surgeon_case(grenade_game)
    actor.action_points_current=1;db.session.commit()
    result=CombatService.perform_action(actor.location_id,grenade_game['lobby'].gm_id,actor.id,'surgeon_reduction',pending_action_id='surgeon-away',**arguments)
    assert result['pending_action'] is True
    target.pos_x+=5;db.session.commit()
    CombatService.end_turn(actor.location_id,grenade_game['lobby'].gm_id,target.id)
    assert db.session.get(DeferredCombatAction,'surgeon-away').status=='cancelled'
    assert target.character.data['health']['zones']['leftArm']['current']==0
    assert actor.action_points_current==5


def test_surgeon_deferred_executes_once_after_payment(grenade_game):
    from app.models import DeferredCombatAction
    actor,target,arguments=surgeon_case(grenade_game)
    actor.action_points_current=1;db.session.commit()
    CombatService.perform_action(actor.location_id,grenade_game['lobby'].gm_id,actor.id,'surgeon_reduction',pending_action_id='surgeon-ready',**arguments)
    CombatService.end_turn(actor.location_id,grenade_game['lobby'].gm_id,target.id)
    assert db.session.get(DeferredCombatAction,'surgeon-ready').status=='ready'
    CombatService.perform_action(actor.location_id,grenade_game['lobby'].gm_id,actor.id,'surgeon_reduction',resume_pending_action_id='surgeon-ready',**arguments)
    assert target.character.data['health']['zones']['leftArm']['current']==1
    assert db.session.get(DeferredCombatAction,'surgeon-ready').status=='completed'
    with pytest.raises(ConflictError):CombatService.perform_action(actor.location_id,grenade_game['lobby'].gm_id,actor.id,'surgeon_reduction',resume_pending_action_id='surgeon-ready',**arguments)
    assert target.character.data['health']['painLevel']==5


@pytest.mark.parametrize('background,rest_type,healing,alcohol,pain,cooldown',[
    ('Атлет','rest',52,80,0,True),('Атлет','sleep',525,5,0,False),
    ('Дядя Толик','sleep',350,55,0,False),
])
def test_rest_applies_traits_and_patient_surgeon_reset(client,grenade_game,auth_headers,background,rest_type,healing,alcohol,pain,cooldown):
    actor=grenade_game['actor_location'];data=deepcopy(actor.character.data)
    data['basic']={'background':{'name':background}}
    data['health'].update(current=100,max=700,intoxication=80,painLevel=0,combatMeta={'surgeonReductions':{'leftArm':True}},needs={'mealsToday':3,'drinksToday':3})
    if rest_type=='sleep':data['health']['combatMeta']['sleepMode']='bed'
    actor.character.data=data;actor.character.time_active=True;db.session.commit()
    response=client.post(f"/lobbies/{grenade_game['lobby'].id}/rest",headers=auth_headers(grenade_game['actor_user']),json={'type':rest_type,'character_ids':[actor.character_id]})
    assert response.status_code==200,response.json
    health=actor.character.data['health']
    assert health['current']==100+healing and health['intoxication']==alcohol and health['painLevel']==pain
    assert bool(health['combatMeta'].get('surgeonReductions'))==cooldown


@pytest.mark.parametrize('mode,item_name,healed',[
    (None,None,0),('bed',None,350),('tent','Палатка',350),
    ('sleeping_bag','Спальный мешок',262),
])
def test_sleep_healing_depends_on_selected_place(client,grenade_game,auth_headers,mode,item_name,healed):
    from app.models.templates import ItemTemplate
    actor=grenade_game['actor_location'];data=deepcopy(actor.character.data)
    data['health'].update(current=100,max=700,needs={'mealsToday':3,'drinksToday':3})
    if mode:data['health'].setdefault('combatMeta',{})['sleepMode']=mode
    if item_name:
        template=ItemTemplate(name=item_name,category='misc',price=1,
            attributes={'import_source':'equipment_workbook'})
        db.session.add(template);db.session.flush()
        data.setdefault('inventory',{}).setdefault('pockets',[]).append(
            {'id':'sleep-gear','templateId':template.id,'name':item_name,'category':'misc','quantity':1})
    actor.character.data=data;actor.character.time_active=True;db.session.commit()
    response=client.post(f"/lobbies/{grenade_game['lobby'].id}/rest",
        headers=auth_headers(grenade_game['actor_user']),
        json={'type':'sleep','character_ids':[actor.character_id]})
    assert response.status_code==200,response.json
    assert actor.character.data['health']['current']==100+healed
    assert actor.character.data['health']['needs']['lastDay']['slept'] is True


def test_sleep_with_missing_bag_does_not_advance_world_time(client,grenade_game,auth_headers):
    actor=grenade_game['actor_location'];data=deepcopy(actor.character.data)
    data['health'].setdefault('combatMeta',{})['sleepMode']='sleeping_bag'
    actor.character.data=data;actor.character.time_active=True;db.session.commit()
    lobby=grenade_game['lobby'];before=(lobby.game_day,lobby.game_time_minutes)
    response=client.post(f'/lobbies/{lobby.id}/rest',headers=auth_headers(grenade_game['actor_user']),
        json={'type':'sleep','character_ids':[actor.character_id]})
    assert response.status_code==400,response.json
    assert (lobby.game_day,lobby.game_time_minutes)==before


def test_character_can_save_sleep_place_for_next_common_sleep(client,grenade_game,auth_headers):
    actor=grenade_game['actor_location'];headers=auth_headers(grenade_game['actor_user'])
    url=f'/lobbies/characters/{actor.character_id}'
    data=client.get(url,headers=headers).json['data']
    data['health'].setdefault('combatMeta',{})['sleepMode']='bed'
    saved=client.put(url,headers=headers,json={'data':data})
    assert saved.status_code==200,saved.json
    assert saved.json['data']['health']['combatMeta']['sleepMode']=='bed'


def test_cook_double_exhaustion_only_for_food_and_water():
    from app.lobbies import _resolve_character_day
    health={'exhaustion':0,'needs':{}}
    _resolve_character_day(health,[],slept=False,character_data={'basic':{'background':{'name':'Повар'}}})
    assert health['exhaustion']==5


@pytest.mark.parametrize('visible,mutant,expected',[(True,False,2),(False,False,0),(True,True,0)])
def test_death_extra_stress_requires_visible_human_and_is_not_repeated(grenade_game,monkeypatch,visible,mutant,expected):
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    data=deepcopy(actor.character.data);data['basic']={'background':{'name':'Математик'}}
    data['features']={'specialTraits':[{'name':'Поставлю за них свечку'}]};actor.character.data=data
    data=deepcopy(target.character.data);data['is_mutant']=mutant
    data['health']['effects']=[{'type':'death'}];target.character.data=data;db.session.commit()
    monkeypatch.setattr(CombatService,'_can_see_location_character',lambda *a:visible)
    draws=[];monkeypatch.setattr(CombatService,'apply_stress_trigger',lambda observer,amount,**kw:draws.append((observer.id,amount)))
    CombatService._notify_observed_death(target);CombatService._sync_location_effects_from_character(target)
    assert sum(amount for observer,amount in draws if observer==actor.id)==expected


def test_selected_owned_weapons_change_accuracy_per_target_without_transfer(app):
    from app.services.character_traits import selected_weapon_accuracy,validate_target_weapons
    data={'basic':{'background':{'name':'Один для бандитов\nВторой для мутантов'}},
        'weapons':[{'id':'one'},{'id':'two'}],'ruleChoices':{'targetWeapons':{'human':'one','mutant':'two'}}}
    validate_target_weapons({},data)
    assert [selected_weapon_accuracy(data,weapon,{'is_mutant':False}) for weapon in data['weapons']]==[2,-5]
    assert [selected_weapon_accuracy(data,weapon,{'is_mutant':True}) for weapon in data['weapons']]==[-5,2]
    assert selected_weapon_accuracy({},data['weapons'][0],{})==0
    invalid=deepcopy(data);invalid['ruleChoices']['targetWeapons']['human']='other-person-gun'
    with pytest.raises(ValidationError,match='собственное'):validate_target_weapons(data,invalid)
    invalid['ruleChoices']['targetWeapons']['human']='two'
    with pytest.raises(ValidationError,match='разных'):validate_target_weapons(data,invalid)


@pytest.mark.parametrize('volley_count,roll,expected',[(1,2,1),(2,2,2),(1,20,6)])
def test_post_bonus_one_per_volley_even_all_missed_without_extra_bullets(grenade_game,monkeypatch,volley_count,roll,expected):
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    data=deepcopy(actor.character.data);data['basic']={'background':{'name':'Пост принял'}}
    data['weapons']=[{'id':'rifle','damage':1,'durability':100,'maxDurability':100}];actor.character.data=data;db.session.commit()
    details={'weapon_index':0,'fire_mode':'burst','shot_count':6,'volley_count':volley_count,'hit_difficulty':19,'round_number':1}
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:roll)
    results=CombatService._resolve_shot_sequence([target],actor,details)
    assert len(results)==6 and sum(bool(item['hit']) for item in results)==expected
    assert sum(bool(item.get('post_bonus_hit')) for item in results)==(volley_count if roll==2 else 0)


def test_post_area_fire_uses_ten_catalog_rounds_with_bipod(grenade_game, monkeypatch):
    from app.models.templates import ItemTemplate
    from app.services.character_starting_purchase import item_from_template
    from app.services.equipment_catalog import load_catalog

    actor, target = grenade_game['actor_location'], grenade_game['target_location']
    actor.action_points_current = 5
    actor.posture = 'prone'
    actor.drawn_weapon_index = 0
    target.pos_x, target.pos_y = 8, 5
    names = ('Ручной пулемет Марьянова-39', 'Магазин Автоматный Марьянова 5.45x39', '5.45x39', 'Сошки')
    templates = {row['name']: ItemTemplate(**row) for row in load_catalog() if row['name'] in names}
    db.session.add_all(templates.values())
    db.session.flush()
    weapon, magazine, ammo, bipod = (item_from_template(templates[name]) for name in names)
    assert weapon['attributes']['fire_rate'] == 12
    ammo['quantity'] = magazine['capacity']
    magazine['ammo'] = [ammo]
    weapon['installedMagazine'] = magazine
    bipod['slotType'] = bipod['attributes']['slot_type']
    weapon['installedModules'] = [bipod]
    actor.character.data = {
        **deepcopy(actor.character.data), 'basic': {'background': {'name': 'Пост принял'}},
        'weapons': [weapon],
    }
    actor.character.data['skills']['physical']['strength']['base'] = weapon['attributes']['min_strength']
    db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint', lambda low, high: 2 if high == 20 else high)

    def attack(shots):
        return CombatService.perform_action(
            actor.location_id, grenade_game['lobby'].gm_id, actor.id, 'attack',
            weapon_index=0, fire_mode='area', shot_count=shots, volley_count=2, action_points=5,
            target_character_ids=[target.character_id], area_center_x=8, area_center_y=5,
        )

    def remaining_ammo():
        installed = actor.character.data['weapons'][0]['installedMagazine']
        return sum(stack['quantity'] for stack in installed['ammo'])

    with pytest.raises(ValidationError, match='всего 10 выстрелов'):
        attack(20)
    assert actor.action_points_current == 5
    assert remaining_ammo() == 30
    result = attack(10)['attack']
    assert result['area_hit_count'] == result['post_bonus_hits'] == 2
    assert sum(hit['hit'] for hit in result['results']) == 2
    assert result['brace_ergonomics_bonus'] == 50
    assert result['posture_ergonomics_bonus'] == 0
    assert actor.action_points_current == 0
    assert remaining_ammo() == 20


def test_fencer_optional_discount_once_per_turn_and_heavy_accuracy(grenade_game,monkeypatch):
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    target.pos_x,target.pos_y=actor.pos_x+1,actor.pos_y
    data=deepcopy(actor.character.data);data['basic']={'background':{'name':'Фехтовальщик'}}
    data['weapons']=[{'id':'axe','category':'melee_weapon','attributes':{'damage':1,'weight_class':'heavy','allowed_attacks':['Рубящий']}}]
    actor.character.data=data;actor.drawn_weapon_index=0;db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:2)
    def hit(**kw):return CombatService.perform_action(actor.location_id,grenade_game['lobby'].gm_id,actor.id,'attack',weapon_index=0,attack_type='Рубящий',target_character_id=target.character_id,**kw)
    before=actor.action_points_current
    discounted=hit(payment='fencer')['attack']
    assert discounted['action_points']==1 and actor.action_points_current==before-1
    assert actor.character.data['health']['combatMeta']['fencerUsed']
    with pytest.raises(ValidationError,match='недоступен'):hit(payment='fencer')
    normal=hit()['attack'];assert normal['action_points']==3
    assert normal['weapon_accuracy']==-2 and normal['hits']==0


def sniper_case(case,monkeypatch,mode='precision',damage=50,zone='chest'):
    actor,target=case['actor_location'],case['target_location']
    target.pos_x,target.pos_y=actor.pos_x+3,actor.pos_y
    data=deepcopy(actor.character.data)
    data['features']={'specialTraits':[{'name':'Микроскопическая точность' if mode=='precision' else 'Снайперское милосердие'}]}
    data['weapons']=[{'id':'sniper','category':'weapon','subcategory':'Снайперские винтовки','accuracy':100,'ergonomics':100,
        'durability':100,'maxDurability':100,'ammo':5,'fixedMagazine':True,'attributes':{'damage':damage,'armor_piercing':100,'range':20,'min_strength':0}}]
    actor.character.data=data;actor.drawn_weapon_index=0;actor.aimed_weapon_index=0;actor.aimed_target_character_id=target.character_id
    data=deepcopy(target.character.data);data['health'].update(current=700,max=700,painLevel=0,zones={'head':{'max':100,'current':100},'chest':{'max':200,'current':200}})
    target.character.data=data;db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint',lambda low,high:100 if high==100 else min(high,10))
    cost=CombatService._weapon_ergonomics_profile(actor,actor.character.data['weapons'][0],0)['aimed_shot_action_points']+int(mode=='precision')
    result=CombatService.perform_action(actor.location_id,case['lobby'].gm_id,actor.id,'attack',weapon_index=0,fire_mode='aimed',shot_count=1,action_points=cost,
        target_character_id=target.character_id,target_zone=zone,attribute_choice={'sniperMode':mode})
    return actor,target,result,cost


def test_microscopic_choice_is_saved_frozen_and_applied_once_without_another_shot(grenade_game,monkeypatch):
    from app.services.exceptions import PermissionDenied
    actor,target,result,cost=sniper_case(grenade_game,monkeypatch)
    assert actor.action_points_current==20-cost
    choice=result['character']['sniper_trauma_choices'][0]
    assert [card['roll'] for card in choice['cards']]==[9,10,11]
    before=deepcopy(target.character.data['health']);assert before['painLevel']==1
    assert before['lastTrauma']['pending']
    for operation in (
        lambda:CombatService.end_turn(actor.location_id,grenade_game['lobby'].gm_id,actor.id),
        lambda:CombatService.end_combat(actor.location_id,grenade_game['lobby'].gm_id),
        lambda:CombatService.move_character(actor.location_id,grenade_game['lobby'].gm_id,actor.character_id,actor.pos_x+1,actor.pos_y),
    ):
        with pytest.raises(ConflictError,match='травму'):operation()
    choice_args={'attribute_choice':{'id':choice['id'],'index':1}}
    with pytest.raises(PermissionDenied):CombatService.perform_action(actor.location_id,grenade_game['target_user']['id'],actor.id,'choose_sniper_trauma',**choice_args)
    db.session.expire_all()
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:pytest.fail('Выбор карточки не перебрасывает кубы'))
    selected=CombatService.perform_action(actor.location_id,grenade_game['lobby'].gm_id,actor.id,'choose_sniper_trauma',**choice_args)
    assert selected['narrative_action']['trauma']['roll']==10
    assert target.character.data['health']['painLevel']==4
    assert actor.character.data['weapons'][0]['ammo']==4 and actor.action_points_current==20-cost
    assert selected['character']['sniper_trauma_choices']==[]
    with pytest.raises(ConflictError):CombatService.perform_action(actor.location_id,grenade_game['lobby'].gm_id,actor.id,'choose_sniper_trauma',**choice_args)
    assert target.character.data['health']['painLevel']==4


def test_sniper_mercy_can_disable_head_without_damaging_skull_brain_or_organs(grenade_game,monkeypatch):
    actor,target,result,cost=sniper_case(grenade_game,monkeypatch,mode='mercy',damage=120,zone='head')
    health=target.character.data['health']
    assert health['zones']['head']['current']==0
    assert not health.get('lastTraumas') and not result['character']['sniper_trauma_choices']
    assert all(organ.get('current',1)>0 for organ in health.get('organs',{}).values())
    assert CombatService._character_condition(target.character.data)['state']!='dead'


@pytest.mark.parametrize('damage,injury', [(300, 'mangled_limb'), (500, 'amputation')])
def test_sniper_mercy_preserves_mandatory_limb_destruction(grenade_game, monkeypatch, damage, injury):
    _, target, result, _ = sniper_case(grenade_game, monkeypatch, mode='mercy', damage=damage, zone='left_arm')
    hit = result['attack']['results'][0]
    assert hit['hit'] and hit['additional_traumas'] == []
    assert hit['catastrophic_limb_injury']['type'] == injury
    assert any(effect['type'] == injury for effect in target.character.data['health']['effects'])


@pytest.mark.parametrize('original,rolls,index,selected',[(1,[20,1,2],0,20),(20,[19,20,1],2,1)])
def test_microscopic_table_wraps_at_both_ends_and_applies_wrapped_card(grenade_game,monkeypatch,original,rolls,index,selected):
    from app.services.sniper_trauma import enqueue,choices,decide
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    data=deepcopy(target.character.data);data['health'].update(current=700,max=700,zones={'chest':{'max':200,'current':200}})
    target.character.data=data;db.session.commit()
    enqueue(actor,target,{'area':'chest','roll':original,'chance_roll':100},20,'chest',True,True)
    db.session.commit();choice=choices(actor.character.data)[0]
    assert [card['roll'] for card in choice['cards']]==rolls
    assert len(choice['cards'])==3
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:pytest.fail('Выбранная травма не перебрасывается'))
    result=decide(actor,grenade_game['lobby'].gm_id,{'id':choice['id'],'index':index})
    assert result['trauma']['roll']==selected
    assert result['trauma']['organ']==('spine' if selected==20 else 'heart')


def social_case(case,background='',traits=()):
    actor=case['actor_location'];data=deepcopy(actor.character.data)
    data['basic']={'background':{'name':background}}
    data['features']={'specialTraits':[{'name':name} for name in traits]}
    data['skills']['social']={name:{'base':10} for name in ('charisma','barter','persuasion','deception','intimidation')}
    actor.character.data=data;db.session.commit()
    return actor,case['target_location']


def social_roll(case,*,path='persuasion',difficulty=10,operation='social-check',**extra):
    from app.services.social_check import run
    return run(case['actor_character'].id,case['lobby'].gm_id,{'skill_path':f'skills.social.{path}',
        'target_character_id':case['target_character'].id,'difficulty':difficulty,'operation_id':operation,**extra})


def test_social_tags_apply_charisma_levels_not_flat_roll_and_leave_skills_intact(grenade_game,monkeypatch):
    actor,target=social_case(grenade_game,traits=['Блатной жаргон','Цель номер один'])
    data=deepcopy(target.character.data);data['basic']={'tags':['Бандит']};target.character.data=data;db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:10)
    covered=social_roll(grenade_game,face_visible=False)
    exposed=social_roll(grenade_game,face_visible=True,operation='social-face')
    assert covered['check']['related_modifier']==1 and exposed['check']['related_modifier']==-5
    assert actor.character.data['skills']['social']['charisma']=={'base':10}


def test_balabol_memory_is_per_skill_target_capped_and_expires_from_last_dialog(grenade_game,monkeypatch):
    actor,target=social_case(grenade_game,'Балабол')
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:10)
    totals=[social_roll(grenade_game,difficulty=5,operation=f'chat-{i}')['check']['total'] for i in range(6)]
    assert totals==[10,11,12,13,14,14]
    assert social_roll(grenade_game,path='barter',operation='barter')['check']['total']==10
    grenade_game['lobby'].game_day+=1;db.session.commit()
    assert social_roll(grenade_game,operation='tomorrow')['check']['total']==10


def test_social_receipt_does_not_reroll_or_award_another_balabol_bonus(grenade_game,monkeypatch):
    actor,target=social_case(grenade_game,'Балабол')
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:10)
    first=social_roll(grenade_game,difficulty=5)
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:pytest.fail('Повтор запроса не бросает кубы'))
    second=social_roll(grenade_game,difficulty=5)
    assert second['check']==first['check'] and second['replayed']
    assert actor.character.data['health']['combatMeta']['socialMemory'][str(target.character_id)]['skills']['skills.social.persuasion']==1


def test_honest_eyes_only_first_deception_and_psychologist_blocks_lie(grenade_game,monkeypatch):
    actor,target=social_case(grenade_game,traits=['Честные глаза'])
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:10)
    assert social_roll(grenade_game,path='deception')['check']['total']==13
    assert social_roll(grenade_game,path='deception',operation='second-lie')['check']['total']==10
    data=deepcopy(actor.character.data);data['features']['specialTraits'].append({'name':'Психолог на пол ставки'});actor.character.data=data;db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:1)
    result=social_roll(grenade_game,path='deception',operation='cannot-lie')
    assert result['check']['blocked'] and not result['check']['will_check']['success']


def test_diplomat_repeat_once_penalty_only_social_until_stress_decrease(grenade_game,monkeypatch):
    from app.services.social_check import run
    actor,target=social_case(grenade_game,'Дипломат')
    monkeypatch.setattr('app.services.combat.random.randint',lambda low,high:min(high,10))
    assert social_roll(grenade_game,difficulty=40)['diplomat_retry_available']
    result=run(actor.character_id,grenade_game['lobby'].gm_id,{'retry':True,'operation_id':'diplomat-retry'})
    assert not result['check']['success'] and not result['diplomat_retry_available']
    assert actor.character.data['health']['stress']==1
    assert CombatService._health_roll_modifier(actor.character.data,'skills.social.persuasion')==-2
    assert CombatService._health_roll_modifier(actor.character.data,'skills.physical.agility')==0
    with pytest.raises(ConflictError):run(actor.character_id,grenade_game['lobby'].gm_id,{'retry':True,'operation_id':'retry-again'})
    CombatService.apply_stress_trigger(actor,-1,trigger='calm',check_manifestation=False)
    assert CombatService._health_roll_modifier(actor.character.data,'skills.social.persuasion')==0


def test_social_advantage_cancellation_and_military_tags(grenade_game,monkeypatch):
    actor,target=social_case(grenade_game,'Добрый товарищ Военком')
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:10)
    assert social_roll(grenade_game)['check']['total']==2
    data=deepcopy(target.character.data);data['basic']={'tags':['Военный']};target.character.data=data;db.session.commit()
    result=social_roll(grenade_game,operation='military')['check']
    assert result['advantage'] and len(result['rolls'])==2 and result['total']>10


def test_social_api_permissions_and_server_owned_memory(client,grenade_game,auth_headers,monkeypatch):
    actor,target=social_case(grenade_game,'Балабол')
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:10)
    url=f'/lobbies/characters/{actor.character_id}/social-check'
    payload={'operation_id':'api','target_character_id':target.character_id,'skill_path':'skills.social.persuasion','difficulty':5}
    assert client.post(url,headers=auth_headers(grenade_game['target_user']),json=payload).status_code==403
    response=client.post(url,headers=auth_headers(grenade_game['actor_user']),json=payload)
    assert response.status_code==200,response.json
    from app.services.deferred_action import preserve_action_payment
    forged=deepcopy(actor.character.data);forged['health']['combatMeta']['socialMemory']={}
    preserve_action_payment(actor.character.data,forged)
    assert forged['health']['combatMeta']['socialMemory']==actor.character.data['health']['combatMeta']['socialMemory']


def test_social_without_target_keeps_ordinary_roll_available(grenade_game,monkeypatch):
    from app.services.social_check import run
    actor,target=social_case(grenade_game,'Добрый товарищ Военком')
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:10)
    result=run(actor.character_id,grenade_game['lobby'].gm_id,{'operation_id':'untargeted','skill_path':'skills.social.persuasion','difficulty':10})
    assert result['check']['total']==10 and not result['check']['rules']


def test_hunter_target_bonus_is_for_chosen_species_and_trickster_only_penalizes_people():
    from app.services.character_traits import target_attack_accuracy
    hunter={'basic':{'background':{'name':'Охотник','choices':{'favoredMutant':'Кабан'}}}}
    chosen={'is_mutant':True,'basic':{'mutant_type':'Кабан'}}
    assert target_attack_accuracy(hunter,chosen)==3
    assert target_attack_accuracy(hunter,chosen,ranged=False)==3
    assert target_attack_accuracy(hunter,{'is_mutant':True,'basic':{'mutant_type':'Плоть'}})==0
    assert target_attack_accuracy(hunter,{})==0
    trickster={'basic':{'background':{'name':'Трюкач'}}}
    assert target_attack_accuracy(trickster,{})==-1
    assert target_attack_accuracy(trickster,chosen)==0
    assert target_attack_accuracy(trickster,{},ranged=False)==0


def test_trickster_escape_gets_four_with_real_anomaly_payment(app,monkeypatch):
    from test_combat_anomalies import _combat_with_anomaly
    user,location,actor,placed,_=_combat_with_anomaly()
    placed.pos_x=placed.pos_y=2
    CombatService._enter_anomaly(placed,CombatService._anomalies_at_tile(location,2,2)[0],1)
    data=deepcopy(actor.data);data['basic']={'background':{'name':'Трюкач'}};actor.data=data;db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint',lambda low,high:min(high,10))
    result=CombatService.perform_action(location.id,user.id,placed.id,'escape_anomaly',target_x=1,target_y=2)
    check=result['anomaly']['check']
    assert check['trickster_bonus']==4 and check['total']==14
    assert placed.action_points_current==2


@pytest.mark.parametrize('weapon_name,cost,accuracy',[('Топор',1,0),('Нож',2,-1)])
def test_firefighter_axe_discount_and_other_melee_penalty(grenade_game,monkeypatch,weapon_name,cost,accuracy):
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    target.pos_x,target.pos_y=actor.pos_x+1,actor.pos_y
    data=deepcopy(actor.character.data);data['basic']={'background':{'name':'Пожарный'}}
    data['weapons']=[{'id':'tool','name':weapon_name,'category':'melee_weapon','attributes':{'damage':1,'weight_class':'light','allowed_attacks':['Рубящий']}}]
    actor.character.data=data;actor.drawn_weapon_index=0;db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:2)
    result=CombatService.perform_action(actor.location_id,grenade_game['lobby'].gm_id,actor.id,'attack',weapon_index=0,attack_type='Рубящий',target_character_id=target.character_id)
    assert result['attack']['action_points']==cost and result['attack']['weapon_accuracy']==accuracy


@pytest.mark.parametrize('targeted',[True,False])
def test_hunter_and_vegetation_context_stack_once_without_changing_skill(grenade_game,monkeypatch,targeted):
    from app.services.social_check import run
    actor,target=social_case(grenade_game,'Охотник',traits=['Человек-куст'])
    data=deepcopy(actor.character.data);data['basic']['background']['choices']={'favoredMutant':'Кабан'}
    data['skills']['other']['stealth']={'base':10};actor.character.data=data
    data=deepcopy(target.character.data);data.update(is_mutant=True,basic={'mutant_type':'Кабан'});target.character.data=data;db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint',lambda *a:10)
    result=run(actor.character_id,grenade_game['lobby'].gm_id,{'operation_id':'hidden-from-boar','skill_path':'skills.other.stealth',
        'difficulty':12,'target_character_id':target.character_id if targeted else None,'vegetation':True,'related_favored':True})
    assert result['check']['total']==17 and result['check']['success']
    assert actor.character.data['skills']['other']['stealth']=={'base':10}


def test_true_sight_private_visible_family_and_no_hidden_original_id(client,grenade_game,auth_headers,monkeypatch):
    from app.models import LobbyCharacter,LocationCharacter
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    data=deepcopy(actor.character.data);data['features']={'specialTraits':[{'name':'Истинное зрение'}]};actor.character.data=data
    original=LobbyCharacter(lobby_id=actor.character.lobby_id,owner_id=actor.character.owner_id,name='Оригинал',data={'is_mutant':True,'health':{'current':700,'max':700,'effects':[]}})
    db.session.add(original);db.session.flush()
    original_location=LocationCharacter(location_id=actor.location_id,character_id=original.id,pos_x=actor.pos_x+2,pos_y=actor.pos_y)
    db.session.add(original_location)
    data=deepcopy(target.character.data);data.update(is_mutant=True,basic={'is_psi_clone':True,'psi_clone_source_id':original.id,'psi_clone_display_name':'Оригинал'})
    target.character.data=data;db.session.commit()
    monkeypatch.setattr(CombatService,'_can_see_location_character',lambda source,other:other.id==target.id)
    endpoint=f'/lobbies/{actor.character.lobby_id}/locations/{actor.location_id}/true-sight/{actor.character_id}'
    assert client.get(endpoint,headers=auth_headers(grenade_game['target_user'])).status_code==403
    response=client.get(endpoint,headers=auth_headers(grenade_game['actor_user']))
    assert response.status_code==200,response.json
    assert response.json=={'active':True,'marks':[{'character_id':target.character_id,'kind':'copy'}]}
    assert CombatService._serialize_character(target)['name']=='Оригинал'
    monkeypatch.setattr(CombatService,'_can_see_location_character',lambda *a:True)
    response=client.get(endpoint,headers=auth_headers(grenade_game['actor_user']))
    assert {mark['kind'] for mark in response.json['marks']}=={'copy','original'}
    data=deepcopy(actor.character.data);data['health']['organs']={'leftEye':{'current':0},'rightEye':{'current':0}};actor.character.data=data;db.session.commit()
    response=client.get(endpoint,headers=auth_headers(grenade_game['actor_user']))
    assert response.json=={'active':False,'marks':[]}


def test_gm_reviving_and_killing_again_resets_observed_death_once_per_death(grenade_game,monkeypatch):
    from app.services.character import CharacterService
    from app.extensions import socketio
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    data=deepcopy(actor.character.data);data['basic']={'background':{'name':'Математик'}};actor.character.data=data;db.session.commit()
    monkeypatch.setattr(CombatService,'_can_see_location_character',lambda *a:True)
    original=CombatService.apply_stress_trigger
    monkeypatch.setattr(CombatService,'apply_stress_trigger',lambda target,amount,**kw:original(target,amount,check_manifestation=False,**kw))
    emitted = []
    def record(event, payload, **options):
        if event == 'character_data_updated' and payload.get('source') == 'witness_human_death':
            emitted.append((options['room'], payload['updates']['data']['health']['stress'],
                            payload['updates']['data']['_revision']))
    monkeypatch.setattr(socketio, 'emit', record)
    def save(effects):
        data=target.character.data_snapshot();data['health']['effects']=effects
        CharacterService.update_character(target.character_id,grenade_game['lobby'].gm_id,{'data':data})
    save([{'type':'death'}]);assert actor.character.data['health']['stress']==1
    save([]);assert not target.character.data['health']['combatMeta'].get('observedDeathNotified')
    save([{'type':'death'}]);assert actor.character.data['health']['stress']==2
    save([{'type':'death'}]);assert actor.character.data['health']['stress']==2
    assert [(room, stress) for room, stress, _ in emitted] == [(f'character_{actor.character_id}', 1),
                                                              (f'character_{actor.character_id}', 2)]
    assert emitted[0][2] < emitted[1][2] == actor.character.revision


def test_sprinter_does_not_bypass_exoskeleton_running_restriction(app):
    data={'basic':{'background':{'name':'Спринтер'}},'equipment':{'armor':{'name':'Экзоскелет','isExoskeleton':True}}}
    assert not CombatService._sprinter_walk(data,'walk','standing')
    assert CombatService._movement_distance_limit('walk','standing',False,0,data)==10


def test_fractional_cosmetic_charisma_bonuses_are_not_truncated(app):
    data = {'equipment': {'gloves': {'charismaBonus': .5}, 'ring': {'charismaBonus': .25},
                          'bracelet1': {'charismaBonus': .25}}, 'health': {'effects': []}}
    result = CombatService._narrative_skill_check(data, 'skills.social.charisma')
    assert result['equipment_modifier'] == 1


def test_welder_recognizes_new_catalog_name_of_welding_glasses(app):
    data = {'features': {'specialTraits': [{'name':'Сварщик'}]},
            'equipment': {'glasses': {'name':'Сварочные защитные очки', 'charismaBonus':-1}},
            'health': {'effects': []}}
    assert CombatService._narrative_skill_check(data, 'skills.social.charisma')['equipment_modifier'] == 1


def test_military_gloves_protect_only_when_worn_and_do_not_add_physical_armor(app):
    gloves = {'name': 'Военные', 'attributes': {'anomaly_protection_bonus': 3}}
    data = {'equipment': {'gloves': gloves}, 'inventory': {'pockets': []}}
    for damage_type in ('thermal', 'electric', 'chemical', 'radiation'):
        assert CombatService._target_elemental_protection(data, damage_type) == 3
    assert CombatService._equipped_radiation_protection(data) == 3
    assert CombatService._target_elemental_protection(data, 'physical') == 0
    data['equipment'].pop('gloves')
    data['inventory']['pockets'].append(gloves)
    assert CombatService._target_elemental_protection(data, 'electric') == 0


def test_glasses_blinding_coefficient_applies_to_actual_flash_points(app):
    assert CombatService._received_flash({}, 250, 0, 1) == 250
    data = {'equipment': {'glasses': {'flashProtection': .25}}}
    assert CombatService._received_flash(data, 250, 0, 1) == 62
    assert CombatService._received_flash(data, 250, 5, .5) == 6
    data['equipment']['glasses']['protectionDisabled'] = True
    assert CombatService._received_flash(data, 250, 0, 1) == 250


def test_trauma_choice_does_not_lock_battle_if_gm_removed_target(grenade_game):
    from app.services.sniper_trauma import enqueue,choices,decide,require_resolved
    actor,target=grenade_game['actor_location'],grenade_game['target_location']
    enqueue(actor,target,{'area':'chest','roll':10,'chance_roll':100},20,'chest',True,True);db.session.commit()
    choice=choices(actor.character.data)[0]
    db.session.delete(target);db.session.commit()
    result=decide(actor,grenade_game['lobby'].gm_id,{'id':choice['id'],'index':1})
    assert result['trauma'] is None and choices(actor.character.data)==[]
    require_resolved(LocationCombatState.query.filter_by(location_id=actor.location_id).one())


@pytest.mark.parametrize('copies,weapon,bonus,success', [
    (0, True, 0, False), (1, True, 3, True), (2, True, 6, True), (2, False, 0, False),
])
def test_weapon_thrower_bonus_applies_to_the_paid_weapon_throw(grenade_game, monkeypatch, copies, weapon, bonus, success):
    from math import ceil
    from app.services.thrown_items import prepare
    actor = grenade_game['actor_location']
    location = grenade_game['location']
    data = deepcopy(actor.character.data)
    data['features'] = {'specialTraits': [{'name': 'Метатель оружия'} for _ in range(copies)]}
    item = {'id': 'throw-item', 'name': 'Предмет для броска', 'quantity': 1, 'weight': 2}
    if weapon:
        data['weapons'] = [{**item, 'category': 'melee_weapon', 'attributes': {'allowed_attacks': ['Колющий']}}]
        actor.drawn_weapon_index = 0
        path, attack_type = ['weapons', 0], 'Колющий'
    else:
        data['inventory']['pockets'] = [{**item, 'category': 'misc'}]
        path, attack_type = ['inventory', 'pockets', 0], None
    actor.character.data = data
    db.session.commit()
    difficulty = prepare(location, actor, data, path, item['id'], 7, 5)['difficulty']
    roll = ceil(difficulty) - 3
    assert roll > 0
    monkeypatch.setattr('app.services.brigadier_order.boost_roll', lambda *args, **kwargs: ([roll], roll, 0))
    result = CombatService.perform_action(location.id, grenade_game['lobby'].gm_id, actor.id, 'throw_item',
        item_path=path, item_id=item['id'], target_x=7, target_y=5, attack_type=attack_type)['thrown_item']
    assert result['weapon_throw_bonus'] == bonus
    assert result['total'] == roll + bonus
    assert result['success'] is success
    assert result['ground_object_id']
    assert actor.action_points_current == 20 - result['action_points']


@pytest.mark.parametrize('copies,total,sharp', [(0, 7, False), (1, 10, True), (2, 13, True)])
def test_weapon_thrower_bonus_also_applies_to_the_blade_check(grenade_game, monkeypatch, copies, total, sharp):
    actor, target = grenade_game['actor_location'], grenade_game['target_location']
    target.pos_x, target.pos_y = 5, 5
    data = deepcopy(actor.character.data)
    data['features'] = {'specialTraits': [{'name': 'Метатель оружия'} for _ in range(copies)]}
    data['weapons'] = [{'id': 'knife-edge', 'name': 'Нож', 'category': 'melee_weapon', 'weight': .4,
        'attributes': {'allowed_attacks': ['Колющий'], 'damage': 30}}]
    actor.character.data = data
    actor.drawn_weapon_index = 0
    db.session.commit()
    monkeypatch.setattr('app.services.brigadier_order.boost_roll', lambda *args, **kwargs: ([20], 20, 0))
    monkeypatch.setattr('app.services.thrown_items.random.randint', lambda low, high: 5 if high == 6 else 7)
    result = CombatService.perform_action(actor.location_id, grenade_game['lobby'].gm_id, actor.id,
        'throw_item', item_path=['weapons', 0], item_id='knife-edge', target_x=5, target_y=5,
        attack_type='Колющий')['thrown_item']
    assert result['weapon_edge_check'] == {'roll': 7, 'total': total, 'difficulty': 10, 'success': sharp}
    assert result['damage']['target_character_id'] == target.character_id
