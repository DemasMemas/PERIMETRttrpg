"""Регрессии №226: старые экземпляры не получают новые правила шаблона."""
from copy import deepcopy

import pytest

from app.extensions import db
from app.models.lobby_templates import LobbyItemTemplate
from app.services.character import CharacterService
from app.services.item_template_lookup import resolve_item_template
from app.services.lobby_template_versions import bind_item_versions
from test_consumable_use import pair
from test_general_consumable import apply_general


def template_payload(delta=-1, category='consumable'):
    return {'name': 'Проверочный препарат', 'category': category, 'attributes': {
        'uses': 1, 'consumable': {'editor_version': 1, 'direct': {'pain_delta': delta},
                                 'modifiers': [], 'effects': []}} if category == 'consumable' else {'version_marker': delta}}


def create_template(client, pair, auth_headers, **kwargs):
    response = client.post(f"/lobbies/{pair['lobby'].id}/templates", headers=auth_headers(pair['actor_user']),
                           json=template_payload(**kwargs))
    assert response.status_code == 201, response.json
    return response.json


def instance(template, identity='issued'):
    return {'id': identity, 'name': template['name'], 'category': template['category'],
            'templateId': template['id'] + 1_000_000, 'templateVersion': template['templateVersion'],
            'attributes': deepcopy(template['attributes']), 'quantity': 1, 'uses': 1, 'maxUses': 1}


def test_local_work_gloves_use_the_room_scoped_frozen_modifier(client, pair, auth_headers):
    from app.services.equipment_passives import craft_difficulty_modifier

    lobby_id = pair['lobby'].id
    endpoint = f'/lobbies/{lobby_id}/templates'
    headers = auth_headers(pair['actor_user'])
    payload = {'name': 'Проверочные рабочие перчатки', 'category': 'gloves',
               'attributes': {'craft_difficulty_modifier': -3}}
    created = client.post(endpoint, headers=headers, json=payload)
    assert created.status_code == 201, created.json
    glove = instance(created.json)
    glove['attributes']['craft_difficulty_modifier'] = -5
    worn = {'equipment': {'gloves': glove}}
    changed = client.put(f"{endpoint}/{created.json['id']}", headers=headers,
                         json={'attributes': {'craft_difficulty_modifier': -1}})
    assert changed.status_code == 200, changed.json
    assert craft_difficulty_modifier(worn, lobby_id) == -3
    assert craft_difficulty_modifier(worn, lobby_id + 1) == 0
    assert craft_difficulty_modifier({'equipment': {'gloves': instance(changed.json)}}, lobby_id) == -1


@pytest.mark.parametrize('delete', [False, True])
def test_old_and_new_medicine_use_their_own_server_rules(client, pair, auth_headers, delete):
    first = create_template(client, pair, auth_headers)
    old = instance(first)
    old['attributes']['consumable']['direct']['pain_delta'] = -999
    endpoint = f"/lobbies/{pair['lobby'].id}/templates/{first['id']}"
    response = client.put(endpoint, headers=auth_headers(pair['actor_user']), json=template_payload(-2))
    assert response.status_code == 200, response.json
    second = response.json
    assert second['templateVersion'] != first['templateVersion']
    new = instance(second, 'new-issued')
    if delete:
        assert client.delete(endpoint, headers=auth_headers(pair['actor_user'])).status_code == 204
        listed = client.get(f"/lobbies/{pair['lobby'].id}/templates", headers=auth_headers(pair['actor_user'])).json
        assert not listed['local']
    data = deepcopy(pair['actor_character'].data)
    data['inventory']['backpack'] = [old, new]
    data['health']['painLevel'] = 5
    pair['actor_character'].data = data
    db.session.commit()
    result = apply_general(client, pair, auth_headers, old, operation='old-use')
    assert result.status_code == 200, result.json
    assert result.json['data']['health']['painLevel'] == 4
    result = apply_general(client, pair, auth_headers, new, operation='new-use')
    assert result.status_code == 200, result.json
    assert result.json['data']['health']['painLevel'] == 2


@pytest.mark.parametrize('category', ['weapon', 'ammo', 'armor', 'helmet', 'gas_mask', 'device',
    'artifact', 'weapon_module', 'container', 'tool', 'armor_plate', 'belt', 'backpack', 'vest',
    'detector', 'exoskeleton_module', 'gas_mask_module', 'glasses', 'gloves', 'grenade',
    'headphones', 'helmet_module', 'jewelry', 'mask', 'melee_weapon', 'misc',
    'pouch', 'crafting_material', 'magazine'])
