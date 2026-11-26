const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../app/static/js/characterSheet.js'), 'utf8');
const persistSource = source.slice(source.indexOf('function persistCurrentSheet('), source.indexOf('function scheduleAutoSave('));

test('обычное сохранение сверяет ответ сервера со снимком отправленных данных', async () => {
    const draft = { _revision: 1, appearance: { top: 'sweater' } };
    let reconciled;
    const context = vm.createContext({
        medicalOperationInProgress: false, currentCharacterCanEdit: true,
        currentCharacterId: 12, currentCharacterData: draft, autoSaveTimer: null,
        structuredClone, updateDataFromFields() {}, consumeManualFieldPaths: () => [],
        Server: {
            async updateCharacter(id, update) {
                assert.equal(id, 12);
                assert.equal(update.data, draft);
                draft._revision = 2;
                draft.appearance.top = 'gorka';
            },
            isCharacterSaving: () => false,
        },
        applyPendingSheetRemoteUpdate: async () => false,
        async applyRemoteSheetData(...args) { reconciled = args; },
        refreshSavedSheet() { assert.fail('Автосохранение не должно пересобирать весь лист'); },
        showNotification(message) { assert.fail(message); },
    });
    vm.runInContext(persistSource, context);
    await context.persistCurrentSheet();
    assert.equal(reconciled[0], draft);
    assert.equal(reconciled[1], 12);
    assert.deepEqual(reconciled[2], { _revision: 1, appearance: { top: 'sweater' } });
});

test('ожидающий новый ввод защищён от перерисовки предыдущим сохранением', async () => {
    let release;
    const context = vm.createContext({
        medicalOperationInProgress: false, currentCharacterCanEdit: true,
        currentCharacterId: 12, currentCharacterData: {}, autoSaveTimer: null,
        structuredClone, updateDataFromFields() {}, consumeManualFieldPaths: () => [],
        Server: {
            updateCharacter: () => new Promise(resolve => { release = resolve; }),
            isCharacterSaving: () => false,
        },
        applyPendingSheetRemoteUpdate: async () => false,
        applyRemoteSheetData() { assert.fail('Новый ввод ещё не сохранён'); },
        showNotification(message) { assert.fail(message); },
    });
    vm.runInContext(persistSource, context);
    const pending = context.persistCurrentSheet();
    context.autoSaveTimer = 1;
    release();
    await pending;
});

test('изменение внешности сразу попадает в локальные данные', () => {
    const editSource = source.slice(source.indexOf('function handleManualFormEdit('), source.indexOf('function renderCreatedByPlayerBadge('));
    const calls = [];
    const context = vm.createContext({
        currentCharacterCanEdit: true, sheetSaveBlocked: false,
        trackManualCharacterField() {},
        updateDataFromFields() { calls.push('update'); },
        scheduleAutoSave(delay) { calls.push(delay); },
    });
    vm.runInContext(editSource, context);
    context.handleManualFormEdit({ target: { getAttribute: () => 'appearance.top' }, type: 'change' });
    assert.deepEqual(calls, ['update', 200]);
});

test('ввод прочности сразу обновляет показатели, не пересобирая поле ввода', () => {
    const editSource=source.slice(source.indexOf('function handleManualFormEdit('),source.indexOf('function renderCreatedByPlayerBadge('));
    for(const field of ['equipment.armor.durability','equipment.helmet.currentStageDurability','equipment.gasMask.durability']){
        const calls=[];
        const context=vm.createContext({currentCharacterCanEdit:true,sheetSaveBlocked:false,
            updateDataFromFields(){calls.push('data');},refreshEditedProtection(key){calls.push(key);},
            scheduleAutoSave(delay){calls.push(delay);},renderEquipmentTab(){assert.fail('Ввод не должен заменять DOM листа');}});
        vm.runInContext(editSource,context);
        const input={type:'number',value:'37',valueAsNumber:37,getAttribute:()=>field};
        context.handleManualFormEdit({target:input,type:'input'});
        assert.deepEqual(calls,['data',field.split('.')[1],200]);
        calls.length=0;input.value='';input.valueAsNumber=NaN;
        context.handleManualFormEdit({target:input,type:'input'});
        assert.deepEqual(calls,[],'Промежуточная пустая строка не должна сохранять поломку');
    }
});

test('нулевая прочность стадии переводит предмет ровно на одну стадию, последняя остаётся сломанной', () => {
    const start=source.indexOf('function advanceArmorStageOnEmpty('),end=source.indexOf('\nfunction refreshEditedProtection(',start);
    const context=vm.createContext({});vm.runInContext(source.slice(start,end),context);
    const item={stage:1,stageDurability:300,currentStageDurability:0,durability:20};
    assert.equal(context.advanceArmorStageOnEmpty(item),true);
    assert.equal(item.stage,2);assert.equal(item.currentStageDurability,300);assert.equal(item.durability,20);
    assert.equal(context.advanceArmorStageOnEmpty(item),false,'Повторный change не должен пропустить стадию');
    item.currentStageDurability=0;context.advanceArmorStageOnEmpty(item);
    assert.equal(item.stage,3);assert.equal(item.stage3DamageType,'physical');
    item.stage=4;item.currentStageDurability=0;context.advanceArmorStageOnEmpty(item);
    assert.equal(item.stage,5);assert.equal(item.currentStageDurability,0);
    assert.equal(context.advanceArmorStageOnEmpty(item),false);
    assert.equal(item.stage,5);assert.equal(item.currentStageDurability,0);
    item.stage=1;item.currentStageDurability=1;
    assert.equal(context.advanceArmorStageOnEmpty(item),false);
});

