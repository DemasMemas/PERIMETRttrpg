import { DoubleSide, MeshBasicMaterial, NormalBlending } from 'three';
import { installContactShadowMaskGraph } from './locationContactShadowGraph.js';

export function createLocationContactShadows({ container, renderer, scene, camera, withSceneState = draw=>draw(),
    sharedMasks = false, sharedMaskDepth = true, reuseColorLights = true, measureGpuPass = null }) {
    if (!renderer.capabilities?.isWebGL2 || !renderer.extensions.has('EXT_color_buffer_float')) return null;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'scene-profile-button scene-contact-shadows-button';
    button.textContent = 'Контактные тени';
    button.title = 'Экранные контактные тени на подлокации';
    button.setAttribute('aria-pressed', 'false');
    container.append(button);

    let composer;
    let aoPass;
    let sceneRevision;
    let preparation;
    let warmPromise;
    let prepared = false;
    let enabled = false;
    let disposed = false;
    let unavailable = false;
    let tracing = false;
    const traceHooks=[];
    const timings={mainMs:0,maskMs:0,aoMs:0,blurMs:0,composeMs:0};
    function trace(enabled){
        if(tracing===enabled)return;
        tracing=enabled;
        if(!enabled){for(const [owner,render,method] of traceHooks)owner[method]=render;traceHooks.length=0;return;}
        const stages=[[composer.passes?.[0],'mainMs'],[aoPass,'maskMs','renderTransparency'],
            [aoPass.effectShaderQuad,'aoMs'],[aoPass.poissonBlurQuad,'blurMs'],[aoPass.effectCompositerQuad,'composeMs']];
        for(const [owner,key,method='render'] of stages){
            if(typeof owner?.[method]!=='function')continue;
            const original=owner[method];
            traceHooks.push([owner,original,method]);
            owner[method]=function(){const start=performance.now();try{
                return measureGpuPass ? measureGpuPass(key, () => original.apply(this,arguments)) : original.apply(this,arguments);}
                finally{timings[key]+=performance.now()-start;}};
        }
    }
    const autoClear = renderer.autoClear;

    function deactivate() {
        trace(false);
        enabled = false;
        button.setAttribute('aria-pressed', 'false');
        sceneRevision = undefined;
        renderer.autoClear = autoClear;
    }

    function release() {
        deactivate();
        const previous = composer;
        composer = null;
        aoPass = null;
        prepared = false;
        previous?.dispose();
    }

    function fail(error) {
        release();
        unavailable = true;
        button.title = 'Контактные тени недоступны';
        button.disabled = true;
        console.warn('Не удалось отрисовать контактные тени', error);
    }

    function ensurePrepared() {
        if (disposed || unavailable) return Promise.resolve(false);
        if (composer) return Promise.resolve(true);
        if (!preparation) preparation = (async () => {
            const [{ EffectComposer, RenderPass }, { N8AOPostPass }] = await Promise.all([
                import('postprocessing'), import('n8ao'),
            ]);
            if (disposed) return false;
            const previousAutoClear = renderer.autoClear;
            let nextComposer, shadows;
            try {
                const gl = renderer.getContext();
                nextComposer = new EffectComposer(renderer, { multisampling: Math.min(4, gl.getParameter(gl.SAMPLES)) });
                nextComposer.addPass(new RenderPass(scene, camera));
                shadows = new N8AOPostPass(scene, camera, 1, 1);
                const releaseMaskMaterials = installContactShadowMaterialCache(shadows,sharedMasks ? MeshBasicMaterial : null);
                const releaseMaskGraph = installContactShadowMaskGraph(shadows,
                    () => renderer.renderLists?.get(scene, 0),
                    reuseColorLights ? () => renderer.getSceneRenderLights?.(scene) : null);
                let passDisposed = false;
                const disposePass = shadows.dispose.bind(shadows);
                shadows.dispose = () => {
                    if (passDisposed) return;
                    passDisposed = true;
                    releaseMaskGraph();
                    releaseMaskMaterials();
                    for (const {mask} of shadows.transparencyMaskMaterials?.values() || []) mask.dispose();
                    shadows.transparencyMaskMaterials?.clear();
                    // Базовый Pass не обнаруживает вложенные full-screen quad.
                    for (const quad of ['copyQuad', 'accumulationQuad', 'depthDownsampleQuad', 'depthCopyPass',
                        'effectShaderQuad', 'poissonBlurQuad', 'effectCompositerQuad']) shadows[quad]?.dispose();
                    disposePass();
                };
                // В сцене есть прозрачные материалы дождя, стекла и эффектов.
                shadows.autoDetectTransparency = false;
                shadows.directScreenComposition = true;
                shadows.reuseTransparencyDepth = sharedMaskDepth;
                shadows.configuration.transparencyAware = true;
                // Конструктор мог создать маски раньше, если в сцене уже есть стекло.
                if (sharedMaskDepth && shadows.transparencyRenderTargetDWFalse) {
                    shadows.transparencyRenderTargetDWFalse.depthTexture = shadows.transparencyRenderTargetDWTrue.depthTexture;
                }
                nextComposer.addPass(shadows);
                shadows.setQualityMode('Low');
                Object.assign(shadows.configuration, {
                    halfRes: true,
                    aoRadius: 0.8,
                    distanceFalloff: 0.8,
                    intensity: 1.3,
                    gammaCorrection: false,
                });
                if (disposed) {
                    nextComposer.dispose();
                    return false;
                }
                composer = nextComposer;
                aoPass = shadows;
                return true;
            } catch (error) {
                nextComposer?.dispose();
                shadows?.dispose();
                throw error;
            } finally {
                renderer.autoClear = disposed ? autoClear : previousAutoClear;
            }
        })();
        return preparation;
    }

    async function prepare() {
        try {
            if (!await ensurePrepared() || disposed) return false;
            if (prepared) return true;
            if (!warmPromise) warmPromise = (async () => {
                if (disposed) return false;
                const target = renderer.getRenderTarget();
                const previousAutoClear = renderer.autoClear;
                try {
                    renderer.autoClear = false;
                    // Загрузчик вызывает prepare после готовности моделей, пока
                    // непрозрачный экран скрывает один настоящий проход эффекта.
                    withSceneState(() => { if (!disposed) composer.render(); });
                } finally {
                    renderer.setRenderTarget(target);
                    renderer.autoClear = disposed || unavailable ? autoClear : previousAutoClear;
                }
                if (disposed) return false;
                prepared = true;
                return true;
            })();
            return await warmPromise;
        } catch (error) {
            if (!disposed && !unavailable) fail(error);
            return false;
        }
    }

    button.onclick = async () => {
        if (disposed || unavailable) return;
        if (enabled) { deactivate(); return; }
        button.disabled = true;
        try {
            if (!await ensurePrepared() || disposed) return;
            if (warmPromise && !await warmPromise || disposed) return;
            aoPass.firstFrame();
            sceneRevision = undefined;
            renderer.autoClear = false;
            enabled = true;
            button.setAttribute('aria-pressed', 'true');
        } catch (error) {
            if (!disposed && !unavailable) fail(error);
        } finally {
            if (!disposed && !unavailable) button.disabled = false;
        }
    };

    return {
        get enabled() { return enabled; },
        get accumulationFrames() { return enabled ? Number(aoPass?.frame) || 0 : 0; },
        get depthCopies() { return enabled ? aoPass.transparencyDepthCopies || 0 : 0; },
        get timings(){return timings;},
        prepare,
        render(revision, geometryChanged = false, cacheAllowed = false, profile = false) {
            if (!enabled) return false;
            const { info } = renderer;
            const autoReset = info.autoReset;
            info.reset();
            info.autoReset = false;
            try {
                trace(profile);
                if(profile)for(const key in timings)timings[key]=0;
                // N8AO сам сбрасывает накопление при движении камеры и изменении размера.
                // Изменение геометрии/позы и переключение вида должны сбросить его до прохода сцены.
                aoPass.configuration.accumulate = cacheAllowed;
                if (geometryChanged || sceneRevision !== revision) aoPass.firstFrame();
                sceneRevision = revision;
                composer.render();
                return true;
            } catch (error) {
                fail(error);
                return false;
            } finally {
                info.autoReset = autoReset;
            }
        },
        resize(width, height) { composer?.setSize(width, height, false); },
        dispose() {
            if (disposed) return;
            disposed = true;
            release();
            button.remove();
        },
    };
}

