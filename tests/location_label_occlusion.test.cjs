const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {createLabelOcclusionIndex}=vm.runInNewContext(fs.readFileSync(require('node:path').join(__dirname,'../app/static/js/locationLabelOcclusion.js'),'utf8').replaceAll('export ','')+'\n;({createLabelOcclusionIndex})');

// Для проверки отбора достаточно луча вдоль X; преобразования выполняет Three.js.
class Vector3 {constructor(x=0){this.x=x;this.z=0;}distanceToSquared(v){return(this.x-v.x)**2;}}
class Matrix4 {constructor(){this.x=0;}multiplyMatrices(a,b){this.x=a.x+b.x;return this;}}
class Box3 {
    constructor(min=Infinity,max=-Infinity){this.min=new Vector3(min);this.max=new Vector3(max);}
    copy(box){this.min.x=box.min.x;this.max.x=box.max.x;return this;}
    clone(){return new Box3(this.min.x,this.max.x);}
    getCenter(point){point.x=(this.min.x+this.max.x)/2;return point;}
    applyMatrix4(matrix){this.min.x+=matrix.x;this.max.x+=matrix.x;return this;}
    union(box){this.min.x=Math.min(this.min.x,box.min.x);this.max.x=Math.max(this.max.x,box.max.x);return this;}
    containsPoint(point){return point.x>=this.min.x&&point.x<=this.max.x;}
}
const THREE={Vector3,Matrix4,Box3};
function mesh(min,max){
    const geometry={boundingBox:null,computations:0,computeBoundingBox(){this.computations++;this.boundingBox=new Box3(min,max);}};
    return{isMesh:true,visible:true,geometry,userData:{},matrixWorld:{x:0}};
}
function root(...children){return{visible:true,updateWorldMatrix(){},traverse(visit){children.forEach(visit);}};}
function picker(origin=0,far=10){
    const ray={boxCalls:0,origin:new Vector3(origin),intersectBox(box,point){
        this.boxCalls++;
        if(box.max.x<origin)return null;
        point.x=Math.max(origin,box.min.x);
        return point;
    }};
    return{far,calls:[],ray,intersectObject(mesh,recursive){
        this.calls.push(mesh);
        assert.equal(recursive,false);
        return[{object:mesh}];
    }};
}

test('далёкие объекты и детали вне отрезка до метки не запускают raycast; границы переиспользуются',()=>{
    const distant=Array.from({length:1000},(_,i)=>root(mesh(20+i,21+i)));
    const near=mesh(4,5),past=mesh(40,41),group=root(near,past),p=picker();
    const index=createLabelOcclusionIndex(THREE,[...distant,group]);
    for(let i=0;i<5;i++)assert.equal(index.blocked(p,()=>true,()=>true),true);
    assert.equal(p.calls.length,5);assert.ok(p.calls.every(item=>item===near));
    assert.ok(p.ray.boxCalls<100);
    assert.equal(near.geometry.computations,1);assert.equal(past.geometry.computations,1);
});
test('скрытое окружение и поверхности выбора пропускаются; видимость меняется без перестройки',()=>{
    const first=mesh(2,3),second=mesh(5,6),pickOnly=mesh(1,9);pickOnly.userData.pickOnly=true;
    const a=root(first),b=root(second),p=picker();a.visible=false;
    const index=createLabelOcclusionIndex(THREE,[root(pickOnly),a,b]);
    assert.equal(index.blocked(p,m=>m.visible,()=>true),true);assert.deepEqual(p.calls,[second]);
    a.visible=true;p.calls=[];assert.equal(index.blocked(p,m=>m.visible,()=>true),true);assert.deepEqual(p.calls,[first]);
    first.visible=false;second.visible=false;p.calls=[];assert.equal(index.blocked(p,m=>m.visible,()=>true),false);assert.equal(p.calls.length,0);
});
test('отвергнутый прозрачный хит не скрывает метку; луч изнутри границ тоже проверяется',()=>{
    const glass=mesh(-2,3),wall=mesh(7,8),p=picker(),index=createLabelOcclusionIndex(THREE,[root(glass,wall)]);
    assert.equal(index.blocked(p,()=>true,hit=>hit.object===wall),true);assert.deepEqual(p.calls,[glass,wall]);
    p.calls=[];assert.equal(index.blocked(p,()=>true,()=>false),false);
});
test('границы InstancedMesh включают преобразования всех экземпляров',()=>{
    const instances=mesh(0,1);Object.assign(instances,{isInstancedMesh:true,count:2,matrixWorld:{x:100},getMatrixAt(i,target){target.x=i*10;}});
    const index=createLabelOcclusionIndex(THREE,[root(instances)]),far=picker(0,10);
    assert.equal(index.blocked(far,()=>true,()=>true),false);assert.equal(far.calls.length,0);
    const inside=picker(109,3);assert.equal(index.blocked(inside,()=>true,()=>true),true);assert.deepEqual(inside.calls,[instances]);
});

