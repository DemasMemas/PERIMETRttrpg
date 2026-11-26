import json
from pathlib import Path

import pytest

from app.extensions import db
from app.models.templates import ItemTemplate
from app.services.combat import CombatService
from app.services.equipment_catalog import load_catalog
from app.services.exceptions import ValidationError
from test_grenade_rules import grenade_game


def test_sheet_equipment_context_identifies_the_characters_actual_combat(client,grenade_game,auth_headers):
    pair = grenade_game
    actor = pair['actor_location']
    endpoint = f'/lobbies/characters/{actor.character_id}/equipment-action'
    headers = auth_headers(pair['actor_user'])
    response = client.get(endpoint, headers=headers)
    assert response.json['combat'] == {
        'lobby_id': pair['lobby'].id, 'location_id': actor.location_id,
        'location_name': actor.location.name, 'round_number': 1,
        'location_character_id': actor.id, 'is_current_turn': True,
    }
    assert client.get(endpoint, headers=auth_headers(pair['target_user'])).status_code == 403
    from app.models import LocationCombatState
    state = LocationCombatState.query.filter_by(location_id=actor.location_id).one()
    state.current_location_character_id = pair['target_location'].id
    db.session.commit()
    assert not client.get(endpoint, headers=headers).json['combat']['is_current_turn']
    assert client.post(endpoint, headers=headers, json={'operation':'unequip','slot':'gasMask'}).status_code == 409
    state.status = 'finished'
    db.session.commit()
    assert client.get(endpoint, headers=headers).json == {'combat': None}


def test_fragment_glasses_are_incompatible_in_both_equipment_orders(app):
    from app.services.equipment_passives import validate_glasses
    data = {'equipment': {'glasses': {'name':'Защитные очки', 'attributes':{
        'incompatible_with_gasmask':True, 'incompatible_with_visor':True}}},
        'inventory': {'pockets': []}}
    validate_glasses(data)
    mask = add_template('Проверочный противогаз', 'gas_mask')
    data['inventory']['pockets'].append(inventory_item(mask))
    with pytest.raises(ValidationError, match='(?i)очки'):
        CombatService.equipment_action_details(data, 'equip', 'gasMask', item_path=['inventory','pockets',0])
    data['equipment']['gasMask'] = inventory_item(mask)
    with pytest.raises(ValidationError, match='(?i)очки'):
        validate_glasses(data)
    data['equipment'].pop('gasMask')
    helmet = add_template('Шлем с забралом', 'helmet', attributes={'slots':[{'type':'visor'}]})
    data['inventory']['pockets'].append(inventory_item(helmet,installedModules=[{'slotType':'visor'}]))
    with pytest.raises(ValidationError, match='очк'):
        CombatService.equipment_action_details(data, 'equip', 'helmet', item_path=['inventory','pockets',1])


@pytest.mark.parametrize('name,slot,attrs,allowed', [
    ('Противогаз Респиратор', 'gasMask', {}, 'all'),
    ('Противогаз ГП-7', 'gasMask', {}, 'none'),
    ('Шлем Воевода', 'helmet', {}, 'none'),
    ('Шлем Гусар', 'helmet', {'integrated_visor': True}, 'civilian'),
])
def test_eyewear_compatibility_uses_the_type_of_face_protection(app, name, slot, attrs, allowed):
    from app.services.equipment_passives import validate_glasses
    helmet = add_template(name, 'gas_mask' if slot == 'gasMask' else slot, attributes=attrs)
    fixed_item = inventory_item(helmet)
    for glasses in ({'name': 'Солнцезащитные очки Пилот'},
                    {'name': 'Противоосколочные очки СтекИКо', 'eyePhysicalProtection': 5}):
        data = {'equipment': {'glasses': glasses}, 'inventory': {'pockets': [fixed_item]}}
        worn = {'equipment': {'glasses': glasses, slot: fixed_item}}
        if allowed == 'all' or allowed == 'civilian' and 'eyePhysicalProtection' not in glasses:
            validate_glasses(worn)
            CombatService.equipment_action_details(data, 'equip', slot, item_path=['inventory','pockets',0])
        else:
            with pytest.raises(ValidationError, match='очки|Очки'):
                validate_glasses(worn)
            with pytest.raises(ValidationError, match='очки|Очки'):
                CombatService.equipment_action_details(data, 'equip', slot, item_path=['inventory','pockets',0])


