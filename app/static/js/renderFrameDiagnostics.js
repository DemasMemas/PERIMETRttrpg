// Диагностика включается вручную; вне записи нет запросов GPU и сборки кадровых объектов.
const average = values => values.length ? values.reduce((sum,value)=>sum+value,0)/values.length : null;
const percentile = (values,p) => values.length ? [...values].sort((a,b)=>a-b)[Math.ceil(values.length*p)-1] : null;
const flightStages = [
    ['Покой до движения', 0, 2], ['Перемещение', 2, 6], ['Поворот', 6, 10],
    ['Приближение', 10, 14], ['Покой после движения', 14, 15],
];

function traceRenderCommands(renderer, scene, detailedParts, traceDriver) {
    if (!scene || !renderer.renderBufferDirect || !renderer.renderLists || !renderer.state?.useProgram) return null;
    const draw = renderer.renderBufferDirect;
    const list = renderer.renderLists.get(scene, 0);
    const {init, finish, sort} = list;
    const state = renderer.state, useProgram = state.useProgram;
    const materials = new Set();
    const sources = new Map(), sourceKeys = new WeakMap();
    const parts = new Map(), partKeys = new WeakMap();
    const driverCalls = [], slowDraws = [], restoreDriver = [];
    const gl = traceDriver ? renderer.getContext() : null;
    const comparePrograms = (before,after) => {
        if (!before?.cacheKey || !after?.cacheKey || before === after) return undefined;
        const previous = before.cacheKey.split(','), next = after.cacheKey.split(',');
        return {before:before.id,after:after.id,changed:next.flatMap((value,index)=>
            previous[index] === value ? [] : [[index,previous[index],value]]).slice(0,6)};
    };
    let currentDraw = null;
    let drawStages = null;
    if (gl) {
        for (const name of ['bufferData','bufferSubData','texImage2D','texSubImage2D','texImage3D','texSubImage3D',
            'drawArrays','drawElements','drawArraysInstanced','drawElementsInstanced','useProgram',
            'getProgramParameter','getProgramInfoLog','getShaderInfoLog','getShaderParameter',
            'getActiveUniform','getActiveAttrib','getAttribLocation','getUniformLocation',
            'linkProgram','bindVertexArray','vertexAttribPointer','vertexAttribDivisor','bindBuffer',
            'blitFramebuffer','clear','bindFramebuffer']) {
            const original = gl[name];
            if (typeof original !== 'function') continue;
            const owned = Object.hasOwn(gl,name);
            const submit = name.startsWith('draw');
            gl[name] = function (...args) {
                const started = performance.now();
                if (submit && drawStages && drawStages.submitAt === undefined) drawStages.submitAt = started;
                try { return original.apply(this,args); }
                finally {
                    const ms = performance.now()-started;
                    if (submit && drawStages) drawStages.submitMs += ms;
                    if (ms >= 1 && driverCalls.length < 16) driverCalls.push({name,ms:+ms.toFixed(2),draw:currentDraw?.name || currentDraw?.type});
                }
            };
            restoreDriver.push(() => { if (owned) gl[name] = original; else delete gl[name]; });
        }
        const setMaterial = state.setMaterial;
        if (setMaterial) {
            state.setMaterial = function (...args) {
                const started = performance.now();
                if (drawStages) drawStages.programEnd = started;
                try { return setMaterial.apply(this,args); }
                finally { if (drawStages) drawStages.materialEnd = performance.now(); }
            };
            restoreDriver.push(() => { state.setMaterial = setMaterial; });
        }
    }
    let drawBufferMs = 0, renderListMs = 0, renderSortMs = 0, commands = 0, switches = 0, listStarted = 0;
    renderer.renderBufferDirect = function (camera, renderScene, geometry, material, object, group) {
        const before = performance.now();
        const triangles = renderer.info?.render?.triangles || 0;
        const previousDraw = currentDraw;
        const previousStages = drawStages;
        const programBefore = traceDriver ? renderer.properties?.get(material)?.currentProgram : null;
        if (traceDriver) {
            currentDraw = object;
            drawStages = {submitMs:0};
        }
        try { return draw.call(this, camera, renderScene, geometry, material, object, group); }
        finally {
            const stages = drawStages;
            currentDraw = previousDraw;
            drawStages = previousStages;
            const elapsed = performance.now() - before;
            drawBufferMs += elapsed;
            materials.add(material.id);
            commands++;
            if (object) {
                let key = sourceKeys.get(object);
                if (!key) {
                    let root = object;
                    while (root.parent && root.parent !== scene) root = root.parent;
                    const data = root.userData, source = data?.locationObject || data?.sourceObject;
                    if (data?.detailCounts || object.userData?.naturalGrassKind) key = 'трава и декор почвы';
                    else if (data?.characterId != null || object.isSkinnedMesh) key = 'персонажи и мутанты';
                    else if (object.userData?.locationFloorMarksBatch || data?.locationFloorMarksBatch) key = 'сколы и трещины на полу';
                    else if (object.userData?.locationDoorPlaque || data?.locationDoorPlaques) key = 'таблички дверей';
                    else if (object.userData?.locationWindowPane || object.isInstancedMesh && object.userData?.panes) key = 'стёкла окон';
                    else if (data?.locationAnomalyBatch) key = 'anomaly';
                    else if (object.userData?.locationRenderBatch || data?.locationRenderBatch) key = 'группы окружения';
                    else if (data?.tileByFace || data?.tileByVertex || data?.locationTerrainSides
                        || data?.terrainLodGeometry) key = 'рельеф';
                    else if (source?.properties?.furniture_generation) key = 'мебель';
                    else key = source?.type || 'прочие';
                    sourceKeys.set(object, key);
                }
                if (!sources.has(key)) sources.set(key, {calls: 0, triangles: 0, cpu: 0});
                const counts = sources.get(key);
                counts.calls++;
                counts.triangles += (renderer.info?.render?.triangles || 0) - triangles;
                counts.cpu += elapsed;
                if (traceDriver && elapsed >= 1 && slowDraws.length < 12) slowDraws.push({
                    source:key, object:object.name || object.type, material:material.type,
                    materialId:material.id, materialVersion:material.version,
                    grass:object.userData.naturalGrassDrawKind || object.userData.naturalGrassKind,
                    chunk:object.userData.naturalGrassChunk,
                    instances:object.isInstancedMesh ? object.count : undefined,
                    pass:renderScene === null ? 'depth' : 'color', ms:+elapsed.toFixed(2),
                    programMs:stages?.programEnd === undefined ? undefined : +(stages.programEnd-before).toFixed(2),
                    beforeSubmitMs:stages?.submitAt === undefined || stages.materialEnd === undefined
                        ? undefined : +(stages.submitAt-stages.materialEnd).toFixed(2),
                    submitMs:stages?.submitMs,
                    programChange:comparePrograms(programBefore,renderer.properties?.get(material)?.currentProgram),
                });
                if (detailedParts && (key === 'персонажи и мутанты' || key === 'трава и декор почвы'
                    || key === 'прочие' || key === 'группы окружения')) {
                    let part = partKeys.get(object);
                    if (!part) {
                        const name = object.name || object.parent?.name || geometry?.type || object.type;
                        const grassKind = object.userData.naturalGrassKind || object.userData.naturalGrassDrawKind;
                        part = key === 'трава и декор почвы' && grassKind ? `трава: ${grassKind}` : `${key}: ${name}`;
                        partKeys.set(object,part);
                    }
                    parts.set(part,(parts.get(part) || 0)+1);
                }
            }
        }
    };
    state.useProgram = function (program) {
        const changed = useProgram.call(this, program);
        if (changed) switches++;
        return changed;
    };
    list.init = function () { listStarted = performance.now(); return init.call(this); };
    list.finish = function () {
        const result = finish.call(this);
        renderListMs += performance.now() - listStarted;
        return result;
    };
    list.sort = function (opaque, transparent) {
        const before = performance.now();
        try { return sort.call(this, opaque, transparent); }
        finally { renderSortMs += performance.now() - before; }
    };
    return {
        frame() {
            const result = {drawBufferMs, renderListMs, renderSortMs, commands, programSwitches: switches,
                materialCount: materials.size};
            if (driverCalls.length) result.driverCalls = driverCalls.splice(0);
            if (slowDraws.length) result.slowDraws = slowDraws.splice(0);
            drawBufferMs = renderListMs = renderSortMs = commands = switches = 0;
            materials.clear();
            return result;
        },
        sourceBreakdown(frames) {
            const count = Math.max(1, frames);
            return [...sources].sort((a,b) => b[1].cpu - a[1].cpu).slice(0, 15)
                .map(([source,stats]) => `${source} ${Math.round(stats.calls / count)} вызовов / `
                    + `${Math.round(stats.triangles / count)} треугольников / ${(stats.cpu / count).toFixed(2)} мс CPU`).join('\n');
        },
        detailBreakdown(frames) {
            return [...parts].sort((a,b)=>b[1]-a[1]).slice(0,25)
                .map(([part,calls])=>`${part} — ${(calls/Math.max(1,frames)).toFixed(1)}`).join('\n');
        },
        dispose() {
            for (const restore of restoreDriver) restore();
            renderer.renderBufferDirect = draw;
            state.useProgram = useProgram;
            list.init = init;
            list.finish = finish;
            list.sort = sort;
        },
    };
}

