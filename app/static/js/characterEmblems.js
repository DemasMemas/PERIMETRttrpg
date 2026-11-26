import {
    AnimationMixer, BufferAttribute, BufferGeometry, CanvasTexture, DoubleSide, Float32BufferAttribute, Group,
    Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, Raycaster, SkinnedMesh,
    SRGBColorSpace, TextureLoader, Triangle, Uint16BufferAttribute, Vector3,
} from 'three';

export const EMBLEM_PLACEMENTS = Object.freeze({
    leftSleeve: 'Левый рукав', rightSleeve: 'Правый рукав',
    chest: 'Грудь', back: 'Спина',
    leftHelmet: 'Левая боковина шлема', rightHelmet: 'Правая боковина шлема',
});

const presets = {
    Одиночки: ['#9c8865', '✦'], Бандиты: ['#74726a', '♠'], Военные: ['#8d986c', '★'],
    'Миротворцы ООН': ['#789eb2', '◎'], Учёные: ['#c7b06d', '⚛'],
    'ЧНИГ Светило': ['#c4a76b', '☀'], Наёмники: ['#819194', '◈'],
    Возрождение: ['#9e7867', '▲'], Отступники: ['#a7766e', '✖'], Санитары: ['#a8a9a1', '✚'],
    Прометей: ['#be845a', '♨'], Церковь: ['#bab191', '✣'], Сварка: ['#a5997c', '⚙'],
};
export const PRESET_EMBLEMS = Object.keys(presets);
const presetTextures = new Map();
const layouts = new WeakMap();
const standingSkinMatrices = new WeakMap();
let proxyMaterial;

export function normalizeEmblems(value) {
    const cleaned = {};
    for (const name of Object.keys(EMBLEM_PLACEMENTS)) {
        const entry = value?.[name];
        if (typeof entry?.png === 'string' && entry.png.length <= 52000
            && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/u.test(entry.png)) {
            cleaned[name] = { png: entry.png };
        } else if (typeof entry?.group === 'string' && entry.group.trim() && entry.group.length <= 100) {
            cleaned[name] = { group: entry.group.trim() };
        }
    }
    return cleaned;
}

export async function prepareEmblemPng(file) {
    if (file.size > 4 * 1024 * 1024) throw new Error('Выберите PNG размером до 4 МБ');
    const signature = new Uint8Array(await file.slice(0, 24).arrayBuffer());
    if (![137,80,78,71,13,10,26,10].every((value, index) => signature[index] === value)
        || signature.length < 24) throw new Error('Выберите изображение PNG');
    const header = new DataView(signature.buffer);
    if (header.getUint32(16) > 4096 || header.getUint32(20) > 4096) {
        throw new Error('Изображение должно быть не больше 4096 × 4096');
    }
    const decoded = await createImageBitmap(file);
    try {
        const ratio = Math.min(1, 96 / Math.max(decoded.width, decoded.height));
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = Math.round(Math.max(decoded.width, decoded.height) * ratio);
        const width = Math.max(1, Math.round(decoded.width * ratio));
        const height = Math.max(1, Math.round(decoded.height * ratio));
        canvas.getContext('2d').drawImage(decoded,(canvas.width-width)/2,(canvas.height-height)/2,width,height);
        const png = canvas.toDataURL('image/png');
        if (png.length > 52000) throw new Error('Не удалось подготовить символ');
        return png;
    } finally {
        decoded.close();
    }
}

const mounts = {
    leftSleeve: { center: [.31,1.44,.069], axis: [0,1,0], right: [0,0,-1], size: .080 },
    rightSleeve: { center: [-.31,1.44,.069], axis: [0,1,0], right: [0,0,1], size: .080 },
    chest: { center: [.080,1.345,.05], axis: [0,0,1], right: [1,0,0], size: .093 },
    back: { center: [0,1.358,.05], axis: [0,0,-1], right: [-1,0,0], size: .138 },
    leftHelmet: { center: [0,1.692,.045], axis: [1,0,0], right: [0,0,-1], size: .064 },
    rightHelmet: { center: [0,1.692,.045], axis: [-1,0,0], right: [0,0,1], size: .064 },
};

