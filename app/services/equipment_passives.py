"""Пассивные свойства надетых предметов, включая их старые полевые имена."""


def _item(data, slot):
    equipment = (data or {}).get('equipment') or {}
    item = equipment.get(slot) if isinstance(equipment, dict) else None
    if not isinstance(item, dict) or item.get('protectionDisabled'):
        return {}
    return item


def _worn(data, slot):
    item = _item(data, slot)
    if not item:
        return {}, {}
    from app.services.combat import CombatService
    return item, CombatService._template_attributes(item)


def glove_protection(data):
    from app.services.combat import CombatService
    _, attrs = _worn(data, 'gloves')
    return max(0, CombatService._coerce_float(attrs.get('anomaly_protection_bonus'), 0))


def craft_difficulty_modifier(data, lobby_id=None):
    from app.services.catalog_descriptions import glove_name
    from app.services.combat import CombatService
    from app.services.item_template_lookup import resolve_item_template
    item = _item(data, 'gloves')
    template = resolve_item_template(item, lobby_id) if item else None
    if not template or template.category != 'gloves':
        return 0
    name = str(glove_name(item.get('name')) or '').strip().casefold()
    template_name = str(glove_name(template.name) or '').strip().casefold()
    if name != template_name:
        return 0
    attrs = template.attributes if isinstance(template.attributes, dict) else {}
    return max(-5, min(0, CombatService._coerce_float(attrs.get('craft_difficulty_modifier'), 0)))


def flash_multiplier(data):
    from app.services.combat import CombatService
    item, attrs = _worn(data, 'glasses')
    from app.services.equipment_modifications import worn_items,rule
    result=max(0, CombatService._coerce_float(item.get('flashProtection', attrs.get('flash_protection')), 1))
    for gear in worn_items(data):result*=max(0,1-rule(gear,'flash_reduction'))
    return result


def eye_protection(data):
    from app.services.combat import CombatService
    item, attrs = _worn(data, 'glasses')
    return max(0, min(100, CombatService._protection_percent(
        item.get('eyePhysicalProtection', attrs.get('eye_physical_protection')), 0)))


def unarmed_damage(data, strength_bonus):
    item, attrs = _worn(data, 'gloves')
    wrapped = attrs.get('unarmed_damage_factor') or (str(item.get('name', '')).strip().casefold() == 'обвязки на руки')
    return max(25, 15 * strength_bonus) if wrapped else max(10, 10 * strength_bonus)


def night_vision_modifier(data, stat, *, jammed_by=None):
    from app.services.combat import CombatService
    from app.services.weapon_modules import active_nvg_module
    module = active_nvg_module(data,jammed_by=jammed_by)
    if module is None:
        return 0
    attrs = CombatService._template_attributes(module)
    value = module.get(stat, attrs.get(stat, 0))
    # Старые ручные профили могли хранить величину штрафа без знака.
    return -abs(CombatService._coerce_float(value, 0))


def darkness_modifier(data, stat, *, jammed_by=None):
    """Численный штраф темноты; слух и прочие причины помехи не затрагиваются."""
    from app.services.combat import CombatService, character_passives
    from app.services.weapon_modules import uses_nvg
    if character_passives(data)['no_darkness_penalty']:return 0
    if uses_nvg(data,jammed_by=jammed_by):return night_vision_modifier(data,stat,jammed_by=jammed_by)
    bonus_stat='darkness_awareness' if stat=='awareness_penalty' else 'darkness_accuracy'
    return -5+CombatService._consumable_stat_value_bonus(data,bonus_stat)


def validate_glasses(data, previous=None):
    from app.services.combat import CombatService
    from app.services.exceptions import ValidationError
    from app.services.helmet_compatibility import is_gas_mask_helmet, is_respirator
    equipment = (data or {}).get('equipment') or {}
    if not isinstance(equipment, dict):
        return
    def worn(value, slot):
        slots = (value or {}).get('equipment')
        item = slots.get(slot) if isinstance(slots, dict) else None
        return item if isinstance(item, dict) and (item.get('templateId') or item.get('name')) else {}
    if previous is not None:
        def identity(value):
            return [(item.get('id'), item.get('templateId'), item.get('name'), item.get('eyePhysicalProtection'),
                     [(module.get('templateId'), module.get('name'), module.get('slotType'),
                       module.get('protectionDisabled'), module.get('stopLayerBroken'))
                      for module in item.get('installedModules') or [] if isinstance(module, dict)])
                    for item in (worn(value, slot) for slot in ('glasses', 'helmet', 'gasMask', 'armor'))]
        if identity(previous) == identity(data):
            return  # Старый несовместимый комплект не мешает сохранить другие поля листа.
    glasses = worn(data, 'glasses')
    if not glasses:
        return
    helmet = worn(data, 'helmet')
    helmet_template = CombatService._equipment_template(helmet)
    mask = worn(data, 'gasMask')
    if (mask and not is_respirator(mask, CombatService._equipment_template(mask))) or is_gas_mask_helmet(helmet, helmet_template):
        raise ValidationError('С этим противогазом или шлемом-противогазом очки несовместимы. Сначала снимите один из предметов.')
    attrs = CombatService._template_attributes(glasses)
    protective = (attrs.get('incompatible_with_visor')
                  or CombatService._protection_percent(glasses.get('eyePhysicalProtection', attrs.get('eye_physical_protection')), 0) > 0
                  or str(glasses.get('name', '')).casefold().startswith('противоосколочные очки'))
    armor = worn(data, 'armor')
    if protective and (CombatService._helmet_blocks_gas_mask(helmet, helmet_template)
                       or CombatService._integrated_helmet_from_armor(armor, CombatService._equipment_template(armor))):
        raise ValidationError('Противоосколочные очки нельзя носить со шлемом с забралом. Сначала снимите очки или шлем.')
