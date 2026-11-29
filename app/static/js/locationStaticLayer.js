// Графический слой хранит готовые буферы. Исходные объекты остаются в сцене
// для редактора, лучей выбора, игровых проверок и физических теней.
export function createLocationStaticLayer(THREE, scene) {
    const group = new THREE.Group();
    group.name = 'location_static_draw';
    group.matrixAutoUpdate = group.matrixWorldAutoUpdate = false;
    group.userData.skipSunShadowScan = true;
    scene.add(group);

    const originalChildren = scene.children;
    let revision = 0, renderRevision = -1, matrixRevision = -1;
    let matrixStamp, matrixChildren, renderChildren, restoredChildren;
    let skippedMatrices = 0;
    let excluded = new Set();

    function changed() { revision++; }
    scene.addEventListener('childadded',changed);
    scene.addEventListener('childremoved',changed);

    function updateMatrices(stamp, update) {
        skippedMatrices = 0;
        if (scene.children !== originalChildren) {
            update();
            matrixRevision = -1;
            return;
        }
        if (stamp === undefined || scene.matrixWorldNeedsUpdate
            || matrixRevision !== revision || matrixStamp !== stamp) {
            update();
            matrixRevision = revision;
            matrixStamp = stamp;
            matrixChildren = stamp === undefined ? null : originalChildren.filter(root=>!root.userData.cacheRenderInputs);
            return;
        }
        skippedMatrices = originalChildren.length - matrixChildren.length;
        scene.children = matrixChildren;
        try { update(); }
        finally { scene.children = originalChildren; }
    }

    function setOriginals(nodes) {
        excluded = new Set(nodes.filter(node=>node.parent === scene));
        renderRevision = -1;
    }

    function draw(render) {
        if (restoredChildren || !excluded.size) return render();
        const previous = scene.children;
        if (previous === originalChildren) {
            if (renderRevision !== revision) {
                renderChildren = previous.filter(node=>!excluded.has(node));
                renderRevision = revision;
            }
            scene.children = renderChildren;
        } else {
            // Частный список отсечения камерой действует только в этом проходе.
            scene.children = previous.filter(node=>!excluded.has(node));
        }
        restoredChildren = previous;
        try { return render(); }
        finally { scene.children = previous; restoredChildren = null; }
    }

    function withOriginals(render) {
        const children = scene.children, visible = group.visible;
        if (restoredChildren) scene.children = restoredChildren;
        group.visible = false;
        try { return render(); }
        finally { scene.children = children; group.visible = visible; }
    }

    return {group,updateMatrices,setOriginals,draw,withOriginals,
        get revision() { return revision; },
        get skippedMatrices() { return skippedMatrices; },
        dispose() {
            scene.removeEventListener('childadded',changed);
            scene.removeEventListener('childremoved',changed);
            scene.remove(group);
            excluded.clear();
            matrixChildren = renderChildren = null;
        },
    };
}
