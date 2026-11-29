const sceneContext = require('./helpers/locationSceneContext.cjs');
const createSceneContext = values => vm.createContext(sceneContext(values));
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {modules}=require('./location_furniture_fixture.cjs');
const scene=fs.readFileSync(path.join(__dirname,'../app/static/js/locationScene.js'),'utf8');
const code=name=>{const start=scene.indexOf(`function ${name}(`);assert.ok(start>=0);return scene.slice(start,scene.indexOf('\n}',start)+2)};

test('new building composes existing shell, rooms and furniture for complex shapes without changing the shell',async()=>{
    const {H,I,F,A}=await modules();
    const c=createSceneContext({...H,I,F,structureLevel:A.structureLevel,
        protectGeneratedFloorSupports:A.protectGeneratedFloorSupports,characterModels:new Map()});
    vm.runInContext('async '+code('planNewBuilding').replace("await import('./locationInteriorGenerator.js')",'I')
        .replace("await import('./locationFurnitureGenerator.js')",'F'),c);
    for(const shape of ['rectangle','L','T','U','C','cross','compound']){
        const options={minX:2,minZ:2,width:12,depth:12,storeys:2,basements:1,buildingId:'b',seed:'combined',shape,wealth:'rich',condition:'intact',groundHeight:()=>1};
        const shell=H.planBuildingShell(options),plan=await c.planNewBuilding({...options,contents:'furnished'});
        assert.equal(plan.error,undefined,shape);
        const survivingShell=plan.objects.filter(o=>o.properties.building_generation&&!o.properties.layout_generation);
        // Конфликтующие окна можно перенести по фасаду при подгонке планировки.
        assert.deepEqual(survivingShell.filter(o=>o.type!=='window'), shell.objects.filter(o=>o.type!=='window'));
        for (const level of [0,1]) {
            const windows=objects=>objects.filter(o=>o.type==='window'&&A.structureLevel(o)===level);
            assert.ok(windows(survivingShell).length<=windows(shell.objects).length,shape);
        }
        const furniture=plan.objects.filter(o=>o.properties.furniture_generation);
        assert.ok(furniture.length>0&&furniture.length<=256,shape);
        assert.deepEqual([...new Set(furniture.map(A.structureLevel))].sort((a,b)=>a-b),[-1,0,1]);
        assert.ok(plan.objects.some(o=>o.properties.layout_rooms?.length));
    }
});

test('furniture batches retain architecture and terrain, with idempotent socket echoes',async()=>{
    const {A}=await modules(),calls={};
    const floor={id:1,type:'floor',tile_x:4,tile_y:4,properties:{building_id:'b',level:0,dimensions:{width:6,depth:6,height:.12}}};
    const c=createSceneContext({...A,performance,currentLocationId:1,currentLocationData:{objects:[floor],grid_width:36,grid_height:36},editorSelections:[],
        isGroundItem:object=>object?.type==='ground_item',
        isObjectLightSource:o=>o?.type==='campfire',...Object.fromEntries(['addLocationObjectMesh','removeLocationObjectMesh','refreshArchitecturalMeshes','rebuildGrassDetailMesh','queueStaticLightFieldRefresh','applyFogOfWar','refreshLocationDarkness','refreshLocationFloorMenu','invalidateMovementMapCache','notifyEditorBuildingsChanged','refreshObjectLightSource'].map(name=>[name,()=>{calls[name]=(calls[name]||0)+1}]))});
    vm.runInContext(code('buildingGrassChangedTiles')+'\n'+code('propGrassChangedTiles')+'\n'+code('applyLocationObjectsChange'),c);
    const batch={location_id:1,objects:[{id:2,type:'household_bed_single',properties:{building_id:'b',level:0}}]};
    c.applyLocationObjectsChange(batch);c.applyLocationObjectsChange(batch);
    assert.equal(c.currentLocationData.objects.length,2);assert.equal(calls.addLocationObjectMesh,1);
    assert.equal(calls.refreshArchitecturalMeshes,undefined);assert.equal(calls.rebuildGrassDetailMesh,undefined);
    assert.equal(calls.queueStaticLightFieldRefresh,undefined);assert.equal(calls.applyFogOfWar,1);
    c.applyLocationObjectsChange({location_id:1,deleted_ids:[2]});
    assert.equal(c.currentLocationData.objects[0],floor);assert.equal(calls.rebuildGrassDetailMesh,undefined);
    c.applyLocationObjectsChange({location_id:1,objects:[{id:3,type:'campfire',properties:{level:0}}]});
    assert.equal(calls.queueStaticLightFieldRefresh,1);assert.equal(calls.refreshObjectLightSource,1);
    c.applyLocationObjectsChange({location_id:1,objects:[{id:4,type:'campfire',properties:{level:0}}]});
    const before={...calls};
    c.applyLocationObjectsChange({location_id:1,deleted_ids:[3,4]});
    assert.equal(calls.refreshObjectLightSource-before.refreshObjectLightSource,2);
    assert.equal(calls.refreshLocationDarkness-before.refreshLocationDarkness,1,'batch deletion refreshes darkness once');
    assert.equal(calls.queueStaticLightFieldRefresh-before.queueStaticLightFieldRefresh,1);
    assert.deepEqual(c.currentLocationData.objects,[floor]);
});

