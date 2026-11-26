"""КПК: заряд в игровом времени, включение и замена батарейки."""
from copy import deepcopy
import pytest

from sqlalchemy.orm.attributes import flag_modified

from app.extensions import db
from app.services.portable_lights import advance, equipped_device_visuals, pda_ready, preserve
from test_grenade_rules import grenade_game


@pytest.mark.parametrize('state,burned,screen', [
    ({'on': True, 'charge_percent': 50}, False, '#b6ded0'),
    ({'on': False, 'charge_percent': 50}, False, None),
    ({'on': True, 'charge_percent': 0}, False, None),
    ({'on': True, 'charge_percent': 50, 'broken': True}, False, None),
    ({'on': True, 'charge_percent': 50}, True, None),
])
def test_held_pda_model_follows_screen_power(state, burned, screen):
    item = {'id': 'pda', 'name': 'КПК', 'pdaState': state, 'electronicsState': {'burned': burned}}
    data = {'inventory': {'pockets': [item]}, 'health': {'combatMeta': {'heldPda': {'id': 'pda'}}}}
    assert equipped_device_visuals(data, []) == {'pda_hand': screen}
    data['health']['combatMeta'].clear()
    assert equipped_device_visuals(data, []) == {}


@pytest.mark.parametrize('damage,broken',[(200,False),(200.1,True),(500,True)])
def test_electric_anomaly_breaks_unprotected_pda_above_200(grenade_game,damage,broken):
    from app.services.combat import CombatService
    data={'inventory':{'pockets':[{'id':'pda','name':'КПК','pdaState':{'on':True,'charge_percent':50}}]}}
    CombatService._apply_anomaly_equipment_damage(data,damage,{'category':'electric'})
    assert bool(data['inventory']['pockets'][0]['pdaState'].get('broken'))==broken
    assert pda_ready(data)==(not broken)
    advance(data,60);assert bool(data['inventory']['pockets'][0]['pdaState'].get('broken'))==broken


@pytest.mark.parametrize('protected,roll,broken',[(False,10,True),(False,11,False),(True,1,False)])
def test_lightning_rod_recharges_and_dielectric_removes_burn_risk(grenade_game,monkeypatch,protected,roll,broken):
    from app.services.combat import CombatService
    mods=[{'ruleId':'pda-b23'}]+([{'ruleId':'pda-b13'}] if protected else [])
    data={'inventory':{'pockets':[{'id':'pda','name':'КПК','modifications':mods,'pdaState':{'on':False,'charge_percent':20}}]}}
    monkeypatch.setattr('app.services.electronics.random.randint',lambda a,b:roll)
    result=CombatService._apply_anomaly_equipment_damage(data,500,{'category':'electric'})
    state=data['inventory']['pockets'][0]['pdaState']
    assert bool(state.get('broken'))==broken and state['charge_percent']==(20 if broken else 100)
    assert result[0]['recharged']==(not broken)


def test_dielectric_alone_survives_electricity_without_recharging(grenade_game):
    from app.services.combat import CombatService
    data={'inventory':{'pockets':[{'id':'pda','name':'КПК','modifications':[{'ruleId':'pda-b13'}],
        'pdaState':{'on':True,'charge_percent':20}}]}}
    assert CombatService._apply_anomaly_equipment_damage(data,1000,{'category':'electric'})==[]
    assert data['inventory']['pockets'][0]['pdaState']=={'on':True,'charge_percent':20}


def test_worn_armor_insulation_prevents_actual_pda_burn_and_still_allows_lightning_rod(grenade_game,monkeypatch):
    from app.services.combat import CombatService
    from app.services.equipment_modifications import make_record,supported,definition
    assert supported(definition('armor-d14'))
    data={'equipment':{'armor':{'category':'armor','modifications':[make_record('armor-d14')]}},
        'inventory':{'pockets':[{'id':'pda','name':'КПК','pdaState':{'on':True,'charge_percent':20}}]}}
    assert CombatService._apply_anomaly_equipment_damage(data,1000,{'category':'electric'})==[]
    item=data['inventory']['pockets'][0];assert item['pdaState']=={'on':True,'charge_percent':20}
    item['modifications']=[{'ruleId':'pda-b23'}]
    monkeypatch.setattr('app.services.electronics.random.randint',lambda *args:1)
    result=CombatService._apply_anomaly_equipment_damage(data,1000,{'category':'electric'})
    assert result[0]['recharged'] and not result[0]['broken'] and item['pdaState']['charge_percent']==100
    item['modifications']=[];data['equipment']['armor']['protectionDisabled']=True
    CombatService._apply_anomaly_equipment_damage(data,1000,{'category':'electric'})
    assert item['pdaState']['broken']


