const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
async function load(name){
    const context=vm.createContext({console}),cache=new Map();
    async function moduleAt(file){
        if(cache.has(file))return cache.get(file);
        const module=new vm.SourceTextModule(fs.readFileSync(file,'utf8'),{context,identifier:file});cache.set(file,module);
        await module.link((specifier,parent)=>moduleAt(path.resolve(path.dirname(parent.identifier),specifier)));
        return module;
    }
    const module=await moduleAt(path.resolve(__dirname,'../app/static/js/',name));await module.evaluate();return module.namespace;
}

test('батарейки показывают остаток заряда, включая ноль, и распознаются отдельно от приборов',async()=>{
    const {isBattery,batteryChargeLabel,itemTooltipModel}=await load('itemPresentation.js');
    for(const [item,label] of [
        [{name:'Батарейки',subcategory:'battery',attributes:{power:0}},'Заряд: 0%'],
        [{name:'Батарейки',subcategory:'battery'},'Заряд: 100%'],
        [{name:'Аккумуляторная батарея',attributes:{rechargeable_battery:true,charge_percent:37.5}},'Заряд: 37,5%'],
        [{name:'Аккумуляторная батарея',attributes:{charge_percent:0}},'Заряд: 0%'],
        [{name:'Аккумуляторная батарея',quantity:3,attributes:{charge_percent:70}},'Заряд каждой: 70%'],
        [{slotType:'exoskeleton_battery',attributes:{charge_days:2,remaining_days:.5}},'Заряд: 25%'],
    ]){
        assert.equal(isBattery(item),true);
        assert.equal(batteryChargeLabel(item),label);
        assert.ok(itemTooltipModel({},item).metrics.includes(label));
    }
    assert.equal(isBattery({name:'Детектор',category:'device'}),false);
    assert.equal(batteryChargeLabel({name:'Детектор',category:'device'}),'');
});

test('предпросмотр ремонта называет стадию, ОЗ и потерю прочности',async()=>{
    const {repairComparison,repairRequirementLines}=await load('repairPresentation.js');
    const rows=repairComparison({kind:'armor',stage_before:3,stage_after:2,stage_hp_before:12,
        stage_hp_maximum_before:100,stage_hp_after:70,stage_hp_maximum_after:70,durability_before:10,durability_after:7});
    assert.deepEqual(Array.from(rows,row=>Array.from(row)),[
        ['Стадия','3 — Повреждена','2 — Немного повреждена'],['ОЗ стадии','12 / 100','70 / 70'],['Базовая прочность','10','7']]);
    const lines=repairRequirementLines({tool:'Набор',charges:0,charges_required:1,engineering:5,engineering_base:4,engineering_bonus:1,engineering_required:10});
    assert.ok(lines.some(line=>line.includes('Инженерия: 5 ур. (база 4, бонус 1)')));
    assert.ok(lines.some(line=>line.includes('Инженерия — 5 ур')&&line.includes('нет зарядов')));
});

