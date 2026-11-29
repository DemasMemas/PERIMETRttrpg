const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('маска переиспользует стандартную альфу и объединяет проходы только без записи глубины и трафарета', async () => {
    const T = await import('../app/static/js/threeRuntime.js');
    const source = fs.readFileSync(path.join(__dirname, '../app/static/js/locationContactShadows.js'), 'utf8');
    const install = new Function('DoubleSide', 'NormalBlending',
        source.slice(source.indexOf('function installContactShadowMaterialCache('))
        + '\nreturn installContactShadowMaterialCache;')(T.DoubleSide, T.NormalBlending);
    const fallback = Symbol();
    const pass = { transparencyMaskMaterial: () => fallback };
    const dispose = install(pass);
    const basic = new T.MeshBasicMaterial({ transparent: true, opacity: 0.4 });
    assert.equal(pass.transparencyMaskMaterial(basic), basic);
    assert.equal(pass.transparencyMaskMaterials.size, 0);

    const glass = new T.MeshStandardMaterial({ transparent: true, side: T.DoubleSide, depthWrite: false });
    const mask = pass.transparencyMaskMaterial(glass);
    assert.notEqual(mask, glass);
    assert.equal(mask.forceSinglePass, true);
    assert.equal(glass.forceSinglePass, false);
    glass.depthWrite = true;
    assert.equal(pass.transparencyMaskMaterial(glass).forceSinglePass, false);
    glass.depthWrite = false;
    glass.stencilWrite = true;
    assert.equal(pass.transparencyMaskMaterial(glass).forceSinglePass, false);
    glass.stencilWrite = false;
    glass.blending = T.MultiplyBlending;
    assert.equal(pass.transparencyMaskMaterial(glass).forceSinglePass, false);
    basic.onBeforeCompile = () => {};
    assert.equal(pass.transparencyMaskMaterial(basic), fallback);
    dispose();
    assert.equal(pass.transparencyMaskMaterials.size, 0);
});

test('стёкла с одинаковой альфой используют одну маску и сохраняют правила глубины',async()=>{
    const T = await import('../app/static/js/threeRuntime.js');
    const source = fs.readFileSync(path.join(__dirname,'../app/static/js/locationContactShadows.js'),'utf8');
    const install = new Function('DoubleSide','NormalBlending',source.slice(source.indexOf('function installContactShadowMaterialCache('))
        +'\nreturn installContactShadowMaterialCache;')(T.DoubleSide,T.NormalBlending);
    const pass = {transparencyMaskMaterial: material=>material};
    const release = install(pass,T.MeshBasicMaterial);
    const a = new T.MeshStandardMaterial({transparent:true,opacity:.42,side:T.DoubleSide,forceSinglePass:true});
    const b = a.clone();
    b.color.setHex(0xff0000);
    const mask = pass.transparencyMaskMaterial(a);
    assert.ok(mask.isMeshBasicMaterial);
    assert.equal(pass.transparencyMaskMaterial(b),mask);
    assert.equal(mask.opacity,.42);
    b.depthFunc = T.LessDepth;
    assert.notEqual(pass.transparencyMaskMaterial(b),mask);
    const texture = new T.Texture();
    b.alphaMap = texture;
    assert.ok(pass.transparencyMaskMaterial(b).isMeshStandardMaterial);
    let disposals = 0;
    mask.addEventListener('dispose',()=>disposals++);
    release();release();
    assert.equal(disposals,1);
    texture.dispose();a.dispose();b.dispose();
});

test('общая маска обновляется один раз в каждом проходе и видит изменение между ними', async () => {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const vendor = fs.readFileSync(path.join(__dirname, '../app/static/vendor/n8ao-1.10.1/dist/N8AO.js'), 'utf8');
    const start = vendor.indexOf('    renderTransparency(renderer)');
    const end = vendor.indexOf('    configureSampleDependentPasses()', start);
    const render = new Function('$5Whe3$Color', '$05f6997e4b65da14$export$ed4ee5d1e55474a5',
        'return ({' + vendor.slice(start, end) + '}).renderTransparency')(THREE.Color, {Reverse: 1});
    const scene = new THREE.Scene();
    const source = new THREE.MeshBasicMaterial({transparent: true, depthWrite: true, opacity: .2});
    for (let i = 0; i < 4; i++) {
        const pane = new THREE.Mesh(new THREE.BoxGeometry(), source);
        pane.userData.cannotReceiveAO = true;
        scene.add(pane);
    }
    const seen = [];
    const depthTexture = {};
    const copies = [], clears = [];
    const pass = {scene, configuration: {}, reuseTransparencyDepth:true,
        transparencyRenderTargetDWFalse:{depthTexture}, transparencyRenderTargetDWTrue:{depthTexture},
        depthCopyPass: {render() { copies.push('copy'); },
        material: {uniforms: {depthTexture: {}, reverseDepthBuffer: {}}}},
        transparencyMaskMaterial(material) {
            seen.push(material.opacity);
            return {opacity: material.opacity};
        }};
    const renderer = {getClearColor: color => color, getClearAlpha: () => 1, setClearColor() {},
        setRenderTarget() {}, clear(_color, depth) { clears.push(depth); }, render() {
            assert.ok(scene.children.every(mesh => mesh.material === scene.children[0].material));
            assert.equal(scene.children[0].material.opacity, source.opacity);
            source.opacity = .6;
        }};
    render.call(pass, renderer);
    assert.deepEqual(seen, [.2, .6]);
    assert.ok(scene.children.every(mesh => mesh.material === source && mesh.visible));
    assert.equal(pass.transparencyPassMaterials.size, 0);
    assert.equal(copies.length, 2);
    assert.deepEqual(clears, [true, true]);
    source.depthWrite = false;
    render.call(pass, renderer);
    assert.equal(copies.length, 3);
    assert.deepEqual(clears.slice(2), [true, false]);
});

