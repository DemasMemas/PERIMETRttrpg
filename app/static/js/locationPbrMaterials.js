import * as THREE from 'three';

const loader = new THREE.TextureLoader();
const textureCache = new Map();
const compressedTextureCache = new WeakMap();
let locationPbrRevision = 0;

export function getLocationPbrRevision() { return locationPbrRevision; }

function loadColorTexture(maps, renderer) {
    const loadOriginal = () => loadTexture(maps.color, true);
    if (!maps.colorKtx2 || !renderer?.capabilities?.isWebGL2) return loadOriginal();

    let textures = compressedTextureCache.get(renderer);
    if (!textures) compressedTextureCache.set(renderer, textures = new Map());
    if (!textures.has(maps.colorKtx2)) {
        const texture = import('three/addons/loaders/KTX2Loader.js').then(async ({ KTX2Loader }) => {
            const compressedLoader = new KTX2Loader()
                .setTranscoderPath('/static/vendor/three-0.162.0/examples/jsm/libs/basis/')
                .setWorkerLimit(1)
                .detectSupport(renderer);
            try {
                const result = await compressedLoader.loadAsync(maps.colorKtx2);
                result.wrapS = result.wrapT = THREE.RepeatWrapping;
                return result;
            } finally {
                compressedLoader.dispose();
            }
        });
        textures.set(maps.colorKtx2, texture);
    }
    return textures.get(maps.colorKtx2).catch(loadOriginal);
}

function loadTexture(url, colorSpace = false) {
    if (!textureCache.has(url)) {
        textureCache.set(url, new Promise((resolve, reject) => {
            loader.load(url, texture => {
                texture.wrapS = THREE.RepeatWrapping;
                texture.wrapT = THREE.RepeatWrapping;
                if (colorSpace) texture.colorSpace = THREE.SRGBColorSpace;
                resolve(texture);
            }, undefined, reject);
        }).catch(error => {
            textureCache.delete(url);
            throw error;
        }));
    }
    return textureCache.get(url);
}

export function applyLocationSRGBOutput(material, renderer) {
    if (!renderer || renderer.outputColorSpace !== THREE.LinearSRGBColorSpace) return;
    const previousCompile = material.onBeforeCompile;
    const previousKey = material.customProgramCacheKey();
    material.onBeforeCompile = (shader, activeRenderer) => {
        previousCompile.call(material, shader, activeRenderer);
        // Цветовая карта уже декодирована. Кодируем освещённый материал для вывода в линейной сцене.
        shader.fragmentShader = shader.fragmentShader.replace(
            '#include <colorspace_fragment>',
            '#include <colorspace_fragment>\ngl_FragColor = sRGBTransferOETF(gl_FragColor);',
        );
    };
    material.onBeforeCompile.locationBatch = { previousCompile, batchKey: 'srgb-output' };
    material.customProgramCacheKey = () => `${previousKey}:location-srgb-output`;
    material.needsUpdate = true;
}

function replaceShaderChunk(shader, name, uvName) {
    const token = `#include <${name}>`;
    const chunk = THREE.ShaderChunk[name];
    if (!chunk || !shader.fragmentShader.includes(token)) return false;
    shader.fragmentShader = shader.fragmentShader.replace(token,
        chunk.replaceAll(uvName, `(${uvName} + locationParallaxOffset)`));
    return true;
}

