const test = require('node:test');
const assert = require('node:assert/strict');

test('Текстура скелета обновляется при движении кости и смене bind-матрицы', async () => {
    const T = await import('../app/static/js/threeRuntime.js');
    const {cacheCharacterSkeletonUpdate} = await import('../app/static/js/characterVariantTraversal.js');
    const bone = new T.Bone(), skeleton = new T.Skeleton([bone]);
    let reused = 0;
    skeleton.computeBoneTexture();
    cacheCharacterSkeletonUpdate(skeleton, () => reused++);
    try {
        skeleton.update();
        const initialVersion = skeleton.boneTexture.version;
        const initialPalette = skeleton.boneMatrices.slice();
        skeleton.update();
        assert.equal(reused, 1);
        assert.equal(skeleton.boneTexture.version, initialVersion);
        assert.deepEqual(skeleton.boneMatrices, initialPalette);
        bone.position.x = 2;
        bone.updateMatrixWorld(true);
        skeleton.update();
        assert.equal(skeleton.boneMatrices[12], 2);
        assert.equal(skeleton.boneTexture.version, initialVersion + 1);
        skeleton.boneInverses[0].makeTranslation(-1, 0, 0);
        skeleton.update();
        assert.equal(skeleton.boneMatrices[12], 1);
        skeleton.boneTexture.dispose();
        skeleton.computeBoneTexture();
        skeleton.update();
        assert.equal(reused, 1);
    } finally { skeleton.dispose(); }
});

test('компактный обход сохраняет кости, активную экипировку и теневые ветки', async () => {
    const T = await import('../app/static/js/threeRuntime.js');
    const { cacheCharacterVariantTraversal, createCharacterVariantTraversal } =
        await import('../app/static/js/characterVariantTraversal.js');
    const model = new T.Group(), rig = new T.Group();
    rig.name = 'FieldRig';
    model.add(rig);
    const geometry = new T.BufferGeometry(), material = new T.MeshBasicMaterial();
    const hidden = new T.SkinnedMesh(geometry, material);
    const armor = new T.Group();
    const sleeve = new T.SkinnedMesh(geometry, material);
    const equipped = new T.SkinnedMesh(geometry, material);
    const shadow = new T.SkinnedMesh(geometry, material);
    const bone = new T.Bone();
    hidden.visible = sleeve.visible = shadow.visible = false;
    shadow.userData.physicalShadowVisible = true;
    armor.add(sleeve);
    rig.add(bone, armor, hidden, equipped, shadow);
    const source = rig.children;
    const entries = new Map([[1, { humanAppearanceModel: model }]]);
    const traversal = createCharacterVariantTraversal();

    cacheCharacterVariantTraversal(model);
    traversal.prepare(entries);
    assert.throws(() => traversal.draw(() => {
        assert.deepEqual(rig.children, [bone, equipped, shadow]);
        traversal.draw(() => assert.deepEqual(rig.children, [bone, equipped, shadow]));
        throw new Error('ошибка отрисовки');
    }), /ошибка отрисовки/);
    assert.equal(rig.children, source);

    sleeve.visible = true;
    traversal.prepare(entries);
    traversal.draw(() => assert.equal(rig.children, source));
    cacheCharacterVariantTraversal(model);
    traversal.prepare(entries);
    traversal.draw(() => assert.deepEqual(rig.children, [bone, armor, equipped, shadow]));

    rig.remove(hidden);
    rig.add(new T.Bone());
    assert.equal(rig.children.length, 5);
    traversal.prepare(entries);
    traversal.draw(() => assert.equal(rig.children, source));
});
