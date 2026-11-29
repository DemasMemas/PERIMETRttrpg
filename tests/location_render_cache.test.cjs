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
    assert.equal(update(2),false,'повторный полный обход той же позы не перерисовывает карту');
    assert.equal(update(2),false);
    meshes[0].visible=false;
    assert.equal(update(3),true,'изменившийся состав позы обновляет карту');
    assert.equal(update(3),false);
    rig.userData.shadowPoseRevision++;
    meshes[0].visible=true;
    meshes[1].visible=false;
    assert.equal(update(3),true,'замена детали при том же их количестве обновляет карту');
    assert.equal(update(3),false);
    human.position.x=4;
    assert.equal(update(3),true,'перемещение всего персонажа не использует старую тень');
    assert.equal(update(3),false);
    material.side=THREE.DoubleSide;
    assert.equal(update(4),true,'событие сцены инвалидирует изменённый материал');
    assert.equal(update(4),false);
    human.visible=false;assert.equal(update(4),true);
    human.visible=true;assert.equal(update(4),true,'возврат FOV проверяет заново');
    assert.equal(update(4),false);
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
        'groundCache','vegetationColors','isFireObject','isElectricFixture','cacheLocationSolidTransforms',
        'invalidateStaticShadowPlacement','locationRenderBatches',source.slice(start,end));
    const scene = new THREE.Scene(), sun = new THREE.DirectionalLight();
    scene.matrixAutoUpdate = false;
    scene.add(sun,sun.target);
    const cache = createLocationShadowCache(sun, {scene});
    const renderer = {shadowMap:{enabled:true,needsUpdate:false}};
    const create = (type,properties={},preview=false) => {
        const root = new THREE.Group();
        root.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
        if(type === 'window') root.add(new THREE.Mesh(new THREE.BoxGeometry(),
            new THREE.MeshStandardMaterial({transparent:true,opacity:0.4})));
        configure(root,{type},null,properties,preview,false,false,false,false,()=>false,()=>false,cacheLocationSolidTransforms,
            item => cache.invalidateStatic(item, 'перемещение'),null);
        return root;
    };
    const update = () => {
        scene.updateMatrixWorld();
        cache.update(scene,renderer,true);
        const updated = sun.shadow.needsUpdate;
        sun.shadow.needsUpdate = false;
        return updated;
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
    const previousCenter = initial.geometry.boundingSphere.center.x;
    const shadowPosition = initial.geometry.attributes.position;
    const wallLength = wall.geometry.attributes.position.array.length;
    const previousFloorX = shadowPosition.array[wallLength];
    floor.position.x = 3;
    scene.updateMatrixWorld();
    const moved = draw();
    assert.equal(moved, initial);
    assert.equal(shadowPosition.array[wallLength],previousFloorX+1);
    assert.ok(moved.geometry.boundingSphere.center.x > previousCenter);
    shadowPosition.clearUpdateRanges();
    floor.userData.locationDoorPanel = true;
    const position = moved.geometry.attributes.position;
    const wallCoordinates = position.array.slice(0, wall.geometry.attributes.position.array.length);
    floor.rotation.y = Math.PI / 2;
    scene.updateMatrixWorld();
    assert.equal(draw(), moved, 'поворот полотна обновляет только его участок общей тени');
    assert.deepEqual(position.array.slice(0, wallCoordinates.length), wallCoordinates);
    assert.deepEqual(position.updateRanges, [{start: wallCoordinates.length, count: floor.geometry.attributes.position.array.length}]);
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

test('События архитектуры и движение персонажа обновляют карту в том же кадре', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationShadowCache} = await load();
    const scene = new THREE.Scene(), sun = new THREE.DirectionalLight();
    const renderer = {shadowMap: {enabled: true}};
    const material = new THREE.MeshStandardMaterial();
    const cube = new THREE.BoxGeometry(), remnant = new THREE.BoxGeometry(.3, 1, 1);
    function add(name, isStatic, geometry = cube) {
        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = name;
        mesh.castShadow = true;
        mesh.userData.eventStaticSunShadow = isStatic;
        scene.add(mesh);
        return mesh;
    }
    const wall = add('Стена', true), person = add('Персонаж', false);
    const cache = createLocationShadowCache(sun, {scene});
    function update(expected) {
        scene.updateMatrixWorld();
        cache.update(scene, renderer, true, true);
        assert.equal(sun.shadow.needsUpdate, expected);
        sun.shadow.needsUpdate = false;
    }
    try {
        update(true);
        update(false);
        assert.equal(cache.debugStats.eventStaticRoots, 1);
        assert.equal(cache.debugStats.nodes, 1);

        scene.remove(wall);
        const damaged = add('Стена с проломом', true, remnant);
        update(true);
        assert.ok(cache.debugInfo.includes('удаление: Стена'));
        update(false);
        person.position.x = 3;
        update(true);
        update(false);
        damaged.userData.physicalShadowVisible = false;
        cache.invalidateStatic(damaged, 'видимость');
        update(true);
        update(false);
    } finally {
        cache.dispose();
        cube.dispose(); remnant.dispose(); material.dispose();
    }
    assert.equal(sun.shadow.autoUpdate, true);
    add('Объект после закрытия сцены', true);
    assert.equal(sun.shadow.needsUpdate, false);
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
        if (index === 2) {
            root.userData.floorAttachedMeshes = [mesh];
            mesh.userData.physicalShadow = {visible:true};
        } else root.userData.cacheRenderInputs = true;
        root.position.x = index;
        root.add(mesh);
        scene.add(root);
        return root;
    });
    const batches = createLocationRenderBatches(THREE, scene, () => roots, root => String(root.userData.level));
    const renderMeshes = () => scene.children.filter(node => node.userData.locationRenderBatch);
    roots.slice(2).forEach(root => { root.visible = false; });
    roots[2].children[0].visible = false;
    batches.prepare();
    const originalBatches = renderMeshes();
    assert.equal(originalBatches.length, 2);
    assert.equal(renderMeshes().filter(batch => batch.visible).length,1);
    batches.restore();
    roots.slice(2).forEach(root => { root.visible = true; });
    roots[2].children[0].visible = true;
    assert.equal(batches.prepare(false,new Set(roots.slice(2))),undefined);
    assert.deepEqual(renderMeshes(), originalBatches);
    assert.equal(renderMeshes().filter(batch=>batch.visible).length,1);
    batches.restore();
    assert.equal(batches.prepare(),undefined);
    assert.deepEqual(renderMeshes(), originalBatches);
    assert.ok(renderMeshes().every(batch => batch.visible));
    batches.dispose();
});

