"""Passive artifact modifiers derived from equipped artifact rule text."""

from __future__ import annotations

import re
import math
import random
from collections import Counter
from copy import deepcopy
from hashlib import sha256

from app.services.artifact_identity import artifact_catalog_name

CLOCK_PREFIX='artifact-radiation-clear:'
PERIODIC_PREFIX='artifact-ten-minute:'
REACTION_PREFIX='artifact-reaction:'
CLEAR_RADIATION=re.compile(r'Выводит всю радиацию каждую минуту',re.IGNORECASE)
THERMAL_REACTION=re.compile(r'При получении\s+Термического урона\s+'
    r'(Штраф перемещения|Защита от физического урона|Тяжесть кровотечений)\s*([+-]\d+)%?\s+'
    r'на\s+(\d+)\s+раунд\w*',re.IGNORECASE)
REACTION_STATS={'штраф перемещения':'movement_penalty','защита от физического урона':'physical_protection',
                'тяжесть кровотечений':'bleeding_severity'}
PHYSICAL_BACKLASH=re.compile(r'При получении Физического урона шанс\s+(\d+)%\s+получить\s+(\d+)\s+Термического урона',re.IGNORECASE)
ELECTRIC_BACKLASH=re.compile(r'При получении урона дополнительно наносит\s+(\d+)\s+Электрического урона',re.IGNORECASE)
ROUND_PAIN_RELIEF=re.compile(r'Облегчает боль на\s*(\d+)(?:\s*уров\w*)?\s+каждый раунд',re.IGNORECASE)


def _artifact_modules(item):
    return (module for module in item.get('installedModules') or []
            if isinstance(module, dict) and (module.get('category') == 'artifact' or module.get('slotType') == 'artifact'))


def artifact_container_kind(item):
    if not isinstance(item, dict) or item.get('category') != 'container':
        return None
    return (item.get('attributes') or {}).get('artifact_container_kind')


def _radiation_limit(item):
    attrs = item.get('attributes') or {}
    limit = attrs.get('radiation_limit', 0)
    if limit is None or (limit == 0 and item.get('name') == 'Контейнер для артефактов СОР-5'
                         and attrs.get('import_source') == 'equipment_workbook'):
        return math.inf
    return limit if type(limit) in (int, float) and math.isfinite(limit) and limit >= 0 else 0


def _armor_container_items(data):
    equipment = data.get('equipment') or {}
    armor = equipment.get('armor') if isinstance(equipment, dict) else None
    for slot in (armor.get('containers') or []) if isinstance(armor, dict) else []:
        if isinstance(slot, dict) and isinstance(slot.get('item'), dict):
            yield slot['item']


def _equipped_artifact_entries(character_data):
    equipment = (character_data.get('equipment') or {}) if isinstance(character_data, dict) else {}
    if not isinstance(equipment, dict):
        return
    from app.services.belt_attachments import available,loaded
    belt = equipment.get('belt')
    if available(belt, 'artifact'):
        yield from ((item, 0) for _, item in loaded(belt, 'artifact'))
    for item in _armor_container_items(character_data):
        if item.get('category') == 'artifact':
            yield item, 0
        kind = artifact_container_kind(item)
        if kind != 'storage':
            limit = _radiation_limit(item) if kind == 'equipped' else 0
            yield from ((module, limit) for module in _artifact_modules(item))


def equipped_artifacts(character_data):
    return [item for item, _ in _equipped_artifact_entries(character_data)]


def _stored_artifact_entries(data):
    from app.services.combat import CombatService

    if not isinstance(data, dict):
        return
    shielding = {}
    for item, path in CombatService._iter_inventory_items_with_paths(data, include_held=True):
        parent_limit = shielding.get(tuple(path[:-2]), 0)
        if item.get('category') == 'artifact':
            yield item, parent_limit
        kind = artifact_container_kind(item)
        limit = _radiation_limit(item) if kind in ('equipped', 'storage') else parent_limit
        if limit:
            shielding[tuple(path)] = limit
        if kind in ('equipped', 'storage'):
            yield from ((artifact, limit) for artifact in _artifact_modules(item))

    for container in _armor_container_items(data):
        kind = artifact_container_kind(container)
        if kind not in ('equipped', 'storage'):
            continue
        limit = _radiation_limit(container)
        if kind == 'storage':
            yield from ((item, limit) for item in _artifact_modules(container))
        for item in container.get('contents') or []:
            if isinstance(item, dict) and item.get('category') == 'artifact':
                yield item, limit