def test_insulation_only_while_worn_and_only_for_electronic_equipment():
    from app.services.electronics import electric_protection
    from app.services.equipment_modifications import make_record
    armor={'modifications':[make_record('armor-d14')]}
    items=[{'name':'КПК'},{'category':'detector','name':'ДА-2'},
        {'attributes':{'night_vision':True}},{'name':'Рация'},{'name':'Фонарик'}]
    data={'equipment':{'armor':armor}}
    assert all(electric_protection(data,item) for item in items)
    assert not electric_protection(data,{'name':'Сапёрная лопатка','category':'tool'})
    assert not electric_protection({'inventory':{'backpack':[armor]}},{'name':'КПК'})
    assert electric_protection({}, {'name':'Улучшенный фонарик'})
    armor['modifications']=[{'ruleId':'armor-d14'}]
    assert electric_protection(data,{'name':'КПК'})


def test_holding_pda_requires_two_hands_and_stowing_broken_device_is_allowed(client,grenade_game,auth_headers):
    from app.services.combat import CombatService
    from app.models import LocationCombatState
    from app.services.portable_lights import held_hand,held_pda
    pair=grenade_game;actor=pair['actor_location'];actor.drawn_weapon_index=None
    LocationCombatState.query.filter_by(location_id=actor.location_id).one().status='idle'
    data=deepcopy(actor.character.data);data['inventory']['pockets']=[{'id':'held-pda','name':'КПК','category':'misc','quantity':1}]
    actor.character.data=data;db.session.commit()
    def use(operation):return client.post(f'/lobbies/characters/{actor.character_id}/portable-lights',headers=auth_headers(pair['actor_user']),json={
        'operation':operation,'path':['inventory','pockets',0],'source_id':'held-pda','character_revision':actor.character.revision})
    data=deepcopy(actor.character.data);data['health']['zones']={'leftArm':{'current':0,'max':100}}
    actor.character.data=data;db.session.commit()
    assert use('pda_hold').status_code==400
    data=deepcopy(actor.character.data);data['health'].pop('zones');actor.character.data=data;db.session.commit()
    assert use('pda_hold').status_code==200
    assert held_hand(actor.character.data) and held_pda(actor.character.data)['id']=='held-pda'
    assert not CombatService._has_usable_free_hand(actor)
    data=deepcopy(actor.character.data);data['inventory']['pockets'][0]['pdaState']={'on':False,'charge_percent':50,'broken':True}
    data['health']['zones']={'leftArm':{'current':0,'max':100}}
    actor.character.data=data;db.session.commit()
    assert use('pda_stow').status_code==200 and not held_hand(actor.character.data)


@pytest.mark.parametrize('in_combat', [False, True])
def test_switching_between_weapon_pda_and_flashlight(client, grenade_game, auth_headers, in_combat):
    from app.models import LocationCombatState
    from app.services.combat import CombatService

    actor = grenade_game['actor_location']
    if not in_combat:
        LocationCombatState.query.filter_by(location_id=actor.location_id).one().status = 'idle'
    data = deepcopy(actor.character.data)
    data['weapons'] = [{'id': 'rifle', 'name': 'Винтовка', 'category': 'weapon', 'ergonomics': 30}]
    data['activeWeaponIndex'] = actor.drawn_weapon_index = 0
    data['inventory']['pockets'] = [
        {'id': 'pda', 'name': 'КПК', 'quantity': 1},
        {'id': 'lamp', 'name': 'Фонарик', 'quantity': 1},
    ]
    actor.character.data = data
    db.session.commit()
    path = f'/lobbies/characters/{actor.character_id}/portable-lights'
    headers = auth_headers(grenade_game['actor_user'])

    def device(index, operation, **extra):
        return client.post(path, headers=headers, json={
            'operation': operation, 'path': ['inventory', 'pockets', index],
            'source_id': ('pda', 'lamp')[index], 'character_revision': actor.character.revision, **extra,
        })

    unoccupied_price = client.get(path, headers=headers).json['lights'][1]['hand_action_points']
    assert device(0, 'pda_hold').status_code == 200
    assert actor.drawn_weapon_index is None and 'activeWeaponIndex' not in actor.character.data
    quote = client.get(path, headers=headers).json
    assert quote['lights'][0]['held_pda'] and quote['lights'][0]['hands'] == 'both'
    expected = quote['lights'][1]['hand_action_points'] if in_combat else 0
    if in_combat:
        assert expected == unoccupied_price + 1
        actor.action_points_current = expected - 1
        db.session.commit()
        assert device(1, 'prepare', mount='hand').status_code == 400
        assert actor.action_points_current == expected - 1
        assert actor.character.data['health']['combatMeta']['heldPda']['id'] == 'pda'
        actor.action_points_current = 20
        db.session.commit()

    before = actor.action_points_current
    switched = device(1, 'prepare', mount='hand')
    assert switched.status_code == 200, switched.json
    assert switched.json['light_operation']['action_points'] == expected
    assert actor.action_points_current == before - expected
    assert 'heldPda' not in actor.character.data['health']['combatMeta']
    assert actor.character.data['health']['combatMeta']['portableLights'][0]['id'] == 'lamp'

    before = actor.action_points_current
    if in_combat:
        ergonomic_cost = CombatService._weapon_ergonomics_profile(actor, actor.character.data['weapons'][0], 0)['draw_action_points']
        drawn = CombatService.perform_action(
            actor.location_id, grenade_game['lobby'].gm_id, actor.id, 'draw_weapon',
            weapon_index=0, attribute_choice='both_hands',
        )
        assert drawn['draw_weapon']['action_points'] == ergonomic_cost + 1
        assert actor.action_points_current == before - ergonomic_cost - 1
    else:
        drawn = client.post(f'/lobbies/characters/{actor.character_id}/weapon-grip', headers=headers, json={
            'draw': True, 'hands': 2, 'weapon_index': 0, 'character_revision': actor.character.revision,
        })
        assert drawn.status_code == 200, drawn.json
        assert actor.action_points_current == before
    assert actor.drawn_weapon_index == 0
    assert actor.character.data['health']['combatMeta']['portableLights'] == []
    assert [item['id'] for item in actor.character.data['inventory']['pockets']] == ['pda', 'lamp']


