export function createLocationStoreyFade(THREE, samples = 0) {
    const copies = new Map();
    const applied = [];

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
                if (multisampled) {
                    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>',
                        '#include <opaque_fragment>\ngl_FragColor.a = locationStoreyCoverage;');
                } else shader.fragmentShader = shader.fragmentShader.replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
                        // Предметы, перекрытия и наружные поверхности пропускают одни и те же
                        // пиксели. У видимой части остаётся обычное перекрытие по глубине.
                        vec2 storeyPixel = floor(gl_FragCoord.xy);
                        vec3 storeyHash = fract(vec3(storeyPixel.xyx) * 0.1031);
                        storeyHash += dot(storeyHash, storeyHash.yzx + 33.33);
                        float storeySample = fract((storeyHash.x + storeyHash.y) * storeyHash.z);
                        if (storeySample >= locationStoreyCoverage) discard;`);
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
        for (const [root, materials] of copies) {
            // Переиспользуем готовые варианты материалов при повторном приближении.
            if (root.parent) continue;
            for (const { copy } of materials.values()) copy.dispose();
            copies.delete(root);
        }
    }

    return { prepare, warm, withOriginals, restore, dispose() {
        restore();
        for (const materials of copies.values()) {
            for (const { copy } of materials.values()) copy.dispose();
        }
        copies.clear();
    } };
}