def ignition_aura_range(character_data):
    return 5 if any(artifact_catalog_name(item) == 'Ядро возгорания' for item in equipped_artifacts(character_data)) else 0


def _signed(text, pattern):
    match = re.search(pattern + r'\s*([+-]\d+)', text, re.IGNORECASE)
    return int(match.group(1)) if match else 0


def device_blocks(character_data):
    """Объявленные запреты действуют только от надетых артефактов."""
    result={}
    for artifact in equipped_artifacts(character_data):
        text=str((artifact.get('attributes') or {}).get('negative_effect') or '').casefold()
        text=text.partition('не позволяет использовать ')[2]
        for kind,needle in (('electronics','электроприбор'),('compass','компас'),('radio','раци'),('detector','детектор')):
            if needle in text:result.setdefault(kind,[]).append(artifact.get('name') or 'Артефакт')
    return result


def _device_kinds(item):
    from app.services.portable_lights import definition
    attrs=item.get('attributes') or {};name=str(item.get('name') or '').casefold()
    kinds=[]
    if 'компас' in name or attrs.get('device_kind')=='compass':kinds.append('compass')
    if re.search(r'\bраци[яию]',name) or 'радиостанция' in name or name=='радио' or attrs.get('type')=='radio' or attrs.get('device_kind')=='radio':kinds.append('radio')
    if item.get('category')=='detector' or 'детектор' in name or attrs.get('type') in {'anomaly','artifact'}:kinds.append('detector')
    electronic=(definition(item) in {'hand','improved','head','module','pda','dosimeter'}
        or item.get('electronic') is True or attrs.get('electronic') is True
        or (item.get('controllerState') or {}).get('kind') in {'timer','remote_detonator'}
        or item.get('slotType')=='nvg' or attrs.get('night_vision') or attrs.get('laser') or attrs.get('power') is not None
        or attrs.get('device_kind') in {'timer','remote_detonator'}
        or any(m.get('slotType')=='battery' for m in item.get('installedModules') or [] if isinstance(m,dict))
        or any(kind in {'radio','detector'} for kind in kinds))
    if electronic:kinds.append('electronics')
    return kinds


def is_electronic(item):
    return isinstance(item,dict) and 'electronics' in _device_kinds(item)


def device_block_reason(character_data,item,*,jammed_by=None):
    if not isinstance(item,dict):return None
    from app.services.electronics import burned
    if burned(item):return f'{item.get("name") or "Прибор"} сгорел: использование и ремонт невозможны'
    kinds=_device_kinds(item)
    blocks=device_blocks(character_data)
    for kind in kinds:
        if blocks.get(kind):return f'{item.get("name") or "Прибор"} не работает: влияние артефакта «{blocks[kind][0]}»'
    if jammed_by and 'electronics' in kinds:
        return f'{item.get("name") or "Прибор"} не работает: глушение артефактом «{jammed_by}»'
    return None


def require_device_available(character_data,item,*,jammed_by=None):
    from app.services.exceptions import ValidationError
    reason=device_block_reason(character_data,item,jammed_by=jammed_by)
    if reason:raise ValidationError(reason)


def _percent(text, pattern):
    match = re.search(pattern + r'\s*([+-]\d+)%', text, re.IGNORECASE)
    return int(match.group(1)) if match else 0


def _radiation_value(text, *, positive):
    total = 0
    for value in re.findall(
        r'([+-]?\d+)\s*Радиаци\w* за перемещение', text, re.IGNORECASE,
    ):
        # In the positive column an unsigned value is removal; in the negative
        # column it is accumulation. Explicit signs always win.
        if value.startswith(('+', '-')):
            total += int(value)
        else:
            total += -int(value) if positive else int(value)
    return total


def _artifact_radiation(positive, negative, limit):
    value = _radiation_value(positive, positive=True) + _radiation_value(negative, positive=False)
    return max(0, value - limit) if value > 0 else value


def _stored_radiation(item, limit):
    attrs = item.get('attributes') or {}
    quantity = item.get('quantity', 1)
    if type(quantity) is not int or quantity < 1:
        quantity = 1
    return quantity * max(0, _artifact_radiation(str(attrs.get('positive_effect') or ''),
                                                str(attrs.get('negative_effect') or ''), limit))


