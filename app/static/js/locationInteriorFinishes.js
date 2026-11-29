import { floorVisualPose, structureBuildingId, structureLevel, structurePose } from './locationArchitecture.js';

export const STAIRWELL_WALL_FINISH = {
    material: 'cc0_painted_plaster_wall', tint: '#c7c4b5', lowerTint: '#548479', lowerHeight: 1.24,
};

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

export function planInteriorFinishes(objects, {buildingId, level, room, rooms, objectId, scoped = Boolean(room), wall, floor, allWallFaces}) {
    const areas = roomRectangles((room ? [room] : rooms).flatMap(entry => entry.finishCells || entry.cells));
    const changes = [];
    for (const object of objects) {
        if(objectId!=null&&object.id!==objectId)continue;
        const type = object.type;
        const finish = type === 'wall' ? wall : type === 'floor' ? floor : null;
        if (!finish || structureBuildingId(object) !== buildingId || structureLevel(object) !== level) continue;
        if (!scoped && (type === 'floor' || allWallFaces)) {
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
        const existing = Array.isArray(object.properties?.interior_finishes) ? object.properties.interior_finishes : [];
        const frame = [x, z, angle];
        const previous = scoped ? existing.filter(region =>
            JSON.stringify(region.frame) !== JSON.stringify(frame) || JSON.stringify(region.areas) !== JSON.stringify(near)) : [];
        const layers = [{frame, areas:near, material:finish.material, tint:finish.tint}];
        if (finish.lowerTint) layers.push({...layers[0],tint:finish.lowerTint,maxY:finish.lowerHeight});
        changes.push({object, properties: {interior_finishes: [...previous, ...layers]}});
    }
    return changes;
}

export function applyGeneratedApartmentFinishes(objects, rooms, {buildingId, level, seed}) {
    const styles = [
        {wall: 'cc0_wallpaper_19', tint:'#d6cabb', floor:'cc0_woodfloor034'},
        {wall: 'cc0_painted_plaster_wall', tint:'#c0cbb6', floor:'cc0_laminate_floor_02'},
        {wall: 'cc0_wallpaper_18', tint:'#a9bcc9', floor:'cc0_old_linoleum_flooring_01'},
        {wall: 'cc0_wallpaper_6', tint:'#c1ac91', floor:'cc0_laminate_floor'},
    ];
    const seedOffset = Array.from(String(seed)).reduce((sum, character) => sum + character.codePointAt(0), 0);
    for (const group of new Set(rooms.map(room => room.group).filter(Boolean))) {
        const number = Number(group.match(/\d+$/)[0]);
        const shared = group.startsWith('Подъезд ');
        const style = styles[(seedOffset + number + level) % styles.length];
        const wall = shared ? STAIRWELL_WALL_FINISH
            : {material:style.wall,tint:style.tint};
        const floor = {material:shared?'megascans_concrete_floor':style.floor};
        const groupRooms = rooms.filter(room => room.group === group);
        for (const {object, properties} of planInteriorFinishes(objects,
            {buildingId, level, rooms:groupRooms, scoped:true, wall, floor})) Object.assign(object.properties,properties);
        for (const room of groupRooms.filter(room => room.name.endsWith(' · Санузел'))) {
            for (const {object, properties} of planInteriorFinishes(objects, {buildingId, level, room, rooms:groupRooms,
                wall:{material:'cc0_rounded_square_tiled_wall'},floor:{material:'cc0_interior_tiles'}})) {
                Object.assign(object.properties,properties);
            }
        }
    }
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
        const band=region.wallBand;
        for (const [left, top, right, bottom] of band ? [[0,0,0,0]] : region.areas) {
            const along=p=>(p[0]-band.x)*band.axis.x+(p[1]-band.z)*band.axis.z;
            const across=p=>band.side*((p[0]-band.x)*band.normal.x+(p[1]-band.z)*band.normal.z);
            const distances = band ? [p=>along(p)-band.from,p=>band.to-along(p),across]
                : [p => p[0] - left, p => right - p[0], p => p[1] - top, p => bottom - p[1]];
            if (Number.isFinite(region.maxY)) distances.push(p => region.maxY - p[2]);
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

export function updateWallFinishSections(saved, {side,from,to,finish,lower=false}) {
    const next=(Array.isArray(saved)?saved:[]).flatMap(section=>{
        if(section.side!==side||Number.isFinite(section.maxY)!==lower||section.to<=from||section.from>=to)return [section];
        return [section.from<from?{...section,to:from}:null, section.to>to?{...section,from:to}:null].filter(Boolean);
    });
    if(finish)next.push({side,from,to,...finish});
    return next;
}

export function splitInteriorFinishGeometry(THREE, geometry, mesh, wall, finishes, includeReveal = false, roomPadding = .08) {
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
        const point = (v, {frame, axis, normal: across, elevation = 0, wallBand}) => {
            const x = v[positionOffset] * mesh.scale.x + mesh.position.x;
            const z = v[positionOffset + 2] * mesh.scale.z + mesh.position.z + side * (wallBand ? .08 : roomPadding);
            return [frame[0] + x * axis + z * across, frame[1] - x * across + z * axis,
                v[positionOffset + 1] * mesh.scale.y + mesh.position.y + elevation];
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
