import { createLocationDoorPlaques } from './locationDoorPlaques.js';

// Уровни детализации действуют только на цвет и экранные тени текущего вида.
export function createLocationSceneryLod(THREE, scene, roots, getHeight,
    {batchDoorPlaques = false, groupWindowBatches = false} = {}) {
    const doorPlaques = batchDoorPlaques ? createLocationDoorPlaques(THREE,scene) : null;
    // Состав групп стекла меняется с камерой. Эти буферы не меняют список
    // исходных объектов и не должны сбрасывать кэш матриц всей подлокации.
    const windowDrawRoot = groupWindowBatches ? new THREE.Group() : scene;
    if (windowDrawRoot !== scene) {
        windowDrawRoot.name = 'location_window_batches';
        windowDrawRoot.matrixWorldAutoUpdate = windowDrawRoot.matrixAutoUpdate = false;
        windowDrawRoot.userData.skipSunShadowScan = true;
        windowDrawRoot.userData.locationSceneryDrawRoot = true;
        scene.add(windowDrawRoot);
    }
    const glass = new THREE.BoxGeometry(1, 1, 1);
    const cameraPosition = new THREE.Vector3(), worldPosition = new THREE.Vector3();
    const transform = new THREE.Matrix4(), dimensions = new THREE.Matrix4();
    const frustum = new THREE.Frustum(), viewProjection = new THREE.Matrix4(), previousView = new THREE.Matrix4();
    const partBounds = new THREE.Box3(), rootBounds = new THREE.Box3(), corner = new THREE.Vector3();
    const sectors = new Map(), outside = new Set(), border = new Set(), visibleChildren = [];
    const recentlySmall = new WeakSet(), recentlyTiny = new WeakSet();
    const batches = new Map(), hidden = [], trees = [];
    let offscreenRoots = 0, viewRevision = 0, nearView = false, movedBounds = false;
    let sourceRoots, sourceVersion, inputs = [], enabled = true, drawActive = false;
    let sectorRoots = new WeakMap(), nextBound = 0, originalChildren = null, frame = 0;

    function refreshInputs(allRoots) {
        sourceRoots = allRoots;
        sectorRoots = new WeakMap();
        sectors.clear();
        nextBound = 0;
        inputs = [];
        for (const root of allRoots) {
            const pane = root.children.find(child => child.userData.locationWindowPane);
            const tree = root.children.find(child => child.locationTreeLod);
            const marks = root.children.find(child => child.userData.surfaceMarks);
            const plaque = doorPlaques && root.userData.cacheRenderInputs
                && root.children.find(child => child.userData.locationDoorPlaque);
            if (pane || tree || marks || plaque) inputs.push({root, pane, tree, marks, plaque});
        }
        doorPlaques?.rebuild(inputs);
    }

    function collectBounds() {
        const end = Math.min(nextBound + 128, sourceRoots.length);
        for (; nextBound < end; nextBound++) {
            const root = sourceRoots[nextBound], state = root.userData;
            if (!state.cacheRenderInputs || state.solidTransformRevision === undefined) continue;
            rootBounds.makeEmpty();
            root.traverse(node => {
                if (!node.isMesh) return;
                node.geometry.boundingBox ?? node.geometry.computeBoundingBox();
                if (!node.geometry.boundingBox) return;
                partBounds.copy(node.geometry.boundingBox);
                const waves = node.geometry.getAttribute('roofWaveOffset');
                if (waves) for (const wave of waves.array) {
                    if (wave > 0) partBounds.min.y = Math.min(partBounds.min.y, node.geometry.boundingBox.min.y - wave);
                    else partBounds.max.y = Math.max(partBounds.max.y, node.geometry.boundingBox.max.y - wave);
                }
                rootBounds.union(partBounds.applyMatrix4(node.matrixWorld));
            });
            if (rootBounds.isEmpty()) continue;
            const key = `${Math.floor(root.position.x / 16)}:${Math.floor(root.position.z / 16)}`;
            if (!sectors.has(key)) sectors.set(key, new THREE.Box3());
            const bounds = sectors.get(key);
            bounds.union(rootBounds);
            sectorRoots.set(root, {sector: bounds, bounds: rootBounds.clone(), revision: state.solidTransformRevision});
        }
    }

    function markOutsideSectors(camera, updatedBounds) {
        viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        if (viewRevision && !updatedBounds && !movedBounds && previousView.equals(viewProjection)) return;
        movedBounds = false;
        previousView.copy(viewProjection);
        frustum.setFromProjectionMatrix(viewProjection);
        viewRevision++;
        outside.clear();
        border.clear();
        for (const bounds of sectors.values()) {
            if (!frustum.intersectsBox(bounds)) outside.add(bounds);
        }
        nearView = outside.size * 3 >= sectors.size;
        if (!nearView) return;
        for (const bounds of sectors.values()) {
            if (outside.has(bounds)) continue;
            for (const plane of frustum.planes) {
                const {x, y, z} = plane.normal;
                corner.set(x < 0 ? bounds.max.x : bounds.min.x, y < 0 ? bounds.max.y : bounds.min.y,
                    z < 0 ? bounds.max.z : bounds.min.z);
                if (plane.distanceToPoint(corner) >= 0) continue;
                border.add(bounds);
                break;
            }
        }
    }

    function isOutside(node) {
        const bounds = sectorRoots.get(node);
        if (!bounds || bounds.revision !== node.userData.solidTransformRevision) return false;
        if (bounds.viewRevision !== viewRevision) {
            bounds.viewRevision = viewRevision;
            bounds.outside = outside.has(bounds.sector)
                || nearView && border.has(bounds.sector) && !frustum.intersectsBox(bounds.bounds);
        }
        return bounds.outside;
    }

    function restrictColorGraph() {
        if (!outside.size) return;
        originalChildren = scene.children;
        for (const child of originalChildren) {
            if (!child.visible || !isOutside(child)) visibleChildren.push(child);
        }
        offscreenRoots = originalChildren.length - visibleChildren.length;
        scene.children = visibleChildren;
    }

    function projectedSize(mesh, projection, size) {
        worldPosition.setFromMatrixPosition(mesh.matrixWorld);
        return (size * projection) / Math.max(.1, cameraPosition.distanceTo(worldPosition) - size * .5);
    }

    function withOriginals(draw) {
        if (!drawActive) return draw();
        if (originalChildren) scene.children = originalChildren;
        for (const pane of hidden) pane.visible = true;
        for (const [tree, geometry] of trees) tree.geometry = geometry;
        try { return doorPlaques ? doorPlaques.withOriginals(draw) : draw(); }
        finally {
            if (originalChildren) scene.children = visibleChildren;
            for (const pane of hidden) pane.visible = false;
            for (const [tree] of trees) tree.geometry = tree.locationTreeLod;
        }
    }

    function draw(camera, fadedRoots, version, render, buildingLod = false) {
        offscreenRoots = 0;
        if (!enabled || !camera.isPerspectiveCamera) return render();
        frame++;
        const allRoots = roots();
        const sourceChanged = allRoots !== sourceRoots || sourceVersion !== version;
        if (sourceChanged) {
            refreshInputs(allRoots);
            sourceVersion = version;
        }
        const beforeBounds = nextBound;
        collectBounds();
        markOutsideSectors(camera, sourceChanged || beforeBounds !== nextBound);
        cameraPosition.setFromMatrixPosition(camera.matrixWorld);
        const projection = getHeight() * camera.projectionMatrix.elements[5] * .5;
        const groups = new Map();
        for (const {root, pane, tree, marks} of inputs) {
            if (root.parent !== scene || !root.visible || fadedRoots?.has(root) || isOutside(root)) continue;
            if (tree?.parent === root && tree.visible
                && projectedSize(tree, projection, tree.scale.y) < (recentlySmall.has(tree) ? 100 : 84)) {
                recentlySmall.add(tree);
                trees.push([tree, tree.geometry]);
                tree.geometry = tree.locationTreeLod;
            } else if (tree) recentlySmall.delete(tree);
            if (buildingLod && marks?.visible && projectedSize(marks,projection,.42) < (recentlySmall.has(marks) ? 3.6 : 3.0)) {
                recentlySmall.add(marks);
                hidden.push(marks);
                marks.visible = false;
            } else if (marks) recentlySmall.delete(marks);
            if (!pane?.visible || !pane.material.visible || pane.material.opacity !== .42 || !pane.material.transparent) continue;
            const {width, height} = pane.geometry.parameters;
            const size = projectedSize(pane, projection, Math.max(width, height));
            if (size >= (recentlySmall.has(pane) ? 27 : 22)) {
                recentlySmall.delete(pane);
                continue;
            }
            recentlySmall.add(pane);
            const material = pane.material;
            const {directionalLightFieldPrototype, portableLightBeam} = material.userData;
            const tiny = buildingLod && size < (recentlyTiny.has(pane) ? 11 : 9);
            if (tiny) recentlyTiny.add(pane);
            else recentlyTiny.delete(pane);
            const span = tiny ? 48 : 24;
            const key = [material.color.r, material.color.g, material.color.b, material.version,
                directionalLightFieldPrototype?.batchKey, portableLightBeam?.batchKey,
                pane.layers.mask, pane.receiveShadow, span, Math.floor(worldPosition.x/span), Math.floor(worldPosition.z/span)].join(':');
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(pane);
        }
        drawActive = true;
        try {
            doorPlaques?.prepare(camera,frustum,root => root.parent === scene && root.visible
                && !fadedRoots?.has(root) && !isOutside(root));
            for (const [key, panes] of groups) {
                if (panes.length < 2) continue;
                let batch = batches.get(key);
                if (!batch || batch.instanceMatrix.count < panes.length) {
                    if (batch) { windowDrawRoot.remove(batch); batch.dispose(); }
                    const capacity = 2 ** Math.ceil(Math.log2(panes.length));
                    batch = new THREE.InstancedMesh(glass, panes[0].material, capacity);
                    batch.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
                    batch.userData.cacheInstanceBindings = true;
                    batch.receiveShadow = panes[0].receiveShadow;
                    batch.layers.mask = panes[0].layers.mask;
                    batch.matrixWorldAutoUpdate = false;
                    batch.raycast = () => {};
                    batches.set(key, batch);
                    windowDrawRoot.add(batch);
                }
                batch.material = panes[0].material;
                batch.count = panes.length;
                // Стёкла того же участка часто остаются в этом наборе и при вращении камеры.
                const previous = batch.userData.panes;
                if (!previous || previous.length !== panes.length || panes.some((pane, i) => previous[i] !== pane
                    || pane.parent.userData.solidTransformRevision !== batch.userData.revisions[i])) {
                    panes.forEach((pane, i) => {
                        const {width, height, depth} = pane.geometry.parameters;
                        batch.setMatrixAt(i, transform.copy(pane.matrixWorld).multiply(dimensions.makeScale(width, height, depth)));
                    });
                    batch.instanceMatrix.needsUpdate = true;
                    batch.computeBoundingSphere();
                    batch.userData.panes = panes;
                    batch.userData.revisions = panes.map(pane => pane.parent.userData.solidTransformRevision);
                }
                batch.visible = true;
                batch.userData.lastUsedFrame = frame;
                for (const pane of panes) { hidden.push(pane); pane.visible = false; }
            }
            restrictColorGraph();
            return render();
        } finally {
            drawActive = false;
            doorPlaques?.restore();
            if (originalChildren) scene.children = originalChildren;
            originalChildren = null;
            visibleChildren.length = 0;
            for (const pane of hidden) pane.visible = true;
            for (const [tree, geometry] of trees) tree.geometry = geometry;
            for (const [key, batch] of batches) {
                batch.visible = false;
                if (frame - batch.userData.lastUsedFrame > 180) {
                    windowDrawRoot.remove(batch); batch.dispose(); batches.delete(key);
                }
            }
            hidden.length = trees.length = 0;
        }
    }

    return {
        draw, withOriginals,
        moveProp(root, bounds, before, after) {
            if (sourceRoots !== roots() || sourceVersion !== before) return;
            if (sectorRoots.has(root)) {
                const key = `${Math.floor(root.position.x / 16)}:${Math.floor(root.position.z / 16)}`;
                if (!sectors.has(key)) sectors.set(key,new THREE.Box3());
                const sector = sectors.get(key);
                sector.union(bounds);
                sectorRoots.set(root,{sector,bounds,revision:root.userData.solidTransformRevision});
                movedBounds = true;
            }
            sourceVersion = after;
        },
        get offscreenRoots() { return offscreenRoots; },
        setEnabled(value) { enabled = value; },
        dispose() {
            doorPlaques?.dispose();
            for (const batch of batches.values()) { windowDrawRoot.remove(batch); batch.dispose(); }
            batches.clear();
            if (windowDrawRoot !== scene) scene.remove(windowDrawRoot);
            sectors.clear();
            glass.dispose();
        },
    };
}
