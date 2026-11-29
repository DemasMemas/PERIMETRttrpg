const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const read=name=>fs.readFileSync(path.join(__dirname,'../app/static/js',name),'utf8');

test('пассивное наведение объединяет события, сохраняет последнее и отменяется при движении/уходе',async()=>{
    const {createFrameHover}=await import('data:text/javascript;base64,'+Buffer.from(read('frameHover.js')).toString('base64'));
    const queue=new Map(),seen=[];let next=0,busy=false;
    const hover=createFrameHover(event=>seen.push(event),{request:fn=>{queue.set(++next,fn);return next;},
        cancel:id=>queue.delete(id),busy:()=>busy});
    const tick=now=>{const work=[...queue.values()];queue.clear();work.forEach(fn=>fn(now));};
    hover.push(1);hover.push(2);hover.push(3);assert.equal(queue.size,1);
    tick(0);assert.deepEqual(seen,[3]);
    hover.push(4);tick(10);assert.deepEqual(seen,[3]);tick(45);assert.deepEqual(seen,[3,4]);
    hover.push(5);busy=true;tick(100);assert.deepEqual(seen,[3,4]);
    busy=false;hover.push(6);hover.clear();tick(150);assert.deepEqual(seen,[3,4]);assert.equal(queue.size,0);
});

test('диагностика сохраняет статтеры в p95/p99 и отдельно считает работу CPU/GPU',async()=>{
    const {summarizeRenderFrames}=await import('data:text/javascript;base64,'+Buffer.from(read('renderFrameDiagnostics.js')).toString('base64'));
    const result=summarizeRenderFrames([{frameMs:10,cpuMs:3},{frameMs:20,cpuMs:4},{frameMs:100,cpuMs:8}],[2,4]);
    assert.equal(result.frames,3);assert.equal(result.p95,100);assert.equal(result.p99,100);
    assert.equal(result.over16,2);assert.equal(result.over50,1);assert.equal(result.gpuMs,3);
    assert.equal(result.worst[0].cpuMs,8);
    assert.equal(result.fps,1000/(130/3));
    assert.equal(result.outsideSceneMs,115/3);
});

test('пустая запись не выдумывает FPS, а погрешность часов не создаёт отрицательную паузу',async()=>{
    const {summarizeRenderFrames}=await import('data:text/javascript;base64,'+Buffer.from(read('renderFrameDiagnostics.js')).toString('base64'));
    assert.equal(summarizeRenderFrames([]).fps,null);
    assert.equal(summarizeRenderFrames([]).outsideSceneMs,null);
    assert.equal(summarizeRenderFrames([{frameMs:10,cpuMs:10.01}]).outsideSceneMs,0);
});

test('запись не включает синхронное ожидание GPU, удаляет запросы и восстанавливает камеру',async()=>{
    const THREE=await import('../app/static/js/threeRuntime.js');
    const elements=[];
    const document={createElement(){const element={style:{},children:[],append(...items){this.children.push(...items);},remove(){this.removed=true;}};elements.push(element);return element;}};
    const container={append(){}},camera=new THREE.PerspectiveCamera();camera.position.set(10,12,15);
    const controls={target:new THREE.Vector3(),enableDamping:true,enabled:true,update(){}};
    const deleted=[];let created=0,current=null;
    const gl={CURRENT_QUERY:1,QUERY_RESULT_AVAILABLE:2,QUERY_RESULT:3,getExtension:()=>({TIME_ELAPSED_EXT:4,GPU_DISJOINT_EXT:5}),
        getParameter:()=>false,getQuery:()=>current,createQuery:()=>++created,beginQuery(_type,q){current=q;},endQuery(){current=null;},
        getQueryParameter:(_query,key)=>key===2?true:2000000,deleteQuery:q=>deleted.push(q)};
    const draw=()=>{},useProgram=program=>Boolean(program),init=()=>{},finish=()=>{},sort=()=>{};
    const renderList={init,finish,sort};
    const renderer={getContext:()=>gl,info:{memory:{geometries:4,textures:2},programs:[{}]},renderBufferDirect:draw,
        state:{useProgram},renderLists:{get:()=>renderList}};
    const source=read('renderFrameDiagnostics.js').replaceAll('export ','');
    const factory=new Function('document','performance','PerformanceObserver','navigator',source+';return createRenderFrameDiagnostics;')(
        document,{now:()=>10},undefined,{clipboard:{writeText:async()=>{}}});
    const diagnostic=factory({container,renderer,getCamera:()=>camera,getControls:()=>controls,getScene:()=>({})});
    diagnostic.beginFrame(20);diagnostic.beginGpu();assert.equal(created,0,'вне записи GPU не опрашивается');
    const flight=elements.find(element=>element.textContent==='Прогон камеры');flight.onclick();
    assert.equal(controls.enabled,false);
    diagnostic.beginFrame(7010);assert.notEqual(camera.position.x,10);
    diagnostic.beginGpu();diagnostic.frame(7020,{cpuMs:4});
    diagnostic.beginFrame(7030);diagnostic.beginGpu();
    renderList.init();renderList.finish();renderList.sort();
    renderer.renderBufferDirect(camera,null,null,{id:42});
    renderer.renderBufferDirect(camera,null,null,{id:42});
    renderer.state.useProgram(true);renderer.state.useProgram(false);
    diagnostic.frame(7040,{cpuMs:5,shadowUpdated:true,shadowReasons:['поза']});
    diagnostic.stop();
    assert.equal(created,2);assert.equal(deleted.length,2);assert.equal(new Set(deleted).size,2);
    assert.deepEqual(camera.position.toArray(),[10,12,15]);assert.equal(controls.enabled,true);assert.equal(controls.enableDamping,true);
    const report=elements.find(element=>element.className?.includes('scene-profile-results')).textContent;
    assert.match(report,/33.4мс/);
    assert.match(report,/Обновления солнечной тени: 1\/1 кадров/);
    assert.match(report,/"commands":2,"programSwitches":1,"materialCount":1/);
    assert.equal(renderer.renderBufferDirect,draw);assert.equal(renderer.state.useProgram,useProgram);
    assert.deepEqual(renderList,{init,finish,sort});
    diagnostic.destroy();assert.ok(elements[0].removed);

    const stages=factory({container,renderer,getCamera:()=>camera,getControls:()=>controls,contactGpuPasses:true});
    elements.findLast(element=>element.textContent==='Запись кадров').onclick();
    for (let i=0;i<6;i++) {
        const time=20+i*11;
        stages.beginFrame(time);
        stages.beginGpu();
        assert.equal(current,null);
        for (const stage of ['mainMs','maskMs','aoMs','composeMs']) stages.measureGpuPass(stage,()=>{});
        stages.frame(time,{cpuMs:4});
    }
    stages.stop();
    const stageReport=elements.findLast(element=>element.className?.includes('scene-profile-results')).textContent;
    assert.match(stageReport,/GPU mainMs: 2.00 мс/);
    assert.match(stageReport,/GPU maskMs: 2.00 мс/);
    assert.match(stageReport,/GPU aoMs: 2.00 мс/);
    assert.match(stageReport,/GPU composeMs: 2.00 мс/);
    assert.equal(created,8);assert.equal(new Set(deleted).size,8);
    stages.destroy();
});
