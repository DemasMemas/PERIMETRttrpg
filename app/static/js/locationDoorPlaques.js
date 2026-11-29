// Общий вызов для табличек. Исходные текстуры сохраняют фильтрацию и цветовое пространство.
const MAPS_PER_BATCH = 8;

function installPlaqueMaps(material, entries) {
    const samples = entries.map((_,index) => {
        const sampler = index === 0 ? 'map' : `plaqueMap${index}`;
        return `${index ? `if (vPlaqueMap == ${index}.) ` : ''}
            plaqueTexel = textureGrad(${sampler}, vMapUv, plaqueDx, plaqueDy);`;
    }).join('\n');
    const uniforms = entries.slice(1).map(({map},index) => {
        const name = `plaqueMap${index + 1}`;
        return {name, value:map};
    });
    material.customProgramCacheKey = () => `location-door-plaques:${entries.length}`;
    material.onBeforeCompile = shader => {
        shader.vertexShader = `attribute float plaqueMapIndex;
            flat varying float vPlaqueMap;
            ${shader.vertexShader}`.replace('#include <uv_vertex>',
            '#include <uv_vertex>\n vPlaqueMap = plaqueMapIndex;');
        for (const {name,value} of uniforms) shader.uniforms[name] = {value};
        shader.fragmentShader = `flat varying float vPlaqueMap;
            ${uniforms.map(({name}) => `uniform sampler2D ${name};`).join('\n')}
            ${shader.fragmentShader}`.replace('#include <map_fragment>', `
            vec2 plaqueDx = dFdx(vMapUv), plaqueDy = dFdy(vMapUv);
            vec4 plaqueTexel;
            ${samples}
            diffuseColor *= plaqueTexel;
        `);
    };
}

export function createLocationDoorPlaques(THREE, scene) {
    const group = new THREE.Group();
    group.name = 'location_door_plaques';
    group.matrixWorldAutoUpdate = group.matrixAutoUpdate = false;
    group.userData.skipSunShadowScan = true;
    group.userData.locationDoorPlaques = true;
    group.userData.locationSceneryDrawRoot = true;
    group.visible = false;
    scene.add(group);
    const scale = new THREE.Matrix4(), transform = new THREE.Matrix4();
    const hidden = [];
    const batches = [];
    let previousSources = [];

    function release() {
        for (const {mesh} of batches) {
            group.remove(mesh);
            mesh.dispose();
            mesh.geometry.dispose();
            mesh.material.dispose();
        }
        batches.length = 0;
    }

    function rebuild(inputs) {
        const nextSources = [];
        for (const {root,plaque} of inputs) {
            if (!plaque) continue;
            const {material,geometry,receiveShadow} = plaque;
            if (!material.map) continue;
            nextSources.push({root,plaque,material,geometry,map:material.map,layers:plaque.layers.mask,receiveShadow});
        }
        if (nextSources.length === previousSources.length && nextSources.every((entry,i) => {
            const previous = previousSources[i];
            return previous.plaque === entry.plaque && previous.material === entry.material
                && previous.geometry === entry.geometry && previous.map === entry.map
                && previous.layers === entry.layers && previous.receiveShadow === entry.receiveShadow;
        })) return;
        previousSources = nextSources;
        release();
        const groups = new Map();
        for (const source of nextSources) {
            const key = [source.layers,source.receiveShadow].join(':');
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(source);
        }
        for (const entries of groups.values()) {
            for (let start = 0; start + 1 < entries.length; start += MAPS_PER_BATCH) {
                const sources = entries.slice(start,start + MAPS_PER_BATCH);
                const material = new THREE.MeshBasicMaterial({map:sources[0].map,toneMapped:false});
                installPlaqueMaps(material,sources);
                const geometry = new THREE.PlaneGeometry(1,1);
                const index = new THREE.InstancedBufferAttribute(new Float32Array(sources.length),1);
                index.setUsage(THREE.DynamicDrawUsage);
                geometry.setAttribute('plaqueMapIndex',index);
                const mesh = new THREE.InstancedMesh(geometry,material,sources.length);
                mesh.name = 'location_door_plaques';
                mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
                mesh.setColorAt(0,material.color);
                mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
                mesh.layers.mask = sources[0].layers;
                mesh.receiveShadow = sources[0].receiveShadow;
                mesh.matrixWorldAutoUpdate = mesh.matrixAutoUpdate = false;
                // Видимость отдельных табличек уже проверена относительно исходных мешей.
                mesh.frustumCulled = false;
                mesh.raycast = () => {};
                group.add(mesh);
                batches.push({mesh,index,sources,active:[],revisions:[]});
            }
        }
    }

    function prepare(camera, frustum, rootVisible) {
        for (const {mesh,index,sources,active,revisions} of batches) {
            let count = 0, moved = false, colored = false, selectionChanged = false;
            for (let i = 0; i < sources.length; i++) {
                const {root,plaque,material,geometry,map,layers,receiveShadow} = sources[i];
                if (!rootVisible(root) || !plaque.visible || plaque.parent !== root
                    || plaque.material !== material || plaque.geometry !== geometry || !material.visible
                    || material.map !== map || !map || material.transparent || material.opacity !== 1
                    || plaque.renderOrder || root.renderOrder || plaque.layers.mask !== layers
                    || plaque.receiveShadow !== receiveShadow || !camera.layers.test(plaque.layers)
                    || plaque.frustumCulled && !frustum.intersectsObject(plaque)) continue;
                const revision = root.userData.solidTransformRevision;
                if (active[count] !== i || revisions[count] !== revision) {
                    const {width,height} = geometry.parameters;
                    mesh.setMatrixAt(count,transform.copy(plaque.matrixWorld).multiply(scale.makeScale(width,height,1)));
                    revisions[count] = revision;
                    moved = true;
                }
                if (active[count] !== i) {
                    index.setX(count,i);
                    active[count] = i;
                    selectionChanged = true;
                }
                const {r,g,b} = material.color, colors = mesh.instanceColor.array;
                const offset = count * 3;
                if (colors[offset] !== Math.fround(r) || colors[offset + 1] !== Math.fround(g)
                    || colors[offset + 2] !== Math.fround(b)) {
                    mesh.setColorAt(count,material.color);
                    colored = true;
                }
                hidden.push(plaque);
                count++;
            }
            mesh.visible = count > 1;
            if (count <= 1) hidden.length -= count;
            mesh.count = count;
            if (moved) mesh.instanceMatrix.needsUpdate = true;
            if (colored) mesh.instanceColor.needsUpdate = true;
            if (selectionChanged) index.needsUpdate = true;
        }
        for (const plaque of hidden) plaque.visible = false;
        group.visible = hidden.length > 0;
    }

    function restore() {
        for (const plaque of hidden) plaque.visible = true;
        hidden.length = 0;
        group.visible = false;
    }

    function withOriginals(draw) {
        if (!group.visible) return draw();
        group.visible = false;
        for (const plaque of hidden) plaque.visible = true;
        try { return draw(); }
        finally {
            for (const plaque of hidden) plaque.visible = false;
            group.visible = true;
        }
    }

    return {rebuild,prepare,restore,withOriginals,dispose() {
        restore();
        release();
        previousSources = [];
        scene.remove(group);
    }};
}