def test_fragment_glasses_protect_eyes_but_do_not_cover_ears_or_whole_head(app):
    data = {'equipment': {'glasses': {'eyePhysicalProtection':15}}}
    assert CombatService._target_armor(data, 'head', 'eyes')[0] == 15
    assert CombatService._target_armor(data, 'head', 'ears')[0] == 0
    assert CombatService._target_armor(data, 'head')[0] == 0


def test_rigid_helmet_cannot_be_equipped_over_a_strap_headlamp(app):
    helmet = add_template('Шлем Витязь 4В76', 'helmet')
    hat = add_template('Панама', 'helmet')
    lamp = {'id': 'lamp', 'name': 'Налобный фонарик', 'attributes': {'portable_light': 'head'}}
    data = {'inventory': {'pockets': [inventory_item(helmet), inventory_item(hat), lamp]},
            'health': {'combatMeta': {'portableLights': [{'id': 'lamp', 'mount': 'head', 'on': False}]}}}
    with pytest.raises(ValidationError, match='снимите налобный фонарь'):
        CombatService.equipment_action_details(data, 'equip', 'helmet', item_path=['inventory', 'pockets', 0])
    assert CombatService.equipment_action_details(data, 'equip', 'helmet',
                                                 item_path=['inventory', 'pockets', 1])['item']['name'] == 'Панама'


@pytest.mark.parametrize('strength,normal,wrapped', [(8,10,25), (10,10,25), (14,20,30), (20,50,75)])
def test_hand_wraps_change_real_unarmed_attack_profile(app, strength, normal, wrapped):
    from copy import deepcopy
    data = {'skills':{'physical':{'strength':{'base':strength}}}, 'health':{'effects':[]}}
    assert CombatService._virtual_melee_profile('unarmed', character_data=data)['damage'] == normal
    data['equipment'] = {'gloves': {'name':'Обвязки на руки'}}
    assert CombatService._virtual_melee_profile('unarmed', character_data=data)['damage'] == wrapped
    carried = deepcopy(data['equipment']['gloves'])
    data['equipment'] = {}
    data['inventory'] = {'pockets':[carried]}
    assert CombatService._virtual_melee_profile('unarmed', character_data=data)['damage'] == normal


def test_legacy_incompatible_outfit_can_save_health_but_new_incompatibility_is_rejected(app):
    from copy import deepcopy
    from app.services.equipment_passives import validate_glasses
    previous = {'equipment': {'helmet':'Старое имя вместо объекта',
        'glasses': {'name':'Очки', 'attributes':{'incompatible_with_gasmask':True}},
        'gasMask': {'templateId':12, 'name':'Противогаз'}}}
    updated = deepcopy(previous)
    updated['health'] = {'painLevel':2}
    validate_glasses(updated, previous)
    previous['equipment'].pop('glasses')
    with pytest.raises(ValidationError):
        validate_glasses(updated, previous)


def add_template(name, category, *, subcategory=None, weight=0, attributes=None):
    template = ItemTemplate(
        name=name,
        category=category,
        subcategory=subcategory,
        weight=weight,
        volume=1,
        attributes=attributes or {},
        compatible_ids=[],
    )
    db.session.add(template)
    db.session.flush()
    return template


def inventory_item(template, **updates):
    item = {
        "templateId": template.id,
        "name": template.name,
        "category": template.category,
        "subcategory": template.subcategory,
        "weight": template.weight,
        "attributes": dict(template.attributes or {}),
        "quantity": 1,
    }
    item.update(updates)
    return item


@pytest.mark.parametrize('entry', [item for item in load_catalog()
                                   if item['category'] in {'gloves', 'glasses', 'jewelry'}],
                         ids=lambda entry: entry['name'])
