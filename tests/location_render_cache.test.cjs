const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=n=>fs.readFileSync(path.join(__dirname,'../app/static/js',n),'utf8');
const load=()=>import('data:text/javascript;base64,'+Buffer.from(read('locationShadowCache.js')).toString('base64'));

test('Карта солнца покрывает всю локацию при разных направлениях и сохраняет плотность без привязки к камере игрока', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {fitLocationSunShadow} = await load();
    const sun = new THREE.DirectionalLight();
    sun.shadow.mapSize.set(4096, 4096);
    const bounds = {minX:-4,maxX:104,minZ:-4,maxZ:64,minY:-3,maxY:33};
    for (const azimuth of [0, .4, 1.2, 2.4, 4.5]) for (const elevation of [.15, .6, 1.5]) {
        sun.target.position.set(50, 1, 30);
        sun.position.copy(sun.target.position).add(new THREE.Vector3(
            Math.cos(azimuth)*Math.cos(elevation), Math.sin(elevation),
            Math.sin(azimuth)*Math.cos(elevation)).multiplyScalar(100));
        const texel = fitLocationSunShadow(THREE, sun, bounds);
        assert.ok(texel > 0 && texel < 192/4096);
        for (const x of [bounds.minX,bounds.maxX]) for (const y of [bounds.minY,bounds.maxY])
            for (const z of [bounds.minZ,bounds.maxZ]) {
                const point = new THREE.Vector3(x,y,z).project(sun.shadow.camera);
                assert.ok(Math.abs(point.x)<1 && Math.abs(point.y)<1, 'края локации не теряют тени');
            }
        const projection = sun.shadow.camera.projectionMatrix.elements.slice();
        fitLocationSunShadow(THREE, sun, bounds);
        assert.deepEqual(sun.shadow.camera.projectionMatrix.elements, projection);
    }
});

test('Объём солнца пересчитывается после правки локации, но не в кадрах движения камеры', async () => {
    const {structurePose, structureLevelOffset} = await import('../app/static/js/locationArchitecture.js');
    let calls = 0, bounds;
    const data = {grid_width:20,grid_height:20,tiles_data:[[{height:1}]],objects:[{
        type:'wall',tile_x:19,tile_y:10,properties:{level:-2,dimensions:{width:30,depth:1,height:60}},
    }]};
    const context = vm.createContext({currentLocationData:data,locationDirectionalLight:{shadow:{}},
        sunProjectionData:null,sunProjectionVersion:-1,movementMapVersion:1,
        structurePose,structureLevelOffset,THREE:{},fitLocationSunShadow(_three,_sun,value){
            calls++; bounds=value; return .015;
        }});
    const code=read('locationScene.js').split('function updateLocationSunShadowProjection(')[1]
        .split('export function applyLocationLighting(')[0];
    vm.runInContext('function updateLocationSunShadowProjection('+code,context);
    context.updateLocationSunShadowProjection();
    assert.equal(calls,1);
    assert.ok(bounds.maxX>34 && bounds.minY<-4 && bounds.maxY>56);
    for(let i=0;i<100;i++)context.updateLocationSunShadowProjection();
    assert.equal(calls,1);
    data.tiles_data[0][0].height=20;
    context.movementMapVersion++;
    context.updateLocationSunShadowProjection();
    assert.equal(calls,2);
    assert.ok(bounds.maxY>75);
    context.updateLocationSunShadowProjection(true);
    assert.equal(calls,3,'изменение освещения сразу обновляет проекцию');
});

test('штатный неподвижный риг не сканируется повторно, но поза, движение и события сцены обновляют тень',async()=>{
    const THREE=await import('../app/static/js/threeRuntime.js');
    const {createLocationShadowCache}=await load();
    const scene=new THREE.Scene(),sun=new THREE.DirectionalLight(),human=new THREE.Group(),rig=new THREE.Group();
    scene.matrixAutoUpdate=false;
    human.userData.isStandardHuman=true;
    rig.userData.characterAppearanceRigSignature='ready';rig.userData.shadowPoseRevision=1;
    human.add(rig);scene.add(sun,sun.target,human);
    const material=new THREE.MeshStandardMaterial(),geometry=new THREE.BoxGeometry();
    const meshes=[];
    for(let i=0;i<30;i++){
        const bone=new THREE.Bone(),mesh=new THREE.Mesh(geometry,material);
        mesh.castShadow=true;mesh.userData.staticIdleShadow=true;bone.add(mesh);rig.add(bone);meshes.push(mesh);
    }
    const cache=createLocationShadowCache(sun),renderer={shadowMap:{enabled:true,needsUpdate:false}};
    const update=(epoch=1)=>{sun.shadow.needsUpdate=false;scene.updateMatrixWorld();cache.update(scene,renderer,true,true,epoch);return sun.shadow.needsUpdate;};
    assert.equal(update(),true);
    const scanned=cache.debugStats.nodes;
    assert.equal(update(),false);
    assert.equal(cache.debugStats.stablePoses,1);
    assert.ok(cache.debugStats.nodes<scanned/4);
    rig.userData.shadowPoseRevision++;
    meshes[0].visible=false;
    assert.equal(update(),true,'смена позы/частей проходит полный путь');
    assert.equal(update(),false);
    human.position.x=4;
    assert.equal(update(),true,'перемещение всего персонажа не использует старую тень');
    assert.equal(update(),false);
    material.side=THREE.DoubleSide;
    assert.equal(update(2),true,'событие сцены инвалидирует изменённый материал');
    assert.equal(update(2),false);
    human.visible=false;assert.equal(update(2),true);
    human.visible=true;assert.equal(update(2),true,'возврат FOV проверяет заново');
    assert.equal(update(2),false);
    cache.dispose();geometry.dispose();material.dispose();
});

