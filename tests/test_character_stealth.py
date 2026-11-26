from copy import deepcopy

import pytest

from app.extensions import db, socketio
from app.models import LobbyCharacter, LobbyParticipant, LocationCharacter, LocationCombatState, LocationObject
from app.services.character_stealth import check_after_motion, note_sound
from test_character_interactions import _setup_pair


def _request(client, pair, auth_headers, *, other=False, action=None, **payload):
    character = pair['target_location'] if other else pair['actor_location']
    user = pair['target_user'] if other else pair['actor_user']
    url = f"/lobbies/{pair['lobby'].id}/locations/{pair['location'].id}/combat"
    headers = auth_headers(user)
    if action is None:
        return client.get(url, headers=headers)
    return client.post(url + '/action', headers=headers, json={
        'location_character_id': character.id, 'action_key': action, **payload,
    })


def _add_observer(pair, create_user, *, x, y, facing_x):
    user = create_user('second-stealth-observer')
    lobby_id = pair['lobby'].id
    sheet = LobbyCharacter(lobby_id=lobby_id, owner_id=user['id'], name='Второй наблюдатель',
                           data={'health': {'current': 700, 'max': 700, 'effects': []}})
    db.session.add_all([sheet, LobbyParticipant(lobby_id=lobby_id, user_id=user['id'])])
    db.session.flush()
    actor = LocationCharacter(location_id=pair['location'].id, character_id=sheet.id, controlled_by=user['id'],
                              pos_x=x, pos_y=y, facing_x=facing_x, facing_y=0, action_points_current=5)
    db.session.add(actor)
    db.session.flush()
    return user, actor


@pytest.mark.parametrize('height', [1.25, 3], ids=['partial-cover', 'full-cover'])
def test_one_covered_opponent_allows_hiding_while_another_can_still_see(client, create_user, auth_headers, monkeypatch, height):
    from app.services.combat import CombatService

    pair = _setup_pair(client, create_user, auth_headers)
    scout, unobstructed = pair['actor_location'], pair['target_location']
    scout.pos_x, scout.pos_y = 5, 5
    unobstructed.pos_x, unobstructed.pos_y = 5, 8
    unobstructed.facing_x, unobstructed.facing_y = 0, -1
    pair['lobby'].game_time_minutes = 720
    user, covered = _add_observer(pair, create_user, x=9, y=5, facing_x=-1)
    covered.drawn_weapon_index = 0
    covered.character.data = {**covered.character.data, 'activeWeaponIndex': 0, 'weapons': [{
        'id': 'observer-rifle', 'name': 'Карабин', 'category': 'weapon', 'subcategory': 'Карабины',
        'ammo': 5, 'durability': 100, 'maxDurability': 100, 'attributes': {'damage': 1, 'range': 25, 'caliber': '9x18'},
    }]}
    db.session.add(LocationObject(location_id=scout.location_id, type='wall', tile_x=7, tile_y=5,
                                 properties={'dimensions': {'width': .3, 'depth': 3, 'height': height}}))
    db.session.commit()
    assert CombatService._cover_analysis(scout.location_id, covered, scout)['grade'] == ('half' if height < 3 else 'full')
    monkeypatch.setattr('app.services.combat.random.randint', lambda *_: 15)

    response = _request(client, pair, auth_headers, action='stealth_hide')
    assert response.status_code == 200, response.json
    assert response.json['narrative_action']['check']['cover_modifier'] == (2 if height < 3 else 0)
    visible = _request(client, pair, auth_headers, other=True).json
    assert any(entry['character_id'] == scout.character_id for entry in visible['characters'])
    url = f"/lobbies/{pair['lobby'].id}/locations/{scout.location_id}/combat"
    hidden = client.get(url, headers=auth_headers(user)).json
    assert all(entry['character_id'] != scout.character_id for entry in hidden['characters'])
    combat = LocationCombatState.query.filter_by(location_id=scout.location_id).one()
    combat.current_location_character_id = covered.id
    db.session.commit()
    blocked = client.post(f'{url}/action', headers=auth_headers(user), json={
        'location_character_id': covered.id, 'action_key': 'attack', 'target_character_id': scout.character_id,
        'fire_mode': 'unaimed', 'weapon_index': 0, 'shot_count': 1, 'action_points': 2,
    })
    assert blocked.status_code == 400 and 'не обнаружен' in blocked.json['error']['message']

    scout.pos_y = 5.1
    check_after_motion(scout, moved=True, origin=(5, 5, 0))
    db.session.commit()
    assert scout.stealth['revealed'] == [unobstructed.id]
    assert all(entry['character_id'] != scout.character_id for entry in client.get(url, headers=auth_headers(user)).json['characters'])