function addLocationHeightParallax(material, texture, maps) {
    material.userData.locationHeightMap = texture;
    material.userData.locationParallaxScale = maps.heightScale ?? 0.012;
    if (material.userData.locationParallaxHookInstalled) {
        material.needsUpdate = true;
        return;
    }
    const previousCompile = material.onBeforeCompile;
    const previousKey = material.customProgramCacheKey?.bind(material);
    material.onBeforeCompile = function(shader, renderer) {
        previousCompile?.call(this, shader, renderer);
        shader.uniforms.locationHeightMap = { value: material.userData.locationHeightMap };
        shader.uniforms.locationParallaxScale = { value: material.userData.locationParallaxScale };
        shader.uniforms.locationParallaxFade = { value: maps.heightFade || [12, 36] };
        shader.uniforms.locationHeightRange = { value: maps.heightRange || [0, 1] };
        shader.fragmentShader = shader.fragmentShader.replace(
            '#include <common>',
            `#include <common>
                uniform sampler2D locationHeightMap;
                uniform float locationParallaxScale;
                uniform vec2 locationParallaxFade;
                uniform vec2 locationHeightRange;
                float locationSampleHeight(vec2 uv, vec2 dx, vec2 dy) {
                    #if __VERSION__ >= 300
                        float height = textureGrad(locationHeightMap, uv, dx, dy).r;
                    #elif defined(GL_EXT_shader_texture_lod)
                        float height = texture2DGradEXT(locationHeightMap, uv, dx, dy).r;
                    #else
                        float height = texture2D(locationHeightMap, uv).r;
                    #endif
                    return clamp((height - locationHeightRange.x) / (locationHeightRange.y - locationHeightRange.x),
                        0.0, 1.0);
                }
                float locationHeightSelfShadow(vec2 uv, float baseHeight, vec3 lightDirection,
                    vec3 tangent, vec3 bitangent, vec3 surfaceNormal, float fade, vec2 dx, vec2 dy) {
                    vec3 lightTangent = vec3(dot(lightDirection, tangent), dot(lightDirection, bitangent),
                        dot(lightDirection, surfaceNormal));
                    if (lightTangent.z <= 0.03 || lightTangent.z >= 0.95 || fade <= 0.001) return 1.0;
                    vec2 rayDirection = lightTangent.xy / max(lightTangent.z, 0.18);
                    float rayLength = min(length(rayDirection), 3.0);
                    if (rayLength <= 0.001) return 1.0;
                    rayDirection = normalize(rayDirection) * rayLength;
                    float shadow = 1.0;
                    for (int stepIndex = 1; stepIndex <= 3; stepIndex++) {
                        float stepFraction = float(stepIndex) * 0.16;
                        vec2 sampleUv = uv + rayDirection * locationParallaxScale * stepFraction;
                        float rayHeight = baseHeight + stepFraction;
                        float sampleHeight = locationSampleHeight(sampleUv, dx, dy);
                        float blocked = smoothstep(rayHeight + 0.01, rayHeight + 0.06, sampleHeight);
                        shadow = min(shadow, mix(1.0, 0.2, blocked));
                    }
                    return mix(1.0, shadow, fade);
                }`
        );
        const offsetCode = `
            vec3 locationParallaxPosition = -vViewPosition;
            vec3 locationParallaxDp1 = dFdx(locationParallaxPosition);
            vec3 locationParallaxDp2 = dFdy(locationParallaxPosition);
            vec2 locationParallaxDu1 = dFdx(vMapUv);
            vec2 locationParallaxDu2 = dFdy(vMapUv);
            vec3 locationParallaxNormal = normalize(cross(locationParallaxDp1, locationParallaxDp2));
            vec3 locationParallaxView = normalize(vViewPosition);
            if (dot(locationParallaxNormal, locationParallaxView) < 0.0) locationParallaxNormal = -locationParallaxNormal;
            vec3 locationParallaxDp2Perp = cross(locationParallaxDp2, locationParallaxNormal);
            vec3 locationParallaxDp1Perp = cross(locationParallaxNormal, locationParallaxDp1);
            vec3 locationParallaxTangent = locationParallaxDp2Perp * locationParallaxDu1.x
                + locationParallaxDp1Perp * locationParallaxDu2.x;
            vec3 locationParallaxBitangent = locationParallaxDp2Perp * locationParallaxDu1.y
                + locationParallaxDp1Perp * locationParallaxDu2.y;
            float locationParallaxInvMax = inversesqrt(max(max(dot(locationParallaxTangent, locationParallaxTangent),
                dot(locationParallaxBitangent, locationParallaxBitangent)), 0.000001));
            locationParallaxTangent *= locationParallaxInvMax;
            locationParallaxBitangent *= locationParallaxInvMax;
            vec3 locationParallaxViewTangent = vec3(dot(locationParallaxView, locationParallaxTangent),
                dot(locationParallaxView, locationParallaxBitangent),
                max(abs(dot(locationParallaxView, locationParallaxNormal)), 0.2));
            float locationParallaxHeight = locationSampleHeight(vMapUv, locationParallaxDu1, locationParallaxDu2) - 0.5;
            float locationParallaxDistanceFade = 1.0 - smoothstep(locationParallaxFade.x,
                locationParallaxFade.y, length(vViewPosition));
            vec2 locationParallaxOffset = locationParallaxViewTangent.xy / locationParallaxViewTangent.z
                * locationParallaxHeight * locationParallaxScale * locationParallaxDistanceFade;
            locationParallaxOffset = clamp(locationParallaxOffset, vec2(-0.025), vec2(0.025));
            vec2 locationParallaxUv = vMapUv + locationParallaxOffset;
            // Compute the gradients before sampling inside the cavity branch and the shadow loop.
            vec2 locationReliefDx = dFdx(locationParallaxUv);
            vec2 locationReliefDy = dFdy(locationParallaxUv);
            float locationReliefHeight = locationSampleHeight(locationParallaxUv, locationReliefDx, locationReliefDy);
            float locationCavityShade = 1.0;
            if (locationParallaxDistanceFade > 0.001) {
                // Короткое затенение краями трещин заметно и в рассеянном свете.
                vec2 cavityStep = vec2(0.006, 0.005);
                float rimHeight = max(locationSampleHeight(locationParallaxUv + cavityStep, locationReliefDx, locationReliefDy),
                    locationSampleHeight(locationParallaxUv - cavityStep, locationReliefDx, locationReliefDy));
                float cavity = smoothstep(0.045, 0.24, rimHeight - locationReliefHeight);
                locationCavityShade = 1.0 - 0.52 * cavity * locationParallaxDistanceFade;
            }
            #if NUM_DIR_LIGHTS == 1
                DirectionalLight locationReliefSun[1];
                locationReliefSun[0] = directionalLights[0];
                locationReliefSun[0].color *= locationHeightSelfShadow(locationParallaxUv,
                    locationReliefHeight, directionalLights[0].direction,
                    locationParallaxTangent, locationParallaxBitangent, locationParallaxNormal,
                    locationParallaxDistanceFade, locationReliefDx, locationReliefDy);
                // Подменяем только солнце внутри штатного расчёта света. Фонари и лампы остаются отдельными.
                #define directionalLights locationReliefSun
            #endif
        `;
        const mapToken = '#include <map_fragment>';
        if (shader.fragmentShader.includes(mapToken)) {
            shader.fragmentShader = shader.fragmentShader.replace(mapToken,
                `${offsetCode}\n${THREE.ShaderChunk.map_fragment.replaceAll('vMapUv', 'locationParallaxUv')}`);
            replaceShaderChunk(shader, 'normal_fragment_maps', 'vNormalMapUv');
            replaceShaderChunk(shader, 'roughnessmap_fragment', 'vRoughnessMapUv');
            replaceShaderChunk(shader, 'metalnessmap_fragment', 'vMetalnessMapUv');
            replaceShaderChunk(shader, 'aomap_fragment', 'vAoMapUv');
            shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_end>',
                `#include <lights_fragment_end>
                #if NUM_DIR_LIGHTS == 1
                    #undef directionalLights
                #endif
                reflectedLight.indirectDiffuse *= locationCavityShade;`);
        }
    };
    material.onBeforeCompile.locationBatch = {
        previousCompile,
        batchKey: JSON.stringify(['parallax-v2', texture.id, material.userData.locationParallaxScale,
            maps.heightFade || [12, 36], maps.heightRange || [0, 1]]),
    };
    material.customProgramCacheKey = () => `${previousKey?.() || ''}:location-pbr-height-parallax-v2`;
    material.userData.locationParallaxHookInstalled = true;
    material.needsUpdate = true;
}

