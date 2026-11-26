import { AnimationMixer, BackSide, Box3, DoubleSide, LoopOnce, MathUtils, SkinnedMesh, Vector3 } from 'three';
import { createCharacterFootIK, fitCharacterFeet, restoreCharacterFeet, rotateJoint } from './characterFootIK.js';
import { applyCharacterLedgeClimb, createCharacterLedgeClimb, restoreCharacterLedgeClimb } from './characterLedgeClimb.js';
import { applyCharacterBelt } from './characterBelt.js';
import { cacheCharacterVariantTraversal } from './characterVariantTraversal.js';
import { BACKPACK_COLORS, BACKPACK_MODELS, equippedBackpackModel } from './characterBackpack.js';
import { createGrenadeModel, GRENADE_MODELS } from './characterGrenades.js';
import { applyCharacterTorsoGear, tintCharacterBackpack } from './characterVest.js';
import { applyCharacterArmor, ARMOR_COLORS, ARMOR_MODELS, armorModel, armorPalette, armorUnderlayer } from './characterArmor.js';
import { applyCharacterEmblems, normalizeEmblems } from './characterEmblems.js';
import { VEST_POUCH_MODELS } from './inventoryContainers.js';
import { applyPdaTap, createPdaTap, restorePdaTap } from './characterPdaPose.js';

export const PDA_SCREEN_COLOR = '#b6ded0';

export const DEFAULT_CHARACTER_APPEARANCE = Object.freeze({
    top: 'sweater', bottom: 'jeans', hair: 'short', hairColor: 'brown',
    sweaterColor: 'green', jeansColor: 'blue', tacticalColor: 'charcoal', huntingColor: 'olive', expression: 'calm',
    leatherCoatColor: 'black', trenchCoatColor: 'brown',
    nvgPosition: 'down', visorPosition: 'down',
    beretColor: 'navy', beanieColor: 'gray', capColor: 'olive', panamaColor: 'khaki',
    balaclavaColor: 'charcoal', ghostMaskColor: 'charcoal',
    ushankaColor: 'gray',
    vityazColor: 'olive', udarnikColor: 'green', udarnikMColor: 'black', pervoprohodetsColor: 'green',
    kysa2Color: 'black', gusarColor: 'olive', shz13mColor: 'olive', karbovanetsColor: 'black', volkAColor: 'black',
    respiratorColor: 'black', gp5Color: 'white', gp9vColor: 'black', gp7Color: 'black', sp10Color: 'black',
    workGlovesColor: 'original', leatherGlovesColor: 'original', fingerlessGlovesColor: 'original',
    militaryGlovesColor: 'original', militaryM2GlovesColor: 'original',
    backpackColor: 'olive',
    armorColor: 'original',
});

export const GEAR_COLORS = Object.freeze({
    charcoal: ['#4c4d4a', 'Графитовый'], gray: ['#77746d', 'Серый'],
    brown: ['#705a49', 'Коричневый'], olive: ['#6b704c', 'Оливковый'],
    khaki: ['#968666', 'Хаки'], navy: ['#526174', 'Тёмно-синий'],
    burgundy: ['#78515a', 'Бордовый'],
});
const MASK_CLOTH_BASE = '#515556';
const MASK_COLORS = Object.freeze({
    black: ['#242527', 'Чёрный'],
    dark_gray: ['#404447', 'Тёмно-серый'],
    ...GEAR_COLORS,
    charcoal: [MASK_CLOTH_BASE, 'Графитовый'],
    brown: ['#755544', 'Коричневый'],
});
const HELMET_COLORS = Object.freeze({
    green: ['#6f8272', 'Зелёный'], sand: ['#b9a57e', 'Песочный'],
    black: ['#4b4d51', 'Чёрный'], olive: ['#79805a', 'Олива'],
});
const USHANKA_COLORS = Object.freeze({
    gray: ['#ffffff', 'Тёмно-серый'], brown: ['#ffcca0', 'Коричневый'],
});
const GAS_MASK_COLORS = Object.freeze({
    white: ['#e9e3d9', 'Белый'], black: ['#525456', 'Чёрный'],
});
const GLOVE_TONES = Object.freeze({
    gloves_work: '#747975', gloves_leather: '#434039', gloves_fingerless: '#4b4238',
    gloves_military: '#63674a', gloves_military_m2: '#42484a',
});
const GLOVE_COLORS = Object.freeze({
    black: ['#313232', 'Чёрный'], gray: ['#686b6d', 'Серый'], brown: ['#6c4938', 'Коричневый'],
    olive: ['#646b4d', 'Оливковый'], khaki: ['#948268', 'Хаки'],
});

export function gearColorPalette(gear) {
    if (Object.hasOwn(BACKPACK_MODELS, gear)) return BACKPACK_COLORS;
    if (GLOVE_TONES[gear]) return { original: [GLOVE_TONES[gear], 'Исходный'], ...GLOVE_COLORS };
    if (gear === 'headwear_ushanka') return USHANKA_COLORS;
    if (gear.startsWith('helmet_')) return HELMET_COLORS;
    if (gear.startsWith('gasmask_')) return GAS_MASK_COLORS;
    return gear.startsWith('mask_') ? MASK_COLORS : GEAR_COLORS;
}

export const GEAR_COLOR_FIELDS = Object.freeze({
    headwear_beret: ['beretColor', 'Цвет берета'], headwear_beanie: ['beanieColor', 'Цвет шапки'],
    headwear_cap: ['capColor', 'Цвет кепки'], headwear_panama: ['panamaColor', 'Цвет панамы'],
    headwear_ushanka: ['ushankaColor', 'Цвет ушанки', ['ushanka_canvas', 'ushanka_fur']],
    mask_balaclava: ['balaclavaColor', 'Цвет балаклавы'],
    mask_ghost: ['ghostMaskColor', 'Цвет ткани «Призрака»'],
    helmet_vityaz: ['vityazColor', 'Цвет Витязя', 'shell'],
    helmet_udarnik: ['udarnikColor', 'Цвет Ударника', 'shell'],
    helmet_udarnik_m: ['udarnikMColor', 'Цвет Ударника-М', 'shell'],
    helmet_pervoprohodets: ['pervoprohodetsColor', 'Цвет Первопроходца', 'shell'],
    helmet_kysa_2: ['kysa2Color', 'Цвет КыСа-2', 'shell'],
    helmet_gusar: ['gusarColor', 'Цвет Гусара', 'shell'],
    helmet_shz_13m: ['shz13mColor', 'Цвет ШЗ-13м', 'shell'],
    helmet_karbovanets: ['karbovanetsColor', 'Цвет Карбованца', 'shell'],
    helmet_volk_a: ['volkAColor', 'Цвет Волка-А', 'shell'],
    gasmask_respirator: ['respiratorColor', 'Цвет респиратора', 'rubber'],
    gasmask_gp5: ['gp5Color', 'Цвет ГП-5', 'rubber'],
    gasmask_gp9v: ['gp9vColor', 'Цвет ГП-9В', 'rubber'],
    gasmask_gp7: ['gp7Color', 'Цвет ГП-7', 'rubber'],
    gasmask_sp10: ['sp10Color', 'Цвет СП-10', 'rubber'],
    gloves_work: ['workGlovesColor', 'Цвет рабочих перчаток', ['cosmetic_glove_work']],
    gloves_leather: ['leatherGlovesColor', 'Цвет кожаных перчаток', ['cosmetic_glove_leather']],
    gloves_fingerless: ['fingerlessGlovesColor', 'Цвет перчаток без пальцев', ['cosmetic_glove_fingerless']],
    gloves_military: ['militaryGlovesColor', 'Цвет военных перчаток', ['cosmetic_glove_military']],
    gloves_military_m2: ['militaryM2GlovesColor', 'Цвет военных перчаток М2', ['cosmetic_glove_military_m2']],
    backpack_standard: ['backpackColor', 'Цвет рюкзака', [], Object.keys(BACKPACK_MODELS)],
});