function textureFor(entry, onReady) {
    const shared = !entry.png && Object.hasOwn(presets,entry.group);
    if (shared && presetTextures.has(entry.group)) return presetTextures.get(entry.group);
    const texture = entry.png ? new TextureLoader().load(entry.png, onReady) : presetTexture(entry.group);
    texture.colorSpace = SRGBColorSpace;
    texture.anisotropy = 8;
    if (shared) presetTextures.set(entry.group,texture);
    return texture;
}

function presetTexture(name) {
    const [color, symbol] = Object.hasOwn(presets, name) ? presets[name] : ['#b4a17d', [...name][0].toUpperCase()];
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 192;
    const ctx = canvas.getContext('2d');
    ctx.scale(2,2);
    ctx.beginPath();
    ctx.moveTo(48, 5);
    ctx.lineTo(86, 18);
    ctx.lineTo(82, 60);
    ctx.quadraticCurveTo(74, 81, 48, 92);
    ctx.quadraticCurveTo(22, 81, 14, 60);
    ctx.lineTo(10, 18);
    ctx.closePath();
    ctx.fillStyle = '#2b2d28';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 50px "Segoe UI Symbol", sans-serif';
    ctx.fillText(symbol, 48, 47);
    return new CanvasTexture(canvas);
}

export function createBindSurfaceSampler(sources, center, normal, horizontal, reach = .30) {
    proxyMaterial ??= new MeshBasicMaterial({side: DoubleSide});
    const centers = new Vector3(...center);
    const axis = new Vector3(...normal);
    const right = new Vector3(...horizontal);
    const up = axis.clone().cross(right);
    const ray = new Raycaster(centers.clone(), axis.clone().negate(), .001, reach+.16);
    const proxies = sources.map(skin => new Mesh(skin.geometry, proxyMaterial));
    return (u, v, target) => {
        ray.ray.origin.copy(centers).addScaledVector(axis,reach)
            .addScaledVector(right,u).addScaledVector(up,v);
        const hit = target ? ray.intersectObject(target, false)[0] : ray.intersectObjects(proxies, false)[0];
        if (hit) hit.skin = sources[proxies.indexOf(hit.object)];
        return hit;
    };
}

export function createHorizontalBindSurfaceSampler(sources, reach = .30) {
    proxyMaterial ??= new MeshBasicMaterial({side: DoubleSide});
    const step = .040;
    const bands = new Map();
    for (const skin of sources) {
        const {geometry} = skin;
        const position = geometry.getAttribute('position');
        const index = geometry.index;
        const trianglesByHeight = new Map();
        // У экзоскелета рама и батареи добавлены в конец тех же пакетов геометрии.
        const count = skin.userData?.fittingVertexCount ?? index?.count ?? position.count;
        for (let offset = 0; offset < count; offset += 3) {
            const a = index ? index.getX(offset) : offset;
            const b = index ? index.getX(offset + 1) : offset + 1;
            const c = index ? index.getX(offset + 2) : offset + 2;
            const aY = position.getY(a), bY = position.getY(b), cY = position.getY(c);
            const first = Math.floor(Math.min(aY, bY, cY) / step);
            const last = Math.floor(Math.max(aY, bY, cY) / step);
            for (let band = first; band <= last; band++) {
                if (!trianglesByHeight.has(band)) trianglesByHeight.set(band, []);
                trianglesByHeight.get(band).push(a, b, c);
            }
        }
        geometry.computeBoundingSphere();
        for (const [band, triangles] of trianglesByHeight) {
            const section = new BufferGeometry();
            for (const attribute of ['position', 'skinIndex', 'skinWeight']) {
                section.setAttribute(attribute, geometry.getAttribute(attribute));
            }
            section.setIndex(triangles);
            section.boundingSphere = geometry.boundingSphere;
            const proxy = new Mesh(section, proxyMaterial);
            proxy.userData.bindSkin = skin;
            if (!bands.has(band)) bands.set(band, []);
            bands.get(band).push(proxy);
        }
    }
    const ray = new Raycaster(undefined, undefined, .001, reach + .16);
    return (x, y, z, directionX, directionZ) => {
        const band = bands.get(Math.floor(y / step));
        if (!band) return undefined;
        ray.ray.origin.set(x + reach * directionX, y, z + reach * directionZ);
        ray.ray.direction.set(-directionX, 0, -directionZ);
        const hit = ray.intersectObjects(band, false)[0];
        if (hit) hit.skin = hit.object.userData.bindSkin;
        return hit;
    };
}

