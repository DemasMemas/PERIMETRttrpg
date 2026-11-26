import { effectSummary, effectDurationLabel, effectConsequences, delayedPainRelief, getEffectTypeOptions } from './effects.js';
import { profileFieldLabel } from './consumableProfileEditor.js';
import {gasMaskRepairState,gasMaskRepairUnavailable} from './repairPresentation.js';
import {percentFieldLabel, toPercentInput} from './itemFieldUnits.js';

const labels = {
    damage:'Урон', accuracy:'Точность', penetration:'Бронепробитие', armor_piercing:'Бронепробитие',
    range:'Дальность', ergonomics:'Эргономика', caliber:'Калибр', capacity:'Вместимость',
    max_durability:'Максимальная прочность', movement_penalty:'Штраф перемещения',
    accuracy_penalty:'Штраф точности', ergonomics_penalty:'Штраф эргономики',
    charisma_bonus:'Бонус Харизмы',
    noise:'Шум', required_strength:'Требуемая Сила', deafeningCoef:'Коэффициент оглушения',
    min_strength:'Требуемая Сила', magazine_size:'Ёмкость магазина',
    armor_class:'Класс брони', protection_class:'Класс защиты',
    strength:'Сила', agility:'Ловкость', will:'Воля', psy_defense:'Пси-защита',
    movement_points:'ОП', action_points:'ОД',
    noise_absorption:'Поглощение шума', blindnessResistance:'Защита от ослепления',
    deafening_coef:'Коэффициент оглушения', awareness_bonus:'Бонус слуховой Внимательности',
    flash_protection:'Коэффициент ослепления', eye_physical_protection:'Физическая защита глаз',
    patient_infection_multiplier:'Риск заражения пациента',melee_strength_learning_multiplier:'Опыт Силы в ближнем бою',
    limit:'Вместимость рюкзака', access_action_points:'Доступ к содержимому, ОД',
    weight_reduction:'Снижение штрафа нагрузки', total_capacity:'Объём разгрузки',
    radiation_limit:'Допустимая радиация артефакта',
};
const protectionLabels = {physical:'Физическая',chemical:'Химическая',thermal:'Термическая',
    electric:'Электрическая',radiation:'Радиационная',psy:'Пси'};
const statLabels = {weight:'Штраф веса'};
const consumableRuleLabels = {med_bonus:'Бонус медикамента', weight_delta:'Штраф веса',movement_points_delta:'Штраф перемещения'};
const compact = text => String(text || '').replace(/\s+/g, ' ').trim();
const key = text => compact(text).toLocaleLowerCase('ru').replace(/[−–—]/g,'-').replace(/[\s.,:;•%()]/g, '');
const displayNumber = value => typeof value === 'number' && Number.isFinite(value) ? Number(value.toFixed(2)) : value;
const percent = value => `${Math.abs(Number(value)) <= 1 ? displayNumber(Number(value) * 100) : displayNumber(value)}%`;
const readable = value => typeof value === 'string' && !/^[a-z][a-z0-9_:.-]*$/.test(value);
const concepts = {
    hp:'(?:хп|оз|здоров)', pain_delta:'бол', stress_delta:'стресс', exhaustion_delta:'истощ',
    radiation_delta:'радиац', intoxication_delta:'опьян', infection_delta:'заражен',
    strength_delta:'сил', agility_delta:'ловк', accuracy_delta:'точност', will_delta:'вол',
    psy_delta:'пси-состояни', psy_defense_delta:'пси-защит', action_points_delta:'(?:од|очк[а-яё]* действи)',
    movement_points_delta:'(?:оп|(?:штраф\\s+)?перемещени)', weight_delta:'штраф (?:нагрузки|веса)',
    med_bonus:'бонус (?:медикамента|медицины)', nutrition:'питани',
};
const subcategories={scope:'Прицел',barrel:'Ствол',handguard:'Цевьё',filter:'Фильтр',nvg:'ПНВ',battery:'Батарея'};
const categoryGroups = {
    weapon:'Оружие', melee_weapon:'Оружие', armor:'Броня', helmet:'Броня', gas_mask:'Броня',
    ammo:'Патроны', magazine:'Магазины', grenade:'Гранаты', weapon_module:'Оружейные модули',
    mask:'Маски', visor:'Забрала', armor_plate:'Бронеплиты', gas_mask_module:'Фильтры противогазов',
    exoskeleton_module:'Модули экзоскелета', backpack:'Рюкзаки', vest:'Разгрузки', belt:'Пояса',
    pouch:'Подсумки', container:'Контейнеры', device:'Приборы', detector:'Приборы',
    headphones:'Наушники', glasses:'Очки', gloves:'Перчатки', jewelry:'Бижутерия',
    artifact:'Артефакты', mutant_part:'Части мутантов', tool:'Инструменты', crafting_material:'Материалы', books:'Книги',
    food:'Продукты', misc:'Прочее', other:'Прочее',
};

