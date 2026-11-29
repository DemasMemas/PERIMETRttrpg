const EPSILON = 0.000001;
const NEIGHBORS = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const RELIEF_SIZE = 64;

export function createTerrainTileSlots(mesh, extraAttributes = []) {
    const slots = new Int32Array(mesh.count).fill(-1);
    const cellsBySlot = new Int32Array(mesh.count);
    const tiles = mesh.userData.tileByInstance = [];
    const attributes = [mesh.instanceMatrix, mesh.instanceColor, ...extraAttributes];
    mesh.count = 0;
    mesh.visible = false;

    return {
        get(cell) { return slots[cell]; },
        add(cell, x, z) {
            if (slots[cell] >= 0) return slots[cell];
            const slot = mesh.count++;
            if (slot === 0) mesh.visible = true;
            slots[cell] = slot;
            cellsBySlot[slot] = cell;
            tiles.push({ x, z });
            return slot;
        },
        remove(cell) {
            const slot = slots[cell];
            if (slot < 0) return;
            const last = --mesh.count;
            if (last === 0) mesh.visible = false;
            slots[cell] = -1;
            if (slot !== last) {
                // Переносим последний куб в освободившийся слот вместе с цветом и береговыми атрибутами.
                const movedCell = cellsBySlot[last];
                cellsBySlot[slot] = movedCell;
                slots[movedCell] = slot;
                tiles[slot] = tiles[last];
                for (const attribute of attributes) {
                    const { array, itemSize } = attribute;
                    array.copyWithin(slot * itemSize, last * itemSize, (last + 1) * itemSize);
                    attribute.needsUpdate = true;
                }
            }
            tiles.pop();
            mesh.boundingBox = null;
            mesh.boundingSphere = null;
        },
    };
}

// Порядок карт совпадает с local-relief.sources.json. Для каждого покрытия
// заданы рабочий диапазон, перепад в метрах и, где нужно, плотность сетки.
const reliefProfiles = new Map([
    ['muddy_tracks', [24, 140, .075, 8]],
    ['brown_mud_03', [48, 180, .036, 8]],
    ['brown_mud_02', [80, 186, .045, 8]],
    ['dry_mud_field_001', [38, 188, .034, 8]],
    ['brown_mud', [38, 138, .03, 8]],
    ['concrete005', [72, 125, .027, 8]],
    ['grass', [72, 140, .026]],
    ['rock', [76, 194, .043]],
    ['sand', [117, 139, .03]],
    ['swamp', [117, 175, .014]],
    ['concrete', [108, 126, .018]],
    ['gravel', [133, 185, .043]],
    ['snow', [55, 231, .023, 8]],
    ['metal', [104, 165, .012]],
    ['bare_dirt', [109, 174, .029]],
    ['granite_tiles', [150, 173, .012]],
    ['wood_floor', [163, 199, .010]],
    ['ice', [19, 236, .009]],
]);
const reliefMaps = new Map();
let reliefLoading;

function smoothSnowRelief(data) {
    const smoothed = new Float32Array(data.length);
    const weights = [1, 4, 6, 4, 1];
    for (let z = 0; z < RELIEF_SIZE; z++) {
        for (let x = 0; x < RELIEF_SIZE; x++) {
            let height = 0;
            for (let dz = -2; dz <= 2; dz++) {
                const row = ((z + dz + RELIEF_SIZE) % RELIEF_SIZE) * RELIEF_SIZE;
                for (let dx = -2; dx <= 2; dx++) {
                    const column = (x + dx + RELIEF_SIZE) % RELIEF_SIZE;
                    height += data[row + column] * weights[dx + 2] * weights[dz + 2];
                }
            }
            smoothed[z * RELIEF_SIZE + x] = height / 256;
        }
    }
    return smoothed;
}

export function hasLocalTerrainRelief(terrain) {
    return reliefMaps.has(terrain);
}

export function loadLocalTerrainRelief(materials) {
    if (reliefMaps.size) return Promise.resolve(false);
    if (!reliefLoading) reliefLoading = fetch('/static/materials/terrain/local-relief.bin').then(async response => {
        if (!response.ok) return false;
        const data = new Uint8Array(await response.arrayBuffer());
        const area = RELIEF_SIZE ** 2;
        if (data.length !== reliefProfiles.size * area) return false;
        let offset = 0;
        for (const [terrain, [low, high, depth, subdivisions = 4]] of reliefProfiles) {
            const repeat = materials.find(entry => entry.terrain === terrain)?.repeat || (terrain === 'grass' ? 8 : 4);
            const snow = terrain === 'snow';
            const samples = data.subarray(offset, offset + area);
            reliefMaps.set(terrain, { low, high, depth, repeat, subdivisions, normalStep: snow ? .12 : .045,
                data: snow ? smoothSnowRelief(samples) : samples });
            offset += area;
        }
        return true;
    }).catch(() => false).finally(() => { reliefLoading = null; });
    return reliefLoading;
}

