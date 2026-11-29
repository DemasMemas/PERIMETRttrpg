import { createDirectionalLightField } from './locationDirectionalLightFieldPrototype.js';

let field = null;
self.onmessage = ({data:{config, lamps, walls, revision}}) => {
    try {
        field ??= createDirectionalLightField(config);
        const stats = field.rebuild({lamps,walls});
        const pixels = field.pixels.slice();
        self.postMessage({revision,stats,pixels,hasLight:field.hasLight.value},[pixels.buffer]);
    } catch (error) {
        self.postMessage({revision,error:String(error?.message || error)});
    }
};