export function appendBindSurfaceWeights(hit, joints, influences, anchor) {
    const {geometry} = hit.object;
    const pos = geometry.getAttribute('position');
    const corners = [hit.face.a,hit.face.b,hit.face.c];
    const triangle = new Triangle(...corners.map(corner=>new Vector3().fromBufferAttribute(pos,corner)));
    const bary = triangle.getBarycoord(hit.point,new Vector3());
    appendBlendedWeights(geometry,corners,bary,joints,influences,anchor);
}

function appendBlendedWeights(geometry,corners,bary,joints,influences,anchor) {
    const ids = geometry.getAttribute('skinIndex');
    const weights = geometry.getAttribute('skinWeight');
    const totals = new Map();
    const surfaceStrength = 1-(anchor?.strength ?? 0);
    corners.forEach((corner,i) => {
        const blend = bary.getComponent(i)*surfaceStrength;
        for (let j=0; j<4; j++) {
            const index = ids.array[corner*4+j];
            totals.set(index,(totals.get(index)??0) + weights.array[corner*4+j]*blend);
        }
    });
    if (anchor) for (let i=0;i<4;i++) {
        const index = anchor.joints[i];
        totals.set(index,(totals.get(index)??0) + anchor.weights[i]*anchor.strength);
    }
    const sorted = [...totals].sort((a,b)=>b[1]-a[1]).slice(0,4);
    const sum = sorted.reduce((total,[,value])=>total+value,0);
    for (let j=0;j<4;j++) {
        joints.push(sorted[j]?.[0]??0);
        influences.push((sorted[j]?.[1]??0)/sum);
    }
}

function patchGeometry(mount, sources, requireClearSurface = false) {
    if (!sources.length) return null;
    let axis = new Vector3(...mount.axis);
    let sample = createBindSurfaceSampler(sources,mount.center,mount.axis,mount.right);
    let reference = sample(0,0);
    if (!reference) return null;
    if (mount.fitSleeve) {
        // Строим нашивку в плоскости поверхности, найденной в центре крепления.
        const normal = (reference.normal ?? reference.face.normal).clone().normalize();
        const right = new Vector3(...mount.right).projectOnPlane(normal).normalize();
        if (normal.dot(axis) > .35 && right.lengthSq() > .5) {
            const tangentSample = createBindSurfaceSampler([reference.skin],
                reference.point.toArray(),normal.toArray(),right.toArray());
            const tangentCenter = tangentSample(0,0);
            if (tangentCenter) {
                axis = normal;
                sample = tangentSample;
                reference = tangentCenter;
            }
        }
    }
    const width = mount.width ?? mount.size;
    const coverage = mount.fitSleeve ? 1.5 : 1;
    const {skin} = reference;
    const vertices = [], joints = [], influences = [], uvs = [], faces = [], grid = [];
    const anchor = mount.anchorStrength ? { joints:[], weights:[], strength:mount.anchorStrength } : null;
    if (anchor) appendBindSurfaceWeights(reference,anchor.joints,anchor.weights);
    const divisions = 6;
    for (let row=0; row<=divisions; row++) for (let col=0; col<=divisions; col++) {
        const u = col/divisions, v = row/divisions;
        const x = (u-.5)*width*coverage, y = (v-.5)*mount.size*coverage;
        const hit = sample(x,y,reference.object);
        const continuous = hit && Math.abs(hit.distance-reference.distance) <= mount.size*.53;
        if (requireClearSurface) {
            if (!continuous) return null;
            const outer = sample(x,y);
            if (outer && outer.distance < hit.distance-.002) return null;
        }
        if (!continuous) {
            grid.push(-1);
            continue;
        }
        grid.push(vertices.length/3);
        appendBindSurfaceWeights(hit,joints,influences,anchor);
        vertices.push(...hit.point.addScaledVector(axis,mount.offset ?? .0023));
        uvs.push(.5+(u-.5)*coverage,.5+(v-.5)*coverage);
    }
    for (let row=0;row<divisions;row++) for (let col=0;col<divisions;col++) {
        const start = row*(divisions+1)+col;
        const quad = [start,start+1,start+divisions+1,start+divisions+2].map(index=>grid[index]);
        if ([quad[0],quad[1],quad[2]].every(index=>index>=0)) faces.push(quad[0],quad[1],quad[2]);
        if ([quad[1],quad[3],quad[2]].every(index=>index>=0)) faces.push(quad[1],quad[3],quad[2]);
    }
    if (!faces.length) return null;
    const patch = new BufferGeometry();
    patch.setAttribute('position',new Float32BufferAttribute(vertices,3));
    patch.setAttribute('uv',new Float32BufferAttribute(uvs,2));
    patch.setAttribute('skinIndex',new Uint16BufferAttribute(joints,4));
    patch.setAttribute('skinWeight',new Float32BufferAttribute(influences,4));
    patch.setIndex(faces);
    patch.computeVertexNormals();
    return {patch, skin};
}