test('непрозрачный контракт рига не распространяется на alpha/depth-расширения, GM-призрак и режим полного обхода',async()=>{
    const THREE=await import('../app/static/js/threeRuntime.js');
    const {createLocationShadowCache}=await load();
    const scene=new THREE.Scene(),sun=new THREE.DirectionalLight(),human=new THREE.Group(),rig=new THREE.Group();
    scene.matrixAutoUpdate=false;human.userData.isStandardHuman=true;
    rig.userData.characterAppearanceRigSignature='ready';rig.userData.shadowPoseRevision=1;
    const material=new THREE.MeshStandardMaterial({alphaTest:.5}),geometry=new THREE.BoxGeometry();
    const mesh=new THREE.Mesh(geometry,material);mesh.castShadow=true;rig.add(mesh);human.add(rig);scene.add(human,sun,sun.target);
    const cache=createLocationShadowCache(sun),renderer={shadowMap:{enabled:true,needsUpdate:false}};
    const update=(epoch)=>{sun.shadow.needsUpdate=false;scene.updateMatrixWorld();cache.update(scene,renderer,true,true,epoch);return sun.shadow.needsUpdate;};
    update(1);update(1);assert.equal(cache.debugStats.stablePoses,0);
    material.alphaTest=.4;assert.equal(update(1),true,'чувствительная альфа продолжает проверяться каждый кадр');
    material.alphaTest=0;update(2);update(2);assert.equal(cache.debugStats.stablePoses,1);
    update(undefined);assert.equal(cache.debugStats.stablePoses,0,'редактор и первый вид сохраняют полный обход');
    update(2);update(2);assert.equal(cache.debugStats.stablePoses,1);
    human.userData.gmHiddenGhost=true;mesh.castShadow=false;
    assert.equal(update(2),true);assert.equal(cache.debugStats.stablePoses,0);
    delete human.userData.gmHiddenGhost;mesh.castShadow=true;assert.equal(update(2),true);
    mesh.customDepthMaterial=new THREE.MeshDepthMaterial();update(3);update(3);
    assert.equal(cache.debugStats.stablePoses,0);
    mesh.customDepthMaterial.dispose();cache.dispose();geometry.dispose();material.dispose();
});

test('неподвижные окна и двери сохраняют матрицы и тень, а перемещение и замена состояния обновляют их', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {cacheLocationSolidTransforms} = await import('../app/static/js/locationRenderBatches.js');
    const {createLocationShadowCache} = await load();
    const source = read('locationScene.js');
    const start = source.indexOf('    const rigidShadowObject =');
    const end = source.indexOf('    if (properties.gm_hidden && window.isGM)', start);
    const configure = new Function('group','obj','asset','properties','forPreview','perchedCrow','household',
        'groundCache','vegetationColors','isFireObject','isElectricFixture','cacheLocationSolidTransforms',source.slice(start,end));
    const scene = new THREE.Scene(), sun = new THREE.DirectionalLight();
    scene.matrixAutoUpdate = false;
    scene.add(sun,sun.target);
    const cache = createLocationShadowCache(sun);
    const renderer = {shadowMap:{enabled:true,needsUpdate:false}};
    const create = (type,properties={},preview=false) => {
        const root = new THREE.Group();
        root.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
        if(type === 'window') root.add(new THREE.Mesh(new THREE.BoxGeometry(),
            new THREE.MeshStandardMaterial({transparent:true,opacity:0.4})));
        configure(root,{type},null,properties,preview,false,false,false,false,()=>false,()=>false,cacheLocationSolidTransforms);
        return root;
    };
    const update = () => {
        sun.shadow.needsUpdate = false;
        scene.updateMatrixWorld();
        cache.update(scene,renderer,true);
        return sun.shadow.needsUpdate;
    };
    for(const type of ['window','door','table']) {
        const root = create(type);
        assert.equal(root.userData.stableSunShadow,true);
        scene.add(root);
        assert.equal(update(),true);
        let childUpdates = 0;
        const mesh = root.children[0], original = mesh.updateMatrixWorld;
        mesh.updateMatrixWorld = function(force) { childUpdates++; original.call(this,force); };
        assert.equal(update(),false);
        assert.equal(childUpdates,0,'неподвижные детали не перемножают матрицы');
        root.position.x += 3;
        assert.equal(update(),true);
        assert.equal(mesh.matrixWorld.elements[12],3);
        assert.ok(childUpdates > 0);
        assert.equal(update(),false);
        const replacement = create(type,{is_open:true});
        replacement.rotation.y = Math.PI / 2;
        scene.remove(root);
        scene.add(replacement);
        assert.equal(update(),true,'новое состояние не использует старую тень');
        assert.equal(update(),false);
        scene.remove(replacement);
        for(const item of [root,replacement]) item.traverse(child=>{child.geometry?.dispose();child.material?.dispose();});
    }
    for(const root of [create('window',{},true),create('window',{gm_hidden:true}),create('anomaly')]) {
        assert.notEqual(root.userData.stableSunShadow,true);
        assert.equal(root.children[0].matrixAutoUpdate,true);
        root.traverse(child=>{child.geometry?.dispose();child.material?.dispose();});
    }
    cache.dispose();
});

