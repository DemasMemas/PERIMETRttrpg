const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const staticRoot = path.join(__dirname, '../app/static');
const moduleUrl = text => 'data:text/javascript;base64,' + Buffer.from(text).toString('base64');
const read = file => fs.readFileSync(path.join(staticRoot, file), 'utf8');

async function setup() {
    const T = await import('../app/static/js/threeRuntime.js');
    const three = pathToFileURL(path.join(staticRoot, 'js/threeRuntime.js')).href;
    const utils = moduleUrl(read('vendor/three-0.162.0/examples/jsm/utils/BufferGeometryUtils.js')
        .replace("'three'", JSON.stringify(three)));
    const lod = await import(moduleUrl(read('js/locationCharacterLod.js')
        .replace("'three/addons/utils/BufferGeometryUtils.js'", JSON.stringify(utils))));
    const scene = new T.Scene();
    const model = new T.Group();
    const rig = new T.Group();
    const pack = new T.Group();
    pack.name = 'equipment_backpack';
    scene.add(model);
    model.add(rig);
    rig.add(pack);
    const bone = new T.Bone();
    rig.add(bone);
    const skeleton = new T.Skeleton([bone]);
    const parts = [0xff0000, 0x00ff00].map((color, index) => {
        const geometry = new T.BoxGeometry(.2, .2, .2).toNonIndexed().translate(index * .2, 0, 0);
        const count = geometry.getAttribute('position').count;
        geometry.setAttribute('skinIndex', new T.Uint16BufferAttribute(new Uint16Array(count * 4), 4));
        const weights = new Float32Array(count * 4);
        for (let i = 0; i < weights.length; i += 4) weights[i] = 1;
        geometry.setAttribute('skinWeight', new T.Float32BufferAttribute(weights, 4));
        const mesh = new T.SkinnedMesh(geometry, new T.MeshStandardMaterial({ color, roughness: index ? .5 : .9 }));
        mesh.bind(skeleton, new T.Matrix4());
        pack.add(mesh);
        return mesh;
    });
    scene.updateMatrixWorld(true);
    return { T, ...lod, scene, model, rig, pack, bone, parts };
}

test('дальний рюкзак сохраняет цвета, параметры материала и деформацию исходной геометрии', async () => {
    const { T, mergeDistantTorsoGear, scene, pack, bone, parts } = await setup();
    const lod = mergeDistantTorsoGear(T, pack);
    assert.ok(lod);
    pack.add(lod.mesh);
    const count = parts[0].geometry.getAttribute('position').count;
    assert.equal(lod.mesh.geometry.getAttribute('position').count, count * 2);
    assert.equal(lod.mesh.geometry.getAttribute('color').getX(0), 1);
    assert.equal(lod.mesh.geometry.getAttribute('color').getY(count), 1);
    assert.equal(lod.mesh.geometry.getAttribute('equipmentFinish').getX(count), .5);
    parts[0].material.color.setRGB(.25, .5, .75);
    lod.sync();
    assert.equal(lod.mesh.geometry.getAttribute('color').getZ(0), .75);
    bone.position.y = .18;
    bone.rotation.z = .72;
    scene.updateMatrixWorld(true);
    const original = parts[1].getVertexPosition(5, new T.Vector3());
    const distant = lod.mesh.getVertexPosition(count + 5, new T.Vector3());
    assert.ok(original.distanceTo(distant) < 1e-6);
    assert.equal(lod.mesh.castShadow, false);
    parts[0].material.transparent = true;
    assert.equal(mergeDistantTorsoGear(T, pack), null);
});

test('дальний меш рисуется только основной камерой и возвращает исходные детали в тени и после ошибки', async () => {
    const { T, createLocationCharacterLod, scene, model, rig, pack, parts } = await setup();
    const camera = new T.PerspectiveCamera(45, 2, .1, 200);
    camera.updateMatrixWorld(true);
    const entries = new Map([[1, { model, humanAppearanceModel: rig }]]);
    let loaded;
    const warmed = new Promise(resolve => { loaded = resolve; });
    const controller = createLocationCharacterLod(T, {
        getEntries: () => entries, getGroups: () => [pack], getHeight: () => 960,
        attach() {}, warm: loaded,
    });
    try {
        model.position.z = -80;
        scene.updateMatrixWorld(true);
        controller.draw(camera, () => assert.ok(parts.every(mesh => mesh.visible)));
        const lod = await warmed;
        await new Promise(resolve => setImmediate(resolve));
        assert.throws(() => controller.draw(camera, () => {
            assert.equal(lod.visible, true);
            assert.ok(parts.every(mesh => !mesh.visible));
            controller.withOriginals(() => {
                assert.equal(lod.visible, false);
                assert.ok(parts.every(mesh => mesh.visible));
            });
            assert.equal(lod.visible, true);
            throw new Error('render failed');
        }), /render failed/);
        assert.equal(lod.visible, false);
        assert.ok(parts.every(mesh => mesh.visible));
        model.position.z = -18;
        scene.updateMatrixWorld(true);
        controller.draw(camera, () => {
            assert.equal(lod.visible, false);
            assert.ok(parts.every(mesh => mesh.visible));
        });
    } finally {
        controller.dispose();
    }
});

