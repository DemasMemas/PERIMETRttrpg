const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const wrapper = fs.readFileSync(path.join(__dirname,'../app/static/js/locationContactShadows.js'),'utf8');
const cacheInstaller = new Function('DoubleSide', 'NormalBlending',
    wrapper.slice(wrapper.indexOf('function installContactShadowMaterialCache('))
    + ';return installContactShadowMaterialCache;');

function createCache(state, { DoubleSide, NormalBlending }) {
    return cacheInstaller(DoubleSide, NormalBlending)(state);
}

function deferred() {
    let resolve;
    const promise=new Promise(done=>{resolve=done;});
    return {promise,resolve};
}

async function flush() { await Promise.resolve();await Promise.resolve();await Promise.resolve(); }


function pass() {
    return {fallbackCalls:0,transparencyMaskMaterial(material){this.fallbackCalls++;return material;}};
}

test('маски прозрачности не сериализуют userData и не клонируют материал в повторных кадрах',async()=>{
    const THREE = await import('../app/static/js/threeRuntime.js');
    const state = pass(), release = createCache(state, THREE);
    let serialized = 0;
    const material = new THREE.MeshStandardMaterial({transparent:true,opacity:.42,side:THREE.DoubleSide});
    let keyReads=0;
    material.customProgramCacheKey=()=>{keyReads++;return 'stable';};
    material.userData.toJSON = () => {serialized++;return {large:'пакет данных'};};
    const mask = state.transparencyMaskMaterial(material);
    assert.notEqual(mask,material);
    assert.equal(mask.isMeshStandardMaterial,true);
    assert.notEqual(mask.uuid,material.uuid);
    assert.equal(serialized,0,'даже первая маска создаётся без JSON-копии');
    const maskVersion = mask.version;
    for(let frame=0;frame<30;frame++) {
        material.version += 2; // Как у двух прозрачных проходов Three для DoubleSide.
        material.opacity = .42-frame/100;
        material.color.setHex(frame % 2 ? 0xff0000 : 0x00ff00);
        assert.equal(state.transparencyMaskMaterial(material),mask);
        assert.equal(mask.opacity,material.opacity);
        assert.ok(mask.color.equals(material.color));
        assert.equal(mask.version,maskVersion,'изменение opacity/цвета и служебной version не перекомпилирует маску');
        const before=keyReads;
        for(let draw=0;draw<5;draw++) assert.equal(mask.customProgramCacheKey(),'stable:n8ao-alpha-mask');
        assert.equal(keyReads,before,'повторные проходы не пересобирают исходный program key');
    }
    assert.equal(serialized,0);
    assert.equal(mask.userData,material.userData);
    release();
    material.dispose();
});

test('маска сохраняет текстуры альфа-канала, параметры отсечения, деформации и исходный compile hook',async()=>{
    const THREE = await import('../app/static/js/threeRuntime.js');
    const state=pass(), release=createCache(state, THREE);
    const material = new THREE.MeshStandardMaterial({transparent:true});
    const uniform = {value:7};
    const hook = function(shader){assert.equal(this,material);shader.uniforms.original=uniform;};
    material.onBeforeCompile=hook;
    material.customProgramCacheKey=()=> 'original-hook';
    material.userData.portableLightBeam={batchKey:'portable',compile:hook,previousCompile:THREE.Material.prototype.onBeforeCompile};
    const plane = new THREE.Plane(new THREE.Vector3(1,0,0),2);
    material.clippingPlanes=[plane];
    material.clipIntersection=true;
    material.clipShadows=true;
    material.alphaTest=.25;
    material.alphaMap=new THREE.Texture();
    const mask=state.transparencyMaskMaterial(material);
    assert.equal(mask.alphaMap,material.alphaMap);
    assert.equal(mask.alphaTest,.25);
    assert.equal(mask.clipIntersection,true);
    assert.equal(mask.clipShadows,true);
    const savedPlane=mask.clippingPlanes[0], savedVersion=mask.version;
    plane.constant=5;
    state.transparencyMaskMaterial(material);
    assert.equal(mask.clippingPlanes[0],savedPlane,'плоскость переиспользуется');
    assert.equal(savedPlane.constant,5);
    assert.equal(mask.version,savedVersion);
    material.alphaMap=new THREE.Texture();
    state.transparencyMaskMaterial(material);
    assert.equal(mask.alphaMap,material.alphaMap);
    assert.ok(mask.version>savedVersion,'изменение shader-варианта обновляет маску');
    const shader={uniforms:{},vertexShader:'skinning and morphs remain',fragmentShader:'#include <alphatest_fragment>\nlighting'};
    mask.onBeforeCompile(shader,{});
    assert.equal(shader.uniforms.original,uniform);
    assert.equal(shader.vertexShader,'skinning and morphs remain');
    assert.match(shader.fragmentShader,/diffuseColor\.a/);
    assert.equal(mask.customProgramCacheKey(),'original-hook:n8ao-alpha-mask');
    let maskDisposed=0;
    mask.addEventListener('dispose',()=>maskDisposed++);
    material.dispose();
    assert.equal(maskDisposed,1);
    assert.equal(state.transparencyMaskMaterials.size,0,'удалённый источник не удерживается кэшем');
    release();
    assert.equal(maskDisposed,1);
});

