const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../app/static/js/characterSheet.js'), 'utf8');
const effects = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../app/static/js/effects.js'), 'utf8')
    .replace(/^export /gm, '') + '\n;({normalizeEffectList})');

function sheet(data) {
    const container = { innerHTML: '' };
    let saves = 0;
    const context = vm.createContext({
        window: { isGM: true }, currentCharacterData: data, currentCharacterCanEdit:true,sheetSaveBlocked:false,
        document: { getElementById: () => container },
        loadTemplatesForLobby: async () => [], getExoskeletonPowerProfile: () => ({ powered: false }),
        normalizeEffectList: effects.normalizeEffectList,
        renderSpecialTraits() {}, applySheetEditPermissions(){},updateDataFromFields(){},showNotification() {}, scheduleAutoSave() { saves++; },
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../app/static/js/characterTraits.js'),'utf8').replaceAll('export ',''),context);
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../app/static/js/artifactSkillBonuses.js'),'utf8').replace(/^export /gm,''),context);
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../app/static/js/itemModifications.js'),'utf8').replace(/^export /gm,''),context);
    vm.runInContext(source.slice(source.indexOf('function protectionPercentValue('), source.indexOf('function formatProtectionPercent(')), context);
    vm.runInContext(source.slice(source.indexOf('function getIntegratedHelmetProfile('), source.indexOf('function getIntegratedHelmetName(')), context);
    vm.runInContext(source.slice(source.indexOf('function willLevelModifier('), source.indexOf('function getIntoxicationProfile(')), context);
    vm.runInContext(source.slice(source.indexOf('function getConsumableStatValue('), source.indexOf('function getAwarenessModeChoices(')), context);
    vm.runInContext(source.slice(source.indexOf('function getRequiredXp('), source.indexOf('// ========== ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ')), context);
    vm.runInContext(source.slice(source.indexOf('function skillLevelModifierText('), source.indexOf('function renderSpecialTraits(')), context);
    return { context, container, saves: () => saves, render: () => context.renderSkillsTab(data) };
}

test('Харизма показывает надетую защиту и дробную бижутерию без изменения уровня и сохранённого бонуса', async () => {
    const data = {skills: {social: {charisma: {base: 10, bonus: 2}}}, equipment: {
        helmet: {charismaBonus: -2}, gasMask: {charismaBonus: -3}, mask: {charismaBonus: -1},
        glasses: {charismaBonus: 1}, gloves: {charisma_bonus: .5},
        ring: {attributes: {charisma_bonus: .1}}, necklace: {charismaBonus: .2},
        earrings: {charismaBonus: .3}, bracelet1: {charismaBonus: .4}, bracelet2: {charismaBonus: .5},
    }, inventory: {backpack: [{charismaBonus: 99}]}};
    const ui = sheet(data);
    await ui.render();
    assert.equal(ui.context.getEquipmentCharismaBonus(data), -3);
    assert.match(ui.container.innerHTML, /name="skills.social.charisma.bonus" value="-1" data-transient-bonus="-3"/);
    assert.equal(ui.context.getSkillEffectiveValue(data, 'social.charisma'), 12);
    assert.equal(data.skills.social.charisma.bonus, 2);
    delete data.equipment.helmet;
    delete data.equipment.gasMask;
    await ui.render();
    assert.match(ui.container.innerHTML, /name="skills.social.charisma.bonus" value="4" data-transient-bonus="2"/);
    data.equipment = {};
    await ui.render();
    assert.match(ui.container.innerHTML, /name="skills.social.charisma.bonus" value="2" data-transient-bonus="0"/);
});

test('Харизма учитывает фиксированное забрало, модификации предмета и модулей, встроенный шлем один раз', () => {
    const data = {equipment: {helmet: {charismaBonus: '0/-3', modifications: [
        {ruleId: 'custom', modifiers: {charisma_penalty: -1}},
    ], installedModules: [{modifications: [{ruleId: 'custom', modifiers: {charisma: .5}}]}]},
    ring: {charismaBonus: .25}}};
    const ui = sheet(data);
    assert.equal(ui.context.getEquipmentCharismaBonus(data), -1.25);
    data.equipment = {armor: {name: 'Комбинезон Гроб'}, helmet: {integratedWithArmor: true, charismaBonus: -4}};
    assert.equal(ui.context.getEquipmentCharismaBonus(data), -4);
    delete data.equipment.helmet;
    assert.equal(ui.context.getEquipmentCharismaBonus(data), -4);
});

test('сохранение показанного бонуса вычитает экипировку и не накапливает её в навыке', () => {
    const input = {type: 'number', value: '2.5', name: 'skills.social.charisma.bonus',
        dataset: {transientBonus: '-.5'}, getAttribute: () => 'skills.social.charisma.bonus'};
    const data = {skills: {social: {charisma: {base: 10, bonus: 0}}}};
    const ui = sheet(data);
    ui.context.consumeChangedSheetInputs = () => [input];
    ui.context.normalizeCharacterEffects = () => {};
    vm.runInContext(source.slice(source.indexOf('function validSkillField('), source.indexOf('function handleManualFormEdit(')), ui.context);
    vm.runInContext(source.slice(source.indexOf('function setValueByPath('), source.indexOf('function trackManualCharacterField(')), ui.context);
    ui.context.updateDataFromFields();
    assert.equal(data.skills.social.charisma.bonus, 3);
    ui.context.updateDataFromFields();
    assert.equal(data.skills.social.charisma.bonus, 3);
});

test('возврат из экипировки в Навыки пересчитывает временный бонус после надевания и снятия', () => {
    const data = {skills: {social: {charisma: {base: 10, bonus: 0}}}, equipment: {}};
    const ui = sheet(data);
    ui.context.document.querySelectorAll = () => [];
    ui.context.disposeEquipmentAppearancePreview = () => {};
    vm.runInContext(source.slice(source.indexOf('function switchSheetTab('), source.indexOf('function applyTemplateToObject(')), ui.context);
    data.equipment.ring = {charismaBonus: .25};
    ui.context.switchSheetTab('skills');
    assert.match(ui.container.innerHTML, /name="skills.social.charisma.bonus" value="0.25" data-transient-bonus="0.25"/);
    delete data.equipment.ring;
    ui.context.switchSheetTab('skills');
    assert.match(ui.container.innerHTML, /name="skills.social.charisma.bonus" value="0" data-transient-bonus="0"/);
});

test('профиль артефактов меняет показанный бонус и расчёт навыков без записи в базу навыка', async () => {
    const data = {
        skills: {physical: {will: {base: 10, bonus: 1}}, other: {stealth: {base: 10, bonus: 0}}},
        _artifact_profile: {skill_physical: 3, skill_other: 2, skill_will: 4, skill_stealth: -6},
    };
    const ui = sheet(data);
    assert.equal(ui.context.getSkillEffectiveValue(data, 'physical.will'), 18);
    assert.equal(ui.context.getSkillEffectiveValue(data, 'other.stealth'), 6);
    await ui.render();
    assert.match(ui.container.innerHTML, /name="skills.physical.will.bonus" value="8" data-transient-bonus="7"/);
    assert.match(ui.container.innerHTML, /name="skills.other.stealth.bonus" value="-4" data-transient-bonus="-4"/);
    assert.equal(data.skills.physical.will.bonus, 1);
    assert.equal(data.skills.other.stealth.bonus, 0);
    data._artifact_profile = {};
    assert.equal(ui.context.getSkillEffectiveValue(data, 'physical.will'), 11);
});

test('подавление Воли уменьшает текущий уровень и исчезает после истечения', async () => {
    const effect = {type: 'anomaly_will_penalty', will_modifier: -2, remaining: 2};
    const data = {skills: {physical: {will: {base: 14, bonus: 0}}}, health: {effects: [effect]}};
    const ui = sheet(data);
    assert.equal(ui.context.getSkillEffectiveValue(data, 'physical.will'), 12);
    await ui.render();
    assert.match(ui.container.innerHTML, /name="skills.physical.will.bonus" value="-2" data-transient-bonus="-2"/);
    effect.remaining = 0;
    assert.equal(ui.context.getSkillEffectiveValue(data, 'physical.will'), 14);
    await ui.render();
    assert.match(ui.container.innerHTML, /name="skills.physical.will.bonus" value="0" data-transient-bonus="0"/);
    assert.equal(data.skills.physical.will.bonus, 0);
});

test('порог 10 Пси меняет текущий уровень Воли и снимается при восстановлении', async () => {
    const data = {skills: {physical: {will: {base: 14, bonus: 0}}}, health: {psyState: 10}};
    const ui = sheet(data);
    assert.equal(ui.context.getSkillEffectiveValue(data, 'physical.will'), 13);
    await ui.render();
    assert.match(ui.container.innerHTML, /name="skills.physical.will.bonus" value="-1" data-transient-bonus="-1"/);
    data.health.psyState = 9;
    assert.equal(ui.context.getSkillEffectiveValue(data, 'physical.will'), 14);
    assert.equal(data.skills.physical.will.bonus, 0);
});

test('цена повышения определяется целевым значением, включая 12→13 за 3 XP', () => {
    const { context } = sheet({});
    for (const [base, expected] of [[5, 1], [10, 1], [11, 2], [12, 3], [13, 4], [19, 10]]) {
        assert.equal(context.getRequiredXp(base), expected);
    }
});

test('отрисованный навык по умолчанию доступен кнопкам всех трёх категорий', async () => {
    const data = {};
    const ui = sheet(data);
    await ui.render();
    for (const skill of ['physical.strength', 'social.charisma', 'other.medicine']) {
        ui.context.window.addSkillXpFromPoints(skill);
        const [category, name] = skill.split('.');
        assert.equal(data.skills[category][name].base, 6);
        assert.equal(data.skills[category][name].xp, 0);
    }
    assert.equal(data.skills.skillPoints, 27);
    assert.equal(ui.saves(), 3);
});

test('двух XP не хватает на 13, третье очко повышает навык без потери остатка', async () => {
    const data = { skills: { skillPoints: 1, physical: { will: { base: 12, bonus: 0, xp: 1 } } } };
    const ui = sheet(data);
    await ui.render();
    ui.context.window.addSkillXpFromUse('physical.will');
    assert.equal(data.skills.physical.will.base, 12);
    assert.equal(data.skills.physical.will.xp, 2);
    ui.context.window.addSkillXpFromPoints('physical.will');
    assert.equal(data.skills.physical.will.base, 13);
    assert.equal(data.skills.physical.will.xp, 0);
    assert.equal(data.skills.skillPoints, 0);
    ui.context.window.addSkillXpFromPoints('physical.will');
    assert.equal(data.skills.physical.will.xp, 0);
    assert.equal(ui.saves(), 2);
});

test('ручной ввод немедленно меняет модель и цену, сбрасывает XP и не теряется перед кнопкой',async()=>{
    const persistence=await import('data:text/javascript;base64,'+Buffer.from(fs.readFileSync(path.join(__dirname,'../app/static/js/characterPersistence.js'),'utf8')).toString('base64'));
    const data={skills:{physical:{will:{base:12,bonus:0,xp:2}}}};
    const ui=sheet(data),progress={textContent:''};
    const input={type:'number',name:'skills.physical.will.base',value:'14',defaultValue:'12',tagName:'INPUT',getAttribute(name){return this[name];}};
    Object.assign(ui.context,{consumeChangedSheetInputs:persistence.consumeChangedSheetInputs,
        pendingManualFieldPaths:new Set(),normalizeCharacterEffects(){},syncHealthDerivedStatuses(){},forceSyncCharacter(){},CSS:{escape:s=>s},
        document:{getElementById:id=>id==='character-sheet-form'?{querySelectorAll:()=>[input]}:ui.container,
            querySelector:selector=>selector.startsWith('[data-skill-progress=')?progress:null}});
    const start=source.indexOf('function setValueByPath('),end=source.indexOf('function renderCreatedByPlayerBadge(',start);
    vm.runInContext(source.slice(start,end),ui.context);
    ui.context.characterValueAtPath=(value,path)=>path.split('.').reduce((v,p)=>v?.[p],value);
    ui.context.handleManualFormEdit({type:'input',target:input,isTrusted:true});
    assert.deepEqual(data.skills.physical.will,{base:14,bonus:0,xp:0,learningRemainder:0});
    assert.equal(progress.textContent,'0/5');
    ui.context.window.addSkillXpFromUse('physical.will');
    assert.equal(data.skills.physical.will.xp,1);
    assert.deepEqual([...ui.context.consumeManualFieldPaths()].sort(),['skills.physical.will.base','skills.physical.will.xp']);
    input.value='';ui.context.handleManualFormEdit({type:'input',target:input,isTrusted:true});
    assert.equal(data.skills.physical.will.base,14);
    ui.context.handleManualFormEdit({type:'change',target:input,isTrusted:true});
    assert.equal(input.value,'14');assert.equal(data.skills.physical.will.xp,1);
    ui.context.currentCharacterCanEdit=false;
    ui.context.window.addSkillXpFromUse('physical.will');
    assert.equal(data.skills.physical.will.xp,1);
    assert.equal(ui.context.validSkillField({name:'skills.physical.will.bonus',value:'1e100'}),false);
});

test('на базовом уровне 20 навык больше не растёт и не тратит свободные очки', async () => {
    const medicine = {base: 19, bonus: 2, xp: 20};
    const data = {skills: {skillPoints: 2, other: {medicine}}};
    const ui = sheet(data);
    await ui.render();
    ui.context.window.addSkillXpFromPoints('other.medicine');
    assert.equal(medicine.base, 20);
    assert.match(ui.container.innerHTML, /data-skill-increase="other.medicine" hidden/);
    ui.context.window.addSkillXpFromPoints('other.medicine');
    ui.context.window.addSkillXpFromUse('other.medicine');
    assert.equal(data.skills.skillPoints, 1);
    assert.equal(medicine.xp, 11);
});

test('ожидание шаблонов черт не задерживает строки навыков и не перерисовывает новый ввод',async()=>{
    const data={skills:{physical:{will:{base:12,bonus:0,xp:2}}}},ui=sheet(data),pending=[],rendered=[];
    let root={};
    Object.defineProperty(ui.container,'innerHTML',{set(value){this.html=value;root={};},get(){return this.html;}});
    ui.context.document.getElementById=id=>id==='special-traits-container'?root:ui.container;
    ui.context.loadTemplatesForLobby=()=>new Promise(resolve=>pending.push(resolve));
    ui.context.renderSpecialTraits=(traits,templates)=>rendered.push(templates);
    const first=ui.render();assert.match(ui.container.innerHTML,/data-skill-progress="physical.will"[^>]*>2\/3</);
    data.skills.physical.will={base:14,bonus:0,xp:1};
    const second=ui.render();assert.match(ui.container.innerHTML,/data-skill-progress="physical.will"[^>]*>1\/5</);
    pending[0](['старый ответ']);await first;
    assert.equal(rendered.length,0);
    pending[1](['актуальный ответ']);await second;
    assert.deepEqual(rendered,[['актуальный ответ']]);
});
