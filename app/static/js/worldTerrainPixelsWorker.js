import { createLocationTerrainPixels, createTerrainPixelsRegion, setGrassGroundPixelData } from './locationTerrainTexture.js';

self.onmessage = ({ data }) => {
    try {
        if (data.initialize) {
            setGrassGroundPixelData(data.groundPixels);
            self.postMessage({ ready: true });
            return;
        }
        for (const { task, index } of data.jobs) {
            const startedAt = performance.now();
            if (task.locationTiles) {
                const image = createLocationTerrainPixels(task.locationTiles, task.pixelsPerTile,
                    true, task.rowStart, task.rowCount);
                self.postMessage({ index, image, workMs: performance.now() - startedAt },
                    [image.data.buffer, image.grassBlendData.buffer]);
                continue;
            }
            const profile = { pixels: 0, terrainLookups: 0, photoColorCalls: 0,
                photoSampledCalls: 0, photoSampledMs: 0 };
            const image = createTerrainPixelsRegion((x, z) => task.rows[z - task.minZ][x - task.minX],
                task.originX, task.originZ, task.textureSize, task.pixelsPerTile,
                task.photos, profile, true);
            self.postMessage({ index, image, profile, workMs: performance.now() - startedAt }, [image.data.buffer]);
        }
    } catch (error) {
        self.postMessage({ error: String(error) });
    }
};