function localTerrainRelief(tiles, x, z, smooth) {
    const kind = tiles[z][x].terrain;
    const map = reliefMaps.get(kind);
    if (!map) return null;
    const different = (dx, dz) => tiles[z + dz]?.[x + dx]?.terrain !== kind
        || isSmoothTerrainTile(tiles, x + dx, z + dz) !== smooth;
    const [north, east, south, west] = NEIGHBORS.map(([dx, dz]) => different(dx, dz));
    const corners = [
        [x, z, north || west || different(-1, -1)],
        [x + 1, z, north || east || different(1, -1)],
        [x, z + 1, south || west || different(-1, 1)],
        [x + 1, z + 1, south || east || different(1, 1)],
    ].filter(([, , seam]) => seam);
    const { data, low, high, depth, repeat, subdivisions, normalStep } = map;
    const wrap = value => (value + RELIEF_SIZE) % RELIEF_SIZE;
    const sampleHeight = (px, pz) => {
        let edgeFade = Math.min(1, north ? (pz - z) * 6 : 1, east ? (x + 1 - px) * 6 : 1,
            south ? (z + 1 - pz) * 6 : 1, west ? (px - x) * 6 : 1);
        // У общего угла все четыре клетки учитывают одно и то же окружение.
        for (const [cx, cz] of corners) {
            edgeFade = Math.min(edgeFade, Math.max(Math.abs(px - cx), Math.abs(pz - cz)) * 6);
        }
        edgeFade = Math.max(0, edgeFade);
        const u = (px / repeat - Math.floor(px / repeat)) * RELIEF_SIZE - .5;
        const v = (1 - pz / repeat + Math.floor(pz / repeat)) * RELIEF_SIZE - .5;
        const ix = Math.floor(u), iz = Math.floor(v), fx = u - ix, fz = v - iz;
        const a = wrap(iz) * RELIEF_SIZE, b = wrap(iz + 1) * RELIEF_SIZE;
        const c = wrap(ix), d = wrap(ix + 1);
        const first = data[a + c] * (1 - fx) + data[a + d] * fx;
        const second = data[b + c] * (1 - fx) + data[b + d] * fx;
        const sample = first * (1 - fz) + second * fz;
        const height = Math.max(0, Math.min(1, (sample - low) / (high - low)));
        const fade = edgeFade * edgeFade * (3 - 2 * edgeFade);
        // Под покровом остаются боковые грани базовых клеток. Не открываем их в колее.
        return height * depth * fade;
    };
    return { sampleHeight, subdivisions, normalStep };
}

function landTile(tiles, x, z) {
    const tile = tiles[z]?.[x];
    return tile && tile.terrain !== 'water' ? tile : null;
}

export function tileHeight(tiles, x, z) {
    const value = tiles[z][x].height;
    const height = value == null ? NaN : Number(value);
    return Number.isFinite(height) ? height : 1;
}

export function terrainFoundationHeight(tiles) {
    return tiles.some(row => row.some(tile => tile.terrain !== 'water'
        && tile.height != null && Number(tile.height) <= 0)) ? -3.05 : 0;
}

function canBlend(tiles, ax, az, bx, bz) {
    return Math.abs(ax - bx) + Math.abs(az - bz) === 1
        && Boolean(landTile(tiles, ax, az) && landTile(tiles, bx, bz));
}

export function isSmoothTerrainTile(tiles, x, z) {
    if (!landTile(tiles, x, z)) return false;
    const height = tileHeight(tiles, x, z);
    for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
            if (landTile(tiles, x + dx, z + dz)
                && Math.abs(height - tileHeight(tiles, x + dx, z + dz)) > EPSILON) return true;
        }
    }
    return false;
}