def test_catalog_cosmetic_passives_are_used_for_worn_items(app, entry):
    from app.services.equipment_passives import craft_difficulty_modifier

    category, attrs = entry['category'], entry['attributes']
    template = add_template(entry['name'], category, attributes=attrs)
    item = {'name': template.name, 'templateId': template.id}
    slots = [category]
    if category == 'jewelry':
        kind = attrs['jewelry_kind']
        slots = ['bracelet1', 'bracelet2'] if kind == 'bracelet' else [kind]
    for slot in slots:
        data = {'equipment': {slot: item}, 'health': {'effects': []}}
        check = CombatService._narrative_skill_check(data, 'skills.social.charisma')
        assert check['equipment_modifier'] == pytest.approx(attrs.get('charisma_bonus', 0))
    if category == 'glasses':
        assert CombatService._received_flash(data, 100, 0, 1) == round(100 * attrs['flash_protection'])
        assert CombatService._target_armor(data, 'head', 'eyes')[0] == attrs['eye_physical_protection']
        assert CombatService._target_armor(data, 'head', 'ears')[0] == 0
    if 'anomaly_protection_bonus' in attrs:
        armor = attrs['anomaly_protection_bonus']
        for element in ('thermal', 'electric', 'chemical', 'radiation'):
            assert CombatService._target_elemental_protection(data, element) == armor
        assert CombatService._equipped_radiation_protection(data) == armor
    if 'craft_difficulty_modifier' in attrs:
        item['name'] = 'Рабочие'  # Старое имя всё ещё встречается в сохранённых листах.
        assert craft_difficulty_modifier(data) == attrs['craft_difficulty_modifier']
    if 'unarmed_damage_factor' in attrs:
        assert CombatService._virtual_melee_profile('unarmed', character_data=data)['damage'] == attrs['unarmed_damage_minimum']
    data = {'inventory': {'pockets': [item]}, 'health': {'effects': []}}
    assert CombatService._narrative_skill_check(data, 'skills.social.charisma')['equipment_modifier'] == 0


@pytest.mark.parametrize('category,slot', [
    ('armor', 'armor'), ('helmet', 'helmet'), ('gas_mask', 'gasMask'), ('mask', 'mask'),
])
def test_equipping_from_stack_preserves_remaining_items(app, category, slot):
    template = add_template('Stacked equipment', category)
    stack = inventory_item(template, id='stack', quantity=3)
    data = {'inventory': {'pockets': [stack]}}
    plan = CombatService.equipment_action_details(
        data, 'equip', slot, item_path=['inventory', 'pockets', 0],
    )

    CombatService.apply_equipment_action(data, plan)

    equipped = data['equipment'][slot]
    assert equipped['quantity'] == 1
    assert equipped['id'] != stack['id']
    assert data['inventory']['pockets'] == [stack]
    assert stack['id'] == 'stack'
    assert stack['quantity'] == 2


CATALOG_ARMOR = [
    item for item in json.loads((Path(__file__).resolve().parents[1] / 'app/data/equipment_catalog.json')
                               .read_text(encoding='utf-8'))['templates']
    if item['category'] in {'armor', 'helmet'} and item['attributes'].get('max_durability', 0) > 0
]

CATALOG_GAS_MASKS = [
    item for item in json.loads((Path(__file__).resolve().parents[1] / 'app/data/equipment_catalog.json')
                               .read_text(encoding='utf-8'))['templates']
    if item['category'] == 'gas_mask'
]


@pytest.mark.parametrize('entry', CATALOG_GAS_MASKS, ids=[item['name'] for item in CATALOG_GAS_MASKS])
@pytest.mark.parametrize('current', [None, 0, 2])
def test_catalog_gas_masks_start_full_but_keep_existing_damage(app, entry, current):
    maximum = {'Противогаз Респиратор': 5, 'Противогаз ГП-5': 8, 'Противогаз ГП-9В': 10,
               'Противогаз ГП-7': 12, 'Противогаз СП-10': 16, 'Противогаз МП-50': 20}[entry['name']]
    assert entry['attributes']['max_durability'] == maximum
    template = add_template(entry['name'], 'gas_mask', attributes=entry['attributes'])
    data = {'inventory': {'pockets': [inventory_item(template, durability=current, maxDurability=None)]}}
    details = CombatService.equipment_action_details(data, 'equip', 'gasMask', item_path=['inventory', 'pockets', 0])
    CombatService.apply_equipment_action(data, details)
    worn = data['equipment']['gasMask']
    assert worn['durability'] == (maximum if current is None else current)
    assert worn['maxDurability'] == maximum


