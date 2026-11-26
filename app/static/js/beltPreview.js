import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { ARMOR_COLORS, ARMOR_MODELS } from './characterArmor.js';
import { BACKPACK_COLORS, BACKPACK_MODELS } from './characterBackpack.js';
import { EMBLEM_PLACEMENTS, prepareEmblemPng, PRESET_EMBLEMS } from './characterEmblems.js';
import { GRENADE_MODELS } from './characterGrenades.js';
import {
    applyCharacterAppearanceModel, HUMAN_APPEARANCE_ASSET, HUMAN_APPEARANCE_DIMENSIONS,
    preloadCharacterCollapse,
} from './characterAppearance.js';
import { mountLocationModel } from './locationModelAssets.js';

const modifications = [
    ['Многозадачность', [
        ['g56', 'Дополнительное крепление', 'Один подсумок или ножны'],
        ['g57', 'Расширенный пояс', 'Шлем или противогаз либо два подсумка'],
        ['g58', 'Разгрузочный пояс', 'Вес предметов на поясе уменьшается вдвое'],
    ]],
    ['Инженер', [
        ['g60', 'Крепление для гранаты', 'Одна граната'],
        ['g61', 'Крепежи для инструментов', 'До четырёх инструментов'],
        ['g62', 'Крепеж для освещения', 'Фонарь, ХИС или светящаяся палочка'],
    ]],
    ['Полевой медик', [
        ['g64', 'Кармашек для перевязки', 'До двух бинтов или жгутов'],
        ['g65', 'Кармашек для шприцов', 'До двух шприцов'],
        ['g66', 'Лучшие подсумки', 'Удваивает объём медицинских подсумков'],
    ]],
    ['Исследователь', [
        ['g68', 'Быстрый доступ для детектора', 'Один детектор'],
        ['g69', 'Удобный крепеж для рации', 'Одна рация'],
        ['g70', 'Крепление для артефакта', 'Один артефакт'],
    ]],
    ['Шериф', [
        ['g72', 'Законный ремень', 'Верёвка или до 15 хомутов'],
        ['g73', 'Кобура', 'Пустая или с пистолетом'],
        ['g74', 'Патронташ', 'До 50 патронов четырёх типов'],
    ]],
    ['Стрелок', [
        ['g76', 'Дополнительные магазины', 'Два магазинных подсумка'],
        ['g77', 'Ускоренная перезарядка', 'На 1 ОД дешевле с магазинами с пояса'],
        ['g78', 'Эргономичные подкладки', '+10 к эргономике оружия размером от 6'],
    ]],
];
const modificationDetails = new Map(modifications.flatMap(([, entries]) =>
    entries.map(([id, title, detail]) => [id, { title, detail }])));
