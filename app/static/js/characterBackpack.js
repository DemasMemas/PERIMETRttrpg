import {
    BufferGeometry, CatmullRomCurve3, Color, DataTexture, DoubleSide, Float32BufferAttribute,
    LinearMipmapLinearFilter, LinearSRGBColorSpace, MathUtils, MeshStandardMaterial, RepeatWrapping, TubeGeometry, Vector3,
} from 'three';
import { ribbon, torsoRadii } from './characterBelt.js';
import { roundedMount } from './characterPouches.js';

const torsoCenter = .046;
const pitchAxis = new Vector3(1,0,0);
export const BACKPACK_MODELS = Object.freeze({
    backpack_satchel: 'Сумка',
    backpack_drawstring: 'Вещмешок',
    backpack_sport: 'Спортивный рюкзак',
    backpack_standard: 'Рюкзак',
    backpack_load_bearing: 'Разгрузочный рюкзак',
    backpack_large: 'Большой рюкзак',
    backpack_bfrr: 'БФРР',
});

export function equippedBackpackModel(gear) {
    return gear.find(model => Object.hasOwn(BACKPACK_MODELS, model));
}

export const BACKPACK_COLORS = Object.freeze({
    olive: ['#565d36', 'Оливковый', '#494f30'],
    khaki: ['#99845c', 'Хаки', '#816f4c'],
    brown: ['#734e36', 'Коричневый', '#603e2c'],
    black: ['#2b2d2c', 'Чёрный', '#232524'],
    navy: ['#2b4160', 'Тёмно-синий', '#233651'],
});
const finishes = { pad: 0x414339, webbing: 0x4b4a3b,
    piping: 0x3d3e33, zipper: 0x373832, pull: 0x7a7768, frame: 0x5e645e };
let weave;

export function backpackFinishColor(finish, shade, outputColorSpace) {
    const [canvas, , pocket] = BACKPACK_COLORS[shade] || BACKPACK_COLORS.olive;
    const swatch = finish === 'canvas' ? canvas : finish === 'pocket' || finish === 'lid' ? pocket : finishes[finish];
    const color = new Color(swatch);
    // Примерка выводит sRGB, игровая карта выводит линейные значения в прежней палитре.
    return outputColorSpace === LinearSRGBColorSpace ? color : color.convertSRGBToLinear();
}

export function backpackMaterial(finish, shade, outputColorSpace) {
    if (!weave) {
        const size = 32;
        const pixels = new Uint8Array(size * size * 4);
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                const warp = Math.cos(x * Math.PI / 4), weft = Math.cos(y * Math.PI / 4);
                const raised = (Math.floor(x / 8) + Math.floor(y / 8)) % 2 ? warp : weft;
                const offset = 4 * (x + y * size);
                pixels.fill(128 + 40 * raised, offset, offset + 3);
                pixels[offset + 3] = 255;
            }
        }
        weave = new DataTexture(pixels, size, size);
        weave.wrapS = weave.wrapT = RepeatWrapping;
        weave.generateMipmaps = true;
        weave.minFilter = LinearMipmapLinearFilter;
        weave.needsUpdate = true;
    }
    const fabric = !['zipper', 'pull', 'frame'].includes(finish);
    const color = backpackFinishColor(finish, shade, outputColorSpace);
    return new MeshStandardMaterial({ color, side: DoubleSide,
        roughness: fabric ? .92 : .68, bumpMap: fabric ? weave : null, bumpScale: .0012 });
}

const outline = [
    [-.105, -.179], [-.151, -.164], [-.170, -.125], [-.175, -.047], [-.167, .047],
    [-.149, .115], [-.119, .162], [-.070, .184], [.000, .190], [.070, .185],
    [.119, .161], [.150, .115], [.169, .044], [.174, -.047], [.168, -.123], [.149, -.160], [.104, -.179],
].reverse();

function symmetricOutline(side) {
    return [...side, ...side.slice().reverse().filter(([x]) => x > 0).map(([x, y]) => [-x, y])];
}