test('Дальний интерьер отсекается только под целой непрозрачной кровлей', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationBuildingLod} = await import('../app/static/js/locationBuildingLod.js');
    const material = new THREE.MeshStandardMaterial(), lod = createLocationBuildingLod(THREE);
    const camera = new THREE.PerspectiveCamera();
    const dimensions = {width:4,height:.15,depth:8};
    const left = new THREE.Group(), right = new THREE.Group();
    const interior = new THREE.Mesh(new THREE.BoxGeometry(),material);
    const body = {x:0,z:0,width:8,depth:8};
    for (const [root,x] of [[left,2],[right,6]]) {
        root.position.set(x,3,4);
        root.add(new THREE.Mesh(new THREE.BoxGeometry(4,.15,8),material));
        root.userData = {pickRoofOpacity:1,locationObject:{type:'roof',properties:{building_id:'house',dimensions,
            roof_section:{owner:0,bodies:[body],origin:[x,4],bounds:[[-2,-4],[2,-4],[2,4],[-2,4]],nativeSize:dimensions}}}};
    }
    interior.position.set(4,1,4);
    interior.userData = {buildingInteriorLod:true,locationObject:{type:'chair',properties:{building_id:'house'}}};
    const roots = [left,right,interior];
    function frame(x,y,z,version) {
        camera.position.set(x,y,z);
        camera.updateMatrixWorld();
        let result;
        for (let i=0;i<5;i++) result=lod.prepare(camera,roots,version,0);
        return result;
    }
    const above = frame(4,55,4,1);
    assert.ok(above.has(interior));
    assert.equal(interior.visible,true,'геометрия доступна остальным проходам');
    assert.ok(!frame(4,2,55,1).has(interior),'вид сбоку в проём');
    assert.equal(frame(4,55,4,1),above,'результат сохраняется при возврате в ту же ячейку');
    frame(4,2,55,1);
    interior.visible = false;
    assert.ok(!frame(4,55,4,1).has(interior),'изменение видимости не переиспользует прежний набор');
    interior.visible = true;
    assert.ok(!frame(4,12,4,1).has(interior),'у камеры рядом сохраняются детали');
    left.userData.pickRoofOpacity = .5;
    assert.ok(!frame(4,55,4,1).has(interior),'прозрачный разрез');
    left.userData.pickRoofOpacity = 1;
    left.userData.locationObject.properties.roof_section.openings = [{body:0,points:[[-1,-1],[1,-1],[1,1]]}];
    assert.ok(!frame(4,55,4,2).has(interior),'провал в крыше исключает секцию');
    const slab = new THREE.Group();
    slab.position.set(4,2.5,4);
    slab.add(new THREE.Mesh(new THREE.BoxGeometry(7,.1,7),material));
    slab.updateMatrixWorld();
    slab.userData = {buildingInteriorLod:true,locationObject:{type:'floor',properties:{building_id:'house',level:1}},
        occlusionSolidParts:[new THREE.Box3(new THREE.Vector3(-3.5,-.05,-3.5),new THREE.Vector3(3.5,.05,3.5))]};
    roots.push(slab);
    assert.ok(frame(4,55,4,3).has(interior),'межэтажная плита закрывает нижний этаж под проломом кровли');
    slab.visible = false;
    assert.ok(!frame(4,55,4,3).has(interior),'скрытая плита не закрывает комнату');
    slab.children[0].geometry.dispose();
    left.children[0].geometry.dispose();
    right.children[0].geometry.dispose();
    interior.geometry.dispose();
    material.dispose();
});

test('На дальнем этаже остаются видимые через проём объекты, остальной интерьер отсекается', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationBuildingLod} = await import('../app/static/js/locationBuildingLod.js');
    const scene = new THREE.Scene(), material = new THREE.MeshStandardMaterial();
    const camera = new THREE.PerspectiveCamera();
    const lod = createLocationBuildingLod(THREE);
    const single = createLocationBuildingLod(THREE,{usePlaneIndex:false});
    function part(type, position, size) {
        const root = new THREE.Group();
        const geometry = new THREE.BoxGeometry(...size);
        geometry.computeBoundingBox();
        root.add(new THREE.Mesh(geometry,material));
        root.position.set(...position);
        root.userData = {locationObject:{type,properties:{building_id:'house',level:type==='floor'?1:0}},
            buildingInteriorLod:type!=='wall',occlusionSolidParts:[geometry.boundingBox]};
        scene.add(root);
        return root;
    }
    const visible = part('chair',[0,0,-4],[.4,.4,.4]);
    const hidden = part('chair',[4,0,-4],[.4,.4,.4]);
    const farWindow = part('window',[4,0,-4],[.8,1,.2]);
    const visibleWindow = part('window',[0,0,-4],[.8,1,.2]);
    for (const window of [farWindow,visibleWindow]) {
        window.userData.buildingInteriorLod = false;
        window.userData.windowLod = true;
    }
    const peers = [[4.5,0,-3.5],[5.25,0,-3.75],[5.5,0,-3]].map(position=>part('chair',position,[.4,.4,.4]));
    const left = part('wall',[-5,0,0],[8,6,.2]);
    const right = part('wall',[5,0,0],[8,6,.2]);
    const slabLeft = part('floor',[-5,3,-4],[8,.2,8]);
    const slabRight = part('floor',[5,3,-4],[8,.2,8]);
    scene.updateMatrixWorld();
    function frame(position, roots, revision, fadedRoots) {
        camera.position.set(...position);
        camera.updateMatrixWorld();
        let result;
        for (let i=0;i<10;i++) result = lod.prepare(camera,roots,revision,0,fadedRoots);
        let reference;
        for (let i=0;i<10;i++) reference = single.prepare(camera,roots,revision,0,fadedRoots);
        assert.deepEqual(result,reference,'отбор плоскостей сохраняет набор предметов за укрытием');
        return result;
    }
    const walls = [visible,hidden,farWindow,visibleWindow,...peers,left,right];
    assert.ok(frame([0,0,49],walls,1).has(hidden));
    assert.ok(frame([0,0,49],walls,1).has(farWindow));
    assert.ok(!frame([0,0,49],walls,1).has(visibleWindow),'окно, видимое через проём, сохраняется');
    assert.ok(!frame([0,0,49],walls,1).has(visible),'видимость через окно');
    assert.ok(!frame([0,0,49],walls,1,new Set([right])).has(hidden),'стена в разрезе пропускает взгляд');
    assert.ok(!frame([0,0,49],walls,1,new Set([right])).has(farWindow));
    assert.ok(!frame([0,0,8],walls,1).has(hidden),'вблизи доступны все детали');
    frame([0,0,-49],walls,1);
    frame([49,0,0],walls,1);
    const slabs = [visible,hidden,...peers,slabLeft,slabRight];
    assert.ok(frame([0,49,-4],slabs,2).has(hidden));
    assert.ok(!frame([0,49,-4],slabs,2).has(visible),'видимость через пролом перекрытия');
    frame([0,-49,-4],slabs,2);
    scene.traverse(node=>node.geometry?.dispose());
    material.dispose();
});

