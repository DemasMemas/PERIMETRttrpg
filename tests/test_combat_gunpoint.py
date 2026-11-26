from copy import deepcopy

import pytest

from app.extensions import db
from app.models import (
    Lobby,
    LobbyCharacter,
    Location,
    LocationCharacter,
    LocationCombatState,
    User,
)
from app.services.combat import CombatService
from app.services.exceptions import ValidationError


def health_data():
    return {
        "current": 700,
        "max": 700,
        "effects": [],
        "zones": {
            "head": {"current": 50, "max": 50},
            "chest": {"current": 150, "max": 150},
            "abdomen": {"current": 120, "max": 120},
            "leftArm": {"current": 90, "max": 90},
            "rightArm": {"current": 90, "max": 90},
            "leftLeg": {"current": 100, "max": 100},
            "rightLeg": {"current": 100, "max": 100},
        },
    }


def create_gunpoint_combat():
    user = User(username="gunpoint", email="gunpoint@example.com", password_hash="x")
    db.session.add(user)
    db.session.flush()
    lobby = Lobby(name="Gunpoint", gm_id=user.id, invite_code="GUNPOINT")
    db.session.add(lobby)
    db.session.flush()
    location = Location(
        lobby_id=lobby.id,
        name="Room",
        grid_width=10,
        grid_height=10,
        world_tile_x=0,
        world_tile_z=0,
    )
    db.session.add(location)
    db.session.flush()
    attacker = LobbyCharacter(
        lobby_id=lobby.id,
        owner_id=user.id,
        name="Attacker",
        data={
            "skills": {
                "physical": {
                    "agility": {"base": 10, "bonus": 0},
                    "melee": {"base": 10, "bonus": 0},
                    "shooting": {"base": 10, "bonus": 0},
                },
            },
            "health": health_data(),
            "weapons": [{
                "name": "Test pistol",
                "category": "weapon",
                "durability": 90,
                "maxDurability": 100,
                "installedMagazine": {
                    "ammo": [{
                        "name": "9x19",
                        "category": "ammo",
                        "quantity": 2,
                        "damage": 10,
                        "armor_piercing": 10,
                        "attributes": {
                            "damage": 10,
                            "armor_piercing": 10,
                            "caliber": "9x19",
                        },
                    }],
                },
            }],
        },
    )
    target = LobbyCharacter(
        lobby_id=lobby.id,
        owner_id=user.id,
        name="Target",
        data={"health": health_data()},
    )
    db.session.add_all([attacker, target])
    db.session.flush()
    placed_attacker = LocationCharacter(
        location_id=location.id,
        character_id=attacker.id,
        controlled_by=user.id,
        pos_x=2,
        pos_y=2,
        drawn_weapon_index=0,
        action_points_current=5,
        action_points_max=5,
    )
    placed_target = LocationCharacter(
        location_id=location.id,
        character_id=target.id,
        controlled_by=user.id,
        pos_x=3,
        pos_y=3,
        action_points_current=5,
        action_points_max=5,
    )
    db.session.add_all([placed_attacker, placed_target])
    db.session.flush()
    state = LocationCombatState(
        location_id=location.id,
        status="active",
        round_number=1,
        turn_index=0,
        turn_order=[placed_attacker.id, placed_target.id],
        current_location_character_id=placed_attacker.id,
    )
    db.session.add(state)
    db.session.commit()
    return user, location, attacker, target, placed_attacker, placed_target, state


def test_gunpoint_placement_and_reaction_shot_are_server_authoritative(app, monkeypatch):
    user, location, attacker, _, placed_attacker, placed_target, state = create_gunpoint_combat()
    rolls = iter([20])
    monkeypatch.setattr("app.services.combat.random.randint", lambda *_: next(rolls, 1))

    placement = CombatService.perform_action(
        location.id,
        user.id,
        placed_attacker.id,
        "place_gunpoint",
        target_character_id=placed_target.character_id,
        target_zone="chest",
    )

    assert placement["gunpoint"]["success"] is True
    assert placement["gunpoint"]["difficulty"] == 12
    assert placed_attacker.action_points_current == 3
    assert attacker.data["health"]["combatMeta"]["gunpoint"]["target_zone"] == "chest"

    state.current_location_character_id = placed_target.id
    state.turn_index = 1
    db.session.commit()
    with pytest.raises(ValidationError, match='после действия цели'):
        CombatService.perform_action(location.id, user.id, placed_attacker.id, 'gunpoint_shot')
    used = CombatService.perform_action(location.id, user.id, placed_target.id, 'change_facing',
                                        facing_x=1, facing_y=0, payment='free')
    holder = next(entry for entry in used['state']['characters'] if entry['location_character_id'] == placed_attacker.id)
    assert holder['gunpoint']['can_shoot'] is True
    shot = CombatService.perform_action(
        location.id,
        user.id,
        placed_attacker.id,
        "gunpoint_shot",
    )

    hit = shot["attack"]["results"][0]
    assert hit["roll"] == 1
    assert hit["automatic_hit"] is True
    assert hit["hit"] is True
    assert hit["zone"] == "chest"
    assert placed_attacker.action_points_current == 2
    assert attacker.data["weapons"][0]["installedMagazine"]["ammo"][0]["quantity"] == 1
    assert "gunpoint" not in attacker.data["health"]["combatMeta"]
    assert shot["attack"]["weapon_jam"]["triggered"] is True