@pytest.mark.parametrize(('sound_position', 'hide', 'advantage'), [
    (None, True, True), ((5, 5, 0), True, False), ((5, 4, 0), True, True),
    ((5, 5, 1), True, True), (None, False, True),
], ids=['hidden', 'heard-here', 'old-cell', 'other-floor', 'behind-without-hiding'])
def test_shooting_advantage_depends_on_which_opponent_detected_the_shooter(client, create_user, auth_headers,
        monkeypatch, sound_position, hide, advantage):
    pair = _setup_pair(client, create_user, auth_headers)
    scout, aware = pair['actor_location'], pair['target_location']
    scout.pos_x, scout.pos_y, scout.facing_x, scout.facing_y = 5, 5, 1, 0
    aware.pos_x, aware.pos_y, aware.facing_x, aware.facing_y = 8, 5, -1, 0
    pair['lobby'].game_time_minutes = 720
    _, unaware = _add_observer(pair, create_user, x=8, y=6, facing_x=1)
    unaware.character.data = {**unaware.character.data, 'skills': {'physical': {'awareness': {'base': 20}}}}
    scout.drawn_weapon_index = 0
    scout.character.data = {**scout.character.data, 'activeWeaponIndex': 0, 'weapons': [{
        'id': 'stealth-rifle', 'name': 'Карабин', 'category': 'weapon', 'subcategory': 'Карабины',
        'ammo': 5, 'durability': 100, 'maxDurability': 100, 'attributes': {'damage': 1, 'range': 25, 'caliber': '9x18'},
    }]}
    db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint', lambda low, high: high)
    if hide:
        assert _request(client, pair, auth_headers, action='stealth_hide').status_code == 200
        assert scout.stealth['revealed'] == [aware.id]
    if sound_position:
        note_sound(scout, 2, 1, [unaware], position=sound_position)
        db.session.commit()
        assert str(unaware.id) in scout.stealth['located_by_sound']

    for target, expected in [(aware, False), (unaware, advantage)]:
        shot = _request(client, pair, auth_headers, action='attack', target_character_id=target.character_id,
                        fire_mode='unaimed', weapon_index=0, shot_count=1, action_points=2)
        assert shot.status_code == 200, shot.json
        result = shot.json['attack']['results'][0]
        assert result['advantage'] is expected
        assert result['rolls'] == ([20, 20] if expected else [20])


@pytest.mark.parametrize('heard', [False, True], ids=['unnoticed', 'heard-here'])
def test_melee_from_behind_loses_surprise_when_the_attacker_is_located_by_sound(
        client, create_user, auth_headers, monkeypatch, heard):
    pair = _setup_pair(client, create_user, auth_headers)
    attacker, observer = pair['actor_location'], pair['target_location']
    observer.facing_x, observer.facing_y = 1, 0
    pair['lobby'].game_time_minutes = 720
    if heard:
        attacker.stealth = {'total': 15, 'enhanced': False, 'revealed': [], 'sound': {}, 'located_by_sound': {
            str(observer.id): {'x': 1, 'y': 1, 'level': 0},
        }}
    db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint', lambda low, high: high)

    response = _request(client, pair, auth_headers, action='attack', attack_type='unarmed',
                        weapon_index=-1, target_character_id=observer.character_id)
    assert response.status_code == 200, response.json
    result, = response.json['attack']['results']
    assert result['from_behind'] is True
    assert result['advantage'] is not heard
    assert result['rolls'] == ([20] if heard else [20, 20])


def test_hide_enhance_and_paid_search_are_saved_and_player_sees_only_discovered_targets(
        client, create_user, auth_headers, monkeypatch):
    pair = _setup_pair(client, create_user, auth_headers)
    actor, observer = pair['actor_location'], pair['target_location']
    observer.facing_x, observer.facing_y = -1, 0
    pair['lobby'].game_time_minutes = 720
    actor.posture = 'sitting'
    data = deepcopy(actor.character.data)
    data['skills']['other'] = {'stealth': {'base':10}}
    actor.character.data = data
    data = deepcopy(observer.character.data)
    data['skills']['physical']['awareness'] = {'base': 10}
    observer.character.data = data
    db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint', lambda *_: 12)

    rejected = _request(client, pair, auth_headers, action='stealth_hide')
    assert rejected.status_code == 400 and actor.stealth is None
    bush = LocationObject(location_id=actor.location_id, type='bush', name='Куст',
                          tile_x=1, tile_y=1, properties={'blocks_movement':False, 'dimensions':{'height':1.3}})
    db.session.add(bush)
    db.session.commit()
    hidden = _request(client, pair, auth_headers, action='stealth_hide')
    assert hidden.status_code == 200, hidden.json
    assert hidden.json['narrative_action']['total'] == 14
    assert actor.action_points_current == 5
    enhanced = _request(client, pair, auth_headers, action='stealth_enhance')
    assert enhanced.status_code == 200, enhanced.json
    assert actor.action_points_current == 0 and actor.stealth['total'] == 17
    assert _request(client, pair, auth_headers, action='stealth_enhance').status_code == 400

    opponent = _request(client, pair, auth_headers, other=True).json
    assert [item['character_id'] for item in opponent['characters']] == [observer.character_id]
    assert opponent['current_character'] is None and actor.id not in opponent['turn_order']
    assert opponent['initiative_entries'] == [{'name': actor.character.name}, {'location_character_id': observer.id}]
    assert opponent['current_turn_name'] == actor.character.name
    state = LocationCombatState.query.filter_by(location_id=actor.location_id).one()
    state.pending_explosives = [{'id':'test-fuse', 'actor_id':actor.id, 'gm_choices':[actor.id],
                                 'profile':{'source_character_id':actor.character_id}}]
    db.session.commit()
    grenade = _request(client, pair, auth_headers, other=True).json['pending_explosives'][0]
    assert grenade['awaiting_gm'] and not grenade['gm_choices']
    assert 'actor_id' not in grenade and 'source_character_id' not in grenade['profile']
    state.pending_explosives = []
    state.current_location_character_id = observer.id
    db.session.commit()
    rejected_attack = _request(client, pair, auth_headers, other=True, action='attack',
                               target_character_id=actor.character_id)
    assert rejected_attack.status_code == 400 and observer.action_points_current == 5

    failed = _request(client, pair, auth_headers, other=True, action='stealth_search')
    assert failed.status_code == 200, failed.json
    assert failed.json['narrative_action']['detected'] == []
    assert observer.action_points_current == 3
    monkeypatch.setattr('app.services.combat.random.randint', lambda *_: 17)
    succeeded = _request(client, pair, auth_headers, other=True, action='stealth_search')
    assert succeeded.status_code == 200, succeeded.json
    assert succeeded.json['narrative_action']['check']['total'] == 17, succeeded.json['narrative_action']['check']
    assert succeeded.json['narrative_action']['detected'] == [actor.character.name]
    assert observer.action_points_current == 1
    assert actor.stealth['revealed'] == [observer.id]
    found = _request(client, pair, auth_headers, other=True).json
    opponent_view = next(item for item in found['characters'] if item['character_id'] == actor.character_id)
    assert 'stealth' not in opponent_view
    assert found['initiative_entries'] == [{'location_character_id': actor.id}, {'location_character_id': observer.id}]
    assert found['current_turn_name'] is None