test('Общий меш разных этажей читает освещение своего этажа для каждой детали', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationRenderBatches} = await import('../app/static/js/locationRenderBatches.js');
    const {applyDirectionalLightFieldMaterial} = await import('../app/static/js/locationDirectionalLightFieldPrototype.js');
    const scene = new THREE.Scene(), geometry = new THREE.BoxGeometry(), texture = new THREE.Texture();
    const field = {levels:[{id:0,y:0},{id:2,y:5.6}],hasLight:{value:true}};
    const meshes = field.levels.map(({id,y})=>{
        const material = new THREE.MeshStandardMaterial();
        applyDirectionalLightFieldMaterial(material,texture,field,id);
        const mesh = new THREE.Mesh(geometry,material);
        mesh.position.y = y;
        scene.add(mesh);
        return mesh;
    });
    const batches = createLocationRenderBatches(THREE,scene,()=>meshes,undefined,{sharedStoreyLight:true});
    try {
        assert.equal(batches.prepare(),1);
        const batch = scene.children.find(mesh=>mesh.userData.locationRenderBatch);
        assert.equal(batch.material.defines.LOCATION_BATCHED_DIRECTIONAL_FIELD,'');
        const layers = batch.geometry.getAttribute('locationDirectionalFieldLayer');
        assert.equal(layers.getX(0),0);
        assert.equal(layers.getX(geometry.attributes.position.count),1);
        assert.ok(Math.abs(layers.getY(geometry.attributes.position.count)-5.6)<1e-6);
        const shader = {uniforms:{},vertexShader:'#include <common>\n#include <project_vertex>',
            fragmentShader:'#include <common>\n#include <lights_fragment_end>'};
        batch.material.onBeforeCompile(shader);
        assert.match(shader.fragmentShader,/directionalFieldRead[\s\S]*DIRECTIONAL_FIELD_LEVEL/);
        assert.match(shader.vertexShader,/vDirectionalFieldLayer = locationDirectionalFieldLayer/);
    } finally {
        batches.dispose();
        for (const mesh of meshes) mesh.material.dispose();
        geometry.dispose();
        texture.dispose();
    }
});

test('Объединение сколов сохраняет альфу вершин и отсечение пола', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationRenderBatches} = await import('../app/static/js/locationRenderBatches.js');
    const scene = new THREE.Scene();
    const material = new THREE.MeshStandardMaterial({transparent:true,forceSinglePass:true,vertexColors:true,depthWrite:false});
    const geometry = new THREE.PlaneGeometry().toNonIndexed();
    geometry.setAttribute('color',new THREE.Float32BufferAttribute(
        Array.from({length:geometry.attributes.position.count},()=>[1,.5,0,.25]).flat(),4));
    const roots = [0,1,2].map(index=>{
        const root = new THREE.Group();
        const mark = new THREE.Mesh(geometry,material);
        mark.userData.surfaceMarks = true;
        root.userData.buildingInteriorLod = true;
        root.position.y = index*3;
        root.add(mark);
        scene.add(root);
        return root;
    });
    const batches = createLocationRenderBatches(THREE,scene,()=>roots);
    try {
        assert.equal(batches.prepare(),1);
        const batch = scene.children.find(mesh=>mesh.userData.locationFloorMarksBatch);
        assert.equal(batch.material.transparent,true);
        assert.equal(batch.material.depthWrite,false);
        assert.equal(batch.geometry.attributes.color.getW(0),.25);
        batches.withOccludedProps(new Set([roots[1]]),()=>{
            assert.equal(batch.geometry.drawRange.count,2*geometry.attributes.position.count);
        });
        batches.withOriginals(()=>assert.ok(roots.every(root=>root.children[0].visible)));
    } finally {
        batches.dispose();
        geometry.dispose();
        material.dispose();
    }
});

test('Скрытый материал пустого проёма сохраняет пересечение луча', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const proxy = new THREE.Mesh(new THREE.BoxGeometry(1,2,.2),new THREE.MeshBasicMaterial({visible:false}));
    const ray = new THREE.Raycaster(new THREE.Vector3(0,0,2), new THREE.Vector3(0,0,-1));
    assert.ok(ray.intersectObject(proxy).length > 0);
    proxy.geometry.dispose();
    proxy.material.dispose();
});

test('Дальняя кровля переключает готовый буфер и возвращает исходный вблизи', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationRenderBatches} = await import('../app/static/js/locationRenderBatches.js');
    const material = new THREE.MeshStandardMaterial(), scene = new THREE.Scene();
    const geometry = new THREE.BoxGeometry(1,1,1,8,4,8), proxy = new THREE.BoxGeometry();
    const roots = [0,1,2].map(x=>{
        const mesh = new THREE.Mesh(geometry,material);
        mesh.locationRoofLod = proxy;
        mesh.position.x = x;
        mesh.userData.cacheRenderInputs = true;
        scene.add(mesh);
        return mesh;
    });
    const camera = new THREE.PerspectiveCamera(), batches = createLocationRenderBatches(THREE,scene,()=>roots);
    batches.prepare();
    const batch = scene.children.find(object=>object.userData.locationRenderBatch);
    const near = batch.geometry;
    camera.position.z = 100;
    batches.withCameraCulling(camera,()=>{
        assert.equal(batch.geometry.index.count,proxy.index.count*3);
        assert.equal(batches.cameraStats.roofs,3);
        batches.withOriginals(()=>assert.ok(roots.every(root=>root.geometry===geometry && root.visible)));
    },true,true);
    camera.position.z = 20;
    batches.withCameraCulling(camera,()=>assert.equal(batch.geometry,near),true,true);
    assert.equal(batches.cameraStats.roofs,0);
    batches.dispose();
    proxy.dispose(); geometry.dispose(); material.dispose();
});

