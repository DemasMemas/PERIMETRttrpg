// Только проход основной камеры: игровая/FOV-видимость и тени остаются исходными.
export function createLocationCharacterCulling(THREE, getEntries) {
    const frustum = new THREE.Frustum();
    const viewProjection = new THREE.Matrix4();
    const sphere = new THREE.Sphere(new THREE.Vector3(), 3.5);
    const hidden = [], visibility = [];
    let drawing = false, originalsDepth = 0, disposed = false, culled = 0;

    function cull(entry) {
        const root = entry.model;
        if (!entry.humanAppearanceModel || !root?.visible) return;
        // Запас включает лежачие позы, рюкзаки и вынос оружия/рук за корпус.
        sphere.center.set(0, .9, 0).applyMatrix4(root.matrixWorld);
        sphere.radius = 3.5 * root.matrixWorld.getMaxScaleOnAxis();
        if (frustum.intersectsSphere(sphere)) return;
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
