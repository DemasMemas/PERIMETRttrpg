from types import SimpleNamespace

import pytest
from test_consumable_use import pair

from app.services.equipment_repair import (
    armor_repair_durability_loss,
    repair_equipment,
    weapon_maximum_penalty,
)


def character_data(engineering=10, *, tool=None, target=None):
    return {
        "skills": {"other": {"engineering": {"base": engineering, "bonus": 0}}},
        "inventory": {"pockets": [tool]},
        "weapons": [target],
    }


def weapon_tool(**overrides):
    profile = {
        "kind": "weapon", "repair_amount": 5, "duration_minutes": 30,
        "minimum_durability": 75, "engineering_min": 10, "max_item_class": 2,
    }
    profile.update(overrides)
    return {
        "name": "Набор оружейника", "category": "tool", "uses": 15, "maxUses": 15,
        "attributes": {"uses": 15, "repair_profile": profile},
    }


def test_weapon_maximum_repair_penalties_follow_workbook_thresholds():
    assert [weapon_maximum_penalty(value) for value in (90, 75, 60, 45, 30, 10, 0)] == [
        0, 2, 5, 8, 15, 25, 40,
    ]


@pytest.mark.parametrize('stage', [1, 3, 5])
def test_gas_masks_cannot_be_repaired_or_spend_tools(stage):
    from copy import deepcopy
    from app.services.equipment_repair import preview_equipment_repair, _repair_armor
    tool = weapon_tool(kind='armor', engineering_min=0)
    mask = {'name': 'Противогаз', 'category': 'gas_mask', 'durability': 29, 'maxDurability': 50,
            'stage': stage, 'currentStageDurability': 500, 'stageDurability': 500}
    data = character_data(engineering=20, tool=tool, target=mask)
    saved = deepcopy(data)
    preview = preview_equipment_repair(data, tool, mask)
    assert preview['before'] == {'kind': 'gas_mask', 'durability': 29, 'maximum': 50}
    assert 'Противогазы нельзя чинить' in preview['error']
    assert 'result' not in preview and 'requirements' not in preview
    with pytest.raises(ValueError, match='Противогазы нельзя чинить'):
        repair_equipment(data, ['inventory', 'pockets', 0], ['weapons', 0])
    with pytest.raises(ValueError, match='Противогазы нельзя чинить'):
        _repair_armor(mask, {'kind': 'armor'}, None)
    assert data == saved


def test_filter_helmet_keeps_armor_repair_rules():
    from app.services.equipment_repair import gas_mask_repair_state, preview_equipment_repair
    helmet = {'category': 'helmet', 'durability': 20, 'stage': 3, 'attributes': {'requires_filter': True}}
    assert gas_mask_repair_state(helmet) is None
    tool = weapon_tool(kind='armor', engineering_min=0)
    result = preview_equipment_repair(character_data(engineering=20), tool, helmet)
    assert result['result']['stage_after'] == 2


def test_gas_mask_empty_durability_does_not_turn_into_a_full_item():
    from app.services.equipment_repair import gas_mask_repair_state
    mask={'category':'gas_mask','durability':None,'maxDurability':10}
    assert gas_mask_repair_state(mask)['durability']==0


def test_weapon_tool_repairs_weapon_and_spends_one_charge():
    tool = weapon_tool()
    weapon = {
        "name": "Пистолет", "category": "weapon", "itemClass": "Оружие 2",
        "durability": 80, "maxDurability": 100,
    }
    data = character_data(tool=tool, target=weapon)

    result = repair_equipment(data, ["inventory", "pockets", 0], ["weapons", 0])

    assert result["after"] == 85
    assert result["maximum_after"] == 100
    assert tool["uses"] == 14


