const DEFAULT_DIMENSIONS = {
    wall: { width: 3, depth: 0.2, height: 2.4 },
    door: { width: 0.9, depth: 0.18, height: 2 },
    window: { width: 1.2, depth: 0.14, height: 1 },
    floor: { width: 2, depth: 2, height: 0.12 },
    ceiling: { width: 2, depth: 2, height: 0.12 },
    roof: { width: 2, depth: 2, height: 0.13 },
    stairs: { width: 1.2, depth: 3.6, height: 2.4 },
    ladder: { width: 0.9, depth: 0.9, height: 2.4 },
    hatch: { width: 1, depth: 1, height: 0.08 },
    floor_opening: { width: 1, depth: 1, height: 0.05 },
};

// Bottom-centred geometry, shared by placement previews and saved objects.
export function stairStepPlan({ width, depth, height }) {
    const count = Math.max(1, Math.ceil(height / 0.2));
    return Array.from({ length: count }, (_, index) => ({
        width, depth: depth / count, height: height * (index + 1) / count,
        z: -depth / 2 + depth * (index + 0.5) / count,
    }));
}

export const STOREY_HEIGHT = 2.4;

export function structureLevel(object) {
    const level = Number(object?.properties?.level ?? object?.level);
    return Number.isInteger(level) ? level : 0;
}

export function storeyPlan({ buildingId, sourceLevel, targetLevel, mode = 'copy', seed = 0 }, objects) {
    if (!buildingId || !Number.isInteger(sourceLevel) || !Number.isInteger(targetLevel)) return { error: 'Укажите здание и целочисленные уровни' };
    const peers = (objects || []).filter(o => structureBuildingId(o) === buildingId);
    if (peers.some(o => structureLevel(o) === targetLevel)) return { error: 'Этот этаж уже существует' };
    const source = peers.filter(o => structureLevel(o) === sourceLevel);
    const floors = source.filter(o => o.type === 'floor');
    if (!floors.length) return { error: 'На исходном этаже нет пола' };
    if (!['copy', 'empty', 'layout'].includes(mode)) return { error: 'Неизвестный вариант этажа' };
    const inside = (x, z) => floors.some(f => {
        const p = structurePose(f), dx = x - p.x, dz = z - p.z;
        return Math.abs(dx * p.axis.x + dz * p.axis.z) < p.width / 2 - .001
            && Math.abs(dx * p.normal.x + dz * p.normal.z) < p.depth / 2 - .001;
    });
    const exterior = source.filter(o => o.type === 'wall' && (() => {
        const p = structurePose(o), distance = p.depth / 2 + .05;
        // Sample the whole segment: a wall can border several floor sections.
        return [-.4, 0, .4].some(t => {
            const x = p.x + p.axis.x * p.width * t, z = p.z + p.axis.z * p.width * t;
            return inside(x + p.normal.x * distance, z + p.normal.z * distance)
                !== inside(x - p.normal.x * distance, z - p.normal.z * distance);
        });
    })());
    const copy = o => {
        const properties = JSON.parse(JSON.stringify(o.properties || {}));
        delete properties.generated_floor_spec;
        if (Array.isArray(properties.contents)) properties.contents = [];
        properties.level = targetLevel;
        properties.building_id = buildingId;
        if(properties.roof_group)properties.roof_group=`${properties.roof_group}-level-${targetLevel}`;
        for(const profile of [properties.roof_section,properties.roof_wall]) {
            if(Array.isArray(profile?.bodies))for(const body of profile.bodies)body.level+=targetLevel-sourceLevel;
        }
        if(properties.roof_section)properties.roof_section.level=(properties.roof_section.level??sourceLevel)+targetLevel-sourceLevel;
        if(properties.roof_wall?.frame)properties.roof_wall.frame.level+=targetLevel-sourceLevel;
        return { name: o.name || o.type, type: o.type, tile_x: o.tile_x, tile_y: o.tile_y, properties };
    };
    const selected = mode === 'copy' ? source : source.filter(o => ['floor','roof','ceiling'].includes(o.type) || exterior.includes(o)
        || ['door', 'window'].includes(o.type) && exterior.some(w => doorOnWall(o, w)));
    const result = selected.map(copy);
    if (mode === 'layout') floors.forEach((floor, index) => {
        const p = structurePose(floor);
        if (p.width < 3 || p.depth < 3) return;
        const shift = ((Number(seed) + index) % 2 ? -.15 : .15) * p.depth;
        const x = p.x + p.normal.x * shift, z = p.z + p.normal.z * shift;
        const tile_x = Math.floor(x), tile_y = Math.floor(z);
        const common = { building_id: buildingId, level: targetLevel, rotation: p.angle,
            offset_x: x - tile_x - .5, offset_z: z - tile_y - .5,
            elevation: floor.properties?.elevation || 0 };
        result.push({ type: 'wall', name: 'Перегородка нового этажа', tile_x, tile_y,
            properties: { ...common, dimensions: {width:p.width, depth:.12, height:STOREY_HEIGHT}, visual_asset:'inner_wall' } },
        { type: 'door', name: 'Проём перегородки', tile_x, tile_y,
            properties: { ...common, dimensions:{width:.9,depth:.18,height:2}, visual_asset:'opening', is_open:true, interactions:[] } });
    });
    return { objects: result };
}

export const surfaceHasBreach = object => object?.properties?.surface_state === 'breached';
export const surfaceBreachVariant = object => object?.properties?.surface_breach_variant ?? Math.abs(Number(object?.id) || 0) % 4;