function denseStaticGeometry(real){
    const points=[],uv=[];
    for(let x=0;x<64;x++)for(let z=0;z<64;z++){
        points.push(x*3-.4,.4,z*3,x*3+.4,.4,z*3,x*3,1.8,z*3);
        uv.push(0,0,1,0,.5,1);
    }
    return new real.BufferGeometry().setAttribute('position',new real.Float32BufferAttribute(points,3))
        .setAttribute('uv',new real.Float32BufferAttribute(uv,2));
}

test('плотная статическая модель проверяет только участки на луче, сохраняя исходные попадания',async()=>{
    const real=await import('../app/static/js/threeRuntime.js');
    let triangles=0;
    class MeasuredRaycaster extends real.Raycaster{
        intersectObject(object,recursive,target){
            triangles+=Math.min(object.geometry.drawRange.count,object.geometry.attributes.position.count)/3;
            return super.intersectObject(object,recursive,target);
        }
    }
    const geometry=denseStaticGeometry(real),material=new real.MeshBasicMaterial({side:real.DoubleSide});
    const mesh=new real.Mesh(geometry,material),index=createLabelOcclusionIndex(real,[mesh]);
    const origin=new real.Vector3(0,1,200),direction=new real.Vector3(0,0,-1);
    const expected=new real.Raycaster(origin,direction,0,250).intersectObject(mesh,false)[0];
    const ray=new MeasuredRaycaster(origin,direction,0,250),seen=[];
    assert.equal(index.blocked(ray,()=>true,hit=>{seen.push(hit);return true;}),true);
    assert.equal(seen[0].object,mesh);assert.equal(seen[0].faceIndex,expected.faceIndex);
    assert.deepEqual(seen[0].point.toArray(),expected.point.toArray());
    assert.deepEqual(seen[0].uv.toArray(),expected.uv.toArray());
    assert.ok(triangles<4096/8,`проверено ${triangles} из4096треугольников`);
    triangles=0;ray.ray.origin.x=4.5;
    assert.equal(index.blocked(ray,()=>true,()=>true),false);
    assert.ok(triangles<4096/8,'пустой промежуток отсекается до перебора всей модели');
    assert.equal(geometry.drawRange.count,Infinity,'диапазон оригинала не меняется');
    geometry.dispose();material.dispose();
});

