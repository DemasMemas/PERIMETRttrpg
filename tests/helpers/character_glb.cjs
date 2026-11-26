const fs = require('node:fs');
const path = require('node:path');

function readCharacterGlb(asset) {
    const file = fs.readFileSync(path.join(__dirname, '../../app/static/models/characters', asset));
    const jsonLength = file.readUInt32LE(12);
    const gltf = JSON.parse(file.toString('utf8', 20, 20 + jsonLength));
    return { file, gltf, binaryOffset: 28 + jsonLength };
}

function readAnimationTracks(asset, clipName) {
    const { file, gltf, binaryOffset } = readCharacterGlb(asset);
    const clip = gltf.animations.find(animation => animation.name === clipName);
    return new Map(clip.channels.map(channel => {
        const { output } = clip.samplers[channel.sampler];
        const accessor = gltf.accessors[output];
        const view = gltf.bufferViews[accessor.bufferView];
        const offset = binaryOffset + (view.byteOffset || 0) + (accessor.byteOffset || 0);
        const components = channel.target.path === 'rotation' ? 4 : 3;
        const frames = Array.from({ length: accessor.count }, (_, frame) =>
            Array.from({ length: components }, (_, component) => file.readFloatLE(offset + (frame * components + component) * 4)));
        return [gltf.nodes[channel.target.node].name + '.' + channel.target.path, frames];
    }));
}

module.exports = { readCharacterGlb, readAnimationTracks };
