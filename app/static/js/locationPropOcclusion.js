const columns = 32;
const rows = 18;
const maxFragments = 24;
const maxFacesPerProp = 64;
const maxCoverTriangles = 256;
const minArea = 1e-8;
const boxFaces = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3]];

function area(polygon) {
    let sum = 0;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        sum += polygon[j][0] * polygon[i][1] - polygon[j][1] * polygon[i][0];
    }
    return sum * .5;
}

function subtractFace(polygon, face, remaining) {
    for (let i = 0; i < face.length && polygon.length; i++) {
        const [x, y] = face[i];
        const [nextX, nextY] = face[(i + 1) % face.length];
        const dx = nextX - x, dy = nextY - y;
        const inside = [], outside = [];
        let previous = polygon.at(-1);
        let from = dx * (previous[1] - y) - dy * (previous[0] - x);
        for (const current of polygon) {
            const to = dx * (current[1] - y) - dy * (current[0] - x);
            if ((from < 0) !== (to < 0)) {
                const t = from / (from - to);
                const intersection = [previous[0] + (current[0] - previous[0]) * t,
                    previous[1] + (current[1] - previous[1]) * t];
                inside.push(intersection);
                outside.push(intersection);
            }
            (to < 0 ? outside : inside).push(current);
            previous = current;
            from = to;
        }
        if (outside.length >= 3 && area(outside) > minArea) remaining.push(outside);
        polygon = inside;
    }
}

function bounds(points) {
    const result = {minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity};
    for (const [x, y, z] of points) {
        result.minX = Math.min(result.minX, x); result.maxX = Math.max(result.maxX, x);
        result.minY = Math.min(result.minY, y); result.maxY = Math.max(result.maxY, y);
        result.minZ = Math.min(result.minZ, z); result.maxZ = Math.max(result.maxZ, z);
    }
    return result;
}

function* cellsIn(rect) {
    const minX = Math.max(0, Math.floor(rect.minX)), maxX = Math.min(columns - 1, Math.floor(rect.maxX));
    const minY = Math.max(0, Math.floor(rect.minY)), maxY = Math.min(rows - 1, Math.floor(rect.maxY));
    for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) yield y * columns + x;
    }
}

function opaque(material) {
    return material?.visible && !material.transparent && material.opacity === 1 && material.depthTest && material.depthWrite
        && material.colorWrite && !material.alphaTest && !material.alphaHash && !material.alphaMap && !material.displacementMap
        && !material.alphaToCoverage
        && !material.wireframe && !material.clippingPlanes?.length && !material.polygonOffset;
}