export function itemCategoryLabel(template = {}, item = {}) {
    const category = item.category || template.category;
    const attrs = {...template.attributes, ...item.attributes};
    const tier = [item.itemClass, item.item_class, item.attributes?.item_class, template.itemClass, template.item_class,
        attrs.item_class, attrs.purchase_category, attrs.import_tier,
        category === 'weapon' ? attrs.weapon_class : undefined,
        category === 'artifact' ? attrs.artifact_class : undefined]
        .map(value => compact(value == null ? '' : String(value))).find(Boolean) || '';
    // В старых шаблонах экзоскелет мог быть записан с классом «Н».
    if (category === 'armor' && (item.isExoskeleton || attrs.is_exoskeleton
        || [tier, item.subcategory, template.subcategory].some(value => /^экзоскелет$/i.test(value || '')))) {
        return 'Броня · Экзоскелет';
    }
    if (category === 'armor_plate') {
        const grade = tier.match(/^(?:бронеплиты )?([123н])$/iu);
        if (grade) return `Броня ${grade[1].toUpperCase()}`;
    }
    if (/^[а-яё]+(?:[ -][а-яё]+)* [123нхx]$/i.test(tier)) return tier;
    if (category === 'misc' && tier === 'Части мутантов') return tier;
    if (category === 'artifact' && /^trash$/i.test(tier)) return 'Артефакты · Мусорный класс';
    const product = /^(?:продукты|еда)$/i.test(tier)
        || [item.subcategory, template.subcategory, attrs.section].some(value => /^(?:продукты|еда)$/i.test(value || ''));
    const graded = /^[123нхx]$/i.test(tier);
    const group = category === 'consumable'
        ? (product ? 'Продукты' : graded ? 'Медицина' : 'Расходники')
        : (categoryGroups[category] || template.categoryDisplay || 'Прочее');
    return !product && graded ? `${group} ${tier.toUpperCase()}` : group;
}

export function isBattery(item = {}) {
    return item.subcategory === 'battery' || item.attributes?.rechargeable_battery === true
        || item.slotType === 'exoskeleton_battery' || item.attributes?.slot_type === 'exoskeleton_battery'
        || /^(батарейки|аккумуляторная батарея)$/i.test(String(item.name || '').trim());
}

export function batteryChargeLabel(item = {}) {
    if (!isBattery(item)) return '';
    const attrs = item.attributes || {};
    const exoskeleton = item.slotType === 'exoskeleton_battery' || attrs.slot_type === 'exoskeleton_battery';
    const rechargeable = attrs.rechargeable_battery === true || /^аккумуляторная батарея$/i.test(String(item.name || '').trim());
    const raw = exoskeleton ? 100 * Number(attrs.remaining_days ?? 0) / Number(attrs.charge_days ?? 1)
        : rechargeable ? Number(attrs.charge_percent ?? 100) : Number(attrs.power ?? attrs.charge_percent ?? 100);
    const charge = Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : 0;
    return `Заряд${Number(item.quantity ?? 1) > 1 ? ' каждой' : ''}: ${charge.toLocaleString('ru', {maximumFractionDigits: 2})}%`;
}

