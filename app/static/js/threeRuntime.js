import { ColorManagement, ShaderChunk } from '../vendor/three-0.162.0/build/three.module.min.js';

// В локальной сборке r162 compileAsync пропускает материалы, освобождённые при выходе со сцены.
// Сохранённые цвета сцен и палитры материалов были настроены в числах Three r128.
ColorManagement.enabled = false;

// ANGLE D3D11 can report an uninitialized return when it inlines both legacy paths.
ShaderChunk.lights_pars_begin = ShaderChunk.lights_pars_begin.replace(
    /if \( cutoffDistance > 0\.0 && decayExponent > 0\.0 \) \{\s*return ([^;]+);\s*\}\s*return 1\.0;/,
    `float distanceFalloff = 1.0;
    if ( cutoffDistance > 0.0 && decayExponent > 0.0 ) {
        distanceFalloff = $1;
    }
    return distanceFalloff;`
);

export * from '../vendor/three-0.162.0/build/three.module.min.js';
