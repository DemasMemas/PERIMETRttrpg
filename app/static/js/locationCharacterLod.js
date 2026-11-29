import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const vertexFields = ['position', 'normal', 'skinIndex', 'skinWeight'];
const fittedMorphs = new Set(['bare_head_strap','raised_visor','under_headwear','under_pervoprohodets',
    'under_glasses','over_gas_mask','over_gp5','under_mp50','under_balaclava','soft_headwear_fit',
    'under_panama','bare_headband','over_gloves']);
const textureSampling = ['mapping','wrapS','wrapT','magFilter','minFilter','anisotropy','format','internalFormat',
    'type','colorSpace','generateMipmaps','premultiplyAlpha','flipY','unpackAlignment'];

function appearanceMapSlot(maps, texture) {
    if (!texture) return -1;
    return maps.findIndex(map=>map === texture || map.source === texture.source
        && !map.mipmaps.length && !texture.mipmaps.length
        && textureSampling.every(field=>map[field] === texture[field]));
}

function fittedAttribute(mesh, name) {
    const base = mesh.geometry.getAttribute(name);
    const targets = mesh.geometry.morphAttributes[name];
    if (!targets?.length || !mesh.morphTargetInfluences?.some(Boolean)) return base;
    const result = base.clone(), source = base.array;
    for (let target = 0;target < targets.length;target++) {
        const weight = mesh.morphTargetInfluences[target];
        if (!weight) continue;
        const values = targets[target].array;
        for (let i = 0;i < source.length;i++) {
            result.array[i] += (values[i]-(mesh.geometry.morphTargetsRelative ? 0 : source[i]))*weight;
        }
    }
    return result;
}

function compatiblePart(mesh, first) {
    const material = mesh.material;
    return mesh.isSkinnedMesh && mesh.skeleton === first.skeleton && mesh.bindMatrix.equals(first.bindMatrix)
        && mesh.bindMode === first.bindMode && mesh.matrix.equals(first.matrix)
        && mesh.receiveShadow === first.receiveShadow && mesh.layers.mask === first.layers.mask
        && mesh.renderOrder === first.renderOrder && !mesh.geometry.index
        && mesh.geometry.drawRange.start === 0 && mesh.geometry.drawRange.count === Infinity
        && !Object.keys(mesh.geometry.morphAttributes).length
        && vertexFields.every(name => mesh.geometry.getAttribute(name))
        && material?.type === 'MeshStandardMaterial' && material.side === first.material.side
        && material.fog === first.material.fog && material.toneMapped === first.material.toneMapped
        && !material.transparent && material.opacity === 1 && material.depthTest && material.depthWrite
        && material.colorWrite && !material.vertexColors && !material.map && !material.normalMap
        && !material.displacementMap && !material.alphaMap && !material.alphaTest && !material.alphaHash
        && material.emissive.r === 0 && material.emissive.g === 0 && material.emissive.b === 0
        && !material.roughnessMap && !material.metalnessMap
        && !material.aoMap && !material.lightMap && !material.envMap && !material.clippingPlanes?.length
        && !material.polygonOffset && !material.stencilWrite && !material.wireframe;
}

export function mergeDistantTorsoGear(THREE, group) {
    const sources = group.children.filter(mesh => mesh.isSkinnedMesh && !mesh.userData.characterDetailLod);
    if (sources.length < 2 || !sources.every(mesh => compatiblePart(mesh, sources[0]))) return null;
    return mergeSkinParts(THREE, group, sources);
}