const profiles = {
    backpack_standard: {
        outline, rings: [[.82, 0], [.98, .032], [1, .091], [.97, .143], [.86, .178], [.62, .190], [.27, .195]],
        center: 1.316, upper: [.093, .143, .022], lower: [.138, -.137, .032], loader: [.160, .017, .092, .84],
    },
    backpack_satchel: {
        outline: symmetricOutline([[.113, -.094], [.153, -.077], [.165, -.048], [.162, .053],
            [.142, .088], [.083, .098], [0, .101]]),
        rings: [[.86, 0], [1, .031], [.99, .071], [.87, .102], [.61, .112]],
        center: 1.237, loader: [.145, .006, .060, .66],
    },
    backpack_drawstring: {
        outline: symmetricOutline([[.058, -.177], [.110, -.164], [.142, -.127], [.151, -.066],
            [.145, .015], [.123, .102], [.084, .157], [.065, .181], [.038, .194], [0, .200]]),
        rings: [[.83, 0], [.97, .027], [1, .068], [.94, .123], [.76, .152], [.34, .165]],
        center: 1.308, upper: [.062, .156, .024], lower: [.090, -.155, .029], loader: [.142, -.025, .071, .74],
    },
    backpack_sport: {
        outline: symmetricOutline([[.064, -.159], [.114, -.144], [.136, -.108], [.144, -.049],
            [.136, .034], [.111, .108], [.073, .152], [.039, .169], [0, .173]]),
        rings: [[.82, 0], [.98, .027], [1, .066], [.95, .106], [.74, .137], [.33, .150]],
        center: 1.329, upper: [.064, .144, .022], lower: [.111, -.126, .031], loader: [.129, -.015, .081, .74],
    },
    backpack_load_bearing: {
        outline: symmetricOutline([[.122, -.161], [.168, -.149], [.186, -.128], [.192, -.071],
            [.190, .064], [.178, .128], [.146, .164], [.092, .174], [0, .177]]),
        rings: [[.91, 0], [1, .026], [1, .081], [.94, .119], [.80, .132], [.40, .138]],
        center: 1.326, upper: [.112, .151, .022], lower: [.155, -.136, .028], loader: [.179, .020, .073, .80],
    },
    backpack_large: {
        outline: symmetricOutline([[.095, -.212], [.145, -.197], [.172, -.169], [.179, -.102],
            [.183, -.018], [.176, .089], [.160, .183], [.121, .212], [.067, .226], [0, .229]]),
        rings: [[.85, 0], [.98, .040], [1, .086], [.99, .171], [.87, .220], [.66, .233], [.34, .242]],
        center: 1.299, upper: [.100, .165, .030], lower: [.148, -.169, .044], loader: [.172, .026, .131, .84],
    },
    backpack_bfrr: {
        outline: symmetricOutline([[.119, -.191], [.165, -.184], [.186, -.165], [.191, -.082],
            [.191, .113], [.181, .180], [.151, .210], [.097, .222], [0, .225]]),
        rings: [[.90, 0], [1, .029], [1, .083], [.995, .178], [.93, .209], [.82, .219]],
        center: 1.307, upper: [.117, .166, .026], lower: [.161, -.153, .029], loader: [.188, .032, .124, .84],
    },
};

function outerDepth(profile, x, y) {
    // Находим, какая доля контура проходит через точку шва или кармана.
    let scale = 0;
    for (let i = 0; i < profile.outline.length; i++) {
        const [ax, ay] = profile.outline[i];
        const [bx, by] = profile.outline[(i + 1) % profile.outline.length];
        const edge = ax * by - ay * bx;
        scale = Math.max(scale, (x * (by - ay) - y * (bx - ax)) / edge);
    }
    const rings = profile.rings;
    for (let i = rings.length - 1; i > 0; i--) {
        const [outer, depth] = rings[i];
        const [inner, nextDepth] = rings[i - 1];
        if (scale <= outer) return depth;
        if (scale <= inner) return MathUtils.lerp(depth, nextDepth, (scale - outer) / (inner - outer));
    }
    return rings[2][1];
}