test('grass coverage refresh includes old and new rotated slabs and ignores unchanged coverage',async()=>{
    const {A}=await modules();
    const c=createSceneContext({...A,currentLocationData:{grid_width:48,grid_height:48}});
    vm.runInContext(code('buildingGrassChangedTiles'),c);
    const old={id:1,type:'floor',tile_x:5,tile_y:5,properties:{building_id:'b',level:0,rotation:.4,dimensions:{width:6,depth:4,height:.12}}};
    const moved={...old,tile_x:17};
    const changed=c.buildingGrassChangedTiles([old],[moved],[old,moved]);
    assert.ok(changed.some(t=>t.x===5&&t.z===5));assert.ok(changed.some(t=>t.x===17&&t.z===5));
    assert.ok(changed.every(t=>t.x<24&&t.z<12));
    assert.equal(c.buildingGrassChangedTiles([old],[{...old,id:2}],[old,{...old,id:2}]).length,0);
    const wall={id:3,type:'wall',tile_x:5,tile_y:5,properties:{building_id:'other',level:0}};
    assert.equal(c.buildingGrassChangedTiles([old],[old,wall],[wall]).length,0);
});

test('дверь меняет тень и видимость без пересборки этажа и повторной обработки сокета', () => {
    const calls = [];
    const initial = {id: 7, revision: 1, type: 'door', name: 'Дверь', tile_x: 4, tile_y: 4,
        properties: {is_open: false, dimensions: {width: 1, height: 2}}};
    const leaf = {rotation: {y: 0}, updateMatrix() { calls.push('полотно'); }};
    const root = {
        userData: {locationObjectId: 7, locationObject: initial, doorLeaf: leaf,
            cacheRenderInputs: true, solidTransformRevision: 0},
        updateMatrixWorld(force) { assert.equal(force, true); calls.push('матрицы'); },
    };
    const context = createSceneContext({
        currentLocationData: {objects: [initial]},
        locationObjectMeshes: [root],
        editorSelection: null,
        locationRenderBatches: {updateRigidTransforms: () => calls.push('буфер двери')},
        locationShadowCache: {invalidateStatic(mesh, reason) { assert.equal(mesh, root); calls.push(reason); }},
        locationWaterReflection: {invalidate: () => calls.push('отражение')},
        queueTrueSightRefresh: () => calls.push('обзор'),
        invalidateMovementMapCache: () => calls.push('маршрут'),
        applyFogOfWar: () => calls.push('туман'),
        queueStaticLightFieldRefresh: () => calls.push('свет'),
        replaceLocationObjectMesh: () => assert.fail('пересборка двери'),
        refreshArchitecturalMeshes: () => assert.fail('пересборка этажа'),
    });
    vm.runInContext(['sameLocationObjectData', 'rotateLocationDoor', 'updateLocationObject'].map(code).join('\n'), context);

    const open = {...initial, revision: 2, properties: {...initial.properties, is_open: true}};
    context.updateLocationObject(open);
    assert.equal(leaf.rotation.y, -Math.PI / 2);
    assert.equal(root.userData.solidTransformRevision, 1);
    assert.equal(root.userData.locationObject, open);
    assert.deepEqual(calls, ['обзор', 'маршрут', 'полотно', 'матрицы', 'буфер двери', 'открытие двери', 'отражение', 'туман', 'свет']);

    const echo = {...open, properties: {dimensions: {height: 2, width: 1}, is_open: true}};
    context.updateLocationObject(echo);
    context.updateLocationObject(initial);
    assert.equal(root.userData.solidTransformRevision, 1);
    assert.equal(calls.length, 9);

    context.updateLocationObject({...initial, revision: 3});
    assert.equal(leaf.rotation.y, 0);
    assert.equal(root.userData.solidTransformRevision, 2);
    assert.ok(calls.includes('закрытие двери'));
});

