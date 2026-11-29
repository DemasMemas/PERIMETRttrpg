const swampModel = (modelNode, groundClearance = -.032) => ({
    renderMode: 'glb', modelPath: '/static/models/art/swamp-bank.glb?v=12',
    modelNode, pivot: 'bottom-center', groundClearance, license: 'CC0',
    ...(modelNode === 'rock_09_1' ? { encodeSRGBOutput: true, colorGain: .62 } : {}),
});
const woodColor = { wood_color: 'Оттенок ствола и веток' };
const leafColor = { foliage_color: 'Оттенок листвы' };
const scannedFurniture = Object.fromEntries([
    ['street_bench', 'megascans_street_bench', '76bbd18d-3f97-4edc-a25d-79e0b6f2d238'],
    ['pallet', 'megascans_wooden_pallet', 'a15dfb61-703b-47cf-b015-ef6e17bb8bce'],
].map(([modelId, id, listing]) => [modelId, {
    renderMode: 'glb', modelPath: `/static/models/art/${id}.glb?v=3`,
    encodeSRGBOutput: true, textureAnisotropy: 8,
    thumbnailImage: `/static/textures/${id}.webp`,
    source: `https://www.fab.com/listings/${listing}`, license: 'Fab Standard License',
}]));

const polyHaven = (asset) => `https://polyhaven.com/a/${asset}`;
const fabListing = (id) => `https://www.fab.com/listings/${id}`;
const streetModel = (file, source, license = 'CC0', version) => {
    const versionQuery = version ? `?v=${version}` : '';
    return {
        renderMode: 'glb', modelPath: `/static/models/art/${file}.glb${versionQuery}`,
        thumbnailImage: `/static/textures/catalog/${file}.webp${versionQuery}`,
        pivot: 'bottom-center', encodeSRGBOutput: true, textureAnisotropy: 8, allowTint: true,
        source, license,
    };
};
const householdReplacements = {
    tv_crt: streetModel('household-television-zokia', polyHaven('Television_01')),
    switchboard: streetModel('street-utility-box', polyHaven('utility_box_01'), 'CC0', 2),
    trash_bin: { ...streetModel('street-metal-bin', polyHaven('metal_trash_can')), visualDimensions: [.39, .33, .55] },
    tire: streetModel('street-old-tyre', polyHaven('old_tyre')),
    tin_can: streetModel('street-rusty-can', polyHaven('can_rusted'), 'CC0', 2),
    bottle: streetModel('street-glass-bottle', polyHaven('wine_bottles_01'), 'CC0', 2),
};

