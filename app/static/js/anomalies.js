import * as THREE from 'three';

function material(color, opacity = 1) {
    return new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, blending: THREE.AdditiveBlending, depthWrite: false });
}

function anomalyKeyMarker(key, color) {
    if (!key) return null;
    const hash = [...key].reduce((value, char) => ((value * 31) + char.charCodeAt(0)) >>> 0, 7);
    const sides = 3 + (hash % 6);
    const marker = new THREE.Mesh(
        new THREE.TorusGeometry(0.5 + ((hash >> 3) % 4) * 0.04, 0.025, 5, sides),
        material(color, 0.7),
    );
    marker.rotation.x = Math.PI / 2;
    marker.position.y = 0.12 + ((hash >> 6) % 4) * 0.08;
    marker.userData.anomalyMarkerSpeed = 0.25 + ((hash >> 8) % 7) * 0.08;
    return marker;
}

function createLightningLines(color) {
    const geometry = new THREE.BufferGeometry();
    const positions = new THREE.BufferAttribute(new Float32Array(5 * 6 * 2 * 3), 3);
    positions.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', positions);
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1.5);
    const lines = new THREE.LineSegments(geometry,
        new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 }));
    lines.userData.lightningSeeds = Array.from({ length: 5 }, () => Math.random() * 10);
    lines.frustumCulled = true;
    return lines;
}

function updateLightning(lines, time) {
    const positions = lines.geometry.attributes.position;
    lines.userData.lightningSeeds.forEach((seed, index) => {
        const angle = time * 1.8 + index * 2.1 + seed;
        const endX = Math.cos(angle) * 0.5;
        const endY = 0.25 + Math.sin(time + index) * 0.25;
        const endZ = Math.sin(angle) * 0.5;
        let previousX = 0;
        let previousY = 0;
        let previousZ = 0;
        for (let step = 1; step <= 6; step++) {
            const t = step / 6;
            const x = endX * t + (step < 6 ? Math.sin(time * 12 + step * 9 + index) * 0.12 : 0);
            const y = endY * t + (step < 6 ? Math.cos(time * 13 + step * 7 + index) * 0.1 : 0);
            const z = endZ * t + (step < 6 ? Math.cos(time * 11 + step * 5 + index) * 0.12 : 0);
            const vertex = (index * 6 + step - 1) * 2;
            positions.setXYZ(vertex, previousX, previousY, previousZ);
            positions.setXYZ(vertex + 1, x, y, z);
            previousX = x;
            previousY = y;
            previousZ = z;
        }
    });
    positions.needsUpdate = true;
}

const particleDummy = new THREE.Object3D();

