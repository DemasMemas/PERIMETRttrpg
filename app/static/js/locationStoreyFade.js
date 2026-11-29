function applyCoverage(shader, coverage, multisampled) {
    if (multisampled) {
        shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>',
            `#include <opaque_fragment>\ngl_FragColor.a = ${coverage};`);
    } else shader.fragmentShader = shader.fragmentShader.replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        if (${coverage} < 1.0) {
            // Предметы, перекрытия и наружные поверхности пропускают одни и те же пиксели.
            vec2 storeyPixel = floor(gl_FragCoord.xy);
            vec3 storeyHash = fract(vec3(storeyPixel.xyx) * 0.1031);
            storeyHash += dot(storeyHash, storeyHash.yzx + 33.33);
            float storeySample = fract((storeyHash.x + storeyHash.y) * storeyHash.z);
            if (storeySample >= ${coverage}) discard;
        }`);
}

export function createLocationBatchFade(THREE, samples, skipSolidCoverage) {
    // У каждой детали постоянный индекс. Камера меняет байты покрытия,
    // а геометрия и её диапазоны остаются в общем буфере.
    const slots = new WeakMap();
    const width = 256;
    const texture = new THREE.DataTexture(new Uint8Array(width).fill(255), width, 1, THREE.RedFormat);
    texture.needsUpdate = true;
    const uniform = {value: texture};
    const solidMaterials = new Set();
    let previous = new Set(), count = 0;

    function register(root) {
        let slot = slots.get(root);
        if (slot !== undefined) return slot;
        slot = count++;
        slots.set(root, slot);
        if (count > texture.image.data.length) {
            const {data, height} = texture.image;
            texture.image = {data: new Uint8Array(data.length * 2).fill(255), width, height:height * 2};
            texture.image.data.set(data);
            texture.needsUpdate = true;
        }
        return slot;
    }

    function update(fadedRoots) {
        if (!previous.size && !fadedRoots?.size) return;
        const active = new Set(), data = texture.image.data;
        let changed = false;
        for (const [root, opacity] of fadedRoots || []) {
            const slot = slots.get(root);
            if (slot === undefined) continue;
            active.add(slot);
            const value = Math.round(opacity * 255);
            if (data[slot] !== value) { data[slot] = value; changed = true; }
        }
        for (const slot of previous) {
            if (!active.has(slot) && data[slot] !== 255) { data[slot] = 255; changed = true; }
        }
        if (Boolean(previous.size) !== Boolean(active.size)) {
            for (const material of solidMaterials) material.alphaToCoverage = active.size > 0;
        }
        previous = active;
        if (changed) texture.needsUpdate = true;
    }

    function decorate(material) {
        const compile = material.onBeforeCompile;
        const programKey = material.customProgramCacheKey();
        const multisampled = samples > 1;
        if (multisampled && skipSolidCoverage && !material.alphaToCoverage) {
            // Постоянный alpha-to-coverage может мешать раннему отсечению по глубине.
            // Шейдер покрытия тот же, меняется только состояние WebGL.
            solidMaterials.add(material);
            material.alphaToCoverage = previous.size > 0;
            material.addEventListener('dispose', () => solidMaterials.delete(material));
        } else if (multisampled) material.alphaToCoverage = true;
        material.onBeforeCompile = function (shader, renderer) {
            compile.call(this, shader, renderer);
            shader.uniforms.locationStoreyCoverageTexture = uniform;
            shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>
                uniform sampler2D locationStoreyCoverageTexture;
                attribute float locationStoreySlot;
                varying float vLocationStoreyCoverage;`).replace('#include <begin_vertex>', `#include <begin_vertex>
                int storeyIndex = int(locationStoreySlot);
                vLocationStoreyCoverage = texelFetch(locationStoreyCoverageTexture,
                    ivec2(storeyIndex % ${width}, storeyIndex / ${width}), 0).r;`);
            shader.fragmentShader = shader.fragmentShader.replace('#include <common>',
                '#include <common>\nvarying float vLocationStoreyCoverage;');
            applyCoverage(shader, 'vLocationStoreyCoverage', multisampled);
        };
        material.customProgramCacheKey = () => `${programKey}:location-batch-storey:${multisampled ? samples : 0}`;
    }

    return {register, update, decorate, dispose() { texture.dispose(); }};
}

