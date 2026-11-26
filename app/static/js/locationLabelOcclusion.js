// Геометрия общая у экземпляров и переживает пересборку индекса при правке сцены.
const labelGeometryChunks=new WeakMap();

// Границы статического окружения вычисляются при изменении сцены, а не камеры.
export function createLabelOcclusionIndex(THREE, roots) {
    const point = new THREE.Vector3(), instance = new THREE.Matrix4(), world = new THREE.Matrix4();
    const records = [];
    for (const root of new Set(roots)) {
        root.updateWorldMatrix(true, true);
        const bounds = new THREE.Box3(), meshes = [];
        root.traverse(mesh => {
            if (!mesh.isMesh || !mesh.geometry || mesh.userData?.pickOnly) return;
            const geometry = mesh.geometry;
            if (!geometry.boundingBox) geometry.computeBoundingBox();
            const box = new THREE.Box3();
            if (mesh.isInstancedMesh) {
                for (let i = 0; i < mesh.count; i++) {
                    mesh.getMatrixAt(i, instance);
                    world.multiplyMatrices(mesh.matrixWorld, instance);
                    box.union(geometry.boundingBox.clone().applyMatrix4(world));
                }
            } else box.copy(geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
            bounds.union(box);
            meshes.push({ mesh, box });
        });
        if (meshes.length) records.push({ root, bounds, meshes, center: bounds.getCenter(new THREE.Vector3()) });
    }
    function buildBranch(items,leafSize=8) {
        const bounds = new THREE.Box3();
        for (const item of items) bounds.union(item.bounds);
        if (items.length <= leafSize) return { bounds, items };
        let axis = bounds.max.x - bounds.min.x >= bounds.max.z - bounds.min.z ? 'x' : 'z';
        if(bounds.max.y-bounds.min.y>bounds.max[axis]-bounds.min[axis])axis='y';
        items.sort((a, b) => a.center[axis] - b.center[axis]);
        const center = Math.floor(items.length / 2);
        return {bounds, left: buildBranch(items.slice(0, center),leafSize), right: buildBranch(items.slice(center),leafSize)};
    }
    const tree = records.length ? buildBranch(records) : null;
    const localRay=THREE.Ray?new THREE.Ray():null;
    const localInverse=localRay?new THREE.Matrix4():null;
    let proxy;
    function chunksFor(mesh){
        const source=mesh.geometry,position=source.attributes?.position,index=source.index;
        const count=index?.count??position?.count??0;
        // Деформации и особые raycast сохраняют штатный путь. Простые детали
        // тоже дешевле проверять целиком, без дополнительного дерева.
        if(!localRay||!THREE.Mesh||count<3072||mesh.isSkinnedMesh||mesh.isInstancedMesh
            ||source.morphAttributes?.position?.length||mesh.raycast!==THREE.Mesh.prototype.raycast
            ||source.drawRange.start%3||Number.isFinite(source.drawRange.count)&&source.drawRange.count%3
            ||source.groups.some(group=>group.start%3||group.count%3))return null;
        let cached=labelGeometryChunks.get(source);
        if(cached&&cached.position===position&&cached.positionVersion===position.version
            &&cached.index===index&&cached.indexVersion===index?.version)return cached;
        const chunks=[];
        for(let start=0;start<count;start+=384){
            const end=Math.min(count,start+384),bounds=new THREE.Box3();
            for(let i=start;i<end;i++)bounds.expandByPoint(point.fromBufferAttribute(position,index?index.getX(i):i));
            bounds.expandByScalar(1e-8);
            chunks.push({start,end,bounds,center:bounds.getCenter(new THREE.Vector3())});
        }
        const tree=buildBranch(chunks,4),geometry=new THREE.BufferGeometry();
        // Атрибуты и исходный порядок треугольников не меняются. Ограничиваем
        // только drawRange CPU-прокси; оригинал остаётся доступен renderer/редактору.
        geometry.attributes=source.attributes;geometry.setIndex(index);
        geometry.boundingBox=tree.bounds;
        geometry.boundingSphere=tree.bounds.getBoundingSphere(new THREE.Sphere());
        cached={position,positionVersion:position.version,index,indexVersion:index?.version,tree,geometry};
        labelGeometryChunks.set(source,cached);
        return cached;
    }
    function chunkBlocked(branch,picker,mesh,accept){
        if(!branch.bounds.containsPoint(localRay.origin)&&!localRay.intersectsBox(branch.bounds))return false;
        if(!branch.items)return chunkBlocked(branch.left,picker,mesh,accept)||chunkBlocked(branch.right,picker,mesh,accept);
        const range=mesh.geometry.drawRange;
        for(const chunk of branch.items){
            if(!chunk.bounds.containsPoint(localRay.origin)&&!localRay.intersectsBox(chunk.bounds))continue;
            const start=Math.max(chunk.start,range.start),end=Math.min(chunk.end,range.start+range.count);
            if(end<=start)continue;
            proxy.geometry.setDrawRange(start,end-start);
            if(picker.intersectObject(proxy,false).some(hit=>{hit.object=mesh;return accept(hit);}))return true;
        }
        return false;
    }
    function meshBlocked(mesh,picker,accept){
        const chunks=chunksFor(mesh);
        if(!chunks)return picker.intersectObject(mesh,false).some(accept);
        proxy??=new THREE.Mesh();
        proxy.geometry=chunks.geometry;proxy.geometry.groups=mesh.geometry.groups;
        proxy.material=mesh.material;proxy.layers.mask=mesh.layers.mask;proxy.matrixWorld.copy(mesh.matrixWorld);
        localRay.copy(picker.ray).applyMatrix4(localInverse.copy(mesh.matrixWorld).invert());
        return chunkBlocked(chunks.tree,picker,mesh,accept);
    }
    function intersects(picker, box, farSquared) {
        if (box.containsPoint(picker.ray.origin)) return true;
        return picker.ray.intersectBox(box, point) !== null
            && point.distanceToSquared(picker.ray.origin) <= farSquared;
    }
    function blocked(branch, picker, farSquared, eligible, accept, profile) {
        if (!intersects(picker, branch.bounds, farSquared)) return false;
        if (!branch.items) return blocked(branch.left, picker, farSquared, eligible, accept, profile)
            || blocked(branch.right, picker, farSquared, eligible, accept, profile);
        for (const {root, bounds, meshes} of branch.items) {
            if (!root.visible || !intersects(picker, bounds, farSquared)) continue;
            for (const {mesh, box} of meshes) {
                if (!intersects(picker, box, farSquared) || !eligible(mesh)) continue;
                const started=profile?performance.now():0;
                const hit=meshBlocked(mesh,picker,accept);
                if(profile){
                    const elapsed=performance.now()-started;
                    if(elapsed>profile.worstMs){profile.worstMs=elapsed;profile.worstMesh=mesh.name||mesh.type;
                        profile.triangles=(mesh.geometry.index?.count??mesh.geometry.attributes.position.count)/3;
                        profile.instances=mesh.isInstancedMesh?mesh.count:1;}
                }
                if (hit) return true;
            }
        }
        return false;
    }
    return {blocked: (picker, eligible, accept, profile) => Boolean(tree && blocked(tree, picker, picker.far ** 2, eligible, accept, profile))};
}

const labelVisibilityBones = ['Head', 'Chest', 'Abdomen', 'Hips',
    'LowerArm.L', 'LowerArm.R', 'LowerLeg.L', 'LowerLeg.R'];
const pendingOcclusion = Symbol('pending-occlusion');

export function createCharacterLabelOcclusion(THREE, environmentBlocks, {
    budgetMs = 1.5, vertexBudget = 2048, triangleBudget = 2048, chunkSize = 128,
    maxCachedMeshes = 128, now = () => performance.now(),
} = {}) {
    const picker = new THREE.Raycaster();
    const anchor = new THREE.Vector3(), projected = new THREE.Vector3();
    const ndc = new THREE.Vector2(), offset = new THREE.Vector3();
    const bounds = new THREE.Sphere(new THREE.Vector3(), 2.1);
    const hits = [];
    const visibleModels = [];
    const posedMeshes = new Map();
    const vertex = new THREE.Vector3();
    const bodyBones = new WeakMap();
    const entryStates = new WeakMap();
    const quickStates = new WeakMap(), skinBounds = new WeakMap();
    const partBounds = new Map(), modelParts = new Map();
    const meshBounds = new THREE.Box3(), boneMatrix = new THREE.Matrix4();
    const boxPoint = new THREE.Vector3();
    let checkedAt = -Infinity, entryCount = 0;
    let queue = [], queuePosition = 0;
    let sample = -1, visibleSamples = 0;
    let labelStarted=false,labelEpoch=0,queryCamera;
    const queryAnchors=Array.from({length:9},()=>new THREE.Vector3());
    const rayMeshes=[];
    const queryRay=new THREE.Ray();
    let queryFar=0;
    let rayStarted=false,rayPosition=0;
    let deadline = 0, verticesLeft = 0, trianglesLeft = 0, updateNumber = 0;
    let disposed = false;
    let quickAt = -Infinity, quickKey;
    const quickWorld = new THREE.Matrix4(), quickProjection = new THREE.Matrix4();
    let measuring=false;
    const timings={quickMs:0,environmentMs:0,boundsMs:0,bodyMs:0};
    function environmentBlocksRay(point){
        const started=measuring?performance.now():0;
        const result=Boolean(environmentBlocks?.(picker,point));
        if(measuring)timings.environmentMs+=performance.now()-started;
        return result;
    }

    // Выпуклая оболочка преобразованных границ костей содержит весь скин.
    // Это только предварительный отбор: попадание по-прежнему решают треугольники.
    function sourceSkinBounds(source) {
        const {position, skinIndex, skinWeight} = source.attributes;
        const attributes=[position,skinIndex,skinWeight,...(source.morphAttributes.position??[])];
        const old = skinBounds.get(source);
        if (old && old.relative===source.morphTargetsRelative && old.attributes.length===attributes.length
            && old.attributes.every((attribute,i) => attribute===attributes[i]
                && old.versions[i]===attribute?.version)) return old.boxes;
        const boxes = [];
        let valid = Boolean(skinIndex && skinWeight);
        for (let i=0; valid && i<position.count; i++) {
            boxPoint.fromBufferAttribute(position,i);
            let total=0;
            for (const component of ['X','Y','Z','W']) {
                const weight=skinWeight[`get${component}`](i), index=skinIndex[`get${component}`](i);
                if (!Number.isFinite(weight) || weight<0) { valid=false; break; }
                total+=weight;
                if (weight>0) (boxes[index]??=new THREE.Box3()).expandByPoint(boxPoint);
            }
            if (Math.abs(total-1)>1e-5) valid=false;
        }
        const morphs=valid?(source.morphAttributes.position??[]).map(attribute=>{
            const box=new THREE.Box3();
            for(let i=0;i<position.count;i++){
                boxPoint.fromBufferAttribute(attribute,i);
                if(!source.morphTargetsRelative)boxPoint.sub(vertex.fromBufferAttribute(position,i));
                box.expandByPoint(boxPoint);
            }
            return box;
        }):[];
        const result = valid ? {bones:boxes,morphs} : null;
        skinBounds.set(source,{attributes,relative:source.morphTargetsRelative,
            versions:attributes.map(attribute=>attribute?.version),boxes:result});
        return result;
    }

    function samePose(mesh, sampler) {
        return sampler.bindMatrix.equals(mesh.bindMatrix) && sampler.bindMatrixInverse.equals(mesh.bindMatrixInverse)
            && sampler.skeleton.bones.length===mesh.skeleton.bones.length
            && mesh.skeleton.bones.every((bone,i)=>sampler.skeleton.bones[i]?.matrixWorld.equals(bone.matrixWorld)
                && sampler.skeleton.boneInverses[i]?.equals(mesh.skeleton.boneInverses[i]))
            && (mesh.morphTargetInfluences??[]).length===(sampler.morphTargetInfluences??[]).length
            && (mesh.morphTargetInfluences??[]).every((weight,i)=>weight===sampler.morphTargetInfluences[i]);
    }

    function currentPartBounds(mesh) {
        if(partBounds.has(mesh))return partBounds.get(mesh);
        const started=measuring?performance.now():0;
        const box=new THREE.Box3(),source=mesh.geometry;
        if(mesh.isSkinnedMesh){
            const parts=sourceSkinBounds(source);
            if(!parts){
                if(measuring)timings.boundsMs+=performance.now()-started;
                partBounds.set(mesh,null);return null;
            }
            const deltaMin=new THREE.Vector3(),deltaMax=new THREE.Vector3();
            parts.morphs.forEach((delta,i)=>{
                const weight=mesh.morphTargetInfluences?.[i]??0;
                deltaMin.addScaledVector(weight<0?delta.max:delta.min,weight);
                deltaMax.addScaledVector(weight<0?delta.min:delta.max,weight);
            });
            parts.bones.forEach((part,i)=>{
                if(!mesh.skeleton.bones[i])return;
                boneMatrix.copy(mesh.bindMatrixInverse).multiply(mesh.skeleton.bones[i].matrixWorld)
                    .multiply(mesh.skeleton.boneInverses[i]).multiply(mesh.bindMatrix);
                meshBounds.copy(part);meshBounds.min.add(deltaMin);meshBounds.max.add(deltaMax);
                box.union(meshBounds.applyMatrix4(boneMatrix));
            });
        }else{
            if(!source.boundingBox)source.computeBoundingBox();
            if(mesh.isInstancedMesh){
                for(let i=0;i<mesh.count;i++){
                    mesh.getMatrixAt(i,boneMatrix);
                    box.union(meshBounds.copy(source.boundingBox).applyMatrix4(boneMatrix));
                }
            }else box.copy(source.boundingBox);
        }
        box.applyMatrix4(mesh.matrixWorld);
        box.expandByScalar(1e-4*Math.max(1,box.min.length(),box.max.length()));
        partBounds.set(mesh,box);
        if(measuring)timings.boundsMs+=performance.now()-started;
        return box;
    }

    function partsFor(model,camera) {
        let parts=modelParts.get(model);
        if(!parts){
            parts=[];model.traverseVisible(mesh=>{
                if(!mesh.isMesh||!mesh.geometry||mesh.userData.pickOnly||!mesh.layers.test(camera.layers))return;
                const materials=Array.isArray(mesh.material)?mesh.material:[mesh.material];
                if(mesh.geometry.drawRange.count>0&&materials.some(material=>material&&material.visible
                    &&(!material.transparent||material.opacity>=.65)))parts.push(mesh);
            });modelParts.set(model,parts);
        }
        return parts;
    }

    function partMayBlock(mesh) {
        const box=currentPartBounds(mesh);
        return !box || box.containsPoint(picker.ray.origin)
            || (picker.ray.intersectBox(box,boxPoint)!==null&&boxPoint.distanceToSquared(picker.ray.origin)<=picker.far**2);
    }

    function releaseProxy(mesh, cached) {
        cached.proxy.geometry.dispose();
        posedMeshes.delete(mesh);
    }

    function trimProxies(models) {
        for (const [mesh, cached] of posedMeshes) {
            if (!models.has(cached.owner)) releaseProxy(mesh, cached);
        }
    }

    function posedMesh(mesh, owner) {
        const source = mesh.geometry;
        const sourcePositions = source.attributes.position;
        let cached = posedMeshes.get(mesh);
        if (cached?.source !== source || cached.sourcePositions !== sourcePositions) {
            if (cached) releaseProxy(mesh, cached);
            if (posedMeshes.size >= maxCachedMeshes) {
                let oldest;
                for (const entry of posedMeshes) if (!oldest || entry[1].usedAt < oldest[1].usedAt) oldest = entry;
                if (oldest) releaseProxy(...oldest);
            }
            const geometry = new THREE.BufferGeometry();
            geometry.setIndex(source.index);
            geometry.groups = source.groups;
            geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(sourcePositions.count * 3), 3));
            geometry.boundingBox = new THREE.Box3();
            geometry.boundingSphere = new THREE.Sphere();
            const sampler=new THREE.SkinnedMesh(source,mesh.material);
            sampler.skeleton={bones:[],boneInverses:mesh.skeleton.boneInverses};
            cached = { source, sourcePositions, proxy: new THREE.Mesh(geometry), sampler, owner, usedAt: updateNumber };
            posedMeshes.set(mesh, cached);
        }
        const { proxy } = cached;
        cached.usedAt = updateNumber;
        cached.owner = owner;
        // Незавершённый буфер другой позы не участвует в проверке перекрытия.
        const newQuery=cached.queryEpoch!==labelEpoch;
        if (cached.prepared === undefined || (newQuery && !samePose(mesh,cached.sampler))
            || cached.positionVersion !== sourcePositions.version
            || cached.skinIndex !== source.attributes.skinIndex || cached.skinIndexVersion !== source.attributes.skinIndex?.version
            || cached.skinWeight !== source.attributes.skinWeight || cached.skinWeightVersion !== source.attributes.skinWeight?.version
            || cached.index !== source.index || cached.indexVersion !== source.index?.version) {
            cached.positionVersion = sourcePositions.version;
            cached.skinIndex=source.attributes.skinIndex;cached.skinIndexVersion=cached.skinIndex?.version;
            cached.skinWeight=source.attributes.skinWeight;cached.skinWeightVersion=cached.skinWeight?.version;
            cached.index = source.index;
            cached.indexVersion = source.index?.version;
            cached.prepared = 0;
            cached.ray = null;
            proxy.geometry.setIndex(source.index);
            proxy.geometry.groups = source.groups;
            proxy.geometry.boundingBox.makeEmpty();
            // Порции одного CPU-буфера относятся к одной позе. Живая анимация
            // не должна обнулять незаконченную проверку на каждом кадре.
            const sampler=cached.sampler;
            sampler.bindMatrix.copy(mesh.bindMatrix);sampler.bindMatrixInverse.copy(mesh.bindMatrixInverse);
            sampler.morphTargetInfluences=mesh.morphTargetInfluences?.slice();
            sampler.skeleton.boneInverses=mesh.skeleton.boneInverses.map(matrix=>matrix.clone());
            sampler.skeleton.bones.length=mesh.skeleton.bones.length;
            mesh.skeleton.bones.forEach((bone,i)=>{
                const saved=sampler.skeleton.bones[i]||{matrixWorld:new THREE.Matrix4()};
                saved.matrixWorld.copy(bone.matrixWorld);sampler.skeleton.bones[i]=saved;
            });
        }
        if(newQuery){
            cached.queryEpoch=labelEpoch;cached.ray=null;
            proxy.matrixWorld.copy(mesh.matrixWorld);proxy.layers.mask=mesh.layers.mask;
        }
        const positions = proxy.geometry.attributes.position;
        // Включая длинный первый луч, работа делится на ограниченные порции.
        while (cached.prepared < positions.count) {
            if (verticesLeft <= 0 || now() >= deadline) return pendingOcclusion;
            const end = Math.min(positions.count, cached.prepared + chunkSize, cached.prepared + verticesLeft);
            for (let i = cached.prepared; i < end; i++) {
                mesh.getVertexPosition.call(cached.sampler,i,vertex);
                positions.setXYZ(i, vertex.x, vertex.y, vertex.z);
                proxy.geometry.boundingBox.expandByPoint(vertex);
            }
            verticesLeft -= end - cached.prepared;
            cached.prepared = end;
        }
        // Сфера по уже собранным границам консервативна; решают точные треугольники.
        proxy.geometry.boundingBox.getBoundingSphere(proxy.geometry.boundingSphere);
        proxy.material = mesh.material;
        return cached;
    }

    function meshBlocksLabel(mesh, owner) {
        const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        const opaque = material => material && material.visible && (!material.transparent || material.opacity >= .65);
        if (!materials.some(opaque) || mesh.geometry.drawRange.count <= 0) return false;
        if (!mesh.isSkinnedMesh) {
            hits.length = 0;
            picker.intersectObject(mesh, false, hits);
            return hits.some(hit => opaque(materials[hit.face?.materialIndex ?? 0]));
        }
        const cached = posedMesh(mesh, owner);
        if (cached === pendingOcclusion) return pendingOcclusion;
        const {proxy, source} = cached;
        const origin = picker.ray.origin, direction = picker.ray.direction;
        const ray = cached.ray;
        const start = source.drawRange.start;
        const end = Math.min(source.index?.count ?? source.attributes.position.count, start + source.drawRange.count);
        const same = ray && ray.x === origin.x && ray.y === origin.y && ray.z === origin.z
            && ray.dx === direction.x && ray.dy === direction.y && ray.dz === direction.z && ray.far === picker.far
            && ray.start === start && ray.end === end && ray.matrix.equals(proxy.matrixWorld)
            && materials.length === ray.materials.length && materials.every((material, i) => {
                const old = ray.materials[i];
                return old.material === material && old.visible === material?.visible
                    && old.transparent === material?.transparent && old.opacity === material?.opacity && old.side === material?.side;
            });
        if (!same) cached.ray = { x:origin.x, y:origin.y, z:origin.z,
            dx:direction.x, dy:direction.y, dz:direction.z, far:picker.far, start, end, next:start,
            matrix:proxy.matrixWorld.clone(), materials:materials.map(material => ({material,
                visible:material?.visible, transparent:material?.transparent, opacity:material?.opacity, side:material?.side})) };
        const progress = cached.ray;
        if (progress.complete) return progress.blocked;
        while (progress.next < end) {
            if (trianglesLeft <= 0 || now() >= deadline) return pendingOcclusion;
            const count = Math.min(end - progress.next, Math.min(chunkSize, trianglesLeft) * 3);
            proxy.geometry.setDrawRange(progress.next, count);
            hits.length = 0;
            picker.intersectObject(proxy, false, hits);
            trianglesLeft -= Math.ceil(count / 3);
            if (hits.some(hit => opaque(materials[hit.face?.materialIndex ?? 0]))) {
                progress.complete = progress.blocked = true;
                return true;
            }
            progress.next += count;
        }
        progress.complete = true;
        progress.blocked = false;
        return false;
    }

    function isOccluded(entry, camera) {
        if(!rayStarted){
            if (!setRay(anchor, camera)) return true;
            const quick=quickStates.get(entry),index=sample<0?0:sample+1;
            const environmentBlocked=quickWorld.equals(camera.matrixWorld)&&quickProjection.equals(camera.projectionMatrix)
                && quick?.blocked[index] !== undefined && quick.anchors[index].equals(anchor)
                ? quick.blocked[index] : environmentBlocksRay(anchor);
            if (environmentBlocked) return true;
            for (const { model } of visibleModels) {
                if (model === entry.model) continue;
                // Сфера охватывает позы персонажа. Треугольники проверяем только рядом с лучом.
                bounds.center.setFromMatrixPosition(model.matrixWorld);
                if (offset.subVectors(bounds.center, picker.ray.origin).dot(picker.ray.direction)
                    > picker.far + bounds.radius || !picker.ray.intersectsSphere(bounds)) continue;
                for(const mesh of partsFor(model,camera))if(partMayBlock(mesh))rayMeshes.push({mesh,model});
            }
            queryRay.copy(picker.ray);queryFar=picker.far;
            rayPosition=0;rayStarted=true;
        }
        picker.ray.copy(queryRay);picker.far=queryFar;
        // Продолжаем с незавершённой детали, а не с начала всех моделей.
        // Иначе дорогой луч в жёсткую часть снова съедает каждый кадр,
        // а отложенный скин и следующие подписи никогда не проверяются.
        while(rayPosition<rayMeshes.length){
            if(now()>=deadline)return pendingOcclusion;
            const {mesh,model}=rayMeshes[rayPosition];
            let visible=model.visible;
            for(let part=mesh;visible&&part&&part!==model;part=part.parent)visible=part.visible;
            if(!visible){rayPosition++;continue;}
            const blocked=meshBlocksLabel(mesh,model);
            if(blocked===pendingOcclusion)return pendingOcclusion;
            if(blocked){rayStarted=false;rayMeshes.length=0;return true;}
            rayPosition++;
        }
        rayStarted=false;rayMeshes.length=0;
        return false;
    }

    function setBodyAnchor(entry, index) {
        const rig = entry.humanAppearanceModel;
        if (rig && !bodyBones.has(rig)) {
            const bones=new Map();
            rig.traverse(part=>{if(part.isBone)bones.set(part.name.replaceAll('.',''),part);});
            bodyBones.set(rig,labelVisibilityBones.map(name=>bones.get(name.replaceAll('.',''))));
        }
        const bone = bodyBones.get(rig)?.[index];
        if (bone) {
            anchor.setFromMatrixPosition(bone.matrixWorld);
            return;
        }
        const height = entry.label.position.y - entry.model.position.y;
        const side = index % 2 === 0 ? -1 : 1;
        const section = Math.floor(index / 2);
        const flat = entry.posture === 'prone' || entry.isMutant;
        anchor.set(side * .13, height * (flat ? .44 : .24 + section * .19), flat ? (section - 1.5) * .42 : 0)
            .applyMatrix4(entry.model.matrixWorld);
    }

    function setRay(point,camera) {
        projected.copy(point).project(camera);
        if(Math.abs(projected.x)>1||Math.abs(projected.y)>1||Math.abs(projected.z)>1)return false;
        if (camera.isPerspectiveCamera) {
            // Точка уже в мировых координатах. Достаточно направления от глаза к ней.
            picker.ray.origin.setFromMatrixPosition(camera.matrixWorld);
            picker.ray.direction.subVectors(point, picker.ray.origin).normalize();
            picker.camera = camera;
        } else picker.setFromCamera(ndc.set(projected.x,projected.y),camera);
        picker.far=offset.subVectors(point,picker.ray.origin).dot(picker.ray.direction)-.02;
        return picker.far>0;
    }

    function bodyMayBlock(entry,camera) {
        for(const {model} of visibleModels){
            if(model===entry.model)continue;
            bounds.center.setFromMatrixPosition(model.matrixWorld);
            if(offset.subVectors(bounds.center,picker.ray.origin).dot(picker.ray.direction)<=picker.far+bounds.radius
                && picker.ray.intersectsSphere(bounds)
                && partsFor(model,camera).some(partMayBlock))return true;
        }
        return false;
    }

    // Стены и заведомо открытые цели проверяются независимо от очереди скинов.
    // Одна тяжёлая модель не оставляет остальные подписи в прежнем ракурсе.
    function checkEnvironment(entries,camera) {
        for(const entry of entries.values()){
            let state=quickStates.get(entry);
            if(!state){state={anchors:Array.from({length:9},()=>new THREE.Vector3()),blocked:[]};quickStates.set(entry,state);}
            state.labelState=entry.labelState;
            state.result=true;
            state.blocked.length=0;
            if(!entry.model.visible)continue;
            state.anchors[0].setFromMatrixPosition(entry.label.matrixWorld);
            let visible=0,clear=0,labelClear=false;
            const count=9;
            for(let i=0;i<count;i++){
                const point=state.anchors[i];
                if (i > 0) { setBodyAnchor(entry, i - 1); point.copy(anchor); }
                const blocked=!setRay(point,camera)||environmentBlocksRay(point);
                state.blocked[i]=blocked;
                const unobstructed=!blocked&&!bodyMayBlock(entry,camera);
                if(i===0){
                    if(blocked)break;
                    labelClear=unobstructed;
                }else{
                    if(!blocked)visible++;
                    if(unobstructed)clear++;
                    if(i-visible>2 || (labelClear&&clear>=6))break;
                }
            }
            if(!state.blocked[0] && visible>=6){
                state.result=labelClear&&clear>=6?false:undefined;
            }
            if(state.result!==undefined)entry.labelOccluded=state.result;
        }
    }

    function stepLabel(entry, camera) {
        if(!labelStarted){
            queryCamera??=camera.clone(false);queryCamera.copy(camera,false);
            queryAnchors[0].setFromMatrixPosition(entry.label.matrixWorld);
            for(let i=0;i<8;i++){setBodyAnchor(entry,i);queryAnchors[i+1].copy(anchor);}
            labelEpoch++;labelStarted=true;
        }
        if (sample < 0) {
            anchor.copy(queryAnchors[0]);
            const blocked = isOccluded(entry, queryCamera);
            if (blocked === pendingOcclusion) return pendingOcclusion;
            if (blocked) return true;
            sample = 0;
            return undefined;
        }
        anchor.copy(queryAnchors[sample+1]);
        const blocked = isOccluded(entry, queryCamera);
        if (blocked === pendingOcclusion) return pendingOcclusion;
        if (!blocked) visibleSamples++;
        sample++;
        if (visibleSamples >= 6) return false;
        if (sample - visibleSamples > 2) return true;
        return undefined;
    }

    function update(entries, camera, time, hoveredId, key, profiling=false) {
        if (disposed) return;
        measuring=profiling;
        if(measuring)for(const key in timings)timings[key]=0;
        updateNumber++;
        partBounds.clear();modelParts.clear();
        deadline = now() + budgetMs;
        verticesLeft = vertexBudget;
        trianglesLeft = triangleBudget;
        for (const entry of entries.values()) {
            if (entry.model.visible && !entry.model.userData.gmHiddenGhost) visibleModels.push(entry);
        }
        const viewChanged=!quickWorld.equals(camera.matrixWorld)||!quickProjection.equals(camera.projectionMatrix);
        const largeViewChange=!quickProjection.equals(camera.projectionMatrix)
            ||quickWorld.elements.some((value,i)=>Math.abs(value-camera.matrixWorld.elements[i])>(i>=12?.25:.02));
        if(time-quickAt>=67||(viewChanged&&(time-quickAt>=33||largeViewChange))||quickKey!==key||entryCount!==entries.size
            ||[...entries.values()].some(entry=>quickStates.get(entry)?.labelState!==entry.labelState)
        ){
            quickAt=time;quickKey=key;entryCount=entries.size;
            quickWorld.copy(camera.matrixWorld);quickProjection.copy(camera.projectionMatrix);
            const started=measuring?performance.now():0;
            checkEnvironment(entries,camera);
            if(measuring)timings.quickMs=performance.now()-started;
        }
        // Большой поворот/перелёт отменяет работу для прежнего вида. Малые
        // колебания и анимация не перезапускают незавершённую порцию скина.
        if(labelStarted && (!queryCamera.projectionMatrix.equals(camera.projectionMatrix)
            || queryCamera.matrixWorld.elements.some((value,i)=>Math.abs(value-camera.matrixWorld.elements[i])>(i>=12?.25:.02)))){
            queue=[];checkedAt=-Infinity;labelStarted=false;rayStarted=false;
            rayMeshes.length=0;sample=-1;visibleSamples=0;
        }
        if (!queue.length && time - checkedAt >= 67) {
            checkedAt=time;
            queue=[...entries.entries()].filter(([,entry])=>entry.model.visible&&quickStates.get(entry)?.result===undefined)
                .sort((a,b)=>a[1].model.position.distanceToSquared(camera.position)-b[1].model.position.distanceToSquared(camera.position));
            queuePosition=0;
            trimProxies(new Set([...entries.values()].map(entry=>entry.model)));
        }
        if (queue.length) {
            const bodyStarted=measuring?performance.now():0;
            // Даже при дорогом новом ракурсе очередь получает малую порцию
            // работы. Иначе постоянное движение камеры полностью её голодает.
            deadline=Math.max(deadline,now()+Math.min(.35,budgetMs));
            // Даже для одной метки проверяем время после каждого луча.
            do {
                const [id, entry] = queue[queuePosition];
                if (entries.get(id) === entry && entry.model.visible && quickStates.get(entry)?.result===undefined) {
                    const blocked = stepLabel(entry, camera);
                    if (blocked === pendingOcclusion) break;
                    if (blocked === undefined) continue;
                    entry.labelOccluded = blocked;
                    entryStates.set(entry,{world:queryCamera.matrixWorld.clone(),projection:queryCamera.projectionMatrix.clone(),
                        labelState:entry.labelState,anchor:queryAnchors[0].clone()});
                }
                queuePosition++;
                labelStarted=false;
                rayStarted=false;rayMeshes.length=0;
                sample = -1;
                visibleSamples = 0;
            } while (queuePosition < queue.length && now() < deadline);
            if (queuePosition === queue.length) queue = [];
            if(measuring)timings.bodyMs=performance.now()-bodyStarted;
        }
        visibleModels.length = 0;
        for (const entry of entries.values()) {
            projected.setFromMatrixPosition(entry.label.matrixWorld).project(camera);
            const inView=Math.abs(projected.x)<=1&&Math.abs(projected.y)<=1&&Math.abs(projected.z)<=1;
            const quick=quickStates.get(entry),body=entryStates.get(entry);
            // Наведение не отменяет стены и правило видимости тела.
            const current=quick?.result===false || (quick?.result===undefined && body
                && body.labelState===entry.labelState
                && body.anchor.distanceToSquared(entry.label.position)<.0009
                && body.projection.equals(camera.projectionMatrix)
                && body.world.elements.every((value,i)=>Math.abs(value-camera.matrixWorld.elements[i])<.03));
            entry.label.visible = Boolean(entry.model.visible && inView && current && entry.labelOccluded === false);
        }
    }
    update.timings=timings;
    update.dispose = () => {
        disposed = true;
        for (const [mesh, cached] of posedMeshes) releaseProxy(mesh, cached);
        queue = [];
        visibleModels.length = 0;
        rayMeshes.length=0;
        partBounds.clear();modelParts.clear();
    };
    return update;
}
