const cached = new WeakMap();

export function cacheCharacterSkeletonUpdate(skeleton, onReuse) {
    const update = skeleton.update;
    let saved = new Float64Array(0), matrices, texture;

    function unchanged(bones, inverses) {
        if (saved.length !== bones.length * 32 || matrices !== skeleton.boneMatrices || texture !== skeleton.boneTexture) return false;
        for (let i = 0; i < bones.length; i++) {
            const world = bones[i].matrixWorld.elements, inverse = inverses[i].elements;
            const offset = i * 32;
            for (let j = 0; j < 16; j++) {
                if (saved[offset + j] !== world[j] || saved[offset + 16 + j] !== inverse[j]) return false;
            }
        }
        return true;
    }

    skeleton.update = function () {
        const {bones, boneInverses} = this;
        if (unchanged(bones, boneInverses)) {
            onReuse();
            return;
        }
        update.call(this);
        if (saved.length !== bones.length * 32) saved = new Float64Array(bones.length * 32);
        for (let i = 0; i < bones.length; i++) {
            saved.set(bones[i].matrixWorld.elements, i * 32);
            saved.set(boneInverses[i].elements, i * 32 + 16);
        }
        matrices = this.boneMatrices;
        texture = this.boneTexture;
    };
}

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

export function createCharacterVariantTraversal({cacheSkeletons = true} = {}) {
    const frame = [];
    const checked = new WeakSet(), skeletons = new WeakSet();
    let active = false;
    let reusedSkeletons = 0;

    function prepareSkeletons(state) {
        if (checked.has(state)) return;
        checked.add(state);
        state.rig.traverse(node => {
            const skeleton = node.skeleton;
            if (!skeleton || skeletons.has(skeleton) || skeleton.bones.some(bone => !bone)) return;
            skeletons.add(skeleton);
            cacheCharacterSkeletonUpdate(skeleton, () => reusedSkeletons++);
        });
    }

    return {
        get reusedSkeletons() { return reusedSkeletons; },
        prepare(entries) {
            frame.length = 0;
            reusedSkeletons = 0;
            for (const entry of entries.values()) {
                const state = cached.get(entry.humanAppearanceModel);
                if (state && cacheSkeletons) prepareSkeletons(state);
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
