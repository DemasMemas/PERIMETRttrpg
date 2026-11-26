"""Луч, питание, руки и оплата переносного света на настоящих игровых моделях."""
from copy import deepcopy
import math
import pytest

from sqlalchemy.orm.attributes import flag_modified

from app.extensions import db, socketio
from app.models import LocationCombatState,LocationObject
from app.services.combat import CombatService
from app.services.portable_lights import advance,advance_ground,bindings,covers,equipped_device_visuals,ergonomics,ground_sources,illumination,ready_sources,shooting,start_battle
from test_grenade_rules import grenade_game


def belt_mount(actor):
    from app.services.equipment_modifications import make_record
    data=deepcopy(actor.character.data);data.setdefault('equipment',{})['belt']={'id':'light-belt','category':'belt',
        'modifications':[make_record('armor-g62')],'pouches':[]}
    actor.character.data=data;db.session.commit()


@pytest.mark.parametrize('in_combat', [False, True])
@pytest.mark.parametrize('kind', ['hand', 'glow'])
def test_device_tab_can_transfer_held_light_without_losing_power(client, grenade_game, auth_headers, in_combat, kind):
    actor = install(grenade_game['actor_location'], on=True)
    data = deepcopy(actor.character.data)
    item = data['inventory']['pockets'][0]
    if kind == 'glow':
        item.update(name='ХИС', attributes={})
        item['glowState'] = {'activated': True, 'remaining_seconds': 1234, 'color':'#dcf0aa'}
    else:
        item['lightPower'] = {'uses_left': 6, 'elapsed_seconds': 123}
    data['health']['combatMeta']['portableLights'][0]['hand'] = 'right'
    actor.character.data = data
    if not in_combat:
        LocationCombatState.query.filter_by(location_id=actor.location_id).one().status = 'inactive'
    db.session.commit()
    power_before = deepcopy(item.get('glowState') if kind == 'glow' else item['lightPower'])
    points = actor.action_points_current
    for hand in ['left','right']:
        response = operate(client, grenade_game, auth_headers, 'prepare', mount='hand', hand=hand)
        assert response.status_code == 200, response.json
        current = actor.character.data['inventory']['pockets'][0]
        assert (current.get('glowState') if kind == 'glow' else current['lightPower']) == power_before
        held = bindings(actor.character.data)
        assert len(held) == 1 and held[0]['hand'] == hand and held[0]['on'] is True
        assert response.json['light_operation']['action_points'] == (1 if in_combat else 0)
    assert actor.action_points_current == points - (2 if in_combat else 0)
    db.session.expire_all()
    assert bindings(actor.character.data)[0]['hand'] == 'right'


def test_device_hand_transfer_stows_target_hand_item_and_keeps_one_binding(client, grenade_game, auth_headers):
    actor = install(grenade_game['actor_location'], on=True)
    data = deepcopy(actor.character.data)
    data['health']['combatMeta']['portableLights'][0]['hand'] = 'right'
    data['inventory']['held'] = [{'id':'held-bread','name':'Батон','category':'consumable','quantity':1,'volume':1}]
    data['health']['combatMeta']['heldItemHands'] = {'held-bread':'left'}
    actor.character.data = data
    db.session.commit()
    points = actor.action_points_current
    response = operate(client, grenade_game, auth_headers, 'prepare', mount='hand', hand='left')
    assert response.status_code == 200, response.json
    assert not actor.character.data['inventory']['held']
    stored = [item for name in ['pockets','backpack'] for item in actor.character.data['inventory'][name]]
    assert sum(item['id']=='held-bread' for item in stored) == 1
    assert len(bindings(actor.character.data)) == 1
    assert bindings(actor.character.data)[0]['hand'] == 'left'
    assert actor.action_points_current == points - 2


def test_belt_mount_frees_hand_keeps_power_and_stops_after_belt_is_removed(client,grenade_game,auth_headers):
    from app.services.portable_lights import held_hand
    actor=install(grenade_game['actor_location']);belt_mount(actor);before=actor.action_points_current
    assert operate(client,grenade_game,auth_headers,'prepare',mount='hand').status_code==200
    assert equipped_device_visuals(actor.character.data, ready_sources(actor)) == {'flashlight_hand': None}
    assert operate(client,grenade_game,auth_headers,'toggle').status_code==200
    assert held_hand(actor.character.data)
    response=operate(client,grenade_game,auth_headers,'prepare',mount='belt');assert response.status_code==200,response.json
    assert response.json['light_operation']['action_points']==3 and actor.action_points_current==before-5
    assert len(bindings(actor.character.data))==1 and bindings(actor.character.data)[0]['on']
    assert not held_hand(actor.character.data)
    source=ready_sources(actor)[0];assert source['mount']=='belt' and source['y']==CombatService.physical_position(actor)['height']+1
    assert source['visual_model'] == 'flashlight_belt'
    assert equipped_device_visuals(actor.character.data, [source]) == {'flashlight_belt': '#ffe5b5'}
    data=deepcopy(actor.character.data);data['equipment'].pop('belt');actor.character.data=data;db.session.commit()
    assert not ready_sources(actor)
    assert equipped_device_visuals(actor.character.data, []) == {}
    advance(data,600);assert not bindings(data)[0]['on']
    assert data['inventory']['pockets'][0]['lightPower']['uses_left']==10
    actor.character.data=data;db.session.commit()
    status=client.get(f'/lobbies/characters/{actor.character_id}/portable-lights',headers=auth_headers(grenade_game['actor_user'])).json
    assert status['lights'][0]['mount_available'] is False
    assert operate(client,grenade_game,auth_headers,'toggle').status_code==400


