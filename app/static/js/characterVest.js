import {
    BoxGeometry, BufferGeometry, CatmullRomCurve3, DoubleSide, ExtrudeGeometry, Float32BufferAttribute,
    Group, MathUtils, MeshStandardMaterial, SkinnedMesh, Uint16BufferAttribute, Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { addBandolierRound, ribbon, torsoRadii } from './characterBelt.js';
import { backpackFinishColor, backpackMaterial, buildBackpack } from './characterBackpack.js';
import { platePocket, pouch, pouchMountFrame, pouchSizes, roundedMount, shape } from './characterPouches.js';
import { appendBindSurfaceWeights, createBindSurfaceSampler, createHorizontalBindSurfaceSampler } from './characterEmblems.js';

const center = .046;
const layouts = new WeakMap();
const finishes = {
    nylon: [0x4a4b36, .95], pad: [0x555945, .95], tape: [0x333729, .96],
    steel: [0x363a35, .65], marker: [0x976959, .94], wood: [0xa48a66, .87],
    edge: [0x68634b, .94], webbing: [0x585744, .94], brass: [0xa88a56, .52, .22],
    lead: [0x8a776c, .64], shell: [0x763f34, .74],
};

function fitPlateGeometry(geometry, surface) {
    const source = geometry.index ? geometry.toNonIndexed() : geometry;
    const vertices = source.getAttribute('position');
    const positions = [];
    const addTriangle = (a, b, c, subdivisions) => {
        if (subdivisions > 0) {
            const ab = a.clone().lerp(b, .5), bc = b.clone().lerp(c, .5), ca = c.clone().lerp(a, .5);
            addTriangle(a, ab, ca, subdivisions - 1);
            addTriangle(ab, b, bc, subdivisions - 1);
            addTriangle(ca, bc, c, subdivisions - 1);
            addTriangle(ab, bc, ca, subdivisions - 1);
            return;
        }
        for (const point of [a, b, c]) positions.push(...surface(point));
    };
    for (let vertex = 0; vertex < vertices.count; vertex += 3) {
        const [a, b, c] = [0, 1, 2].map(i => new Vector3().fromBufferAttribute(vertices, vertex + i));
        addTriangle(a, b, c, 2);
    }
    source.dispose();
    if (source !== geometry) geometry.dispose();
    const fitted = new BufferGeometry();
    fitted.setAttribute('position', new Float32BufferAttribute(positions, 3));
    fitted.computeVertexNormals();
    return fitted;
}

function loaderMount(add, filled) {
    add('tape', roundedMount(.168, .090, .009));
    for (const x of [-.062, .062]) add('pad', roundedMount(.017, .098, .011, .005), x, 0, .011);
    if (filled) {
        const outline = shape([[-.080,.045],[.077,.045],[.085,.035],[.085,-.043],
            [.062,-.051],[-.060,-.051],[-.085,-.039],[-.085,.038]]);
        const handle = shape([[-.072,.034],[-.032,.034],[-.028,.025],[-.049,-.007],[-.060,-.004],[-.072,.020]]);
        outline.holes.push(handle);
        add('wood', new ExtrudeGeometry(outline, {
            depth: .012, bevelEnabled: true, bevelSegments: 1, bevelSize: .0017, bevelThickness: .002, steps: 1,
        }), 0, 0, .017);
        const groove = new CatmullRomCurve3([
            [-.074,-.012],[-.042,-.032],[.005,-.037],[.046,-.029],[.073,.012],
        ].map(([x, y]) => new Vector3(x, y, .033)));
        add('edge', ribbon(groove.getPoints(14), .013));
    }
    add('pad', new BoxGeometry(.170, .017, .007), 0, -.039, filled ? .033 : .015);
    add('steel', roundedMount(.024, .018, .005, .004), .025, -.038, filled ? .037 : .019);
}

function vestBandolier(insert, ammo, surface, frontPlate) {
    const gapAt = x => {
        const side = Math.abs(x);
        const straps = .007 + .018 * MathUtils.smoothstep(side, .086, .136);
        const plate = frontPlate ? .040 * (1 - MathUtils.smoothstep(side, .115, .150)) : 0;
        return Math.max(straps, plate);
    };
    const point = (x, y) => surface(x, y, 1, gapAt(x));
    const yawAt = (x, y) => Math.atan2(point(x - .004, y).z - point(x + .004, y).z, .008);
    const capacity = 17;
    const rowCount = Math.max(1, Math.ceil(ammo.length / capacity));
    for (let row = 0; row < rowCount; row++) {
        const y = 1.418 - row * .066;
        const strap = ribbon(Array.from({length: 25}, (_, i) => point((i - 12) * .0125, y)), .030);
        const vertices = strap.getAttribute('position');
        for (let i = 0; i < vertices.count; i++) {
            vertices.setZ(i, point(vertices.getX(i), vertices.getY(i)).z);
        }
        strap.computeVertexNormals();
        insert('nylon', strap);

        for (const x of [-.140, .140]) {
            const tab = point(x, y);
            insert('tape', roundedMount(.025, .040, .003, .003)
                .rotateY(yawAt(x, y)).translate(tab.x, tab.y, tab.z), y);
        }
        const cartridges = ammo.slice(row * capacity, (row + 1) * capacity);
        cartridges.forEach((kind, index) => {
            const x = (index - (cartridges.length - 1) / 2) * .0156;
            const origin = point(x, y);
            origin.y -= .015;
            origin.z += .008;
            addBandolierRound((finish, geometry) => insert(finish, geometry, y), kind, origin, yawAt(x, y));
        });
    }
}

function vestMaterial(finish) {
    const [color, roughness, metalness = 0] = finishes[finish];
    return new MeshStandardMaterial({ color, roughness, metalness, side: DoubleSide });
}

function buildMeshes(parent, pieces, skin, materialFor = vestMaterial, prefix = 'vest') {
    for (const [finish, parts] of pieces) {
        const geometry = mergeGeometries(parts);
        parts.forEach(part => part.dispose());
        const mesh = new SkinnedMesh(geometry, materialFor(finish));
        mesh.name = prefix + '_' + finish;
        mesh.castShadow = skin.castShadow;
        mesh.receiveShadow = skin.receiveShadow;
        mesh.userData.characterTorsoGearGeometry = true;
        // Как у тела: тень обновляется по shadowPoseRevision, а не от дыхания каждый кадр.
        mesh.userData.staticIdleShadow = true;
        mesh.bind(skin.skeleton, skin.bindMatrix);
        mesh.matrix.copy(skin.matrix);
        mesh.matrixAutoUpdate = false;
        mesh.frustumCulled = false;
        parent.add(mesh);
    }
}

function clearTorsoGear(model) {
    const entry = layouts.get(model);
    if (!entry) return;
    entry.removeFromParent();
    entry.traverse(mesh => {
        if (!mesh.isMesh) return;
        mesh.geometry.dispose();
        mesh.material.dispose();
    });
    layouts.delete(model);
}

export function tintCharacterBackpack(model, shade) {
    const pack = layouts.get(model)?.getObjectByName('equipment_backpack');
    if (!pack) return;
    for (const mesh of pack.children) {
        if (mesh.userData.characterDetailLod) continue;
        const finish = mesh.name.slice('backpack_'.length);
        const { material } = mesh;
        material.color.copy(backpackFinishColor(finish, shade, model.userData.outputColorSpace));
        material.userData.darkBaseColor?.copy(material.color);
    }
}

export function characterTorsoGearGroups(model) {
    return layouts.get(model)?.children || [];
}

export function applyCharacterTorsoGear(model, appearance, pose, backpack) {
    clearTorsoGear(model);
    const vest = appearance.vest;
    const skin = model.getObjectByName('base');
    if ((!vest && !backpack) || !skin?.isSkinnedMesh) return;
    const jointNames = ['Hips', 'Abdomen', 'Chest'];
    const [hips, abdomen, chest] = jointNames.map(name => skin.skeleton.bones.findIndex(bone => bone.name === name));
    if (Math.min(hips, abdomen, chest) < 0) return;
    const root = new Group();
    root.name = 'equipment_torso_gear';
    skin.parent.add(root);
    layouts.set(model, root);

    const pieces = new Map();
    const torsoWeights = (y, anchor, indices, weights) => {
        const waistBlend = MathUtils.clamp((y - 1.01) / .21, 0, 1);
        const chestBlend = MathUtils.clamp((y - 1.22) / .19, 0, 1);
        const torso = 1 - anchor;
        indices.push(hips, abdomen, chest, 0);
        weights.push((1 - waistBlend) * torso, (waistBlend - chestBlend) * torso, chestBlend * torso + anchor, 0);
    };
    const insert = (finish, geometry, rigidHeight, batch = pieces, chestAttached = false, contacts) => {
        const position = geometry.getAttribute('position');
        const strapBlend = geometry.getAttribute('backpackChestBlend');
        const indices = [], weights = [];
        const uvs = [];
        const bound = geometry.hasAttribute('skinIndex');
        // Все вершины подсумка получают веса одной точки крепления на стропе.
        const mountJoints = [], mountWeights = [];
        if (contacts?.face) appendBindSurfaceWeights(contacts, mountJoints, mountWeights);
        for (let i = 0; i < position.count; i++) {
            if (mountJoints.length) {
                indices.push(...mountJoints);
                weights.push(...mountWeights);
            } else if (contacts?.[i]) appendBindSurfaceWeights(contacts[i], indices, weights);
            else if (!bound) torsoWeights(rigidHeight ?? position.getY(i),chestAttached ? 1 : (strapBlend?.getX(i) ?? 0),indices,weights);
            uvs.push(position.getX(i), position.getY(i));
        }
        if (!bound) {
            geometry.setAttribute('skinIndex', new Uint16BufferAttribute(indices, 4));
            geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
        }
        if (strapBlend) geometry.deleteAttribute('backpackChestBlend');
        if (!geometry.hasAttribute('uv')) geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
        const list = batch.get(finish) || [];
        list.push(geometry.index ? geometry.toNonIndexed() : geometry);
        if (geometry.index) geometry.dispose();
        batch.set(finish, list);
    };
    const fabric = model.getObjectByName('top_'+appearance.top)?.getObjectsByProperty('isSkinnedMesh',true) ?? [];
    const armorRoot = model.getObjectByName('equipment_armor');
    const armor = armorRoot?.children ?? [];
    const frame = armorRoot?.userData.backpackFrame;
    const surfaces = [...fabric,...armor];
    const guardian = appearance.gear.includes('armor_guardian');
    const cupola = appearance.gear.includes('armor_cupola');
    const pshn = appearance.gear.includes('armor_pshn');
    const strapReach = guardian || pshn ? .026 : .012;
    const fitBackpack = (harness = [], backLayers = []) => {
        if (!backpack) return null;
        const pack = new Group();
        pack.name = 'equipment_backpack';
        root.add(pack);
        const backpackPieces = new Map();
        const layers = [...surfaces, ...harness];
        const horizontal = frame ? null : createHorizontalBindSurfaceSampler(layers);
        const backSurface = cupola ? createHorizontalBindSurfaceSampler([...surfaces,...backLayers]) : null;
        const shoulders = new Map();
        const shoulder = (x, angle) => {
            const normal = [0, Math.sin(angle), Math.cos(angle)];
            if (!shoulders.has(angle)) {
                shoulders.set(angle, createBindSurfaceSampler(layers, [0,1.412,center], normal, [1,0,0], .21));
            }
            const hit = shoulders.get(angle)(x, 0);
            if (!hit || hit.point.y > 1.57) return null;
            return {hit, point:hit.point.clone().addScaledVector(new Vector3(...normal), pshn && vest ? .011 : .006)};
        };
        const chestSurface = (x, y) => {
            const hit = horizontal(x, y, center, 0, 1);
            if (!hit) return null;
            const z = Math.max(hit.point.z, ...[-strapReach,strapReach].map(delta =>
                (horizontal(x,y+delta,center,0,1)?.point.z ?? hit.point.z) - .004));
            return {hit, point:new Vector3(x,y,z + (vest ? .012 : .008))};
        };
        const attachment = buildBackpack(
            (finish, geometry) => insert(finish, geometry, undefined, backpackPieces, true),
            (finish, geometry, height, contacts) => insert(finish, geometry, height, backpackPieces, false, contacts),
            appearance, pose, backpack, {frame, shoulder, chest:chestSurface,
                back:backSurface && ((x,y)=>backSurface(x,y,center,0,-1)?.point.z)});
        buildMeshes(pack, backpackPieces, skin,
            finish => backpackMaterial(finish, appearance.backpackColor, model.userData.outputColorSpace), 'backpack');
        return attachment;
    };
    if (!vest) {
        fitBackpack();
        return;
    }
    const waist = appearance.belt ? 1.143 : 1.105;
    const bandolier = appearance.belt?.ammo;
    const sampleTorso = createHorizontalBindSurfaceSampler(surfaces);
    const frontSamples = new Map();
    const frontHit = (x,y,face) => {
        const key = [x,y,face].join('/');
        if (!frontSamples.has(key)) {
            let hit = sampleTorso(x,y,center,0,face);
            if (guardian || pshn) for (const offset of [-strapReach,strapReach]) {
                // Стропа переходит через ступеньку между жёсткими рядами плит.
                const adjacent = sampleTorso(x,y+offset,center,0,face);
                if (adjacent && (!hit || face*(adjacent.point.z-hit.point.z) > .004)) hit = adjacent;
            }
            frontSamples.set(key,hit);
        }
        return frontSamples.get(key);
    };
    const crown = createBindSurfaceSampler(guardian ? surfaces : fabric,[0,1.440,center],[0,1,0],[1,0,0]);
    const radialHit = (angle,y) => sampleTorso(0,y,center,Math.sin(angle),Math.cos(angle));
    const point = (angle, y, gap = 0) => {
        const x = Math.sin(angle), z = Math.cos(angle);
        const hit = radialHit(angle,y);
        if (hit) return hit.point.clone().add(new Vector3(x,0,z).multiplyScalar(.004+gap));
        const [width,depth] = torsoRadii(appearance.top,y);
        return new Vector3((width+gap)*x,y,center+(depth+gap)*z);
    };
    const surface = (x, y, side = 1, gap = 0) => {
        const hit = frontHit(x,y,side);
        const [width,depth] = torsoRadii(appearance.top,y);
        const z = hit?.point.z ?? center+side*depth*Math.sqrt(Math.max(0,1-(x/width)**2));
        return new Vector3(x,y,z+side*(.004+gap));
    };
    const mount = (origin, yaw = 0, tilt = 0, scale = 1, chestAttached = false, contact) => (finish, geometry, x = 0, y = 0, z = 0) => {
        geometry.translate(x, y, z).scale(scale, scale, scale).rotateX(tilt).rotateY(yaw)
            .translate(origin.x, origin.y, origin.z);
        insert(finish, geometry, origin.y, pieces, chestAttached, contact);
    };

    const strapGrid = (rows,columns,vertex) => {
        const positions = [], triangles = [], joints = [], weights = [];
        for (let row=0;row<rows;row++) for (let column=0;column<columns;column++) {
            const {point,hit} = vertex(row,column);
            positions.push(...point);
            if (hit) appendBindSurfaceWeights(hit,joints,weights);
            else torsoWeights(point.y,0,joints,weights);
            if (row && column) {
                const d = row*columns+column, a = d-columns-1;
                triangles.push(a,a+columns,a+1,a+1,a+columns,d);
            }
        }
        const geometry = new BufferGeometry();
        geometry.setAttribute('position',new Float32BufferAttribute(positions,3));
        geometry.setAttribute('skinIndex',new Uint16BufferAttribute(joints,4));
        geometry.setAttribute('skinWeight',new Float32BufferAttribute(weights,4));
        geometry.setIndex(triangles);
        geometry.computeVertexNormals();
        return geometry;
    };

    const waistRadius = new Map();
    const waistPoint = (angle,y,gap) => {
        const x = Math.sin(angle), z = Math.cos(angle);
        if (!waistRadius.has(angle)) {
            let radius = 0;
            for (const shift of [-.030,0,.030]) for (const height of [-.048,-.024,0,.025,.050]) {
                const support = point(angle+shift,waist+height);
                radius = Math.max(radius,Math.hypot(support.x,support.z-center)-Math.abs(shift)*.10);
            }
            waistRadius.set(angle,radius);
        }
        const radius = waistRadius.get(angle)+gap;
        return new Vector3(x*radius,y,center+z*radius);
    };
    // Широкая стропа огибает карман или край плиты в месте контакта и возвращается на ткань по сторонам.
    const wrap = (bottom,top,gap) => strapGrid(49,5,(row,column) => {
        const angle = row*Math.PI/24, y = MathUtils.lerp(bottom,top,column/4);
        return {point:waistPoint(angle,y,gap),hit:radialHit(angle,y)};
    });
    const waistStrap = wrap(waist - .052, waist + .053, .005);
    const strapSurface = createHorizontalBindSurfaceSampler([{geometry: waistStrap}]);
    const strapHit = (angle, y) => strapSurface(0,y,center,Math.sin(angle),Math.cos(angle));
    insert('pad', waistStrap);
    for (const y of [waist - .040, waist + .033]) insert('tape', wrap(y, y + .010, .008));
    const buckleHit = strapHit(0,waist);
    const buckle = mount(buckleHit?.point ?? waistPoint(0,waist,.005),0,0,1,false,buckleHit);
    buckle('steel', roundedMount(.058, .031, .008, .005));
    buckle('tape', new BoxGeometry(.013, .031, .010), 0, 0, .005);

    for (const side of [-1, 1]) {
        for (const face of [-1, 1]) {
            const fittedRibbon = (points,width,overShoulder = false) => strapGrid(points.length,5,(row,column) => {
                const {x,y,z} = points[row];
                const across = x+(column/4-.5)*width;
                const atCrown = overShoulder && row === points.length-1;
                const hit = atCrown ? crown(across,0) : frontHit(across,y,face);
                const curve = atCrown ? 0 : surface(across,y,face).z-surface(x,y,face).z;
                return {hit,point:new Vector3(across,atCrown && hit ? hit.point.y+.009 : y,
                    z+curve)};
            });
            const shoulderX = side*.133;
            const shoulderY = (crown(shoulderX,0)?.point.y ?? 1.508)+.010;
            const yStart = 1.293;
            const yEnd = shoulderY-.020;
            const paddingGap = pose === 'sitting' && face > 0 ? .022 : .013;
            const paddingPath = Array.from({length:21},(_,i) => {
                const t = i/21;
                return surface(side*(.127+.018*Math.sin(Math.PI*t)),MathUtils.lerp(yStart,yEnd,t),face,paddingGap);
            });
            paddingPath.push(new Vector3(shoulderX,shoulderY,center));
            insert('nylon',fittedRibbon(paddingPath,.070,true));
            const tape = Array.from({length:13},(_,i) => {
                const t = i/12;
                const x = MathUtils.lerp(side*.127,side*.150,t);
                const y = MathUtils.lerp(yStart,waist+.026,t);
                const clearance = face < 0 && pose === 'prone' ? .022 : .009;
                const support = surface(x,y,face,clearance);
                const belt = waistPoint(side*(face > 0 ? .72 : Math.PI-.72),y,.010);
                support.z = MathUtils.lerp(support.z,belt.z,MathUtils.smoothstep(t,.6,1));
                return support;
            });
            insert('tape',fittedRibbon(tape,.031));
            for (const y of [1.325, 1.367, 1.414, 1.457]) {
                insert('tape',strapGrid(7,2,(row,column) => {
                    const x = side*(.133+(y-1.32)*.13)+(row/6-.5)*.058;
                    const height = y+(column-.5)*.014;
                    return {point:surface(x,height,face,paddingGap+.003),hit:frontHit(x,height,face)};
                }));
            }
        }
    }
    for (const face of [-1, 1]) {
        if (face > 0 && bandolier) continue;
        insert('tape',strapGrid(21,3,(row,column) => {
            const x = (row/20-.5)*.270, y = 1.365+(column-1)*.012;
            return {point:surface(x,y,face,.014),hit:frontHit(x,y,face)};
        }));
        if (face > 0) mount(surface(0, 1.365, face, .018))('steel', roundedMount(.040, .025, .007, .005));
    }

    const plates = Math.min(2, vest.pouches.filter(kind => kind === 'plate').length);
    const plateSurfaces = [];
    for (let index = 0; index < plates; index++) {
        const face = index === 0 ? 1 : -1;
        const bow = x => .021 * (x / .125) ** 2;
        const rows = Array.from({length: 7}, (_, row) => {
            const height = 1.352 + (row - 3) * .040;
            return Math.max(...Array.from({length: 13}, (_, column) => {
                const x = (column - 6) * .020;
                return face * surface(x, height, face, .004).z + bow(x);
            }));
        });
        const low = Math.max(...rows.slice(0, 3));
        const high = Math.max(...rows.slice(4));
        const bulge = Math.max(0, ...rows.slice(1, -1).map((depth, index) => {
            const up = (index + 1) / 6;
            return (depth - MathUtils.lerp(low, high, up)) / (4 * up * (1 - up));
        }));
        const fit = ({x, y, z}) => {
            const up = MathUtils.clamp(y / .24 + .5, 0, 1);
            const depth = MathUtils.lerp(low, high, up) - bow(x) + bulge * 4 * up * (1 - up);
            return [face * x, 1.352 + y, face * (depth + z)];
        };
        platePocket((finish, geometry, x = 0, y = 0, z = 0) => {
            geometry.translate(x, y, z);
            const panel = fitPlateGeometry(geometry, fit);
            insert(finish, panel, undefined, pieces, true);
            plateSurfaces.push({geometry: panel});
        });
    }
    const pouches = vest.pouches.filter(kind => kind !== 'plate');
    const angles = frame ? [.45,-.45,1.37,-1.37,.91,-.91,1.86,-1.86]
        : [.48,-.48,2.61,-2.61,.99,-.99,2.09,-2.09,3.14,0];
    const rows = Math.max(1, Math.ceil(pouches.length / angles.length));
    const scale = rows > 2 ? .73 : .94;
    const upperSurface = rows > 1 && plates ? createHorizontalBindSurfaceSampler([...surfaces,...plateSurfaces]) : sampleTorso;
    pouches.forEach((kind, index) => {
        const row = Math.floor(index / angles.length);
        const yaw = angles[index % angles.length];
        const y = waist - .012 + row * Math.min(.101, .26 / rows);
        const front = Math.cos(yaw) > .2;
        const [, height] = pouchSizes[kind];
        const pivot = height * .32;
        const mountY = y + pivot * scale;
        const contactAt = angle => row === 0 ? strapHit(angle,mountY)
            : upperSurface(0,mountY,center,Math.sin(angle),Math.cos(angle));
        const frame = pouchMountFrame(angle => contactAt(angle)?.point ?? point(angle,mountY), yaw);
        const tilt = pose === 'sitting' && row === 0 && front ? -.18 : 0;
        const attachment = mount(frame.origin,frame.yaw,tilt,scale,false,contactAt(yaw));
        pouch((finish, geometry, x = 0, localY = 0, z = 0) =>
            attachment(finish, geometry, x, localY - pivot, z), kind);
    });
    const harnessFinishes = pshn ? ['nylon','tape'] : ['nylon'];
    const harness = harnessFinishes.flatMap(finish=>(pieces.get(finish) || []).map(geometry=>({geometry})));
    const backLayers = cupola && backpack ? [...pieces.values()].flatMap(batch=>batch.map(geometry=>({geometry}))) : [];
    const backpackSide = fitBackpack(harness,backLayers);
    if (vest.loader) {
        const yaw = bandolier ? Math.PI : plates ? .7 : .36;
        const onPlate = bandolier ? plates > 1 : plates > 0;
        const height = bandolier ? 1.354 : 1.387;
        const gap = onPlate ? .038 : bandolier ? .015 : .021;
        const attachment = bandolier && backpackSide
            ? mount(backpackSide.position, Math.PI / 2, 0, backpackSide.scale, true)
            : mount(point(yaw, height, gap), yaw, 0, .92, onPlate);
        loaderMount(attachment, vest.loader === 'filled');
    }

    const lining = new Group();
    lining.name = 'equipment_vest_harness';
    root.add(lining);
    buildMeshes(lining, pieces, skin);
    if (bandolier) {
        const rounds = new Group();
        rounds.name = 'equipment_bandolier';
        lining.add(rounds);
        const roundPieces = new Map();
        vestBandolier((finish, geometry, height) => insert(finish, geometry, height, roundPieces, plates > 0),
            bandolier, surface, plates > 0);
        buildMeshes(rounds, roundPieces, skin);
    }
}
