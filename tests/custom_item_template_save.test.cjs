const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('app/static/js/characterSheet.js','utf8');
const start=source.indexOf('window.saveInventoryItemTemplate = async function()');
assert.ok(start>=0);
const code=source.slice(start,source.indexOf('\n};',start)+3);

test('менеджер открывает редактор расходника и обоих обозначений материала с правильным ID', async () => {
    const begin=source.indexOf('window.editTemplate = async function(');
    const edit=source.slice(begin,source.indexOf('\n};',begin)+3);
    for (const category of ['consumable','material','crafting_material']) {
        let opened;
        const template={id:7,name:'Предмет комнаты',category};
        const context=vm.createContext({window:{},currentLobbyId:19,
            Server:{getLobbyTemplates:async()=>({local:[template]})},
            openCreateInventoryItemModal:item=>{opened=item;},showNotification:message=>assert.fail(message)});
        vm.runInContext(edit,context);
        await context.window.editTemplate(7,category);
        assert.equal(opened.id,1000007);
        assert.equal(opened.category,category);
        assert.equal(template.id,7);
    }
});

test('менеджер открывает настоящие свойства артефакта вместо неисполняемого списка эффектов', async () => {
    const begin=source.indexOf('window.editTemplate = async function(');
    const edit=source.slice(begin,source.indexOf('\n};',begin)+3);
    const template={id:7,name:'Артефакт',category:'artifact',attributes:{positive_effect:'Сила +2'}};
    let opened;
    const context=vm.createContext({window:{},currentLobbyId:19,
        Server:{getLobbyTemplates:async()=>({local:[template]})},
        openOtherTemplateEditor:value=>{opened=value;},showNotification:message=>assert.fail(message)});
    vm.runInContext(edit,context);await context.window.editTemplate(7,'artifact');
    assert.equal(opened,template);
});

function setup(category,editing=null){
    const calls=[],notices=[];
    const modal={_editingTemplate:editing,_advancedProfile:{editor_version:1,direct:{pain_delta:-1}},style:{},
        common:{},querySelector(selector){return this.common[selector]||null;}};
    const fields={'item-name':{value:'UAT: препарат'},'create-inventory-item-modal':modal,
        'templates-modal':{style:{display:'none'}}};
    for(const prefix of ['consumable','material','artifact']){
        for(const key of ['weight','volume'])fields[`${prefix}-${key}`]={value:'0'};
    }
    fields['consumable-uses']={value:'1'};
    fields['material-consumed']={checked:true};
    const context=vm.createContext({window:{},structuredClone,currentItemCategory:category,currentLobbyId:19,currentCharacterData:{},
        document:{getElementById:id=>{assert.ok(fields[id],id);return fields[id];},querySelectorAll:()=>[]},
        Server:{createLobbyTemplate:async(...args)=>calls.push({action:'create',args}),
            updateLobbyTemplate:async(...args)=>calls.push({action:'update',args})},
        clearAllTemplatesCache(){},renderInventoryTab:async()=>{},showNotification:(...args)=>notices.push(args),
    });
    const editingSource=fs.readFileSync('app/static/js/templateEditing.js','utf8');
    const payloadStart=editingSource.indexOf('export function templateEditPayload(');
    vm.runInContext(editingSource.slice(payloadStart,editingSource.indexOf('\nfunction element(',payloadStart)).replace('export function','function'),context);
    const helper=source.indexOf('function preserveTemplateEditorFields(');
    vm.runInContext(source.slice(helper,source.indexOf('\nwindow.openCreateInventoryCategory',helper)),context);
    vm.runInContext(code,context);
    return {save:()=>context.window.saveInventoryItemTemplate(),calls,notices,modal};
}

for(const [category,expected] of [['consumable','consumable'],['material','crafting_material']]){
    test(`новый ${category}: отсутствие описания отправляется допустимой строкой`,async()=>{
        const h=setup(category);await h.save();
        assert.equal(h.calls.length,1);assert.equal(h.calls[0].action,'create');
        const payload=h.calls[0].args[1];
        assert.equal(payload.category,expected);assert.equal(payload.description,'');
        assert.equal(h.modal.style.display,'none');
    });
}