def test_separate_hands_keep_the_offhand_and_a_consumable_stack(client, grenade_game, auth_headers):
    from app.services.held_items import layout_snapshot

    actor = grenade_game['actor_location']
    data = deepcopy(actor.character.data)
    data['inventory']['pockets'] = [
        {'id': 'bread', 'name': 'Хлеб', 'category': 'consumable', 'quantity': 1},
        {'id': 'pistol', 'name': 'Пистолет', 'category': 'weapon', 'weight': 1, 'quantity': 1},
        {'id': 'shotgun', 'name': 'Дробовик', 'category': 'weapon', 'weight': 3, 'quantity': 1},
        {'id': 'bandage', 'name': 'Бинт', 'category': 'consumable', 'quantity': 5},
    ]
    actor.character.data = data
    actor.action_points_current = 40
    db.session.commit()
    headers = auth_headers(grenade_game['actor_user'])
    url = f'/lobbies/characters/{actor.character_id}/hands'

    def take(identity, hand, quote=False):
        pockets = actor.character.data['inventory']['pockets']
        index = next(index for index, item in enumerate(pockets) if item['id'] == identity)
        response = client.post(url, headers=headers, json={'operation': 'take', 'path': ['inventory', 'pockets', index],
            'item_id': identity, 'hand': hand, 'character_revision': actor.character.revision, 'quote': quote})
        assert response.status_code == 200, response.json
        return response.json['hand_operation']['action_points']

    def layout():
        return {entry['id']: set(entry['sides']) for entry in layout_snapshot(actor.character.data, actor)}

    take('bread', 'left')
    take('pistol', 'right')
    assert layout() == {'bread': {'left'}, 'pistol': {'right'}}
    before = actor.action_points_current
    quote = take('shotgun', 'both', quote=True)
    assert actor.action_points_current == before
    assert take('shotgun', 'both') == quote
    assert actor.action_points_current == before - quote
    assert layout() == {'shotgun': {'left', 'right'}}
    assert any(item['id'] == 'bread' for item in actor.character.data['inventory']['pockets'])
    assert any(item['id'] == 'pistol' for item in actor.character.data['weapons'])
    response = client.post(f'/lobbies/characters/{actor.character_id}/weapon-grip', headers=headers,
        json={'weapon_index': actor.drawn_weapon_index, 'hands': 1, 'hand': 'left', 'character_revision': actor.character.revision})
    assert response.status_code == 200, response.json
    take('bandage', 'right')
    assert layout() == {'shotgun': {'left'}, 'bandage': {'right'}}
    assert actor.character.data['inventory']['held'][0]['quantity'] == 5