export function prepareLocationTerrainShadowPatch(THREE, geometry) {
    const positions = geometry.attributes.position.array;
    const elements = geometry.index?.array;
    const count = elements?.length ?? positions.length / 3;
    if (count < 12000) return;

    const blockSize = 384;
    const bounds = new Float32Array(Math.ceil(count / blockSize) * 6);
    for (let start = 0, block = 0; start < count; start += blockSize, block += 6) {
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        for (let i = start; i < Math.min(count,start+blockSize); i++) {
            const offset = (elements ? elements[i] : i) * 3;
            const x = positions[offset], y = positions[offset+1], z = positions[offset+2];
            minX = Math.min(minX,x); minY = Math.min(minY,y); minZ = Math.min(minZ,z);
            maxX = Math.max(maxX,x); maxY = Math.max(maxY,y); maxZ = Math.max(maxZ,z);
        }
        bounds.set([minX,minY,minZ,maxX,maxY,maxZ],block);
    }
    const visibleBounds = new THREE.Box3();
    const identity = new THREE.Matrix4();
    const ranges = {starts:new Int32Array(128),counts:new Int32Array(128),count:0};
    const stride = elements?.BYTES_PER_ELEMENT ?? 1;
    let subset, index;
    geometry.userData.drawSunPatch = (root,frustum,draw,multiDraw) => {
        let used = 0;
        const maxElements = Math.min(count,49152);
        const transformed = !root.matrixWorld.equals(identity);
        let runs = 0, previousEnd = -1;
        for (let start = 0, block = 0; start < count; start += blockSize, block += 6) {
            visibleBounds.min.fromArray(bounds,block);
            visibleBounds.max.fromArray(bounds,block+3);
            // Границы включают фактический микрорельеф каждой группы треугольников.
            if (transformed) visibleBounds.applyMatrix4(root.matrixWorld);
            visibleBounds.expandByScalar(.001);
            if (!frustum.intersectsBox(visibleBounds)) continue;
            const end = Math.min(count,start+blockSize);
            if (start === previousEnd) ranges.counts[runs-1] += end-start;
            else {
                if (runs === ranges.starts.length) return draw();
                ranges.starts[runs] = start*stride;
                ranges.counts[runs++] = end-start;
            }
            previousEnd = end;
            used += end-start;
        }
        if (!used) return;
        if (multiDraw) {
            geometry.userData.locationIndexRanges = ranges;
            ranges.count = runs;
            try { return draw(); }
            finally {
                delete geometry.userData.locationIndexRanges;
                ranges.count = 0;
            }
        }
        if (used > maxElements) return draw();
        if (!subset) {
            subset = new THREE.BufferGeometry();
            for (const [name, attribute] of Object.entries(geometry.attributes)) subset.setAttribute(name,attribute);
            index = new THREE.BufferAttribute(new Uint32Array(maxElements),1).setUsage(THREE.DynamicDrawUsage);
            subset.setIndex(index);
        }
        let cursor = 0;
        for (let run=0;run<runs;run++) {
            const start = ranges.starts[run]/stride, length = ranges.counts[run];
            if (elements) index.array.set(elements.subarray(start,start+length),cursor);
            else for (let i=0;i<length;i++) index.array[cursor+i]=start+i;
            cursor += length;
        }
        subset.boundingSphere = geometry.boundingSphere;
        subset.setDrawRange(0,used);
        index.clearUpdateRanges();
        index.addUpdateRange(0,used);
        index.needsUpdate = true;
        root.geometry = subset;
        try { return draw(); }
        finally { root.geometry = geometry; }
    };
    geometry.addEventListener('dispose', () => {
        if (!subset) return;
        // Общие атрибуты остаются во владении основной геометрии.
        for (const name of Object.keys(subset.attributes)) subset.deleteAttribute(name);
        subset.dispose();
        subset = null;
    });
}