def _conditional_value(text, pattern, radiation):
    total = 0
    matches = list(re.finditer(
        pattern + r'\s*([+-]\d+)%?,?\s*Если накоплено хотя бы\s*(\d+)\s*Радиаци',
        text,
        re.IGNORECASE,
    ))
    for match in matches:
        if radiation >= int(match.group(2)):
            total += int(match.group(1))
    cleaned = text
    for match in reversed(matches):
        cleaned = cleaned[:match.start()] + cleaned[match.end():]
    return total, cleaned


def artifact_passive_profile(character_data):
    result = {
        'skill_all': 0, 'skill_physical': 0, 'skill_other': 0,
        'skill_strength': 0, 'skill_will': 0, 'skill_awareness': 0,
        'skill_stealth': 0, 'accuracy': 0, 'movement_penalty': 0,
        'melee_damage_percent': 0, 'incoming_physical_percent': 0, 'incoming_thermal_percent': 0,
        'armor_damage_reduction': 0, 'throw_range_bonus': 0,
        'strenuous_action_cost': 0, 'breath_duration_bonus': 0,
        'bleeding_severity': 0, 'radiation_per_movement': 0,
        'health_per_movement': 0, 'pain_per_movement': 0, 'pain_relief_per_round': 0,
        'healing_multiplier': 1.0,
        'blocked_devices':device_blocks(character_data),
        'protection': {key: 0 for key in ('physical', 'chemical', 'thermal', 'electric', 'radiation', 'psi')},
    }
    health = character_data.get('health') if isinstance(character_data, dict) else {}
    radiation_level = float((health or {}).get('radiation') or 0)
    from app.services.artifact_special import has_daylight_vision, is_special_effect, stat_value
    result['daylight_vision'] = has_daylight_vision(character_data)
    for artifact, radiation_limit in _equipped_artifact_entries(character_data):
        multiplier = 1
        if artifact.get('id') and artifact_catalog_name(artifact) in {'Хозяин свечения', 'Реактор', 'Ядро мысли', 'Сердце Эха'}:
            multiplier = max(1, stat_value(character_data, 'positive_multiplier', item_id=artifact['id']))
        attrs = artifact.get('attributes') if isinstance(artifact.get('attributes'), dict) else {}
        positive = str(attrs.get('positive_effect') or '')
        negative = str(attrs.get('negative_effect') or '')
        text = THERMAL_REACTION.sub('',f'{positive} {negative}')
        conditional_movement, text = _conditional_value(
            text, r'Штраф перемещения', radiation_level,
        )
        conditional_accuracy, text = _conditional_value(
            text, r'Точность', radiation_level,
        )
        conditional_all_protection, text = _conditional_value(
            text, r'Все защиты', radiation_level,
        )
        protection_names = {
            'physical': 'физического', 'chemical': 'химического',
            'thermal': 'термического', 'electric': 'электрического',
            'radiation': 'радиации', 'psi': 'псионического',
        }
        conditional_protection = {}
        for key, label in protection_names.items():
            conditional_protection[key], text = _conditional_value(
                text,
                rf'Защита от {label}(?: урона)?',
                radiation_level,
            )
        result['skill_physical'] += _signed(text, r'Физические навыки') * multiplier
        result['skill_other'] += _signed(text, r'Прочие навыки') * multiplier
        result['skill_strength'] += _signed(text, r'Сила') + 2 * _signed(text, r'Бонус Силы')
        result['skill_will'] += _signed(text, r'Воля')
        result['skill_awareness'] += _signed(text, r'Внимательность')
        result['skill_stealth'] += _signed(text, r'Скрытность')
        result['accuracy'] += _signed(text, r'Точность') + conditional_accuracy
        result['movement_penalty'] += (
            _signed(text, r'Штраф перемещения') + conditional_movement * multiplier
        )
        result['melee_damage_percent'] += _percent(text, r'Урон в ближнем бою')
        result['incoming_physical_percent'] += _percent(text, r'Входящий физический урон')
        result['incoming_thermal_percent'] += _percent(text, r'Увеличен Термический урон')
        armor_reduction = re.search(
            r'Получаемый урон по броне снижен на\s*(\d+)', text, re.IGNORECASE,
        )
        if armor_reduction:
            result['armor_damage_reduction'] += int(armor_reduction.group(1))
        result['throw_range_bonus'] += _signed(
            text, r'Дополнительная дальность метания',
        )
        strenuous = re.search(
            r'Бег и Спринт занимают на\s*(\d+)\s*ОД больше', text, re.IGNORECASE,
        )
        if strenuous:
            result['strenuous_action_cost'] += int(strenuous.group(1))
        breath = re.search(r'Одышка на\s*(\d+)\s*раунд\w* дольше', text, re.IGNORECASE)
        if breath:
            result['breath_duration_bonus'] += int(breath.group(1))
        result['bleeding_severity'] += _signed(text, r'Тяжесть кровотечений')
        result['radiation_per_movement'] += _artifact_radiation(positive, negative, radiation_limit)
        health_values = re.findall(r'Общее здоровье\s*([+-]\d+)\s*за перемещение', text, re.IGNORECASE)
        result['health_per_movement'] += sum(map(int, health_values))
        result['pain_relief_per_round']+=sum(map(int,ROUND_PAIN_RELIEF.findall(text)))
        pain_text=ROUND_PAIN_RELIEF.sub('',text)
        pain_up = re.findall(r'Усиливает боль на\s*(\d+)\s*уров', pain_text, re.IGNORECASE)
        pain_down = re.findall(r'Облегчает боль на\s*(\d+)\s*уров', pain_text, re.IGNORECASE)
        result['pain_per_movement'] += sum(map(int, pain_up)) - sum(map(int, pain_down))
        for amount, unit in re.findall(
            r'Восстановление здоровья из любых источников\s*([\d.,]+)(х|%)', text, re.IGNORECASE,
        ):
            value = float(amount.replace(',', '.'))
            result['healing_multiplier'] *= value / 100 if unit == '%' else value
        all_protection = _percent(text, r'Все защиты') + conditional_all_protection * multiplier
        for key, label in protection_names.items():
            result['protection'][key] += all_protection + conditional_protection[key]
            result['protection'][key] += _percent(
                text, rf'Защита от {label}(?: урона)?',
            )
    owners={_clock_source(item,REACTION_PREFIX) for item in equipped_artifacts(character_data)}
    for effect in (health or {}).get('effects') or []:
        special=is_special_effect(effect)
        if not (is_reaction(effect) or special) or effect.get('active',True) is False:continue
        if not special and str(effect.get('source')).rsplit(':',1)[0] not in owners:continue
        try:remaining=float(effect.get('remaining_seconds',effect.get('remaining',0)))
        except (TypeError,ValueError):continue
        if remaining<=0:continue
        stat=effect.get('artifact_stat');value=effect.get('value')
        if type(value) not in (int,float) or not math.isfinite(value):continue
        if stat in {'physical_protection','chemical_protection'}:result['protection'][stat.removesuffix('_protection')]+=value
        elif stat in {'movement_penalty','bleeding_severity','skill_strength'}:result[stat]+=value
    result['radiation_per_movement'] += sum(_stored_radiation(item, limit)
                                            for item, limit in _stored_artifact_entries(character_data))
    return result


