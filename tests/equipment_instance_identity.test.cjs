const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('app/static/js/characterSheet.js','utf8');
const start=source.indexOf('function takeOneForEquipment(');
const code=source.slice(start,source.indexOf('\n}',start)+2);

for(const category of ['headphones','jewelry','glasses','gloves']){
    test(`${category}: надевание сохраняет экземпляр даже при неполном объекте слота`,()=>{
        const item={id:'issued',category,templateId:1000007,templateVersion:8,quantity:1,
            durability:73,uses:2,maxUses:5,attributes:{awareness_bonus:3},installedModules:[{id:'nested'}]};
        let removed=false;
        const context=vm.createContext({structuredClone,getItemByPath:()=>item,
            removeItemByPath:()=>{removed=true;return true;},generateItemId:()=>assert.fail('ID не должен меняться')});
        vm.runInContext(code,context);context.item=item;
        const result=vm.runInContext("takeOneForEquipment([],item,{name:'Предмет',templateId:1000007})",context);
        assert.equal(removed,true);assert.equal(result.id,'issued');assert.equal(result.templateVersion,8);
        assert.equal(result.uses,2);assert.equal(result.durability,73);
        assert.equal(result.attributes.awareness_bonus,3);assert.equal(result.installedModules[0].id,'nested');
        result.installedModules[0].id='changed';assert.equal(item.installedModules[0].id,'nested');
    });
}
test('выделение из стопки сохраняет правила и состояние, выдаёт новый ID только выделенной вещи',()=>{
    const item={id:'stack',quantity:3,templateVersion:9,uses:2,attributes:{charge_percent:40}};
    const context=vm.createContext({structuredClone,getItemByPath:()=>item,
        removeItemByPath:()=>assert.fail('Стопка остаётся'),generateItemId:()=> 'split'});
    vm.runInContext(code,context);context.item=item;
    const result=vm.runInContext("takeOneForEquipment([],item,{name:'Предмет'})",context);
    assert.equal(item.id,'stack');assert.equal(item.quantity,2);assert.equal(result.id,'split');
    assert.equal(result.quantity,1);assert.equal(result.templateVersion,9);assert.equal(result.uses,2);
    assert.equal(result.attributes.charge_percent,40);
});

for(const [functionName,slot,category] of [['unequipHeadphones','headphones','headphones'],['unequipRing','ring','jewelry']]){
 test(`${functionName}: снятие удалённого шаблона сохраняет исходный экземпляр`,async()=>{
  const item={id:'issued',templateId:1000007,templateVersion:8,category,uses:2,durability:73,attributes:{charge:40}};
  let stored,requested;
  const data={equipment:{[slot]:item}};
  const context=vm.createContext({window:{},structuredClone,currentCharacterData:data,currentLobbyId:19,
   loadTemplatesForLobby:async()=>[],Server:{getLobbyItemRules:async(...args)=>{requested=args;return {id:1000007,category,attributes:{}};}},
   showNotification:()=>{},createItemFromTemplate:()=>({id:'new',category}),storeRemovedEquipment:value=>{stored=value;},
   renderEquipmentTab:async()=>{},renderInventoryTab:async()=>{},scheduleAutoSave:()=>{},forceSyncCharacter:()=>{}});
  const helper=source.indexOf('async function templateForIssuedItem(');
  vm.runInContext(source.slice(helper,source.indexOf('\nwindow.equipArmorFromInventory =',helper)),context);
  const start=source.indexOf(`window.${functionName} =`);
  vm.runInContext(source.slice(start,source.indexOf('\n};',start)+3),context);
  await context.window[functionName]();
  assert.deepEqual(requested,[19,7,8]);assert.equal(data.equipment[slot],undefined);
  assert.equal(stored.id,'issued');assert.equal(stored.templateVersion,8);assert.equal(stored.uses,2);
  assert.equal(stored.durability,73);assert.equal(stored.attributes.charge,40);
 });
}

test('возврат патронов из магазина сохраняет старую версию и параметры, а не текущий шаблон',async()=>{
 const entry={id:'ammo-issued',templateId:1000007,templateVersion:8,quantity:3,category:'ammo',attributes:{damage:50},ammo_variant:'AP'};
 let returned;
 const context=vm.createContext({structuredClone,getAllItemTemplates:async()=>[],templateForIssuedItem:async()=>({id:1000007,templateVersion:99,category:'ammo',attributes:{damage:500}}),
  createItemFromTemplate:()=>({id:'fresh',templateVersion:99,attributes:{damage:500}}),addAmmoToInventorySlots:(target,item,quantity)=>{returned={item,quantity};}});
 const start=source.indexOf('async function returnAmmoStacksToInventory(');
 vm.runInContext(source.slice(start,source.indexOf('\nwindow.unloadFixedMagazine',start)),context);
 await context.returnAmmoStacksToInventory([entry],[]);
 assert.equal(returned.quantity,3);assert.equal(returned.item.templateVersion,8);
 assert.equal(returned.item.attributes.damage,50);assert.equal(returned.item.ammo_variant,'AP');
 returned.item.attributes.damage=1;assert.equal(entry.attributes.damage,50);
});