test('противогаз показывает собственную прочность без стадий и запрет ремонта',async()=>{
    const {gasMaskRepairState,repairComparison}=await load('repairPresentation.js');
    const {itemTooltipModel}=await load('itemPresentation.js');
    const item={name:'Противогаз',category:'gas_mask',durability:29,maxDurability:50,stage:3,currentStageDurability:500};
    const before=gasMaskRepairState(item);
    assert.deepEqual(Array.from(repairComparison(null,before),row=>Array.from(row)),[
        ['Прочность противогаза','29 / 50','Не восстанавливается']]);
    assert.ok(itemTooltipModel({},item).rules.some(line=>line.includes('Противогазы нельзя чинить')));
    assert.equal(gasMaskRepairState({category:'helmet',attributes:{requires_filter:true}}),null);
});
test('состояние питания различает разряд, погасший источник и новый ХИС', async () => {
    const { itemPowerWarning } = await load('itemPresentation.js');
    assert.equal(itemPowerWarning({ lightPower: { uses_left: 0 } }), 'Разряжен');
    assert.equal(itemPowerWarning({ pdaState: { charge_percent: 0 } }), 'Разряжен');
    assert.equal(itemPowerWarning({ deviceState: { remaining_seconds: 0 } }), 'Разряжен');
    assert.equal(itemPowerWarning({ glowState: { activated: true, remaining_seconds: 0 } }), 'Свечение погасло');
    assert.equal(itemPowerWarning({ name: 'ХИС', glowState: { activated: false, remaining_seconds: 0 } }), '');
    assert.equal(itemPowerWarning({ lightPower: { uses_left: 4 } }), '');
});
test('Морфин не сохраняет долг боли, а Воля сохраняет',async()=>{
    const {applyEffectToHealth}=await load('effects.js');
    for(const [type,debt] of [['analgesia',undefined],['pain_block',3]]){
        const health={painLevel:0,effects:[{type,blocks_new_pain:true,remaining:3,active:true}],combatMeta:{}};
        applyEffectToHealth(health,{type:'pain',value:3});
        assert.equal(health.painLevel,0);assert.equal(health.combatMeta.blockedPain,debt);
    }
});
test('разовое изменение складывается с дробным показателем', async () => {
    const {applyEffectToHealth} = await load('effects.js');
    const health = {radiation: 1.5};
    applyEffectToHealth(health, {type: 'radiation', value: 0.25});
    assert.equal(health.radiation, 1.75);
});
test('Гематоген в браузере снижает тяжесть без повторного уменьшения сложности',async()=>{
    const {syncHealthDerivedStatuses}=await load('effects.js');
    const health={effects:[{type:'bleeding_external_severe',area:'leftArm'}],combatMeta:{bleedingModifiers:[{value:-2,note:'hematogen',scope:'combat'}]}};
    syncHealthDerivedStatuses(health);
    assert.equal(health.bleeding.totalSeverity,3);assert.equal(health.bleeding.rawSeverity,5);
    assert.equal(health.bleeding.modifierTotal,0);assert.equal(health.bleeding.difficulty,8);
    health.effects=[{type:'bleeding_external_light'}];syncHealthDerivedStatuses(health);
    assert.equal(health.bleeding.totalSeverity,0);assert.equal(health.bleeding.difficulty,5);
});
test('Подсказка берёт текущие значения экземпляра, полную защиту и модули',async()=>{
    const {itemTooltipModel}=await load('itemPresentation.js');
    const result=itemTooltipModel({name:'Шлем',category:'helmet',attributes:{max_durability:100,uses:5,protection:{physical:.5,thermal:.4,chemical:.3,electric:.2,radiation:.1}}},
        {durability:17,maxDurability:80,uses:2,maxUses:5,protection:{physical:.25,thermal:.4,chemical:.3,electric:.2,radiation:.1},installedModules:[{name:'Забрало'}]});
    assert.ok(result.metrics.includes('Прочность: 17 / 80'));
    assert.ok(result.metrics.includes('Использований: 2 / 5'));
    assert.equal(result.metrics.filter(t=>t.includes('защита:')).length,5);
    assert.ok(result.metrics.includes('Физическая защита: 25%'));
    assert.ok(result.rules.includes('Установлено: Забрало'));
    assert.ok(!result.metrics.some(text=>/^Штраф (?:нагрузки|веса):/.test(text)));
});

test('Пустой фильтр выключает радиозащиту противогаза, но не меняет остальные защиты',async()=>{
    const {itemTooltipModel}=await load('itemPresentation.js');
    const template={category:'gas_mask',attributes:{protection:{radiation:.3,chemical:.5}}};
    for(const installedModules of [[],[{slotType:'filter',durability:0}]]){
        const model=itemTooltipModel(template,{installedModules});
        assert.ok(model.metrics.includes('Химическая защита: 50%'));
        assert.ok(model.metrics.some(text=>text.startsWith('Радиационная защита: 0%')));
    }
    const model=itemTooltipModel(template,{installedModules:[{slotType:'filter',durability:1}]});
    assert.ok(model.metrics.includes('Радиационная защита: 30%'));
    assert.ok(itemTooltipModel(template).metrics.includes('Радиационная защита: 30%'));
});
test('Подсказка встроенного шлема показывает оба штрафа экземпляра',async()=>{
    const {itemTooltipModel}=await load('itemPresentation.js');
    const model=itemTooltipModel({},{
        name:'Шлем Купол-М',category:'helmet',integratedWithArmor:true,durability:75,
        protection:{physical:.35},accuracyPenalty:3,charismaBonus:-2,
    });
    assert.ok(model.metrics.includes('Физическая защита: 35%'));
    assert.ok(model.metrics.includes('Штраф точности: 3'));
    assert.ok(model.metrics.includes('Штраф харизмы: 2'));
});
test('Импортное описание не повторяется разбором direct и техническими effects',async()=>{
    const {itemTooltipModel}=await load('itemPresentation.js');
    const result=itemTooltipModel({name:'Медикамент',description:'−1 Боль. +5 ХП.',attributes:{consumable:{direct:{hp:5,pain_delta:-1},effects:[{type:'pain',value:-1,source:'direct'}]}}});
    assert.deepEqual(Array.from(result.rules),['ОЗ: 5','Боль: -1']);
});