def is_reaction(effect):
    return isinstance(effect,dict) and str(effect.get('source') or '').startswith(REACTION_PREFIX)


def damage_reactions(data,damage,damage_type):
    """Запустить известные временные свойства только после фактического урона."""
    if damage<=0 or damage_type!='thermal':return []
    health=data.setdefault('health',{});effects=health.setdefault('effects',[]);created=[]
    for item in equipped_artifacts(data):
        attrs=item.get('attributes') or {};text=f"{attrs.get('positive_effect','')} {attrs.get('negative_effect','')}"
        for match in THERMAL_REACTION.finditer(text):
            stat=REACTION_STATS[match.group(1).casefold()];value=int(match.group(2));rounds=int(match.group(3))
            source=_clock_source(item,REACTION_PREFIX)+':'+stat
            effect={'id':source,'source':source,'type':'custom','name':f"{item.get('name')}: реакция на термический урон",
                'note':f'{match.group(1)} {value:+g} на {rounds} раунда','artifact_stat':stat,'value':value,
                'active':True,'tick':'time_elapsed','time_unit':'second','remaining':rounds*6,'remaining_seconds':rounds*6}
            effects[:]=[old for old in effects if old.get('source')!=source];effects.append(effect);created.append(effect)
    return created


def damage_backlash(data,damage,damage_type):
    """Реакции на исходное внешнее повреждение; периодический расход ОЗ сюда не поступает."""
    if damage<=0:return []
    result=[];seen=set()
    for item in equipped_artifacts(data):
        source=_clock_source(item,REACTION_PREFIX)
        if source in seen:continue
        seen.add(source)
        text=str((item.get('attributes') or {}).get('negative_effect') or '')
        electric=ELECTRIC_BACKLASH.search(text)
        if electric:
            result.append({'artifact':item.get('name'),'source':source,'damage_type':'electric','raw_damage':int(electric.group(1))})
        match=PHYSICAL_BACKLASH.search(text) if damage_type=='physical' else None
        if not match:continue
        roll=random.randint(1,100)
        if roll<=int(match.group(1)):
            result.append({'artifact':item.get('name'),'source':source,'roll':roll,
                'damage_type':'thermal','raw_damage':int(match.group(2))})
    return result


