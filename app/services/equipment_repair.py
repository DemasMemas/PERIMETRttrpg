from __future__ import annotations

import math
import re
import random
from copy import deepcopy
from typing import Any, Dict, Iterable, List

from app.services.combat import CombatService


ARMOR_CATEGORIES = {"armor", "helmet", "gas_mask"}
WEAPON_CATEGORIES = {"weapon", "melee_weapon"}
LUBRICATION_KIT_NAME = "набор смазочных приспособлений"
GAS_MASK_REPAIR_UNAVAILABLE = 'Противогазы нельзя чинить. Их собственная прочность не восстанавливается ремонтом стадий брони.'
LUBRICATION_KIT_PROFILE = {
    "kind": "weapon",
    "repair_amount": 10,
    "duration_minutes": 5,
    "minimum_durability": 75,
    "engineering_min": 0,
    "consumed_on_use": True,
    "can_lubricate_prostheses": True,
}


def _normalized_name(value: Any) -> str:
    return " ".join(str(value or "").strip().lower().replace("ё", "е").split())


def gas_mask_repair_state(item, template=None):
    attributes = {**(getattr(template, 'attributes', None) or {}), **(item.get('attributes') or {})}
    resolved = {**item, 'category': item.get('category') or getattr(template, 'category', '')}
    if not CombatService._uses_gas_mask_durability(None, resolved, attributes):
        return None
    maximum = item.get('maxDurability')
    if maximum is None:
        maximum = attributes.get('max_durability', attributes.get('durability'))
    current = item.get('durability')
    return {'kind': 'gas_mask', 'durability': 0 if current is None else current, 'maximum': maximum}


def _repair_profile(tool: Dict[str, Any], template: Any) -> Dict[str, Any] | None:
    attributes = {**(getattr(template, "attributes", None) or {}), **(tool.get("attributes") or {})}
    profile = attributes.get("repair_profile")
    if _normalized_name(tool.get("name") or getattr(template, "name", "")) == LUBRICATION_KIT_NAME:
        return {**(profile if isinstance(profile, dict) else {}), **LUBRICATION_KIT_PROFILE}
    return profile if isinstance(profile, dict) else None


def resolve_item_path(character_data: Dict[str, Any], path: Iterable[Any]) -> Dict[str, Any]:
    value: Any = character_data
    for part in list(path or []):
        if isinstance(value, list):
            try:
                value = value[int(part)]
            except (IndexError, TypeError, ValueError):
                raise ValueError("Предмет больше не находится по указанному пути")
        elif isinstance(value, dict) and str(part) in value:
            value = value[str(part)]
        else:
            raise ValueError("Предмет больше не находится по указанному пути")
    if not isinstance(value, dict):
        raise ValueError("По указанному пути нет предмета")
    return value


def _effective_skill(character_data: Dict[str, Any], category: str, skill: str) -> int:
    value = ((character_data.get("skills") or {}).get(category) or {}).get(skill) or {}
    if not isinstance(value, dict):
        return 0
    return CombatService._coerce_int(value.get("base", value.get("value", 5)), 5) + CombatService._coerce_int(
        value.get("bonus"), 0,
    )


def _item_class(item: Dict[str, Any], template: Any) -> int:
    values = [
        item.get("itemClass"), item.get("item_class"),
        (item.get("attributes") or {}).get("item_class"),
        getattr(template, "item_class", None),
        getattr(template, "subcategory", None),
    ]
    for value in values:
        match = re.search(r"\d+", str(value or ""))
        if match:
            return int(match.group())
    return 1


def _available_uses(tool: Dict[str, Any]) -> int | None:
    maximum = tool.get("maxUses", (tool.get("attributes") or {}).get("uses"))
    if maximum is None:
        return None
    return max(0, CombatService._coerce_int(tool.get("uses", maximum), 0))


def _spend_tool_use(tool: Dict[str, Any]) -> None:
    available = _available_uses(tool)
    if available is None:
        return
    if available <= 0:
        raise ValueError("У набора не осталось прочности")
    tool["uses"] = available - 1
    tool.setdefault("attributes", {})["uses_remaining"] = tool["uses"]


