// Только проход основной камеры: игровая/FOV-видимость и тени остаются исходными.
export function createLocationCharacterCulling(THREE, getEntries, {includeMutants = true} = {}) {
    const frustum = new THREE.Frustum();
    const viewProjection = new THREE.Matrix4();
    const sphere = new THREE.Sphere(new THREE.Vector3(), 3.5);
    const hidden = [], visibility = [];
    let drawing = false, originalsDepth = 0, disposed = false, culled = 0;

    function intersects(entry, view) {
        const root = entry.model;
        const mutant = includeMutants && root?.userData.mutantModel;
        if (!root || !entry.humanAppearanceModel && !mutant) return true;
        // Запас включает лежачие позы, рюкзаки и вынос оружия/рук за корпус.
        sphere.center.set(0, .9, 0).applyMatrix4(root.matrixWorld);
        sphere.radius = (mutant ? 5 : 3.5) * root.matrixWorld.getMaxScaleOnAxis();
        return view.intersectsSphere(sphere);
    }

    function cull(entry) {
        const root = entry.model;
        if (!root?.visible || intersects(entry,frustum)) return;
        const index = hidden.length;
        hidden[index] = root;
        visibility[index] = root.visible;
        root.visible = false;
    }

    function restore() {
        for (let i = 0; i < hidden.length; i++) hidden[i].visible = visibility[i];
        hidden.length = visibility.length = 0;
    }

    return {
        intersectsShadowPatch(root, view) {
            const id = root.userData.characterId;
            const entry = id == null ? null : getEntries()?.get(id);
            return entry?.model !== root || intersects(entry,view);
        },
        draw(camera, render) {
            if (disposed || drawing || !camera?.projectionMatrix || !camera.matrixWorldInverse) return render();
            drawing = true;
            try {
                camera.updateMatrixWorld();
                viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
                frustum.setFromProjectionMatrix(viewProjection, camera.coordinateSystem);
                getEntries()?.forEach(cull);
                culled = hidden.length;
                return render();
            } finally {
                restore();
                drawing = false;
            }
        },
        withOriginals(render) {
            if (!hidden.length || originalsDepth || disposed) return render();
            originalsDepth++;
            for (let i = 0; i < hidden.length; i++) hidden[i].visible = visibility[i];
            try { return render(); }
            finally {
                // Вложенный физический проход не отменяет скрытие своего владельца фонарём.
                if (!disposed) for (let i = 0; i < hidden.length; i++) hidden[i].visible = false;
                originalsDepth--;
            }
        },
        get culledCount() { return culled; },
        dispose() {
            disposed = true;
            restore();
            culled = 0;
        },
    };
}