export function summarizeRenderFrames(frames,gpu=[]) {
    const times=frames.map(frame=>frame.frameMs),cpu=frames.map(frame=>frame.cpuMs);
    const gaps=frames.map(frame=>Math.max(0,frame.frameMs-frame.cpuMs));
    const frameMs=average(times);
    return {frames:frames.length,frameMs,fps:frameMs>0?1000/frameMs:null,outsideSceneMs:average(gaps),
        p95:percentile(times,.95),p99:percentile(times,.99),
        cpuMs:average(cpu),cpuP95:percentile(cpu,.95),gpuMs:average(gpu),gpuP95:percentile(gpu,.95),gpuSamples:gpu.length,
        over16:times.filter(ms=>ms>16.7).length,over33:times.filter(ms=>ms>33.4).length,over50:times.filter(ms=>ms>50).length,
        worst:[...frames].sort((a,b)=>b.frameMs-a.frameMs).slice(0,8)};
}

export function createRenderFrameDiagnostics({container,renderer,getCamera,getControls,getScene,
    label='Сцена',durationMs=15000,canStart=()=>true,traceCommands=true,detailedParts=false,contactGpuPasses=false,traceDriver=false}) {
    const tools=document.createElement('div');tools.className='render-frame-tools';
    tools.style.cssText='position:absolute;right:16px;bottom:148px;z-index:25;display:flex;gap:6px';
    const record=document.createElement('button'),flight=document.createElement('button'),copy=document.createElement('button');
    for(const button of [record,flight,copy]) { button.type='button';button.className='scene-profile-button';button.style.position='static'; }
    record.textContent='Запись кадров';flight.textContent='Прогон камеры';copy.textContent='Копировать замер';copy.hidden=true;
    record.title='Запись 15 секунд: можно двигать камеру WASD и мышью';
    flight.title='Воспроизводимый прогон: покой, перемещение, поворот и приближение; камера вернётся обратно';
    tools.append(record,flight,copy);
    const panel=document.createElement('pre');
    panel.className='scene-profile-results render-frame-results';panel.hidden=true;
    panel.style.cssText='bottom:196px;right:16px;width:min(740px,calc(100vw - 48px));max-width:calc(100vw - 48px);max-height:min(55vh,calc(100vh - 260px));white-space:pre-wrap;overflow:auto;overflow-wrap:anywhere';
    container.append(tools,panel);
    let active=false,started=0,previous=0,displayed=0,frames=[],gpu=[],pending=[],query=null,gl=null,ext=null;
    let cameraRun=null,resourcesBefore=null,report='',observer=null,longTasks=[],longFrames=[],appTasks=[];
    let supportsLongFrames=false;
    let renderTrace = null;
    const gpuStages = new Map();
    const gpuStageKeys = ['mainMs','maskMs','aoMs','composeMs'];
    let queryStage = null, gpuStageMeasured = false;
    function resources(){
        const context=renderer.getContext?.(),debug=context?.getExtension?.('WEBGL_debug_renderer_info');
        return {geometries:renderer.info?.memory?.geometries||0,textures:renderer.info?.memory?.textures||0,
            programs:renderer.info?.programs?.length||0,heapMB:performance.memory ? +(performance.memory.usedJSHeapSize/1048576).toFixed(1):null,
            width:renderer.domElement?.width,height:renderer.domElement?.height,
            gpu:debug ? context.getParameter(debug.UNMASKED_RENDERER_WEBGL):null,
            multiDraw:renderer.extensions?.has('WEBGL_multi_draw') ?? null,
            logicalProcessors:navigator.hardwareConcurrency??null,browser:navigator.userAgent||null,
            visibility:document.visibilityState||null,
            antialias:context?.getContextAttributes?.()?.antialias??null};
    }
    function disposeQueries(){
        if(query){gl.endQuery(ext.TIME_ELAPSED_EXT);gl.deleteQuery(query);query=null;}
        for(const item of pending)gl.deleteQuery(item.query);
        pending.length=0;
    }
    function pollGpu(){
        if(!gl||!ext)return;
        if(gl.getParameter(ext.GPU_DISJOINT_EXT)){disposeQueries();return;}
        while(pending.length&&gl.getQueryParameter(pending[0].query,gl.QUERY_RESULT_AVAILABLE)){
            const item=pending.shift(), ms=gl.getQueryParameter(item.query,gl.QUERY_RESULT)/1e6;
            gl.deleteQuery(item.query);
            if (!item.stage) gpu.push(ms);
            else {
                if (!gpuStages.has(item.stage)) gpuStages.set(item.stage, []);
                gpuStages.get(item.stage).push(ms);
            }
        }
    }
    function beginGpuQuery(stage = null) {
        if(!active||!ext||query||pending.length>=8||gl.getQuery(ext.TIME_ELAPSED_EXT,gl.CURRENT_QUERY))return false;
        query=gl.createQuery();
        if (!query) return false;
        queryStage=stage;gl.beginQuery(ext.TIME_ELAPSED_EXT,query);
        return true;
    }
    function endGpuQuery() {
        if (!query) return;
        gl.endQuery(ext.TIME_ELAPSED_EXT);pending.push({query,stage:queryStage});query=null;queryStage=null;
    }
    function restoreCamera(){
        if(!cameraRun)return;
        const {camera,controls,position,target,damping,enabled}=cameraRun;
        camera.position.copy(position);controls.target.copy(target);controls.enableDamping=false;controls.update();
        controls.enableDamping=damping;controls.enabled=enabled;cameraRun=null;
    }
    const f = value=>value===null?'нет данных':value.toFixed(2);
    function collectBrowserTiming(entries) {
        const time = value => +(value - started).toFixed(1);
        for (const entry of entries) {
            if (entry.entryType === 'longtask' && longTasks.length < 60) {
                longTasks.push({at:time(entry.startTime),ms:entry.duration});
            } else if (entry.entryType === 'long-animation-frame' && longFrames.length < 60) {
                longFrames.push({at:time(entry.startTime),ms:entry.duration,blockedMs:entry.blockingDuration,
                    render:entry.renderStart ? time(entry.renderStart) : null,
                    layout:entry.styleAndLayoutStart ? time(entry.styleAndLayoutStart) : null,
                    paint:entry.paintTime ? time(entry.paintTime) : null,
                    present:entry.presentationTime ? time(entry.presentationTime) : null,
                    input:entry.firstUIEventTimestamp ? time(entry.firstUIEventTimestamp) : null,
                    scripts:[...entry.scripts].sort((a,b)=>b.duration-a.duration).slice(0,5).map(script=>({
                        at:time(script.startTime),ms:script.duration,styleMs:script.forcedStyleAndLayoutDuration,
                        source:script.sourceURL?.split(/[?#]/,1)[0].split('/').pop(),
                        kind:script.invokerType,fn:script.sourceFunctionName,offset:script.sourceCharPosition,
                    }))});
            }
        }
    }
    function stop(){
        if(!active)return;
        const sources = renderTrace?.sourceBreakdown(frames.length);
        const parts = detailedParts && renderTrace?.detailBreakdown(frames.length);
        renderTrace?.dispose();
        renderTrace = null;
        active=false;pollGpu();disposeQueries();
        if (observer) {
            collectBrowserTiming(observer.takeRecords());
            observer.disconnect();observer=null;
        }
        const mode=cameraRun?'воспроизводимый полёт':'ручная запись';
        const summary=summarizeRenderFrames(frames,gpu),after=resources();
        const shadowFrames=frames.filter(frame=>frame.shadowUpdated);
        const flightSummary=cameraRun ? flightStages.flatMap(([name, from, to])=>{
            // Интервал первого кадра у границы частично относится к предыдущему этапу.
            const samples=frames.filter(frame=>frame.at-frame.frameMs>=from*1000&&frame.at<to*1000);
            if(!samples.length)return [];
            const stats=summarizeRenderFrames(samples);
            const mean=key=>f(average(samples.map(frame=>frame[key]).filter(Number.isFinite)));
            return [`${name}: ${f(stats.fps)} FPS, кадр ${f(stats.frameMs)} мс, p95 ${f(stats.p95)}; CPU ${f(stats.cpuMs)} мс (`+
                `тени ${mean('shadowMs')}, подготовка ${mean('prepareMs')}, рендер ${mean('drawMs')}, подписи ${mean('labelsMs')}); вызовы ${mean('calls')}`];
        }) : [];
        const moving = cameraRun ? [] : frames.filter(frame=>frame.cameraMoved);
        if (moving.length) {
            const stats = summarizeRenderFrames(moving);
            flightSummary.push(`Камера в движении: ${moving.length} кадров, кадр ${f(stats.frameMs)} мс, p95 ${f(stats.p95)}; `
                + `CPU ${f(stats.cpuMs)} мс; вызовы ${f(average(moving.map(frame=>frame.calls).filter(Number.isFinite)))}`);
        }
        const stages={}, prepPeaks={};
        for(const key of ['updatesMs','roofVisibilityMs','matrixMs','shadowMs','shadowScanNodes','shadowEventRoots','prepareMs','drawMs','labelsMs','labelQuickMs','labelEnvironmentMs','labelTerrainMs','labelObjectsMs','labelBoundsMs','labelBodyMs','contactMainMs','contactDepthCopies','contactMaskMs','contactAoMs','contactBlurMs',
            'drawBufferMs','renderListMs','renderSortMs','commands','programSwitches','materialCount','floorFadeMs','occlusionMs',
            'staticBatchMs','staticLayerReused','staticMatricesSkipped','indexUploads','indexUploadBytes','reusedSkeletons',
            'rebuiltBatches','multiDrawGroups','indexRangeGroups','lightFieldWorker','frustumSkippedGroups','frustumSkippedSections','frustumSkippedRoots','coveredObjects','distantInteriors','distantRoofs','sceneModesMs',
            'propOcclusionMs','buildingOcclusionMs','visualBatchMs','anomalyPrepareMs',
            'reflectionSetupMs','reflectionDrawMs','anomalyRestoreMs','batchRestoreMs','fadeRestoreMs','sceneRestoreTailMs']){
            const values=frames.map(frame=>frame[key]).filter(value=>Number.isFinite(value));
            if(values.length)stages[key]=+average(values).toFixed(3);
        }
        for (const key of ['sceneModesMs','propOcclusionMs','buildingOcclusionMs','visualBatchMs','anomalyPrepareMs','fadeRestoreMs']) {
            if (!Number.isFinite(frames[0]?.propOcclusionMs)) break;
            let peak = frames[0];
            for (const frame of frames) if (frame[key] > peak[key]) peak = frame;
            if (Number.isFinite(peak[key])) prepPeaks[key] = {ms:+peak[key].toFixed(2), at:peak.at};
        }
        restoreCamera();
        report=[`${label}: ${mode}; ${frames.length} кадров`,
            `Кадр средний ${f(summary.frameMs)}мс; p95 ${f(summary.p95)}; p99 ${f(summary.p99)}`,
            `Фактический FPS записи ${f(summary.fps)}; между завершением предыдущего кадра и работой сцены ${f(summary.outsideSceneMs)}мс`,
            `CPU средний ${f(summary.cpuMs)}мс; p95 ${f(summary.cpuP95)}; GPU ${f(summary.gpuMs)}мс; p95 ${f(summary.gpuP95)} (${gpu.length} измерений)`,
            ...[...gpuStages].map(([stage, values]) => `GPU ${stage}: ${f(average(values))} мс, p95 ${f(percentile(values,.95))}, ${values.length} измерений`),
            `Кадры >16.7мс: ${summary.over16}; >33.4мс: ${summary.over33}; >50мс: ${summary.over50}`,
            `Ресурсы до ${JSON.stringify(resourcesBefore)}; после ${JSON.stringify(after)}`,
            `Среднее время частей CPU, мс: ${JSON.stringify(stages)}`,
            ...(Object.keys(prepPeaks).length ? [`Пики подготовки, мс: ${JSON.stringify(prepPeaks)}`] : []),
            ...(sources ? [`Стоимость отправки команд по источникам\n${sources}`] : []),
            ...(parts ? [`Детали по источникам, команд на кадр\n${parts}`] : []),
            ...flightSummary,
            ...(frames.some(frame=>typeof frame.shadowUpdated==='boolean')
                ?[`Обновления солнечной тени: ${shadowFrames.length}/${frames.length} кадров`,
                    ...shadowFrames.filter(frame=>frame.shadowReasons?.length).slice(0, 8)
                        .map(frame=>`Тень на ${(frame.at/1000).toFixed(2)} с · ${frame.shadowReasons.join(', ')}`)]:[]),
            'Самые долгие кадры (интервал включает ожидание браузера; CPU — работа сцены):',
            ...summary.worst.map(frame=>JSON.stringify({...frame, outsideMs:+Math.max(0,frame.frameMs-frame.cpuMs).toFixed(1),
                browserTasks:longTasks.filter(task=>task.at < frame.at && task.at+task.ms > frame.at-frame.frameMs),
                longFrames:longFrames.filter(entry=>entry.at < frame.at && entry.at+entry.ms > frame.at-frame.frameMs)
                    .map(entry=>entry.at),
            })),
            `Долгие задачи браузера: ${JSON.stringify(longTasks)}`,
            `Длинные циклы браузера: ${supportsLongFrames ? JSON.stringify(longFrames) : 'нет данных'}`,
            `Задачи приложения между кадрами: ${JSON.stringify(appTasks)}`,
            'GPU измеряется асинхронно, без gl.finish; отсутствие расширения отмечено как нет данных.',
            'Время вне работы сцены включает другие задачи, оформление страницы и ожидания браузера. Оно не означает простой CPU; CPU и GPU не складываются.',
        ].join('\n');
        panel.textContent=report;record.textContent='Запись кадров';flight.disabled=false;copy.hidden=false;
    }
    function start(auto){
        if(active){stop();return;}
        if(!canStart()){panel.hidden=false;panel.textContent='Сначала завершите текущий профиль сцены.';return;}
        frames=[];gpu=[];gpuStages.clear();longTasks=[];longFrames=[];appTasks=[];report='';resourcesBefore=resources();started=performance.now();previous=0;displayed=0;
        if(auto){
            const camera=getCamera(),controls=getControls();
            if(!camera||!controls)return;
            controls.update();
            cameraRun={camera,controls,position:camera.position.clone(),target:controls.target.clone(),
                damping:controls.enableDamping,enabled:controls.enabled};
            controls.enableDamping=false;controls.enabled=false;
        }
        gl=renderer.getContext?.();ext=gl?.beginQuery ? gl.getExtension('EXT_disjoint_timer_query_webgl2'):null;
        if (traceCommands) renderTrace = traceRenderCommands(renderer,getScene?.(),detailedParts,traceDriver);
        if (typeof PerformanceObserver !== 'undefined') {
            const types = PerformanceObserver.supportedEntryTypes || [];
            supportsLongFrames = types.includes('long-animation-frame');
            const measured = ['longtask','long-animation-frame'].filter(type=>types.includes(type));
            if (measured.length) {
                observer=new PerformanceObserver(list=>collectBrowserTiming(list.getEntries()));
                observer.observe({entryTypes:measured});
            }
        }
        active=true;panel.hidden=false;copy.hidden=true;record.textContent='Завершить запись';flight.disabled=true;
        panel.textContent=auto?'Прогон камеры: покой → перемещение → поворот → приближение. Камера вернётся обратно.':'Запись кадров: двигайте камеру WASD и мышью в течение 15 секунд.';
    }
    record.onclick=()=>start(false);flight.onclick=()=>start(true);
    copy.onclick=async()=>{try{await navigator.clipboard.writeText(report);}catch{panel.focus();}};
    return {
        get running(){return active;},
        appTask(name, from, to) {
            if (active && appTasks.length < 60 && to-from >= 2) {
                appTasks.push({name,at:+(from-started).toFixed(1),ms:+(to-from).toFixed(1)});
            }
        },
        beginFrame(now){
            if(!active)return;
            pollGpu();
            gpuStageMeasured = false;
            if(cameraRun){
                const t=Math.min(15,(now-started)/1000),{camera,controls,position:p,target:c}=cameraRun;
                let tx=0,tz=0,angle=0,scale=1;
                const span=Math.min(16,Math.hypot(p.x-c.x,p.z-c.z)*.12);
                if(t>=2&&t<6){const phase=(t-2)/4*Math.PI*2;tx=Math.sin(phase)*span;tz=(1-Math.cos(phase))*span*.5;}
                if(t>=6&&t<10)angle=Math.sin((t-6)/4*Math.PI*2)*Math.PI/2;
                if(t>=10&&t<14)scale=1-.45*Math.sin((t-10)/4*Math.PI);
                const x=p.x-c.x,z=p.z-c.z;
                controls.target.copy(c);controls.target.x+=tx;controls.target.z+=tz;
                camera.position.set(c.x+tx+(x*Math.cos(angle)+z*Math.sin(angle))*scale,
                    c.y+(p.y-c.y)*scale,c.z+tz+(-x*Math.sin(angle)+z*Math.cos(angle))*scale);
            }
        },
        beginGpu(){
            if (!contactGpuPasses) beginGpuQuery();
        },
        measureGpuPass(stage, render) {
            if (!contactGpuPasses || gpuStageMeasured || stage !== gpuStageKeys[frames.length % gpuStageKeys.length]
                || !beginGpuQuery(stage)) return render();
            gpuStageMeasured = true;
            try { return render(); }
            finally { endGpuQuery(); }
        },
        frame(now,metrics){
            if(!active)return;
            endGpuQuery();
            const commands = renderTrace?.frame();
            if(previous&&frames.length<5000)frames.push({...metrics,...commands,at:+(now-started).toFixed(1),frameMs:now-previous});
            previous=now;
            if(now-started>=durationMs){stop();return;}
            if(now-displayed>500){panel.textContent=`${label}: запись ${((now-started)/1000).toFixed(1)} / ${durationMs/1000}с; кадров ${frames.length}`;displayed=now;}
        },
        stop,
        destroy(){stop();tools.remove();panel.remove();},
    };
}