test('созданные рюкзаки и разгрузки сохраняют тень покоя и обновляют её при движении и смене позы', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationShadowCache} = await load();
    const code = read('characterVest.js').match(/function buildMeshes\([\s\S]*?\n\}/)[0];
    const buildMeshes = new Function('SkinnedMesh','mergeGeometries',code+';return buildMeshes;')(
        THREE.SkinnedMesh, parts => parts[0].clone());
    for (const prefix of ['backpack','vest']) {
        const scene = new THREE.Scene(), rig = new THREE.Group(), sun = new THREE.DirectionalLight();
        const skin = new THREE.SkinnedMesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
        const bone = new THREE.Bone();
        skin.add(bone);
        skin.bind(new THREE.Skeleton([bone]));
        skin.castShadow = true;
        skin.userData.staticIdleShadow = true;
        rig.userData.shadowPoseRevision = 0;
        rig.add(skin);
        buildMeshes(rig,new Map([['canvas',[new THREE.BoxGeometry()]]]),skin,
            ()=>new THREE.MeshStandardMaterial(),prefix);
        scene.add(rig,sun,sun.target);
        const renderer = {shadowMap:{enabled:true,needsUpdate:false}};
        const cache = createLocationShadowCache(sun);
        const update = () => {
            sun.shadow.needsUpdate = false;
            scene.updateMatrixWorld();
            cache.update(scene,renderer,true,true);
            return sun.shadow.needsUpdate;
        };
        assert.equal(update(),true,prefix);
        assert.equal(update(),false,prefix+' в покое');
        assert.deepEqual(cache.debugInfo,[]);
        bone.rotation.x += 0.001;
        assert.equal(update(),false,prefix+' при дыхании');
        rig.userData.shadowPoseRevision++;
        assert.equal(update(),true,prefix+' при смене позы');
        assert.equal(update(),false);
        rig.position.x += 1;
        assert.equal(update(),true,prefix+' при перемещении');
        assert.ok(cache.debugInfo.some(reason=>reason.startsWith('матрица:')));
        assert.equal(update(),false);
        cache.dispose();
        scene.traverse(mesh=>{mesh.geometry?.dispose();mesh.material?.dispose();});
    }
});
test('camera cutaways retain physical casters during shadow rendering and restore display state afterwards',async()=>{
    const {createLocationShadowPass}=await load();
    const material={opacity:0,side:0},mesh={visible:false,castShadow:false,material,userData:{physicalShadow:{visible:true,castShadow:true,opacity:1,side:2}}};
    const root={visible:false,userData:{physicalShadowVisible:true,physicalShadowMeshes:[mesh]}};
    let rendered=0;const renderer={shadowMap:{render(){assert.equal(root.visible,true);assert.equal(mesh.visible,true);assert.equal(mesh.castShadow,true);assert.equal(material.opacity,1);assert.equal(material.side,2);rendered++;}}};
    const original=renderer.shadowMap.render,pass=createLocationShadowPass(renderer,()=>[root]);
    renderer.shadowMap.render();assert.equal(rendered,1);assert.equal(root.visible,false);assert.equal(mesh.visible,false);assert.equal(mesh.castShadow,false);assert.equal(material.opacity,0);
    assert.throws(()=>pass.run(()=>{throw Error('test');}));assert.equal(root.visible,false);
    root.userData.physicalShadowVisible=false;pass.run(()=>assert.equal(root.visible,false));
    pass.dispose();assert.equal(renderer.shadowMap.render,original);
});
function node(extra={}){return{position:{x:0,y:0,z:0},quaternion:{x:0,y:0,z:0,w:1},scale:{x:1,y:1,z:1},visible:true,layers:{mask:1},...extra};}
test('карта тени химического света исключает только своего носителя', async () => {
    const {createLocationShadowPass} = await load();
    const first = {visible: true}, second = {visible: true}, wall = {visible: true};
    const terrain = {castShadow: false};
    const sun = {shadow: {needsUpdate: true}};
    const his = {shadow: {portableOwner: first, needsUpdate: true}};
    const stick = {shadow: {portableOwner: second, needsUpdate: true}};
    const flashlight = {isSpotLight: true, shadow: {portableOwner: second, needsUpdate: true}};
    const draws = [];
    const renderer = {shadowMap: {enabled: true, autoUpdate: true, render(lights) {
        for (const light of lights) draws.push([light, first.visible, second.visible, wall.visible, terrain.castShadow]);
    }}};
    createLocationShadowPass(renderer, () => [first, second, wall], undefined, () => [terrain]);
    renderer.shadowMap.render([sun, his, stick, flashlight]);
    assert.deepEqual(draws, [[sun, true, true, true, false], [his, false, true, true, false],
        [stick, true, false, true, false], [flashlight, true, false, true, true]]);
    assert.equal(first.visible, true);
    assert.equal(second.visible, true);
    assert.equal(terrain.castShadow, false);
});