@pytest.mark.parametrize('entry', [item for item in CATALOG_ARMOR
                                if item['attributes'].get('modification_category') == 'Шлема-противогазы'])
def test_catalog_filter_helmets_take_stage_damage_and_can_be_repaired(app, entry):
    from app.services.equipment_repair import _repair_armor, gas_mask_repair_state
    template = add_template(entry['name'], 'helmet', attributes=entry['attributes'])
    helmet = CombatService._prepare_equipped_item(inventory_item(template), 'helmet', template)
    assert not CombatService._uses_gas_mask_durability('helmet', helmet, entry['attributes'])
    assert gas_mask_repair_state(helmet, template) is None
    maximum = helmet['durability']
    capacity = helmet['stageDurability']
    _, layers = CombatService._target_armor({'equipment': {'helmet': helmet}}, 'head', 'face')
    assert any(layer['item'] is helmet and not layer['is_gas_mask'] for layer in layers)
    result = CombatService._apply_anomaly_equipment_damage(
        {'equipment': {'helmet': helmet}}, capacity + 0.5,
        {'category': 'thermal', 'armor_damage_multiplier': 2})
    assert result[0]['stage_before'] == 1 and result[0]['stage_after'] == 3
    assert helmet['durability'] == maximum
    assert helmet['currentStageDurability'] == capacity - 1
    repaired = _repair_armor(helmet, {'kind': 'armor'}, template)
    assert repaired['stage_after'] == 2
    assert helmet['currentStageDurability'] == helmet['stageDurability']
    CombatService._damage_armor_item(helmet, entry['attributes'], helmet['stageDurability'] * 3)
    assert helmet['stage'] == 5 and helmet['currentStageDurability'] == 0
    repaired = _repair_armor(helmet, {'kind': 'armor'}, template)
    assert repaired['stage_after'] == 4
    assert helmet['currentStageDurability'] == helmet['stageDurability'] > 0


@pytest.mark.parametrize('entry', CATALOG_ARMOR, ids=[item['name'] for item in CATALOG_ARMOR])
def test_catalog_armor_and_helmets_initialize_condition_and_slots(app, entry):
    from app.services.combat import ARMOR_MATERIAL_COEFFICIENTS

    attributes = entry['attributes']
    slot = entry['category']
    template = add_template(entry['name'], slot, subcategory=entry.get('subcategory'), attributes=attributes)
    source = inventory_item(template, durability=None, maxDurability=None)
    data = {'inventory': {'backpack': [source]}}
    if attributes.get('is_exoskeleton'):
        tools = add_template('Инструменты бронника', 'tool', attributes={'repair_profile': {'kind': 'armor'}})
        data['inventory']['backpack'].append(inventory_item(tools))
    details = CombatService.equipment_action_details(data, 'equip', slot, item_path=['inventory', 'backpack', 0])
    CombatService.apply_equipment_action(data, details)
    worn = data['equipment'][slot]
    material = attributes.get('material', 'Текстиль')
    capacity = int(10 * attributes['max_durability'] * ARMOR_MATERIAL_COEFFICIENTS.get(material.lower(), 1))
    assert worn['durability'] == worn['maxDurability'] == attributes['max_durability']
    assert worn['stageDurability'] == worn['currentStageDurability'] == capacity
    assert worn['stage'] == 1 and worn['material'] == material
    if slot == 'armor':
        assert worn.get('containers', []) == [{'item': None}] * attributes.get('container_slots', 0)
    profile = attributes.get('integrated_helmet_profile')
    if profile:
        helmet = data['equipment']['helmet']
        assert helmet['accuracyPenalty'] == profile['accuracy_penalty']
        assert helmet['charismaBonus'] == -profile['charisma_penalty']