test('минимальный запас стадии совпадает с серверным и не вызывает повторный переход при нулевой базе', () => {
    const start=source.indexOf('function calculateStageDurability('),end=source.indexOf('\nfunction initArmorStagedDurability(',start);
    const context=vm.createContext({MATERIAL_COEFFICIENTS:{'Текстиль':.5,'Композит':1,'Кевлар':1.5,'Плита':2}});
    vm.runInContext(source.slice(start,end),context);
    assert.equal(context.calculateStageDurability(0,'Текстиль'),1);
    assert.equal(context.calculateStageDurability(20,'Кевлар'),300);
});

test('метаданные открытого листа обновляют имя, права и снимок без переоткрытия', async () => {
    const start=source.indexOf('async function reloadOpenCharacterSnapshot('),end=source.indexOf('\nasync function applyPendingSheetRemoteUpdate(',start);
    const title={textContent:'Старое имя'},received=[];
    const context=vm.createContext({currentCharacterId:12,currentCharacterCanEdit:true,
        document:{getElementById:()=>title},Server:{getCharacter:async()=>({name:'Новое имя',can_edit:true,
            data:{_revision:2,notes:'Новые записи'},owner_id:3,visible_to:[4],editable_to:[5]})},
        receiveSheetRemoteData:async(id,data)=>received.push({id,data}),
        refreshSavedSheet(){assert.fail('Права не менялись — пересборка не нужна');}});
    vm.runInContext(source.slice(start,end),context);
    await context.reloadOpenCharacterSnapshot(12);
    assert.equal(title.textContent,'Новое имя');
    assert.equal(received[0].data.notes,'Новые записи');assert.equal(received[0].data.visible_to[0],4);
});

test('обновление состояния вне боя не пересобирает экипировку', () => {
    const combatSource = source.slice(source.indexOf('let combatSheetRefreshBound = false;'), source.indexOf('if (!combatSheetRefreshBound)'));
    let renders = 0;
    const context = vm.createContext({
        currentCharacterData: {}, equipmentActivePanel: 'weapons',
        refreshEquipmentHands() {},
        window: { locationCombatState: { status: 'inactive' } },
        document: {
            getElementById: id => id === 'character-sheet-modal' ? { style: { display: 'flex' } } : null,
            querySelector: () => ({ dataset: { tab: 'equipment' } }),
            querySelectorAll: () => [],
        },
        renderEquipmentTab() { renders++; },
    });
    vm.runInContext(combatSource, context);
    context.refreshCombatSensitiveSheetTabs();
    assert.equal(renders, 0);
    context.window.locationCombatState.status = 'active';
    context.refreshCombatSensitiveSheetTabs();
    assert.equal(renders, 1);
    context.equipmentActivePanel = 'appearance';
    context.refreshCombatSensitiveSheetTabs();
    assert.equal(renders, 1);
    context.equipmentActivePanel = 'weapons';
    context.window.locationCombatState.status = 'inactive';
    context.refreshCombatSensitiveSheetTabs();
    assert.equal(renders, 2);
    context.refreshCombatSensitiveSheetTabs();
    assert.equal(renders, 2);
});

test('изменение рук вне боя обновляет постоянный блок и действия инвентаря без постоянной пересборки',()=>{
    const combatSource=source.slice(source.indexOf('let combatSheetRefreshBound = false;'),source.indexOf('if (!combatSheetRefreshBound)'));
    const summary={innerHTML:''},held={dataset:{handSignature:'old'}},data={_hand_layout:[]};
    let inventoryRenders=0;
    const context=vm.createContext({currentCharacterData:data,window:{locationCombatState:{status:'inactive'}},
        refreshEquipmentHands:()=>{summary.innerHTML=JSON.stringify(data._hand_layout);},handsDisplaySignature:()=>JSON.stringify(data._hand_layout),
        document:{querySelectorAll:()=>[],getElementById:id=>({
            'character-sheet-modal':{style:{display:'flex'}},'equipment-hands-items':summary,'sheet-tab-inventory':held})[id]},
        renderInventoryTab(){inventoryRenders++;held.dataset.handSignature=JSON.stringify(data._hand_layout);}});
    vm.runInContext(combatSource,context);
    context.refreshCombatSensitiveSheetTabs();
    context.refreshCombatSensitiveSheetTabs();
    assert.equal(inventoryRenders,1);
    data._hand_layout=[{id:'lamp',sides:['right']}];
    context.refreshCombatSensitiveSheetTabs();
    assert.equal(inventoryRenders,2);
    assert.match(summary.innerHTML,/right/);
});