// Нормированные сечения проёма. Те же точки используются в location_navigation.py.
const slabFracture = [
    [-.37, -.11, -.11], [-.30, -.23, .17], [-.18, -.30, .29],
    [-.13, -.24, .35], [-.04, -.37, .28], [.06, -.31, .30],
    [.12, -.34, .19], [.21, -.22, .27], [.29, -.25, .18],
    [.35, -.12, .09], [.38, .015, .015],
];
const slabFractures = [slabFracture,
    [[-.43,-.02,-.02],[-.34,-.17,.10],[-.20,-.15,.21],[-.06,-.22,.13],[.04,-.18,.20],
        [.17,-.14,.11],[.29,-.18,.08],[.42,-.05,-.05]],
    [[-.28,.09,.09],[-.24,-.24,.21],[-.20,-.35,.32],[-.08,-.31,.41],[.01,-.27,.34],
        [.15,-.19,.28],[.26,-.13,.16],[.34,-.05,-.05]],
    [[-.41,-.14,-.14],[-.36,-.31,.02],[-.24,-.36,.08],[-.19,-.25,.19],[-.03,-.32,.20],
        [.08,-.20,.30],[.15,-.24,.23],[.28,-.08,.30],[.36,.15,.15]],
];

function slabFractureProfile(width, depth, id) {
    const variant = Math.abs(Number(id) || 0) % 4;
    const outline = slabFractures[Math.floor(Math.abs(Number(id) || 0) / 4) % slabFractures.length];
    const mirrored = variant >= 2;
    const entries = mirrored ? [...outline].reverse() : outline;
    return entries.map(([x, low, high]) => [
        (mirrored ? -x : x) * width,
        (variant % 2 ? -high : low) * depth,
        (variant % 2 ? -low : high) * depth,
    ]);
}

function clipFractureBand(polygon, distance) {
    const result = [];
    for (let i = 0; i < polygon.length; i++) {
        const a = polygon[i], b = polygon[(i + 1) % polygon.length];
        const before = distance(a), after = distance(b);
        if (before >= 0) result.push(a);
        if (before * after < 0) {
            const t = before / (before - after);
            result.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        }
    }
    return result;
}

function fracturePieces(part, profile) {
    const minX = part.x - part.width / 2, maxX = part.x + part.width / 2;
    const minZ = part.z - part.depth / 2, maxZ = part.z + part.depth / 2;
    const pieces = [];
    let cursor = minX;
    const keepRect = (from, to) => {
        if (to > from) pieces.push({...part, x:(from + to) / 2, width:to - from});
    };
    for (let i = 1; i < profile.length; i++) {
        const [x0, lo0, hi0] = profile[i - 1], [x1, lo1, hi1] = profile[i];
        const from = Math.max(x0, minX), to = Math.min(x1, maxX);
        if (from >= to) continue;
        keepRect(cursor, from);
        cursor = to;
        const interpolate = (a, b, x) => a + (b - a) * (x - x0) / (x1 - x0);
        const band = [[from,minZ], [to,minZ], [to,maxZ], [from,maxZ]];
        const split = [clipFractureBand(band, ([x,z])=>interpolate(lo0,lo1,x)-z),
            clipFractureBand(band, ([x,z])=>z-interpolate(hi0,hi1,x))];
        for (const polygon of split) {
            if (polygon.length < 3) continue;
            const area = polygon.reduce((sum, [x, z], index) => {
                const [nx, nz] = polygon[(index + 1) % polygon.length];
                return sum + x * nz - z * nx;
            }, 0);
            if (area <= .000001) continue;
            const xs = polygon.map(([x])=>x), zs = polygon.map(([,z])=>z);
            const a = Math.min(...xs), b = Math.max(...xs), c = Math.min(...zs), d = Math.max(...zs);
            pieces.push({x:(a+b)/2, z:(c+d)/2, width:b-a, depth:d-c, polygon});
        }
    }
    keepRect(cursor, maxX);
    return pieces;
}

export function slabWithBreach(width, depth, id, part = {x:0, z:0, width, depth}) {
    return fracturePieces(part, slabFractureProfile(width, depth, id));
}

export function slabBreachOutline(width, depth, id) {
    const profile = slabFractureProfile(width,depth,id);
    return profile.map(([x,low])=>[x,low]).concat(profile.slice(1,-1).reverse().map(([x,,high])=>[x,high]));
}

export function floorPartContains(part, x, z) {
    if (Math.abs(x-part.x) > part.width/2+1e-7 || Math.abs(z-part.z) > part.depth/2+1e-7) return false;
    return !part.polygon || part.polygon.every(([a,b], i, points)=>{
        const [c,d] = points[(i+1)%points.length];
        return (c-a)*(z-b) - (d-b)*(x-a) >= -1e-7;
    });
}

// От отметки пола вверх. Смещение кромок повторяет уступы сломанной стены.
const wallFracture = [
    [0, -.20, .27], [.11, -.23, .23], [.21, -.22, .28],
    [.29, -.29, .25], [.42, -.27, .34], [.51, -.36, .32],
    [.64, -.33, .39], [.72, -.42, .36], [.85, -.39, .42],
    [.92, -.47, .42], [1, -.50, .47],
];

const generatedWallFractures = [
    [[0,-.21,.37],[.13,-.25,.34],[.29,-.23,.43],[.47,-.34,.34],[.62,-.36,.26],[.79,-.47,.29],[1,-.47,.16]],
    [[0,-.32,.18],[.16,-.28,.21],[.34,-.40,.23],[.46,-.46,.31],[.61,-.43,.41],[.82,-.31,.47],[1,-.25,.48]],
    [[0,-.30,.29],[.16,-.37,.25],[.32,-.43,.38],[.53,-.35,.45],[.69,-.40,.42],[.86,-.33,.33],[1,-.34,.31]],
];

function wallFractureProfile(id) {
    if (typeof id === 'object') return generatedWallFractures[id?.properties?.structural_damage?.profile]
        || wallFractureProfile(surfaceBreachVariant(id));
    return Math.abs(Number(id) || 0) % 2 ? wallFracture.map(([y,low,high])=>[y,-high,-low]) : wallFracture;
}

