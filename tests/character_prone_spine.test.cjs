const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { readCharacterGlb, readAnimationTracks } = require('./helpers/character_glb.cjs');

test('В положении на животе живот и грудь не скручиваются вокруг позвоночника', async () => {
    const vendor = pathToFileURL(path.join(__dirname, '../app/static/vendor/three-0.162.0/build/three.module.min.js'));
    const { Object3D, Quaternion, Vector3 } = await import(vendor);
    for (const [asset, clip] of [['field_male.glb','prone'], ['field_fall.glb','prone_idle']]) {
        const { gltf } = readCharacterGlb(asset);
        const nodes = gltf.nodes.map(node => {
            const object = new Object3D();
            if (node.rotation) object.quaternion.fromArray(node.rotation);
            return object;
        });
        const rig = new Object3D();
        gltf.nodes.forEach(({ children = [] }, index) => children.forEach(child => nodes[index].add(nodes[child])));
        gltf.scenes[gltf.scene].nodes.forEach(index => rig.add(nodes[index]));
        const spineNames = new Set(['Hips','Abdomen','Torso','Chest']);
        const spine = gltf.nodes.flatMap((node,index) => spineNames.has(node.name) ? [nodes[index]] : []);
        assert.equal(spine.length, spineNames.size);
        const rest = spine.map(bone => bone.getWorldQuaternion(new Quaternion()).invert());
        const tracks = readAnimationTracks(asset,clip);
        const rotations = gltf.nodes.flatMap((node,index) => {
            const frames = tracks.get(node.name + '.rotation');
            return frames ? [{bone:nodes[index],frames}] : [];
        });
        const frameCount = Math.max(...rotations.map(({frames}) => frames.length));
        const across = new Vector3(1,0,0);
        for (let frame=0;frame<frameCount;frame++) {
            for (const {bone,frames} of rotations) bone.quaternion.fromArray(frames[Math.min(frame,frames.length-1)]);
            rig.updateMatrixWorld(true);
            spine.forEach((bone,index) => {
                const orientation = bone.getWorldQuaternion(new Quaternion()).multiply(rest[index]);
                const deviation = across.angleTo(across.clone().applyQuaternion(orientation));
                assert.ok(deviation < .07, `${clip}, кость ${index}, кадр ${frame}: ${deviation}`);
            });
        }
    }
});