@pytest.mark.parametrize('glow_name,shape', [('ХИС', 'his'), ('Светящаяся палочка', 'glowstick')])
def test_held_light_visuals_track_each_hand_and_legacy_slots(grenade_game, glow_name, shape):
    actor = install(grenade_game['actor_location'], on=True)
    data = deepcopy(actor.character.data)
    data['inventory']['pockets'].append({'id': 'test-glow', 'name': glow_name, 'category': 'misc',
        'glowState': {'activated': True, 'remaining_seconds': 180, 'color': '#68beff'}})
    lights = bindings(data)
    lights[0]['hand'] = 'left'
    lights.append({'id': 'test-glow', 'mount': 'hand', 'on': True, 'hand': 'right'})
    actor.character.data = data
    sources = ready_sources(actor)
    assert [(source['hand'], source['visual_model']) for source in sources] == [
        ('left', 'flashlight_hand_left'), ('right', f'{shape}_hand')]
    assert equipped_device_visuals(data, sources, actor=actor) == {
        'flashlight_hand_left': '#ffe5b5', f'{shape}_hand': '#68beff'}
    # Запись о второй руке могла отсутствовать в сохранении до появления двух слотов.
    lights[0]['hand'] = 'right'
    lights[1].pop('hand')
    sources = ready_sources(actor)
    assert [(source['hand'], source['visual_model']) for source in sources] == [
        ('right', 'flashlight_hand'), ('left', f'{shape}_hand_left')]
    assert equipped_device_visuals(data, sources, actor=actor) == {
        'flashlight_hand': '#ffe5b5', f'{shape}_hand_left': '#68beff'}


def test_belt_mount_requires_upgrade_and_allows_only_one_light(client,grenade_game,auth_headers):
    actor=install(grenade_game['actor_location']);before=actor.action_points_current
    assert operate(client,grenade_game,auth_headers,'prepare',mount='belt').status_code==400
    assert actor.action_points_current==before
    belt_mount(actor);assert operate(client,grenade_game,auth_headers,'prepare',mount='belt').status_code==200
    data=deepcopy(actor.character.data);data['inventory']['pockets'].append({'id':'second-light','name':'Фонарик','category':'misc','quantity':1})
    actor.character.data=data;db.session.commit()
    response=client.post(f'/lobbies/characters/{actor.character_id}/portable-lights',headers=auth_headers(grenade_game['actor_user']),
        json={'operation':'prepare','mount':'belt','path':['inventory','pockets',1],'source_id':'second-light','character_revision':actor.character.revision})
    assert response.status_code==400 and len(bindings(actor.character.data))==1


def test_active_glow_can_move_to_belt_without_restarting_timer(client,grenade_game,auth_headers):
    from app.services.portable_lights import held_hand
    actor=grenade_game['actor_location'];data=deepcopy(actor.character.data)
    data['inventory']={'pockets':[{'id':f'light-{actor.id}','name':'ХИС','category':'misc','quantity':1}], 'backpack':[]}
    actor.character.data=data;db.session.commit();belt_mount(actor)
    assert operate(client,grenade_game,auth_headers,'ignite').status_code==200
    data=deepcopy(actor.character.data);advance(data,60);actor.character.data=data;db.session.commit()
    response=operate(client,grenade_game,auth_headers,'prepare',mount='belt');assert response.status_code==200,response.json
    assert not held_hand(actor.character.data) and ready_sources(actor)[0]['radial']
    assert actor.character.data['inventory']['pockets'][0]['glowState']['remaining_seconds']==1740


@pytest.mark.parametrize('name,duration', [('Светящаяся палочка', 600), ('ХИС', 1800)])
def test_glow_can_be_mounted_before_ignition(client, grenade_game, auth_headers, name, duration):
    actor = grenade_game['actor_location']
    data = deepcopy(actor.character.data)
    data['inventory'] = {'pockets': [{'id': f'light-{actor.id}', 'name': name, 'quantity': 2}]}
    actor.character.data = data
    db.session.commit()
    belt_mount(actor)
    response = operate(client, grenade_game, auth_headers, 'prepare', mount='belt')
    assert response.status_code == 200, response.json
    assert not ready_sources(actor)
    items = actor.character.data['inventory']['pockets']
    assert [item['quantity'] for item in items] == [1, 1]
    assert bindings(actor.character.data)[0]['id'] == items[1]['id']

    response = client.post(f'/lobbies/characters/{actor.character_id}/portable-lights',
        headers=auth_headers(grenade_game['actor_user']),
        json={'operation': 'ignite', 'path': ['inventory', 'pockets', 1],
              'source_id': items[1]['id'], 'character_revision': actor.character.revision})
    assert response.status_code == 200, response.json
    assert response.json['light_operation']['action_points'] == 1
    assert ready_sources(actor)[0]['mount'] == 'belt'
    assert ready_sources(actor)[0]['radial']
    assert actor.character.data['inventory']['pockets'][1]['glowState']['remaining_seconds'] == duration


def test_unloading_belt_discount_includes_attached_light_once(grenade_game):
    from app.services.equipment_modifications import make_record
    actor=install(grenade_game['actor_location']);belt_mount(actor);data=deepcopy(actor.character.data)
    data['inventory']['pockets'][0]['weight']=2
    data['equipment']['belt']['modifications'].append(make_record('armor-g58'))
    data['health'].setdefault('combatMeta',{})['portableLights']=[{'id':f'light-{actor.id}','mount':'belt','on':False}]
    assert CombatService._inventory_weight_details(data)['total_weight']==1
    item=data['inventory']['pockets'].pop();data['equipment']['belt']['pouches']=[{'contents':[item]}]
    assert CombatService._inventory_weight_details(data)['total_weight']==1


def install(actor,*,kind='hand',on=False):
    data=deepcopy(actor.character.data)
    name = {'head': 'Налобный фонарик', 'improved': 'Улучшенный фонарик'}.get(kind, 'Фонарик')
    data['inventory']={'pockets':[{'id':f'light-{actor.id}','name':name,
        'category':'misc','quantity':1,'attributes':{'portable_light':kind}}], 'backpack':[]}
    if on:
        data['health'].setdefault('combatMeta',{})['portableLights']=[{'id':f'light-{actor.id}',
            'mount':'head' if kind == 'head' else 'hand','on':True,'period_used':True}]
    actor.character.data=data;flag_modified(actor.character,'data');db.session.commit()
    return actor