def _remove_or_spend_item(character_data: Dict[str, Any], path: List[Any]) -> None:
    item = resolve_item_path(character_data, path)
    quantity = max(1, CombatService._coerce_int(item.get("quantity"), 1))
    if quantity > 1:
        item["quantity"] = quantity - 1
        return
    parent: Any = character_data
    for part in path[:-1]:
        parent = parent[int(part)] if isinstance(parent, list) else parent[str(part)]
    key = path[-1]
    if isinstance(parent, list):
        parent.pop(int(key))
    elif isinstance(parent, dict):
        parent.pop(str(key), None)


def weapon_maximum_penalty(current_durability: int) -> int:
    current = max(0, int(current_durability))
    if current <= 0:
        return 40
    if current <= 10:
        return 25
    if current <= 30:
        return 15
    if current <= 45:
        return 8
    if current <= 60:
        return 5
    if current <= 75:
        return 2
    return 0


def armor_repair_durability_loss(stage: int) -> int:
    return {2: 1, 3: 3, 4: 5, 5: 10}.get(int(stage), 0)


def _repair_weapon(target: Dict[str, Any], profile: Dict[str, Any], template: Any) -> Dict[str, Any]:
    current, maximum = CombatService._weapon_durability(target)
    if current >= maximum:
        raise ValueError("Оружие уже имеет максимальную прочность")
    minimum = max(0, CombatService._coerce_int(profile.get("minimum_durability"), 0))
    if minimum and current <= minimum:
        raise ValueError(f"Этот набор ремонтирует оружие только при прочности выше {minimum}")
    maximum_class = profile.get("max_item_class")
    if maximum_class is not None and _item_class(target, template) > int(maximum_class):
        raise ValueError(f"Этот набор не ремонтирует оружие категории выше Оружие {maximum_class}")

    penalty = weapon_maximum_penalty(current)
    new_maximum = max(1, maximum - penalty)
    before = current
    target["maxDurability"] = new_maximum
    target["durability"] = min(new_maximum, current + max(1, int(profile.get("repair_amount") or 0)))
    CombatService._weapon_durability(target)
    return {
        "kind": "weapon", "before": before, "after": target["durability"],
        "maximum_before": maximum, "maximum_after": new_maximum,
        "maximum_penalty": penalty,
    }


def _repair_armor(target: Dict[str, Any], profile: Dict[str, Any], template: Any) -> Dict[str, Any]:
    if gas_mask_repair_state(target, template) is not None:
        raise ValueError(GAS_MASK_REPAIR_UNAVAILABLE)
    from app.services.equipment_modifications import face_protection_lost, restore_face_protection
    attributes = {**(getattr(template, "attributes", None) or {}), **(target.get("attributes") or {})}
    stage = max(1, min(5, CombatService._coerce_int(target.get("stage"), 1)))
    maximum_class = profile.get("max_item_class")
    if maximum_class is not None and _item_class(target, template) > int(maximum_class):
        raise ValueError(f"Этот набор не ремонтирует броню категории выше Броня {maximum_class}")
    maximum_damage_stage = profile.get("maximum_damage_stage")
    if maximum_damage_stage is not None and stage > int(maximum_damage_stage):
        raise ValueError("Этот набор не подходит для настолько повреждённой брони")

    capacity_before = CombatService._armor_stage_capacity(target, attributes)
    current_stage = max(0, CombatService._coerce_int(
        target.get("currentStageDurability", capacity_before), capacity_before,
    ))
    current_base = max(0, CombatService._coerce_int(
        target.get("durability", attributes.get("max_durability", 1)), 1,
    ))
    if profile.get("kind") == "armor_current_stage":
        if current_stage >= capacity_before and not face_protection_lost(target):
            raise ValueError("Прочность текущей стадии уже максимальна")
        repaired_stage = stage
    else:
        if stage <= 1 and not face_protection_lost(target):
            raise ValueError("Броня уже находится на целой стадии")
        repaired_stage = max(1, stage - max(1, int(profile.get("repair_stages") or 1)))

    durability_loss = armor_repair_durability_loss(stage)
    target["durability"] = max(0, current_base - durability_loss)
    target["stage"] = repaired_stage
    if repaired_stage < 3:target.pop('stage3DamageType',None)
    target["stageDurability"] = CombatService._armor_stage_capacity(target, attributes)
    target["currentStageDurability"] = target["stageDurability"]
    if target["durability"] > 0 and repaired_stage < 5:
        restore_face_protection(target)
    if target["durability"] <= 0:
        target["protectionDisabled"] = True
    return {
        "kind": "armor", "stage_before": stage, "stage_after": repaired_stage,
        "durability_before": current_base, "durability_after": target["durability"],
        "durability_loss": durability_loss,
        "stage_hp_before": current_stage, "stage_hp_maximum_before": capacity_before,
        "stage_hp_after": target["currentStageDurability"],
        "stage_hp_maximum_after": target["stageDurability"],
    }