test('Камера отсекает отдельные участки общего буфера и сохраняет исходные меши для тени', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationRenderBatches} = await import('../app/static/js/locationRenderBatches.js');
    const scene = new THREE.Scene(), material = new THREE.MeshStandardMaterial();
    const geometry = new THREE.BoxGeometry();
    const roots = Array.from({length: 8}, (_, index) => {
        const root = new THREE.Group();
        root.position.set(index < 4 ? 1 + index : 48 + index, 0, 1);
        root.add(new THREE.Mesh(geometry, material));
        scene.add(root);
        return root;
    });
    const camera = new THREE.PerspectiveCamera(45, 1, .1, 100);
    const batches = createLocationRenderBatches(THREE, scene, () => roots);
    try {
        batches.prepare();
        const mesh = scene.children.find(object => object.userData.locationRenderBatch);
        const count = geometry.index.count;
        const version = mesh.geometry.index.version;
        camera.position.set(2, 2, 10);
        camera.lookAt(2, 0, 1);
        batches.withCameraCulling(camera, () => {
            assert.equal(mesh.geometry.drawRange.count, 4 * count);
            assert.equal(mesh.geometry.index.getX(0), 0);
            assert.equal(batches.cameraStats.sections, 1);
            batches.withOriginals(() => assert.ok(roots.every(root => root.children[0].visible)));
        });
        camera.position.x = 53;
        camera.lookAt(53, 0, 1);
        batches.withCameraCulling(camera, () => {
            assert.equal(mesh.geometry.drawRange.count, 4 * count);
            assert.equal(mesh.geometry.index.getX(mesh.geometry.drawRange.start), 4 * geometry.attributes.position.count);
            assert.equal(mesh.geometry.index.version, version);
        });
        camera.lookAt(53, 2, 100);
        batches.withCameraCulling(camera, () => {
            assert.equal(mesh.visible, false);
            assert.equal(batches.cameraStats.groups, 1);
        });
        assert.equal(mesh.visible, true);
        batches.clearCameraCulling();
        assert.equal(mesh.geometry.drawRange.count, Infinity);
        assert.equal(mesh.geometry.index.getX(0), 0);
    } finally {
        batches.dispose();
        geometry.dispose();
        material.dispose();
    }
});

test('Общий буфер этажа сохраняет цвет деталей и исключает только разрезанное здание', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationRenderBatches} = await import('../app/static/js/locationRenderBatches.js');
    const scene = new THREE.Scene();
    const first = new THREE.BoxGeometry().toNonIndexed(), second = first.clone();
    first.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(first.attributes.position.count * 3).fill(.5), 3));
    const painted = new THREE.MeshStandardMaterial({vertexColors: true});
    const plain = new THREE.MeshStandardMaterial();
    plain.needsUpdate = true;
    const roots = [first, second, second].map((geometry, i) => {
        const root = new THREE.Group();
        root.position.x = i * 2;
        root.add(new THREE.Mesh(geometry, i ? plain : painted));
        scene.add(root);
        return root;
    });
    const [a, b] = roots;
    a.userData.cacheRenderInputs = true;
    b.userData.occlusionProp = true;
    const batches = createLocationRenderBatches(THREE, scene, () => roots, () => '1');
    try {
        assert.equal(batches.prepare(), 1);
        const rendered = scene.children.find(mesh => mesh.userData.locationRenderBatch);
        const geometry = rendered.geometry, count = first.attributes.position.count;
        assert.equal(geometry.attributes.color.getX(0), .5);
        assert.equal(geometry.attributes.color.getX(count), 1);
        batches.restore();
        a.visible = false;
        assert.equal(batches.prepare(), undefined);
        assert.equal(rendered.geometry, geometry);
        assert.equal(geometry.drawRange.count, count * 2);
        assert.equal(geometry.index.getX(geometry.drawRange.start), count);
        batches.withOccludedProps(new Set([b]), () => {
            assert.equal(geometry.drawRange.count, count);
            assert.equal(geometry.index.getX(geometry.drawRange.start), count * 2);
        });
        batches.clearOccludedIndices();
        assert.equal(geometry.drawRange.count, count * 2);
        batches.restore();
        assert.equal(a.visible, false);
        a.visible = true;
        assert.equal(batches.prepare(), undefined);
        assert.equal(rendered.geometry, geometry);
        assert.equal(geometry.drawRange.count, Infinity);
        assert.equal(geometry.index.getX(0), 0);
        batches.withOccludedProps(new Set([b]), () => {
            assert.equal(geometry.drawRange.count, count * 2);
            assert.equal(geometry.index.getX(geometry.drawRange.start + count), count * 2);
            assert.deepEqual(geometry.index.updateRanges, [{start:0,count:count * 2}]);
        });
        batches.clearOccludedIndices();
        assert.equal(geometry.index.getX(count), count);
        assert.deepEqual(geometry.index.updateRanges, [{start:0,count:count * 2}]);
    } finally {
        batches.dispose();
        first.dispose(); second.dispose(); painted.dispose(); plain.dispose();
    }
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
    batches.restore();
    roots[0].position.z = 1;
    batches.prepare();
    const rebuilt = scene.children.find(node => node.userData.locationRenderBatch);
    assert.notEqual(rebuilt, meshes[1]);
    assert.equal(rebuilt.material, meshes[1].material);
    assert.equal(disposed, 0);
    batches.dispose();
    assert.equal(disposed, 1);
    geometry.dispose();
    material.dispose();
});

test('Поворот полотна меняет вершины и нормали в существующем цветовом буфере', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {cacheLocationSolidTransforms, createLocationRenderBatches} = await import('../app/static/js/locationRenderBatches.js');
    const scene = new THREE.Scene(), material = new THREE.MeshStandardMaterial();
    const geometry = new THREE.BoxGeometry(2, 1, .1);
    const door = new THREE.Group(), leaf = new THREE.Group(), panel = new THREE.Mesh(geometry, material);
    leaf.add(panel);
    leaf.position.x = 2;
    door.add(leaf);
    cacheLocationSolidTransforms(door);
    door.userData.doorLeaf = leaf;
    door.userData.cacheRenderInputs = true;
    const fixed = new THREE.Mesh(geometry, material);
    scene.add(fixed, door);
    const batches = createLocationRenderBatches(THREE, scene, () => [fixed, door]);
    assert.equal(batches.prepare(), 1);
    batches.restore();
    const batch = scene.children.find(node => node.userData.locationRenderBatch);
    const position = batch.geometry.attributes.position, normal = batch.geometry.attributes.normal;
    leaf.rotation.y = -Math.PI / 2;
    leaf.updateMatrix();
    door.updateMatrixWorld(true);
    door.userData.solidTransformRevision++;
    batches.updateRigidTransforms(door);
    assert.equal(batches.prepare(), undefined, 'состав групп не сравнивается заново');
    assert.equal(scene.children.find(node => node.userData.locationRenderBatch), batch);
    const size = geometry.attributes.position.array.length;
    const transformed = geometry.clone().applyMatrix4(panel.matrixWorld);
    assert.deepEqual(position.array.slice(size), transformed.attributes.position.array);
    assert.deepEqual(normal.array.slice(size), transformed.attributes.normal.array);
    assert.deepEqual(position.updateRanges, [{start: size, count: size}]);
    assert.deepEqual(position.array.slice(0, size), geometry.attributes.position.array);
    assert.equal(batch.geometry.index.version, 0);
    transformed.dispose();
    batches.dispose();
    geometry.dispose();
    material.dispose();
});

