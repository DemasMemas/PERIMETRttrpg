const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('app/static/js/characterAppearance.js','utf8');
const context=vm.createContext({ARMOR_MODELS:JSON.parse(fs.readFileSync('app/static/models/characters/armor-visuals.json','utf8')),
    BACKPACK_MODELS:{backpack_standard:'Рюкзак',backpack_bfrr:'БФРР'}});
vm.runInContext((source.slice(source.indexOf('const COSMETIC_NAMES'),source.indexOf('const choices'))+
    source.slice(source.indexOf('function equipmentVisual('),source.indexOf('const poses'))).replaceAll('export ',''),context);

test('новая вещь с произвольным названием получает выбранную модель, старый выбор по названию сохраняется',()=>{
    const item={templateId:1000001,name:'Шлем моей комнаты',attributes:{appearance_model:'helmet_udarnik'}};
    assert.deepEqual(Array.from(context.characterEquipmentVisuals({helmet:item})),['helmet_udarnik']);
    assert.deepEqual(Array.from(context.characterEquipmentVisuals({helmet:{templateId:7,name:'Шлем Гусар'}})),['helmet_gusar']);
    item.attributes.appearance_model='/static/arbitrary.glb';
    assert.deepEqual(Array.from(context.characterEquipmentVisuals({helmet:item})),[]);
});
test('варианты берутся из поддерживаемых моделей, имеют русские подписи, браслет подходит обеим рукам',()=>{
    for(const category of ['armor','helmet','gas_mask','backpack','glasses','gloves','headphones','mask','jewelry','pouch','vest']){
        const options=context.equipmentVisualOptions(category);
        assert.ok(options.length,category);assert.ok(options.every(option=>/[А-Яа-яЁё]/.test(option.label)));
    }
    const item={templateId:7,name:'Мой браслет',attributes:{appearance_model:'bracelet_gold'}};
    assert.deepEqual(Array.from(context.characterEquipmentVisuals({bracelet1:item,bracelet2:item})),['bracelet_right_gold','bracelet_left_gold']);
    assert.ok(context.equipmentVisualOptions('jewelry','earrings').every(option=>option.value.startsWith('earrings_')));
});
test('модель респиратора и балаклавы не превращает другой предмет в механический тип',()=>{
    const item={templateId:7,name:'ГП-7',attributes:{appearance_model:'gasmask_respirator'}};
    assert.equal(context.isRespirator(item),false);
    assert.deepEqual(Array.from(context.characterEquipmentVisuals({gasMask:item})),['gasmask_respirator']);
    assert.equal(context.isCosmeticMask({templateId:7,name:'Мой шлем',attributes:{appearance_model:'mask_balaclava'}}),false);
});

test('модель подсумка меняет только внешность, не лимит креплений бронеплит',async()=>{
    const code=fs.readFileSync('app/static/js/inventoryContainers.js','utf8');
    const local=vm.createContext({structuredClone});vm.runInContext(code.replaceAll('export ',''),local);
    const pouch={templateId:1,name:'Произвольный подсумок',attributes:{appearance_model:'pouch_plate'}};
    assert.equal(local.vestPouchModel(pouch),'utility');
    assert.equal(local.vestPouchModel(pouch,true),'plate');
});