export function createLocationTerrainHull(THREE, scene, source, tiles) {
    const width = tiles[0].length;
    // BoxGeometry: верх рисует отдельная поверхность грунта, низ скрыт от камеры сверху.
    const sides = [0, 1, 4, 5].flatMap(index => {
        const {start, count} = source.geometry.groups[index];
        return Array.from(source.geometry.index.array.subarray(start, start + count));
    });
    const geometry = source.geometry.clone();
    geometry.clearGroups();
    geometry.setIndex(sides);
    const mesh = new THREE.InstancedMesh(geometry, source.material[0], source.instanceMatrix.count);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(source.instanceMatrix.count * 3), 3);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.receiveShadow = source.receiveShadow;
    mesh.layers.mask = source.layers.mask;
    mesh.matrixAutoUpdate = false;
    mesh.visible = false;
    mesh.raycast = () => {};
    mesh.userData.skipSunShadowScan = true;
    mesh.userData.locationTerrainSides = true;
    scene.add(mesh);

    let matrixVersion = -1, colorVersion = -1, drawing = false;
    const exposed = [];

    function sync() {
        const matrixChanged = matrixVersion !== source.instanceMatrix.version;
        if (matrixChanged) {
            exposed.length = 0;
            for (const {x, z} of source.userData.tileByInstance) {
                // Наклонные клетки рисуются отдельно. Сохраняем стороны рядом
                // с ними, водой и краем карты, где может открыться стенка тайла.
                if (NEIGHBORS.some(([dx, dz]) => !landTile(tiles, x+dx, z+dz)
                    || source.terrainTileSlots.get((z+dz)*width+x+dx) < 0)) {
                    exposed.push(source.terrainTileSlots.get(z*width+x));
                }
            }
            mesh.count = exposed.length;
            mesh.boundingBox = mesh.boundingSphere = null;
            matrixVersion = source.instanceMatrix.version;
        }
        if (matrixChanged || colorVersion !== source.instanceColor.version) {
            const matrices = source.instanceMatrix.array, colors = source.instanceColor.array;
            for (let i = 0; i < exposed.length; i++) {
                const slot = exposed[i];
                if (matrixChanged) mesh.instanceMatrix.array.set(matrices.subarray(slot*16, slot*16+16), i*16);
                mesh.instanceColor.array.set(colors.subarray(slot*3, slot*3+3), i*3);
            }
            if (matrixChanged) mesh.instanceMatrix.needsUpdate = true;
            mesh.instanceColor.needsUpdate = true;
            colorVersion = source.instanceColor.version;
        }
    }

    return {
        draw(render) {
            if (!source.visible || drawing) return render();
            sync();
            drawing = true;
            source.visible = false;
            mesh.visible = mesh.count > 0;
            try { return render(); }
            finally { mesh.visible = drawing = false; source.visible = true; }
        },
        withOriginals(render) {
            if (!drawing) return render();
            const visible = mesh.visible, sourceVisible = source.visible;
            mesh.visible = false;
            source.visible = true;
            try { return render(); }
            finally { source.visible = sourceVisible; mesh.visible = visible; }
        },
        dispose() { scene.remove(mesh); mesh.dispose(); geometry.dispose(); },
    };
}

export function waterSurfaceAdjustments(tiles, affected = null) {
    const width = tiles[0]?.length || 0;
    const seen = new Set();
    const changes = [];
    for (let z = 0; z < tiles.length; z++) {
        for (let x = 0; x < width; x++) {
            if (tiles[z][x].terrain !== 'water' || seen.has(z * width + x)) continue;
            const cells = [];
            const shore = [];
            let touchesEdit = false;
            const queue = [[x, z]];
            seen.add(z * width + x);
            for (let index = 0; index < queue.length; index++) {
                const [cx, cz] = queue[index];
                cells.push([cx, cz]);
                if (affected?.has(`${cx},${cz}`)) touchesEdit = true;
                for (const [dx, dz] of NEIGHBORS) {
                    const nx = cx + dx;
                    const nz = cz + dz;
                    if (affected?.has(`${nx},${nz}`)) touchesEdit = true;
                    const neighbor = tiles[nz]?.[nx];
                    if (!neighbor) continue;
                    if (neighbor.terrain !== 'water') {
                        const height = Number(neighbor.height);
                        if (Number.isFinite(height)) shore.push(height);
                    } else if (!seen.has(nz * width + nx)) {
                        seen.add(nz * width + nx);
                        queue.push([nx, nz]);
                    }
                }
            }
            if (affected && !touchesEdit) continue;
            if (!shore.length) {
                shore.push(...cells.map(([cx, cz]) => Number(tiles[cz][cx].height) || 1));
            }
            shore.sort((a, b) => a - b);
            const middle = Math.floor(shore.length / 2);
            const level = Math.round((shore.length % 2 ? shore[middle]
                : (shore[middle - 1] + shore[middle]) / 2) * 100) / 100;
            for (const [cx, cz] of cells) {
                if (Math.abs((Number(tiles[cz][cx].height) || 1) - level) > 0.005) {
                    changes.push({ x: cx, z: cz, height: level });
                }
            }
        }
    }
    return changes;
}