export function itemPowerWarning(item) {
    if (!item) return '';
    if (item.electronicsState?.burned) return 'Сгорел';
    const empty = value => value != null && value !== '' && Number(value) <= 0;
    if (item.glowState?.activated && empty(item.glowState.remaining_seconds)) return 'Свечение погасло';
    if (item.attributes?.rechargeable_battery && empty(item.attributes.charge_percent)) return 'Разряжена';
    if ((item.slotType === 'exoskeleton_battery' || item.attributes?.slot_type === 'exoskeleton_battery')
        && empty(item.attributes?.remaining_days)) return 'Разряжен';
    if ([item.lightPower?.uses_left, item.pdaState?.charge_percent, item.deviceState?.remaining_seconds].some(empty)
        || (['device', 'detector'].includes(item.category) && empty(item.attributes?.power))) return 'Разряжен';
    return '';
}
function normalizedRuleText(description) {
    return description.toLowerCase().replace(/[−–—]/g, '-').replace(/(\d),(\d)/g, '$1.$2')
        .replace(/([+-]?\d+)\s*\/\s*(\d+)/g, (text,a,b) => Number(b) ? String(Number(a)/Number(b)) : text);
}
function rulePattern(field, value) {
    const concept = concepts[field];
    if (!concept || !Number.isFinite(Number(value))) return null;
    const number = String(Math.abs(Number(value))).replace('.', '\\.');
    const sign = Number(value) < 0 ? '-' : '\\+';
    const exactNumber = `${number}(?!\\d|\\.\\d)`;
    const subject = `(?:уров[а-яё]*\\s+)?${concept}[а-яё]*`;
    const amount = `${sign}\\s*${exactNumber}`;
    const verb = Number(value) < 0 ? '(?:снижает|уменьшает|снимает|облегчение)' : '(?:повышает|увеличивает|усиливает)';
    return new RegExp(`(?:${amount}\\s*(?:к\\s+)?${subject}%?|${subject}\\s*[:=]?\\s*${amount}%?|${verb}\\s+${subject}\\s+на\\s+${exactNumber}(?:\\s+уров[а-яё]*)?)`, 'giu');
}
function describedRule(description, field, value) {
    const text = normalizedRuleText(description);
    if (rulePattern(field,value)?.test(text)) return true;
    if (field === 'clear_breathless') return /(?:снимает|убирает) одышку/i.test(text);
    if (field === 'rest_heal_multiplier' && Number(value) === 2) return /следующ[а-яё]+ отдых восстановит вдвое больше здоровья/i.test(text);
    if (field === 'use_limit') return new RegExp(`лимит\\s*${Number(value)}(?:\\s|[.!?,]|$)`, 'i').test(text);
    if (field === 'requires_infusion_tool') return /(?:нужн[аыо]|требуется)[^.!?]*капельниц/i.test(text);
    if (field === 'blood_compatibility_required') return /совместим[а-яё]+ групп[а-яё]+ крови/i.test(text);
    if (field === 'requires_gas_mask') return /(?:требуется|нужен) противогаз|защита противогаза не работает/i.test(text);
    if (field === 'filter_charges') return new RegExp(`(?:имеет|содержит) ${Number(value)} заряд[а-яё]*`, 'i').test(text);
    if (field === 'filter_install_action_points') return new RegExp(`замена фильтра в бою\\s*[-:]?\\s*${Number(value)} од`, 'i').test(text);
    const amount = String(Math.abs(Number(value))).replace('.', '\\.');
    const number = `${amount}(?!\\d|\\.\\d)`;
    const patterns = {
        requires_fire:'для использования (?:нужен|необходим) источник огня',
        stop_all_bleeding:'останавливает все кровотечения',
        wound_treatment:'рана считается обработанной|на ране она считается обработанной',
        external_use_only:'не предназначен для внутреннего использования',
        tourniquet:'до снятия жгута', limb_only:'нельзя накладывать куда-то кроме рук и ног',
        blood_type_test:'определяет[^.!?]*группу крови', blood_collection:'выкачивает кровь',
        blood_packet:'снижает стадию кровопотери каждый раунд', not_consumed:'не (?:тратится|расходуется)',
        fracture_splint:'используется при лечении переломов', cure_fracture:'излечивает перелом',
        close_area_bleeding:'закрывает все кровотечения в конечности', head_lethal:'при использовании на голове убивает',
        restore_missing_part:'восстанавливает (?:часть тела|утерянный орган)',
        restore_full_body_part:'имеет полное здоровье',
        suppress_limb_trauma:'убирает эффект выбитой конечности и перелома',
        affects_all_limbs:'убирает эффект выбитой конечности и перелома',
        satisfy_sleep:'закрывает действие сна', satisfy_water:'закрывает действие попить',
        deafness:'лишает слуха', stress_advantage:'(?:имеете|даёт) преимущество[^.!?]*(?:стресс|проявлен)',
        temperature_delta:`${Number(value)<0?'понижает':'повышает'} температуру(?: тела)? на ${number} градус`,
        infection_delta:`(?:снимает ${number}% прогресса заражения|уменьшает прогресс заражения крови на ${number} процентных пунктов)`,
        infection_block_chance:`с ${number}% шансом`, infection_block_days:`блокирует его развитие на ${number} д`,
        bleeding_modifier_delta:`снижает тяжесть кровотечений на ${number}`,
        minimum_limb_health:`останется хотя бы ${number}`,
        temporary_limb_health_moves:`на ${number} перемещени`,
        temporary_limb_health_minutes:`на ${number} минут`,
        delayed_limb_treatment_minutes:`срабатывает через ${number} минут`,
        fracture_duration_turns:`на ${number} раунд`, temporary_limb_health_turns:`на ${number} раунд`,
        fracture_restore_health:`у неё будет ${number} здоров`, restore_limb_health:`(?:она имеет|имеет) ${number} здоров`,
        invalid_limb_damage:`при использовании на конечности без перелома -${number} здоров`,
        action_points_cost:`(?:время использования\\s*-\\s*|используется за )${number} од`,
        stress_in_combat_delta:`снижает стресс на ${number} уров[а-яё]*, если вы находитесь в бою`,
        stress_safe_delta:`на ${number} уров[а-яё]*, если вы в безопасности`,
        stress_attack_block_chance:`повышение стресса блокируется с вероятностью ${number}%`,
        organ_toughness_multiplier:`увеличивает живучесть органов на ${String((Number(value)-1)*100).replace('.', '\\.')}%`,
        hp_max_delta:Number(value)>0?`здоровье и максимальное здоровье на ${number}`:null,
        hp:Number(value)>0?`здоровье и максимальное здоровье на ${number}`:null,
        post_duration_hp_delta:`на [а-яё]+ ход[^.!?]*-${number} здоров`,
        post_duration_exhaustion_delta:`на [а-яё]+ ход[^.!?]*\\+${number} уров[а-яё]* истощения`,
        post_duration_pain_delta:`на [а-яё]+ ход[^.!?]*усиливает боль на ${number}`,
        vision_awareness_bonus:`\\+${number} к проверкам зрительной внимательности`,
        pain_block_turns:`на ${number} ход[а-яё]* блокирует новую боль`,
        stress_block_turns:`на ${number} ход[а-яё]* блокирует новую боль и стресс`,
        blocked_pain_return_fraction:Number(value)===1?'возвращает всю заблокированную боль'
            :Number(value)===.5?'возвращает половину заблокированной боли':null,
        exhaustion_on_expire:`после окончания действия[^.!?]*добавляет ${number} истощение`,
        withdrawal_check_difficulty_reduction:`проверки уменьшения времени ломки имеют сл на ${number} ниже`,
        withdrawal_support_delay_minutes:`срабатывает через ${number} минут`,
        withdrawal_support_duration_minutes:Number(value)===60?'действует 1 час':`действует ${number} минут`,
        blood_stage_delta:`повышает стадию кровопотери[^.!?]*на ${number}`,
        will_shock_bonus:`\\+${number} к броскам воли на выход из болевого шока`,
        will_shock_advantage:'преимущество на броски воли на выход из болевого шока',
        strength_delta:`сила и ловкость \\+${number}`,
        exhaustion_if_no_water:`при отсутствии воды \\+${number} уров[а-яё]* истощения`,
        addiction_block_hours:Number(value)===24?'блокирует появление зависимостей в течение суток':null,
    };
    return patterns[field] ? new RegExp(patterns[field], 'i').test(text) : false;
}
function describedDuration(description, value, tick) {
    const amount=String(Number(value)).replace('.', '\\.');
    const unit=tick==='movement_end'?'(?:перемещени|передвижени)[а-яё]*'
        :tick==='time_elapsed'?'минут[а-яё]*':'ход[а-яё]*';
    return new RegExp(`(?:действует|действия|работает|в течение|на) ${amount} ${unit}(?![а-яё])`, 'i')
        .test(normalizedRuleText(description));
}
function describedPeriodic(description,effect) {
    if (describedRegeneration(description,effect)) return true;
    if (effect.type==='radiation_filter' && !effect.note && !effect.adjustments?.length
        && !effect.onExpire && !effect.on_expire && !effect.activate_effects?.length) {
        const fullDay=effect.tick==='movement_end' && Number(effect.max_hours)===24
            || effect.tick==='time_elapsed' && effect.time_unit==='hour' && Number(effect.remaining)===24;
        const capacity=Number(effect.capacity),pct=Number(effect.value);
        return fullDay && new RegExp(`(?:-${pct}% радиации за перемещение, до ${capacity} радиации, до 1 суток|блокирует ${pct}% получаемой при перемещении радиации: до ${capacity} единиц суммарно, не дольше суток)`, 'i').test(normalizedRuleText(description));
    }
    if (effect.type==='stimulant_crash' && !effect.note && !effect.adjustments?.length
        && effect.on_expire?.length===1 && effect.on_expire[0].field==='current'
        && Number(effect.on_expire[0].delta)===-50 && effect.activate_effects?.length===1
        && effect.activate_effects[0].type==='sleep' && Number(effect.activate_effects[0].remaining)===1
        && effect.activate_effects[0].tick==='hour_start') {
        return effect.tick==='turn_end' && describedDuration(description,effect.remaining,effect.tick)
            && /на [а-яё]+ ход -50 здоровья, состояние "сна" на 1 час/i.test(normalizedRuleText(description));
    }
    if (effect.note || effect.onExpire || effect.on_expire || effect.activate_effects?.length
        || !Number(effect.remaining)) return false;
    const text=normalizedRuleText(description);
    const dose=String(Math.abs(Number(effect.value))).replace('.', '\\.');
    const duration=describedDuration(text,effect.remaining,effect.tick);
    if (effect.type==='radiation_treatment' && duration && !effect.adjustments?.length) {
        return new RegExp(`(?:-${dose} радиации|снимает ${dose} радиации)`, 'i').test(text);
    }
    if (effect.type==='blood_recovery' && Number(effect.value)===1 && duration && !effect.adjustments?.length) {
        return /(?:уменьшает|снижает) стадию кровопотери каждый раунд/i.test(text);
    }
    if (['blood_loss_freeze','bleeding_prevention','infection_growth_block'].includes(effect.type)
        && Number(effect.value)===1 && !effect.adjustments?.length) {
        if (effect.type==='blood_loss_freeze') return duration && /останавливает ухудшение стадий кровопотери/.test(text);
        if (effect.type==='bleeding_prevention') return duration && /блокирует появление новых кровотечений/.test(text);
        return effect.tick==='day_start' && new RegExp(`блокирует его развитие на ${Number(effect.remaining)} д`, 'i').test(text);
    }
    if (effect.type==='delayed_adjustment' && effect.tick==='time_elapsed' && effect.time_unit==='minute'
        && effect.adjustments?.length===1 && effect.adjustments[0].field==='stress') {
        const n=-Number(effect.adjustments[0].delta);
        return n>0 && new RegExp(`снижает уров[а-яё]* стресса на ${n} через ${Number(effect.remaining)} минут`, 'i').test(text);
    }
    if (effect.type==='deferred_adjustment' && effect.trigger==='next_day' && effect.adjustments?.length===1
        && effect.adjustments[0].field==='exhaustion') {
        return new RegExp(`\\+${String(Number(effect.adjustments[0].delta)).replace('.', '\\.')} уров[а-яё]* истощения на следующие сутки`, 'i').test(text);
    }
    if (effect.type==='periodic_adjustment' && effect.tick==='turn_end' && effect.adjustments?.length===1) {
        const change=effect.adjustments[0],n=String(Number(change.delta)).replace('.', '\\.');
        const concept={intoxication:'опьянения',exhaustion:'истощению'}[change.field];
        if (!concept) return false;
        return duration && /каждый ход/i.test(text) && new RegExp(`добавляет ${n} ${concept}`, 'i').test(text)
            || new RegExp(`в первые ${Number(effect.remaining)} хода добавляет по ${n} ${concept}`, 'i').test(text);
    }
    return effect.type==='deafness' && Number(effect.value)===100 && !effect.adjustments?.length
        && duration && /лишает слуха/i.test(text);
}
function periodicDescriptionCovered(description,effects) {
    const text=normalizedRuleText(description).replace(/[.!?]+$/, '').trim();
    return effects.some(effect=>{
        if (effect.note || effect.onExpire || effect.on_expire) return false;
        const field=effect.type==='radiation_treatment'?['radiation_delta',-Math.abs(Number(effect.value))]
            :effect.type==='analgesia'?['pain_delta',-Number(effect.value)]
            :effect.type==='periodic_adjustment' && effect.adjustments?.length===1
                ?[{painLevel:'pain_delta',temperature:'temperature_delta'}[effect.adjustments[0].field],effect.adjustments[0].delta]:null;
        if (!field?.[0] || !['turn_end','round_end'].includes(effect.tick)) return false;
        if (numericDescriptionCovered(text,{[field[0]]:field[1]})) return true;
        if (field[0]==='temperature_delta' && describedRule(text,field[0],field[1])
            && /^(?:понижает|повышает) температуру(?: тела)? на [\d.]+ градус[а-яё]*$/i.test(text)) return true;
        return new RegExp(`^(?:действует|работает|время работы) ${Number(effect.remaining)} ход[а-яё]*$`, 'i').test(text);
    });
}
function describedRegeneration(description, effect) {
    if (effect?.type !== 'regeneration' || effect.tick !== 'turn_end' || !effect.remaining || !effect.value
        || effect.note || effect.adjustments?.length || effect.onExpire || effect.on_expire) return false;
    const text = normalizedRuleText(description);
    const amount = new RegExp(`восстанавливает ${Number(effect.value)} (?:оз|хп|здоровья)`, 'i');
    const duration = new RegExp(`в течение ${Number(effect.remaining)} ход[а-яё]*`, 'i');
    return text.split(/(?<=[.!?])\s+/).some(part => amount.test(part) && duration.test(part) && /каждый ход/i.test(part));
}
function numericDescriptionCovered(description, direct) {
    let rest = normalizedRuleText(description);
    for (const [field,value] of Object.entries(direct || {})) {
        const pattern = rulePattern(field,value);
        if (pattern) rest = rest.replace(pattern,'');
    }
    if (direct?.uses) rest = rest.replace(new RegExp(`\\b${Number(direct.uses)}\\s*использован[а-яё]*`, 'giu'),'');
    if (direct?.satisfy_food && direct.satisfy_water) {
        rest = rest.replace(/^\s*считается\s+и\s+едой\s+и\s+водой(?=[\s.!?]*$)/i, '');
    }
    if (Number(direct?.requires_water_fraction) > 0) {
        rest = rest.replace(/^\s*для использования (?:нужн[аыо]|требуется) (\d+(?:\.\d+)?) бутылки воды( или 1 порция любого алкоголя)?(?=[\s.!?]*$)/i,
            (text, fraction, alternative) => Number(fraction) === Number(direct.requires_water_fraction)
                && (!alternative || direct.water_or_alcohol) ? '' : text);
    }
    return description && !rest.replace(/[\s.,;:]/g,'');
}
function repeatsDirectEffect(effect,direct) {
    const field = {healing:'hp',pain:'pain_delta',stress:'stress_delta',radiation:'radiation_delta',
        intoxication:'intoxication_delta',exhaustion:'exhaustion_delta'}[effect?.type];
    return field && direct?.[field] != null && Number(direct[field]) === Number(effect.value)
        && (effect.tick || 'manual') === 'manual' && effect.remaining == null
        && !effect.note && !effect.onExpire && !effect.on_expire && !effect.adjustments;
}