function installContactShadowMaterialCache(pass, BasicMask = null) {
    const original = pass.transparencyMaskMaterial;
    if (typeof original !== 'function') return () => {};
    const entries = pass.transparencyMaskMaterials ??= new Map();
    const plain = new Map();
    const ignored = new Set(['id', 'uuid', 'version', '_listeners', '_alphaTest', 'userData', 'defines', 'clippingPlanes']);
    const programFields = new Set(['side', 'vertexColors', 'alphaHash', 'alphaToCoverage', 'premultipliedAlpha',
        'dithering', 'toneMapped', 'precision', 'fog', 'flatShading', 'wireframe', 'normalMapType',
        'clipIntersection', 'clipShadows', 'sizeAttenuation', 'combine', 'glslVersion',
        'map', 'alphaMap', 'lightMap', 'aoMap', 'emissiveMap', 'bumpMap', 'normalMap', 'displacementMap',
        'roughnessMap', 'metalnessMap', 'envMap', 'gradientMap']);

    function release(material, entry) {
        material.removeEventListener?.('dispose', entry.release);
        entry.mask.dispose();
        if (entries.get(material) === entry) entries.delete(material);
    }

    function sync(material, entry) {
        const mask = entry.mask;
        let programChanged = false;
        for (const key of entry.keys) {
            const value = material[key];
            const target = mask[key];
            if (target === value) continue;
            if (value && target && (value.isColor || value.isVector2 || value.isVector3 || value.isVector4
                || value.isEuler || value.isQuaternion || value.isMatrix3 || value.isMatrix4 || value.isPlane)) {
                target.copy(value);
            } else {
                mask[key] = value;
                if (programFields.has(key)) programChanged = true;
            }
        }
        // Material.copy сериализует userData и заново клонирует все секущие плоскости.
        // Маске нужны живые расширения исходного материала и текущие коэффициенты плоскостей.
        mask.userData = material.userData;
        mask.alphaTest = material.alphaTest;
        const planes = material.clippingPlanes;
        if (planes === null || planes === undefined) {
            if (mask.clippingPlanes !== planes) programChanged = true;
            mask.clippingPlanes = planes;
        } else {
            if (!mask.clippingPlanes || mask.clippingPlanes.length !== planes.length) {
                mask.clippingPlanes = planes.map(plane => plane.clone());
                programChanged = true;
            } else {
                for (let i = 0; i < planes.length; i++) mask.clippingPlanes[i].copy(planes[i]);
            }
        }
        if (entry.version !== material.version || entry.defines !== material.defines) {
            const defines = material.defines;
            const keys = Object.keys(defines || {});
            const saved = mask.defines;
            if (keys.length !== Object.keys(saved || {}).length || keys.some(key => saved?.[key] !== defines[key])) {
                mask.defines = defines ? {...defines} : defines;
                programChanged = true;
            }
            const key = material.customProgramCacheKey();
            if (entry.programKey !== key) {
                entry.programKey = key;
                entry.maskKey = key + ':n8ao-alpha-mask';
                programChanged = true;
            }
            entry.version = material.version;
            entry.defines = material.defines;
        }
        // Изменение version от двух проходов DoubleSide само по себе не меняет шейдер.
        if (programChanged) mask.needsUpdate = true;
        return mask;
    }

    function cachedMask(material) {
        if (!material.transparent || material.isShaderMaterial || material.isMeshPhysicalMaterial) {
            return original.call(this, material);
        }
        let compile = material.onBeforeCompile;
        for (const name of ['portableLightBeam', 'directionalLightFieldPrototype', 'surfacePattern']) {
            const state = material.userData[name];
            if (!state) continue;
            if (!state.batchKey || state.compile !== compile) return original.call(this, material);
            compile = state.previousCompile;
        }
        // Сохраняем fallback N8AO для неизвестных расширений материала.
        let baseCompile;
        for (let prototype = Object.getPrototypeOf(material); prototype; prototype = Object.getPrototypeOf(prototype)) {
            if (Object.hasOwn(prototype, 'onBeforeCompile')) baseCompile = prototype.onBeforeCompile;
        }
        if (compile !== baseCompile) return original.call(this, material);
        // При обычном смешивании накопленная альфа одинакова при любом порядке граней.
        // Глубина и трафарет при этом должны оставаться прежними.
        const singlePass = material.side === DoubleSide && !material.forceSinglePass
            && !material.depthWrite && !material.stencilWrite && material.blending === NormalBlending;
        // Стекло без карты альфы использует одинаковую прозрачность по всей
        // поверхности. Свет и цвет не участвуют в маске, а состояние глубины сохраняем.
        if (BasicMask && material.isMeshStandardMaterial && material.depthWrite && material.colorWrite
            && !material.map && !material.alphaMap && !material.alphaTest && !material.alphaHash
            && !material.vertexColors && !material.displacementMap && !material.clippingPlanes?.length
            && !material.userData.surfacePattern && !material.alphaToCoverage && !material.stencilWrite
            && !material.polygonOffset && !material.wireframe && !material.premultipliedAlpha
            && material.blending === NormalBlending && Number.isFinite(material.opacity)) {
            const key = [material.opacity,material.side,+material.forceSinglePass,+material.depthTest,material.depthFunc].join(':');
            let mask = plain.get(key);
            if (!mask && plain.size < 32) {
                mask = new BasicMask({color:0x000000,fog:false,toneMapped:false,transparent:true,
                    opacity:material.opacity,side:material.side,forceSinglePass:material.forceSinglePass,
                    depthTest:material.depthTest,depthFunc:material.depthFunc});
                plain.set(key,mask);
            }
            if (mask) return mask;
        }
        // Штатный Basic-шейдер после проверки прозрачности меняет лишь RGB.
        // Маска читает альфу, поэтому можно использовать уже подготовленный цветной материал.
        if (material.isMeshBasicMaterial && material.onBeforeCompile === baseCompile && !singlePass) {
            return material;
        }
        let entry = entries.get(material);
        if (!entry || entry.compile !== material.onBeforeCompile) {
            if (entry) release(material, entry);
            // Тот же тип материала сохраняет его vertex/deformation shader, но не требует JSON-клонирования.
            const mask = new material.constructor();
            mask.onBeforeCompile = (shader, renderer) => {
                material.onBeforeCompile.call(material, shader, renderer);
                const marker = shader.fragmentShader.includes('#include <alphahash_fragment>')
                    ? '#include <alphahash_fragment>' : '#include <alphatest_fragment>';
                shader.fragmentShader = shader.fragmentShader.replace(marker,
                    marker + '\n gl_FragColor = vec4(0.0, 0.0, 0.0, diffuseColor.a); return;');
            };
            mask.customProgramCacheKey = () => entry.maskKey;
            entry = {mask, compile: material.onBeforeCompile, version: -1,
                keys: Object.keys(material).filter(key => !ignored.has(key) && typeof material[key] !== 'function')};
            entry.release = () => release(material, entry);
            material.addEventListener?.('dispose', entry.release);
            entries.set(material, entry);
        }
        const mask = sync(material, entry);
        if (singlePass) mask.forceSinglePass = true;
        return mask;
    }

    pass.transparencyMaskMaterial = cachedMask;
    return () => {
        if (pass.transparencyMaskMaterial === cachedMask) pass.transparencyMaskMaterial = original;
        for (const [material, entry] of entries) release(material, entry);
        entries.clear();
        for (const mask of plain.values()) mask.dispose();
        plain.clear();
    };
}
