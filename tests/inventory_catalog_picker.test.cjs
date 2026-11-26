const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('app/static/js/characterSheet.js','utf8')
    +'\n'+fs.readFileSync('app/static/js/inventoryContainers.js','utf8');
const templateEditing=fs.readFileSync('app/static/js/templateEditing.js','utf8');
const context=vm.createContext({
    window:{isGM:true},escapeHtml:value=>String(value),
    ITEM_CATEGORY_ORDER:[],WEAPON_SUBCATEGORY_ORDER:[],CONSUMABLE_SECTION_ORDER:[],
    compareTemplatesBySourceOrder:()=>0,
    allTemplatesCache:[],
});

test('рюкзаки идут по цене от Сумки до БФРР независимо от ID и строк исходника', () => {
    const sortContext = vm.createContext({});
    vm.runInContext(source.match(/function compareTemplatesBySourceOrder\([\s\S]*?\n\}/)[0], sortContext);
    const expected = ['Сумка','Вещмешок','Спортивный рюкзак','Рюкзак','Разгрузочный рюкзак','Большой рюкзак','БФРР'];
    const catalog = JSON.parse(fs.readFileSync('app/data/equipment_catalog.json','utf8')).templates;
    const backpacks = catalog.filter(item => item.category === 'backpack' && expected.includes(item.name));
    assert.equal(backpacks.length,7);
    assert.deepEqual(backpacks.sort(sortContext.compareTemplatesBySourceOrder).map(item=>item.name),expected);
    assert.deepEqual(backpacks.map(item=>item.price),[500,750,1500,3000,7500,15000,35000]);
});

test('новые противогазы получают полную прочность по каталогу, явный ноль сохраняется', () => {
    const creation = vm.createContext({
        generateItemId: () => 'issued-mask', structuredClone,
        isLiquidCanister: () => false,
    });
    const code = source.match(/function createItemFromTemplate\([\s\S]*?\n\}/)[0];
    vm.runInContext(code, creation);
    const maxima = {'Противогаз Респиратор':5,'Противогаз ГП-5':8,'Противогаз ГП-9В':10,
        'Противогаз ГП-7':12,'Противогаз СП-10':16,'Противогаз МП-50':20};
    const catalog = JSON.parse(fs.readFileSync('app/data/equipment_catalog.json','utf8')).templates;
    const masks = catalog.filter(item => item.category === 'gas_mask');
    assert.equal(masks.length, Object.keys(maxima).length);
    for (const template of masks) {
        const item = creation.createItemFromTemplate(template);
        assert.equal(item.durability, maxima[template.name], template.name);
        assert.equal(item.maxDurability, maxima[template.name], template.name);
        const broken = creation.createItemFromTemplate({...template,
            attributes:{...template.attributes,durability:0}});
        assert.equal(broken.durability, 0);
    }
    const versioned = creation.createItemFromTemplate({...masks[0], templateVersion:42});
    assert.equal(versioned.templateVersion, 42);
});
const helmetKindsStart=templateEditing.indexOf('export const helmetTemplateKinds');
const helmetKindEnd=templateEditing.indexOf('\n}',templateEditing.indexOf('export function helmetTemplateKind('))+2;
vm.runInContext(templateEditing.slice(helmetKindsStart,helmetKindEnd).replaceAll('export ',''),context);
for(const name of ['compareRussianNames','compareByFixedOrder','getCategoryDisplay','inventoryPickerSection','inventoryPickerGroup','renderInventoryTemplatePicker','renderTemplateManagerCards',
    'getItemCaliber','normalizeCaliberText','normalizeBaseCaliberText','getInventoryItemTemplate','getMagazineCompatibleWeaponIds',
    'isAmmoLoadingDevice','isAmmoFeederTool','isDetachableMagazineCompatible','matchesUnderbarrelCaliber','weaponSupplyFilter']){
    const code=source.match(new RegExp('(?:export )?function '+name+'\\([\\s\\S]*?\\n\\}'))?.[0];
    assert.ok(code,name);vm.runInContext(code.replace(/^export /,''),context);
}