export function createSleeveLayer(skin, sign, {center = .248, angle = .13, length = .167, wrap = .165, lift = 0} = {}) {
    const geometry = skin?.geometry;
    if (!geometry) return null;
    const {position,normal,skinIndex,skinWeight} = geometry.attributes;
    const values = {position:[],normal:[],skinIndex:[],skinWeight:[],uv:[]};
    const index = geometry.index;
    // Контур обрезается по UV, а исходные грани и веса сохраняют посадку на согнутом рукаве.
    const coords = Array.from({length:position.count},(_,i) => {
        const x = sign*position.getX(i)-center;
        const around = Math.atan2(position.getZ(i)-.065,position.getY(i)-1.428)-angle;
        return [x/length,-around*.086/wrap];
    });
    for (let i=0;i<(index?.count ?? position.count);i+=3) {
        const vertices = [i,i+1,i+2].map(corner => index ? index.getX(corner) : corner);
        const points = vertices.map(vertex => coords[vertex]);
        const horizontal = points.map(([u]) => u), vertical = points.map(([,v]) => v);
        const minV = Math.min(...vertical), maxV = Math.max(...vertical);
        if (Math.min(...horizontal) > .51 || Math.max(...horizontal) < -.51
            || minV > .57 || maxV < -.57 || maxV-minV > Math.PI*.086/wrap) continue;
        for (const vertex of vertices) {
            const n = new Vector3().fromBufferAttribute(normal,vertex);
            const p = new Vector3().fromBufferAttribute(position,vertex).addScaledVector(n,lift);
            values.position.push(...p);
            values.normal.push(...n);
            values.uv.push(...coords[vertex]);
            for (let slot=0;slot<4;slot++) {
                values.skinIndex.push(skinIndex.getComponent(vertex,slot));
                values.skinWeight.push(skinWeight.getComponent(vertex,slot));
            }
        }
    }
    if (!values.position.length) return null;
    const layer = new BufferGeometry();
    layer.setAttribute('position',new Float32BufferAttribute(values.position,3));
    layer.setAttribute('normal',new Float32BufferAttribute(values.normal,3));
    layer.setAttribute('uv',new Float32BufferAttribute(values.uv,2));
    layer.setAttribute('skinIndex',new Uint16BufferAttribute(values.skinIndex,4));
    layer.setAttribute('skinWeight',new Float32BufferAttribute(values.skinWeight,4));
    return layer;
}