const maxModifications = 4;
const headgear = [
    ['helmet_68g', 'Котелок 68Г'],
    ['helmet_vityaz', 'Витязь 4В76'], ['helmet_udarnik', 'Ударник'], ['helmet_udarnik_m', 'Ударник-М'],
    ['helmet_pervoprohodets', 'Первопроходец'], ['helmet_blockpost', 'Блокпост'],
    ['helmet_voevoda', 'Воевода'], ['helmet_kuznets', 'Кузнец'],
    ['helmet_kysa_2', 'КыСа-2'], ['helmet_gusar', 'Гусар'], ['helmet_shz_13m', 'ШЗ-13м'],
    ['helmet_karbovanets', 'Карбованец'], ['helmet_volk_a', 'Волк-А'],
    ['mp50', 'МП-50'], ['gasmask_respirator', 'Респиратор'], ['gasmask_gp5', 'ГП-5'],
    ['gasmask_gp9v', 'ГП-9В'], ['gasmask_gp7', 'ГП-7'], ['gasmask_sp10', 'СП-10'],
    ['headwear_beret', 'Берет'], ['headwear_beanie', 'Шапка'], ['headwear_cap', 'Кепка'],
    ['headwear_panama', 'Панама'], ['headwear_ushanka', 'Ушанка'],
];
const presets = {
    base: [[], { pouches: 2, headgear: 'helmet_68g' }],
    medic: [['g56', 'g62', 'g64', 'g65'], { pouches: 2, sheath: 'filled', light: 'glowstick_belt',
        'light-on': true, dressing: 2, syringe: 2 }],
    engineer: [['g57', 'g60', 'g61', 'g62'], { pouches: 4, headgear: 'gasmask_gp5',
        grenade: 'rgd5', tool: 4, light: 'flashlight_belt', 'light-on': true }],
    explorer: [['g57', 'g68', 'g69', 'g70'], { pouches: 2, headgear: 'helmet_udarnik',
        'extra-headgear': 'gasmask_gp7', detector: true, radio: true, artifact: true }],
    sheriff: [['g56', 'g72', 'g73', 'g74'], { pouches: 2, sheath: 'empty', holster: 'filled',
        ties: 15, pistol: 12, rifle: 12, intermediate: 14, shell: 12 }],
    pouches: [['g56', 'g57', 'g76'], { pouches: 5, magazines: 2 }],
};
const pouchNames = {
    utility: 'Вещевой', medical: 'Медицинский', magazine: 'Магазинный',
    ammo: 'Патронный', grenade: 'Гранатный', plate: 'Для бронеплит',
};
const pouchKinds = Object.keys(pouchNames).filter(kind => kind !== 'plate');
// Штатные визуальные комплекты из app/data/equipment_catalog.json.
const readyVests = [
    ['Разгрузка 4В77', [['medical', 1], ['magazine', 4]]],
    ['Жилет «Взломщик»', [['medical', 1], ['grenade', 2], ['magazine', 2]]],
    ['Жилет «Стрелок»', [['ammo', 1], ['grenade', 1], ['medical', 1], ['magazine', 3]]],
    ['Разгрузка 4В227', [['medical', 2], ['magazine', 3], ['grenade', 2]], true],
    ['Разгрузка ВиТ-101', [['grenade', 2], ['medical', 2], ['magazine', 6]]],
    ['Жилет «Охотник»', [['magazine', 1], ['medical', 2], ['magazine', 2], ['ammo', 1]]],
    ['Жилет «Гора»', [['grenade', 3], ['medical', 3], ['magazine', 1]]],
    ['Разгрузка «Тактик»', [['grenade', 4], ['magazine', 4], ['medical', 2]], true],
    ['Разгрузка «Черногорец»', [['medical', 4], ['utility', 1], ['magazine', 3], ['grenade', 1]]],
    ['Разгрузка ВиТ-404', [['grenade', 2], ['medical', 1], ['magazine', 6]], true],
    ['Разгрузка СБДЖ', [['utility', 2], ['magazine', 4], ['grenade', 2], ['medical', 2]]],
];
const byId = id => document.getElementById(id);
const picker = byId('mod-picker');
const selectedList = byId('selected-mods');
const preset = byId('preset');
const viewer = byId('viewer');
const loading = byId('loading');
const ammoKinds = ['pistol', 'rifle', 'intermediate', 'shell'];
const hands = ['left', 'right'];
const optionalFields = {
    g56: ['sheath'], g57: ['extra-headgear'], g60: ['grenade'], g61: ['tool'],
    g62: ['light'], g64: ['dressing'], g65: ['syringe'], g68: ['detector'], g69: ['radio'],
    g70: ['artifact'], g72: ['rope', 'ties'], g73: ['holster'], g76: ['magazines'],
};
const countFields = ['pouches', 'magazines', 'tool', 'dressing', 'syringe', 'ties', ...ammoKinds];
const checkFields = ['detector', 'radio', 'artifact', 'rope', 'light-on'];
const presetFields = [...countFields, ...checkFields, 'headgear', 'extra-headgear', 'sheath', 'holster', 'light', 'grenade'];
const selected = new Set();
const vestPicker = byId('vest');
const armorPicker = byId('armor-model');
const armorColor = byId('armor-color');
const backpackPicker = byId('backpack');
const backpackColor = byId('backpack-color');
const helmetPicker = byId('preview-helmet');
const emblemPlacement = byId('emblem-placement');
const emblemGroup = byId('emblem-group');
const emblemPng = byId('emblem-png');
const emblemFeedback = byId('emblem-feedback');
let emblems = {};
const vestLoaders = new Map();
const customPouches = [];
const maxVestPouches = 20;
const cameraAngles = {
    front: new THREE.Vector3(0, .12, 1), side: new THREE.Vector3(1, .12, 0),
    back: new THREE.Vector3(0, .12, -1), top: new THREE.Vector3(0, 1, .01),
};
let stance = 'standing';
let gearCloseup = false;
let model;
let stage;