const HAIR_COLORS = Object.freeze({ black: '#252321', brown: '#483226', blond: '#a88956' });
const SWEATER_COLORS = Object.freeze({ black: '#353637', green: '#626c50', blue: '#4a6178' });
const JEANS_COLORS = Object.freeze({ black: '#34383a', green: '#4b5447', blue: '#354e65' });
const TACTICAL_COLORS = Object.freeze({ charcoal: '#41464a', khaki: '#8b7958' });
const HUNTING_COLORS = Object.freeze({ olive: '#656b42', brown: '#755b45' });
const LEATHER_COAT_COLORS = Object.freeze({ black: '#353332', brown: '#5f4233' });
const TRENCH_COAT_COLORS = Object.freeze({ black: '#38383a', brown: '#776349', navy: '#35445a' });
const FULL_FACE_HELMETS = new Set(['helmet_blockpost', 'helmet_voevoda', 'helmet_kuznets']);
const FRAGMENT_GLASS_MODELS = new Set(['glasses_stekiko', 'glasses_armlife', 'glasses_spasbrat', 'glasses_voenzhizn']);
const EXPOSED_EAR_HELMETS = new Set(['helmet_68g', 'helmet_udarnik']);
const VISOR_HELMETS = new Set(['helmet_kysa_2', 'helmet_gusar', 'helmet_shz_13m', 'helmet_karbovanets', 'helmet_volk_a']);
const NIGHT_VISION_DEVICES = new Set(['pnv1p', 'sidr', 'supernova']);
const COSMETIC_NAMES = {
    gloves: ['gloves', [['medical', 'Медицинские'], ['work', 'Рабочие'], ['leather', 'Кожаные'],
        ['fingerless', 'Без пальцев'], ['wraps', 'Обвязки на руки'], ['military', 'Военные'],
        ['military_m2', 'Военные М2']]],
    glasses: ['glasses', [['deglass', 'Солнцезащитные очки ДеГласс'], ['caucasus', 'Солнцезащитные очки Кавказский Лик'],
        ['pilot', 'Солнцезащитные очки Пилот'], ['welding', 'Сварочные защитные очки'],
        ['stekiko', 'Противоосколочные очки СтекИКо'], ['armlife', 'Противоосколочные очки АрмЛайф'],
        ['spasbrat', 'Противоосколочные очки СпасБрат'], ['voenzhizn', 'Противоосколочные очки ВоенЖизнь']]],
    headphones: ['headphones', [['gssh', 'ГСШ-01'], ['proushi', 'ПроУши'], ['strelok', 'Стрелок-2'],
        ['zashush', 'ЗащУш'], ['tactickit', 'ТактикКiт'], ['plugs', 'Беруши'], ['plugs_m', 'Беруши-М']]],
    ring: ['ring', [['silver', 'Кольцо'], ['gold', 'Золотое Кольцо']]],
    necklace: ['necklace', [['silver', 'Цепочка'], ['gold', 'Золотая цепочка'], ['heavy', 'Золотая цепь'],
        ['amulet', 'Амулет'], ['amulet_gold', 'Золотой амулет']]],
    earrings: ['earrings', [['silver', 'Серьги'], ['gold', 'Золотые серьги']]],
    bracelet1: ['bracelet_right', [['silver', 'Браслет'], ['gold', 'Золотой браслет']]],
    bracelet2: ['bracelet_left', [['silver', 'Браслет'], ['gold', 'Золотой браслет']]],
};
const EQUIPMENT_MODELS = {
    armor: Object.entries(ARMOR_MODELS).map(([key, { name }]) => ['armor_' + key,
        new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[её]/gu, '[её]') + '$', 'iu'), name]),
    gasMask: [
        ['mp50', /(?:^|[^\p{L}\p{N}_])мп[\s\-–‑]*50(?![\p{L}\p{N}_])/iu],
        ['gasmask_respirator', /^(?:противогаз\s+)?респиратор$/iu],
        ['gasmask_gp5', /^(?:противогаз\s+)?гп[\s\-–‑]*5$/iu],
        ['gasmask_gp9v', /^(?:противогаз\s+)?гп[\s\-–‑]*9[вv]$/iu],
        ['gasmask_gp7', /^(?:противогаз\s+)?гп[\s\-–‑]*7$/iu],
        ['gasmask_sp10', /^(?:противогаз\s+)?сп[\s\-–‑]*10$/iu],
    ],
    helmet: [
        ['helmet_68g', /^советский\s+кот[её]лок\s+68г$/iu], ['headwear_beret', /^берет$/iu],
        ['headwear_beanie', /^шапка$/iu], ['headwear_cap', /^кепка$/iu], ['headwear_panama', /^панама$/iu],
        ['headwear_ushanka', /^(?:прочее\s+)?ушанка$/iu],
        ['helmet_vityaz', /^(?:шлем\s+)?витязь\s+4[вbv]76$/iu],
        ['helmet_udarnik', /^(?:шлем\s+)?ударник$/iu],
        ['helmet_udarnik_m', /^(?:шлем\s+)?ударник[\s\-–‑]+м$/iu],
        ['helmet_pervoprohodets', /^(?:шлем\s+)?первопроходец$/iu],
        ['helmet_blockpost', /^(?:шлем\s+)?блокпост$/iu],
        ['helmet_voevoda', /^(?:шлем\s+)?воевода$/iu],
        ['helmet_kuznets', /^(?:шлем\s+)?кузнец$/iu],
        ['helmet_kysa_2', /^(?:шлем\s+)?кыса[\s\-–‑]+2$/iu],
        ['helmet_gusar', /^(?:шлем\s+)?гусар$/iu],
        ['helmet_shz_13m', /^(?:шлем\s+)?шз[\s\-–‑]+13м$/iu],
        ['helmet_karbovanets', /^(?:шлем\s+)?карбованец$/iu],
        ['helmet_volk_a', /^(?:шлем\s+)?волк[\s\-–‑]+а$/iu],
    ],
    mask: [['mask_balaclava', /^балаклава$/iu], ['mask_ghost', /^балаклава\s+призрак$/iu]],
    backpack: Object.entries(BACKPACK_MODELS).map(([id, name]) => [id, new RegExp(`^${name}$`, 'iu'), name]),
    ...Object.fromEntries(Object.entries(COSMETIC_NAMES).map(([slot, [prefix, variants]]) => [slot,
        variants.map(([model, name]) => [`${prefix}_${model}`, new RegExp(`^${name}$`, 'iu'), name])])),
};

const visualCategorySlots = {armor:'armor',helmet:'helmet',gas_mask:'gasMask',backpack:'backpack',
    glasses:'glasses',gloves:'gloves',headphones:'headphones',mask:'mask'};
const visualModelLabels = {
    mp50:'Противогаз МП-50',gasmask_respirator:'Респиратор',gasmask_gp5:'Противогаз ГП-5',
    gasmask_gp9v:'Противогаз ГП-9В',gasmask_gp7:'Противогаз ГП-7',gasmask_sp10:'Противогаз СП-10',
    helmet_68g:'Советский котелок 68Г',headwear_beret:'Берет',headwear_beanie:'Шапка',
    headwear_cap:'Кепка',headwear_panama:'Панама',headwear_ushanka:'Ушанка',
    helmet_vityaz:'Шлем Витязь 4В76',helmet_udarnik:'Шлем Ударник',helmet_udarnik_m:'Шлем Ударник-М',
    helmet_pervoprohodets:'Шлем Первопроходец',helmet_blockpost:'Шлем Блокпост',helmet_voevoda:'Шлем Воевода',
    helmet_kuznets:'Шлем Кузнец',helmet_kysa_2:'Шлем КыСа-2',helmet_gusar:'Шлем Гусар',
    helmet_shz_13m:'Шлем ШЗ-13м',helmet_karbovanets:'Шлем Карбованец',helmet_volk_a:'Шлем Волк-А',
    mask_balaclava:'Балаклава',mask_ghost:'Балаклава Призрак',
};

// Список строится из тех же моделей, которые уже умеет показывать персонаж.
export function equipmentVisualOptions(category, slotType) {
    if(category==='vest')return [{value:'vest_standard',label:'Разгрузка с установленными подсумками'}];
    if(category==='pouch')return Object.entries({plate:'Для бронеплиты',utility:'Вещевой',medical:'Медицинский',
        magazine:'Магазинный',ammo:'Патронный',grenade:'Гранатный'}).map(([value,label])=>({value:`pouch_${value}`,label}));
    const slot=category==='jewelry'?({ring:'ring',necklace:'necklace',amulet:'necklace',earrings:'earrings',bracelet:'bracelet1'}[slotType||'ring']):visualCategorySlots[category];
    return (EQUIPMENT_MODELS[slot]||[]).map(([value,,label])=>({value:category==='jewelry'&&slotType==='bracelet'?value.replace('bracelet_right_','bracelet_'):value,
        label:label||visualModelLabels[value]}));
}
const choices = {
    top: ['sweater', 'gorka', 'leather_coat', 'trench_coat'], bottom: ['jeans', 'gorka', 'tactical', 'hunting'], hair: ['short', 'bald'],
    expression: ['calm', 'wounded'], hairColor: Object.keys(HAIR_COLORS),
    nvgPosition: ['down', 'up'], visorPosition: ['down', 'up'],
    armorColor: Object.keys(ARMOR_COLORS),
    sweaterColor: Object.keys(SWEATER_COLORS), jeansColor: Object.keys(JEANS_COLORS),
    tacticalColor: Object.keys(TACTICAL_COLORS), huntingColor: Object.keys(HUNTING_COLORS),
    leatherCoatColor: Object.keys(LEATHER_COAT_COLORS), trenchCoatColor: Object.keys(TRENCH_COAT_COLORS),
    ...Object.fromEntries(Object.entries(GEAR_COLOR_FIELDS).map(([gear, [key]]) => [key, Object.keys(gearColorPalette(gear))])),
};

export const HUMAN_APPEARANCE_DIMENSIONS = Object.freeze({ width: 0.65, depth: 0.52, height: 1.8 });
export const HUMAN_APPEARANCE_ASSET = Object.freeze({
    dimensions: [HUMAN_APPEARANCE_DIMENSIONS.width, HUMAN_APPEARANCE_DIMENSIONS.depth, HUMAN_APPEARANCE_DIMENSIONS.height],
    visual: {
        renderMode: 'glb', modelPath: '/static/models/characters/field_male.glb?v=field-rig-71',
        authoredHeight: HUMAN_APPEARANCE_DIMENSIONS.height,
    },
});

export function normalizeCharacterAppearance(value) {
    const appearance = Object.fromEntries(Object.entries(choices).map(([key, allowed]) => [
        key, allowed.includes(value?.[key]) ? value[key] : DEFAULT_CHARACTER_APPEARANCE[key],
    ]));
    const emblems = normalizeEmblems(value?.emblems);
    if (Object.keys(emblems).length) appearance.emblems = emblems;
    appearance.gear = Array.isArray(value?.gear) ? Object.values(EQUIPMENT_MODELS)
        .map(models => models.find(([model]) => value.gear.includes(model))?.[0]).filter(Boolean) : [];
    if (appearance.gear.includes('headwear_ushanka') && value.gear.includes('headwear_ushanka_star')) {
        appearance.gear.push('headwear_ushanka_star');
    }
    if (value?.belt && typeof value.belt === 'object') {
        const belt = value.belt;
        const count = (value, maximum) => Number.isInteger(value) ? Math.min(maximum, Math.max(0, value)) : 0;
        appearance.belt = Object.fromEntries(Object.entries({
            pouches: 7, ties: 15, tool: 4, syringe: 2, dressing: 2, grenade: 1, detector: 1, radio: 1, artifact: 1,
        }).map(([kind, maximum]) => [kind, count(belt[kind], maximum)]));
        if (appearance.belt.grenade && Object.hasOwn(GRENADE_MODELS, belt.grenadeModel)) {
            appearance.belt.grenadeModel = belt.grenadeModel;
        }
        if (Array.isArray(belt.pouchKinds)) {
            appearance.belt.pouchKinds = belt.pouchKinds.filter(kind => VEST_POUCH_MODELS.includes(kind)).slice(0, 7);
        }
        if (belt.rope === true) appearance.belt.rope = true;
        if (belt.armor === true) appearance.belt.armor = true;
        for (const kind of ['holster', 'sheath']) {
            if (['empty', 'filled'].includes(belt[kind])) appearance.belt[kind] = belt[kind];
        }
        if (Array.isArray(belt.headgear)) {
            const known = new Set([...EQUIPMENT_MODELS.helmet, ...EQUIPMENT_MODELS.gasMask].map(([model]) => model));
            appearance.belt.headgear = belt.headgear.filter(model => known.has(model)).slice(0, 2);
        }
        if (Array.isArray(belt.ammo)) {
            appearance.belt.ammo = belt.ammo.filter(kind => ['pistol', 'rifle', 'intermediate', 'shell'].includes(kind)).slice(0, 50);
        }
    }
    if (Array.isArray(value?.vest?.pouches)) {
        appearance.vest = { pouches: value.vest.pouches.filter(model => VEST_POUCH_MODELS.includes(model)) };
        if (value.vest.armor === true) appearance.vest.armor = true;
        if (['empty', 'filled'].includes(value.vest.loader)) appearance.vest.loader = value.vest.loader;
    }
    for (const side of ['left', 'right']) {
        const grenade = value?.heldGrenades?.[side];
        if (typeof grenade === 'string' && Object.hasOwn(GRENADE_MODELS, grenade)) {
            (appearance.heldGrenades ??= {})[side] = grenade;
        }
    }
    return appearance;
}