test('Аспирин показывает срок и отложенные эффекты один раз, сохраняя условия и индивидуальное описание', async () => {
    const {itemTooltipModel}=await load('itemPresentation.js');
    const template=require('../app/data/equipment_catalog.json').templates.find(item=>item.name==='Аспирин (Таблетка)');
    const rules=Array.from(itemTooltipModel(template).rules);
    assert.equal(rules.filter(line=>line.includes('2 хода')).length,2, 'задержка и срок обезболивания — отдельные правила');
    assert.equal(rules.filter(line=>line.includes('Снижение боли на 3 уровня в конце каждого хода')).length,1);
    assert.equal(rules.filter(line=>line.includes('−1 °C')).length,1);
    assert.ok(!rules.some(line=>/Срабатывает|Время работы|Облегчение боли|Понижает температуру|^Задержка:|^Длительность:/.test(line)));
    const conditional=itemTooltipModel(template,{description:'Срабатывает через 2 хода, если принять с водой. Пометка владельца.'});
    assert.ok(conditional.rules.some(line=>line.includes('если принять с водой')));
    assert.ok(conditional.rules.some(line=>line.includes('Пометка владельца')));
    const changed=itemTooltipModel(template,{description:'Облегчение боли на 5 уровней.'});
    assert.ok(changed.rules.some(line=>line.includes('на 5 уровней')),'расхождение описания не скрывается');
});

test('Все предметы каталога с эффектами сохраняют неповторяющиеся читаемые строки', async () => {
    const {itemTooltipModel}=await load('itemPresentation.js');
    const templates=require('../app/data/equipment_catalog.json').templates.filter(item=>
        item.attributes?.effects?.length || item.attributes?.consumable?.effects?.length);
    assert.ok(templates.length>50);
    for (const template of templates) {
        const {rules}=itemTooltipModel(template);
        assert.equal(new Set(rules).size,rules.length,template.name);
        assert.ok(!rules.some(line=>/\[object Object\]|undefined|NaN/.test(line)),template.name);
    }
});

test('Периодические эффекты исполняют изменения каждый ход и сохраняют дробные дозы', async () => {
    const {applyPeriodicEffectsToHealth}=await load('effects.js');
    const health={current:100,max:700,painLevel:9,radiation:10,blood:'severe',effects:[]};
    const effects=[
        {type:'regeneration',value:25,remaining:2,tick:'turn_end'},
        {type:'radiation_treatment',value:2.5,remaining:2,tick:'turn_end'},
        {type:'analgesia',value:3,remaining:2,tick:'turn_end'},
        {type:'blood_recovery',value:1,remaining:2,tick:'turn_end'},
        {type:'periodic_adjustment',remaining:2,tick:'turn_end',adjustments:[{field:'temperature',delta:.5}]},
    ];
    applyPeriodicEffectsToHealth(health,effects);
    assert.deepEqual([health.current,health.painLevel,health.radiation,health.blood,health.temperature],[125,6,7.5,'medium',36.5]);
    applyPeriodicEffectsToHealth(health,effects);
    assert.deepEqual([health.current,health.painLevel,health.radiation,health.blood,health.temperature],[150,3,5,'light',37]);
    const before=JSON.stringify(health);
    applyPeriodicEffectsToHealth(health,effects.map(effect=>({...effect,remaining:0})));
    applyPeriodicEffectsToHealth(health,effects.map(effect=>({...effect,active:false})));
    applyPeriodicEffectsToHealth(health,effects.map(effect=>({...effect,tick:'manual'})));
    applyPeriodicEffectsToHealth(health,effects,'round_end');
    assert.equal(JSON.stringify(health),before);
});

test('Старая версия официального экземпляра не возвращает ложный бонус срока',async()=>{
    const {itemTooltipModel}=await load('itemPresentation.js');
    const description='Длительность - 6 перемещений.';
    const base={catalog_name:'Подавитель эмоций',raw_description:description};
    const template={name:'Подавитель эмоций',description,attributes:{...base,
        consumable:{catalog_rules_version:'2026-11-04-duration',direct:{duration:6,duration_phase:'movement_end'},effects:[],modifiers:[]}}};
    const item={attributes:{...base,consumable:{catalog_rules_version:'2026-11-04',direct:{movement_points_delta:-6},
        modifiers:[{stat:'movement_points',value:-6}],effects:[]}}};
    const model=itemTooltipModel(template,item);
    assert.ok(!model.rules.some(rule=>rule.includes('-6')));
    assert.ok(model.rules.some(rule=>rule.includes('6')));
});