def test_repair_preview_reports_shortage_and_does_not_change_items():
    from copy import deepcopy
    from app.services.equipment_repair import preview_equipment_repair
    tool = weapon_tool()
    weapon = {'name': 'Пистолет', 'category': 'weapon', 'durability': 80, 'maxDurability': 100}
    data = character_data(engineering=5, tool=tool, target=weapon)
    saved = deepcopy(data)
    preview = preview_equipment_repair(data, tool, weapon)
    assert preview['before'] == {'durability': 80, 'maximum': 100}
    assert preview['requirements']['engineering'] == 5
    assert preview['requirements']['engineering_required'] == 10
    assert 'Инженерия 10' in preview['error']
    assert preview['result']['after'] == 85
    assert data == saved
    data['skills']['other']['engineering']['base'] = 10
    saved = deepcopy(data)
    preview = preview_equipment_repair(data, tool, weapon)
    assert preview['result']['after'] == 85
    assert data == saved


def test_weapon_tool_checks_engineering_and_minimum_durability():
    data = character_data(engineering=9, tool=weapon_tool(), target={
        "category": "weapon", "durability": 80, "maxDurability": 100,
    })
    with pytest.raises(ValueError, match="Инженерия 10"):
        repair_equipment(data, ["inventory", "pockets", 0], ["weapons", 0])

    data = character_data(tool=weapon_tool(), target={
        "category": "weapon", "durability": 75, "maxDurability": 100,
    })
    with pytest.raises(ValueError, match="выше 75"):
        repair_equipment(data, ["inventory", "pockets", 0], ["weapons", 0])


def test_full_weapon_repairs_can_reach_reduced_maximum_and_clear_jam_12():
    tools = [weapon_tool(
        repair_amount=10, duration_minutes=5, minimum_durability=0,
        engineering_min=0, max_item_class=None, consumed_on_use=True,
    ) for _ in range(3)]
    weapon = {
        "category": "weapon", "durability": 0, "maxDurability": 100,
        "jam": {"result": 12, "repair_required": "full"},
    }
    data = character_data(engineering=0, tool=tools[0], target=weapon)
    data["inventory"]["pockets"] = tools

    for _ in range(3):
        repair_equipment(data, ["inventory", "pockets", 0], ["weapons", 0])

    assert weapon["durability"] == weapon["maxDurability"] == 20
    assert "jam" not in weapon


def test_single_use_field_repair_kit_is_removed_after_repair():
    tool = weapon_tool(
        repair_amount=10, duration_minutes=5, minimum_durability=75,
        engineering_min=0, max_item_class=None, consumed_on_use=True,
    )
    weapon = {"category": "weapon", "durability": 80, "maxDurability": 100}
    data = character_data(engineering=0, tool=tool, target=weapon)

    repair_equipment(data, ["inventory", "pockets", 0], ["weapons", 0])

    assert data["inventory"]["pockets"] == []


def test_legacy_lubrication_kit_only_repairs_weapons_above_75():
    legacy_tool = {
        "name": "Набор смазочных приспособлений",
        "category": "tool",
        "attributes": {"repair_profile": {
            "kind": "weapon", "repair_amount": 10, "duration_minutes": 5,
            "minimum_durability": 0, "engineering_min": 0, "consumed_on_use": True,
        }},
    }
    weapon = {"category": "weapon", "durability": 75, "maxDurability": 100}
    data = character_data(engineering=0, tool=legacy_tool, target=weapon)

    with pytest.raises(ValueError, match="выше 75"):
        repair_equipment(data, ["inventory", "pockets", 0], ["weapons", 0])

    weapon["durability"] = 76
    result = repair_equipment(data, ["inventory", "pockets", 0], ["weapons", 0])

    assert result["after"] == 86
    assert data["inventory"]["pockets"] == []


def test_armor_tool_repairs_stage_and_reduces_base_durability():
    tool = {
        "name": "Набор бронника", "category": "tool", "uses": 20, "maxUses": 20,
        "attributes": {"uses": 20, "repair_profile": {
            "kind": "armor", "repair_stages": 1, "duration_minutes": 30,
            "maximum_damage_stage": 4, "engineering_min": 14, "max_item_class": 3,
        }},
    }
    armor = {
        "name": "Броня", "category": "armor", "itemClass": "Броня 3",
        "stage": 4, "durability": 20, "maxDurability": 20,
        "attributes": {"material": "Композит", "max_durability": 20},
        "currentStageDurability": 1,
    }
    data = character_data(engineering=14, tool=tool, target=armor)

    result = repair_equipment(data, ["inventory", "pockets", 0], ["weapons", 0])

    assert result["stage_after"] == 3
    assert armor["durability"] == 15
    assert armor["currentStageDurability"] == armor["stageDurability"]
    assert tool["uses"] == 19
    assert armor_repair_durability_loss(4) == 5