picker.add(new Option('Добавить модификацию…', ''));
for (const [branch, entries] of modifications) {
    const group = document.createElement('optgroup');
    group.label = branch;
    for (const [id, name] of entries) group.append(new Option(name, id));
    picker.append(group);
}
for (const id of ['headgear', 'extra-headgear']) {
    const select = byId(id);
    select.add(new Option('Пусто', ''));
    for (const [value, title] of headgear) select.add(new Option(title, value));
}
vestPicker.add(new Option('Без разгрузки', ''));
armorPicker.add(new Option('Без брони', ''));
for (const [key, { name }] of Object.entries(ARMOR_MODELS)) armorPicker.add(new Option(name, key));
for (const [key, [, name]] of Object.entries(ARMOR_COLORS)) armorColor.add(new Option(name, key));
vestPicker.add(new Option('Модульная основа', 'custom'));
readyVests.forEach(([name], index) => vestPicker.add(new Option(name, String(index))));
backpackPicker.add(new Option('Без рюкзака', ''));
for (const [key, name] of Object.entries(BACKPACK_MODELS)) backpackPicker.add(new Option(name, key));
for (const [key, [, name]] of Object.entries(BACKPACK_COLORS)) backpackColor.add(new Option(name, key));
for (const kind of pouchKinds) byId('vest-pouch-type').add(new Option(pouchNames[kind], kind));
const beltPouchSelectors = Array.from({length: 5}, (_, index) => {
    const field = document.createElement('label');
    field.className = 'field';
    const select = document.createElement('select');
    for (const kind of pouchKinds) select.add(new Option(pouchNames[kind], kind));
    select.addEventListener('change', () => {
        preset.value = '';
        updateLoadout();
    });
    field.append(`Подсумок ${index + 1}`, select);
    byId('belt-pouch-types').append(field);
    return select;
});

function showSettings(section) {
    for (const button of document.querySelectorAll('[data-settings]')) {
        const active = button.dataset.settings === section;
        button.setAttribute('aria-pressed', active);
        byId(button.getAttribute('aria-controls')).hidden = !active;
    }
    byId('settings').scrollTop = 0;
}

function updateEmblemControls(armor) {
    const slot = emblemPlacement.value;
    const entry = emblems[slot];
    const missingHelmet = slot.endsWith('Helmet') && !armor?.helmet && !helmetPicker.value;
    byId('preview-helmet-field').hidden = Boolean(armor?.helmet);
    byId('integrated-helmet-note').hidden = !armor?.helmet;
    byId('emblem-placement-note').hidden = !missingHelmet;
    emblemGroup.disabled = emblemPng.disabled = missingHelmet;
    for (const option of emblemPlacement.options) {
        option.textContent = EMBLEM_PLACEMENTS[option.value] + (emblems[option.value] ? ' ✓' : '');
    }
    emblemGroup.querySelector('option[value="png"]')?.remove();
    if (entry?.png) emblemGroup.add(new Option('Загруженный PNG', 'png'));
    emblemGroup.value = entry?.png ? 'png' : (entry?.group || '');
}

function showEmblemError(message = '') {
    emblemFeedback.textContent = message;
    emblemFeedback.hidden = !message;
}