test('Порция еды показывает один приём пищи',async()=>{
    const {itemTooltipModel}=await load('itemPresentation.js');
    const result=itemTooltipModel({name:'Хлеб',description:'Питание +1.',attributes:{consumable:{direct:{nutrition:1}}}});
    assert.deepEqual(Array.from(result.rules),['Засчитывает приём пищи']);
});

test('Сухой паёк из каталога показывает правила и остаток использования по одному разу', async () => {
    const {itemTooltipModel}=await load('itemPresentation.js');
    const template=require('../app/data/equipment_catalog.json').templates.find(item=>item.name==='Сухой паек');
    assert.ok(template);
    const model=itemTooltipModel(template, {uses:4,maxUses:5});
    assert.equal(model.metrics.filter(text=>text.includes('Использован')).length, 1);
    assert.ok(model.metrics.includes('Использований: 4 / 5'));
    assert.ok(model.metrics.includes('Категория: Продукты'));
    assert.deepEqual(Array.from(model.rules), [
        'Вода для применения: 33.33% бутылки',
        'Истощение: -3',
        'Засчитывает приём пищи и питьё',
    ]);
    const custom=itemTooltipModel(template, {description:'Бумажный пакет с потёртой печатью.'});
    assert.ok(custom.rules.includes('Бумажный пакет с потёртой печатью.'));
});

test('Категория отражает уровень шаблона и экземпляра, без технических значений магазина', async () => {
    const {itemTooltipModel}=await load('itemPresentation.js');
    for (const [template,item,expected] of [
        [{category:'weapon',item_class:'2',subcategory:'Дробовики'}, {}, 'Оружие 2'],
        [{category:'armor',item_class:'1'}, {}, 'Броня 1'],
        [{category:'ammo',item_class:'3'}, {}, 'Патроны 3'],
        [{category:'consumable',item_class:'2',subcategory:'Стимуляторы'}, {}, 'Медицина 2'],
        [{category:'misc'}, {}, 'Прочее'],
        [{category:'artifact',attributes:{artifact_class:'2'}}, {}, 'Артефакты 2'],
        [{category:'magazine',item_class:'-5'}, {}, 'Магазины'],
        [{category:'weapon',item_class:'1'}, {itemClass:'Оружие 2'}, 'Оружие 2'],
        [{category:'weapon',attributes:{weapon_class:'1'}}, {}, 'Оружие 1'],
        [{category:'armor_plate',item_class:'2',categoryDisplay:'Разгрузки'}, {}, 'Броня 2'],
        [{category:'armor_plate'}, {itemClass:'Бронеплиты 1'}, 'Броня 1'],
        [{category:'misc',attributes:{artifact_class:'2'}}, {}, 'Прочее'],
        [{category:'armor',item_class:'Н',attributes:{is_exoskeleton:true}}, {}, 'Броня · Экзоскелет'],
        [{category:'armor',subcategory:'Экзоскелет',item_class:'Н'}, {}, 'Броня · Экзоскелет'],
    ]) assert.ok(itemTooltipModel(template,item).metrics.includes(`Категория: ${expected}`));
});

test('Добыча после разделки показывает отдельную категорию даже без шаблона', async () => {
    const {itemTooltipModel}=await load('itemPresentation.js');
    const raw = itemTooltipModel({}, {
        name:'Мясо: Кабан', category:'mutant_part', subcategory:'Мясо',
        attributes:{mutant_part:'meat',source_mutant:'Кабан'},
    });
    assert.ok(raw.metrics.includes('Категория: Части мутантов'));
    const cooked = itemTooltipModel({category:'consumable',subcategory:'Продукты',item_class:'Еда'}, {
        attributes:{cooked_meat:'fried',source_mutant:'Кабан'},
    });
    assert.ok(cooked.metrics.includes('Категория: Продукты'));
});