@pytest.mark.parametrize('in_combat', [False, True])
@pytest.mark.parametrize('from_held', [False, True])
@pytest.mark.parametrize('special_stow', [False, True])
@pytest.mark.parametrize('name', ['ХИС', 'Светящаяся палочка', 'Фонарик'])
def test_hand_devices_move_and_stow_through_both_interfaces(
        client, grenade_game, auth_headers, in_combat, from_held, special_stow, name):
    from app.models import LocationCombatState
    from app.services.held_items import layout_snapshot
    from app.services.portable_lights import bindings, ready_sources

    actor = grenade_game['actor_location']
    if not in_combat:
        LocationCombatState.query.filter_by(location_id=actor.location_id).one().status = 'idle'
    data = deepcopy(actor.character.data)
    data['weapons'] = []
    data.pop('activeWeaponIndex', None)
    actor.drawn_weapon_index = None
    data['health']['combatMeta'] = {}
    data['inventory'] = {'pockets': [{'id': 'hand-device', 'name': name, 'category': 'misc',
                                    'quantity': 1, 'volume': 1, 'weight': .1}]}
    actor.character.data = data
    actor.action_points_current = 100
    db.session.commit()
    url = f'/lobbies/characters/{actor.character_id}'
    headers = auth_headers(grenade_game['actor_user'])

    def post(endpoint, **payload):
        response = client.post(url + endpoint, headers=headers, json={
            **payload, 'character_revision': actor.character.revision})
        assert response.status_code == 200, response.json
        return response.json

    path = ['inventory', 'pockets', 0]
    if from_held:
        post('/hands', operation='take', path=path, item_id='hand-device', hand='left')
        path = ['inventory', 'held', 0]
    post('/portable-lights', operation='prepare' if name == 'Фонарик' else 'ignite',
         path=path, source_id='hand-device', mount='hand', hand='left')
    if name == 'Фонарик':
        post('/portable-lights', operation='toggle', path=path, source_id='hand-device')
    device = deepcopy(actor.character.data['inventory'][path[1]][0])
    before = actor.action_points_current
    moved = post('/hands', operation='take', path=path, item_id='hand-device', hand='right')
    assert actor.action_points_current == before
    assert moved['data']['_hand_layout'] == layout_snapshot(actor.character.data, actor)
    assert moved['data']['_hand_layout'][0]['sides'] == ['right']
    assert len(moved['data']['_hand_layout']) == 1
    assert bindings(actor.character.data)[0]['hand'] == 'right'
    assert ready_sources(actor)[0]['hand'] == 'right'
    assert actor.character.data['inventory'][path[1]][0] == device
    before = actor.action_points_current
    if special_stow:
        post('/portable-lights', operation='stow', path=path, source_id='hand-device')
    else:
        post('/hands', operation='stow', item_id='hand-device')
    assert actor.action_points_current == before - int(in_combat)
    assert not layout_snapshot(actor.character.data, actor)
    assert not bindings(actor.character.data)
    assert not ready_sources(actor)
    assert not actor.character.data['inventory'].get('held')
    stored = actor.character.data['inventory']['pockets']
    assert len(stored) == 1 and stored[0]['id'] == 'hand-device'
    for key in ('glowState', 'lightPower'):
        assert stored[0].get(key) == device.get(key)


def test_stow_device_without_ap_rolls_back_every_hand_binding(client, grenade_game, auth_headers):
    actor = grenade_game['actor_location']
    data = deepcopy(actor.character.data)
    data['inventory'] = {'held': [{'id': 'lamp', 'name': 'Фонарик', 'quantity': 1}]}
    data['health']['combatMeta'] = {'heldItemHands': {'lamp': 'left'},
        'portableLights': [{'id': 'lamp', 'mount': 'hand', 'hand': 'left', 'on': True}]}
    actor.character.data = data
    actor.action_points_current = 0
    db.session.commit()
    before = deepcopy(actor.character.data)
    response = client.post(f'/lobbies/characters/{actor.character_id}/hands',
        headers=auth_headers(grenade_game['actor_user']), json={'operation': 'stow',
        'item_id': 'lamp', 'character_revision': actor.character.revision})
    assert response.status_code == 400
    assert actor.character.data == before and actor.action_points_current == 0


