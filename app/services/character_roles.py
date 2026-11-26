"""World-time and party eligibility for lobby characters."""


def _character_data(character_or_data):
    data = getattr(character_or_data, 'data', character_or_data)
    return data if isinstance(data, dict) else {}


def is_mutant(character_or_data):
    data = _character_data(character_or_data)
    basic = data.get('basic') if isinstance(data.get('basic'), dict) else {}
    if any(value is True for value in (
        data.get('is_mutant'), data.get('isMutant'),
        basic.get('is_mutant'), basic.get('isMutant'),
    )):
        return True
    labels = (
        data.get('character_type'), data.get('characterType'), data.get('species'),
        basic.get('character_type'), basic.get('characterType'), basic.get('species'),
    )
    return any('мутант' in str(value or '').strip().casefold() for value in labels)


def is_npc(character_or_data):
    data = _character_data(character_or_data)
    basic = data.get('basic') if isinstance(data.get('basic'), dict) else {}
    return (
        data.get('is_npc') is True
        or basic.get('is_npc') is True
        or data.get('character_type') == 'npc'
        or basic.get('character_type') == 'npc'
    )


def follows_world_time(character_or_data):
    return not is_mutant(character_or_data) and not is_npc(character_or_data)


def world_time_character_query(lobby_id):
    """Личная активность либо участие в активной группе, без дублирования."""
    from sqlalchemy import or_
    from app.models import LobbyCharacter, WorldGroup

    members = {int(identity)
               for group in WorldGroup.query.filter_by(lobby_id=lobby_id, turn_active=True).all()
               for identity in (group.member_character_ids or []) if str(identity).isdigit()}
    return LobbyCharacter.query.filter(
        LobbyCharacter.lobby_id == lobby_id,
        or_(LobbyCharacter.time_active.is_(True), LobbyCharacter.id.in_(members) if members else False),
    )


def can_join_world_group(character_or_data):
    if is_mutant(character_or_data):
        return False
    if not is_npc(character_or_data):
        return True
    data = _character_data(character_or_data)
    basic = data.get('basic') if isinstance(data.get('basic'), dict) else {}
    return getattr(character_or_data, 'time_active', False) or basic.get('can_join_group') is True