def test_low_bush_allows_prone_hiding_but_not_standing(client, create_user, auth_headers, monkeypatch):
    pair = _setup_pair(client, create_user, auth_headers)
    actor, observer = pair['actor_location'], pair['target_location']
    pair['lobby'].game_time_minutes = 720
    observer.facing_x, observer.facing_y = -1, 0
    db.session.add(LocationObject(location_id=actor.location_id, type='nature_bush_green', name='Куст',
        tile_x=1, tile_y=1, properties={'dimensions':{'width':1.12, 'depth':1, 'height':1.04}}))
    db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint', lambda *_: 20)

    assert _request(client, pair, auth_headers, action='stealth_hide').status_code == 400
    actor.posture = 'prone'
    db.session.commit()
    hidden = _request(client, pair, auth_headers, action='stealth_hide')
    assert hidden.status_code == 200, hidden.json
    assert hidden.json['narrative_action']['check']['posture_modifier'] == 4


def test_visual_search_looks_in_front_and_requires_an_open_line(client, create_user, auth_headers, monkeypatch):
    pair = _setup_pair(client, create_user, auth_headers)
    actor, observer = pair['actor_location'], pair['target_location']
    pair['lobby'].game_time_minutes = 720
    observer.pos_x, observer.facing_x, observer.facing_y = 4, 1, 0
    actor.stealth = {'total':12, 'enhanced':False, 'revealed':[], 'sound':{}}
    state = LocationCombatState.query.filter_by(location_id=observer.location_id).one()
    state.current_location_character_id = observer.id
    observer.action_points_current = 8
    db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint', lambda *_: 20)

    behind = _request(client, pair, auth_headers, other=True, action='stealth_search')
    assert behind.status_code == 200 and behind.json['narrative_action']['detected'] == []
    observer.facing_x = -1
    barrier = LocationObject(location_id=actor.location_id, type='wall', tile_x=2, tile_y=1,
                             properties={'dimensions':{'width':.3, 'depth':2, 'height':3}})
    db.session.add(barrier)
    db.session.commit()
    for sense in ('visual', 'hearing'):
        silent = _request(client, pair, auth_headers, other=True, action='stealth_search', attribute_choice=sense)
        assert silent.status_code == 200 and silent.json['narrative_action']['detected'] == []
    db.session.delete(barrier)
    db.session.commit()
    exposed = _request(client, pair, auth_headers, other=True, action='stealth_search')
    assert exposed.status_code == 200 and exposed.json['narrative_action']['detected'] == [actor.character.name]


def test_passive_noise_sums_each_shot_uses_strict_comparison_and_resets_after_leaving_cover(
        client, create_user, auth_headers):
    pair = _setup_pair(client, create_user, auth_headers)
    actor, observer = pair['actor_location'], pair['target_location']
    pair['lobby'].game_time_minutes = 720
    data = deepcopy(observer.character.data)
    data['skills']['physical']['awareness'] = {'base': 10}
    observer.character.data = data
    observer.facing_x, observer.facing_y = -1, 0
    actor.stealth = {'total': 14, 'enhanced':False, 'revealed':[], 'sound':{}}
    note_sound(actor, 2, 2, [observer])
    assert not actor.stealth.get('located_by_sound')  # 10 + 2×2 = 14
    note_sound(actor, 2, 1, [observer])
    assert str(observer.id) in actor.stealth['located_by_sound']
    assert actor.stealth['revealed'] == []
    view = _request(client, pair, auth_headers, other=True).json
    assert view['heard_stealth_positions'] == [{'x': 1, 'y': 1, 'level': 0}]
    assert not view['discovered_stealth_positions']
    assert all(entry['character_id'] != actor.character_id for entry in view['characters'])
    check_after_motion(actor, moved=True)
    assert actor.stealth is None


@pytest.mark.parametrize(('distance', 'indoors', 'heard'), [
    (10, None, True), (200, None, True), (200.1, None, False),
    (40, 'shooter', True), (40.1, 'shooter', False),
    (40, 'listener', True), (40.1, 'listener', False),
])
def test_shots_are_heard_beyond_the_deafening_radius(client, create_user, auth_headers, monkeypatch,
                                                   distance, indoors, heard):
    from app.services.combat import CombatService

    pair = _setup_pair(client, create_user, auth_headers)
    actor, observer = pair['actor_location'], pair['target_location']
    observer.pos_x = actor.pos_x + distance
    actor.stealth = {'total': 15, 'enhanced': False, 'revealed': [], 'sound': {}}
    indoor_x = {'shooter': actor.pos_x, 'listener': observer.pos_x}.get(indoors)
    monkeypatch.setattr('app.services.noise.space', lambda _location, _objects, x, _y, _level:
        {'kind': 'closed' if x == indoor_x else 'open', 'coefficient': .5, 'cells': set()})
    CombatService._apply_fired_noise(actor.location, actor, {'attributes': {'noise': 40}}, [], 1)
    assert bool(actor.stealth['sound']) is heard
    assert CombatService._deafness_level(observer.character.data) == 0


