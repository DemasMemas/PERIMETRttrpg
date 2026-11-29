const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const sceneContext = require('./helpers/locationSceneContext.cjs');
const createSceneContext = values => vm.createContext(sceneContext(values));

test('группировка программ сохраняет порядок слоёв и специальных команд',async()=>{
    const T = await import('../app/static/js/threeRuntime.js');
    const {installLocationOpaqueOrder} = await import('../app/static/js/locationOpaqueOrder.js');
    const scene = new T.Scene(), states = new WeakMap();
    function item(id,program,renderOrder=0,options={}) {
        const material = new T.MeshStandardMaterial(options);
        states.set(material,{currentProgram:{id:program}});
        return {id,material,object:{isMesh:true},renderOrder,groupOrder:0};
    }
    const anchors = [item(1,7),item(2,3),item(3,7),item(4,7,0,{polygonOffset:true}),
        item(5,7),item(6,3),item(7,7),item(8,3,1)];
    const list = {opaque:[],sort(){this.opaque=[...anchors];}};
    const draw = installLocationOpaqueOrder({renderLists:{get:()=>list},properties:states},scene,T);
    draw(()=>{
        list.sort();
        assert.deepEqual(list.opaque.map(entry=>entry.id),[1,3,2,4,5,7,6,8]);
    });
    list.sort();
    assert.deepEqual(list.opaque,anchors);
    anchors.forEach(entry=>entry.material.dispose());
});

function frameHarness(local) {
    const source = fs.readFileSync(path.join(__dirname, '../app/static/js/',
        local ? 'locationScene.js' : 'lobby3d.js'), 'utf8');
    const start = source.indexOf(local ? '    const renderView = () => {' : 'function animate()');
    const end = source.indexOf(local ? '    animate();' : '\nanimate();', start);
    assert.ok(start >= 0 && end > start);
    const calls = [];
    const mark = name => (...args) => calls.push([name, ...args]);
    const fpsCounter = { frame: mark('fps'), pause: mark('fpsPause'), setDetails: mark('fpsDetails') };
    const context = createSceneContext({
        performance: { now: () => 100 }, document: { hidden: false }, window: { isLocationActive: false },
        requestAnimationFrame: mark('schedule'), lastTime: 0, previousFrameTime: 0,
        renderer: { render: mark('render'), domElement: { height: 720 } },
        drawOpaqueOrder: draw=>draw(),
        labelRenderer: {}, labelScene: { children: [] },
        controls: { update: mark('controls') }, scene: { updateMatrixWorld() {} }, camera: {},
        worldCameraChanged: false, worldShadowsDirty: false, fitWorldShadowCamera: mark('fitShadows'),
        worldTrees: { updateVisible: mark('trees') }, chunkFrustum: {}, chunksMap: new Map(),
        cloudField: { worldCloudDrift: { value: { set: mark('clouds') } } },
        finishInitialLocationState: null, positionFirstPersonCamera: () => null,
        refreshGmRelocationPreview() {}, portableLightRenderer: null, locationWeather: null,
        updateFirstPersonNightVisionGlare() {}, firstPersonView: null,
        movementMapVersion: 0, terrainSurfaceMesh: null, locationTerrainHull: null,
        locationWaterReflection: null, locationContactShadows: null,
        locationGrassDistance: 0, grassDetailGroup: null, updateNaturalGrassLod: mark('grassLod'),
        locationSceneryDetail: true, locationSceneryLod: { draw: (_camera, _fade, _version, render) => render() },
        crystalCloudMeshes: new Map(), characterModels: new Map(), perchedCrowIdles: new Map(), locationCrowFlight: null,
        locationDirectionalLight: null, locationAmbientLight: null,
        renderHoveredCharacterLabel: mark('hoveredLabel'), locationHoverNeedsCheck: false,
        locationLabelModelRevision: 0, hoveredCharacterId: null, isDraggingCharacter: false,
        waterTexture: { offset: { set: mark('water') } },
        waterTileMesh: { material: { map: { offset: { set: mark('water') } } } },
        waterSurfaceMesh: { material: { map: { offset: { set: mark('water') } } } },
        worldSkySphere: { position: { copy: mark('sky') } },
        stars: { position: { copy: mark('stars') } },
        updateLocationCameraMovement: mark('camera'), updateGlobalCameraMovement: mark('camera'),
        flushPendingTerrainRefresh: mark('terrainRefresh'),
        updateAnomalyRenderLights: mark('anomalyLights'), locationProfiler: null,
        locationFrameDiagnostics: null, worldFrameDiagnostics: null, locationCharacterCulling: null, locationCharacterLod: null,
        characterVariants: { prepare() {}, draw: render => render() },
        updateLampRenderLights: mark('lampLights'), updateLampPreviewLights: mark('lampPreviewLights'), lampEditTrace: null,
        locationShadowPass: null, locationShadowCache: null, locationStaticLayer: null,
        locationRenderBatches: {prepare() {}, restore() {}, clearCameraCulling() {}, clearOccludedIndices() {},
            combineOcclusion: (a, b) => a || b,
            withCameraCulling: (_camera, draw) => draw()},
        editMode: false, roofMeshes: [], locationPropOcclusion: { prepare: mark('propOcclusion') },
        locationBuildingLod: null,
        locationStoreyFade: { restore: mark('storeyRestore') }, prepareLocationStoreyFade: mark('storeyPrepare'),
        applyLocationStoreyFades: mark('storeyApply'),
        prepareLocationVisualBatches: mark('visualBatches'), locationStaticLightField: null,
        anomalyRenderBatches: { prepare: mark('anomalyPrepare'), restore: mark('anomalyRestore') },
        locationLoadTrace: null, staticFieldFirstFrame: null,
        locationFrameWorkMs: 0, locationSampleFrames: 0,
        locationSampleAt: 100, previousProfileCamera: null,
        updateRoofVisibility: mark('roofs'),
        updateChunkVisibility: mark('chunks'), updateRain: mark('rain'),
        refreshWorldShadows: mark('shadows'),
        refreshWorldTerrainBrushPreview: mark('terrainPreview'),
        animateChunkAnomalies: mark('anomalies'), animateAnomalyEffects: mark('anomalies'),
        animateFireObjectModels: mark('fire'), locationObjectMeshes: [], objectMeshes: [],
        locationAnimatedRoots: () => ({anomalies:[],fires:[]}),
        locationAnomalyRoots: () => [], lastMouseX: 10, lastMouseY: 10, performRaycast: mark('raycast'),
        postRenderCallbacks: [mark('postRender')], animationFrameId: null,
        worldFpsCounter: fpsCounter, locationFpsCounter: fpsCounter,
        lastChunkVisibilityAt: -Infinity, lastHoverRaycastAt: -Infinity,
        CHUNK_VISIBILITY_REFRESH_MS: 500, HOVER_RAYCAST_REFRESH_MS: 250,
        MOVING_CAMERA_RAYCAST_REFRESH_MS: 100,
        cameraDragActive: false, hoverRaycastPending: false,
        globalCameraKeys: new Set(), brushActive: false,
        worldPerfSampleAt: 0, worldFrameWorkMs: 0, worldSampleFrames: 0,
        shadowRefreshesSinceSample: 0,
    });
    context.controls.update = () => {
        calls.push(['controls']);
        // OrbitControls передаёт изменение камеры обработчику события change.
        if (context.moveCamera) context.worldCameraChanged = true;
    };
    context.performRaycast = (...args) => {
        calls.push(['raycast', ...args]);
        context.lastHoverRaycastAt = context.performance.now();
    };
    if (local) {
        const mode = source.indexOf('function canOptimizeLocationView()');
        vm.runInContext(source.slice(mode, source.indexOf('\n}',mode) + 2),context);
    }
    vm.runInContext(source.slice(start, end), context);
    return { context, calls };
}

