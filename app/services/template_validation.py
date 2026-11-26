"""Проверки настраиваемых числовых свойств; неизвестные сохранённые поля не удаляются."""
from math import isfinite


def validate_attributes(category, attributes):
    errors = {}
    if attributes.get('appearance_model') is not None:
        from app.services.character_appearance import allowed_equipment_models
        model=attributes['appearance_model']
        if not isinstance(model,str) or model not in allowed_equipment_models(category,attributes):
            errors['appearance_model']=['Выберите существующую модель для этого вида снаряжения']

    def number(key, label, minimum=None, maximum=None, integer=False, source=None):
        values = attributes if source is None else source
        if key not in values or values[key] is None:
            return
        raw = values[key]
        try:
            value = float(raw)
            valid = not isinstance(raw, bool) and isfinite(value)
        except (TypeError, ValueError, OverflowError):
            valid, value = False, 0
        if (not valid or minimum is not None and value < minimum
                or maximum is not None and value > maximum or integer and not value.is_integer()):
            bounds = ('больше 0' if minimum == 0.000001 and maximum is None
                      else f'от {minimum:g} до {maximum:g}' if minimum is not None and maximum is not None
                      else f'не меньше {minimum:g}' if minimum is not None else 'число')
            if integer:
                bounds += ', целое число'
            errors[key] = [f'{label.capitalize()}: {bounds}']
        elif isinstance(raw,str):
            values[key] = int(value) if integer else value

    for key, label in {
        'capacity':'вместимость', 'limit':'вместимость', 'mount_volume':'объём креплений',
        'total_capacity':'вместимость разгрузки', 'damage':'урон', 'range':'дальность',
        'effective_range':'дальность', 'min_strength':'минимальная Сила', 'battery_duration_seconds':'время работы батарейки',
        'charge_days':'запас аккумулятора', 'radius':'радиус', 'weight_reduction':'снижение штрафа веса',
    }.items():
        number(key,label,0)
    for key,label in {'uses':'использования','max_uses':'использования','filter_charges':'заряды фильтра',
                      'magazine_size':'ёмкость магазина','container_slots':'слоты контейнеров'}.items():
        number(key,label,0,integer=True)
    if category=='magazine' and not attributes.get('loadingTool') and not attributes.get('loadingDevice'):
        number('capacity','ёмкость магазина',1,integer=True)
    for key,label in {'max_durability':'максимальная прочность','durability':'прочность'}.items():
        number(key,label,0.000001 if category in {'armor','helmet','gas_mask','mask','armor_plate','weapon'} else 0)
    for key,label in {'charisma_bonus':'бонус Харизмы','accuracy_penalty':'штраф точности',
        'ergonomics_penalty':'штраф эргономики','movement_penalty':'штраф перемещения',
        'awareness_bonus':'бонус Внимательности'}.items():
        number(key,label)
    number('power','заряд в процентах',0,100)
    if category=='jewelry' and 'slot_type' in attributes:
        slot=attributes['slot_type']
        if not isinstance(slot,str) or slot not in {'ring','necklace','amulet','earrings','bracelet'}:
            errors['slot_type']=['Выберите место ношения бижутерии']
    if category in {'weapon','ammo'} and 'caliber' in attributes and not str(attributes['caliber'] or '').strip() and not attributes.get('knife_melee'):
        errors['caliber']=['Укажите калибр']
    modifiers=attributes.get('modifiers')
    if category=='weapon_module' and modifiers is not None:
        if not isinstance(modifiers,dict):errors['modifiers']=['Укажите числовые модификаторы модуля']
        else:
            for key,raw in modifiers.items():
                if raw in (None,''):continue
                text=str(raw).strip().removeprefix('=')
                try:valid=not isinstance(raw,bool) and isfinite(float(text))
                except (TypeError,ValueError,OverflowError):valid=False
                if not valid:errors['modifiers']=['Модификатор должен быть числом, например +3, −2 или =5']
    number('avoidance_chance','шанс избежать аномалии',0,100)
    number('armor_piercing','бронепробитие в процентах',0,100)
    if category=='ammo':
        number('penetration','бронепробитие (доля)',0,1)
        number('penetration_boundary','граничное пробитие (доля)',0,1)
        for key in ('penetration','penetration_boundary'):
            if key in errors:errors[key]=['Бронепробитие: от 0 до 100%']
    for key,label in {'flash_protection':'сила ослепления',
                      'patient_infection_multiplier':'риск заражения пациента',
                      'deafening_coef':'получаемое оглушение',
                      'melee_strength_learning_multiplier':'опыт Силы в ближнем бою'}.items():
        number(key,label,0)
        if key in errors:errors[key]=[f'{label.capitalize()}: не меньше 0% от обычного']
    protection=attributes.get('protection')
    if protection is not None:
        if not isinstance(protection,dict):errors['protection']=['Защита должна содержать значения по видам урона']
        else:
            for key in protection:
                number(key,'защита',0,100 if category=='armor_plate' else 1,source=protection)
                if key in errors:errors[key]=['Защита: от 0 до 100%']
    profile=attributes.get('explosive_profile')
    if profile is not None:
        allowed={'radius','fragment','penetration','blast_base','blast_falloff','duration_rounds'}
        if not isinstance(profile,dict) or set(profile)-allowed:
            errors['explosive_profile']=['Недопустимые настройки взрыва']
        else:
            for key in profile:
                number(key,'параметр взрыва',0,100 if key=='penetration' else 1_000_000,
                       integer=key=='duration_rounds',source=profile)
    if 'explosive_key' in attributes:
        from app.services.combat import EXPLOSIVE_PROFILES
        if not isinstance(attributes['explosive_key'],str) or attributes['explosive_key'] not in EXPLOSIVE_PROFILES:
            errors['explosive_key']=['Выберите поддерживаемый тип гранаты']
    repair=attributes.get('repair_profile')
    if repair is not None:
        if not isinstance(repair,dict) or not isinstance(repair.get('kind'),str) or repair.get('kind') not in {'weapon','armor','armor_current_stage','restore_tool'}:
            errors['repair_profile']=['Выберите назначение ремонтного набора']
        else:
            for key in ('repair_amount','repair_stages','engineering_min','duration_minutes'):
                number(key,'параметр ремонта',0,integer=True,source=repair)
            number('restore_fraction','доля восстановления',0,1,source=repair)
            if 'restore_fraction' in errors:errors['restore_fraction']=['Восстановление прочности набора: от 0 до 100%']
            uses=attributes.get('max_uses',attributes.get('uses'))
            if uses is not None and not any(key in errors for key in ('max_uses','uses')) and float(uses or 0)<=0 and not repair.get('consumed_on_use') and repair['kind']!='restore_tool':
                errors['uses']=['Укажите хотя бы одно применение ремонтного набора или расход целиком']
    return errors