def apply_equipment_repair(
    character_data: Dict[str, Any], tool: Dict[str, Any], target: Dict[str, Any],
    *, tool_template: Any = None, target_template: Any = None,
) -> Dict[str, Any]:
    if gas_mask_repair_state(target, target_template) is not None:
        raise ValueError(GAS_MASK_REPAIR_UNAVAILABLE)
    from app.services.electronics import burned
    if burned(target):raise ValueError('Прибор сгорел и не подлежит ремонту')
    profile = _repair_profile(tool, tool_template)
    from app.services.character_traits import trait_count
    if isinstance(profile,dict):
        profile=dict(profile)
        if profile.get('maximum_damage_stage') is not None:
            profile['maximum_damage_stage']=min(5,int(profile['maximum_damage_stage'])+trait_count(character_data,'Как новенький'))
    if not isinstance(profile, dict) or profile.get("kind") not in {
        "weapon", "armor", "armor_current_stage", "restore_tool",
    }:
        raise ValueError("Этот предмет не предназначен для ремонта снаряжения")
    if profile["kind"] == "restore_tool":
        target_attributes = {
            **(getattr(target_template, "attributes", None) or {}),
            **(target.get("attributes") or {}),
        }
        if str(target.get("category") or getattr(target_template, "category", "")).lower() != "tool":
            raise ValueError("Нужно выбрать набор инструментов")
        maximum = target.get("maxUses", target_attributes.get("uses"))
        if maximum is None:
            raise ValueError("У выбранного инструмента нет восстанавливаемых зарядов")
        maximum = max(1, int(maximum))
        current = max(0, int(target.get("uses", maximum)))
        if current >= maximum:
            raise ValueError("Набор инструментов уже полностью восстановлен")
        restored = math.floor(maximum * float(profile.get("restore_fraction") or 0.5))
        if restored <= 0:
            raise ValueError("Набор не восстановит ни одного заряда")
        target["uses"] = min(maximum, current + restored)
        target.setdefault("attributes", {})["uses_remaining"] = target["uses"]
        result = {
            "kind": "restore_tool", "before": current, "after": target["uses"],
            "maximum_after": maximum, "maximum_penalty": 0,
            "tool_name": tool.get("name") or "Набор восстановления инструментов",
            "target_name": target.get("name") or getattr(target_template, "name", "Инструменты"),
            "tool_uses": None,
            "duration_minutes": max(0, int(profile.get("duration_minutes") or 0)),
        }
        return result
    required_engineering = max(0, int(profile.get("engineering_min") or 0))
    engineering = _effective_skill(character_data, "other", "engineering")
    if engineering < required_engineering:
        raise ValueError(f"Требуется Инженерия {required_engineering}, доступно {engineering}")

    category = str(target.get("category") or getattr(target_template, "category", "")).lower()
    if not profile.get("consumed_on_use") and _available_uses(tool) == 0:
        raise ValueError("У набора не осталось прочности")
    if profile["kind"] == "weapon":
        if category not in WEAPON_CATEGORIES:
            raise ValueError("Нужно выбрать оружие")
        result = _repair_weapon(target, profile, target_template)
    else:
        if category not in ARMOR_CATEGORIES:
            raise ValueError("Нужно выбрать броню или шлем")
        result = _repair_armor(target, profile, target_template)
    result.update({
        "tool_name": tool.get("name") or getattr(tool_template, "name", "Инструменты"),
        "target_name": target.get("name") or getattr(target_template, "name", "Снаряжение"),
        "tool_uses": _available_uses(tool),
        "duration_minutes": max(0, int(profile.get("duration_minutes") or 0)),
    })
    return result