def operate(client,case,auth_headers,operation,**payload):
    actor=case['actor_location']
    return client.post(f'/lobbies/characters/{actor.character_id}/portable-lights',headers=auth_headers(case['actor_user']),
        json={'operation':operation,'path':['inventory','pockets',0],'source_id':f'light-{actor.id}',
              'character_revision':actor.character.revision,**payload})


@pytest.mark.parametrize('in_combat,new_charge,expected_on',[(False,7,True),(False,0,False),(True,7,False)])
def test_hand_lamp_replacement_in_and_out_of_combat(client,grenade_game,auth_headers,in_combat,new_charge,expected_on):
    actor=install(grenade_game['actor_location']);data=deepcopy(actor.character.data)
    old=data['inventory']['pockets'][0];old['lightPower']={'uses_left':6,'elapsed_seconds':123,'scheduled_on':True}
    data['inventory']['pockets'].append({'id':'replacement-lamp','name':'Улучшенный фонарик','category':'misc','quantity':1,
        'lightPower':{'uses_left':new_charge,'elapsed_seconds':321}})
    data['health'].setdefault('combatMeta',{})['portableLights']=[{'id':old['id'],'mount':'hand','on':True}]
    actor.character.data=data
    if not in_combat:LocationCombatState.query.filter_by(location_id=actor.location_id).one().status='inactive'
    db.session.commit();points=actor.action_points_current
    response=operate(client,grenade_game,auth_headers,'prepare',path=['inventory','pockets',1],source_id='replacement-lamp',mount='hand')
    assert response.status_code==200,response.json
    assert bindings(actor.character.data)==[{'id':'replacement-lamp','mount':'hand','on':expected_on,'hand':'right'}]
    old,new=actor.character.data['inventory']['pockets']
    assert old['lightPower']=={'uses_left':6,'elapsed_seconds':123,'scheduled_on':False}
    assert new['lightPower']['uses_left']==new_charge and new['lightPower']['elapsed_seconds']==321
    cost = 2 if in_combat else 0
    assert response.json['light_operation']['action_points']==cost
    assert actor.action_points_current==points-cost


def test_prepare_toggle_and_battle_end_consume_one_use(client,grenade_game,auth_headers):
    actor=install(grenade_game['actor_location']);before=actor.action_points_current
    assert operate(client,grenade_game,auth_headers,'prepare').status_code==200
    assert actor.action_points_current==before-1
    assert operate(client,grenade_game,auth_headers,'toggle').status_code==200
    assert actor.action_points_current==before-2
    assert bindings(actor.character.data)[0]['on']
    assert operate(client,grenade_game,auth_headers,'toggle').status_code==200
    assert actor.action_points_current==before-3
    assert actor.character.data['inventory']['pockets'][0]['lightPower']['uses_left']==10
    CombatService.end_combat(actor.location_id,grenade_game['lobby'].gm_id)
    assert actor.character.data['inventory']['pockets'][0]['lightPower']['uses_left']==9


@pytest.mark.parametrize('joined_later', [False, True])
def test_light_charge_follows_battle_participation(grenade_game, joined_later):
    actor = install(grenade_game['actor_location'], on=True)
    other = install(grenade_game['target_location'], on=True)
    gm_id = grenade_game['lobby'].gm_id
    state = LocationCombatState.query.filter_by(location_id=actor.location_id).one()
    state.status = 'idle'
    db.session.commit()

    CombatService.start_combat(actor.location_id, gm_id, [actor.id], actor.id)
    assert bindings(actor.character.data)[0]['battle_used']
    assert not bindings(other.character.data)[0].get('battle_used')
    if joined_later:
        CombatService.add_combat_participant(actor.location_id, gm_id, other.id)
        CombatService.remove_combat_participant(actor.location_id, gm_id, other.id)
    CombatService.end_combat(actor.location_id, gm_id)

    def uses_left(person):
        light_power = person.character.data['inventory']['pockets'][0].get('lightPower', {})
        return light_power.get('uses_left', 10)

    assert uses_left(actor) == 9
    assert uses_left(other) == (9 if joined_later else 10)


def test_visor_mount_light_and_nvg_keep_real_power_and_stop_when_visor_is_removed(client,grenade_game,auth_headers):
    from app.services.equipment_modifications import make_record,install as install_modification
    from app.services.weapon_modules import uses_nvg
    from app.services.exceptions import ValidationError
    import pytest
    actor=grenade_game['actor_location'];data=deepcopy(actor.character.data)
    visor={'id':'mounted-visor','name':'Забрало','slotType':'visor','modifications':[make_record('armor-g18')],
        'installedModules':[{'id':'visor-nvg','name':'Очки ПНВ-1п','slotType':'nvg','active':True,'lightPower':{'uses_left':8}},
            {'id':'visor-light','name':'Фонарик','category':'misc','slotType':'light','quantity':1,'lightPower':{'uses_left':7}}]}
    data.setdefault('equipment',{})['helmet']={'id':'helmet','category':'helmet','installedModules':[visor]}
    actor.character.data=data;db.session.commit();path=['equipment','helmet','installedModules',0,'installedModules',1]
    status=client.get(f'/lobbies/characters/{actor.character_id}/portable-lights',headers=auth_headers(grenade_game['actor_user']))
    assert next(item for item in status.json['lights'] if item['id']=='visor-light')['visor_mount']
    assert equipped_device_visuals(actor.character.data, []) == {'pnv1p': '#9ee867', 'flashlight_visor': None}
    before=actor.action_points_current
    assert operate(client,grenade_game,auth_headers,'prepare',path=path,source_id='visor-light',mount='head').status_code==200
    assert operate(client,grenade_game,auth_headers,'toggle',path=path,source_id='visor-light').status_code==200
    assert actor.action_points_current==before-2
    assert uses_nvg(actor.character.data) and ready_sources(actor)[0]['mount']=='head'
    assert ready_sources(actor)[0]['visual_model'] == 'flashlight_visor'
    assert equipped_device_visuals(actor.character.data, ready_sources(actor)) == {
        'pnv1p': '#9ee867', 'flashlight_visor': '#ffe5b5',
    }
    owned=deepcopy(actor.character.data);advance(owned,600)
    assert owned['equipment']['helmet']['installedModules'][0]['installedModules'][1]['lightPower']['uses_left']==6
    visor=owned['equipment']['helmet']['installedModules'][0]
    visor['installedModules'][0]['raised'] = True
    assert equipped_device_visuals(owned, [])['pnv1p_raised'] is None
    visor['installedModules'][0].update(raised=False, lightPower={'uses_left': 0})
    assert equipped_device_visuals(owned, [])['pnv1p'] is None
    with pytest.raises(ValidationError,match='фонарь'):install_modification(visor,make_record('armor-g19'),replacing='armor-g18')
    owned['equipment']['helmet']['installedModules']=[];owned['inventory']['backpack']=[visor]
    actor.character.data=owned
    assert not uses_nvg(owned) and ready_sources(actor)==[]
    assert equipped_device_visuals(owned, []) == {}