test('быстрый подбор учитывает список моделей, калибр, встроенный магазин и установленный подствольник', () => {
    const weapon = {templateId:11,attributes:{caliber:'9×18'}};
    const template = {id:11,attributes:{caliber:'9x19'}};
    const catalog = [
        {id:1,category:'ammo',attributes:{caliber:'9x18'}},
        {id:2,category:'ammo',attributes:{caliber:'9x19'}},
        {id:3,category:'magazine',attributes:{caliber:'9х18',compatible_weapons:[11]}},
        {id:4,category:'magazine',attributes:{caliber:'9х18',compatible_weapons:[22]}},
        {id:5,category:'magazine',attributes:{caliber:'9x18'}},
        {id:6,category:'magazine',attributes:{caliber:'9x18',loadingDevice:true}},
        {id:7,category:'magazine',name:'Снаряжатель магазина',attributes:{caliber:'9x18'}},
        {id:8,category:'magazine',attributes:{caliber:'9x19',compatible_weapons:[11]}},
        {id:9,category:'grenade',name:'Подствольная граната Вог-25'},
        {id:10,category:'grenade',name:'Подствольная граната N-101-2'},
        {id:11,category:'grenade',name:'Подствольный газовый'},
        {id:12,category:'grenade',name:'Граната РГД-5'},
    ];
    const matches = firearm => catalog.filter(context.weaponSupplyFilter(firearm,template)).map(item=>item.id);
    assert.deepEqual(matches(weapon), [1,3,5]);
    assert.deepEqual(matches({...weapon,fixedMagazine:true}), [1]);
    assert.deepEqual(matches({...weapon,installedModules:[{attributes:{type:'grenade_launcher',caliber:'ВОГ-25'}}]}), [1,3,5,9,11]);
    assert.deepEqual(matches({attributes:{caliber:'ВОГ-25',fixedMagazine:true}}), [9]);
});

test('магазины Пихты скрыты для ПЗ, старый экземпляр использует актуальные ограничения каталога', () => {
    const magazine = {id:31, category:'magazine', attributes:{caliber:'9x18',
        compatible_weapons:[22], compatible_weapon_names:['ПП Пихта'], compatible_weapons_restricted:true}};
    context.allTemplatesCache = [magazine];
    const stale = {templateId:31, category:'magazine', attributes:{caliber:'9x18', compatible_weapons:[11]}};
    for (const item of [magazine, stale]) {
        assert.equal(context.weaponSupplyFilter({templateId:11, attributes:{caliber:'9x18'}})(item), false);
        assert.equal(context.weaponSupplyFilter({templateId:22, attributes:{caliber:'9x18'}})(item), true);
        assert.equal(context.isDetachableMagazineCompatible(item,11,'9x18'), false);
    }
    const unresolved = {category:'magazine', attributes:{caliber:'9x18', compatible_weapons:[],
        compatible_weapon_names:['Модель отсутствует'], compatible_weapons_restricted:true}};
    assert.equal(context.isDetachableMagazineCompatible(unresolved,11,'9x18'),false);
    context.allTemplatesCache = [];
});

test('каталог артефактов показывает мусорный класс первым и подписывает класс X', () => {
    const html = context.renderInventoryTemplatePicker(['2', 'x', '3', 'trash', '1'].map((item_class, index) => ({
        id: index + 1,
        name: `Артефакт ${index + 1}`,
        category: 'artifact',
        subcategory: 'Гравитационные аномалии',
        item_class,
        attributes: {},
    })));
    const headings = Array.from(html.matchAll(/<summary>([^<]+) · 1<\/summary>/g), match => match[1]);
    assert.deepEqual(headings, ['Мусорный класс', 'Класс 1', 'Класс 2', 'Класс 3', 'Класс X']);
});

