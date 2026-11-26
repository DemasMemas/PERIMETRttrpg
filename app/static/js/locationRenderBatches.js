// Cached render-only batches of opaque model parts. Originals
// remain authoritative for picking, editing, floors, fog and physical shadows.
import { isFireObject } from './locationFire.js';

const BATCH_SIZE = 64;

export function cacheLocationSolidTransforms(root) {
    const savedPosition = root.position.clone();
    const savedRotation = root.quaternion.clone();
    const savedScale = root.scale.clone();
    const updateMatrix = root.updateMatrix;
    const updateMatrixWorld = root.updateMatrixWorld;
    root.userData.solidTransformRevision = 0;
    root.traverse(node => {
        node.updateMatrix();
        if (node !== root) node.matrixAutoUpdate = false;
    });
    root.updateMatrix = function () {
        if (savedPosition.equals(this.position) && savedRotation.equals(this.quaternion)
            && savedScale.equals(this.scale)) return;
        savedPosition.copy(this.position);
        savedRotation.copy(this.quaternion);
        savedScale.copy(this.scale);
        updateMatrix.call(this);
        this.userData.solidTransformRevision++;
    };
    root.updateMatrixWorld = function (force) {
        this.updateMatrix();
        if (force || this.matrixWorldNeedsUpdate) updateMatrixWorld.call(this, force);
    };
}