def test_visor_accepts_one_device_with_mount_and_preserves_legacy_items(client, grenade_game, auth_headers):
    from app.services.equipment_modifications import make_record

    actor = grenade_game['actor_location']
    data = deepcopy(actor.character.data)
    nvg = {'id':'visor-nvg', 'name':'ПНВ', 'slotType':'nvg', 'lightPower':{'uses_left':8}}
    light = {'id':'visor-light', 'name':'Фонарик', 'slotType':'light', 'lightPower':{'uses_left':7}}
    visor = {'id':'mounted-visor', 'name':'Забрало', 'slotType':'visor', 'installedModules':[]}
    data.setdefault('equipment', {})['helmet'] = {'id':'helmet', 'category':'helmet', 'installedModules':[visor]}
    actor.character.data = deepcopy(data)
    db.session.commit()
    endpoint = f'/lobbies/characters/{actor.character_id}'
    headers = auth_headers(grenade_game['actor_user'])

    def save():
        return client.put(endpoint, headers=headers, json={'data':{**data, '_revision':actor.character.revision}})

    visor['installedModules'] = [nvg]
    assert save().status_code == 400
    mounted = deepcopy(actor.character.data)
    mounted['equipment']['helmet']['installedModules'][0]['modifications'] = [
        {**make_record('armor-g18'), 'description':'Позволяет вешать фонарик и ПНВ'},
    ]
    actor.character.data = mounted
    db.session.commit()
    snapshot = client.get(endpoint, headers=headers).json['data']
    assert snapshot['equipment']['helmet']['installedModules'][0]['modifications'][0]['description'].endswith('фонарик или ПНВ.')
    visor['modifications'] = deepcopy(mounted['equipment']['helmet']['installedModules'][0]['modifications'])
    response = save()
    assert response.status_code == 200, response.json
    visor['installedModules'] = [nvg, light]
    assert save().status_code == 400

    # Существовавшее двойное крепление можно сохранить и освободить, не меняя экземпляры.
    actor.character.data = deepcopy(data)
    db.session.commit()
    assert save().status_code == 200
    visor['installedModules'] = [light]
    data['inventory']['backpack'] = [nvg]
    response = save()
    assert response.status_code == 200, response.json
    stored = actor.character.data
    assert stored['equipment']['helmet']['installedModules'][0]['installedModules'][0]['lightPower']['uses_left'] == 7
    assert stored['inventory']['backpack'][0]['lightPower']['uses_left'] == 8


def test_exact_ten_minutes_do_not_charge_again_at_same_battle_end(grenade_game):
    actor=install(grenade_game['actor_location'],on=True);data=actor.character.data
    start_battle(data)
    assert advance(data,599)
    item=data['inventory']['pockets'][0]
    assert item['lightPower']['uses_left']==10
    advance(data,1)
    assert item['lightPower']['uses_left']==9
    advance(data,battle_end=True)
    assert item['lightPower']['uses_left']==9
    start_battle(data);advance(data,battle_end=True)
    assert item['lightPower']['uses_left']==8
    advance(data,4800)
    assert item['lightPower']['uses_left']==0 and not bindings(data)[0]['on']


def test_beam_limits_sideways_target_and_real_wall(grenade_game):
    actor=install(grenade_game['actor_location'],on=True);target=grenade_game['target_location']
    target.pos_x,target.pos_y=actor.pos_x+10,actor.pos_y;db.session.commit()
    assert covers(actor,target)
    target.pos_y=actor.pos_y+2;db.session.commit()
    assert not covers(actor,target)

    target.pos_y=actor.pos_y;db.session.commit()
    wall=LocationObject(location_id=actor.location_id,type='wall',name='Целая стена',tile_x=7,tile_y=5,
        properties={'rotation':math.pi/2,'dimensions':{'width':5,'depth':.2,'height':3}})
    db.session.add(wall);db.session.commit()
    assert not covers(actor,target)


def test_twenty_five_meter_beam_preserves_five_meter_end_width(grenade_game):
    actor=install(grenade_game['actor_location'],on=True);target=grenade_game['target_location']
    source=ready_sources(actor)[0]
    assert source['range']==25 and source['end_width']==5
    target.pos_x,target.pos_y=actor.pos_x+25,actor.pos_y;assert covers(actor,target)
    target.pos_x=actor.pos_x+25.01;assert not covers(actor,target)
    target.pos_x,target.pos_y=actor.pos_x+12.5,actor.pos_y+1.2;assert covers(actor,target)
    target.pos_y=actor.pos_y+1.4;assert not covers(actor,target)


