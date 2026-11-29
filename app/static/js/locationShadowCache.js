// Плотно размещаем существующую карту теней вокруг всей локации в системе
// координат солнца. Камера игрока не влияет на объём и не сбрасывает кэш.
export function fitLocationSunShadow(THREE, light, bounds) {
    light.updateWorldMatrix(true, false);
    light.target.updateWorldMatrix(true, false);
    light.shadow.updateMatrices(light);
    const camera = light.shadow.camera;
    const point = new THREE.Vector3();
    let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
    for (const x of [bounds.minX, bounds.maxX]) {
        for (const y of [bounds.minY, bounds.maxY]) {
            for (const z of [bounds.minZ, bounds.maxZ]) {
                point.set(x, y, z).applyMatrix4(camera.matrixWorldInverse);
                left = Math.min(left, point.x); right = Math.max(right, point.x);
                bottom = Math.min(bottom, point.y); top = Math.max(top, point.y);
            }
        }
    }
    camera.left = left - 1; camera.right = right + 1;
    camera.bottom = bottom - 1; camera.top = top + 1;
    camera.updateProjectionMatrix();
    return Math.max(camera.right - camera.left, camera.top - camera.bottom) / light.shadow.mapSize.x;
}

export function locationSunShadowRegion(THREE, shadow, bounds, maxSize = 512) {
    if (!shadow.map || !shadow.mapPass || !shadow.camera.isOrthographicCamera) return null;
    const {x: width, y: height} = shadow.mapSize;
    if (shadow.map.width !== width || shadow.map.height !== height) return null;
    const pixel = new THREE.Vector3();
    let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
    for (const x of [bounds.min.x, bounds.max.x]) {
        for (const y of [bounds.min.y, bounds.max.y]) {
            for (const z of [bounds.min.z, bounds.max.z]) {
                pixel.set(x,y,z).project(shadow.camera);
                left = Math.min(left, (pixel.x + 1) * width / 2);
                right = Math.max(right, (pixel.x + 1) * width / 2);
                bottom = Math.min(bottom, (pixel.y + 1) * height / 2);
                top = Math.max(top, (pixel.y + 1) * height / 2);
            }
        }
    }
    if (![left,right,bottom,top].every(Number.isFinite)) return null;
    // Первый запас охватывает влияние изменившейся глубины на VSM.
    // Второй даёт обоим фильтрам исходные отсчёты за границей обновления.
    const pad = Math.ceil(shadow.radius) + 2;
    const range = (marginX, marginY) => {
        const x = Math.max(0, Math.floor(left) - marginX);
        const y = Math.max(0, Math.floor(bottom) - marginY);
        return [x, y, Math.min(width, Math.ceil(right) + marginX) - x,
            Math.min(height, Math.ceil(top) + marginY) - y];
    };
    const output = range(pad,pad);
    const vertical = range(2 * pad,pad);
    const raw = range(2 * pad,2 * pad);
    if (output[2] <= 0 || output[3] <= 0 || raw[2] > maxSize || raw[3] > maxSize) return null;
    return {output,vertical,raw,maxSize};
}