export function createLocationRenderBatches(THREE, scene, roots, storeyGroup = () => '', storeyIsCutAway = () => false) {
    const batches = new Map(), hidden = [], activeBatches = [];
    const occluded = [];
    const filteredBatches = new Set();
    const materials = new WeakMap();
    const batchMaterials = new Map();
    const watched = ['version', 'onBeforeCompile', 'roughness', 'metalness', 'side', 'vertexColors',
        'flatShading', 'alphaTest', 'depthTest', 'depthWrite', 'colorWrite', 'blending',
        'premultipliedAlpha', 'polygonOffset', 'polygonOffsetFactor', 'polygonOffsetUnits',
        'bumpScale', 'aoMapIntensity', 'lightMapIntensity', 'envMapIntensity', 'fog', 'toneMapped',
        'map', 'alphaMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap',
        'lightMap', 'bumpMap', 'envMap', 'emissiveIntensity'];
    const geometries = new WeakMap();
    let staticInputs = new WeakMap();
    let previous = [], displayed = [], previousByMesh = new Map();
    const visible = [], dynamicInputs = [];
    let frame = 0;
    const staticRoot = root => root.visible && root.userData?.locationObject?.type !== 'anomaly'
        && !isFireObject(root.userData?.locationObject) && !root.userData?.fireFlames;
    function materialKey(material) {
        if (!material?.isMeshStandardMaterial || !material.visible || material.transparent || material.opacity !== 1
            || material.clippingPlanes?.length || material.wireframe || material.displacementMap) return null;
        const cached = materials.get(material);
        if (cached && cached.r === material.emissive.r && cached.g === material.emissive.g
            && cached.b === material.emissive.b && cached.nx === material.normalScale.x
            && cached.ny === material.normalScale.y
            && watched.every((name, i) => material[name] === cached.watched[i])) return cached.key;
        // Only known shader extensions can share uniforms. Arbitrary callbacks
        // keep their original draw, even if their program cache keys coincide.
        let compile = material.onBeforeCompile;
        const fields = [];
        for (const name of ['portableLightBeam', 'directionalLightFieldPrototype', 'surfacePattern']) {
            const state = material.userData[name];
            if (!state) continue;
            if (!state.batchKey || state.compile !== compile) return null;
            fields.push(name, state.batchKey);
            compile = state.previousCompile;
        }
        if (compile !== THREE.Material.prototype.onBeforeCompile) return null;
        const maps = ['map', 'alphaMap', 'normalMap', 'roughnessMap', 'metalnessMap',
            'emissiveMap', 'aoMap', 'lightMap', 'bumpMap', 'displacementMap', 'envMap'];
        const values = [material.type, material.version, material.emissive.r, material.emissive.g, material.emissive.b,
            material.emissiveIntensity, material.roughness, material.metalness, material.side,
            material.vertexColors, material.flatShading, material.alphaTest, material.depthTest,
            material.depthWrite, material.colorWrite, material.blending, material.premultipliedAlpha,
            material.polygonOffset, material.polygonOffsetFactor, material.polygonOffsetUnits,
            material.normalScale.x, material.normalScale.y, material.bumpScale,
            material.displacementScale, material.displacementBias, material.aoMapIntensity,
            material.lightMapIntensity, material.envMapIntensity, material.fog, material.toneMapped,
            ...maps.map(name => material[name]?.id ?? ''), ...fields];
        const key = values.join(':');
        materials.set(material, { key, watched: watched.map(name => material[name]),
            r: material.emissive.r, g: material.emissive.g, b: material.emissive.b,
            nx: material.normalScale.x, ny: material.normalScale.y });
        return key;
    }
    function release(key, batch) {
        scene.remove(batch.mesh);
        batch.mesh.geometry.dispose(); // Only the derived render buffers.
        filteredBatches.delete(batch);
        const entry = batchMaterials.get(batch.appearance);
        if (--entry.uses === 0) {
            entry.material.dispose();
            batchMaterials.delete(batch.appearance);
        }
        batches.delete(key);
    }
    function geometryVersion(geometry) {
        const old = geometries.get(geometry);
        if (old?.frame === frame) return old;
        const attrs = geometry.attributes;
        if (old && old.index === geometry.index && old.indexVersion === geometry.index?.version
            && old.start === geometry.drawRange.start && old.count === geometry.drawRange.count) {
            let i = 0, unchanged = true;
            for (const name in attrs) {
                const attribute = attrs[name];
                if (name !== old.names[i] || attribute !== old.attributes[i] || attribute.version !== old.versions[i]) {
                    unchanged = false;
                    break;
                }
                i++;
            }
            if (unchanged && i === old.names.length) {
                old.frame = frame;
                return old;
            }
        }
        const names = Object.keys(attrs);
        const state = { frame, names, attributes: names.map(name => attrs[name]),
            versions: names.map(name => attrs[name].version), index: geometry.index,
            indexVersion: geometry.index?.version, start: geometry.drawRange.start, count: geometry.drawRange.count };
        geometries.set(geometry, state);
        return state;
    }
    function invalidateStaticInputs() {
        // Перекраска и замена светового поля меняют материалы на месте.
        staticInputs = new WeakMap();
    }
    function prepare(matricesCurrent = false, fadedRoots = null) {
        frame++;
        if (!matricesCurrent) scene.updateMatrixWorld();
        let visibleCount = 0, dynamicCount = 0;
        let staticEntries = null;
        function collect(root, mesh) {
            if (!mesh.isMesh || mesh.isSkinnedMesh || mesh.isInstancedMesh || mesh.customDepthMaterial
                || !mesh.material?.isMeshStandardMaterial || mesh.material.transparent || mesh.material.opacity !== 1) return;
            if (staticEntries) {
                staticEntries.push({ root, mesh, version: geometryVersion(mesh.geometry), stable: true });
            } else {
                const entry = dynamicInputs[dynamicCount] || (dynamicInputs[dynamicCount] = {});
                entry.root = root; entry.mesh = mesh; entry.version = geometryVersion(mesh.geometry);
                dynamicCount++;
                visible[visibleCount++] = entry;
            }
        }
        for (const root of roots()) {
            if (!root.visible || fadedRoots?.has(root)) continue;
            const cacheable = root.userData.cacheRenderInputs;
            if (cacheable && root.parent !== scene) continue;
            if (cacheable) {
                const transformRevision = root.userData.solidTransformRevision;
                let cached = staticInputs.get(root);
                if (!cached || cached.transformRevision !== transformRevision) {
                    staticEntries = [];
                    collectRoot(root);
                    cached = { transformRevision, entries: staticEntries };
                    staticInputs.set(root, cached);
                    staticEntries = null;
                }
                for (const entry of cached.entries) visible[visibleCount++] = entry;
            } else if (staticRoot(root)) collectRoot(root);
        }
        function collectRoot(root) {
            const child = root.children[0];
            if (!root.isMesh && root.children.length === 1 && child.children.length === 0) {
                if (child.visible) collect(root, child);
            } else root.traverseVisible(mesh => collect(root, mesh));
        }
        visible.length = visibleCount;
        dynamicInputs.length = dynamicCount;
        function matches(entry, old) {
            if (old?.staticInput === entry) return true;
            const { root, mesh, version } = entry;
            const m = mesh.material, c = m?.color, e = m?.emissive;
            const transformRevision = root.userData.solidTransformRevision;
            const same = old?.mesh === mesh && old.root === root && old.material === m && old.materialVersion === m?.version
                && old.compile === m?.onBeforeCompile && old.opacity === m?.opacity
                && old.transparent === m?.transparent && old.materialVisible === m?.visible
                && old.side === m?.side && old.roughness === m?.roughness && old.metalness === m?.metalness
                && old.er === e?.r && old.eg === e?.g && old.eb === e?.b
                && old.emissiveIntensity === m?.emissiveIntensity
                && old.geometry === mesh.geometry && old.version === version
                && old.r === c?.r && old.g === c?.g && old.b === c?.b
                && old.receiveShadow === mesh.receiveShadow && old.layers === mesh.layers.mask
                && old.renderOrder === mesh.renderOrder && old.rootOrder === root.renderOrder
                && (transformRevision === undefined ? mesh.matrixWorld.elements.every((v, j) => v === old.world[j])
                    : transformRevision === old.transformRevision);
            if (same) old.staticInput = entry.stable ? entry : null;
            return same;
        }
        function showActiveBatches() {
            for (const batch of activeBatches) {
                batch.mesh.visible = true;
                for (const { hiddenNode } of batch.records) { hidden.push(hiddenNode); hiddenNode.visible = false; }
            }
        }
        const unchanged = displayed.length === visible.length && visible.every((entry, i) => matches(entry, displayed[i]));
        if (unchanged) {
            showActiveBatches();
            return;
        }
        // Камера может снять с отрисовки целый этаж. Его буферы и все
        // соседние группы при этом сохраняют геометрию и материалы.
        if (visible.every(entry => matches(entry, previousByMesh.get(entry.mesh)))) {
            const present = new Set(visible.map(entry => entry.mesh));
            if (previous.every(entry => present.has(entry.mesh)
                || entry.root.parent === scene && storeyIsCutAway(entry.root))) {
                displayed = visible.map(entry => previousByMesh.get(entry.mesh));
                activeBatches.length = 0;
                for (const batch of batches.values()) {
                    if (batch.records.every(({source}) => present.has(source))) activeBatches.push(batch);
                }
                showActiveBatches();
                return;
            }
        }
        previous = visible.map(entry => {
            const { root, mesh, version } = entry;
            return {
                root, mesh, version, staticInput: entry.stable ? entry : null,
                materialVersion: mesh.material?.version, compile: mesh.material?.onBeforeCompile,
                opacity: mesh.material?.opacity, transparent: mesh.material?.transparent, materialVisible: mesh.material?.visible,
                side: mesh.material?.side, roughness: mesh.material?.roughness, metalness: mesh.material?.metalness,
                er: mesh.material?.emissive?.r, eg: mesh.material?.emissive?.g, eb: mesh.material?.emissive?.b,
                emissiveIntensity: mesh.material?.emissiveIntensity,
                material: mesh.material, geometry: mesh.geometry, r: mesh.material?.color?.r,
                g: mesh.material?.color?.g, b: mesh.material?.color?.b,
                receiveShadow: mesh.receiveShadow, layers: mesh.layers.mask, renderOrder: mesh.renderOrder,
                rootOrder: root.renderOrder, transformRevision: root.userData.solidTransformRevision,
                world: mesh.matrixWorld.elements.slice(),
            };
        });
        previousByMesh = new Map(previous.map(entry => [entry.mesh, entry]));
        displayed = previous;
        const groups = new Map();
        const rootStoreys = new Map();
        for (const { root, mesh, version } of visible) {
            if (mesh.matrixWorld.determinant() <= 0) continue;
            // The side-projected surface pattern uses mat3(modelMatrix)
            // for its normal. Keep non-uniform scales on the original path.
            if (mesh.material?.userData?.surfacePattern?.normal) {
                const e = mesh.matrixWorld.elements;
                const x = e[0] ** 2 + e[1] ** 2 + e[2] ** 2;
                const y = e[4] ** 2 + e[5] ** 2 + e[6] ** 2;
                const z = e[8] ** 2 + e[9] ** 2 + e[10] ** 2;
                if (Math.abs(x - y) + Math.abs(x - z) > 1e-8) continue;
            }
            const appearance = materialKey(mesh.material), geometry = mesh.geometry;
            if (appearance === null || geometry.drawRange.start !== 0
                || geometry.drawRange.count !== Infinity || Object.keys(geometry.morphAttributes).length) continue;
            if (version.batchLayout === undefined) {
                version.batchLayout = version.attributes.some(a => a.isInterleavedBufferAttribute || a.normalized
                    || !(a.array instanceof Float32Array)) || geometry.attributes.color?.itemSize === 4
                    ? null : [...version.names].sort().map(name => `${name}:${geometry.attributes[name].itemSize}`).join('|');
            }
            if (version.batchLayout === null) continue;
            // Spatial chunks retain frustum culling without rebuilding on
            // camera movement. A local edit invalidates only its own batches.
            const e = root.matrixWorld.elements;
            let storey = rootStoreys.get(root);
            if (storey === undefined) {
                storey = storeyGroup(root);
                rootStoreys.set(root, storey);
            }
            const key = [Math.floor(e[12] / BATCH_SIZE), Math.floor(e[14] / BATCH_SIZE), appearance,
                mesh.receiveShadow, mesh.layers.mask, mesh.renderOrder, root.renderOrder, version.batchLayout, storey].join(':');
            if (!groups.has(key)) groups.set(key, {appearance, sources: [], roots: storey ? new Set() : null});
            const group = groups.get(key);
            group.sources.push(mesh);
            group.roots?.add(root);
        }
        activeBatches.length = 0;
        for (const [key, batch] of batches) {
            if ((groups.get(key)?.sources.length || 0) >= 2) continue;
            // Группа этажа снова пригодится при отдалении камеры.
            if (batch.roots && [...batch.roots].every(root => root.parent === scene && storeyIsCutAway(root))) continue;
            release(key, batch);
        }
        for (const [key, {appearance, sources, roots}] of groups) {
            if (sources.length < 2) continue;
            let batch = batches.get(key);
            const changed = !batch || batch.records.length !== sources.length || sources.some((mesh, i) => {
                const r = batch.records[i], c = mesh.material.color;
                return r?.source !== mesh || r.geometry !== mesh.geometry || r.version !== geometryVersion(mesh.geometry)
                    || r.r !== c.r || r.g !== c.g || r.b !== c.b
                    || mesh.matrixWorld.elements.some((v, j) => v !== r.world[j]);
            });
            if (changed) {
                if (batch) release(key, batch);
                const source = sources[0], pieces = [];
                try {
                    for (const mesh of sources) {
                        const part = mesh.geometry.clone();
                        part.applyMatrix4(mesh.matrixWorld);
                        const n = part.attributes.position.count, color = new Float32Array(n * 3);
                        const existing = mesh.material.vertexColors ? part.attributes.color : null;
                        for (let i = 0; i < n; i++) {
                            color[i * 3] = mesh.material.color.r * (existing?.getX(i) ?? 1);
                            color[i * 3 + 1] = mesh.material.color.g * (existing?.getY(i) ?? 1);
                            color[i * 3 + 2] = mesh.material.color.b * (existing?.getZ(i) ?? 1);
                        }
                        part.setAttribute('color', new THREE.BufferAttribute(color, 3));
                        pieces.push(part);
                    }
                    const geometry = new THREE.BufferGeometry();
                    for (const name of Object.keys(pieces[0].attributes)) {
                        const attrs = pieces.map(p => p.attributes[name]);
                        const array = new Float32Array(attrs.reduce((n, a) => n + a.array.length, 0));
                        let offset = 0;
                        for (const a of attrs) { array.set(a.array, offset); offset += a.array.length; }
                        geometry.setAttribute(name, new THREE.BufferAttribute(array, attrs[0].itemSize));
                    }
                    const includesProps = sources.some(mesh => previousByMesh.get(mesh).root.userData.occlusionProp);
                    const starts = [];
                    if (includesProps || pieces.some(part => part.index)) {
                        // Переиспользуем вершины исходных треугольников при объединении деталей.
                        const vertexCount = geometry.attributes.position.count;
                        const indexCount = pieces.reduce((sum, part) => sum + (part.index?.count ?? part.attributes.position.count), 0);
                        const indices = vertexCount < 65535 ? new Uint16Array(indexCount) : new Uint32Array(indexCount);
                        let cursor = 0, baseVertex = 0;
                        for (const part of pieces) {
                            starts.push(cursor);
                            const count = part.attributes.position.count, sourceIndex = part.index?.array;
                            if (sourceIndex) {
                                for (const index of sourceIndex) indices[cursor++] = baseVertex + index;
                            } else {
                                for (let i = 0; i < count; i++) indices[cursor++] = baseVertex + i;
                            }
                            baseVertex += count;
                        }
                        starts.push(cursor);
                        const index = new THREE.BufferAttribute(indices, 1);
                        if (includesProps) index.setUsage(THREE.DynamicDrawUsage);
                        geometry.setIndex(index);
                    }
                    geometry.computeBoundingSphere();
                    let entry = batchMaterials.get(appearance);
                    if (!entry) {
                        const material = source.material.clone();
                        material.color.setHex(0xffffff);
                        material.vertexColors = true;
                        material.onBeforeCompile = source.material.onBeforeCompile;
                        material.customProgramCacheKey = source.material.customProgramCacheKey;
                        entry = {material, uses: 0};
                        batchMaterials.set(appearance, entry);
                    }
                    entry.uses++;
                    const mesh = new THREE.Mesh(geometry, entry.material);
                    mesh.receiveShadow = source.receiveShadow;
                    mesh.castShadow = false; // Sun and lamp passes use originals.
                    mesh.layers.mask = source.layers.mask;
                    mesh.renderOrder = source.renderOrder;
                    mesh.matrixAutoUpdate = false;
                    mesh.raycast = () => {};
                    mesh.userData.locationRenderBatch = true;
                    scene.add(mesh);
                    batch = {mesh, roots, appearance, includesProps, records: sources.map((source, i) => {
                        const parent = source.parent;
                        // У сплошной детали из одного меша не нужен ещё один проход дерева рендера.
                        const hideParent = parent?.parent === scene && parent.children.length === 1
                            && parent.userData.solidTransformRevision !== undefined;
                        return {source, hiddenNode: hideParent ? parent : source,
                            root: previousByMesh.get(source).root, start: starts[i], end: starts[i + 1],
                            geometry: source.geometry, version: geometryVersion(source.geometry),
                            r: source.material.color.r, g: source.material.color.g, b: source.material.color.b,
                            world: source.matrixWorld.elements.slice()};
                    })};
                    batches.set(key, batch);
                } finally { for (const part of pieces) part.dispose(); }
            }
            batch.mesh.visible = true;
            activeBatches.push(batch);
            for (const {hiddenNode} of batch.records) { hidden.push(hiddenNode); hiddenNode.visible = false; }
        }
    }
    function restore() {
        for (const root of hidden) root.visible = true;
        hidden.length = 0;
        for (const batch of activeBatches) batch.mesh.visible = false;
    }
    function withOriginals(draw) {
        for (const mesh of hidden) mesh.visible = true;
        for (const root of occluded) root.visible = true;
        try { return draw(); }
        finally {
            for (const mesh of hidden) mesh.visible = false;
            for (const root of occluded) root.visible = false;
        }
    }
    function restoreIndices(batch) {
        const geometry = batch.mesh.geometry;
        geometry.index.array.set(batch.fullIndices);
        geometry.index.needsUpdate = true;
        geometry.setDrawRange(0, Infinity);
        batch.occlusion = null;
        filteredBatches.delete(batch);
    }
    function clearOccludedIndices() {
        for (const batch of filteredBatches) restoreIndices(batch);
    }
    function filterIndices(batch, hiddenProps) {
        if (batch.occlusion === hiddenProps) return;
        if (!batch.records.some(({ root }) => hiddenProps.has(root))) {
            if (filteredBatches.has(batch)) restoreIndices(batch);
            batch.occlusion = hiddenProps;
            return;
        }
        // Вершинные буферы остаются прежними. Меняется только список треугольников видимого кадра.
        const geometry = batch.mesh.geometry, target = geometry.index.array;
        const full = batch.fullIndices ||= target.slice();
        let cursor = 0;
        for (const {root, start, end} of batch.records) {
            if (hiddenProps.has(root)) continue;
            target.set(full.subarray(start, end), cursor);
            cursor += end - start;
        }
        geometry.setDrawRange(0, cursor);
        geometry.index.needsUpdate = true;
        batch.occlusion = hiddenProps;
        filteredBatches.add(batch);
    }
    function withOccludedProps(hiddenProps, draw, filterShared = true) {
        const hiddenBatches = [];
        for (const root of hiddenProps) {
            if (root.visible) { root.visible = false; occluded.push(root); }
        }
        for (const batch of activeBatches) {
            if (!batch.includesProps) continue;
            if (batch.records.every(({ root }) => hiddenProps.has(root))) {
                batch.mesh.visible = false;
                hiddenBatches.push(batch.mesh);
            } else if (filterShared) filterIndices(batch, hiddenProps);
        }
        try { return draw(); }
        finally {
            for (const root of occluded) root.visible = true;
            occluded.length = 0;
            for (const mesh of hiddenBatches) mesh.visible = true;
        }
    }
    return { prepare, restore, withOriginals, withOccludedProps, clearOccludedIndices, invalidateStaticInputs,
        dispose() { restore(); for (const [key, batch] of batches) release(key, batch); } };
}
