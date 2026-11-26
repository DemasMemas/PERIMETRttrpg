const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
async function load(){
 const context=vm.createContext({console,structuredClone}),cache=new Map();
 async function at(file){if(cache.has(file))return cache.get(file);
  const module=new vm.SourceTextModule(fs.readFileSync(file,'utf8'),{context,identifier:file});cache.set(file,module);
  await module.link((specifier,parent)=>at(path.resolve(path.dirname(parent.identifier),specifier)));return module;}
 const module=await at(path.resolve('app/static/js/templateEditing.js'));await module.evaluate();return module.namespace;
}
test('редактирование части свойств сохраняет совместимость, слоты, защиту и метаданные',async()=>{
 const {templateEditPayload}=await load();
 const original={id:12,templateVersion:3,name:'Броня',description:'Условие',price:400,category:'armor',subcategory:'Лёгкая',
  compatible_ids:[17],attributes:{max_durability:100,protection:{physical:.3,psi:.5},slots:[{type:'filter'}],special_property:'Свойство'}};
 const result=templateEditPayload(original,{name:'Новая броня',category:'armor',subcategory:null,price:0,attributes:{max_durability:80,protection:{physical:.4}}},{preservePrice:true});
 assert.equal(result.price,400);assert.equal(result.description,'Условие');assert.equal(result.subcategory,'Лёгкая');
 assert.equal(result.attributes.protection.psi,.5);assert.equal(result.attributes.protection.physical,.4);
 assert.equal(result.attributes.slots[0].type,'filter');assert.equal(result.compatible_ids[0],17);
 assert.equal(result.id,undefined);assert.equal(result.templateVersion,undefined);
 result.attributes.slots[0].type='changed';assert.equal(original.attributes.slots[0].type,'filter');
});
test('явное удаление слотов и смена профиля расходника не возвращают старые правила',async()=>{
 const {templateEditPayload}=await load();
 const result=templateEditPayload({attributes:{slots:[{type:'scope'}],consumable:{direct:{pain_delta:-1,stress_delta:-2}}}},
  {attributes:{slots:[],consumable:{direct:{pain_delta:-3}}}});
 assert.equal(result.attributes.slots.length,0);assert.equal(result.attributes.consumable.direct.stress_delta,undefined);
 assert.equal(result.attributes.consumable.direct.pain_delta,-3);
});
test('старая пустая совместимость каталога становится допустимым списком при копировании',async()=>{
 const {templateEditPayload}=await load();
 assert.equal(templateEditPayload({compatible_ids:null,attributes:{}},{}).compatible_ids.length,0);
});

test('пустые шаблоны всех дополнительных категорий имеют собственные изменяемые свойства',async()=>{
 const {blankTemplate,templateCategories}=await load();
 const categories=['melee_weapon','artifact','armor_plate','container','detector','device','gas_mask_module','glasses','gloves','grenade','headphones','jewelry','mask','misc','pouch','tool','crafting_material'];
 for(const category of categories){const first=blankTemplate(category),second=blankTemplate(category);
  assert.equal(first.category,category);assert.ok(templateCategories[category]);assert.equal(first.name,'');
  first.attributes.marker=1;assert.equal(second.attributes.marker,undefined);assert.equal(first.id,undefined);}
 assert.equal(blankTemplate('grenade').attributes.explosive_key,'rgd5');
});
test('автор фильтра и аккумулятора задаёт согласованный начальный запас, описание можно изменить',async()=>{
 const {blankTemplate,finalizeTemplateProperties,templateEditPayload}=await load();
 const filter=blankTemplate('gas_mask_module');filter.attributes.filter_charges=7;
 const saved=finalizeTemplateProperties(filter);assert.equal(saved.attributes.max_durability,7);assert.equal(saved.attributes.durability,7);
 const battery={category:'exoskeleton_module',attributes:{charge_days:3,remaining_days:1}};
 assert.equal(finalizeTemplateProperties(battery).attributes.remaining_days,3);
 assert.equal(templateEditPayload({description:'Старое',attributes:{}},{description:'Новое'}).description,'Новое');
});

test('пояс и модули экзоскелета доступны только как готовые предметы, остальные категории можно создавать',async()=>{
 const {canCreateRoomTemplate,blankTemplate,templateCategories}=await load();
 for(const category of Object.keys(templateCategories)){
  assert.equal(canCreateRoomTemplate(category),!['belt','exoskeleton_module'].includes(category));
 }
 for(const category of ['belt','exoskeleton_module'])assert.throws(()=>blankTemplate(category),/готовые предметы каталога/);
});

test('выбранное место бижутерии согласовано с подкатегорией экземпляра',async()=>{
 const {blankTemplate,finalizeTemplateProperties}=await load();
 for(const slot of ['ring','necklace','earrings','bracelet']){const item=blankTemplate('jewelry');item.attributes.slot_type=slot;
  assert.equal(finalizeTemplateProperties(item).subcategory,slot);}
});

test('категории покупки используют прежние значения классов и игровой набор подписей',async()=>{
 const {templatePurchaseCategories,finalizeTemplateProperties}=await load();
 assert.deepEqual(Array.from(templatePurchaseCategories('ammo'),pair=>pair.join(':')),
  ['1:Патроны 1','2:Патроны 2','3:Патроны 3']);
 assert.ok(templatePurchaseCategories('consumable').some(([key,label])=>key==='Н'&&label==='Медикаменты Н'));
 assert.ok(templatePurchaseCategories('armor').some(([key])=>key==='Экзоскелет'));
 assert.equal(finalizeTemplateProperties({category:'ammo',item_class:'2',attributes:{purchase_category:'1'}}).attributes.purchase_category,'2');
});

