import { waterLevelForTile } from './locationWaterEdge.js';
import { normalizeWaterProfile, waterComponentsAt } from './waterProfiles.js';

const SHORE_DIRECTIONS = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const SHORE_DECOR = {
    clean:      [['stone', .24]],
    neutral:    [['stone', .13], ['branch', .17]],
    sandy:      [['stone', .23], ['branch', .09]],
    peat:       [['reed', .22], ['branch', .12], ['mossStone', .05]],
    mineral:    [['stone', .31], ['branch', .06]],
    industrial: [['barrel', .17], ['stone', .12], ['branch', .13]],
};

function detailProfile(getTile, x, z, kind) {
    const profile = normalizeWaterProfile(getTile(x, z).water_profile);
    if (profile !== 'auto') return profile;
    const components = waterComponentsAt(getTile, x, z, kind);
    let dominant = 0;
    for (let i = 1; i < components.length; i++) {
        if (components[i] > components[dominant]) dominant = i;
    }
    if (components[dominant] >= .31) return ['sandy', 'peat', 'mineral', 'industrial'][dominant];
    return components.every(channel => channel < .05) ? 'clean' : 'neutral';
}

function hash(x, z, salt) {
    let value = Math.imul(x + 317 + salt, 374761393) ^ Math.imul(z + 97, 668265263);
    value = Math.imul(value ^ (value >>> 13), 1274126177);
    return ((value ^ (value >>> 16)) >>> 0) / 4294967295;
}

export function waterDetailPlacements(tiles, regions, naturalDetail = null, shallowLevel, compactPools) {
    const silt = [];
    const props = [];
    const getTile = (x, z) => tiles[z]?.[x];
    for (let z = 0; z < tiles.length; z++) {
        for (let x = 0; x < tiles[z].length; x++) {
            const tile = getTile(x, z);
            if (!tile) continue;
            const shallow = tile.terrain === 'shallow_water';
            if (!shallow && tile.terrain !== 'water') continue;
            const decorate = naturalDetail ?? tile.natural_detail ?? true;
            const shore = SHORE_DIRECTIONS.filter(([dx, dz]) => {
                const terrain = getTile(x + dx, z + dz)?.terrain;
                return terrain && terrain !== 'water' && terrain !== 'shallow_water';
            });
            const nearBank = shallow || SHORE_DIRECTIONS.some(([dx, dz]) => [1, 2].some(distance => {
                const terrain = getTile(x + dx * distance, z + dz * distance)?.terrain;
                return terrain && terrain !== 'water';
            }));
            if (!nearBank) continue;
            const kind = regions.get(`${x},${z}`);
            const profile = shallow ? 'peat' : detailProfile(getTile, x, z, kind);
            const compact = compactPools?.has(`${x},${z}`) ?? false;
            const accumulation = .12 * Math.sin(x * .91 + z * .62) + .09 * Math.cos(z * 1.21 - x * .41);
            if (profile === 'peat' && hash(x, z, 91) < (shallow ? .53 : .23) + accumulation) {
                const px = x + .2 + hash(x, z, 93) * .6;
                const pz = z + .2 + hash(x, z, 94) * .6;
                silt.push({ x: px, z: pz, y: shallow && shallowLevel ? shallowLevel(px, pz) : waterLevelForTile(tile, kind),
                    turn: hash(x, z, 95) * Math.PI * 2, size: (.64 + hash(x, z, 96) * .46) * (compact ? .52 : 1),
                    compact, duckweed: decorate });
            }
            if (!decorate || (!shallow && !shore.length)) continue;
            let chance = hash(x, z, 14);
            for (const [prop, density] of SHORE_DECOR[profile]) {
                chance -= density * (compact ? .64 : 1);
                if (chance >= 0) continue;
                const [dx, dz] = shore[Math.floor(hash(x, z, 21) * .999999 * shore.length)] || [0, 0];
                const along = (hash(x, z, 22) - .5) * .46;
                const step = shallow ? .21 : .34;
                props.push({ prop, profile, shallow, dx, dz, x: x + .5 + dx * step + dz * along,
                    z: z + .5 + dz * step - dx * along, turn: hash(x, z, 23) * Math.PI * 2,
                    size: .72 + hash(x, z, 24) * .44, variant: hash(x, z, 25) < .5 ? 0 : 1 });
                break;
            }
        }
    }
    return { silt, props };
}