def healing_amount(character_data,amount):
    """Масштабировать только новый прирост ОЗ, не сохранённую силу препарата."""
    value=float(amount)
    if value<=0 or not character_data:return value
    return value*artifact_passive_profile(character_data)['healing_multiplier']


def incoming_thermal_damage(character_data,amount,damage_type):
    from app.services.artifact_special import damage_immunity
    if damage_immunity(character_data,damage_type):return 0
    if damage_type!='thermal' or amount<=0:return amount
    return amount*max(0,100+artifact_passive_profile(character_data)['incoming_thermal_percent'])/100


def radiation_clock_removed(character_data,effect,amount,*,health):
    """Цена только радиации, выведенной этим физическим артефактом."""
    if amount<=0:return 0
    item=next((item for item in _clearing_artifacts(character_data)
        if _clock_source(item)==effect.get('source')),None)
    if not item:return 0
    negative=str((item.get('attributes') or {}).get('negative_effect') or '')
    rate=sum(map(int,re.findall(
        r'За каждую выведенную единицу радиации снижает Общее здоровье на\s*(\d+)',negative,re.IGNORECASE)))
    cost=rate*amount
    health['current']=max(0,float(health.get('current',health.get('max',700)) or 0)-cost)
    return cost


def _clock_source(item,prefix=CLOCK_PREFIX):
    identity=item.get('id') or f"{item.get('templateId')}:{item.get('name')}"
    return prefix+sha256(str(identity).encode('utf-8')).hexdigest()[:24]


def is_radiation_clock(effect):
    return isinstance(effect,dict) and str(effect.get('source') or '').startswith(CLOCK_PREFIX)


def _clearing_artifacts(data):
    return [item for item in equipped_artifacts(data) if CLEAR_RADIATION.search(
        str((item.get('attributes') or {}).get('positive_effect') or ''))]


def is_periodic_clock(effect):
    return isinstance(effect,dict) and str(effect.get('source') or '').startswith(PERIODIC_PREFIX)


def is_artifact_clock(effect):
    return is_radiation_clock(effect) or is_periodic_clock(effect)


def _item_profile(data,item):
    return artifact_passive_profile({'health':data.get('health') or {},'equipment':{'armor':{
        'containers':[{'item':{**item,'category':'artifact'}}]}}})


def _clock_rules(data):
    for item in equipped_artifacts(data):
        if CLEAR_RADIATION.search(str((item.get('attributes') or {}).get('positive_effect') or '')):
            yield item, CLOCK_PREFIX, 60, None
    for item, profile in _periodic_artifacts(data):
        yield item, PERIODIC_PREFIX, 600, {
            'radiation': profile['radiation_per_movement'],
            'health': profile['health_per_movement'],
            'pain': profile['pain_per_movement'],
        }


def _periodic_artifacts(data):
    for item, limit in _equipped_artifact_entries(data):
        profile=_item_profile(data,item)
        if profile['radiation_per_movement'] > 0:
            profile['radiation_per_movement'] = max(0, profile['radiation_per_movement'] - limit)
        if any(profile[key] for key in ('health_per_movement','radiation_per_movement','pain_per_movement')):
            yield item, profile
    for item, limit in _stored_artifact_entries(data):
        radiation = _stored_radiation(item, limit)
        if radiation:
            yield item, {'health_per_movement': 0, 'radiation_per_movement': radiation, 'pain_per_movement': 0}


def needs_clocks(data):
    return bool(next(_clock_rules(data),None) or any(is_artifact_clock(e)
        for e in ((data.get('health') or {}).get('effects') or [])))


