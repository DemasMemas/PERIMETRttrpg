"""Прекращение действия препаратов без исполнения их отложенных последствий."""
from uuid import uuid4


def is_medication(effect):
    if not isinstance(effect, dict):
        return False
    if effect.get('type') in {'amputation', 'organ_loss', 'mangled_limb', 'death',
                             'fracture', 'fracture_fixed', 'fracture_unfixed', 'fracture_sequela'}:
        return False
    return bool(effect.get('medication_clock') or str(effect.get('source') or '').startswith('consumable-template:'))


def activate_inhibitor(health, source, medication_effects=None):
    from app.services.effects import normalize_effect_list, sync_health_derived_statuses, _to_float
    from app.services.health import restore_organ_health

    effects = normalize_effect_list(health.get('effects') or [])
    medications = [effect for effect in normalize_effect_list(medication_effects or effects) if is_medication(effect)]
    for effect in medications:
        if effect['type'] == 'temporary_organ_health':
            restore_organ_health(health)
        if effect['type'] == 'temporary_limb_restoration' and effect.get('restore_on_expire', True):
            zone = (health.get('zones') or {}).get(effect.get('area'))
            if isinstance(zone, dict):
                zone['current'] = min(_to_float(zone.get('current'),0), _to_float(effect.get('previous_health'),0))
        maximum_return = sum(_to_float(change.get('delta'),0)
            for change in effect.get('onExpire', effect.get('on_expire', []))
            if change.get('field') == 'max')
        if maximum_return:
            # Снимается временный бонус, но не исполняется вредное последействие.
            temporary_return = _to_float(effect.get('temporary_health_return'),0)
            health['max'] = max(1, _to_float(health.get('max'),700) + maximum_return)
            health['current'] = min(health['max'], max(0, _to_float(health.get('current'),0) - temporary_return))

    health['effects'] = [effect for effect in effects
        if not is_medication(effect) and not str(effect['type']).startswith('bleeding')]
    health['exhaustion'] = 0
    meta = health.setdefault('combatMeta', {})
    for key in ('consumableModifiers', 'bleedingModifiers'):
        meta[key] = [modifier for modifier in meta.get(key, []) if not is_medication(modifier)]
    for key in ('painBlockTurns', 'stressBlockTurns', 'addictionBlockHours', 'sleepBlockHours',
                'willShockBonus', 'willShockAdvantage', 'blockedPain', 'addictionBlockedUntilMinute'):
        meta.pop(key, None)
    meta['medicationCancelRevision'] = int(meta.get('medicationCancelRevision', 0)) + 1
    health['effects'].append({'id': uuid4().hex, 'type': 'sleep', 'name': 'Сон под Ингибитором',
        'source': source, 'remaining': 60, 'tick': 'time_elapsed', 'time_unit': 'minute',
        'remaining_seconds': 3600, 'medication_clock': True, 'active': True,
        'emission_protection': True})
    sync_health_derived_statuses(health)