@pytest.mark.parametrize('name, radius', [('ХИС', 8), ('Светящаяся палочка', 5)])
def test_carried_glow_illuminates_in_all_directions(client, grenade_game, auth_headers, name, radius):
    actor = grenade_game['actor_location']
    target = grenade_game['target_location']
    data = deepcopy(actor.character.data)
    data['inventory'] = {'pockets': [{'id': f'light-{actor.id}', 'name': name, 'category': 'misc', 'quantity': 1}]}
    actor.character.data = data
    actor.facing_x, actor.facing_y = 1, 0
    db.session.commit()
    assert operate(client, grenade_game, auth_headers, 'ignite').status_code == 200
    source = ready_sources(actor)[0]
    assert source['range'] == radius and source['radial']
    for angle in (0, 90, -90, 180):
        angle = math.radians(angle)
        target.pos_x = actor.pos_x + 2 * math.cos(angle)
        target.pos_y = actor.pos_y + 2 * math.sin(angle)
        assert covers(actor, target, objects=[])
    target.pos_x = actor.pos_x - radius - 1
    target.pos_y = actor.pos_y
    assert not covers(actor, target, objects=[])


@pytest.mark.parametrize('mount,posture,height,forward',[('head','standing',1.65,.35),('head','prone',.32,.80),
    ('hand','standing',1.2,.35),('hand','sitting',.8,.35),('hand','prone',.28,.74),('belt','standing',1,.35)])
def test_emitter_uses_mount_height_instead_of_ground(grenade_game,mount,posture,height,forward):
    from app.services.portable_lights import mount_forward, mount_height
    actor=install(grenade_game['actor_location'],kind='head' if mount=='head' else 'hand',on=True);actor.posture=posture
    actor.facing_x,actor.facing_y=0,1
    # Наличие крепления на поясе проверяется отдельными сценариями.
    assert mount_height(mount,posture)==height
    assert mount_forward(mount,posture)==forward
    if mount!='belt':
        bindings(actor.character.data)[0]['mount']=mount
        source=ready_sources(actor)[0]
        assert source['mount_height']==height
        assert abs(source['y']-CombatService.physical_position(actor)['height']-height)<1e-8
        assert source['z'] == pytest.approx(actor.pos_y + .5 + forward)


@pytest.mark.parametrize('name,previous',[('Фонарик','Зона действия фонарика - конус с высотой 35 и основанием 5.'),
    ('Улучшенный фонарик','Зона действия фонарика - конус с высотой 55 и основанием 8. Не имеет штрафов.')])
def test_old_light_template_serializes_current_range_without_changing_storage(name,previous):
    from app.schemas.templates import ItemTemplateSchema
    source={'name':name,'category':'misc','description':previous,'attributes':{}}
    public=ItemTemplateSchema().dump(source)
    assert '25 м' in public['description'] and '5 м' in public['description']
    assert public['description'].count('25')==1 and '35' not in public['description'] and '55' not in public['description']
    assert source['description']==previous


def test_night_accuracy_glare_and_nvg_blindness(grenade_game):
    actor=install(grenade_game['actor_location'],on=True);target=install(grenade_game['target_location'],kind='head',on=True)
    actor.facing_x,actor.facing_y=1,0
    target.pos_x,target.pos_y=actor.pos_x+10,actor.pos_y;target.facing_x,target.facing_y=-1,0
    grenade_game['lobby'].game_time_minutes=0;db.session.commit()
    assert shooting(actor,target,'unaimed')['accuracy']==-3
    assert shooting(actor,target,'aimed')['accuracy']==-1
    data=deepcopy(actor.character.data);data['equipment']={'helmet':{'installedModules':[{'slotType':'nvg','active':True}]}}
    actor.character.data=data;flag_modified(actor.character,'data');db.session.commit()
    state=LocationCombatState.query.filter_by(location_id=actor.location_id).one()
    state.status='active';state.turn_order=[actor.id,target.id]
    assert shooting(actor,target,'aimed')['blinded']
    assert shooting(actor,target,'unaimed')['blinded']
    actor.facing_x,actor.facing_y=2,1
    assert shooting(actor,target,'unaimed')['blinded']
    actor.facing_x,actor.facing_y=8,5
    assert 0 < illumination(actor,nvg=True,combat_state=state)['nvg_glare']['coverage'] < .5
    partial = shooting(actor,target,'unaimed')
    assert not partial['blinded'] and partial['accuracy'] == 0
    actor.facing_x,actor.facing_y=1,0
    state.turn_order=[actor.id]
    assert not shooting(actor,target,'unaimed')['blinded']
    state.turn_order=[actor.id,target.id]
    target.facing_x=1
    assert not shooting(actor,target,'unaimed')['blinded']


@pytest.mark.parametrize('distance', [.75, 2, 8, 16, 25, 26])
def test_nvg_glare_uses_the_range_from_the_lens(grenade_game, distance):
    source = install(grenade_game['actor_location'], kind='head', on=True)
    observer = grenade_game['target_location']
    source.facing_x, source.facing_y = 1, 0
    observer.pos_x, observer.pos_y = source.pos_x + distance, source.pos_y
    observer.facing_x, observer.facing_y = -1, 0
    state = LocationCombatState.query.filter_by(location_id=source.location_id).one()
    state.status, state.turn_order = 'active', [source.id, observer.id]
    light = illumination(observer, nvg=True, combat_state=state)
    if distance <= 25:
        assert light['nvg_glare']['strength'] > .9
        assert light['nvg_blindness'] == 100
    else:
        assert light['nvg_glare'] is None
        assert light['nvg_blindness'] == 0


def test_nvg_near_handheld_light_has_halo_below_view_without_blindness(grenade_game):
    source = install(grenade_game['actor_location'], on=True)
    observer = grenade_game['target_location']
    bindings(source.character.data)[0]['mount'] = 'hand'
    source.facing_x, source.facing_y = 1, 0
    observer.pos_x, observer.pos_y = source.pos_x + 1, source.pos_y
    observer.facing_x, observer.facing_y = -1, 0
    state = LocationCombatState.query.filter_by(location_id=source.location_id).one()
    state.status, state.turn_order = 'active', [source.id, observer.id]
    light = illumination(observer, nvg=True, combat_state=state)
    assert light['nvg_glare']['coverage'] == 0
    assert light['nvg_glare']['strength'] > 0
    assert light['nvg_blindness'] == 0
    source.facing_x = -1
    assert illumination(observer, nvg=True, combat_state=state)['nvg_glare'] is None