export function wallBreachBounds(id, height = null) {
    const profile = wallFractureProfile(id);
    if (height == null) return [Math.max(...profile.map(row=>row[1])),Math.min(...profile.map(row=>row[2]))];
    const y = Math.max(0, Math.min(1, height));
    const index = profile.findIndex(([value], i)=>i>0 && value>=y);
    const [a,left,right] = profile[index-1], [b,nextLeft,nextRight] = profile[index];
    const t = (y-a)/(b-a);
    return [left+(nextLeft-left)*t,right+(nextRight-right)*t];
}

export function wallBreachPolygons(wall, pose, spans) {
    const profile = wallFractureProfile(wall).map(([y,low,high])=>[y*pose.height,low*pose.width,high*pose.width]);
    return spans.flatMap(({start,end,bottom,top}) =>
        fracturePieces({x:(bottom+top)/2, z:(start+end)/2, width:top-bottom, depth:end-start}, profile)
            .map(part=>part.polygon || slabPartPolygon(part))
            .map(polygon=>polygon.map(([vertical,along])=>[along,vertical])));
}

export function slabPartPolygon({x,z,width,depth,polygon}) {
    return polygon || [[x-width/2,z-depth/2],[x+width/2,z-depth/2],[x+width/2,z+depth/2],[x-width/2,z+depth/2]];
}

export function floorBreachSize(floor, pose) {
    const scale=Math.max(.15,Math.min(1,Number(floor.properties?.surface_breach_scale)||1));
    return [pose.width*scale,pose.depth*scale];
}

export function protectGeneratedFloorSupports(objects) {
    const repaired = new Set();
    const mark = (level, x, z) => `${level}:${x.toFixed(3)}:${z.toFixed(3)}`;
    const walls = objects.filter(object => ['wall', 'door'].includes(object.type) && !surfaceHasBreach(object))
        .map(object => ({object, pose:structurePose(object)}));
    for (const floor of objects) {
        if (floor.type !== 'floor' || !floor.properties?.building_generation || !surfaceHasBreach(floor)) continue;
        const level = structureLevel(floor), p = structurePose(floor);
        const [width, depth] = floorBreachSize(floor, p);
        const outline = slabBreachOutline(width, depth, surfaceBreachVariant(floor));
        const minX = Math.min(...outline.map(([x])=>x)), maxX = Math.max(...outline.map(([x])=>x));
        const minZ = Math.min(...outline.map(([,z])=>z)), maxZ = Math.max(...outline.map(([,z])=>z));
        const x = p.x + (minX+maxX)/2*p.axis.x + (minZ+maxZ)/2*p.normal.x;
        const z = p.z + (minX+maxX)/2*p.axis.z + (minZ+maxZ)/2*p.normal.z;
        const underWall = walls.some(({object,pose})=>structureLevel(object)===level &&
            structureBuildingId(object)===structureBuildingId(floor) &&
            [p.axis,p.normal,pose.axis,pose.normal].every(axis=>{
                const project = q => Math.abs(axis.x*q.x + axis.z*q.z);
                const radius = project(p.axis)*(maxX-minX)/2 + project(p.normal)*(maxZ-minZ)/2
                    + project(pose.axis)*pose.width/2 + project(pose.normal)*pose.depth/2;
                return project({x:pose.x-x,z:pose.z-z}) < radius+.04;
            }));
        if (!underWall) continue;
        delete floor.properties.surface_state;
        delete floor.properties.surface_breach_variant;
        delete floor.properties.surface_breach_scale;
        repaired.add(mark(level,p.x,p.z));
    }
    return objects.filter(object=>{
        if (object.properties?.follows_slab_breach) {
            const p=structurePose(object);
            return !repaired.has(mark(structureLevel(object),p.x,p.z));
        }
        const source=object.properties?.structural_debris;
        return source?.source!=='floor'||!repaired.has(mark(source.source_level,source.source_x,source.source_z));
    });
}

export function floorSlabParts(floor, objects, p = floorVisualPose(floor, objects)) {
    let parts = [{x:0,z:0,width:p.width,depth:p.depth}];
    for (const stair of objects || []) {
        if (!(['stairs','ladder'].includes(stair.type) && structureLevel(stair) + 1 === structureLevel(floor)
            || ['hatch','floor_opening'].includes(stair.type) && !stair.properties?.follows_slab_breach
                && structureLevel(stair) === structureLevel(floor))
            || structureBuildingId(stair) !== structureBuildingId(floor)) continue;
        const s = structurePose(stair), corners = [];
        for (const a of [-1,1]) for (const b of [-1,1]) {
            const dx = s.x + a*s.width/2*s.axis.x + b*s.depth/2*s.normal.x - p.x;
            const dz = s.z + a*s.width/2*s.axis.z + b*s.depth/2*s.normal.z - p.z;
            corners.push([dx*p.axis.x+dz*p.axis.z, dx*p.normal.x+dz*p.normal.z]);
        }
        const minX=Math.min(...corners.map(c=>c[0])),maxX=Math.max(...corners.map(c=>c[0]));
        const minZ=Math.min(...corners.map(c=>c[1])),maxZ=Math.max(...corners.map(c=>c[1]));
        parts = parts.flatMap(r => {
            const x0=r.x-r.width/2,x1=r.x+r.width/2,z0=r.z-r.depth/2,z1=r.z+r.depth/2;
            const a=Math.max(x0,minX),b=Math.min(x1,maxX),c=Math.max(z0,minZ),d=Math.min(z1,maxZ);
            if(a>=b||c>=d)return [r];
            return [[x0,a,z0,z1],[b,x1,z0,z1],[a,b,z0,c],[a,b,d,z1]]
                .filter(([l,h,t,u])=>h-l>.001&&u-t>.001)
                .map(([l,h,t,u])=>({x:(l+h)/2,z:(t+u)/2,width:h-l,depth:u-t}));
        });
    }
    return surfaceHasBreach(floor)
        ? parts.flatMap(part => slabWithBreach(...floorBreachSize(floor,p), surfaceBreachVariant(floor), part))
        : parts;
}