function getVest() {
    const key = vestPicker.value;
    const custom = key === 'custom';
    const stock = key && !custom ? readyVests[Number(key)] : null;
    const [, groups = [], hasLoader = false] = stock || [];
    byId('custom-vest').hidden = !custom;
    byId('vest-loader-field').hidden = !(custom || hasLoader);
    byId('vest-loader').value = vestLoaders.get(key) ?? (hasLoader ? 'empty' : '');
    byId('vest-loader').options[0].disabled = Boolean(hasLoader);
    const description = byId('vest-description');
    description.hidden = custom;
    const totals = new Map();
    for (const [kind, count] of groups) totals.set(kind, (totals.get(kind) || 0) + count);
    description.textContent = stock
        ? [...totals].map(([kind, count]) => `${pouchNames[kind]} ×${count}`).join(' · ')
        : 'Выберите разгрузку.';
    if (!key) return;
    const pouches = custom ? [...customPouches, ...Array(Number(byId('vest-plates').value)).fill('plate')]
        : groups.flatMap(([kind, count]) => Array(count).fill(kind));
    return { pouches, loader: byId('vest-loader').value, armor: Boolean(armorPicker.value) || byId('armor').checked };
}

function updateCustomPouches() {
    byId('add-vest-pouch').disabled = customPouches.length >= maxVestPouches;
    byId('vest-pouches').replaceChildren(...customPouches.map((kind, index) => {
        const row = document.createElement('li');
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = '×';
        remove.setAttribute('aria-label', `Снять подсумок ${index + 1} «${pouchNames[kind]}»`);
        remove.addEventListener('click', () => {
            customPouches.splice(index, 1);
            updateCustomPouches();
            updateLoadout();
            byId('add-vest-pouch').focus();
        });
        row.append(`${index + 1}. ${pouchNames[kind]}`, remove);
        return row;
    }));
}

function updateModifications() {
    picker.disabled = selected.size === maxModifications;
    picker.value = '';
    byId('mod-count').value = `${selected.size} / ${maxModifications}`;
    for (const option of picker.options) option.disabled = selected.has(option.value);
    selectedList.replaceChildren();
    for (const id of selected) {
        const { title, detail } = modificationDetails.get(id);
        const item = document.createElement('li');
        const caption = document.createElement('div');
        const description = document.createElement('small');
        description.textContent = detail;
        caption.append(title, description);
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = '×';
        remove.setAttribute('aria-label', 'Снять модификацию «' + title + '»');
        remove.addEventListener('click', () => {
            selected.delete(id);
            preset.value = '';
            updateModifications();
            updateLoadout();
            picker.focus();
        });
        item.append(caption, remove);
        selectedList.append(item);
    }
    for (const [id, fields] of Object.entries(optionalFields)) {
        for (const field of fields) {
            const element = byId(field);
            element.closest('label').hidden = !selected.has(id);
            if (selected.has(id)) continue;
            if (element.type === 'checkbox') element.checked = false;
            else if (element.type === 'number') element.value = 0;
            else element.selectedIndex = 0;
        }
    }
    byId('expansion-note').hidden = !selected.has('g57');
    byId('cartridges').hidden = !selected.has('g74');
    if (!selected.has('g74')) {
        for (const kind of ammoKinds) byId(kind).value = 0;
    }
}

function readCount(id, max = Number(byId(id).max)) {
    const field = byId(id);
    const number = Math.min(max, Math.max(0, Math.trunc(field.valueAsNumber || 0)));
    field.value = number;
    return number;
}