test('hidden world does no rendering, picking, weather or camera work; resumes on return', () => {
    const { context, calls } = frameHarness(false);
    context.window.isLocationActive = true;
    context.animate();
    assert.deepEqual(calls.map(call => call[0]), ['schedule', 'fpsPause']);
    assert.equal(context.lastTime, 100);
    calls.length = 0;
    context.window.isLocationActive = false;
    context.animate();
    assert.ok(calls.some(call => call[0] === 'render'));
    assert.ok(calls.findIndex(call => call[0] === 'terrainPreview')
        < calls.findIndex(call => call[0] === 'render'));
    assert.ok(calls.some(call => call[0] === 'fps'));
    assert.ok(calls.some(call => call[0] === 'rain'));
    assert.ok(calls.some(call => call[0] === 'water'));
    assert.ok(calls.some(call => call[0] === 'raycast'));
});

test('stationary world throttles hover and culling; moving camera limits picking', () => {
    const { context, calls } = frameHarness(false);
    context.animate();
    assert.ok(calls.some(call => call[0] === 'chunks'));
    assert.ok(calls.some(call => call[0] === 'raycast'));
    calls.length = 0;
    context.performance.now = () => 116;
    context.animate();
    assert.ok(!calls.some(call => call[0] === 'chunks' || call[0] === 'raycast'));
    calls.length = 0;
    context.moveCamera = true;
    context.performance.now = () => 132;
    context.animate();
    assert.ok(calls.some(call => call[0] === 'chunks'));
    assert.ok(!calls.some(call => call[0] === 'raycast'));
    calls.length = 0;
    context.performance.now = () => 201;
    context.animate();
    assert.ok(calls.some(call => call[0] === 'raycast'));
    calls.length = 0;
    context.cameraDragActive = true;
    context.performance.now = () => 451;
    context.animate();
    assert.ok(!calls.some(call => call[0] === 'raycast'));
    context.cameraDragActive = false;
    context.hoverRaycastPending = true;
    calls.length = 0;
    context.performance.now = () => 452;
    context.animate();
    assert.ok(calls.some(call => call[0] === 'raycast'));
    calls.length = 0;
    context.performance.now = () => 1000;
    context.moveCamera = false;
    context.animate();
    assert.ok(!calls.some(call => call[0] === 'chunks' || call[0] === 'trees'),
        'неподвижная карта не пересобирает видимость по полусекундному таймеру');
    calls.length = 0;
    context.moveCamera = true;
    context.globalCameraKeys.add('KeyW');
    context.hoverRaycastPending = true;
    context.performance.now = () => 1300;
    context.animate();
    assert.ok(calls.some(call => call[0] === 'chunks'));
    assert.ok(!calls.some(call => call[0] === 'raycast'),'пассивное наведение отложено во время WASD');
    calls.length = 0;
    context.globalCameraKeys.clear();
    context.moveCamera = false;
    context.performance.now = () => 1316;
    context.animate();
    assert.ok(calls.some(call => call[0] === 'raycast'),'после WASD выполняется отложенный выбор');
    calls.length = 0;
    context.lastChunkVisibilityAt = -Infinity;
    context.performance.now = () => 1332;
    context.animate();
    assert.ok(calls.some(call => call[0] === 'chunks'),'загрузка или правка обновляет видимость немедленно');
});