def test_versions_keep_all_template_fields_and_are_room_scoped(client, pair, auth_headers, category):
    first = create_template(client, pair, auth_headers, category=category)
    item = instance(first)
    assert client.put(f"/lobbies/{pair['lobby'].id}/templates/{first['id']}",
                      headers=auth_headers(pair['actor_user']),
                      json={'name': 'Другое имя', 'attributes': {'version_marker': -99}, 'weight': 17}).status_code == 200
    frozen = resolve_item_template(item, pair['lobby'].id)
    assert frozen.name == first['name'] and frozen.attributes == {'version_marker': -1}
    assert frozen.weight == 0 and frozen.category == category
    assert resolve_item_template(item, pair['lobby'].id + 1) is None
    assert resolve_item_template(item) is None


def test_legacy_item_keeps_first_rules_after_edit_and_delete(client, pair, auth_headers):
    local = LobbyItemTemplate(lobby_id=pair['lobby'].id, created_by=pair['actor_user']['id'],
                              **template_payload())
    db.session.add(local)
    db.session.commit()
    item = {'templateId': local.id + 1_000_000, 'attributes': {'consumable': {'direct': {'pain_delta': -999}}}}
    endpoint = f"/lobbies/{pair['lobby'].id}/templates/{local.id}"
    assert client.put(endpoint, headers=auth_headers(pair['actor_user']), json=template_payload(-2)).status_code == 200
    assert client.delete(endpoint, headers=auth_headers(pair['actor_user'])).status_code == 204
    assert resolve_item_template(item, pair['lobby'].id).attributes['consumable']['direct']['pain_delta'] == -1
    item['templateVersion'] = -1
    assert resolve_item_template(item, pair['lobby'].id) is None


def test_sheet_cannot_replace_version_and_copy_keeps_it(client, pair, auth_headers):
    first = create_template(client, pair, auth_headers)
    original = instance(first)
    endpoint = f"/lobbies/{pair['lobby'].id}/templates/{first['id']}"
    second = client.put(endpoint, headers=auth_headers(pair['actor_user']), json=template_payload(-2)).json
    old_data = {'inventory': {'backpack': [original]}}
    incoming = deepcopy(old_data)
    incoming['inventory']['backpack'][0]['templateVersion'] = second['templateVersion']
    incoming['inventory']['backpack'].append({**deepcopy(original), 'id': 'copy'})
    bind_item_versions(old_data, incoming, pair['lobby'].id)
    assert [item['templateVersion'] for item in incoming['inventory']['backpack']] == [first['templateVersion']] * 2
    legacy_copy = instance(first, 'legacy-copy')
    legacy_copy.pop('templateVersion')
    imported = {'inventory': {'pockets': [legacy_copy]}}
    bind_item_versions({}, imported, pair['lobby'].id)
    assert legacy_copy['templateVersion'] == first['templateVersion']
    incoming = {'inventory': {'pockets': [{**original, 'templateVersion': 999999}]}}
    from app.services.exceptions import ValidationError
    with pytest.raises(ValidationError, match='Версия предмета отсутствует'):
        bind_item_versions({}, incoming, pair['lobby'].id)


def test_issuing_and_moving_item_via_sheet_persists_version(client, pair, auth_headers):
    template = create_template(client, pair, auth_headers)
    character = pair['actor_character']
    data = character.data_snapshot()
    issued = instance(template)
    issued.pop('templateVersion')
    data['inventory']['backpack'] = [issued]
    updated = CharacterService.update_character(character.id, pair['actor_user']['id'], {'data': data})
    saved = updated.character.data['inventory']['backpack'][0]
    assert saved['templateVersion'] == template['templateVersion']
    data = updated.character.data_snapshot()
    data['inventory']['pockets'] = data['inventory'].pop('backpack')
    data['inventory']['pockets'][0].pop('templateVersion')
    updated = CharacterService.update_character(character.id, pair['actor_user']['id'], {'data': data})
    assert updated.character.data['inventory']['pockets'][0]['templateVersion'] == template['templateVersion']