function updateLoadout(changed) {
    const sheath = byId('sheath').value;
    const primaryGear = byId('headgear').value;
    const extraGear = byId('extra-headgear').value;
    const grenade = byId('grenade').value;
    byId('extra-headgear').disabled = !primaryGear && !extraGear;
    const pouchLimit = 2 + (selected.has('g57') && !extraGear ? 2 : 0) + (selected.has('g56') && !sheath ? 1 : 0);
    byId('pouches').max = pouchLimit;
    byId('ties').disabled = byId('rope').checked;
    if (byId('rope').checked) byId('ties').value = 0;
    byId('light-on').closest('label').hidden = !byId('light').value;

    const pocketCount = readCount('pouches');
    const pouchModels = beltPouchSelectors.slice(0, pocketCount).map(select => select.value);
    pouchModels.push(...Array(readCount('magazines')).fill('magazine'));
    beltPouchSelectors.forEach((select, index) => { select.closest('label').hidden = index >= pocketCount; });
    const belt = {
        pouches: pouchModels.length, pouchKinds: pouchModels,
        headgear: [primaryGear, extraGear].filter(Boolean),
        sheath, tool: readCount('tool'), dressing: readCount('dressing'), syringe: readCount('syringe'),
        grenade: Number(Boolean(grenade)), grenadeModel: grenade, detector: Number(byId('detector').checked),
        radio: Number(byId('radio').checked), artifact: Number(byId('artifact').checked),
        rope: byId('rope').checked, ties: readCount('ties'),
    };
    if (selected.has('g73')) belt.holster = byId('holster').value;
    if (selected.has('g74')) {
        const order = ammoKinds.filter(kind => kind !== changed);
        if (ammoKinds.includes(changed)) order.push(changed);
        const counts = {};
        let remaining = 50;
        for (const kind of order) {
            counts[kind] = readCount(kind, remaining);
            remaining -= counts[kind];
        }
        for (const kind of ammoKinds) byId(kind).max = counts[kind] + remaining;
        belt.ammo = ammoKinds.flatMap(kind => Array(counts[kind]).fill(kind));
        belt.armor = Boolean(armorPicker.value) || byId('armor').checked;
        byId('ammo-count').value = `${50 - remaining} / 50`;
    }
    const wearBelt = byId('belt-equipped').checked;
    const vest = getVest();
    const backpack = backpackPicker.value;
    const armor = ARMOR_MODELS[armorPicker.value];
    const helmet = armor?.helmet ? '' : helmetPicker.value;
    updateEmblemControls(armor);
    byId('armor-color-field').hidden = !armor;
    byId('armor').closest('label').hidden = Boolean(armor);
    byId('top').disabled = Boolean(armor && armor.style !== 'carrier');
    byId('bottom').disabled = Boolean(armor && !['carrier', 'jacket'].includes(armor.style));
    byId('backpack-color-field').hidden = !backpack;
    const light = wearBelt && byId('light').value;
    const lightColor = { flashlight_belt: '#fff3d6', his_belt: '#abd86b', glowstick_belt: '#e4c975' };
    const devices = light ? { [light]: byId('light-on').checked ? lightColor[light] : null } : {};
    if (!model) return;
    const shadowPose = model.userData.shadowPoseRevision;
    applyCharacterAppearanceModel(model, {
        top: byId('top').value, bottom: byId('bottom').value, belt: wearBelt ? belt : undefined,
        vest,
        gear: [armor && `armor_${armorPicker.value}`, backpack, helmet].filter(Boolean),
        emblems,
        armorColor: armorColor.value, backpackColor: backpackColor.value,
        heldGrenades: Object.fromEntries(hands.map(side => [side, byId('grenade-' + side).value])),
    }, stance, { immediate: true, devices });
    model.updateMatrixWorld(true);
    // Источник на поясе создаётся из копии игровой модели. Яркость его вставки
    // берём из состояния крепления, чтобы отличать включённый прибор.
    const mountedLight = model.getObjectByName('belt_gear_device_' + light);
    mountedLight?.traverse(part => {
        if (part.material?.name.endsWith('_emitter')) {
            part.material.emissive.set(devices[light] || '#000000');
        }
    });
    if (model.userData.shadowPoseRevision !== shadowPose) stage.renderer.shadowMap.needsUpdate = true;
    stage.render();
}

function applyPreset(name) {
    const [ids, values] = presets[name];
    selected.clear();
    byId('belt-equipped').checked = true;
    for (const field of beltPouchSelectors) field.value = name === 'medic' ? 'medical' : 'utility';
    for (const id of ids) selected.add(id);
    for (const id of presetFields) {
        const field = byId(id);
        if (field.type === 'checkbox') field.checked = Boolean(values[id]);
        else if (field.type === 'number') field.value = values[id] ?? 0;
        else field.value = values[id] ?? (id === 'holster' ? 'empty' : '');
    }
    updateModifications();
    updateLoadout();
}