test('Скрытие этажа камерой сохраняет физическую тень досок вместе с перекрытием',async()=>{
    const {createLocationShadowPass}=await load(),board={visible:false,castShadow:true,userData:{physicalShadow:{visible:true,castShadow:true}}};
    const root={visible:false,userData:{physicalShadowVisible:true,floorAttachedMeshes:[board],physicalShadowMeshes:[board]}};
    const renderer={shadowMap:{render(){assert.equal(root.visible,true);assert.equal(board.visible,true);}}};
    const pass=createLocationShadowPass(renderer,()=>[root]);
    renderer.shadowMap.render();assert.equal(root.visible,false);assert.equal(board.visible,false);pass.dispose();
});

test('Тени неподвижных деталей объединяются только на время прохода и обновляются после правки', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationBuildingShadowBatches, createLocationShadowPass} = await load();
    const scene = new THREE.Scene();
    const material = new THREE.MeshStandardMaterial();
    const wall = new THREE.Mesh(new THREE.BoxGeometry(), material);
    const floor = new THREE.Mesh(new THREE.BoxGeometry(), material);
    const grille = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({alphaTest: .5}));
    const root = new THREE.Group();
    root.userData.stableSunShadow = true;
    root.add(wall, floor, grille);
    scene.add(root);
    const sources = [wall, floor, grille];
    for (const mesh of sources) mesh.castShadow = true;
    wall.receiveShadow=grille.receiveShadow=true;
    floor.position.x = 2;
    scene.updateMatrixWorld();
    let observed,fail=false;
    const renderer = {shadowMap: {enabled: true, autoUpdate: true, render() {
        observed = scene.children.find(child => child.userData.locationBuildingShadowBatch);
        assert.equal(observed.visible, true);
        assert.equal(observed.material.shadowSide, THREE.BackSide);
        assert.deepEqual(sources.map(mesh => mesh.castShadow), [false, false, true]);
        assert.deepEqual(sources.map(mesh => mesh.receiveShadow), [false, false, true]);
        assert.equal(sources.filter(mesh=>mesh.castShadow||mesh.receiveShadow).length+Number(observed.castShadow),2,
            'VSM рисует один батч и решётку без повторной отрисовки исходных стен');
        if(fail)throw Error('проверка восстановления батча');
    }}};
    const pass = createLocationShadowPass(renderer, () => [root], undefined, undefined, undefined,
        createLocationBuildingShadowBatches(THREE, scene));
    const draw = () => {
        renderer.shadowMap.render([{shadow: {needsUpdate: true}}]);
        assert.equal(observed.visible, false);
        assert.deepEqual(sources.map(mesh => mesh.castShadow), [true, true, true]);
        assert.deepEqual(sources.map(mesh => mesh.receiveShadow), [true, false, true]);
        return observed;
    };
    const initial = draw();
    assert.equal(initial.geometry.index.count, wall.geometry.index.count + floor.geometry.index.count);
    assert.equal(draw(), initial);
    floor.position.x = 3;
    scene.updateMatrixWorld();
    const moved = draw();
    assert.notEqual(moved, initial);
    assert.ok(moved.geometry.boundingSphere.center.x > initial.geometry.boundingSphere.center.x);
    fail=true;assert.throws(draw,/проверка восстановления батча/);
    assert.deepEqual(sources.map(mesh=>mesh.castShadow),[true,true,true]);
    assert.deepEqual(sources.map(mesh=>mesh.receiveShadow),[true,false,true]);
    pass.dispose();
    assert.deepEqual(scene.children, [root]);
});
async function setup(){
    const {createLocationShadowCache}=await load();
    const parent=node(),material={version:0,visible:true,opacity:1,alphaTest:0};
    const mesh=node({parent,isMesh:true,castShadow:true,geometry:{id:1,attributes:{position:{version:0},normal:{version:0}},index:{version:0},drawRange:{start:0,count:30}},material});
    const light=node({target:node(),castShadow:true,shadow:{autoUpdate:true,needsUpdate:false,mapSize:{x:2048,y:2048},camera:{left:-10,right:10,top:10,bottom:-10,near:.1,far:100}}});
    const entries=[mesh],scene={traverseVisible(fn){for(const m of entries)if(m.visible&&m.parent.visible)fn(m);}},renderer={shadowMap:{enabled:true,needsUpdate:false}};
    const cache=createLocationShadowCache(light),update=()=>{light.shadow.needsUpdate=false;cache.update(scene,renderer);return light.shadow.needsUpdate;};
    return{mesh,parent,material,light,entries,scene,renderer,cache,update};
}
test('static sunlight shadows survive camera-only frames and restore their update policy on disposal',async()=>{
    const s=await setup();assert.equal(s.light.shadow.autoUpdate,false);
    assert.equal(s.update(),true);assert.equal(s.update(),false);assert.equal(s.update(),false);
    s.cache.dispose();assert.equal(s.light.shadow.autoUpdate,true);
});
test('moving a caster or its parent, editing geometry and changing opacity update its shadow immediately',async()=>{
    const s=await setup();s.update();
    for(const mutate of [()=>s.mesh.position.x++,()=>s.parent.quaternion.y=.1,()=>s.mesh.geometry.attributes.position.version++,
        ()=>s.mesh.geometry.attributes.normal.version++,()=>s.mesh.geometry.index.version++,()=>s.material.opacity=.5,
        ()=>s.light.position.x++,()=>s.light.target.position.z++,()=>s.light.shadow.camera.right++,()=>s.renderer.shadowMap.needsUpdate=true]){
        mutate();assert.equal(s.update(),true);s.renderer.shadowMap.needsUpdate=false;assert.equal(s.update(),false);
    }
});
test('hidden, removed, replaced and instanced casters invalidate sunlight shadows',async()=>{
    const s=await setup();s.update();s.parent.visible=false;assert.equal(s.update(),true);assert.equal(s.update(),false);
    s.parent.visible=true;assert.equal(s.update(),true);assert.equal(s.update(),false);
    s.entries[0]=node({...s.mesh,geometry:{...s.mesh.geometry,id:2}});assert.equal(s.update(),true);assert.equal(s.update(),false);
    s.entries[0].instanceMatrix={version:1};assert.equal(s.update(),true);s.entries[0].instanceMatrix.version++;assert.equal(s.update(),true);
    s.entries.length=0;assert.equal(s.update(),true);assert.equal(s.update(),false);
});
test('animated skin, morphs and custom depth materials retain per-frame shadow updates',async()=>{
    for(const props of [{isSkinnedMesh:true},{morphTargetInfluences:[0]},{customDepthMaterial:{}}]){
        const s=await setup();Object.assign(s.mesh,props);assert.equal(s.update(),true);assert.equal(s.update(),true);
    }
});
test('Дыхание персонажа и движения головы вороны сохраняют кэш тени',async()=>{
    const s=await setup();
    s.mesh.userData={staticIdleShadow:true};
    s.mesh.morphTargetInfluences=[0];
    assert.equal(s.update(),true);
    s.mesh.morphTargetInfluences[0]=.8;
    assert.equal(s.update(),false);
    s.parent.position.x++;
    assert.equal(s.update(),true);
});
test('Тень скелета обновляется при смене позы и сохраняется между обновлениями',async()=>{
    const s=await setup();
    s.mesh.isSkinnedMesh=true;
    s.mesh.userData={staticIdleShadow:true};
    s.parent.userData={shadowPoseRevision:1};
    assert.equal(s.update(),true);
    assert.equal(s.update(),false);
    s.parent.userData.shadowPoseRevision++;
    assert.equal(s.update(),true);
    assert.equal(s.update(),false);
});
test('Общий материал проверяется один раз за кадр, а его изменение обновляет тень',async()=>{
    const s=await setup();let reads=0,alphaTest=0;
    Object.defineProperty(s.material,'alphaTest',{get(){reads++;return alphaTest;}});
    s.entries.push(node({...s.mesh,parent:s.parent,material:s.material}));
    assert.equal(s.update(),true);assert.equal(reads,1);
    assert.equal(s.update(),false);assert.equal(reads,2);
    alphaTest=.5;assert.equal(s.update(),true);assert.equal(reads,3);
    assert.equal(s.update(),false);
});
test('Два прохода прозрачного шлема не сбрасывают кэш солнечной тени',async()=>{
    const s=await setup();
    Object.assign(s.material,{transparent:true,side:2,alphaMap:{version:0}});
    assert.equal(s.update(),true);
    s.material.version+=2;
    assert.equal(s.update(),false);
    s.material.shadowSide=1;
    assert.equal(s.update(),true);
    s.material.alphaMap={version:0};
    assert.equal(s.update(),true);
    s.material.alphaMap.version++;
    assert.equal(s.update(),true);
    assert.equal(s.update(),false);
});
test('Новая деталь персонажа наследует тень покоя и обновляет её при движении и смене позы', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationShadowCache} = await load();
    const scene = new THREE.Scene(), rig = new THREE.Group(), gear = new THREE.Group(), sun = new THREE.DirectionalLight();
    const avatar = new THREE.SkinnedMesh();
    const bone = new THREE.Bone();
    const mount = new THREE.Group();
    const pouch = new THREE.Mesh();
    avatar.castShadow = true;
    pouch.castShadow = true;
    rig.userData.shadowPoseRevision = 0;
    rig.add(gear,bone);
    gear.add(avatar);
    bone.add(mount);
    mount.add(pouch);
    scene.add(rig, sun, sun.target);
    const renderer = {shadowMap: {enabled: true, needsUpdate: false}};
    const cache = createLocationShadowCache(sun);
    function update() {
        sun.shadow.needsUpdate = false;
        scene.updateMatrixWorld();
        cache.update(scene, renderer, true);
        return sun.shadow.needsUpdate;
    }
    assert.equal(update(), true);
    assert.equal(update(), false);
    bone.rotation.z = .03;
    assert.equal(update(), false);
    mount.position.x = .1;
    assert.equal(update(), true);
    assert.equal(update(), false);
    rig.position.x = 1;
    assert.equal(update(), true);
    assert.equal(update(), false);
    rig.userData.shadowPoseRevision++;
    assert.equal(update(), true);
    assert.equal(update(), false);
    cache.dispose();
});