function delayedDescriptionCovered(description, effects) {
    const text = normalizedRuleText(description).replace(/[.!?]+$/, '').trim();
    return effects.some(effect => {
        if (effect?.type !== 'delayed_treatment') return false;
        const turns = n => Number(n) === 1 ? '(?:1 ход|ход)' : `${Number(n)} ход[а-яё]*`;
        const matches = pattern => new RegExp(`^(?:${pattern})$`, 'i').test(text);
        if (effect.tick === 'turn_end' && matches(`(?:срабатывает|начинает действовать) через ${turns(effect.remaining)}`)) return true;
        const analgesia = delayedPainRelief(effect) || (effect.activate_effects || []).find(entry => entry.type === 'analgesia');
        if (analgesia?.tick === 'turn_end' && matches(`время работы ${turns(analgesia.remaining)}`)) return true;
        return (effect.adjustments || []).some(adjustment => {
            const amount = String(Math.abs(Number(adjustment.delta))).replace('.', '\\.');
            if (adjustment.field === 'temperature' && Number(adjustment.delta) > 0) {
                return matches(`повышает температуру(?: тела)? на ${amount} градус[а-яё]*`);
            }
            if (!(Number(adjustment.delta) < 0)) return false;
            if (adjustment.field === 'painLevel' && Number(analgesia?.value) === -Number(adjustment.delta)) {
                return matches(`облегчение боли (?:на )?${amount} уров[а-яё]*`);
            }
            if (adjustment.field === 'temperature') return matches(`понижает температуру(?: тела)? на ${amount} градус[а-яё]*`);
            if (adjustment.field === 'infection') return matches(`убирает прогресс заражения крови на ${amount}%`);
            const field = {stress:'stress_delta', exhaustion:'exhaustion_delta'}[adjustment.field];
            return field && numericDescriptionCovered(description, {[field]: adjustment.delta});
        });
    });
}