function reframe(view = null) {
    if (!model) return;
    const { camera, controls, render } = stage;
    const hips = model.getObjectByName('Hips');
    const target = new THREE.Vector3();
    const chest = model.getObjectByName('Chest');
    if (gearCloseup && hips && chest) {
        hips.getWorldPosition(target);
        target.lerp(chest.getWorldPosition(new THREE.Vector3()), .56);
        if (stance === 'prone') target.y += .12;
    } else {
        target.set(0, {standing: .90, sitting: .58, prone: .26}[stance], 0);
    }
    const angle = view
        ? (cameraAngles[view]?.clone() || new THREE.Vector3(.67, .28, 1))
        : camera.position.clone().sub(controls.target).normalize();
    if (view && view !== 'top' && stance === 'prone') angle.y = view === 'side' ? .32 : .72;
    angle.normalize();
    const aspectScale = Math.max(1, .95 / camera.aspect);
    controls.target.copy(target);
    camera.position.copy(target).addScaledVector(angle, (gearCloseup ? 1.56 : 3.18) * aspectScale);
    controls.update();
    render();
}

async function setStance(pose, view = null) {
    stance = pose;
    for (const button of document.querySelectorAll('[data-pose]')) {
        button.setAttribute('aria-pressed', button.dataset.pose === pose);
    }
    if (pose === 'prone') await preloadCharacterCollapse();
    if (stance !== pose) return;
    updateLoadout();
    reframe(view);
}

picker.addEventListener('change', () => {
    if (!modificationDetails.has(picker.value) || selected.size >= maxModifications) return;
    selected.add(picker.value);
    preset.value = '';
    updateModifications();
    updateLoadout();
});
preset.addEventListener('change', () => { if (preset.value) applyPreset(preset.value); });
for (const id of presetFields) {
    byId(id).addEventListener('change', () => {
        preset.value = '';
        updateLoadout(id);
    });
}
for (const id of ['top', 'bottom']) byId(id).addEventListener('change', () => updateLoadout());
for (const id of ['belt-equipped', 'armor', 'armor-model', 'armor-color', 'backpack', 'backpack-color', 'vest-plates']) {
    byId(id).addEventListener('change', () => updateLoadout());
}
helmetPicker.addEventListener('change', () => updateLoadout());
emblemPlacement.addEventListener('change', () => {
    showEmblemError();
    updateEmblemControls(ARMOR_MODELS[armorPicker.value]);
});
emblemGroup.addEventListener('change', () => {
    const slot = emblemPlacement.value;
    const group = emblemGroup.value;
    if (group === 'png') return;
    if (group) emblems[slot] = { group };
    else delete emblems[slot];
    showEmblemError();
    updateLoadout();
});
emblemPng.addEventListener('change', async () => {
    const file = emblemPng.files?.[0];
    emblemPng.value = '';
    if (!file) return;
    const slot = emblemPlacement.value;
    const loadout = emblems;
    const existing = loadout[slot];
    showEmblemError();
    try {
        const png = await prepareEmblemPng(file);
        if (emblems !== loadout || loadout[slot] !== existing) return;
        loadout[slot] = { png };
        updateLoadout();
    } catch (error) {
        if (emblems === loadout && emblemPlacement.value === slot) {
            showEmblemError(error.message || 'Не удалось прочитать PNG');
        }
    }
});
vestPicker.addEventListener('change', () => {
    if (vestPicker.value === 'custom') showSettings('vest');
    updateLoadout();
});
byId('vest-loader').addEventListener('change', event => {
    vestLoaders.set(vestPicker.value, event.target.value);
    updateLoadout();
});
byId('add-vest-pouch').addEventListener('click', () => {
    if (customPouches.length >= maxVestPouches) return;
    customPouches.push(byId('vest-pouch-type').value);
    updateCustomPouches();
    updateLoadout();
});
document.querySelectorAll('[data-settings]').forEach(button => {
    button.addEventListener('click', () => showSettings(button.dataset.settings));
});
document.querySelectorAll('[data-view]').forEach(button => {
    button.addEventListener('click', () => reframe(button.dataset.view));
});
document.querySelectorAll('[data-pose]').forEach(button => {
    button.addEventListener('click', () => setStance(button.dataset.pose));
});
function setFocus(value) {
    gearCloseup = value;
    byId('focus').setAttribute('aria-pressed', value);
    byId('focus').textContent = value ? 'Весь персонаж' : 'Крупный план';
}
byId('focus').addEventListener('click', () => {
    setFocus(!gearCloseup);
    reframe();
});
byId('camera').addEventListener('click', () => reframe('default'));
byId('reset').addEventListener('click', () => {
    preset.value = '';
    for (const side of hands) byId('grenade-' + side).value = '';
    byId('top').selectedIndex = 0;
    byId('bottom').selectedIndex = 0;
    byId('armor').checked = false;
    armorPicker.value = '';
    armorColor.value = 'original';
    vestPicker.value = '';
    backpackPicker.value = '';
    backpackColor.value = 'olive';
    helmetPicker.value = '';
    emblemPlacement.selectedIndex = 0;
    emblems = {};
    showEmblemError();
    byId('vest-plates').value = '0';
    vestLoaders.clear();
    customPouches.length = 0;
    updateCustomPouches();
    showSettings('belt');
    applyPreset('base');
    byId('headgear').value = '';
    setFocus(false);
    setStance('standing', 'default');
});