def test_common_stow_keeps_the_weapon_in_the_other_hand(client, grenade_game, auth_headers):
    actor = grenade_game['actor_location']
    data = deepcopy(actor.character.data)
    data['weapons'] = [{'id': 'first', 'name': 'Пистолет', 'category': 'weapon'},
                       {'id': 'second', 'name': 'Нож', 'category': 'melee_weapon'}]
    data['activeWeaponIndex'] = actor.drawn_weapon_index = 0
    data['health']['combatMeta'] = {'weaponGripHands': 1, 'weaponPrimaryHand': 'right', 'secondaryWeaponId': 'second'}
    actor.character.data = data
    db.session.commit()
    before = actor.action_points_current
    response = client.post(f'/lobbies/characters/{actor.character_id}/hands',
        headers=auth_headers(grenade_game['actor_user']), json={'operation': 'stow',
        'item_id': 'first', 'character_revision': actor.character.revision})
    assert response.status_code == 200, response.json
    assert actor.action_points_current == before
    layout = response.json['data']['_hand_layout']
    assert [(entry['id'], entry['sides']) for entry in layout] == [('second', ['left'])]
    assert actor.drawn_weapon_index == 1


def test_hand_snapshot_is_derived_and_excludes_natural_weapons(grenade_game):
    from app.services.character_merge import clean_snapshot
    from app.services.held_items import free_sides, layout_snapshot
    from app.services.portable_lights import occupied_hands

    actor = grenade_game['actor_location']
    data = deepcopy(actor.character.data)
    data['weapons'] = [{'id': 'fist', 'name': 'Кулаки', 'naturalWeapon': True}]
    data['activeWeaponIndex'] = actor.drawn_weapon_index = 0
    actor.character.data = data
    assert not actor.character.data_snapshot()['_hand_layout']
    assert '_hand_layout' not in clean_snapshot({'_hand_layout': [{'id': 'forged'}]})
    data['inventory']['pockets'] = [{'id': side, 'name': 'Фонарик'} for side in ('left', 'right')]
    data['health']['combatMeta'] = {'portableLights': [
        {'id': side, 'hand': side, 'mount': 'hand', 'on': False} for side in ('left', 'right')]}
    assert occupied_hands(data) == 2
    assert not free_sides(data, actor)
    data['health']['combatMeta'] = {'bodyTransport': {'mode': 'drag'}}
    assert not free_sides(data, actor)
    assert layout_snapshot(data, actor)[0]['kind'] == 'reservation'