test('ускорение статической геометрии сохраняет группы материалов, преобразования и near/far',async()=>{
    const real=await import('../app/static/js/threeRuntime.js'),geometry=denseStaticGeometry(real);
    const materials=[new real.MeshBasicMaterial({side:real.DoubleSide}),new real.MeshBasicMaterial({side:real.DoubleSide})];
    const count=geometry.attributes.position.count;
    geometry.addGroup(0,count/2,0);geometry.addGroup(count/2,count/2,1);
    const mesh=new real.Mesh(geometry,materials);
    mesh.position.set(3,.5,-2);mesh.rotation.y=.2;mesh.scale.set(1.2,.7,.8);
    const index=createLabelOcclusionIndex(real,[mesh]);
    for(const [x,z,near,far,wanted] of [[0,200,0,250,0],[120,200,0,250,1],[120,200,0,.1,1],[120,100,1,20,1],[120,200,0,250,0]]){
        const origin=new real.Vector3(x,1,z).applyMatrix4(mesh.matrixWorld);
        const direction=new real.Vector3(0,0,-1).transformDirection(mesh.matrixWorld),ray=new real.Raycaster(origin,direction,near,far);
        const accept=hit=>hit.face.materialIndex===wanted;
        assert.equal(index.blocked(ray,()=>true,accept),ray.intersectObject(mesh,false).some(accept));
    }
    geometry.setDrawRange(0,384);
    const ray=new real.Raycaster(new real.Vector3(120,1,200).applyMatrix4(mesh.matrixWorld),
        new real.Vector3(0,0,-1).transformDirection(mesh.matrixWorld),0,250);
    assert.equal(index.blocked(ray,()=>true,()=>true),false,'ограничение исходного drawRange учитывается');
    geometry.dispose();materials.forEach(m=>m.dispose());
});

test('индекс плотной модели перестраивает изменённую геометрию и сохраняет особый raycast',async()=>{
    const real=await import('../app/static/js/threeRuntime.js'),geometry=denseStaticGeometry(real);
    const material=new real.MeshBasicMaterial({side:real.DoubleSide}),mesh=new real.Mesh(geometry,material);
    const ray=new real.Raycaster(new real.Vector3(0,1,200),new real.Vector3(0,0,-1),0,250);
    assert.equal(createLabelOcclusionIndex(real,[mesh]).blocked(ray,()=>true,()=>true),true);
    const positions=geometry.attributes.position;
    for(let i=0;i<positions.count;i++)positions.setX(i,positions.getX(i)+500);
    positions.needsUpdate=true;geometry.computeBoundingBox();geometry.computeBoundingSphere();ray.ray.origin.x=500;
    assert.equal(createLabelOcclusionIndex(real,[mesh]).blocked(ray,()=>true,()=>true),true);
    let custom=0;mesh.raycast=()=>{custom++;};
    assert.equal(createLabelOcclusionIndex(real,[mesh]).blocked(ray,()=>true,()=>true),false);
    assert.equal(custom,1,'пользовательский raycast не заменён прокси');
    geometry.dispose();material.dispose();
});

test('индексированная плотная модель сохраняет все точные пересечения, нормали и UV',async()=>{
    const real=await import('../app/static/js/threeRuntime.js');
    const geometry=new real.SphereGeometry(4,128,64),material=new real.MeshBasicMaterial({side:real.DoubleSide});
    const mesh=new real.Mesh(geometry,material);mesh.rotation.set(.13,.24,.07);mesh.scale.set(.7,1.3,1.1);
    const index=createLabelOcclusionIndex(real,[mesh]);
    for(const x of [0,.5,2,2.79,5]){
        const ray=new real.Raycaster(new real.Vector3(x,.35,20),new real.Vector3(0,0,-1),0,40);
        const expected=ray.intersectObject(mesh,false),actual=[];
        assert.equal(index.blocked(ray,()=>true,hit=>{actual.push(hit);return false;}),false);
        const serialize=hits=>hits.sort((a,b)=>a.faceIndex-b.faceIndex).map(hit=>({
            face:hit.faceIndex,point:hit.point.toArray(),normal:hit.face.normal.toArray(),uv:hit.uv.toArray(),distance:hit.distance}));
        assert.deepEqual(serialize(actual),serialize(expected));
        assert.ok(actual.every(hit=>hit.object===mesh));
    }
    geometry.dispose();material.dispose();
});