export const LOCATION_ASSETS = Object.freeze([
    { id: 'floor_opening', group: 'Постройки', label: 'Межэтажный проём', icon: '□', kind: 'structure', color: '#58604d', passable: true, dimensions: [1, 1, 0.05] },
    { id: 'ladder', group: 'Постройки', label: 'Вертикальная лестница', icon: '☷', kind: 'structure', color: '#806347', passable: true, dimensions: [0.9, 0.9, 2.4] },
    { id: 'hatch', group: 'Постройки', label: 'Деревянный люк', icon: '▣', kind: 'structure', color: '#806347', dimensions: [1, 1, 0.08] },
    { id: 'bunker_hatch', baseType: 'hatch', group: 'Постройки', label: 'Бункерный люк / гермозатвор', icon: '▣', kind: 'structure', color: '#58604d', dimensions: [1, 1, 0.12] },
    { id: 'wall', group: 'Постройки', label: 'Стена', icon: '▥', kind: 'structure', color: '#80786c', dimensions: [3, 0.2, 2.4] },
    { id: 'floor', group: 'Постройки', label: 'Пол', icon: '▦', kind: 'structure', color: '#776d5d', dimensions: [2, 2, 0.12] },
    { id: 'inner_wall', baseType: 'wall', group: 'Постройки', label: 'Внутренняя стена', icon: '▥', kind: 'structure', color: '#80786c', dimensions: [3, 0.12, 2.4] },
    { id: 'ceiling', group: 'Постройки', label: 'Секция перекрытия', icon: '▦', kind: 'structure', color: '#969083', elevation: 2.4, passable: true, dimensions: [2, 2, 0.12] },
    { id: 'roof', group: 'Постройки', label: 'Секция плоской крыши', icon: '⌂', kind: 'structure', color: '#575b52', elevation: 2.4, passable: true, dimensions: [2, 2, 0.13] },
    { id: 'stairs', group: 'Постройки', label: 'Лестничный марш', icon: '▤', kind: 'structure', color: '#969083', dimensions: [1.2, 3.6, 2.4] },
    { id: 'opening', baseType: 'door', group: 'Постройки', label: 'Дверной проём', icon: '▯', kind: 'structure', color: '#80786c', dimensions: [0.9, 0.18, 2] },
    { id: 'door', group: 'Постройки', label: 'Дверь', icon: '▯', kind: 'structure', color: '#75573b', dimensions: [0.9, 0.18, 2] },
    ...[
        ['door_entrance', 'Подъездная дверь', '#59695e', [.98, .18, 2]],
        ['door_steel', 'Металлическая дверь', '#534c43', [.95, .18, 2]],
        ['door_grille', 'Дверь-решётка', '#4d514a', [.92, .16, 2]],
        ['door_sealed', 'Гермодверь', '#60604a', [1.08, .24, 2.05]],
    ].map(([id, label, color, dimensions]) => ({id, label, color, dimensions, baseType:'door',
        group:'Постройки', icon:'▯', kind:'structure',
        ...(id === 'door_grille' ? {properties:{blocks_vision:false,mesh_cover:true}} : {})})),
    { id: 'window', group: 'Постройки', label: 'Окно', icon: '▧', kind: 'structure', color: '#9bb7bc', elevation: 1, dimensions: [1.2, 0.14, 1] },
    { id: 'fence', group: 'Постройки', label: 'Забор', icon: '╫', kind: 'structure', color: '#8b7458', dimensions: [2, 0.15, 1.2] },
    { id: 'table', group: 'Мебель', label: 'Стол', icon: '▤', kind: 'structure', color: '#806044', dimensions: [1.4, 0.8, 1], visual: {renderMode:'procedural',family:'household',modelId:'dining_table',pivot:'bottom-center',orientation:0} },
    { id: 'chair', group: 'Мебель', label: 'Стул', icon: '♙', kind: 'structure', color: '#74563d', dimensions: [0.55, 0.55, 1], visual: {renderMode:'procedural',family:'household',modelId:'wood_chair',pivot:'bottom-center',orientation:0} },
    { id: 'box', container: true, group: 'Мебель', label: 'Ящик', icon: '▣', kind: 'structure', color: '#8b6b4f', dimensions: [0.8, 0.8, 0.7],
        visual: { renderMode: 'glb', modelPath: '/static/models/test-crate.glb',
            pivot: 'bottom-center', orientation: 0, groundClearance: 0.008,
            license: 'Original project test asset', source: 'Local procedural fixture' } },
    { id: 'military_crate', container: true, group: 'Мебель', label: 'Военный ящик', icon: '▣', kind: 'structure', color: '#45543a', dimensions: [1.1, 0.8, 0.65] },
    { id: 'barrel', group: 'Мебель', label: 'Бочка', icon: '◉', kind: 'structure', color: '#8a6444', dimensions: [0.65, 0.65, 1] },
    { id: 'shelf', container: true, group: 'Мебель', label: 'Стеллаж', icon: '▥', kind: 'structure', color: '#78634c', dimensions: [1.2, 0.4, 2] },
    { id: 'tree', group: 'Природа', label: 'Дерево', icon: '♠', kind: 'decor', color: '#2d5a27',
        dimensions: [0.92, 0.92, 1.72], colorChannels: { ...woodColor, ...leafColor } },
    { id: 'rock', group: 'Природа', label: 'Камень', icon: '◆', kind: 'decor', color: '#888888',
        dimensions: [0.6, 0.6, 0.6], visual: { ...swampModel('rock_09_1'), visualDimensions: [.48, .62, .30] } },
    { id: 'tent', group: 'Природа', label: 'Палатка', icon: '△', kind: 'decor', color: '#9b9778', dimensions: [1.8, 1.2, 1.3] },
    { id: 'campfire', group: 'Огонь', label: 'Костёр', icon: '✦', kind: 'structure', color: '#74604b', dimensions: [0.9, 0.9, 0.7] },
    { id: 'torch', group: 'Огонь', label: 'Факел', icon: '♨', kind: 'structure', color: '#6b4a30', dimensions: [0.25, 0.25, 1.7] },
    { id: 'wall_torch', group: 'Огонь', label: 'Настенный факел', icon: '♨', kind: 'structure', color: '#6b4a30', elevation: 1.25, offsetZ: 0.2, dimensions: [0.28, 0.42, 0.75] },
    { id: 'fire_barrel', group: 'Огонь', label: 'Бочка с огнём', icon: '◉', kind: 'structure', color: '#5f625c', dimensions: [0.72, 0.72, 0.78] },
    { id: 'ceiling_bulb', group: 'Свет', label: 'Потолочная лампочка', icon: '✺', kind: 'structure', color: '#ffe2aa', elevation: 2.4, dimensions: [0.32, 0.32, 0.7] },
    { id: 'wall_bulb', group: 'Свет', label: 'Настенная лампочка', icon: '✺', kind: 'structure', color: '#ffe2aa', elevation: 1.8, offsetZ: 0.2, dimensions: [0.38, 0.4, 0.36] },
    { id: 'poster', group: 'Декор', label: 'Постер', icon: '▤', kind: 'decor', color: '#c9a96a', elevation: 1.6, offsetZ: 0.13, rotation: 90, dimensions: [0.8, 0.035, 1.1] },
    { id: 'information_sign', baseType: 'poster', group: 'Декор', label: 'Табличка с текстом', icon: '▤', kind: 'structure', passable: true, color: '#d6c6a3', dimensions: [1.8, 0.1, 1.65] },
    { id: 'warm_lamp', group: 'Свет', label: 'Тёплая лампа', icon: '✺', kind: 'lamp', color: '#ffd090', intensity: 2.5, distance: 8, height: 2.2, dimensions: [0.36, 0.36, 0.36] },
    { id: 'cold_lamp', group: 'Свет', label: 'Холодная лампа', icon: '✺', kind: 'lamp', color: '#a9d9ff', intensity: 2.5, distance: 8, height: 2.2, dimensions: [0.36, 0.36, 0.36] },
    { id: 'emergency_lamp', group: 'Свет', label: 'Аварийный свет', icon: '✹', kind: 'lamp', color: '#ff674f', intensity: 2, distance: 6, height: 1.8, dimensions: [0.36, 0.36, 0.36] },
    { id: 'spot_lamp', group: 'Свет', label: 'Прожектор', icon: '◕', kind: 'lamp', lightKind: 'spot', color: '#fff0c8', intensity: 4, distance: 12, height: 2.6, dimensions: [0.4, 0.4, 0.35] },

    // Stable household IDs: visual.renderMode/modelPath may change without migrating saves.
    {"id":"household_bed_single","group":"Мебель","label":"Односпальная кровать","icon":"▤","kind":"structure","color":"#86735b","dimensions":[0.95,2.05,0.85],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_bed_double","group":"Мебель","label":"Двуспальная кровать","icon":"▤","kind":"structure","color":"#86735b","dimensions":[1.65,2.05,0.85],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_nightstand","container":true,"group":"Мебель","label":"Тумбочка","icon":"▤","kind":"structure","color":"#86735b","dimensions":[0.48,0.42,0.58],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_wardrobe","container":true,"group":"Мебель","label":"Старый шкаф","icon":"▤","kind":"structure","color":"#86735b","dimensions":[1.15,0.58,1.95],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_dresser","container":true,"group":"Мебель","label":"Комод","icon":"▤","kind":"structure","color":"#86735b","dimensions":[1.05,0.48,0.9],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_dining_table","hidden":true,"group":"Мебель","label":"Обеденный стол","icon":"▤","kind":"structure","color":"#86735b","dimensions":[1.25,0.75,0.76],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_wood_chair","hidden":true,"group":"Мебель","label":"Деревянный стул","icon":"▤","kind":"structure","color":"#86735b","dimensions":[0.45,0.48,0.88],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_stool","group":"Мебель","label":"Табурет","icon":"▤","kind":"structure","color":"#86735b","dimensions":[0.36,0.36,0.46],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_armchair","group":"Мебель","label":"Потёртое кресло","icon":"▤","kind":"structure","color":"#86735b","dimensions":[0.82,0.85,0.88],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_wall_shelf","container":true,"passable":true,"group":"Мебель","label":"Настенная полка","icon":"▤","kind":"structure","color":"#86735b","dimensions":[1.15,0.26,0.38],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0},"mount":"wall","elevation":1.15},
    {"id":"household_storage_rack","container":true,"group":"Мебель","label":"Хозяйственный стеллаж","icon":"▤","kind":"structure","color":"#86735b","dimensions":[1.1,0.42,1.8],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_floor_rug","passable":true,"group":"Декор","label":"Напольный ковёр","icon":"▤","kind":"structure","color":"#86735b","dimensions":[1.8,2.6,0.05],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_wall_rug","passable":true,"group":"Декор","label":"Настенный ковёр","icon":"▤","kind":"structure","color":"#86735b","dimensions":[1.7,0.025,1.25],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0},"mount":"wall","elevation":0.7},
    {"id":"household_refrigerator","container":true,"group":"Кухня и быт","label":"Старый холодильник","icon":"▤","kind":"structure","color":"#86735b","dimensions":[0.6,0.62,1.55],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_cooker","container":true,"group":"Кухня и быт","label":"Газовая плита","icon":"▤","kind":"structure","color":"#86735b","dimensions":[0.6,0.6,0.86],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_kitchen_cabinet","container":true,"group":"Кухня и быт","label":"Кухонная тумба","icon":"▤","kind":"structure","color":"#86735b","dimensions":[0.8,0.58,0.85],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_kitchen_wall_cabinet","container":true,"passable":true,"group":"Кухня и быт","label":"Навесной кухонный шкафчик","icon":"▤","kind":"structure","color":"#86735b","dimensions":[0.78,0.33,0.60],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0},"mount":"wall","elevation":1.40},
    {"id":"household_bath_mat","passable":true,"group":"Кухня и быт","label":"Коврик для ванной","icon":"▧","kind":"structure","color":"#69847d","dimensions":[0.68,0.42,0.025],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_dropped_towel","passable":true,"group":"Кухня и быт","label":"Брошенное полотенце","icon":"▧","kind":"structure","color":"#b4aaa1","dimensions":[0.59,0.39,0.075],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_sink","container":true,"group":"Кухня и быт","label":"Тумба с раковиной","icon":"▤","kind":"structure","color":"#86735b","dimensions":[0.8,0.6,0.88],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_washbasin","group":"Сантехника","label":"Раковина","icon":"▤","kind":"structure","color":"#86735b","dimensions":[0.6,0.48,0.85],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    { id:'household_pipe_outlets',group:'Сантехника',label:'Открытые трубы',icon:'▤',kind:'structure',
        color:'#86735b',dimensions:[.28,.09,.26],mount:'wall',elevation:.3,passable:true,
        visual:{renderMode:'procedural',family:'household',pivot:'bottom-center',orientation:0} },
    {"id":"household_toilet","group":"Сантехника","label":"Унитаз с бачком","icon":"▤","kind":"structure","color":"#86735b","dimensions":[0.4,0.68,0.82],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_bathtub","group":"Сантехника","label":"Ванна","icon":"▤","kind":"structure","color":"#86735b","dimensions":[0.75,1.6,0.62],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_wood_stove","container":true,"group":"Кухня и быт","label":"Дровяная печь","icon":"▤","kind":"structure","color":"#86735b","dimensions":[0.85,0.75,2.15],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_generator","group":"Техника","label":"Электрогенератор","icon":"▤","kind":"structure","color":"#86735b","dimensions":[0.85,0.6,0.68],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_old_computer","group":"Техника","label":"Компьютер ЭЛТ и системный блок","icon":"▤","kind":"structure","color":"#86735b","dimensions":[1.05,0.65,0.52],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_desk_lamp","passable":true,"group":"Техника","label":"Настольная лампа","icon":"▤","kind":"structure","color":"#86735b","dimensions":[0.3,0.3,0.46],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_wood_crate","container":true,"group":"Декор","label":"Дощатый ящик","icon":"▤","kind":"structure","color":"#86735b","dimensions":[0.65,0.48,0.42],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_cardboard_box","container":true,"group":"Декор","label":"Картонная коробка","icon":"▤","kind":"structure","color":"#86735b","dimensions":[0.48,0.4,0.38],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    {"id":"household_jerrycan","group":"Декор","label":"Металлическая канистра","icon":"▤","kind":"structure","color":"#86735b","dimensions":[0.35,0.18,0.48],"visual":{"renderMode":"procedural","family":"household","pivot":"bottom-center","orientation":0}},
    // Additional original models; dimensions are metres, pivot is bottom-centre.
    ...[
        ['tv_crt','Телевизор ЭЛТ','Техника',[.65,.48,.52]],
        ['tv_flat','Современный телевизор','Техника',[1.05,.22,.68]],
        ['tv_wall','Настенный телевизор','Техника',[1.05,.09,.62],true,'wall',1.2],
        ['clothes_dryer','Складная сушилка для белья','Кухня и быт',[1.5,.6,1]],
        ['clothes_line','Верёвка с бельём','Улица',[3,.6,2]],
        ['gas_boiler','Газовый котёл','Техника',[.45,.32,.75],true,'wall',1],
        ['washing_machine','Стиральная машина','Кухня и быт',[.6,.6,.85]],
        ['bucket_metal','Металлическое ведро','Хозяйство',[.32,.32,.38],true],
        ['bucket_plastic','Пластиковое ведро','Хозяйство',[.32,.32,.35],true],
        ['tub','Деревянная бадья','Хозяйство',[.7,.7,.6]],
        ['plate','Тарелка','Посуда',[.26,.26,.035],true],
        ['spoon','Ложка','Посуда',[.04,.2,.012],true],
        ['fork','Вилка','Посуда',[.035,.2,.012],true],
        ['glass','Стакан','Посуда',[.075,.075,.12],true],
        ['pot','Кастрюля','Посуда',[.34,.25,.2],true],
        ['pan','Сковородка','Посуда',[.29,.5,.065],true],
        ['cauldron','Казан','Посуда',[.5,.4,.32],true],
        ['street_lamp','Уличный фонарь','Свет',[1,.5,5],true],
        ['power_tower','Опора ЛЭП','Улица',[5,4,15]],
        ['sofa','Диван','Мебель',[1.9,.85,.9]],
        ['coffee_table','Журнальный столик','Мебель',[1,.6,.45]],
        ['tv_stand','Тумба под телевизор','Мебель',[1.2,.45,.55]],
        ['floor_lamp','Торшер','Свет',[.4,.4,1.65],true],
        ['kettle','Чайник','Посуда',[.24,.2,.25],true],
        ['mug','Кружка','Посуда',[.12,.09,.11],true],
        ['bowl','Миска','Посуда',[.2,.2,.1],true],
        ['knife','Кухонный нож','Посуда',[.045,.28,.012],true],
        ['cutting_board','Разделочная доска','Посуда',[.28,.38,.025],true],
        ['dish_rack','Сушилка для посуды','Кухня и быт',[.45,.3,.18],true],
        ['dining_bench','Обеденная скамья','Мебель',[1.4,.38,.48]],
        ['shower','Душ с поддоном и занавеской','Сантехника',[.9,.9,2]],
        ['mirror','Зеркало','Сантехника',[.55,.04,.75],true,'wall',1],
        ['laundry_basket','Корзина для белья','Хозяйство',[.45,.4,.55]],
        ['basin','Таз','Хозяйство',[.5,.5,.18],true],
        ['towel_rail','Полотенцесушитель','Сантехника',[.5,.12,.7],true,'wall',.65],
        ['radiator','Радиатор отопления','Хозяйство',[.9,.16,.6],true,'wall',.15],
        ['water_heater','Водонагреватель','Техника',[.45,.4,.8],true,'wall',1],
        ['gas_cylinder','Газовый баллон','Хозяйство',[.3,.3,.85]],
        ['switchboard','Электрощиток','Техника',[.45,.16,.6],true,'wall',1.1],
        ['broom','Метла','Хозяйство',[.3,.12,1.3],true],
        ['mop','Швабра','Хозяйство',[.4,.15,1.3],true],
        ['trash_bin','Мусорное ведро','Хозяйство',[.35,.35,.5],true],
        ['shop_counter','Магазинный прилавок','Торговля',[1.5,.65,1]],
        ['cash_register','Кассовый аппарат','Торговля',[.4,.4,.3],true],
        ['display_case','Застеклённая витрина','Торговля',[1.2,.55,1.5]],
        ['refrigerated_display','Холодильная витрина','Торговля',[1.5,.85,1.2]],
        ['shop_scales','Торговые весы','Торговля',[.38,.3,.45],true],
        ['shopping_basket','Корзина для покупок','Торговля',[.45,.3,.28],true],
        ['pallet','Деревянный поддон','Склад и мастерская',[1.2,.8,.15],true],
        ['pallet_jack','Ручная гидравлическая тележка','Склад и мастерская',[.65,1.5,1.25]],
        ['workbench','Верстак','Склад и мастерская',[1.6,.7,.9]],
        ['vise','Тиски','Склад и мастерская',[.3,.35,.25],true],
        ['tool_cabinet','Инструментальный шкаф','Склад и мастерская',[.8,.5,1.8]],
        ['tire','Брошенная автомобильная шина','Мусор и обломки',[.68,.68,.23]],
        ['electric_pole','Электрический столб','Улица',[1.8,.4,7]],
        ['transformer','Трансформаторная будка','Улица',[3,2.5,2.8]],
        ['dumpster','Мусорный контейнер','Улица',[1.25,.9,1.3]],
        ['street_bench','Уличная скамейка','Улица',[1.8,.6,.9]],
        ['mailbox','Почтовый ящик','Улица',[.4,.2,.45],true,'wall',1],
        ['downpipe','Водосточная труба','Улица',[.2,.25,2.5],true,'wall',0],
        ['well','Колодец','Улица',[1.5,1.5,2]],
        ['road_sign','Дорожный знак','Улица',[.65,.18,2.4]],
        ['car_sedan','Брошенный седан','Транспорт',[1.7,4.2,1.45]],
        ['car_van','Брошенный фургон','Транспорт',[1.95,4.7,2.2]],
        ['car_burned','Обгоревший автомобиль','Транспорт',[1.7,4.1,1.35]],
        ['brick','Обломок кирпича','Мусор и обломки',[.25,.12,.065],true],
        ['concrete_chunk','Обломок бетона с арматурой','Мусор и обломки',[.9,.7,.5]],
        ['broken_boards','Сломанные доски','Мусор и обломки',[1.4,.75,.18],true],
        ['rubble','Куча строительного мусора','Мусор и обломки',[1.8,1.5,.6]],
        ['stones','Россыпь камней','Мусор и обломки',[1.5,1.2,.25],true],
        ['fallen_tree','Поваленное дерево','Мусор и обломки',[4,1.8,.9]],
        ['stump','Пень','Мусор и обломки',[.75,.68,.48]],
        ['hollow_tree','Дерево с дуплом','Мусор и обломки',[1.05,.95,2.15]],
        ['safe_small','Маленький сейф','Мебель',[.37,.34,.32]],
        ['safe_large','Большой сейф','Мебель',[.58,.53,.85]],
        ['sandbag','Мешок с песком','Укрепления',[.65,.35,.22]],
        ['sandbag_wall','Укрытие из мешков с песком','Укрепления',[2,.55,.85]],
        ['bottle','Брошенная бутылка','Мусор и обломки',[.08,.08,.28],true],
        ['tin_can','Консервная банка','Мусор и обломки',[.1,.1,.12],true],
        ['litter','Бумаги и упаковка','Мусор и обломки',[.8,.6,.04],true],
        ['table_setting','Набор посуды на одно место','Посуда',[.45,.4,.12],true],
        ['kitchen_set','Набор кухонной утвари','Посуда',[.65,.35,.25],true],
        ['child_bed','Детская кровать','Мебель',[.8,1.65,.7]],
        ['school_desk','Школьная парта','Мебель',[1.1,.6,.75]],
        ['blackboard','Школьная доска','Мебель',[1.8,.08,.9],true,'wall',1],
        ['exam_couch','Медицинская кушетка','Медицина',[.65,1.9,.8]],
        ['medical_cabinet','Медицинский шкаф','Медицина',[.8,.45,1.7]],
        ['sauna_bench','Полок для бани','Мебель',[1.8,.65,.85]],
        ['sauna_stove','Банная печь с камнями','Техника',[.65,.65,1]],
        ['monument','Памятник на постаменте','Улица',[2,1.8,4.2]],
        ['monument_ruined','Разрушенный памятник','Улица',[2.8,2.4,1.7]],
    ].map(([modelId,label,group,dimensions,passable=false,mount,elevation=0])=>({
        id:`household_${modelId}`,label,group,dimensions,passable,kind:'structure',icon:'▤',color:'#86735b',
        ...(mount?{mount,elevation}:{}),
        ...(['tv_stand','tool_cabinet','medical_cabinet','shop_counter','display_case','refrigerated_display',
            'laundry_basket','shopping_basket','trash_bin','dumpster','mailbox','fallen_tree','stump',
            'hollow_tree','sauna_stove','safe_small','safe_large'].includes(modelId)?{container:true}:{}),
        ...(['safe_small','safe_large'].includes(modelId)?{lockDifficulty:modelId==='safe_small'?8:13}:{}),
        visual:{family:'household',modelId,pivot:'bottom-center',orientation:0,
            ...(modelId === 'safe_large' ? {
                renderMode:'glb', modelPath:'/static/models/art/household-safe-large-low.glb?v=2',
                thumbnailImage:'/static/textures/household-safe-large.png', encodeSRGBOutput:true,
                license:'Fab Standard License',
                source:'https://www.fab.com/listings/1c755817-695b-4eea-9113-ce40946f28b3',
            } : householdReplacements[modelId] || scannedFurniture[modelId] || {renderMode:'procedural'})}
    })),
    ...[
        ['street_shed_corrugated', 'Уличный туалет из профнастила', 'Хозяйство', [1.33, 1.5, 2.06],
            'street-shed-corrugated', fabListing('852bf5b1-c303-4cfc-9c32-96b95c11b49c'), 'Fab Standard License'],
        ['street_shed_mixed', 'Уличный туалет', 'Хозяйство', [1.03, 1.38, 2.25],
            'street-shed-mixed', fabListing('86778474-6b1e-40bd-bf95-33e6f81cbd32'), 'Fab Standard License', false, 2],
        ['street_broken_wood_fence', 'Сломанный деревянный забор', 'Предметы и ограждения', [2.97, .255, 2.02],
            'street-broken-fence', fabListing('cb94e859-2c2f-4e64-a5d1-b76b11636131'), 'Fab Standard License'],
        ['street_abandoned_truck', 'Брошенный грузовик', 'Транспорт', [2.03, 5.46, 1.83],
            'street-truck-olive', fabListing('614d49ee-df24-4492-b422-266d242ab70a'), 'Fab Standard License'],
        ['street_tyre_stack', 'Стопка шин', 'Мусор и обломки', [.65, .65, .65],
            'street-tyre-stack', polyHaven('old_tyre'), 'CC0', false, 2],
        ['street_crushed_bottle', 'Смятая пластиковая бутылка', 'Мусор и обломки', [.067, .208, .067],
            'street-crushed-bottle', 'https://sketchfab.com/3d-models/low-poly-dirty-plastic-bottle-game-ready-8c86a495c46c4b30b0ea42a61b417d05', 'CC BY 4.0', true, 2],
    ].map(([id, label, group, dimensions, file, source, license, passable = false, version]) => ({
        id, label, group, dimensions, passable, kind: 'structure', icon: '▤', color: '#86735b',
        ...(id === 'street_broken_wood_fence' ? { baseType: 'fence', properties: { cover_class: 'flimsy' } } : {}),
        visual: streetModel(file, source, license, version),
    })),
    ...[
        ['distillery','Самогонный Аппарат','workbench',[1.6,.7,.9]],
        ['oven','Печь','sauna_stove',[.65,.65,1]],
        ['gunsmith','Станок Оружейника','workbench',[1.6,.7,.9]],
        ['armorer','Станок Бронника','workbench',[1.6,.7,.9]],
        ['mixer','Смесительный Станок','workbench',[1.6,.7,.9]],
        ['electrician','Станок Электрика','workbench',[1.6,.7,.9]],
    ].map(([id,label,modelId,dimensions])=>({
        id:`station_${id}`,baseType:`household_${modelId}`,label,group:'Станки',kind:'structure',
        icon:'⚙',color:'#86735b',dimensions,properties:{craft_workbench:label},
        visual:{renderMode:'procedural',family:'household',modelId,pivot:'bottom-center',orientation:0},
    })),
    {id:'station_aeration',label:'Аэрационная установка',group:'Станки',kind:'structure',
        icon:'⚙',color:'#527386',dimensions:[.9,.8,2],properties:{aeration_unit:true},
        visual:{renderMode:'procedural',family:'household',modelId:'aeration_column',pivot:'bottom-center',orientation:0}},
    ...[
        ['m18','Занавеска','curtain_panel',[1,.03,1],200,0],
        ['m19','Деревянная баррикада','barricade_wood',[1,.25,1],1000,5],
        ['m20','Металлический лист','barricade_metal',[1,.25,1],5000,40],
        ['m21','Прочная металлическая баррикада','barricade_reinforced',[1.5,.5,1.5],8500,60],
        ['m22','Мешок с песком','sandbag_wall',[1,.25,1],2500,40],
        ['m23','Кирпичная баррикада','barricade_brick',[1,.25,1.5],500,40],
    ].map(([id,label,modelId,dimensions,hp,protection])=>({id:'crafted_cover_'+id,baseType:'cover',label,group:'Укрепления',kind:'structure',
        icon:'▥',color:'#86735b',dimensions,properties:{cover_max_hp:hp,cover_hp:hp,cover_base_physical_protection:protection,cover_physical_protection:protection},
        visual:{renderMode:'procedural',family:'household',modelId,pivot:'bottom-center',orientation:0}})),
    ...[
        ['oak','Дуб',[5.5,5,8]],['birch','Берёза',[3.8,3.5,9]],['pine','Сосна',[4.5,4,10]],
        ['tall_grass','Высокая трава',[1.2,1,.95]],
    ].flatMap(([species,label,dimensions])=>[
        ['green','зелёный'],['dry','подсохший'],['dead','сухостой'],
    ].map(([state,title])=>({id:`nature_${species}_${state}`,label:`${label} · ${
        ['birch','pine','tall_grass'].includes(species)
            ? ({green:'зелёная',dry:'подсохшая',dead:'сухая'}[state]) : title}`,group:'Растительность',
        kind:'structure',icon:'♠',dimensions,passable:species==='tall_grass',color:'#788064',
        colorChannels: species === 'tall_grass' ? { foliage_color: 'Оттенок травы' }
            : state === 'dead' ? woodColor : { ...woodColor, ...leafColor },
        visual:{renderMode:'procedural',family:'household',modelId:`${species}_${state}`,pivot:'bottom-center',orientation:0}}))),
    ...[
        ['green', 'Куст · зелёный', 'shrub_02_1', [1.12, 1.04, 1.0], { ...woodColor, ...leafColor }],
        ['dry', 'Куст · подсохший', 'shrub_02_dry', [1.08, 1.0, 1.02], { ...woodColor, ...leafColor }],
        ['dead', 'Куст · без листьев', 'shrub_02_leafless', [.93, .87, .95], woodColor],
    ].map(([state, label, node, dimensions, colorChannels]) => ({
        id: `nature_bush_${state}`, group: 'Растительность', label, icon: '♣',
        kind: 'structure', passable: true, color: '#788064', dimensions, colorChannels,
        visual: swampModel(node),
    })),
    ...[
        ['ruin_wall_low','Остаток разрушенной стены','wall',[2,.2,.65],false,'#aaa18e',{structural_damage:{version:1,material:'masonry'}}],
        ['ruin_wall_high','Высокий обломок стены','wall',[2,.2,1.35],false,'#aaa18e',{structural_damage:{version:1,material:'masonry'}}],
        ['ruin_partition_low','Остаток разрушенной перегородки','wall',[2,.14,.65],false,'#80786c',{structural_damage:{version:1,material:'masonry'}}],
        ['ruin_partition_high','Высокий обломок перегородки','wall',[2,.14,1.35],false,'#80786c',{structural_damage:{version:1,material:'masonry'}}],
        ['ruin_masonry_debris','Обломки стены с арматурой','household_rubble',[1.8,.8,.22],true,'#aaa18e',{structural_debris:{version:1,material:'masonry'}}],
        ['ruin_wood_debris','Обломки деревянного перекрытия','household_rubble',[1.8,.8,.18],true,'#77604a',{structural_debris:{version:1,material:'wood'}}],
        ['ruin_wood_opening','Пролом деревянного перекрытия','floor_opening',[2,2,.05],true,'#776d5d',{structural_damage:{version:1,material:'wood'}}],
        ['ruin_masonry_opening','Пролом бетонного перекрытия','floor_opening',[2,2,.05],true,'#8b887c',{structural_damage:{version:1,material:'masonry'}}],
    ].map(([id,label,baseType,dimensions,passable,color,properties])=>({
        id,label,baseType,dimensions,passable,color,properties,kind:'structure',group:'Разрушения',icon:'▨',
    })),
    ...[
        ['megascans_concrete_rubble_pile', 'Груда бетонных обломков', [1.6, 1.34, .17],
            'masonry', '#aaa18e', 'f07637e3-5af8-436d-bb47-4552285e539e'],
        ['megascans_concrete_rubble_piece', 'Обломок бетона', [.36, .28, .22],
            'masonry', '#aaa18e', '95ed1280-5868-42c1-b090-ac4dfc3b85f3'],
        ['megascans_wooden_beam', 'Обломок балки', [1.12, .17, .13],
            'wood', '#77604a', 'e35db83d-ae52-4cd1-b023-3705432a8a24'],
    ].map(([id, label, dimensions, material, color, listing]) => ({
        id, label, dimensions, color, baseType: 'household_rubble', passable: true,
        kind: 'structure', group: 'Разрушения', icon: '▨',
        properties: { cover_enabled: false, blocks_vision: false, structural_debris: { version: 1, material } },
        visual: {
            renderMode: 'glb', modelPath: `/static/models/art/${id}.glb`, pivot: 'bottom-center',
            encodeSRGBOutput: true, source: `https://www.fab.com/listings/${listing}`, license: 'Fab Standard License',
        },
    })),
    // BEGIN IMPORTED ASSETS: generated by scripts/asset_import/import.mjs
    {"id":"art_rusty_barrel","label":"Ржавая бочка","baseType":"barrel","kind":"structure","group":"Предметы и ограждения","icon":"◉","color":"#8a6444","dimensions":[0.65,0.65,0.9],"visual":{"renderMode":"glb","modelPath":"/static/models/art/art_rusty_barrel.glb","encodeSRGBOutput":true,"pivot":"bottom-center","orientation":0,"groundClearance":0.008,"source":"https://polyhaven.com/a/Barrel_01","license":"CC0"}},
    {"id":"art_chainlink_fence","label":"Сетчатый забор","baseType":"fence","kind":"structure","group":"Предметы и ограждения","icon":"╫","color":"#8b7458","dimensions":[2,0.15,1.2],"visual":{"renderMode":"glb","modelPath":"/static/models/art/art_chainlink_fence.glb","encodeSRGBOutput":true,"shadowExcludedMaterials":["modular_chainlink_fence_wire"],"pivot":"bottom-center","orientation":0,"groundClearance":0.008,"source":"https://polyhaven.com/a/modular_chainlink_fence","license":"CC0"}},
    {"id":"art_rusty_metal","label":"Окрашенный ржавый металл","baseType":"wall","kind":"structure","group":"Поверхности","icon":"▥","color":"#80786c","dimensions":[2,0.2,2.4],"visual":{"renderMode":"pbr","maps":{"color":"/static/materials/art/rusty_metal/color.jpg","normal":"/static/materials/art/rusty_metal/normal.jpg","arm":"/static/materials/art/rusty_metal/arm.jpg"},"source":"https://polyhaven.com/a/rusty_metal_sheet","license":"CC0"}},
    {"id":"art_aged_wood","label":"Состаренное дерево","baseType":"floor","kind":"structure","group":"Поверхности","icon":"▦","color":"#776d5d","dimensions":[2,2,0.12],"visual":{"renderMode":"pbr","maps":{"color":"/static/materials/art/aged_wood/color.jpg","normal":"/static/materials/art/aged_wood/normal.jpg","arm":"/static/materials/art/aged_wood/arm.jpg"},"source":"https://polyhaven.com/a/wood_planks_dirt","license":"CC0"}},
    {"id":"art_worn_plaster","label":"Выцветшая штукатурка","baseType":"wall","kind":"structure","group":"Поверхности","icon":"▥","color":"#80786c","dimensions":[2,0.2,2.4],"visual":{"renderMode":"pbr","maps":{"color":"/static/materials/art/worn_plaster/color.jpg","normal":"/static/materials/art/worn_plaster/normal.jpg","arm":"/static/materials/art/worn_plaster/arm.jpg"},"source":"https://polyhaven.com/a/concrete_wall_003","license":"CC0"}},
    {"id":"art_dirty_earth","label":"Грязная земля","baseType":"floor","kind":"structure","group":"Поверхности","icon":"▦","color":"#776d5d","dimensions":[2,2,0.12],"visual":{"renderMode":"pbr","maps":{"color":"/static/materials/art/dirty_earth/color.jpg","normal":"/static/materials/art/dirty_earth/normal.jpg","arm":"/static/materials/art/dirty_earth/arm.jpg"},"source":"https://polyhaven.com/a/dirt","license":"CC0"}},
    // END IMPORTED ASSETS
    ...[
        ['swamp_fern_02_1', 'Папоротник 1', 'fern_02_1', [1.9245, 2.1388, 1], true],
        ['swamp_fern_02_2', 'Папоротник 2', 'fern_02_2', [2.3141, 2.0896, 1], true],
        ['swamp_fern_02_3', 'Папоротник 3', 'fern_02_3', [2.5044, 2.1903, 1], true],
        ['swamp_fern_02_4', 'Папоротник 4', 'fern_02_4', [2.688, 2.7842, 1], true],
        ['swamp_shrub_02_1', 'Болотный куст 1', 'shrub_02_1', [0.7768, 0.9716, 1], true],
        ['swamp_shrub_02_2', 'Болотный куст 2', 'shrub_02_2', [0.7371, 0.8497, 1], true],
        ['swamp_shrub_02_3', 'Болотный куст 3', 'shrub_02_3', [1.3438, 1.738, 1], true],
        ['swamp_shrub_02_4', 'Болотный куст 4', 'shrub_02_4', [0.8788, 0.8932, 1], true],
        ['swamp_dead_tree_trunk_02_1', 'Сломанный ствол', 'dead_tree_trunk_02_1', [1, 0.2583, 0.2608], false],
        ['swamp_tree_stump_02_1', 'Трухлявый пень', 'tree_stump_02_1', [1, 0.9151, 0.3416], false],
        ['swamp_dry_branches_medium_01_1', 'Сухие ветки 1', 'dry_branches_medium_01_1', [0.2477, 1, 0.2623], false],
        ['swamp_dry_branches_medium_01_2', 'Сухие ветки 2', 'dry_branches_medium_01_2', [0.1435, 1, 0.1367], false],
        ['swamp_dry_branches_medium_01_3', 'Сухие ветки 3', 'dry_branches_medium_01_3', [0.1631, 1, 0.1856], false],
        ['swamp_pine_roots_1', 'Оголённые корни 1', 'pine_roots_1', [1, 0.4746, 0.0822], false],
        ['swamp_pine_roots_2', 'Оголённые корни 2', 'pine_roots_2', [1, 0.6097, 0.0898], false],
        ['swamp_rock_09_1', 'Камень', 'rock_09_1', [0.5126, 1, 0.2252], false],
        ['swamp_rock_moss_set_02_1', 'Замшелый камень 1', 'rock_moss_set_02_1', [1, 0.7171, 0.4399], false],
        ['swamp_rock_moss_set_02_2', 'Замшелый камень 2', 'rock_moss_set_02_2', [1, 0.8086, 0.4294], false],
        ['swamp_rock_moss_set_02_3', 'Замшелый камень 3', 'rock_moss_set_02_3', [1, 0.6244, 0.3733], false],
        ['swamp_rock_moss_set_02_4', 'Замшелый камень 4', 'rock_moss_set_02_4', [1, 0.7054, 0.3506], false],
        ['swamp_rock_moss_set_02_5', 'Замшелый камень 5', 'rock_moss_set_02_5', [1, 0.7829, 0.6679], false],
        ['swamp_rock_moss_set_02_6', 'Замшелый камень 6', 'rock_moss_set_02_6', [1, 0.9199, 0.4678], false],
        ['swamp_rock_moss_set_02_7', 'Замшелый камень 7', 'rock_moss_set_02_7', [1, 0.5433, 0.5973], false],
        ['swamp_wheat_wild_1', 'Дикий злак', 'wheat-wild_1', [0.5491, 0.6873, 1], true],
        ['swamp_reeds_1', 'Рогоз', 'reeds_1', [0.8008, 0.6647, 1], true],
        ['swamp_dead_tree_1', 'Сухое болотное дерево', 'dead-tree_1', [0.7785, 0.4545, 1], false],
        ['swamp_dead_pine_1', 'Сухая сосна', 'dead-pine_1', [0.5271, 0.4983, 1], false],
        ['swamp_water_snag', 'Торчащая коряга', 'swamp_water_snag', [1.28, .78, .97], false],
        ['swamp_water_broken_tree', 'Обломок дерева в воде', 'swamp_water_broken_tree', [2.15, 1.18, 1.56], false],
    ].map(([id, label, modelNode, dimensions, plant]) => ({
        id, label, dimensions, kind: 'structure', group: 'Природа', icon: '♣',
        hidden: id.startsWith('swamp_shrub_') || id === 'swamp_rock_09_1',
        passable: plant, color: '#7b8169',
        ...(plant ? { colorChannels: id.startsWith('swamp_shrub_') ? { ...woodColor, ...leafColor }
            : id.startsWith('swamp_fern_') ? leafColor : { foliage_color: 'Оттенок растения' } }
            : id.startsWith('swamp_rock_moss_') ? { colorChannels: { foliage_color: 'Оттенок мха' } }
                : id === 'swamp_rock_09_1' ? {} : { colorChannels: woodColor }),
        visual: { ...swampModel(modelNode, id.startsWith('swamp_water_') ? -.17
            : id.startsWith('swamp_pine_roots_') ? .022 : -.032),
            ...(id.startsWith('swamp_rock_moss_') ? {
                modelPath: '/static/models/art/swamp-moss-rocks.glb',
                source: 'https://polyhaven.com/a/rock_moss_set_02',
            } : {}),
            ...(id.startsWith('swamp_shrub_') ? { visualDimensions: [
                Math.max(dimensions[0], 1.02), Math.max(dimensions[1], .98), dimensions[2] * .91,
            ] } : {}),
            ...(id === 'swamp_dead_tree_trunk_02_1' ? {
                groundContactRatio: .12, groundClearance: -.006,
                visualDimensions: [dimensions[0], dimensions[1], dimensions[2] * .69],
            } : {}),
        },
    })),
    { id: 'art_crow', label: 'Ворона', group: 'Природа', icon: '◆', kind: 'structure',
        passable: true, color: '#303035', dimensions: [0.13, 0.48, 0.27],
        visual: { renderMode: 'glb', modelPath: '/static/models/art/crow-perched.glb',
            pivot: 'bottom-center', colorGain: 1.18,
            source: 'https://sketchfab.com/3d-models/crow-d5a9b0df4da3493688b63ce42c8a83e2',
            license: 'CC BY 4.0' } },
    ...[
        ['art_corrugated_iron_wall', 'Ржавый профнастил', 'wall', 'rusty_corrugated_iron', '#888781', 'https://polyhaven.com/a/rusty_corrugated_iron', null, null, 0.08],
        ['art_concrete_wall', 'Бетонная стена', 'wall', 'concrete005', '#8c8a81', 'https://ambientcg.com/view?id=Concrete005', 'height.jpg', 0.012],
        ['art_concrete_floor', 'Бетонный пол', 'floor', 'concrete005', '#8c8a81', 'https://ambientcg.com/view?id=Concrete005', 'height.jpg', 0.012],
        ['art_cracked_concrete_wall', 'Бетонная стена с трещинами', 'wall', 'concrete005_cracked', '#8c8a81', 'https://polyhaven.com/a/cracked_concrete', 'height.png', 0.02],
        ['art_cracked_concrete_floor', 'Бетонный пол с трещинами', 'floor', 'concrete005_cracked', '#8c8a81', 'https://polyhaven.com/a/cracked_concrete', 'height.png', 0.02],
    ].map(([id, label, baseType, folder, color, source, heightMap, heightScale, thickness = 0.2]) => ({
        id, label, baseType, color, kind: 'structure', group: 'Поверхности',
        icon: baseType === 'wall' ? '▥' : '▦',
        dimensions: baseType === 'wall' ? [2, thickness, 2.4] : [2, 2, 0.12],
        visual: { renderMode: 'pbr', source, license: 'CC0', maps: {
            color: `/static/materials/art/${folder}/color.jpg`,
            ...(folder === 'concrete005_cracked'
                ? { colorKtx2: `/static/materials/art/${folder}/color.ktx2` } : {}),
            normal: `/static/materials/art/${folder}/normal.jpg`,
            arm: `/static/materials/art/${folder}/arm.jpg`,
            ...(heightMap ? {
                height: `/static/materials/art/${folder}/${heightMap}`, heightScale,
                // У карты трещин большая часть высот занимает узкую полосу около среднего серого.
                heightRange: folder === 'concrete005_cracked' ? [.40, .56] : [.32, .79],
            } : {}),
        } },
    })),
    ...[
        ['megascans_concrete_floor', 'Потёртый бетонный пол', 'floor', '#8a8d8f', 'f4b85cb0-9e15-42b5-997e-604cd09cbcd0', 'grey'],
        ['megascans_concrete_pavement', 'Уличная бетонная площадка', 'floor', '#8c8880', 'eb4cd12c-22d6-45a5-9063-4d2d0c42f4a9'],
        ['megascans_concrete_wall', 'Бетонная стена с пятнами', 'wall', '#8a8b85', 'c1b5e82e-e9af-40d6-8c55-470ab4d7dfb8', 'stains'],
        ['megascans_concrete_industrial', 'Грубая бетонная стена', 'wall', '#84817a', 'a1de8af1-1db0-43d1-a3fe-c9e2e32d063e'],
        ['megascans_damaged_concrete_slab', 'Бетонная плита со сколами', 'floor', '#a19c8d', 'afe6eb53-f9bb-462c-87a4-75f507fab2ed'],
        ['megascans_damaged_concrete_wall', 'Стена из выщербленного бетона', 'wall', '#9b9a90', '9b568d93-f7a3-4ae2-9381-ce5d6bb14e80'],
        ['megascans_worn_wooden_planks', 'Выветренные доски', 'floor', '#887c6b', '7992bc73-2fd9-4b56-b25a-c549d7d9e1b5'],
        ['megascans_corrugated_metal', 'Ржавый профнастил', 'roof', '#8b7f75', '109b6f59-253b-4a54-aa50-ade924223725'],
    ].map(([id, label, baseType, color, sourceId, finish]) => ({
        id, label, baseType, color, kind: 'structure', group: 'Поверхности',
        icon: baseType === 'wall' ? '▥' : '▦',
        dimensions: baseType === 'wall' ? [2, 0.2, 2.4] : [2, 2, 0.12],
        visual: {
            renderMode: 'pbr',
            source: `https://www.fab.com/listings/${sourceId}`,
            license: 'Fab Standard License',
            ...(finish === 'stains' ? { wallPatternMeters: [8, 2] } : {}),
            thumbnailImage: `/static/materials/art/${id}/preview.webp${finish ? '?v=2' : ''}`,
            maps: {
                color: `/static/materials/art/${id}/color.jpg${finish ? '?v=2' : ''}`,
                normal: `/static/materials/art/${id}/normal.jpg${finish === 'stains' ? '?v=2' : ''}`,
                arm: `/static/materials/art/${id}/arm.jpg${finish === 'stains' ? '?v=2' : ''}`,
            },
        },
    })),
    ...[
        ["cc0_asbestos_sheet_02","Серый волнистый шифер","roof","#746b64","https://polyhaven.com/a/asbestos_sheet_02",1.8,"flimsy", {
            roofProfile: {height: 0.035, samples: [
                0.023, 0.083, 0.312, 0.609, 0.878, 0.993, 0.961, 0.783, 0.512, 0.242, 0.063, 0.059, 0.246, 0.53, 0.795, 0.945,
                0.964, 0.828, 0.569, 0.297, 0.204, 0.451, 0.709, 0.842, 0.838, 0.715, 0.463, 0.185, 0.002, 0, 0.172, 0.464,
                0.754, 0.919, 0.924, 0.795, 0.548, 0.287, 0.065, 0.013, 0.146, 0.418, 0.724, 0.938, 0.979, 0.878, 0.639, 0.37,
                0.123, 0.021, 0.117, 0.379, 0.671, 0.917, 0.996, 0.934, 0.724, 0.457, 0.196, 0.054, 0.102, 0.337, 0.628, 0.89,
                1, 0.979, 0.806, 0.534, 0.264, 0.096, 0.104, 0.288, 0.569, 0.836, 0.983, 0.995, 0.85, 0.582, 0.304, 0.1,
                0.062, 0.215, 0.482, 0.749, 0.922, 0.966, 0.859, 0.609, 0.33, 0.245, 0.515, 0.776, 0.901, 0.888, 0.756, 0.494,
                0.216, 0.033, 0.029, 0.192, 0.473, 0.758, 0.926, 0.933, 0.808, 0.558, 0.287, 0.064, 0.015, 0.143, 0.412, 0.712,
                0.921, 0.963, 0.864, 0.628, 0.351, 0.107, 0.01, 0.112, 0.37, 0.66, 0.899, 0.969, 0.894, 0.68, 0.412, 0.155,
            ]},
        }],
        ["cc0_corrugated_iron_02","Оцинкованная кровля","roof","#5e5d56","https://polyhaven.com/a/corrugated_iron_02",2.7,"medium", {
            metalnessFactor: 0.55, roofProfile: {height: 0.025, samples: [
                0.13, 0.079, 0.073, 0.86, 0.699, 0.103, 0.052, 0.103, 0.964, 0.148, 0.045, 0.04, 0.675, 0.822, 0.06, 0.034,
                0.044, 0.926, 0.237, 0.072, 0.086, 0.516, 0.947, 0.147, 0.049, 0.096, 0.952, 0.471, 0.052, 0.043, 0.249, 0.948,
                0.097, 0.034, 0.025, 0.892, 0.712, 0.118, 0.085, 0.157, 0.968, 0.178, 0.072, 0.009, 0.611, 0.808, 0.062, 0.064,
                0.105, 0.952, 0.223, 0.048, 0.045, 0.507, 0.929, 0.109, 0.081, 0.09, 0.953, 0.53, 0.084, 0.047, 0.282, 0.954,
                0.093, 0.057, 0.056, 0.857, 0.675, 0.065, 0.037, 0.136, 1, 0.183, 0.095, 0.075, 0.718, 0.837, 0.11, 0.046,
                0.001, 0.919, 0.216, 0.067, 0.072, 0.51, 0.933, 0.082, 0.048, 0.05, 0.955, 0.51, 0.111, 0.09, 0.294, 0.962,
                0.165, 0.025, 0.037, 0.831, 0.638, 0.071, 0.067, 0.144, 0.969, 0.145, 0.061, 0.063, 0.736, 0.85, 0.105, 0.084,
                0.113, 0.977, 0.331, 0.027, 0.045, 0.423, 0.924, 0.061, 0.036, 0.039, 0.905, 0.514, 0.03, 0, 0.216, 0.98,
            ]},
        }],
        ["cc0_box_profile_metal_sheet","Красный крашеный профнастил","roof","#552b22","https://polyhaven.com/a/box_profile_metal_sheet",2,"medium", {
            metalnessFactor: 0.52, roofProfile: {height: 0.023, samples: [
                0.096, 0.097, 0.12, 0.113, 0.11, 0.194, 0.817, 0.913, 0.728, 0.153, 0.127, 0.135, 0.145, 0.136, 0.142, 0.168,
                0.166, 0.175, 0.478, 0.999, 1, 0.614, 0.183, 0.206, 0.239, 0.239, 0.227, 0.235, 0.244, 0.207, 0.175, 0.471,
                0.9, 0.851, 0.45, 0, 0.005, 0.044, 0.068, 0.105, 0.168, 0.222, 0.243, 0.269, 0.693, 0.927, 0.917, 0.476,
                0.146, 0.146, 0.166, 0.12, 0.097, 0.106, 0.086, 0.049, 0.045, 0.552, 0.862, 0.859, 0.303, 0.079, 0.09, 0.11,
                0.088, 0.088, 0.106, 0.1, 0.082, 0.149, 0.858, 0.932, 0.709, 0.132, 0.11, 0.108, 0.104, 0.088, 0.089, 0.11,
                0.104, 0.111, 0.488, 0.94, 0.936, 0.47, 0.132, 0.15, 0.176, 0.164, 0.161, 0.185, 0.193, 0.174, 0.173, 0.664,
                0.969, 0.927, 0.399, 0.164, 0.181, 0.202, 0.188, 0.189, 0.205, 0.193, 0.174, 0.224, 0.672, 0.865, 0.833, 0.347,
                0.05, 0.055, 0.087, 0.056, 0.055, 0.084, 0.08, 0.065, 0.078, 0.638, 0.905, 0.87, 0.259, 0.097, 0.101, 0.115,
            ]},
        }],
        ["cc0_clay_roof_tiles_02", "Терракотовая черепица", "roof", "#80533a", "https://polyhaven.com/a/clay_roof_tiles_02", 2.55, "flimsy"],
        ["cc0_bitumen", "Рубероид", "roof", "#423d3a", "https://polyhaven.com/a/bitumen", 20, null],
        ["cc0_red_bricks_04", "Красный кирпич", "wall", "#5a3c25", "https://polyhaven.com/a/red_bricks_04", 2.5, "strong"],
        ["cc0_brick_wall_08", "Серый кирпич", "wall", "#6b6562", "https://polyhaven.com/a/brick_wall_08", 1.9, "strong"],
        ["cc0_brick_wall_003", "Песочный кирпич", "wall", "#967d66", "https://polyhaven.com/a/brick_wall_003", 3, "strong"],
        ["cc0_red_clinker", "Облицовочный клинкер", "wall", "#ac8b71", "https://www.sharetextures.com/textures/wall/red-clinker", 1.5, "strong"],
        ["cc0_white_brick_wall", "Светлый силикатный кирпич", "wall", "#b8b7ba", "https://www.sharetextures.com/textures/wall/white-brick-wall", 3, "strong"],
        ["cc0_cinder_block", "Шлакоблок", "wall", "#93918c", "https://proctexture.com/textures/brick/concrete-block/cinder-block", 1.2, "strong"],
        ["cc0_painted_block", "Светлый газоблок", "wall", "#c8c3ba", "https://proctexture.com/textures/brick/concrete-block/painted-block", 1.8, "medium"],
        ["cc0_gravel_embedded_concrete", "Бетонная панель с каменной крошкой", "wall", "#958e84", "https://polyhaven.com/a/gravel_embedded_concrete", 2, "very_strong"],
        ["cc0_tiles054", "Светлая фасадная плитка", "wall", "#d0d1d3", "https://ambientcg.com/view?id=Tiles054", 2.1, "strong"],
        ["cc0_wood_trunk_wall", "Бревенчатый сруб", "wall", "#57453b", "https://polyhaven.com/a/wood_trunk_wall", 1.3, "strong"],
        ["cc0_wood_plank_wall", "Деревянная вагонка", "wall", "#493831", "https://polyhaven.com/a/wood_plank_wall", 1, "flimsy"],
        ["cc0_white_plaster_02", "Светлая штукатурка", "wall", "#9c9587", "https://polyhaven.com/a/white_plaster_02", 1, null, {"tintLuminance":0.3059}],
        ["cc0_painted_plaster_wall", "Крашеная штукатурка", "wall", "#aba3a0", "https://polyhaven.com/a/painted_plaster_wall", 2, null, {"tintLuminance":0.3739}],
        ["cc0_blue_plaster_wall", "Голубая крашеная стена", "wall", "#7e95a0", "https://polyhaven.com/a/blue_plaster_wall", 2, null, {"tintLuminance":0.2848}],
        ["cc0_rounded_square_tiled_wall", "Мелкий бежевый кафель", "wall", "#857665", "https://polyhaven.com/a/rounded_square_tiled_wall", 2, null],
        ["cc0_wallpaper_6", "Обои с цветочным орнаментом", "wall", "#6e7265", "https://www.sharetextures.com/textures/wall/wallpaper-6", 0.9, null, {"tintLuminance":0.183}],
        ["cc0_wallpaper_18", "Обои с синим узором", "wall", "#9aa5b1", "https://www.sharetextures.com/textures/wall/wallpaper-18", 0.72, null, {"tintLuminance":0.4776}],
        ["cc0_wallpaper_19", "Светлые обои с геометрическим орнаментом", "wall", "#d4d4d4", "https://www.sharetextures.com/textures/wall/wallpaper-19", 0.84, null, {"tintLuminance":0.6655}],
        ["cc0_decrepit_wallpaper", "Старые облупившиеся обои", "wall", "#776b5e", "https://polyhaven.com/a/decrepit_wallpaper", 2.5, null, {"tintLuminance":0.1536}],
        ["cc0_laminate_floor", "Светлый ламинат", "floor", "#8d7452", "https://polyhaven.com/a/laminate_floor", 2, null],
        ["cc0_laminate_floor_02", "Серо-коричневый ламинат", "floor", "#9b8063", "https://polyhaven.com/a/laminate_floor_02", 1.7, null],
        ["cc0_woodfloor034", "Паркет ёлочкой", "floor", "#8b6d4c", "https://ambientcg.com/view?id=WoodFloor034", 1.9, null],
        ["cc0_interior_tiles", "Бежевая напольная плитка", "floor", "#aa9884", "https://polyhaven.com/a/interior_tiles", 1.9, null],
        ["cc0_linoleum_brown", "Коричневый линолеум", "floor", "#957b5f", "https://polyhaven.com/a/linoleum_brown", 2, null],
        ["cc0_old_linoleum_flooring_01", "Линолеум с геометрическим узором", "floor", "#a38563", "https://polyhaven.com/a/old_linoleum_flooring_01", 2, null],
    ].map(([id, label, baseType, color, source, patternMeters, coverClass, tuning = {}]) => {
        const folder = `/static/materials/art/${id}`;
        const surfaces = baseType === 'floor' && id === 'cc0_interior_tiles' ? ['floor', 'wall']
            : baseType === 'roof' && /metal_sheet|corrugated_iron/.test(id) ? ['roof', 'wall'] : [baseType];
        return {
            id, label, baseType, color, surfaceTypes: surfaces, kind: 'structure', group: 'Поверхности',
            icon: baseType === 'wall' ? '▥' : '▦',
            dimensions: baseType === 'wall' ? [2, .2, 2.4] : [2, 2, .12],
            ...(baseType === 'roof' ? {elevation: 2.4, passable: true} : {}),
            ...(coverClass ? {properties: {cover_class: coverClass}} : {}),
            visual: {
                renderMode: 'pbr', source, license: 'CC0', patternMeters,
                thumbnailImage: `${folder}/preview.webp`,
                ...tuning,
                maps: {color: `${folder}/color.jpg`, normal: `${folder}/normal.jpg`, arm: `${folder}/arm.jpg`},
            },
        };
    }),
]);

export function findLocationAsset(id) {
    return LOCATION_ASSETS.find(asset => asset.id === id) || null;
}

const assetGroupMap = {
    'Поверхности': 'Постройки', 'Разрушения': 'Постройки', 'Укрепления': 'Постройки',
    'Кухня и быт': 'Быт', 'Сантехника': 'Быт', 'Посуда': 'Быт', 'Декор': 'Быт',
    'Техника': 'Оборудование', 'Станки': 'Оборудование', 'Медицина': 'Оборудование',
    'Торговля': 'Оборудование', 'Склад и мастерская': 'Оборудование',
    'Хозяйство': 'Улица', 'Транспорт': 'Улица', 'Мусор и обломки': 'Улица',
    'Предметы и ограждения': 'Улица', 'Огонь': 'Свет',
};

const furnitureSubgroups = {
    'Столы': ['table', 'household_coffee_table'],
    'Стулья и скамьи': ['chair', 'household_stool', 'household_armchair', 'household_dining_bench', 'household_sauna_bench'],
    'Кровати и диваны': ['household_bed_single', 'household_bed_double', 'household_child_bed', 'household_sofa'],
    'Учебная мебель': ['household_school_desk', 'household_blackboard'],
};
const streetSubgroups = {
    'Городская мебель': ['household_street_bench', 'household_dumpster', 'household_mailbox'],
    'Памятники': ['household_monument', 'household_monument_ruined'],
    'Двор и хозяйство': ['household_clothes_line'],
};

export function locationAssetCategory(asset) {
    if (asset.surfaceTypes) return {group: 'Постройки', subgroup: {wall: 'Отделка стен', floor: 'Напольные покрытия', roof: 'Кровельные материалы'}[asset.baseType]};
    if (asset.baseType === 'door' || asset.id === 'door') return {group:'Постройки',subgroup:'Двери и проёмы'};
    if (asset.group === 'Растительность' || asset.group === 'Природа') {
        if (asset.id === 'tent') return { group: 'Улица', subgroup: 'Двор и хозяйство' };
        if (asset.id === 'rock' || asset.id.startsWith('swamp_rock_')) return { group: 'Природа', subgroup: 'Камни' };
        if (asset.id === 'tree' || /^(nature_(oak|birch|pine)_|swamp_(dead_|tree_stump|dry_branches|pine_roots|water_))/.test(asset.id)) {
            return { group: 'Природа', subgroup: 'Деревья' };
        }
        return { group: 'Природа', ...(asset.id !== 'art_crow' ? { subgroup: 'Мелкая растительность' } : {}) };
    }
    if (asset.id.endsWith('_lamp') || asset.id.endsWith('_bulb') || asset.group === 'Свет') {
        return { group: 'Свет', subgroup: asset.kind === 'lamp' ? 'Источники света' : 'Светильники' };
    }
    if (asset.group === 'Аномалии') {
        return { group: asset.group, subgroup: asset.rank ? `Ранг ${asset.rank}` : 'Без ранга' };
    }
    if (asset.group === 'Мебель') {
        const branch = Object.entries(furnitureSubgroups).find(([, ids]) => ids.includes(asset.id));
        return { group: asset.group, subgroup: branch?.[0] || 'Хранение' };
    }
    if (asset.group === 'Улица') {
        const branch = Object.entries(streetSubgroups).find(([, ids]) => ids.includes(asset.id));
        return { group: asset.group, subgroup: branch?.[0] || 'Инфраструктура' };
    }
    const subgroup = { 'Постройки': 'Конструкции', 'Хозяйство': 'Двор и хозяйство' }[asset.group] || asset.group;
    return { group: assetGroupMap[asset.group] || asset.group, subgroup };
}
