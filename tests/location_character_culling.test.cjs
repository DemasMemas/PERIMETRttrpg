const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

async function setup() {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const source = fs.readFileSync(path.join(__dirname,'../app/static/js/locationCharacterCulling.js'),'utf8');
    const {createLocationCharacterCulling} = await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
    const camera = new THREE.PerspectiveCamera(60,1,.1,100);
    camera.position.set(0,.9,0);camera.lookAt(0,.9,-10);camera.updateMatrixWorld();
    const entries = new Map();
    const add = (key,x,y,z,human=true,visible=true) => {
        const model = new THREE.Group();
        model.position.set(x,y,z);model.visible=visible;model.updateMatrixWorld(true);
        const entry = {model,humanAppearanceModel:human?new THREE.Group():null};
        entries.set(key,entry);
        return model;
    };
    return {THREE,camera,entries,add,culling:createLocationCharacterCulling(THREE,()=>entries)};
}

test('только внекадровые видимые человеческие модели скрываются на время основного прохода',async()=>{
    const {camera,add,culling}=await setup();
    const front=add('front',0,0,-10),outside=add('outside',30,0,-10),behind=add('behind',0,0,10);
    const fovHidden=add('hidden',0,0,-10,true,false),mutant=add('mutant',30,0,-10,false);
    const result=culling.draw(camera,()=>{
        assert.equal(front.visible,true);assert.equal(outside.visible,false);assert.equal(behind.visible,false);
        assert.equal(fovHidden.visible,false);assert.equal(mutant.visible,true);
        assert.equal(culling.culledCount,2);
        return 'rendered';
    });
    assert.equal(result,'rendered');
    assert.equal(outside.visible,true);assert.equal(behind.visible,true);assert.equal(fovHidden.visible,false);
    assert.equal(culling.culledCount,2);
    culling.dispose();
});

test('запас сферы сохраняет крайние позы, рюкзак, оружие и мировой масштаб у края экрана',async()=>{
    const {THREE,camera,add,culling}=await setup();
    const edge=add('edge',9,0,-10);
    const scaled=add('scaled',11,0,-10);
    const parent=new THREE.Group();parent.scale.set(2,3,1);parent.position.x=-11;
    parent.add(scaled);parent.updateMatrixWorld(true);
    const far=add('far',30,0,-10);
    const side=10*Math.tan(THREE.MathUtils.degToRad(30));
    assert.ok(edge.position.x>side,'центр тела уже за экраном');
    culling.draw(camera,()=>{
        assert.equal(edge.visible,true,'край сферы ещё виден');
        assert.equal(scaled.visible,true,'учтён масштаб предка');
        assert.equal(far.visible,false);
    });
    culling.dispose();
});

test('исходная видимость восстанавливается при исключении и выходе из сцены',async()=>{
    const {camera,add,culling}=await setup();
    const outside=add('outside',30,0,-10),hidden=add('hidden',30,0,-10,true,false);
    assert.throws(()=>culling.draw(camera,()=>{throw Error('render failed');}),/render failed/);
    assert.equal(outside.visible,true);assert.equal(hidden.visible,false);
    culling.draw(camera,()=>{
        assert.equal(outside.visible,false);
        culling.dispose();
        assert.equal(outside.visible,true);
    });
    assert.equal(outside.visible,true);assert.equal(culling.culledCount,0);
    culling.draw(camera,()=>assert.equal(outside.visible,true));
});

test('физический теневой проход восстанавливает только нашу выборку и сохраняет вложенное self-owner hide',async()=>{
    const {camera,add,culling}=await setup();
    const owner=add('owner',30,0,-10),other=add('other',-30,0,-10),fovHidden=add('hidden',0,0,-10,true,false);
    culling.draw(camera,()=>{
        assert.equal(owner.visible,false);assert.equal(other.visible,false);
        culling.withOriginals(()=>{
            assert.equal(owner.visible,true);assert.equal(other.visible,true);assert.equal(fovHidden.visible,false);
            owner.visible=false;
            culling.withOriginals(()=>{
                assert.equal(owner.visible,false,'не показываем владельца внутри собственного прохода фонаря');
                assert.equal(other.visible,true);
            });
            assert.equal(owner.visible,false);
            owner.visible=true;
        });
        assert.equal(owner.visible,false);assert.equal(other.visible,false);assert.equal(fovHidden.visible,false);
        assert.throws(()=>culling.withOriginals(()=>{throw Error('shadow failed');}),/shadow failed/);
        assert.equal(owner.visible,false);assert.equal(other.visible,false);
    });
    assert.equal(owner.visible,true);assert.equal(other.visible,true);assert.equal(fovHidden.visible,false);
    culling.dispose();
});

test('поворот камеры пересчитывает отсечение, а вложенный основной проход не портит временное состояние',async()=>{
    const {camera,add,culling}=await setup();
    const front=add('front',0,0,-10),back=add('back',0,0,10);
    culling.draw(camera,()=>{
        assert.equal(front.visible,true);assert.equal(back.visible,false);
        culling.draw(camera,()=>assert.equal(back.visible,false));
        assert.equal(back.visible,false);
    });
    camera.lookAt(0,.9,10);
    culling.draw(camera,()=>{
        assert.equal(front.visible,false);assert.equal(back.visible,true);
    });
    assert.equal(front.visible,true);assert.equal(back.visible,true);
    culling.dispose();
});