test('одинаковое изображение одежды занимает один слот, сохраняя разные UV', async () => {
    const { T, rig, parts, mergeDistantAppearance } = await setup();
    parts[0].name = 'top_test';
    parts[1].name = 'bottom_test';
    const texture = new T.Texture({width:4,height:4});
    const clone = texture.clone();
    clone.offset.x = .25;
    parts[0].material.map = texture;
    parts[1].material.map = clone;
    const [lod] = mergeDistantAppearance(T,rig,1,true);
    assert.ok(lod);
    const n = parts[0].geometry.attributes.position.count;
    const uv = lod.mesh.geometry.attributes.uv;
    assert.equal(lod.mesh.material.map,texture);
    assert.equal(lod.mesh.geometry.attributes.equipmentFinish.getZ(n),1);
    assert.equal(uv.getX(0)+.25,uv.getX(n));
    clone.wrapS = T.RepeatWrapping;
    assert.equal(mergeDistantAppearance(T,rig,1,true).length,0);
    lod.mesh.geometry.dispose();
    lod.mesh.material.dispose();
    texture.dispose();
    clone.dispose();
});

test('тело, одежда и броня объединяются с исходными индексами, цветами и двумя текстурами', async () => {
    const { T, scene, rig, pack, parts, mergeDistantAppearance } = await setup();
    const source = parts[0];
    const armor = new T.Group();
    armor.name = 'equipment_armor';
    rig.add(armor);
    const make = (name, parent, skin, map) => {
        const mesh = new T.SkinnedMesh(new T.BoxGeometry(1, 1, 1), new T.MeshStandardMaterial({ map }));
        mesh.name = name;
        const count = mesh.geometry.getAttribute('position').count;
        mesh.geometry.setAttribute('skinIndex', new T.Uint8BufferAttribute(new Uint8Array(count * 4), 4));
        const weights = new Float32Array(count * 4);
        for (let i = 0; i < weights.length; i += 4) weights[i] = 1;
        mesh.geometry.setAttribute('skinWeight', new T.Float32BufferAttribute(weights, 4));
        mesh.bind(skin.skeleton, skin.bindMatrix);
        parent.add(mesh);
        return mesh;
    };
    const mapA = new T.Texture(), mapB = new T.Texture();
    mapA.repeat.set(2, 2);
    mapA.offset.set(.25, 0);
    const body = make('base', rig, source, null);
    const top = make('top_sweater', rig, source, mapA);
    const plate = make('armor_panel', armor, source, mapB);
    const shaded = make('bottom_custom', rig, source, mapA);
    shaded.material.onBeforeCompile = () => {};
    const hands = make('base_hands', rig, source, null);
    hands.visible = false;
    const n = body.geometry.getAttribute('position').count;
    body.material.vertexColors = true;
    body.material.color.setRGB(.5, .5, .5);
    body.geometry.setAttribute('color', new T.Float32BufferAttribute(new Float32Array(n * 3).fill(.4), 3));
    scene.updateMatrixWorld(true);

    const [lod] = mergeDistantAppearance(T, rig);
    assert.deepEqual(lod.sources, [plate, body, top]);
    const geometry = lod.mesh.geometry;
    assert.equal(geometry.index.count, 108);
    assert.equal(geometry.getAttribute('skinIndex').array.constructor, Uint16Array);
    assert.equal(geometry.getAttribute('equipmentFinish').getZ(0), 1);
    assert.equal(geometry.getAttribute('equipmentFinish').getZ(n), 0);
    assert.equal(geometry.getAttribute('equipmentFinish').getZ(n * 2), 2);
    assert.ok(Math.abs(geometry.getAttribute('color').getX(n) - .2) < 1e-6);
    assert.ok(Math.abs(geometry.getAttribute('uv').getX(n * 2) - (top.geometry.getAttribute('uv').getX(0) * 2 + .25)) < 1e-6);
    const shader = { uniforms: {}, vertexShader: '#include <common>\n#include <begin_vertex>',
        fragmentShader: '#include <common>\n#include <map_pars_fragment>\n#include <map_fragment>' };
    lod.mesh.material.onBeforeCompile(shader);
    assert.equal(lod.mesh.material.map, mapB);
    assert.equal(shader.uniforms.equipmentMap2.value, mapA);
    assert.match(shader.fragmentShader, /texture2D\(equipmentMap2, vEquipmentUv\)/);
    assert.ok(lod.isCurrent());
    plate.material.map = null;
    assert.equal(lod.isCurrent(), false);
    assert.ok(pack.children.every(mesh => mesh.visible));
});

test('непрозрачное снаряжение сохраняет подгонку и стороны в общем меше',async()=>{
    const {T,rig,parts,scene,mergeDistantAppearance} = await setup();
    const [helmet,vest] = parts;
    helmet.name = 'gear_helmet_test';
    vest.name = 'gear_vest_test';
    helmet.material.side = T.DoubleSide;
    vest.material.side = T.FrontSide;
    const base = helmet.geometry.getAttribute('position');
    const morph = new T.Float32BufferAttribute(new Float32Array(base.array.length),3);
    morph.setX(0,.04);
    helmet.geometry.morphAttributes.position = [morph];
    helmet.geometry.morphTargetsRelative = true;
    helmet.morphTargetDictionary = {bare_head_strap:0};
    helmet.morphTargetInfluences = [.5];
    scene.updateMatrixWorld(true);

    const [lod] = mergeDistantAppearance(T,rig,4,true);
    assert.equal(lod.mesh.material.side,T.DoubleSide);
    assert.deepEqual(lod.sources,parts);
    assert.ok(Math.abs(lod.mesh.geometry.getAttribute('position').getX(0)-base.getX(0)-.02)<1e-6);
    const side = lod.mesh.geometry.getAttribute('equipmentFinish');
    assert.equal(side.getW(0),T.DoubleSide);
    assert.equal(side.getW(base.count),T.FrontSide);
    helmet.morphTargetInfluences[0] = 1;
    assert.equal(lod.isCurrent(),false);

    helmet.material.transparent = true;
    assert.equal(mergeDistantAppearance(T,rig,4,true).length,0);
    lod.mesh.geometry.dispose();lod.mesh.material.dispose();
});