function applyLocationSurfaceTint(material, tint, luminance) {
    const previousCompile = material.onBeforeCompile;
    const previousKey = material.customProgramCacheKey();
    material.onBeforeCompile = (shader, renderer) => {
        previousCompile.call(material, shader, renderer);
        shader.uniforms.locationSurfaceTint = {value: new THREE.Color(tint)};
        shader.uniforms.locationSurfaceLuminance = {value: luminance};
        shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
            uniform vec3 locationSurfaceTint;
            uniform float locationSurfaceLuminance;`);
        const fragment = THREE.ShaderChunk.map_fragment.replace('diffuseColor *= sampledDiffuseColor;', `
            float surfaceTone = dot(sampledDiffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
            sampledDiffuseColor.rgb = clamp(locationSurfaceTint * (surfaceTone / locationSurfaceLuminance), 0.0, 1.0);
            diffuseColor *= sampledDiffuseColor;`);
        shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', fragment);
    };
    material.onBeforeCompile.locationBatch = { previousCompile, batchKey: JSON.stringify(['tint', tint, luminance]) };
    material.customProgramCacheKey = () => `${previousKey}:location-surface-tint`;
}

export function applyLocationRoofProfileFade(material) {
    const previousCompile = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    material.customProgramCacheKey = () => `${key}:roof-profile-fade`;
    material.onBeforeCompile = (shader, renderer) => {
        previousCompile.call(material, shader, renderer);
        shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>
            attribute float roofWaveOffset;
            varying float roofProfileFade;`)
            .replace('#include <begin_vertex>', `#include <begin_vertex>
                float roofDistance = -(modelViewMatrix * vec4(position, 1.)).z;
                roofProfileFade = smoothstep(28., 64., roofDistance);
                transformed.y -= roofWaveOffset * roofProfileFade;`);
        shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
            varying float roofProfileFade;`)
            .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
                vec3 roofSurfaceNormal = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
                normal = normalize(mix(normal, roofSurfaceNormal, roofProfileFade));`)
            .replace('#include <lights_physical_fragment>', `
                roughnessFactor = mix(roughnessFactor, max(roughnessFactor, .75), roofProfileFade);
                #include <lights_physical_fragment>`);
    };
    material.onBeforeCompile.locationBatch = { previousCompile, batchKey: 'roof-profile-fade', normal: true };
    material.needsUpdate = true;
}