def test_only_gm_edits_template_and_room_identity_is_not_editable(client, pair, auth_headers):
    from app.models.lobby_template_version import LobbyItemTemplateVersion
    template = create_template(client, pair, auth_headers)
    endpoint = f"/lobbies/{pair['lobby'].id}/templates/{template['id']}"
    for method in (client.put, client.delete):
        response = method(endpoint, headers=auth_headers(pair['target_user']), json={'name':'Подмена'})
        assert response.status_code == 403
    for invalid in ({'lobby_id':pair['lobby'].id+1}, template_payload(delta='ошибка')):
        response = client.put(endpoint, headers=auth_headers(pair['actor_user']), json=invalid)
        assert response.status_code == 400, response.json
    assert LobbyItemTemplateVersion.query.count() == 1
    saved = db.session.get(LobbyItemTemplate, template['id'])
    assert saved.lobby_id == pair['lobby'].id
    assert saved.attributes['consumable']['direct']['pain_delta'] == -1


def test_trade_keeps_old_version_after_template_deletion(client, pair, auth_headers):
    from app.services.character_interaction import CharacterInteractionService
    template = create_template(client, pair, auth_headers)
    source_data = deepcopy(pair['actor_character'].data)
    target_data = deepcopy(pair['target_character'].data)
    old = instance(template)
    old['quantity'] = 2
    source_data['inventory']['backpack'] = [old]
    target_data['inventory']['backpack'] = []
    target_data['health']['painLevel'] = 5
    endpoint = f"/lobbies/{pair['lobby'].id}/templates/{template['id']}"
    assert client.put(endpoint, headers=auth_headers(pair['actor_user']), json=template_payload(-2)).status_code == 200
    assert client.delete(endpoint, headers=auth_headers(pair['actor_user'])).status_code == 204
    CharacterInteractionService._apply_offer(source_data, target_data, [
        {'item_id': old['id'], 'path': ['inventory','backpack',0], 'amount': 1}])
    transferred = target_data['inventory']['backpack'][0]
    assert transferred['templateVersion'] == template['templateVersion']
    assert source_data['inventory']['backpack'][0]['quantity'] == 1
    pair['actor_character'].data = source_data
    pair['target_character'].data = target_data
    db.session.commit()
    response = client.post(f"/lobbies/characters/{pair['target_character'].id}/general-consumable",
        headers=auth_headers(pair['target_user']), json={
            'operation_id':'received-old-item',
            'source':{'path':['inventory','backpack',0],'snapshot':transferred},
            'application':{'kind':'self','actionPoints':0},
        })
    assert response.status_code == 200, response.json
    assert response.json['data']['health']['painLevel'] == 4


def transfer_room(pair):
    from app.models import Lobby,LobbyParticipant,LobbyCharacter
    room=Lobby(name='Комната переноса',gm_id=pair['actor_user']['id'],invite_code='TRANSFER')
    db.session.add(room);db.session.flush()
    db.session.add(LobbyParticipant(lobby_id=room.id,user_id=pair['actor_user']['id']))
    character=LobbyCharacter(lobby_id=room.id,owner_id=pair['actor_user']['id'],name='Импорт',
        data=deepcopy(pair['actor_character'].data))
    db.session.add(character);db.session.commit()
    return room,character