function mergeSkinParts(THREE, group, sources, { maps = [], matrix = sources[0].matrix, indexed = false } = {}) {
    const first = sources[0];
    const mixedSides = sources.some(mesh=>mesh.material.side !== first.material.side);
    const pieces = sources.map(mesh => {
        const piece = new THREE.BufferGeometry();
        for (const name of vertexFields) piece.setAttribute(name, fittedAttribute(mesh,name));
        if (indexed) {
            const joints = piece.getAttribute('skinIndex');
            if (!(joints.array instanceof Uint16Array)) {
                piece.setAttribute('skinIndex', new THREE.BufferAttribute(Uint16Array.from(joints.array), 4));
            }
            const vertexCount = piece.getAttribute('position').count;
            piece.setIndex(mesh.geometry.index ?? new THREE.BufferAttribute(
                Uint32Array.from({ length: vertexCount }, (_, index) => index), 1));
        }
        return piece;
    });
    const geometry = mergeGeometries(pieces);
    if (!geometry) return null;
    const count = geometry.getAttribute('position').count;
    const color = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
    const finish = new THREE.BufferAttribute(new Float32Array(count * 4), 4);
    geometry.setAttribute('color', color);
    geometry.setAttribute('equipmentFinish', finish);
    // Оставляем основные текстуры, цвета и отражение. Микрорельеф ткани вдали отключён.
    const materialOptions = { color: 0xffffff, vertexColors: true, map: maps[0] ?? null,
        side: mixedSides ? THREE.DoubleSide : first.material.side, roughness: 1, metalness: 1, fog: first.material.fog,
        toneMapped: first.material.toneMapped, depthFunc: first.material.depthFunc,
        envMapIntensity: first.material.envMapIntensity };
    const material = first.material.isMeshPhysicalMaterial
        ? new THREE.MeshPhysicalMaterial({ ...materialOptions, ior: first.material.ior,
            specularColor: first.material.specularColor, specularIntensity: first.material.specularIntensity })
        : new THREE.MeshStandardMaterial(materialOptions);
    if (maps.length) {
        const uv = new THREE.BufferAttribute(new Float32Array(count * 2), 2);
        let offset = 0;
        for (const source of sources) {
            const map = source.material.map;
            const originalUv = source.geometry.getAttribute('uv');
            if (map?.matrixAutoUpdate) map.updateMatrix();
            const m = map?.matrix.elements;
            for (let i = 0, n = source.geometry.getAttribute('position').count; i < n; i++, offset++) {
                if (!m) continue;
                const u = originalUv.getX(i), v = originalUv.getY(i);
                uv.setXY(offset, m[0] * u + m[3] * v + m[6], m[1] * u + m[4] * v + m[7]);
            }
        }
        geometry.setAttribute('uv', uv);
    }
    material.onBeforeCompile = shader => {
        const uvDeclaration = maps.length ? '\nvarying vec2 vEquipmentUv;' : '';
        shader.vertexShader = shader.vertexShader.replace('#include <common>',
            '#include <common>\nattribute vec4 equipmentFinish;\nvarying vec4 vEquipmentFinish;' + uvDeclaration)
            .replace('#include <begin_vertex>', '#include <begin_vertex>\nvEquipmentFinish = equipmentFinish;'
                + (maps.length ? '\nvEquipmentUv = uv;' : ''));
        shader.fragmentShader = shader.fragmentShader.replace('#include <common>',
            '#include <common>\nvarying vec4 vEquipmentFinish;' + uvDeclaration)
            .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor *= vEquipmentFinish.x;')
            .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor *= vEquipmentFinish.y;');
        const extraMaps = maps.slice(1);
        if (extraMaps.length) {
            for (const [index,map] of extraMaps.entries()) shader.uniforms[`equipmentMap${index+2}`] = {value:map};
            shader.fragmentShader = shader.fragmentShader.replace('#include <map_pars_fragment>',
                '#include <map_pars_fragment>\n'+extraMaps.map((_,i)=>`uniform sampler2D equipmentMap${i+2};`).join('\n'));
        }
        if (mixedSides) shader.fragmentShader = shader.fragmentShader.replace('#include <clipping_planes_fragment>',
            '#include <clipping_planes_fragment>\nif ((vEquipmentFinish.w < 0.5 && !gl_FrontFacing) || '
            + '(vEquipmentFinish.w > 0.5 && vEquipmentFinish.w < 1.5 && gl_FrontFacing)) discard;');
        if (maps.length) {
            shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>',
                'if (vEquipmentFinish.z > 0.5) {\n'
                + [...extraMaps.keys()].reverse().map(i=>`if (vEquipmentFinish.z > ${i+1.5}) diffuseColor.rgb *= texture2D(equipmentMap${i+2}, vEquipmentUv).rgb;\nelse `).join('')
                + 'diffuseColor.rgb *= texture2D(map, vEquipmentUv).rgb;\n}');
        }
    };
    material.customProgramCacheKey = () => `distant-skinned-parts-${maps.length}:${mixedSides}`;
    const mesh = new THREE.SkinnedMesh(geometry, material);
    mesh.name = `${group.name}_lod`;
    mesh.userData.characterDetailLod = true;
    mesh.userData.characterTorsoGearGeometry = true;
    mesh.bindMode = first.bindMode;
    mesh.bind(first.skeleton, first.bindMatrix);
    mesh.matrix.copy(matrix);
    mesh.matrixAutoUpdate = false;
    mesh.layers.mask = first.layers.mask;
    mesh.renderOrder = first.renderOrder;
    mesh.receiveShadow = first.receiveShadow;
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.raycast = () => {};
    let offset = 0;
    const parts = sources.map(source => {
        const start = offset;
        offset += source.geometry.getAttribute('position').count;
        return { source, start, end: offset, geometry: source.geometry, material: source.material,
            map: source.material.map, mapSlot: appearanceMapSlot(maps,source.material.map) + 1, side:source.material.side,
            fitted:source.morphTargetInfluences?.slice(),
            vertexColor: source.material.vertexColors ? source.geometry.getAttribute('color') : null };
    });

    function sync() {
        let colorChanged = false, finishChanged = false;
        // Исходные материалы уже содержат перекраску и текущее затемнение.
        if (material.color.r !== 1 || material.color.g !== 1 || material.color.b !== 1) material.color.setRGB(1, 1, 1);
        for (const part of parts) {
            const { color: { r, g, b }, roughness, metalness } = part.source.material;
            if (r !== part.r || g !== part.g || b !== part.b) {
                for (let i = part.start; i < part.end; i++) {
                    const v = i - part.start, source = part.vertexColor;
                    color.setXYZ(i, r * (source?.getX(v) ?? 1), g * (source?.getY(v) ?? 1), b * (source?.getZ(v) ?? 1));
                }
                part.r = r; part.g = g; part.b = b;
                colorChanged = true;
            }
            if (roughness !== part.roughness || metalness !== part.metalness) {
                for (let i = part.start; i < part.end; i++) finish.setXYZW(i,roughness,metalness,part.mapSlot,part.side);
                part.roughness = roughness; part.metalness = metalness;
                finishChanged = true;
            }
        }
        if (colorChanged) color.needsUpdate = true;
        if (finishChanged) finish.needsUpdate = true;
    }
    sync();
    return { mesh, sources, sync, isCurrent: () => parts.every(part => part.source.geometry === part.geometry
        && part.source.material === part.material && part.material.map === part.map && part.material.side === part.side
        && (!part.fitted || part.fitted.every((value,i)=>value === part.source.morphTargetInfluences?.[i]))) };
}

