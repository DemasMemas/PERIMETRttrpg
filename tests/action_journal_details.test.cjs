const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');

async function journal() {
    const document={createElement(){
        return {textContent:'',children:[],dataset:{},append(...children){this.children.push(...children);}};
    }};
    const context=vm.createContext({document});
    const module=new vm.SourceTextModule(fs.readFileSync(path.join(__dirname,'../app/static/js/actionJournal.js'),'utf8'),{context});
    await module.link(name=>new vm.SyntheticModule(name==='./api.js'?['Server']:['getErrorMessage'],function(){
        this.setExport(name==='./api.js'?'Server':'getErrorMessage',name==='./api.js'?{}:value=>value.error);
    },{context}));
    await module.evaluate();
    return module.namespace;
}

test('журнал показывает все кубы, итог, дробную СЛ и результат без выдуманных значений',async()=>{
    const view=await journal();
    assert.equal(view.journalCheckText({label:'Бросок',rolls:[3,17],total:19,difficulty:18.5,success:true}),
        'Бросок · Кубы: 3 / 17 · итог 19 · СЛ 18.5 · успех');
    assert.equal(view.journalCheckText({label:'Быстрая проверка',rolls:[12],total:14}),
        'Быстрая проверка · Куб: 12 · итог 14');
    assert.equal(view.journalResources({action_points:2,movement_points:1.5,free_actions:1}),
        '2 ОД · 1.5 ОП · 1 СД');
});

test('журнал различает зону попадания, волну, осколки и травмы',async()=>{
    const view=await journal();
    assert.equal(view.journalHitText({label:'Цель',zone:'левая рука',damage:10,blast_damage:5,
        fragment_damage:7,traumas:['Перелом']}),
        'Цель · левая рука · урон 10 · волна 5 · осколки 7 · травмы: Перелом');
});

test('старые записи группируются по пострадавшему, кубы без цели не приписываются случайному НПС',async()=>{
    const view=await journal();
    const [event]=view.journalEntryEvents({label:'Конец хода',hit_details:[
        {label:'Цель А',zone:'правая нога',blast_damage:38,fragment_damage:346,traumas:['hearing_damage']},
        {label:'Цель Б',zone:'грудь',blast_damage:71,fragment_damage:583},
        {label:'Цель Б 1',zone:'правая рука',damage:23,traumas:['additional_trauma - правая рука']}],
        checks:[{label:'Контузия',rolls:[68]},{label:'Цель А',rolls:[1]}]});
    assert.equal(event.targets.length,2);
    assert.equal(event.targets[0].damage_total,384);
    assert.equal(event.targets[1].damage_total,677);
    assert.equal(event.targets[1].hits.length,2);
    assert.match(event.targets[1].hits[1].traumas[0],/Тип травмы в старой записи не сохранён/);
    assert.equal(event.checks[0].label,'Контузия');
    assert.equal(event.targets[0].checks[0].label,'Цель А');
});

test('новая связная запись сохраняет точный источник, цели и порог проверки',async()=>{
    const view=await journal();
    const event={kind:'explosion',source_name:'Метатель',targets:[{name:'Цель',checks:[{label:'Контузия',die:100,rolls:[68],threshold:50,comparison:'≤',success:false}]}]};
    assert.equal(view.journalEntryEvents({events:[event]})[0],event);
    assert.match(view.journalCheckText(event.targets[0].checks[0]),/нужно ≤ 50/);
});

test('журнал показывает пробитие и ОЗ обеих стен без строки о травмах',async()=>{
    const view=await journal();
    const card=view.renderJournalEntry({id:'shot',status:'completed',timestamp:0,events:[{
        kind:'attack',title:'Неприцельный выстрел',cover_hits:[
            {name:'Первая стена',penetrated:true,hp_before:90,hp:70,max_hp:90},
            {name:'Вторая стена',penetrated:false,hp_before:90,hp:70,max_hp:90},
        ],
    }]});
    const allText=element=>[element.textContent,...element.children.flatMap(allText)];
    const output=allText(card).join('\n');
    assert.match(output,/Первая стена\nПробито · ОЗ 90 → 70\/90/);
    assert.match(output,/Вторая стена\nОстановило пулю · ОЗ 90 → 70\/90/);
    assert.doesNotMatch(output,/Тело|Получено урона/);
});