export function createLocationStoreyFade(THREE, samples = 0, {eventCleanup = true} = {}) {
    const copies = new Map();
    const applied = [];
    const detached = new Set();

    function markDetached({target}) {
        detached.add(target);
    }

    function release(root) {
        const materials = copies.get(root);
        if (!materials) return;
        copies.delete(root);
        if (eventCleanup) root.removeEventListener('removed', markDetached);
        for (const {copy} of materials.values()) copy.dispose();
    }

    function copyMaterial(material, materials) {
        let entry = materials.get(material);
        if (!entry || entry.version !== material.version) {
            entry?.copy.dispose();
            const copy = material.clone();
            const coverage = { value: 1 };
            const plainGlass = samples > 1 && THREE && material.transparent && material.blending === THREE.NormalBlending
                && !material.premultipliedAlpha && !material.map && !material.alphaMap && !material.alphaTest && !material.transmission;
            const multisampled = samples > 1 && (!material.transparent && material.opacity === 1 || plainGlass);
            if (multisampled) copy.alphaToCoverage = true;
            if (plainGlass) {
                // Выходная альфа задаёт покрытие пикселя этажа. Само стекло
                // смешивает цвет со своей исходной прозрачностью.
                copy.blending = THREE.CustomBlending;
                copy.blendSrc = THREE.ConstantAlphaFactor;
                copy.blendDst = THREE.OneMinusConstantAlphaFactor;
                copy.blendSrcAlpha = THREE.OneFactor;
                copy.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
                copy.blendAlpha = material.opacity;
                copy.depthWrite = false;
            }
            // Копия должна сохранить шейдеры фактуры и освещения исходного объекта.
            copy.userData = material.userData;
            copy.onBeforeCompile = (shader, renderer) => {
                material.onBeforeCompile.call(material, shader, renderer);
                shader.uniforms.locationStoreyCoverage = coverage;
                shader.fragmentShader = shader.fragmentShader
                    .replace('#include <common>', '#include <common>\nuniform float locationStoreyCoverage;');
                applyCoverage(shader, 'locationStoreyCoverage', multisampled);
            };
            copy.customProgramCacheKey = () => `${material.customProgramCacheKey()}:location-storey-coverage:${multisampled ? samples : 0}`;
            entry = { copy, coverage, plainGlass, version: material.version };
            materials.set(material, entry);
        }
        return entry;
    }

    function materialsFor(root) {
        let materials = copies.get(root);
        if (!materials) {
            materials = new Map();
            copies.set(root, materials);
            if (eventCleanup) {
                root.addEventListener('removed', markDetached);
                if (!root.parent) detached.add(root);
            }
        }
        return materials;
    }

    function warmGeometry(renderer, camera, meshes) {
        if (!THREE || !renderer.isWebGLRenderer) return;
        const uploadScene = new THREE.Scene();
        const material = new THREE.MeshBasicMaterial({ visible: false });
        const geometries = new Set();
        for (const proxy of meshes) {
            if (geometries.has(proxy.geometry)) continue;
            geometries.add(proxy.geometry);
            const mesh = new THREE.Mesh(proxy.geometry, material);
            mesh.frustumCulled = false;
            uploadScene.add(mesh);
        }
        const target = new THREE.WebGLRenderTarget(1, 1);
        const oldTarget = renderer.getRenderTarget();
        try {
            // WebGL загружает вершины до проверки видимости материала.
            renderer.setRenderTarget(target);
            renderer.render(uploadScene, camera);
        } finally {
            renderer.setRenderTarget(oldTarget);
            target.dispose();
            material.dispose();
        }
    }

    function warm(renderer, camera, scene, roots) {
        const meshes = [];
        for (const root of roots) {
            root.traverse(mesh => {
                if (!mesh.isMesh || !mesh.material) return;
                const materials = materialsFor(root);
                // Для компиляции нужны те же геометрия и признаки объекта,
                // а материал в видимой сцене должен остаться исходным.
                const proxy = Object.create(mesh);
                proxy.material = Array.isArray(mesh.material)
                    ? mesh.material.map(material => copyMaterial(material, materials).copy)
                    : copyMaterial(mesh.material, materials).copy;
                meshes.push(proxy);
            });
        }
        if (!meshes.length) return;
        warmGeometry(renderer, camera, meshes);
        const group = { traverse: visit => meshes.forEach(visit), traverseVisible() {} };
        return (renderer.compileAsync || renderer.compile).call(renderer, group, camera, scene);
    }

    function prepare(root, opacity) {
        if (!root.visible || opacity <= 0 || opacity >= 1) return;
        const materials = materialsFor(root);
        function fade(material) {
            const { copy, coverage, plainGlass } = copyMaterial(material, materials);
            coverage.value = opacity;
            copy.color?.copy(material.color);
            copy.emissive?.copy(material.emissive);
            copy.emissiveIntensity = material.emissiveIntensity;
            copy.visible = material.visible;
            copy.opacity = material.opacity;
            if (plainGlass) copy.blendAlpha = material.opacity;
            return copy;
        }
        root.traverseVisible(mesh => {
            if (!mesh.isMesh || !mesh.material) return;
            const original = mesh.material;
            const faded = Array.isArray(original) ? original.map(fade) : fade(original);
            applied.push({ mesh, original, faded });
            mesh.material = faded;
        });
    }

    function withOriginals(draw) {
        for (const { mesh, original } of applied) mesh.material = original;
        try { return draw(); }
        finally { for (const { mesh, faded } of applied) mesh.material = faded; }
    }

    function restore() {
        for (const { mesh, original } of applied) mesh.material = original;
        applied.length = 0;
        // При переносе в другую группу сохраняем уже подготовленные материалы.
        for (const root of eventCleanup ? detached : copies.keys()) if (!root.parent) release(root);
        detached.clear();
    }

    return { prepare, warm, withOriginals, restore, dispose() {
        restore();
        for (const root of copies.keys()) release(root);
    } };
}
