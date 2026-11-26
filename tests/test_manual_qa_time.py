"""НПС и мутанты подключаются ко времени только по отдельному выбору ГМа."""
from copy import deepcopy

import pytest

from app.services.character import CharacterService
from test_quick_skill_checks import checks


def make(checks, name, basic):
    return CharacterService.create_character(checks['lobby'].id, checks['actor_user']['id'], name, {
        'basic': basic, 'health': {'current': 700, 'max': 700, 'effects': [{
            'type': 'custom', 'source': 'manual-qa-clock', 'name': 'Проверка времени',
            'remaining': 2, 'remaining_seconds': 120, 'time_unit': 'minute', 'tick': 'time_elapsed',
        }]},
    })


@pytest.mark.parametrize('basic,expected', [({}, True), ({'is_npc': True}, False),
                                         ({'is_mutant': True}, False)])
def test_character_type_sets_time_default_but_does_not_hide_gm_control(client, checks, auth_headers, basic, expected):
    character = make(checks, 'Проверка исходного участия', basic)
    assert character.time_active is expected
    response = client.get(f'/lobbies/{checks["lobby"].id}/characters', headers=auth_headers(checks['actor_user']))
    assert response.status_code == 200
    row = next(item for item in response.json if item['id'] == character.id)
    assert row['time_active'] is expected


def test_npc_and_mutant_clocks_pause_until_gm_opts_them_in_and_can_be_disabled_again(client, checks, auth_headers):
    npc = make(checks, 'НПС с выбором времени', {'is_npc': True})
    mutant = make(checks, 'Мутант с выбором времени', {'is_mutant': True})
    endpoint = f'/lobbies/{checks["lobby"].id}'
    gm = auth_headers(checks['actor_user'])
    player = auth_headers(checks['target_user'])

    def clock(minute):
        response = client.patch(endpoint+'/time', headers=gm, json={'game_day': 1, 'game_time_minutes': minute})
        assert response.status_code == 200, response.json

    def remaining(character):
        response = client.get(f'/lobbies/characters/{character.id}', headers=gm)
        assert response.status_code == 200
        return next((e['remaining_seconds'] for e in response.json['data']['health']['effects']
                     if e.get('source') == 'manual-qa-clock'), 0)

    assert not npc.time_active and not mutant.time_active
    clock(1)
    assert remaining(npc) == remaining(mutant) == 120
    refused = client.patch(endpoint+'/characters/time-active', headers=player,
                           json={'character_ids': [npc.id, mutant.id]})
    assert refused.status_code == 403
    assert not npc.time_active and not mutant.time_active
    enabled = client.patch(endpoint+'/characters/time-active', headers=gm,
                           json={'character_ids': [npc.id, mutant.id]})
    assert enabled.status_code == 200, enabled.json
    clock(2)
    assert remaining(npc) == remaining(mutant) == 60
    disabled = client.patch(endpoint+'/characters/time-active', headers=gm, json={'character_ids': [mutant.id]})
    assert disabled.status_code == 200
    clock(3)
    assert remaining(npc) == 60
    assert remaining(mutant) == 0


def test_rest_list_uses_npc_activity_set_in_the_sheet(client, checks, auth_headers):
    npc = make(checks, 'НПС', {'is_npc': True})
    mutant = make(checks, 'Мутант', {'is_mutant': True})
    player = make(checks, 'Персонаж игрока', {})
    endpoint = f'/lobbies/{checks["lobby"].id}'
    gm = auth_headers(checks['actor_user'])
    npc_url = f'/lobbies/characters/{npc.id}'

    def listed():
        response = client.get(endpoint + '/characters', headers=gm)
        assert response.status_code == 200
        return {row['id'] for row in response.json if row['listed_for_rest']}

    def can_join_group():
        response = client.get(endpoint + '/world-groups', headers=gm)
        assert response.status_code == 200
        return {row['id'] for row in response.json['available_characters']}

    assert player.id in listed() and not {npc.id, mutant.id} & listed()
    denied = client.put(npc_url, headers=auth_headers(checks['target_user']), json={'time_active': True})
    assert denied.status_code == 403
    assert client.put(npc_url, headers=gm, json={'time_active': 'true'}).status_code == 400
    assert client.put(f'/lobbies/characters/{mutant.id}', headers=gm, json={'time_active': True}).status_code == 400
    for enabled in (True, False):
        saved = client.put(npc_url, headers=gm, json={'time_active': enabled})
        assert saved.status_code == 200
        assert saved.json['data']['_time_active'] is enabled
        assert (npc.id in listed()) is enabled
        assert (npc.id in can_join_group()) is enabled
    assert player.id in listed()
    assert mutant.id not in can_join_group()


def test_sheet_can_disable_preexisting_npc_group_permission(client, checks, auth_headers):
    npc = make(checks, 'НПС старой кампании', {'is_npc': True, 'can_join_group': True})
    from app.services.character_roles import can_join_world_group
    assert can_join_world_group(npc) and not npc.time_active
    result = client.put(f'/lobbies/characters/{npc.id}', headers=auth_headers(checks['actor_user']),
                        json={'time_active': False})
    assert result.status_code == 200, result.json
    assert not can_join_world_group(npc)