def test_worn_armor_recovers_catalog_defaults_and_preserves_broken_helmet_and_loaded_slots(app):
    entry = next(item for item in CATALOG_ARMOR if item['name'] == 'Комбинезон Купол-М')
    template = add_template(entry['name'], 'armor', attributes=entry['attributes'])
    loaded = {'item': {'id': 'saved-container'}}
    armor = inventory_item(template, durability=0, maxDurability=0, stage=1, stageDurability=0,
                           currentStageDurability=0, containers=[loaded])
    data = {'equipment': {'armor': armor, 'helmet': {'integratedWithArmor': True}}}
    CombatService.normalize_worn_armor(data)
    CombatService.normalize_worn_armor(data)
    helmet = data['equipment']['helmet']
    assert (armor['durability'], armor['currentStageDurability']) == (75, 375)
    assert armor['containers'] == [loaded, {'item': None}, {'item': None}]
    assert (helmet['accuracyPenalty'], helmet['charismaBonus']) == (3, -2)
    assert CombatService._equipment_accuracy_penalty(data) == 3
    roll = CombatService._narrative_skill_check(data, 'skills.social.charisma')
    assert roll['equipment_modifier'] == -2
    helmet_template = add_template('Проверочный шлем', 'helmet', attributes={'max_durability': 50})
    broken = inventory_item(helmet_template, stage=5, durability=0, currentStageDurability=0, brokenDamage=100)
    data['equipment'] = {'helmet': broken}
    CombatService.normalize_worn_armor(data)
    assert (broken['durability'], broken['stage'], broken['currentStageDurability']) == (0, 5, 0)


def test_armor_equipment_cost_includes_inventory_retrieval_and_preserves_item(app):
    armor = add_template(
        "Medium armor",
        "armor",
        subcategory="Средняя",
        weight=8,
        attributes={
            "max_durability": 40,
            "movement_penalty": 3,
            "protection": {"physical": 0.4},
            "protection_zones": ["chest", "abdomen"],
        },
    )
    data = {
        "inventory": {"backpack": [inventory_item(armor, durability=27)], "pockets": []},
        "equipment": {},
    }

    details = CombatService.equipment_action_details(
        data,
        "equip",
        "armor",
        item_path=["inventory", "backpack", 0],
        retrieval_action_points=0,
        in_combat=True,
    )
    result = CombatService.apply_equipment_action(data, details)

    assert details["action_points"] == 22
    assert result["action_points"] == 22
    assert data["inventory"]["backpack"] == []
    assert data["equipment"]["armor"]["durability"] == 27
    assert data["equipment"]["armor"]["movementPenalty"] == 3

    remove = CombatService.equipment_action_details(
        data,
        "unequip",
        "armor",
        in_combat=True,
    )
    CombatService.apply_equipment_action(data, remove)
    assert remove["action_points"] == 10
    assert "armor" not in data["equipment"]
    assert data["inventory"]["pockets"][0]["durability"] == 27


@pytest.mark.parametrize('trait,has_backpack,used,destination', [
    (None, False, 8, 'pockets'),
    (None, False, 9, 'backpack'),
    ('Узкие карманы', False, 4, 'backpack'),
    ('Глубокие карманы', False, 38, 'pockets'),
    (None, True, 0, 'backpack'),
])
def test_removing_equipment_uses_pockets_only_if_it_fits_without_a_backpack(app, trait, has_backpack, used, destination):
    helmet = add_template('Проверочный шлем', 'helmet', weight=1)
    equipped = inventory_item(helmet, id='helmet-to-remove', volume=2, durability=27)
    contents = {'volume': 1, 'quantity': used} if used else None
    pockets = [{'id': 'pocket-container', 'volume': 0, 'contents': [contents]}] if contents else []
    data = {'equipment': {'helmet': equipped}, 'inventory': {'pockets': pockets, 'backpack': []}}
    if has_backpack:
        data['equipment']['backpack'] = {'id': 'equipped-backpack'}
    if trait:
        data['features'] = {'specialTraits': [{'name': trait}]}
    details = CombatService.equipment_action_details(data, 'unequip', 'helmet')
    CombatService.apply_equipment_action(data, details)
    assert 'helmet' not in data['equipment']
    assert data['inventory'][destination][-1] == equipped
    assert sum(item.get('id') == equipped['id'] for items in data['inventory'].values() for item in items) == 1


