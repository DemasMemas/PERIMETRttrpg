import { Server } from './api.js';

const calendar = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' });
export function pdaDateTime(day, minute) {
    if (!Number.isInteger(day) || day < 1 || !Number.isInteger(minute) || minute < 0 || minute >= 1440) return '';
    const date = calendar.format(new Date(Date.UTC(2000, 9, day)));
    const hour = String(Math.floor(minute / 60)).padStart(2, '0');
    return `${date} · ${hour}:${String(minute % 60).padStart(2, '0')}`;
}

export function createPdaStorageView({ characterId, selection, canEdit }) {
    const element = document.createElement('section');
    element.className = 'pda-storage';
    const body = document.createElement('div');
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    element.append(body, status);
    let mode, snapshot, busy = false, closed = false, draft, selectedPhoto;
    let markDraft = {x:'', y:'', title:''};
    const node = (tag, text) => {
        const el = document.createElement(tag);
        if (text) el.textContent = text;
        return el;
    };
    function button(text, action, disabled = false) {
        const el = node('button', text);
        el.type = 'button';
        el.className = 'btn btn-secondary';
        el.disabled = disabled;
        el.onclick = action;
        return el;
    }
    async function run(operation) {
        if (busy || closed) return;
        busy = true;
        status.textContent = '';
        for (const control of body.querySelectorAll('button,input')) control.disabled = true;
        try { await operation(); }
        catch (error) { status.textContent = error.message; }
        finally { busy = false; if (!closed) render(); }
    }
    const refresh = async () => { snapshot = await Server.getPdaStorage(characterId, selection()); };
    function mutate(payload, after) {
        return run(async () => {
            await Server.changePdaStorage(characterId, { ...selection(), ...payload });
            after?.();
            await refresh();
        });
    }
    function renderGallery() {
        if (draft || selectedPhoto) {
            const photo = draft || selectedPhoto;
            const image = node('img');
            image.className = 'pda-photo';
            image.src = photo.image.startsWith('data:') ? photo.image : `data:image/jpeg;base64,${photo.image}`;
            image.alt = draft ? 'Предпросмотр снимка от первого лица' : `Снимок: ${photo.title}`;
            const actions = node('div');
            actions.className = 'pda-storage-actions';
            if (draft) {
                actions.append(button('Сохранить снимок', () => mutate({operation:'photo', entry_id:draft.id,
                    image:draft.image.split(',')[1], location_id:draft.locationId}, () => {
                    draft = null;
                    status.textContent = 'Снимок сохранён.';
                }), !canEdit));
                actions.append(button('Удалить снимок', () => { draft = null; render(); }));
            } else {
                actions.append(button('Назад в галерею', () => { selectedPhoto = null; render(); }));
                actions.append(button('Удалить снимок', () => mutate({operation:'delete',entry_id:photo.id}, () => {
                    selectedPhoto = null;
                    status.textContent = 'Снимок удалён.';
                }), !canEdit));
            }
            body.append(actions, image);
            return;
        }
        body.append(button('Сделать фото', () => run(async () => {
            const { capturePdaPhoto } = await import('./locationScene.js');
            draft = {...capturePdaPhoto(characterId), id:crypto.randomUUID()};
        }), !canEdit || !window.isLocationActive));
        if (!window.isLocationActive) body.append(node('p', 'Съёмка доступна на подлокации персонажа.'));
        const list = node('div');
        list.className = 'pda-storage-actions';
        for (const photo of snapshot?.photos || []) {
            const time = pdaDateTime(Math.floor(photo.game_minute / 1440), photo.game_minute % 1440);
            list.append(button(`${photo.title} · ${time}`, () => run(async () => {
                selectedPhoto = (await Server.getPdaStorage(characterId, selection(), photo.id)).photo;
            })));
        }
        body.append(list);
        if (!snapshot?.photos.length) body.append(node('p', 'Снимков пока нет.'));
    }
    function renderMarks() {
        if (!snapshot) return;
        const { width, height } = snapshot.map;
        const cellSize = 32;
        const grid = node('div');
        grid.className = 'pda-coordinate-grid';
        grid.setAttribute('aria-label','Сетка координат глобальной карты');
        grid.style.aspectRatio = String(width / height);
        grid.style.setProperty('--pda-grid-x', `${100 * cellSize / width}%`);
        grid.style.setProperty('--pda-grid-y', `${100 * cellSize / height}%`);
        const form = node('form');
        form.className = 'pda-coordinate-form';
        function field(label, max) {
            const wrapper = node('label', label);
            const input = node('input');
            input.disabled = !canEdit;
            if (max != null) {
                input.type = 'number';
                input.min = 0;
                input.max = max;
                input.step = 1;
                input.required = true;
            } else {
                input.maxLength = 80;
            }
            wrapper.append(input);
            form.append(wrapper);
            return input;
        }
        const x = field('X', width - 1), y = field('Y', height - 1);
        const title = field('Название метки');
        x.value = markDraft.x;
        y.value = markDraft.y;
        title.value = markDraft.title;
        const cursor = node('span');
        cursor.className = 'pda-grid-pin pda-grid-cursor';
        cursor.hidden = true;
        grid.append(cursor);
        const pinPosition = (tile, mapSize) => {
            const start = Math.floor(tile / cellSize) * cellSize;
            // Маркер занимает половину клетки. У границы сдвигаем только значок.
            const center = Math.max(start + cellSize / 4, Math.min(tile + .5, start + 3 * cellSize / 4));
            return `${100 * center / mapSize}%`;
        };
        const position = (marker, tileX, tileY) => {
            marker.style.left = pinPosition(tileX, width);
            marker.style.top = pinPosition(tileY, height);
        };
        function preview() {
            cursor.hidden = !x.value || !y.value || !x.validity.valid || !y.validity.valid;
            if (!cursor.hidden) position(cursor, x.valueAsNumber, y.valueAsNumber);
        }
        function updateDraft() {
            markDraft = {x:x.value, y:y.value, title:title.value};
            preview();
        }
        x.oninput = y.oninput = title.oninput = updateDraft;
        preview();
        grid.onclick = event => {
            if (!canEdit || busy || event.target.closest('button')) return;
            const bounds = grid.getBoundingClientRect();
            x.value = Math.min(width - 1, Math.max(0, Math.floor((event.clientX - bounds.left - grid.clientLeft) * width / grid.clientWidth)));
            y.value = Math.min(height - 1, Math.max(0, Math.floor((event.clientY - bounds.top - grid.clientTop) * height / grid.clientHeight)));
            updateDraft();
        };
        const list = node('ul');
        for (const mark of snapshot.marks) {
            const label = `${mark.title} · (${mark.x}, ${mark.y})`;
            const pin = button('', () => { x.value=mark.x; y.value=mark.y; updateDraft(); });
            pin.className = 'pda-grid-pin';
            pin.setAttribute('aria-label', label);
            pin.title = label;
            position(pin, mark.x, mark.y);
            grid.append(pin);
            const row = node('li', label);
            const remove = button('Удалить', () => mutate({operation:'delete',entry_id:mark.id}), !canEdit);
            remove.setAttribute('aria-label', `Удалить метку «${mark.title}»`);
            row.append(remove);
            list.append(row);
        }
        const save = button('Поставить метку', null, !canEdit);
        save.type = 'submit';
        form.append(save);
        form.onsubmit = event => {
            event.preventDefault();
            if (!canEdit || !form.reportValidity()) return;
            markDraft.id ||= crypto.randomUUID();
            void mutate({operation:'mark',entry_id:markDraft.id,x:x.valueAsNumber,y:y.valueAsNumber,title:title.value},
                () => { markDraft = {x:'',y:'',title:''}; });
        };
        body.append(node('p', `X от 0 до ${width - 1} · Y от 0 до ${height - 1}`), grid, form, list);
    }
    function render() {
        body.replaceChildren();
        if (!snapshot && busy) body.append(node('p', 'Загрузка…'));
        else if (mode === 'gallery') renderGallery();
        else if (mode === 'map') renderMarks();
    }
    return {element, show(nextMode) {
        if (mode === nextMode) return;
        mode = nextMode;
        render();
        if (!busy) void run(refresh);
    }, close() { closed = true; }};
}
