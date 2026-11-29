import { structureBuildingId, structureLevel, surfaceHasBreach } from './locationArchitecture.js';

const cameraCell = 2;
const eyeMargin = cameraCell/2;
const minimumOcclusionDistance = 35 + Math.sqrt(3) * eyeMargin;
const coverAxes = [['x','y','z'], ['y','x','z'], ['z','x','y']];

// Прямоугольники берутся из целых секций ската. Проломы и подогнутые фрагменты
// не доказывают перекрытие, даже если вокруг них есть целые участки кровли.
function roofTile(root, box) {
    const object = root.userData.locationObject;
    const section = object.properties?.roof_section;
    const body = section?.bodies?.[section.owner];
    if (!body || section.bounds?.length !== 4 || !section.origin || section.openings?.length
        || section.fragment || surfaceHasBreach(object) || object.properties.gm_hidden) return null;
    const [x,z] = section.origin;
    const xs = section.bounds.map(point=>point[0]+x), zs = section.bounds.map(point=>point[1]+z);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
    const tolerance = .0001;
    const rotation = root.quaternion;
    if (x1-x0 < tolerance || z1-z0 < tolerance || Math.abs(root.position.x-x)>tolerance
        || Math.abs(root.position.z-z)>tolerance || Math.abs(rotation.x)+Math.abs(rotation.y)+Math.abs(rotation.z)>1e-7
        || root.scale.x !== 1 || root.scale.y !== 1 || root.scale.z !== 1
        || x0 < body.x-tolerance || x1 > body.x+body.width+tolerance
        || z0 < body.z-tolerance || z1 > body.z+body.depth+tolerance
        || section.bounds.some((_,i)=>(xs[i]!==x0&&xs[i]!==x1)||(zs[i]!==z0&&zs[i]!==z1))) return null;
    const size = object.properties.dimensions;
    if (!size || ['width','height','depth'].some(axis=>size[axis]!==section.nativeSize?.[axis])) return null;
    let meshCount = 0, opaque = true;
    root.traverse(node=>{
        if (!node.isMesh || node.userData.pickOnly) return;
        meshCount++;
        const m = node.material;
        opaque &&= m?.visible && !m.transparent && m.opacity === 1 && !m.alphaTest && !m.alphaMap
            && m.depthWrite && m.depthTest && !m.clippingPlanes?.length && !m.wireframe;
    });
    if (!opaque || !meshCount) return null;
    box.setFromObject(root);
    if (box.isEmpty()) return null;
    const wave = .10;
    return {x0,x1,z0,z1,y0:box.min.y-wave,y1:box.max.y+wave};
}

function mergeRows(tiles, axis, across) {
    const start = `${axis}0`, end = `${axis}1`, side0 = `${across}0`, side1 = `${across}1`;
    tiles.sort((a,b)=>a[side0]-b[side0] || a[side1]-b[side1] || a[start]-b[start]);
    const rows = [];
    for (const tile of tiles) {
        const last = rows.at(-1);
        if (last && Math.abs(last[side0]-tile[side0]) < 1e-6 && Math.abs(last[side1]-tile[side1]) < 1e-6
            && Math.abs(last[end]-tile[start]) < 1e-6) {
            last[end] = tile[end];
            last.y0 = Math.min(last.y0,tile.y0);
            last.y1 = Math.max(last.y1,tile.y1);
        } else rows.push({...tile});
    }
    return rows;
}

function beneathRoof(camera, bounds, roof) {
    const min = bounds.min, max = bounds.max;
    if (camera.y-eyeMargin <= roof.y1 || max.y >= roof.y0) return false;
    // Проверяем целый объём положения камеры. Предельные пересечения
    // гарантируют укрытие при любом положении внутри этой ячейки.
    const t0 = (roof.y0-max.y)/(camera.y+eyeMargin-max.y);
    const t1 = (roof.y1-min.y)/(camera.y-eyeMargin-min.y);
    const x0 = camera.x-eyeMargin-min.x, x1 = camera.x+eyeMargin-max.x;
    const z0 = camera.z-eyeMargin-min.z, z1 = camera.z+eyeMargin-max.z;
    return min.x+x0*(x0>0?t0:t1) > roof.x0+.04 && max.x+x1*(x1>0?t1:t0) < roof.x1-.04
        && min.z+z0*(z0>0?t0:t1) > roof.z0+.04 && max.z+z1*(z1>0?t1:t0) < roof.z1-.04;
}