function appearancePartFamily(mesh, rig, extended) {
    for (let node = mesh; node && node !== rig; node = node.parent) {
        if (node.name === 'base' || node.name === 'base_hands') return 'body';
        if (/^(top|bottom)_/.test(node.name)) return 'clothes';
        if (node.name === 'equipment_armor') return 'armor';
        if (extended && /^(gear_(?!device_)|hair_|face_|equipment_belt|equipment_torso_gear)/.test(node.name)) return 'gear';
    }
    return null;
}

function compatibleAppearanceMaterial(THREE, material, geometry) {
    if (!material?.isMeshStandardMaterial || !material.visible || material.transparent || material.opacity !== 1
        || !material.depthTest || !material.depthWrite || !material.colorWrite || material.alphaTest
        || material.alphaHash || material.alphaToCoverage || material.alphaMap || material.displacementMap
        || material.emissive.r || material.emissive.g || material.emissive.b || material.emissiveMap
        || material.metalnessMap || material.aoMap || material.lightMap || material.envMap
        || material.clippingPlanes?.length || material.polygonOffset || material.stencilWrite
        || material.wireframe || material.flatShading || material.blending !== THREE.NormalBlending) return false;
    const map = material.map;
    if (map && (map.isVideoTexture || map.channel !== 0 || !geometry.getAttribute('uv'))) return false;
    if (material.vertexColors && geometry.getAttribute('color')?.itemSize !== 3) return false;
    if (material.isMeshPhysicalMaterial && (material.clearcoat || material.sheen || material.transmission
        || material.iridescence || material.anisotropy || material.dispersion
        || material.specularColorMap || material.specularIntensityMap)) return false;

    // Общий свет будет установлен на объединённом меше. Авторские шейдеры ткани остаются отдельными.
    let compile = material.onBeforeCompile;
    const hooks = [material.userData.portableLightBeam, material.userData.directionalLightFieldPrototype].filter(Boolean);
    for (let i = 0; i < hooks.length; i++) {
        const wrapper = hooks.find(candidate => candidate.compile === compile);
        if (!wrapper) break;
        compile = wrapper.previousCompile;
    }
    return compile === THREE.Material.prototype.onBeforeCompile;
}

