import { BoxGeometry, ExtrudeGeometry, Shape } from 'three';

// Ось подсумка перпендикулярна стропе в месте крепления.
export function pouchMountFrame(point, angle) {
    const tangent = point(angle + .01).sub(point(angle - .01));
    return { origin: point(angle), yaw: Math.atan2(-tangent.z, tangent.x) };
}

export function shape(points) {
    const outline = new Shape();
    points.forEach(([x, y], i) => i ? outline.lineTo(x, y) : outline.moveTo(x, y));
    outline.closePath();
    return outline;
}

export function roundedMount(width, height, depth, corner = .012) {
    const x = width / 2, y = height / 2;
    return new ExtrudeGeometry(shape([
        [-x, -y + corner], [-x + corner, -y], [x - corner, -y], [x, -y + corner],
        [x, y - corner], [x - corner, y], [-x + corner, y], [-x, y - corner],
    ]), { depth, bevelEnabled: true, bevelSegments: 1, bevelSize: .0025, bevelThickness: .0025, steps: 1 });
}

export const pouchSizes = {
    utility: [.101, .101, .052], medical: [.089, .090, .045], magazine: [.062, .106, .034],
    ammo: [.090, .066, .037], grenade: [.062, .079, .044],
};

export function pouch(add, kind) {
    const [width, height, depth] = pouchSizes[kind];
    add('tape', new BoxGeometry(width * .76, height * .85, .008));
    add('nylon', roundedMount(width - .005, height - .005, depth));
    add('pad', roundedMount(width, kind === 'ammo' ? .016 : .027, depth + .004, .005),
        0, height * .38, .002);
    if (kind === 'medical') {
        add('marker', new BoxGeometry(.024, .007, .002), 0, .001, depth + .004);
        add('marker', new BoxGeometry(.007, .024, .002), 0, .001, depth + .005);
    } else if (kind === 'ammo') {
        add('tape', new BoxGeometry(width * .88, .004, .004), 0, height * .22, depth + .004);
        add('steel', new BoxGeometry(.010, .008, .004), width * .30, height * .17, depth + .006);
    } else {
        add('tape', new BoxGeometry(kind === 'utility' ? .026 : .017, .040, .006), 0, height * .12, depth + .006);
        add('steel', roundedMount(.015, .013, .003, .003), 0, height * .04, depth + .009);
    }
}

export function platePocket(add) {
    const outline = [[-.107,-.111],[.107,-.111],[.119,-.094],[.119,.046],
        [.079,.107],[-.079,.107],[-.119,.046],[-.119,-.094]];
    const panel = (depth, bevelSize) => new ExtrudeGeometry(shape(outline), {
        depth, bevelEnabled: true, bevelSegments: 1, bevelSize, bevelThickness: .003, steps: 1,
    });
    add('tape', panel(.017, .007));
    add('nylon', panel(.019, .003), 0, 0, .009);
    add('pad', roundedMount(.213, .022, .007, .006), 0, -.091, .024);
    for (const y of [-.052, -.024, .004]) add('tape', new BoxGeometry(.196, .012, .004), 0, y, .033);
}