def test_unconscious_target_needs_no_roll_and_allows_the_paid_shot_in_the_same_turn(app, monkeypatch):
    user, location, attacker, target, holder, placed_target, _ = create_gunpoint_combat()
    data = deepcopy(target.data)
    data['health']['effects'] = [{'type': 'unconsciousness', 'name': 'Без сознания', 'active': True}]
    target.data = data
    db.session.commit()
    monkeypatch.setattr('app.services.brigadier_order.boost_roll',
                        lambda *_: pytest.fail('Для цели без сознания бросок не нужен'))
    result = CombatService.perform_action(location.id, user.id, holder.id, 'place_gunpoint',
                                          target_character_id=placed_target.character_id, target_zone='head')
    assert (result['gunpoint']['success'], result['gunpoint']['roll'], result['gunpoint']['difficulty']) == (True, None, None)
    assert result['gunpoint']['action_points'] == 3
    entry = attacker.data['health']['combatMeta']['actionJournal'][-1]
    assert entry['action_points'] == 3
    assert 'без броска' in entry['outcome']
    assert CombatService.perform_action(location.id, user.id, holder.id, 'gunpoint_shot')['attack']['hits'] == 1
    assert holder.action_points_current == 1
    assert 'gunpoint' not in attacker.data['health']['combatMeta']


def test_failed_placement_is_paid_and_cannot_be_attempted_again_that_round(app, monkeypatch):
    user, location, _, _, holder, target, _ = create_gunpoint_combat()
    monkeypatch.setattr('app.services.brigadier_order.boost_roll', lambda *_: ([1], 1, 0))
    kwargs = {'target_character_id': target.character_id, 'target_zone': 'chest'}
    result = CombatService.perform_action(location.id, user.id, holder.id, 'place_gunpoint', **kwargs)
    assert result['gunpoint']['success'] is False
    assert holder.action_points_current == 3
    with pytest.raises(ValidationError, match='cannot be repeated'):
        CombatService.perform_action(location.id, user.id, holder.id, 'place_gunpoint', **kwargs)
    assert holder.action_points_current == 3


def test_leaving_reach_opens_reaction_until_the_target_ends_turn(app, monkeypatch):
    user, location, attacker, _, holder, target, state = create_gunpoint_combat()
    monkeypatch.setattr('app.services.brigadier_order.boost_roll', lambda *_: ([20], 20, 0))
    CombatService.perform_action(location.id, user.id, holder.id, 'place_gunpoint',
                                 target_character_id=target.character_id, target_zone='chest')
    state.current_location_character_id = target.id
    state.turn_index = 1
    target.movement_points_current = 10
    db.session.commit()
    CombatService.move_character(location.id, user.id, target.character_id, 5, 3, movement_mode='walk')
    assert not CombatService._is_adjacent(holder, target)
    holder_state = next(c for c in CombatService.get_state(location.id, user.id)['characters']
                        if c['location_character_id'] == holder.id)
    assert holder_state['gunpoint']['can_shoot'] is True
    CombatService.end_turn(location.id, user.id, location_character_id=target.id)
    assert 'gunpoint' not in attacker.data['health']['combatMeta']


def test_gunpoint_head_costs_three_action_points(app, monkeypatch):
    user, location, _, _, placed_attacker, placed_target, _ = create_gunpoint_combat()
    monkeypatch.setattr("app.services.combat.random.randint", lambda *_: 20)

    result = CombatService.perform_action(
        location.id,
        user.id,
        placed_attacker.id,
        "place_gunpoint",
        target_character_id=placed_target.character_id,
        target_zone="head",
    )

    assert result["gunpoint"]["difficulty"] == 15
    assert result["gunpoint"]["action_points"] == 3
    assert placed_attacker.action_points_current == 2


def test_zhuzha_u_reduces_gunpoint_difficulty_by_five():
    assert CombatService._gunpoint_weapon_difficulty_modifier(
        {"name": "Револьвер Жужа-У", "subcategory": "Пистолеты"}
    ) == -5


def test_every_pistol_reduces_gunpoint_difficulty_by_five():
    assert CombatService._gunpoint_weapon_difficulty_modifier(
        {"name": "Любой пистолет", "subcategory": "Пистолеты"}
    ) == -5
    assert CombatService._gunpoint_weapon_difficulty_modifier(
        {"name": "ПП", "subcategory": "Пистолеты-пулеметы"}
    ) == 0