export function mergeDistantAppearance(THREE, rig, maxMaps = 2, extended = false) {
    const groups = [];
    const worldToRig = new THREE.Matrix4().copy(rig.matrixWorld).invert();
    const matrix = new THREE.Matrix4();
    rig.traverseVisible(mesh => {
        if (!mesh.isSkinnedMesh || mesh.userData.characterDetailLod || !appearancePartFamily(mesh,rig,extended)) return;
        const { geometry, material } = mesh;
        const morph = Object.keys(geometry.morphAttributes);
        const names = Object.keys(mesh.morphTargetDictionary || {});
        const stableMorph = extended && names.length && names.every(name=>fittedMorphs.has(name))
            && morph.every(name=>['position','normal'].includes(name)
                && geometry.morphAttributes[name].every(target=>target.array instanceof Float32Array && !target.normalized));
        if (!compatibleAppearanceMaterial(THREE, material, geometry) || geometry.drawRange.start !== 0
            || geometry.drawRange.count !== Infinity || morph.length && !stableMorph
            || !vertexFields.every(name => geometry.getAttribute(name)?.array && !geometry.getAttribute(name).normalized)
            || !['position', 'normal', 'skinWeight'].every(name => geometry.getAttribute(name).array instanceof Float32Array)) return;
        matrix.multiplyMatrices(worldToRig, mesh.matrixWorld);
        function compatible(batch) {
            const first = batch.sources[0];
            return first.skeleton === mesh.skeleton && first.bindMode === mesh.bindMode && first.bindMatrix.equals(mesh.bindMatrix)
                && first.material.type === material.type && (extended || first.material.side === material.side)
                && first.material.fog === material.fog && first.material.toneMapped === material.toneMapped
                && first.material.depthFunc === material.depthFunc
                && first.material.envMapIntensity === material.envMapIntensity
                && first.receiveShadow === mesh.receiveShadow && first.renderOrder === mesh.renderOrder
                && first.layers.mask === mesh.layers.mask
                && (!material.isMeshPhysicalMaterial || first.material.ior === material.ior
                    && first.material.specularIntensity === material.specularIntensity
                    && first.material.specularColor.equals(material.specularColor))
                && batch.matrix.elements.every((value, index) => Math.abs(value - matrix.elements[index]) < 1e-6)
                && (!material.map || appearanceMapSlot(batch.maps,material.map) >= 0 || batch.maps.length < maxMaps);
        }
        let batch = groups.find(compatible);
        if (!batch) {
            batch = { matrix: matrix.clone(), sources: [], maps: [] };
            groups.push(batch);
        }
        batch.sources.push(mesh);
        if (material.map && appearanceMapSlot(batch.maps,material.map) < 0) batch.maps.push(material.map);
    });
    return groups.filter(batch => batch.sources.length > 1).map(({ sources, maps, matrix }) => {
        const lod = mergeSkinParts(THREE, rig, sources, { maps, matrix, indexed: true });
        if (lod) lod.mesh.name = [...new Set(sources.map(mesh=>appearancePartFamily(mesh,rig,extended)))].join('_') + '_lod';
        return lod;
    }).filter(Boolean);
}

