import { floorVisualPose, structureBuildingId, structureLevel, structurePose } from './locationArchitecture.js';

// Объединяем соседние клетки, чтобы не разрезать геометрию на каждом тайле.
function roomRectangles(cells) {
    const rows = new Map();
    for (const {x, z} of cells) {
        if (!rows.has(z)) rows.set(z, new Set());
        rows.get(z).add(x);
    }
    const rectangles = [];
    let previous = new Map();
    for (const [z, columns] of [...rows].sort(([a], [b]) => a - b)) {
        const current = new Map();
        for (const x of [...columns].sort((a, b) => a - b)) {
            if (columns.has(x - 1)) continue;
            let right = x + 1;
            while (columns.has(right)) right++;
            const key = `${x}:${right}`;
            const above = previous.get(key);
            if (above?.[3] === z) {
                above[3]++;
                current.set(key, above);
            } else {
                const rect = [x, z, right, z + 1];
                rectangles.push(rect);
                current.set(key, rect);
            }
        }
        previous = current;
    }
    return rectangles;
}

export function planInteriorFinishes(objects, {buildingId, level, room, rooms, wall, floor, allWallFaces}) {
    const areas = roomRectangles((room ? [room] : rooms).flatMap(entry => entry.cells));
    const changes = [];
    for (const object of objects) {
        const type = object.type;
        const finish = type === 'wall' ? wall : type === 'floor' ? floor : null;
        if (!finish || structureBuildingId(object) !== buildingId || structureLevel(object) !== level) continue;
        if (!room && (type === 'floor' || allWallFaces)) {
            changes.push({object, properties: {surface_material: finish.material, surface_tint: finish.tint, interior_finishes: []}});
            continue;
        }
        const pose = type === 'floor' ? floorVisualPose(object, objects) : structurePose(object);
        const {x, z, angle, axis, normal, width, depth} = pose;
        const margin = type === 'wall' ? .09 : 0;
        const dx = Math.abs(axis.x) * width / 2 + Math.abs(normal.x) * (depth / 2 + margin);
        const dz = Math.abs(axis.z) * width / 2 + Math.abs(normal.z) * (depth / 2 + margin);
        const near = areas.filter(([left, top, right, bottom]) =>
            left < x + dx && right > x - dx && top < z + dz && bottom > z - dz);
        if (!near.length) continue;
        const existing = room && Array.isArray(object.properties?.interior_finishes) ? object.properties.interior_finishes : [];
        const frame = [x, z, angle];
        const previous = existing.filter(region =>
            JSON.stringify(region.frame) !== JSON.stringify(frame) || JSON.stringify(region.areas) !== JSON.stringify(near));
        changes.push({object, properties: {interior_finishes: [...previous, {frame, areas: near, ...finish}]}});
    }
    return changes;
}

// Разрезаем только видимые грани исходной сетки. Торцы, сколы, проёмы и коллизии сохраняются.
export function partitionFinishTriangle(vertices, point, finishes) {
    const output = [];
    let remaining = [vertices];
    const split = (poly, distance) => {
        const inside = [], outside = [];
        for (let index = 0; index < poly.length; index++) {
            const a = poly[index], b = poly[(index + 1) % poly.length];
            const u = distance(a), v = distance(b);
            (u >= 0 ? inside : outside).push(a);
            if ((u >= 0) !== (v >= 0)) {
                const t = u / (u - v);
                const vertex = a.map((value, index) => value + (b[index] - value) * t);
                inside.push(vertex);
                outside.push(vertex);
            }
        }
        return [inside, outside];
    };
    for (const region of finishes) {
        for (const [left, top, right, bottom] of region.areas) {
            const distances = [p => p[0] - left, p => right - p[0], p => p[1] - top, p => bottom - p[1]];
            const next = [];
            for (let polygon of remaining) {
                // Сначала проверяем рамку: далёкая комната не режет треугольник.
                const points = polygon.map(vertex => point(vertex, region));
                if (distances.some(distance => points.every(p => distance(p) < 0))) {
                    next.push(polygon);
                    continue;
                }
                for (const distance of distances) {
                    const [inside, outside] = split(polygon, vertex => distance(point(vertex, region)));
                    if (outside.length >= 3) next.push(outside);
                    polygon = inside;
                    if (polygon.length < 3) break;
                }
                if (polygon.length >= 3) output.push({polygon, region});
            }
            remaining = next;
            if (!remaining.length) break;
        }
        if (!remaining.length) break;
    }
    for (const polygon of remaining) output.push({polygon, region: null});
    return output;
}

export function splitInteriorFinishGeometry(THREE, geometry, mesh, wall, finishes, includeReveal = false) {
    const {position, normal} = geometry.attributes;
    if (!position || !normal) return null;
    const attrs = Object.entries(geometry.attributes);
    const vertex = index => attrs.flatMap(([, attr]) =>
        Array.from({length: attr.itemSize}, (_, i) => attr.getComponent(index, i)));
    const fragments = new Map();
    const positionOffset = attrs.slice(0, attrs.findIndex(([name]) => name === 'position'))
        .reduce((size, [, attr]) => size + attr.itemSize, 0);
    const count = geometry.index?.count ?? position.count;
    for (let i = 0; i < count; i += 3) {
        const indices = [i, i + 1, i + 2].map(j => geometry.index ? geometry.index.getX(j) : j);
        const side = wall ? Math.sign(normal.getZ(indices[0])) : 0;
        const eligible = includeReveal || (wall ? indices.every(j => normal.getZ(j) * side > .88)
            : indices.every(j => normal.getY(j) > .88));
        const triangle = indices.map(vertex);
        const point = (v, {frame, axis, normal: across}) => {
            const x = v[positionOffset] * mesh.scale.x + mesh.position.x;
            const z = v[positionOffset + 2] * mesh.scale.z + mesh.position.z + side * .08;
            return [frame[0] + x * axis + z * across, frame[1] - x * across + z * axis];
        };
        const parts = eligible ? partitionFinishTriangle(triangle, point, finishes) : [{polygon: triangle, region: null}];
        for (const {polygon, region} of parts) {
            const key = region?.key ?? '';
            if (!fragments.has(key)) fragments.set(key, {region, vertices: []});
            const result = fragments.get(key).vertices;
            for (let j = 1; j + 1 < polygon.length; j++) result.push(polygon[0], polygon[j], polygon[j + 1]);
        }
    }
    if (fragments.size === 1 && fragments.has('')) return null;
    return [...fragments.values()].map(({region, vertices}) => {
        const piece = new THREE.BufferGeometry();
        let offset = 0;
        for (const [name, attr] of attrs) {
            const values = vertices.flatMap(v => v.slice(offset, offset + attr.itemSize));
            piece.setAttribute(name, new THREE.Float32BufferAttribute(values, attr.itemSize));
            offset += attr.itemSize;
        }
        return {region, geometry: piece};
    });
}