export function structureLevelOffset(object) {
    return structureLevel(object) * STOREY_HEIGHT;
}

export function structureBuildingId(object) {
    const id = object?.properties?.building_id;
    return id == null ? null : String(id).trim() || null;
}

export function sameBuildingLevel(a, b) {
    return structureLevel(a) === structureLevel(b)
        && structureBuildingId(a) === structureBuildingId(b);
}

export function nextStoreyFloors(source, objects) {
    if (source?.type !== 'floor') return { error: 'Выберите пол первого этажа' };
    const buildingId = structureBuildingId(source);
    if (!buildingId) return { error: 'Сначала назначьте ID старому зданию и его элементам' };
    if (structureLevel(source) !== 0) return { error: 'Пока поддерживаются только два этажа' };
    const floors = (objects || []).filter(object => object.type === 'floor'
        && structureBuildingId(object) === buildingId);
    const upper = floors.filter(object => structureLevel(object) === 1);
    const sameFootprint = (a, b) => {
        const p = structurePose(a);
        const q = structurePose(b);
        return Math.abs(p.x - q.x) < 0.001 && Math.abs(p.z - q.z) < 0.001
            && Math.abs(p.width - q.width) < 0.001 && Math.abs(p.depth - q.depth) < 0.001
            && Math.abs(p.angle - q.angle) < 0.001;
    };
    const lower = floors.filter(object => structureLevel(object) === 0);
    const missing = lower.filter((object, index) => !upper.some(other => sameFootprint(object, other))
        && !lower.slice(0, index).some(other => sameFootprint(object, other)));
    if (!missing.length) return { error: 'Перекрытие второго этажа уже существует' };
    // Compatibility entry point for old integrations that fill missing upper slabs.
    return storeyPlan({buildingId,sourceLevel:0,targetLevel:1,mode:'copy'}, missing);
}

export function structurePose(object) {
    const properties = object?.properties || {};
    const dimensions = { ...(DEFAULT_DIMENSIONS[object?.type] || DEFAULT_DIMENSIONS.wall), ...(properties.dimensions || {}) };
    const angle = Number(properties.rotation || 0);
    return {
        x: Number(object?.tile_x || 0) + 0.5 + Number(properties.offset_x || 0),
        z: Number(object?.tile_y || 0) + 0.5 + Number(properties.offset_z || 0),
        angle,
        axis: { x: Math.cos(angle), z: -Math.sin(angle) },
        normal: { x: Math.sin(angle), z: Math.cos(angle) },
        width: Number(dimensions.width),
        depth: Number(dimensions.depth),
        height: Number(dimensions.height),
    };
}

export function tiltedStructureSize({width,depth,height}, pitch=0, roll=0) {
    const cx=Math.abs(Math.cos(pitch)),sx=Math.abs(Math.sin(pitch));
    const cz=Math.abs(Math.cos(roll)),sz=Math.abs(Math.sin(roll));
    return {width:cz*width+sz*height,depth:sx*(sz*width+cz*height)+cx*depth,
        height:cx*(sz*width+cz*height)+sx*depth};
}

// Перекрытия с провалами не задают этажность кровли. При замене сохраняем
// контур существующих верхних корпусов, а не накрываем каждый нижний пол.
export function upperRoofFootprints(objects) {
    const structure = objects.filter(o => ['floor', 'wall'].includes(o.type) && !o.properties?.roof_joint);
    const levels = structure.map(structureLevel).filter(level => level >= 0);
    if (!levels.length) return { error: 'У здания нет надземных этажей' };
    const level = Math.max(...levels), rects = new Map();
    const add = (x, z, width, depth) => {
        const rect = {x, z, width, depth};
        rects.set([x,z,width,depth].map(v => v.toFixed(5)).join(':'), rect);
    };
    for (const roof of objects.filter(o => o.type === 'roof' && structureLevel(o) === level)) {
        const section = roof.properties?.roof_section, body = section?.bodies?.[section.owner];
        if (!body || body.level !== section.level || !section.origin) continue;
        const pose = structurePose(roof), angle = pose.angle - (section.angle || 0);
        if (Math.abs(Math.sin(2 * angle)) > .0001) return {error: 'Сначала выровняйте корпуса по ортогональным осям'};
        const corners = [[body.x,body.z],[body.x+body.width,body.z],
            [body.x+body.width,body.z+body.depth],[body.x,body.z+body.depth]].map(([x,z]) => {
            const dx=x-section.origin[0], dz=z-section.origin[1];
            return [pose.x+dx*Math.cos(angle)+dz*Math.sin(angle),pose.z-dx*Math.sin(angle)+dz*Math.cos(angle)];
        });
        const xs=corners.map(p=>p[0]), zs=corners.map(p=>p[1]);
        add(Math.min(...xs),Math.min(...zs),Math.max(...xs)-Math.min(...xs),Math.max(...zs)-Math.min(...zs));
    }
    if (!rects.size) for (const floor of structure.filter(o => o.type === 'floor' && structureLevel(o) === level)) {
        const p=structurePose(floor);
        if (Math.abs(Math.sin(2*p.angle)) > .0001) return {error: 'Сначала выровняйте корпуса по ортогональным осям'};
        const width=Math.abs(p.axis.x)*p.width+Math.abs(p.normal.x)*p.depth;
        const depth=Math.abs(p.axis.z)*p.width+Math.abs(p.normal.z)*p.depth;
        add(p.x-width/2,p.z-depth/2,width,depth);
    }
    return rects.size ? {level,rects:[...rects.values()]} : {error:'На верхнем этаже нет пола или сохранённого контура крыши'};
}