function tileSurfaceRing(tiles, x, z) {
    const height = tileHeight(tiles, x, z);
    if (!isSmoothTerrainTile(tiles, x, z)) return [
        [x, height, z], [x + 0.5, height, z], [x + 1, height, z],
        [x + 1, height, z + 0.5], [x + 1, height, z + 1],
        [x + 0.5, height, z + 1], [x, height, z + 1], [x, height, z + 0.5],
    ];
    const corner = (dx, dz) => {
        const candidates = new Map();
        for (const cz of [z + dz - 1, z + dz]) {
            for (const cx of [x + dx - 1, x + dx]) {
                if (landTile(tiles, cx, cz)) candidates.set(`${cx}:${cz}`, [cx, cz]);
            }
        }
        const connected = new Map([[`${x}:${z}`, [x, z]]]);
        const queue = [[x, z]];
        while (queue.length) {
            const [cx, cz] = queue.shift();
            for (const [nx, nz] of candidates.values()) {
                const key = `${nx}:${nz}`;
                if (!connected.has(key) && canBlend(tiles, cx, cz, nx, nz)) {
                    connected.set(key, [nx, nz]);
                    queue.push([nx, nz]);
                }
            }
        }
        return [...connected.values()].reduce((sum, [cx, cz]) => sum + tileHeight(tiles, cx, cz), 0)
            / connected.size;
    };
    const edge = (nx, nz) => canBlend(tiles, x, z, nx, nz)
        ? (height + tileHeight(tiles, nx, nz)) / 2 : height;
    return [
        [x, corner(0, 0), z],
        [x + 0.5, edge(x, z - 1), z],
        [x + 1, corner(1, 0), z],
        [x + 1, edge(x + 1, z), z + 0.5],
        [x + 1, corner(1, 1), z + 1],
        [x + 0.5, edge(x, z + 1), z + 1],
        [x, corner(0, 1), z + 1],
        [x, edge(x - 1, z), z + 0.5],
    ];
}

export function tileSurfaceTriangles(tiles, x, z, ring = tileSurfaceRing(tiles, x, z)) {
    const height = tileHeight(tiles, x, z);
    const center = [x + 0.5, height, z + 0.5];
    let steep = false;
    for (let dz = -1; dz <= 1 && !steep; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
            if (landTile(tiles, x + dx, z + dz)
                && Math.abs(height - tileHeight(tiles, x + dx, z + dz)) > 1) {
                steep = true;
                break;
            }
        }
    }
    const bands = tiles[z][x]?.terrain === 'sand'
        ? [[0.28, 0.04], [0.48, 0.19], [0.68, 0.47], [0.85, 0.76], [1, 1]]
        : [[0.42, 0.09], [0.76, 0.66], [1, 1]];
    const outline = steep && tiles[z][x]?.terrain === 'sand'
        ? ring.flatMap((point, side) => {
            const next = ring[(side + 1) % ring.length];
            return [point, point.map((value, axis) => (value + next[axis]) / 2)];
        }) : ring;
    const inner = steep ? bands.map(([radius, falloff]) => outline.map(([px, py, pz]) => [
        center[0] + (px - center[0]) * radius,
        height + (py - height) * falloff,
        center[2] + (pz - center[2]) * radius,
    ])) : null;
    const triangles = [];
    for (let side = 0; side < outline.length; side++) {
        const next = (side + 1) % outline.length;
        if (inner) {
            triangles.push([center, inner[0][next], inner[0][side]]);
            for (let band = 0; band < inner.length - 1; band++) {
                const near = inner[band];
                const far = inner[band + 1];
                triangles.push([near[side], near[next], far[next]]);
                triangles.push([near[side], far[next], far[side]]);
            }
        } else {
            triangles.push([center, ring[next], ring[side]]);
        }
    }
    return triangles;
}

// Query the same triangles used by the renderer, including steep terrain bands.
export function terrainSurfaceHeight(tiles, x, z, px, pz, triangles = tileSurfaceTriangles(tiles,x,z)) {
    for (const [a,b,c] of triangles) {
        const denominator=(b[2]-c[2])*(a[0]-c[0])+(c[0]-b[0])*(a[2]-c[2]);
        const u=((b[2]-c[2])*(px-c[0])+(c[0]-b[0])*(pz-c[2]))/denominator;
        const v=((c[2]-a[2])*(px-c[0])+(a[0]-c[0])*(pz-c[2]))/denominator;
        if(u>=-EPSILON&&v>=-EPSILON&&u+v<=1+EPSILON)return u*a[1]+v*b[1]+(1-u-v)*c[1];
    }
    return tileHeight(tiles,x,z);
}

export function createTerrainHeightSampler(tiles,x,z) {
    const triangles=tileSurfaceTriangles(tiles,x,z);
    return (px,pz)=>terrainSurfaceHeight(tiles,x,z,px,pz,triangles);
}