@pytest.mark.parametrize('role', [
    {'is_npc': True}, {'basic': {'is_npc': True}},
    {'basic': {'character_type': 'npc'}}, {'basic': {'is_npc': False}}, {},
])
def test_separate_template_then_character_import_preserves_old_rules_ids_and_state(client,pair,auth_headers,role):
    from app.models.lobby_template_version import LobbyItemTemplateVersion as Version
    first=create_template(client,pair,auth_headers)
    old=instance(first);old.update(quantity=2,uses=1,durability=73,energy_seconds=137)
    endpoint=f"/lobbies/{pair['lobby'].id}/templates/{first['id']}"
    assert client.put(endpoint,headers=auth_headers(pair['actor_user']),json=template_payload(-2)).status_code==200
    data=deepcopy(pair['actor_character'].data);data['inventory']['backpack']=[old];data['health']['painLevel']=5
    pair['actor_character'].data=data;db.session.commit()
    headers=auth_headers(pair['actor_user'])
    package=client.get(f"/lobbies/{pair['lobby'].id}/templates/transfer",headers=headers).json
    sheet=client.get(f"/lobbies/characters/{pair['actor_character'].id}/transfer",headers=headers).json
    room,character=transfer_room(pair)
    character.data={**deepcopy(character.data), **role};db.session.commit()
    from app.services.character_roles import is_npc
    was_npc = is_npc(character)
    # Роль из файла не должна переклассифицировать принимающий лист.
    sheet['data']['is_npc'] = not was_npc
    sheet['data'].setdefault('basic', {})['is_npc'] = not was_npc
    target=f'/lobbies/{room.id}/templates/transfer'
    preview=client.post(target,headers=headers,json={'package':package,'preview':True})
    assert preview.status_code==200 and preview.json['templates'][0]['versions']==2
    assert LobbyItemTemplate.query.filter_by(lobby_id=room.id).count()==0
    imported=client.post(target,headers=headers,json={'package':package,'preview':False})
    assert imported.status_code==200,imported.json
    assert imported.json=={'created':1,'reused':0}
    assert client.post(target,headers=headers,json={'package':package,'preview':False}).json=={'created':0,'reused':1}
    assert Version.query.filter_by(lobby_id=room.id).count()==2
    url=f'/lobbies/characters/{character.id}/transfer'
    choice=client.post(url,headers=headers,json={'action':'preview','package':sheet})
    assert choice.status_code==200,choice.json
    ref,=choice.json['references']
    option=next(v for v in choice.json['options'] if v['origin_key']==ref['origin_key'])
    saved=client.post(url,headers=headers,json={'action':'import','package':sheet,
        'bindings':{ref['key']:option['value']},'character_revision':character.revision})
    assert saved.status_code==200,saved.json
    assert is_npc(saved.json['data']) is was_npc
    for level in (None, 'basic'):
        expected = role if level is None else role.get(level, {})
        actual = saved.json['data'] if level is None else saved.json['data'].get(level, {})
        for key in ('is_npc', 'character_type'):
            assert actual.get(key) == expected.get(key)
    item=saved.json['data']['inventory']['backpack'][0]
    assert {k:item[k] for k in ('id','quantity','uses','durability','energy_seconds')}=={k:old[k] for k in ('id','quantity','uses','durability','energy_seconds')}
    assert item['templateId']!=old['templateId'] and item['templateVersion']!=old['templateVersion']
    assert resolve_item_template(item,room.id).attributes['consumable']['direct']['pain_delta']==-1
    db.session.expire_all()
    assert character.data['inventory']['backpack'][0]['templateVersion']==item['templateVersion']
    applied=client.post(f'/lobbies/characters/{character.id}/general-consumable',headers=headers,json={
        'operation_id':'imported-old-use','source':{'path':['inventory','backpack',0],'snapshot':item},
        'application':{'kind':'self','actionPoints':0}})
    assert applied.status_code==200,applied.json
    assert applied.json['data']['health']['painLevel']==4


def test_explicit_choice_replaces_only_template_rules_preserving_instance_state(client,pair,auth_headers):
    from app.services.template_transfer import bind_character,references
    first=create_template(client,pair,auth_headers)
    second=client.put(f"/lobbies/{pair['lobby'].id}/templates/{first['id']}",
        headers=auth_headers(pair['actor_user']),json=template_payload(-2)).json
    item=instance(first);item.update(uses=1,maxUses=3,durability=73,quantity=4)
    item['attributes']['consumable']['direct']['pain_delta']=-999
    data={'inventory':{'backpack':[item]}}
    ref,=references(data)
    bound=bind_character(pair['lobby'].id,data,{ref['key']:second['templateVersion']})['inventory']['backpack'][0]
    assert bound['attributes']['consumable']['direct']['pain_delta']==-2
    assert (bound['id'],bound['uses'],bound['durability'],bound['quantity'])==(item['id'],1,73,4)