def test_landing_sound_does_not_give_away_thrower(client, create_user, auth_headers):
    from app.services.character_stealth import emit_sound

    pair = _setup_pair(client, create_user, auth_headers)
    actor, observer = pair['actor_location'], pair['target_location']
    actor.stealth = {'total': 14, 'enhanced': False, 'revealed': [], 'sound': {}}
    observer.pos_x = 10
    emit_sound(actor, 5, landing=(10, 2, 0))
    db.session.commit()
    view = _request(client, pair, auth_headers, other=True).json
    landing, = view['heard_landings']
    assert (landing['x'], landing['y'], landing['level']) == (10, 2, 0)
    assert set(landing) == {'id', 'x', 'y', 'level'}
    assert not view['discovered_stealth_positions']
    assert not view['heard_stealth_positions']


def test_visual_attention_can_find_a_silent_character_in_a_bush(client, create_user, auth_headers, monkeypatch):
    pair = _setup_pair(client, create_user, auth_headers)
    actor, observer = pair['actor_location'], pair['target_location']
    pair['lobby'].game_time_minutes = 720
    actor.posture = 'prone'
    observer.facing_x, observer.facing_y = -1, 0
    observer.character.data = {**observer.character.data, 'skills': {'physical': {'awareness': {'base': 25}}}}
    db.session.add(LocationObject(location_id=actor.location_id, type='nature_bush_green', name='Куст',
        tile_x=1, tile_y=1, properties={'dimensions':{'width':1.12, 'depth':1, 'height':1.04}}))
    db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint', lambda *_: 10)

    response = _request(client, pair, auth_headers, action='stealth_hide')
    assert response.status_code == 200, response.json
    view = _request(client, pair, auth_headers, other=True).json
    assert any(entry['character_id'] == actor.character_id for entry in view['characters'])
    assert not view['heard_stealth_positions']


def test_active_audio_search_reports_last_heard_cell_without_identifying_the_actor(client, create_user, auth_headers, monkeypatch):
    from app.services.character_stealth import movement_sound

    pair = _setup_pair(client, create_user, auth_headers)
    actor, observer = pair['actor_location'], pair['target_location']
    actor.pos_x, actor.pos_y, actor.posture = 9, 1, 'prone'
    observer.character.data = {**observer.character.data, 'skills': {'physical': {'awareness': {'base': 10}}}}
    actor.stealth = {'total': 14, 'enhanced': False, 'revealed': [], 'sound': {}}
    state = LocationCombatState.query.filter_by(location_id=actor.location_id).one()
    state.current_location_character_id = observer.id
    observer.action_points_current = 4
    movement_sound(actor, 'walk', [{'x': 3, 'y': 1}, {'x': 4, 'y': 1}, {'x': 9, 'y': 1}])
    db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint', lambda *_: 13)

    response = _request(client, pair, auth_headers, other=True, action='stealth_search', attribute_choice='hearing')
    assert response.status_code == 200, response.json
    assert response.json['narrative_action']['positions'] == [{'name': 'Источник звука', 'x': 4, 'y': 1, 'level': 0}]
    view = _request(client, pair, auth_headers, other=True).json
    assert view['heard_stealth_positions'] == [{'x': 4, 'y': 1, 'level': 0}]
    assert all(entry['character_id'] != actor.character_id for entry in view['characters'])


@pytest.mark.parametrize(('kind', 'distance', 'heard'), [
    ('food', 2, True), ('food', 2.1, False), ('drink', 3, True), ('drink', 3.1, False),
    ('medicine', 4, True), ('medicine', 4.1, False),
])
def test_using_consumables_makes_sound_at_the_actors_location(client, create_user, auth_headers, kind, distance, heard):
    from app.services.consumable_use import apply_consumable_use

    pair = _setup_pair(client, create_user, auth_headers)
    actor, observer = pair['actor_location'], pair['target_location']
    actor.stealth = {'total': 20, 'enhanced': False, 'revealed': [], 'sound': {}}
    observer.pos_x = actor.pos_x + distance
    db.session.commit()

    envelope = {'id': 'sound-test', 'source': {'snapshot': {'name': 'Тестовый расходник'}}}
    result = apply_consumable_use(actor.character, actor.character, envelope, sound_kind=kind)
    assert (result.get('sound_location_id') == actor.location_id) is heard
    assert bool(actor.stealth['sound']) is heard


def test_enhance_works_once_outside_combat_without_spending_action_points(client, create_user, auth_headers):
    pair = _setup_pair(client, create_user, auth_headers)
    actor = pair['actor_location']
    actor.stealth = {'total': 12, 'enhanced': False, 'revealed': [], 'sound': {}}
    combat = LocationCombatState.query.filter_by(location_id=actor.location_id).one()
    combat.status = 'idle'
    actor.action_points_current = 0
    db.session.commit()

    enhanced = _request(client, pair, auth_headers, action='stealth_enhance')
    assert enhanced.status_code == 200, enhanced.json
    assert enhanced.json['narrative_action']['action_points'] == 0
    assert actor.stealth == {'total': 15, 'enhanced': True, 'revealed': [], 'sound': {}}
    assert actor.action_points_current == 0
    assert _request(client, pair, auth_headers, action='stealth_enhance').status_code == 400
    assert _request(client, pair, auth_headers, action='stealth_search').status_code == 400