export function trimSleevePlate(layer, outline, thickness) {
    const {position,normal,uv} = layer.attributes;
    const createValues = () => ({position:[],normal:[],uv:[],skinIndex:[],skinWeight:[]});
    const face = createValues(), rim = createValues();
    const limits = outline.map(([x,y],i) => {
        const [nextX,nextY] = outline[(i+1)%outline.length];
        return point => (nextX-x)*(point.y-y)-(nextY-y)*(point.x-x);
    });
    const p = new Vector3(), n = new Vector3(), cornerPoint = new Vector3(), outward = new Vector3();
    const triangle = new Triangle(), bary = new Vector3();
    for (let i=0;i<position.count;i+=3) {
        const corners = [i,i+1,i+2];
        let polygon = corners.map(vertex => new Vector3(uv.getX(vertex),uv.getY(vertex),0));
        [triangle.a,triangle.b,triangle.c].forEach((point,corner) => point.copy(polygon[corner]));
        if (triangle.getArea() < 1e-9) continue;
        // Обрезаем грани рукава по контуру щитка. Новые вершины получают веса той же грани.
        for (const distance of limits) {
            const next = [];
            for (const [index,first] of polygon.entries()) {
                const second = polygon[(index+1)%polygon.length];
                const a = distance(first), b = distance(second);
                if (a >= 0) next.push(first);
                if ((a < 0 && b > 0) || (a > 0 && b < 0)) next.push(first.clone().lerp(second,a/(a-b)));
            }
            polygon = next;
            if (polygon.length < 3) break;
        }
        if (polygon.length < 3) continue;
        const append = (part,point,depth) => {
            triangle.getBarycoord(point,bary);
            p.set(0,0,0);
            n.set(0,0,0);
            for (let j=0;j<3;j++) {
                p.addScaledVector(cornerPoint.fromBufferAttribute(position,corners[j]),bary.getComponent(j));
                n.addScaledVector(cornerPoint.fromBufferAttribute(normal,corners[j]),bary.getComponent(j));
            }
            // Соседние грани ткани могут иметь разные нормали в одной точке шва.
            // Единое направление от оси рукава оставляет оболочку щитка сомкнутой.
            outward.set(0,p.y-1.428,p.z-.065).normalize();
            part.position.push(...p.addScaledVector(outward,depth));
            part.normal.push(...n.normalize());
            part.uv.push(point.x,point.y);
            appendBlendedWeights(layer,corners,bary,part.skinIndex,part.skinWeight);
        };
        for (let j=1;j<polygon.length-1;j++) {
            for (const point of [polygon[0],polygon[j],polygon[j+1]]) append(face,point,thickness);
        }
        for (const [index,a] of polygon.entries()) {
            const b = polygon[(index+1)%polygon.length];
            if (a.distanceToSquared(b) < 1e-10
                || !limits.some(distance=>Math.abs(distance(a))<1e-7 && Math.abs(distance(b))<1e-7)) continue;
            append(rim,a,thickness);
            append(rim,a,-.002);
            append(rim,b,thickness);
            append(rim,b,thickness);
            append(rim,a,-.002);
            append(rim,b,-.002);
        }
    }
    const geometryFor = values => {
        const geometry = new BufferGeometry();
        geometry.setAttribute('position',new Float32BufferAttribute(values.position,3));
        geometry.setAttribute('normal',new Float32BufferAttribute(values.normal,3));
        geometry.setAttribute('uv',new Float32BufferAttribute(values.uv,2));
        geometry.setAttribute('skinIndex',new Uint16BufferAttribute(values.skinIndex,4));
        geometry.setAttribute('skinWeight',new Float32BufferAttribute(values.skinWeight,4));
        return geometry;
    };
    const edge = geometryFor(rim);
    edge.computeVertexNormals();
    return {face:geometryFor(face),edge};
}

function mapSleeveEmblem(patch, {sign,center,angle,size}) {
    const uv = patch.getAttribute('uv');
    const position = patch.getAttribute('position');
    const up = Math.cos(angle), forward = Math.sin(angle);
    for (let i=0;i<position.count;i++) {
        const across = (position.getY(i)-1.428)*forward - (position.getZ(i)-.065)*up;
        const along = sign*position.getX(i)-center;
        uv.setXY(i,.5+sign*across/size,.5-along/size);
    }
}

