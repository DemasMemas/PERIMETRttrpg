const test = require('node:test');
const assert = require('node:assert/strict');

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