function floorCovers(root, box) {
    const object = root.userData.locationObject, parts = root.userData.occlusionSolidParts;
    if (!parts?.length || structureLevel(object) <= 0 || object.properties.gm_hidden || surfaceHasBreach(object)) return [];
    const matrix = root.matrixWorld, e = matrix.elements;
    // Вырезы лестниц уже исключены из прямоугольников плиты. Наклон или поворот,
    // при котором прямоугольник не параллелен сетке, исключает плиту из проверки.
    if (Math.abs(e[1])+Math.abs(e[4])+Math.abs(e[6])+Math.abs(e[9]) > 1e-6 || e[5] <= 0
        || Math.min(Math.abs(e[0])+Math.abs(e[10]),Math.abs(e[2])+Math.abs(e[8])) > 1e-6) return [];
    if (!root.children.every(node=>node.isMesh && node.material?.visible && !node.material.transparent
        && node.material.opacity === 1 && node.material.depthWrite && node.material.depthTest
        && !node.material.alphaMap && !node.material.alphaTest && !node.material.clippingPlanes?.length)) return [];
    const covers = parts.map(part=>{
        const {min,max} = box.copy(part).applyMatrix4(matrix);
        return {root,x0:min.x,x1:max.x,z0:min.z,z1:max.z,y0:min.y,y1:max.y};
    });
    return mergeRows(mergeRows(covers,'x','z'),'z','x');
}

function planarCovers(root, box) {
    const {locationObject:object, occlusionSolidParts, lodSolidParts} = root.userData;
    const parts = lodSolidParts || occlusionSolidParts;
    if (!parts?.length || object.properties?.gm_hidden) return [];
    const matrix = root.matrixWorld, e = matrix.elements;
    if (Math.abs(e[1])+Math.abs(e[4])+Math.abs(e[6])+Math.abs(e[9]) > 1e-6 || e[5] <= 0
        || Math.min(Math.abs(e[0])+Math.abs(e[10]),Math.abs(e[2])+Math.abs(e[8])) > 1e-6
        || matrix.determinant() <= 0) return [];
    const meshes = root.children.filter(node=>!node.userData.surfaceMarks && !node.userData.pickOnly);
    if (!meshes.length || !meshes.every(node=>{
        const m = node.material;
        return node.isMesh && m?.visible && !m.transparent && m.opacity === 1 && m.depthWrite && m.depthTest
            && m.colorWrite && !m.alphaMap && !m.alphaTest && !m.alphaHash && !m.displacementMap
            && !m.wireframe && !m.clippingPlanes?.length && !m.polygonOffset;
    })) return [];
    const axis = object.type === 'floor' ? 1 : Math.abs(e[0]) > Math.abs(e[2]) ? 2 : 0;
    const [normal,u,v] = coverAxes[axis];
    const ranges = [];
    for (const part of parts) {
        const {min,max} = box.copy(part).applyMatrix4(matrix);
        // Одна плоскость может собираться из отдельных участков одной стены или плиты.
        const plane = Math.round((min[normal]+max[normal])*500)/1000;
        if (plane > min[normal]+.001 && plane < max[normal]-.001) {
            ranges.push({axis,plane,x0:min[u],x1:max[u],z0:min[v],z1:max[v],y0:plane,y1:plane});
        }
    }
    return [{root,meshes,ranges}];
}

function buildPlanes(surfaces) {
    const groups = new Map();
    for (const {ranges} of surfaces) for (const range of ranges) {
        const key = `${range.axis}:${range.plane}`;
        if (!groups.has(key)) groups.set(key,[]);
        groups.get(key).push(range);
    }
    return [...groups.values()].map(ranges=>({
        axis:ranges[0].axis, axes:coverAxes[ranges[0].axis],plane:ranges[0].plane,
        regions:mergeRows(mergeRows(ranges,'x','z'),'z','x'),
    }));
}

function behindPlane(eye, bounds, {axes:[normal,u,v],plane,regions}) {
    const {min,max} = bounds;
    const distance = Math.abs(eye[normal]-plane);
    if (distance <= eyeMargin+1) return false;
    const low = eye[normal] > plane ? plane-max[normal] : min[normal]-plane;
    if (low < .03) return false;
    const high = eye[normal] > plane ? plane-min[normal] : max[normal]-plane;
    const t0 = (distance-eyeMargin)/(distance-eyeMargin+high);
    const t1 = (distance+eyeMargin)/(distance+eyeMargin+low);
    const left = min[u]-eye[u]+eyeMargin, right = max[u]-eye[u]-eyeMargin;
    const front = min[v]-eye[v]+eyeMargin, back = max[v]-eye[v]-eyeMargin;
    const x0 = eye[u]-eyeMargin+left*(left<0?t1:t0)-.02;
    const x1 = eye[u]+eyeMargin+right*(right>0?t1:t0)+.02;
    const z0 = eye[v]-eyeMargin+front*(front<0?t1:t0)-.02;
    const z1 = eye[v]+eyeMargin+back*(back>0?t1:t0)+.02;
    for (const region of regions) {
        if (x0>=region.x0 && x1<=region.x1 && z0>=region.z0 && z1<=region.z1) return true;
    }
    // У окна или пролома видимость каждого предмета сохраняется отдельно.
    // Сложные стыки, которые не удалось доказать, остаются видимыми.
    return false;
}