export function floorVisualPose(object, objects) {
    const pose = structurePose(object);
    const wallGap = 0.01;
    let minAlong = -pose.width / 2;
    let maxAlong = pose.width / 2;
    let minAcross = -pose.depth / 2;
    let maxAcross = pose.depth / 2;
    for (const wall of objects || []) {
        if (wall.type !== 'wall' || !sameBuildingLevel(object, wall)) continue;
        const edge = structurePose(wall);
        const dx = edge.x - pose.x;
        const dz = edge.z - pose.z;
        const along = dx * pose.axis.x + dz * pose.axis.z;
        const across = dx * pose.normal.x + dz * pose.normal.z;
        const parallel = Math.abs(edge.axis.x * pose.axis.x + edge.axis.z * pose.axis.z);
        // Trimming a whole slab edge is safe only when the wall covers it
        // completely. A partial wall can border a courtyard while the rest of
        // that edge joins another wing; shortening it all opens a floor gap.
        if (parallel >= 0.98 && Math.abs(along) + pose.width / 2 <= edge.width / 2 + wallGap
            && Math.abs(Math.abs(across) - pose.depth / 2) <= 0.2) {
            if (across < 0) minAcross = Math.max(minAcross, across + edge.depth / 2 + wallGap);
            else maxAcross = Math.min(maxAcross, across - edge.depth / 2 - wallGap);
        } else if (parallel <= 0.02 && Math.abs(across) + pose.depth / 2 <= edge.width / 2 + wallGap
            && Math.abs(Math.abs(along) - pose.width / 2) <= 0.2) {
            if (along < 0) minAlong = Math.max(minAlong, along + edge.depth / 2 + wallGap);
            else maxAlong = Math.min(maxAlong, along - edge.depth / 2 - wallGap);
        }
    }
    const shiftAlong = (minAlong + maxAlong) / 2;
    const shiftAcross = (minAcross + maxAcross) / 2;
    return {
        ...pose,
        x: pose.x + shiftAlong * pose.axis.x + shiftAcross * pose.normal.x,
        z: pose.z + shiftAlong * pose.axis.z + shiftAcross * pose.normal.z,
        width: maxAlong - minAlong,
        depth: maxAcross - minAcross,
    };
}

export function floorFitPlan(floor, objects, blueprint = null) {
    if (floor?.type !== 'floor' || !structureBuildingId(floor)) {
        return { error: 'Выберите пол с назначенным зданием' };
    }
    const peers = (objects || []).filter(object => object.type === 'floor' && sameBuildingLevel(floor, object));
    if (peers.length !== 1) return { error: 'Этаж содержит несколько полов: выберите контур сегмента вручную' };
    const walls = (objects || []).filter(object => object.type === 'wall' && sameBuildingLevel(floor, object));
    if (walls.length < 4) return { error: 'Для точной подгонки нужны четыре стороны здания на этом этаже' };
    const base = structurePose(floor);
    const blueprintPose = blueprint?.type === 'floor' && sameBuildingLevel(floor, blueprint)
        ? structurePose(blueprint) : null;
    const angles = [...new Set([blueprintPose?.angle, base.angle, ...walls.map(wall => structurePose(wall).angle)]
        .filter(Number.isFinite))];
    const covers = (edges, coordinate, start, end) => {
        const intervals = edges.filter(edge => Math.abs(edge.coordinate - coordinate) < 0.12)
            .sort((a, b) => a.start - b.start);
        if (!intervals.some(interval => interval.end - interval.start >= (end - start) * 0.5)) return false;
        let cursor = start;
        for (const interval of intervals) {
            if (interval.start > cursor + 0.12) return false;
            cursor = Math.max(cursor, interval.end);
        }
        return cursor >= end - 0.12;
    };
    for (const angle of angles) {
        const axis = { x: Math.cos(angle), z: -Math.sin(angle) };
        const normal = { x: Math.sin(angle), z: Math.cos(angle) };
        const alongWalls = [];
        const acrossWalls = [];
        for (const wall of walls) {
            const edge = structurePose(wall);
            const along = edge.x * axis.x + edge.z * axis.z;
            const across = edge.x * normal.x + edge.z * normal.z;
            const parallel = Math.abs(edge.axis.x * axis.x + edge.axis.z * axis.z);
            if (parallel > 0.995) alongWalls.push({ coordinate: across,
                start: along - edge.width / 2, end: along + edge.width / 2 });
            else if (parallel < 0.005) acrossWalls.push({ coordinate: along,
                start: across - edge.width / 2, end: across + edge.width / 2 });
        }
        if (alongWalls.length < 2 || acrossWalls.length < 2) continue;
        const minAlong = Math.min(...acrossWalls.map(edge => edge.coordinate));
        const maxAlong = Math.max(...acrossWalls.map(edge => edge.coordinate));
        const minAcross = Math.min(...alongWalls.map(edge => edge.coordinate));
        const maxAcross = Math.max(...alongWalls.map(edge => edge.coordinate));
        const width = maxAlong - minAlong;
        const depth = maxAcross - minAcross;
        const floorAlong = base.x * axis.x + base.z * axis.z;
        const floorAcross = base.x * normal.x + base.z * normal.z;
        if (![width, depth, floorAlong, floorAcross].every(Number.isFinite)
            || width <= 0 || depth <= 0 || width > 30 || depth > 30
            || floorAlong < minAlong - 0.5 || floorAlong > maxAlong + 0.5
            || floorAcross < minAcross - 0.5 || floorAcross > maxAcross + 0.5
            || !covers(alongWalls, minAcross, minAlong, maxAlong)
            || !covers(alongWalls, maxAcross, minAlong, maxAlong)
            || !covers(acrossWalls, minAlong, minAcross, maxAcross)
            || !covers(acrossWalls, maxAlong, minAcross, maxAcross)) continue;
        const centerAlong = (minAlong + maxAlong) / 2;
        const centerAcross = (minAcross + maxAcross) / 2;
        const contour = { x: centerAlong * axis.x + centerAcross * normal.x,
            z: centerAlong * axis.z + centerAcross * normal.z, angle, width, depth };
        if (blueprintPose && Math.abs(blueprintPose.x - contour.x) < 0.12
            && Math.abs(blueprintPose.z - contour.z) < 0.12
            && Math.abs(blueprintPose.width - width) < 0.12
            && Math.abs(blueprintPose.depth - depth) < 0.12) return { pose: blueprintPose };
        return { pose: contour };
    }
    return { error: 'Замкнутый прямоугольный контур стен не найден; подгонка отменена' };
}