def preview_equipment_repair(character_data, tool, target, *, tool_template=None, target_template=None):
    """Серверный расчёт без ремонта, расходования инструмента и броска Конструктора."""
    gas_mask = gas_mask_repair_state(target, target_template)
    if gas_mask is not None:
        return {'before': gas_mask, 'error': GAS_MASK_REPAIR_UNAVAILABLE}
    profile = dict(_repair_profile(tool, tool_template) or {})
    from app.services.character_traits import trait_count, background_is
    if profile.get('maximum_damage_stage') is not None:
        profile['maximum_damage_stage'] = min(5, int(profile['maximum_damage_stage']) + trait_count(character_data, 'Как новенький'))
    skill = ((character_data.get('skills') or {}).get('other') or {}).get('engineering') or {}
    attrs = {**(getattr(target_template, 'attributes', None) or {}), **(target.get('attributes') or {})}
    category = target.get('category') or getattr(target_template, 'category', '')
    if category in ARMOR_CATEGORIES:
        capacity = CombatService._armor_stage_capacity(target, attrs)
        before = {'stage': target.get('stage', 1), 'durability': target.get('durability', attrs.get('max_durability', 1)),
                  'stage_hp': target.get('currentStageDurability', capacity), 'stage_hp_maximum': capacity}
    elif profile.get('kind') == 'restore_tool':
        maximum = target.get('maxUses', attrs.get('uses'))
        before = {'durability': target.get('uses', maximum), 'maximum': maximum}
    else:
        current, maximum = CombatService._weapon_durability(deepcopy(target))
        before = {'durability': current, 'maximum': maximum}
    preview = {'before': before, 'requirements': {
        'tool': tool.get('name') or getattr(tool_template, 'name', 'Инструменты'),
        'charges': _available_uses(tool), 'charges_required': 1,
        'consumes_item': profile.get('kind') == 'restore_tool' or bool(profile.get('consumed_on_use')),
        'may_save_charge': background_is(character_data, 'Конструктор'),
        'engineering': _effective_skill(character_data, 'other', 'engineering'),
        'engineering_base': skill.get('base', skill.get('value', 5)), 'engineering_bonus': skill.get('bonus', 0),
        'engineering_required': profile.get('engineering_min', 0),
        'minimum_durability': profile.get('minimum_durability'), 'max_item_class': profile.get('max_item_class'),
        'maximum_damage_stage': profile.get('maximum_damage_stage')}}
    try:
        preview['result'] = apply_equipment_repair(deepcopy(character_data), deepcopy(tool), deepcopy(target),
            tool_template=tool_template, target_template=target_template)
    except ValueError as error:
        preview['error'] = str(error)
        # Прогноз отделён от разрешения действия: недостающий навык/заряд
        # не должен скрывать, как изменится предмет после выполнения условий.
        forecast_data, forecast_tool = deepcopy(character_data), deepcopy(tool)
        forecast_data.setdefault('skills', {}).setdefault('other', {})['engineering'] = {
            'base': max(_effective_skill(character_data, 'other', 'engineering'), int(profile.get('engineering_min') or 0))}
        if _available_uses(forecast_tool) == 0:
            forecast_tool['uses'] = 1
        try:
            preview['result'] = apply_equipment_repair(forecast_data, forecast_tool, deepcopy(target),
                tool_template=tool_template, target_template=target_template)
        except ValueError as condition_error:
            if str(condition_error) != preview['error']:
                preview['error'] += '; ' + str(condition_error)
    return preview


def spend_repair_tool_use(character_data: Dict[str, Any], tool: Dict[str, Any], result: Dict[str, Any]) -> None:
    from app.services.character_traits import background_is
    saved_use = background_is(character_data, 'Конструктор') and random.randint(1, 100) <= 50
    if not saved_use:
        _spend_tool_use(tool)
    result.update(tool_use_saved=saved_use, tool_uses=_available_uses(tool))


def repair_equipment(
    character_data: Dict[str, Any], tool_path: List[Any], target_path: List[Any],
    *, tool_template: Any = None, target_template: Any = None,
) -> Dict[str, Any]:
    tool = resolve_item_path(character_data, tool_path)
    target = resolve_item_path(character_data, target_path)
    result = apply_equipment_repair(
        character_data, tool, target, tool_template=tool_template, target_template=target_template,
    )
    if result["kind"] == "restore_tool" or _repair_profile(tool, tool_template).get("consumed_on_use"):
        _remove_or_spend_item(character_data, tool_path)
    else:
        spend_repair_tool_use(character_data, tool, result)
    return result