async function characterScene(geometry, options = {}, environmentBlocks = () => false) {
    const real = await import('../app/static/js/threeRuntime.js');
    const source = fs.readFileSync(require('node:path').join(__dirname,'../app/static/js/locationLabelOcclusion.js'),'utf8');
    const {createCharacterLabelOcclusion} = await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
    const measurements = {vertices:[],triangles:0,disposed:0};
    class ProxyGeometry extends real.BufferGeometry {
        constructor(){super();this.addEventListener('dispose',()=>measurements.disposed++);}
    }
    class MeasuredRaycaster extends real.Raycaster {
        intersectObject(object,recursive,target){
            measurements.triangles += Math.ceil(object.geometry.drawRange.count / 3);
            return super.intersectObject(object,recursive,target);
        }
    }
    const three = {...real,BufferGeometry:ProxyGeometry,Raycaster:MeasuredRaycaster};
    const scene = new real.Scene();
    const camera = new real.PerspectiveCamera(60,1,.1,100);
    camera.position.set(0,1.3,8);camera.lookAt(0,1.3,0);camera.updateMatrixWorld();
    const target = {model:new real.Group(),label:new real.Object3D(),labelState:'marker',labelOccluded:false};
    target.label.position.set(0,1.3,0);
    const rig = new real.Group();rig.userData.shadowPoseRevision=0;
    const bone = new real.Bone();
    const shape = geometry(real);
    const count = shape.attributes.position.count;
    shape.setAttribute('skinIndex',new real.Uint16BufferAttribute(new Uint16Array(count*4),4));
    const weights = new Float32Array(count*4);
    for(let i=0;i<count;i++)weights[i*4]=1;
    shape.setAttribute('skinWeight',new real.Float32BufferAttribute(weights,4));
    const skin = new real.SkinnedMesh(shape,new real.MeshStandardMaterial());
    skin.add(bone);skin.bind(new real.Skeleton([bone]));
    const getVertex = skin.getVertexPosition;
    skin.getVertexPosition=function(index,point){measurements.vertices.push(index);return getVertex.call(this,index,point);};
    rig.add(skin);rig.position.z=4;
    const blocker={model:rig,humanAppearanceModel:rig,label:new real.Object3D(),labelState:'marker'};
    blocker.label.position.set(0,1.3,4);
    scene.add(target.model,target.label,rig,blocker.label);scene.updateMatrixWorld(true);
    const entries = new Map([['target',target],['blocker',blocker]]);
    const update = createCharacterLabelOcclusion(three,environmentBlocks,{now:()=>0,...options});
    const frame = (time=0,key='scene',hoveredId=null) => {
        measurements.vertices=[];measurements.triangles=0;
        scene.updateMatrixWorld(true);update(entries,camera,time,hoveredId,key);
    };
    const dispose=()=>{
        update.dispose();shape.dispose();skin.material.dispose();skin.skeleton.dispose();
    };
    return {real,scene,camera,entries,target,blocker,skin,bone,rig,measurements,update,frame,dispose};
}

function manyTriangles(real,count=300) {
    const points=[];
    for(let i=0;i<count-1;i++)points.push(4,0,0,6,0,0,5,2.6,0);
    points.push(-1,0,0,1,0,0,0,2.6,0);
    const geometry=new real.BufferGeometry();
    geometry.setAttribute('position',new real.Float32BufferAttribute(points,3));
    return geometry;
}

test('неподготовленная большая модель не отменяет точное перекрытие стеной',async()=>{
    const state=await characterScene(manyTriangles,{vertexBudget:16},()=>true);
    state.frame();
    assert.equal(state.target.labelOccluded,true);
    assert.equal(state.target.label.visible,false);
    assert.equal(state.measurements.vertices.length,0);
    state.dispose();
});

test('долгая проверка чужого тела не задерживает открытое ближнее имя',async()=>{
    const state=await characterScene(manyTriangles,{vertexBudget:16,triangleBudget:16});
    state.frame();
    assert.equal(state.blocker.label.visible,true,'передняя цель видна сразу, без ожидания задней');
    state.dispose();
});

