const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const sheet=fs.readFileSync(path.join(__dirname,'../app/static/js/characterSheet.js'),'utf8');
const scene=fs.readFileSync(path.join(__dirname,'../app/static/js/locationScene.js'),'utf8');
function extract(source,start,end){const from=source.indexOf(start),to=source.indexOf(end,from);assert.ok(from>=0&&to>from);return source.slice(from,to).replace(/^export /,'');}
const actor=()=>({character_id:36,location_character_id:90,drawn_weapon_index:0,action_points_current:3,
    gunpoint:{weapon_index:0,target_name:'Смотритель',can_shoot:true}});
function sheetContext(){
    const holder=actor();
    const context=vm.createContext({window:{locationCombatState:{status:'active',characters:[holder],current_character:{character_id:32}}},
        currentCharacterId:36,currentCharacterCanEdit:true,escapeHtml:text=>String(text),combatActionIcon:()=>'',
        canShowFirearmActions:()=>true,getWeaponFireProfile:()=>({single_shot_options:[1]}),getWeaponClass:()=> 'pistol',
        getCombatWeaponErgonomics:()=>null,firearmShotIcon:()=>'',secondaryWeaponIndex:()=>null});
    vm.runInContext(extract(sheet,'function renderGunpointShotButton(', '\nwindow.fireGunpointFromEquipment'),context);
    vm.runInContext(extract(sheet,'function renderRangedAttackButtons(', '\nfunction weaponAttachmentSlots('),context);
    return {context,holder};
}

test('выстрел приставленным стволом первый и доступен как реакция в чужой ход',()=>{
    const {context}=sheetContext();
    const html=context.renderRangedAttackButtons({},null,0,true);
    assert.match(html,/^<button[^>]*btn-success[^>]*data-gunpoint-shot="0"[^>]*onclick="fireGunpointFromEquipment\(0\)"/);
    assert.doesNotMatch(html.split('</button>')[0],/ disabled/);
    assert.match(html,/Выстрел приставленным стволом · 1 ОД/);
    assert.ok(html.indexOf('data-gunpoint-shot')<html.indexOf('Прицеливание'));
    assert.match(html,/disabled[^>]*useWeaponFromEquipment/);
});

test('ожидание действия цели, нехватка ОД, клин и отсутствие прав объяснены и блокируют выстрел',()=>{
    const {context,holder}=sheetContext();
    holder.gunpoint.can_shoot=false;
    assert.match(context.renderGunpointShotButton({},0),/disabled.*Доступно после действия цели/);
    holder.gunpoint.can_shoot=true;holder.action_points_current=0;
    assert.match(context.renderGunpointShotButton({},0),/disabled.*Нужен 1 ОД/);
    holder.action_points_current=3;
    assert.match(context.renderGunpointShotButton({jam:{blocks_fire:true}},0),/disabled.*устраните клин/);
    context.currentCharacterCanEdit=false;
    assert.match(context.renderGunpointShotButton({},0),/disabled.*Нет права/);
    assert.equal(context.renderGunpointShotButton({},1),'');
    delete holder.gunpoint;
    assert.equal(context.renderGunpointShotButton({},0),'');
});

test('единый путь выстрела отправляет сохранённого стрелка и убирает возможность второго выстрела',async()=>{
    const holder=actor(),calls=[],notices=[];
    const fresh={status:'active',characters:[{...holder,gunpoint:null}]};
    const result={state:fresh,attack:{results:[{automatic_hit:true,hit:true}],damage_total:10}};
    const context=vm.createContext({window:{currentLobbyId:19},combatState:{status:'active',characters:[holder]},
        findCombatCharacterByCharacterId:id=>context.combatState.characters.find(c=>c.character_id===id),getCurrentLocationId:()=>24,
        Server:{async performLocationCombatAction(...args){calls.push(args);return result;}},
        setCombatState:state=>context.combatState=state,notifyWillFailure:()=>false,
        notifyCombatAttack:(attack,notify)=>notify(`Урон ${attack.damage_total}`,'success'),showNotification:(...args)=>notices.push(args)});
    vm.runInContext(extract(scene,'export async function performGunpointShot(', '\nexport function beginPendingCombatAction('),context);
    assert.equal(await context.performGunpointShot(36,0),result);
    assert.equal(calls.length,1);assert.equal(calls[0][0],19);assert.equal(calls[0][1],24);
    assert.deepEqual(JSON.parse(JSON.stringify(calls[0][2])),{location_character_id:90,action_key:'gunpoint_shot'});
    assert.equal(context.combatState,fresh);
    assert.equal(await context.performGunpointShot(36,0),null);
    assert.equal(calls.length,1);
    assert.match(notices.at(-1)[0],/Выстрел пока недоступен/);
});

for(const success of [true,false])test(`приставление: реальный результат ${success?'успеха':'провала'} без уведомления об атаке`,async()=>{
    const calls=[],notices=[];
    const action={actorCharacterId:36,actorLocationCharacterId:90,actionKey:'place_gunpoint',targetType:'character',selectTargetZone:true};
    const context=vm.createContext({pendingCombatAction:action,window:{},
        findCombatCharacterByCharacterId:id=>({character_id:id,name:id===32?'Смотритель':'Стрелок'}),
        selectAimedTargetZone:async()=> 'chest',showNotification:(text)=>notices.push(text),
        sendTargetedCombatAction:async(_,payload)=>{calls.push(payload);return {gunpoint:{success,roll:success?20:1,difficulty:12}};},
        notifyWillFailure:()=>false,notifyCombatAttack:()=>false,setCombatState:()=>{},
        clearPendingCombatAction:()=>context.pendingCombatAction=null,hideStructureInteraction:()=>{}});
    vm.runInContext(extract(scene,'async function resolveCombatTargetSelection(', '\nfunction selectAreaFireAnchor('),context);
    assert.equal(await context.resolveCombatTargetSelection(32),true);
    assert.equal(calls[0].action_key,'place_gunpoint');assert.equal(calls[0].target_character_id,32);assert.equal(calls[0].target_zone,'chest');
    assert.equal(context.pendingCombatAction,null);
    assert.equal(notices.length,1);assert.match(notices[0],success?/^Ствол приставлен/:/^Не удалось приставить ствол/);
    assert.ok(notices.every(text=>!text.includes('Атака')));
});
