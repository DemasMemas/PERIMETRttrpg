const storageKey = 'location-graphics-v1';
const shadowSizes = [4096, 2048, 1024];
const grassDistances = [0, 45, 25];

export function mountLocationGraphicsSettings(container, apply) {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(storageKey)); } catch { /* Браузер может запретить хранилище. */ }

    const panel = document.createElement('details');
    panel.className = 'location-graphics-settings';
    const heading = document.createElement('summary');
    heading.textContent = 'Графика';
    panel.append(heading);

    function addSelect(title, values, value, format) {
        const label = document.createElement('label');
        const select = document.createElement('select');
        for (const optionValue of values) {
            const option = document.createElement('option');
            option.value = String(optionValue);
            option.textContent = format(optionValue);
            select.append(option);
        }
        select.value = String(values.includes(value) ? value : values[0]);
        label.append(title, select);
        panel.append(label);
        return select;
    }

    const sunShadow = addSelect('Детализация солнечных теней', shadowSizes, saved?.sunShadow,
        value => value === 4096 ? 'Высокая' : value === 2048 ? 'Средняя' : 'Низкая');
    const grassDistance = addSelect('Дальность 3D-травы', grassDistances, saved?.grassDistance,
        value => value ? `${value} м` : 'Вся локация');
    const characterDetail = addSelect('Детализация персонажей', [1, 0], saved?.characterDetail,
        value => value ? 'Автоматическая' : 'Полная');
    const sceneryDetail = addSelect('Детализация окружения', [1, 0], saved?.sceneryDetail,
        value => value ? 'Автоматическая' : 'Полная');
    function applySelection(save) {
        const settings = { sunShadow: Number(sunShadow.value),
            grassDistance: Number(grassDistance.value), characterDetail: Number(characterDetail.value),
            sceneryDetail: Number(sceneryDetail.value) };
        apply(settings);
        if (save) {
            try { localStorage.setItem(storageKey, JSON.stringify(settings)); } catch { /* Настройки действуют до перезагрузки. */ }
        }
    }
    panel.addEventListener('change', () => applySelection(true));
    applySelection(false);
    container.append(panel);
    return panel;
}