export function applyLocationSurfaceWear(material, {wallpaper = false} = {}) {
    const previousCompile = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    material.customProgramCacheKey=()=>`${key}:location-surface-wear:${wallpaper}`;
    material.onBeforeCompile=(shader,renderer)=>{
        previousCompile.call(material, shader, renderer);
        shader.vertexShader=shader.vertexShader
            .replace('#include <common>', '#include <common>\nvarying vec3 wearPosition;\nvarying vec3 wearNormal;')
            .replace('#include <begin_vertex>', `#include <begin_vertex>
                wearPosition = (modelMatrix * vec4(position, 1.)).xyz;
                wearNormal = normalize(mat3(modelMatrix) * normal);
            `);
        shader.fragmentShader=shader.fragmentShader.replace('#include <common>',`#include <common>
            varying vec3 wearPosition;
            varying vec3 wearNormal;
            float wearHash(vec2 p) { return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
            float wearMask(float d, float inner, float outer) {
                float span = min(fwidth(d) * .65, .12);
                return 1. - smoothstep(inner - span, outer + span, d);
            }
        `);
        shader.fragmentShader=shader.fragmentShader.replace('#include <color_fragment>',`#include <color_fragment>
            vec3 wearAxis = abs(wearNormal);
            vec2 wearUv = wearAxis.y > .65 ? wearPosition.xz
                : wearAxis.x > .65 ? wearPosition.zy : wearPosition.xy;
            vec2 wearCell = floor(wearUv * 1.65);
            vec2 wearCenter = vec2(wearHash(wearCell + 8.7), wearHash(wearCell - 17.3)) * .64 + .18;
            vec2 wearOffset = fract(wearUv * 1.65) - wearCenter;
            float wearSize = mix(.04,.14,wearHash(wearCell + 24.1));
            float wearEdge = length(wearOffset * vec2(1.,1.35))
                + .009*sin(wearOffset.x*76. + wearOffset.y*29.)+.012*sin(wearOffset.y*53. - wearOffset.x*23.);
            float wearChip = wearMask(wearEdge,wearSize*.76,wearSize+.008)
                * step(.80,wearHash(wearCell));
            float wearScratchAcross=abs(dot(wearOffset,vec2(.64,.77))+.012*sin(wearOffset.x*25.));
            float wearScratchAlong=abs(dot(wearOffset,vec2(.77,-.64)));
            float wearScratch=wearMask(wearScratchAcross,.002,.010)
                *wearMask(wearScratchAlong,.11,.24)*step(.72,wearHash(wearCell+12.));
            wearScratch *= 1.-smoothstep(.016,.075,fwidth(wearScratchAcross));
            float wearDepth=wearChip*.0026+wearScratch*.00075;
            diffuseColor.rgb *= 1. - wearChip * vec3(.23,.26,.29) - wearScratch * .17;
            ${wallpaper?`
                float paperPlane = wearAxis.x > .65 ? wearPosition.x : wearPosition.z;
                vec2 paperUv = wearUv * .77;
                vec2 paperCell = floor(paperUv);
                vec2 paperSeed = paperCell + floor(paperPlane * 4. + .5) * vec2(.79, 1.23);
                vec2 paperCenter = vec2(wearHash(paperSeed + 13.1), wearHash(paperSeed - 19.4));
                vec2 paper = fract(paperUv) - mix(vec2(.29), vec2(.71), paperCenter);
                float paperKind = wearHash(paperSeed + 24.6);
                float paperAngle = (wearHash(paperSeed - 8.2) - .5) * 2.5;
                vec2 paperDirection = vec2(cos(paperAngle), sin(paperAngle));
                vec2 paperLocal = vec2(dot(paper, paperDirection), dot(paper, vec2(-paperDirection.y,paperDirection.x)));
                float paperRadius = mix(.053, .192, wearHash(paperSeed + 32.1));
                float paperAspect = mix(.78, 2.35, paperKind * paperKind);
                float tear = length(paperLocal * vec2(paperAspect, 1.));
                tear += paperRadius * (.13 * sin(paperLocal.y * 38. + paperKind * 21.)
                     + .09 * sin(dot(paperLocal, vec2(61., 27.)) + paperAngle * 6.));
                float torn = step(.65, wearHash(paperSeed - 41.1));
                float exposed = wearMask(tear, paperRadius * .90, paperRadius) * torn;
                float curl = max(0., wearMask(tear, paperRadius, paperRadius + .013) * torn - exposed);
                float plaster = mix(.84, 1.06, paperCenter.y);
                diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.37,.32,.25) * plaster * (1. - wearChip*.22), exposed*.94);
                diffuseColor.rgb *= 1. - curl * mix(.14, .34, paperKind);
                wearDepth += exposed*.0015 - curl*.0028;
            `:''}
        `);
        shader.fragmentShader=shader.fragmentShader.replace('#include <normal_fragment_maps>',`#include <normal_fragment_maps>
            vec3 wearDx=dFdx(-vViewPosition), wearDy=dFdy(-vViewPosition);
            vec3 wearCrossX=cross(wearDy,normal), wearCrossY=cross(normal,wearDx);
            float wearDet=dot(wearDx,wearCrossX);
            vec3 wearSlope=(dFdx(wearDepth)*wearCrossX+dFdy(wearDepth)*wearCrossY)*sign(wearDet);
            normal=normalize(normal*max(abs(wearDet),1.e-8)+wearSlope);
        `);
    };
    material.onBeforeCompile.locationBatch = { previousCompile, batchKey: `surface-wear:${wallpaper}`, normal: true };
    material.needsUpdate = true;
}

