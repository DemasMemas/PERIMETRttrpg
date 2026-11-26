const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = file => import(pathToFileURL(path.join(__dirname, '../app/static', file)));
const loadWaterDetail = () => load('js/locationWaterDetail.js');

test('Декор водоёмов 6×6 зависит от профиля и расположен у берега', async () => {
    const { waterDetailPlacements } = await loadWaterDetail();
    const tiles = (profile, shore = 'rock') => Array.from({ length: 8 }, (_, z) =>
        Array.from({ length: 8 }, (_, x) => x && z && x < 7 && z < 7
            ? { terrain: 'water', height: 1, water_profile: profile }
            : { terrain: shore, height: 1 }));
    const regions = new Map();
    const results = Object.fromEntries(['clean', 'neutral', 'sandy', 'peat', 'mineral', 'industrial']
        .map(profile => [profile, waterDetailPlacements(tiles(profile), regions)]));
    for (const [profile, { props, silt }] of Object.entries(results)) {
        assert.ok(props.length, profile);
        assert.ok(props.every(item => item.profile === profile && Math.abs(item.dx) + Math.abs(item.dz) === 1));
        assert.equal(silt.length > 0, profile === 'peat');
        assert.deepEqual(results[profile], waterDetailPlacements(tiles(profile), regions));
    }
    assert.ok(results.clean.props.every(item => item.prop === 'stone'));
    assert.ok(results.peat.props.some(item => item.prop === 'reed'));
    assert.ok(results.industrial.props.some(item => item.prop === 'barrel'));
    assert.deepEqual(waterDetailPlacements(tiles('auto'), regions), results.mineral);
    const disabled = waterDetailPlacements(tiles('peat'), regions, false);
    assert.equal(disabled.props.length, 0);
    assert.equal(disabled.silt.length, results.peat.silt.length);
    assert.ok(disabled.silt.every(patch => !patch.duckweed));
});

test('Ил выступает над наклонным мелководьем, а кромка уходит под воду', async () => {
    const THREE = await load('vendor/three-0.162.0/build/three.module.min.js');
    const { createWaterDetailSampler, createWaterDetailGroup } = await loadWaterDetail();
    const source = new THREE.BufferGeometry();
    const positions = [];
    const tiles = Array.from({ length: 6 }, (_, z) => Array.from({ length: 6 }, (_, x) => {
        const a = [x, 1 + x * .02, z], b = [x+1, 1 + (x+1) * .02, z];
        const c = [x, 1 + x * .02, z+1], d = [x+1, 1 + (x+1) * .02, z+1];
        positions.push(...a, ...c, ...b, ...b, ...c, ...d);
        return { terrain: 'shallow_water', height: 1 };
    }));
    source.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    const sample = createWaterDetailSampler(source);
    assert.equal(sample(-.1, 2), null);
    assert.ok(Math.abs(sample(2.2, 3.7) - 1.044) < 1e-6);
    const group = createWaterDetailGroup(THREE, tiles, new Map(), false, { surfaceGeometry: source });
    const mesh = group.getObjectByName('location-water-silt');
    assert.ok(mesh);
    const vertices = mesh.geometry.getAttribute('position');
    const offsets = Array.from({ length: vertices.count }, (_, i) =>
        vertices.getY(i) - (1 + vertices.getX(i) * .02));
    assert.ok(Math.min(...offsets) < -.009 && Math.max(...offsets) > .04);
    assert.ok(mesh.material.map.generateMipmaps);
});

test('Камни опираются на видимый берег, даже если уровень воды выше', async () => {
    const THREE = await load('vendor/three-0.162.0/build/three.module.min.js');
    const { createWaterDetailGroup } = await loadWaterDetail();
    const tiles = Array.from({ length: 8 }, (_, z) => Array.from({ length: 8 }, (_, x) =>
        x && z && x < 7 && z < 7 ? { terrain: 'water', height: 1.6, water_profile: 'mineral' }
            : { terrain: 'rock', height: 1.1 }));
    const { buildRoundedWaterData } = await load('js/locationWaterEdge.js');
    const { bank, regions } = buildRoundedWaterData(tiles, .24, undefined, null, undefined, { shorelineRing: true });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(bank, 3));
    const placements = [];
    const addModels = (_group, id, items, pose) => {
        if (id !== 'swamp_rock_09_1') return;
        for (const item of items) {
            const node = new THREE.Object3D();
            pose(node, item);
            placements.push(node.position);
        }
    };
    createWaterDetailGroup(THREE, tiles, regions, true, {
        addModels, bankGeometries: [geometry], groundHeight: () => 1.1,
    });
    assert.ok(placements.length >= 3);
    assert.ok(placements.every(point => point.y >= 1.1 - 1e-6 && point.y < 1.6));
    assert.ok(placements.some(point => tiles[Math.floor(point.z)][Math.floor(point.x)].terrain === 'water'));
});