function createTriangleHeightSampler(geometry, respectWaterCoverage = false) {
    const vertices = geometry.getAttribute('position').array;
    const depth = respectWaterCoverage && geometry.getAttribute('waterDepth')?.array;
    const byTile = new Map();
    const key = (x, z) => Math.floor(x) + ',' + Math.floor(z);
    for (let i = 0; i < vertices.length; i += 9) {
        const id = key((vertices[i] + vertices[i + 3] + vertices[i + 6]) / 3,
            (vertices[i + 2] + vertices[i + 5] + vertices[i + 8]) / 3);
        if (!byTile.has(id)) byTile.set(id, []);
        byTile.get(id).push(i);
    }
    return (x, z) => {
        for (const i of byTile.get(key(x, z)) || []) {
            const ax = vertices[i], az = vertices[i + 2];
            const ux = vertices[i + 3] - ax, uz = vertices[i + 5] - az;
            const vx = vertices[i + 6] - ax, vz = vertices[i + 8] - az;
            const area = ux * vz - uz * vx;
            if (Math.abs(area) < 1e-8) continue;
            const u = ((x - ax) * vz - (z - az) * vx) / area;
            const v = (ux * (z - az) - uz * (x - ax)) / area;
            const w = 1 - u - v;
            if (Math.min(w, u, v) < -1e-5) continue;
            const j = i / 3 * 2 + 1;
            if (depth && w * depth[j] + u * depth[j + 2] + v * depth[j + 4] < .36) return null;
            return w * vertices[i + 1] + u * vertices[i + 4] + v * vertices[i + 7];
        }
        return null;
    };
}

export function createWaterDetailSampler(geometry) {
    return createTriangleHeightSampler(geometry, true);
}

function addSiltMesh(THREE, group, patches, waterSurface) {
    const positions = [], colors = [], uv = [];
    const mud = new THREE.Color(), rim = new THREE.Color(0x3b3d30), color = new THREE.Color();
    const leaves = [0x71784a, 0x81815a, 0x676b49, 0x8a8862].map(hex => new THREE.Color(hex));
    const mudColors = [0x626345, 0x595b41, 0x656049, 0x5c5e43];
    const append = (vertex, tint) => {
        positions.push(...vertex);
        colors.push(tint.r, tint.g, tint.b);
        uv.push(vertex[0] * 2.9, vertex[2] * 2.9);
    };
    for (const patch of patches) {
        const { x, z, size, turn, duckweed } = patch;
        const sx = Math.round(x * 200), sz = Math.round(z * 200);
        const random = salt => hash(sx, sz, salt);
        const sample = waterSurface || (() => patch.y);
        const base = sample(x, z);
        if (!Number.isFinite(base)) continue;
        const radius = (.42 + random(1) * .24) * size;
        const width = .55 + random(2) * .23;
        const depth = (.017 + random(3) * .031) * (patch.compact ? .52 : 1);
        mud.setHex(mudColors[Math.floor(random(4) * .9999 * mudColors.length)]);
        const sides = 17;
        const rings = [[], [], []], shades = [[], [], []];
        const c = Math.cos(turn), s = Math.sin(turn);
        const footprint = (along, across) => [x + along * c - across * s, z + along * s + across * c];
        for (let i = 0; i < sides; i++) {
            const angle = i / sides * Math.PI * 2;
            const rough = .95 + .16 * Math.sin(3 * angle + turn) + .12 * Math.cos(5 * angle - turn)
                + .19 * (random(30 + i) - .5);
            const along = Math.cos(angle) * radius * rough;
            const across = Math.sin(angle) * radius * rough * width;
            let edgeScale = 1;
            while (edgeScale > .19 && !Number.isFinite(sample(...footprint(along * edgeScale, across * edgeScale)))) {
                edgeScale *= .74;
            }
            for (const [ring, fraction, lift, dark] of [[0, .43, depth, .10],
                [1, .78, depth * .46, .28], [2, 1, -.016, 1]]) {
                const [px, pz] = footprint(along * fraction * edgeScale, across * fraction * edgeScale);
                rings[ring].push([px, (sample(px, pz) ?? base) + lift + (random(60 + ring * sides + i) - .5) * .014, pz]);
                shades[ring].push(mud.clone().lerp(rim, dark).multiplyScalar(.85 + random(140 + ring * sides + i) * .31));
            }
        }
        const center = [x, base + depth * .82, z];
        for (let i = 0; i < sides; i++) {
            const next = (i + 1) % sides;
            append(center, mud);
            append(rings[0][next], shades[0][next]);
            append(rings[0][i], shades[0][i]);
            for (let ring = 0; ring < 2; ring++) {
                for (const [layer, j] of [[ring, i], [ring, next], [ring + 1, i],
                    [ring, next], [ring + 1, next], [ring + 1, i]]) {
                    append(rings[layer][j], shades[layer][j]);
                }
            }
        }
        const flecks = patch.compact ? (duckweed ? 24 : 8) : duckweed ? 77 : 25;
        for (let i = 0; i < flecks; i++) {
            const angle = random(210 + i * 4) * Math.PI * 2;
            const distance = .63 + random(211 + i * 4) * .67;
            const [px, pz] = footprint(radius * Math.cos(angle) * distance,
                radius * width * Math.sin(angle) * distance);
            const level = sample(px, pz);
            if (!Number.isFinite(level)) continue;
            const y = level + .005 + Math.max(0, 1 - distance) * depth * 1.9;
            const r = .012 + random(212 + i * 4) * .023;
            const angleLeaf = random(213 + i * 4) * Math.PI * 2;
            const cos = Math.cos(angleLeaf) * r, sin = Math.sin(angleLeaf) * r;
            color.copy(duckweed ? leaves[i % leaves.length] : mud).multiplyScalar(.80 + random(610 + i) * .35);
            const a = [px - cos, y, pz - sin], b = [px - sin * .65, y, pz + cos * .65];
            const c = [px + cos, y, pz + sin], d = [px + sin * .65, y, pz - cos * .65];
            const peak = [px, y + .006, pz];
            for (const vertex of [a, b, peak, b, c, peak, c, d, peak, d, a, peak]) append(vertex, color);
        }
    }
    if (!positions.length) return;
    const grain = new Uint8Array(128 * 128 * 4);
    for (let z = 0; z < 128; z++) for (let x = 0; x < 128; x++) {
        const i = (z * 128 + x) * 4;
        const value = 182 + hash(x, z, 59) * 47 + hash(x >> 2, z >> 2, 61) * 23;
        grain[i] = grain[i + 1] = grain[i + 2] = value;
        grain[i + 3] = 255;
    }
    const map = new THREE.DataTexture(grain, 128, 128);
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.magFilter = THREE.LinearFilter;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    map.generateMipmaps = true;
    map.colorSpace = THREE.SRGBColorSpace;
    map.needsUpdate = true;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geometry.computeVertexNormals();
    const material = new THREE.MeshStandardMaterial({ map, vertexColors: true, roughness: .92 });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.texture = map;
    mesh.name = 'location-water-silt';
    mesh.raycast = () => {};
    mesh.userData.waterDetailKind = 'silt';
    group.add(mesh);
}

