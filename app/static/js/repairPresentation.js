const number = value => value == null ? '—' : Number(value).toLocaleString('ru', {maximumFractionDigits: 2});
const stages = ['Целая', 'Немного повреждена', 'Повреждена', 'Сильно повреждена', 'Поломана'];
const stage = value => `${value} — ${stages[Number(value) - 1] || 'неизвестное состояние'}`;
export const gasMaskRepairUnavailable = 'Противогазы нельзя чинить. Их собственная прочность не восстанавливается ремонтом стадий брони.';

export function gasMaskRepairState(item = {}, template = {}) {
    const attrs = {...template.attributes, ...item.attributes};
    const category = String(item.category || template.category || '').toLowerCase();
    if (category === 'helmet' || !(category === 'gas_mask' || attrs.requires_filter || attrs.is_gas_mask)) return null;
    const maximum = item.maxDurability ?? attrs.max_durability ?? attrs.durability;
    return {kind: 'gas_mask', durability: item.durability ?? 0, maximum};
}

export function repairComparison(result, before = {}) {
    if (before.kind === 'gas_mask') return [['Прочность противогаза',
        before.maximum == null ? number(before.durability) : `${number(before.durability)} / ${number(before.maximum)}`,
        'Не восстанавливается']];
    if (result?.kind === 'protocol_recharge') return [['Протокол реанимации', 'Разряжен', 'Заряжен']];
    if (result?.kind === 'armor' || before.stage != null) return [
        ['Стадия', stage(result?.stage_before ?? before.stage), result ? stage(result.stage_after) : '—'],
        ['ОЗ стадии', `${number(result?.stage_hp_before ?? before.stage_hp)} / ${number(result?.stage_hp_maximum_before ?? before.stage_hp_maximum)}`,
            result ? `${number(result.stage_hp_after)} / ${number(result.stage_hp_maximum_after)}` : '—'],
        ['Базовая прочность', number(result?.durability_before ?? before.durability), result ? number(result.durability_after) : '—'],
    ];
    return [[result?.kind === 'restore_tool' ? 'Заряды инструмента' : 'Прочность',
        `${number(result?.before ?? before.durability)} / ${number(result?.maximum_before ?? result?.maximum_after ?? before.maximum)}`,
        result ? `${number(result.after)} / ${number(result.maximum_after)}` : '—']];
}

export function repairRequirementLines(requirements = {}) {
    if (!requirements.tool) return [];
    const r = requirements, missing = [];
    if (!r.consumes_item && r.charges != null && r.charges < r.charges_required) missing.push('нет зарядов инструмента');
    if (r.engineering_required != null && r.engineering < r.engineering_required)
        missing.push(`Инженерия — ${number(r.engineering_required - r.engineering)} ур`);
    return [
        `Инструмент: ${r.tool}. ${r.consumes_item ? 'При ремонте расходуется один набор целиком.' : r.charges == null ? 'Не расходует заряды.' : `При ремонте: заряды ${number(r.charges)} → ${number(Math.max(0, r.charges - r.charges_required))} (расход ${r.charges_required}).`}`,
        `Инженерия: ${number(r.engineering)} ур. (база ${number(r.engineering_base)}, бонус ${number(r.engineering_bonus)}). Требуется: ${r.engineering_required == null ? 'установить подходящий инструмент' : `от ${number(r.engineering_required)} ур.`}`,
        ...(r.may_save_charge && !r.consumes_item ? ['«Конструктор»: с вероятностью 50% заряд инструмента сохранится.'] : []),
        ...(r.minimum_durability ? [`Прочность предмета должна быть выше ${number(r.minimum_durability)}.`] : []),
        ...(r.max_item_class != null ? [`Категория предмета: не выше ${r.max_item_class}.`] : []),
        ...(r.maximum_damage_stage != null ? [`Стадия повреждения: не выше ${r.maximum_damage_stage}.`] : []),
        missing.length ? `Не хватает: ${missing.join('; ')}.` : 'Требования к навыку и зарядам выполнены.',
    ];
}