test('Объединённые полы сохраняют локальные координаты, затенение и игровую геометрию', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {applyInteriorFloorShade} = await import('../app/static/js/locationRoof.js');
    const {createLocationRenderBatches} = await import('../app/static/js/locationRenderBatches.js');
    const scene = new THREE.Scene(), geometry = new THREE.BoxGeometry(2, .2, 4);
    const roots = Array.from({length:4}, (_, index) => {
        const material = new THREE.MeshStandardMaterial();
        applyInteriorFloorShade(material, 2 + index, 4, index ? null : [1, 2]);
        material.userData.interiorShade.value = index % 2;
        const root = new THREE.Group();
        root.userData = {cacheRenderInputs:true,locationObject:{type:'floor'},occlusionProp:true};
        root.position.x = 10 * index;
        root.add(new THREE.Mesh(geometry, material));
        scene.add(root);
        return root;
    });
    for (const multiDrawBuildings of [false,true]) {
        const batches = createLocationRenderBatches(THREE,scene,()=>roots,undefined,{batchFloors:true,multiDrawBuildings});
        assert.equal(batches.prepare(),1);
        const mesh = scene.children.find(child=>child.userData.locationRenderBatch);
        assert.equal(Boolean(mesh.isBatchedMesh),multiDrawBuildings);
        assert.ok(Object.hasOwn(mesh.material.defines,'LOCATION_BATCHED_FLOOR'));
        assert.equal(mesh.castShadow,false);
        const local = mesh.geometry.getAttribute('locationFloorLocal');
        const shape = mesh.geometry.getAttribute('locationFloorShape');
        const count = geometry.attributes.position.count;
        assert.deepEqual(Array.from(shape.array.slice(0,4)),[1,2,1,2]);
        assert.equal(local.getZ(count),1);
        assert.equal(local.getX(count),geometry.attributes.position.getX(0));
        assert.equal(mesh.geometry.attributes.position.getX(count),geometry.attributes.position.getX(0)+10);
        batches.withOccludedProps(new Set([roots[0]]), () => {
            if (multiDrawBuildings) assert.equal(mesh.getVisibleAt(0),false);
            batches.withOriginals(() => assert.equal(roots[0].children[0].visible,true));
        });
        batches.dispose();
    }
    for (const root of roots) root.children[0].material.dispose();
    geometry.dispose();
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
    const batches = createLocationRenderBatches(THREE, scene, () => roots, () => '1');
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

        batches.prepare(false, new Set([roots[1]]));
        mesh.material = faded;
        assert.equal(rendered(), undefined);
        assert.equal(mesh.visible, true);
        batches.restore();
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

test('Статический слой переиспользует буферы и отдаёт исходные объекты редактору и теням', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationRenderBatches,cacheLocationSolidTransforms} = await import('../app/static/js/locationRenderBatches.js');
    const {createLocationStaticLayer} = await import('../app/static/js/locationStaticLayer.js');
    const scene = new THREE.Scene(), geometry = new THREE.BoxGeometry(), material = new THREE.MeshStandardMaterial();
    const layer = createLocationStaticLayer(THREE,scene);
    const roots = [0,1,2].map(index=>{
        const root = new THREE.Group();
        root.add(new THREE.Mesh(geometry,material));
        root.position.x = index*2;
        if (index < 2) {
            root.userData.cacheRenderInputs = true;
            cacheLocationSolidTransforms(root);
        }
        scene.add(root);
        return root;
    });
    const [wall,door,movable] = roots;
    const originals = scene.children;
    const batches = createLocationRenderBatches(THREE,scene,()=>roots,undefined,{staticLayer:layer});
    const update = () => scene.updateMatrixWorld();
    try {
        layer.updateMatrices(1,update);
        batches.prepare(true,null,1);
        assert.equal(batches.reused,false);
        assert.equal(layer.group.children.length,1);
        const first = layer.group.children[0];
        layer.draw(()=>{
            assert.ok(!scene.children.includes(wall) && !scene.children.includes(door));
            assert.ok(scene.children.includes(layer.group));
            batches.withOriginals(()=>{
                assert.equal(scene.children,originals);
                assert.ok(wall.visible && door.visible);
                assert.equal(layer.group.visible,false);
            });
            assert.equal(layer.group.visible,true);
        });
        batches.restore();
        assert.equal(scene.children,originals);
        layer.updateMatrices(1,update);
        assert.equal(layer.skippedMatrices,2);
        batches.prepare(true,null,1);
        assert.ok(batches.reused);
        assert.equal(layer.group.children[0],first);
        batches.restore();

        movable.position.x = 6;
        layer.updateMatrices(1,update);
        batches.prepare(true,null,1);
        assert.equal(batches.reused,false,'динамический исходник должен менять буфер');
        assert.notEqual(layer.group.children[0],first);
        batches.restore();

        wall.visible = false;
        batches.invalidateVisibility();
        batches.prepare(true,null,1);
        assert.equal(batches.reused,false);
        assert.equal(wall.visible,false);
        batches.restore();
        const oldDoorPosition = door.matrixWorld.elements[12];
        door.position.x += 1;
        layer.updateMatrices(2,update);
        assert.equal(door.matrixWorld.elements[12],oldDoorPosition+1);
        batches.prepare(true,new Set([door]),2);
        layer.draw(()=>assert.ok(scene.children.includes(door),'материал разреза рисуется исходной деталью'));
        batches.restore();
        assert.throws(()=>layer.draw(()=>{throw Error('render failed');}),/render failed/);
        assert.equal(scene.children,originals);
    } finally {
        batches.dispose();
        layer.dispose();
        geometry.dispose();
        material.dispose();
    }
});