test('шлемы сохраняют подкатегории, а баки и баллоны имеют отдельный раздел приборов',()=>{
    const html=context.renderInventoryTemplatePicker([
        {id:1,name:'Шлем',category:'helmet',attributes:{integrated_visor:true}},
        {id:2,name:'Бак',category:'device',attributes:{flamethrower_tank:'jet'}},
        {id:3,name:'Баллон',category:'device',attributes:{flamethrower_air:true}},
    ]);
    assert.match(html,/>Шлемы</);assert.match(html,/>Шлемы с забралом</);
    assert.match(html,/>Баки и Баллоны Огнеметов</);
    assert.doesNotMatch(html,/Головное снаряжение|Другие предметы/);
});

test('служебный отрицательный ID не показывается, но остаётся в выборе встроенного протеза',()=>{
    const html=context.renderInventoryTemplatePicker([
        {id:-33001,name:'Протез',category:'misc',subcategory:'Протезы',attributes:{}},
    ]);
    assert.doesNotMatch(html,/ID -33001/);
    assert.match(html,/selectInventoryTemplate\(-33001\)/);
});

test('вместо внутренних ID показана область шаблона, выбор и цена покупки сохранены',()=>{
    const templates=[{id:1000071,name:'Кастомный препарат',category:'consumable',source:'local',price:50,attributes:{}},
        {id:17,name:'Каталожный препарат',category:'consumable',source:'global',price:100,attributes:{}}];
    const html=context.renderInventoryTemplatePicker(templates);
    assert.match(html,/>Шаблон комнаты</);assert.match(html,/>Каталог</);
    assert.doesNotMatch(html,/>ID \d+</);
    assert.match(html,/data-item-template-id="1000071"/);
    assert.match(html,/selectInventoryTemplate\(1000071\)/);
    assert.match(html,/editInventoryConsumableTemplate\(1000071\)/);
    const purchase=context.renderInventoryTemplatePicker(templates,'',{purchase:true});
    assert.match(purchase,/50 ₽/);assert.match(purchase,/100 ₽/);
    assert.match(purchase,/data-purchase-select="1000071"/);
    assert.equal(templates[0].id,1000071);
});

test('карточка менеджера не выдаёт ID за характеристику и сохраняет действия с тем же шаблоном',()=>{
    const html=context.renderTemplateManagerCards('magazine',[{id:71,name:'Магазин',subcategory:'Проверочный',attributes:{}}]);
    assert.match(html,/Шаблон комнаты/);assert.doesNotMatch(html,/>ID 71/);
    assert.match(html,/editTemplate\(71, 'magazine'\)/);
    assert.match(html,/deleteTemplate\(71, 'magazine'\)/);
});

test('старая ушанка отображается в головных уборах с прежним семейством модификаций', () => {
    const template = { id: 12, name: 'Ушанка', category: 'helmet', attributes: { modification_category: 'Ушанка' } };
    assert.equal(context.inventoryPickerSection(template), 'Головные уборы');
    assert.match(context.renderInventoryTemplatePicker([template], 'Головные уборы'), /selectInventoryTemplate\(12\)/);
    assert.equal(template.attributes.modification_category, 'Ушанка');
});

test('ПНВ и все фонари находятся в одном разделе приборов, детекторы отдельно',()=>{
    const html=context.renderInventoryTemplatePicker([
        {id:1,name:'Очки ПНВ',category:'device',attributes:{night_vision:true}},
        {id:2,name:'Налобный фонарь',category:'device',attributes:{portable_light:true}},
        {id:3,name:'Фонарик',category:'misc',attributes:{}},
        {id:4,name:'ДА-2',category:'detector',attributes:{}},
    ]);
    assert.equal((html.match(/<span>ПНВ и фонари<\/span>/g)||[]).length,1);
    assert.match(html,/<span>Детекторы<\/span>/);
    assert.doesNotMatch(html,/<span>(?:ПНВ|Фонари)<\/span>/);
});