function equipmentVisual(item, models, slot, customModel = true) {
    let selected=item?.attributes?.appearance_model;
    if(slot?.startsWith('bracelet')&&typeof selected==='string')selected=selected.replace(/^bracelet_(?!right_|left_)/,slot==='bracelet1'?'bracelet_right_':'bracelet_left_');
    if(customModel && models.some(([model])=>model===selected))return selected;
    for (const name of [item?.attributes?.catalog_name, item?.model, item?.name]) {
        if (typeof name !== 'string') continue;
        const trimmed = name.trim();
        const label = slot === 'gloves' ? trimmed.replace(/(?:^перчатки\s+|\s+перчатки(?=\s|$))/iu, '') : trimmed;
        const matched = models.find(([, pattern]) => pattern.test(label));
        if (matched) return matched[0];
    }
    return null;
}

export function isRespirator(item, template) {
    return equipmentVisual({...template, ...item,
        attributes: {...template?.attributes, ...item?.attributes}}, EQUIPMENT_MODELS.gasMask, undefined, false) === 'gasmask_respirator';
}

export function characterGearHasLiftableVisor(gear) {
    return gear.some(model => VISOR_HELMETS.has(model));
}

export function characterNightVisionPreviewDevices(helmet) {
    const modules = Array.isArray(helmet?.installedModules) ? helmet.installedModules : [];
    const visors = modules.filter(module => (module?.slotType ?? module?.attributes?.slot_type) === 'visor');
    const nested = visors.flatMap(visor => Array.isArray(visor.installedModules) ? visor.installedModules : []);
    const devices = {};
    for (const item of [...modules, ...nested]) {
        if ((item?.slotType ?? item?.attributes?.slot_type) !== 'nvg' && !item?.attributes?.night_vision) continue;
        const name = String(item.attributes?.source_name || item.name || '').toLowerCase();
        const model = /пнв[\s\-–‑]*1п/u.test(name) ? 'pnv1p' : name.includes('сидр') ? 'sidr'
            : name.includes('supernova') ? 'supernova' : null;
        if (model) devices[model + (item.raised ? '_raised' : '')] = null;
    }
    return devices;
}

export function isCosmeticMask(item) {
    return Boolean(equipmentVisual(item, EQUIPMENT_MODELS.mask, undefined, false));
}

export function characterEquipmentVisuals(equipment) {
    const gear = Object.entries(EQUIPMENT_MODELS).map(([slot, models]) => {
        const item = equipment?.[slot] || (slot === 'mask' ? equipment?.helmet : null);
        return item?.templateId || item?.model ? equipmentVisual(item, models, slot) : null;
    }).filter(Boolean);
    const modifications = equipment?.helmet?.modifications;
    if (gear.includes('headwear_ushanka') && Array.isArray(modifications)
        && modifications.some(modification => modification?.ruleId === 'armor-g7')) {
        gear.push('headwear_ushanka_star');
    }
    return gear;
}

const poses = ['standing', 'sitting', 'prone'];
const strideLengths = { walk: [1.28, .76], run: [1.76, 1.02], sprint: [1.91, 1.23],
    crouch_walk: [.92, .67], crawl: [.59, .53] };
const locomotionClips = new Set(Object.keys(strideLengths).flatMap(name =>
    [name, name + '_left', name + '_right', name + '_back']));
const gaitByPosture = { sitting: 'crouch_walk', prone: 'crawl' };
const collapsePoses = ['fall_back', 'fall_back_crouch', 'prone_drop', 'prone_back_drop'];
const postureTransitions = {
    standing: { sitting: 'standing_to_crouch', prone: 'standing_to_prone' },
    sitting: { standing: 'crouch_to_standing', prone: 'crouch_to_prone' },
    prone: { sitting: 'prone_to_crouch', standing: 'prone_to_standing' },
};
const transitionTargets = Object.fromEntries(Object.values(postureTransitions).flatMap(transitions =>
    Object.entries(transitions).map(([pose, clip]) => [clip, pose])));
const animatedModels = new WeakMap();
let collapseClips;
let collapseClipRequest;

export function preloadCharacterCollapse() {
    collapseClipRequest ??= import('three/addons/loaders/GLTFLoader.js')
        .then(({ GLTFLoader }) => new GLTFLoader().loadAsync('/static/models/characters/field_fall.glb?v=23'))
        .then(({ animations }) => {
            collapseClips = new Map(animations.map(clip => [clip.name, clip]));
        })
        .catch(error => console.warn('Не удалось загрузить анимации персонажа', error));
    return collapseClipRequest;
}

const deviceGrips = new WeakMap();
const coatDrapes = new WeakMap();
const coatDrapeFrames = Array.from({ length: 5 }, (_, i) => 'crouch_drape_' + (i + 1));

function updateCoatDrape(model) {
    const drape = coatDrapes.get(model);
    if (!drape) return;
    const action = animatedModels.get(model)?.current;
    const clip = action?.getClip();
    let progress = 0;
    if (clip?.name === 'standing_to_crouch' || clip?.name === 'crouch_to_standing') {
        progress = action.time / clip.duration;
        if (clip.name === 'crouch_to_standing') progress = 1 - progress;
    } else if (clip?.name === 'sitting') {
        progress = 1;
    } else if (!locomotionClips.has(clip?.name) || clip.name.startsWith('crouch_')) {
        let bend = 0;
        for (const knee of drape.knees) {
            drape.shin.set(0, 1, 0).applyQuaternion(knee.quaternion);
            bend = Math.max(bend, 1 - drape.shin.dot(drape.thigh.copy(knee.position).normalize()));
        }
        progress = MathUtils.smoothstep(bend, .36, .96);
    }
    const frame = MathUtils.clamp(progress, 0, 1) * coatDrapeFrames.length;
    for (const {mesh, indices} of drape.parts) {
        for (let i = 0; i < indices.length; i++) {
            mesh.morphTargetInfluences[indices[i]] = Math.max(0, 1 - Math.abs(frame - i - 1));
        }
    }
}
// Указательный и мизинец сходятся вдоль рукояти. Большой палец закрывает хват со стороны ладони.
const heldLightGrips = {
    flashlight: {
        Index: { curl: [.18, 1.1828, .8492, .9459], spread: [.0714, .0105] },
        Middle: { curl: [.0792, 1.2281, .8686, .96], spread: [.0075, -.0016] },
        Ring: { curl: [.0839, 1.2696, .8153, 1.0311], spread: [-.1345, .0648] },
        Pinky: { curl: [.0982, 1.0122, .8477, .9932], spread: [-.1972, .1757] },
        Thumb: { rotations: [[.1293, .1282, -.2686], [.308, .4238, -.3023], [.097, .2884, -.0905]] },
    },
    his: {
        Index: { curl: [.177, 1.1695, .8332, .9703], spread: [.1048, -.0227] },
        Middle: { curl: [.0494, 1.1751, .8752, .9967], spread: [.0517, .0077] },
        Ring: { curl: [.0785, 1.2045, .8348, 1.1464], spread: [-.104, .019] },
        Pinky: { curl: [.1763, .7105, 1.2525, 1.1053], spread: [-.1734, .0704] },
        Thumb: { rotations: [[.1471, .2295, -.258], [.1758, .336, -.241], [.0066, .2669, -.0561]] },
    },
    glowstick: {
        Index: { curl: [.1326, 1.2848, .7023, 1.0365], spread: [.1076, -.0242] },
        Middle: { curl: [.0043, 1.2179, .8352, 1.0144], spread: [.051, -.003] },
        Ring: { curl: [.0324, 1.2103, .858, 1.1259], spread: [-.1079, -.0166] },
        Pinky: { curl: [.1454, .7443, 1.2552, 1.2311], spread: [-.174, .0095] },
        Thumb: { rotations: [[.1496, .2575, -.2488], [.1614, .3056, -.2088], [-.0117, .246, .0226]] },
    },
};
// Оси трубок в правой руке соответствуют геометрии из build_field_character.py.
const heldGlowAxes = {
    his: [.0337, -.2849, .958],
    glowstick: [.0546, -.2884, .956],
};