@pytest.mark.parametrize('release_hand', ['left', 'right'])
def test_full_hands_inventory_and_consumable_sequence(client, grenade_game, auth_headers, monkeypatch, release_hand):
    """Сквозная последовательность автора: хлеб → оружие → бинты → вода → КПК → ХИС → таблетка."""
    from app.models import LocationCombatState
    from app.models.templates import ItemTemplate
    from app.services.character_starting_purchase import item_from_template
    from app.services.equipment_catalog import load_catalog
    from app.services.medical_procedure import minimum_consumable_payment
    from app.services.portable_lights import walk
    from test_medical_procedure import selected_bleeding

    actor = grenade_game['actor_location']
    state = LocationCombatState.query.filter_by(location_id=actor.location_id).one()
    state.status = 'idle'
    templates = {row['name']: ItemTemplate(**row) for row in load_catalog()
                 if row['name'] in {'Хлеб', 'Бинт', 'Вода', 'Анальгин (Таблетка)'}}
    db.session.add_all(templates.values())
    db.session.flush()
    consumables = {name: item_from_template(template) for name, template in templates.items()}
    for name, item in consumables.items():
        item['id'] = name
    consumables['Бинт']['quantity'] = 5
    consumables['Анальгин (Таблетка)']['quantity'] = 2
    effect = {'id': 'sequence-cut', 'type': 'bleeding_external_light', 'area': 'leftArm', 'source': 'cut'}
    data = deepcopy(actor.character.data)
    data['weapons'] = []
    data.pop('activeWeaponIndex', None)
    actor.drawn_weapon_index = None
    data['health'].update(effects=[effect], painLevel=2, exhaustion=3, combatMeta={})
    data['skills'].setdefault('other', {})['medicine'] = {'base': 20}
    data['inventory'] = {'pockets': [*consumables.values(),
        {'id': 'pistol', 'name': 'Пистолет', 'category': 'weapon', 'quantity': 1, 'weight': 1},
        {'id': 'shotgun', 'name': 'Дробовик', 'category': 'weapon', 'quantity': 1, 'weight': 3},
        {'id': 'pda', 'name': 'КПК', 'category': 'misc', 'quantity': 1},
        {'id': 'his', 'name': 'ХИС', 'category': 'misc', 'quantity': 1}]}
    actor.character.data = data
    db.session.commit()
    headers = auth_headers(grenade_game['actor_user'])
    url = f'/lobbies/characters/{actor.character_id}'
    combat = f'/lobbies/{grenade_game["lobby"].id}/locations/{actor.location_id}/combat'
    monkeypatch.setattr('app.services.medical_procedure.random.randint', lambda *_: 20)

    def post(endpoint, **payload):
        response = client.post(url + endpoint, headers=headers,
            json={**payload, 'character_revision': actor.character.revision})
        assert response.status_code == 200, (endpoint, response.json)
        return response.json

    def locate(identity):
        return next((path, item) for path, item in walk(actor.character.data, all_items=True) if item.get('id') == identity)

    def take(identity, hand):
        path, _ = locate(identity)
        post('/hands', operation='take', path=path, item_id=identity, hand=hand)

    def expect(**sides):
        snapshot = client.get(url, headers=headers).json['data']['_hand_layout']
        actual = {side: entry['id'] for entry in snapshot for side in entry['sides']}
        assert actual == sides

    def grip(hands, hand):
        post('/weapon-grip', hands=hands, hand=hand, weapon_index=actor.character.data['activeWeaponIndex'])

    def consume(identity, operation):
        path, item = locate(identity)
        source = {'path': path, 'snapshot': deepcopy(item)}
        application = {'kind': 'self', 'actionPoints': 0}
        selection = {'source': source, 'application': application, 'target_character_id': actor.character_id,
                     'treatment_request_id': None, 'server_authoritative': True, 'server_operation': 'general'}
        payment = minimum_consumable_payment(actor.character.data, actor.character.data, selection, actor.character.lobby_id)
        response = client.post(combat + '/spend', headers=headers, json={
            'location_character_id': actor.id, 'action_points': payment['total_action_points'],
            'allow_deferred': True, 'pending_action_id': operation, 'pending_action_label': identity,
            'consumable_selection': selection})
        assert response.status_code == 200, response.json
        response = client.post(url + '/general-consumable', headers=headers, json={
            'operation_id': operation, 'deferred_action_id': operation, 'source': source, 'application': application,
            'combat_location_id': actor.location_id, 'actor_location_character_id': actor.id})
        assert response.status_code == 200, response.json

    take('Хлеб', 'left')
    take('pistol', 'right')
    expect(left='Хлеб', right='pistol')
    take('shotgun', 'both')
    expect(left='shotgun', right='shotgun')
    assert locate('Хлеб')[0][1] == 'pockets'
    grip(1, 'left')
    take('Бинт', 'right')
    expect(left='shotgun', right='Бинт')
    path, item = locate('Бинт')
    response = client.post(url + '/medical-procedure', headers=headers, json={
        'operation_id': 'sequence-bandage', 'target_character_id': actor.character_id,
        'source': {'path': path, 'snapshot': deepcopy(item)},
        'application': selected_bleeding(templates['Бинт'].attributes['consumable'], effect)})
    assert response.status_code == 200, response.json
    expect(left='shotgun', right='Бинт')
    assert locate('Бинт')[1]['quantity'] == 4
    assert next(entry for entry in actor.character.data_snapshot()['_hand_layout'] if entry['id'] == 'Бинт')['quantity'] == 4

    response = client.post(combat + '/start', headers=headers, json={
        'location_character_ids': [actor.id], 'initiator_location_character_id': actor.id})
    assert response.status_code == 200, response.json
    actor.action_points_current = 100
    db.session.commit()
    take('Вода', 'right')
    expect(left='shotgun', right='Вода')
    assert locate('Бинт')[0][1] == 'pockets'
    consume('Вода', 'sequence-drink')
    expect(left='shotgun', right='Вода')
    assert locate('Вода')[1]['uses'] == 2
    assert next(entry for entry in actor.character.data_snapshot()['_hand_layout'] if entry['id'] == 'Вода')['uses'] == 2
    grip(2, 'left')
    expect(left='shotgun', right='shotgun')
    assert locate('Вода')[0][1] == 'pockets'
    path, _ = locate('pda')
    post('/portable-lights', operation='pda_hold', path=path, source_id='pda')
    expect(left='pda', right='pda')
    take('his', 'left')
    expect(left='his')
    path, _ = locate('his')
    post('/portable-lights', operation='ignite', path=path, source_id='his', hand='left')
    shotgun = next(index for index, weapon in enumerate(actor.character.data['weapons']) if weapon['id'] == 'shotgun')
    response = client.post(combat + '/action', headers=headers, json={
        'location_character_id': actor.id, 'action_key': 'draw_weapon', 'weapon_index': shotgun,
        'attribute_choice': 'right_hand'})
    assert response.status_code == 200, response.json
    expect(left='his', right='shotgun')
    for hand in ('left', 'right'):
        quote = post('/hands', operation='release', hand=hand, quote=True)['hand_operation']
        assert quote['usable'] and not quote['already_free']
    post('/hands', operation='release', hand=release_hand)
    consume('Анальгин (Таблетка)', 'sequence-tablet')
    expect(**({'right': 'shotgun'} if release_hand == 'left' else {'left': 'his'}))
    assert locate('Анальгин (Таблетка)')[1]['quantity'] == 1
    assert locate('Анальгин (Таблетка)')[0][1] == 'pockets'