export function floorEntrancePoint(pose, objects, floor = null) {
    const halfWidth = pose.width / 2;
    const halfDepth = pose.depth / 2;
    for (const object of objects || []) {
        if (object?.type !== 'door' || (floor && !sameBuildingLevel(floor, object))) continue;
        const door = structurePose(object);
        const dx = door.x - pose.x;
        const dz = door.z - pose.z;
        const along = dx * pose.axis.x + dz * pose.axis.z;
        const across = dx * pose.normal.x + dz * pose.normal.z;
        if (Math.abs(along) > halfWidth + 0.5 || Math.abs(across) > halfDepth + 0.5) continue;
        if (Math.min(Math.abs(Math.abs(along) - halfWidth),
            Math.abs(Math.abs(across) - halfDepth)) > 0.5) continue;
        return [Math.max(-halfWidth, Math.min(halfWidth, along)),
            Math.max(-halfDepth, Math.min(halfDepth, across))];
    }
    return null;
}

export function doorOnWall(door, wall) {
    if (!sameBuildingLevel(door, wall)) return null;
    const a = structurePose(wall);
    const b = structurePose(door);
    const parallel = Math.abs(a.axis.x * b.axis.x + a.axis.z * b.axis.z);
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const along = dx * a.axis.x + dz * a.axis.z;
    const away = Math.abs(dx * a.normal.x + dz * a.normal.z);
    const wallElevation = Number(wall.properties?.elevation || 0);
    const doorElevation = Number(door.properties?.elevation || 0);
    const bottom = doorElevation - wallElevation;
    if ((door.type === 'window' ? bottom < 0 || bottom + b.height > a.height + 0.15 : Math.abs(bottom) > 0.15)
        || parallel < 0.94 || away > (a.depth + b.depth) / 2 + 0.12
        || Math.abs(along) > (a.width + b.width) / 2) return null;
    return { along, width: b.width, height: b.height, bottom };
}

export function openingHasInfill(object) {
    const p = object.properties || {};
    if (object.type === 'door') return p.has_door ?? (p.visual_asset !== 'opening');
    if (object.type === 'window') return p.has_glass ?? !(p.is_open
        && ['damaged','ruins'].includes(p.building_generation?.condition));
    return null;
}

export function openingHostWall(opening, objects) {
    const openingPose = structurePose(opening);
    let best = null, bestScore = -Infinity;
    for (const wall of objects || []) {
        if (wall?.type !== 'wall') continue;
        const cut = doorOnWall(opening, wall);
        if (!cut) continue;
        const pose = structurePose(wall);
        const overlap = Math.min(pose.width / 2, cut.along + cut.width / 2)
            - Math.max(-pose.width / 2, cut.along - cut.width / 2);
        const away = (openingPose.x - pose.x) * pose.normal.x + (openingPose.z - pose.z) * pose.normal.z;
        const score = overlap - Math.abs(away);
        if (score > bestScore) { best = wall; bestScore = score; }
    }
    return best;
}

export function doorFrameStyle(door, objects) {
    const doorPose = structurePose(door);
    const wall = openingHostWall(door, objects);
    if (!wall) {
        return { inWall: false, height: doorPose.height + 0.12,
            depth: doorPose.depth + 0.08, bottom: 0, color: '#4e3829' };
    }
    const wallPose = structurePose(wall);
    return {
        inWall: true,
        height: wallPose.height,
        depth: wallPose.depth + 0.04,
        bottom: Number(wall.properties?.elevation || 0) - Number(door.properties?.elevation || 0),
        color: wall.properties?.color || '#aa8866',
    };
}

export function doorTrimLayout(width, height, frame, jamb = 0.09) {
    const openingHeight = frame.inWall ? Math.min(height, frame.bottom + frame.height) : height;
    const baseY = frame.inWall ? Math.max(0, frame.bottom) : 0;
    const inset = frame.inWall ? 0.006 : 0;
    const lintelY = frame.inWall ? openingHeight - 0.06 - inset : frame.bottom + frame.height - 0.06;
    const postBottom = frame.inWall ? baseY : frame.bottom;
    // Верхние торцы стоек примыкают к перемычке, чтобы лицевые грани не накладывались.
    const postHeight = Math.max(0.01, lintelY - 0.06 - postBottom);
    return {
        baseY,
        postX: frame.inWall ? width / 2 - jamb / 2 - inset : width / 2 + jamb / 2,
        postHeight,
        postY: postBottom + postHeight / 2,
        lintelWidth: frame.inWall ? width - 2 * inset : width + 2 * jamb,
        lintelY,
        pivotX: frame.inWall ? -width / 2 + jamb + 0.01 : -width / 2,
        panelWidth: frame.inWall ? Math.max(0.05, width - 2 * jamb - 0.02) : width,
        panelHeight: frame.inWall ? Math.max(0.05, openingHeight - baseY - 0.13) : height,
    };
}

export function openDoorLeafPose(door, objects) {
    if (door.type !== 'door' || !door.properties?.is_open || !openingHasInfill(door)) return null;
    const pose=structurePose(door), trim=doorTrimLayout(pose.width,pose.height,doorFrameStyle(door,objects));
    return {...pose, x:pose.x+pose.axis.x*trim.pivotX+pose.normal.x*trim.panelWidth/2,
        z:pose.z+pose.axis.z*trim.pivotX+pose.normal.z*trim.panelWidth/2,
        axis:pose.normal, normal:{x:-pose.axis.x,z:-pose.axis.z},
        width:trim.panelWidth, height:trim.panelHeight, elevation:trim.baseY};
}