test('резервная установка модуля не теряет версию, заряды и остаток стопки',()=>{
 const item={id:'module',quantity:3,templateId:1000008,templateVersion:12,uses:4,attributes:{modifiers:{ergonomics:-15}}};
 const weapon={installedModules:[]};
 const context=vm.createContext({window:{},structuredClone,currentCharacterData:{weapons:[weapon]},
  document:{getElementById:id=>id==='module-select-modal'?{_moduleList:[{item,path:[]}],style:{}}:{value:0}},
  getItemByPath:()=>item,generateItemId:()=> 'split',removeItemByPath:()=>assert.fail('Стопка остаётся'),
  renderEquipmentTab:()=>{},renderInventoryTab:()=>{},scheduleAutoSave:()=>{},forceSyncCharacter:()=>{},showNotification:()=>{}});
 vm.runInContext(code,context);
 const start=source.indexOf('window.confirmEquipModule =');
 vm.runInContext(source.slice(start,source.indexOf('\n};',start)+3),context);
 context.window.confirmEquipModule(0,'barrel');
 assert.equal(item.quantity,2);assert.equal(weapon.installedModules.length,1);
 const installed=weapon.installedModules[0];assert.equal(installed.id,'split');assert.equal(installed.quantity,1);
 assert.equal(installed.templateVersion,12);assert.equal(installed.uses,4);assert.equal(installed.attributes.modifiers.ergonomics,-15);
});

test('копия респиратора сохраняет совместимость с очками при новом названии шаблона',()=>{
 const visualSource=fs.readFileSync('app/static/js/characterAppearance.js','utf8');
 const ctx=vm.createContext({ARMOR_MODELS:{},BACKPACK_MODELS:{},COSMETIC_NAMES:{}});
 const start=visualSource.indexOf('const EQUIPMENT_MODELS =');
 vm.runInContext(visualSource.slice(start,visualSource.indexOf('\n};',start)+3),ctx);
 const helper=visualSource.indexOf('function equipmentVisual(');
 const end=visualSource.indexOf('\nexport function characterGearHasLiftableVisor',helper);
 vm.runInContext(visualSource.slice(helper,end).replace('export function isRespirator','function isRespirator'),ctx);
 const template={name:'Мой респиратор',attributes:{catalog_name:'Противогаз Респиратор'}};
 assert.equal(ctx.isRespirator({name:'Новая вещь',attributes:{}},template),true);
 assert.equal(ctx.isRespirator({name:'Новая вещь',attributes:{catalog_name:'Противогаз Респиратор'}},{name:'Старое имя'}),true);
 assert.equal(ctx.isRespirator({name:'Противогаз ГП-5'}),false);
});

for(const [functionName,type,slot] of [['equipRingFromInventory','ring','ring'],['equipNecklaceFromInventory','necklace','necklace'],['equipEarringsFromInventory','earrings','earrings'],['equipBraceletFromInventory','bracelet','bracelet1']]){
 test(`${type}: новый шаблон с выбранным местом ношения и пустой подкатегорией надевается`,async()=>{
  const item={id:'new-jewelry',templateId:1000008,templateVersion:4,category:'jewelry',subcategory:null,quantity:1,attributes:{slot_type:type,charisma_bonus:.25}};
  const data={equipment:{}};
  const ctx=vm.createContext({window:{},structuredClone,currentCharacterData:data,getItemByPath:()=>item,
   removeItemByPath:()=>true,loadTemplatesForLobby:async()=>[],templateForIssuedItem:async()=>({id:item.templateId,name:'Моя вещь',attributes:item.attributes}),
   showNotification:message=>{if(message.includes('нельзя'))assert.fail(message);},renderEquipmentTab:async()=>{},renderInventoryTab:async()=>{},scheduleAutoSave:()=>{},forceSyncCharacter:()=>{}});
  vm.runInContext(code,ctx);
  const start=source.indexOf(`window.${functionName} =`);vm.runInContext(source.slice(start,source.indexOf('\n};',start)+3),ctx);
  await ctx.window[functionName]([],1);
  assert.equal(data.equipment[slot].id,'new-jewelry');assert.equal(data.equipment[slot].templateVersion,4);
  assert.equal(data.equipment[slot].charismaBonus,.25);
 });
}