function standingSleeveMatrices(model, skeleton) {
    const clip = model.animations?.find(animation => animation.name === 'standing');
    if (!clip) return null;
    if (standingSkinMatrices.has(clip)) return standingSkinMatrices.get(clip);
    const rig = new Group();
    const bones = skeleton.bones.map(bone => bone.clone(false));
    const boneIndices = new Map(skeleton.bones.map((bone,i) => [bone,i]));
    for (const [i,bone] of skeleton.bones.entries()) {
        const parent = boneIndices.get(bone.parent);
        const bind = skeleton.boneInverses[i].clone().invert();
        if (parent !== undefined) {
            bones[parent].add(bones[i]);
            bind.premultiply(skeleton.boneInverses[parent]);
        } else rig.add(bones[i]);
        bind.decompose(bones[i].position,bones[i].quaternion,bones[i].scale);
    }
    const mixer = new AnimationMixer(rig);
    mixer.clipAction(clip).play();
    mixer.update(0);
    rig.updateMatrixWorld(true);
    const matrices = bones.map((bone,i) => new Matrix4().multiplyMatrices(bone.matrixWorld,skeleton.boneInverses[i]));
    standingSkinMatrices.set(clip,matrices);
    return matrices;
}

function projectStandingSleeve(model, {patch,skin}, sign, size) {
    const matrices = standingSleeveMatrices(model,skin.skeleton);
    if (!matrices) return;
    const {position,uv,skinIndex,skinWeight} = patch.attributes;
    const point = new Vector3(), joint = new Vector3();
    const projected = Array.from({length:position.count},(_,i) => {
        const result = new Vector3();
        point.fromBufferAttribute(position,i).applyMatrix4(skin.bindMatrix);
        for (let slot=0; slot<4; slot++) {
            const weight = skinWeight.getComponent(i,slot);
            if (weight) result.addScaledVector(joint.copy(point).applyMatrix4(matrices[skinIndex.getComponent(i,slot)]),weight);
        }
        return result;
    });
    const center = new Vector3(), bary = new Vector3(), textureCenter = new Vector3(.5,.5,0);
    const triangle = new Triangle();
    // Фиксированный ракурс немного спереди и сверху учитывает округлость плеча.
    const cameraPitch = .19, cameraYaw = .23;
    const facing = new Vector3(sign,cameraPitch,cameraYaw).normalize();
    const right = new Vector3(cameraYaw,0,-sign).normalize();
    const up = facing.clone().cross(right);
    const index = patch.index;
    for (let i=0; i<(index?.count ?? position.count); i+=3) {
        const vertices = [i,i+1,i+2].map(corner => index ? index.getX(corner) : corner);
        [triangle.a,triangle.b,triangle.c].forEach((point,corner) => {
            const vertex = vertices[corner];
            point.set(uv.getX(vertex),uv.getY(vertex),0);
        });
        if (!triangle.getBarycoord(textureCenter,bary) || Math.min(bary.x,bary.y,bary.z) < -.00001) continue;
        vertices.forEach((vertex,i) => center.addScaledVector(projected[vertex],bary.getComponent(i)));
        projected.forEach((point,vertex) => {
            const relative = joint.copy(point).sub(center);
            uv.setXY(vertex,.5+relative.dot(right)/size,.5+relative.dot(up)/size);
        });
        return;
    }
}

function sleeveEmblemGeometry(root, surface) {
    const skin = root.getObjectByName(surface.mesh);
    if (!skin?.isSkinnedMesh) return null;
    const {start,count} = surface;
    const patch = new BufferGeometry();
    // Повторяем треугольники и веса поверхности, на которой находится нашивка.
    for (const name of ['position','normal','skinIndex','skinWeight','uv']) {
        const attr = skin.geometry.getAttribute(name);
        const size = attr.itemSize;
        patch.setAttribute(name,new BufferAttribute(attr.array.slice(start*size,(start+count)*size),size,attr.normalized));
    }
    mapSleeveEmblem(patch,surface);
    return {patch,skin};
}

