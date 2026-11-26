const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const read=name=>fs.readFileSync(path.join(__dirname,'../app/static/js',name),'utf8');
const load=source=>import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));

test('VSM оставляет прожекторам исходную глубину и восстанавливает тип карты после ошибки',async()=>{
    const T=await import('../app/static/js/threeRuntime.js');
    const {createLocationShadowPass}=await load(read('locationShadowCache.js'));
    const sun={isDirectionalLight:true,shadow:{autoUpdate:false,needsUpdate:true}};
    const spot={isSpotLight:true,intensity:1,shadow:{autoUpdate:false,needsUpdate:true}};
    const point={isPointLight:true,shadow:{autoUpdate:false,needsUpdate:true,isPointLightShadow:true}};
    for(const light of [sun,spot,point])light.shadow.map={texture:new T.Texture()};
    let fail=false,calls=0;
    const original=lights=>{
        calls++;
        assert.equal(sun.shadow.isPointLightShadow,undefined);
        if(lights.includes(spot))assert.equal(spot.shadow.isPointLightShadow,true,'VSM не размывает глубину прожектора');
        if(fail)throw Error('проверка восстановления');
    };
    const renderer={shadowMap:{enabled:true,autoUpdate:true,needsUpdate:true,render:original,type:T.VSMShadowMap}};
    const pass=createLocationShadowPass(renderer,()=>[],undefined,undefined,undefined,undefined,{rawDepthFilter:T.NearestFilter,momentShadowType:T.VSMShadowMap});
    renderer.shadowMap.render([sun,spot,point]);
    assert.equal(sun.shadow.map.texture.minFilter,T.LinearMipmapLinearFilter,'Фильтр солнца не подменяется');
    assert.equal(spot.shadow.map.texture.minFilter,T.NearestFilter);
    assert.equal(point.shadow.map.texture.minFilter,T.NearestFilter);
    assert.equal(point.shadow.isPointLightShadow,true);
    assert.equal(Object.hasOwn(spot.shadow,'isPointLightShadow'),false);
    fail=true;assert.throws(()=>renderer.shadowMap.render([sun,spot]),/проверка восстановления/);
    assert.equal(Object.hasOwn(spot.shadow,'isPointLightShadow'),false);
    assert.equal(calls,2);pass.dispose();assert.equal(renderer.shadowMap.render,original);
    for(const light of [sun,spot,point])light.shadow.map.texture.dispose();
});

test('Кэш VSM учитывает изменения принимающего тень рельефа и остаётся неподвижным без изменений',async()=>{
    const T=await import('../app/static/js/threeRuntime.js');
    const {createLocationShadowCache}=await load(read('locationShadowCache.js'));
    const scene=new T.Scene(),sun=new T.DirectionalLight(),geometry=new T.PlaneGeometry(4,4),material=new T.MeshStandardMaterial();
    const terrain=new T.Mesh(geometry,material);terrain.receiveShadow=true;terrain.castShadow=false;
    scene.add(sun,sun.target,terrain);
    const renderer={shadowMap:{enabled:true,needsUpdate:false}},cache=createLocationShadowCache(sun,{includeReceivers:true});
    const update=()=>{sun.shadow.needsUpdate=false;scene.updateMatrixWorld();cache.update(scene,renderer,true);return sun.shadow.needsUpdate;};
    assert.equal(update(),true);assert.equal(update(),false);
    geometry.attributes.position.setZ(0,1);geometry.attributes.position.needsUpdate=true;
    assert.equal(update(),true);assert.equal(update(),false);
    terrain.position.x=2;assert.equal(update(),true);assert.equal(update(),false);
    terrain.customDepthMaterial=new T.MeshDepthMaterial();assert.equal(update(),true);assert.equal(update(),true);
    terrain.userData.staticSunShadowDepth=terrain.customDepthMaterial.uuid;terrain.userData.shadowPoseRevision=1;
    assert.equal(update(),true);assert.equal(update(),false,'Штатные отверстия рельефа не сбрасывают кэш каждый кадр');
    terrain.userData.shadowPoseRevision++;assert.equal(update(),true);assert.equal(update(),false);
    terrain.receiveShadow=false;assert.equal(update(),true);assert.equal(update(),false);
    cache.dispose();geometry.dispose();material.dispose();terrain.customDepthMaterial.dispose();
});

test('Массив глубины фонарей сохраняется при VSM солнца, а их шейдер использует прежний PCF',async()=>{
    const T=await import('../app/static/js/threeRuntime.js');
    const portable=await load(read('portableLights.js').replace(/^import .*;$/gm,''));
    const scene=new T.Scene(),material=new T.MeshStandardMaterial(),geometry=new T.BoxGeometry();
    scene.add(new T.Mesh(geometry,material));
    const lamps=portable.createPortableLightRenderer(T,scene);
    await lamps.warm({capabilities:{isWebGL2:true,maxTextures:32},shadowMap:{type:T.VSMShadowMap}},new T.Camera());
    const shader={uniforms:{},vertexShader:T.ShaderLib.standard.vertexShader,fragmentShader:T.ShaderLib.standard.fragmentShader};
    material.onBeforeCompile(shader);
    assert.match(shader.fragmentShader,/sampler2DArray portableSpotDepth/);
    assert.match(shader.fragmentShader,/portableSpotShadow\( portableSpotLayers/);
    assert.match(shader.fragmentShader,/getShadow\( directionalShadowMap/);
    lamps.dispose();geometry.dispose();material.dispose();
});
