const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const scene = fs.readFileSync(path.join(__dirname, '../app/static/js/locationScene.js'), 'utf8');
const style = fs.readFileSync(path.join(__dirname, '../app/static/style.css'), 'utf8');

function section(start, end) {
    const first = scene.indexOf(start);
    const last = scene.indexOf(end, first);
    assert.ok(first >= 0 && last > first);
    return scene.slice(first, last).replaceAll('export ', '');
}

test('осмотр использует только точку ГМа, а не обзор размещённых союзников',()=>{
    const context=vm.createContext({window:{isGM:false,locationScoutView:{check:{success:true},point:{x:4,y:5,floor_level:2,facing_x:1,facing_y:0}}},
        STOREY_HEIGHT:2.4,getTileHeight:()=>1,characterModels:new Map([[1,{posX:20,posY:20}]])});
    vm.runInContext(section('function getFogVisionSources(', 'function blocksVision('),context);
    const sources=context.getFogVisionSources();
    assert.equal(sources.length,1);assert.equal(sources[0].posX,4);assert.equal(sources[0].floorLevel,2);assert.equal(sources[0].physicalHeight,5.8);
    context.window.locationScoutView.check.success=false;
    assert.equal(context.getFogVisionSources().length,0);
});

test('осмотр ГМа тоже включает туман и не изменяет постоянную память карты',()=>{
    const context=vm.createContext({window:{isGM:true,locationScoutView:{point:{x:1,y:1}}},currentLocationData:{},
        localStorage:{getItem:()=>1},gmVisionCharacterId:null});
    vm.runInContext(section('function fogIsActive(', 'function toggleGmVision('),context);
    vm.runInContext(section('function getFogMemoryStorageKey(', 'function loadFogMemory('),context);
    assert.equal(context.fogIsActive(),true);assert.equal(context.getFogMemoryStorageKey(),null);
});

test('Огненная слеза обходит темноту только для своего наблюдателя и сохраняет преграды', () => {
    let open = true;
    const context = vm.createContext({ firstPersonView: null, window: { isGM: false }, gmVisionCharacterId: null, getCurrentUserId: () => 1,
        currentLocationData: { sight_range: 25 }, FOG_VIEW_HALF_ANGLE: Math.PI / 3, darknessFactorAt: () => .07,
        visionEyeHeight: () => 1.7, hasLineOfSight: () => open });
    vm.runInContext(section('function sourceHasArtifactDaylightVision(', 'function syncArtifactDaylightVision('), context);
    vm.runInContext(section('function isPointVisibleToPlayer(', 'function isTileVisibleToPlayer('), context);
    const own = { characterId: 10, characterOwnerId: 1, artifactDaylightVision: true, posX: 0, posY: 0, facingX: 1, facingY: 0 };
    const ally = { ...own, characterId: 11, characterOwnerId: 2 };
    assert.equal(context.isPointVisibleToPlayer(2, 0, 1.7, [own]), true);
    assert.equal(context.isPointVisibleToPlayer(2, 0, 1.7, [ally]), false);
    assert.equal(context.isPointVisibleToPlayer(-2, 0, 1.7, [own]), false);
    assert.equal(context.isPointVisibleToPlayer(25, 0, 1.7, [own]), true);
    assert.equal(context.isPointVisibleToPlayer(25.01, 0, 1.7, [own]), false);
    open = false;
    assert.equal(context.isPointVisibleToPlayer(2, 0, 1.7, [own]), false);
});

test('GM-hidden and camouflaged models restore their original appearance independently', () => {
    const material = { opacity: 1, clone() { return { ...this }; }, dispose() {} };
    const child = { isMesh: true, material, castShadow: true, receiveShadow: true };
    const entry = {
        model: { userData: {}, traverse(callback) { callback(child); } },
        label: { element: { style: {} } },
        gmHidden: false, camouflaged: false,
    };
    let refreshes = 0;
    const context = vm.createContext({scoutedCharacters:new Set(),
        window: { isGM: true },
        getCharacterModelEntry: () => entry,
        makeGmHiddenGhost(model) { model.userData.gmHiddenGhost = true; child.material.opacity = 0.38; },
        tintLocationMesh() {}, darknessFactorAt: () => 1,
        applyFogOfWar() { refreshes++; },
        renderCombatHud() {},
        combatState: null,
    });
    vm.runInContext(section('function applyCharacterVisibilityVisual(', 'export function updateCharacterPosition('), context);
    context.applyCharacterVisibilityVisual(1, { gmHidden: true });
    assert.notEqual(child.material, material);
    assert.equal(child.material.opacity, 0.38);
    context.applyCharacterVisibilityVisual(1, { camouflaged: true, gmHidden: false });
    assert.notEqual(child.material, material);
    context.applyCharacterVisibilityVisual(1, { camouflaged: false });
    assert.equal(child.material, material);
    assert.equal(child.castShadow, true);
    assert.equal(entry.label.element.style.opacity, '1');
    assert.equal(refreshes, 3);
});

