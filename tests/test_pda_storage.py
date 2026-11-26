"""Метки и снимки сохраняются на конкретном физическом КПК."""

from base64 import b64encode
from uuid import uuid4

import pytest

from app.services.exceptions import NotFoundError, PermissionDenied, ValidationError
from app.services.pda_storage import operate, snapshot
from test_grenade_rules import grenade_game
from test_pda_device_accounts import account_game, selection


def test_coordinate_marks_are_private_and_validate_actual_dimensions(account_game):
    case = account_game
    character_id, user_id = case['actor_character'].id, case['actor_user']['id']
    select = selection()
    bounds = snapshot(character_id,user_id,select)['map']
    payload = {**select,'operation':'mark','entry_id':str(uuid4()),'x':bounds['width'] - 1,'y':0,'title':'Просека'}
    mark = operate(character_id,user_id,payload)
    assert operate(character_id,user_id,payload) == mark
    assert snapshot(character_id,user_id,select)['marks'] == [mark]
    assert snapshot(character_id,user_id,selection(1))['marks'] == []
    with pytest.raises(PermissionDenied):
        snapshot(character_id,case['target_user']['id'],select)
    with pytest.raises(ValidationError):
        operate(character_id,user_id,{**payload,'entry_id':str(uuid4()),'x':bounds['width']})
    operate(character_id,user_id,{**select,'operation':'delete','entry_id':mark['id']})
    assert snapshot(character_id,user_id,select)['marks'] == []


def test_gallery_only_accepts_photo_data_from_the_carriers_location(account_game):
    case = account_game
    character_id, user_id = case['actor_character'].id, case['actor_user']['id']
    select = selection()
    # Маркеры JPEG достаточны для проверки хранения байтов. Сам кадр проверяется в браузере.
    photo = b64encode(bytes.fromhex('ffd8ffe000104a46494600010100000100010000ffd9')).decode('ascii')
    payload = {**select,'operation':'photo','entry_id':str(uuid4()),'image':photo,'location_id':case['location'].id}
    with pytest.raises(ValidationError, match='подлокации'):
        operate(character_id,user_id,{**payload,'location_id':-1})
    with pytest.raises(ValidationError, match='JPEG'):
        operate(character_id,user_id,{**payload,'image':'dGVzdA=='})
    saved = operate(character_id,user_id,payload)
    assert snapshot(character_id,user_id,select)['photos'] == [saved]
    assert snapshot(character_id,user_id,{**select,'photo_id':saved['id']})['photo']['image'] == photo
    with pytest.raises(NotFoundError):
        snapshot(character_id,user_id,{**selection(1),'photo_id':saved['id']})
    operate(character_id,user_id,{**select,'operation':'delete','entry_id':saved['id']})
    assert snapshot(character_id,user_id,select)['photos'] == []
