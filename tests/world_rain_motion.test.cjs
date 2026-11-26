const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

async function setup() {
    const T = await import('../app/static/js/threeRuntime.js');
    const source = fs.readFileSync(path.join(__dirname,'../app/static/js/weather.js'),'utf8')
        .replace(/^import .*;\r?\n/gm,'').replaceAll('export ','');
    const factory = new Function('THREE','document','scene',source+`;return {
        createRainParticles,updateRain,updateRainIntensity,clock:rainClock,epoch:rainEpoch,
        period:RAIN_CLOCK_PERIOD,epochPeriod:RAIN_EPOCH_PERIOD,get particles(){return rainParticles;}};`);
    const api = factory(T,{createElement:()=>({getContext:()=>({beginPath(){},ellipse(){},fill(){}})})},new T.Scene());
    return {T,api};
}

test('мировой дождь движется uniform-часами без изменения постоянных CPU/GPU-атрибутов и делает паузы',async()=>{
    const {T,api}=await setup();
    api.updateRain(1);
    assert.equal(api.clock.value,0);
    api.createRainParticles(.5);
    const points = api.particles, geometry = points.geometry;
    const positions = geometry.getAttribute('position'), motion = geometry.getAttribute('rainMotion');
    const originalPositions = positions.array.slice(), originalMotion = motion.array.slice();
    assert.equal(positions.count,75000);
    assert.equal(motion.count,75000);
    assert.equal(points.material.size,.8);
    assert.equal(points.material.blending,T.AdditiveBlending);
    assert.equal(points.material.depthWrite,false);
    for(let i=0;i<motion.count;i++) {
        const speed = motion.getX(i), cycles = motion.getY(i);
        const span = api.period * speed / cycles;
        const resetY = span - 50;
        assert.ok(speed>=50 && speed<=150);
        assert.ok(Number.isInteger(cycles));
        assert.ok(resetY>=500-0.0001 && resetY<=600+0.0001,'фактический Yвозврата500..600, длина пути550..650');
        assert.ok(Math.abs(span * cycles / api.period - speed)<1e-9,'скорость каждой капли сохранена');
        assert.ok(geometry.boundingSphere.containsPoint(new T.Vector3(positions.getX(i),resetY,positions.getZ(i))));
        assert.ok(geometry.boundingSphere.containsPoint(new T.Vector3(positions.getX(i),-50,positions.getZ(i))));
    }
    const shader = {uniforms:{},vertexShader:T.ShaderLib.points.vertexShader,fragmentShader:T.ShaderLib.points.fragmentShader};
    points.material.onBeforeCompile(shader);
    assert.equal(shader.uniforms.worldRainClock,api.clock);
    assert.equal(shader.uniforms.worldRainEpoch,api.epoch);
    assert.match(shader.vertexShader,/attribute vec2 rainMotion/);
    assert.match(shader.vertexShader,/transformed\.y = rainSpan - 50\.0 - fract\(rainPhase\) \* rainSpan/);
    assert.match(shader.vertexShader,/transformed\.x = \(worldRainHash/);
    assert.match(shader.vertexShader,/transformed\.z = \(worldRainHash/);
    assert.equal(shader.fragmentShader,T.ShaderLib.points.fragmentShader,'текстура и форма капли не менялись');
    api.updateRain(1023.75);
    assert.equal(api.clock.value,1023.75);
    api.updateRain(.5);
    assert.equal(api.clock.value,.25);
    assert.equal(api.epoch.value,1);
    points.visible=false;
    api.updateRain(5000);
    assert.equal(api.clock.value,.25);
    assert.equal(api.epoch.value,1);
    points.visible=true;
    api.updateRain(.5);
    assert.equal(api.clock.value,.75);
    for(const delta of [0,-1,NaN,Infinity])api.updateRain(delta);
    assert.equal(api.clock.value,.75);
    for(let i=0;i<1000;i++)api.updateRain(1/120);
    assert.equal(positions.version,0);
    assert.equal(motion.version,0);
    assert.deepEqual(positions.array,originalPositions);
    assert.deepEqual(motion.array,originalMotion);
    api.updateRainIntensity(.8);
    assert.equal(points.material.size,1.1);
    geometry.dispose(); points.material.map.dispose(); points.material.dispose();
});

test('фаза и seed дождя непрерывны при wrap часов и эпохи',async()=>{
    const {api}=await setup();
    api.createRainParticles();
    const position=api.particles.geometry.getAttribute('position');
    const motion=api.particles.geometry.getAttribute('rainMotion');
    const sample=(i,time,epoch)=>{
        const speed=motion.getX(i),cycles=motion.getY(i),span=api.period*speed/cycles;
        const phase=time*cycles/api.period+(span-50-position.getY(i))/span;
        return {distance:(phase-Math.floor(phase))*span,cycle:(epoch*cycles+Math.floor(phase))%api.epochPeriod,span,speed};
    };
    for(const epoch of [0,api.epochPeriod-1]) {
        for(let i=0;i<100;i++) {
            const before=sample(i,api.period-.25,epoch);
            const after=sample(i,.25,(epoch+1)%api.epochPeriod);
            const target=(before.distance +before.speed*.5)%before.span;
            assert.ok(Math.abs(after.distance-target)<1e-7);
            const crossed=before.distance+before.speed*.5>=before.span ? 1:0;
            assert.equal(after.cycle,(before.cycle+crossed)%api.epochPeriod,'XZ seed меняется только при возвращении самой капли');
        }
    }
    api.updateRain(api.period*api.epochPeriod+.5);
    assert.equal(api.clock.value,.5);
    assert.equal(api.epoch.value,0);
    const points=api.particles;
    points.geometry.dispose(); points.material.map.dispose(); points.material.dispose();
});
