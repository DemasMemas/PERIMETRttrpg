const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('app/static/js/portableLights.js','utf8');
const start=source.indexOf('export async function renderPortableLights(');
const code=source.slice(start,source.indexOf('\n}',start)+2).replace('export ','');
class Element {
    constructor(tag){this.tag=tag;this.children=[];this.dataset={};}
    append(...items){this.children.push(...items);}
    setAttribute(){}
    querySelectorAll(){return this.children.flatMap(child=>[child,...child.querySelectorAll()]).filter(child=>['button','select'].includes(child.tag));}
}
async function render(light,isCurrentTurn=true){
    const operations=[];
    const context=vm.createContext({Server:{getPortableLights:async()=>({lights:[light],batteries:[],combat:{is_current_turn:isCurrentTurn}})},
        document:{createElement:tag=>new Element(tag)},portableOptionsByDevice:new Map(),rememberEquipmentChoice(){}});
    vm.runInContext(code,context);
    const root=new Element('div');
    await context.renderPortableLights(root,1,{weapons:[]},payload=>operations.push(payload));
    return {buttons:root.querySelectorAll(),operations};
}
for(const hand of ['left','right'])test(`вкладка Приборы перекладывает фонарь из ${hand} в противоположную руку`,async()=>{
    const other=hand==='left'?'right':'left';
    const {buttons,operations}=await render({id:'lamp',name:'Фонарик',kind:'hand',hands:hand,
        uses_left:7,path:['inventory','pockets',0],binding:{mount:'hand',hand,on:true},hand_costs:{[other]:1}});
    const transfer=buttons.filter(button=>button.textContent.startsWith('Переложить'));
    assert.equal(transfer.length,1);assert.equal(transfer[0].disabled,false);
    transfer[0].onclick();
    assert.deepEqual(JSON.parse(JSON.stringify(operations)),[{operation:'prepare',path:['inventory','pockets',0],source_id:'lamp',mount:'hand',hand:other}]);
});
test('прибор с пояса предлагает обе руки, вне своего хода кнопки недоступны',async()=>{
    const {buttons}=await render({id:'lamp',kind:'hand',hands:null,name:'Фонарик',uses_left:7,
        path:['inventory','pockets',0],binding:{mount:'belt',on:true}},false);
    const take=buttons.filter(button=>button.textContent.startsWith('Взять'));
    assert.equal(take.length,2);assert.ok(take.every(button=>button.disabled));
});
test('КПК явно подписан как двуручный прибор',async()=>{
    const {buttons}=await render({id:'pda',kind:'pda',name:'КПК',path:['inventory','pockets',0],pda_state:{charge_percent:100}});
    assert.ok(buttons.some(button=>button.textContent.startsWith('Взять КПК двумя руками')));
    assert.equal(buttons.filter(button=>button.dataset.lightOperation==='prepare').length,0);
});