def test_room_socket_does_not_send_hidden_character_or_position_to_other_player(
        app, client, create_user, auth_headers, monkeypatch):
    from app.sockets.auth import handle_authenticate
    from app.sockets.location import handle_join_location

    pair = _setup_pair(client, create_user, auth_headers)
    actor = pair['actor_location']
    db.session.add(LocationObject(location_id=actor.location_id, type='bush', name='Куст',
                                  tile_x=1, tile_y=1, properties={'blocks_movement':False}))
    db.session.commit()
    socketio.on_event('authenticate', handle_authenticate)
    socketio.on_event('join_location', handle_join_location)
    player = socketio.test_client(app)
    try:
        token = pair['target_user']['token']
        player.emit('authenticate', {'lobby_id':pair['lobby'].id, 'token':token})
        player.emit('join_location', {'location_id':actor.location_id, 'token':token})
        player.get_received()
        monkeypatch.setattr('app.services.combat.random.randint', lambda *_: 17)
        hidden = _request(client, pair, auth_headers, action='stealth_hide')
        assert hidden.status_code == 200, hidden.json
        packets = player.get_received()
        states = [packet['args'][0] for packet in packets if packet['name'] == 'combat_state_updated']
        assert states and all(c['character_id'] != actor.character_id for c in states[-1]['characters'])
        assert states[-1]['initiative_entries'] == [
            {'name': actor.character.name}, {'location_character_id': pair['target_location'].id},
        ]
        assert states[-1]['current_turn_name'] == actor.character.name
        assert not any(packet['name'] == 'combat_character_updated'
                       and packet['args'][0]['character_id'] == actor.character_id for packet in packets)
        player.emit('join_location', {'location_id':actor.location_id, 'token':token})
        loc_state = next(packet['args'][0] for packet in player.get_received() if packet['name'] == 'location_state')
        assert all(c['character_id'] != actor.character_id for c in loc_state)
    finally:
        player.disconnect()


@pytest.mark.parametrize('concealed', [False, True], ids=['visible', 'concealed'])
def test_movement_socket_sends_path_to_players_who_can_see_it(app, client, create_user, auth_headers, concealed):
    from app.sockets.auth import handle_authenticate
    from app.sockets.location import handle_join_location, handle_move_in_location

    pair = _setup_pair(client, create_user, auth_headers)
    actor, observer = pair['actor_location'], pair['target_location']
    actor.movement_points_current = 8
    if concealed:
        observer.facing_x, observer.facing_y = 1, 0
        actor.stealth = {'total': 20, 'enhanced': False, 'revealed': [], 'sound': {}}
    db.session.commit()
    socketio.on_event('authenticate', handle_authenticate)
    socketio.on_event('join_location', handle_join_location)
    socketio.on_event('move_in_location', handle_move_in_location)
    owner = socketio.test_client(app)
    viewer = socketio.test_client(app)
    try:
        for player, user in [(owner, pair['actor_user']), (viewer, pair['target_user'])]:
            player.emit('authenticate', {'lobby_id': pair['lobby'].id, 'token': user['token']})
            player.emit('join_location', {'location_id': actor.location_id, 'token': user['token']})
            player.get_received()
        owner.emit('move_in_location', {
            'token': pair['actor_user']['token'], 'location_id': actor.location_id,
            'character_id': actor.character_id, 'x': 1, 'y': 2, 'movement_mode': 'walk',
        })
        packets = owner.get_received()
        assert not any(packet['name'] == 'movement_rejected' for packet in packets), packets
        move, = [packet['args'][0] for packet in packets if packet['name'] == 'character_moved']
        assert (move['path'][0]['x'], move['path'][0]['y']) == (1, 1)
        assert (move['path'][-1]['x'], move['path'][-1]['y']) == (1, 2)
        assert move['movement_mode'] == 'walk'
        visible_moves = [packet['args'][0] for packet in viewer.get_received() if packet['name'] == 'character_moved']
        assert visible_moves == ([] if concealed else [move])
    finally:
        owner.disconnect()
        viewer.disconnect()


def test_blind_shot_at_empty_cell_spends_ammunition_and_rolls_with_disadvantage(
        client, create_user, auth_headers, monkeypatch):
    pair = _setup_pair(client, create_user, auth_headers)
    actor = pair['actor_location']
    data = deepcopy(actor.character.data)
    data['activeWeaponIndex'] = 0
    data['weapons'] = [{'name':'Карабин проверки', 'category':'weapon', 'subcategory':'Карабины',
                        'ammo':2, 'durability':100, 'maxDurability':100,
                        'attributes':{'damage':20, 'range':20, 'caliber':'9x18'}}]
    actor.character.data = data
    actor.drawn_weapon_index = 0
    actor.facing_x, actor.facing_y = 1, 0
    db.session.commit()
    rolls = iter([15, 6])
    monkeypatch.setattr('app.services.combat.random.randint', lambda low, high: next(rolls, 10))
    response = _request(client, pair, auth_headers, action='attack', fire_mode='unaimed',
                        weapon_index=0, action_points=2, shot_count=1,
                        attribute_choice='blind_position', target_x=3, target_y=1)
    assert response.status_code == 200, response.json
    shot, = response.json['attack']['results']
    assert shot['rolls'] == [15, 6] and shot['roll'] == 6 and not shot['hit']
    assert not response.json['attack'].get('awaiting_retry')
    assert actor.character.data['weapons'][0]['ammo'] == 1
    assert actor.action_points_current == 3


