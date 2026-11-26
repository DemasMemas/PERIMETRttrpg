const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../app/static/js/characterFootIK.js'),'utf8').replace(/^import .*$/gm,'').replace(/^export /gm,'');
async function tools(reference=false){
    const T=await import('../app/static/js/threeRuntime.js');
    const code=reference?source.replace('model.updateWorldMatrix(true, false);','model.updateWorldMatrix(true, true);'):source;
    const api=new Function('MathUtils','Quaternion','Vector3',code+'\nreturn {fitCharacterFeet,restoreCharacterFeet};')(T.MathUtils,T.Quaternion,T.Vector3);
    return {T,...api};
}
function rig(T){
    const root=new T.Group(),model=new T.Group(),body=new T.Bone();root.add(model);model.add(body);
    root.position.set(3,1,-2);root.rotation.y=.37;model.scale.setScalar(.96);body.position.y=1.1;
    const legs=[-1,1].map(side=>{
        const thigh=new T.Bone(),shin=new T.Bone(),boot=new T.Bone();
        thigh.position.set(side*.18,-.08,0);shin.position.set(0,-.5,0);boot.position.set(side*.18,-1.04,.04);
        body.add(thigh,boot);thigh.add(shin);thigh.rotation.x=-.15;shin.rotation.x=.28;
        const contact=[new T.Vector3(-.06,-.03,-.08),new T.Vector3(.06,-.03,.12),new T.Vector3(0,-.03,.02)];
        return{thigh,shin,boot,contact,tip:new T.Vector3(0,-.5,0),side,
            hip:new T.Vector3(),joint:new T.Vector3(),ankle:new T.Vector3(),desired:new T.Vector3(),bootPoint:new T.Vector3(),
            plant:new T.Vector3(),planted:false,soleWorld:contact.map(()=>new T.Vector3()),
            thighRotation:new T.Quaternion(),shinRotation:new T.Quaternion(),bootPosition:new T.Vector3(),bootRotation:new T.Quaternion(),soleCenter:contact[2].clone()};
    });
    let unrelatedUpdates=0;
    for(let i=0;i<600;i++){
        const part=new T.Group();part.visible=false;part.updateWorldMatrix=function(...args){unrelatedUpdates++;T.Group.prototype.updateWorldMatrix.apply(this,args);};model.add(part);
    }
    return{root,model,ik:{body,legs,bodyPosition:new T.Vector3(),applied:false},updates:()=>unrelatedUpdates};
}
function pose(state){
    return [state.ik.body,...state.ik.legs.flatMap(leg=>[leg.thigh,leg.shin,leg.boot])]
        .flatMap(bone=>[...bone.position.toArray(),...bone.quaternion.toArray()]);
}
test('опора ног сохраняет результат полного прохода на склоне, ступени и при движении',async()=>{
    const current=await tools(),reference=await tools(true);
    const surfaces=[()=>1,(x,z)=>1+.12*x-.08*z,x=>x>3?.4+1:1,()=>NaN];
    for(const surface of surfaces)for(const moving of [false,true]){
        const a=rig(current.T),b=rig(current.T);
        for(let frame=0;frame<6;frame++){
            current.restoreCharacterFeet(a.ik);reference.restoreCharacterFeet(b.ik);
            for(const state of [a,b]){state.root.position.x=3+frame*.025;state.ik.legs[0].thigh.rotation.z=frame*.015;}
            assert.equal(current.fitCharacterFeet(a.model,a.ik,surface,moving),reference.fitCharacterFeet(b.model,b.ik,surface,moving));
            const actual=pose(a),expected=pose(b);
            actual.forEach((value,i)=>assert.ok(Math.abs(value-expected[i])<1e-11,`кадр${frame},компонент${i}`));
        }
    }
});
test('подгонка ног не обходит скрытую одежду и не требует предварительного обновления сцены',async()=>{
    const current=await tools(),reference=await tools(true),a=rig(current.T),b=rig(current.T);
    current.fitCharacterFeet(a.model,a.ik,()=>1,false);reference.fitCharacterFeet(b.model,b.ik,()=>1,false);
    assert.equal(a.updates(),0);assert.equal(b.updates(),600);
    assert.deepEqual(pose(a),pose(b));
});