function smoothTopNormals(positions, topByVertex) {
    const normals = new Float32Array(positions.length);
    const shared = new Map();
    for (let offset = 0; offset < positions.length; offset += 9) {
        const ax = positions[offset + 3] - positions[offset];
        const ay = positions[offset + 4] - positions[offset + 1];
        const az = positions[offset + 5] - positions[offset + 2];
        const bx = positions[offset + 6] - positions[offset];
        const by = positions[offset + 7] - positions[offset + 1];
        const bz = positions[offset + 8] - positions[offset + 2];
        const face = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
        for (let vertex = 0; vertex < 3; vertex++) {
            const index = offset / 3 + vertex;
            if (!topByVertex[index]) {
                const length = Math.hypot(...face) || 1;
                normals.set(face.map(value => value / length), offset + vertex * 3);
                continue;
            }
            const point = offset + vertex * 3;
            const key = `${Math.round(positions[point] * 10000)}:${Math.round(positions[point + 1] * 10000)}:${Math.round(positions[point + 2] * 10000)}`;
            let entry = shared.get(key);
            if (!entry) { entry = { sum: [0, 0, 0], offsets: [] }; shared.set(key, entry); }
            for (let axis = 0; axis < 3; axis++) entry.sum[axis] += face[axis];
            entry.offsets.push(point);
        }
    }
    for (const { sum, offsets } of shared.values()) {
        const length = Math.hypot(...sum) || 1;
        for (const offset of offsets) normals.set(sum.map(value => value / length), offset);
    }
    return normals;
}

export function createTerrainSurfaceHeightSampler(tiles, { rendered = false, limitRelief } = {}) {
    const cache = new Map();
    return (worldX, worldZ) => {
        const x = Math.floor(worldX);
        const z = Math.floor(worldZ);
        if (!tiles[z]?.[x]) return 1;
        const key = `${x},${z}`;
        let surface = cache.get(key);
        if (!surface) {
            if (rendered && tiles[z][x].terrain !== 'water') {
                const bounds = { minX: x, maxX: x, minZ: z, maxZ: z };
                const smooth = buildSmoothTerrainData(tiles, undefined, 0, bounds);
                const { positions, indices } = buildTerrainSurfaceData(tiles, smooth, bounds, limitRelief);
                surface = [];
                for (let i = 0; i < indices.length; i += 3) {
                    const vertices = indices.slice(i, i + 3).map(index => positions.slice(index * 3, index * 3 + 3));
                    surface.push(vertices);
                }
            } else surface = tileSurfaceTriangles(tiles, x, z);
            cache.set(key, surface);
        }
        for (const [center, a, b] of surface) {
            const ax = a[0] - center[0];
            const az = a[2] - center[2];
            const bx = b[0] - center[0];
            const bz = b[2] - center[2];
            const denominator = ax * bz - az * bx;
            if (Math.abs(denominator) < EPSILON) continue;
            const dx = worldX - center[0];
            const dz = worldZ - center[2];
            const alongA = (dx * bz - dz * bx) / denominator;
            const alongB = (ax * dz - az * dx) / denominator;
            if (alongA >= -EPSILON && alongB >= -EPSILON && alongA + alongB <= 1 + EPSILON) {
                return center[1] + alongA * (a[1] - center[1]) + alongB * (b[1] - center[1]);
            }
        }
        return tileHeight(tiles, x, z);
    };
}

export function buildTerrainGridData(tiles, includeTile = () => true) {
    const positions = [];
    const tileByVertex = [];
    for (let z = 0; z < tiles.length; z++) {
        for (let x = 0; x < (tiles[z]?.length || 0); x++) {
            if (!includeTile(x, z)) continue;
            const ring = tileSurfaceRing(tiles, x, z);
            const segment = (a, b) => {
                for (const index of [a, b]) {
                    const [px, py, pz] = ring[index];
                    positions.push(px, py + 0.025, pz);
                    tileByVertex.push({ x, z });
                }
            };
            segment(0, 1);
            segment(1, 2);
            segment(6, 7);
            segment(7, 0);
            if (!tiles[z][x + 1] || !includeTile(x + 1, z)) {
                segment(2, 3);
                segment(3, 4);
            }
            if (!tiles[z + 1]?.[x] || !includeTile(x, z + 1)) {
                segment(4, 5);
                segment(5, 6);
            }
        }
    }
    return { positions, tileByVertex };
}