test('Кровля возвращается в цветовую группу после разреза, сохраняя физическую тень', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {cacheLocationSolidTransforms, createLocationRenderBatches} = await import('../app/static/js/locationRenderBatches.js');
    const scene = new THREE.Scene(), geometry = new THREE.BoxGeometry(), material = new THREE.MeshStandardMaterial();
    const roofs = [0, 1].map(x => {
        const root = new THREE.Group();
        root.position.x = x;
        const mesh = new THREE.Mesh(geometry, material);
        mesh.userData.physicalShadow = {visible: true, castShadow: true};
        root.add(mesh);
        cacheLocationSolidTransforms(root);
        root.userData.cacheRenderInputs = true;
        scene.add(root);
        return root;
    });
    const [panel] = roofs[0].children;
    const batches = createLocationRenderBatches(THREE, scene, () => roofs, () => 'крыша');
    const rendered = () => scene.children.find(node => node.userData.locationRenderBatch && node.visible);
    try {
        batches.prepare();
        const first = rendered();
        assert.ok(first);
        batches.restore();
        roofs[0].userData.pickRoofOpacity = 0;
        panel.visible = false;
        batches.prepare();
        assert.equal(rendered(), undefined);
        assert.equal(panel.visible, false);
        assert.equal(panel.userData.physicalShadow.castShadow, true);
        batches.restore();
        roofs[0].userData.pickRoofOpacity = 1;
        panel.visible = true;
        batches.prepare();
        assert.equal(rendered(), first);
    } finally {
        batches.dispose();
        geometry.dispose();
        material.dispose();
    }
});

test('Загрузка карт PBR разбирает устаревшую группу и объединяет детали с совпадающими материалами', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {cacheLocationSolidTransforms, createLocationRenderBatches} = await import('../app/static/js/locationRenderBatches.js');
    const scene = new THREE.Scene(), geometry = new THREE.BoxGeometry(), texture = new THREE.Texture();
    const roots = [0, 1].map(x => {
        const material = new THREE.MeshStandardMaterial();
        const previousCompile = material.onBeforeCompile;
        material.onBeforeCompile = () => {};
        material.onBeforeCompile.locationBatch = {previousCompile, batchKey: 'srgb-output'};
        const root = new THREE.Group();
        root.position.x = x;
        root.add(new THREE.Mesh(geometry, material));
        cacheLocationSolidTransforms(root);
        root.userData.cacheRenderInputs = true;
        scene.add(root);
        return root;
    });
    const [a, b] = roots.map(root => root.children[0].material);
    const batches = createLocationRenderBatches(THREE, scene, () => roots);
    const rendered = () => scene.children.find(node => node.userData.locationRenderBatch && node.visible);
    try {
        batches.prepare();
        assert.ok(rendered());
        batches.restore();
        b.map = texture;
        b.needsUpdate = true;
        batches.prepare();
        assert.equal(rendered(), undefined);
        batches.restore();
        a.map = texture;
        a.needsUpdate = true;
        batches.prepare();
        assert.equal(rendered()?.material.map, texture);
    } finally {
        batches.dispose();
        a.dispose(); b.dispose(); geometry.dispose(); texture.dispose();
    }
});

test('Дальний план объединяет стёкла только для цвета и возвращает их оригиналы в проходе теней', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationSceneryLod} = await import('../app/static/js/locationSceneryLod.js');
    const scene = new THREE.Scene();
    const material = new THREE.MeshStandardMaterial({transparent: true, opacity: .42});
    const roots = [0, 2, 4].map(x => {
        const root = new THREE.Group();
        const pane = new THREE.Mesh(new THREE.BoxGeometry(1, 1, .025), material);
        pane.userData.locationWindowPane = true;
        root.position.x = x;
        root.add(pane);
        scene.add(root);
        return root;
    });
    const camera = new THREE.PerspectiveCamera(45, 1, .1, 1000);
    const lod = createLocationSceneryLod(THREE, scene, () => roots, () => 720,{groupWindowBatches:true});
    const offscreen = new THREE.Group();
    offscreen.userData.cacheRenderInputs = true;
    offscreen.userData.solidTransformRevision = 0;
    offscreen.position.x = 1000;
    offscreen.add(new THREE.Mesh(new THREE.BoxGeometry(), material));
    roots.push(offscreen);
    scene.add(offscreen);
    let sceneChanges = 0;
    scene.addEventListener('childadded', () => sceneChanges++);
    const target = new Set([roots[2]]);
    try {
        scene.updateMatrixWorld(true);
        camera.position.z = 80; camera.updateMatrixWorld(true);
        lod.draw(camera, target, 1, () => {
            const batch = scene.getObjectByName('location_window_batches').children[0];
            assert.equal(batch.count, 2);
            assert.equal(batch.visible, true);
            assert.equal(roots[0].children[0].visible, false);
            assert.equal(roots[2].children[0].visible, true);
            assert.equal(scene.children.includes(offscreen), false);
            lod.withOriginals(() => {
                assert.equal(roots[0].children[0].visible, true);
                assert.equal(scene.children.includes(offscreen), true);
            });
            assert.equal(roots[0].children[0].visible, false);
        });
        assert.ok(roots.every(root => root.children[0].visible));
        assert.equal(sceneChanges,0,'подвижная камера не создаёт корни сцены для стекла');
        assert.equal(scene.children.includes(offscreen), true);
        camera.position.z = 5; camera.updateMatrixWorld(true);
        lod.draw(camera, null, 1, () => assert.ok(roots.every(root => root.children[0].visible)));
    } finally {
        lod.dispose();
        roots.forEach(root => root.children[0].geometry.dispose());
        material.dispose();
    }
});

test('Таблички объединяются с исходными текстурами и возвращаются для физических теней', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationSceneryLod} = await import('../app/static/js/locationSceneryLod.js');
    const scene = new THREE.Scene();
    const roots = [0,2,4].map(x => {
        const root = new THREE.Group();
        root.position.x = x;
        root.userData.cacheRenderInputs = true;
        root.userData.solidTransformRevision = 0;
        const plaque = new THREE.Mesh(new THREE.PlaneGeometry(.7,.2),
            new THREE.MeshBasicMaterial({map:new THREE.Texture(),toneMapped:false}));
        plaque.userData.locationDoorPlaque = true;
        root.add(plaque);
        scene.add(root);
        return root;
    });
    const [first,second,third] = roots.map(root => root.children[0]);
    second.material.color.setScalar(.4);
    const camera = new THREE.PerspectiveCamera(45,1,.1,100);
    camera.position.z = 12;
    camera.updateMatrixWorld(true);
    scene.updateMatrixWorld(true);
    const lod = createLocationSceneryLod(THREE,scene,() => roots,() => 720,{batchDoorPlaques:true});
    const faded = new Set([roots[2]]);
    let initialBatch;
    try {
        lod.draw(camera,faded,1,() => {
            const group = scene.getObjectByName('location_door_plaques');
            const [batch] = group.children;
            initialBatch = batch;
            assert.equal(batch.count,2);
            assert.equal(batch.material.map,first.material.map);
            const color = new THREE.Color();
            batch.getColorAt(1,color);
            assert.ok(Math.abs(color.r - .4) < 1e-6);
            const shader = {uniforms:{},vertexShader:'#include <uv_vertex>',fragmentShader:'#include <map_fragment>'};
            batch.material.onBeforeCompile(shader);
            assert.equal(shader.uniforms.plaqueMap1.value,second.material.map);
            assert.equal(first.visible,false);
            assert.equal(second.visible,false);
            assert.equal(third.visible,true);
            lod.withOriginals(() => {
                assert.equal(first.visible,true);
                assert.equal(second.visible,true);
                assert.equal(group.visible,false);
            });
            assert.equal(first.visible,false);
            assert.equal(group.visible,true);
        });
        assert.ok([first,second,third].every(plaque => plaque.visible));
        lod.draw(camera,faded,2,() => {
            assert.equal(scene.getObjectByName('location_door_plaques').children[0],initialBatch);
        });
        roots[0].visible = false;
        lod.draw(camera,faded,1,() => assert.equal(second.visible,true));
    } finally {
        lod.dispose();
        for (const plaque of [first,second,third]) {
            plaque.geometry.dispose();
            plaque.material.map.dispose();
            plaque.material.dispose();
        }
    }
});