function setup() {
    const state = {renders:0,resets:0,disposed:0,created:0,sizes:[],target:null};
    const button = {setAttribute(name,value){this[name]=value;},remove(){this.removed=true;}};
    const renderer = {capabilities:{isWebGL2:true},extensions:{has:()=>true},autoClear:true,
        info:{autoReset:true,reset(){}},getContext:()=>({SAMPLES:1,getParameter:()=>4}),
        getRenderTarget:()=>state.target,setRenderTarget:target=>{state.target=target;}};
    class EffectComposer {
        constructor(){state.created++;this.passes=[];renderer.autoClear=false;}
        addPass(pass){this.passes.push(pass);}
        render(){state.renders++;}
        setSize(...size){state.sizes.push(size);}
        dispose(){for(const pass of this.passes)pass.dispose?.();}
    }
    class N8AOPostPass {
        constructor(){this.configuration={};state.pass=this;}
        setQualityMode(mode){state.quality=mode;}
        firstFrame(){state.resets++;}
        dispose(){state.disposed++;}
    }
    const source = fs.readFileSync(path.join(__dirname,'../app/static/js/locationContactShadows.js'),'utf8')
        .replace(/^import .* from 'three';\s*$/m,'')
        .replace(/^import .*locationContactShadowGraph\.js';\s*$/m,'')
        .replace('export function','function')
        .replace(/await Promise\.all\(\[[\s\S]*?\]\)/,'await modules()');
    const factory = new Function('document','modules','installContactShadowMaskGraph',source+';return createLocationContactShadows;')(
        {createElement:()=>button},async()=>[{EffectComposer,RenderPass:class{}},{N8AOPostPass}],()=>()=>{});
    const control = factory({container:{append(){}},renderer,scene:{},camera:{}});
    return {state,button,renderer,control};
}

test('контактные тени накапливаются в покое и сбрасываются до отрисовки при изменении сцены или позы',async()=>{
    const {state,button,renderer,control}=setup();
    assert.equal(control.render('view1',false,true),false);
    assert.equal(await control.prepare(),true);
    assert.equal(control.enabled,false,'загрузочный прогрев не включает контакты');
    assert.equal(state.renders,1);
    assert.equal(state.created,1);
    assert.equal(renderer.autoClear,true);
    await control.prepare();
    assert.equal(state.renders,1,'prepare идемпотентен');
    await button.onclick();
    assert.equal(state.created,1,'первое включение переиспользует загрузочный composer');
    assert.equal(state.quality,'Low');
    const enabledResets=state.resets;
    assert.equal(control.render('view1',false,true),true);
    assert.equal(state.pass.configuration.accumulate,true);
    assert.equal(state.resets,enabledResets+1);
    control.render('view1',false,true);
    assert.equal(state.resets,enabledResets+1,'неподвижный кадр сохраняет накопленный AO');
    assert.equal(state.renders,3,'цветная сцена отрисовывается и при сохранённом AO');
    control.render('view1',true,true);
    assert.equal(state.resets,enabledResets+2,'движение или смена позы обновляет AO');
    control.render('view2',false,true);
    assert.equal(state.resets,enabledResets+3,'переключение этажа или состава сцены обновляет AO');
    control.render('view2',false,false);
    assert.equal(state.pass.configuration.accumulate,false,'без проверки геометрии и в первом лице AO остаётся динамическим');
    assert.equal(renderer.info.autoReset,true);
    control.resize(800,600);
    assert.deepEqual(state.sizes,[[800,600,false]]);
    await button.onclick();
    assert.equal(control.render('view2',false,true),false);
    assert.equal(state.disposed,0,'выключение удерживает один composer до выхода из локации');
    assert.equal(renderer.autoClear,true);
    control.dispose();
    assert.equal(state.disposed,1);
    assert.equal(button.removed,true);
});