export function buildFloorGridData(floors) {
    const positions = [];
    const tileByVertex = [];
    for (const floor of floors) {
        const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => ({
            x: floor.x + a * floor.width / 2 * floor.axis.x + b * floor.depth / 2 * floor.normal.x,
            z: floor.z + a * floor.width / 2 * floor.axis.z + b * floor.depth / 2 * floor.normal.z,
        }));
        const segment = (a, b) => {
            positions.push(a.x, floor.top + 0.025, a.z, b.x, floor.top + 0.025, b.z);
            tileByVertex.push({ ...a, floor: true, floorId: floor.id }, { ...b, floor: true, floorId: floor.id });
        };
        for (const axis of ['x', 'z']) {
            const other = axis === 'x' ? 'z' : 'x';
            const bounds = corners.map(point => point[axis]);
            for (let line = Math.ceil(Math.min(...bounds)); line <= Math.floor(Math.max(...bounds)); line++) {
                const intersections = [];
                for (let side = 0; side < corners.length; side++) {
                    const a = corners[side];
                    const b = corners[(side + 1) % corners.length];
                    const span = b[axis] - a[axis];
                    if (Math.abs(span) < EPSILON) {
                        if (Math.abs(line - a[axis]) < EPSILON) intersections.push(a[other], b[other]);
                        continue;
                    }
                    const t = (line - a[axis]) / span;
                    if (t >= -EPSILON && t <= 1 + EPSILON) {
                        intersections.push(a[other] + t * (b[other] - a[other]));
                    }
                }
                if (intersections.length < 2) continue;
                const start = Math.min(...intersections);
                const end = Math.max(...intersections);
                if (end - start < EPSILON) continue;
                segment({ [axis]: line, [other]: start }, { [axis]: line, [other]: end });
            }
        }
    }
    return { positions, tileByVertex };
}

export function buildFogSurfaceData(tiles, waterSurfaceByTile = []) {
    const positions = [];
    const tileIndices = [];
    for (let z = 0; z < tiles.length; z++) {
        for (let x = 0; x < tiles[z].length; x++) {
            const indices = [];
            const waterSurface = waterSurfaceByTile?.[z * tiles[z].length + x];
            if (waterSurface) {
                for (let index = 0; index < waterSurface.length; index += 3) {
                    indices.push(positions.length / 3);
                    positions.push(waterSurface[index], waterSurface[index + 1] + 0.045,
                        waterSurface[index + 2]);
                }
            } else for (const triangle of tileSurfaceTriangles(tiles, x, z)) {
                for (const [px, py, pz] of triangle) {
                    indices.push(positions.length / 3);
                    positions.push(px, py + 0.045, pz);
                }
            }
            tileIndices.push(indices);
        }
    }
    return { positions, tileIndices };
}

export function buildSmoothTerrainData(tiles, includeTile = () => true, foundationY = 0, bounds = null) {
    const positions = [];
    const tileByFace = [];
    const tileByVertex = [];
    const topByVertex = [];
    const foundationByTile = new Map();

    for (let z = bounds?.minZ ?? 0; z <= (bounds?.maxZ ?? tiles.length - 1); z++) {
        for (let x = bounds?.minX ?? 0; x <= (bounds?.maxX ?? tiles[z].length - 1); x++) {
            if (!includeTile(x, z) || !isSmoothTerrainTile(tiles, x, z)) continue;
            const height = tileHeight(tiles, x, z);
            const ring = tileSurfaceRing(tiles, x, z);
            foundationByTile.set(`${x},${z}`,
                Math.max(foundationY + 0.05, Math.min(height, ...ring.map(point => point[1])) - 0.035));
            const triangle = (a, b, c, top = true) => {
                positions.push(...a, ...b, ...c);
                tileByFace.push({ x, z });
                tileByVertex.push({ x, z }, { x, z }, { x, z });
                topByVertex.push(top ? 1 : 0, top ? 1 : 0, top ? 1 : 0);
            };
            for (const [a, b, c] of tileSurfaceTriangles(tiles, x, z, ring)) triangle(a, b, c);
            for (let side = 0; side < NEIGHBORS.length; side++) {
                const [dx, dz] = NEIGHBORS[side];
                if (canBlend(tiles, x, z, x + dx, z + dz)) continue;
                const a = ring[side * 2];
                const b = ring[(side * 2 + 1) % ring.length];
                const c = ring[(side * 2 + 2) % ring.length];
                const groundA = [a[0], foundationY, a[2]];
                const groundB = [b[0], foundationY, b[2]];
                const groundC = [c[0], foundationY, c[2]];
                triangle(a, groundA, b, false);
                triangle(b, groundA, groundB, false);
                triangle(b, groundB, c, false);
                triangle(c, groundB, groundC, false);
            }
        }
    }
    return { positions, normals: smoothTopNormals(positions, topByVertex),
        tileByFace, tileByVertex, topByVertex, foundationByTile };
}