@pytest.mark.parametrize(('action', 'radius', 'bonus'), [('stealth_speak', 20, 3), ('stealth_shout', 50, 5)])
@pytest.mark.parametrize(('speaker_inside', 'listener_inside'), [(False, False), (True, True), (True, False), (False, True)])
@pytest.mark.parametrize('past_limit', [False, True])
def test_voice_attenuates_between_indoors_and_outdoors_in_both_directions(
        client, create_user, auth_headers, monkeypatch, action, radius, bonus,
        speaker_inside, listener_inside, past_limit):
    pair = _setup_pair(client, create_user, auth_headers)
    actor, observer = pair['actor_location'], pair['target_location']
    actor.stealth = {'total': 99, 'enhanced':False, 'revealed':[], 'sound':{}}
    gap = radius // 5 if speaker_inside != listener_inside else radius
    observer.pos_x, observer.pos_y = actor.pos_x + gap + int(past_limit), actor.pos_y
    db.session.commit()
    monkeypatch.setattr('app.services.noise.space', lambda _location, _objects, x, y, level: {
        'kind': 'closed' if (speaker_inside if x == actor.pos_x else listener_inside) else 'open',
    })

    response = _request(client, pair, auth_headers, action=action)
    assert response.status_code == 200, response.json
    assert actor.stealth['sound'].get(str(observer.id), {}).get('speech', 0) == (0 if past_limit else bonus)
    assert actor.action_points_current == 5


def test_hearing_search_uses_speech_bonus_only_for_a_capable_listener(
        client, create_user, auth_headers, monkeypatch):
    pair = _setup_pair(client, create_user, auth_headers)
    actor, observer = pair['actor_location'], pair['target_location']
    actor.stealth = {'total': 18, 'enhanced': False, 'revealed': [], 'sound': {}}
    data = deepcopy(observer.character.data)
    data['skills']['physical']['awareness'] = {'base': 10}
    observer.character.data = data
    combat = LocationCombatState.query.filter_by(location_id=actor.location_id).one()
    combat.current_location_character_id = observer.id
    db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint', lambda *_: 13)

    shouted = _request(client, pair, auth_headers, action='stealth_shout')
    assert shouted.status_code == 200
    assert actor.stealth['revealed'] == []
    found = _request(client, pair, auth_headers, other=True, action='stealth_search', attribute_choice='hearing')
    assert found.status_code == 200, found.json
    assert found.json['narrative_action']['detected'] == ['Источник звука']


def test_shout_can_automatically_give_away_position_without_visual_detection(client, create_user, auth_headers):
    pair = _setup_pair(client, create_user, auth_headers)
    actor, observer = pair['actor_location'], pair['target_location']
    actor.stealth = {'total': 4, 'enhanced': False, 'revealed': [], 'sound': {}}
    data = deepcopy(observer.character.data)
    data['skills']['physical']['awareness'] = {'base': 10}
    observer.character.data = data
    db.session.commit()

    result = _request(client, pair, auth_headers, action='stealth_shout')
    assert result.status_code == 200, result.json
    assert actor.stealth['sound'][str(observer.id)]['speech'] == 5
    assert actor.stealth['revealed'] == []
    assert actor.stealth['located_by_sound'][str(observer.id)] == {'x': 1, 'y': 1, 'level': 0}


def test_prone_character_leaves_last_visible_pose_when_crawling_behind_cover(client, create_user, auth_headers):
    from app.services.character_stealth import refresh_geometry

    pair = _setup_pair(client, create_user, auth_headers)
    scout, observer = pair['actor_location'], pair['target_location']
    pair['lobby'].game_time_minutes = 720
    scout.pos_x, scout.pos_y = 5, 5
    observer.pos_x, observer.pos_y = 10, 5
    observer.facing_x, observer.facing_y = -1, 0
    cover = LocationObject(location_id=scout.location_id, type='wall', tile_x=7, tile_y=5,
                          properties={'dimensions':{'width':.3, 'depth':4, 'height':1.5}})
    db.session.add(cover)
    db.session.commit()

    change = _request(client, pair, auth_headers, action='change_posture', posture='prone', payment='action')
    assert change.status_code == 200, change.json
    assert scout.stealth['total'] is None
    observed = _request(client, pair, auth_headers, other=True).json
    memory, = observed['stealth_memory']
    assert (memory['posX'], memory['posY'], memory['posture']) == (5, 5, 'standing')
    assert all(entry['character_id'] != scout.character_id for entry in observed['characters'])

    scout.pos_y = 6
    check_after_motion(scout, moved=True)
    db.session.commit()
    assert _request(client, pair, auth_headers, other=True).json['stealth_memory'] == [memory]
    owner_view = _request(client, pair, auth_headers).json
    assert any(entry['character_id'] == scout.character_id and entry['y'] == 6 for entry in owner_view['characters'])
    assert not owner_view.get('stealth_memory')

    db.session.delete(cover)
    db.session.flush()
    assert refresh_geometry(scout.location_id)
    db.session.commit()
    observed = _request(client, pair, auth_headers, other=True).json
    assert not observed.get('stealth_memory')
    assert any(entry['character_id'] == scout.character_id and entry['y'] == 6 for entry in observed['characters'])