def test_dynamo_requires_modification_one_free_hand_and_stops_at_combat_start(client,grenade_game,auth_headers):
    from app.models import LocationCombatState
    from app.services.combat import CombatService
    from app.services.portable_lights import held_hand
    pair=grenade_game;actor=pair['actor_location']
    state=LocationCombatState.query.filter_by(location_id=actor.location_id).one();state.status='idle'
    actor.drawn_weapon_index=None
    data=deepcopy(actor.character.data);data['inventory']['pockets']=[{'id':'dynamo-pda','name':'КПК','category':'misc',
        'quantity':1,'pdaState':{'on':False,'charge_percent':50}}]
    actor.character.data=data;db.session.commit()
    url=f'/lobbies/characters/{actor.character_id}/portable-lights'
    def operation(name):return client.post(url,headers=auth_headers(pair['actor_user']),json={
        'operation':name,'path':['inventory','pockets',0],'source_id':'dynamo-pda','character_revision':actor.character.revision})
    assert operation('pda_dynamo_start').status_code==400
    data=deepcopy(actor.character.data);data['inventory']['pockets'][0]['modifications']=[{'ruleId':'pda-b7'}]
    actor.character.data=data;db.session.commit()
    response=operation('pda_dynamo_start');assert response.status_code==200,response.json
    assert held_hand(actor.character.data)
    from app.services.weapon_grip import draw_plan
    from app.services.exceptions import ValidationError
    with pytest.raises(ValidationError,match='рук'):
        draw_plan(actor.character.data,{'name':'Винтовка','category':'weapon'},'both_hands')
    CombatService.move_character(actor.location_id,pair['actor_user']['id'],actor.character_id,6.1,5.2)
    assert held_hand(actor.character.data)
    assert advance(actor.character.data,59)
    device=actor.character.data['inventory']['pockets'][0];assert device['pdaState']['charge_percent']==50
    assert advance(actor.character.data,1);assert device['pdaState']['charge_percent']==51
    before=deepcopy(actor.character.data);incoming=deepcopy(before);incoming['health']['combatMeta'].pop('pdaDynamo')
    preserve(before,incoming);assert incoming['health']['combatMeta']['pdaDynamo']==before['health']['combatMeta']['pdaDynamo']
    assert operation('pda_dynamo_stop').status_code==200 and not held_hand(actor.character.data)
    assert operation('pda_dynamo_start').status_code==200
    CombatService.start_combat(actor.location_id,pair['lobby'].gm_id,[actor.id],actor.id)
    assert not held_hand(actor.character.data) and 'pdaDynamo' not in actor.character.data['health']['combatMeta']
    assert operation('pda_dynamo_start').status_code==400


def test_dynamo_loses_partial_minute_on_stop_and_finishes_at_full_charge(client,grenade_game,auth_headers):
    from app.services.portable_lights import start_battle,held_hand
    data={'inventory':{'pockets':[{'id':'pda','name':'КПК','modifications':[{'ruleId':'pda-b7'}],
        'pdaState':{'on':False,'charge_percent':99}}]},'health':{'combatMeta':{'pdaDynamo':{'id':'pda','elapsed_seconds':0}}}}
    advance(data,30);assert data['inventory']['pockets'][0]['pdaState']['charge_percent']==99
    assert start_battle(data) and not held_hand(data)
    data['health']['combatMeta']['pdaDynamo']={'id':'pda','elapsed_seconds':0}
    advance(data,30);assert data['inventory']['pockets'][0]['pdaState']['charge_percent']==99
    advance(data,30);assert data['inventory']['pockets'][0]['pdaState']['charge_percent']==100 and not held_hand(data)


