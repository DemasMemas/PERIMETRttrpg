const cached = new WeakMap();

function hiddenPart(part) {
    return part.isSkinnedMesh && !part.visible && !part.children.length
        && !part.userData.physicalShadowVisible && !part.userData.physicalShadow?.visible;
}

export function cacheCharacterVariantTraversal(model) {
    cached.get(model)?.release();
    cached.delete(model);
    const rig = model.getObjectByName('FieldRig');
    if (!rig) return;
    const source = rig.children;
    const keep = [], leaves = [], groups = [];
    for (const branch of source) {
        if (hiddenPart(branch)) {
            leaves.push(branch);
        } else if (branch.isGroup && branch.children.length && branch.children.every(hiddenPart)
            && !branch.userData.physicalShadowVisible && !branch.userData.physicalShadow?.visible) {
            leaves.push(...branch.children);
            groups.push(branch);
        } else keep.push(branch);
    }
    if (!leaves.length) return;
    const watched = [rig, ...groups];
    const invalidate = () => {
        cached.delete(model);
        release();
    };
    function release() {
        for (const node of watched) {
            node.removeEventListener('childadded', invalidate);
            node.removeEventListener('childremoved', invalidate);
        }
    }
    for (const node of watched) {
        node.addEventListener('childadded', invalidate);
        node.addEventListener('childremoved', invalidate);
    }
    cached.set(model, { rig, source, length: source.length, keep, leaves, groups, release });
}

export function createCharacterVariantTraversal() {
    const frame = [];
    let active = false;

    return {
        prepare(entries) {
            frame.length = 0;
            for (const entry of entries.values()) {
                const state = cached.get(entry.humanAppearanceModel);
                if (!state?.leaves.length || state.rig.children !== state.source || state.source.length !== state.length
                    || !state.leaves.every(hiddenPart)
                    || !state.groups.every(branch => !branch.userData.physicalShadowVisible
                        && !branch.userData.physicalShadow?.visible)) continue;
                frame.push(state);
            }
        },
        draw(render) {
            if (active || !frame.length) return render();
            active = true;
            try {
                // Меняется только список обхода. Связи parent нужны матрицам, костям и теням.
                for (const { rig, keep } of frame) rig.children = keep;
                return render();
            } finally {
                for (const { rig, source } of frame) rig.children = source;
                active = false;
            }
        },
    };
}