test('Расходники, инструмент и экипировка показывают дроби, число зарядов и знак защиты', async () => {
    const {itemTooltipModel}=await load('itemPresentation.js');
    const {templates}=require('../app/data/equipment_catalog.json');
    const find = name => templates.find(template=>template.name===name);
    for (const name of ['Жгут', 'Химическая грелка']) {
        assert.ok(itemTooltipModel(find(name)).metrics.includes('Объём: 0.33'));
    }
    assert.ok(itemTooltipModel(find('Ушанка')).metrics.includes('Электрическая защита: -5%'));
    const tool = itemTooltipModel(find('Набор инструментов Охотника 50/50'), {attributes:{uses_remaining:9}});
    assert.equal(tool.name, 'Набор инструментов Охотника');
    assert.ok(tool.metrics.includes('Использований: 9 / 50'));
});

test('Действия расходников отображаются один раз, а специализированная задержка остаётся в минутах', async () => {
    const {itemTooltipModel}=await load('itemPresentation.js');
    const {templates}=require('../app/data/equipment_catalog.json');
    const rules = name => Array.from(itemTooltipModel(templates.find(template=>template.name===name)).rules);
    assert.deepEqual(rules('Кофе'), ['Вода для применения: 33.33% бутылки','Истощение: -2','Дополнительные ОД: +2']);
    assert.equal(rules('Сушеная рыба').filter(text=>/стресс/i.test(text)).length, 1);
    assert.equal(rules('Протеин').filter(text=>/отдых/i.test(text)).length, 1);
    for (const name of ['Психостимулирующее "Прорыв"','Препарат К.О.Д.']) {
        assert.equal(rules(name).filter(text=>text.includes('Действует 1 час')).length,1);
        assert.ok(!rules(name).some(text=>text.startsWith('Длительность поддержки ломки')));
        assert.ok(!rules(name).includes('Длительность: 1 ход'));
    }
    const stimulant = templates.find(template=>template.name==='Военный стимпак');
    const authored = {...stimulant,description:'Ампула. Каждый ход в течение 2 ходов восстанавливает 200 ОЗ и снижает тяжесть кровотечений на 2.'};
    assert.equal(itemTooltipModel(authored).rules.filter(text=>text.includes('200')).length, 1);
});

test('Составные периодические правила сохраняют один текст и не скрывают дополнительные последствия', async () => {
    const {itemTooltipModel}=await load('itemPresentation.js');
    const {templates}=require('../app/data/equipment_catalog.json');
    for (const name of ['Борщевик','Самопальный стимпак','Регенеративный стимулятор Альфа','Научный стимпак']) {
        const {rules}=itemTooltipModel(templates.find(t=>t.name===name));
        assert.ok(rules.some(t=>/каждый ход/i.test(t)), name);
        assert.ok(!rules.some(t=>/за ход ·|^В конце каждого хода|^Выведение радиации/.test(t)),name);
        assert.ok(rules.includes('Сложность Медицины: 4'),name);
    }
    const template={description:'Каждый ход в течение 2 ходов восстанавливает 50 ОЗ.',attributes:{consumable:{effects:[
        {type:'regeneration',value:50,remaining:2,tick:'turn_end',onExpire:[{field:'exhaustion',delta:1}]},
    ]}}};
    assert.ok(itemTooltipModel(template).rules.some(t=>/Истощение \+1/.test(t)));
});

test('Специальные сроки, личные заметки и условия лечения не теряются в краткой подсказке', async () => {
    const {itemTooltipModel}=await load('itemPresentation.js');
    const {templates}=require('../app/data/equipment_catalog.json');
    for (const name of ['"Химера"','"Вторая жизнь"']) {
        const {rules}=itemTooltipModel(templates.find(t=>t.name===name));
        assert.ok(rules.some(t=>t.includes('Срабатывает через 1 минуту')),name);
        assert.ok(!rules.some(t=>/^Длительность: 1 ход|^Задержка:/.test(t)),name);
        assert.ok(rules.some(t=>/Закрывает все кровотечения/i.test(t)),name);
    }
    const {rules}=itemTooltipModel({description:'Описание',attributes:{consumable:{notes:['blood_type_test','Хранить в темноте']}}},
        {attributes:{notes:'Подарок медика'},notes:'Подписан владельцем'});
    assert.ok(rules.includes('Заметка: Подарок медика'));
    assert.ok(rules.includes('Заметка: Подписан владельцем'));
    assert.ok(rules.includes('Заметка: Хранить в темноте'));
    assert.ok(!rules.some(t=>t.includes('blood_type_test')));
    const custom=itemTooltipModel({attributes:{consumable:{editor_version:2,
        direct:{duration:5,strength_delta:2,delayed_limb_treatment_minutes:1},effects:[]}}});
    assert.ok(custom.rules.includes('Длительность: 5 ходов'),'срок другого эффекта пользовательского профиля сохраняется');
});