// Shared cap builder for the merged surface and temporary local sculpt regions.
export function buildTerrainSurfaceData(tiles, smoothData, bounds = { minX: 0, minZ: 0, maxX: tiles[0].length - 1, maxZ: tiles.length - 1 },
    limitRelief, collectLod = false) {
    const width = tiles[0].length, height = tiles.length;
    const positions = [];
    const normals = [];
    const uvs = [];
    const indices = [];
    const lodIndices = collectLod ? [] : null;
    const putVertex = (x, y, z, nx, ny, nz, relief) => {
        if (relief) {
            const { sampleHeight, normalStep: step } = relief;
            const sample = limitRelief ? (px, pz) => limitRelief(px, pz, y, sampleHeight(px, pz)) : sampleHeight;
            const offset = sample(x, z);
            nx -= ny * (sample(x + step, z) - sample(x - step, z)) / (2 * step);
            nz -= ny * (sample(x, z + step) - sample(x, z - step)) / (2 * step);
            y += offset;
            const length = Math.hypot(nx, ny, nz) || 1;
            nx /= length; ny /= length; nz /= length;
        }
        positions.push(x, y + .002, z);
        normals.push(nx, ny, nz);
        uvs.push(x / width, z / height);
    };
    for (let z = bounds.minZ; z <= bounds.maxZ; z++) {
        for (let x = bounds.minX; x <= bounds.maxX; x++) {
            if (tiles[z][x].terrain === 'water' || isSmoothTerrainTile(tiles, x, z)) continue;
            const relief = localTerrainRelief(tiles, x, z, false);
            // На ровной поверхности те же высота, нормаль и UV получаются
            // из двух треугольников. Частая сетка нужна только микрорельефу.
            const subdivisions = relief?.subdivisions ?? 1;
            const first = positions.length / 3;
            // Non-smooth tiles have a constant surface; slopes are copied below.
            const flatHeight = tileHeight(tiles, x, z);
            for (let row = 0; row <= subdivisions; row++) {
                for (let column = 0; column <= subdivisions; column++) {
                    const px = x + column / subdivisions;
                    const pz = z + row / subdivisions;
                    if (relief) putVertex(px, flatHeight, pz, 0, 1, 0, relief);
                    else {
                        positions.push(px, flatHeight + .002, pz);
                        uvs.push(px / width, pz / height);
                        normals.push(0, 1, 0);
                    }
                }
            }
            for (let row = 0; row < subdivisions; row++) {
                for (let column = 0; column < subdivisions; column++) {
                    const a = first + row * (subdivisions + 1) + column;
                    const b = a + 1;
                    const d = a + subdivisions + 1;
                    const c = d + 1;
                    indices.push(a, d, b, b, d, c);
                }
            }
            if (lodIndices) {
                // Вершины и нормали берём из той же сетки. Границы клетки
                // остаются на месте, а дальний вид рисует меньше треугольников.
                const step = Math.max(1, Math.floor(subdivisions / 2));
                for (let row = 0; row < subdivisions; row += step) {
                    for (let column = 0; column < subdivisions; column += step) {
                        const a = first + row * (subdivisions + 1) + column;
                        const b = a + step;
                        const d = a + step * (subdivisions + 1);
                        lodIndices.push(a,d,b,b,d,d+step);
                    }
                }
            }
        }
    }
    if (smoothData) {
        const tileReliefs = new Map();
        for (let face = 0; face < smoothData.tileByFace.length; face++) {
            if (smoothData.topByVertex[face * 3] < 0.5) continue;
            const { x, z } = smoothData.tileByFace[face];
            if (x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ) continue;
            const tile = z * width + x;
            if (!tileReliefs.has(tile)) tileReliefs.set(tile, localTerrainRelief(tiles, x, z, true));
            const relief = tileReliefs.get(tile);
            const first = positions.length / 3;
            for (let corner = 0; corner < 3; corner++) {
                const source = (face * 3 + corner) * 3;
                const [p, n] = [smoothData.positions, smoothData.normals];
                putVertex(p[source], p[source + 1], p[source + 2], n[source], n[source + 1], n[source + 2], relief);
            }
            lodIndices?.push(first, first + 1, first + 2);
            if (!relief || relief.subdivisions <= 4) indices.push(first, first + 1, first + 2);
            else {
                const midpoint = (a, b) => {
                    const p = smoothData.positions, n = smoothData.normals;
                    a = (face * 3 + a) * 3; b = (face * 3 + b) * 3;
                    putVertex((p[a] + p[b]) / 2, (p[a + 1] + p[b + 1]) / 2, (p[a + 2] + p[b + 2]) / 2,
                        (n[a] + n[b]) / 2, (n[a + 1] + n[b + 1]) / 2, (n[a + 2] + n[b + 2]) / 2, relief);
                };
                midpoint(0, 1); midpoint(1, 2); midpoint(2, 0);
                const [a, b, c, ab, bc, ca] = [first, first+1, first+2, first+3, first+4, first+5];
                indices.push(a,ab,ca, ab,b,bc, ca,bc,c, ab,bc,ca);
            }
        }
    }
    return { positions, normals, uvs, indices, lodIndices };
}