test('Проверка кэша использует физическую форму скрытого этажа без изменения сцены', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationShadowCache} = await load();
    const scene = new THREE.Scene(), floor = new THREE.Group(), sun = new THREE.DirectionalLight();
    const roof = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    floor.add(roof);
    scene.add(floor, sun, sun.target);
    floor.userData.physicalShadowVisible = true;
    roof.userData.physicalShadow = {visible: true, castShadow: true, opacity: 1, side: THREE.FrontSide};
    const renderer = {shadowMap: {enabled: true}};
    const cache = createLocationShadowCache(sun);
    function update() {
        sun.shadow.needsUpdate = false;
        scene.updateMatrixWorld();
        cache.update(scene, renderer, true);
        return sun.shadow.needsUpdate;
    }
    assert.equal(update(), true);
    floor.visible = false;
    roof.visible = false;
    roof.material.opacity = 0;
    assert.equal(update(), false);
    assert.equal(floor.visible, false);
    assert.equal(roof.material.opacity, 0);
    floor.position.x = 1;
    assert.equal(update(), true);
    floor.userData.physicalShadowVisible = false;
    assert.equal(update(), true);
    assert.equal(update(), false);
    cache.dispose();
});

test('Разрез здания сохраняет готовые буферы скрытого этажа', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationRenderBatches} = await import('../app/static/js/locationRenderBatches.js');
    const scene = new THREE.Scene(), material = new THREE.MeshStandardMaterial();
    const geometry = new THREE.BoxGeometry();
    const floors = [0, 0, 1, 1];
    const roots = floors.map((level, index) => {
        const root = new THREE.Group();
        const mesh = new THREE.Mesh(geometry, material);
        root.userData.level = level;
        root.position.x = index;
        root.add(mesh);
        scene.add(root);
        return root;
    });
    let cutAway = false;
    const batches = createLocationRenderBatches(THREE, scene, () => roots,
        root => String(root.userData.level), root => cutAway && root.userData.level === 1);
    const renderMeshes = () => scene.children.filter(node => node.userData.locationRenderBatch);
    batches.prepare();
    const originalBatches = renderMeshes();
    assert.equal(originalBatches.length, 2);
    batches.restore();
    cutAway = true;
    roots.slice(2).forEach(root => { root.visible = false; });
    for (let i = 0; i < 2; i++) {
        batches.prepare();
        assert.deepEqual(renderMeshes(), originalBatches);
        assert.equal(renderMeshes().filter(batch => batch.visible).length, 1);
        batches.restore();
    }
    cutAway = false;
    roots.slice(2).forEach(root => { root.visible = true; });
    batches.prepare();
    assert.deepEqual(renderMeshes(), originalBatches);
    assert.ok(renderMeshes().every(batch => batch.visible));
    batches.dispose();
});