test('Подсказка показывает категорию и класс каждого шаблона снаряжения и артефакта', async () => {
    const {itemTooltipModel}=await load('itemPresentation.js');
    const {templates}=require('../app/data/equipment_catalog.json');
    const {artifacts}=require('../app/data/world_rules.json');
    const groups={
        weapon:'Оружие', melee_weapon:'Оружие', armor:'Броня', helmet:'Броня', gas_mask:'Броня',
        mask:'Маски', armor_plate:'Бронеплиты', exoskeleton_module:'Модули экзоскелета',
        ammo:'Патроны', magazine:'Магазины', weapon_module:'Оружейные модули', grenade:'Гранаты',
        gas_mask_module:'Фильтры противогазов', tool:'Инструменты', misc:'Прочее',
        crafting_material:'Материалы', device:'Приборы', detector:'Приборы', backpack:'Рюкзаки',
        container:'Контейнеры', belt:'Пояса', headphones:'Наушники', gloves:'Перчатки',
        glasses:'Очки', jewelry:'Бижутерия', pouch:'Подсумки', vest:'Разгрузки', consumable:'Медицина',
    };
    const checkCategory = (template, expected) => {
        const {metrics,rules}=itemTooltipModel(template);
        const categories=metrics.filter(text=>text.startsWith('Категория: '));
        assert.deepEqual(Array.from(categories), [`Категория: ${expected}`], template.name);
        assert.doesNotMatch([...metrics,...rules].join('\n'), /\d[.,]\d{5,}|\[object Object\]|\b(?:undefined|NaN)\b/, template.name);
        assert.ok([...metrics,...rules].filter(text=>text.startsWith('Использований:')).length <= 1, template.name);
    };
    for (const template of templates) {
        const {category,item_class:tier}=template;
        assert.ok(Object.hasOwn(groups, category), template.name);
        let expected=groups[category];
        if (tier === 'Еда') expected='Продукты';
        else if (tier === 'Экзоскелет') expected='Броня · Экзоскелет';
        else if (tier && category === 'armor_plate') expected = `Броня ${tier}`;
        else if (tier && category !== 'magazine') expected += ` ${tier}`;
        checkCategory(template, expected);
    }
    const artifactCategories={trash:'Артефакты · Мусорный класс', 1:'Артефакты 1', 2:'Артефакты 2',
        3:'Артефакты 3', x:'Артефакты X'};
    for (const artifact of artifacts) {
        const expected=artifactCategories[artifact.artifact_class];
        assert.ok(expected, artifact.name);
        checkCategory({name:artifact.name,category:'artifact',attributes:{artifact_class:artifact.artifact_class}}, expected);
    }
});

test('Вода: дробь из книги не дублируется direct/effects, инвентарный объём не равен литрам',async()=>{
    const {itemTooltipModel}=await load('itemPresentation.js');
    const effects=[{type:'radiation',name:'radiation',value:-1,tick:'manual'},
        {type:'intoxication',name:'intoxication',value:-10,tick:'manual'},
        {type:'exhaustion',name:'exhaustion',value:-.5,tick:'manual'}];
    const result=itemTooltipModel({name:'Вода',category:'consumable',volume:2,
        description:'-1 радиации -1/2 Уровня истощения -10 Опьянения 3 Использования.',
        attributes:{uses:3,effects,consumable:{direct:{radiation_delta:-1,intoxication_delta:-10,
            exhaustion_delta:-.5,uses:3,satisfy_water:true,water_source:true},effects}}}, {uses:3,maxUses:3});
    assert.ok(result.metrics.includes('Объём: 2'));
    assert.ok(result.metrics.includes('Запас воды: 1 л'));
    assert.deepEqual(Array.from(result.rules),['Радиация: -1','Опьянение: -10','Истощение: -0.5','Утоляет жажду']);
    const partial=itemTooltipModel({name:'Вода',attributes:{uses:3}},{uses:1,maxUses:3});
    assert.ok(partial.metrics.includes('Запас воды: 0,33 л'));
});