test('калибры берутся из каталога, а фиксированный список видов оружия исключает комнатные опечатки',async()=>{
 const {templateCaliberChoices,templateSubcategoryChoices}=await load();
 const canonical={source:'global',subcategory:'Пистолеты',attributes:{caliber:'9 x 19'}};
 const room={source:'local',subcategory:'Пестолеты',attributes:{caliber:'10x20'}};
 const ammo=[{attributes:{caliber:'9x19'}},{attributes:{caliber:'10x20'}}];
 const choices=templateCaliberChoices(ammo,[canonical],name=>name.replaceAll(' ',''));
 assert.deepEqual(Array.from(choices,([value])=>value),['9x19','10x20']);
 assert.deepEqual(Array.from(templateSubcategoryChoices('weapon',[canonical,room]),([value])=>value),['Пистолеты']);
});

test('группы оружия сохраняют отмеченные модели и удаление последней отметки снимает старое ограничение',async()=>{
 const {compatibleWeaponGroups,applyMagazineWeaponChoices}=await load();
 const grouped=compatibleWeaponGroups([
  {id:11,subcategory:'Пистолеты',name:'ПМ'},{id:1_000_004,subcategory:'Дробовики',name:'Ружьё'},
 ],[1_000_004,99]);
 assert.deepEqual(Array.from(grouped,([name,rows])=>[name,rows[0].selected]),
  [['Дробовики',true],['Пистолеты',false],['Ранее выбранные модели',true]]);
 const attrs={compatible_weapon_names:['ПМ'],compatible_weapons_restricted:true};
 applyMagazineWeaponChoices(attrs,[]);
 assert.deepEqual(attrs,{compatible_weapons:[]});
});

test('категория шлема задаёт ветку улучшений, защиту лица и фильтр без бесплатного ПНВ',async()=>{
 const {applyHelmetTemplateKind,helmetTemplateKind}=await load();
 for(const [key,family,face] of [
  ['headwear',null,false],['open','Шлема без забрала',false],
  ['visor','Шлема с забралом',true],['gas_mask','Шлема-противогазы',true],
 ]){
  const item={name:'Кастомный шлем',attributes:{slots:[{type:'nvg'},{type:'filter'},{type:'other'}],protection_zones:['face','crown']}};
  applyHelmetTemplateKind(item,key);
  assert.equal(item.attributes.modification_category,family);
  assert.equal(helmetTemplateKind(item),key);
  assert.equal(item.attributes.protection_zones.includes('face'),face);
  assert.deepEqual(Array.from(item.attributes.slots,slot=>slot.type),key==='gas_mask'?['other','filter']:['other']);
 }
});

test('вариации патронов сохраняются одним набором, без варианта экземпляра',async()=>{
 const {applyAmmoTemplateVariants}=await load();
 const attrs={ammo_kind:'bp',special_version:'ЭП',ammo_variant:'bp',damage:70};
 applyAmmoTemplateVariants(attrs,['bp','ep']);
 assert.deepEqual(attrs,{ammo_variants:['bp','ep'],ammo_variant:null,damage:70});
});

test('кейс сохраняет вместимость, артефактный контейнер без предела сохраняет неограниченное экранирование',async()=>{
 const {finalizeTemplateProperties}=await load();
 const ordinary=finalizeTemplateProperties({category:'container',attributes:{
  artifact_container_kind:'case',capacity:5,access_action_points:2,allowed_categories:['med'],radiation_limit:0}});
 assert.equal(ordinary.subcategory,'Кейсы');
 assert.equal(ordinary.attributes.capacity,5);
 assert.equal(ordinary.attributes.access_action_points,2);
 assert.equal(ordinary.attributes.artifact_container_kind,undefined);
 assert.equal(ordinary.attributes.radiation_limit,undefined);
 const shielded=finalizeTemplateProperties({category:'container',attributes:{
  artifact_container_kind:'storage',capacity:5,access_action_points:2,allowed_categories:['med'],radiation_limit:null}});
 assert.equal(shielded.subcategory,'Хранение');
 assert.equal(shielded.attributes.radiation_limit,null);
 assert.equal(shielded.attributes.capacity,undefined);
});

test('в подсумке для бронеплиты появляется настоящий слот и убирается при смене назначения',async()=>{
 const {blankTemplate,finalizeTemplateProperties}=await load();
 const source=blankTemplate('pouch');
 source.attributes.allowed_categories=['armor_plate'];
 const plate=finalizeTemplateProperties(source);
 assert.equal(plate.attributes.slots[0].type,'armor_plate');
 plate.attributes.allowed_categories=['magazine'];
 assert.equal(finalizeTemplateProperties(plate).attributes.slots,undefined);
});

test('ручно́й игровой взрыв использует обновлённые поля без старого калибра, тип ремонтного набора управляет параметрами',async()=>{
 const {finalizeTemplateProperties}=await load();
 const grenade=finalizeTemplateProperties({category:'grenade',subcategory:'Ручные',attributes:{
  caliber:'учебный',explosive_key:'rgd5',radius:8,explosive_profile:{radius:4}}});
 assert.equal(grenade.attributes.explosive_profile.radius,4);
 assert.equal(grenade.attributes.caliber,undefined);
 assert.equal(grenade.attributes.radius,undefined);
 const tool=finalizeTemplateProperties({category:'tool',attributes:{max_uses:0,uses:2,repair_profile:{
  kind:'restore_tool',restore_fraction:.25,repair_amount:5,repair_stages:2,duration_minutes:10}}});
 assert.equal(tool.attributes.uses,0);
 assert.equal(tool.attributes.repair_profile.restore_fraction,.25);
 assert.equal(tool.attributes.repair_profile.duration_minutes,10);
 assert.equal(tool.attributes.repair_profile.repair_amount,undefined);
});