// Display cutaways affect the main camera only. Original roots still own
// interaction, fog and edits; temporarily restore their physical shadow form.
export function createLocationShadowPass(renderer,roots,withOriginals=draw=>draw(),spotTerrain=()=>[],syncSpotDepth,buildingBatches,{rawDepthFilter,momentShadowType}={}) {
    const original=renderer.shadowMap.render;
    function renderMaps(lights,...args) {
        if(momentShadowType===undefined||this.type!==momentShadowType)return original.call(this,lights,...args);
        // Прожекторы читают исходную глубину своим PCF и общим массивом.
        // Встроенный VSM Three.js уже оставляет кубические карты точечных
        // источников без размытия; так же исключаем карты прожекторов.
        const raw=Array.isArray(lights)&&this.enabled&&(this.autoUpdate||this.needsUpdate)
            ?lights.filter(light=>(light.isSpotLight||light.isPointLight)&&(this.needsUpdate||light.shadow.autoUpdate||light.shadow.needsUpdate)):[];
        const saved=raw.filter(light=>light.isSpotLight).map(light=>[light.shadow,Object.hasOwn(light.shadow,'isPointLightShadow'),light.shadow.isPointLightShadow]);
        for(const [shadow] of saved)shadow.isPointLightShadow=true;
        try{
            const result=original.call(this,lights,...args);
            if(rawDepthFilter!==undefined)for(const light of raw){
                const texture=light.shadow.map?.texture;
                if(texture&&(texture.minFilter!==rawDepthFilter||texture.magFilter!==rawDepthFilter)){
                    texture.minFilter=texture.magFilter=rawDepthFilter;texture.needsUpdate=true;
                }
            }
            return result;
        }
        finally{for(const [shadow,owned,value] of saved){if(owned)shadow.isPointLightShadow=value;else delete shadow.isPointLightShadow;}}
    }
    function run(draw, localOnly = false){
        const changes=[];
        const set=(o,key,value)=>{if(o[key]!==value){changes.push([o,key,o[key]]);o[key]=value;}};
        const shadowRoots=roots();
        for(const root of shadowRoots){
            const visible=root.userData?.physicalShadowVisible;
            if(visible===undefined)continue;
            set(root,'visible',visible);
            const meshes=root.userData.physicalShadowMeshes;
            if(!visible||!meshes)continue;
            for(const child of meshes){
                const base=child.userData?.physicalShadow;
                if(!base)continue;
                set(child,'visible',base.visible);set(child,'castShadow',base.castShadow);
                for(const material of Array.isArray(child.material)?child.material:[child.material])if(material){set(material,'opacity',base.opacity);set(material,'side',base.side);}
            }
        }
        // При узкой проекции отдельные меши точнее отсекаются, чем
        // объединённый буфер теней целого участка здания.
        try{return buildingBatches && !localOnly ? buildingBatches.draw(shadowRoots,draw) : draw();}
        finally{for(let i=changes.length-1;i>=0;i--){const [o,key,value]=changes[i];o[key]=value;}}
    }
    function renderShadows(lights, ...args) {
        if (Array.isArray(lights) && (!this.enabled || (!this.autoUpdate && !this.needsUpdate)
            || (!this.needsUpdate && !lights.some(light => light.shadow?.autoUpdate || light.shadow?.needsUpdate)))) {
            return renderMaps.call(this, lights, ...args);
        }
        const localOnly = this.type === momentShadowType && !this.needsUpdate && Array.isArray(lights)
            && lights.every(light => !light.shadow?.needsUpdate && !light.shadow?.autoUpdate
                || light.isDirectionalLight && light.shadow?.locationVsmRegion);
        return withOriginals(() => run(() => {
            const force = this.needsUpdate;
            const filtered = Array.isArray(lights) ? lights.filter(light => light.shadow?.portableOwner
                && (force || light.shadow.autoUpdate || light.shadow.needsUpdate)) : [];
            if (!filtered.length) return renderMaps.call(this, lights, ...args);
            renderMaps.call(this, lights.filter(light => !filtered.includes(light)), ...args);
            for (const light of filtered) {
                const owner = light.shadow.portableOwner;
                const visible = owner.visible;
                const terrain = light.isSpotLight ? spotTerrain().filter(mesh => mesh && !mesh.castShadow) : [];
                owner.visible = false;
                for (const mesh of terrain) mesh.castShadow = true;
                this.needsUpdate = force;
                try { renderMaps.call(this, [light], ...args); }
                finally {
                    owner.visible = visible;
                    for (const mesh of terrain) mesh.castShadow = false;
                }
            }
        }, localOnly));
    }
    renderer.shadowMap.render = function (lights, ...args) {
        if (!syncSpotDepth || !Array.isArray(lights) || !lights.length) return renderShadows.call(this, lights, ...args);
        const updated = new Set(this.enabled && (this.autoUpdate || this.needsUpdate)
            ? lights.filter(light => light.isSpotLight && light.intensity > 0
                && (light.shadow.autoUpdate || light.shadow.needsUpdate))
            : []);
        renderShadows.call(this, lights, ...args);
        syncSpotDepth(renderer, lights, updated);
    };
    return{run,dispose(){renderer.shadowMap.render=original;buildingBatches?.dispose();}};
}