function coveredInterior(eye, bounds, building) {
    if (building.roofVisible) {
        for (const roof of building.covers) if (beneathRoof(eye,bounds,roof)) return true;
    }
    for (const slab of building.visibleSlabs) if (beneathRoof(eye,bounds,slab)) return true;
    if (building.planeSpans) {
        for (const {planes,axis,left,right} of building.planeSpans) {
            for (let i=left; i>=0 && planes[i].plane-bounds.max[axis] >= .03; i--) {
                if (behindPlane(eye,bounds,planes[i])) return true;
            }
            for (let i=right; i<planes.length && bounds.min[axis]-planes[i].plane >= .03; i++) {
                if (behindPlane(eye,bounds,planes[i])) return true;
            }
        }
    } else for (const plane of building.planes) if (behindPlane(eye,bounds,plane)) return true;
    return false;
}

function indexPlanes(planes) {
    const spans = coverAxes.map(([axis])=>({axis,planes:[],left:-1,right:0}));
    for (const plane of planes) spans[plane.axis].planes.push(plane);
    for (const span of spans) span.planes.sort((a,b)=>a.plane-b.plane);
    return spans.filter(span=>span.planes.length);
}

function positionPlaneSpans(spans, eye) {
    for (const span of spans) {
        const position = eye[span.axis], planes = span.planes;
        let left = 0;
        while (left < planes.length && position - planes[left].plane > eyeMargin + 1) left++;
        let right = left;
        while (right < planes.length && planes[right].plane - position <= eyeMargin + 1) right++;
        // Плоскости вне диапазона между камерой и предметом не участвуют в проекции.
        span.left = left-1;
        span.right = right;
    }
}