export function applyLocationPbrMaterial(material, maps, renderer, {fallbackColor, tint, luminance, colorScale = 1} = {}) {
    if (!maps?.color || !maps.normal || !maps.arm) return false;
    material.userData.pbrActive = true;
    material.color.set(tint ?? fallbackColor ?? 0xffffff);
    if (colorScale !== 1) material.color.multiplyScalar(colorScale);
    applyLocationSRGBOutput(material, renderer);
    if (tint && luminance > 0) applyLocationSurfaceTint(material, tint, luminance);
    Promise.all([loadColorTexture(maps, renderer), loadTexture(maps.normal), loadTexture(maps.arm)])
        .then(([color, normal, arm]) => {
            if (!material.userData.pbrActive) return;
            material.color.set(0xffffff);
            if (colorScale !== 1) material.color.multiplyScalar(colorScale);
            material.map = color;
            material.normalMap = normal;
            material.aoMap = arm;
            material.roughnessMap = arm;
            material.metalnessMap = arm;
            material.metalness = maps.metalnessFactor ?? 1;
            material.roughness = 1;
            material.aoMapIntensity = 0.7;
            material.userData.pbrMapsReady = true;
            if (material.userData.locationHeightPending && material.userData.pbrActive) {
                addLocationHeightParallax(material, material.userData.locationHeightPending, maps);
            }
            material.needsUpdate = true;
            locationPbrRevision++;
        })
        .catch(error => console.warn('PBR maps unavailable; keeping procedural surface', error));
    if (maps.height) {
        loadTexture(maps.height).then(height => {
            if (!material.userData.pbrActive) return;
            material.userData.locationHeightPending = height;
            if (material.userData.pbrMapsReady) {
                addLocationHeightParallax(material, height, maps);
                locationPbrRevision++;
            }
        }).catch(error => console.warn('PBR height map unavailable; keeping color and normal maps', error));
    }
    return true;
}