export function createLocationBuildingShadowBatches(THREE, scene) {
    const batches = new Map();
    const materials = new Map();
    const position = new THREE.Vector3();
    const movedSphere = new THREE.Sphere();
    const defaultShadowSide = [THREE.BackSide, THREE.FrontSide, THREE.DoubleSide];
    // Небольшие группы сохраняют отсечение геометрии по камере источника света.
    const bucketSize = 16;

    function eligible(mesh) {
        const material = mesh.material;
        const geometry = mesh.geometry;
        if (!mesh.isMesh || !mesh.castShadow || mesh.isInstancedMesh || mesh.isSkinnedMesh || mesh.isBatchedMesh
            || mesh.morphTargetInfluences?.length || mesh.customDepthMaterial || mesh.customDistanceMaterial
            || !material?.isMaterial || !material.visible || material.transparent || material.opacity !== 1
            || material.alphaTest || material.alphaHash || material.alphaMap || material.displacementMap || material.wireframe || material.clipShadows
            || mesh.matrixWorld.determinant() <= 0) return false;
        const points = geometry.getAttribute('position');
        return points?.itemSize === 3 && points.count > 0 && !points.normalized && !points.isInterleavedBufferAttribute
            && points.array instanceof Float32Array && geometry.drawRange.start === 0
            && geometry.drawRange.count >= (geometry.index?.count ?? points.count);
    }

    function release(key, batch) {
        scene.remove(batch.mesh);
        batch.mesh.geometry.dispose();
        batches.delete(key);
    }

    function writePositions(source, coordinates, vertexOffset) {
        const points = source.geometry.attributes.position;
        for (let i = 0; i < points.count; i++) {
            position.fromBufferAttribute(points, i).applyMatrix4(source.matrixWorld);
            position.toArray(coordinates, (vertexOffset + i) * 3);
        }
    }

    function createBatch(sources, side) {
        let vertices = 0, elements = 0;
        for (const source of sources) {
            vertices += source.geometry.attributes.position.count;
            elements += source.geometry.index?.count ?? source.geometry.attributes.position.count;
        }
        const coordinates = new Float32Array(vertices * 3);
        const indices = vertices > 65535 ? new Uint32Array(elements) : new Uint16Array(elements);
        let vertexOffset = 0, elementOffset = 0;
        const records = [];
        for (const source of sources) {
            const points = source.geometry.attributes.position;
            writePositions(source, coordinates, vertexOffset);
            const index = source.geometry.index;
            records.push({source, geometry: source.geometry, vertexOffset,
                positionVersion: points.version, indexVersion: index?.version, matrix: source.matrixWorld.elements.slice()});
            const length = index?.count ?? points.count;
            for (let i = 0; i < length; i++) indices[elementOffset++] = vertexOffset + (index ? index.getX(i) : i);
            vertexOffset += points.count;
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(coordinates, 3));
        geometry.setIndex(new THREE.BufferAttribute(indices, 1));
        geometry.computeBoundingSphere();
        if (!materials.has(side)) materials.set(side, new THREE.MeshBasicMaterial({shadowSide: side}));
        const mesh = new THREE.Mesh(geometry, materials.get(side));
        mesh.castShadow = true;
        mesh.visible = false;
        mesh.frustumCulled = sources[0].frustumCulled;
        mesh.layers.mask = sources[0].layers.mask;
        mesh.matrixAutoUpdate = false;
        mesh.userData.locationBuildingShadowBatch = true;
        mesh.userData.skipSunShadowScan = true;
        scene.add(mesh);
        return {mesh, records};
    }

    return {
        draw(roots, render) {
            // Здесь уже восстановлена физическая форма скрытых камерой этажей.
            const groups = new Map();
            for (const root of roots) {
                if (!root.userData?.stableSunShadow || !root.visible) continue;
                root.traverseVisible(mesh => {
                    if (!eligible(mesh)) return;
                    const side = mesh.material.shadowSide ?? defaultShadowSide[mesh.material.side];
                    const matrix = (mesh.userData.locationDoorPanel ? root : mesh).matrixWorld.elements;
                    const key = `${Math.floor(matrix[12] / bucketSize)}:${Math.floor(matrix[14] / bucketSize)}:${side}:${mesh.layers.mask}:${mesh.frustumCulled}`;
                    if (!groups.has(key)) groups.set(key, {side, sources: []});
                    groups.get(key).sources.push(mesh);
                });
            }
            for (const [key, batch] of batches) if ((groups.get(key)?.sources.length || 0) < 2) release(key, batch);
            const active = [];
            try {
                for (const [key, {side, sources}] of groups) {
                    if (sources.length < 2) continue;
                    let batch = batches.get(key);
                    const moved = [];
                    if (!batch || batch.records.length !== sources.length || sources.some((source, i) => {
                        const saved = batch.records[i], geometry = source.geometry;
                        if (saved.source !== source || saved.geometry !== geometry
                            || saved.positionVersion !== geometry.attributes.position.version
                            || saved.indexVersion !== geometry.index?.version) return true;
                        if (source.matrixWorld.elements.some((value, j) => value !== saved.matrix[j])) moved.push(saved);
                        return false;
                    })) {
                        if (batch) release(key, batch);
                        batch = createBatch(sources, side);
                        batches.set(key, batch);
                    } else if (moved.length) {
                        const geometry = batch.mesh.geometry, points = geometry.attributes.position;
                        for (const {source, vertexOffset} of moved) {
                            writePositions(source, points.array, vertexOffset);
                            points.addUpdateRange(vertexOffset * 3, source.geometry.attributes.position.count * 3);
                            if (!source.geometry.boundingSphere) source.geometry.computeBoundingSphere();
                            movedSphere.copy(source.geometry.boundingSphere).applyMatrix4(source.matrixWorld);
                            geometry.boundingSphere.union(movedSphere);
                        }
                        for (const record of moved) record.matrix = record.source.matrixWorld.elements.slice();
                        points.needsUpdate = true;
                    }
                    batch.mesh.visible = true;
                    active.push(batch);
                    for (const record of batch.records) {
                        record.receiveShadow=record.source.receiveShadow;
                        record.source.castShadow=false;
                        // VSM включает принимающие тень поверхности: исходная
                        // деталь не должна рисоваться поверх своего батча ещё раз.
                        record.source.receiveShadow=false;
                    }
                }
                return render();
            } finally {
                for (const batch of active) {
                    batch.mesh.visible = false;
                    for (const {source,receiveShadow} of batch.records) {
                        source.castShadow=true;source.receiveShadow=receiveShadow;
                    }
                }
            }
        },
        dispose() {
            for (const [key, batch] of batches) release(key, batch);
            for (const material of materials.values()) material.dispose();
            materials.clear();
        },
    };
}