test('новый ракурс с дорогими стенами не лишает очередь тел прогресса',async()=>{
    let clock=0;
    const state=await characterScene(real=>new real.BoxGeometry(.5,2,.5).translate(0,1.3,0),
        {budgetMs:.5,now:()=>clock},()=>{clock+=.6;return false;});
    state.frame();
    assert.equal(state.target.labelOccluded,true,'после проверки окружения обработана порция тела');
    state.dispose();
});

test('новая стена скрывает метку, пока другая цель ещё проверяется',async()=>{
    let wall=false;
    const state=await characterScene(manyTriangles,{vertexBudget:16,triangleBudget:16},(_ray,point)=>wall&&point.z>3);
    state.blocker.labelOccluded=false;
    state.frame();assert.equal(state.blocker.label.visible,true);
    wall=true;state.frame(16,'new-wall');
    assert.equal(state.blocker.label.visible,false,'старое решение не оставляет имя через стену');
    state.dispose();
});

test('поза для имени обновляется независимо от ревизии солнечной тени',async()=>{
    const state=await characterScene(real=>new real.BoxGeometry(.5,2,.5).translate(0,1.3,0));
    state.frame();assert.equal(state.target.label.visible,false);
    state.bone.position.x=1.5;
    for(let i=1;i<12;i++)state.frame(i*100);
    assert.equal(state.target.label.visible,true,'сместившееся тело больше не закрывает цель');
    state.bone.position.x=0;
    for(let i=12;i<24;i++)state.frame(i*100);
    assert.equal(state.target.label.visible,false,'возврат тела учитывается без обновления тени');
    state.dispose();
});

test('наведение не возвращает дальнюю точку за стеной',async()=>{
    const state=await characterScene(manyTriangles,{},()=>true);
    state.frame(0,'scene','target');
    assert.equal(state.target.label.visible,false);
    state.dispose();
});

test('дальняя точка также скрывается, если тело закрыто стеной ниже самой метки',async()=>{
    const state=await characterScene(real=>new real.BoxGeometry(.1,.1,.1).translate(5,0,0),{},(_ray,point)=>point.y!==1.3);
    state.frame();assert.equal(state.target.label.visible,false);
    state.target.labelState='full';state.frame(16);
    assert.equal(state.target.label.visible,false);
    state.dispose();
});

test('резкая смена ракурса отменяет незавершённое решение для старой камеры',async()=>{
    const state=await characterScene(manyTriangles,{vertexBudget:64,triangleBudget:64,chunkSize:16});
    state.frame();state.camera.position.x=3;state.camera.lookAt(0,1.3,0);state.camera.updateMatrixWorld();
    for(let i=1;i<100;i++){
        state.frame(i*16);
        assert.equal(state.target.labelOccluded,false,'не применяется перекрытие, рассчитанное из старого ракурса');
    }
    assert.equal(state.target.label.visible,true);
    state.dispose();
});

test('границы скина учитывают преобразование кости, веса и масштаб модели',async()=>{
    for(const x of [-1.5,0,1.5]){
        const state=await characterScene(real=>new real.BoxGeometry(.5,2,.5).translate(0,1.3,0));
        const other=new state.real.Bone();state.skin.add(other);
        state.skin.bind(new state.real.Skeleton([state.bone,other]));
        const weights=state.skin.geometry.attributes.skinWeight,indices=state.skin.geometry.attributes.skinIndex;
        for(let i=0;i<weights.count;i++){weights.setXYZW(i,.25,.75,0,0);indices.setXYZW(i,0,1,0,0);}
        state.bone.position.x=x;other.position.x=x;other.rotation.y=.4;
        state.rig.scale.set(.8,1.2,1.1);state.scene.updateMatrixWorld(true);
        state.skin.computeBoundingBox();state.skin.computeBoundingSphere();
        const ray=new state.real.Raycaster(new state.real.Vector3(0,1.3,8),new state.real.Vector3(0,0,-1),0,7.98);
        const blocked=ray.intersectObject(state.skin,false).length>0;
        state.frame();
        assert.equal(state.target.label.visible,!blocked,`смещение кости ${x}`);
        if(x!==0)assert.equal(state.measurements.vertices.length,0,'деталь вне луча не запекается на CPU');
        state.dispose();
    }
});

