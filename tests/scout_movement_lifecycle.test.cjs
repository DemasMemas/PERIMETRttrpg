const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('app/static/js/locationScene.js','utf8');
const fn = name => {const start=source.indexOf(`function ${name}(`);assert.ok(start>=0);return source.slice(start,source.indexOf('\n}',start)+2);};

test('просмотр из точки явно запрещает включать маршрут вместо молчаливого игнорирования ЛКМ',()=>{
    const notices=[];
    const context=vm.createContext({window:{locationScoutView:{point:{x:1,y:2}}},
        showNotification:text=>notices.push(text),armedMoveCharacterId:null});
    vm.runInContext(fn('beginCharacterMoveMode'),context);
    assert.equal(context.beginCharacterMoveMode(8),false);
    assert.equal(context.armedMoveCharacterId,null);
    assert.match(notices[0],/Завершите осмотр/);
});

for(const status of ['inactive','active'])test(`движение отменяет забытый выбор точки осмотра: ${status}`,()=>{
    let cancelled=0,preview=0;
    const context=vm.createContext({window:{locationScoutView:null},cancelScoutPointSelection:()=>cancelled++,
        isCurrentCombatTurnForCharacter:()=>true,clearAttackPreview(){},initializeMovementPreview:()=>preview++,
        movementModeChoice:value=>value,combatState:{status},COMBAT_MOVEMENT_TYPES:{walk:{label:'Шаг'}},showNotification(){}});
    vm.runInContext(fn('beginCharacterMoveMode'),context);
    assert.equal(context.beginCharacterMoveMode(8),true);
    assert.equal(cancelled,1);assert.equal(preview,1);assert.equal(context.armedMoveCharacterId,8);
});

test('ошибка загрузки осмотра не включает блокировку оставшейся обычной сцены',async()=>{
    const main=fs.readFileSync('app/static/js/main.js','utf8');
    const start=main.indexOf('window.enterLocation = async function(');
    const code=main.slice(start,main.indexOf('\n};',start)+3);
    let failed=0;
    const context=vm.createContext({window:{locationScoutView:null},clearLocationEditorSubscriptions(){},
        showSceneLoading:()=>1,sceneLoadingController:{signal:{}},closeMapEditorQuickMenu(){},
        document:{getElementById:()=>null},performance:{now:()=>0},currentLobbyId:1,
        Server:{getLocationDetail:async()=>{throw Error('Сбой загрузки');}},
        isCurrentSceneLoading:()=>true,failSceneLoading:()=>failed++,showNotification(){}});
    vm.runInContext(code,context);
    await context.window.enterLocation(12,{scoutView:{point:{x:1,y:2}}});
    assert.equal(failed,1);assert.equal(context.window.locationScoutView,null);
});

test('уничтожение сцены освобождает осмотр и выбор точки до очистки остальных ресурсов',()=>{
    let cancelled=0;
    const stop=Error('Проверка границы очистки');
    const context=vm.createContext({window:{locationScoutView:{point:{x:1,y:2}}},
        cancelScoutPointSelection:()=>cancelled++,animationFrameId:null,cancelCharacterPlacement:()=>{throw stop;}});
    vm.runInContext(fn('destroyLocationScene'),context);
    assert.throws(()=>context.destroyLocationScene(),error=>error===stop);
    assert.equal(cancelled,1);assert.equal(context.window.locationScoutView,null);
});