export function createLocationPropOcclusion(THREE, budgetMs = 1.25, {sliceGeometry = true, now = () => performance.now()} = {}) {
    const empty = new Set();
    let hidden = empty;
    const cameraWorld = new THREE.Matrix4(), projection = new THREE.Matrix4();
    const viewProjection = new THREE.Matrix4(), meshProjection = new THREE.Matrix4();
    const projected = new THREE.Vector4(), frustum = new THREE.Frustum();
    const cachedBounds = new WeakMap(), transientBounds = new THREE.Box3();
    let geometryVersion, assetVersion, roofState, cameraLayers, work, complete = false;

    function getPropBounds(root) {
        const revision = root.userData.solidTransformRevision;
        if (!root.userData.cacheRenderInputs || !Number.isFinite(revision)) return transientBounds.setFromObject(root);
        let saved = cachedBounds.get(root);
        if (!saved) {
            saved = {box:new THREE.Box3()};
            cachedBounds.set(root,saved);
        }
        // Поворот камеры меняет экранную проекцию, мировые границы остаются прежними.
        if (saved.revision !== revision || saved.geometry !== geometryVersion || saved.assets !== assetVersion) {
            saved.box.setFromObject(root);
            saved.revision = revision;
            saved.geometry = geometryVersion;
            saved.assets = assetVersion;
        }
        return saved.box;
    }

    function project(x, y, z, matrix) {
        projected.set(x, y, z, 1).applyMatrix4(matrix);
        if (projected.w <= 0 || projected.z <= -projected.w || projected.z >= projected.w) return null;
        return [(1 + projected.x / projected.w) * columns / 2, (1 + projected.y / projected.w) * rows / 2,
            projected.z / projected.w];
    }

    function projectBox(box, matrix) {
        const corners = [];
        for (let i = 0; i < 8; i++) {
            const corner = project(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y,
                i & 4 ? box.max.z : box.min.z, matrix);
            if (!corner) return null;
            corners.push(corner);
        }
        return corners;
    }

    function addFace(points, side, cells) {
        const winding = area(points);
        if (Math.abs(winding) < minArea || winding < 0 && side === THREE.FrontSide
            || winding > 0 && side === THREE.BackSide) return;
        if (winding < 0) points.reverse();
        const face = { points, ...bounds(points) };
        // Горячий путь при проекции граней не требует возобновляемого обхода.
        const minX = Math.max(0, Math.floor(face.minX)), maxX = Math.min(columns - 1, Math.floor(face.maxX));
        const minY = Math.max(0, Math.floor(face.minY)), maxY = Math.min(rows - 1, Math.floor(face.maxY));
        for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
            (cells[y * columns + x] ||= []).push(face);
        }
    }

    function* addCover(root, camera, cells) {
        if (!root.visible) return;
        const boxes = root.userData.occlusionSolidParts;
        if (boxes) {
            // Отдельные прямоугольники сохраняют отверстия даже после объединения мешей стены.
            const material = root.children[0]?.material;
            if (!root.children.every(mesh => mesh.visible && mesh.material === material && mesh.layers.test(camera.layers))
                || !opaque(material) || root.matrixWorld.determinant() <= 0) return;
            meshProjection.multiplyMatrices(viewProjection, root.matrixWorld);
            for (const box of boxes) {
                const corners = projectBox(box, meshProjection);
                if (corners) for (const face of boxFaces) addFace(face.map(index => corners[index]), material.side, cells);
                if (sliceGeometry) yield;
            }
            return;
        }
        const stack = [root];
        while (stack.length) {
            const mesh = stack.pop();
            if (sliceGeometry) yield;
            if (!mesh.visible) continue;
            for (let i = mesh.children.length - 1; i >= 0; i--) stack.push(mesh.children[i]);
            if (!mesh.isMesh || !opaque(mesh.material) || !mesh.layers.test(camera.layers)
                || mesh.matrixWorld.determinant() <= 0 || !frustum.intersectsObject(mesh)) continue;
            const geometry = mesh.geometry, positions = geometry.attributes.position, index = geometry.index;
            if (geometry.attributes.roofWaveOffset) continue;
            const length = index?.count ?? positions?.count ?? 0;
            const start = geometry.drawRange.start, end = Math.min(length, start + geometry.drawRange.count);
            if (end - start > maxCoverTriangles * 3) continue;
            meshProjection.multiplyMatrices(viewProjection, mesh.matrixWorld);
            const points = new Array(positions?.count ?? 0);
            const vertex = i => {
                const n = index ? index.getX(i) : i;
                if (points[n] === undefined) points[n] = project(positions.getX(n), positions.getY(n), positions.getZ(n), meshProjection);
                return points[n];
            };
            for (let i = start; i + 2 < end; i += 3) {
                const a = vertex(i), b = vertex(i + 1), c = vertex(i + 2);
                if (a && b && c) addFace([a, b, c], mesh.material.side, cells);
                if (sliceGeometry && (i-start) % 24 === 21) yield;
            }
        }
    }

    function* isCovered(root, cells) {
        if (!root.visible) return false;
        const box = getPropBounds(root);
        if (box.isEmpty() || !frustum.intersectsBox(box)) return false;
        const corners = projectBox(box, viewProjection);
        if (!corners) return false;
        const rect = bounds(corners);
        const padding = .025;
        rect.minX = Math.max(0, rect.minX - padding); rect.maxX = Math.min(columns, rect.maxX + padding);
        rect.minY = Math.max(0, rect.minY - padding); rect.maxY = Math.min(rows, rect.maxY + padding);
        if (rect.minX >= rect.maxX || rect.minY >= rect.maxY) return false;
        const faces = new Set();
        let inspected = 0;
        for (const index of cellsIn(rect)) {
            for (const face of cells[index] || []) {
                if (sliceGeometry && ++inspected % 32 === 0) yield;
                if (face.maxZ + 4e-6 >= rect.minZ || face.minX >= rect.maxX || face.maxX <= rect.minX
                    || face.minY >= rect.maxY || face.maxY <= rect.minY) continue;
                faces.add(face);
                if (faces.size >= maxFacesPerProp) break;
            }
            if (faces.size >= maxFacesPerProp) break;
        }
        let fragments = [[[rect.minX, rect.minY], [rect.maxX, rect.minY], [rect.maxX, rect.maxY], [rect.minX, rect.maxY]]];
        // Предмет пропускается только если всё его экранное окно перекрыто более близкими поверхностями.
        for (const {points} of faces) {
            const remaining = [];
            for (const fragment of fragments) subtractFace(fragment, points, remaining);
            if (!remaining.length) return true;
            if (remaining.length > maxFragments) return false;
            fragments = remaining;
            if (sliceGeometry) yield;
        }
        return false;
    }

    function invalidate() {
        work = null;
        complete = false;
        hidden = empty;
    }

    function* collect(camera, roots, roofs, fadedRoots) {
        const props = [], cover = [], result = new Set(), cells = new Array(columns * rows);
        for (let i = 0; i < roots.length; i++) {
            const root = roots[i];
            if (root.userData.occlusionProp && root.visible) props.push(root);
            if (sliceGeometry && i % 128 === 127) yield;
        }
        if (!props.length) return empty;
        for (const roof of roofs) if (!fadedRoots?.has(roof)) cover.push(roof);
        for (let i = 0; i < roots.length; i++) {
            const root = roots[i], type = root.userData.locationObject?.type;
            if ((root.userData.occlusionSolidParts || type === 'roof' || type === 'ceiling' || type === 'floor')
                && !fadedRoots?.has(root)) cover.push(root);
            if (sliceGeometry && i % 128 === 127) yield;
        }
        for (const root of cover) {
            yield* addCover(root, camera, cells);
            yield;
        }
        for (const root of props) {
            if (yield* isCovered(root, cells)) result.add(root);
            yield;
        }
        // Частичный расчёт никогда не используется для изменения видимости.
        return result.size ? result : empty;
    }

    return {
        invalidate,
        prepare(camera, roots, roofs, version, models, state, fadedRoots) {
            camera.updateMatrixWorld();
            if (geometryVersion !== version || assetVersion !== models || roofState !== state || cameraLayers !== camera.layers.mask
                || !cameraWorld.equals(camera.matrixWorld) || !projection.equals(camera.projectionMatrix)) {
                invalidate();
                cameraWorld.copy(camera.matrixWorld);
                projection.copy(camera.projectionMatrix);
                geometryVersion = version;
                assetVersion = models;
                roofState = state;
                cameraLayers = camera.layers.mask;
                // При повороте показываем полную сцену. Пересчёт начинается после остановки камеры.
                return hidden;
            }
            if (complete) return hidden;
            const deadline = now() + budgetMs;
            if (!work) {
                work = collect(camera, roots, roofs, fadedRoots);
                viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
                frustum.setFromProjectionMatrix(viewProjection);
            }
            while (now() < deadline) {
                const step = work.next();
                if (!step.done) continue;
                hidden = step.value;
                complete = true;
                work = null;
                break;
            }
            return hidden;
        },
    };
}