export function createLocationCharacterLod(THREE, { getEntries, getGroups, getHeight, attach, warm, maxMaps = 2, extended = false,
    projectedHeightCutoff = 46, buildWhileMoving = false, onBuild }) {
    const lods = new WeakMap(), distant = new WeakMap(), pending = new Map();
    const active = [];
    const point = new THREE.Vector3();
    const previousView = new THREE.Matrix4();
    const schedule = globalThis.requestIdleCallback
        ? callback => globalThis.requestIdleCallback(callback, { timeout: 300 }) : callback => setTimeout(callback, 16);
    const cancel = globalThis.cancelIdleCallback ? id => globalThis.cancelIdleCallback(id) : id => clearTimeout(id);
    let enabled = true, disposed = false, timer = null, restoring = false;
    let firstView = true, movedAt = -Infinity;
    const readyToBuild = () => buildWhileMoving || performance.now() - movedAt >= 200;

    function buildOne() {
        timer = null;
        const next = pending.entries().next();
        if (disposed || !enabled || next.done || !readyToBuild()) return;
        const [group, { entry, camera, appearance, revision }] = next.value;
        pending.delete(group);
        const started = onBuild ? performance.now() : 0;
        try {
            if (entry.model.parent && group.parent?.parent && distant.get(entry.model)
                && (!appearance || group.userData.characterAppearanceRigSignature === revision)) {
                const gear = appearance ? null : mergeDistantTorsoGear(THREE, group);
                const batches = appearance ? mergeDistantAppearance(THREE,group,maxMaps,extended) : gear ? [gear] : [];
                lods.set(group, { revision, batches });
                for (const lod of batches) {
                    group.add(lod.mesh);
                    lod.mesh.updateMatrixWorld(true);
                    Promise.resolve().then(() => {
                        if (disposed || !entry.model.parent || !group.parent?.parent) return;
                        attach(lod.mesh, entry);
                        return warm?.(lod.mesh, camera);
                    }).then(() => { lod.ready = !disposed; }).catch(() => { lod.ready = false; });
                }
            }
        } finally {
            onBuild?.(started,performance.now());
            if (pending.size) timer = schedule(buildOne);
        }
    }

    function setDrawing(drawLod) {
        for (const lod of active) {
            lod.mesh.visible = drawLod;
            for (const source of lod.sources) source.visible = !drawLod;
        }
    }

    function prepareGroup(group, entry, camera, appearance = false) {
        if (!group.visible || !group.parent?.visible) return;
        const revision = appearance ? group.userData.characterAppearanceRigSignature : undefined;
        let current = lods.get(group);
        if (current && (current.revision !== revision || current.batches.some(lod => !lod.isCurrent()))) {
            for (const { mesh } of current.batches) {
                mesh.removeFromParent();
                mesh.geometry.dispose();
                mesh.material.dispose();
            }
            lods.delete(group);
            current = null;
        }
        if (!current) {
            const waiting = pending.get(group);
            if (!waiting || waiting.revision !== revision) pending.set(group, { entry, camera, appearance, revision });
            return;
        }
        for (const lod of current.batches) {
            if (!lod.ready || !lod.sources.every(source => source.visible && source.material.visible
                && !source.material.transparent && source.material.opacity === 1)) continue;
            lod.sync();
            active.push(lod);
        }
    }

    return {
        setEnabled(value) {
            enabled = value;
            if (!enabled) pending.clear();
        },
        draw(camera, render) {
            if (!enabled || disposed || !camera.isPerspectiveCamera || active.length) return render();
            if (firstView || !previousView.equals(camera.matrixWorld)) {
                if (!firstView) movedAt = performance.now();
                previousView.copy(camera.matrixWorld);
                firstView = false;
            }
            const pixelsPerMeterAtUnitDepth = getHeight() * camera.projectionMatrix.elements[5] / 2;
            try {
                for (const entry of getEntries().values()) {
                    if (!entry.model.visible || !entry.humanAppearanceModel || entry.gmHidden || entry.camouflaged) continue;
                    const depth = -point.setFromMatrixPosition(entry.model.matrixWorld).applyMatrix4(camera.matrixWorldInverse).z;
                    const projectedHeight = 1.8 * entry.model.matrixWorld.getMaxScaleOnAxis() * pixelsPerMeterAtUnitDepth / depth;
                    const isDistant = depth > 0 && projectedHeight < projectedHeightCutoff + (distant.get(entry.model) ? 8 : 0);
                    distant.set(entry.model, isDistant);
                    if (!isDistant) continue;
                    if (!extended) for (const group of getGroups(entry.humanAppearanceModel)) prepareGroup(group,entry,camera);
                    if (entry.humanAppearanceModel.userData.characterAppearanceRigSignature) {
                        prepareGroup(entry.humanAppearanceModel, entry, camera, true);
                    }
                }
                // Не начинаем сборку мешей и шейдеров, пока камера движется.
                // Ранее готовые меши продолжают работать в каждом кадре.
                if (pending.size && timer === null && readyToBuild()) timer = schedule(buildOne);
                setDrawing(true);
                return render();
            } finally {
                setDrawing(false);
                active.length = 0;
            }
        },
        withOriginals(render) {
            if (!active.length || restoring) return render();
            restoring = true;
            setDrawing(false);
            try { return render(); }
            finally { setDrawing(true); restoring = false; }
        },
        dispose() {
            disposed = true;
            if (timer !== null) cancel(timer);
            pending.clear();
            setDrawing(false);
            active.length = 0;
        },
    };
}