test('морфы снаряжения участвуют в границах и не заставляют проверять далёкую деталь',async()=>{
    for(const relative of [false,true]){
        const state=await characterScene(real=>{
            const geometry=new real.BoxGeometry(.5,2,.5).translate(1.5,1.3,0);
            const morph=geometry.attributes.position.clone();
            for(let i=0;i<morph.count;i++)morph.setXYZ(i,relative?-1.5:morph.getX(i)-1.5,relative?0:morph.getY(i),relative?0:morph.getZ(i));
            geometry.morphAttributes.position=[morph];geometry.morphTargetsRelative=relative;
            return geometry;
        });
        state.frame();assert.equal(state.target.label.visible,true);
        assert.equal(state.measurements.vertices.length,0,'неактивный морф не расширяет деталь до всей сцены');
        state.skin.morphTargetInfluences[0]=1;
        state.frame(100);assert.equal(state.target.label.visible,false,'морф переместил деталь на луч');
        state.skin.morphTargetInfluences[0]=-1;
        state.frame(200);assert.equal(state.target.label.visible,true,'отрицательный вес обработан консервативно');
        state.dispose();
    }
});

test('экземпляры мелких деталей снаряжения не задерживают открытое имя',async()=>{
    const state=await characterScene(real=>new real.BoxGeometry(.1,.1,.1).translate(3,0,0));
    const instances=new state.real.InstancedMesh(new state.real.BoxGeometry(.3,.3,.3),new state.real.MeshStandardMaterial(),2);
    const matrix=new state.real.Matrix4();
    instances.setMatrixAt(0,matrix.makeTranslation(2,1.3,0));instances.setMatrixAt(1,matrix.makeTranslation(3,1.3,0));
    state.rig.add(instances);state.frame();
    assert.equal(state.target.label.visible,true);assert.equal(state.measurements.vertices.length,0);
    instances.setMatrixAt(0,matrix.makeTranslation(0,1.3,0));instances.instanceMatrix.needsUpdate=true;
    state.frame(100);assert.equal(state.target.label.visible,false);
    state.dispose();instances.geometry.dispose();instances.material.dispose();
});

test('имя требует видимости шести из восьми точек тела, даже если метка выше преграды',async()=>{
    for(const [visibleCount,expected] of [[0,false],[5,false],[6,true],[8,true]]){
        let body=0;
        const state=await characterScene(real=>new real.BoxGeometry(.1,.1,.1).translate(5,0,0),{},(_ray,point)=>{
            if(point.y===1.3)return false;
            return body++>=visibleCount;
        });
        state.target.labelState='compact';state.frame();
        assert.equal(state.target.label.visible,expected,`видно ${visibleCount}/8 точек`);
        state.dispose();
    }
});

test('точки рук и ног берутся из костей GLTF с нормализованными именами',async()=>{
    const sampled=[];
    const state=await characterScene(real=>new real.BoxGeometry(.1,.1,.1),{},(_ray,point)=>{
        if(point.z===0&&point.y!==1.3){sampled.push(point.toArray());return sampled.length<=2;}return false;
    });
    state.rig.position.x=5;
    const rig=new state.real.Group(),expected=[];
    for(const [i,name] of ['Head','Chest','Abdomen','Hips','LowerArmL','LowerArmR','LowerLegL','LowerLegR'].entries()){
        const bone=new state.real.Bone();bone.name=name;bone.position.set(.01*i,.2+.1*i,0);rig.add(bone);
        expected.push(bone.position.toArray());
    }
    state.target.model.add(rig);state.target.humanAppearanceModel=rig;state.target.labelState='full';
    state.frame();
    assert.deepEqual(sampled,expected,'проверяются восемь настоящих костей, включая обе ноги');
    state.dispose();
});