def test_player_who_never_saw_the_hidden_actor_gets_no_ghost(client, create_user, auth_headers, monkeypatch):
    pair = _setup_pair(client, create_user, auth_headers)
    scout, observer = pair['actor_location'], pair['target_location']
    pair['lobby'].game_time_minutes = 720
    observer.facing_x, observer.facing_y = 1, 0
    db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint', lambda *_: 20)

    hidden = _request(client, pair, auth_headers, action='stealth_hide')
    assert hidden.status_code == 200, hidden.json
    seen = _request(client, pair, auth_headers, other=True).json
    assert seen['initiative_entries'] == [{'name': scout.character.name}, {'location_character_id': observer.id}]
    assert seen['stealth_memory'] == []


def test_walking_into_full_cover_remembers_the_last_visible_step(client, create_user, auth_headers):
    pair = _setup_pair(client, create_user, auth_headers)
    scout, observer = pair['actor_location'], pair['target_location']
    pair['lobby'].game_time_minutes = 720
    scout.pos_x, scout.pos_y = 5, 9
    observer.pos_x, observer.pos_y = 11, 9
    observer.facing_x, observer.facing_y = -1, 0
    db.session.add(LocationObject(location_id=scout.location_id, type='wall', tile_x=8, tile_y=10,
                                 properties={'dimensions':{'width':.3, 'depth':2.2, 'height':3}}))
    db.session.flush()
    route = [{'x':5, 'y':y, 'level':0} for y in (6, 7, 8, 9)]
    check_after_motion(scout, moved=True, surfaces=route, origin=(5, 6, 0))
    db.session.commit()

    projected = _request(client, pair, auth_headers, other=True).json
    ghost, = projected['stealth_memory']
    assert (ghost['posX'], ghost['posY']) == (5, 8)
    assert scout.pos_y == 9


@pytest.mark.parametrize(('roll', 'deafness', 'located'), [
    (12, 0, True), (13, 0, False), (17, 0, False), (12, 21, False), (12, 90, False),
])
def test_walking_behind_a_wall_can_reveal_the_scout_by_sound_only(client, create_user, auth_headers, monkeypatch,
                                                                 roll, deafness, located):
    from app.services.combat import CombatService

    pair = _setup_pair(client, create_user, auth_headers)
    scout, observer = pair['actor_location'], pair['target_location']
    pair['lobby'].game_time_minutes = 720
    scout.pos_x, scout.pos_y, scout.facing_x, scout.facing_y = 5, 6, 0, 1
    scout.movement_points_current = 10
    scout.character.data = {**scout.character.data, 'skills': {'other': {'stealth': {'base': 10}}}}
    observer.pos_x, observer.pos_y = 11, 9
    observer.facing_x, observer.facing_y = -1, 0
    observer.character.data = {**observer.character.data, 'skills': {'physical': {'awareness': {'base': 10}}},
                               'health': {**observer.character.data['health'], 'deafness': deafness}}
    db.session.add(LocationObject(location_id=scout.location_id, type='wall', tile_x=8, tile_y=10,
                                 properties={'dimensions': {'width': .3, 'depth': 2.2, 'height': 3}}))
    db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint', lambda *_: roll)

    CombatService.move_character(scout.location_id, pair['actor_user']['id'], scout.character_id, 5, 9,
                                 movement_mode='walk')

    if deafness < 90:
        assert scout.stealth['total'] == roll
        assert scout.stealth['sound'][str(observer.id)]['activity'] == 3
    else:
        assert scout.stealth['total'] is None and not scout.stealth['sound']
    state = _request(client, pair, auth_headers, other=True).json
    assert state['heard_stealth_positions'] == ([{'x': 5, 'y': 9, 'level': 0}] if located else [])
    assert all(entry['character_id'] != scout.character_id for entry in state['characters'])


@pytest.mark.parametrize(('blind', 'second_protection'), [(False, None), (True, None), (True, 100), (True, 10)],
                         ids=['wall', 'remembered-cell', 'second-wall-stops', 'second-wall-pierced'])