def test_pda_power_toggle_drain_and_paid_battery(client, grenade_game, auth_headers):
    actor=grenade_game['actor_location']
    data=deepcopy(actor.character.data)
    data['inventory']['pockets']=[
        {'id':'test-pda','name':'КПК','category':'misc','quantity':1},
        {'id':'test-batteries','name':'Батарейки','category':'device','quantity':2},
    ]
    actor.character.data=data;flag_modified(actor.character,'data');db.session.commit()
    url=f'/lobbies/characters/{actor.character_id}/portable-lights'
    headers=auth_headers(grenade_game['actor_user'])
    def operation(name,**extra):
        return client.post(url,headers=headers,json={'operation':name,'path':['inventory','pockets',0],
            'source_id':'test-pda','character_revision':actor.character.revision,**extra})
    assert pda_ready(actor.character.data)
    initial=client.get(url,headers=headers)
    assert initial.status_code==200
    assert next(item for item in initial.json['lights'] if item['kind']=='pda')['pda_state']['charge_percent']==100
    before=actor.action_points_current
    assert operation('pda_toggle').status_code==200
    assert not pda_ready(actor.character.data)
    assert not advance(actor.character.data,3600)
    assert actor.character.data['inventory']['pockets'][0]['pdaState']['charge_percent']==100
    assert operation('pda_toggle').status_code==200
    assert actor.action_points_current==before-2
    assert advance(actor.character.data,3600)
    assert actor.character.data['inventory']['pockets'][0]['pdaState']['charge_percent']==99.5
    data=deepcopy(actor.character.data)
    data['inventory']['pockets'][0]['pdaState']['charge_percent']=0
    actor.character.data=data;flag_modified(actor.character,'data');db.session.commit()
    assert not pda_ready(actor.character.data)
    assert operation('pda_toggle').status_code==200
    assert operation('pda_toggle').status_code==400
    actor.action_points_current=3;db.session.commit()
    assert operation('pda_battery',battery_path=['inventory','pockets',1]).status_code==400
    assert actor.character.data['inventory']['pockets'][1]['quantity']==2
    assert actor.character.data['inventory']['pockets'][0]['pdaState']['charge_percent']==0
    actor.action_points_current=10;db.session.commit()
    before=actor.action_points_current
    response=operation('pda_battery',battery_path=['inventory','pockets',1])
    assert response.status_code==200,response.json
    assert actor.action_points_current==before-4
    assert actor.character.data['inventory']['pockets'][0]['pdaState']['charge_percent']==100
    assert actor.character.data['inventory']['pockets'][1]['quantity']==1
    assert not pda_ready(actor.character.data)
    assert operation('pda_toggle').status_code==200
    assert pda_ready(actor.character.data)
    assert advance(actor.character.data,720000)
    assert actor.character.data['inventory']['pockets'][0]['pdaState']['charge_percent']==0
    assert not pda_ready(actor.character.data)


def test_pda_drain_uses_global_time_and_sheet_cannot_refill(client, grenade_game, auth_headers):
    actor=grenade_game['actor_location'];lobby=grenade_game['lobby']
    data=deepcopy(actor.character.data)
    data['inventory']['pockets']=[{'name':'КПК','category':'misc','quantity':1,
        'pdaState':{'on':True,'charge_percent':50}}]
    actor.character.data=data;actor.character.time_active=False
    flag_modified(actor.character,'data');db.session.commit()
    response=client.patch(f'/lobbies/{lobby.id}/time',headers=auth_headers(grenade_game['actor_user']),
        json={'game_day':lobby.game_day,'game_time_minutes':lobby.game_time_minutes+60})
    assert response.status_code==200,response.json
    current=actor.character.data
    assert current['inventory']['pockets'][0]['pdaState']['charge_percent']==49.5
    incoming=deepcopy(current)
    incoming['inventory']['pockets'][0]['pdaState']['charge_percent']=100
    preserve(current,incoming)
    assert incoming['inventory']['pockets'][0]['pdaState']['charge_percent']==49.5


def test_pda_catalog_migration_keeps_custom_template(app, monkeypatch):
    import importlib.util
    from pathlib import Path
    from app.models.templates import ItemTemplate
    path=Path(__file__).resolve().parents[1]/'migrations/versions/e91c7b2a4f60_update_pda_battery_rule.py'
    spec=importlib.util.spec_from_file_location('pda_battery_migration',path)
    migration=importlib.util.module_from_spec(spec);spec.loader.exec_module(migration)
    item=ItemTemplate(name='КПК',category='misc',price=1500,
        description='КПК для связи и хранения электронных книг. Батарейка работает одну игровую неделю.',
        attributes={'import_source':'equipment_workbook','battery_duration_seconds':604800})
    db.session.add(item);db.session.flush()
    monkeypatch.setattr(migration.op,'get_bind',lambda:db.session.connection())
    migration.upgrade();db.session.expire(item)
    assert item.attributes['battery_duration_seconds']==720000
    assert item.description.endswith('0,5% заряда батарейки за игровой час.')
    item.description='Описание ГМа';db.session.flush()
    migration.upgrade();db.session.expire(item)
    assert item.description=='Описание ГМа'