test('Радиоактивные виды воды показывают каждый эффект отдельно',async()=>{
    const {itemTooltipModel}=await load('itemPresentation.js');
    const model=itemTooltipModel({name:'Дождевая вода',description:'+5 радиации, +1 уровня истощения, -10 опьянения при питье. 3 использования.',
        category:'consumable',attributes:{uses:3,consumable:{direct:{radiation_delta:5,exhaustion_delta:1,
            intoxication_delta:-10,uses:3,satisfy_water:true,water_source:true}}}}, {uses:2,maxUses:3});
    assert.deepEqual(Array.from(model.rules),['Радиация: +5','Истощение: +1','Опьянение: -10','Утоляет жажду']);
});

test('Подсказка сохраняет противоположные модификаторы и переводит технический слот',async()=>{
    const {itemTooltipModel}=await load('itemPresentation.js');
    const model=itemTooltipModel({category:'weapon_module',subcategory:'handguard',
        attributes:{consumable:{modifiers:[{stat:'accuracy',value:1,remaining:2,tick:'turn_end'},
            {stat:'accuracy',value:-1,remaining:2,tick:'turn_end'}]}}},{lightPower:{uses_left:8}});
    assert.equal(model.metrics[0],'Цевьё');
    assert.ok(model.metrics.includes('Батарейка: 8 / 10'));
    assert.equal(model.rules.length,2);
    assert.ok(model.rules.some(text=>text.includes('+1')) && model.rules.some(text=>text.includes('-1')));
});

test('Дедупликация сохраняет условия из описания и эффекты с отдельным сроком',async()=>{
    const {itemTooltipModel}=await load('itemPresentation.js');
    const result=itemTooltipModel({description:'-1/2 Уровня истощения, только после отдыха.',
        attributes:{consumable:{direct:{exhaustion_delta:-.5},effects:[{type:'exhaustion',value:-.5,remaining:2,tick:'turn_end'}]}}});
    assert.ok(result.rules.some(text=>text.includes('только после отдыха')));
    assert.equal(result.rules.filter(text=>text==='Истощение: -0.5').length,0);
    assert.ok(result.rules.some(text=>text.includes('2 хода')));
});
test('Отредактированный профиль и предмет без описания показывают действующие правила',async()=>{
    const {itemTooltipModel}=await load('itemPresentation.js');
    const result=itemTooltipModel({name:'Препарат',attributes:{notes:'Описание проверочного предмета',consumable:{editor_version:2,direct:{pain_delta:-1,stress_delta:-2},effects:[{type:'regeneration',value:5,remaining:3,tick:'turn_end'},{type:'pain',value:-1,source:'direct'}]}}});
    assert.ok(result.rules.includes('Боль: -1'));
    assert.ok(result.rules.includes('Стресс: -2'));
    assert.ok(result.rules.includes('Регенерация · +5 · осталось 3 хода'));
    assert.ok(result.rules.includes('Описание проверочного предмета'));
    assert.equal(result.rules.filter(t=>t.includes('Боль')).length,1);
});
test('У экземпляра без шаблона сохраняются описание и скрытая группа крови не раскрывается',async()=>{
    const {itemTooltipModel}=await load('itemPresentation.js');
    const result=itemTooltipModel({}, {name:'Пакет',description:'Стерильный пакет',attributes:{bloodType:4,bloodTypeKnown:false}});
    assert.ok(result.rules.includes('Стерильный пакет'));
    assert.ok(!JSON.stringify(result).includes('bloodType'));
    assert.ok(result.metrics.includes('Группа крови: неизвестна'));
    assert.ok(itemTooltipModel({}, {attributes:{bloodType:4,bloodTypeKnown:true}}).metrics.includes('Группа крови: 4 группа'));
});
test('Пометка экземпляра не скрывает действие препарата из профиля',async()=>{
    const {itemTooltipModel}=await load('itemPresentation.js');
    const result=itemTooltipModel({name:'Препарат',description:'Боль -1',attributes:{consumable:{direct:{pain_delta:-1}}}}, {description:'Индивидуальная пометка'});
    assert.ok(result.rules.includes('Боль: -1'));
    assert.ok(result.rules.includes('Индивидуальная пометка'));
});
test('Подсказка выбирает сторону или пространство над строкой без выхода за экран',async()=>{
    const {tooltipPosition}=await load('itemPresentation.js');
    for(const rect of [{left:700,right:990,top:100,bottom:160},{left:10,right:990,top:400,bottom:460}]){
        const p=tooltipPosition(rect,350,300,{width:1000,height:700});
        assert.ok(p.left>=8&&p.left+350<=992);
        const bottom=p.top+Math.min(300,p.maxHeight);
        assert.ok(p.top>=8&&bottom<=692);
        assert.ok(p.left+350<=rect.left||p.left>=rect.right||bottom<=rect.top||p.top>=rect.bottom);
    }
});
test('Сроки и отрицательные значения имеют русские единицы, просмотр не бросает смерть',async()=>{
    const {effectSummary,syncHealthDerivedStatuses}=await load('effects.js');
    assert.equal(effectSummary({type:'pain',name:'pain',value:-.25,remaining:3,tick:'round_end'}),'Боль · -0.25 · осталось 3 раунда');
    assert.ok(effectSummary({type:'regeneration',value:5,remaining:24,time_unit:'hour',remaining_seconds:82800}).includes('23 ч'));
    const health={intoxication:150,effects:[]};syncHealthDerivedStatuses(health);syncHealthDerivedStatuses(health);
    assert.equal(health.combatMeta.intoxicationDeathRoll,undefined);
    assert.ok(!health.effects.some(e=>e.type==='death'));
});
test('Краткое описание каталога не скрывает дополнительные правила и временные состояния',async()=>{
    const {itemTooltipModel}=await load('itemPresentation.js');
    const result=itemTooltipModel({name:'Радист',description:'Препарат Радист. Ампула.',attributes:{consumable:{direct:{exhaustion_delta:1,radiation_filter_capacity:100},effects:[{type:'temporary_exhaustion',name:'Радист: истощение',remaining:3,tick:'turn_end',onExpire:[{field:'exhaustion',delta:-1}]}]}}});
    assert.ok(result.rules.includes('Истощение: +1'));
    assert.ok(result.rules.some(t=>t.includes('Радист: истощение')));
});
test('Типы реально применяемых состояний сохраняются на клиенте',async()=>{
    const {normalizeEffect}=await load('effects.js');
    for(const type of ['temporary_exhaustion','temporary_hp_max','amputation','anomaly_compulsion','anomaly_electric_penalty','anomaly_will_penalty','circular_attack_recovery','death_order','mutant_poison','psy_roar_disadvantage','zombification']){
        assert.equal(normalizeEffect({type,id:'stable'}).type,type);
    }
});
test('Подпись тяжести совпадает с расчётом кровопотери при старом value=1',async()=>{
    const {effectSummary,getEffectImpact,syncHealthDerivedStatuses}=await load('effects.js');
    const effect={type:'bleeding_external_medium',value:1,stacks:1};
    const health={effects:[effect]};syncHealthDerivedStatuses(health);
    assert.equal(getEffectImpact(effect).severity,health.bleeding.totalSeverity);
    assert.ok(effectSummary(effect).includes(`тяжесть ${health.bleeding.totalSeverity}`));
});