export function applyCharacterEmblems(model, appearance, armor) {
    const emblems = appearance.emblems;
    const layoutKey = JSON.stringify([emblems, appearance.top, appearance.vest, appearance.gear]);
    const vest = model.getObjectByName('equipment_torso_gear');
    const emblemVest = appearance.vest && (emblems?.chest || emblems?.back) ? vest : null;
    const previous = layouts.get(model);
    if ((previous?.key === layoutKey && previous.vest === emblemVest) || (!emblems && !previous)) return;
    if (previous) {
        previous.root.removeFromParent();
        for (const mesh of previous.root.children) {
            mesh.geometry.dispose();
            mesh.material.dispose();
        }
        layouts.delete(model);
    }
    if (!emblems || typeof document === 'undefined') return;
    const top = model.getObjectByName('top_' + appearance.top);
    const armorRoot = model.getObjectByName('equipment_armor');
    const head = appearance.gear.find(name=>name.startsWith('helmet_'));
    const headRoot = armor?.helmet ? armorRoot : model.getObjectByName('gear_' + head);
    const root = new Group();
    root.name = 'equipment_emblems';
    let host;
    for (const [name,entry] of Object.entries(emblems)) {
        const onHelmet = name.endsWith('Helmet');
        const onSleeve = name.endsWith('Sleeve');
        const cupola = armor?.helmet === 'rectangle';
        const authoredSleeve = onSleeve && armorRoot?.userData.emblemSurfaces?.[name];
        const clothSleeve = onSleeve && armorRoot?.userData.clothSleeveEmblems;
        const onShoulderGuard = onSleeve && !authoredSleeve && !clothSleeve && (cupola || armor?.shoulder);
        const sources = [];
        const guard = onShoulderGuard && armorRoot?.getObjectByName(armorRoot.userData.shoulderEmblem?.mesh ?? 'armor_padding');
        const chestPanel = cupola && name === 'chest' && !appearance.vest && armorRoot?.getObjectByName('armor_insert');
        const backPanel = name === 'back' && !appearance.vest && armorRoot?.userData.backEmblem?.panel
            && armorRoot?.getObjectByName('armor_panel');
        const chestArmorMount = name === 'chest' && !appearance.vest && armorRoot?.userData.chestEmblem;
        const jacketPocket = name === 'chest' && armor?.style === 'jacket' && !chestArmorMount && !appearance.vest
            && armorRoot?.getObjectByName('armor_panel');
        const sourceRoots = onHelmet ? [headRoot] : guard ? [guard] : chestPanel ? [chestPanel] : backPanel ? [backPanel] : jacketPocket ? [jacketPocket]
            : onSleeve ? [top, armorRoot] : [top, armorRoot, vest];
        for (const source of sourceRoots) source?.traverseVisible(mesh => {
            if (!mesh.isSkinnedMesh || !mesh.geometry.hasAttribute('skinIndex')) return;
            if (source === vest && mesh.parent?.name === 'equipment_backpack') return;
            if (onHelmet && /visor|glass|strap|barma/i.test(mesh.material.name)) return;
            sources.push(mesh);
        });
        const mount = mounts[name];
        let surface = onSleeve ? {...mount,fitSleeve:true} : mount;
        if (onHelmet && !armor?.helmet) surface = { ...mount, center: [0,1.758,.045] };
        if (onHelmet && ['bubble','reinforced','exo'].includes(armor?.helmet)) {
            surface = { ...mount, center: [0,1.721,.008], size:.052 };
        }
        if (chestArmorMount) surface = { ...mount,...chestArmorMount };
        if (chestPanel) surface = { ...mount, center:[.055,1.421,.05], size:.052 };
        if (jacketPocket) surface = { ...mount, center:[.098,1.341,.05], size:.049 };
        if (name === 'back' && armor?.style === 'jacket') {
            surface = { ...mount, center:[0,armor.plate ? 1.325 : 1.255,.05], size:.107 };
        }
        if (name === 'back' && armorRoot?.userData.backEmblem) {
            surface = { ...mount,...armorRoot.userData.backEmblem };
        }
        if (guard) {
            const formed = armorRoot.userData.formedShoulder;
            const fitted = armorRoot.userData.shoulderEmblem;
            const sign = Math.sign(mount.center[0]), angle = fitted?.angle ?? (formed ? .31 : -.10);
            const lift = Math.cos(angle), forward = Math.sin(angle);
            surface = formed
                ? {center:[sign*(fitted?.x ?? .276),1.432,.070],axis:[0,lift,forward],right:[0,sign*forward,-sign*lift],
                    size:.065,fitSleeve:true,offset:.003}
                : {center:[sign*.267,1.428,.065],axis:[0,lift,forward],right:[0,sign*forward,-sign*lift],
                    size:.080,fitSleeve:true,offset:.005,anchorStrength:.43};
        }
        let result;
        if (authoredSleeve) {
            result = sleeveEmblemGeometry(armorRoot,authoredSleeve);
        } else if (onSleeve && armor && !guard) {
            const sign = name === 'leftSleeve' ? 1 : -1;
            const skin = top?.getObjectsByProperty('isSkinnedMesh',true)[0];
            const projection = {sign,center:clothSleeve ? .237 : .248,angle:.22,size:.075};
            const patch = createSleeveLayer(skin,sign,{...projection,length:.148,wrap:.178});
            if (patch) {
                mapSleeveEmblem(patch,projection);
                result = {patch,skin};
            }
        } else if (name === 'chest' && appearance.vest) {
            // Поперечная стропа и стык половин нагрудника могут закрывать центр эмблемы.
            const center = [0,1.420,.05];
            const sides = [[.063,1.421,.05],[-.063,1.421,.05]];
            const preferred = appearance.vest.pouches?.includes('plate') ? [center,...sides] : [...sides,center];
            const alternatives = [[0,1.443,.05],[.049,1.439,.05],[-.049,1.439,.05],
                [.054,1.401,.05],[-.054,1.401,.05],[0,1.324,.05],[.054,1.324,.05],[-.054,1.324,.05]];
            const narrow = [[.050,1.397,.05],[-.050,1.397,.05],[0,1.462,.05],[0,1.266,.05]];
            const candidates = [...preferred.map(point=>[point,.054]),...alternatives.map(point=>[point,.046]),
                ...narrow.map(point=>[point,.036])];
            for (const [point,size] of candidates) {
                result = patchGeometry({...mount,center:point,size},sources,true);
                if (result) break;
            }
            result ??= patchGeometry({...mount,center,size:.054},sources);
        } else {
            result = patchGeometry(surface,sources);
        }
        if (!result) continue;
        if (onSleeve) {
            projectStandingSleeve(model,result,name === 'leftSleeve' ? 1 : -1,
                authoredSleeve?.size ?? (guard ? .060 : .075));
        }
        const {patch,skin} = result;
        const material = new MeshStandardMaterial({
            map:textureFor(entry,model.userData.onAppearanceTextureReady), transparent:true,
            alphaTest:.12, depthWrite:false, side:DoubleSide, roughness:.92,
            polygonOffset:true, polygonOffsetFactor:-2, polygonOffsetUnits:-2,
        });
        if (onSleeve) {
            material.customProgramCacheKey = () => 'sleeve-emblem';
            material.onBeforeCompile = shader => {
                shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
                    if (any(lessThan(vMapUv,vec2(0.0))) || any(greaterThan(vMapUv,vec2(1.0)))) discard;
                    #include <map_fragment>
                `);
            };
        }
        if (entry.png || !Object.hasOwn(presets,entry.group)) {
            material.addEventListener('dispose',()=>material.map.dispose());
        }
        const mesh = new SkinnedMesh(patch,material);
        mesh.userData.characterTorsoGearGeometry = true;
        mesh.name = 'emblem_' + name;
        mesh.bind(skin.skeleton,skin.bindMatrix);
        mesh.matrix.copy(skin.matrix);
        mesh.matrixAutoUpdate = false;
        mesh.frustumCulled = false;
        mesh.renderOrder = 3;
        root.add(mesh);
        host ??= top?.parent;
    }
    if (host && root.children.length) {
        host.add(root);
        layouts.set(model,{key:layoutKey,root,vest:emblemVest});
    }
}
