// Three r162 уже сортирует слои, renderOrder и материалы. Внутри непрерывных
// участков обычной записи глубины уменьшаем переключения шейдеров.
export function installLocationOpaqueOrder(renderer, scene, THREE) {
    const list = renderer.renderLists?.get(scene,0);
    if (!list || !renderer.properties) return draw=>draw();
    const original = list.sort;
    const buckets = new Map(), pool = [];
    let active = false;

    function program(item) {
        const m = item.material;
        if (!item.object.isMesh || !(m.isMeshStandardMaterial || m.isMeshBasicMaterial) || !m.depthTest || !m.depthWrite
            || !m.colorWrite || m.depthFunc !== THREE.LessEqualDepth || m.stencilWrite || m.polygonOffset
            || m.opacity !== 1 || m.wireframe || m.alphaHash || m.alphaTest || m.alphaToCoverage
            || m.blending !== THREE.NormalBlending) return null;
        return renderer.properties.get(m).currentProgram?.id ?? null;
    }

    function sort(opaqueSort, transparentSort) {
        original.call(this,opaqueSort,transparentSort);
        if (!active || opaqueSort) return;
        const items = list.opaque;
        let start = 0, count = 0, switches = 0, previousProgram, group, order;
        function flush() {
            // Первое появление программы определяет порядок. Внутри программы
            // сохраняется уже отсортированный Three порядок материалов и глубины.
            let write = start;
            for (const bucket of buckets.values()) {
                if (switches > buckets.size) for (const item of bucket) items[write++] = item;
                bucket.length = 0;
                pool.push(bucket);
            }
            buckets.clear();
            count = switches = 0;
            previousProgram = undefined;
        }
        for (let i=0;i<items.length;i++) {
            const item = items[i], id = program(item);
            if (id === null || item.groupOrder !== group || item.renderOrder !== order) flush();
            if (id === null) continue;
            if (!count) {
                start = i;
                group = item.groupOrder;
                order = item.renderOrder;
            }
            let bucket = buckets.get(id);
            if (!bucket) {
                bucket = pool.pop() || [];
                buckets.set(id,bucket);
            }
            if (id !== previousProgram) switches++;
            previousProgram = id;
            count++;
            bucket.push(item);
        }
        flush();
    }

    list.sort = sort;
    return draw=>{
        active = true;
        try { return draw(); }
        finally { active = false; }
    };
}
