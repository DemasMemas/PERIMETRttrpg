const sides = [['positive', 'Положительные свойства'], ['negative', 'Отрицательные свойства']];

function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
}

function button(label, onClick, className) {
    const node = element('button', label, `btn btn-secondary ${className || ''}`);
    node.type = 'button';
    node.onclick = onClick;
    return node;
}

export function renderArtifactPropertyEditor(parent, catalog, existing, onChange) {
    const picks = structuredClone(existing || {positive:[], negative:[]});
    const rules = new Map(catalog.properties.map(rule => [rule.key, rule]));
    const panels = new Map();
    for (const [side, title] of sides) {
        const panel = element('fieldset', null, 'artifact-property-panel');
        const editor = element('div', null, 'artifact-property-picker');
        const select = element('select', null, 'form-control');
        select.setAttribute('aria-label', title);
        const rows = element('div', null, 'artifact-property-rows');
        const add = button('Добавить', () => {
            const rule = rules.get(select.value);
            if (!rule || selected(rule.key)) return;
            picks[side].push({key:rule.key, values:Object.fromEntries(
                rule.parameters.map(param => [param.key, param.initial]))});
            refreshChoices();
            paintRows(side);
            rows.lastElementChild?.querySelector('input, button')?.focus();
            onChange();
        });
        select.onchange = () => { add.disabled = !select.value; };
        editor.append(select, add);
        panel.append(element('legend', title), rows, editor);
        parent.append(panel);
        panels.set(side, {select, rows, add});
    }

    const selected = key => sides.some(([side]) => picks[side].some(row => row.key === key));
    function refreshChoices() {
        for (const [side, {select, add}] of panels) {
            const previous = select.value;
            const available = catalog.properties.filter(rule => rule[side] && !selected(rule.key));
            const groups = new Map();
            for (const rule of available) {
                if (!groups.has(rule.group)) {
                    const group = element('optgroup');
                    group.label = rule.group;
                    groups.set(rule.group, group);
                }
                groups.get(rule.group).append(new Option(rule.label, rule.key));
            }
            select.replaceChildren(new Option('Выберите из каталога', ''), ...groups.values());
            if (available.some(rule => rule.key === previous)) select.value = previous;
            add.disabled = !select.value;
        }
    }

    function paintRows(side) {
        const {rows, select} = panels.get(side);
        rows.replaceChildren();
        if (!picks[side].length) rows.append(element('p', 'Свойств пока нет', 'template-empty'));
        for (const [index, pick] of picks[side].entries()) {
            const rule = rules.get(pick.key);
            const row = element('div', null, 'artifact-property-row');
            row.append(element('strong', rule.label));
            for (const param of rule.parameters) {
                const label = element('label', param.label);
                const input = element('input', null, 'form-control');
                input.type = 'number';
                input.min = param.minimum;
                input.max = param.maximum;
                input.step = param.step;
                input.value = pick.values[param.key] ?? param.initial;
                input.setAttribute('aria-label', `${rule.label} · ${param.label}`);
                input.oninput = () => {
                    pick.values[param.key] = input.valueAsNumber;
                    onChange();
                };
                label.append(input);
                row.append(label);
            }
            row.append(button('Убрать', () => {
                picks[side].splice(index, 1);
                refreshChoices();
                paintRows(side);
                select.focus();
                onChange();
            }));
            rows.append(row);
        }
    }

    refreshChoices();
    for (const [side] of sides) paintRows(side);
    return () => readArtifactProperties(catalog, picks);
}

export function readArtifactProperties(catalog, picks) {
    const rules = new Map(catalog.properties.map(rule => [rule.key, rule]));
    const effects = {};
    for (const [side] of sides) {
        const messages = picks[side].map(pick => {
            const rule = rules.get(pick.key);
            for (const param of rule.parameters) {
                const value = pick.values[param.key];
                if (!Number.isFinite(value) || value < param.minimum || value > param.maximum
                    || (param.step === 1 && !Number.isInteger(value))) {
                    throw Error(`${rule.label}. Укажите ${param.label.toLowerCase()} от ${param.minimum} до ${param.maximum}`);
                }
            }
            return rule[side].replace(/\{(\w+)\}/g, (_, key) => String(pick.values[key]));
        });
        effects[`${side}_effect`] = messages.join('. ') || 'Нет';
    }
    return {...effects, artifact_properties:structuredClone(picks)};
}
