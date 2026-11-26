const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../app/static/js/characterAppearance.js'),'utf8');
function fixture(){
    const model={userData:{characterAppearancePose:'standing',shadowPoseRevision:0},parent:{position:{x:0,z:0}}};
    const state={current:{time:0,paused:false,clip:{name:'standing',duration:1},getClip(){return this.clip;}},footIK:{},mixer:{update(){}},once:false};
    const models=new WeakMap([[model,state]]);let fitted=true,clock=0,fits=0;
    const context=vm.createContext({animatedModels:models,deviceGrips:new WeakMap(),locomotionClips:new Set(['walk']),
        collapseClips:new Set(['walk']),strideLengths:{walk:[.7,.6]},gaitByPosture:{},
        restoreCharacterFeet(){},restoreCharacterLedgeClimb(){},createCharacterFootIK:()=>({}),
        createCharacterLedgeClimb:()=>({}),applyCharacterLedgeClimb(){},applyDeviceGrip(){},updateCoatDrape(){},
        fitCharacterFeet(_model,_ik,surface){fits++;return Boolean(surface&&fitted);},
        playClip(_model,_state,name){state.current.clip.name=name;},applyPdaTap(){}});
    vm.runInContext(source.slice(source.indexOf('export function animateCharacterAppearanceIdle')).replace('export ',''),context);
    return{model,state,setFit(value){fitted=value;},fits:()=>fits,frame(surface,movement=null,ledge=null){
        context.animateCharacterAppearanceIdle(model,clock+=16,1,true,true,movement,surface,ledge);
    }};
}
test('пересечение камерой порога опоры не перерисовывает солнце и не отключает саму подгонку',()=>{
    const s=fixture(),ground=()=>0;s.frame(ground);const revision=s.model.userData.shadowPoseRevision;
    assert.equal(revision,1);
    for(let i=0;i<20;i++){s.frame(null);s.frame(ground);s.setFit(false);s.frame(ground);s.setFit(true);s.frame(ground);}
    assert.equal(s.model.userData.shadowPoseRevision,revision);
    assert.equal(s.fits(),81,'поза и опора продолжают вычисляться каждый кадр');
});
test('смена поверхности обновляет тень, в том числе после дальнего вида или потери опоры',()=>{
    const s=fixture(),first=()=>0,changed=()=>1;s.frame(first);s.frame(null);s.frame(changed);
    assert.equal(s.model.userData.shadowPoseRevision,2);
    s.setFit(false);s.frame(()=>NaN);assert.equal(s.model.userData.shadowPoseRevision,3);
});
test('ходьба, лазание и падение сохраняют обновление солнечной тени',()=>{
    const s=fixture(),ground=()=>0;s.frame(ground);let revision=s.model.userData.shadowPoseRevision;
    s.frame(ground,{mode:'walk'});assert.ok(s.model.userData.shadowPoseRevision>revision);
    revision=s.model.userData.shadowPoseRevision;s.frame(ground,null,{});assert.ok(s.model.userData.shadowPoseRevision>revision);
    revision=s.model.userData.shadowPoseRevision;s.state.once=true;s.frame(null);assert.ok(s.model.userData.shadowPoseRevision>revision);
});
