import { Server } from './api.js';
import { renderRepairPreview } from './repairPresentation.js';

export async function showStationRepair({lobbyId, locationId, characterId, object, onObject}) {
    document.getElementById('station-repair-modal')?.closeRepair?.();
    const modal = document.createElement('div');
    modal.id = 'station-repair-modal';
    modal.className = 'modal';
    const panel = document.createElement('section');
    panel.className = 'station-repair-dialog combat-action-dialog';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', 'station-repair-title');
    panel.innerHTML = `
        <h3 id="station-repair-title">Ремонт на станке</h3>
        <p class="station-repair-message" role="status">Загрузка…</p>
        <label class="station-repair-target" hidden>Снаряжение
            <select aria-label="Снаряжение для ремонта"></select>
        </label>
        <div class="station-repair-preview" aria-live="polite"></div>
        <div class="station-repair-buttons">
            <button type="button" class="btn btn-secondary">Закрыть</button>
            <button type="button" class="btn btn-primary" disabled>Отремонтировать</button>
        </div>`;
    modal.append(panel);
    document.body.append(modal);

    const title = panel.querySelector('h3');
    const message = panel.querySelector('.station-repair-message');
    const preview = panel.querySelector('.station-repair-preview');
    const label = panel.querySelector('.station-repair-target');
    const target = label.querySelector('select');
    const closeButton = panel.querySelector('.btn-secondary');
    const repairButton = panel.querySelector('.btn-primary');
    let snapshot;
    let pending;

    const close = () => {
        document.removeEventListener('keydown', onKey);
        modal.remove();
    };
    const onKey = event => {
        if (event.key === 'Escape') close();
    };
    modal.closeRepair = close;
    closeButton.onclick = close;
    modal.onpointerdown = event => { if (event.target === modal) close(); };
    document.addEventListener('keydown', onKey);

    const selected = () => snapshot?.targets[Number(target.value)];
    const renderPreview = () => {
        const item = selected();
        if (item) renderRepairPreview(preview, item);
        else preview.replaceChildren();
        repairButton.disabled = !item || Boolean(item.error);
    };
    target.onchange = () => {
        pending = null;
        renderPreview();
    };
    const refresh = async (previousItem, note = '') => {
        snapshot = await Server.getStationRepairs(lobbyId, locationId, object.id, characterId);
        if (!modal.isConnected) return;
        title.textContent = `Ремонт · ${snapshot.name}`;
        target.replaceChildren(...snapshot.targets.map((item, index) => new Option(`${item.name} · ${item.source}`, index)));
        const previousIndex = previousItem && snapshot.targets.findIndex(item =>
            item.id === previousItem.id && JSON.stringify(item.path) === JSON.stringify(previousItem.path));
        const repairableIndex = snapshot.targets.findIndex(item => !item.error);
        target.value = String(previousIndex >= 0 ? previousIndex : Math.max(0, repairableIndex));
        label.hidden = snapshot.targets.length === 0;
        target.disabled = false;
        message.textContent = note || (!snapshot.has_tools
            ? 'Нужны инструменты с оставшимися зарядами.'
            : snapshot.targets.length ? 'Ремонт расходует заряд инструмента. Игровое время меняет ГМ.' : 'У персонажа нет подходящего снаряжения.');
        renderPreview();
    };
    repairButton.onclick = async () => {
        const item = selected();
        if (!item || repairButton.disabled) return;
        repairButton.disabled = target.disabled = true;
        pending ||= {operation_id: crypto.randomUUID(), character_id: characterId,
            character_revision: snapshot.character_revision, object_revision: snapshot.object_revision,
            item_path: item.path, item_id: item.id};
        try {
            const {result, object: updated} = await Server.repairAtStation(lobbyId, locationId, object.id, pending);
            onObject?.(updated);
            pending = null;
            await refresh(item, `${result.target_name} · ${result.outcome}${result.tool_use_saved ? ' Заряд сохранён.' : ''}`);
        } catch (error) {
            message.textContent = error.message;
            if (error.status >= 400 && error.status < 500) {
                pending = null;
                await refresh(item, error.message).catch(refreshError => { message.textContent = refreshError.message; });
            } else if (pending) {
                target.disabled = false;
                renderPreview();
            }
        }
    };
    await refresh().catch(error => { message.textContent = error.message; });
}