function updateAcidParticles(mesh, time) {
    const { phases, radii, vapor } = mesh.userData.acidParticles;
    for (let index = 0; index < phases.length; index++) {
        const rise = (time * (vapor ? 0.18 : 0.45) + phases[index]) % 1;
        const angle = phases[index] + (vapor ? time : 0);
        particleDummy.position.set(Math.cos(angle) * radii[index],
            vapor ? 0.25 + rise * 0.7 : 0.08 + rise * 0.42,
            Math.sin(angle) * radii[index]);
        particleDummy.scale.setScalar(vapor ? 0.7 + rise * 1.4 : 1 - rise * 0.55);
        particleDummy.updateMatrix();
        mesh.setMatrixAt(index, particleDummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
}

function createAcidParticles(count, radius, color, opacity, vapor = false) {
    const geometry = new THREE.SphereGeometry(radius, vapor ? 8 : 6, vapor ? 6 : 5);
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1.5);
    const mesh = new THREE.InstancedMesh(
        geometry,
        material(color, opacity), count);
    mesh.userData.acidParticles = {
        vapor,
        phases: Array.from({ length: count }, () => Math.random()),
        radii: Array.from({ length: count }, () => Math.random() * (vapor ? 0.25 : 0.35) + (vapor ? 0.15 : 0)),
    };
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = true;
    updateAcidParticles(mesh, 0);
    return mesh;
}

export function createAnomalyEffect(type = 'electric', color = '#00ffff', scale = 1, key = '') {
    const group = new THREE.Group();
    group.userData.anomalyEffect = { type, phase: Math.random() * Math.PI * 2, scale };
    const visual = new THREE.Group();
    group.userData.anomalyVisual = visual;
    group.add(visual);
    const tint = new THREE.Color(color);

    if (type === 'fire') {
        const base = new THREE.Mesh(new THREE.CylinderGeometry(0.52, 0.68, 0.1, 12), material(0xb51c00, 0.9));
        base.position.y = 0.04;
        visual.add(base);
        [
            { radius: 0.48, height: 2.15, color: 0xff2600, opacity: 0.45 },
            { radius: 0.34, height: 1.75, color: 0xff7300, opacity: 0.7 },
            { radius: 0.18, height: 1.28, color: 0xffff9a, opacity: 0.92 }
        ].forEach((layer, index) => {
            const flame = new THREE.Mesh(new THREE.ConeGeometry(layer.radius, layer.height, 12), material(layer.color, layer.opacity));
            flame.position.y = layer.height / 2;
            flame.userData.flame = { index, height: layer.height };
            visual.add(flame);
        });
    } else if (type === 'electric') {
        visual.position.y = 0.62;
        visual.add(createLightningLines(0xd6f6ff));
    } else if (type === 'acid') {
        [0.58, 0.43, 0.27].forEach((radius, index) => {
            const puddle = new THREE.Mesh(new THREE.CircleGeometry(radius, 28), material(index ? 0x8dff3d : tint, 0.34 + index * 0.12));
            puddle.rotation.x = -Math.PI / 2;
            puddle.position.y = 0.025 + index * 0.012;
            puddle.userData.puddle = index;
            visual.add(puddle);
        });
        visual.add(createAcidParticles(7, 0.06, 0xb6ff8a, 0.7));
        visual.add(createAcidParticles(4, 0.12, 0x8cff6a, 0.18, true));
    } else if (type === 'radiation') {
        const core = new THREE.Mesh(new THREE.IcosahedronGeometry(0.3, 1), material(0xb8e336, 0.35));
        core.position.y = 0.65;
        visual.add(core);
        for (let index = 0; index < 3; index++) {
            const ring = new THREE.Mesh(new THREE.TorusGeometry(0.35 + index * 0.12, 0.018, 6, 28), material(0xd9ff61, 0.45));
            ring.position.y = 0.65;
            ring.rotation.set(index * 0.7, index * 1.1, index * 0.45);
            ring.userData.radiationRing = index;
            visual.add(ring);
        }
    } else if (type === 'psi') {
        for (let index = 0; index < 4; index++) {
            const shell = new THREE.Mesh(new THREE.SphereGeometry(0.2 + index * 0.11, 16, 10), material(0x68a0ff, 0.12));
            shell.position.y = 0.7;
            shell.userData.psiShell = index;
            visual.add(shell);
        }
    } else {
        const bubble = new THREE.Mesh(new THREE.SphereGeometry(0.38, 20, 14), material(tint, 0.22));
        bubble.position.y = 0.68;
        bubble.userData.voidBubble = true;
        visual.add(bubble);
        for (let index = 0; index < 3; index++) {
            const ring = new THREE.Mesh(new THREE.TorusGeometry(0.28 + index * 0.07, 0.018, 6, 24), material(0xd8ccff, 0.55));
            ring.rotation.x = Math.PI / 2;
            ring.position.y = 0.68;
            ring.userData.voidRing = index;
            visual.add(ring);
        }
    }
    const marker = anomalyKeyMarker(key, tint);
    if (marker) group.add(marker);
    group.scale.setScalar(scale);
    return group;
}

export function animateAnomalyEffects(roots, time) {
    roots.forEach(root => root?.traverse(node => {
        const effect = node.userData.anomalyEffect;
        if (!effect || !node.visible) return;
        if (node.parent?.isLOD && typeof node.parent.getCurrentLevel === 'function' && node.parent.levels?.[node.parent.getCurrentLevel()]?.object !== node) return;
        const t = time * 0.001 + effect.phase;
        const visual = node.userData.anomalyVisual || node;
        node.children.forEach(child => {
            if (child.userData.anomalyMarkerSpeed) child.rotation.z = t * child.userData.anomalyMarkerSpeed;
        });
        if (effect.type === 'fire') {
            const burst = Math.max(0.035, Math.max(0, Math.sin(t * 0.62)) ** 10);
            visual.children.forEach(child => {
                if (!child.userData.flame) return;
                const flame = child.userData.flame;
                child.position.y = flame.height * 0.5 * burst;
                child.scale.set(1 + Math.sin(t * 4 + flame.index) * 0.05, burst, 1 + Math.cos(t * 3 + flame.index) * 0.05);
            });
        } else if (effect.type === 'electric') {
            visual.children.forEach((child, index) => {
                if (child.userData.lightningSeeds) updateLightning(child, t);
            });
            visual.rotation.y = t * 0.8;
        } else if (effect.type === 'acid') {
            visual.children.forEach(child => {
                if (child.userData.puddle !== undefined) {
                    const pulse = 1 + Math.sin(t * 1.5 + child.userData.puddle) * 0.06;
                    child.scale.set(pulse, 1, pulse);
                    child.rotation.z = t * 0.12 * (child.userData.puddle + 1);
                }
                if (child.userData.acidParticles) updateAcidParticles(child, t);
            });
        } else if (effect.type === 'radiation') {
            visual.children.forEach(child => {
                if (child.userData.radiationRing === undefined) return;
                child.rotation.x += 0.004 * (child.userData.radiationRing + 1);
                child.rotation.y += 0.006 * (child.userData.radiationRing + 1);
            });
        } else if (effect.type === 'psi') {
            visual.children.forEach(child => {
                if (child.userData.psiShell === undefined) return;
                const pulse = 0.8 + ((Math.sin(t * 2 + child.userData.psiShell) + 1) * 0.18);
                child.scale.setScalar(pulse);
            });
        } else {
            const pulse = 1 + Math.sin(t * 2.5) * 0.16;
            visual.scale.setScalar(pulse);
            visual.children.forEach(child => {
                if (child.userData.voidRing !== undefined) {
                    child.rotation.z = t * (0.8 + child.userData.voidRing * 0.3);
                    child.position.y = 0.68 + Math.sin(t * 2 + child.userData.voidRing) * 0.12;
                }
                if (child.userData.voidBubble) child.material.opacity = 0.18 + Math.sin(t * 3) * 0.08;
            });
        }
    }));
}

const ANOMALY_BATCH_SIZE = 32;

function visitAnomalyParts(roots, size, visit) {
    for (const root of roots) {
        if (!root.visible || root.userData.gmHiddenGhost) continue;
        const effect = root.userData.anomalyEffect ? root : root.children.find(child => child.userData.anomalyEffect);
        if (!effect?.visible) continue;
        const visual = effect.userData.anomalyVisual;
        const { elements } = root.matrixWorld;
        const region = `${Math.floor(elements[12] / size)}:${Math.floor(elements[14] / size)}`;
        if (visual.visible) for (const part of visual.children) visit(part, region);
        for (const part of effect.children) if (part.userData.anomalyMarkerSpeed) visit(part, region);
    }
}

function createMatchingAnomalyBatches(scene) {
    const batches = new Map();
    const shapes = new WeakMap();
    const hidden = [];

    function release(batch) {
        if (!batch.mesh) return;
        scene.remove(batch.mesh);
        batch.mesh.dispose();
        batch.mesh.geometry.dispose();
        batch.mesh.material.dispose();
    }

    function collect(part, region) {
        const material = part.material;
        if (!part.visible || !part.isMesh || part.isInstancedMesh || part.userData.voidBubble
            || !part.geometry.parameters || part.castShadow || part.receiveShadow
            || !material?.isMeshBasicMaterial || !material.visible || material.blending !== THREE.AdditiveBlending
            || !material.transparent || material.depthWrite) return;
        if (!shapes.has(part.geometry)) shapes.set(part.geometry, `${part.geometry.type}:${JSON.stringify(part.geometry.parameters)}`);
        const { r, g, b } = material.color;
        const key = `${region}:${shapes.get(part.geometry)}:${r}:${g}:${b}:${material.opacity}:${material.side}:${part.layers.mask}:${part.renderOrder}`;
        if (!batches.has(key)) batches.set(key, { sources: [], mesh: null, capacity: 0 });
        batches.get(key).sources.push(part);
    }

    function prepare(roots) {
        for (const batch of batches.values()) batch.sources.length = 0;
        visitAnomalyParts(roots,ANOMALY_BATCH_SIZE,collect);
        for (const [key, batch] of batches) {
            const { sources } = batch;
            if (sources.length < 2) {
                release(batch);
                batches.delete(key);
                continue;
            }
            if (batch.capacity < sources.length) {
                release(batch);
                const first = sources[0];
                batch.capacity = 2 ** Math.ceil(Math.log2(sources.length));
                batch.mesh = new THREE.InstancedMesh(first.geometry.clone(), first.material.clone(), batch.capacity);
                batch.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
                batch.mesh.layers.mask = first.layers.mask;
                batch.mesh.renderOrder = first.renderOrder;
                batch.mesh.userData.locationAnomalyBatch = true;
                scene.add(batch.mesh);
            }
            const { mesh } = batch;
            mesh.visible = true;
            mesh.count = sources.length;
            sources.forEach((part, index) => {
                mesh.setMatrixAt(index, part.matrixWorld);
                hidden.push(part);
                part.visible = false;
            });
            mesh.instanceMatrix.needsUpdate = true;
            mesh.computeBoundingSphere();
        }
    }

    function restore() {
        for (const part of hidden) part.visible = true;
        hidden.length = 0;
        for (const batch of batches.values()) if (batch.mesh) batch.mesh.visible = false;
    }

    return { prepare, restore, dispose() {
        for (const batch of batches.values()) release(batch);
        batches.clear();
    } };
}

export function createAnomalyRenderBatches(scene, { mixed = true } = {}) {
    if (!mixed) return createMatchingAnomalyBatches(scene);
    const batches = new Map(), groups = new Map(), hidden = [];
    const world = new THREE.Matrix4(), instance = new THREE.Matrix4(), bounds = new THREE.Sphere();

    function collect(part, region) {
        const m = part.material, g = part.geometry;
        if (!part.visible || !part.isMesh || part.isSkinnedMesh || part.castShadow || part.receiveShadow || part.instanceColor
            || part.isInstancedMesh && part.count > 16
            || !(g?.attributes.position?.array instanceof Float32Array) || g.attributes.position.itemSize !== 3
            || g.attributes.position.isInterleavedBufferAttribute || g.attributes.position.normalized
            || Object.keys(g.morphAttributes).length
            || g.drawRange.start !== 0 || g.drawRange.count !== Infinity
            || !m?.isMeshBasicMaterial || !m.visible || !m.transparent || m.depthWrite || !m.colorWrite
            || m.blending !== THREE.AdditiveBlending || m.vertexColors || m.alphaTest || m.alphaHash
            || m.premultipliedAlpha || m.alphaToCoverage || m.map || m.alphaMap || m.envMap
            || m.aoMap || m.lightMap || m.clippingPlanes?.length || m.stencilWrite || m.wireframe
            || m.polygonOffset || m.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile
            || part.matrixWorld.determinant() <= 0) return;
        const key = [region,m.depthTest,m.depthFunc,m.side,m.forceSinglePass,m.fog,m.toneMapped,
            part.layers.mask,part.renderOrder].join(':');
        if (!groups.has(key)) groups.set(key, []);
        const group = groups.get(key);
        // WebGL 2 гарантирует текстуру как минимум 2048 строк.
        if (group.length < 128) group.push(part);
    }

    function build(sources) {
        let vertices = 0, indices = 0, slots = 0;
        const records = [];
        for (const part of sources) {
            const geometry = part.geometry, position = geometry.attributes.position;
            const copies = part.isInstancedMesh ? part.count : 1;
            if (!geometry.boundingSphere) geometry.computeBoundingSphere();
            records.push({part,geometry,position,copies,start:vertices,slot:slots});
            vertices += position.count*copies;
            indices += (geometry.index?.count ?? position.count)*copies;
            slots += copies;
        }
        const geometry = new THREE.BufferGeometry();
        const position = new Float32Array(vertices*3), partSlots = new Float32Array(vertices);
        geometry.setAttribute('position',new THREE.BufferAttribute(position,3));
        geometry.setAttribute('anomalyPart',new THREE.BufferAttribute(partSlots,1));
        const index = vertices < 65536 ? new Uint16Array(indices) : new Uint32Array(indices);
        let cursor = 0;
        for (const record of records) {
            const input = record.geometry.index?.array, size = record.position.count;
            for (let i=0;i<record.copies;i++) {
                const offset = record.start+i*size;
                position.set(record.position.array,offset*3);
                partSlots.fill(record.slot+i,offset,offset+size);
                if (input) for (const value of input) index[cursor++] = offset+value;
                else for (let value=0;value<size;value++) index[cursor++] = offset+value;
            }
        }
        geometry.setIndex(new THREE.BufferAttribute(index,1));
        geometry.boundingSphere = new THREE.Sphere();
        const first = sources[0];
        const material = first.material.clone();
        material.opacity = 1;
        material.color.setHex(0xffffff);
        // Четыре столбца матрицы и цвет с альфой для каждой детали. Вершины
        // остаются в исходном буфере, а анимация меняет только эти строки.
        const rows = new Float32Array(slots*20);
        const palette = new THREE.DataTexture(rows,5,slots,THREE.RGBAFormat,THREE.FloatType);
        material.customProgramCacheKey = ()=>'location-anomaly-palette';
        material.onBeforeCompile = shader => {
            shader.uniforms.anomalyParts = {value:palette};
            shader.vertexShader = shader.vertexShader.replace('#include <common>',`#include <common>
                uniform highp sampler2D anomalyParts;
                attribute float anomalyPart;
                varying vec4 vAnomalyColor;`)
                .replace('#include <begin_vertex>',`#include <begin_vertex>
                    int part = int(anomalyPart);
                    mat4 world = mat4(texelFetch(anomalyParts,ivec2(0,part),0),
                        texelFetch(anomalyParts,ivec2(1,part),0),texelFetch(anomalyParts,ivec2(2,part),0),
                        texelFetch(anomalyParts,ivec2(3,part),0));
                    transformed = (world * vec4(transformed,1.0)).xyz;
                    vAnomalyColor = texelFetch(anomalyParts,ivec2(4,part),0);`);
            shader.fragmentShader = shader.fragmentShader.replace('#include <common>',
                '#include <common>\nvarying vec4 vAnomalyColor;')
                .replace('#include <color_fragment>','#include <color_fragment>\ndiffuseColor *= vAnomalyColor;');
        };
        const mesh = new THREE.Mesh(geometry,material);
        mesh.layers.mask = first.layers.mask;
        mesh.renderOrder = first.renderOrder;
        mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
        mesh.raycast = () => {};
        mesh.userData.locationAnomalyBatch = true;
        mesh.userData.skipSunShadowScan = true;
        scene.add(mesh);
        return {mesh,records,palette,rows};
    }

    function update({mesh,records,palette,rows}) {
        const sphere = mesh.geometry.boundingSphere.makeEmpty();
        for (const {part,geometry,copies,slot} of records) {
            const {r,g,b} = part.material.color, alpha = part.material.opacity;
            for (let i=0;i<copies;i++) {
                world.copy(part.matrixWorld);
                if (part.isInstancedMesh) {
                    part.getMatrixAt(i,instance);
                    world.multiply(instance);
                }
                sphere.union(bounds.copy(geometry.boundingSphere).applyMatrix4(world));
                const offset = (slot+i)*20;
                rows.set(world.elements,offset);
                rows[offset+16] = r;
                rows[offset+17] = g;
                rows[offset+18] = b;
                rows[offset+19] = alpha;
            }
            hidden.push(part);
            part.visible = false;
        }
        palette.needsUpdate = true;
        mesh.visible = true;
    }

    function release({mesh,palette}) {
        scene.remove(mesh);
        mesh.geometry.dispose();
        mesh.material.dispose();
        palette.dispose();
    }

    return {
        prepare(roots) {
            groups.clear();
            visitAnomalyParts(roots,ANOMALY_BATCH_SIZE*2,collect);
            for (const [key,batch] of batches) {
                if ((groups.get(key)?.length || 0) >= 2) continue;
                release(batch);
                batches.delete(key);
            }
            for (const [key,sources] of groups) {
                if (sources.length < 2) continue;
                let batch = batches.get(key);
                if (!batch || batch.records.length !== sources.length || batch.records.some(({part,geometry,copies},i)=>
                    part !== sources[i] || part.geometry !== geometry || (part.isInstancedMesh ? part.count : 1) !== copies)) {
                    if (batch) release(batch);
                    batch = build(sources);
                    batches.set(key,batch);
                }
                update(batch);
            }
        },
        restore() {
            for (const part of hidden) part.visible = true;
            hidden.length = 0;
            for (const {mesh} of batches.values()) mesh.visible = false;
        },
        dispose() {
            this.restore();
            for (const batch of batches.values()) release(batch);
            batches.clear();
            groups.clear();
        },
    };
}