def test_transfer_rewrites_dependent_templates_nested_items_and_archives(client,pair,auth_headers):
    from app.services.template_transfer import export_templates,import_templates,bind_character,preview_character
    from app.models.lobby_template_version import LobbyItemTemplateVersion as Version
    weapon=create_template(client,pair,auth_headers,category='weapon')
    module=client.post(f"/lobbies/{pair['lobby'].id}/templates",headers=auth_headers(pair['actor_user']),json={
        'name':'Зависимый магазин','category':'magazine','attributes':{'compatible_weapons':[weapon['id']+1_000_000]}}).json
    assert client.delete(f"/lobbies/{pair['lobby'].id}/templates/{module['id']}",headers=auth_headers(pair['actor_user'])).status_code==204
    package=export_templates(pair['lobby'].id)
    room,_=transfer_room(pair)
    assert import_templates(room.id,pair['actor_user']['id'],package)=={'created':2,'reused':0}
    db.session.commit()
    assert LobbyItemTemplate.query.filter_by(lobby_id=room.id).count()==1
    saved_module=Version.query.filter_by(lobby_id=room.id).order_by(Version.id.desc()).first()
    new_weapon=LobbyItemTemplate.query.filter_by(lobby_id=room.id).one()
    assert saved_module.snapshot['attributes']['compatible_weapons']==[new_weapon.id+1_000_000]
    nested=instance(module,'loaded-module')
    sheet={'weapons':[{**instance(weapon,'weapon-id'),'installedMagazine':nested}],
        'inventory':{'pockets':[]}}
    preview=preview_character(room.id,sheet)
    bindings={r['key']:next(o['value'] for o in preview['options'] if o['category']==r['category']) for r in preview['references']}
    bound=bind_character(room.id,sheet,bindings)
    assert bound['weapons'][0]['id']=='weapon-id'
    assert bound['weapons'][0]['installedMagazine']['id']=='loaded-module'
    assert bound['weapons'][0]['installedMagazine']['attributes']['compatible_weapons']==[new_weapon.id+1_000_000]


@pytest.mark.parametrize('problem',['missing_binding','foreign_version','wrong_category','stale','ordinary_save'])
def test_import_rejects_implicit_or_invalid_binding_without_changing_sheet(client,pair,auth_headers,problem):
    first=create_template(client,pair,auth_headers)
    room,character=transfer_room(pair)
    sheet={'inventory':{'backpack':[instance(first)]}}
    revision=character.revision;before=deepcopy(character.data)
    headers=auth_headers(pair['actor_user'])
    payload={'action':'import','package':sheet,'bindings':{f"{first['id']+1_000_000}:{first['templateVersion']}":first['templateVersion']},'character_revision':revision}
    if problem=='missing_binding':payload['bindings']={}
    if problem=='stale':payload['character_revision']=revision-1
    if problem=='wrong_category':
        other=client.post(f'/lobbies/{room.id}/templates',headers=headers,json=template_payload(category='tool')).json
        payload['bindings']={next(iter(payload['bindings'])):other['templateVersion']}
    if problem=='ordinary_save':
        response=client.put(f'/lobbies/characters/{character.id}',headers=headers,json={'data':{**sheet,'_revision':revision}})
    else:response=client.post(f'/lobbies/characters/{character.id}/transfer',headers=headers,json=payload)
    assert response.status_code in {400,409},response.json
    db.session.refresh(character)
    assert character.data==before


def test_template_import_rolls_back_all_entries_on_missing_dependency_and_validates_access(client,pair,auth_headers):
    from app.services.template_transfer import export_templates
    first=create_template(client,pair,auth_headers)
    room,_=transfer_room(pair)
    package=export_templates(pair['lobby'].id)
    package['templates'][0]['versions'][0]['snapshot']['compatible_ids']=[1_999_999]
    url=f'/lobbies/{room.id}/templates/transfer'
    assert client.post(url,headers=auth_headers(pair['target_user']),json={'package':package,'preview':False}).status_code==403
    response=client.post(url,headers=auth_headers(pair['actor_user']),json={'package':package,'preview':False})
    assert response.status_code==400,response.json
    assert LobbyItemTemplate.query.filter_by(lobby_id=room.id).count()==0


@pytest.mark.parametrize('basic', [[], 'npc', 7])
def test_sheet_import_rejects_invalid_basic_without_changing_character(client, pair, auth_headers, basic):
    character = pair['actor_character']
    before = deepcopy(character.data)
    response = client.post(f'/lobbies/characters/{character.id}/transfer',
        headers=auth_headers(pair['actor_user']), json={
            'action': 'import', 'package': {'basic': basic}, 'bindings': {},
            'character_revision': character.revision})
    assert response.status_code == 400, response.json
    db.session.refresh(character)
    assert character.data == before


@pytest.mark.parametrize('change', [
    {'name': '   '}, {'weight': -1}, {'volume': -1}, {'price': -1},
    {'attributes': {'protection': {'physical': float('inf')}}},
])
def test_template_rejects_invalid_values_without_creating_version(client, pair, auth_headers, change):
    from app.models.lobby_template_version import LobbyItemTemplateVersion
    original = create_template(client, pair, auth_headers)
    count = LobbyItemTemplateVersion.query.count()
    headers = auth_headers(pair['actor_user'])
    response = client.put(f"/lobbies/{pair['lobby'].id}/templates/{original['id']}", headers=headers, json=change)
    assert response.status_code == 400, response.json
    assert LobbyItemTemplateVersion.query.count() == count
    assert db.session.get(LobbyItemTemplate, original['id']).name == original['name']