test('тело впереди скрывает имя позади, а освобождение линии обзора возвращает его',async()=>{
    const state=await characterScene(real=>new real.BoxGeometry(1,1.15,.5).translate(0,.65,0));
    state.target.labelState='compact';state.frame();
    assert.equal(state.target.label.visible,false,'сама метка выше тела, но большая часть тела перекрыта');
    state.rig.position.x=2;state.rig.userData.shadowPoseRevision++;state.frame(100);
    for(let i=0;i<10;i++)state.frame(200+i*100);
    assert.equal(state.target.label.visible,true,'после смещения тела имя появляется без наведения');
    state.dispose();
});

test('медленная жёсткая деталь не запускается заново перед отложенным скином',async()=>{
    let clock=0,calls=0;
    const state=await characterScene(real=>new real.BoxGeometry(1,2,.5).translate(0,1.3,0),{budgetMs:.5,now:()=>clock});
    // Границы пересекают луч, сам треугольник — нет: предварительный отбор
    // не заменяет эту проверку и не маскирует повторный запуск детали.
    const geometry=new state.real.BufferGeometry().setAttribute('position',
        new state.real.Float32BufferAttribute([-1,1,0,1,3,0,1,2,0],3));
    const rigid=new state.real.Mesh(geometry,new state.real.MeshStandardMaterial());
    const raycast=rigid.raycast;
    rigid.raycast=function(...args){calls++;clock+=1;return raycast.apply(this,args);};
    state.rig.remove(state.skin);state.rig.add(rigid,state.skin);
    for(let i=0;i<10&&!state.target.labelOccluded;i++)state.frame(i*16);
    assert.equal(state.target.labelOccluded,true,'проверка продолжена после медленной жёсткой детали');
    assert.equal(calls,1,'завершённый луч не тратит бюджет повторно');
    state.dispose();rigid.geometry.dispose();rigid.material.dispose();
});

test('скрывшееся тело не остаётся преградой в незавершённом луче',async()=>{
    const state=await characterScene(manyTriangles,{vertexBudget:16,triangleBudget:16});
    state.frame();
    state.rig.visible=false;state.frame(16);
    assert.equal(state.target.label.visible,true);
    assert.equal(state.target.labelOccluded,false);
    state.dispose();
});

test('малый скин проверяется по точным треугольникам, а не общей сфере персонажа',async()=>{
    for(const [x,blocked] of [[0,true],[1.5,false]]) {
        const state=await characterScene(real=>new real.BoxGeometry(.5,2,.5).translate(x,1.3,0));
        state.frame();
        assert.equal(state.target.labelOccluded,blocked);
        assert.equal(state.target.label.visible,!blocked);
        state.dispose();
    }
});

test('полная подготовка и raycast большого скина продолжаются по кадрам в общих лимитах',async()=>{
    const state=await characterScene(manyTriangles,{vertexBudget:64,triangleBudget:32,chunkSize:16});
    let frames=0,skinned=0,triangles=0;
    while(!state.target.labelOccluded&&frames<100) {
        state.frame(frames++*16);
        assert.ok(state.measurements.vertices.length<=64,'общий лимит вершин');
        assert.ok(state.measurements.triangles<=32,'общий лимит треугольников');
        skinned+=state.measurements.vertices.length;triangles+=state.measurements.triangles;
    }
    assert.ok(frames>15&&frames<100,`${frames} кадров; ${skinned} вершин; ${triangles} треугольников`);
    assert.equal(skinned,900,'готовые вершины не пересчитываются для каждой порции луча');
    assert.equal(triangles,300);
    assert.equal(state.target.labelOccluded,true,'перекрытие обнаружено в последнем треугольнике');
    assert.equal(state.target.label.visible,false);
    state.dispose();
    assert.equal(state.measurements.disposed,1);
});