test('У края кадра отсекается отдельная деталь участка, который частично виден', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationSceneryLod} = await import('../app/static/js/locationSceneryLod.js');
    const scene = new THREE.Scene(), geometry = new THREE.BoxGeometry(), material = new THREE.MeshStandardMaterial();
    const roots = [1, 14, 35].map(x => {
        const root = new THREE.Group();
        root.position.set(x, 0, 1);
        root.userData.cacheRenderInputs = true;
        root.userData.solidTransformRevision = 0;
        root.add(new THREE.Mesh(geometry, material));
        scene.add(root);
        return root;
    });
    const camera = new THREE.PerspectiveCamera(45, 1, .1, 60);
    camera.position.set(1, 2, 11);
    camera.lookAt(1, 0, 1);
    camera.updateMatrixWorld();
    scene.updateMatrixWorld();
    const lod = createLocationSceneryLod(THREE, scene, () => roots, () => 720);
    try {
        lod.draw(camera, null, 1, () => {
            assert.deepEqual(scene.children, [roots[0]]);
            assert.equal(lod.offscreenRoots, 2);
            lod.withOriginals(() => assert.deepEqual(scene.children, roots));
        });
        assert.deepEqual(scene.children, roots);
    } finally {
        lod.dispose(); geometry.dispose(); material.dispose();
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
    const roots = [0, 1, 2].map(x => {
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
    const hidden = new Set([roots[1]]);
    batches.withOccludedProps(hidden, () => {
        assert.equal(batch.geometry.drawRange.count, 72);
        const {start, count} = batch.geometry.drawRange;
        assert.deepEqual([...batch.geometry.index.array.slice(start, start + count)], [...saved.slice(0, 36), ...saved.slice(72)]);
        assert.equal(roots[1].visible, false);
        batches.withOriginals(() => assert.ok(roots.every(root => root.visible && root.children[0].visible)));
        assert.equal(roots[1].visible, false);
    });
    const uploadVersion = batch.geometry.index.version;
    batches.withOccludedProps(hidden, () => assert.equal(batch.geometry.index.version, uploadVersion));
    const unrelated = new Set([new THREE.Group()]);
    const unchanged = batches.combineOcclusion(hidden, unrelated);
    assert.equal(batches.combineOcclusion(hidden, unrelated), unchanged);
    batches.withOccludedProps(unchanged, () => assert.equal(batch.geometry.index.version, uploadVersion));
    batches.clearOccludedIndices();
    assert.deepEqual(batch.geometry.index.array, saved);
    assert.equal(batch.geometry.drawRange.count, Infinity);
    batches.dispose();
});

test('Изменение отсечения отправляет только изменившиеся индексы общего буфера', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationRenderBatches} = await import('../app/static/js/locationRenderBatches.js');
    const scene = new THREE.Scene(), material = new THREE.MeshStandardMaterial();
    const box = new THREE.BoxGeometry();
    const roots = Array.from({length: 5}, (_, i) => {
        const mesh = new THREE.Mesh(box, material);
        mesh.position.x = i;
        mesh.userData.occlusionProp = true;
        scene.add(mesh);
        return mesh;
    });
    const batches = createLocationRenderBatches(THREE, scene, () => roots);
    try {
        batches.prepare();
        const geometry = scene.children.find(node => node.userData.locationRenderBatch).geometry;
        const {index} = geometry, original = index.array.slice();
        const assertDraw = visible => {
            const expected = visible.flatMap(i => [...original.slice(i * 36, (i + 1) * 36)]);
            assert.deepEqual([...index.array.slice(0, geometry.drawRange.count)], expected);
        };
        batches.withOccludedProps(new Set([roots[1], roots[4]]), () => assertDraw([0, 2, 3]));
        index.clearUpdateRanges();
        batches.withOccludedProps(new Set([roots[1], roots[3]]), () => assertDraw([0, 2, 4]));
        assert.deepEqual(index.updateRanges, [{start:72,count:36}]);
        batches.withOccludedProps(new Set([roots[1], roots[3], roots[4]]), () => assertDraw([0, 2]));
        assert.deepEqual(index.updateRanges, [{start:72,count:36}]);
        batches.withOccludedProps(new Set([roots[1]]), () => assertDraw([0, 2, 3, 4]));
        assert.deepEqual(index.updateRanges, [{start:72,count:72}]);
        batches.clearOccludedIndices();
        assert.deepEqual(index.array, original);
        assert.deepEqual(index.updateRanges, [{start:0,count:144}]);
    } finally {
        batches.dispose();
        box.dispose();
        material.dispose();
    }
});

test('Отсечение диапазонами выбирает те же треугольники, сохраняет и восстанавливает индексы', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationRenderBatches} = await import('../app/static/js/locationRenderBatches.js');
    const scene = new THREE.Scene(), material = new THREE.MeshStandardMaterial();
    const box = new THREE.BoxGeometry();
    const roots = Array.from({length: 5}, (_, i) => {
        const mesh = new THREE.Mesh(box, material);
        mesh.position.x = i;
        mesh.userData.occlusionProp = true;
        scene.add(mesh);
        return mesh;
    });
    const batches = createLocationRenderBatches(THREE, scene, () => roots, undefined, {indexDrawRangeLimit:2});
    try {
        batches.prepare();
        const {geometry} = scene.children.find(node => node.userData.locationRenderBatch);
        const {index} = geometry, original = index.array.slice(), bytes = index.array.BYTES_PER_ELEMENT;
        const expectRanges = () => {
            const {starts,counts,count} = geometry.userData.locationIndexRanges;
            assert.equal(count,2);
            assert.deepEqual([...starts],[0,72 * bytes]);
            assert.deepEqual([...counts],[36,108]);
            assert.deepEqual(index.array,original);
        };
        batches.withOccludedProps(new Set([roots[1]]), expectRanges);
        assert.equal(index.version,0);
        batches.withOccludedProps(new Set([roots[1], new THREE.Group()]), expectRanges);
        batches.withOccludedProps(new Set([roots[1],roots[3]]), () => {
            assert.equal(geometry.userData.locationIndexRanges.count,0);
            assert.equal(geometry.drawRange.count,108);
            assert.deepEqual([...index.array.slice(0,108)], [0,2,4].flatMap(i=>[...original.slice(i*36,(i+1)*36)]));
        });
        batches.withOccludedProps(new Set([roots[1]]), expectRanges);
        batches.clearOccludedIndices();
        assert.equal(geometry.userData.locationIndexRanges.count,0);
        assert.equal(geometry.drawRange.count,Infinity);
    } finally {
        batches.dispose();
        box.dispose();
        material.dispose();
    }
});

