import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as THREE from '../app/static/js/threeRuntime.js';
import {createLocationPropOcclusion} from '../app/static/js/locationPropOcclusion.js';

function harness() {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, .1, 100);
    const visibility = createLocationPropOcclusion(THREE, Infinity);
    const roofs = [], props = [];
    const material = new THREE.MeshBasicMaterial();
    camera.up.set(0, 0, -1);
    camera.position.set(0, 12, 0);
    camera.lookAt(0, 0, 0);
    function add(list, width, height, depth, x, y, z) {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material);
        mesh.position.set(x, y, z);
        list.push(mesh);
        scene.add(mesh);
        return mesh;
    }
    return {
        camera, visibility,
        roof: (width, height, depth, x, y, z) => add(roofs, width, height, depth, x, y, z),
        cover(root) { roofs.push(root); scene.add(root); },
        prop(width, height, depth, x, y, z) {
            const mesh = add(props, width, height, depth, x, y, z);
            mesh.userData.occlusionProp = true;
            return mesh;
        },
        sample() {
            scene.updateMatrixWorld();
            return new Set(visibility.prepare(camera, props, roofs, 1, 1, null));
        },
    };
}

test('Крыша из соседних секций закрывает предмет, пролом и ближние предметы остаются видимыми', () => {
    const view = harness();
    view.roof(2, .1, 5, -2, 2.5, 0);
    view.roof(1, .1, 5, -0.5, 2.5, 0);
    view.roof(2, .1, 5, 2, 2.5, 0);
    const underSeam = view.prop(.65, .6, .6, -1.3, .5, .2);
    view.prop(1.0, .6, .6, .85, .5, 0);
    view.prop(.4, .5, .6, -1.6, 5, .0);
    assert.equal(view.sample().size, 0);
    assert.deepEqual(view.sample(), new Set([underSeam]));
});

test('Сдвиг камеры, прозрачность и отключение крыши сбрасывают результат', () => {
    const view = harness();
    const roof = view.roof(5, .1, 5, 0, 2.5, 0);
    const prop = view.prop(.5, .6, .6, 0, .5, 0);
    view.sample();
    assert.equal(view.sample().has(prop), true);

    view.camera.position.z = 10;
    view.camera.lookAt(0, 0, 0);
    assert.equal(view.sample().size, 0);
    roof.material = roof.material.clone();
    roof.material.transparent = true;
    roof.material.opacity = .5;
    view.visibility.invalidate();
    assert.equal(view.sample().size, 0);

    roof.material.transparent = false;
    roof.material.opacity = 1;
    view.visibility.invalidate();
    view.camera.position.z = 0;
    view.camera.lookAt(0, 0, 0);
    view.sample();
    assert.equal(view.sample().has(prop), true);
    roof.visible = false;
    view.visibility.invalidate();
    assert.equal(view.sample().size, 0);
});

test('Сплошная часть стены закрывает мебель, проём оставляет её видимой', () => {
    const view = harness();
    view.camera.up.set(0, 1, 0);
    view.camera.position.set(0, 1, 9);
    view.camera.lookAt(0, 1, 0);
    const part = new THREE.Mesh(new THREE.BoxGeometry(2, 3, .12), new THREE.MeshBasicMaterial());
    part.position.x = -1.5;
    const root = new THREE.Group();
    root.add(part);
    root.position.set(0, 1.5, 2);
    root.userData.occlusionSolidParts = [new THREE.Box3().setFromCenterAndSize(part.position, new THREE.Vector3(2, 3, .12))];
    view.cover(root);
    const behindWall = view.prop(.5, .6, .5, -1.8, .5, 0);
    view.prop(.5, .6, .5, 0, .5, 0);
    view.sample();
    assert.deepEqual(view.sample(), new Set([behindWall]));
});
