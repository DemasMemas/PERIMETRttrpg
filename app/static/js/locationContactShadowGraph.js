// В масках прозрачности не нужны ветки, которые N8AO всё равно скрывает.
// Сохраняем иерархию и оригинальные объекты: слои, renderOrder и матрицы не меняются.
export function installContactShadowMaskGraph(pass, colorRenderList = null, colorLights = null) {
    let owner = pass;
    const original = owner?.renderTransparency;
    if (typeof original !== 'function') return () => {};
    const needed = new Set();
    const changed = [], originals = [], usedFilters = [];
    let filteredChildren = new WeakMap();
    let active = false, disposed = false;

    function mark(node) {
        while (node && !needed.has(node)) {
            needed.add(node);
            node = node.parent;
        }
    }

    function collect(node) {
        // Vendor обрабатывает также дождь/LineSegments, Sprite и Points с material.
        if (node.isLight || (node.material && ((node.material.transparent && !node.userData?.treatAsOpaque)
            || node.userData?.cannotReceiveAO))) mark(node);
    }

    function collectDrawn(node) {
        if (node.isLight || node.material && node.userData?.cannotReceiveAO) mark(node);
    }

    function restore() {
        for (let i = changed.length - 1; i >= 0; i--) changed[i].children = originals[i];
        for (let i = 0; i < usedFilters.length; i++) usedFilters[i].length = 0;
        changed.length = originals.length = usedFilters.length = 0;
        needed.clear();
    }

    function renderTransparency(renderer) {
        const scene = this.scene;
        const shadowMap = renderer?.shadowMap;
        if (disposed || active || !scene?.traverseVisible || scene.matrixWorldAutoUpdate !== false
            || scene.overrideMaterial || !shadowMap || shadowMap.needsUpdate) return original.apply(this, arguments);
        active = true;
        const autoUpdate = shadowMap.autoUpdate, needsUpdate = shadowMap.needsUpdate;
        try {
            needed.add(scene);
            const renderList = colorRenderList?.();
            if (renderList?.transparent && renderList.transmissive) {
                // WebGL уже проверил слои камеры и границы мешей в цветовом проходе.
                // Запоминаем объекты до того, как проход маски перезапишет список.
                for (const items of [renderList.transparent, renderList.transmissive]) {
                    for (const { object } of items) {
                        if (object.userData?.cannotReceiveAO
                            || object.material?.transparent && !object.userData?.treatAsOpaque) mark(object);
                    }
                }
                const lights = colorLights?.();
                if (lights && renderList.opaque) {
                    for (const light of lights) mark(light);
                    for (const {object} of renderList.opaque) {
                        if (object.userData?.cannotReceiveAO) mark(object);
                    }
                } else scene.traverseVisible(collectDrawn);
            } else scene.traverseVisible(collect);
            for (const node of needed) {
                const children = node.children;
                if (!children?.length) continue;
                let filtered = filteredChildren.get(node);
                if (!filtered) {
                    filtered = [];
                    filteredChildren.set(node, filtered);
                }
                usedFilters.push(filtered);
                let count = 0;
                for (let i = 0; i < children.length; i++) {
                    const child = children[i];
                    if (needed.has(child)) filtered[count++] = child;
                }
                filtered.length = count;
                if (count === children.length) continue;
                changed.push(node);
                originals.push(children);
                node.children = filtered;
            }
            // Цветной проход уже обновил карты. enabled сохраняет прежний вариант шейдеров.
            shadowMap.autoUpdate = false;
            shadowMap.needsUpdate = false;
            return original.apply(this, arguments);
        } finally {
            try { restore(); }
            finally {
                shadowMap.autoUpdate = autoUpdate;
                shadowMap.needsUpdate = needsUpdate || shadowMap.needsUpdate;
                active = false;
            }
        }
    }

    owner.renderTransparency = renderTransparency;
    return function releaseContactShadowMaskGraph() {
        if (disposed) return;
        disposed = true;
        if (owner?.renderTransparency === renderTransparency) owner.renderTransparency = original;
        owner = null;
        if (!active) restore();
        filteredChildren = new WeakMap();
    };
}
