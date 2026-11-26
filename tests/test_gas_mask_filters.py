from app.services.gas_mask_filters import consume_equipped_filter_charges


def make_filter(name, charges, *, quantity=1):
    return {
        "name": name,
        "category": "gas_mask_module",
        "subcategory": "filter",
        "quantity": quantity,
        "durability": charges,
        "maxDurability": charges,
        "attributes": {
            "slot_type": "filter",
            "durability": charges,
            "max_durability": charges,
            "filter_charges": charges,
        },
    }


def test_filter_charge_is_spent_without_replacement_before_empty():
    installed = make_filter("Installed", 3)
    installed["slotType"] = "filter"
    data = {
        "equipment": {"gasMask": {
            "autoReplaceFilters": True,
            "installedModules": [installed],
        }},
        "inventory": {"backpack": [make_filter("Spare", 10)]},
    }

    result = consume_equipped_filter_charges(data)

    assert result == {
        "changed": True, "consumed": 1, "removed": 0,
        "replaced": 0, "empty": 0,
    }
    assert installed["durability"] == 2
    assert data["inventory"]["backpack"][0]["name"] == "Spare"


def test_auto_replacement_keeps_empty_filter_and_takes_one_from_stack():
    installed = make_filter("Empty next", 1)
    installed["slotType"] = "filter"
    data = {
        "equipment": {"helmet": {
            "autoReplaceFilters": True,
            "installedModules": [installed],
        }},
        "inventory": {"pockets": [make_filter("Spare", 10, quantity=2)]},
    }

    result = consume_equipped_filter_charges(data)

    replacement = data["equipment"]["helmet"]["installedModules"][0]
    assert result["removed"] == 1
    assert result["replaced"] == 1
    assert replacement["name"] == "Spare"
    assert replacement["durability"] == 10
    assert replacement["quantity"] == 1
    assert data["inventory"]["pockets"][0]["quantity"] == 1
    assert data["inventory"]["backpack"] == [installed]
    assert installed["durability"] == 0
    assert installed["maxDurability"] == 1


def test_empty_filter_goes_to_inventory_when_auto_replacement_is_disabled():
    installed = make_filter("Installed", 1)
    installed["slotType"] = "filter"
    spare = make_filter("Spare", 10)
    data = {
        "equipment": {"gasMask": {
            "autoReplaceFilters": False,
            "installedModules": [installed],
        }},
        "inventory": {"backpack": [spare]},
    }

    result = consume_equipped_filter_charges(data)

    assert result["empty"] == 1
    assert result["removed"] == 1
    assert result["replaced"] == 0
    assert installed["durability"] == 0
    assert data["equipment"]["gasMask"]["installedModules"] == []
    assert data["inventory"]["backpack"] == [spare, installed]


def test_sheet_radiation_protection_uses_worn_gear_and_working_filters(app):
    from app.models import LobbyCharacter
    from app.services.character_merge import clean_snapshot
    from app.services.combat import CombatService

    installed = make_filter("Фильтр", 10)
    data = {"equipment": {
        "armor": {"protection": {"radiation": .25}},
        "gasMask": {"durability": 5, "protection": {"radiation": .15}, "installedModules": [installed]},
    }}
    character = LobbyCharacter(data=data)

    for durability, charges, mask_protection in [(5, 10, 15), (0, 10, 0), (5, 0, 0)]:
        data["equipment"]["gasMask"]["durability"] = durability
        installed["durability"] = charges
        snapshot = character.data_snapshot()
        sources = snapshot["_radiation_protection"]["sources"]
        assert sources["armor"] == 25
        assert sources.get("gasMask", 0) == mask_protection
        assert sum(sources.values()) == CombatService._equipped_radiation_protection(data)
        assert "_radiation_protection" not in clean_snapshot(snapshot)