// The sun and its shadow camera are fixed in the location. Reuse their map
// until a caster (including its parents), geometry or light actually changes.
// Local lamp shadows retain their own existing update policy.
export function createLocationShadowCache(light,{includeReceivers=false, scene:trackedScene=null, THREE=null}={}) {
    const shadow=light.shadow,previousAutoUpdate=shadow.autoUpdate;
    let records=new WeakMap(),worldTransforms=new WeakMap(),frame=0,lastCount=-1;
    let stableRoots=new WeakMap();
    let stablePoses=new WeakMap();
    let debugInfo = [];
    let debugStats = null;
    const staticRoots = new Set(), dynamicRoots = new Set();
    const staticReasons = new Set();
    let movedBounds = null;
    const nodeValues=new Array(21),materialValues=new Array(17);
    const safePoseMaterial = material => material?.isMeshStandardMaterial && !material.alphaTest
        && !material.alphaMap && !material.displacementMap && !material.clipShadows && !material.wireframe;
    shadow.autoUpdate=false;
    shadow.needsUpdate=true;
    function requestStaticUpdate(reason) {
        shadow.needsUpdate = true;
        movedBounds = null;
        if (staticReasons.size < 8) staticReasons.add(reason);
    }
    function staticLabel(root) {
        return root.userData.locationObject?.name || root.userData.locationObject?.type || root.name || 'объект сцены';
    }
    function invalidateStatic(root, reason) {
        if (staticRoots.has(root)) requestStaticUpdate(`${reason}: ${staticLabel(root)}`);
    }
    function moveStatic(root, bounds) {
        if (!staticRoots.has(root)) return;
        if (!THREE || shadow.needsUpdate || bounds.isEmpty()) {
            invalidateStatic(root,'перемещение');
            return;
        }
        if (movedBounds) movedBounds.union(bounds);
        else movedBounds = bounds;
    }
    function addRoot({child}) {
        if (child.userData.locationRenderBatch || child.userData.skipSunShadowScan) return;
        if (!child.userData.eventStaticSunShadow) {
            dynamicRoots.add(child);
            return;
        }
        staticRoots.add(child);
        invalidateStatic(child, 'появление');
    }
    function removeRoot({child}) {
        dynamicRoots.delete(child);
        if (staticRoots.delete(child)) requestStaticUpdate(`удаление: ${staticLabel(child)}`);
    }
    if (trackedScene) {
        for (const child of trackedScene.children) addRoot({child});
        trackedScene.addEventListener('childadded', addRoot);
        trackedScene.addEventListener('childremoved', removeRoot);
    }
    function update(scene,renderer,matricesCurrent=false,debug=false,poseEpoch) {
        if(!renderer.shadowMap.enabled)return;
        frame++;
        const useTrackedRoots = matricesCurrent && scene === trackedScene;
        let dirty=Boolean(renderer.shadowMap.needsUpdate),count=0,unsafePoseCasters=0;
        const reasons = debug ? new Set() : null;
        const stats = debug ? {nodes:0,casters:0,stableRoots:0,stablePoses:0,materials:0} : null;
        let poseVisit = null;
        if (stats && useTrackedRoots) stats.eventStaticRoots = staticRoots.size;
        if (dirty && reasons) reasons.add('внешний запрос обновления');
        if (shadow.needsUpdate && reasons) for (const reason of staticReasons) reasons.add(reason);
        if (shadow.needsUpdate && reasons?.size === 0) reasons.add('карта помечена до проверки');
        staticReasons.clear();
        // Один буфер на обход. У неизменного объекта нет новых массивов
        // и замена снимка не создаёт мусор для сборщика в середине кадра.
        function recordValues(key,old,values,count=values.length){
            if(!old){
                records.set(key,{frame,values:values.slice(0,count)});
                dirty=true;
                if (reasons && reasons.size < 8) reasons.add(`новая поверхность: ${key.name || key.type || 'объект'}`);
                return;
            }
            if(old.frame!==frame-1 && !poseVisit?.previousMeshes){
                dirty=true;
                if (reasons && reasons.size < 8) reasons.add(`возврат в обход: ${key.name || key.type || 'объект'}`);
            }
            old.frame=frame;
            for(let i=0;i<count;i++){
                if(old.values[i]===values[i])continue;
                old.values[i]=values[i];
                dirty=true;
                if (reasons) reasons.add(`свойства: ${key.name || key.type || 'объект'}`);
            }
        }
        function record(node) {
            if(!node)return false;
            const old=records.get(node);
            if(old?.frame===frame)return false;
            const p=node.position,q=node.quaternion,s=node.scale;
            nodeValues[0]=p?.x; nodeValues[1]=p?.y; nodeValues[2]=p?.z;
            nodeValues[3]=q?.x; nodeValues[4]=q?.y; nodeValues[5]=q?.z; nodeValues[6]=q?.w;
            nodeValues[7]=s?.x; nodeValues[8]=s?.y; nodeValues[9]=s?.z;
            nodeValues[10]=node.visible; nodeValues[11]=node.castShadow; nodeValues[12]=node.layers?.mask;
            nodeValues[13]=node.userData?.shadowPoseRevision;
            if(node.isMesh){
                const g=node.geometry;
                nodeValues[14]=g?.id; nodeValues[15]=g?.attributes?.position?.version;
                nodeValues[16]=g?.attributes?.normal?.version; nodeValues[17]=g?.index?.version;
                nodeValues[18]=node.instanceMatrix?.version;
                nodeValues[19]=g?.drawRange?.start; nodeValues[20]=g?.drawRange?.count;
            }
            recordValues(node,old,nodeValues,node.isMesh?21:14);
            return true;
        }
        function recordTransform(node, matrix, local=false){
            let saved=worldTransforms.get(node);
            if(saved?.frame===frame)return;
            if(!saved){
                saved={frame,values:matrix.slice(),local};
                worldTransforms.set(node,saved);
                dirty=true;
            }else{
                saved.frame=frame;
                if(saved.local!==local){
                    saved.local=local;
                    dirty=true;
                    if (reasons && reasons.size < 8) reasons.add(`режим матрицы: ${node.name || node.type}`);
                }
                for(let i=0;i<16;i++){
                    if(matrix[i]===saved.values[i])continue;
                    saved.values[i]=matrix[i];
                    dirty=true;
                    if (reasons) reasons.add(`матрица: ${node.name || node.type}`);
                }
            }
        }
        function recordWorldMesh(node, poseOwner, followsBone){
            if(followsBone){
                // Дыхание меняет мировую матрицу кости. Положение самого крепления
                // и перемещение всего персонажа по-прежнему меняют его тень.
                recordTransform(poseOwner,poseOwner.matrixWorld.elements);
                for(let mount=node;mount&&!mount.isBone;mount=mount.parent){
                    recordTransform(mount,mount.matrix.elements,true);
                }
            }else recordTransform(node,node.matrixWorld.elements);
            const geometry=node.geometry;
            nodeValues[0]=node.layers.mask; nodeValues[1]=geometry;
            nodeValues[2]=geometry.attributes.position?.version; nodeValues[3]=geometry.attributes.normal?.version;
            nodeValues[4]=geometry.index?.version; nodeValues[5]=node.instanceMatrix?.version;
            nodeValues[6]=geometry.drawRange.start; nodeValues[7]=geometry.drawRange.count;
            nodeValues[8]=node.userData?.shadowPoseRevision;
            nodeValues[9]=node.material;
            recordValues(node,records.get(node),nodeValues,10);
            // Скелет меняет глубину даже при неизменной матрице самого меша.
            if(!poseOwner)return;
            const poseRecord=records.get(poseOwner);
            if(poseRecord?.frame===frame)return;
            nodeValues[0]=poseOwner.userData.shadowPoseRevision;
            recordValues(poseOwner,poseRecord,nodeValues,1);
        }
        function recordCaster(node, physical, poseOwner, followsBone=false){
            if(!node.isMesh||!((physical?.castShadow??node.castShadow)||includeReceivers&&node.receiveShadow))return;
            if(stats)stats.casters++;
            count++;
            if (poseVisit) {
                poseVisit.meshes.add(node);
                if (poseVisit.previousMeshes && !poseVisit.previousMeshes.has(node)) {
                    dirty = true;
                    if (reasons && reasons.size < 8) reasons.add(`новая деталь позы: ${node.name || node.type}`);
                }
            }
            if (poseOwner && poseEpoch !== undefined) {
                if (node.customDepthMaterial || !(Array.isArray(node.material)
                    ? node.material.every(safePoseMaterial) : safePoseMaterial(node.material))) unsafePoseCasters++;
            }
            const deforms=node.isSkinnedMesh||node.morphTargetInfluences?.length;
            if(deforms&&!matricesCurrent){
                poseOwner=node;
                while(poseOwner&&poseOwner.userData?.shadowPoseRevision===undefined)poseOwner=poseOwner.parent;
            }
            // Детали персонажа наследуют политику скелета, в том числе при создании после загрузки модели.
            const knownDepth=node.userData?.staticSunShadowDepth
                &&node.userData.staticSunShadowDepth===node.customDepthMaterial?.uuid;
            if(node.customDepthMaterial&&!knownDepth
                ||(deforms&&!poseOwner&&!node.userData?.staticIdleShadow)) {
                dirty=true;
                if (reasons) reasons.add(`анимация: ${node.name || node.type}`);
            }
            // Готовая мировая матрица включает всю цепочку предков.
            if(matricesCurrent)recordWorldMesh(node,deforms||followsBone?poseOwner:null,followsBone);
            else for(let item=node;item;item=item.parent)if(!record(item))break;
            if(Array.isArray(node.material)) for(const material of node.material) recordMaterial(material,physical);
            else recordMaterial(node.material,physical);
        }
        function visit(node,checkStable=true,poseOwner=null,followsBone=false){
            if(stats)stats.nodes++;
            if(node.userData?.skipSunShadowScan)return;
            const shadowVisible=node.userData?.physicalShadowVisible;
            const physical=node.userData?.physicalShadow;
            if(!(physical?.visible??shadowVisible??node.visible))return;
            if(node.userData?.shadowPoseRevision!==undefined){
                poseOwner=node;
                followsBone=false;
            }else if(poseOwner&&node.isBone)followsBone=true;
            // Только штатный риг: refit/поза/шаг/падение меняют shadowPoseRevision,
            // сетевые изменения сцены передаются вызывающим кодом через poseEpoch.
            // Произвольные модели, редактор и первый вид сохраняют полный обход.
            const knownPose = poseEpoch !== undefined && node.parent?.userData?.isStandardHuman
                && !node.parent.userData.gmHiddenGhost && !node.parent.userData.fogMemoryGhost
                && typeof node.userData.characterAppearanceRigSignature === 'string'
                && Number.isFinite(node.userData.shadowPoseRevision);
            const poseStart = count, unsafeStart = unsafePoseCasters;
            const outerPoseVisit = poseVisit;
            if (knownPose) {
                const previous = stablePoses.get(node);
                if (previous?.frame === frame-1 && previous.epoch === poseEpoch
                    && previous.revision === node.userData.shadowPoseRevision
                    && previous.signature === node.userData.characterAppearanceRigSignature
                    && previous.children === node.children.length && previous.layers === node.layers.mask
                    && previous.parentLayers === node.parent.layers.mask
                    && node.matrixWorld.elements.every((value,i)=>value === previous.matrix[i])) {
                    count += previous.casters;
                    previous.frame = frame;
                    if (stats) stats.stablePoses++;
                    return;
                }
                // Пропущенные потомки всё это время оставались на карте.
                // При повторной проверке сравниваем состав, свойства и матрицы,
                // даже если последний полный обход позы был несколько кадров назад.
                poseVisit = {meshes: new Set(), previousMeshes: previous?.frame === frame - 1 ? previous.meshes : null};
            }
            if(checkStable&&!poseVisit&&node.userData?.stableSunShadow){
                const matrix=node.matrixWorld.elements;
                const revision=node.userData.solidTransformRevision;
                const previous=stableRoots.get(node);
                // Явно отмеченные сплошные детали пересоздаются при правке
                // формы. Перемещение обнаруживается по матрице их корня.
                if(previous?.frame===frame-1&&previous.children===node.children.length
                    && (revision===undefined ? matrix.every((value,i)=>value===previous.matrix[i])
                        : revision===previous.revision)){
                    count+=previous.casters;
                    if(stats)stats.stableRoots++;
                    previous.frame=frame;
                    return;
                }
                const start=count;
                recordCaster(node,physical,poseOwner,followsBone);
                for(const child of node.children){
                    if(!child.visible&&!child.userData?.physicalShadowVisible&&!child.userData?.physicalShadow?.visible)continue;
                    visit(child,false,poseOwner,followsBone);
                }
                stableRoots.set(node,{frame,children:node.children.length,revision,matrix:matrix.slice(),casters:count-start});
                return;
            }
            recordCaster(node,physical,poseOwner,followsBone);
            // В риге остаются тысячи скрытых вариантов одежды и снаряжения.
            // Проверяем их видимость до входа в обработчик узла; физические тени разрезов сохраняются.
            for(const child of node.children){
                if(!child.visible&&!child.userData?.physicalShadowVisible&&!child.userData?.physicalShadow?.visible)continue;
                visit(child,checkStable,poseOwner,followsBone);
            }
            if (knownPose) {
                if (poseVisit.previousMeshes && poseVisit.previousMeshes.size !== poseVisit.meshes.size) {
                    dirty = true;
                    if (reasons && reasons.size < 8) reasons.add(`изменился состав позы: ${node.name || node.type}`);
                }
                if (unsafePoseCasters !== unsafeStart) stablePoses.delete(node);
                else stablePoses.set(node,{frame,epoch:poseEpoch,revision:node.userData.shadowPoseRevision,
                    signature:node.userData.characterAppearanceRigSignature,children:node.children.length,
                    layers:node.layers.mask,parentLayers:node.parent.layers.mask,
                    matrix:node.matrixWorld.elements.slice(),casters:count-poseStart,meshes:poseVisit.meshes});
                poseVisit = outerPoseVisit;
            }
        }
        if (useTrackedRoots) {
            // Архитектура уже попадает в карту при событиях. Здесь остаются живые модели и свет.
            for (const root of dynamicRoots) visit(root);
        } else if(matricesCurrent)visit(scene);
        else scene.traverseVisible(recordCaster);
        function recordMaterial(material,physical){
            if(!material)return;
            const old=records.get(material);
            // Один материал часто используется десятками частей модели.
            // В пределах обхода его состояние достаточно сравнить один раз.
            if(old?.frame===frame)return;
            if(stats)stats.materials++;
            // Three увеличивает version при каждом проходе прозрачного DoubleSide.
            // Для кэша важны свойства, которые копируются в материал глубины тени.
            materialValues[0]=material.visible; materialValues[1]=physical?.opacity??material.opacity;
            materialValues[2]=material.alphaTest; materialValues[3]=physical?.side??material.side;
            materialValues[4]=material.shadowSide; materialValues[5]=material.wireframe;
            materialValues[6]=material.wireframeLinewidth; materialValues[7]=material.linewidth;
            materialValues[8]=material.map; materialValues[9]=material.map?.version;
            materialValues[10]=material.alphaMap; materialValues[11]=material.alphaMap?.version;
            materialValues[12]=material.displacementMap; materialValues[13]=material.displacementMap?.version;
            materialValues[14]=material.displacementScale; materialValues[15]=material.displacementBias;
            materialValues[16]=material.clipShadows;
            if(material.clipShadows&&material.clippingPlanes?.length){
                dirty=true;
                if (reasons && reasons.size < 8) reasons.add('отсечение тени материалом');
            }
            recordValues(material,old,materialValues);
        }
        record(light);record(light.target);
        const camera=shadow.camera;
        const projection=[camera.left,camera.right,camera.top,camera.bottom,camera.near,camera.far,
            shadow.mapSize.x,shadow.mapSize.y,light.visible,light.castShadow];
        if(!update.projection||projection.some((v,i)=>v!==update.projection[i])){
            dirty=true;
            if (reasons && reasons.size < 8) reasons.add('проекция солнца');
        }
        update.projection=projection;
        if(count!==lastCount){
            dirty=true;
            if(reasons)reasons.add(`число поверхностей: ${lastCount} → ${count}`);
        }
        lastCount=count;
        shadow.locationVsmStats = undefined;
        shadow.locationVsmRegion = movedBounds && !dirty && !shadow.needsUpdate
            ? locationSunShadowRegion(THREE,shadow,movedBounds) : null;
        if(dirty || movedBounds)shadow.needsUpdate=true;
        if (movedBounds && reasons && shadow.locationVsmRegion) {
            shadow.locationVsmRegion.debug = true;
            const [, , width,height] = shadow.locationVsmRegion.output;
            reasons.add(`участок солнечной карты: ${width}×${height}`);
        }
        movedBounds=null;
        if (reasons) debugInfo = [...reasons];
        else if (debugInfo.length) debugInfo = [];
        debugStats = stats;
    }
    return {update,invalidateStatic,moveStatic,get debugInfo(){return debugInfo;},get debugStats(){return debugStats;},dispose(){
        trackedScene?.removeEventListener('childadded', addRoot);
        trackedScene?.removeEventListener('childremoved', removeRoot);
        staticRoots.clear();
        dynamicRoots.clear();
        staticReasons.clear();
        shadow.locationVsmRegion = null;
        shadow.locationVsmScratch?.dispose();
        delete shadow.locationVsmScratch;
        shadow.autoUpdate=previousAutoUpdate;
        records=new WeakMap();worldTransforms=new WeakMap();stableRoots=new WeakMap();stablePoses=new WeakMap();
    }};
}