export function releaseLocationPbrMaterial(material) {
    if (material?.userData) material.userData.pbrActive = false;
}

// Called after all local materials have been released. Keep the downloaded
// images cached, but remove renderer dispose callbacks and GPU allocations.
export function releaseLocationPbrTextures(renderer) {
    for (const pending of textureCache.values()) pending.then(texture => texture.dispose()).catch(() => {});
    const compressed = compressedTextureCache.get(renderer);
    if (compressed) {
        for (const pending of compressed.values()) pending.then(texture => texture.dispose()).catch(() => {});
        compressedTextureCache.delete(renderer);
    }
}

export function tileLocationPbrBoxUvs(geometry, width, height, depth, metersPerTile = 2) {
    const uv = geometry.attributes.uv;
    if (!uv || uv.count !== 24) return;
    const faces = [
        [depth, height], [depth, height],
        [width, depth], [width, depth],
        [width, height], [width, height],
    ];
    faces.forEach(([u, v], face) => {
        for (let corner = 0; corner < 4; corner++) {
            const index = face * 4 + corner;
            uv.setXY(index, uv.getX(index) * u / metersPerTile,
                uv.getY(index) * v / metersPerTile);
        }
    });
    uv.needsUpdate = true;
    geometry.setAttribute('uv2', uv.clone());
}

export function alignLocationPbrFloorUvs(geometry, mesh, metersPerTile = 2) {
    const position = geometry.attributes.position;
    const normal = geometry.attributes.normal;
    const uv = geometry.attributes.uv;
    if (!position || !normal || !uv) return;
    const point = new THREE.Vector3();
    for (let index = 0; index < position.count; index++) {
        if (Math.abs(normal.getY(index)) < 0.5) continue;
        point.fromBufferAttribute(position, index);
        mesh.localToWorld(point);
        uv.setXY(index, point.x / metersPerTile, point.z / metersPerTile);
    }
    uv.needsUpdate = true;
    geometry.setAttribute('uv2', uv.clone());
}

export function alignLocationPbrWallUvs(geometry, mesh, rotation, [tileWidth, tileHeight]) {
    const {position, normal, uv} = geometry.attributes;
    if (!position || !normal || !uv) return;
    const point = new THREE.Vector3();
    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);
    for (let index = 0; index < position.count; index++) {
        point.fromBufferAttribute(position, index);
        mesh.localToWorld(point);
        const along = point.x * cos - point.z * sin;
        const across = point.x * sin + point.z * cos;
        const nx = normal.getX(index);
        const nz = normal.getZ(index);
        if (Math.abs(normal.getY(index)) > 0.5) {
            uv.setXY(index, along / tileWidth, across / tileHeight);
        } else {
            // Сдвиг от положения плоскости отличает параллельные стены и сохраняет стыки секций.
            const horizontal = Math.abs(nx) > Math.abs(nz)
                ? (-across + along * .31) * Math.sign(nx)
                : (along + across * .31) * Math.sign(nz);
            uv.setXY(index, horizontal / tileWidth, point.y / tileHeight);
        }
    }
    uv.needsUpdate = true;
    geometry.setAttribute('uv2', uv.clone());
}

export function alignLocationPbrRoofUvs(mesh, section, metersPerTile) {
    const {position, normal, uv} = mesh.geometry.attributes;
    const [originX, originZ] = section.origin;
    for (let i = 0; i < position.count; i++) {
        const nx = normal.getX(i), ny = normal.getY(i), nz = normal.getZ(i);
        if (Math.abs(ny) < .25) continue;
        const x = (position.getX(i) + originX) * mesh.scale.x;
        const z = (position.getZ(i) + originZ) * mesh.scale.z;
        const alongX = Math.abs(nx) > Math.abs(nz) + 1e-6;
        const rise = (alongX ? nx / mesh.scale.x : nz / mesh.scale.z) / (ny / mesh.scale.y);
        uv.setXY(i, (alongX ? -z : x) / metersPerTile, (alongX ? x : z) * Math.hypot(1, rise) / metersPerTile);
    }
    uv.needsUpdate = true;
    mesh.geometry.setAttribute('uv2', uv.clone());
}