for (const local of [false, true]) {
    test(`${local ? 'local' : 'world'} scene skips hidden tab and resumes without a time jump`, () => {
        const { context, calls } = frameHarness(local);
        context.document.hidden = true;
        context.animate(100);
        assert.deepEqual(calls.map(call => call[0]), ['schedule', 'fpsPause']);
        calls.length = 0;
        context.document.hidden = false;
        context.performance.now = () => 116;
        context.animate(116);
        assert.equal(calls.find(call => call[0] === 'camera')[1], 0.016);
        assert.ok(calls.some(call => call[0] === 'render'));
        assert.ok(calls.some(call => call[0] === 'fps'));
        if (local) {
            assert.deepEqual(calls.map(call => call[0]).filter(name => ['storeyPrepare', 'propOcclusion', 'render', 'storeyRestore'].includes(name)),
                ['storeyPrepare', 'propOcclusion', 'render', 'storeyRestore']);
            assert.deepEqual(calls.map(call => call[0]).filter(name => ['anomalyPrepare', 'render', 'anomalyRestore'].includes(name)),
                ['anomalyPrepare', 'render', 'anomalyRestore']);
            assert.ok(!calls.some(call => call[0] === 'hoveredLabel'));
            assert.ok(calls.findIndex(call => call[0] === 'terrainRefresh')
                < calls.findIndex(call => call[0] === 'render'));
        }
    });
}

test('подлокация рисует имя только при наведении и убирает его после ухода курсора', () => {
    const { context, calls } = frameHarness(true);
    context.hoveredCharacterId = 1;
    context.animate(116);
    assert.deepEqual(calls.find(call => call[0] === 'hoveredLabel'), ['hoveredLabel', true]);
    calls.length = 0;
    context.hoveredCharacterId = null;
    context.labelScene.children.push({});
    context.animate(132);
    assert.ok(calls.some(call => call[0] === 'hoveredLabel'), 'рендерер получает кадр для снятия старого имени');
});

test('обзор редактора сохраняет отсечение, а кисти и изменение размеров используют точный режим', () => {
    const {context,calls} = frameHarness(true);
    Object.assign(context,{editMode:true,editorRotateMode:false,editorResizeMode:false,editorPaste:null,objectEdit:null});
    context.window.locationEditorTool = 'select';
    context.animate(116);
    assert.ok(calls.some(call => call[0] === 'propOcclusion'));
    calls.length = 0;
    context.editorResizeMode = true;
    context.animate(132);
    assert.ok(!calls.some(call => call[0] === 'propOcclusion'));
    context.editorResizeMode = false;
    context.objectEdit = {phase:'save'};
    assert.equal(context.canOptimizeLocationView(),true);
    context.objectEdit = {phase:'preview'};
    assert.equal(context.canOptimizeLocationView(),false);
    context.objectEdit = null;
    context.window.locationEditorTool = 'terrain';
    assert.equal(context.canOptimizeLocationView(),false);
});
