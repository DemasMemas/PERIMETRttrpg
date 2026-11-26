// Рекомендации не заменяют серверную проверку применения и согласие пациента.
export function medicalConsumableProfile(item, template) {
    const own = item?.attributes?.consumable || {};
    const canonical = Number(item?.templateId) >= 1_000_000 ? {} : template?.attributes?.consumable || {};
    return {
        ...own, ...canonical,
        direct: { ...(own.direct || {}), ...(canonical.direct || {}) },
        section: (Number(item?.templateId) >= 1_000_000 ? item?.subcategory || item?.attributes?.section : null)
            || template?.subcategory || template?.attributes?.section
            || item?.subcategory || item?.attributes?.section || 'Прочие расходники',
    };
}

export function medicalConsumableNeedsApplication(direct) {
    return Boolean(direct.applications?.length || direct.wound_treatment
        || direct.catastrophic_limb_surgery || direct.special_limb_treatment
        || direct.fracture_splint || direct.cure_fracture || direct.target_body_part
        || direct.restore_limb_health || direct.temporary_limb_health_minutes
        || direct.temporary_limb_health_turns);
}

export function medicalConsumableReasons(entry, patientData, inCombat = false) {
    if (!patientData?.health) return [];
    const health = patientData.health;
    const profile = entry.medicalProfile;
    const direct = profile.direct || {};
    const effects = (health.effects || []).filter(effect => effect && effect.active !== false);
    const reasons = [];
    if (direct.requires_shock && !effects.some(effect => ['shock', 'unconsciousness'].includes(effect.type))) return reasons;
    if (medicalConsumableNeedsApplication(direct)) {
        if (!entry.medicalApplicationMatches) return reasons;
        if (direct.special_limb_treatment && !effects.some(effect =>
            ['fracture', 'fracture_unfixed', 'mangled_limb', 'amputation', 'organ_loss', 'necrosis'].includes(effect.type))
            && !Object.values(health.zones || {}).some(zone => Number(zone?.current) < Number(zone?.max))) return reasons;
        if (direct.applications?.length) reasons.push('Кровотечение');
        else if (direct.wound_treatment) reasons.push('Необработанная рана');
        else reasons.push('Травма');
    }
    const reductions = [
        ['psy_delta', 'psyState', 'Пси-состояние'],
        ['pain_delta', 'painLevel', 'Боль'],
        ['radiation_delta', 'radiation', 'Радиация'],
        ['infection_delta', 'infection', 'Инфекция'],
        ['intoxication_delta', 'intoxication', 'Опьянение'],
        ['exhaustion_delta', 'exhaustion', 'Истощение'],
        ['stress_delta', 'stress', 'Стресс'],
        [inCombat ? 'stress_in_combat_delta' : 'stress_safe_delta', 'stress', 'Стресс'],
    ];
    for (const [key, field, label] of reductions) {
        if (Number(direct[key]) < 0 && Number(health[field]) > 0) reasons.push(label);
    }
    const conditionLabels = Object.fromEntries(reductions.map(([, field, label]) => [field, label]));
    const inspectEffect = effect => {
        if (!effect || effect.active === false || effect.source === 'direct') return;
        for (const adjustment of effect.adjustments || []) {
            if (Number(adjustment.delta) < 0 && Number(health[adjustment.field]) > 0
                && conditionLabels[adjustment.field]) reasons.push(conditionLabels[adjustment.field]);
        }
        if (effect.type === 'analgesia' && Number(effect.value) > 0 && Number(health.painLevel) > 0) reasons.push('Боль');
        if (['heal', 'regeneration'].includes(effect.type) && Number(effect.value) > 0
            && Number(health.current) < Number(health.max)) reasons.push('Потеря здоровья');
        for (const activated of effect.activate_effects || []) inspectEffect(activated);
    };
    for (const effect of profile.effects || []) inspectEffect(effect);
    if (direct.requires_shock) reasons.push('Болевой шок');
    if (Number(direct.pain_block_turns) > 0 && Number(health.painLevel) > 0) reasons.push('Боль');
    if (Number(direct.stress_block_turns) > 0 && Number(health.stress) > 0) reasons.push('Стресс');
    if ((Number(direct.hp) > 0 || Number(direct.hp_per_turn) > 0)
        && Number(health.current) < Number(health.max)) reasons.push('Потеря здоровья');
    const bloodStage = String(health.blood || health.bloodStage || 'normal');
    if (bloodStage !== 'normal' && (Number(direct.blood_stage_delta) < 0
        || (profile.effects || []).some(effect => effect?.type === 'blood_recovery' && Number(effect.value) > 0))) {
        reasons.push('Кровопотеря');
    }
    const statuses = new Set([...(health.statuses || []).map(status => typeof status === 'string' ? status : status?.type),
        ...effects.map(effect => effect.type)]);
    for (const status of profile.status_removals || []) {
        const type = typeof status === 'string' ? status : status?.type;
        if (type && statuses.has(type)) reasons.push('Снятие состояния');
    }
    return [...new Set(reasons)];
}

export function buildMedicalConsumableGroups(entries, patientData, inCombat = false) {
    const categories = new Map();
    const suitable = [];
    for (const entry of entries) {
        if (!(entry.availableUses > 0) || Number(entry.item?.quantity ?? 1) <= 0) continue;
        const reasons = medicalConsumableReasons(entry, patientData, inCombat);
        if (reasons.length) suitable.push({ ...entry, medicalReasons: reasons });
        const section = entry.medicalProfile.section;
        if (!categories.has(section)) categories.set(section, []);
        categories.get(section).push(entry);
    }
    return [
        { label: 'Подходит для травм', recommended: true, entries: suitable },
        ...[...categories].sort(([a], [b]) => a.localeCompare(b, 'ru'))
            .map(([label, items]) => ({ label, entries: items })),
    ];
}
