const minThreshold = 15;
const maxThreshold = 20;
const storageKey = () => `shooting-warning:${localStorage.getItem('user_id') || ''}`;

function savedWarning() {
    try {
        const saved = JSON.parse(localStorage.getItem(storageKey()));
        const threshold = saved?.threshold;
        if (Number.isInteger(threshold) && threshold >= minThreshold && threshold <= maxThreshold) {
            return { enabled: saved.enabled === true, threshold };
        }
    } catch (_) {
        // A malformed stored preference falls back to the defaults.
    }
    return { enabled: false, threshold: minThreshold };
}

export function shootingWarningThreshold() {
    const { enabled, threshold } = savedWarning();
    return enabled ? threshold : null;
}

export function shootingWarningOptions() {
    const { enabled, threshold } = savedWarning();
    const options = Array.from({ length: maxThreshold - minThreshold + 1 }, (_, index) => {
        const value = index + minThreshold;
        return `<option value="${value}"${threshold === value ? ' selected' : ''}>${value}</option>`;
    });
    return `<div class="loadout-shot-warning" data-shot-warning>
        <label><input type="checkbox" data-shot-warning-enabled data-sheet-control ${enabled ? 'checked' : ''}>
            Показывать предупреждение о высокой сложности перед выстрелом:</label>
        <select class="form-control" aria-label="Порог предупреждения о сложности выстрела"
            data-shot-warning-threshold data-sheet-control>${options.join('')}</select>
    </div>`;
}

export function bindShootingWarningOptions(container) {
    const options = [...container.querySelectorAll('[data-shot-warning]')].map(row => ({
        enabled: row.querySelector('[data-shot-warning-enabled]'),
        threshold: row.querySelector('[data-shot-warning-threshold]'),
    }));
    for (const { enabled, threshold } of options) {
        enabled.onchange = threshold.onchange = () => {
            const value = Number(threshold.value);
            localStorage.setItem(storageKey(), JSON.stringify({ enabled: enabled.checked, threshold: value }));
            for (const option of options) {
                option.enabled.checked = enabled.checked;
                option.threshold.value = String(value);
            }
        };
    }
}