export function renderRepairPreview(container, {result, before, requirements, error} = {}) {
    container.replaceChildren();
    container.classList.add('repair-preview');
    container.closest('.modal-content')?.classList.add('repair-dialog');
    const add = (parent, tag, text, css) => {
        const node = document.createElement(tag);
        if (text != null) node.textContent = text;
        if (css) node.className = css;
        parent.append(node);
        return node;
    };
    const status = add(container, 'div', null, `repair-status ${error ? 'is-blocked' : 'is-ready'}`);
    add(status, 'strong', error ? 'Ремонт недоступен' : 'Можно ремонтировать', 'repair-status-title');
    if (result?.duration_minutes != null) add(status, 'span', `${number(result.duration_minutes)} мин`, 'repair-time');
    const grid = add(container, 'div', null, 'repair-preview-grid');
    const condition = add(grid, 'section', null, 'repair-card repair-condition');
    add(condition, 'h4', 'Состояние предмета', 'repair-section-title');
    const table = add(condition, 'table', null, 'repair-comparison');
    const thead = add(table, 'thead');
    const head = add(thead, 'tr');
    ['Показатель', 'Сейчас', 'После ремонта'].forEach(value => add(head, 'th', value));
    const tbody = add(table, 'tbody');
    for (const row of repairComparison(result, before)) {
        const tr = document.createElement('tr');
        add(tr, 'th', row[0]);
        add(tr, 'td', row[1], 'repair-value-before');
        add(tr, 'td', row[2], `repair-value-after${result && row[1] !== row[2] && row[2] !== '—' ? ' is-changed' : ''}`);
        tbody.append(tr);
    }
    if (error && result) add(condition, 'p', 'Прогноз после выполнения требований.', 'repair-caption');
    if (before?.kind === 'gas_mask') add(condition, 'p', 'Повреждения: −10 прочности от пуль и ближнего боя; −1 от аномалий.', 'repair-caption');
    if (result?.maximum_penalty) add(condition, 'p', `Максимальная прочность снизится на ${number(result.maximum_penalty)}.`, 'repair-cost-warning');
    if (result?.durability_loss) add(condition, 'p', `Цена ремонта: −${number(result.durability_loss)} базовой прочности.`, 'repair-cost-warning');

    if (requirements?.tool) {
        const r = requirements;
        const needsSkill = r.engineering_required != null && r.engineering < r.engineering_required;
        const needsCharge = !r.consumes_item && r.charges != null && r.charges < r.charges_required;
        const resources = add(grid, 'section', null, 'repair-card repair-resources');
        add(resources, 'h4', 'Для ремонта', 'repair-section-title');
        const skill = add(resources, 'div', null, `repair-requirement${needsSkill ? ' is-missing' : ''}`);
        const skillHeading = add(skill, 'div', null, 'repair-requirement-heading');
        add(skillHeading, 'strong', 'Инженерия');
        add(skillHeading, 'span', needsSkill ? `Не хватает ${number(r.engineering_required - r.engineering)} ур.`
            : r.engineering_required == null ? 'Требование неизвестно' : 'Достаточно', `repair-badge${needsSkill ? ' is-missing' : ''}`);
        const level = add(skill, 'div', null, 'repair-skill-level');
        add(level, 'strong', number(r.engineering));
        add(level, 'span', `ур. / требуется ${number(r.engineering_required)}`);
        add(skill, 'small', `База ${number(r.engineering_base)} · бонус ${number(r.engineering_bonus)}`, 'repair-caption');
        const tool = add(resources, 'div', null, `repair-requirement${needsCharge ? ' is-missing' : ''}`);
        const toolHeading = add(tool, 'div', null, 'repair-requirement-heading');
        add(toolHeading, 'strong', 'Инструмент');
        add(toolHeading, 'span', needsCharge ? 'Нет зарядов' : r.consumes_item ? '−1 набор' : r.charges == null ? 'Без расхода'
            : `−${number(r.charges_required)} заряд`, `repair-badge${needsCharge ? ' is-missing' : ''}`);
        add(tool, 'div', String(r.tool).replace(/\s+\d+\s*\/\s*\d+\s*$/, ''), 'repair-tool-name');
        if (!r.consumes_item && r.charges != null) {
            const charge = add(tool, 'div', null, 'repair-charge');
            add(charge, 'span', 'Заряды');
            add(charge, 'strong', `${number(r.charges)} → ${number(Math.max(0, r.charges - r.charges_required))}`);
        }
        if (r.consumes_item) add(tool, 'small', 'Набор расходуется целиком.', 'repair-caption');
        if (r.may_save_charge && !r.consumes_item) add(tool, 'small', '«Конструктор»: 50% сохранить заряд.', 'repair-caption');
        const restrictions = [];
        if (r.minimum_durability) restrictions.push(`Прочность > ${number(r.minimum_durability)}`);
        if (r.max_item_class != null) restrictions.push(`Категория ≤ ${r.max_item_class}`);
        if (r.maximum_damage_stage != null) restrictions.push(`Стадия ≤ ${r.maximum_damage_stage}`);
        if (restrictions.length) {
            const limits = add(condition, 'div', null, 'repair-limits');
            add(limits, 'small', 'Ограничения инструмента', 'repair-caption');
            const chips = add(limits, 'div', null, 'repair-limit-chips');
            restrictions.forEach(text => add(chips, 'span', text));
        }
    }
    if (error) {
        const reasons = add(container, 'div', null, 'repair-blockers');
        add(reasons, 'strong', 'Что мешает ремонту');
        const list = add(reasons, 'ul');
        String(error).split(';').map(text => text.trim()).filter(Boolean).forEach(text => add(list, 'li', text));
    } else add(container, 'p', 'Изменения применятся после подтверждения.', 'repair-caption');
    if (result?.duration_minutes != null) add(container, 'small', 'Игровое время меняет ГМ.', 'repair-caption');
}