export function itemTooltipModel(template = {}, item = {}) {
    const attrs = {...template.attributes, ...item.attributes};
    const equippedStats = {
        accuracy_penalty: item.accuracyPenalty,
        ergonomics_penalty: item.ergonomicsPenalty,
        charisma_bonus: item.charismaBonus,
    };
    const currentProfile = template.attributes?.consumable;
    const oldImportedCopy = currentProfile?.catalog_rules_version && !item.attributes?.consumable?.editor_version
        && template.attributes?.catalog_name && template.attributes.catalog_name === item.attributes?.catalog_name
        && template.attributes.raw_description === item.attributes.raw_description
        && item.attributes?.consumable?.catalog_rules_version !== currentProfile.catalog_rules_version;
    const profile = (oldImportedCopy ? currentProfile : attrs.consumable) || {};
    const sourceDescription = template.attributes?.source_description;
    const officialDescription = sourceDescription != null && template.description
        && key(item.description || '') === key(sourceDescription) ? template.description : null;
    const rawDescription = compact(officialDescription || item.description || template.description || attrs.raw_description || attrs.notes)
        .replace(/(штраф[а-яё]*\s+)нагрузки/giu, '$1веса');
    const water = profile.direct?.water_source || /^(вода|water)$/i.test(item.name || template.name || '');
    const direct = profile.direct || {};
    const effects = Array.isArray(profile.effects) ? profile.effects : (attrs.effects || []);
    const descriptionParts = rawDescription.split(/(?<=[.!?])\s+/).filter(part => {
        const text = water ? part.replace(/при питье/gi, '').replace(/утоляет жажду/gi, '') : part;
        if (effects.some(effect=>effect.type==='inhibitor' && effect.tick==='time_elapsed'
            && Number(effect.remaining_seconds)===60) && /^(?:Прекращает воздействие всех препаратов на организм\.|Состояние сна на 1 час, задержка 1 минута\.|Останавливает любые кровотечения и снимает все уровни истощения\.)$/i.test(text)) return false;
        return !numericDescriptionCovered(text, direct) && !delayedDescriptionCovered(text, effects)
            && !periodicDescriptionCovered(text,effects);
    });
    const metrics = [], rules = [], seen = new Set();
    const add = (list, text) => {
        text = compact(text);
        if (!text || seen.has(key(text))) return;
        seen.add(key(text)); list.push(text);
    };
    const category = item.category || template.category;
    const name = item.name || item.model || template.name || 'Предмет';
    const maxUses = item.maxUses ?? attrs.uses ?? direct.uses;
    const remainingUses = item.uses ?? attrs.uses_remaining;
    const subcategory=template.subcategory || item.subcategory;
    const classification = itemCategoryLabel(template, item);
    const itemType = subcategories[subcategory] || (/[а-яё]/i.test(subcategory || '') ? subcategory : '');
    if (itemType && itemType !== classification) add(metrics, itemType);
    add(metrics, `Категория: ${classification}`);
    add(metrics, batteryChargeLabel({...template, ...item, attributes: attrs}));
    for (const [field, caption, unit] of [['weight','Вес',' кг'],['volume','Объём','']]) {
        const value = item[field] ?? template[field];
        if (attrs.unspecified_fields?.includes(field) && (value == null || Number(value) === 0)) {
            add(metrics, `${caption}: не указан`);
            continue;
        }
        if (value != null) add(metrics, `${caption}: ${displayNumber(value)}${unit}`);
    }
    for (const [field, caption] of Object.entries(labels)) {
        const value = equippedStats[field] ?? item[field] ?? attrs[field];
        if (value == null || value === '' || value === false || typeof value === 'object') continue;
        if (field === 'max_durability' && item.durability != null) continue;
        if (field === 'charisma_bonus' && Number(value) < 0) {
            add(metrics, `Штраф харизмы: ${-Number(value)}`);
            continue;
        }
        if(field==='eye_physical_protection'){
            add(metrics,`${caption}: ${percent(value)}`);
            continue;
        }
        const percentageLabel=percentFieldLabel(field);
        add(metrics, percentageLabel?percentageLabel.replace(', %',`: ${displayNumber(toPercentInput(value))}%`)
            :`${caption}: ${field==='armor_piercing'?`${displayNumber(value)}%`:displayNumber(value)}`);
    }
    if (item.durability != null) add(metrics, `Прочность: ${item.durability}${item.maxDurability != null ? ` / ${item.maxDurability}` : attrs.max_durability != null ? ` / ${attrs.max_durability}` : ''}`);
    if(item.coverState){
        add(metrics,`ОЗ укрытия: ${item.coverState.hp} / ${item.coverState.max_hp}`);
        add(metrics,`Физическая защита: ${item.coverState.physical_protection}%`);
    }
    if (remainingUses != null || maxUses != null) {
        const maximum = remainingUses != null && maxUses != null ? ` / ${displayNumber(maxUses)}` : '';
        add(metrics, `Использований: ${displayNumber(remainingUses ?? maxUses)}${maximum}`);
    }
    if (item.lightPower?.uses_left!=null) add(metrics,`Батарейка: ${item.lightPower.uses_left} / 10`);
    if(item.controllerState?.kind){
        const state=item.controllerState;
        add(rules,state.error||(!state.armed?state.disconnected||state.kind!=='timer'?'Провод взрывателя отсоединён':'Таймер остановлен':state.kind==='timer'?`Таймер: ${state.remaining_seconds} с${state.mode==='on'?' · включить':state.mode==='off'?' · выключить':''}`:'Установлен дистанционный взрыватель'));
    }
    if (water) {
        const container = /канистр|кастрюл|ведро|бочк/i.test(item.name || template.name || '');
        const capacity = Number(attrs.water_litres ?? item.water_litres ?? (container?0:1));
        const maximum = Math.max(1, Number(maxUses ?? 1));
        const remaining = Number(remainingUses ?? maximum);
        if (capacity > 0) add(metrics, `Запас воды: ${Number((capacity * remaining / maximum).toFixed(2)).toLocaleString('ru')} л`);
    }
    if (item.ammo != null && typeof item.ammo !== 'object') add(metrics, `Патроны: ${item.ammo}`);
    if (attrs.bloodTypeKnown != null || attrs.blood_packet || profile.direct?.blood_packet) {
        const group = Number(attrs.bloodType ?? attrs.blood_type);
        add(metrics, `Группа крови: ${attrs.bloodTypeKnown && [1,2,3,4].includes(group) ? `${group} группа` : 'неизвестна'}`);
    }
    const protection = item.protection || attrs.protection || template.protection || {};
    const gasMask = category === 'gas_mask' || attrs.requires_filter || attrs.is_gas_mask;
    if (gasMaskRepairState(item, template)) add(rules, gasMaskRepairUnavailable);
    const emptyFilter = gasMask && Array.isArray(item.installedModules) && !item.installedModules.some(module => {
        const attributes = module.attributes || {};
        return (module.slotType === 'filter' || attributes.slot_type === 'filter' || module.category === 'gas_mask_module')
            && Number(module.durability ?? attributes.durability ?? attributes.filter_charges ?? 0) > 0;
    });
    for (const [field, caption] of Object.entries(protectionLabels)) {
        if (protection[field] != null) add(metrics, field === 'radiation' && emptyFilter
            ? `${caption} защита: 0% · нет действующего фильтра (базовая ${percent(protection[field])})`
            : `${caption} защита: ${percent(protection[field])}`);
    }
    // Описание сохраняет условия применения, профиль дополняет его численными правилами.
    const description = descriptionParts.filter(part => !seen.has(key(part))).join(' ');
    const described = profile.editor_version ? '' : description;
    if (described) add(rules, described);
    const regeneration = profile.effects?.find(effect => effect?.type === 'regeneration' && effect.source !== 'direct');
    const describedHealing = describedRegeneration(described, regeneration);
        for (const [field, value] of Object.entries(direct)) {
            if (field === 'water_source' && water) continue;
            if (field === 'uses') continue;
            if (field === 'water_or_alcohol' && Number(direct.requires_water_fraction) > 0) continue;
            if (field === 'satisfy_food' && direct.nutrition != null) continue;
            if (field === 'satisfy_water' && direct.nutrition != null) continue;
            if (field.endsWith('_delta') && Number(value) === 0) continue;
            if (field === 'exhaustion_on_expire' && Number(value) === 0) continue;
            if (field === 'hp_per_turn' && regeneration) continue;
            // Служебный срок профиля не заменяет явно указанную минуту лечения
            // или срок фиксации конечности: иначе получаются противоречивые подписи.
            if (!profile.editor_version && ['duration','delay'].includes(field) && ['delayed_limb_treatment_minutes',
                'temporary_limb_health_minutes','fracture_duration_turns','temporary_limb_health_turns']
                .some(key=>direct[key]!=null)) continue;
            if (field === 'duration' && (describedDuration(described,value,direct.duration_phase)
                || effects.some(effect=>Number(effect.remaining)===Number(value)
                    && effect.tick===(direct.duration_phase || 'turn_end')))) continue;
            if (field === 'duration' && !(profile.modifiers || []).length
                && !['strength_delta','agility_delta','accuracy_delta','will_delta','psy_defense_delta',
                    'action_points_delta','movement_points_delta','weight_delta','hp_max_delta',
                    'organ_toughness_multiplier','stress_advantage','deafness'].some(stat=>direct[stat]!=null)
                && effects.some(effect=>effect.source!=='direct' && Number(effect.remaining)===Number(value)
                    && ['turn_end','round_end','day_start'].includes(effect.tick))) continue;
            if (field === 'action_points_duration' && describedDuration(described,value,'turn_end')) continue;
            if (['radiation_filter_percent','radiation_filter_capacity'].includes(field)
                && effects.some(effect=>effect.type==='radiation_filter' && describedPeriodic(described,effect)
                    && Number(field==='radiation_filter_percent'?effect.value:effect.capacity)===Number(value))) continue;
            if (field === 'duration' && (direct.withdrawal_support_duration_minutes != null
                || !profile.editor_version && direct.infection_block_days != null || describedHealing)) continue;
            if (field === 'delay' && direct.withdrawal_support_delay_minutes != null) continue;
            if (field === 'delay' && effects.some(effect => effect.type === 'delayed_treatment'
                && effect.tick === 'turn_end' && Number(effect.remaining) === Number(value))) continue;
            if (field === 'duration' && effects.some(effect => delayedPainRelief(effect)
                || effect.type === 'delayed_treatment' && effect.activate_effects?.some(entry => entry.type === 'analgesia'
                    && entry.tick === 'turn_end'))
                && !(profile.modifiers || []).length
                && !['strength_delta','agility_delta','accuracy_delta','will_delta','psy_defense_delta',
                    'action_points_delta','movement_points_delta','weight_delta','hp_max_delta',
                    'organ_toughness_multiplier'].some(stat => direct[stat] != null)) continue;
            const caption = consumableRuleLabels[field] || profileFieldLabel(field);
            if (!caption || value == null || value === false || typeof value === 'object') continue;
            if (field === 'nutrition' && Number.isFinite(Number(value))) {
                add(rules, direct.satisfy_water ? 'Засчитывает приём пищи и питьё' : 'Засчитывает приём пищи');
                continue;
            }
            if (field === 'requires_water_fraction' && Number(value) > 0) {
                add(rules, `Вода для применения: ${displayNumber(toPercentInput(value))}% бутылки${direct.water_or_alcohol ? ' или порция алкоголя' : ''}`);
                continue;
            }
            if (describedRule(described, field, value)) continue;
            if (field === 'duration') {
                add(rules, `Длительность: ${effectDurationLabel({remaining:value,tick:profile.direct.duration_phase || 'turn_end'}).replace(/^остал(?:ось|ся) /, '')}`);
                continue;
            }
            if (typeof value === 'string' && !readable(value)) continue;
            add(rules, typeof value === 'boolean' ? caption : percentFieldLabel(field)
                ?caption.replace(', %',`: ${displayNumber(toPercentInput(value))}%`)
                :`${caption}: ${field.endsWith('_delta') && Number(value) > 0 ? '+' : ''}${displayNumber(value)}`);
        }
        for (const requirement of profile.direct?.requires_items || []) {
            if (requirement?.name) add(rules, `Требуется: ${requirement.name} × ${requirement.quantity || 1}`);
        }
        for (const effect of effects) {
            if (describedPeriodic(described, effect)) continue;
            if (effect?.type === 'next_rest_healing' && Number(effect.value) === Number(direct.rest_heal_multiplier)
                && describedRule(described, 'rest_heal_multiplier', effect.value)) continue;
            if (effect?.source !== 'direct' && !repeatsDirectEffect(effect,profile.direct)) {
                add(rules, effectSummary(effect));
                effectConsequences(effect).forEach(text=>add(rules,text));
            }
        }
        for (const modifier of profile.modifiers || []) {
            if (direct[`${modifier.stat}_delta`] != null) continue;
            const caption = statLabels[modifier.stat] || labels[modifier.stat] || profileFieldLabel(modifier.stat);
            if (caption) add(rules, effectSummary({...modifier, type:'custom', name:caption}));
        }
        if (description && !rules.some(text => key(text) === key(description))) add(rules, description);
        for (const [field, caption] of [['status_removals','Снимает'],['status_additions','Добавляет']]) {
            for (const value of profile[field] || []) {
                if (field==='status_removals' && /^bleeding(?:_|$)/.test(value)
                    && direct.stop_all_bleeding && describedRule(described,'stop_all_bleeding',true)) continue;
                const text = getEffectTypeOptions().find(option => option.value === value)?.label;
                if (text || readable(value)) add(rules, `${caption}: ${text || value}`);
            }
        }
    for (const [field, caption] of [['positive_effect','Положительное свойство'],['negative_effect','Отрицательное свойство'],['special_property','Особое свойство']]) {
        const text = compact(attrs[field]);
        if (text && text.toLowerCase() !== 'нет' && !key(description).includes(key(text))) add(rules, `${caption}: ${text}`);
    }
    for (const module of [...(item.installedModules || []), ...(item.modifications || [])]) {
        if (module?.name) add(rules, `Установлено: ${module.name}`);
    }
    for (const note of [item.notes, attrs.notes, ...(Array.isArray(profile.notes)?profile.notes.filter(readable):[])]) {
        const text=compact(note);
        if (text && !key(rawDescription).includes(key(text))) add(rules, `Заметка: ${text}`);
    }
    const chargeSuffix = category === 'tool' && maxUses != null ? name.match(/\s+(\d+)\s*\/\s*(\d+)$/) : null;
    const displayName = chargeSuffix && chargeSuffix[1] === chargeSuffix[2] && Number(chargeSuffix[2]) === Number(maxUses)
        ? name.slice(0, chargeSuffix.index) : name;
    return {name:displayName, metrics, rules};
}

export function tooltipPosition(rect, width, height, viewport) {
    const gap = 12, edge = 8;
    const boundedWidth = Math.min(width, viewport.width - edge * 2);
    let left, top, maxHeight = viewport.height - edge * 2;
    if (rect.right + gap + boundedWidth <= viewport.width - edge) {
        left = rect.right + gap; top = rect.top;
    } else if (rect.left - gap - boundedWidth >= edge) {
        left = rect.left - gap - boundedWidth; top = rect.top;
    } else {
        left = Math.max(edge, Math.min(rect.left, viewport.width - boundedWidth - edge));
        const below = viewport.height - rect.bottom - gap - edge, above = rect.top - gap - edge;
        if (below >= Math.min(height, 180) || below >= above) {
            top = rect.bottom + gap; maxHeight = Math.max(40, below);
        } else {
            maxHeight = Math.max(40, above); top = rect.top - gap - Math.min(height, maxHeight);
        }
    }
    top = Math.max(edge, Math.min(top, viewport.height - Math.min(height, maxHeight) - edge));
    return {left, top, maxHeight};
}