test('редактирование сохраняет существующее описание и ID шаблона',async()=>{
    const editing={id:1000012,description:'Исходное описание',subcategory:'Травмы',price:10};
    const h=setup('consumable',editing);await h.save();
    assert.equal(h.calls[0].action,'update');assert.equal(h.calls[0].args[1],12);
    assert.equal(h.calls[0].args[2].description,'Исходное описание');
    assert.equal(editing.id,1000012);
});

test('копия локального расходника создаёт новый шаблон и сохраняет исходное правило каталога', async () => {
    const copyStart = source.indexOf('function makeTemplateCopyDraft(');
    const copyCode = source.slice(copyStart, source.indexOf('\nfunction showTemplateCopySource(', copyStart));
    const context = vm.createContext({structuredClone});
    vm.runInContext(copyCode,context);
    const original = {
        id:1000012, name:'Жгут комнаты', source:'local', templateVersion:40,
        category:'consumable', description:'Описание жгута', attributes:{catalog_name:'Жгут'}
    };
    const draft = context.makeTemplateCopyDraft(original);
    assert.equal(draft.id,'');
    assert.equal(draft.name,'Жгут комнаты · копия');
    assert.equal(draft.attributes.catalog_name,'Жгут');
    const stock = { id:5, name:'ГП-7', attributes:{slots:[{type:'filter'}]} };
    const stockDraft = context.makeTemplateCopyDraft(stock);
    assert.equal(stockDraft.attributes.catalog_name,'ГП-7');
    stockDraft.attributes.slots.pop();
    assert.equal(stock.attributes.slots.length,1);
    const h = setup('consumable',draft);
    await h.save();
    assert.equal(h.calls[0].action,'create');
    assert.equal(h.calls[0].args[1].id,undefined);
    assert.equal(h.calls[0].args[1].templateVersion,undefined);
    assert.equal(h.calls[0].args[1].attributes.catalog_name,'Жгут');
    assert.equal(original.id,1000012);
});

test('форма оружия записывает режимы, которые читает расчёт стрельбы', () => {
    const modesStart = source.indexOf('function weaponTemplateFireModes(');
    const modesCode = source.slice(modesStart, source.indexOf('\nwindow.saveWeaponTemplate', modesStart));
    const context = vm.createContext({});
    vm.runInContext(modesCode,context);
    const {weaponTemplateFireModes: build} = context;
    const fixed = build('burst', 4, 2, null);
    assert.deepEqual(Array.from(fixed.single_shot_options),[1,2]);
    assert.equal(fixed.burst_size,4);
    assert.ok(fixed.supports_burst && fixed.supports_area_fire && fixed.supports_suppression);
    const single = build('single', 4, 0, fixed);
    assert.equal(single.burst_size,null);
    assert.equal(single.raw,'-');
    assert.equal(single.supports_burst,false);
    const machine = build('machine', 0, 0, null);
    assert.equal(machine.machine_gun_burst,true);
    assert.equal(machine.burst_size,null);
});

test('редактор препарата сохраняет введённые описание, цену и класс',async()=>{
 const h=setup('consumable');
 h.modal.common['[data-template-description]']={value:'Новое описание'};
 h.modal.common['[data-template-price]']={value:'125'};
 h.modal.common['[data-template-class]']={value:'2'};
 await h.save();const payload=h.calls[0].args[1];
 assert.equal(payload.description,'Новое описание');assert.equal(payload.price,125);assert.equal(payload.item_class,'2');
});

test('редактор защиты не округляет дробные проценты перед повторным сохранением',()=>{
 const text=fs.readFileSync('app/static/js/characterSheet.js','utf8'),start=text.indexOf('function protectionPercentValue(');
 const ctx=vm.createContext({});vm.runInContext(text.slice(start,text.indexOf('\n}',start)+2),ctx);
 assert.equal(ctx.protectionPercentValue(0.275),27.5);assert.equal(ctx.protectionPercentValue(0.075),7.5);
 assert.equal(ctx.protectionPercentValue(0.0625),6.25);assert.equal(ctx.protectionPercentValue(15),15);
});