function applyDeviceGrip(model, restore = false) {
    const state = deviceGrips.get(model);
    if (!state) return;
    if (restore) {
        if (state.tap) restorePdaTap(state.tap);
        for (const hand of state.hands) {
            for (const { bone, animated } of hand.joints) bone.quaternion.copy(animated);
            hand.wrist.quaternion.copy(hand.wristAnimation);
            hand.forearm.quaternion.copy(hand.armAnimation);
            hand.forearm.parent.quaternion.copy(hand.upperAnimation);
        }
        return;
    }
    for (const hand of state.hands) {
        for (const { bone, grip, animated } of hand.joints) {
            animated.copy(bone.quaternion);
            bone.quaternion.copy(grip);
        }
        const { wrist, forearm, wristAnimation, armAnimation, upperAnimation, kind } = hand;
        wristAnimation.copy(wrist.quaternion);
        armAnimation.copy(forearm.quaternion);
        upperAnimation.copy(forearm.parent.quaternion);
        if (collapsePoses.includes(model.userData.characterAppearancePose)) continue;
        if (kind === 'pda') poseHeldPda(model, hand, state.tap?.blend || 0);
        else if (kind === 'flashlight') aimHeldFlashlight(model, hand);
        else poseHeldGlow(model, hand);
    }
}

function poseHeldPda(model, hand, reading) {
    const { wrist, forearm, forearmRest, wristRest, wristAxis, screenNormal, direction, goal, origin, axis, rotation } = hand;
    const pose = model.userData.characterAppearancePose;
    if (reading) {
        const upperArm = forearm.parent;
        forearm.getWorldPosition(direction).sub(upperArm.getWorldPosition(origin));
        if (pose === 'prone') goal.set(-.61, -.34, .77);
        else if (pose === 'sitting') goal.set(-.42, -.50, .75);
        else goal.set(0, 0, .10);
        goal.applyQuaternion(model.getWorldQuaternion(rotation));
        if (pose === 'standing') goal.add(direction);
        goal.setLength(direction.length());
        goal.lerp(direction, 1 - reading);
        rotateJoint(upperArm, direction, goal);
    }
    wrist.getWorldPosition(direction).sub(forearm.getWorldPosition(origin));
    if (pose === 'prone') goal.set(.36, .13, .92);
    else if (pose === 'sitting') goal.set(.60, -.04, .80);
    else goal.set(.56, -.10, .82);
    if (pose !== 'prone') {
        goal.z += .16 * reading;
        goal.y += .09 * reading;
    }
    goal.normalize().applyQuaternion(model.getWorldQuaternion(rotation)).lerp(direction.normalize(), .14);
    alignHeldElbow(hand);

    // Экран поворачивается вместе с предплечьем, запястье продолжает линию руки.
    wrist.quaternion.copy(wristRest);
    axis.copy(wristAxis).applyQuaternion(wrist.quaternion);
    direction.copy(screenNormal).applyQuaternion(wrist.quaternion);
    goal.set(0, 1, -.26).applyQuaternion(model.getWorldQuaternion(rotation));
    goal.applyQuaternion(forearm.getWorldQuaternion(rotation).invert()).projectOnPlane(axis).normalize();
    const angle = Math.atan2(origin.crossVectors(direction, goal).dot(axis), direction.dot(goal));
    wrist.quaternion.premultiply(rotation.setFromAxisAngle(axis, angle));
    distributeWristTwist(hand);

    // Плечо принимает часть разворота, чтобы рукав не сжимался у локтя.
    axis.copy(forearm.position).normalize();
    rotation.copy(forearmRest).invert().premultiply(forearm.quaternion);
    direction.set(rotation.x, rotation.y, rotation.z);
    const upperRoll = 2 * Math.atan2(axis.dot(direction) * Math.sign(rotation.w), Math.abs(rotation.w));
    rotation.setFromAxisAngle(axis, MathUtils.clamp(upperRoll, -1.10, 1.10));
    forearm.parent.quaternion.multiply(rotation);
    forearm.quaternion.premultiply(rotation.invert());
}

function aimHeldFlashlight(model, hand) {
    const { wrist, forearm, side, direction, goal, origin, rotation } = hand;
    const pose = model.userData.characterAppearancePose;
    const outward = side === 'L' ? 1 : -1;
    const upperArm = forearm.parent;
    forearm.getWorldPosition(direction).sub(upperArm.getWorldPosition(origin));
    if (pose === 'prone') goal.set(outward * .72, -.65, .25);
    else goal.set(outward * .26, -.89, pose === 'sitting' ? .40 : .31);
    goal.applyQuaternion(model.getWorldQuaternion(rotation));
    rotateJoint(upperArm, direction, goal);
    // У фонаря в кулаке наклонная ось. Предплечье поднимается вперёд от локтя,
    // кисть продолжает его движение с небольшим доворотом на линию луча.
    if (pose === 'prone') goal.set(-outward * .15, .84, .52);
    else goal.set(outward * (pose === 'standing' ? .14 : .23), .93, .34);
    goal.applyQuaternion(model.getWorldQuaternion(rotation));
    alignHeldElbow(hand);

    wrist.getWorldPosition(direction);
    const wristHeight = direction.y - model.getWorldPosition(origin).y;
    // Ось фонаря на ровной площадке встречает пол примерно в 20 метрах.
    goal.set(0, -Math.max(.06, wristHeight) / 20, 1).normalize()
        .applyQuaternion(model.getWorldQuaternion(rotation));
    alignDeviceWrist(hand);
}

function poseHeldGlow(model, hand) {
    const { forearm, side, direction, goal, origin, rotation, kind } = hand;
    const pose = model.userData.characterAppearancePose;
    const outward = side === 'L' ? 1 : -1;
    const seatedGrenade = kind === 'grenade' && pose === 'sitting';
    const upperArm = forearm.parent;
    // Локоть остаётся сбоку от корпуса, в приседе ещё и снаружи колена.
    forearm.getWorldPosition(direction).sub(upperArm.getWorldPosition(origin));
    if (pose === 'prone') goal.set(outward * .70, -.65, .25);
    else if (seatedGrenade) goal.set(outward * .63, -.75, .20);
    else goal.set(outward * .17, -.94, pose === 'sitting' ? .43 : .18);
    goal.applyQuaternion(model.getWorldQuaternion(rotation));
    rotateJoint(upperArm, direction, goal);
    if (kind === 'grenade' && pose === 'prone') goal.set(outward * .08, .44, .89);
    else if (seatedGrenade) goal.set(-outward * .25, .33, .91);
    else if (kind === 'grenade') goal.set(outward * .21, .27, .94);
    else if (pose === 'prone') goal.set(-outward * .14, .51, .85);
    else goal.set(outward * (pose === 'sitting' ? .23 : .06), .39, .91);
    goal.applyQuaternion(model.getWorldQuaternion(rotation));
    alignHeldElbow(hand);

    // Трубка наклонена к плечу, чтобы кисть продолжала линию предплечья.
    goal.set(-outward * .10, .98, -.16)
        .normalize().applyQuaternion(model.getWorldQuaternion(rotation));
    alignDeviceWrist(hand);
}

function alignHeldElbow({ wrist, forearm, forearmRest, hinge, axis, direction, goal, origin, rotation, bendNormal }) {
    const upperArm = forearm.parent;
    axis.copy(forearm.position).normalize();
    goal.normalize().applyQuaternion(upperArm.getWorldQuaternion(rotation).invert());
    bendNormal.crossVectors(axis, goal).normalize();
    // Разворот плеча совмещает ось локтя с плоскостью сгиба.
    const roll = Math.atan2(origin.crossVectors(hinge, bendNormal).dot(axis), hinge.dot(bendNormal));
    upperArm.quaternion.multiply(rotation.setFromAxisAngle(axis, roll));
    goal.applyQuaternion(rotation.invert());

    // В клипе могла быть открытая или повёрнутая ладонь. Начинаем сгиб локтя с привязки скелета.
    direction.copy(wrist.position).normalize().applyQuaternion(forearmRest);
    forearm.quaternion.copy(rotation.setFromUnitVectors(direction, goal)).multiply(forearmRest);
}

function alignDeviceWrist(hand) {
    const { wrist, forearm, lensAxis, wristAxis, wristRest, axis, direction, goal, origin, rotation } = hand;
    wrist.quaternion.copy(wristRest);
    forearm.getWorldQuaternion(rotation).invert();
    goal.applyQuaternion(rotation);
    wrist.getWorldPosition(axis).sub(forearm.getWorldPosition(origin));
    axis.applyQuaternion(rotation).projectOnPlane(goal).normalize();
    direction.copy(lensAxis).applyQuaternion(wrist.quaternion);
    wrist.quaternion.premultiply(rotation.setFromUnitVectors(direction, goal));
    // Сгиб кисти остаётся в плоскости предплечья.
    direction.copy(wristAxis).applyQuaternion(wrist.quaternion).projectOnPlane(goal).normalize();
    const roll = Math.atan2(origin.crossVectors(direction, axis).dot(goal), direction.dot(axis));
    wrist.quaternion.premultiply(rotation.setFromAxisAngle(goal, roll));
    distributeWristTwist(hand);
}

function distributeWristTwist({ wrist, forearm, wristRestInverse, axis, direction, rotation }) {
    // Поворот ладони вокруг предплечья происходит в предплечье, а в запястье
    // остаётся только сгиб. Мировая ориентация кисти и прибора сохраняется.
    axis.copy(wrist.position).normalize();
    rotation.copy(wrist.quaternion).multiply(wristRestInverse);
    direction.set(rotation.x, rotation.y, rotation.z);
    const twist = 2 * Math.atan2(axis.dot(direction), rotation.w);
    forearm.quaternion.multiply(rotation.setFromAxisAngle(axis, twist));
    wrist.quaternion.premultiply(rotation.invert());
}