@pytest.mark.parametrize('obstacle', ['wall', 'floor'])
def test_nvg_glare_respects_real_geometry_between_lens_and_eye(grenade_game, obstacle):
    source = install(grenade_game['actor_location'], kind='head', on=True)
    observer = grenade_game['target_location']
    source.facing_x, source.facing_y = 1, 0
    observer.pos_x, observer.pos_y = source.pos_x + 6, source.pos_y
    observer.facing_x, observer.facing_y = -1, 0
    if obstacle == 'floor':
        observer.floor_level = 1
        properties = {'level': 1, 'dimensions': {'width': 4, 'depth': 4, 'height': .12}}
    else:
        properties = {'rotation': math.pi / 2, 'dimensions': {'width': 3, 'depth': .2, 'height': 3}}
    assert illumination(observer, nvg=True)['nvg_glare']
    blocker = LocationObject(location_id=source.location_id, type=obstacle,
                             tile_x=source.pos_x + 3, tile_y=source.pos_y, properties=properties)
    db.session.add(blocker)
    db.session.flush()
    assert illumination(observer, nvg=True)['nvg_glare'] is None


def test_improved_light_removes_residual_penalty(grenade_game):
    actor=install(grenade_game['actor_location'],kind='improved',on=True);target=grenade_game['target_location']
    target.pos_x,target.pos_y=actor.pos_x+10,actor.pos_y;db.session.commit()
    light=illumination(target)
    assert light['lit'] and light['penalty']==0


def test_ignition_core_lights_a_five_meter_radius_without_flashlight_bonus(grenade_game):
    actor=grenade_game['actor_location']
    target=grenade_game['target_location']
    data=deepcopy(actor.character.data)
    artifact={'id':'ignition-test','name':'Ядро возгорания','category':'artifact'}
    data.setdefault('equipment',{})['armor']={'containers':[{'item':artifact}]}
    actor.character.data=data
    actor.pos_x,actor.pos_y=10,10
    actor.facing_x,actor.facing_y=1,0
    target.pos_x,target.pos_y=actor.pos_x-5,actor.pos_y
    grenade_game['lobby'].game_time_minutes=0
    db.session.commit()

    source,=ready_sources(actor)
    assert source['range']==5 and source['radial'] and source['ignition_aura']
    assert illumination(actor)['lit']
    assert illumination(target)['lit']
    assert shooting(actor,target,'aimed')['accuracy']==0
    assert shooting(actor,target,'aimed')['lit']

    target.pos_x=actor.pos_x-5.01
    assert not illumination(target)['lit']
    target.pos_x=actor.pos_x-3
    target.floor_level=1
    assert not illumination(target)['lit']
    target.floor_level=0
    data=deepcopy(actor.character.data)
    data['equipment']['armor']['containers'].clear()
    actor.character.data=data
    assert not ready_sources(actor)
    assert not illumination(target)['lit']


def test_hand_light_changes_ergonomics_and_occupies_hand(client,grenade_game,auth_headers):
    actor=install(grenade_game['actor_location'])
    assert operate(client,grenade_game,auth_headers,'prepare').status_code==200
    rifle={'id':'light-rifle','name':'Винтовка','category':'weapon','subcategory':'Штурмовая винтовка'}
    pistol={'name':'Пистолет','subcategory':'Пистолеты'}
    assert ergonomics(actor,rifle)==-25 and ergonomics(actor,pistol)==0
    data=deepcopy(actor.character.data);data['weapons']=[rifle];data['health']['combatMeta'].update(weaponGripHands=1,weaponPrimaryHand='left')
    actor.character.data=data;actor.drawn_weapon_index=0;flag_modified(actor.character,'data');db.session.commit()
    assert not CombatService._has_usable_free_hand(actor)
    data['health']['combatMeta']['portableLights'][0].update(mount='taped',weapon_id='light-rifle')
    actor.character.data=data;flag_modified(actor.character,'data');db.session.commit()
    assert ergonomics(actor,rifle)==-15


def test_global_clock_advances_light_even_when_character_time_is_inactive(client,grenade_game,auth_headers):
    actor=install(grenade_game['actor_location'],on=True);actor.character.time_active=False;db.session.commit()
    lobby=grenade_game['lobby'];before=lobby.game_time_minutes;day=lobby.game_day
    response=client.patch(f'/lobbies/{lobby.id}/time',headers=auth_headers(grenade_game['actor_user']),
        json={'game_day':day,'game_time_minutes':before+10})
    assert response.status_code==200,response.json
    assert actor.character.data['inventory']['pockets'][0]['lightPower']['uses_left']==9


def test_battery_replacement_is_checked_and_preserved(client,grenade_game,auth_headers):
    actor=install(grenade_game['actor_location'])
    data=deepcopy(actor.character.data);data['inventory']['pockets'].append({'name':'Батарейка','quantity':2})
    data['inventory']['pockets'][0]['lightPower']={'uses_left':0,'elapsed_seconds':0}
    actor.character.data=data;flag_modified(actor.character,'data');db.session.commit()
    before=actor.action_points_current
    response=operate(client,grenade_game,auth_headers,'battery',battery_path=['inventory','pockets',1])
    assert response.status_code==200,response.json
    assert actor.action_points_current==before-2  # 1 ОД достать из кармана + 1 ОД заменить.
    state=LocationCombatState.query.filter_by(location_id=actor.location_id).one();state.status='idle';db.session.commit()
    response=operate(client,grenade_game,auth_headers,'battery',battery_path=['inventory','pockets',1])
    assert response.status_code==200,response.json
    assert actor.character.data['inventory']['pockets'][0]['lightPower']['uses_left']==10
    assert len(actor.character.data['inventory']['pockets'])==1


def test_head_mount_and_removal_in_combat_are_paid(client,grenade_game,auth_headers):
    actor=install(grenade_game['actor_location'],kind='head');before=actor.action_points_current
    response=operate(client,grenade_game,auth_headers,'prepare')
    assert response.status_code==200,response.json
    assert actor.action_points_current==before-2
    assert operate(client,grenade_game,auth_headers,'stow').status_code==200
    assert actor.action_points_current==before-3 and not bindings(actor.character.data)