test('Материал соседних групп освобождается после удаления последней группы', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationRenderBatches} = await import('../app/static/js/locationRenderBatches.js');
    const scene = new THREE.Scene(), material = new THREE.MeshStandardMaterial();
    const geometry = new THREE.BoxGeometry();
    const roots = [0, 1, 130, 131].map(x => {
        const root = new THREE.Group();
        root.position.x = x;
        root.add(new THREE.Mesh(geometry, material));
        scene.add(root);
        return root;
    });
    const batches = createLocationRenderBatches(THREE, scene, () => roots);
    batches.prepare();
    const meshes = scene.children.filter(node => node.userData.locationRenderBatch);
    assert.equal(meshes.length, 2);
    assert.equal(meshes[0].material, meshes[1].material);
    let disposed = 0;
    meshes[0].material.addEventListener('dispose', () => disposed++);
    batches.restore();
    scene.remove(...roots.splice(0, 2));
    batches.prepare();
    assert.equal(disposed, 0);
    batches.dispose();
    assert.equal(disposed, 1);
    geometry.dispose();
    material.dispose();
});

test('Неподвижные детали пропускают обход, а разрез, движение и перекраска обновляют их отрисовку', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {cacheLocationSolidTransforms, createLocationRenderBatches} = await import('../app/static/js/locationRenderBatches.js');
    const scene = new THREE.Scene(), geometry = new THREE.BoxGeometry();
    const roots = [0, 1].map(x => {
        const root = new THREE.Group(), part = new THREE.Group();
        root.position.x = x;
        root.add(part);
        part.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial()));
        cacheLocationSolidTransforms(root);
        root.userData.cacheRenderInputs = true;
        scene.add(root);
        return root;
    });
    let traversals = 0;
    for (const root of roots) {
        const traverseVisible = root.traverseVisible.bind(root);
        root.traverseVisible = visit => { traversals++; traverseVisible(visit); };
    }
    let cutting = false;
    const batches = createLocationRenderBatches(THREE, scene, () => roots, () => '1', () => cutting);
    const rendered = () => scene.children.find(node => node.userData.locationRenderBatch && node.visible);
    const mesh = roots[1].children[0].children[0];
    const original = mesh.material;
    const faded = original.clone();
    faded.transparent = true;
    faded.opacity = 0.5;
    try {
        batches.prepare();
        const first = rendered();
        assert.ok(first);
        batches.restore();
        batches.prepare();
        assert.equal(traversals, 2);
        assert.equal(rendered(), first);
        batches.restore();

        cutting = true;
        mesh.material = faded;
        batches.prepare(false, new Set([roots[1]]));
        assert.equal(rendered(), undefined);
        assert.equal(mesh.visible, true);
        batches.restore();
        cutting = false;
        mesh.material = original;
        batches.prepare();
        assert.equal(rendered(), first);
        assert.equal(traversals, 2, 'выход из разреза использует готовую геометрию');
        batches.restore();

        roots[1].position.x = 3;
        batches.prepare();
        const moved = rendered();
        assert.notEqual(moved, first);
        moved.geometry.computeBoundingBox();
        assert.equal(moved.geometry.boundingBox.max.x, 3.5);
        batches.restore();
        original.color.setRGB(0.5, 0.5, 0.5);
        batches.invalidateStaticInputs();
        batches.prepare();
        const recolored = rendered();
        assert.notEqual(recolored, moved);
        const color = recolored.geometry.getAttribute('color');
        assert.equal(color.getX(color.count - 1), 0.5);
        batches.restore();

        scene.remove(roots[1]);
        batches.prepare();
        assert.equal(rendered(), undefined);
    } finally {
        batches.dispose();
        faded.dispose();
        roots.forEach(root => root.children[0].children[0].material.dispose());
        geometry.dispose();
    }
});