test('Плавное скрытие этажей сохраняет общий буфер и меняет только покрытие исходной детали', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const {createLocationRenderBatches} = await import('../app/static/js/locationRenderBatches.js');
    const scene = new THREE.Scene(), material = new THREE.MeshStandardMaterial();
    const geometry = new THREE.BoxGeometry();
    const roots = [0, 2].map(x => {
        const mesh = new THREE.Mesh(geometry, material);
        mesh.position.x = x;
        scene.add(mesh);
        return mesh;
    });
    const batches = createLocationRenderBatches(THREE, scene, () => roots, undefined, {storeyFadeSamples: 0});
    try {
        batches.prepare();
        const batch = scene.children.find(node => node.userData.locationRenderBatch);
        const slots = batch.geometry.attributes.locationStoreySlot.array;
        assert.notEqual(slots[0], slots[geometry.attributes.position.count]);
        const shader = {uniforms: {}, vertexShader: '#include <common>\n#include <begin_vertex>',
            fragmentShader: '#include <common>\n#include <clipping_planes_fragment>'};
        batch.material.onBeforeCompile(shader);
        assert.match(shader.vertexShader, /texelFetch/);
        assert.match(shader.fragmentShader, /storeySample >= vLocationStoreyCoverage/);
        const coverage = shader.uniforms.locationStoreyCoverageTexture.value;
        batches.restore();
        batches.prepare(false, new Map([[roots[1], .5]]));
        assert.ok(batch.visible && roots.every(root => !root.visible));
        assert.equal(coverage.image.data[slots[0]], 255);
        assert.equal(coverage.image.data[slots[geometry.attributes.position.count]], 128);
        batches.withOriginals(() => assert.ok(roots.every(root => root.visible && root.material === material)));
        batches.restore();
        batches.prepare();
        assert.equal(coverage.image.data[slots[geometry.attributes.position.count]], 255);
        assert.equal(scene.children.find(node => node.userData.locationRenderBatch), batch);
    } finally { batches.dispose(); geometry.dispose(); material.dispose(); }
});

test('предпросмотр получает готовую тень и исключается из построения карты теней', () => {
    const source = read('locationScene.js');
    const mesh = {isMesh:true,castShadow:true,receiveShadow:true,material:{}};
    const buildPreviewMesh = {visible:true,userData:{},traverse:visit=>visit(mesh)};
    const structureMovePreviewGhost = {visible:false};
    const rotationPreview = {visible:true};
    const editorRotationPreviews = new Set([rotationPreview]);
    const context = vm.createContext({buildPreviewMesh,structureMovePreviewGhost,editorRotationPreviews});
    for (const name of ['withLocationObjectPreviewsHidden','fadeEditorPreview']) {
        const start = source.indexOf(`function ${name}(`);
        vm.runInContext(source.slice(start,source.indexOf('\n}',start)+2),context);
    }
    context.fadeEditorPreview(buildPreviewMesh);
    assert.equal(buildPreviewMesh.userData.skipSunShadowScan,true);
    assert.equal(mesh.castShadow,false);
    assert.equal(mesh.receiveShadow,true);
    context.withLocationObjectPreviewsHidden(() => {
        assert.equal(buildPreviewMesh.visible,false);
        assert.equal(structureMovePreviewGhost.visible,false);
        assert.equal(rotationPreview.visible,false);
    });
    assert.equal(buildPreviewMesh.visible,true);
    assert.equal(structureMovePreviewGhost.visible,false);
    assert.equal(rotationPreview.visible,true);
});

test('локальная солнечная карта оставляет запас на оба прохода VSM и ограничивает размер', async () => {
    const {locationSunShadowRegion} = await load();
    const THREE = await import('../app/static/vendor/three-0.162.0/build/three.module.min.js');
    const light = new THREE.DirectionalLight();
    const {shadow} = light;
    shadow.camera = new THREE.OrthographicCamera(-8,8,8,-8,.1,100);
    shadow.mapSize.set(1024,1024);
    shadow.map = shadow.mapPass = {width:1024,height:1024};
    shadow.radius = 3;
    const bounds = new THREE.Box3(new THREE.Vector3(-.5,-.5,-2),new THREE.Vector3(.5,.5,-1));
    assert.deepEqual(locationSunShadowRegion(THREE,shadow,bounds),{
        output:[475,475,74,74],vertical:[470,475,84,74],raw:[470,470,84,84],maxSize:512,
    });
    assert.equal(locationSunShadowRegion(THREE,shadow,bounds,80),null);
    bounds.translate(new THREE.Vector3(7.5,0,0));
    const edge = locationSunShadowRegion(THREE,shadow,bounds);
    assert.equal(edge.raw[0]+edge.raw[2],1024);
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
    const reset = source.match(/disposeSceneObjects\(child => child\.isLight[\s\S]*?\);/)[0];
    const staticLayer = {userData: {}, children: [{geometry: {dispose: release('static-buffer')}}]};
    const sceneryLayer = {userData:{locationSceneryDrawRoot:true}, children:[{dispose:release('scenery-buffer'),
        isInstancedMesh:true}]};
    Object.assign(context, {locationStaticLayer: {group: staticLayer}, highlightBox: null,
        locationLightGroup: null, locationDirectionalLight: null});
    scene.children.push(staticLayer,sceneryLayer,{userData:{},geometry:{dispose:release('location-buffer')}});
    vm.runInContext(reset, context);
    assert.deepEqual(scene.children, [staticLayer,sceneryLayer]);
    assert.deepEqual(released.splice(0), ['location-buffer']);
    context.disposeSceneObjects();
    assert.deepEqual(released.splice(0), ['static-buffer','scenery-buffer']);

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