@pytest.mark.parametrize('helmet,allowed', [
    (None, True), ('Берет', True), ('Шапка', True), ('Кепка', True), ('Панама', True), ('Ушанка', True),
    ('Советский котелок 68Г', False), ('Шлем Витязь 4В76', False), ('Шлем Ударник', False),
    ('Шлем Ударник-М', False), ('Шлем Первопроходец', False), ('Шлем Блокпост', False),
    ('Шлем Воевода', False), ('Шлем Кузнец', False), ('Шлем КыСа-2', False), ('Шлем Гусар', False),
    ('Шлем ШЗ-13м', False), ('Шлем Карбованец', False), ('Шлем Волк-А', False),
])
def test_strap_headlamp_is_compatible_with_soft_headwear_and_masks(client, grenade_game, auth_headers, helmet, allowed):
    actor = install(grenade_game['actor_location'], kind='head')
    data = deepcopy(actor.character.data)
    data.setdefault('equipment', {}).update(gasMask={'name': 'Противогаз ГП-5', 'category': 'gas_mask'},
                                            mask={'name': 'Балаклава', 'category': 'mask'})
    if helmet:
        data['equipment']['helmet'] = {'name': helmet, 'category': 'helmet'}
    actor.character.data = data
    db.session.commit()
    assert operate(client, grenade_game, auth_headers, 'prepare', mount='head').status_code == (200 if allowed else 400)
    if allowed:
        assert equipped_device_visuals(actor.character.data, []) == {'headlamp': None}
    else:
        # Старый ременной фонарь поверх шлема можно снять, сам источник уже погашен.
        legacy = deepcopy(data)
        legacy['health'].setdefault('combatMeta', {})['portableLights'] = [
            {'id': f'light-{actor.id}', 'mount': 'head', 'on': True},
        ]
        actor.character.data = legacy
        db.session.commit()
        assert ready_sources(actor) == []
        assert equipped_device_visuals(legacy, []) == {}
        assert operate(client, grenade_game, auth_headers, 'stow').status_code == 200


@pytest.mark.parametrize('modification,model', [('armor-g25', 'headlamp_shroud'),('armor-g18', 'headlamp_visor')])
def test_headlamp_on_helmet_requires_a_real_device_mount(client, grenade_game, auth_headers, modification, model):
    from app.services.equipment_modifications import make_record
    actor = install(grenade_game['actor_location'], kind='head')
    data = deepcopy(actor.character.data)
    lamp = data['inventory']['pockets'].pop()
    lamp['slotType'] = 'light'
    helmet = {'id':'helmet','name':'Шлем Гусар','category':'helmet','installedModules':[]}
    data.setdefault('equipment', {})['helmet'] = helmet
    mount = helmet if modification == 'armor-g25' else {'id':'visor','slotType':'visor','installedModules':[]}
    if mount is not helmet:
        helmet['installedModules'].append(mount)
    path = ['equipment','helmet','installedModules']
    if mount is not helmet:
        path += [0,'installedModules']
    path += [0]
    mount['installedModules'] = [lamp]
    actor.character.data = deepcopy(data)
    db.session.commit()
    assert operate(client, grenade_game, auth_headers, 'prepare', path=path, mount='head').status_code == 400
    mount['modifications'] = [make_record(modification)]
    actor.character.data = deepcopy(data)
    db.session.commit()
    assert equipped_device_visuals(actor.character.data, []) == {model: None}
    assert operate(client, grenade_game, auth_headers, 'prepare', path=path, mount='head').status_code == 200
    assert operate(client, grenade_game, auth_headers, 'toggle', path=path).status_code == 200
    assert ready_sources(actor)[0]['visual_model'] == model


def test_battery_underpayment_rolls_back_item_and_charge(client,grenade_game,auth_headers):
    actor=install(grenade_game['actor_location']);data=deepcopy(actor.character.data)
    data['inventory']['backpack']=[{'name':'Батарейка','quantity':1}]
    data['inventory']['pockets'][0]['lightPower']={'uses_left':0,'elapsed_seconds':0}
    actor.character.data=data;actor.action_points_current=2;flag_modified(actor.character,'data');db.session.commit()
    response=operate(client,grenade_game,auth_headers,'battery',battery_path=['inventory','backpack',0])
    assert response.status_code==400
    assert actor.action_points_current==2 and len(actor.character.data['inventory']['backpack'])==1
    assert actor.character.data['inventory']['pockets'][0]['lightPower']['uses_left']==0


def test_glow_stick_split_ignite_throw_and_expire(client,grenade_game,auth_headers,monkeypatch):
    actor=grenade_game['actor_location'];location=grenade_game['location']
    data=deepcopy(actor.character.data)
    data['inventory']['pockets']=[{'id':'glow-stack','name':'Светящаяся палочка',
        'category':'misc','weight':.1,'quantity':2}]
    data['weapons']=[{'id':'glow-pistol','name':'Пистолет','category':'firearm','weight':1}]
    data['health'].setdefault('combatMeta',{})['weaponGripHands']=1
    actor.character.data=data;actor.drawn_weapon_index=0
    flag_modified(actor.character,'data');db.session.commit()
    before=actor.action_points_current
    url = f'/lobbies/characters/{actor.character_id}/portable-lights'
    headers = auth_headers(grenade_game['actor_user'])
    payload = {'operation': 'ignite', 'path': ['inventory', 'pockets', 0],
               'source_id': 'glow-stack', 'character_revision': actor.character.revision}
    assert client.post(url, headers=headers, json={**payload, 'color': '#000000'}).status_code == 400
    assert actor.action_points_current == before
    assert 'glowState' not in actor.character.data['inventory']['pockets'][0]
    # Запись об отклонённом действии в журнале меняет ревизию листа.
    payload['character_revision'] = actor.character.revision
    response = client.post(url, headers=headers, json={**payload, 'color': '#f9666b'})
    assert response.status_code==200,response.json
    sticks=actor.character.data['inventory']['pockets']
    assert len(sticks)==2 and sticks[0]['quantity']==1
    assert sticks[1]['glowState']=={'activated':True,'remaining_seconds':600,'color':'#f9666b'}
    assert actor.action_points_current==before-2
    assert ready_sources(actor)[0]['radial'] and ready_sources(actor)[0]['range']==5
    assert ready_sources(actor)[0]['color'] == '#f9666b'
    assert actor.drawn_weapon_index is None
    assert CombatService._has_usable_free_hand(actor)
    monkeypatch.setattr('app.services.brigadier_order.boost_roll',lambda data,rolls,**kwargs:([20],20,0))
    result=CombatService.perform_action(location.id,grenade_game['lobby'].gm_id,actor.id,
        'throw_item',item_path=['inventory','pockets',1],item_id=sticks[1]['id'],
        target_x=4,target_y=5)
    assert result['thrown_item']['success']
    assert not bindings(actor.character.data)
    assert len(ground_sources(location.id))==1
    assert ground_sources(location.id)[0]['color'] == '#f9666b'
    advance_ground(location.id,599)
    assert ground_sources(location.id)[0]['range']==5
    advance_ground(location.id,1)
    assert not ground_sources(location.id)