def test_equipment_rules_endpoint_returns_issued_rules_after_edit_and_delete(client, pair, auth_headers):
    first = create_template(client, pair, auth_headers, category='weapon')
    endpoint = f"/lobbies/{pair['lobby'].id}/templates/{first['id']}"
    owner = auth_headers(pair['actor_user'])
    other = auth_headers(pair['target_user'])
    assert client.put(endpoint, headers=owner, json={'attributes': {'damage': 500}}).status_code == 200
    assert client.delete(endpoint, headers=owner).status_code == 204
    rules = endpoint + '/rules'
    result = client.get(rules + f"?version={first['templateVersion']}", headers=other)
    assert result.status_code == 200, result.json
    assert result.json['attributes'] == first['attributes']
    assert result.json['id'] == first['id'] + 1_000_000
    assert result.json['templateVersion'] == first['templateVersion']
    assert client.get(rules, headers=other).json['templateVersion'] == first['templateVersion']
    assert client.get(rules + '?version=wrong', headers=owner).status_code == 400
    foreign_room, _ = transfer_room(pair)
    assert client.get(f"/lobbies/{foreign_room.id}/templates/{first['id']}/rules?version={first['templateVersion']}", headers=owner).status_code == 404

@pytest.mark.parametrize('category,catalog_name', [('misc','КПК'),('gas_mask','Противогаз Респиратор'),('grenade','Перцовка')])
def test_renamed_catalog_copy_keeps_runtime_identity(client, pair, auth_headers,category,catalog_name):
    from app.services.combat import CombatService
    from app.services.portable_lights import definition
    from app.services.helmet_compatibility import is_respirator
    payload={'name':'Моя копия','category':category,'attributes':{'catalog_name':catalog_name}}
    response=client.post(f"/lobbies/{pair['lobby'].id}/templates",headers=auth_headers(pair['actor_user']),json=payload)
    assert response.status_code==201
    item=instance(response.json)
    if category=='misc':assert definition(item)=='pda'
    elif category=='gas_mask':assert is_respirator(item,resolve_item_template(item,pair['lobby'].id))
    else:
        profile=CombatService._explosive_profile(item)
        assert profile is not None
        assert profile['effect']=='gas'

def test_retired_visor_modifications_hidden_but_issued_rules_remain(client,pair,auth_headers):
    from app.models.templates import ItemTemplate
    from app.services.lobby_template_versions import save_version
    global_template=ItemTemplate(name='Система креплений',category='modification',attributes={'type':'visor','effect':'allows_nvg_and_flashlight'})
    local=LobbyItemTemplate(lobby_id=pair['lobby'].id,created_by=pair['actor_user']['id'],name='Старая копия',category='modification',attributes={'type':'visor'})
    db.session.add_all([global_template,local]);db.session.flush();save_version(local);db.session.commit()
    headers=auth_headers(pair['actor_user']);lobby_id=pair['lobby'].id
    listing=client.get(f'/lobbies/{lobby_id}/templates?category=modification',headers=headers)
    assert listing.status_code==200 and listing.json=={'global':[],'local':[]}
    result=client.post(f'/lobbies/{lobby_id}/templates',headers=headers,json={'name':'Новая копия','category':'modification'})
    assert result.status_code==400
    rules=client.get(f'/lobbies/{lobby_id}/templates/{local.id}/rules',headers=headers)
    assert rules.status_code==200 and rules.json['attributes']['type']=='visor'

@pytest.mark.parametrize('category,attributes',[
 ('device',{'power':101}),('device',{'power':-1}),('pouch',{'capacity':-1}),
 ('gas_mask_module',{'filter_charges':1.5}),('armor',{'max_durability':0}),
 ('armor',{'protection':{'physical':1.2}}),('armor_plate',{'protection':{'physical':101}}),
 ('ammo',{'penetration':2}),('ammo',{'caliber':''}),('detector',{'avoidance_chance':101}),
 ('tool',{'max_uses':-1}),('grenade',{'explosive_profile':{'radius':-2}}),
 ('grenade',{'explosive_key':'unknown'}),('grenade',{'explosive_profile':{'arbitrary':1}}),
 ('backpack',{'limit':-1}),('headphones',{'awareness_bonus':True}),
])
def test_constructor_rejects_invalid_mechanical_fields(client,pair,auth_headers,category,attributes):
    response=client.post(f"/lobbies/{pair['lobby'].id}/templates",headers=auth_headers(pair['actor_user']),
        json={'name':'Некорректный шаблон','category':category,'attributes':attributes})
    assert response.status_code==400