export function houseWallWear(x, y, start, end, openings = [], levelOffset = 0) {
    const fade = (distance, range) => Math.max(0, 1 - distance / range);
    // Цоколь относится ко всему зданию, а не начинается заново на каждом этаже.
    const base = 0.055 * fade(y + levelOffset, 0.7);
    const corner = 0.025 * fade(Math.min(x - start, end - x), 0.7);
    let entrance = 0;
    for (const opening of openings) {
        if (opening.bottom > 0.15 || opening.top < 1.4) continue;
        const edge = Math.min(Math.abs(x - opening.start), Math.abs(x - opening.end));
        entrance = Math.max(entrance, fade(edge, 0.75) * fade(y, 1.8));
    }
    return Math.max(0.85, 1 - base - corner - 0.045 * entrance);
}

function intersection(a, b) {
    const determinant = a.axis.x * b.axis.z - a.axis.z * b.axis.x;
    if (Math.abs(determinant) < 0.4) return null;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    return {
        onA: (dx * b.axis.z - dz * b.axis.x) / determinant,
        onB: (dx * a.axis.z - dz * a.axis.x) / determinant,
    };
}

export function wallFinishSectors(wall, objects) {
    const pose=structurePose(wall),level=structureLevel(wall);
    const breaks=new Set([0,1]);
    for(const other of objects) {
        if(other===wall||other.type!=='wall'||structureLevel(other)!==level)continue;
        const otherPose=structurePose(other), crossing=intersection(pose,otherPose);
        if (!crossing||Math.abs(crossing.onB)>otherPose.width/2+pose.depth/2
            ||Math.abs(crossing.onA)>=pose.width/2-.04) continue;
        breaks.add(Math.round((crossing.onA/pose.width+.5)*1e5)/1e5);
    }
    const limits=[...breaks].sort((a,b)=>a-b);
    return limits.slice(1).map((to,index)=>({from:limits[index],to}));
}

function wallTakesOuterCorner(wall, other, a, b) {
    const exterior = Boolean(wall.properties?.exterior_wall);
    if (exterior !== Boolean(other.properties?.exterior_wall)) return exterior;
    const horizontalDifference = Math.abs(a.axis.x) - Math.abs(b.axis.x);
    if (Math.abs(horizontalDifference) > 0.1) return horizontalDifference > 0;
    return String(wall.id ?? '') < String(other.id ?? '');
}

// Смещение перегородки от границы клетки оставляет до 20 см за осью соседней стены.
const GENERATED_WALL_END_TOLERANCE = .23;

function generatedWallEndsAt(wall, pose, along, neighbours) {
    const side = Math.sign(along);
    const end = pose.width / 2;
    if (Math.abs(end - Math.abs(along)) > GENERATED_WALL_END_TOLERANCE) return false;
    const elevation = Number(wall.properties?.elevation) || 0;
    // Если за стыком есть ещё одно примыкание, этот отрезок соединяет обе стены.
    return !neighbours.some(({other, pose: next}) => {
        if (other === wall || !other.properties?.layout_generation
            || Math.abs((Number(other.properties.elevation) || 0) - elevation) > .02) return false;
        const crossing = intersection(pose, next);
        if (!crossing || Math.abs(pose.axis.x * next.normal.x + pose.axis.z * next.normal.z) < .999) return false;
        const distance = crossing.onA * side;
        return distance > Math.abs(along) + .025 && Math.abs(end - distance) <= GENERATED_WALL_END_TOLERANCE
            && Math.abs(crossing.onB) <= next.width / 2 + .02;
    });
}