test('Объединение сохраняет индексы и временно скрывает корень сплошной детали', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {cacheLocationSolidTransforms, createLocationRenderBatches} = await import('../app/static/js/locationRenderBatches.js');
    const scene = new THREE.Scene(), material = new THREE.MeshStandardMaterial();
    const indexed = new THREE.BoxGeometry(), unindexed = indexed.toNonIndexed();
    const roots = [indexed, unindexed].map((geometry, i) => {
        const root = new THREE.Group();
        root.position.x = i * 2;
        root.add(new THREE.Mesh(geometry, material));
        cacheLocationSolidTransforms(root);
        scene.add(root);
        return root;
    });
    const batches = createLocationRenderBatches(THREE, scene, () => roots);
    batches.prepare();
    const {geometry} = scene.children.find(node => node.userData.locationRenderBatch);
    assert.equal(geometry.attributes.position.count, 24 + 36);
    assert.equal(geometry.index.count, 72);
    assert.deepEqual([...geometry.index.array.slice(36, 39)], [24, 25, 26]);
    assert.ok(roots.every(root => !root.visible && root.children[0].visible));
    batches.withOriginals(() => assert.ok(roots.every(root => root.visible)));
    assert.ok(roots.every(root => !root.visible));
    batches.restore();
    assert.ok(roots.every(root => root.visible));
    batches.dispose();
    indexed.dispose();
    unindexed.dispose();
    material.dispose();
});