@pytest.mark.parametrize('penetration', [0, 100], ids=['stopped', 'penetrated'])
@pytest.mark.parametrize('target_cell', ['in-line', 'sideways', 'beyond', 'empty'])
@pytest.mark.parametrize('wall_height', [1.2, 3], ids=['low-wall', 'full-wall'])
def test_shooting_at_cover_neither_requires_nor_reveals_a_hidden_target(
        client, create_user, auth_headers, monkeypatch, blind, second_protection, penetration, target_cell, wall_height):
    pair = _setup_pair(client, create_user, auth_headers)
    target, shooter = pair['actor_location'], pair['target_location']
    pair['lobby'].game_time_minutes = 720
    shooter.pos_x, shooter.pos_y, shooter.facing_x, shooter.facing_y = 2, 5, 1, 0
    target.pos_x, target.pos_y = {'in-line':(7,5), 'sideways':(7,6), 'beyond':(9,5), 'empty':(7,5)}[target_cell]
    target.stealth = {'total':90, 'enhanced':False, 'revealed':[], 'sound':{}}
    if blind and target_cell == 'in-line':
        target.stealth = {**target.stealth, 'located_by_sound': {str(shooter.id): {'x': 7, 'y': 5, 'level': 0}}}
    target.character.data = {**target.character.data, 'health':{'current':700, 'max':700, 'effects':[]}}
    cover = LocationObject(location_id=shooter.location_id, type='wall', name='Плита', tile_x=4, tile_y=5,
                          properties={'dimensions':{'width':.4, 'depth':3, 'height':wall_height}, 'cover_hp':200,
                                      'cover_max_hp':200, 'cover_base_physical_protection':80})
    db.session.add(cover)
    second = None
    if second_protection is not None:
        second = LocationObject(location_id=shooter.location_id, type='wall', name='Вторая стена', tile_x=6, tile_y=5,
            properties={'dimensions':{'width':.4, 'depth':3, 'height':1 if wall_height == 1.2 else wall_height}, 'cover_hp':200,
                        'cover_max_hp':200, 'cover_base_physical_protection':second_protection})
        db.session.add(second)
    state = LocationCombatState.query.filter_by(location_id=shooter.location_id).one()
    state.current_location_character_id = shooter.id
    if target_cell == 'empty':
        state.turn_order = [shooter.id]
        db.session.flush()
        db.session.delete(target)
    shooter.drawn_weapon_index = 0
    data = deepcopy(shooter.character.data)
    data['activeWeaponIndex'] = 0
    data['weapons'] = [{'id':'cover-carbine', 'name':'Карабин проверки', 'category':'weapon', 'subcategory':'Карабины',
                        'ammo':2, 'durability':100, 'maxDurability':100,
                        'attributes':{'damage':20, 'range':25, 'caliber':'9x18', 'armor_piercing':penetration}}]
    shooter.character.data = data
    db.session.commit()
    hp_before = target.character.data['health']['current']
    monkeypatch.setattr('app.services.combat.random.randint', lambda low, high: high)

    selected = {'attribute_choice':'blind_position', 'target_x':7, 'target_y':5} if blind else {'target_object_id':cover.id}
    response = _request(client, pair, auth_headers, other=True, action='attack', fire_mode='unaimed',
                        weapon_index=0, action_points=2, shot_count=1, **selected)
    assert response.status_code == 200, response.json
    shot, = response.json['attack']['results']
    assert shot['rolls'] == ([20, 20] if blind else [20])
    if blind:
        assert shot['disadvantage'] is True
    wall_hit = not blind or wall_height == 3
    assert bool(shot.get('cover_hit')) is wall_hit
    assert cover.properties['cover_hp'] == (180 if wall_hit else 200)
    if wall_hit:
        assert shot['cover_penetrated'] is bool(penetration)
        assert shot['cover_damage']['physical_protection'] == 80
    assert not any(key.startswith('target_behind_cover_') for key in shot)
    if wall_hit:
        assert response.json['attack']['damage_total'] == 0
    assert shooter.action_points_current == 3 and shooter.character.data['weapons'][0]['ammo'] == 1
    second_hit = second is not None and wall_hit and bool(penetration)
    if second is not None:
        assert second.properties['cover_hp'] == (180 if second_hit else 200)
        if second_hit:
            assert second.properties['cover_physical_protection'] == second_protection
    expected_hit = target_cell == 'in-line' and (not wall_hit or bool(penetration)) and not (second_hit and second_protection == 100)
    assert (target.character.data['health']['current'] < hp_before) is expected_hit
    if wall_hit:
        from app.services.action_journal import entries
        event, = entries(shooter.character)[-1]['events']
        assert event['targets'] == []
        expected_walls = [('Плита', 200, 180, bool(penetration))]
        if second_hit:
            expected_walls.append(('Вторая стена', 200, 180, second_protection == 10))
        assert [(hit['name'], hit['hp_before'], hit['hp'], hit['penetrated'])
                for hit in event['cover_hits']] == expected_walls


@pytest.mark.parametrize('portal_type', ['door', 'window'])
@pytest.mark.parametrize('open_portal', [False, True])
def test_blind_shot_uses_openings_without_a_target_behind_them(
        client, create_user, auth_headers, monkeypatch, portal_type, open_portal):
    pair = _setup_pair(client, create_user, auth_headers)
    shooter = pair['actor_location']
    shooter.pos_x, shooter.pos_y, shooter.facing_x, shooter.facing_y = 5, 8, 0, -1
    shooter.drawn_weapon_index = 0
    shooter.character.data = {**shooter.character.data, 'weapons':[
        {'id':'opening-carbine', 'name':'Карабин', 'category':'weapon', 'subcategory':'Карабины', 'ammo':2,
         'durability':100, 'maxDurability':100, 'attributes':{'damage':20, 'range':20, 'caliber':'9x18'}},
    ]}
    wall = LocationObject(location_id=shooter.location_id, type='wall', tile_x=5, tile_y=6,
                          properties={'dimensions':{'width':4, 'depth':.2, 'height':2.4}})
    portal = LocationObject(location_id=shooter.location_id, type=portal_type, tile_x=5, tile_y=6,
                            properties={'is_open':open_portal, 'elevation':.7 if portal_type == 'window' else 0,
                                        'dimensions':{'width':1, 'depth':.2, 'height':1.1 if portal_type == 'window' else 2}})
    db.session.add_all([wall, portal])
    db.session.commit()
    monkeypatch.setattr('app.services.combat.random.randint', lambda low, high: high)

    result = _request(client, pair, auth_headers, action='attack', fire_mode='unaimed', weapon_index=0,
        action_points=2, shot_count=1, attribute_choice='blind_position', target_x=5, target_y=4)
    assert result.status_code == 200, result.json
    shot, = result.json['attack']['results']
    assert shot['rolls'] == [20, 20]
    assert bool(shot.get('cover_hit')) is (portal_type == 'door' and not open_portal)
    if portal_type == 'window':
        assert 'cover_hp' not in portal.properties