@pytest.mark.parametrize(
    ("weight", "equip_cost", "remove_cost"),
    [(2, 2, 1), (2.1, 4, 3)],
)
@pytest.mark.parametrize(('slot', 'category'), [('helmet', 'helmet'), ('gasMask', 'gas_mask')])
@pytest.mark.parametrize(('source', 'retrieval_cost'), [('held', 0), ('backpack', 2)])
def test_head_equipment_cost_uses_two_kilogram_boundary(app, weight, equip_cost, remove_cost, slot, category,
                                                     source, retrieval_cost):
    template = add_template('Проверочная экипировка', category, weight=weight)
    data = {
        "inventory": {source: [inventory_item(template)], "pockets": []},
        "equipment": {},
    }
    equip = CombatService.equipment_action_details(
        data,
        "equip",
        slot,
        item_path=["inventory", source, 0],
        in_combat=True,
    )
    assert equip["action_points"] == equip_cost + retrieval_cost
    assert equip["inventory_access"]["source"] == source
    CombatService.apply_equipment_action(data, equip)
    remove = CombatService.equipment_action_details(
        data,
        "unequip",
        slot,
        in_combat=True,
    )
    assert remove["action_points"] == remove_cost


def test_legacy_heavy_gas_mask_can_be_removed_and_worn_again_with_its_filter(app):
    template = add_template('Тяжёлый противогаз', 'gas_mask', weight=2.5)
    installed_filter = {'slotType': 'filter', 'durability': 6}
    data = {'equipment': {'gasMask': {'templateId': template.id, 'name': template.name,
                                     'installedModules': [installed_filter]}}}

    remove = CombatService.equipment_action_details(data, 'unequip', 'gasMask', in_combat=True)
    assert remove['action_points'] == 3
    CombatService.apply_equipment_action(data, remove)
    stored = data['inventory']['pockets'][0]
    assert stored['category'] == 'gas_mask'
    assert stored['weight'] == 2.5

    equip = CombatService.equipment_action_details(
        data, 'equip', 'gasMask', item_path=['inventory', 'pockets', 0], in_combat=True,
    )
    assert equip['action_points'] == 4 + equip['inventory_access']['retrieval_action_points']
    CombatService.apply_equipment_action(data, equip)
    assert data['equipment']['gasMask']['installedModules'] == [installed_filter]


def test_integrated_helmet_follows_armor(app):
    armor = add_template(
        "Sealed suit",
        "armor",
        subcategory="Научная",
        attributes={
            "integrated_helmet": True,
            "integrated_helmet_name": "Suit helmet",
            "integrated_helmet_profile": {
                "physical": 0.35,
                "accuracyPenalty": 3,
                "charismaPenalty": 2,
            },
        },
    )
    data = {
        "inventory": {"backpack": [inventory_item(armor)], "pockets": []},
        "equipment": {},
    }
    equip = CombatService.equipment_action_details(
        data,
        "equip",
        "armor",
        item_path=["inventory", "backpack", 0],
        in_combat=True,
    )
    CombatService.apply_equipment_action(data, equip)
    assert data["equipment"]["helmet"]["integratedWithArmor"] is True
    assert data["equipment"]["helmet"]["name"] == "Suit helmet"
    assert data["equipment"]["helmet"]["protection"]["physical"] == 0.35
    from app.services.crafting import modification_target, modification_targets
    from app.services.equipment_modifications import make_record

    visor_entry = next(entry for entry in modification_targets(data) if entry.get('uninitialized_visor'))
    assert visor_entry['parent_path'] == ['equipment', 'helmet']
    assert visor_entry['slots']['family'] == 'Забрала'
    visor = modification_target(data, visor_entry['path'], materialize_visor=True)
    visor['modifications'] = [make_record('armor-g18')]

    remove = CombatService.equipment_action_details(data, "unequip", "armor", in_combat=True)
    CombatService.apply_equipment_action(data, remove)
    assert "helmet" not in data["equipment"]
    equip = CombatService.equipment_action_details(
        data, "equip", "armor", item_path=["inventory", "pockets", 0], in_combat=True,
    )
    CombatService.apply_equipment_action(data, equip)
    assert data['equipment']['helmet']['installedModules'] == [visor]