function makeDeviceGrip(skeleton, side, kind, emitterAxis, grenade) {
    const index = skeleton.bones.findIndex(bone => bone.name.replace('.', '') === 'Wrist' + side);
    const wrist = skeleton.bones[index], forearm = wrist?.parent;
    if (!forearm?.parent) return null;
    const mirror = side === 'L' ? 1 : -1;
    const forearmInverse = skeleton.boneInverses[skeleton.bones.indexOf(forearm)];
    const upperInverse = skeleton.boneInverses[skeleton.bones.indexOf(forearm.parent)];
    const wristRest = wrist.quaternion.clone().setFromRotationMatrix(
        skeleton.boneInverses[index].clone().invert().premultiply(forearmInverse));
    const forearmRest = forearm.quaternion.clone().setFromRotationMatrix(forearmInverse.clone().invert().premultiply(upperInverse));
    const hinge = forearm.position.clone().normalize().cross(new Vector3(0, 0, 1).transformDirection(upperInverse)).normalize();
    const grenadeProp = grenade ? createGrenadeModel(grenade) : null;
    const bounds = grenadeProp ? new Box3().setFromObject(grenadeProp) : null;
    const radius = bounds ? (bounds.max.z - bounds.min.z) / 2 : 0;
    const joints = skeleton.bones.flatMap((bone, index) => {
        const finger = /^(Index|Middle|Ring|Pinky|Thumb)([1-4])\.?([RL])$/.exec(bone.name);
        if (finger?.[3] !== side || finger[1] === 'Thumb' && kind === 'pda') return [];
        const joint = Number(finger[2]) - 1;
        const preset = heldLightGrips[grenade ? 'his' : kind]?.[finger[1]];
        if (joint === 3 && preset?.curl?.length !== 4) return [];
        const inverse = skeleton.boneInverses[index];
        const parentInverse = skeleton.boneInverses[skeleton.bones.indexOf(bone.parent)];
        const rest = inverse.clone().invert().premultiply(parentInverse);
        const grip = bone.quaternion.clone().setFromRotationMatrix(rest);
        const jointRotation = bone.quaternion.clone();
        if (preset?.rotations) {
            const [x, y, z] = preset.rotations[joint];
            const rotation = new Vector3(x, y * mirror, z * mirror);
            const angle = rotation.length() * (grenade ? MathUtils.clamp(1.06 - radius * 10, .69, 1) : 1);
            grip.multiply(jointRotation.setFromAxisAngle(rotation.transformDirection(inverse), angle));
        } else {
            // Ось сгиба проходит поперёк ладони в позе привязки скелета.
            const axis = new Vector3(0, 0, -mirror).transformDirection(inverse);
            const spread = preset?.spread[joint];
            if (spread) {
                const spreadAxis = new Vector3(0, mirror, 0).transformDirection(inverse);
                grip.multiply(jointRotation.setFromAxisAngle(spreadAxis, spread));
            }
            const curlScale = grenade && joint > 0 ? MathUtils.clamp(1.18 - radius * 13, .66, 1.05) : 1;
            const curl = (preset?.curl[joint] ?? [.04, .21, .32][joint]) * curlScale;
            grip.multiply(jointRotation.setFromAxisAngle(axis, curl));
        }
        return [{ bone, grip, animated: bone.quaternion.clone() }];
    });
    const glowAxis = heldGlowAxes[grenade ? 'his' : kind];
    const lensAxis = emitterAxis?.clone() ?? (glowAxis
        ? new Vector3(-mirror * glowAxis[0], glowAxis[1], glowAxis[2]) : new Vector3(0, 0, 1));
    const wristInverse = skeleton.boneInverses[index];
    if (grenadeProp) {
        const knuckle = skeleton.boneInverses[skeleton.bones.findIndex(bone => bone.name.replace('.', '') === 'Middle2' + side)];
        const bodyCenter = bounds.min.y * (grenade === 'zarya' ? .66 : grenade === 'molotov' ? .57 : .53);
        // Центр корпуса упирается в ладонь. Длинные предметы выступают из хвата по обе стороны.
        const center = new Vector3().setFromMatrixPosition(knuckle.clone().invert())
            .add(new Vector3(-mirror * .014, -.045 - radius * .68, -.018))
            .addScaledVector(lensAxis, -bodyCenter);
        grenadeProp.position.copy(center).applyMatrix4(wristInverse);
        grenadeProp.quaternion.setFromRotationMatrix(wristInverse).multiply(
            grenadeProp.quaternion.clone().setFromUnitVectors(new Vector3(0, 1, 0), lensAxis));
        grenadeProp.name = 'held_grenade_' + side + '_' + grenade;
        wrist.add(grenadeProp);
    }
    return {
        wrist, forearm, side, kind, joints, hinge, forearmRest, wristRest,
        grenadeProp,
        wristRestInverse: wristRest.clone().invert(),
        wristAnimation: wrist.quaternion.clone(),
        armAnimation: forearm.quaternion.clone(),
        upperAnimation: forearm.parent.quaternion.clone(),
        lensAxis: lensAxis.transformDirection(skeleton.boneInverses[index]),
        wristAxis: new Vector3(side === 'L' ? 1 : -1, 0, 0).transformDirection(skeleton.boneInverses[index]),
        screenNormal: new Vector3(0, -1, 0).transformDirection(skeleton.boneInverses[index]),
        axis: new Vector3(), bendNormal: new Vector3(),
        direction: new Vector3(), goal: new Vector3(), origin: new Vector3(), rotation: wrist.quaternion.clone(),
    };
}

function setDeviceGrip(model, skeleton, devices, handLensAxes, gloves, heldGrenades) {
    const previous = deviceGrips.get(model);
    const kinds = ['R', 'L'].map(side => {
        const suffix = side === 'L' ? '_hand_left' : '_hand';
        if (Object.hasOwn(devices, 'flashlight' + suffix)) return 'flashlight';
        if (Object.hasOwn(devices, 'his' + suffix)) return 'his';
        if (Object.hasOwn(devices, 'glowstick' + suffix)) return 'glowstick';
        if (Object.hasOwn(devices, 'pda_hand')) return side === 'R' ? 'pda' : null;
        return heldGrenades?.[side === 'L' ? 'left' : 'right'] ? 'grenade' : null;
    });
    const signature = [...kinds, kinds[0] === 'pda' ? gloves : null, heldGrenades?.right, heldGrenades?.left].join('|');
    const holdsGlow = Boolean(devices.his_hand || devices.glowstick_hand || devices.his_hand_left || devices.glowstick_hand_left);
    if (skeleton && previous?.signature === signature) {
        previous.holdsGlow = holdsGlow;
        return;
    }
    if (previous) {
        applyDeviceGrip(model, true);
        for (const { grenadeProp } of previous.hands) {
            grenadeProp?.removeFromParent();
            grenadeProp?.traverse(part => part.material?.dispose());
        }
    }
    if (!skeleton) {
        deviceGrips.delete(model);
        return;
    }
    const hands = kinds.flatMap((kind, index) => {
        if (!kind) return [];
        const side = index ? 'L' : 'R';
        return [makeDeviceGrip(skeleton, side, kind, kind === 'flashlight' ? handLensAxes[side] : null,
            kind === 'grenade' ? heldGrenades[side === 'L' ? 'left' : 'right'] : null)];
    }).filter(Boolean);
    const pda = hands.find(hand => hand.kind === 'pda');
    const tap = pda ? createPdaTap(model, skeleton, pda.wrist, gloves) : null;
    deviceGrips.set(model, { hands, signature, holdsGlow, tap });
    applyDeviceGrip(model);
}

function playClip(model, state, name, { immediate = false } = {}) {
    const clip = collapseClips?.get(name === 'prone' ? 'prone_idle' : name);
    const action = clip ? state.mixer.clipAction(clip) : state.actions.get(name);
    if (!action) return;
    const previous = state.current;
    if (state.footIK) restoreCharacterFeet(state.footIK);
    if (state.ledgeClimb) restoreCharacterLedgeClimb(state.ledgeClimb);
    state.followUp = transitionTargets[name];
    state.fading?.stop();
    state.fading = null;
    state.easedBlendDuration = 0;
    state.current = action.reset().setEffectiveTimeScale(locomotionClips.has(name) ? 0 : 1).setEffectiveWeight(1).play();
    state.once = Boolean(clip && (state.followUp || collapsePoses.includes(name)));
    if (state.once) {
        action.setLoop(LoopOnce, 1);
        action.clampWhenFinished = true;
    }
    if (state.once && immediate) {
        action.time = action.getClip().duration;
        action.paused = true;
    }
    if (previous && previous !== action) {
        const interrupted = transitionTargets[previous.getClip().name] && !previous.paused;
        const changingGait = locomotionClips.has(name) || locomotionClips.has(previous.getClip().name);
        if (!immediate && (state.once || interrupted || changingGait)) {
            state.blendRemaining = interrupted ? .16 : name === 'fall_back' ? .075 : .10;
            if (interrupted || name === 'fall_back') {
                // Переходим из текущего кадра, чтобы два движения коленей не накладывались.
                state.easedBlendDuration = state.blendRemaining;
                previous.paused = true;
                previous.setEffectiveWeight(1);
                action.setEffectiveWeight(0);
            } else {
                previous.crossFadeTo(action, state.blendRemaining, false);
            }
            state.fading = previous;
        } else previous.stop();
    }
    applyDeviceGrip(model, true);
    state.mixer.update(0);
    applyDeviceGrip(model);
    updateCoatDrape(model);
    model.userData.shadowPoseRevision = (model.userData.shadowPoseRevision || 0) + 1;
}

const maskClothTints = new WeakMap();
const balaclavaFaceVisibility = new WeakMap();
const nightVisionReflections = new WeakMap();