def sync_clocks(data,effects=None,*,canonical=None):
    """Артефакты используют существующие игровые часы, независимо от движения."""
    effects=list(effects if effects is not None else (data.get('health') or {}).get('effects') or [])
    previous=((canonical.get('health') or {}).get('effects') or []) if canonical is not None else effects
    old={e['source']:e for e in previous if is_artifact_clock(e)}
    result=[deepcopy(e) for e in effects if not is_artifact_clock(e)]
    seen=set()
    for item, prefix, interval, periodic in _clock_rules(data):
        source=_clock_source(item,prefix)
        if source in seen:continue
        seen.add(source)
        state=old.get(source) or {}
        try:seconds=float(state.get('remaining_seconds',float(state.get('remaining',interval/60))*60))
        except (TypeError,ValueError):seconds=interval
        seconds=max(.001,min(interval,seconds)) if math.isfinite(seconds) else interval
        minute=prefix==CLOCK_PREFIX
        result.append({'id':source,'source':source,'type':'delayed_adjustment',
            'artifact_name': item.get('name') or 'Артефакт',
            **({'artifact_periodic': periodic} if periodic is not None else {}),
            'name':(item.get('name') or 'Артефакт')+(': вывод радиации каждую минуту' if minute else ': свойства каждые 10 минут'),
            'note':('Пока артефакт надет, раз в минуту выводит всю радиацию. Потеря общих ОЗ начисляется только за радиацию, выведенную этим артефактом.'
                if minute else 'Свойства «за перемещение» срабатывают раз в 10 минут игрового времени. Отдельные шаги не вызывают срабатывания.'),
            'active':True,'time_unit':'minute','tick':'time_elapsed','remaining':interval//60,'remaining_seconds':seconds,
            'onExpire':[{'field':'radiation','delta':0,'min':0,'max':0}] if minute else []})
    return result


def apply_periodic_clock(data,effect,*,health):
    for item, profile in _periodic_artifacts(data):
        if _clock_source(item, PERIODIC_PREFIX) == effect.get('source'):
            _apply_movement_profile(data, health, profile)
            return


def preserve(current,incoming):
    from app.services.artifact_special import preserve as preserve_special
    from app.services.exceptions import ValidationError

    def worn_storage(data):
        return Counter(str(item.get('id') or item.get('templateId') or item.get('name'))
                       for item in _armor_container_items(data or {}) if artifact_container_kind(item) == 'storage')

    if worn_storage(incoming) - worn_storage(current):
        raise ValidationError('Контейнер хранения нельзя закрепить на броне')
    preserve_special(current,incoming)
    canonical=((current or {}).get('health') or {}).get('effects') or []
    incoming_effects=((incoming or {}).get('health') or {}).get('effects') or []
    if not needs_clocks(incoming) and not any(is_reaction(e) for e in [*canonical,*incoming_effects]):return
    health=incoming.setdefault('health',{})
    health['effects']=sync_clocks(incoming,canonical=current or {})
    owners={_clock_source(item,REACTION_PREFIX) for item in equipped_artifacts(incoming)}
    health['effects']=[e for e in health['effects'] if not is_reaction(e)]+[
        deepcopy(e) for e in canonical if is_reaction(e) and str(e['source']).rsplit(':',1)[0] in owners]


def apply_artifact_world_movement(character_data,*,artifact=None,health=None):
    """Одно срабатывание свойств «за перемещение»: каждые десять игровых минут."""
    profile = _item_profile(character_data,artifact) if artifact is not None else artifact_passive_profile(character_data)
    health = health if health is not None else character_data.setdefault('health', {})
    return _apply_movement_profile(character_data, health, profile)


def _apply_movement_profile(character_data, health, profile):
    before = {
        key: health.get(key)
        for key in ('current', 'radiation', 'painLevel')
    }
    health_delta = profile['health_per_movement']
    if health_delta>0:health_delta=healing_amount(character_data,health_delta)
    if health_delta:
        maximum = max(0, float(health.get('max') or health.get('maximum') or 700))
        health['current'] = min(
            maximum,
            max(0, float(health.get('current') or 0) + health_delta),
        )
    radiation_delta = profile['radiation_per_movement']
    if radiation_delta:
        health['radiation'] = min(
            100,
            max(0, float(health.get('radiation') or 0) + radiation_delta),
        )
    pain_delta = profile['pain_per_movement']
    if pain_delta:
        from app.services.effects import apply_effect_to_health
        apply_effect_to_health(health,{'type':'pain','value':pain_delta,'source':'artifact_movement'},character_data=character_data)
    after = {key: health.get(key) for key in before}
    return {
        'changed': before != after,
        'before': before,
        'after': after,
        'health_delta': health_delta,
        'radiation_delta': radiation_delta,
        'pain_delta': pain_delta,
    }