@pytest.mark.parametrize(
    "occupied_slot",
    [
        {"helmet": {"templateId": 999, "name": "Helmet"}},
        {"gasMask": {"templateId": 998, "name": "Gas mask"}},
    ],
)
def test_integrated_helmet_armor_does_not_overwrite_head_equipment(app, occupied_slot):
    armor = add_template(
        "Sealed armor",
        "armor",
        attributes={"integrated_helmet": True},
    )
    data = {
        "inventory": {"backpack": [inventory_item(armor)]},
        "equipment": occupied_slot,
    }

    with pytest.raises(ValidationError, match="Сначала снимите.*встроенный шлем"):
        CombatService.equipment_action_details(
            data,
            "equip",
            "armor",
            item_path=["inventory", "backpack", 0],
        )


@pytest.mark.parametrize(('kind','family_name','blocks_mask'), [
    ('headwear', None, False), ('open', 'Шлема без забрала', False),
    ('visor', 'Шлема с забралом', True), ('gas_mask', 'Шлема-противогазы', True),
])
def test_custom_helmet_kind_selects_modifications_and_overrides_the_catalog_name(app, kind, family_name, blocks_mask):
    from app.services.equipment_modifications import family
    from app.services.helmet_compatibility import is_gas_mask_helmet
    from app.services.combat import CombatService

    helmet = {
        'category': 'helmet',
        'name': 'Шлем Блокпост',
        'attributes': {
            'helmet_kind': kind,
            'integrated_visor': kind in ('visor', 'gas_mask'),
            'requires_filter': kind == 'gas_mask',
        },
    }
    assert family(helmet) == family_name
    assert is_gas_mask_helmet(helmet) == (kind == 'gas_mask')
    assert CombatService._helmet_blocks_gas_mask(helmet) == blocks_mask


def test_visor_helmet_and_gas_mask_are_mutually_exclusive(app):
    helmet = add_template(
        "Visor helmet",
        "helmet",
        attributes={"integrated_visor": True},
    )
    gas_mask = add_template("Gas mask", "gas_mask")
    data = {
        "inventory": {
            "backpack": [inventory_item(helmet), inventory_item(gas_mask)],
        },
        "equipment": {"gasMask": {"templateId": gas_mask.id, "name": gas_mask.name}},
    }

    with pytest.raises(ValidationError, match="cannot be worn"):
        CombatService.equipment_action_details(
            data,
            "equip",
            "helmet",
            item_path=["inventory", "backpack", 0],
        )


@pytest.mark.parametrize('first', ['helmet', 'gasMask'])
def test_helmet_with_empty_visor_mount_can_be_worn_with_gas_mask_in_either_order(app,first):
    helmet=add_template('Шлем без забрала','helmet',attributes={
        'slots':[{'type':'visor'}], 'protection_zones':['crown','back','face']})
    mask=add_template('Противогаз','gas_mask')
    data={'inventory':{'backpack':[inventory_item(helmet),inventory_item(mask)],'pockets':[]},'equipment':{}}
    for slot in (first,'gasMask' if first=='helmet' else 'helmet'):
        category='helmet' if slot=='helmet' else 'gas_mask'
        index=next(index for index,item in enumerate(data['inventory']['backpack']) if item['category']==category)
        details=CombatService.equipment_action_details(data,'equip',slot,item_path=['inventory','backpack',index])
        CombatService.apply_equipment_action(data,details)
    assert data['equipment']['helmet']['templateId']==helmet.id
    assert data['equipment']['gasMask']['templateId']==mask.id
    for slot in (first,'gasMask' if first=='helmet' else 'helmet'):
        details=CombatService.equipment_action_details(data,'unequip',slot)
        CombatService.apply_equipment_action(data,details)
    assert not data['equipment']
    assert {item['templateId'] for item in data['inventory']['pockets']}=={helmet.id,mask.id}