export function createLocationBuildingLod(THREE, {planarOcclusion = true, reuseEyeCells = true,
    usePlaneIndex = true, cullCoveredWindows = true} = {}) {
    const box = new THREE.Box3(), doorBox = new THREE.Box3(), eye = new THREE.Vector3();
    let revision, inputModels, inputs, buildings, roofQueue, interiorInputs, interiorQueue, coversReady;
    let hidden = new Set();
    const previous = new THREE.Vector3(Infinity,0,0);
    const recentCells = new Map();

    function updateIndex(roots) {
        buildings = new Map();
        roofQueue = [];
        interiorInputs = [];
        coversReady = false;
        hidden = new Set();
        recentCells.clear();
        for (const root of roots) {
            const object = root.userData.locationObject, id = structureBuildingId(object);
            const solid = planarOcclusion && (object?.type === 'floor' || object?.type === 'wall' && !root.userData.buildingInteriorLod);
            const interior = root.userData.buildingInteriorLod || planarOcclusion
                && (root.userData.layoutDoorLod || cullCoveredWindows && root.userData.windowLod);
            if (!id || object.type !== 'roof' && !interior && !solid) continue;
            if (!buildings.has(id)) buildings.set(id,{roofs:[],tiles:[],rooms:[],covers:[],slabs:[],visibleSlabs:[],roofVisible:false,
                surfaces:[],visibleSurfaces:[],planes:[],planeSpans:null});
            const building = buildings.get(id);
            if (object.type === 'roof') {
                building.roofs.push(root);
                roofQueue.push([building,root]);
            } else {
                if (interior) interiorInputs.push([building,root]);
                if (solid || object.type === 'floor' && structureLevel(object) > 0) roofQueue.push([building,root]);
            }
        }
    }

    function refreshInteriors() {
        for (const building of buildings.values()) building.rooms.length = 0;
        interiorQueue = interiorInputs.filter(([building])=>building.covers.length || building.slabs.length || building.surfaces.length);
        previous.x = Infinity;
        recentCells.clear();
    }

    return {
        moveProp(root, roots, before, after) {
            if (inputs !== roots || revision !== before) return;
            const building = buildings.get(structureBuildingId(root.userData.locationObject));
            if (building && root.userData.buildingInteriorLod) {
                const room = building.rooms.find(item => item.root === root);
                if (room) {
                    room.bounds.setFromObject(root);
                    recentCells.clear();
                    previous.x = Infinity;
                }
            }
            revision = after;
        },
        prepare(camera, roots, version, models, fadedRoots) {
            if (roots !== inputs || version !== revision) {
                inputs = roots;
                revision = version;
                updateIndex(roots);
            }
            const deadline = performance.now()+1;
            while (roofQueue.length && performance.now() < deadline) {
                const [building,root] = roofQueue.pop();
                if (root.userData.locationObject.type === 'roof') {
                    const tile = roofTile(root,box);
                    if (tile) building.tiles.push(tile);
                } else {
                    if (root.userData.locationObject.type === 'floor') building.slabs.push(...floorCovers(root,box));
                    if (planarOcclusion) building.surfaces.push(...planarCovers(root,box));
                }
            }
            if (roofQueue.length) return hidden;
            if (!coversReady) {
                for (const building of buildings.values()) {
                    building.covers = mergeRows(mergeRows(building.tiles,'x','z'),'z','x');
                }
                coversReady = true;
                inputModels = models;
                refreshInteriors();
            } else if (models !== inputModels) {
                inputModels = models;
                refreshInteriors();
            }
            const warming = interiorQueue.length > 0;
            while (interiorQueue.length && performance.now() < deadline) {
                const [building,root] = interiorQueue.pop();
                box.setFromObject(root);
                const leaf = root.userData.doorLeaf;
                if (leaf) {
                    // Границы должны вместить створку и после поворота петли.
                    const e = leaf.matrixWorld.elements;
                    if (Math.abs(e[1])+Math.abs(e[9]) > 1e-6) continue;
                    const x = e[12], z = e[14], {min,max} = doorBox.setFromObject(leaf);
                    const r = Math.hypot(Math.max(Math.abs(min.x-x),Math.abs(max.x-x)),
                        Math.max(Math.abs(min.z-z),Math.abs(max.z-z)));
                    box.min.x = Math.min(box.min.x,x-r);
                    box.max.x = Math.max(box.max.x,x+r);
                    box.min.z = Math.min(box.min.z,z-r);
                    box.max.z = Math.max(box.max.z,z+r);
                }
                if (!box.isEmpty()) building.rooms.push({root,bounds:box.clone()});
            }
            eye.setFromMatrixPosition(camera.matrixWorld).divideScalar(cameraCell).floor().addScalar(.5).multiplyScalar(cameraCell);
            let visibilityChanged = false;
            for (const building of buildings.values()) {
                const {roofs,covers,slabs,visibleSlabs,surfaces,visibleSurfaces} = building;
                const roofVisible = Boolean(covers.length && roofs.every(root=>root.visible && root.userData.pickRoofOpacity === 1));
                visibilityChanged ||= roofVisible !== building.roofVisible;
                building.roofVisible = roofVisible;
                let count = 0;
                for (const slab of slabs) {
                    if (!slab.root.visible || fadedRoots?.has(slab.root)) continue;
                    visibilityChanged ||= visibleSlabs[count] !== slab;
                    visibleSlabs[count++] = slab;
                }
                visibilityChanged ||= count !== visibleSlabs.length;
                visibleSlabs.length = count;
                let changed = false;
                count = 0;
                for (const surface of surfaces) {
                    const {root,meshes} = surface;
                    if (!root.visible || fadedRoots?.has(root) || !meshes.every(node=>node.visible && node.layers.test(camera.layers))) continue;
                    changed ||= visibleSurfaces[count] !== surface;
                    visibleSurfaces[count++] = surface;
                }
                changed ||= count !== visibleSurfaces.length;
                visibleSurfaces.length = count;
                if (changed) {
                    building.planes = buildPlanes(visibleSurfaces);
                    if (usePlaneIndex) building.planeSpans = indexPlanes(building.planes);
                }
                visibilityChanged ||= changed;
            }
            if (!warming && !visibilityChanged && previous.equals(eye)) return hidden;
            previous.copy(eye);

            let cellKey;
            if (reuseEyeCells) {
                let roomsChanged = false;
                for (const building of buildings.values()) for (const room of building.rooms) {
                    roomsChanged ||= room.visible !== room.root.visible;
                    room.visible = room.root.visible;
                }
                if (visibilityChanged || roomsChanged || warming) recentCells.clear();
                if (!interiorQueue.length) {
                    // Проверка уже учитывает весь объём этой двухметровой ячейки.
                    // При повороте обратно её результат остаётся тем же.
                    cellKey = `${eye.x}:${eye.y}:${eye.z}`;
                    const cached = recentCells.get(cellKey);
                    if (cached) return hidden = cached;
                }
            }
            const next = new Set();
            for (const building of buildings.values()) {
                if (!building.roofVisible && !building.visibleSlabs.length && !building.planes.length) continue;
                if (building.planeSpans) positionPlaneSpans(building.planeSpans,eye);
                for (const {root,bounds} of building.rooms) {
                    if (!root.visible || bounds.distanceToPoint(eye) < minimumOcclusionDistance) continue;
                    if (coveredInterior(eye,bounds,building)) next.add(root);
                }
            }
            if (next.size !== hidden.size || [...next].some(root=>!hidden.has(root))) hidden = next;
            if (cellKey !== undefined) {
                if (recentCells.size >= 24) recentCells.delete(recentCells.keys().next().value);
                recentCells.set(cellKey,hidden);
            }
            return hidden;
        },
    };
}