function setNightVisionReflection(material, mode) {
    let reflection = nightVisionReflections.get(material);
    if (!reflection) {
        if (!mode) return;
        reflection = { value: 0 };
        nightVisionReflections.set(material, reflection);
        const previousCompile = material.onBeforeCompile;
        const previousKey = material.customProgramCacheKey();
        material.customProgramCacheKey = () => `${previousKey}:night-vision-reflection`;
        material.onBeforeCompile = (shader, renderer) => {
            previousCompile.call(material, shader, renderer);
            shader.uniforms.nvgReflectionMode = reflection;
            shader.vertexShader = shader.vertexShader
                .replace('#include <common>', '#include <common>\nvarying vec3 vNvgRestPosition;')
                .replace('#include <begin_vertex>', '#include <begin_vertex>\nvNvgRestPosition = position;');
            shader.fragmentShader = shader.fragmentShader
                .replace('#include <common>', '#include <common>\nvarying vec3 vNvgRestPosition;\nuniform int nvgReflectionMode;')
                .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
                    if (nvgReflectionMode > 0) {
                        vec3 p = vNvgRestPosition;
                        float x = nvgReflectionMode == 2 ? p.x + .033 : abs(p.x) - .038;
                        vec2 offset = vec2(x / .031, (p.y - 1.697) / .025);
                        float spill = (1.0 - smoothstep(.02, 1.0, dot(offset, offset)))
                            * smoothstep(.105, .145, p.z);
                        totalEmissiveRadiance += vec3(.095, .37, .027) * spill;
                    }`);
        };
        material.needsUpdate = true;
    }
    reflection.value = mode;
}

function hideCoveredFace(material, covered, gasMask) {
    let visibility = balaclavaFaceVisibility.get(material);
    if (!visibility) {
        visibility = { balaclava: { value: covered }, mask: { value: 0 } };
        balaclavaFaceVisibility.set(material, visibility);
        const previousCompile = material.onBeforeCompile;
        const previousKey = material.customProgramCacheKey?.();
        material.customProgramCacheKey = () => `${previousKey || ''}:balaclava-face-coverage`;
        material.onBeforeCompile = (shader, renderer) => {
            previousCompile?.call(material, shader, renderer);
            shader.uniforms.balaclavaCoversFace = visibility.balaclava;
            shader.uniforms.gasMaskFaceCoverage = visibility.mask;
            shader.vertexShader = shader.vertexShader
                .replace('#include <common>', '#include <common>\nvarying vec3 vBalaclavaFacePosition;')
                .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBalaclavaFacePosition = position;');
            // Границы в позе привязки лежат под тканью, вне прорези для глаз.
            shader.fragmentShader = shader.fragmentShader
                .replace('#include <common>', '#include <common>\nvarying vec3 vBalaclavaFacePosition;\nuniform bool balaclavaCoversFace;\nuniform int gasMaskFaceCoverage;')
                .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
                    vec3 skin = vBalaclavaFacePosition;
                    if (balaclavaCoversFace) {
                        bool lowerFace = skin.y > 1.525 && skin.y < 1.673;
                        bool ear = abs(skin.x) > 0.083 && skin.z < 0.10 && skin.y > 1.647 && skin.y < 1.747;
                        if (lowerFace || ear) discard;
                    }
                    if (gasMaskFaceCoverage == 2) {
                        bool belowMask = skin.y < 1.565;
                        bool behindLens = skin.z > 0.128 && skin.y > 1.666 && skin.y < 1.735;
                        if (!belowMask && !behindLens) discard;
                    } else if (gasMaskFaceCoverage == 1) {
                        float chinWidth = mix(0.039, 0.071, smoothstep(1.571, 1.602, skin.y));
                        if (skin.y > 1.565 && skin.y < 1.639 && skin.z > 0.104 && abs(skin.x) < chinWidth) discard;
                    }`);
        };
        material.needsUpdate = true;
    }
    visibility.balaclava.value = covered;
    visibility.mask.value = gasMask === 'gasmask_gp5' ? 2 : gasMask ? 1 : 0;
}

function tintMaskCloth(mesh, material, color) {
    let tint = maskClothTints.get(material);
    if (!tint) {
        const geometry = mesh.geometry;
        const weights = geometry.getAttribute('uv1') || geometry.getAttribute('uv2');
        if (!weights) return;
        if (!geometry.hasAttribute('maskClothWeight')) geometry.setAttribute('maskClothWeight', weights);
        const previousCompile = material.onBeforeCompile;
        const previousKey = material.customProgramCacheKey();
        tint = { value: material.color.clone() };
        maskClothTints.set(material, tint);
        tint.base = material.color.clone().set(MASK_CLOTH_BASE);
        material.customProgramCacheKey = () => `${previousKey}:mask-cloth`;
        material.onBeforeCompile = (shader, renderer) => {
            previousCompile?.call(material, shader, renderer);
            shader.uniforms.maskClothTint = tint;
            shader.vertexShader = shader.vertexShader
                .replace('#include <color_pars_vertex>', '#include <color_pars_vertex>\nattribute vec2 maskClothWeight;\nuniform vec3 maskClothTint;')
                .replace('#include <color_vertex>', '#include <color_vertex>\nvColor.rgb += maskClothTint * maskClothWeight.x;');
        };
        material.needsUpdate = true;
    }
    // Цвет обеих тканей меняется до освещения. У рисунка вес ткани равен нулю.
    tint.value.set(color);
    tint.value.r -= tint.base.r;
    tint.value.g -= tint.base.g;
    tint.value.b -= tint.base.b;
}

function updateAppearancePartMatrixWorld(force) {
    // Скрытый вариант экипировки остаётся в риге, но его матрица понадобится при показе.
    if (this.visible || this.children.length) SkinnedMesh.prototype.updateMatrixWorld.call(this, force);
}

function handheldLightAxis(geometry) {
    if (geometry.userData.handheldLightAxis) return geometry.userData.handheldLightAxis;
    // Нормали круглого ободка взаимно сокращаются, остаётся ось торца линзы.
    const normals = geometry.getAttribute('normal');
    const axis = new Vector3(), normal = new Vector3();
    for (let index = 0; index < normals.count; index++) axis.add(normal.fromBufferAttribute(normals, index));
    geometry.userData.handheldLightAxis = axis.normalize();
    return geometry.userData.handheldLightAxis;
}