async function start() {
    helmetPicker.add(new Option('Без шлема', ''));
    for (const [key, name] of headgear) {
        if (key.startsWith('helmet_')) helmetPicker.add(new Option(name, key));
    }
    for (const [key, label] of Object.entries(EMBLEM_PLACEMENTS)) emblemPlacement.add(new Option(label, key));
    emblemGroup.add(new Option('Без эмблемы', ''));
    for (const group of PRESET_EMBLEMS) emblemGroup.add(new Option(group, group));
    for (const [key, name] of Object.entries(GRENADE_MODELS)) byId('grenade').add(new Option(name, key));
    for (const side of hands) {
        const select = byId('grenade-' + side);
        for (const [key, name] of Object.entries(GRENADE_MODELS)) select.add(new Option(name, key));
        select.addEventListener('change', () => updateLoadout());
    }
    updateCustomPouches();
    updateModifications();
    updateLoadout();
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.shadowMap.autoUpdate = false;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x29312c);
    scene.fog = new THREE.Fog(0x29312c, 4.8, 11);
    const root = new THREE.Group();
    scene.add(root, new THREE.HemisphereLight(0xe5edec, 0x9e9685, 1.46));
    const sun = new THREE.DirectionalLight(0xffedd6, 1.85);
    sun.position.set(2.5, 4, 3.8);
    sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -2, right: 2, top: 2, bottom: -2, near: .1, far: 10 });
    sun.shadow.bias = -.0003;
    sun.castShadow = true;
    const fill = new THREE.DirectionalLight(0xb7d0eb, 1.05);
    fill.position.set(-3, 2, -3);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(24, 24),
        new THREE.MeshStandardMaterial({ color: 0x4c5346, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    const grid = new THREE.GridHelper(24, 48, 0x646e60, 0x596153);
    grid.position.y = .001;
    scene.add(sun, fill, ground, grid);
    const camera = new THREE.PerspectiveCamera(42, 1, .025, 26);
    camera.position.set(1.8, 1.65, 2.6);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.minDistance = .36;
    controls.maxDistance = 9;
    let renderQueued = false;
    const render = () => {
        if (renderQueued) return;
        renderQueued = true;
        requestAnimationFrame(() => {
            renderQueued = false;
            renderer.render(scene, camera);
        });
    };
    stage = { renderer, camera, controls, render };
    controls.addEventListener('change', render);
    viewer.prepend(renderer.domElement);
    new ResizeObserver(([entry]) => {
        const { width, height } = entry.contentRect;
        if (!width || !height) return;
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
        renderer.setSize(width, height, false);
        render();
    }).observe(viewer);
    model = await new Promise((resolve, reject) =>
        mountLocationModel(root, HUMAN_APPEARANCE_ASSET, HUMAN_APPEARANCE_DIMENSIONS, resolve, reject));
    root.add(model);
    model.userData.onAppearanceTextureReady = render;
    model.traverse(part => {
        if (!part.isMesh) return;
        part.castShadow = true;
        part.receiveShadow = true;
    });
    updateLoadout();
    reframe('default');
    viewer.dataset.ready = 'true';
    loading.hidden = true;
    void preloadCharacterCollapse();
}

start().catch(error => {
    console.error(error);
    loading.textContent = 'Не удалось загрузить модель персонажа. Откройте страницу в Chrome или Edge.';
});