test('неизвестный размер из каталога не выдаётся за нулевой, косметика имеет русские поля',async()=>{
    const {itemTooltipModel}=await load('itemPresentation.js');
    const item={name:'Рюкзак',category:'backpack',weight:0,volume:0,
        attributes:{unspecified_fields:['weight','volume'],limit:40}};
    const result=itemTooltipModel(item);
    assert.ok(result.metrics.includes('Вес: не указан'));
    assert.ok(result.metrics.includes('Объём: не указан'));
    assert.ok(result.metrics.includes('Вместимость рюкзака: 40'));
    const changed=itemTooltipModel({...item,weight:2});
    assert.ok(changed.metrics.includes('Вес: 2 кг'));
    assert.ok(!changed.metrics.includes('Вес: не указан'));
    const glasses=itemTooltipModel({category:'glasses',attributes:{flash_protection:.8,eye_physical_protection:15}});
    assert.ok(glasses.metrics.includes('Сила ослепления: 80% от обычной'));
    assert.ok(glasses.metrics.includes('Физическая защита глаз: 15%'));
});

test('старая официальная подпись обновляется, а ручной текст экземпляра остаётся',async()=>{
    const {itemTooltipModel}=await load('itemPresentation.js');
    const template={name:'12.7x55',category:'ammo',description:'Две проверки дополнительной травмы.',
        attributes:{source_description:'Одна дополнительная травма.'}};
    const result=itemTooltipModel(template,{name:template.name,category:'ammo',description:'Одна дополнительная травма.'});
    assert.ok(result.rules.includes('Две проверки дополнительной травмы.'));
    assert.ok(!result.rules.includes('Одна дополнительная травма.'));
    const custom=itemTooltipModel(template,{name:template.name,category:'ammo',description:'Ручное правило ГМа.'});
    assert.ok(custom.rules.includes('Ручное правило ГМа.'));
});