def test_glow_stick_can_be_placed_on_own_floor(client,grenade_game,auth_headers,monkeypatch):
    actor=grenade_game['actor_location'];actor.floor_level=1
    stick={'id':'held-glow','name':'Светящаяся палочка','category':'misc','weight':.1,
        'quantity':1,'glowState':{'activated':True,'remaining_seconds':600}}
    data=deepcopy(actor.character.data)
    data['inventory']['pockets']=[stick]
    data['health'].setdefault('combatMeta',{})['portableLights']=[{'id':'held-glow','mount':'hand','on':True}]
    actor.character.data=data;flag_modified(actor.character,'data');db.session.commit()
    scene_updates = []
    original_emit = socketio.emit

    def capture_emit(event, payload, **kwargs):
        if event == 'combat_state_updated':
            scene_updates.append(payload)
        return original_emit(event, payload, **kwargs)

    monkeypatch.setattr(socketio, 'emit', capture_emit)
    response=client.post(f"/lobbies/{grenade_game['lobby'].id}/locations/{actor.location_id}/drop-item",
        headers=auth_headers(grenade_game['actor_user']),json={
            'character_id':actor.character_id,'character_revision':actor.character.revision,
            'item_path':['inventory','pockets',0],'expected_item':stick,'amount':1})
    assert response.status_code==200,response.json
    assert not bindings(actor.character.data)
    assert len(ground_sources(actor.location_id))==1
    assert ground_sources(actor.location_id)[0]['floor_level']==1
    assert len(scene_updates) == 1
    updated_actor = next(item for item in scene_updates[0]['characters'] if item['character_id'] == actor.character_id)
    assert not updated_actor['portable_lights']


def test_his_uses_eight_meter_light_for_thirty_minutes(client,grenade_game,auth_headers):
    from app.services.portable_lights import active_his_sources
    actor=grenade_game['actor_location']
    data=deepcopy(actor.character.data)
    data['inventory']['pockets']=[{'id':'his-1','name':'ХИС','category':'misc','quantity':1}]
    actor.character.data=data;flag_modified(actor.character,'data');db.session.commit()

    response=client.post(f'/lobbies/characters/{actor.character_id}/portable-lights',
        headers=auth_headers(grenade_game['actor_user']),json={
            'operation':'ignite','path':['inventory','pockets',0],
            'source_id':'his-1','character_revision':actor.character.revision})
    assert response.status_code==200,response.json
    source=ready_sources(actor)[0]
    assert source['radial'] and source['range']==8
    sound=active_his_sources(actor.location_id)
    assert len(sound)==1 and sound[0]['kind']=='conversation' and sound[0]['continuous']
    assert sound[0]['holder_character_id']==actor.character_id
    assert actor.character.data['inventory']['pockets'][0]['glowState']['remaining_seconds']==1800
    from app.services.portable_lights import advance_glow
    data=deepcopy(actor.character.data)
    advance_glow(data,1799)
    assert data['inventory']['pockets'][0]['glowState']['remaining_seconds']==1
    advance_glow(data,1)
    assert data['inventory']['pockets'][0]['glowState']['remaining_seconds']==0
    assert not bindings(data)[0]['on']
    item=actor.character.data['inventory']['pockets'][0]
    response=client.post(f"/lobbies/{grenade_game['lobby'].id}/locations/{actor.location_id}/drop-item",
        headers=auth_headers(grenade_game['actor_user']),json={
            'character_id':actor.character_id,'character_revision':actor.character.revision,
            'item_path':['inventory','pockets',0],'expected_item':item,'amount':1})
    assert response.status_code==200,response.json
    assert ground_sources(actor.location_id)[0]['range']==8
    dropped=active_his_sources(actor.location_id)
    assert len(dropped)==1 and dropped[0]['holder_character_id'] is None
    advance_ground(actor.location_id,1800)
    assert not ground_sources(actor.location_id)
    assert not active_his_sources(actor.location_id)


def test_nvg_charge_is_preserved_when_helmet_leaves_belt_mount():
    from app.services.portable_lights import preserve
    module={'id':'nvg-belt','slotType':'nvg','lightPower':{'uses_left':4,'elapsed_seconds':120}}
    for stored in ({'extraStoredItem':{'id':'helmet-belt','category':'helmet','installedModules':[deepcopy(module)]}},
            {'storedItem':{'savedAttributes':{'id':'helmet-belt','category':'helmet','installedModules':[deepcopy(module)]}}}):
        current={'equipment':{'belt':stored}}
        incoming={'inventory':{'backpack':[{'id':'helmet-belt','category':'helmet',
            'installedModules':[{'id':'nvg-belt','slotType':'nvg','lightPower':{'uses_left':10,'elapsed_seconds':0}}]}]}}
        preserve(current,incoming)
        assert incoming['inventory']['backpack'][0]['installedModules'][0]['lightPower']==module['lightPower']
