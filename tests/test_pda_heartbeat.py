"""Датчик защищает аккаунт на физическом КПК и отсчитывает игровые сутки."""

from copy import deepcopy

import pytest

from app.extensions import db
from app.models import PdaAccount, PdaDeviceGuard
from app.services.exceptions import PermissionDenied, ValidationError
from app.services.pda_heartbeat import WEEK_MINUTES, access_blocked, now
from app.services.world_factions import get_config, save_config
from test_grenade_rules import grenade_game
from test_pda_device_accounts import account_game, act, register, status


def test_death_locks_owned_device_and_only_matching_group_code_restores_it(account_game):
    case = account_game
    lobby, character = case['lobby'], case['actor_character']
    account = register(case)['account']
    configuration = {'revision': 0, 'source': 'custom', 'relations': [],
                     'groups': [{'id': 'group_one', 'name': 'Первая', 'factions': []},
                                {'id': 'group_two', 'name': 'Вторая', 'factions': []}]}
    codes = save_config(lobby, lobby.gm_id, configuration)['pda_recovery_codes']
    assert len(set(codes.values())) == 2
    with pytest.raises(PermissionDenied):
        get_config(lobby, case['target_user']['id'])
    assert get_config(lobby, lobby.gm_id)['pda_recovery_codes'] == codes
    act(case, 'set_group', group_id='group_one')
    data = deepcopy(character.data)
    data.setdefault('health', {}).setdefault('organs', {}).setdefault('brain', {})['current'] = 0
    character.data = data
    db.session.commit()
    assert status(case)['account'] is None
    assert status(case)['heartbeat']['status'] == 'detached'
    device = character.data['inventory']['pockets'][0]
    assert not access_blocked(lobby.id, device)
    act(case, 'confirm_death')
    assert access_blocked(lobby.id, device)

    # Тот же физический КПК теперь открывает другой владелец.
    receiver = case['target_character']
    source = deepcopy(character.data)
    target = deepcopy(receiver.data)
    target.setdefault('inventory', {}).setdefault('pockets', []).insert(0, source['inventory']['pockets'].pop(0))
    character.data, receiver.data = source, target
    db.session.commit()
    from app.services.pda_accounts import account_action
    arguments = {'item_id': device['id'], 'item_path': ['inventory', 'pockets', 0]}
    with pytest.raises(ValidationError):
        account_action(receiver.id, receiver.owner_id, 'recover_group', {**arguments, 'code': codes['group_two']})
    result = account_action(receiver.id, receiver.owner_id, 'recover_group', {**arguments, 'code': codes['group_one']})
    assert result['account']['id'] == account['id'] and result['heartbeat']['status'] == 'attached'


@pytest.mark.parametrize('login_again', [False, True])
def test_lone_account_expires_after_one_week_unless_somebody_signs_in(account_game, login_again):
    case = account_game
    account = register(case)['account']
    act(case, 'detach_heartbeat')
    act(case, 'confirm_death')
    lobby = case['lobby']
    expiry = now(lobby) + WEEK_MINUTES
    lobby.game_day, lobby.game_time_minutes = divmod(expiry - 1, 1440)
    db.session.commit()
    assert db.session.get(PdaAccount, account['id'])
    if login_again:
        act(case, 'login', 1, login=account['login'], password='synthetic-password')
        assert db.session.get(PdaDeviceGuard, (lobby.id, 'first-pda')).expires_at_minute is None
    lobby.game_day, lobby.game_time_minutes = divmod(expiry, 1440)
    db.session.commit()
    assert bool(db.session.get(PdaAccount, account['id'])) == login_again


def test_government_and_custom_pda_are_initialized_from_server_catalog(account_game):
    from app.models.templates import ItemTemplate
    from app.services.character import CharacterService
    from app.services.equipment_catalog import load_catalog
    from app.services.pda_modifications import GOVERNMENT_RULES, HEARTBEAT

    case = account_game
    character = case['actor_character']
    templates = [ItemTemplate(**entry) for entry in load_catalog() if entry['attributes'].get('pda_variant')]
    db.session.add_all(templates)
    db.session.commit()
    data = deepcopy(character.data)
    assert len(templates) == 2
    data['_revision'] = character.revision
    for template in templates:
        variant = template.attributes['pda_variant']
        item = {'id': variant, 'name': template.name, 'category': 'misc', 'templateId': template.id,
                'quantity': 1, 'attributes': deepcopy(template.attributes)}
        if variant == 'custom':
            item['pdaConfiguredRules'] = ['pda-b5', 'pda-b15', 'pda-b5']
        data['inventory']['pockets'].append(item)
    CharacterService.update_character(character.id, case['actor_user']['id'], {'data': data})
    government, custom = character.data['inventory']['pockets'][-2:]
    assert {record['ruleId'] for record in government['modifications']} == {HEARTBEAT, *GOVERNMENT_RULES}
    assert [record['ruleId'] for record in custom['modifications']] == [HEARTBEAT, 'pda-b5', 'pda-b15']
    assert custom['modifications'][-1]['profileOwnerId'] == character.id
    assert 'pdaConfiguredRules' not in custom
