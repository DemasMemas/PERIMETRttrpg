const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'../app/static/js/characterSheet.js'),'utf8');
const extract=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));

function handsContext(overrides={}) {
    const context=vm.createContext({window:{isLocationActive:false},currentCharacterId:7,currentCharacterCanEdit:true,
        escapeHtml:value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;'),...overrides});
    vm.runInContext(extract('function equipmentHandsLayout(', '\nfunction renderEquipmentLoadout('),context);
    return context;
}

test('блок рук показывает оставшиеся бинты и применения бутылки',()=>{
    const context=handsContext();
    const html=context.equipmentHandsContents({_hand_layout:[
        {kind:'item',id:'bandage',name:'Бинт',sides:['left'],quantity:4},
        {kind:'item',id:'water',name:'Вода',sides:['right'],quantity:1,uses:2,max_uses:3}]});
    assert.match(html,/Бинт ×4/);
    assert.match(html,/Осталось применений: 2\/3/);
});

for (const selected of ['left','right',null]) test(`таблетка при занятых руках: выбор ${selected||'отмена'}`,async()=>{
    const calls=[],updated={_revision:9,_hand_layout:[]};
    const context=vm.createContext({currentCharacterData:{_revision:8},getItemByPath:()=>({category:'consumable'}),
        Server:{async operateHands(id,payload){
            calls.push(payload);
            if(payload.quote)return {hand_operation:{already_free:false,usable:true,in_combat:true,
                name:payload.hand==='left'?'ХИС':'Дробовик',action_points:payload.hand==='left'?1:0}};
            return {data:updated};
        }},async chooseConsumableApplication(title,choices){
            assert.match(title,/Освободить руку/);assert.equal(choices.length,2);
            assert.match(choices[0].label,/ХИС/);assert.match(choices[1].label,/Дробовик/);
            return selected?{hand:selected}:null;
        }});
    vm.runInContext(extract('async function prepareConsumableHand(', '\nexport async function useCharacterInventoryItem('),context);
    const result=await context.prepareConsumableHand(7,['inventory','pockets',2]);
    assert.equal(calls.length,selected?3:2);
    if(selected){assert.equal(result,updated);assert.equal(calls[2].hand,selected);assert.equal(calls[2].character_revision,8);}
    else assert.equal(result,false);
});

test('расходник в руке или свободная действующая рука не вызывают лишнего убирания',async()=>{
    let calls=0;
    const context=vm.createContext({currentCharacterData:{_revision:1},getItemByPath:()=>({category:'consumable'}),
        Server:{async operateHands(id,payload){calls++;assert.ok(payload.quote);return {hand_operation:{already_free:true,usable:true}};}},
        chooseConsumableApplication(){assert.fail('Рука уже свободна');}});
    vm.runInContext(extract('async function prepareConsumableHand(', '\nexport async function useCharacterInventoryItem('),context);
    assert.equal(await context.prepareConsumableHand(7,['inventory','held',0]),null);assert.equal(calls,0);
    assert.equal(await context.prepareConsumableHand(7,['inventory','pockets',0]),null);assert.equal(calls,2);
});

test('недействующие или занятые переноской руки не предлагаются для таблетки',async()=>{
    const context=vm.createContext({currentCharacterData:{_revision:1},getItemByPath:()=>({category:'consumable'}),
        Server:{async operateHands(){return {hand_operation:{already_free:true,usable:false}};}},
        chooseConsumableApplication(){assert.fail('Нельзя выбирать недействующую руку');}});
    vm.runInContext(extract('async function prepareConsumableHand(', '\nexport async function useCharacterInventoryItem('),context);
    await assert.rejects(context.prepareConsumableHand(7,['inventory','pockets',0]),/действующая рука/);
});

test('блок рук использует серверные стороны и не дублирует прибор из инвентаря',()=>{
    const context=handsContext();
    const data={_revision:3,inventory:{held:[{id:'glow',name:'ХИС'}]},
        health:{combatMeta:{heldItemHands:{glow:'right'}}},
        _hand_layout:[{kind:'light',id:'glow',name:'ХИС',sides:['left'],path:['inventory','held',0]}]};
    const html=context.equipmentHandsContents(data);
    assert.match(html,/Левая рука <strong>ХИС<\/strong>/);
    assert.match(html,/data-free-hand="right"/);
    assert.equal((html.match(/<strong>ХИС<\/strong>/g)||[]).length,1);
    assert.match(html,/data-held-item-id="glow"/);
    assert.doesNotMatch(context.equipmentHandsContents({_hand_layout:[],weapons:[{name:'Кулаки',naturalWeapon:true}],activeWeaponIndex:0}),/Кулаки/);
});

test('серверный расклад показывает двуручный предмет, пару оружия и занятость действием',()=>{
    const context=handsContext();
    const both=context.equipmentHandsContents({_hand_layout:[{kind:'heldPda',id:'pda',name:'КПК',sides:['left','right']}]});
    assert.match(both,/Обе руки <strong>КПК<\/strong>/);
    assert.doesNotMatch(both,/data-free-hand/);
    const pair=context.equipmentHandsContents({_hand_layout:[
        {kind:'weapon',id:'gun',name:'Пистолет',sides:['right']},
        {kind:'weapon',id:'knife',name:'Нож',sides:['left']}]});
    assert.match(pair,/Правая рука <strong>Пистолет/);
    assert.match(pair,/Левая рука <strong>Нож/);
    const busy=context.equipmentHandsContents({_hand_layout:[{kind:'reservation',name:'Переноска тела',sides:['left','right']}]});
    assert.doesNotMatch(busy,/button|Свободна/);
    const escaped=context.equipmentHandsContents({_hand_layout:[{kind:'item',id:'x',name:'<script>',sides:['left']}]});
    assert.doesNotMatch(escaped,/<script>/);
});

test('устаревший снимок сцены не перебивает более новое состояние листа',()=>{
    const actor={character_id:7,hands_revision:2,hand_layout:[{kind:'light',id:'lamp',name:'Фонарик',sides:['left']}]};
    const context=handsContext({window:{isLocationActive:true,locationCombatState:{status:'idle',characters:[actor]}}});
    const data={_revision:3,_hand_layout:[]};
    assert.deepEqual(Array.from(context.equipmentHandsLayout(data)),[]);
    actor.hands_revision=3;
    assert.match(context.equipmentHandsContents(data),/Левая рука <strong>Фонарик/);
});

test('убирание в блоке рук доступно только владельцу хода и правильно показывает цену оружия',()=>{
    const state={status:'active',current_character:{character_id:8},characters:[{character_id:7}]};
    const context=handsContext({window:{isLocationActive:true,locationCombatState:state}});
    const data={_hand_layout:[{kind:'weapon',id:'gun',name:'Пистолет',sides:['left']}]};
    assert.match(context.equipmentHandsContents(data),/disabled/);
    state.current_character.character_id=7;
    const html=context.equipmentHandsContents(data);
    assert.doesNotMatch(html,/disabled|1 ОД/);
    data._hand_layout=[{kind:'pdaDynamo',id:'pda',name:'КПК',sides:['left']}];
    assert.match(context.equipmentHandsContents(data),/Левая рука <strong>КПК/);
    assert.match(context.equipmentHandsContents(data),/1 ОД/);
});
test('слоты восстанавливаются у старого шаблона, ограничения ведущего сохраняются',()=>{
    const context=vm.createContext({});
    vm.runInContext(extract('function weaponAttachmentSlots(', '\nasync function renderWeapons('),context);
    const slots=t=>JSON.parse(JSON.stringify(context.weaponAttachmentSlots(t))).map(s=>s.type);
    assert.deepEqual(slots({subcategory:'Штурмовые винтовки и карабины'}),['scope','barrel','handguard']);
    assert.deepEqual(slots({subcategory:'Гранатометы'}),['scope','handguard']);
    assert.deepEqual(slots({attributes:{slots:[]}}),[]);
    assert.deepEqual(slots({attributes:{slots:[{type:'scope'}]}}),['scope']);
});
test('снятие и надевание сохраняют экземпляр, размеры, вложенные модули и боевое состояние',async()=>{
    const template={id:5,name:'АС 19-Б10',category:'weapon',weight:4,volume:8,attributes:{max_durability:100}};
    const original={id:'owned-rifle',templateId:5,name:template.name,model:template.name,category:'weapon',weight:3.5,volume:7,
        durability:53,maxDurability:90,accuracy:0,noise:0,ergonomics:0,_combatDurabilityLoss:7,
        installedModules:[{id:'launcher',category:'weapon_module',slotType:'handguard',weight:1,attributes:{type:'grenade_launcher'},
            loaded:true,loadedGrenade:{id:'round',attributes:{ammo_variant:'smoke'}},durability:19}],
        modifications:[{name:'Переделка'}],fixedAmmo:[],ammo:2,requiresManualCycle:true,jams:[{kind:'misfire'}]};
    const data={weapons:[structuredClone(original)],inventory:{backpack:[]}};
    const context=vm.createContext({window:{},currentCharacterData:data,structuredClone,
        loadTemplatesForLobby:async()=>[template],createItemFromTemplate:t=>({id:'wrong-new-id',...t}),
        generateItemId:()=> 'new-id',showNotification:()=>{},renderEquipmentTab:()=>{},renderInventoryTab:()=>{},
        scheduleAutoSave:()=>{},forceSyncCharacter:()=>{},
        pocketCapacity:()=>10,getTotalVolume:item=>item.volume});
    // Проверяем цикл с надетым рюкзаком, поэтому оружие возвращается именно в него.
    data.equipment={backpack:{}};
    vm.runInContext(extract('function addToBackpack(', '\nfunction restoreBeltItem('),context);
    vm.runInContext(extract('function getItemByPath(', '\n// Обновить поле предмета'),context);
    vm.runInContext(extract('window.unequipWeapon =', '\nwindow.unequipBelt ='),context);
    vm.runInContext(extract('async function templateForIssuedItem(', '\nwindow.equipArmorFromInventory ='), context);
    vm.runInContext(extract('window.equipWeaponFromInventory =','\nwindow.equipMeleeWeaponFromInventory ='),context);
    await context.window.unequipWeapon(0);
    assert.equal(data.weapons.length,0);
    assert.equal(data.inventory.backpack[0].id,original.id);
    assert.equal(data.inventory.backpack[0].volume,7);
    assert.deepEqual(data.inventory.backpack[0].installedModules,original.installedModules);
    await context.window.equipWeaponFromInventory(['inventory','backpack',0]);
    assert.equal(data.inventory.backpack.length,0);
    for(const key of ['id','weight','volume','accuracy','noise','ergonomics','durability','maxDurability','_combatDurabilityLoss','requiresManualCycle'])
        assert.equal(data.weapons[0][key],original[key],key);
    for(const key of ['installedModules','modifications','jams'])assert.deepEqual(JSON.parse(JSON.stringify(data.weapons[0][key])),original[key],key);
});

test('экипировка оружия из стопки сохраняет остальные экземпляры и их состояние', async () => {
    const template = {id: 5, name: 'АС 19-Б10', category: 'weapon', attributes: {}};
    const stack = {id: 'rifle-stack', templateId: 5, name: template.name, category: 'weapon', quantity: 2,
        modifications: [{id: 'mod'}], installedMagazine: {id: 'mag', ammo: [{quantity: 3}]}};
    const neighbor = {id: 'neighbor'};
    const data = {weapons: [], inventory: {backpack: [{contents: [stack, neighbor]}]}};
    const context = vm.createContext({window: {}, currentCharacterData: data, structuredClone,
        loadTemplatesForLobby: async () => [template], generateItemId: () => 'rifle-split',
        showNotification() {}, renderEquipmentTab() {}, renderInventoryTab() {}, scheduleAutoSave() {}, forceSyncCharacter() {}});
    vm.runInContext(extract('function getItemByPath(', '\n// Обновить поле предмета'), context);
    vm.runInContext(extract('async function templateForIssuedItem(', '\nwindow.equipArmorFromInventory ='), context);
    vm.runInContext(extract('window.equipWeaponFromInventory =', '\nwindow.equipMeleeWeaponFromInventory ='), context);
    const path = ['inventory', 'backpack', 0, 'contents', 0];

    await context.window.equipWeaponFromInventory(path);
    assert.equal(data.weapons[0].quantity, 1);
    assert.equal(data.weapons[0].id, 'rifle-split');
    assert.equal(stack.quantity, 1);
    assert.equal(stack.id, 'rifle-stack');
    assert.deepEqual(data.inventory.backpack[0].contents, [stack, neighbor]);
    data.weapons[0].installedMagazine.ammo[0].quantity = 2;
    data.weapons[0].modifications[0].value = 10;
    assert.equal(stack.installedMagazine.ammo[0].quantity, 3);
    assert.equal(stack.modifications[0].value, undefined);

    await Promise.all([
        context.window.equipWeaponFromInventory(path),
        context.window.equipWeaponFromInventory(path),
    ]);
    assert.equal(data.weapons.length, 2);
    assert.equal(data.weapons[1].id, 'rifle-stack');
    assert.equal(data.weapons[1].quantity, 1);
    assert.deepEqual(data.inventory.backpack[0].contents, [neighbor]);
});