test('перенос неподвижного предмета обновляет матрицу, свет и данные исходного меша', () => {
    const before = {id:5,revision:1,type:'household_trash_bin',tile_x:4,tile_y:7,properties:{elevation:.1}};
    const after = {...before,revision:2,tile_x:6,properties:{...before.properties,offset_z:.2,rotation:.35}};
    const positions = [];
    const root = {
        userData:{locationObject:before,occlusionProp:true,eventStaticSunShadow:true},
        position:{clone:()=>({x:4.5,z:7.5}),set:(...position)=>positions.push(position)},
        rotation:{y:0},
        updateMatrixWorld(force){assert.equal(force,true);},
    };
    const updates = [];
    const context = createSceneContext({
        THREE:{Box3:class{setFromObject(){return this;} union(){return this;}}},
        sunPoseMovementVersion:11,movementMapVersion:12, locationLabelOcclusionCache:null, locationHoverNeedsCheck:false,
        sunProjectionVersion:-1,sunProjectionData:null,
        locationBuildingLod:null, locationSceneryLod:null,
        locationShadowCache:{moveStatic:()=>updates.push('тень')},
        getLocationObjectMeshById:()=>root, isGroundItem:()=>false,
        visualAssetForLocationObject:()=>null, getTileHeight:()=>2, structureLevelOffset:()=>0,
        clampAssetElevation:value=>value, structureLevel:()=>0, structureBuildingId:()=>null,
        locationLevelVisible:()=>true, tintLocationMesh:()=>updates.push('свет'),darknessFactorAt:()=>1,
        locationRenderBatches:{updateRigidTransforms(mesh,previousPosition){
            assert.equal(mesh,root);assert.equal(previousPosition.x,4.5);updates.push('буфер');
        }},
        locationWaterReflection:{invalidate:()=>updates.push('отражение')},
        fogIsActive:()=>false,
    });
    vm.runInContext(['sameLocationObjectData','rigidLocationPropRoot','transformRigidLocationProp'].map(code).join('\n'),context);
    assert.equal(context.transformRigidLocationProp(after,before),true);
    assert.deepEqual(positions,[[6.5,2.1,7.7]]);
    assert.equal(root.userData.locationObject,after);
    assert.equal(root.rotation.y,.35);
    assert.equal(context.locationHoverNeedsCheck,true);
    assert.deepEqual(updates,['тень','свет','буфер','отражение']);
    assert.equal(context.transformRigidLocationProp({...after,tile_x:7,properties:{color:'red'}},after),false);
});

test('перемещение одного предмета сохраняет только его изменения и запись отмены', async () => {
    const before = {id:5,revision:1,type:'household_trash_bin',tile_x:4,tile_y:7,properties:{rotation:.15}};
    const calls = [];
    const state = {grid_width:20,grid_height:20};
    const context = createSceneContext({
        currentLocationData:state,currentLocationId:4,objectEdit:null,locationFrameDiagnostics:null,
        window:{isGM:true,currentLobbyId:3},equal:(a,b)=>JSON.stringify(a)===JSON.stringify(b),
        Server:{async editLocationObjects(room,location,change){
            calls.push([room,location,change]);
            return {objects:[{...change.objects[0].after,revision:2}]};
        }},
        editorHistory:{state:()=>({busy:false}),setBusy:busy=>calls.push(busy),push:saved=>calls.push(saved)},
        applyLocationEditorObjectsChange:payload=>calls.push(payload),
        canonicalEditorChange:(change,payload)=>({objects:[{...change.objects[0],after:payload.objects[0]}]}),
    });
    vm.runInContext('async '+code('saveLocationObjectChange')+'\n'+code('saveLocationPropTranslation'),context);
    assert.equal(await context.saveLocationPropTranslation(before,6.75,7.5),true);
    const [room,location,change] = calls[1];
    assert.equal(room,3);
    assert.equal(location,4);
    assert.equal(change.tiles.length,0);
    assert.equal(change.objects[0].before,before);
    assert.equal(change.objects[0].after.tile_x,6);
    assert.equal(change.objects[0].after.properties.offset_x,.25);
    assert.equal(change.objects[0].after.properties.rotation,.15);
    assert.equal(calls[3].objects[0].after.revision,2);
    assert.equal(context.objectEdit,null);
});