export function applyCharacterAppearanceModel(model, value, pose = 'standing', { immediate = false, devices = {} } = {}) {
    const appearance = normalizeCharacterAppearance(value);
    const activePose = poses.includes(pose) || collapsePoses.includes(pose) ? pose : 'standing';
    const previousPose = model.userData.characterAppearancePose;
    const backpack = equippedBackpackModel(appearance.gear);
    const hasTorsoGear = Boolean(appearance.vest || backpack);
    const armor = ARMOR_MODELS[armorModel(appearance.gear)];
    const outfit = armorUnderlayer(armor, appearance);
    const { backpackColor, armorColor, emblems, ...rigAppearance } = appearance;
    const gearPose = appearance.belt || hasTorsoGear ? activePose : null;
    const rigSignature = JSON.stringify([rigAppearance, devices, gearPose]);
    const refit = model.userData.characterAppearanceRigSignature !== rigSignature;
    const backpackColorChanged = model.userData.characterBackpackColor !== backpackColor;
    const armorColorChanged = model.userData.characterArmorColor !== armorColor;
    if (refit || armorColorChanged) applyCharacterArmor(model, appearance);
    if (refit) {
        const parts = new Set(['base', 'top_' + outfit.top, 'bottom_' + outfit.bottom]);
        if (!armor?.helmet) parts.add('face_' + appearance.expression);
        const fixedVisor = Boolean(armor?.helmet) || characterGearHasLiftableVisor(appearance.gear);
        const hasNvg = Object.keys(devices).some(device => NIGHT_VISION_DEVICES.has(device.replace(/_raised$/, '')));
        const raisedNvg = hasNvg && appearance.nvgPosition === 'up';
        const raisedVisor = fixedVisor && !hasNvg && appearance.visorPosition === 'up';
        const deviceModels = {};
        const headwear = !armor?.helmet && appearance.gear.find(gear => gear.startsWith('headwear_'));
        const helmet = armor?.helmet ? 'helmet_integrated' : appearance.gear.find(gear => gear.startsWith('helmet_'));
        const hasFaceWear = appearance.gear.some(gear => gear.startsWith('mask_') || gear.startsWith('gasmask_') || gear === 'mp50');
        const fittedHeadlamps = {};
        for (const device of Object.keys(devices)) {
            if (appearance.belt && device.endsWith('_belt')) continue;
            let fitted = raisedNvg && NIGHT_VISION_DEVICES.has(device) ? device + '_raised' : device;
            if (device === 'headlamp') {
                if (helmet) continue;
                if (headwear) fitted = 'headlamp_' + headwear.slice('headwear_'.length);
                else if (hasFaceWear) fitted = 'headlamp_mask';
            } else if (device === 'headlamp_shroud' || (device === 'headlamp_visor' && !fixedVisor)) {
                fitted = 'headlamp_shroud_' + (helmet?.slice('helmet_'.length) || 'vityaz');
            }
            if (fixedVisor) {
                if (device === 'flashlight_visor') fitted = 'flashlight_fixed_visor';
                else if (NIGHT_VISION_DEVICES.has(device.replace(/_raised$/, ''))) fitted += '_fixed_visor';
            }
            if (fitted !== device && !model.getObjectByName('gear_device_' + fitted)) fitted = device;
            deviceModels[device] = fitted;
            if (device.startsWith('headlamp')) fittedHeadlamps[fitted] = device;
            parts.add('gear_device_' + fitted);
        }
        model.userData.characterDeviceModels = deviceModels;
        const fullFace = appearance.gear.some(gear => FULL_FACE_HELMETS.has(gear));
        const gasMask = !fullFace && !fixedVisor
            ? appearance.gear.find(gear => gear === 'mp50' || gear.startsWith('gasmask_')) : null;
        const hasHelmet = Boolean(helmet);
        const wearsPervoprohodets = appearance.gear.includes('helmet_pervoprohodets');
        const hasMaskLenses = gasMask && gasMask !== 'gasmask_respirator';
        const eyewear = appearance.gear.find(gear => gear.startsWith('glasses_'));
        const wearsGlasses = eyewear && !fullFace && !hasMaskLenses
            && !(fixedVisor && FRAGMENT_GLASS_MODELS.has(eyewear));
        const wearsBalaclava = !fullFace && gasMask !== 'gasmask_gp5' && appearance.gear.some(gear => gear.startsWith('mask_'));
        const earsCovered = headwear === 'headwear_ushanka' || hasHelmet && !EXPOSED_EAR_HELMETS.has(helmet);
        const hasHeadphones = appearance.gear.some(gear => gear.startsWith('headphones_') && !gear.startsWith('headphones_plugs'));
        const gloves = appearance.gear.find(gear => gear.startsWith('gloves_'))
            || armor?.gloves || (armor?.helmet ? 'gloves_leather' : null);
        const gloveColor = appearance[GEAR_COLOR_FIELDS[gloves]?.[0]];
        const closedGloves = gloves && !['gloves_fingerless', 'gloves_wraps'].includes(gloves);
        if (!gloves) parts.add('base_hands');
        else parts.add('gear_' + gloves);
        const coversHair = wearsBalaclava || gasMask === 'gasmask_gp5'
            || hasHelmet || headwear === 'headwear_ushanka';
        const showHair = appearance.hair === 'short' && !coversHair && headwear !== 'headwear_beanie';
        if (showHair) parts.add('hair_short');
        if (gasMask === 'mp50') parts.add('gear_mp50_ear_seals');
        for (const gear of appearance.gear) {
            if (armor?.helmet && (gear.startsWith('helmet_') || gear.startsWith('headwear_'))) continue;
            if (((gear === 'mp50' || gear.startsWith('gasmask_')) && gear !== gasMask)
                || (gear.startsWith('mask_') && !wearsBalaclava)) continue;
            if ((gear === eyewear && !wearsGlasses)
                || (gear.startsWith('headphones_') && earsCovered)
                || (gear.startsWith('headphones_plugs') && (hasMaskLenses || wearsBalaclava))
                || (gear.startsWith('earrings_') && (earsCovered || hasMaskLenses || wearsBalaclava || hasHeadphones))
                || (gear.startsWith('ring_') && closedGloves)) continue;
            parts.add('gear_' + gear);
        }
        const palette = {
            hair_color: HAIR_COLORS[appearance.hairColor],
            sweater_fabric: SWEATER_COLORS[appearance.sweaterColor],
            jeans_fabric: JEANS_COLORS[appearance.jeansColor],
            tactical_fabric: TACTICAL_COLORS[appearance.tacticalColor],
            hunting_fabric: HUNTING_COLORS[appearance.huntingColor],
            coat_leather: LEATHER_COAT_COLORS[appearance.leatherCoatColor],
            trench_fabric: TRENCH_COAT_COLORS[appearance.trenchCoatColor],
            ...Object.fromEntries(Object.entries(GEAR_COLOR_FIELDS).flatMap(([gear, [key, , surface = 'fabric']]) => {
                const surfaces = Array.isArray(surface) ? surface : [gear + '_' + surface];
                return surfaces.map(material => [material, gearColorPalette(gear)[appearance[key]][0]]);
            })),
        };
        const tinted = new Set();
        const handLensAxes = {};
        const coatMeshes = [];
        let handSkeleton;
        const nvgReflection = raisedNvg ? 0 : devices.sidr ? 2 : devices.pnv1p || devices.supernova ? 1 : 0;
        model.traverse(child => {
            if (!child.isSkinnedMesh || child.userData.characterTorsoGearGeometry) return;
            child.updateMatrixWorld = updateAppearancePartMatrixWorld;
            // GLTFLoader помещает детали с несколькими материалами в группу с именем детали.
            const parent = child.parent;
            const part = parent?.isGroup && /^(?:top|gear|face)_/.test(parent.name) ? parent.name : child.name;
            child.visible = parts.has(part);
            if (child.visible && child.morphTargetDictionary?.crouch_drape_1 !== undefined) coatMeshes.push(child);
            if (part.startsWith('gear_device_')) {
                const fitted = part.slice('gear_device_'.length);
                const device = fittedHeadlamps[fitted]
                    || (fitted === 'flashlight_fixed_visor' ? 'flashlight_visor' : fitted.replace(/_fixed_visor$/, ''));
                child.userData.deviceShadow ??= child.castShadow;
                child.castShadow = child.userData.deviceShadow
                    && (device === 'pda_hand' || !devices[device] || NIGHT_VISION_DEVICES.has(device));
            }
            if (child.visible && /^gear_device_(?:flashlight|his|glowstick|pda)_hand(?:_left)?$/.test(part)) {
                handSkeleton = child.skeleton;
                if (/^device_flashlight_hand(?:_left)?_emitter$/.test(child.material.name)) {
                    handLensAxes[part.endsWith('_left') ? 'L' : 'R'] = handheldLightAxis(child.geometry);
                }
            }
            if (appearance.heldGrenades && child.visible && part === 'base') handSkeleton ??= child.skeleton;
            const strap = child.morphTargetDictionary?.bare_head_strap;
            if (strap !== undefined) child.morphTargetInfluences[strap] = showHair && !headwear ? 0 : 1;
            const visor = child.morphTargetDictionary?.raised_visor;
            if (visor !== undefined) child.morphTargetInfluences[visor] = raisedVisor ? 1 : 0;
            const maskBrowFit = child.morphTargetDictionary?.under_headwear;
            const helmetBrowFit = child.morphTargetDictionary?.under_pervoprohodets;
            const useHelmetFit = helmetBrowFit !== undefined && wearsPervoprohodets;
            if (maskBrowFit !== undefined) child.morphTargetInfluences[maskBrowFit] = (headwear || hasHelmet) && !useHelmetFit ? 1 : 0;
            if (helmetBrowFit !== undefined) child.morphTargetInfluences[helmetBrowFit] = useHelmetFit ? 1 : 0;
            const maskUnderGlasses = child.morphTargetDictionary?.under_glasses;
            if (maskUnderGlasses !== undefined) child.morphTargetInfluences[maskUnderGlasses] = wearsGlasses ? 1 : 0;
            const headwearFit = child.morphTargetDictionary?.over_gas_mask;
            if (headwearFit !== undefined) child.morphTargetInfluences[headwearFit] = hasMaskLenses ? 1 : 0;
            const gp5Fit = child.morphTargetDictionary?.over_gp5;
            if (gp5Fit !== undefined) child.morphTargetInfluences[gp5Fit] = gasMask === 'gasmask_gp5' ? 1 : 0;
            const maskFit = child.morphTargetDictionary?.under_mp50;
            if (part.startsWith('gear_mask_') && maskFit !== undefined) child.morphTargetInfluences[maskFit] = gasMask === 'mp50' ? 1 : 0;
            const faceFit = child.morphTargetDictionary?.under_balaclava;
            if (part.startsWith('face_') && faceFit !== undefined) child.morphTargetInfluences[faceFit] = wearsBalaclava ? 1 : 0;
            const hairFit = child.morphTargetDictionary?.soft_headwear_fit;
            if (part === 'hair_short' && hairFit !== undefined) child.morphTargetInfluences[hairFit] = headwear ? 1 : 0;
            child.userData.staticIdleShadow = true;
            // Берцы входят в base. Тень от изнанки убирает полосы на лицевой стороне одежды.
            const isOutfitPart = part === 'base' || part === 'base_hands' || part.startsWith('top_') || part.startsWith('bottom_');
            const materials = Array.isArray(child.material) ? child.material : [child.material];
            if ((hasHelmet || headwear === 'headwear_panama')
                && materials.every(material => material?.name === 'cosmetic_headband')) child.visible = false;
            const loweredHeadset = child.morphTargetDictionary?.under_panama;
            if (loweredHeadset !== undefined) child.morphTargetInfluences[loweredHeadset] = headwear === 'headwear_panama' ? 1 : 0;
            const scalpBand = child.morphTargetDictionary?.bare_headband;
            if (scalpBand !== undefined) child.morphTargetInfluences[scalpBand] = !headwear && !showHair && !wearsBalaclava ? 1 : 0;
            const wristFit = child.morphTargetDictionary?.over_gloves;
            if (wristFit !== undefined) child.morphTargetInfluences[wristFit] = gloves ? 1 : 0;
            const necklaceFit = child.morphTargetDictionary?.['over_' + appearance.top];
            if (part.startsWith('gear_necklace_') && child.morphTargetInfluences) {
                child.morphTargetInfluences.fill(0);
                if (necklaceFit !== undefined) child.morphTargetInfluences[necklaceFit] = 1;
            }
            if (materials.every(material => material?.name === 'field_ear')) {
                child.visible = child.visible && !hasMaskLenses && !fullFace && !wearsBalaclava;
            }
            for (const material of materials) {
                if (gloveColor && part === 'gear_' + gloves && material?.name.startsWith('cosmetic_glove_')) {
                    material.userData.originalGloveColor ??= material.color.clone();
                    if (gloveColor === 'original') {
                        material.color.copy(material.userData.originalGloveColor);
                    } else {
                        material.color.set(GLOVE_COLORS[gloveColor][0]).convertSRGBToLinear();
                        if (material.name.endsWith('_detail')) material.color.multiplyScalar(.72);
                    }
                    material.userData.darkBaseColor?.copy(material.color);
                    continue;
                }
                if (material?.emissive && material.name.startsWith('device_') && material.name.endsWith('_emitter')) {
                    const fitted = material.name.slice('device_'.length, -'_emitter'.length);
                    const device = fittedHeadlamps[fitted] || (fitted === 'flashlight_fixed_visor' ? 'flashlight_visor' : fitted);
                    material.emissive.set(devices[device] || '#000000');
                }
                if (material?.name === 'field_face') hideCoveredFace(material, wearsBalaclava, gasMask);
                if (material?.emissive && (/^(?:field_face|gasmask_(?:clear|smoked)_lens|visor_(?:clear|smoked)_glass)$/.test(material.name)
                    || nightVisionReflections.has(material))) {
                    setNightVisionReflection(material, nvgReflection);
                }
                if (material && isOutfitPart) {
                    material.shadowSide = BackSide;
                    if (part === 'top_leather_coat' || part === 'top_trench_coat') material.side = DoubleSide;
                }
                const color = palette[material?.name];
                if (!color || tinted.has(material)) continue;
                if (part.startsWith('gear_mask_')) {
                    tintMaskCloth(child, material, color);
                } else {
                    material.color.set(color).convertSRGBToLinear();
                    material.userData.darkBaseColor?.copy(material.color);
                }
                tinted.add(material);
            }
        });
        if (appearance.belt || model.userData.characterBeltBuilt) {
            applyCharacterBelt(model, outfit, devices, activePose);
            model.userData.characterBeltBuilt = Boolean(appearance.belt);
        }
        if (hasTorsoGear || model.userData.characterTorsoGearBuilt) {
            applyCharacterTorsoGear(model, outfit, activePose, backpack);
            model.userData.characterTorsoGearBuilt = hasTorsoGear;
        }
        if (coatMeshes.length) {
            const { bones } = coatMeshes[0].skeleton;
            const knees = bones.filter(bone => /^LowerLeg\.?[LR]$/.test(bone.name));
            const drapedParts = coatMeshes.map(mesh => ({
                mesh, indices: coatDrapeFrames.map(name => mesh.morphTargetDictionary[name]),
            }));
            coatDrapes.set(model, { knees, parts: drapedParts, thigh: new Vector3(), shin: new Vector3() });
            updateCoatDrape(model);
        } else coatDrapes.delete(model);
        setDeviceGrip(model, handSkeleton, devices, handLensAxes, gloves, appearance.heldGrenades);
        model.userData.shadowPoseRevision = (model.userData.shadowPoseRevision || 0) + 1;
        model.userData.characterAppearanceRigSignature = rigSignature;
        cacheCharacterVariantTraversal(model);
    } else if (backpack && backpackColorChanged) {
        tintCharacterBackpack(model, backpackColor);
    }
    if (refit || armorColorChanged) {
        const lining = armor && armor.style !== 'carrier'
            ? armorPalette(armor, armorColor, model.userData.outputColorSpace).cloth : null;
        if (lining && armor.gloves && !appearance.gear.some(gear => gear.startsWith('gloves_'))) {
            const gloveMaterial = 'cosmetic_glove_' + armor.gloves.slice('gloves_'.length);
            model.getObjectByName('gear_' + armor.gloves)?.traverse(child => {
                const material = child.material;
                if (material?.name !== gloveMaterial) return;
                material.userData.originalGloveColor ??= material.color.clone();
                material.color.copy(lining);
                material.userData.darkBaseColor?.copy(material.color);
            });
        }
        model.traverse(child => {
            const material = child.material;
            if (!material?.color || !['gorka_jacket', 'sweater_fabric', 'tactical_fabric'].includes(material.name)) return;
            const useLining = lining && (material.name === (outfit.top === 'gorka' ? 'gorka_jacket' : 'sweater_fabric')
                || material.name === 'tactical_fabric' && armor.style !== 'jacket');
            if (useLining) {
                material.userData.armorClothOriginal ??= material.color.clone();
                material.color.copy(lining);
            } else if (material.userData.armorClothOriginal) {
                if (material.name === 'gorka_jacket') material.color.copy(material.userData.armorClothOriginal);
                else material.color.set(material.name === 'sweater_fabric'
                    ? SWEATER_COLORS[appearance.sweaterColor] : TACTICAL_COLORS[appearance.tacticalColor]).convertSRGBToLinear();
                delete material.userData.armorClothOriginal;
            }
            material.userData.darkBaseColor?.copy(material.color);
        });
        model.userData.characterArmorColor = armorColor;
    }
    const emblemSignature = emblems ? JSON.stringify(emblems) : undefined;
    const emblemsChanged = model.userData.characterEmblemSignature !== emblemSignature;
    if (refit || emblemsChanged) {
        applyCharacterEmblems(model, outfit, armor);
        model.userData.characterEmblemSignature = emblemSignature;
    }
    if (refit || backpackColorChanged || armorColorChanged || emblemsChanged) {
        model.userData.characterBackpackColor = backpackColor;
        model.userData.characterAppearanceSignature = JSON.stringify([appearance, devices, gearPose]);
    }

    if (previousPose === activePose) return;
    model.userData.characterAppearancePose = activePose;
    if (!model.animations?.length) return;
    let state = animatedModels.get(model);
    if (!state) {
        const mixer = new AnimationMixer(model);
        state = { mixer, actions: new Map(model.animations.map(clip => [clip.name, mixer.clipAction(clip)])) };
        animatedModels.set(model, state);
    }
    const playing = state.current?.getClip().name;
    const from = locomotionClips.has(playing) ? previousPose : playing === 'prone_idle' ? 'prone' : playing;
    const transition = immediate ? null : postureTransitions[from]?.[activePose];
    const playPose = () => {
        const name = collapseClips?.has(transition) ? transition : activePose;
        playClip(model, state, name, { immediate });
    };
    state.playPose = playPose;
    if ((transition || activePose === 'prone' || collapsePoses.includes(activePose)) && !collapseClips) {
        if (!state.current) playClip(model, state, 'standing');
        preloadCharacterCollapse().then(() => {
            if (state.playPose !== playPose) return;
            if (!collapseClips && collapsePoses.includes(activePose)) playClip(model, state, 'prone', { immediate });
            else playPose();
        });
    } else playPose();
}

