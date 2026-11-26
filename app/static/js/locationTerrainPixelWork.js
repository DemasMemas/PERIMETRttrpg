import { prepareWorldTerrainPixelImages } from './worldTerrainPixels.js';

export async function prepareLocationTerrainPixelImage(tiles, pixelsPerTile, { signal,
    run = typeof Worker === 'function' ? prepareWorldTerrainPixelImages : null,
    concurrency = Math.min(4, Math.max(1, Math.floor((globalThis.navigator?.hardwareConcurrency || 2) / 2))),
} = {}) {
    const width = (tiles[0]?.length || 0) * pixelsPerTile;
    const height = tiles.length * pixelsPerTile;
    if (!run || signal?.aborted || width * height < 512 * 512) return null;

    // Рабочим потокам нужны только тип покрытия и подтип травы. Все полосы
    // получают соседей через исходную сетку, чтобы границы совпали с общим расчётом.
    const locationTiles = tiles.map(row => row.map(({ terrain, grass_subtype }) => ({ terrain, grass_subtype })));
    const bandCount = Math.max(1, Math.min(4, tiles.length, Math.floor(Number(concurrency) || 1)));
    const bandHeight = Math.ceil(tiles.length / bandCount);
    const tasks = [];
    for (let rowStart = 0; rowStart < tiles.length; rowStart += bandHeight) {
        tasks.push({ locationTiles, pixelsPerTile, rowStart, rowCount: Math.min(bandHeight, tiles.length - rowStart) });
    }
    const data = new Uint8Array(width * height * 4);
    const grassBlendData = new Uint8Array(data.length);
    let completed = 0;
    try {
        await run(tasks, { signal, concurrency: bandCount, groundPixels: {}, onResult(task, { image }) {
            const offset = task.rowStart * pixelsPerTile * width * 4;
            data.set(image.data, offset);
            grassBlendData.set(image.grassBlendData, offset);
            completed++;
        } });
    } catch {
        return null;
    }
    if (signal?.aborted || completed !== tasks.length) return null;
    return { width, height, data, grassBlendData, matches(currentTiles) {
        return currentTiles.length === locationTiles.length && locationTiles.every((row, z) =>
            currentTiles[z].length === row.length && row.every((tile, x) =>
                tile.terrain === currentTiles[z][x].terrain && tile.grass_subtype === currentTiles[z][x].grass_subtype));
    } };
}