test('Скрытая мебель исключается из общего буфера только для видимого кадра', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationRenderBatches} = await import('../app/static/js/locationRenderBatches.js');
    const scene = new THREE.Scene(), material = new THREE.MeshStandardMaterial();
    const geometry = new THREE.BoxGeometry();
    const roots = [0, 1].map(x => {
        const root = new THREE.Group();
        root.position.x = x;
        root.userData.occlusionProp = true;
        root.add(new THREE.Mesh(geometry, material));
        scene.add(root);
        return root;
    });
    const batches = createLocationRenderBatches(THREE, scene, () => roots);
    batches.prepare();
    const batch = scene.children.find(node => node.userData.locationRenderBatch);
    const saved = batch.geometry.index.array.slice();
    const hidden = new Set([roots[0]]);
    batches.withOccludedProps(hidden, () => {
        assert.equal(batch.geometry.drawRange.count, 36);
        assert.deepEqual(batch.geometry.index.array.slice(0, 36), saved.slice(36));
        assert.equal(roots[0].visible, false);
        batches.withOriginals(() => assert.ok(roots.every(root => root.visible && root.children[0].visible)));
        assert.equal(roots[0].visible, false);
    });
    const uploadVersion = batch.geometry.index.version;
    batches.withOccludedProps(hidden, () => assert.equal(batch.geometry.index.version, uploadVersion));
    batches.clearOccludedIndices();
    assert.deepEqual(batch.geometry.index.array, saved);
    assert.equal(batch.geometry.drawRange.count, Infinity);
    batches.dispose();
});

test('При смене подлокации буферы экземпляров и карты теней освобождаются один раз', () => {
    const source = read('locationScene.js');
    const start = source.indexOf('function disposeObject(');
    const end = source.indexOf('function getPointerWorldPoint(', start);
    const scene = {children: [], remove(root) { this.children.splice(this.children.indexOf(root), 1); }};
    const released = [];
    const release = name => () => released.push(name);
    const context = vm.createContext({scene, perchedCrowIdles: new Map(), releaseLocationModel() {},
        releaseLocationPbrMaterial() {}, isSharedLocationModelGeometry: () => false});
    vm.runInContext(source.slice(start, end), context);

    for (let cycle = 0; cycle < 12; cycle++) {
        const sun = {isLight: true, shadow: {dispose: release('sun-shadow')}};
        const instance = {isInstancedMesh: true, dispose: release('instance-buffers'),
            geometry: {dispose: release('geometry')}, material: {dispose: release('material')}};
        const nestedLamp = {isLight: true, shadow: {dispose: release('lamp-shadow')}};
        scene.children.push(sun, {children: [{children: [instance, nestedLamp]}]});
        context.disposeSceneObjects(root => root === sun);
        assert.deepEqual(scene.children, [sun]);
        context.disposeSceneObjects();
        context.disposeSceneObjects();
        assert.deepEqual(scene.children, []);
        assert.deepEqual(released.splice(0), ['instance-buffers', 'geometry', 'material', 'lamp-shadow', 'sun-shadow']);
    }
});

test('camera movement does not rebuild terrain clipping and geometry, while storey and object changes do',()=>{
    const source=read('locationScene.js'),start=source.indexOf('function updateRoofVisibility(');
    const fn=source.slice(start,source.indexOf('\n}',start)+2);
    let clipping=0,reads=0,views=new Map();
    const mesh={position:{y:3.4},userData:{locationObject:{type:'roof',properties:{}}},traverse:cb=>cb({isMesh:true,material:{}})};
    const ctx=vm.createContext({camera:{position:{x:0,y:25,z:0,distanceTo:()=>25}},controls:{target:{x:0,y:0,z:0}},
        currentLocationData:{objects:[],tiles_data:[]},locationBuildingViewsDirty:false,getLocationBuildingViews:()=>views,
        updateStoreyTerrainVisibility:()=>clipping++,locationViewLevel:0,editMode:false,locationRoofMode:'auto',firstPersonView:null,
        locationObjectMeshes:[mesh],roofMeshes:[],structurePose:()=>{reads++;return{height:.1};},
        structureLevel:()=>0,structureBuildingId:()=>null,roofOpacityForCamera:()=>1,locationObjectPickCache:{},
        applyFogOfWar(){},applyLocationFloorVisibility(){},updateLocationLampFixtureFloors(){},lampRenderSources:[]});
    vm.runInContext(fn,ctx);ctx.updateRoofVisibility();assert.equal(clipping,1);assert.equal(reads,1);
    ctx.updateRoofVisibility();assert.equal(clipping,1);assert.equal(reads,1);
    ctx.camera.position.x++;ctx.updateRoofVisibility();assert.equal(clipping,1);assert.equal(reads,1);
    ctx.locationViewLevel=1;ctx.updateRoofVisibility();assert.equal(clipping,2);assert.equal(reads,1);
    views=new Map();ctx.updateRoofVisibility();assert.equal(clipping,3);assert.equal(reads,2);
    ctx.updateRoofVisibility.lastState=null;ctx.updateRoofVisibility();assert.equal(clipping,4);assert.equal(reads,3);
});