export function animateCharacterAppearanceIdle(model, timeMs, characterId, nearby = true, visible = nearby,
    movement, surface, ledgeClimb) {
    const state = animatedModels.get(model);
    if (!state?.current) return;
    const pose = model.userData.characterAppearancePose;
    const playing = state.current.getClip().name;
    const position = model.parent?.position;
    const distance = position && state.lastX !== undefined
        ? Math.min(.65, Math.hypot(position.x - state.lastX, position.z - state.lastZ)) : 0;
    state.lastX = position?.x;
    state.lastZ = position?.z;
    let stride = 0;
    if (!state.once) {
        const base = nearby && movement && (pose === 'standing' ? movement.mode : gaitByPosture[pose]);
        const direction = movement?.direction || 'forward';
        const gait = base && (direction === 'forward' ? base : base + '_' + direction);
        if (gait && collapseClips?.has(gait)) {
            stride = strideLengths[base][direction === 'forward' ? 0 : 1];
            if (direction === 'left' || direction === 'right') stride *= base === 'crawl' ? .78 : .65;
            if (playing !== gait) {
                const phase = locomotionClips.has(playing) ? state.current.time / state.current.getClip().duration : 0;
                playClip(model, state, gait);
                state.current.time = phase * state.current.getClip().duration;
            }
        } else if (locomotionClips.has(playing)) {
            playClip(model, state, pose, { immediate: !nearby });
        }
    }
    const lastTime = state.lastTime;
    state.lastTime = timeMs;
    if (state.footIK) restoreCharacterFeet(state.footIK);
    if (state.ledgeClimb) restoreCharacterLedgeClimb(state.ledgeClimb);
    if (state.once ? state.current.paused : !nearby && !state.fading) {
        if (state.footIK) fitCharacterFeet(model, state.footIK, null, false);
        return;
    }
    const delta = lastTime === undefined ? 0 : Math.max(0, (timeMs - lastTime) / 1000);
    let step = Math.min(delta, .1);
    if (state.once) {
        const remaining = state.current.getClip().duration - state.current.time;
        step = visible ? delta : remaining + .001;
    } else if (stride) {
        const duration = state.current.getClip().duration;
        state.current.time = (state.current.time + distance * duration / stride) % duration;
    } else if (lastTime === undefined) {
        state.current.time = characterId * 1.379 % state.current.getClip().duration;
    }
    // Сохраняем кадр покоя, чтобы кисть, трубка и её тень стояли вместе.
    if (!state.once && !state.fading && !stride && !ledgeClimb && deviceGrips.get(model)?.holdsGlow) step = 0;
    if (state.fading && state.easedBlendDuration) {
        const remainingBlend = Math.max(0, state.blendRemaining - step) / state.easedBlendDuration;
        const idleWeight = remainingBlend ** 2;
        state.fading.setEffectiveWeight(idleWeight);
        state.current.setEffectiveWeight(1 - idleWeight);
    }
    const blending = Boolean(state.fading);
    applyDeviceGrip(model, true);
    state.mixer.update(step);
    if (state.fading && (state.blendRemaining -= step) <= 0) {
        state.fading.stop();
        state.fading = null;
    }
    const fitSurface = !state.once && (pose === 'standing' || pose === 'sitting') ? surface : null;
    if ((fitSurface || ledgeClimb) && state.footIK === undefined) state.footIK = createCharacterFootIK(model);
    if (ledgeClimb && pose === 'standing' && !state.once) {
        if (state.ledgeClimb === undefined) state.ledgeClimb = createCharacterLedgeClimb(model, state.footIK);
        applyCharacterLedgeClimb(model, state.ledgeClimb, ledgeClimb);
    }
    applyDeviceGrip(model);
    const tap = deviceGrips.get(model)?.tap;
    if (tap) applyPdaTap(model, tap, timeMs, delta, model.userData.pdaUsing && !state.once && !stride && !ledgeClimb);
    // Касание пальцем не требует пересчёта солнечной тени на каждом кадре.
    const tapSettled = Boolean(tap?.blend && (tap.blend === 1 || state.pdaTapSettled));
    const tapShadowChanged = tapSettled !== Boolean(state.pdaTapSettled);
    state.pdaTapSettled = tapSettled;
    const feetAdjusted = Boolean(state.footIK && fitCharacterFeet(model, state.footIK, fitSurface, stride > 0 && !blending));
    updateCoatDrape(model);
    // Порог детализации ног зависит от камеры. Его пересечение и небольшие
    // колебания опоры при дыхании не требуют новой карты тени всей локации.
    // Новая поверхность, движение и переходы поз по-прежнему обновляют тень.
    const supportChanged = Boolean(fitSurface && fitSurface !== state.footSurface);
    if (state.once && state.current.paused && state.followUp) playClip(model, state, state.followUp);
    else if (state.once || blending || stride || supportChanged || ledgeClimb || state.lastLedgeClimb || tapShadowChanged) {
        model.userData.shadowPoseRevision = (model.userData.shadowPoseRevision || 0) + 1;
    }
    state.feetAdjusted = feetAdjusted;
    if (fitSurface) state.footSurface = fitSurface;
    state.lastLedgeClimb = ledgeClimb;
}