@pytest.mark.parametrize('first', ['helmet', 'gasMask'])
@pytest.mark.parametrize('installed_visor', [False, True])
def test_open_helmet_ignores_stale_integrated_visor_flag(app, first, installed_visor):
    template = add_template('Шлем Ударник-М', 'helmet', attributes={'integrated_visor': True})
    helmet = inventory_item(template, name='Полевой шлем', installedModules=[
        {'slotType': 'visor', 'name': 'Забрало'},
    ] if installed_visor else [])
    mask = inventory_item(add_template('Противогаз МП-50', 'gas_mask'))
    gear = {'helmet': helmet, 'gasMask': mask}
    second = 'gasMask' if first == 'helmet' else 'helmet'
    data = {'inventory': {'pockets': [gear[second]]}, 'equipment': {first: gear[first]}}
    path = ['inventory', 'pockets', 0]
    if installed_visor:
        with pytest.raises(ValidationError, match='cannot be worn'):
            CombatService.equipment_action_details(data, 'equip', second, item_path=path)
        return
    details = CombatService.equipment_action_details(data, 'equip', second, item_path=path)
    CombatService.apply_equipment_action(data, details)
    assert set(data['equipment']) == {'helmet', 'gasMask'}


@pytest.mark.parametrize('helmet_attrs,installed_modules',[
    ({'integrated_visor':True},[]),
    ({'slots':[{'type':'visor'}]},[{'slotType':'visor','name':'Забрало'}]),
    ({'requires_filter':True},[]),
])
@pytest.mark.parametrize('first',['helmet','gasMask'])
def test_real_visor_or_gas_mask_helmet_blocks_both_equipment_orders(app,helmet_attrs,installed_modules,first):
    helmet=add_template('Проверочный шлем','helmet',attributes=helmet_attrs)
    mask=add_template('Противогаз','gas_mask')
    helmet_item=inventory_item(helmet,installedModules=installed_modules)
    mask_item=inventory_item(mask)
    data={'inventory':{'backpack':[helmet_item,mask_item],'pockets':[]},
        'equipment':{first:helmet_item if first=='helmet' else mask_item}}
    other='gasMask' if first=='helmet' else 'helmet'
    index=1 if first=='helmet' else 0
    with pytest.raises(ValidationError,match='cannot be worn'):
        CombatService.equipment_action_details(data,'equip',other,item_path=['inventory','backpack',index])


def test_integrated_armor_helmet_blocks_gas_mask_even_without_generated_helmet(app):
    armor=add_template('Броня со встроенным шлемом','armor',attributes={'integrated_helmet':True})
    mask=add_template('Противогаз','gas_mask')
    data={'inventory':{'backpack':[inventory_item(mask)],'pockets':[]},
        'equipment':{'armor':inventory_item(armor)}}
    with pytest.raises(ValidationError,match='integrated armor helmet'):
        CombatService.equipment_action_details(data,'equip','gasMask',item_path=['inventory','backpack',0])


def test_exoskeleton_requires_tools_and_engineering_and_is_blocked_in_combat(app):
    exoskeleton = add_template(
        "Экзоскелет",
        "armor",
        subcategory="Экзоскелет",
        attributes={"is_exoskeleton": True, "requires_exoskeleton_battery": True},
    )
    simple_tool = {
        "name": "Упрощенные инструменты бронника",
        "category": "tool",
        "quantity": 1,
        "attributes": {"repair_profile": {"kind": "armor", "max_item_class": 2}},
    }
    advanced_tool = {
        "name": "Расширенные инструменты бронника",
        "category": "tool",
        "quantity": 1,
        "attributes": {
            "repair_profile": {"kind": "armor", "engineering_min": 17},
        },
    }
    data = {
        "skills": {"other": {"engineering": {"base": 18, "bonus": 0}}},
        "inventory": {
            "backpack": [inventory_item(exoskeleton), simple_tool, advanced_tool],
            "pockets": [],
        },
        "equipment": {},
    }
    with pytest.raises(ValidationError, match="during combat"):
        CombatService.equipment_action_details(
            data,
            "equip",
            "armor",
            item_path=["inventory", "backpack", 0],
            in_combat=True,
        )

    equip = CombatService.equipment_action_details(
        data,
        "equip",
        "armor",
        item_path=["inventory", "backpack", 0],
        in_combat=False,
    )
    assert equip["duration_minutes"] == 10
    CombatService.apply_equipment_action(data, equip)
    remove = CombatService.equipment_action_details(
        data,
        "unequip",
        "armor",
        in_combat=False,
    )
    assert remove["duration_minutes"] == 60