test('пролом обновляет стену и изменившийся стык, сохраняя пол и дальние стены', async () => {
    const {A} = await modules();
    const wall = (id, x, z, width, rotation) => ({
        id, type: 'wall', tile_x: x, tile_y: z, properties: {
            building_id: 'block', rotation, dimensions: {width, depth: .2, height: 2.4},
        },
    });
    const intact = wall(1, 8, 8, 8, 0);
    const join = wall(2, 8, 10, 4, Math.PI / 2);
    const distant = wall(3, 16, 16, 2, 0);
    const floor = {...wall(4, 8, 9, 5, 0), type: 'floor'};
    const breached = {...intact, properties: {...intact.properties, surface_state: 'breached', surface_state_manual: true}};
    const rebuilt = [];
    const context = createSceneContext({
        ...A, currentLocationData: {objects: [breached, join, distant, floor]},
        locationObjectMeshes: [intact, join, distant, floor].map(locationObject => ({userData:{locationObject}})),
        rebuildLocationArchitectureMesh: (_index, source) => rebuilt.push(source.id),
        applyFogOfWar: () => {},
    });
    vm.runInContext(['sameLocationObjectData', 'refreshWallSurface'].map(code).join('\n'), context);
    assert.equal(context.refreshWallSurface(breached, intact), true);
    assert.deepEqual(rebuilt, [1, 2]);
    assert.equal(context.refreshWallSurface({...breached, tile_x: 10}, intact), false);
    const lostHp = {...intact, properties: {...intact.properties, cover_hp: 5}};
    assert.equal(context.refreshWallSurface(lostHp, intact), true);
    assert.equal(context.locationObjectMeshes[0].userData.locationObject, lostHp);
    assert.deepEqual(rebuilt, [1, 2], 'потеря ОЗ без пролома сохраняет меш');
});

test('largest shells cover the wealth and condition matrix, support copying, and bound furniture',async()=>{
    const {H,I,F,A}=await modules();
    for(const shape of ['rectangle','L','U','C','T','cross','compound'])for(const wealth of ['poor','ordinary','rich'])for(const condition of ['intact','worn','damaged','ruins']){
        const shell=H.planBuildingShell({minX:2,minZ:2,width:16,depth:16,storeys:4,basements:2,roofType:'gable',shape,wealth,condition,seed:'stress',buildingId:'b'});
        assert.equal(shell.error,undefined);
        const source=shell.objects;
        for(const level of [-2,-1,0,1,2,3]){
            const layout=I.planBuildingInterior(source,{buildingId:'b',level,seed:'stress'});
            assert.equal(layout.error,undefined);source.push(...layout.objects);
        }
        source.forEach((o,i)=>{o.id=i+1;o.revision=1});
        const before=JSON.stringify(source),furniture=F.planBuildingFurniture(source,{buildingId:'b',scope:'building',seed:'stress'});
        assert.equal(furniture.error,undefined);assert.ok(furniture.objects.length<=256);
        const copy=A.storeyPlan({buildingId:'b',sourceLevel:3,targetLevel:4,mode:'copy'},source);
        assert.equal(copy.error,undefined);assert.ok(copy.objects.every(o=>o.id===undefined&&o.properties.level===4));
        assert.equal(JSON.stringify(source),before);
        assert.ok(source.length+furniture.objects.length<5000);
        assert.ok(JSON.parse(JSON.stringify(copy)).objects.length>0);
    }
});
