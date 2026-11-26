const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('app/static/js/worldTravel.js','utf8');
const functionSource=name=>{const start=source.indexOf(`function ${name}(`);assert.ok(start>=0);return source.slice(start,source.indexOf('\n}',start)+2);};
function setup(isGM=true){
    const keys=['groups','events','decisions'];
    const buttons=keys.map(key=>({dataset:{worldTravelPanel:key},setAttribute(name,value){this[name]=value;}}));
    const sections=keys.map(key=>({dataset:{worldTravelSection:key}}));
    const creation=[{},{}];
    const modal={querySelectorAll:selector=>selector==='[data-world-travel-panel]'?buttons:
        selector==='[data-world-travel-section]'?sections:creation};
    const context=vm.createContext({window:{isGM},worldTravelPanel:'groups',groups:[{},{}],mapEvents:[{}],pendingEvents:[],
        document:{getElementById:()=>modal}});
    vm.runInContext(functionSource('selectWorldTravelPanel'),context);
    return {context,buttons,sections,creation};
}
test('разделы разделяют работу с группами, событиями и решениями без потери данных',()=>{
    const {context,buttons,sections}=setup();
    for(const panel of ['groups','events','decisions']){
        context.selectWorldTravelPanel(panel);
        assert.deepEqual(sections.map(section=>section.hidden),sections.map(section=>section.dataset.worldTravelSection!==panel));
        assert.equal(buttons.filter(button=>button['aria-pressed']==='true').length,1);
    }
    assert.deepEqual(buttons.map(button=>button.textContent),['Группы · 2','События на карте · 1','Ожидают решения · 0']);
    context.pendingEvents=[{}];
    context.selectWorldTravelPanel();
    assert.equal(context.worldTravelPanel,'decisions');
    assert.equal(buttons[2].textContent,'Ожидают решения · 1');
    assert.equal(context.groups.length,2);
});
test('формы создания видны только ГМу, неизвестный раздел возвращает группы',()=>{
    const {context,creation,sections}=setup(false);
    context.selectWorldTravelPanel('invalid');
    assert.ok(creation.every(element=>element.hidden));
    assert.equal(context.worldTravelPanel,'groups');assert.equal(sections[0].hidden,false);
    context.window.isGM=true;context.selectWorldTravelPanel();
    assert.ok(creation.every(element=>!element.hidden));
});
test('клик по разделу проходит существующий обработчик без игровых запросов',async()=>{
    const {context,sections}=setup();
    vm.runInContext('async '+functionSource('handleModalClick'),context);
    await context.handleModalClick({target:{closest:selector=>{
        assert.equal(selector,'[data-world-travel-panel]');return {dataset:{worldTravelPanel:'events'}};
    }}});
    assert.equal(context.worldTravelPanel,'events');assert.equal(sections[1].hidden,false);
});

function renameSetup() {
    const requests=[],messages=[];
    let refreshes=0;
    const group={id:7,name:'Старая группа',member_character_ids:[36],tile_x:2};
    const editor={style:{}},input={value:'',focus(){}},button={disabled:false},modal={style:{}};
    const context=vm.createContext({window:{isGM:true},groups:[group],editingNameGroupId:null,lobbyId:19,
        document:{getElementById:id=>({'world-group-name-editor':editor,'world-group-edit-name':input,'world-travel-modal':modal})[id],
            querySelector:()=>button},selectWorldTravelPanel(){},
        Server:{renameWorldGroup:async(...args)=>requests.push(args)},
        refreshWorldTravel:async()=>{refreshes++;},showNotification:(...args)=>messages.push(args)});
    for(const name of ['renameWorldGroup','saveWorldGroupName','handleModalClick'])
        vm.runInContext('async '+functionSource(name),context);
    vm.runInContext(functionSource('closeWorldGroupNameEditor'),context);
    return {context,group,editor,input,button,requests,messages,refreshes:()=>refreshes};
}

test('переименование из списка отправляет только новое имя и обновляет представление',async()=>{
    const s=renameSetup();
    await s.context.handleModalClick({target:{closest:selector=>selector==='[data-world-rename]'
        ?{dataset:{worldRename:'7'}}:null}});
    assert.equal(s.input.value,'Старая группа');assert.equal(s.editor.style.display,'block');
    s.input.value='  Разведчики  ';
    await s.context.handleModalClick({target:{closest:selector=>selector==='[data-world-rename-save]'?{}:null}});
    assert.deepEqual(s.requests,[[19,7,'Разведчики']]);assert.equal(s.refreshes(),1);
    assert.deepEqual(s.group,{id:7,name:'Старая группа',member_character_ids:[36],tile_x:2});
    assert.deepEqual(s.messages,[['Группа переименована','success']]);
    assert.equal(s.editor.style.display,'none');assert.equal(s.button.disabled,false);
});

test('отмена, пустое имя, превышение длины, прежнее имя и игрок не меняют группу',async()=>{
    const s=renameSetup();
    for(const value of ['  ','x'.repeat(101),'Старая группа']){
        await s.context.renameWorldGroup(7);s.input.value=value;await s.context.saveWorldGroupName();
    }
    assert.equal(s.requests.length,0);
    await s.context.renameWorldGroup(7);s.input.value='Незавершённое имя';
    await s.context.handleModalClick({target:{closest:selector=>selector==='[data-world-rename-cancel]'?{}:null}});
    await s.context.saveWorldGroupName();assert.equal(s.requests.length,0);
    s.context.window.isGM=false;await s.context.renameWorldGroup(7);
    assert.equal(s.editor.style.display,'none');assert.equal(s.context.editingNameGroupId,null);
});

test('отказ сервера сохраняет ввод переименования и позволяет повторить сохранение',async()=>{
    const s=renameSetup();await s.context.renameWorldGroup(7);s.input.value='Новое имя';
    s.context.Server.renameWorldGroup=async()=>{throw Error('Нет доступа');};
    await s.context.saveWorldGroupName();
    assert.equal(s.refreshes(),0);assert.equal(s.editor.style.display,'block');
    assert.equal(s.input.value,'Новое имя');assert.equal(s.button.disabled,false);
    assert.deepEqual(s.messages,[['Нет доступа','error']]);
});