const SHORE_MODELS = {
    stone: { ids: ['swamp_rock_09_1'], scale: .38 },
    mossStone: { ids: ['swamp_rock_moss_set_02_3', 'swamp_rock_moss_set_02_5'], scale: .36 },
    branch: { ids: ['swamp_dry_branches_medium_01_1', 'swamp_dry_branches_medium_01_2'], scale: .54 },
    reed: { ids: ['swamp_reeds_1'], scale: .68 },
    barrel: { ids: ['art_rusty_barrel'], scale: .55 },
};

function addShoreModels(group, tiles, props, addModels, groundHeight, bankGeometries) {
    const banks = bankGeometries.filter(Boolean).map(geometry => createTriangleHeightSampler(geometry));
    const byModel = new Map();
    for (const item of props) {
        const { prop, dx, dz, shallow, turn, profile } = item;
        let { x, z } = item;
        const barrel = prop === 'barrel';
        const support = (px, pz) => {
            if (!shallow) {
                for (const sample of banks) {
                    const height = sample(px, pz);
                    if (Number.isFinite(height)) return height;
                }
            }
            const ground = tiles[Math.floor(pz)]?.[Math.floor(px)];
            return ground && ground.terrain !== 'water' ? groundHeight(px, pz) : null;
        };
        const model = SHORE_MODELS[prop];
        const scale = item.size * (prop === 'stone' && profile === 'sandy' ? .24 : model.scale);
        const radius = (barrel ? .17 : .19) * scale;
        const contactHeight = () => {
            const heights = [[0, 0], [-radius, 0], [radius, 0], [0, -radius], [0, radius]]
                .map(([ox, oz]) => support(x + ox, z + oz));
            if (heights.some(height => !Number.isFinite(height))) return null;
            const lowest = Math.min(...heights);
            return Math.max(...heights) - lowest <= .22 ? lowest : null;
        };
        let y = barrel ? null : contactHeight();
        if (!shallow && y === null) {
            const shift = barrel ? .49 : .33;
            x += dx * shift;
            z += dz * shift;
            y = contactHeight();
        }
        if (y === null) continue;
        const id = model.ids[item.variant] || model.ids[0];
        if (!byModel.has(id)) byModel.set(id, []);
        byModel.get(id).push({ x, z, y: y + (barrel ? .31 * scale - .025 : 0),
            turn, tilt: barrel ? Math.PI / 2 : 0, scale, shade: prop === 'reed' ? .92 : .90 });
    }
    for (const [id, items] of byModel) {
        addModels(group, id, items, (pose, item) => {
            pose.position.set(item.x, item.y, item.z);
            pose.rotation.set(0, item.turn, item.tilt, 'YXZ');
            pose.scale.setScalar(item.scale);
            return item.shade;
        });
    }
}

export function createWaterDetailGroup(THREE, tiles, regions, naturalDetail = null,
    { addModels, shallowLevel, groundHeight, surfaceGeometry, bankGeometries = [], compactPools } = {}) {
    const group = new THREE.Group();
    const { silt, props } = waterDetailPlacements(tiles, regions, naturalDetail, shallowLevel, compactPools);
    if (silt.length) addSiltMesh(THREE, group, silt, surfaceGeometry && createWaterDetailSampler(surfaceGeometry));
    if (props.length && addModels && groundHeight) addShoreModels(group, tiles, props, addModels, groundHeight, bankGeometries);
    return group;
}