test('незавершённая проверка сохраняет одну позу, затем учитывает новую',async()=>{
    const state=await characterScene(manyTriangles,{vertexBudget:64,triangleBudget:64,chunkSize:16});
    state.frame();
    assert.equal(state.measurements.vertices[0],0);
    assert.equal(state.measurements.vertices.at(-1),63);
    state.bone.position.x=3;state.rig.userData.shadowPoseRevision++;
    state.frame(16);
    assert.equal(state.measurements.vertices[0],64,'продолжаем снимок первой позы без смешивания и бесконечных перезапусков');
    assert.equal(state.measurements.vertices.at(-1),127);
    for(let i=2;i<50;i++)state.frame(i*16);
    assert.equal(state.target.labelOccluded,false,'сдвинутый силуэт не скрывает метку');
    assert.equal(state.target.label.visible,true);
    state.dispose();
});

test('живая анимация и малые движения камеры не задерживают подписи всей очереди навсегда',async()=>{
    const state=await characterScene(manyTriangles,{vertexBudget:64,triangleBudget:32,chunkSize:16});
    let blocked=false,secondChecked=false;
    for(let i=0;i<100;i++){
        state.bone.position.y=Math.sin(i)*.0001;state.rig.userData.shadowPoseRevision++;
        state.camera.position.x=Math.sin(i)*.00001;state.camera.lookAt(0,1.3,0);state.camera.updateMatrixWorld();
        state.frame(i*16);
        assert.ok(state.measurements.vertices.length<=64);assert.ok(state.measurements.triangles<=32);
        blocked||=state.target.labelOccluded===true;
        secondChecked||=state.blocker.labelOccluded===false;
    }
    assert.ok(blocked,'точное перекрытие большого движущегося скина рассчитано');
    assert.ok(secondChecked,'следующая видимая подпись рассчитана без наведения курсора');
    assert.equal(state.blocker.label.visible,true);
    state.dispose();
});

test('устаревшее решение не оставляет подпись за экраном во время длинного расчёта',async()=>{
    const state=await characterScene(manyTriangles,{vertexBudget:16,triangleBudget:16,chunkSize:8});
    state.frame();assert.equal(state.blocker.label.visible,true);
    state.camera.position.x=100;state.camera.updateMatrixWorld();state.frame(16);
    assert.equal(state.blocker.label.visible,false);
    state.dispose();
});

test('временной бюджет прерывает подготовку после малой порции вершин',async()=>{
    let clock=0;
    const state=await characterScene(manyTriangles,{budgetMs:.5,chunkSize:4,vertexBudget:100,now:()=>clock});
    const getVertex=state.skin.getVertexPosition;
    state.skin.getVertexPosition=function(...args){clock+=.25;return getVertex.apply(this,args);};
    state.frame();
    assert.equal(state.measurements.vertices.length,4,'не обрабатываем следующий пакет после превышения времени');
    assert.equal(state.measurements.triangles,0);
    assert.equal(state.target.labelOccluded,false,'отсрочка не превращается в решение о перекрытии');
    state.dispose();
});

test('замена геометрии и удаление модели освобождают CPU-proxy',async()=>{
    const state=await characterScene(real=>new real.BoxGeometry(.5,2,.5).translate(0,1.3,0));
    state.frame();
    const replacement=state.skin.geometry.clone();
    state.skin.geometry=replacement;state.rig.userData.shadowPoseRevision++;
    state.frame(100,'changed');
    assert.equal(state.measurements.disposed,1,'старый буфер освобождён при замене');
    state.entries.delete('blocker');
    state.frame(200,'removed');
    assert.equal(state.measurements.disposed,2,'буфер удалённой модели освобождён');
    state.dispose();replacement.dispose();
    assert.equal(state.measurements.disposed,2,'dispose не освобождает прокси повторно');
});