test('hidden or camouflaged characters are not visible through fog memory', () => {
    const context = vm.createContext({firstPersonView:null,scoutedCharacters:new Set(),
        isPointVisibleToPlayer: () => true,
        getTileHeight: () => 1,
    });
    vm.runInContext(section('function isCharacterVisibleToPlayer(', 'function isFogHiddenObject('), context);
    assert.equal(context.isCharacterVisibleToPlayer({ posX: 1, posY: 1, gmHidden: true }, []), false);
    assert.equal(context.isCharacterVisibleToPlayer({ posX: 1, posY: 1, camouflaged: true }, []), false);
    assert.equal(context.isCharacterVisibleToPlayer({ posX: 1, posY: 1 }, []), true);
    assert.match(scene, /if \(current\?\.gmHidden \|\| current\?\.camouflaged\) return false/);
    assert.match(scene, /if \(current\?\.gmHidden \|\| current\?\.camouflaged\) return;/);
});

test('location labels keep a dark surface while owner and team colors stay narrow accents', () => {
    const entry = { teamBadge: { style: {}, textContent: '' }, ownerId: 7,
        model: { traverse() {} }, label: { element: { style: {
            backgroundColor: 'rgba(17, 23, 20, 0.84)',
            setProperty(name, value) { this[name] = value; },
        } } } };
    const context = vm.createContext({scoutedCharacters:new Set(),
        getCharacterModelEntry: () => entry,
        characterModels: new Map([[1, entry]]),
        getUserColorHex: () => '#ff0000',
    });
    vm.runInContext(section('function normalizeTeamColor(', 'export function addCharacterToLocation('), context);
    context.updateCharacterTeamVisual(1, 'Долг', '#00ff00');
    assert.equal(entry.teamBadge.style.borderLeftColor, '#00ff00');
    assert.equal(entry.teamBadge.style.backgroundColor, undefined);
    assert.equal(entry.teamBadge.style.display, 'block');
    assert.equal(entry.label.element.style['--character-affiliation'], '#00ff00');
    vm.runInContext(section('export function refreshUserColor(', 'export function applyCharacterPostureVisual('), context);
    context.refreshUserColor(7);
    assert.equal(entry.label.element.style.borderLeftColor, '#ff0000');
    assert.equal(entry.label.element.style.backgroundColor, 'rgba(17, 23, 20, 0.84)');
    assert.match(style, /\.location-character-label\s*\{[^}]*background: rgba\(17, 23, 20, 0\.84\)/);
    assert.match(scene, /div\.className = 'location-character-label'/);
});

test('в сцену имени попадает только персонаж под курсором', () => {
    const children = [], rendered = [];
    const labels = new Map([1, 2].map(id => [id, {
        visible: true,
        removeFromParent() { children.splice(children.indexOf(this), 1); },
    }]));
    const context = vm.createContext({
        camera: {}, hoveredCharacterId: null,
        getCharacterModelEntry: id => ({ label: labels.get(id) }),
        labelScene: { children, updateMatrixWorld() {}, add(label) { children.push(label); } },
        labelRenderer: { render() { rendered.push(children[0]); } },
    });
    vm.runInContext(section('function renderHoveredCharacterLabel(', '// ========== Добавление персонажа'), context);
    context.renderHoveredCharacterLabel(true);
    assert.deepEqual(rendered, []);
    context.hoveredCharacterId = 1;
    context.renderHoveredCharacterLabel(true);
    assert.deepEqual(children, [labels.get(1)]);
    context.hoveredCharacterId = 2;
    context.renderHoveredCharacterLabel(true);
    assert.deepEqual(children, [labels.get(2)]);
    labels.get(2).visible = false;
    context.renderHoveredCharacterLabel(true);
    assert.deepEqual(children, []);
    context.hoveredCharacterId = 1;
    context.renderHoveredCharacterLabel(true);
    context.hoveredCharacterId = null;
    context.renderHoveredCharacterLabel(true);
    assert.deepEqual(children, []);
    assert.deepEqual(rendered, [labels.get(1), labels.get(2), labels.get(1)]);
});