test('физические, ShaderMaterial и неизвестные расширения сохраняют исходный путь N8AO',async()=>{
    const THREE = await import('../app/static/js/threeRuntime.js');
    const state=pass(), original=state.transparencyMaskMaterial, release=createCache(state, THREE);
    const custom=new THREE.MeshStandardMaterial({transparent:true});
    custom.onBeforeCompile=()=>{};
    class CustomMaterial extends THREE.MeshStandardMaterial { onBeforeCompile(){} }
    const materials=[new THREE.MeshPhysicalMaterial({transparent:true}),new THREE.ShaderMaterial({transparent:true}),
        new THREE.MeshStandardMaterial(),custom,new CustomMaterial({transparent:true})];
    for(const material of materials) assert.equal(state.transparencyMaskMaterial(material),material);
    assert.equal(state.fallbackCalls,materials.length);
    release();
    assert.equal(state.transparencyMaskMaterial,original);
    materials.forEach(material=>material.dispose());
});

function controlHarness(options={}) {
    const state={created:0,passCreated:0,draws:0,disposed:0,depthDisposed:0,composerDisposed:0,
        graphCreated:0,graphDisposed:0,imports:0,prepared:false,errors:[],sizes:[],calls:{main:0,mask:0,ao:0,blur:0,compose:0}};
    const startTarget={name:'исходная игровая цель'};
    let target=startTarget;
    const button={setAttribute(name,value){this[name]=value;},remove(){this.removed=true;}};
    const renderer={capabilities:{isWebGL2:true},extensions:{has:()=>true},autoClear:true,
        info:{autoReset:true,reset(){}},getContext:()=>({SAMPLES:1,getParameter:()=>4}),
        getRenderTarget:()=>target,setRenderTarget:value=>{target=value;},
        compileAsync(){assert.fail('compileAsync не используется для подготовки контактов');}};
    const quad=key=>({render(){state.calls[key]++;},dispose(){}});
    class RenderPass {render(){state.calls.main++;}}
    class N8AOPostPass {
        constructor(){state.pass=this;state.passCreated++;this.configuration={};
            this.depthCopyPass={dispose(){state.depthDisposed++;}};
            this.effectShaderQuad=quad('ao');this.poissonBlurQuad=quad('blur');this.effectCompositerQuad=quad('compose');}
        setQualityMode(){}
        firstFrame(){}
        renderTransparency(){state.calls.mask++;}
        render(){this.renderTransparency();this.effectShaderQuad.render();this.poissonBlurQuad.render();this.effectCompositerQuad.render();}
        dispose(){state.disposed++;}
    }
    let control;
    class EffectComposer {
        constructor(){state.created++;this.passes=[];renderer.autoClear=false;}
        addPass(pass){this.passes.push(pass);}
        render(){state.draws++;options.onDraw?.({state,renderer,control});
            for(const pass of this.passes)pass.render();renderer.setRenderTarget(null);}
        setSize(...size){state.sizes.push(size);}
        dispose(){state.composerDisposed++;for(const pass of this.passes)pass.dispose?.();this.passes=[];}
    }
    const modules=[{EffectComposer,RenderPass},{N8AOPostPass}];
    const source=wrapper.replace(/^import .* from 'three';\s*$/m,'')
        .replace(/^import .*locationContactShadowGraph\.js';\s*$/m,'')
        .replace('export function','function').replace(/await Promise\.all\(\[[\s\S]*?\]\)/,'await modules()');
    const factory=new Function('document','modules','installContactShadowMaskGraph','console',source+';return createLocationContactShadows;')(
        {createElement:()=>button},()=>{state.imports++;return options.gate?options.gate.promise:Promise.resolve(modules);},
        ()=>{state.graphCreated++;return ()=>{state.graphDisposed++;};},{warn:(...args)=>state.errors.push(args)});
    const withSceneState=draw=>{
        state.prepared=true;
        try{return options.withSceneState?options.withSceneState(draw,{control,state,renderer}):draw();}
        finally{state.prepared=false;}
    };
    control=factory({container:{append(){}},renderer,scene:{},camera:{},withSceneState});
    return {state,renderer,control,button,startTarget,modules};
}

test('один настоящий загрузочный кадр prepare сохраняет состояния и не включает контакты',async()=>{
    const h=controlHarness({onDraw:({state,renderer})=>{
        assert.equal(state.prepared,true,'render выполняется внутри временного состояния загрузчика');
        assert.equal(renderer.autoClear,false);
    }});
    assert.equal(await h.control.prepare(),true);
    assert.equal(h.control.enabled,false);
    assert.equal(h.state.created,1);
    assert.equal(h.state.draws,1,'ровно один реальный composer.render под загрузочным экраном');
    assert.equal(h.renderer.getRenderTarget(),h.startTarget);
    assert.equal(h.renderer.autoClear,true);
    assert.equal(h.state.prepared,false);
    await Promise.all([h.control.prepare(),h.control.prepare()]);
    assert.equal(h.state.created,1);
    assert.equal(h.state.draws,1,'повторная подготовка не рисует и не создаёт ресурсы');
    await h.button.onclick();
    assert.equal(h.control.enabled,true);
    assert.equal(h.state.created,1,'первое on использует загрузочный composer');
    assert.equal(h.state.draws,1,'on не запускает дополнительный пробный кадр');
    h.control.dispose();
});

test('30 переключений удерживают один composer и освобождают его и depthCopyPass ровно при dispose',async()=>{
    const h=controlHarness();
    await h.control.prepare();
    for(let i=0;i<30;i++) {
        await h.button.onclick();
        assert.equal(h.control.enabled,true);
        assert.equal(h.renderer.autoClear,false);
        await h.button.onclick();
        assert.equal(h.control.enabled,false);
        assert.equal(h.renderer.autoClear,true);
        assert.equal(h.state.created,1);
        assert.equal(h.state.passCreated,1);
        assert.equal(h.state.disposed,0);
        assert.equal(h.state.depthDisposed,0);
    }
    assert.equal(h.state.draws,1);
    assert.equal(h.state.graphCreated,1);
    h.control.dispose();h.control.dispose();
    assert.equal(h.state.composerDisposed,1);
    assert.equal(h.state.disposed,1);
    assert.equal(h.state.depthDisposed,1);
    assert.equal(h.state.graphDisposed,1);
    assert.equal(h.renderer.autoClear,true);
    assert.equal(h.button.removed,true);
});

test('dispose во время общих imports отменяет prepare и on без создания composer',async()=>{
    const gate=deferred(),h=controlHarness({gate});
    const preparing=h.control.prepare(),opening=h.button.onclick();
    await flush();
    assert.equal(h.state.imports,1,'конкурирующие prepare и on используют одну загрузку');
    assert.equal(h.state.created,0);
    h.control.dispose();
    gate.resolve(h.modules);
    assert.equal(await preparing,false);await opening;
    assert.equal(h.state.created,0);
    assert.equal(h.state.draws,0);
    assert.equal(h.control.enabled,false);
    assert.equal(h.renderer.autoClear,true);
});

test('dispose во временном загрузочном состоянии не рисует и не оставляет контакты активными',async()=>{
    const h=controlHarness({withSceneState:(draw,{control})=>{control.dispose();return draw();}});
    assert.equal(await h.control.prepare(),false);
    assert.equal(h.control.enabled,false);
    assert.equal(h.state.created,1);
    assert.equal(h.state.draws,0);
    assert.equal(h.state.composerDisposed,1);
    assert.equal(h.state.disposed,1);
    assert.equal(h.state.graphDisposed,1);
    assert.equal(h.renderer.autoClear,true);
    assert.equal(h.renderer.getRenderTarget(),h.startTarget);
    assert.equal(h.state.prepared,false);
});

test('параллельные prepare и on используют общий composer и один загрузочный кадр',async()=>{
    const gate=deferred(),h=controlHarness({gate,onDraw:({control})=>assert.equal(control.enabled,false)});
    const first=h.control.prepare(),second=h.control.prepare(),opening=h.button.onclick();
    await flush();
    assert.equal(h.state.created,0);
    assert.equal(h.state.imports,1);
    gate.resolve(h.modules);
    assert.equal(await first,true);
    assert.equal(await second,true);
    await opening;
    assert.equal(h.state.draws,1);
    assert.equal(h.state.created,1);
    assert.equal(h.control.enabled,true,'on выполняется после уже начатого prepare');
    await h.button.onclick();
    assert.equal(h.renderer.autoClear,true);
    assert.equal(h.state.disposed,0);
    h.control.dispose();
    assert.equal(h.state.disposed,1);
});

test('ошибка настоящего загрузочного render восстанавливает состояние и освобождает composer',async()=>{
    const h=controlHarness({onDraw:()=>{throw Error('shader failure');}});
    assert.equal(await h.control.prepare(),false);
    assert.equal(h.state.prepared,false);
    assert.equal(h.renderer.getRenderTarget(),h.startTarget);
    assert.equal(h.renderer.autoClear,true);
    assert.equal(h.state.composerDisposed,1);
    assert.equal(h.state.disposed,1);
    assert.equal(h.state.depthDisposed,1);
    assert.equal(h.state.graphDisposed,1);
    assert.equal(h.state.errors.length,1);
    assert.equal(h.button.disabled,true);
    assert.equal(h.control.enabled,false);
    assert.equal(await h.control.prepare(),false);
    await h.button.onclick();
    assert.equal(h.state.created,1);
    assert.equal(h.state.draws,1);
    h.control.dispose();
    assert.equal(h.state.disposed,1);
});

test('профилировщик восстанавливает renderTransparency, не подменяя aoPass.render',async()=>{
    const h=controlHarness();
    await h.button.onclick();
    const ao=h.state.pass,originalRender=ao.render,originalMask=ao.renderTransparency;
    assert.equal(h.control.render('вид',false,true,true),true);
    assert.equal(ao.render,originalRender);
    assert.notEqual(ao.renderTransparency,originalMask);
    assert.deepEqual(h.state.calls,{main:1,mask:1,ao:1,blur:1,compose:1});
    assert.equal(h.control.render('вид',false,true,false),true);
    assert.equal(ao.renderTransparency,originalMask);
    assert.equal(ao.render,originalRender);
    assert.equal(h.renderer.info.autoReset,true);
    h.control.render('вид',false,true,true);
    await h.button.onclick();
    assert.equal(ao.renderTransparency,originalMask,'off снимает hooks и сохраняет composer');
    assert.equal(h.state.disposed,0);
    h.control.dispose();
    assert.equal(ao.renderTransparency,originalMask);
    assert.equal(ao.render,originalRender);
});