def test_tool_restoration_recovers_half_charges_and_consumes_restore_kit():
    restore_kit = {
        "name": "Набор восстановления инструментов", "category": "tool", "quantity": 1,
        "attributes": {"repair_profile": {
            "kind": "restore_tool", "restore_fraction": 0.5, "duration_minutes": 0,
        }},
    }
    damaged_tool = {
        "name": "Набор оружейника", "category": "tool", "uses": 2, "maxUses": 15,
        "attributes": {"uses": 15},
    }
    data = {
        "skills": {"other": {"engineering": {"base": 5, "bonus": 0}}},
        "inventory": {"pockets": [restore_kit, damaged_tool]},
    }

    result = repair_equipment(
        data,
        ["inventory", "pockets", 0],
        ["inventory", "pockets", 1],
    )

    assert result["after"] == 9
    assert data["inventory"]["pockets"] == [damaged_tool]


def test_tool_restoration_does_not_consume_kit_for_zero_rounded_recovery():
    kit={"name":"Набор восстановления инструментов","category":"tool","quantity":1,
        "attributes":{"repair_profile":{"kind":"restore_tool","restore_fraction":0.5}}}
    target={"name":"Мини-инструмент","category":"tool","uses":0,"maxUses":1}
    data={"inventory":{"pockets":[kit,target]}}
    with pytest.raises(ValueError,match="ни одного заряда"):
        repair_equipment(data,["inventory","pockets",0],["inventory","pockets",1])
    assert data["inventory"]["pockets"]==[kit,target]


def test_preview_does_not_spend_and_stale_confirmation_is_rejected(client, pair, auth_headers):
    from copy import deepcopy
    from app.extensions import db
    from app.models import LocationCombatState
    character = pair['actor_character']
    LocationCombatState.query.one().status = 'idle'
    data = deepcopy(character.data)
    data.setdefault('skills', {}).setdefault('other', {})['engineering'] = {'base': 15, 'bonus': 2}
    data['inventory']['pockets'] = [{'id': 'preview-tool', 'name': 'Набор', 'uses': 3, 'maxUses': 3,
        'attributes': {'repair_profile': {'kind': 'weapon', 'repair_amount': 10, 'engineering_min': 10}}}]
    data['weapons'] = [{'id': 'preview-weapon', 'name': 'Пистолет', 'category': 'weapon',
                        'durability': 80, 'maxDurability': 100}]
    character.data = data
    db.session.commit()
    before = deepcopy(character.data)
    revision = character.revision
    url = f'/lobbies/characters/{character.id}/repair-equipment'
    payload = {'tool_path': ['inventory', 'pockets', 0], 'target_path': ['weapons', 0], 'preview': True}
    response = client.post(url, headers=auth_headers(pair['actor_user']), json=payload)
    assert response.status_code == 200, response.json
    assert response.json['result']['after'] == 90
    assert response.json['requirements']['engineering'] == 17
    assert response.json['character_revision'] == revision
    db.session.refresh(character)
    assert character.data == before and character.revision == revision
    payload.update(preview=False, character_revision=revision - 1)
    response = client.post(url, headers=auth_headers(pair['actor_user']), json=payload)
    assert response.status_code == 409
    assert character.data == before
    payload['character_revision'] = revision
    response = client.post(url, headers=auth_headers(pair['actor_user']), json=payload)
    assert response.status_code == 200, response.json
    assert response.json['character_data']['weapons'][0]['durability'] == 90
    assert response.json['character_data']['inventory']['pockets'][0]['uses'] == 2