test('луч наведения берёт переднего персонажа и останавливается у видимой стены', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const { createLabelOcclusionIndex } = await import('../app/static/js/locationLabelOcclusion.js');
    const world = new THREE.Scene(), camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    camera.position.z = 8;
    camera.updateMatrixWorld();
    const geometry = new THREE.BoxGeometry(), material = new THREE.MeshStandardMaterial();
    const character = (id, z) => {
        const model = new THREE.Group();
        model.userData = { isCharacter: true, characterId: id };
        model.position.z = z;
        model.add(new THREE.Mesh(geometry, material));
        world.add(model);
        return { model };
    };
    const back = character(1, 0), front = character(2, 2);
    const wall = new THREE.Mesh(geometry, material);
    wall.position.z = 4;
    wall.userData.locationObject = { type: 'wall', level: 1 };
    world.add(wall);
    world.updateMatrixWorld();
    const raycaster = new THREE.Raycaster();
    const context = vm.createContext({
        THREE, scene: world, camera, raycaster, mouse: new THREE.Vector2(),
        characterModels: new Map([[1, back], [2, front]]),
        canvas: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) },
        profiledLocationRaycast: (models, recursive) => raycaster.intersectObjects(models, recursive),
        currentLocationData: { tiles_data: [] }, movementMapVersion: 0,
        locationLabelOcclusionCache: null, locationObjectMeshes: [wall], objectMeshes: [], roofMeshes: [],
        locationViewLevel: 0, structureLevel: source => source.level,
        createLabelOcclusionIndex, createTerrainLineCache: tiles => ({ tiles }), terrainLineHit: () => null,
    });
    vm.runInContext(section('function visibleEditorHit(', 'function projectedEditorLamp('), context);
    vm.runInContext(section('function locationHoverSurfaceVisible(', 'function locationAnomalyRoots('), context);
    vm.runInContext(section('    function getCharacterAtScreen(clientX, clientY, checkCover', '    function setHoveredCharacter('), context);
    assert.equal(context.getCharacterAtScreen(50, 50, true), null);
    assert.equal(raycaster.far, Infinity);
    wall.visible = false;
    assert.equal(context.getCharacterAtScreen(50, 50, true), front.model);
    front.model.visible = false;
    assert.equal(context.getCharacterAtScreen(50, 50, true), back.model);
    assert.equal(context.getCharacterAtScreen(98, 98, true), null);
    geometry.dispose();
    material.dispose();
});

test('список существ учитывает общий обзор команды и исключает скрытых и разведанных вне обзора', () => {
    const creature = (characterId, posX, extra = {}) => ({
        characterId, posX, posY: 0, floorLevel: 0, facingX: 1, facingY: 0, ...extra,
    });
    const entries = [
        creature(1, 0, { controlledBy: 9, teamName: 'Долг' }),
        creature(2, 8, { characterOwnerId: 10, teamName: 'Долг' }),
        creature(3, 10),
        creature(4, 9, { gmHidden: true }),
        creature(5, 12, { camouflaged: true }),
        creature(6, 14),
        creature(7, 2, { floorLevel: 1 }),
        creature(8, 30, { gmHidden: true, teamName: 'Долг' }),
        creature(9, 31),
        creature(10, 3),
    ];
    const context = vm.createContext({
        window: { isGM: false }, firstPersonView: null,
        localStorage: { getItem: () => '9' }, getCurrentUserId: () => 9,
        characterModels: new Map(entries.map(entry => [entry.characterId, entry])),
        scoutedCharacters: new Set([6]), currentLocationData: { sight_range: 5 },
        getTileHeight: () => 0, visionEyeHeight: () => 1.7,
        darknessFactorAt: () => 1, sourceHasArtifactDaylightVision: () => false,
        FOG_VIEW_HALF_ANGLE: Math.PI / 4, hasLineOfSight: (_x, _y, x) => x !== 3,
    });
    vm.runInContext(section('function getFogVisionSources(', 'function blocksVision('), context);
    vm.runInContext(section('function isPointVisibleToPlayer(', 'export function visibleArtifactTargets('), context);
    vm.runInContext(section('function getLocationCreatureRoster(', 'export function addLocationCreatureRoster('), context);
    const ids = () => Array.from(context.getLocationCreatureRoster(), entry => entry.characterId);
    assert.deepEqual(ids(), [1, 2, 3]);
    entries[2].gmHidden = true;
    assert.deepEqual(ids(), [1, 2]);
    entries[1].teamName = 'Свобода';
    assert.deepEqual(ids(), [1]);
    context.window.isGM = true;
    assert.deepEqual(ids(), entries.map(entry => entry.characterId));
    context.window.locationScoutView = {};
    assert.deepEqual(ids(), []);
});

test('переход к существу и переход к участнику хода используют одну камеру и текущий этаж модели', async () => {
    const { Vector3 } = await import('../app/static/js/threeRuntime.js');
    const entry = { model: { position: new Vector3(10, 6, 12) }, floorLevel: 3, renderFloorLevel: 2 };
    const initial = new Vector3(0, 8, 0);
    const camera = { position: initial.clone() };
    let floor = null, updated = 0;
    const controls = { target: new Vector3(), update: () => updated++ };
    const context = vm.createContext({
        camera, controls, stopFirstPersonView() {}, currentTurnCameraTarget: () => entry,
        setLocationViewLevel: level => { floor = level; },
    });
    vm.runInContext(section('function focusCombatTurnCharacter(', 'function renderCombatHud('), context);
    context.focusLocationCharacter(entry);
    assert.deepEqual(camera.position.toArray(), [10, 14.7, 12]);
    assert.deepEqual(controls.target.toArray(), [10, 6.7, 12]);
    assert.equal(floor, 2);
    camera.position.copy(initial);
    controls.target.set(0, 0, 0);
    context.focusCombatTurnCharacter();
    assert.deepEqual(camera.position.toArray(), [10, 14.7, 12]);
    assert.equal(updated, 2);
    assert.deepEqual(entry.model.position.toArray(), [10, 6, 12]);
});
