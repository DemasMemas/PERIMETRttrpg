// Cached render-only batches of opaque model parts. Originals
// remain authoritative for picking, editing, floors, fog and physical shadows.
import { isFireObject } from './locationFire.js';
import { createLocationBatchFade } from './locationStoreyFade.js';

const BATCH_SIZE = 128;
const SECTIONS_PER_AXIS = 4;

export function cacheLocationSolidTransforms(root, transformChanged) {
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
        transformChanged?.(this);
    };
    root.updateMatrixWorld = function (force) {
        this.updateMatrix();
        if (force || this.matrixWorldNeedsUpdate) updateMatrixWorld.call(this, force);
    };
}

export function createLocationRenderBatches(THREE, scene, roots, storeyGroup = () => '',
    {multiDrawBuildings = false, batchFloors = false, batchSize = BATCH_SIZE, cachedVisibility = true,
        partialIndexUpload = true, batchFloorMarks = true, sharedStoreyLight = false, staticLayer = null,
        storeyFadeSamples = null, reuseIndexSelection = true, skipSolidCoverage = true, reuseIndexPrefix = true,
        indexDrawRangeLimit = 0} = {}) {
    const sectionSize = batchSize / SECTIONS_PER_AXIS;
    const batches = new Map(), hidden = [], activeBatches = [];
    const fullyBatchedRoots = new Set();
    let selectedOriginals = [];
    const occluded = [];
    const filteredBatches = new Set();
    const cameraFilteredBatches = new Set(), cameraHidden = [];
    const distantRoofs = new Set();
    const frustum = new THREE.Frustum(), projection = new THREE.Matrix4();
    const projectionView = new THREE.Matrix4();
    let viewRevision = 0;
    const cameraStats = {groups: 0, sections: 0, roofs: 0};
    const materials = new WeakMap();
    const batchMaterials = new Map();
    const sourceBatches = new WeakMap();
    const watched = ['version', 'onBeforeCompile', 'customProgramCacheKey', 'roughness', 'metalness', 'side',
        'flatShading', 'alphaTest', 'depthTest', 'depthWrite', 'colorWrite', 'blending',
        'depthFunc', 'dithering', 'alphaToCoverage', 'normalMapType', 'premultipliedAlpha',
        'polygonOffset', 'polygonOffsetFactor', 'polygonOffsetUnits',
        'bumpScale', 'aoMapIntensity', 'lightMapIntensity', 'envMapIntensity', 'fog', 'toneMapped',
        'opacity', 'transparent', 'forceSinglePass', 'map', 'alphaMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap',
        'lightMap', 'bumpMap', 'envMap', 'emissiveIntensity'];
    const geometries = new WeakMap();
    let staticInputs = new WeakMap();
    let previous = [], displayed = [], previousByMesh = new Map();
    const visible = [], inputs = [], dynamicInputs = [];
    let retained = null;
    let reused = false;
    let indexUploads = 0, indexUploadBytes = 0;
    let previousOcclusionA, previousOcclusionB, combinedOcclusion;
    const drawParent = staticLayer?.group || scene;
    const batchFade = storeyFadeSamples === null ? null : createLocationBatchFade(THREE, storeyFadeSamples, skipSolidCoverage);
    let frame = 0;
    const staticRoot = root => root.userData?.locationObject?.type !== 'anomaly'
        && !isFireObject(root.userData?.locationObject) && !root.userData?.fireFlames;
    function isFloorMark(mesh) {
        const m = mesh.material;
        return batchFloorMarks && mesh.userData.surfaceMarks && m?.transparent && m.forceSinglePass
            && m.vertexColors && !m.depthWrite && m.blending === THREE.NormalBlending
            && mesh.geometry.attributes.color?.itemSize === 4;
    }
    function materialKey(material, floorMark) {
        if (!material?.isMeshStandardMaterial || !material.visible || !floorMark && (material.transparent || material.opacity !== 1)
            || material.clippingPlanes?.length || material.wireframe || material.displacementMap
            || material.stencilWrite || material.alphaHash || ![THREE.NoBlending, THREE.NormalBlending].includes(material.blending)) return null;
        if (material.userData.interiorFloorShape && !batchFloors) return null;
        const cached = materials.get(material);
        if (cached && cached.r === material.emissive.r && cached.g === material.emissive.g
            && cached.b === material.emissive.b && cached.nx === material.normalScale.x
            && cached.ny === material.normalScale.y
            && watched.every((name, i) => material[name] === cached.watched[i])) return cached;
        // Only known shader extensions can share uniforms. Arbitrary callbacks
        // keep their original draw, even if their program cache keys coincide.
        let compile = material.onBeforeCompile;
        const fields = [];
        let normal = false;
        const {portableLightBeam, directionalLightFieldPrototype, surfacePattern} = material.userData;
        const wrappers = [portableLightBeam, directionalLightFieldPrototype, surfacePattern];
        while (compile !== THREE.Material.prototype.onBeforeCompile) {
            const state = compile?.locationBatch ?? wrappers.find(state => state?.compile === compile);
            if (!state?.batchKey) return null;
            // В общей группе каждая деталь читает свой слой того же атласа.
            fields.push(sharedStoreyLight && state === directionalLightFieldPrototype && state.atlasKey !== undefined
                ? `floor-field:${state.atlasKey}` : state.batchKey);
            normal ||= Boolean(state.normal);
            compile = state.previousCompile;
        }
        const maps = ['map', 'alphaMap', 'normalMap', 'roughnessMap', 'metalnessMap',
            'emissiveMap', 'aoMap', 'lightMap', 'bumpMap', 'displacementMap', 'envMap'];
        // Ревизия отмечает загрузку и правки, но не меняет внешний вид сама по себе.
        // Исходный цвет и наличие vertexColors учитываются при заполнении общего атрибута.
        const values = [material.type, material.customProgramCacheKey(), material.emissive.r, material.emissive.g, material.emissive.b,
            material.emissiveIntensity, material.roughness, material.metalness, material.side,
            material.flatShading, material.alphaTest, material.depthTest, material.depthFunc,
            material.dithering, material.alphaToCoverage, material.normalMapType,
            material.depthWrite, material.colorWrite, material.blending, material.premultipliedAlpha,
            material.polygonOffset, material.polygonOffsetFactor, material.polygonOffsetUnits,
            material.normalScale.x, material.normalScale.y, material.bumpScale,
            material.displacementScale, material.displacementBias, material.aoMapIntensity,
            material.lightMapIntensity, material.envMapIntensity, material.fog, material.toneMapped,
            material.transparent, material.opacity, material.forceSinglePass,
            ...maps.map(name => material[name]?.id ?? ''), fields];
        const result = { key: JSON.stringify(values), normal, watched: watched.map(name => material[name]),
            r: material.emissive.r, g: material.emissive.g, b: material.emissive.b,
            nx: material.normalScale.x, ny: material.normalScale.y };
        materials.set(material, result);
        return result;
    }
    function release(key, batch) {
        drawParent.remove(batch.mesh);
        if (batch.mesh.isBatchedMesh) batch.mesh.dispose();
        else {
            batch.nearGeometry.dispose();
            batch.farGeometry?.dispose();
        }
        for (const record of batch.records) {
            if (sourceBatches.get(record.source)?.batch === batch) sourceBatches.delete(record.source);
        }
        filteredBatches.delete(batch);
        cameraFilteredBatches.delete(batch);
        distantRoofs.delete(batch);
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
        retained = null;
    }
    function spatialSections(sources, pieces) {
        if (sources.length < 8) return null;
        const sections = new Map();
        const bits = sources.map(mesh => {
            const e = previousByMesh.get(mesh).root.matrixWorld.elements;
            const x = Math.floor(e[12] / sectionSize) & (SECTIONS_PER_AXIS - 1);
            const z = Math.floor(e[14] / sectionSize) & (SECTIONS_PER_AXIS - 1);
            const bit = 1 << (z * SECTIONS_PER_AXIS + x);
            if (!sections.has(bit)) sections.set(bit, new THREE.Box3());
            return bit;
        });
        if (sections.size < 2) return null;
        pieces.forEach((part, i) => {
            part.computeBoundingBox();
            const bounds = part.boundingBox;
            const waveOffsets = part.getAttribute('roofWaveOffset');
            if (waveOffsets) {
                let min = 0, max = 0;
                for (const offset of waveOffsets.array) { min = Math.min(min, offset); max = Math.max(max, offset); }
                bounds.min.y -= max;
                bounds.max.y -= min;
            }
            sections.get(bits[i]).union(bounds);
        });
        return {sections, bits, all: bits.reduce((mask, bit) => mask | bit, 0)};
    }
    function updateBatchTransforms(batch, changedRecords) {
        const geometry = batch.mesh.geometry;
        for (const record of changedRecords) {
            const {source, vertexStart, sectionBit} = record;
            const transformed = source.geometry.clone();
            try {
                transformed.applyMatrix4(source.matrixWorld);
                for (const name of ['position', 'normal', 'tangent']) {
                    const part = transformed.getAttribute(name);
                    if (!part) continue;
                    const attribute = geometry.getAttribute(name);
                    const start = vertexStart * part.itemSize;
                    attribute.array.set(part.array, start);
                    attribute.addUpdateRange(start, part.array.length);
                    attribute.needsUpdate = true;
                }
                // Достаточно расширить общие границы на новое положение детали.
                // Их точная подгонка произойдёт при следующей замене геометрии.
                transformed.computeBoundingSphere();
                geometry.boundingSphere.union(transformed.boundingSphere);
                if (batch.spatial) {
                    transformed.computeBoundingBox();
                    batch.spatial.sections.get(sectionBit).union(transformed.boundingBox);
                    batch.cullingRevision = -1;
                }
                record.world = source.matrixWorld.elements.slice();
            } finally {
                transformed.dispose();
            }
        }
    }
    function updateRigidTransforms(root, previousPosition) {
        const inputs = staticInputs.get(root);
        const revision = root.userData.solidTransformRevision;
        if (inputs?.transformRevision !== revision - 1) return;
        if (previousPosition && (Math.floor(previousPosition.x / sectionSize) !== Math.floor(root.position.x / sectionSize)
            || Math.floor(previousPosition.z / sectionSize) !== Math.floor(root.position.z / sectionSize)
            || inputs.entries.some(({mesh}) => {
                const saved = previousByMesh.get(mesh), color = mesh.material.color;
                return !saved || saved.r !== color.r || saved.g !== color.g || saved.b !== color.b;
            }))) return;
        const changed = new Map();
        for (const {mesh} of inputs.entries) {
            const saved = previousByMesh.get(mesh);
            if (saved?.root !== root) continue;
            saved.transformRevision = revision;
            const matrix = mesh.matrixWorld.elements;
            if (matrix.every((value, i) => value === saved.world[i])) continue;
            saved.world = matrix.slice();
            const grouped = sourceBatches.get(mesh);
            if (!grouped) continue;
            if (!changed.has(grouped.batch)) changed.set(grouped.batch, []);
            changed.get(grouped.batch).push(grouped.record);
        }
        for (const [batch, records] of changed) updateBatchTransforms(batch, records);
        inputs.transformRevision = revision;
    }
    function mergedGeometry(pieces, starts) {
        const geometry = new THREE.BufferGeometry();
        for (const [name, first] of Object.entries(pieces[0].attributes)) {
            const attrs = pieces.map(part => part.attributes[name]);
            const array = new Float32Array(attrs.reduce((size, attr) => size + attr.array.length, 0));
            let offset = 0;
            for (const attr of attrs) {
                array.set(attr.array, offset);
                offset += attr.array.length;
            }
            geometry.setAttribute(name, new THREE.BufferAttribute(array, first.itemSize));
        }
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
        geometry.setIndex(new THREE.BufferAttribute(indices, 1).setUsage(THREE.DynamicDrawUsage));
        geometry.computeBoundingSphere();
        return geometry;
    }
    function makeMultiDrawMesh(pieces, material, drawIds) {
        const vertexCount = pieces.reduce((sum, part) => sum + part.attributes.position.count, 0);
        const indexCount = pieces.reduce((sum, part) => sum + (part.index?.count || 0), 0);
        const mesh = new THREE.BatchedMesh(pieces.length, vertexCount, indexCount, material);
        // Держим отсечение на уровне секторов, чтобы при каждом проходе
        // камеры не проверять и не пересортировывать каждую стену.
        mesh.perObjectFrustumCulled = false;
        mesh.sortObjects = false;
        for (const piece of pieces) drawIds.push(mesh.addGeometry(piece));
        mesh.computeBoundingSphere();
        return mesh;
    }
    function writeInteriorFloorAttributes(piece, source) {
        const data = source.material.userData.interiorFloorShape;
        if (!data) return;
        const points = source.geometry.attributes.position;
        const shade = source.material.userData.interiorShade.value;
        const local = new Float32Array(points.count * 4), shape = new Float32Array(points.count * 4);
        for (let i = 0; i < points.count; i++) {
            const j = i * 4;
            local[j] = points.getX(i); local[j + 1] = points.getZ(i);
            local[j + 2] = shade; local[j + 3] = data.hasEntrance;
            shape.set(data.shape, j);
        }
        piece.setAttribute('locationFloorLocal',new THREE.BufferAttribute(local,4));
        piece.setAttribute('locationFloorShape',new THREE.BufferAttribute(shape,4));
    }
    function supportsBatchFade(material) {
        // Стекло и материалы с собственным порогом прозрачности сохраняют исходный проход.
        return batchFade && !material.transparent && !material.alphaTest;
    }
    function prepare(matricesCurrent = false, fadedRoots = null, stamp) {
        indexUploads = indexUploadBytes = 0;
        const rebuilt = prepareBatches(matricesCurrent, fadedRoots, stamp);
        batchFade?.update(fadedRoots);
        return rebuilt;
    }
    function prepareBatches(matricesCurrent, fadedRoots, stamp) {
        reused = false;
        frame++;
        if (!matricesCurrent) scene.updateMatrixWorld();
        let visibleCount = 0, inputCount = 0, dynamicCount = 0;
        let staticEntries = null;
        const retain = staticLayer && stamp !== undefined;
        const rootList = roots();
        if (retain && retained?.stamp === stamp && retained.layerRevision === staticLayer.revision
            && retained.rootList === rootList && rootList.length === retained.rootCount
            && (fadedRoots?.size || 0) === retained.faded.size
            && (!fadedRoots || [...fadedRoots.keys()].every(root=>retained.faded.has(root)))) {
            for (const root of retained.dynamicRoots) collectDynamic(root);
            let same = inputCount === retained.dynamicMeshes.length && visibleCount === retained.dynamicVisible.length;
            for (let i=0;same && i<inputCount;i++) {
                same = inputs[i].mesh === retained.dynamicMeshes[i] && matches(inputs[i],previousByMesh.get(inputs[i].mesh));
            }
            for (let i=0;same && i<visibleCount;i++) same = visible[i].mesh === retained.dynamicVisible[i];
            if (same) {
                reused = true;
                showActiveBatches();
                return;
            }
            visibleCount = inputCount = dynamicCount = 0;
        }
        const dynamicRoots = retain ? [] : null;

        function collect(root, mesh, displayed) {
            if (!mesh.isMesh || mesh.isSkinnedMesh || mesh.isInstancedMesh || mesh.customDepthMaterial
                || mesh.locationTreeLod
                || !mesh.material?.isMeshStandardMaterial
                || (mesh.material.transparent || mesh.material.opacity !== 1) && !isFloorMark(mesh)) return;
            if (staticEntries) {
                staticEntries.push({ root, mesh, version: geometryVersion(mesh.geometry), stable: true });
            } else {
                const entry = dynamicInputs[dynamicCount] || (dynamicInputs[dynamicCount] = {});
                entry.root = root; entry.mesh = mesh; entry.version = geometryVersion(mesh.geometry);
                dynamicCount++;
                if (displayed && (!fadedRoots?.has(root) || supportsBatchFade(mesh.material))) visible[visibleCount++] = entry;
                inputs[inputCount++] = entry;
            }
        }
        for (const root of rootList) {
            const roofHidden = root.userData.pickRoofOpacity === 0;
            const displayed = root.visible && !roofHidden;
            const cacheable = root.userData.cacheRenderInputs;
            if (cacheable && root.parent !== scene) continue;
            if (cacheable) {
                const transformRevision = root.userData.solidTransformRevision;
                let cached = staticInputs.get(root);
                if (!cached || cached.transformRevision !== transformRevision) {
                    staticEntries = [];
                    const rendered = collectRoot(root, roofHidden);
                    cached = { transformRevision, entries: staticEntries, rendered };
                    staticInputs.set(root, cached);
                    staticEntries = null;
                }
                for (const entry of cached.entries) {
                    inputs[inputCount++] = entry;
                    if (displayed && (!fadedRoots?.has(root) || supportsBatchFade(entry.mesh.material))) visible[visibleCount++] = entry;
                }
            } else if (staticRoot(root)) {
                dynamicRoots?.push(root);
                collectRoot(root, roofHidden, displayed);
            }
        }
        function collectDynamic(root) {
            const roofHidden = root.userData.pickRoofOpacity === 0;
            collectRoot(root,roofHidden,root.visible && !roofHidden);
        }
        function collectRoot(root, roofHidden, displayed) {
            const child = root.children[0];
            let rendered = 0;
            const visit = (node, shown = displayed) => {
                if (node.isMesh || node.isLine || node.isPoints || node.isSprite || node.isLight || node.isLOD) rendered++;
                collect(root,node,shown);
            };
            if (!root.isMesh && root.children.length === 1 && child.children.length === 0) {
                if (child.visible && !roofHidden) visit(child);
                else if ((roofHidden || root.userData.floorAttachedMeshes) && child.userData.physicalShadow?.visible) {
                    visit(child,false);
                }
            } else if (roofHidden) {
                root.traverse(node=>{if(node.userData.physicalShadow?.visible)visit(node);});
            } else if (root.userData.floorAttachedMeshes) {
                // Обломки проёмов тоже скрываются при разрезе этажа. Их
                // место в буфере и порядок обхода при этом не меняются.
                const walk = (node, shown) => {
                    const nodeShown = shown && node.visible;
                    if (!node.visible && !node.userData.physicalShadow?.visible) return;
                    visit(node, nodeShown);
                    for (const child of node.children) walk(child,nodeShown);
                };
                for (const child of root.children) walk(child,displayed);
            } else {
                const wasVisible = root.visible;
                root.visible = true;
                try { root.traverseVisible(visit); }
                finally { root.visible = wasVisible; }
            }
            return rendered;
        }
        visible.length = visibleCount;
        inputs.length = inputCount;
        dynamicInputs.length = dynamicCount;
        retained = retain ? {stamp,layerRevision:staticLayer.revision,rootList,rootCount:rootList.length,
            dynamicRoots,dynamicMeshes:dynamicInputs.map(entry=>entry.mesh),
            dynamicVisible:visible.filter(entry=>!entry.stable).map(entry=>entry.mesh),faded:new Set(fadedRoots?.keys())} : null;
        function matches(entry, old) {
            if (old?.staticInput === entry && old.material === entry.mesh.material
                && old.materialVersion === entry.mesh.material?.version) return true;
            const { root, mesh, version } = entry;
            const m = mesh.material, c = m?.color, e = m?.emissive;
            const transformRevision = root.userData.solidTransformRevision;
            const same = old?.mesh === mesh && old.root === root && old.material === m && old.materialVersion === m?.version
                && old.compile === m?.onBeforeCompile && old.opacity === m?.opacity
                && old.transparent === m?.transparent && old.materialVisible === m?.visible
                && old.vertexColors === m?.vertexColors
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
            if (cachedVisibility) {
                for (const node of selectedOriginals) {
                    hidden.push(node);
                    node.visible = false;
                }
                for (const batch of activeBatches) batch.mesh.visible = true;
                return;
            }
            for (const root of fullyBatchedRoots) {
                hidden.push(root);
                root.visible = false;
            }
            for (const batch of activeBatches) {
                batch.mesh.visible = true;
                for (const { root, hiddenNode } of batch.visibleRecords || batch.records) {
                    if (fullyBatchedRoots.has(root)) continue;
                    hidden.push(hiddenNode);
                    hiddenNode.visible = false;
                }
            }
        }
        function selectDisplayedBatches() {
            displayed = visible.map(entry=>entry.mesh);
            const present = new Set(displayed);
            activeBatches.length = 0;
            for (const batch of batches.values()) {
                const records = batch.records.filter(({source})=>present.has(source));
                if (records.length < 2) continue;
                batch.visibleRecords = records.length === batch.records.length ? null : records;
                filterIndices(batch,null);
                activeBatches.push(batch);
            }
            collectFullyBatchedRoots();
            if (cachedVisibility) {
                const nodes = new Set(fullyBatchedRoots);
                for (const batch of activeBatches) {
                    for (const {root,hiddenNode} of batch.visibleRecords || batch.records) {
                        if (!fullyBatchedRoots.has(root)) nodes.add(hiddenNode);
                    }
                }
                selectedOriginals = [...nodes];
                staticLayer?.setOriginals(selectedOriginals);
            }
        }
        // Отсечение меняет только выбранные диапазоны индексов. Непрозрачная
        // геометрия этажа сохраняется и при скрытии, и во время плавного разреза.
        if (previous.length === inputs.length && inputs.every((entry,i)=>matches(entry,previous[i]))) {
            if (displayed.length !== visible.length || visible.some((entry,i)=>entry.mesh !== displayed[i])) {
                selectDisplayedBatches();
            }
            showActiveBatches();
            return;
        }
        previous = inputs.map(entry => {
            const { root, mesh, version } = entry;
            const saved = previousByMesh.get(mesh);
            if (matches(entry, saved)) return saved;
            return {
                root, mesh, version, staticInput: entry.stable ? entry : null,
                materialVersion: mesh.material?.version, compile: mesh.material?.onBeforeCompile,
                opacity: mesh.material?.opacity, transparent: mesh.material?.transparent, materialVisible: mesh.material?.visible,
                vertexColors: mesh.material?.vertexColors,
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
        const groups = new Map();
        const rootStoreys = new Map();
        function batchPlacement(root, mesh, version) {
            if (mesh.matrixWorld.determinant() <= 0) return null;
            const floorMark = isFloorMark(mesh);
            const appearance = materialKey(mesh.material,floorMark), geometry = mesh.geometry;
            if (appearance === null || geometry.drawRange.start !== 0
                || geometry.drawRange.count !== Infinity || Object.keys(geometry.morphAttributes).length) return null;
            // Процедурный износ и проекция на стены читают обычную матрицу модели.
            // Для растянутых деталей она даёт другую нормаль после запекания вершин.
            if (appearance.normal) {
                const e = mesh.matrixWorld.elements;
                const x = e[0] ** 2 + e[1] ** 2 + e[2] ** 2;
                const y = e[4] ** 2 + e[5] ** 2 + e[6] ** 2;
                const z = e[8] ** 2 + e[9] ** 2 + e[10] ** 2;
                if (Math.abs(x - y) + Math.abs(x - z) > 1e-8) return null;
            }
            if (version.batchLayout === undefined) {
                version.batchLayout = version.attributes.some(a => a.isInterleavedBufferAttribute || a.normalized
                    || !(a.array instanceof Float32Array)) || geometry.attributes.color && geometry.attributes.color.itemSize !== (floorMark ? 4 : 3)
                    ? null : version.names.filter(name => name !== 'color').sort()
                        .map(name => `${name}:${geometry.attributes[name].itemSize}`).join('|');
            }
            if (version.batchLayout === null) return null;
            // Spatial chunks retain frustum culling without rebuilding on
            // camera movement. A local edit invalidates only its own batches.
            const e = root.matrixWorld.elements;
            let storey = rootStoreys.get(root);
            if (storey === undefined) {
                storey = storeyGroup(root);
                rootStoreys.set(root, storey);
            }
            const key = [Math.floor(e[12] / batchSize), Math.floor(e[14] / batchSize), appearance.key,
                mesh.receiveShadow, mesh.layers.mask, mesh.renderOrder, root.renderOrder, version.batchLayout, storey];
            // Кровля со своим дальним буфером остаётся отдельной группой.
            if (mesh.locationRoofLod) key.push('roof-lod');
            const multiDraw = multiDrawBuildings && root.userData.cacheRenderInputs
                && ['wall','floor','roof','ceiling','stairs'].includes(root.userData.locationObject?.type)
                && !floorMark && !geometry.attributes.roofWaveOffset;
            if (multiDraw) key.push('building', Boolean(geometry.index));
            return {key:key.join(':'), appearance:appearance.key, storey, multiDraw};
        }
        for (const saved of previous) {
            const {root, mesh, version, staticInput} = saved;
            const placement = staticInput && saved.placement !== undefined ? saved.placement : batchPlacement(root, mesh, version);
            if (staticInput) saved.placement = placement;
            if (!placement) continue;
            const {key, appearance, storey, multiDraw} = placement;
            if (!groups.has(key)) groups.set(key, {appearance, sources: [], roots: storey ? new Set() : null, multiDraw});
            const group = groups.get(key);
            group.sources.push(mesh);
            group.roots?.add(root);
        }
        activeBatches.length = 0;
        for (const [key, batch] of batches) {
            if ((groups.get(key)?.sources.length || 0) >= 2) continue;
            release(key, batch);
        }
        let rebuilt = 0;
        for (const [key, {appearance: originalAppearance, sources, roots, multiDraw}] of groups) {
            if (sources.length < 2) continue;
            const native = multiDraw && sources.length >= 4;
            const appearance = native ? originalAppearance + ':multi-draw' : originalAppearance;
            let batch = batches.get(key);
            const transforms = [];
            const changed = !batch || batch.records.length !== sources.length || sources.some((mesh, i) => {
                const r = batch.records[i], c = mesh.material.color;
                if (r.source !== mesh || r.geometry !== mesh.geometry || r.version !== geometryVersion(mesh.geometry)
                    || r.r !== c.r || r.g !== c.g || r.b !== c.b || r.vertexColors !== mesh.material.vertexColors
                    || r.floorShade !== mesh.material.userData.interiorShade?.value) return true;
                if (mesh.matrixWorld.elements.some((v, j) => v !== r.world[j])) {
                    if (!r.root.userData.doorLeaf) return true;
                    transforms.push(r);
                }
                return false;
            });
            if (!changed && transforms.length) updateBatchTransforms(batch, transforms);
            if (changed) {
                const source = sources[0], pieces = [], distantPieces = [];
                const hasRoofLod = !native && sources.every(mesh=>mesh.locationRoofLod);
                const fadesInBatch = supportsBatchFade(source.material);
                try {
                    function addPiece(mesh, geometry, target) {
                        const part = geometry.clone();
                        part.applyMatrix4(mesh.matrixWorld);
                        const existing = mesh.material.vertexColors ? part.attributes.color : null;
                        const n = part.attributes.position.count, stride = existing?.itemSize === 4 ? 4 : 3;
                        const color = new Float32Array(n * stride);
                        for (let i = 0; i < n; i++) {
                            color[i * stride] = mesh.material.color.r * (existing?.getX(i) ?? 1);
                            color[i * stride + 1] = mesh.material.color.g * (existing?.getY(i) ?? 1);
                            color[i * stride + 2] = mesh.material.color.b * (existing?.getZ(i) ?? 1);
                            if (stride === 4) color[i * stride + 3] = existing.getW(i);
                        }
                        part.setAttribute('color', new THREE.BufferAttribute(color, stride));
                        if (fadesInBatch) {
                            const slot = batchFade.register(previousByMesh.get(mesh).root);
                            part.setAttribute('locationStoreySlot', new THREE.BufferAttribute(new Float32Array(n).fill(slot), 1));
                        }
                        const field = sharedStoreyLight && mesh.material.userData.directionalLightFieldPrototype;
                        if (field?.atlasKey !== undefined) {
                            const layers = new Float32Array(n * 2);
                            for (let i=0;i<n;i++) {
                                layers[i*2] = field.fieldLayer;
                                layers[i*2+1] = field.fieldBaseY;
                            }
                            part.setAttribute('locationDirectionalFieldLayer',new THREE.BufferAttribute(layers,2));
                        }
                        writeInteriorFloorAttributes(part, mesh);
                        target.push(part);
                    }
                    for (const mesh of sources) {
                        addPiece(mesh,mesh.geometry,pieces);
                        if (hasRoofLod) addPiece(mesh,mesh.locationRoofLod,distantPieces);
                    }
                    const includesProps = sources.some(mesh => {
                        const data = previousByMesh.get(mesh).root.userData;
                        return data.occlusionProp || data.buildingInteriorLod || data.layoutDoorLod || data.windowLod;
                    });
                    const spatial = spatialSections(sources, pieces);
                    const starts = [], farStarts = [], drawIds = [];
                    let entry = batchMaterials.get(appearance);
                    if (!entry) {
                        const material = source.material.clone();
                        material.color.setHex(0xffffff);
                        material.vertexColors = true;
                        if (source.material.userData.interiorFloorShape) material.defines.LOCATION_BATCHED_FLOOR = '';
                        if (sharedStoreyLight && source.material.userData.directionalLightFieldPrototype?.atlasKey !== undefined) {
                            material.defines.LOCATION_BATCHED_DIRECTIONAL_FIELD = '';
                        }
                        material.onBeforeCompile = source.material.onBeforeCompile;
                        material.customProgramCacheKey = source.material.customProgramCacheKey;
                        if (fadesInBatch) batchFade.decorate(material);
                        entry = {material, uses: 0};
                        batchMaterials.set(appearance, entry);
                    }
                    entry.uses++;
                    const mesh = native ? makeMultiDrawMesh(pieces, entry.material, drawIds)
                        : new THREE.Mesh(mergedGeometry(pieces, starts), entry.material);
                    if (hasRoofLod) mesh.geometry.computeBoundingBox();
                    mesh.visible = false;
                    mesh.receiveShadow = source.receiveShadow;
                    mesh.castShadow = false; // Sun and lamp passes use originals.
                    mesh.layers.mask = source.layers.mask;
                    mesh.renderOrder = source.renderOrder;
                    mesh.matrixAutoUpdate = false;
                    mesh.raycast = () => {};
                    mesh.userData.locationRenderBatch = true;
                    if (source.userData.surfaceMarks) mesh.userData.locationFloorMarksBatch = true;
                    // Новый буфер использует тот же материал. Сохраняем шейдер
                    // при замене геометрии даже у единственной группы.
                    if (batch) release(key, batch);
                    drawParent.add(mesh);
                    let vertexStart = 0;
                    batch = {mesh, roots, appearance, includesProps, spatial, nearGeometry:mesh.geometry,
                        farGeometry:hasRoofLod ? mergedGeometry(distantPieces,farStarts) : null, records:sources.map((source, i) => {
                        const parent = source.parent;
                        // У сплошной детали из одного меша не нужен ещё один проход дерева рендера.
                        const hideParent = parent?.parent === scene && parent.children.length === 1
                            && parent.userData.solidTransformRevision !== undefined;
                        const record = {source, hiddenNode: hideParent ? parent : source, vertexStart,
                            root: previousByMesh.get(source).root, start: starts[i], end: starts[i + 1], drawId:drawIds[i],
                            farStart:farStarts[i], farEnd:farStarts[i+1],
                            sectionBit: spatial?.bits[i],
                            geometry: source.geometry, version: geometryVersion(source.geometry),
                            vertexColors: source.material.vertexColors,
                            floorShade:source.material.userData.interiorShade?.value,
                            r: source.material.color.r, g: source.material.color.g, b: source.material.color.b,
                            world: source.matrixWorld.elements.slice()};
                        vertexStart += source.geometry.attributes.position.count;
                        return record;
                    })};
                    batches.set(key, batch);
                    for (const record of batch.records) sourceBatches.set(record.source, {batch, record});
                    rebuilt++;
                } finally {
                    for (const part of pieces) part.dispose();
                    for (const part of distantPieces) part.dispose();
                }
            }
        }
        selectDisplayedBatches();
        showActiveBatches();
        return rebuilt;
    }
    function collectFullyBatchedRoots() {
        fullyBatchedRoots.clear();
        const grouped = new Map();
        for (const batch of activeBatches) {
            for (const {root, hiddenNode} of batch.visibleRecords || batch.records) {
                if (hiddenNode !== root && root.userData.cacheRenderInputs) {
                    grouped.set(root,(grouped.get(root) || 0) + 1);
                }
            }
        }
        for (const [root, batched] of grouped) {
            if (staticInputs.get(root)?.rendered === batched) fullyBatchedRoots.add(root);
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
        try { return staticLayer ? staticLayer.withOriginals(draw) : draw(); }
        finally {
            for (const mesh of hidden) mesh.visible = false;
            for (const root of occluded) root.visible = false;
        }
    }
    function clearOccludedIndices() {
        for (const batch of filteredBatches) filterIndices(batch, null);
    }
    function combineOcclusion(a, b) {
        if (!a?.size || !b?.size) return a?.size ? a : b;
        if (!reuseIndexSelection) return new Set([...a, ...b]);
        // Оба источника публикуют новый Set только при изменении результата.
        if (previousOcclusionA !== a || previousOcclusionB !== b) {
            previousOcclusionA = a;
            previousOcclusionB = b;
            combinedOcclusion = new Set(a);
            for (const root of b) combinedOcclusion.add(root);
        }
        return combinedOcclusion;
    }
    function filterIndices(batch, excludedProps) {
        const visible = batch.visibleRecords || null;
        const sections = batch.sectionMask || null;
        const sameSections = (batch.indexSectionMask || null) === sections;
        if (batch.excludedProps === excludedProps && batch.indexRecords === visible && sameSections) return;
        batch.excludedProps = excludedProps;
        const records = visible || batch.records;
        const occlusion = excludedProps && records.some(({root}) => excludedProps.has(root)) ? excludedProps : null;
        if ((batch.occlusion || null) === occlusion && (batch.indexRecords || null) === visible && sameSections) return;
        const geometry = batch.mesh.geometry, index = geometry.index;
        const keep = record => !(sections && !(sections & record.sectionBit)) && !occlusion?.has(record.root);
        batch.indexRecords = visible;
        batch.indexSectionMask = sections;
        batch.occlusion = occlusion;
        if (occlusion) filteredBatches.add(batch);
        else filteredBatches.delete(batch);
        let selectedRecords = null, matchingPrefix = 0;
        if (reuseIndexSelection && !batch.mesh.isBatchedMesh) {
            // Источники отсечения меняются независимо. GPU получает индексы,
            // только если изменился итоговый набор деталей именно этого буфера.
            const selected = batch.selectionScratch ||= [];
            for (const record of records) if (keep(record)) selected.push(record);
            const previous = batch.indexSelection;
            if (batch.indexGeometry === geometry && previous) {
                const limit = Math.min(previous.length, selected.length);
                while (matchingPrefix < limit && selected[matchingPrefix] === previous[matchingPrefix]) matchingPrefix++;
                if (matchingPrefix === selected.length && matchingPrefix === previous.length) {
                    selected.length = 0;
                    return;
                }
            }
            if (!reuseIndexPrefix || !batch.compactedIndexCount) matchingPrefix = 0;
            selectedRecords = selected;
            batch.indexGeometry = geometry;
            batch.indexSelection = selected;
            batch.selectionScratch = previous || [];
            batch.selectionScratch.length = 0;
        }
        if (geometry.userData.locationIndexRanges) geometry.userData.locationIndexRanges.count = 0;
        if (batch.mesh.isBatchedMesh) {
            const present = visible ? new Set(visible) : null;
            for (const record of batch.records) batch.mesh.setVisibleAt(record.drawId, (!present || present.has(record)) && keep(record));
        } else if (!visible && !occlusion && !sections) {
            restoreIndexBuffer(batch, index);
            geometry.setDrawRange(0, Infinity);
        } else {
            const far = geometry === batch.farGeometry;
            let first = -1, last = 0, contiguous = true;
            for (const record of selectedRecords || records) {
                if (!selectedRecords && !keep(record)) continue;
                const start = far ? record.farStart : record.start;
                if (first < 0) first = start;
                else if (start !== last) { contiguous = false; break; }
                last = far ? record.farEnd : record.end;
            }
            // Непрерывный участок рисуется прямо из исходного буфера.
            if (contiguous) {
                restoreIndexBuffer(batch, index);
                geometry.setDrawRange(Math.max(first, 0), first < 0 ? 0 : last - first);
            } else if (indexDrawRangeLimit && useIndexRanges(batch, selectedRecords || records, selectedRecords ? null : keep, far)) {
                restoreIndexBuffer(batch, index);
                geometry.setDrawRange(0, Infinity);
            } else {
                const full = batch.fullIndices ||= index.array.slice();
                let cursor = 0, updateStart = 0, i = 0;
                for (const record of selectedRecords || records) {
                    if (!selectedRecords && !keep(record)) continue;
                    const start = far ? record.farStart : record.start, end = far ? record.farEnd : record.end;
                    // Начало уже лежит в буфере в том же порядке, включая кадр,
                    // в котором набор деталей только сократился с конца.
                    if (i++ < matchingPrefix) updateStart += end - start;
                    else index.array.set(full.subarray(start,end),cursor);
                    cursor += end-start;
                }
                geometry.setDrawRange(0, cursor);
                uploadIndexRange(index,updateStart,cursor);
                batch.compactedIndexCount = Math.max(batch.compactedIndexCount || 0,cursor);
            }
        }
    }
    function useIndexRanges(batch, records, keep, far) {
        const geometry = batch.mesh.geometry;
        if (batch.mesh.material.wireframe || geometry.groups.length) return false;
        const ranges = geometry.userData.locationIndexRanges ??= {
            starts: new Int32Array(indexDrawRangeLimit), counts: new Int32Array(indexDrawRangeLimit), count: 0,
        };
        const bytes = geometry.index.array.BYTES_PER_ELEMENT;
        let count = 0, previousEnd = -1;
        for (const record of records) {
            if (keep && !keep(record)) continue;
            const start = far ? record.farStart : record.start, end = far ? record.farEnd : record.end;
            if (start === previousEnd) ranges.counts[count-1] += end - start;
            else {
                if (count === indexDrawRangeLimit) return false;
                ranges.starts[count] = start * bytes;
                ranges.counts[count++] = end - start;
            }
            previousEnd = end;
        }
        ranges.count = count;
        return true;
    }
    function restoreIndexBuffer(batch, index) {
        const count = batch.compactedIndexCount;
        if (!count) return;
        index.array.set(batch.fullIndices.subarray(0,count));
        uploadIndexRange(index,0,count);
        batch.compactedIndexCount = 0;
    }
    function uploadIndexRange(index, start, end) {
        if (start === end) return;
        // Если батч ещё не рисовался, сохраняем обе записи до отправки в WebGL.
        if (partialIndexUpload) {
            const pending = index.updateRanges[0];
            if (pending) {
                const combinedEnd = Math.max(pending.start + pending.count, end);
                pending.start = Math.min(pending.start,start);
                pending.count = combinedEnd - pending.start;
            } else index.addUpdateRange(start,end-start);
        }
        index.needsUpdate = true;
        indexUploads++;
        indexUploadBytes += (partialIndexUpload ? end-start : index.count) * index.array.BYTES_PER_ELEMENT;
    }
    function setSectionMask(batch, mask) {
        if ((batch.sectionMask || null) === mask) return;
        batch.sectionMask = mask;
        if (mask) cameraFilteredBatches.add(batch);
        else cameraFilteredBatches.delete(batch);
        filterIndices(batch, batch.excludedProps || null);
    }
    function clearCameraCulling() {
        for (const batch of cameraFilteredBatches) setSectionMask(batch, null);
        for (const batch of distantRoofs) setRoofDetail(batch,false);
        cameraStats.groups = cameraStats.sections = cameraStats.roofs = 0;
    }
    function setRoofDetail(batch, distant) {
        const geometry = distant ? batch.farGeometry : batch.nearGeometry;
        if (geometry === batch.mesh.geometry) return;
        const current = batch.mesh.geometry;
        restoreIndexBuffer(batch,current.index);
        if (current.userData.locationIndexRanges) current.userData.locationIndexRanges.count = 0;
        current.setDrawRange(0,Infinity);
        batch.mesh.geometry = geometry;
        batch.fullIndices = batch.indexRecords = batch.indexSectionMask = batch.occlusion = null;
        const excluded = batch.excludedProps || null;
        batch.excludedProps = undefined;
        filterIndices(batch,excluded);
        if (distant) distantRoofs.add(batch);
        else distantRoofs.delete(batch);
    }
    function withCameraCulling(camera, draw, filterSections = true, roofLod = false) {
        camera.updateMatrixWorld();
        projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        if (!viewRevision || !projectionView.equals(projection)) {
            projectionView.copy(projection);
            frustum.setFromProjectionMatrix(projectionView);
            viewRevision++;
        }
        const view = camera.matrixWorldInverse.elements;
        cameraStats.groups = cameraStats.sections = cameraStats.roofs = 0;
        try {
            for (const batch of activeBatches) {
                if (!batch.mesh.visible) continue;
                if (batch.farGeometry) {
                    const {min,max} = batch.nearGeometry.boundingBox;
                    const x = view[2] > 0 ? max.x : min.x;
                    const y = view[6] > 0 ? max.y : min.y;
                    const z = view[10] > 0 ? max.z : min.z;
                    const nearestDepth = -(view[2]*x+view[6]*y+view[10]*z+view[14]);
                    const distant = roofLod && nearestDepth >= (distantRoofs.has(batch) ? 64 : 72);
                    setRoofDetail(batch,distant);
                    if (distant) cameraStats.roofs += batch.records.length;
                }
                if (!batch.spatial) continue;
                const {sections, all} = batch.spatial;
                if (batch.cullingRevision !== viewRevision) {
                    let mask = 0, hidden = 0;
                    for (const [bit, bounds] of sections) {
                        if (frustum.intersectsBox(bounds)) mask |= bit;
                        else hidden++;
                    }
                    batch.cullingRevision = viewRevision;
                    batch.cullingMask = mask;
                    batch.cullingHiddenSections = hidden;
                }
                const mask = batch.cullingMask;
                if (!mask) {
                    batch.mesh.visible = false;
                    cameraHidden.push(batch.mesh);
                    cameraStats.groups++;
                } else if (filterSections) {
                    cameraStats.sections += batch.cullingHiddenSections;
                    setSectionMask(batch, mask === all ? null : mask);
                }
            }
            return draw();
        } finally {
            for (const mesh of cameraHidden) mesh.visible = true;
            cameraHidden.length = 0;
        }
    }
    function withOccludedProps(hiddenProps, draw, filterShared = true) {
        const hiddenBatches = [];
        for (const root of hiddenProps) {
            if (root.visible) { root.visible = false; occluded.push(root); }
        }
        for (const batch of activeBatches) {
            if (!batch.includesProps) continue;
            const records = batch.visibleRecords || batch.records;
            if (batch.coveredBy !== hiddenProps || batch.coveredRecords !== records) {
                batch.coveredBy = hiddenProps;
                batch.coveredRecords = records;
                batch.completelyCovered = records.every(({root})=>hiddenProps.has(root));
            }
            if (batch.completelyCovered) {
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
    return { prepare, restore, withOriginals, withOccludedProps, clearOccludedIndices, withCameraCulling, combineOcclusion,
        clearCameraCulling, cameraStats, invalidateStaticInputs, updateRigidTransforms,
        invalidateVisibility() { retained = null; },
        get reused() { return reused; },
        get indexUploads() { return indexUploads; },
        get indexUploadBytes() { return indexUploadBytes; },
        get multiDrawGroups() { return activeBatches.filter(batch => batch.mesh.isBatchedMesh).length; },
        get indexRangeGroups() {
            return activeBatches.reduce((count,batch)=>count + Number(Boolean(batch.mesh.geometry.userData.locationIndexRanges?.count)),0);
        },
        dispose() {
            restore();
            selectedOriginals.length = 0;
            for (const [key, batch] of batches) release(key, batch);
            batchFade?.dispose();
        } };
}
