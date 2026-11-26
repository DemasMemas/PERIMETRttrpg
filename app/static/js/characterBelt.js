import {
    Box3, BoxGeometry, BufferGeometry, CatmullRomCurve3, CylinderGeometry, DoubleSide, Float32BufferAttribute,
    Group, InstancedMesh, LatheGeometry, Matrix4, Mesh, MeshStandardMaterial, Quaternion, TubeGeometry, Vector2, Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { platePocket, pouch, pouchMountFrame, pouchSizes } from './characterPouches.js';
import { createGrenadeModel } from './characterGrenades.js';
import { createHorizontalBindSurfaceSampler } from './characterEmblems.js';

const finish = {
    webbing: new MeshStandardMaterial({ color: 0x585744, roughness: .94, side: DoubleSide }),
    canvas: new MeshStandardMaterial({ color: 0x66664c, roughness: .9 }),
    leather: new MeshStandardMaterial({ color: 0x594938, roughness: .86 }),
    rib: new MeshStandardMaterial({ color: 0x393a32, roughness: .86 }),
    steel: new MeshStandardMaterial({ color: 0x737775, roughness: .54, metalness: .2 }),
    olive: new MeshStandardMaterial({ color: 0x676840, roughness: .79 }),
    brass: new MeshStandardMaterial({ color: 0xa88a56, roughness: .52, metalness: .22 }),
    lead: new MeshStandardMaterial({ color: 0x8a776c, roughness: .64 }),
    shell: new MeshStandardMaterial({ color: 0x763f34, roughness: .74 }),
    pale: new MeshStandardMaterial({ color: 0xafc3bf, roughness: .64 }),
    label: new MeshStandardMaterial({ color: 0xc5c4ac, roughness: .83 }),
    yellow: new MeshStandardMaterial({ color: 0x9b893a, roughness: .78 }),
    green: new MeshStandardMaterial({ color: 0x5f7950, roughness: .78 }),
    rope: new MeshStandardMaterial({ color: 0x878068, roughness: 1 }),
    nylon: new MeshStandardMaterial({ color: 0x4a4b36, roughness: .95 }),
    pad: new MeshStandardMaterial({ color: 0x555945, roughness: .95 }),
    tape: new MeshStandardMaterial({ color: 0x333729, roughness: .96 }),
    marker: new MeshStandardMaterial({ color: 0x976959, roughness: .94 }),
};
const templates = new Map();
const layouts = new WeakMap();
const waist = 1.052;
const beltCenter = .046;
// Пояс лежит на нижней части куртки. Её контур шире профиля корпуса.
const beltFit = {
    gorka: [.223, .150, .056],
    leather_coat: [.231, .161, .046],
    trench_coat: [.231, .161, .046],
};
const torsoProfile = {
    sweater: [[1.04,.230,.151],[1.12,.222,.140],[1.22,.241,.157],[1.36,.269,.165],
        [1.445,.261,.148],[1.485,.209,.126],[1.518,.095,.082]],
    gorka: [[.974,.230,.150],[1.12,.185,.110],[1.22,.210,.123],[1.36,.247,.139],
        [1.445,.240,.127],[1.485,.196,.111],[1.518,.097,.082]],
    leather_coat: [[1.04,.222,.148],[1.12,.198,.118],[1.22,.213,.133],[1.36,.254,.149],
        [1.445,.244,.131],[1.485,.207,.118],[1.518,.102,.088]],
    trench_coat: [[1.04,.222,.148],[1.12,.191,.118],[1.22,.213,.133],[1.36,.247,.149],
        [1.445,.244,.131],[1.485,.207,.118],[1.518,.102,.088]],
};
// Передние точки над коленями оставляем последними, после боковых и задних.
const mountAngles = [3, -3, 5, -5, 7, -7, 9, -9, 10, 4, -4, 6, -6, 8, -8, 2, -2, 1, -1]
    .map(slot => slot * Math.PI / 10);
const mountWidths = {
    dressing: .067, grenade: .085, detector: .060, radio: .060,
    tool: .043, artifact: .060, rope: .105, syringe_green: .027, syringe_yellow: .027,
    holster_empty: .092, holster_filled: .092, sheath_empty: .052, sheath_filled: .061,
};
const chestSlotsPerRow = 25;
const zeroRotation = new Quaternion();
const oneScale = new Vector3(1, 1, 1);
const xAxis = new Vector3(1, 0, 0);
const yAxis = new Vector3(0, 1, 0);

export function torsoRadii(top, height) {
    const profile = torsoProfile[top];
    const end = profile.findIndex(([y]) => y >= height);
    if (end < 1) return (end === 0 ? profile[0] : profile.at(-1)).slice(1);
    const [y0, x0, z0] = profile[end - 1];
    const [y1, x1, z1] = profile[end];
    const blend = (height - y0) / (y1 - y0);
    return [x0 + (x1 - x0) * blend, z0 + (z1 - z0) * blend];
}

function ringPath(radiusX, radiusZ, height, segments = 36) {
    return Array.from({ length: segments + 1 }, (_, i) => {
        const angle = i * Math.PI * 2 / segments;
        return new Vector3(Math.sin(angle) * radiusX, height, beltCenter + Math.cos(angle) * radiusZ);
    });
}

export function ribbon(points, width, shoulder = false) {
    const geometry = new BufferGeometry();
    const vertices = [], indices = [];
    points.forEach(({ x, y, z }, i) => {
        const j = i * 2;
        if (shoulder) vertices.push(x - width / 2, y, z, x + width / 2, y, z);
        else vertices.push(x, y - width / 2, z, x, y + width / 2, z);
        if (i) indices.push(j - 2, j, j - 1, j - 1, j, j + 1);
    });
    geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
}

function modelParts(kind) {
    if (templates.has(kind)) return templates.get(kind);
    const pieces = new Map();
    const add = (surface, geometry, x = 0, y = 0, z = 0) => {
        geometry.translate(x, y, z);
        const flat = geometry.index ? geometry.toNonIndexed() : geometry;
        if (flat !== geometry) geometry.dispose();
        const group = pieces.get(surface) || [];
        group.push(flat);
        pieces.set(surface, group);
    };
    const box = (surface, x, y, z, w, h, d) => add(surface, new BoxGeometry(w, h, d), x, y, z);
    const cylinder = (surface, x, y, z, top, bottom, length, sides = 10) =>
        add(surface, new CylinderGeometry(top, bottom, length, sides), x, y, z);
    const curve = (surface, points, radius, closed = false, count = 16, sides = 5) => {
        const path = new CatmullRomCurve3(points.map(point => new Vector3(...point)), closed);
        add(surface, new TubeGeometry(path, count, radius, sides, closed));
    };
    const buckle = (x, y, z, width = .065, height = .035) => {
        for (const offset of [-1, 1]) {
            box('steel', x, y + offset * height * .45, z, width, .006, .009);
            box('steel', x + offset * width * .45, y, z, .006, height, .009);
        }
        box('rib', x, y, z + .004, .006, height, .008);
    };
    const sleeve = (surface, width, length, depth, drop = 0) => {
        box(surface, 0, drop - length * .5, .004, width, length, depth);
        box('canvas', 0, drop + .003, -.01, width * .72, .040, .014);
    };
    if (kind === 'buckle') {
        buckle(0, 0, 0);
    } else if (kind === 'belt_keeper') {
        box('webbing', 0, -.010, .008, .024, .049, .028);
    } else if (kind === 'headgear_clip') {
        box('webbing', 0, .002, -.003, .038, .055, .017);
        box('steel', 0, -.008, .008, .043, .010, .013);
    } else if (kind.startsWith('pouch_')) {
        const type = kind.slice('pouch_'.length);
        const panel = type === 'plate';
        const scale = panel ? .55 : 1;
        const height = panel ? .222 : pouchSizes[type][1];
        const hang = (surface, geometry, x = 0, y = 0, z = 0) =>
            add(surface, geometry.scale(scale, scale, scale), x * scale, (y - height / 2) * scale + .017, z * scale);
        if (panel) platePocket(hang);
        else pouch(hang, type);
    } else if (kind === 'dressing') {
        const w = .062, h = .075, d = .039;
        sleeve('canvas', w, h, d, .016);
        box('webbing', 0, -.006, d * .52, w * 1.04, .040, .013);
        box('rib', 0, -.035, d * .64, .023, .035, .010);
        box('steel', 0, -.024, d * .70, .011, .008, .004);
        for (const side of [-1, 1]) box('webbing', side * w * .44, -.063, d * .51, .007, h * .60, .010);
    } else if (kind.startsWith('sheath')) {
        const width = .049;
        sleeve('leather', width, .157, .027, .012);
        box('rib', 0, .012, .008, width * 1.09, .018, .035);
        box('leather', 0, -.15, .006, .035, .017, .028);
        box('steel', .017, -.118, .023, .005, .005, .004);
        if (kind === 'sheath_filled') {
            box('steel', 0, .026, .008, .064, .008, .026);
            cylinder('rib', 0, .063, .008, .015, .013, .071, 8);
            box('steel', 0, .104, .008, .025, .010, .024);
        }
    } else if (kind.startsWith('holster')) {
        sleeve('leather', .075, .132, .044, .015);
        box('rib', -.010, .013, .012, .083, .016, .050);
        box('leather', .021, -.070, .014, .042, .094, .042);
        box('steel', .026, -.040, .038, .011, .011, .005);
        if (kind === 'holster_filled') {
            box('steel', .002, .039, .012, .063, .038, .028);
            add('rib', new BoxGeometry(.035, .065, .028).rotateZ(-.40), -.036, .048, .013);
        }
    } else if (kind === 'syringe_green' || kind === 'syringe_yellow') {
        const accent = kind === 'syringe_green' ? 'green' : 'yellow';
        cylinder('pale', 0, -.045, 0, .0105, .0105, .091);
        cylinder(accent, 0, .005, 0, .012, .012, .050);
        cylinder(accent, 0, -.093, 0, .012, .012, .014);
        box(accent, 0, .002, .012, .011, .035, .005);
        box('label', 0, -.042, .010, .013, .035, .003);
        box('rib', 0, -.041, .012, .007, .004, .002);
        box('webbing', 0, -.065, .006, .024, .012, .018);
    } else if (kind === 'detector' || kind === 'radio' || kind === 'tool' || kind === 'artifact') {
        if (kind === 'tool') {
            sleeve('canvas', .039, .115, .030, .018);
            box('steel', 0, .031, .007, .020, .038, .017);
        } else {
            sleeve(kind === 'radio' ? 'steel' : 'olive', .060, .088, .034, .016);
            box('rib', 0, -.006, .024, .048, .022, .008);
            if (kind === 'radio') {
                cylinder('rib', -.014, .043, .004, .003, .004, .064, 8);
                for (let i = 0; i < 3; i++) box('rib', 0, -.032 - .008 * i, .022, .034, .003, .004);
            } else {
                box('pale', 0, -.006, .029, .034, .013, .004);
                box('steel', 0, -.039, .022, .013, .010, .006);
            }
        }
    } else if (kind === 'rope') {
        for (let i = 0; i < 3; i++) {
            const z = i * .011;
            curve('rope', [[-.038, -.008, z], [-.049, -.070, z], [-.018, -.127, z],
                [.029, -.121, z], [.045, -.061, z], [.028, -.016, z]], .007, true, 22);
        }
        box('leather', 0, -.012, .010, .089, .023, .052);
        curve('rope', [[.024, -.052, .034], [.055, -.09, .043], [.038, -.147, .021]], .007);
    } else if (kind === 'tie') {
        curve('rib', [[0, 0, 0], [-.016, -.022, 0], [-.023, -.068, 0],
            [.004, -.082, 0], [.020, -.048, 0], [.008, -.008, 0]], .0018, true, 12, 4);
        box('rib', 0, -.003, 0, .008, .010, .006);
    } else {
        const [radius, total, casing] = {
            pistol: [.0046, .033, .025], rifle: [.0048, .064, .043],
            intermediate: [.0042, .049, .033], shell: [.0063, .053, .011],
        }[kind];
        const shotgun = kind === 'shell';
        cylinder('brass', 0, casing / 2, 0, radius * .96, radius, casing, 8);
        cylinder(shotgun ? 'shell' : 'lead', 0, (total + casing) / 2, 0,
            shotgun ? radius : radius * .31, radius * (shotgun ? 1 : .76), total - casing, 8);
        cylinder('brass', 0, .002, 0, radius * 1.09, radius * 1.09, .004, 8);
        box('webbing', 0, total * .29, .002, radius * 2.35, .015, radius * 2.15);
    }
    const result = [...pieces].map(([surface, geometries]) => {
        const geometry = mergeGeometries(geometries);
        geometry.userData.characterEquipmentShared = true;
        geometries.forEach(part => part.dispose());
        return { geometry, surface };
    });
    templates.set(kind, result);
    return result;
}

export function createLooseBeltItem(kind) {
    if (kind === 'grenade') return createGrenadeModel('rgd5');
    const model = new Group();
    const template = modelParts(kind === 'pouch' ? 'pouch_utility' : kind);
    for (const { geometry, surface } of template) model.add(new Mesh(geometry, finish[surface].clone()));
    return model;
}

export function addBandolierRound(add, kind, position, yaw) {
    for (const { geometry, surface } of modelParts(kind)) {
        add(surface, geometry.clone().rotateY(yaw).translate(position.x, position.y, position.z));
    }
}

function modelAnchor(skin, boneName, name) {
    const { bones, boneInverses } = skin.skeleton;
    const index = bones.findIndex(bone => bone.name === boneName);
    if (index < 0) return null;
    const anchor = new Group();
    anchor.name = name;
    anchor.matrix.copy(boneInverses[index]).multiply(skin.bindMatrix);
    anchor.matrixAutoUpdate = false;
    bones[index].add(anchor);
    return anchor;
}

function clearLayout(model) {
    for (const group of layouts.get(model) || []) {
        group.removeFromParent();
        group.traverse(part => {
            if (!part.isMesh) return;
            if (!part.geometry.userData.characterEquipmentShared && !part.userData.beltSourcePart) part.geometry.dispose();
            part.material.dispose();
            if (part.isInstancedMesh) part.dispose();
        });
    }
    layouts.delete(model);
}

function attachMeshes(anchor, placements) {
    for (const [kind, matrices] of placements) {
        for (const { geometry, surface } of modelParts(kind)) {
            const material = finish[surface].clone();
            const piece = matrices.length === 1 ? new Mesh(geometry, material)
                : new InstancedMesh(geometry, material, matrices.length);
            piece.name = kind;
            if (piece.isInstancedMesh) {
                piece.userData.cacheInstanceBindings = true;
                matrices.forEach((matrix, i) => piece.setMatrixAt(i, matrix));
            } else {
                piece.matrix.copy(matrices[0]);
                piece.matrixAutoUpdate = false;
            }
            piece.castShadow = true;
            piece.receiveShadow = true;
            anchor.add(piece);
        }
    }
}

function addPlacement(placements, kind, position, angle = 0, tilt = 0) {
    const matrices = placements.get(kind) || [];
    const rotation = angle || tilt ? new Quaternion().setFromAxisAngle(yAxis, angle) : zeroRotation;
    if (tilt) rotation.multiply(new Quaternion().setFromAxisAngle(xAxis, tilt));
    matrices.push(new Matrix4().compose(position, rotation, oneScale));
    placements.set(kind, matrices);
}

function attachExisting(model, anchor, name, point, angle, clip = null, tilt = 0) {
    const asset = model.getObjectByName(name);
    if (!asset) return;
    const sources = [];
    const bounds = new Box3();
    asset.traverse(part => {
        if (!part.isSkinnedMesh) return;
        // На поясе ремешки противогаза собраны у корпуса. Открытая
        // головная привязь из модели надетой маски здесь не используется.
        if (clip && part.material.name === 'gasmask_strap') return;
        if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
        bounds.union(part.geometry.boundingBox);
        sources.push(part);
    });
    if (!sources.length) return;
    const offset = bounds.getCenter(new Vector3());
    offset.y = bounds.max.y;
    if (clip) {
        // При наклоне ближняя к поясу точка оказывается на задней верхней
        // части корпуса. Она и становится точкой подвеса.
        const vertex = new Vector3(), rotated = new Vector3();
        let best = Infinity;
        for (const source of sources) {
            const positions = source.geometry.getAttribute('position');
            for (let i = 0; i < positions.count; i++) {
                vertex.fromBufferAttribute(positions, i);
                rotated.copy(vertex).applyAxisAngle(xAxis, tilt);
                const cost = rotated.z + Math.abs(vertex.x) * .15;
                if (cost >= best) continue;
                best = cost;
                offset.copy(vertex);
            }
        }
    }
    const hanging = new Group();
    hanging.name = 'belt_' + name;
    hanging.position.copy(point);
    hanging.rotation.set(tilt, angle, 0, 'YXZ');
    for (const source of sources) {
        const part = new Mesh(source.geometry, source.material.clone());
        part.position.copy(offset).negate();
        part.userData.beltSourcePart = true;
        part.castShadow = source.castShadow;
        part.receiveShadow = true;
        hanging.add(part);
    }
    anchor.add(hanging);
    if (clip) {
        const start = clip.clone().sub(point).applyQuaternion(hanging.quaternion.clone().invert());
        const strap = new Mesh(ribbon([start, start.clone().multiplyScalar(.52).add(new Vector3(0, -.004, 0)),
            new Vector3()], .025, true), finish.webbing.clone());
        strap.name = 'headgear_hanging_strap';
        strap.castShadow = true;
        strap.receiveShadow = true;
        hanging.add(strap);
    }
}

export function applyCharacterBelt(model, appearance, devices, pose) {
    clearLayout(model);
    const belt = appearance.belt;
    if (!belt) return;
    const skin = model.getObjectByName('base');
    if (!skin?.skeleton?.boneInverses) return;
    const armor = model.getObjectByName('equipment_armor')?.userData;
    const fittedWaist = appearance.top === 'sweater' || armor?.fittedWaist;
    const anchor = modelAnchor(skin, fittedWaist ? 'Body' : 'Hips', 'equipment_belt');
    if (!anchor) return;
    layouts.set(model, [anchor]);
    const fitted = beltFit[appearance.top];
    const [radiusX, radiusZ, centerZ = beltCenter] = fitted
        ?? torsoRadii(appearance.top, waist).map(radius => radius + .007);
    const halfWidth = .023;
    const sitting = pose === 'sitting';
    const gorka = appearance.top === 'gorka';
    const traveler = appearance.gear.includes('armor_traveler');
    const raider = appearance.gear.includes('armor_raider');
    const waistCloth = fittedWaist && model.getObjectByName('top_'+appearance.top)
        ?.getObjectsByProperty('isSkinnedMesh',true);
    const sampleWaist = waistCloth?.length ? createHorizontalBindSurfaceSampler(waistCloth) : null;
    const point = (angle, depth = 0, y = waist) => {
        const front = Math.cos(angle), side = Math.sin(angle);
        const hit = sampleWaist?.(0,y,beltCenter,side,front);
        if (hit) {
            const x = hit.point.x+(depth+.009)*side;
            const z = hit.point.z+(depth+.009)*front;
            const support = front > 0 ? armor?.frontBeltSupport?.(x,y) : undefined;
            return new Vector3(x,y,support === undefined ? z : Math.max(z,support+(.006+depth)*front));
        }
        const upper = fitted ? Math.max(0, Math.min(1, (y - waist + halfWidth) / (2 * halfWidth))) : 0;
        const around = traveler ? Math.atan2(side, front) : 0;
        const taperZ = sitting && !gorka ? .015 - .011 * front : .015;
        const fold = gorka && sitting ? (.010 + .006 * upper) * Math.max(0, front) ** 2 : 0;
        // Нахлёст тренча в приседе выступает справа у переднего края.
        const overlap = sitting && appearance.top === 'trench_coat'
            ? .022 * Math.max(0, 1 - Math.abs(angle - Math.PI / 9) / .32) * (1 - upper)
            : 0;
        // В приседе нижняя пола «Путника» поднимается к ремню над согнутым бедром.
        const hemClearance = traveler && sitting
            ? (.012 + .032*(1-upper)*Math.max(0,1-Math.abs(around+Math.PI/6)/.64))
                * Math.max(0,front)**2
            : 0;
        return new Vector3((radiusX + depth - (fitted ? .014 * upper : 0)) * side,
            y, centerZ + (radiusZ + depth - (fitted ? taperZ * upper : 0)) * front - fold + overlap + hemClearance);
    };
    const angles = Array.from({length: 37}, (_, i) => i * Math.PI / 18);
    const band = ribbon(angles.map(angle => point(angle)), 2 * halfWidth);
    if (fitted || sampleWaist) {
        const vertices = band.getAttribute('position');
        for (let i = 0; i < vertices.count; i++) {
            const edge = point(angles[i >> 1], 0, vertices.getY(i));
            vertices.setXYZ(i, edge.x, edge.y, edge.z);
        }
        band.computeVertexNormals();
    }
    const webbing = new Mesh(band, finish.webbing.clone());
    webbing.name = 'belt_webbing';
    webbing.castShadow = true;
    webbing.receiveShadow = true;
    anchor.add(webbing);

    const onBand = angle => {
        const row = ((angle / (Math.PI / 18)) % 36 + 36) % 36;
        const index = Math.floor(row);
        const vertices = band.getAttribute('position');
        const middle = i => new Vector3().fromBufferAttribute(vertices,i*2)
            .lerp(new Vector3().fromBufferAttribute(vertices,i*2+1),.5);
        return middle(index).lerp(middle(index+1),row-index);
    };
    const placements = new Map();
    addPlacement(placements, 'buckle', point(0, .009));
    const slots = raider && sitting ? [5,-5,7,-7,3,-3,9,-9].map(slot => slot*Math.PI/10)
        .concat(mountAngles.slice(8)) : mountAngles;
    const candidates = slots.map(angle => ({ angle, position: point(angle, .016) }));
    const occupied = [{ position: point(0, .016), width: .063 }];
    const reserve = (width, addKeeper = true) => {
        // Старые настройки могут содержать больше навески, чем помещается по текущим правилам.
        if (!candidates.length) {
            candidates.push(...mountAngles.map(angle => ({ angle, position: point(angle, .034, waist - .030) })));
        }
        let bestIndex = 0, bestClearance = -Infinity;
        for (let i = 0; i < candidates.length; i++) {
            const { position } = candidates[i];
            const clearance = Math.min(...occupied.map(other =>
                position.distanceTo(other.position) - (width + other.width) / 2));
            if (clearance > bestClearance) {
                bestIndex = i;
                bestClearance = clearance;
            }
            if (clearance >= .008) break;
        }
        const [mount] = candidates.splice(bestIndex, 1);
        occupied.push({ position: mount.position, width });
        if (addKeeper) addPlacement(placements, 'belt_keeper', point(mount.angle, .011), mount.angle);
        return mount;
    };
    for (const device of Object.keys(devices).filter(name => name.endsWith('_belt'))) {
        const { angle, position } = reserve(device === 'flashlight_belt' ? .061 : .035);
        attachExisting(model, anchor, 'gear_device_' + device, position.clone().add(new Vector3(0, .022, 0)), angle);
    }
    const items = [
        ...(belt.pouchKinds || Array(belt.pouches || 0).fill('utility')).map(kind => 'pouch_' + kind),
        belt.holster && 'holster_' + belt.holster, belt.sheath && 'sheath_' + belt.sheath,
        belt.grenade && 'grenade', belt.detector && 'detector', belt.radio && 'radio',
        belt.artifact && 'artifact', belt.rope && 'rope',
        ...Array(belt.tool || 0).fill('tool'), ...Array(belt.dressing || 0).fill('dressing'),
        belt.syringe > 0 && 'syringe_green', belt.syringe > 1 && 'syringe_yellow',
    ].filter(Boolean);
    for (const kind of items) {
        const type = kind.startsWith('pouch_') ? kind.slice('pouch_'.length) : null;
        if (kind === 'grenade') {
            const grenade = createGrenadeModel(belt.grenadeModel || 'rgd5');
            const { position, angle } = reserve(mountWidths.grenade);
            grenade.position.copy(position).add(new Vector3(.023 * Math.sin(angle), .020, .023 * Math.cos(angle)));
            grenade.rotation.set(pose === 'sitting' ? -.55 : -.18, angle, .16, 'YXZ');
            anchor.add(grenade);
            continue;
        }
        const width = type ? (pouchSizes[type]?.[0] || .133) : mountWidths[kind];
        const { position, angle } = reserve(width, !type);
        if (type) {
            const { origin, yaw } = pouchMountFrame(onBand, angle);
            // Петля остаётся на ремне. При сгибе бедра отходит только низ подсумка.
            addPlacement(placements, 'belt_keeper', origin, yaw);
            addPlacement(placements, kind, origin, yaw, sitting ? -.48 : 0);
            continue;
        }
        // При сгибе бёдер нижний край навески отходит от штанов,
        // а верхний остаётся у петли ремня.
        const thigh = pose === 'sitting' ? .67 + .33 * Math.abs(Math.cos(angle)) : 0;
        position.y += .026 * thigh;
        addPlacement(placements, kind, position, angle, -.70 * thigh);
    }
    if (belt.ties) {
        const { position, angle } = reserve(.086);
        for (let i = 0; i < belt.ties; i++) {
            const offset = new Vector3((i % 5 - 2) * .008, -.005 * (i % 3), Math.floor(i / 5) * .006);
            addPlacement(placements, 'tie', position.clone().add(offset), angle + (i % 4) * .10);
        }
    }
    belt.headgear?.forEach((gear, i) => {
        const wideBrim = gear === 'headwear_panama' || gear === 'headwear_beret';
        const mask = gear === 'mp50' || gear.startsWith('gasmask_');
        const seated = pose === 'sitting';
        const prone = pose === 'prone';
        // В лежачей позе таз наклонён. На его приподнятой стороне подвес
        // крепится ближе к боку, чтобы корпус предмета оставался у бедра.
        const angle = prone ? (i ? 1.25 : -2.12) : (i ? 1 : -1) * (wideBrim || mask ? 2.65 : 2.34);
        const heading = prone ? (i ? 1.10 : -2.05) : angle;
        const spacing = mask ? (seated ? .061 : .037)
            : seated ? .092 : prone && gear === 'helmet_volk_a' ? .082 : .043;
        addPlacement(placements, 'headgear_clip', point(angle, .006), angle);
        const hanger = point(angle, spacing, waist + (seated && !mask ? .009 : -.026));
        attachExisting(model, anchor, 'gear_' + gear, hanger, heading, point(angle, .016, waist - .008),
            wideBrim ? -Math.PI / 2 : seated && !mask ? -.86 : -.63);
    });
    attachMeshes(anchor, placements);

    if (belt.ammo && !appearance.vest) mountBandolier(model, skin, belt.ammo, appearance.top, belt.armor);
}

function mountBandolier(model, skin, ammo, top, overArmor) {
    const anchor = modelAnchor(skin, 'Chest', 'equipment_bandolier');
    if (!anchor) return;
    layouts.get(model).push(anchor);
    const clearance = overArmor ? .046 : .010;
    const chestPoint = (x, y, front = 1) => {
        const [width, depth] = torsoRadii(top, y);
        const surface = depth * Math.sqrt(Math.max(0, 1 - (x / width) ** 2));
        return new Vector3(x, y, beltCenter + front * (surface + clearance));
    };
    const rows = [1.387, 1.312];
    for (const y of rows) {
        let path = Array.from({ length: 13 }, (_, i) => {
            const x = -.165 + .33 * i / 12;
            return chestPoint(x, y + x * .19);
        });
        if (y === rows[1]) {
            const [width, depth] = torsoRadii(top, y);
            path = ringPath(width + clearance, depth + clearance, y);
            for (const point of path) point.y += point.x * .19;
        }
        const strap = new Mesh(ribbon(path, .038), finish.webbing.clone());
        strap.name = 'bandolier_webbing';
        strap.castShadow = true;
        strap.receiveShadow = true;
        anchor.add(strap);
    }
    for (const side of [-1, 1]) {
        const x = side * .151;
        const path = new CatmullRomCurve3([
            chestPoint(x, rows[1] + x * .19 - .017),
            chestPoint(x, rows[0] + x * .19 + .013),
            chestPoint(side * .137, 1.473),
            chestPoint(side * .121, 1.504),
            new Vector3(side * .116, 1.518 + clearance * .86, beltCenter),
            chestPoint(side * .121, 1.504, -1),
            chestPoint(side * .135, 1.474, -1),
            chestPoint(side * .144, 1.397, -1),
            chestPoint(x, rows[1] + x * .19, -1),
        ]);
        const shoulder = new Mesh(ribbon(path.getPoints(36), .023, true), finish.webbing.clone());
        shoulder.name = 'bandolier_shoulder_strap';
        shoulder.castShadow = true;
        shoulder.receiveShadow = true;
        anchor.add(shoulder);
    }
    const placements = new Map();
    ammo.forEach((kind, i) => {
        const x = -.153 + .306 * (i % chestSlotsPerRow) / (chestSlotsPerRow - 1);
        const base = chestPoint(x, rows[Math.floor(i / chestSlotsPerRow)] + x * .19 - .017);
        base.z += .009;
        addPlacement(placements, kind, base, x);
    });
    attachMeshes(anchor, placements);
}