@pytest.mark.parametrize('extra',[{'name':'а'*101},{'price':1.5},{'price':True},{'price':2**40}])
def test_constructor_rejects_database_overflow_and_fractional_price(client,pair,auth_headers,extra):
    response=client.post(f"/lobbies/{pair['lobby'].id}/templates",headers=auth_headers(pair['actor_user']),
        json={'name':'Проверка','category':'misc',**extra})
    assert response.status_code==400

def test_authored_grenade_parameters_are_used_and_versioned(client,pair,auth_headers):
    from app.services.combat import CombatService
    headers=auth_headers(pair['actor_user']);lobby_id=pair['lobby'].id
    payload={'name':'Моя ручная граната','category':'grenade','attributes':{'explosive_key':'rgd5',
        'explosive_profile':{'radius':2.5,'fragment':25,'penetration':10,'blast_base':100,'blast_falloff':20}}}
    created=client.post(f'/lobbies/{lobby_id}/templates',headers=headers,json=payload)
    assert created.status_code==201
    item=instance(created.json)
    profile=CombatService._explosive_profile(item)
    assert profile['radius']==2.5 and profile['fragment']==25 and profile['blast_base']==100
    payload['attributes']['explosive_profile']['fragment']=250
    assert client.put(f"/lobbies/{lobby_id}/templates/{created.json['id']}",headers=headers,json=payload).status_code==200
    assert CombatService._explosive_profile(item)['fragment']==25

def test_constructor_keeps_fractional_stats_and_repair_profile(client,pair,auth_headers):
    headers=auth_headers(pair['actor_user']);url=f"/lobbies/{pair['lobby'].id}/templates"
    payload={'name':'Дробные свойства','category':'helmet','description':'Моё описание','price':120,
        'attributes':{'charisma_bonus':0.5,'max_durability':5,'protection':{'physical':0.075}}}
    result=client.post(url,headers=headers,json=payload)
    assert result.status_code==201 and result.json['attributes']['charisma_bonus']==0.5
    assert result.json['description']=='Моё описание'
    from app.services.combat import CombatService
    assert CombatService._apply_numeric_modifier(10,'+0.5')==10.5
    assert CombatService._apply_numeric_modifier(10,'=1.5')==1.5
    tool={'name':'Мой набор','category':'tool','attributes':{'uses':3,'max_uses':3,
        'repair_profile':{'kind':'weapon','repair_amount':10,'engineering_min':0,'duration_minutes':0}}}
    result=client.post(url,headers=headers,json=tool)
    assert result.status_code==201 and result.json['attributes']['uses']==3

@pytest.mark.parametrize('attributes',[
 {'modifiers':{'accuracy':'abc'}}, {'modifiers':{'accuracy':True}},
 {'repair_profile':{'kind':'unknown'}}, {'repair_profile':{'kind':'weapon'},'uses':'abc'},
 {'repair_profile':{'kind':'weapon'},'uses':0}, {'explosive_key':{}},
])
def test_constructor_bad_nested_values_do_not_raise_server_error(client,pair,auth_headers,attributes):
    category='weapon_module' if 'modifiers' in attributes else 'grenade' if 'explosive_key' in attributes else 'tool'
    response=client.post(f"/lobbies/{pair['lobby'].id}/templates",headers=auth_headers(pair['actor_user']),
        json={'name':'Проверка','category':category,'attributes':attributes})
    assert response.status_code==400

@pytest.mark.parametrize('slot',['ring','necklace','earrings','bracelet'])
def test_constructor_jewelry_slot_and_subcategory_are_consistent(client,pair,auth_headers,slot):
    response=client.post(f"/lobbies/{pair['lobby'].id}/templates",headers=auth_headers(pair['actor_user']),
        json={'name':'Моя бижутерия','category':'jewelry','subcategory':None,'attributes':{'slot_type':slot,'charisma_bonus':.25}})
    assert response.status_code==201
    assert response.json['subcategory']==slot and response.json['attributes']['charisma_bonus']==.25