export function wallVisualPlan(wall, objects) {
    const pose = structurePose(wall);
    let start = -pose.width / 2;
    let end = pose.width / 2;
    const neighbours=(objects||[]).filter(other=>other!==wall&&other?.type==='wall'&&sameBuildingLevel(wall,other)
        &&(wall.id==null||other.id!==wall.id)).map(other=>({other,pose:structurePose(other)}));
    const continued=[false,false];
    for(const {pose:otherPose} of neighbours) {
        const dx=otherPose.x-pose.x,dz=otherPose.z-pose.z;
        if(Math.abs(pose.axis.x*otherPose.axis.x+pose.axis.z*otherPose.axis.z)<.999
            ||Math.abs(dx*pose.normal.x+dz*pose.normal.z)>.02)continue;
        const along=dx*pose.axis.x+dz*pose.axis.z;
        if(Math.abs(Math.abs(along)-(pose.width+otherPose.width)/2)<.04)continued[along>0?1:0]=true;
    }
    const joined=continued.slice();
    for (const {other,pose:otherPose} of neighbours) {
        const meeting = intersection(pose, otherPose);
        if (!meeting || Math.abs(Math.abs(meeting.onA) - pose.width / 2) > 0.7) continue;
        const sign = meeting.onA >= 0 ? 1 : -1;
        const side = sign > 0 ? 1 : 0;
        const reachesSide = Math.abs(meeting.onB) <= otherPose.width / 2 + .02;
        const transverse = Math.abs(pose.axis.x*otherPose.normal.x + pose.axis.z*otherPose.normal.z);
        // У несущего пролёта может остаться короткий участок стены за точкой примыкания.
        // Пока он перекрывает толщину перегородки, это Т-стык, а не угол.
        const generatedCorner = wall.properties?.layout_generation && other.properties?.layout_generation && transverse > .999;
        const atOtherEnd = generatedCorner
            ? generatedWallEndsAt(other, otherPose, meeting.onB, neighbours)
            : otherPose.width / 2 - Math.abs(meeting.onB) < pose.depth / (2 * transverse) + .02;
        const atThisEnd = generatedCorner
            ? generatedWallEndsAt(wall, pose, meeting.onA, neighbours)
            : pose.width / 2 - Math.abs(meeting.onA) < otherPose.depth / (2 * transverse) + .02;
        const endsAtContinuedWall = atOtherEnd && neighbours.some(({pose:nextPose}) => {
            if (nextPose===otherPose || Math.abs(otherPose.axis.x*nextPose.axis.x+otherPose.axis.z*nextPose.axis.z)<.999) return false;
            const dx=nextPose.x-otherPose.x,dz=nextPose.z-otherPose.z;
            const along=dx*otherPose.axis.x+dz*otherPose.axis.z;
            return along*meeting.onB>0 && Math.abs(dx*otherPose.normal.x+dz*otherPose.normal.z)<.02
                && Math.abs(Math.abs(along)-(otherPose.width+nextPose.width)/2)<.04;
        });
        if (reachesSide && (!atOtherEnd || endsAtContinuedWall)) {
            if (generatedCorner && !atThisEnd) continue;
            if (continued[side] && endsAtContinuedWall && wallTakesOuterCorner(wall, other, pose, otherPose)) continue;
            const rise = (Number(other.properties?.elevation) || 0) - (Number(wall.properties?.elevation) || 0);
            if (rise > .02 || otherPose.height + rise < pose.height - .02 || surfaceHasBreach(other)
                || other.properties?.structural_damage) continue;
            const openingAtJoint = (objects || []).some(item => {
                if (!['door','window'].includes(item?.type)) return false;
                const opening = doorOnWall(item, other);
                return opening && Math.abs(opening.along - meeting.onB) < (opening.width + pose.depth / transverse) / 2;
            });
            if (openingAtJoint) continue;
            // Торец перегородки входит на пару миллиметров в основную стену, не доходя до её видимой стороны.
            const adjusted = meeting.onA-sign*(otherPose.depth/2-.002)/transverse;
            const generatedJoint = wall.properties?.layout_generation && !joined[side];
            const joinGap = generatedJoint ? .23 : .025;
            if(sign>0 ? end>=adjusted-joinGap : start<=adjusted+joinGap) {
                joined[side]=true;
                if (sign > 0) end = generatedJoint ? adjusted : Math.min(end, adjusted);
                else start = generatedJoint ? adjusted : Math.max(start, adjusted);
            }
            continue;
        }
        if (!atOtherEnd || !atThisEnd) continue;
        joined[sign>0?1:0]=true;
        if(continued[sign>0?1:0])continue;
        const outer = wallTakesOuterCorner(wall, other, pose, otherPose);
        const adjusted = meeting.onA + sign * (outer ? otherPose.depth / 2 : -otherPose.depth / 2);
        if (sign > 0) end = Math.min(end + 0.7, adjusted);
        else start = Math.max(start - 0.7, adjusted);
    }
    if (end - start < 0.1) { start = -pose.width / 2; end = pose.width / 2; }
    const hiddenSpans=[];
    // Целая стена имеет приоритет в объёме пересечения с обломками.
    if (surfaceHasBreach(wall) || wall.properties?.structural_damage) {
        for (const {other,pose:otherPose} of neighbours) {
            if (surfaceHasBreach(other) || other.properties?.structural_damage
                || otherPose.height+.02<pose.height
                || Math.abs((Number(other.properties?.elevation)||0)-(Number(wall.properties?.elevation)||0))>.02) continue;
            const crossing=intersection(pose,otherPose);
            if(crossing){
                const transverse=Math.abs(pose.axis.x*otherPose.normal.x+pose.axis.z*otherPose.normal.z);
                if(Math.abs(crossing.onB)+pose.depth/(2*transverse)>otherPose.width/2+.001) continue;
                const hasOpening=(objects||[]).some(item=>{
                    if(!['window','door'].includes(item?.type))return false;
                    const opening=doorOnWall(item,other);
                    return opening&&Math.abs(opening.along-crossing.onB)<opening.width/2+pose.depth/(2*transverse);
                });
                if(!hasOpening){
                    const reach=(otherPose.depth/2-.0002)/transverse;
                    hiddenSpans.push([crossing.onA-reach,crossing.onA+reach]);
                }
                continue;
            }
            if (Math.abs(pose.axis.x*otherPose.axis.x+pose.axis.z*otherPose.axis.z)<.999
                || Math.abs((otherPose.x-pose.x)*pose.normal.x+(otherPose.z-pose.z)*pose.normal.z)>.02
                || otherPose.depth+.025<pose.depth) continue;
            const along=(otherPose.x-pose.x)*pose.axis.x+(otherPose.z-pose.z)*pose.axis.z;
            hiddenSpans.push([along-otherPose.width/2,along+otherPose.width/2]);
        }
    }
    const openings = (objects || []).filter(item => ['door', 'window'].includes(item?.type))
        .map(door => doorOnWall(door, wall))
        .filter(Boolean)
        .map(opening => ({
            start: Math.max(start, opening.along - opening.width / 2),
            end: Math.min(end, opening.along + opening.width / 2),
            bottom: Math.max(0, opening.bottom),
            top: Math.min(pose.height, opening.bottom + opening.height),
        }))
        .filter(opening => opening.end - opening.start > 0.1)
        .sort((a, b) => a.start - b.start);
    const spans = [];
    let cursor = start;
    for (const opening of openings) {
        if (opening.start > cursor + 0.01) spans.push({ start: cursor, end: opening.start, bottom: 0, top: pose.height });
        if (opening.bottom > 0.01) spans.push({ start: opening.start, end: opening.end, bottom: 0, top: opening.bottom });
        if (opening.top < pose.height - 0.01) spans.push({ start: opening.start, end: opening.end, bottom: opening.top, top: pose.height });
        cursor = Math.max(cursor, opening.end);
    }
    if (cursor < end - 0.01) spans.push({ start: cursor, end, bottom: 0, top: pose.height });
    const visible = hiddenSpans.reduce((parts,[first,last])=>parts.flatMap(span=>{
        if (first>=span.end || last<=span.start) return [span];
        return [{...span,end:first},{...span,start:last}].filter(piece=>piece.end-piece.start>.001);
    }),spans);
    return { pose, spans:visible, openings, joined };
}