function paddedShell(contour, rings, project) {
    const positions = [], uvs = [], indices = [];
    const width = contour.length;
    const addVertex = (x, y, z) => {
        const point = project(x, y, z);
        positions.push(...point);
        uvs.push((point.x + point.z * .5) * 45, point.y * 45);
    };
    rings.forEach(([scale, depth], ring) => {
        contour.forEach(([x, y], i) => {
            addVertex(scale * x, scale * y, depth);
            if (ring === 0) return;
            const a = (ring - 1) * width + i;
            const b = (ring - 1) * width + (i + 1) % width;
            indices.push(a, a + width, b, b, a + width, b + width);
        });
    });
    for (const [ring, reversed] of [[0, false], [rings.length - 1, true]]) {
        const center = positions.length / 3;
        addVertex(0, 0, rings[ring][1]);
        for (let i = 0; i < width; i++) {
            const a = ring * width + i, b = ring * width + (i + 1) % width;
            indices.push(center, reversed ? b : a, reversed ? a : b);
        }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
}

function addLargeBackpackShell(add, shell, hem) {
    const source = shell.toNonIndexed();
    shell.dispose();
    const positions = source.getAttribute('position'), normals = source.getAttribute('normal');
    const clip = (polygon, height, side) => {
        const result = [];
        if (!polygon.length) return result;
        let previous = polygon.at(-1);
        for (const vertex of polygon) {
            const inside = side * (vertex.point.y - height) >= 0;
            if (inside !== (side * (previous.point.y - height) >= 0)) {
                const t = (height - previous.point.y) / (vertex.point.y - previous.point.y);
                result.push({ point: previous.point.clone().lerp(vertex.point, t),
                    normal: previous.normal.clone().lerp(vertex.normal, t) });
            }
            if (inside) result.push(vertex);
            previous = vertex;
        }
        return result;
    };
    const bands = [
        ['canvas', -Infinity, hem], ['piping', hem, hem + .004], ['lid', hem + .004, Infinity],
    ];
    // Клапан и кант продолжают поверхность корпуса вдоль общего шва.
    for (const [finish, lower, upper] of bands) {
        const vertices = [], shading = [], uvs = [];
        for (let i = 0; i < positions.count; i += 3) {
            const triangle = [i, i + 1, i + 2].map(index => ({
                point: new Vector3().fromBufferAttribute(positions, index),
                normal: new Vector3().fromBufferAttribute(normals, index),
            }));
            const polygon = clip(clip(triangle, lower, 1), upper, -1);
            for (let j = 1; j < polygon.length - 1; j++) {
                for (const {point, normal} of [polygon[0], polygon[j], polygon[j + 1]]) {
                    const padding = .007 * MathUtils.smoothstep(point.y, hem - .004, hem + .004);
                    const vertex = point.clone().addScaledVector(normal, padding);
                    vertices.push(...vertex);
                    shading.push(...normal);
                    uvs.push((vertex.x + vertex.z * .5) * 45, vertex.y * 45);
                }
            }
        }
        const geometry = new BufferGeometry();
        geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
        geometry.setAttribute('normal', new Float32BufferAttribute(shading, 3));
        geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
        add(finish, geometry);
    }
    source.dispose();
}

function variantDetails(model, profile, body, add, cord, hardware) {
    const face = (x, y, gap = 0) => body(x, y, outerDepth(profile, x, y) + gap);
    const panel = (x, y, width, height, thickness) => {
        const outline = symmetricOutline([[.34, -.5], [.48, -.42], [.5, -.29], [.49, .29], [.41, .46], [0, .5]]);
        const rings = [[1, -.005], [1, thickness * .48], [.86, thickness], [.54, thickness + .003]];
        const project = (u, v, depth) => face(x + u * width, y + v * height, depth);
        add('pocket', paddedShell(outline, rings, project));
        return (px, py, gap = .004) => {
            const u = (px - x) / width, v = (py - y) / height;
            const edge = MathUtils.smoothstep(Math.abs(u), .42, .57);
            return project(u, v, outerDepth({outline, rings}, u, v) * (1 - edge) + gap);
        };
    };
    const tape = (coordinates, width, vertical = false, surface = face) => {
        const curve = new CatmullRomCurve3(coordinates.map(([x, y, gap = 0]) => new Vector3(x, y, gap)));
        const strip = ribbon(curve.getPoints(18), width, vertical);
        const vertices = strip.getAttribute('position');
        for (let i = 0; i < vertices.count; i++) {
            const point = surface(vertices.getX(i), vertices.getY(i), .007 + vertices.getZ(i));
            vertices.setXYZ(i, point.x, point.y, point.z);
        }
        strip.computeVertexNormals();
        add('webbing', strip);
    };
    if (model === 'backpack_satchel') {
        panel(0, .028, .292, .104, .013);
        for (const x of [-.087, .087]) {
            tape([[x, .053, .013], [x, .002, .013], [x, -.029], [x, -.056]], .021, true);
            hardware('zipper', .027, .023, .005, face(x, -.041, .009), Math.PI);
        }
        cord('piping', [-.132, -.097, -.047, 0, .047, .097, .132]
            .map(x => face(x, -.029, .004)), .0023);
    } else if (model === 'backpack_drawstring') {
        for (const x of [-.047, -.024, 0, .024, .047]) {
            cord('piping', [face(x * 1.25, .150, .001), face(x, .170, .002), face(x * .65, .190, .001)], .0026);
        }
        const tie = symmetricOutline([[.062, .169], [.053, .193], [0, .201]]);
        cord('webbing', tie.map(([x, y]) => body(x, y, .077)), .0045);
        const knot = face(.018, .154, .007);
        hardware('webbing', .019, .011, .006, knot, Math.PI);
        for (const tail of [-1, 1]) {
            cord('webbing', [knot, face(.020 + tail * .017, .132, .011), face(.022 + tail * .032, .102, .005)], .0024);
        }
    } else if (model === 'backpack_sport') {
        const pocket = panel(0, -.037, .196, .198, .016);
        const line = [[.061, .112], [.075, .078], [.089, .039], [.095, -.019], [.092, -.091]];
        cord('zipper', line.map(([x, y]) => face(x, y, .007)), .0026);
        hardware('pull', .010, .023, .004, face(.092, -.100, .010), Math.PI);
        for (const sign of [-1, 1]) {
            tape([[sign * .070, .006], [sign * .049, -.047], [0, -.097]], .012, false, pocket);
        }
    } else if (model === 'backpack_load_bearing') {
        for (const x of [-.082, .082]) {
            const pocket = panel(x, -.046, .128, .161, .026);
            cord('zipper', [x - .046, x - .024, x, x + .024, x + .046].map(u => pocket(u, .012)), .0025);
            hardware('pull', .010, .020, .004, pocket(x + .031, .004), Math.PI);
        }
        for (const y of [.067, .103, .139]) tape([[-.125, y], [0, y], [.125, y]], .016);
    } else if (model === 'backpack_large') {
        const pocket = panel(0, -.114, .235, .122, .025);
        for (const x of [-.110, .110]) {
            tape([[x, .132], [x, .062], [x, -.044]], .024, true);
            hardware('zipper', .026, .027, .006, face(x, .039, .014), Math.PI);
        }
        cord('zipper', [-.086, -.06, -.03, 0, .03, .06, .086].map(x => pocket(x, -.084)), .0028);
        hardware('pull', .011, .023, .005, pocket(.063, -.093), Math.PI);
    } else {
        for (const sign of [-1, 1]) {
            const x = sign * .197;
            cord('frame', [body(x * .82, -.196, .066), body(x, -.153, .067), body(x, .147, .067),
                body(x * .82, .224, .067)], .0068);
        }
        for (const y of [-.196, .224]) {
            cord('frame', [-.162, -.073, 0, .073, .162].map(x => body(x, y, .066)), .0065);
        }
        const upperPocket = panel(0, .057, .294, .174, .022);
        const lowerPocket = panel(0, -.108, .276, .109, .017);
        for (const [y, pocket] of [[-.116, lowerPocket], [.111, upperPocket]]) {
            tape([[-.166, y], [-.120, y], [0, y], [.120, y], [.166, y]], .023, false, pocket);
            hardware('zipper', .038, .025, .007, pocket(0, y, .014), Math.PI);
        }
    }
}

export function buildBackpack(addRigid, addFlexible, appearance, pose, model, fit) {
    const profile = profiles[model];
    const frame = fit.frame;
    const { top, vest } = appearance;
    const vestLayer = vest ? (vest.armor ? .038 : .010) : 0;
    const backPlate = vest?.pouches.filter(kind => kind === 'plate').length > 1;
    const rearPouches = vest?.pouches.filter(kind => kind !== 'plate').length >= 3;
    const tall = model === 'backpack_large' || model === 'backpack_bfrr';
    const raise = rearPouches ? (tall ? .017 : .029) : 0;
    const helmetClearance = pose === 'prone' && appearance.gear.includes('armor_coffin') ? .085 : 0;
    const lean = pose === 'prone' ? (tall ? .122 : .100) + helmetClearance : pose === 'sitting' ? .040 : 0;
    const shoulderWidth = .141 + (helmetClearance ? .035 : 0);
    const baseY = Math.min(...profile.outline.map(([,y])=>y));
    const packCenter = frame ? frame.shelfY-baseY : profile.center + raise;
    const poseOffset = new Vector3(0, frame ? 0 : -lean, 0);
    const contour = (x, y, face, extra = 0) => {
        const [width, depth] = torsoRadii(top, y);
        return new Vector3(x, y, torsoCenter + face * (extra + (depth + vestLayer)
            * Math.sqrt(Math.max(0, 1 - (x / (width + vestLayer)) ** 2))));
    };
    const backGap = y => Math.max(.009, vest ? .014 : 0, backPlate ? .042 : 0,
        rearPouches ? .051 * (1 - MathUtils.smoothstep(y, 1.164, 1.215)) : 0);
    const body = (x, dy, depth) => {
        const y = packCenter + dy;
        if (frame) return new Vector3(x,y,frame.packZ-depth);
        const point = contour(x, y, -1, backGap(y));
        point.z -= depth;
        return point;
    };
    const pivot = body(0,0,0);
    let pitch = 0;
    const fittedPoint = point => point.sub(pivot).applyAxisAngle(pitchAxis,pitch).add(pivot).add(poseOffset);
    if (fit.back) {
        const reach = Math.max(...profile.outline.map(([,y])=>Math.abs(y)))*.65;
        const clearanceAt = dy => {
            const clearances = [-.082,-.041,0,.041,.082].flatMap(x=>{
                const point = fittedPoint(body(x,dy,0));
                const rear = fit.back(point.x,point.y);
                return rear !== undefined && rear < torsoCenter ? [rear-.005-point.z] : [];
            });
            return clearances.length ? Math.min(...clearances) : 0;
        };
        const tilt = (clearanceAt(reach)-clearanceAt(-reach))/(2*reach);
        pitch = Math.atan(MathUtils.clamp(tilt,-.23,.23));
        poseOffset.z = Math.min(...[-reach,-reach/2,0,reach/2,reach].map(clearanceAt));
    }
    const add = (finish, geometry) => {
        if (pitch) geometry.translate(-pivot.x,-pivot.y,-pivot.z).rotateX(pitch).translate(...pivot);
        addRigid(finish,geometry.translate(...poseOffset));
    };
    const mountOnPack = (x, y, depth) => fittedPoint(body(x,y,depth));
    const uvs = geometry => {
        const vertices = geometry.getAttribute('position'), coords = [];
        for (let i = 0; i < vertices.count; i++) {
            coords.push((vertices.getX(i) + .5 * vertices.getZ(i)) * 45, vertices.getY(i) * 45);
        }
        geometry.setAttribute('uv', new Float32BufferAttribute(coords, 2));
        return geometry;
    };
    const cord = (finish, points, radius, closed = false) => add(finish, uvs(new TubeGeometry(
        new CatmullRomCurve3(points, closed), points.length * 3, radius, 5, closed)));
    const hardware = (finish, width, height, depth, position, yaw = 0, place = add) => place(finish,
        roundedMount(width, height, depth, Math.min(.006, width / 4)).rotateY(yaw)
            .translate(position.x, position.y, position.z), position.y);
    const addStrap = (finish, geometry, bothEnds = false, contacts) => {
        const count = geometry.getAttribute('position').count;
        const blend = new Float32Array(count);
        for (let i = 0; i < count; i += 2) {
            const t = i / (count - 2);
            const atPack = MathUtils.smoothstep(t, .66, 1);
            const start = bothEnds ? 1 - MathUtils.smoothstep(t, 0, .34) : 0;
            blend[i] = blend[i + 1] = atPack + start;
        }
        geometry.setAttribute('backpackChestBlend', new Float32BufferAttribute(blend, 1));
        addFlexible(finish, uvs(geometry), undefined, contacts);
    };

    const shell = paddedShell(profile.outline, profile.rings, body);
    if (model === 'backpack_large') addLargeBackpackShell(add, shell, body(0, .130, 0).y);
    else add('canvas', shell);
    if (model === 'backpack_standard') {
        const mainZipper = outline.filter(([, y]) => y > -.13).map(([x, y]) => body(.998 * x, .998 * y, .109));
        cord('zipper', mainZipper, .0028);
        const zipperStart = mainZipper[0];
        hardware('zipper', .013, .010, .004, zipperStart, Math.PI / 2);
        hardware('pull', .009, .021, .003, zipperStart.clone().add(new Vector3(.002, -.012, 0)), Math.PI / 2);

        const pocket = (x, y, depth) => body(x, y - .068, depth + .169);
        const pocketShape = [[-.103, -.060], [.103, -.060], [.124, -.042], [.129, .027],
            [.109, .065], [.064, .071], [-.064, .071], [-.110, .064], [-.128, .027], [-.124, -.043]];
        add('pocket', paddedShell(pocketShape, [[1, 0], [1, .018], [.89, .041], [.63, .049]], pocket));
        const pocketZipper = x => pocket(x, .037, .051 - .006 * MathUtils.smoothstep(Math.abs(x), .045, .094));
        cord('zipper', [-.094, -.071, -.036, 0, .036, .071, .094].map(pocketZipper), .0026);
        hardware('pull', .010, .018, .004, pocket(.075, .028, .051), Math.PI);
        cord('webbing', [[-.051, .178, .038], [-.035, .203, .046], [0, .208, .054],
            [.035, .203, .046], [.051, .178, .038]].map(([x, y, depth]) => body(x, y, depth)), .006);
    } else {
        variantDetails(model, profile, body, add, cord, hardware);
    }

    const [loaderX, loaderY, loaderDepth, scale] = profile.loader;
    const attachment = { position: mountOnPack(loaderX, loaderY, loaderDepth), scale };
    if (frame) {
        for (const side of [-1,1]) {
            const lowerY = baseY*.63;
            const upperY = Math.min(profile.upper?.[1] ?? .064,1.452-packCenter);
            const sideWidth = Math.max(...profile.outline.map(([x])=>x));
            for (const y of [lowerY,upperY]) {
                const catchX = side*Math.min(frame.halfWidth,sideWidth*.57);
                const rail = new Vector3(side*frame.halfWidth,packCenter+y,frame.packZ+.014);
                const loop = body(catchX,y,.045);
                const tab = new CatmullRomCurve3([rail,body(side*frame.halfWidth,y,.003),loop]);
                add('webbing',uvs(ribbon(tab.getPoints(6),.025)));
                hardware('frame',.029,.038,.015,rail);
            }
        }
        return attachment;
    }
    if (model === 'backpack_satchel') {
        const frontGap = vest ? .039 : .013;
        const crossGap = vest && (appearance.belt?.ammo || vest.pouches.includes('plate')) ? .074 : frontGap;
        const overShoulder = angle => fit.shoulder(-.141, angle)?.point
            ?? new Vector3(-.141, 1.412 + .105 * Math.sin(angle), torsoCenter + .094 * Math.cos(angle));
        const front = (x,y,gap) => gap === crossGap && crossGap > frontGap
            ? contour(x,y,1,gap) : fit.chest(x,y)?.point ?? contour(x,y,1,gap);
        const sling = new CatmullRomCurve3([
            mountOnPack(-.128, .067, .041), ...[2.65,2.25,1.85,1.45,1.05,.65,.25].map(overShoulder),
            front(-.108, 1.399, crossGap), front(0, 1.349, crossGap), front(.109, 1.247, frontGap),
            new Vector3(.208 + vestLayer, 1.201, torsoCenter), contour(.170, 1.188, -1, .026),
            mountOnPack(.143, -.029, .029),
        ]);
        addStrap('webbing', ribbon(sling.getPoints(42), .031, true), true);
        hardware('zipper', .030, .028, .007, front(.128, 1.227, frontGap), .56, addFlexible);
        return attachment;
    }

    for (const side of [-1, 1]) {
        const front = (x, y) => fit.chest(x * side, y)?.point ?? contour(x * side, y, 1, .008);
        const lower = front(.171, 1.271);
        const coords = [], indices = [], contacts = [];
        const row = sample => {
            const index = contacts.length;
            for (const across of [-.020, 0, .020]) {
                const {point, hit} = sample(across);
                coords.push(...point);
                contacts.push(hit);
            }
            if (index) for (const edge of [0,1]) {
                const a = index+edge;
                indices.push(a-3,a,a-2,a-2,a,a+1);
            }
        };
        for (let i = 0; i < 19; i++) {
            const t = i / 19, y = MathUtils.lerp(1.271,1.412,t);
            row(across => {
                const x = side * MathUtils.lerp(.171,shoulderWidth,t) + across;
                return fit.chest(x,y) ?? {point:contour(x,y,1,.008)};
            });
        }
        const backAngle = 2.64;
        const aroundShoulder = (across, angle) => {
            const x = side * shoulderWidth + across;
            return fit.shoulder(x,angle) ?? {point:new Vector3(x,1.412+.105*Math.sin(angle),torsoCenter+.094*Math.cos(angle))};
        };
        for (let i = 0; i <= 18; i++) row(across => aroundShoulder(across, backAngle * i / 18));
        const joinRow = contacts.length / 3 - 1;
        const anchor = mountOnPack(side * profile.upper[0], profile.upper[1], profile.upper[2]);
        for (const t of [.33,.67,1]) row(across => {
            const end = anchor.clone().add(new Vector3(across*.56,0,0));
            return {point:aroundShoulder(across,backAngle).point.lerp(end,t)};
        });
        const strap = new BufferGeometry();
        strap.setAttribute('position',new Float32BufferAttribute(coords,3));
        strap.setIndex(indices);
        strap.computeVertexNormals();
        // Общая сетка от груди до шва рюкзака, с опорой на одежду и разгрузку.
        const blend = contacts.map((hit, i) => hit ? 0 : MathUtils.smoothstep(Math.floor(i / 3), joinRow, joinRow + 3));
        strap.setAttribute('backpackChestBlend',new Float32BufferAttribute(blend,1));
        addFlexible('pad',uvs(strap),undefined,contacts);
        hardware('zipper', .026, .027, .008, lower, side * .42, addFlexible);

        const elbowClearance = pose === 'sitting' ? -.010 : 0;
        const tail = new CatmullRomCurve3([lower, front(.194 + elbowClearance, 1.213),
            new Vector3(side * (.215 + vestLayer), 1.206 + raise, torsoCenter),
            contour(side * .174, 1.190 + raise, -1, .018),
            mountOnPack(side * profile.lower[0], profile.lower[1], profile.lower[2])]);
        addStrap('webbing', ribbon(tail.getPoints(15), .024));
    }
    return attachment;
}
