const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../app/static/js/anomalies.js'), 'utf8');

function fakeThree() {
    class Object3D {
        constructor() {
            this.children = [];
            this.userData = {};
            this.position = { x: 0, y: 0, z: 0, set(x, y, z) { Object.assign(this, { x, y, z }); } };
            this.rotation = { x: 0, y: 0, z: 0 };
            this.scale = {x:1,y:1,z:1,set(x,y,z){Object.assign(this,{x,y,z});},setScalar(value){this.set(value,value,value);}};
            this.visible = true;
        }
        add(child) { child.parent = this; this.children.push(child); }
        traverse(callback) { callback(this); this.children.forEach(child => child.traverse(callback)); }
        updateMatrix() { this.matrix = {}; }
    }
    class Mesh extends Object3D {
        constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; }
    }
    class Geometry {
        constructor() { this.attributes = {}; }
        setAttribute(name, attribute) { this.attributes[name] = attribute; }
    }
    class Vector3 {
        constructor(x = 0, y = 0, z = 0) { Object.assign(this, { x, y, z }); }
    }
    class Sphere {
        constructor(center, radius) { Object.assign(this, { center, radius }); }
    }
    class BufferAttribute {
        constructor(array) { this.array = array; }
        setUsage() {}
        setXYZ(index, x, y, z) { this.array.set([x, y, z], index * 3); }
    }
    class InstancedMesh extends Mesh {
        constructor(geometry, material, count) {
            super(geometry, material);
            this.count = count;
            this.instanceMatrix = { setUsage() {} };
        }
        setMatrixAt() {}
    }
    return {
        Group: Object3D, Object3D, Mesh, InstancedMesh, LineSegments: Mesh,
        Sprite:class extends Object3D{constructor(material){super();this.material=material;}},
        SpriteMaterial:class{constructor(options){Object.assign(this,options);}},CanvasTexture:class{},
        BufferGeometry: Geometry, BufferAttribute, Vector3, Sphere,
        LineBasicMaterial: class {}, MeshBasicMaterial: class {}, Color: class {},
        CylinderGeometry: class {}, ConeGeometry: class {}, CircleGeometry: class {},
        SphereGeometry: class {}, TorusGeometry: class {}, IcosahedronGeometry: class {},
        DynamicDrawUsage: 1, AdditiveBlending: 2,
    };
}

test('electric and acid anomaly particles are batched without losing animation', () => {
    const context = vm.createContext({ THREE: fakeThree(), Math });
    vm.runInContext(source.replace(/^import[^\n]*\n/, '').replaceAll('export ', ''), context);
    const electric = context.createAnomalyEffect('electric');
    const electricVisual = electric.userData.anomalyVisual;
    assert.equal(electricVisual.children.length, 1);
    assert.equal(electricVisual.children[0].geometry.boundingSphere.radius, 1.5);
    assert.equal(electricVisual.children[0].frustumCulled, true);
    context.animateAnomalyEffects([electric], 1000);
    assert.equal(electricVisual.children[0].geometry.attributes.position.needsUpdate, true);
    const acid = context.createAnomalyEffect('acid');
    const acidVisual = acid.userData.anomalyVisual;
    assert.equal(acidVisual.children.length, 5);
    assert.deepEqual(Array.from(acidVisual.children.slice(3), mesh => mesh.count), [7, 4]);
    assert.ok(acidVisual.children.slice(3).every(mesh => mesh.geometry.boundingSphere.radius === 1.5));
    assert.ok(acidVisual.children.slice(3).every(mesh => mesh.frustumCulled));
    context.animateAnomalyEffects([acid], 1000);
    assert.ok(acidVisual.children.slice(3).every(mesh => mesh.instanceMatrix.needsUpdate));
});

test('аномалия сохраняет модель и фигурный маркер без текстовой метки', () => {
    const context = vm.createContext({ THREE: fakeThree(), Math });
    vm.runInContext(source.replace(/^import[^\n]*\n/,'').replaceAll('export ',''),context);
    const effect = context.createAnomalyEffect('fire', '#ff5500', 1, 'banya');
    assert.equal(effect.children.length, 2);
    assert.equal(effect.children[0], effect.userData.anomalyVisual);
    assert.ok(effect.children[1].userData.anomalyMarkerSpeed);
});

test('общий меш аномалий сохраняет геометрию, альфу и невидимые оригиналы', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const context = vm.createContext({ THREE, Math, Float32Array, Uint16Array, Uint32Array });
    vm.runInContext(source.replace(/^import[^\n]*\n/,'').replaceAll('export ',''),context);
    const scene = new THREE.Scene();
    const acid = context.createAnomalyEffect('acid'), other = context.createAnomalyEffect('void', '#145bff');
    const ghost = context.createAnomalyEffect('fire');
    ghost.userData.gmHiddenGhost = true;
    acid.position.set(2,0,2);
    other.position.set(4,1,4);
    scene.add(acid,other,ghost);
    scene.updateMatrixWorld(true);
    const batches = context.createAnomalyRenderBatches(scene);
    try {
        batches.prepare([acid,other,ghost]);
        const batch = scene.children.find(child=>child.userData.locationAnomalyBatch);
        const sourceParts = acid.userData.anomalyVisual.children;
        assert.ok(sourceParts.every(part=>!part.visible));
        assert.ok(ghost.userData.anomalyVisual.children.every(part=>part.visible));
        const {position,anomalyPart} = batch.geometry.attributes;
        const shader = {uniforms:{},vertexShader:'#include <common>\n#include <begin_vertex>',
            fragmentShader:'#include <common>\n#include <color_fragment>'};
        batch.material.onBeforeCompile(shader);
        assert.match(shader.vertexShader,/texelFetch\(anomalyParts/);
        const rows = shader.uniforms.anomalyParts.value.image.data;
        const expected = new THREE.Vector3().fromBufferAttribute(sourceParts[0].geometry.attributes.position,0)
            .applyMatrix4(sourceParts[0].matrixWorld);
        const actual = new THREE.Vector3().fromBufferAttribute(position,0)
            .applyMatrix4(new THREE.Matrix4().fromArray(rows,anomalyPart.getX(0)*20));
        assert.ok(actual.distanceTo(expected)<1e-6);
        const slot = sourceParts.reduce((n,part)=>n+(part.isInstancedMesh?part.count:1),0);
        const bubble = other.userData.anomalyVisual.children[0];
        assert.ok(Math.abs(rows[slot*20+19]-bubble.material.opacity)<1e-6);
        batches.restore();
        context.animateAnomalyEffects([acid,other],1300);
        scene.updateMatrixWorld(true);
        batches.prepare([acid,other,ghost]);
        assert.ok(Math.abs(rows[slot*20+19]-bubble.material.opacity)<1e-6);
        assert.equal(scene.children.filter(child=>child.userData.locationAnomalyBatch).length,1);
    } finally {
        batches.dispose();
        assert.ok(acid.userData.anomalyVisual.children.every(part=>part.visible));
        assert.ok(!scene.children.some(child=>child.userData.locationAnomalyBatch));
    }
});
