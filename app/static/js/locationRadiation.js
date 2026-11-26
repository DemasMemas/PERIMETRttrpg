export const ASSET_RADIATION = 'radiation_source';

const number = (value, fallback = 0) =>
    value != null && Number.isFinite(Number(value)) ? Number(value) : fallback;

export function assetRadiationShape(asset, selection, source) {
    const decor = selection.kind === 'decor';
    const props = decor ? asset : asset.properties || {};
    const { power, radius } = source || {};
    if (!Number.isFinite(power) || power < .1 || power > 10 ||
        !Number.isInteger(radius) || radius < 0 || radius > 10) return null;

    const dimensions = props.dimensions;
    const scale = decor && !dimensions ? number(props.scale, 1) || 1 : 1;
    const size = (axis, index) => Math.min(30, Math.max(.005, number(
        Array.isArray(dimensions) ? dimensions[index] : dimensions?.[axis],
        number(source[axis], 1) * scale,
    ))) / 2;
    const x = number(decor ? selection.x : asset.tile_x) + .5 + number(decor ? props.x : props.offset_x);
    const z = number(decor ? selection.z : asset.tile_y) + .5 + number(decor ? props.z : props.offset_z);
    const angle = number(props.rotation) * (decor ? Math.PI / 180 : 1);
    return { x, z, width: size('width', 0), depth: size('depth', 1),
        cos: Math.cos(angle), sin: Math.sin(angle), reach: radius + .5, power };
}

export function assetRadiationCells(shape, gridWidth, gridHeight) {
    if (!shape) return [];
    // Как на сервере: пересечение контура с клеткой, расширенной на дальность.
    const { x, z, width, depth, cos, sin, reach } = shape;
    const c = Math.abs(cos), s = Math.abs(sin);
    const extentX = reach + width * c + depth * s - 1e-7;
    const extentZ = reach + width * s + depth * c - 1e-7;
    const margin = reach * (c + s) - 1e-7;
    const cells = [];
    for (let tileZ = Math.max(0, Math.floor(z - extentZ)); tileZ < Math.min(gridHeight, z + extentZ); tileZ++) {
        for (let tileX = Math.max(0, Math.floor(x - extentX)); tileX < Math.min(gridWidth, x + extentX); tileX++) {
            const dx = tileX + .5 - x, dz = tileZ + .5 - z;
            if (Math.abs(dx) < extentX && Math.abs(dz) < extentZ &&
                Math.abs(dx * cos - dz * sin) < width + margin &&
                Math.abs(dx * sin + dz * cos) < depth + margin) cells.push({ x: tileX, z: tileZ });
        }
    }
    return cells;
}

export function locationAssetRadiation(location, level, decorLevel, structureLevel) {
    const sources = [], cells = new Map();
    const add = (asset, selection, source) => {
        const shape = assetRadiationShape(asset, selection, source);
        if (!shape) return;
        sources.push({ selection, power: shape.power, x: shape.x, z: shape.z });
        const index = sources.length - 1;
        for (const { x, z } of assetRadiationCells(shape, location.grid_width, location.grid_height)) {
            const key = z * location.grid_width + x;
            if (!cells.has(key)) cells.set(key, []);
            cells.get(key).push(index);
        }
    };
    for (const asset of location.objects || []) {
        const source = asset.properties?.[ASSET_RADIATION];
        if (source && structureLevel(asset) === level) add(asset, { kind: 'structure', id: asset.id }, source);
    }
    location.tiles_data.forEach((row, z) => row.forEach((tile, x) => {
        tile?.objects?.forEach((asset, index) => {
            const source = asset?.[ASSET_RADIATION];
            if (source && decorLevel(asset) === level) add(asset, { kind: 'decor', x, z, index }, source);
        });
    }));
    return { sources, cells };
}
