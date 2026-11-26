// Диагностика включается вручную; вне записи нет запросов GPU и сборки кадровых объектов.
const average = values => values.length ? values.reduce((sum,value)=>sum+value,0)/values.length : null;
const percentile = (values,p) => values.length ? [...values].sort((a,b)=>a-b)[Math.ceil(values.length*p)-1] : null;
const flightStages = [
    ['Покой до движения', 0, 2], ['Перемещение', 2, 6], ['Поворот', 6, 10],
    ['Приближение', 10, 14], ['Покой после движения', 14, 15],
];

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

export function createRenderFrameDiagnostics({container,renderer,getCamera,getControls,label='Сцена',durationMs=15000,canStart=()=>true}) {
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
    let cameraRun=null,resourcesBefore=null,report='',observer=null,longTasks=[];
    function resources(){
        const context=renderer.getContext?.(),debug=context?.getExtension?.('WEBGL_debug_renderer_info');
        return {geometries:renderer.info?.memory?.geometries||0,textures:renderer.info?.memory?.textures||0,
            programs:renderer.info?.programs?.length||0,heapMB:performance.memory ? +(performance.memory.usedJSHeapSize/1048576).toFixed(1):null,
            width:renderer.domElement?.width,height:renderer.domElement?.height,
            gpu:debug ? context.getParameter(debug.UNMASKED_RENDERER_WEBGL):null,
            logicalProcessors:navigator.hardwareConcurrency??null,browser:navigator.userAgent||null,
            visibility:document.visibilityState||null,
            antialias:context?.getContextAttributes?.()?.antialias??null};
    }
    function disposeQueries(){
        if(query){gl.endQuery(ext.TIME_ELAPSED_EXT);gl.deleteQuery(query);query=null;}
        for(const item of pending)gl.deleteQuery(item);
        pending.length=0;
    }
    function pollGpu(){
        if(!gl||!ext)return;
        if(gl.getParameter(ext.GPU_DISJOINT_EXT)){disposeQueries();return;}
        while(pending.length&&gl.getQueryParameter(pending[0],gl.QUERY_RESULT_AVAILABLE)){
            const item=pending.shift();gpu.push(gl.getQueryParameter(item,gl.QUERY_RESULT)/1e6);gl.deleteQuery(item);
        }
    }
    function restoreCamera(){
        if(!cameraRun)return;
        const {camera,controls,position,target,damping,enabled}=cameraRun;
        camera.position.copy(position);controls.target.copy(target);controls.enableDamping=false;controls.update();
        controls.enableDamping=damping;controls.enabled=enabled;cameraRun=null;
    }
    const f = value=>value===null?'нет данных':value.toFixed(2);
    function stop(){
        if(!active)return;
        active=false;pollGpu();disposeQueries();observer?.disconnect();observer=null;
        const mode=cameraRun?'воспроизводимый полёт':'ручная запись';
        const summary=summarizeRenderFrames(frames,gpu),after=resources();
        const flightSummary=cameraRun ? flightStages.flatMap(([name, from, to])=>{
            // Интервал первого кадра у границы частично относится к предыдущему этапу.
            const samples=frames.filter(frame=>frame.at-frame.frameMs>=from*1000&&frame.at<to*1000);
            if(!samples.length)return [];
            const stats=summarizeRenderFrames(samples);
            const mean=key=>f(average(samples.map(frame=>frame[key]).filter(Number.isFinite)));
            return [`${name}: ${f(stats.fps)} FPS, кадр ${f(stats.frameMs)} мс, p95 ${f(stats.p95)}; CPU ${f(stats.cpuMs)} мс (`+
                `тени ${mean('shadowMs')}, подготовка ${mean('prepareMs')}, рендер ${mean('drawMs')}, подписи ${mean('labelsMs')}); вызовы ${mean('calls')}`];
        }) : [];
        const stages={};
        for(const key of ['updatesMs','matrixMs','shadowMs','prepareMs','drawMs','labelsMs','labelQuickMs','labelEnvironmentMs','labelTerrainMs','labelObjectsMs','labelBoundsMs','labelBodyMs','contactMainMs','contactMaskMs','contactAoMs','contactBlurMs']){
            const values=frames.map(frame=>frame[key]).filter(value=>Number.isFinite(value));
            if(values.length)stages[key]=+average(values).toFixed(3);
        }
        restoreCamera();
        report=[`${label}: ${mode}; ${frames.length} кадров`,
            `Кадр средний ${f(summary.frameMs)}мс; p95 ${f(summary.p95)}; p99 ${f(summary.p99)}`,
            `Фактический FPS записи ${f(summary.fps)}; между завершением предыдущего кадра и работой сцены ${f(summary.outsideSceneMs)}мс`,
            `CPU средний ${f(summary.cpuMs)}мс; p95 ${f(summary.cpuP95)}; GPU ${f(summary.gpuMs)}мс; p95 ${f(summary.gpuP95)} (${gpu.length} измерений)`,
            `Кадры >16.7мс: ${summary.over16}; >33.4мс: ${summary.over33}; >50мс: ${summary.over50}`,
            `Ресурсы до ${JSON.stringify(resourcesBefore)}; после ${JSON.stringify(after)}`,
            `Среднее время частей CPU, мс: ${JSON.stringify(stages)}`,
            ...flightSummary,
            ...(frames.some(frame=>typeof frame.shadowUpdated==='boolean')
                ?[`Обновления солнечной тени: ${frames.filter(frame=>frame.shadowUpdated).length}/${frames.length} кадров`]:[]),
            'Самые долгие кадры (интервал включает ожидание браузера; CPU — работа сцены):',
            ...summary.worst.map(frame=>JSON.stringify(frame)),
            `Долгие задачи браузера: ${JSON.stringify(longTasks)}`,
            'GPU измеряется асинхронно, без gl.finish; отсутствие расширения отмечено как нет данных.',
            'Время вне работы сцены включает другие задачи, оформление страницы и ожидания браузера. Оно не означает простой CPU; CPU и GPU не складываются.',
        ].join('\n');
        panel.textContent=report;record.textContent='Запись кадров';flight.disabled=false;copy.hidden=false;
    }
    function start(auto){
        if(active){stop();return;}
        if(!canStart()){panel.hidden=false;panel.textContent='Сначала завершите текущий профиль сцены.';return;}
        frames=[];gpu=[];longTasks=[];report='';resourcesBefore=resources();started=performance.now();previous=0;displayed=0;
        if(auto){
            const camera=getCamera(),controls=getControls();
            if(!camera||!controls)return;
            controls.update();
            cameraRun={camera,controls,position:camera.position.clone(),target:controls.target.clone(),
                damping:controls.enableDamping,enabled:controls.enabled};
            controls.enableDamping=false;controls.enabled=false;
        }
        gl=renderer.getContext?.();ext=gl?.beginQuery ? gl.getExtension('EXT_disjoint_timer_query_webgl2'):null;
        if(typeof PerformanceObserver!=='undefined'&&PerformanceObserver.supportedEntryTypes?.includes('longtask')){
            observer=new PerformanceObserver(list=>{for(const entry of list.getEntries())if(longTasks.length<30)
                longTasks.push({at:+(entry.startTime-started).toFixed(1),ms:+entry.duration.toFixed(1)});});
            observer.observe({type:'longtask'});
        }
        active=true;panel.hidden=false;copy.hidden=true;record.textContent='Завершить запись';flight.disabled=true;
        panel.textContent=auto?'Прогон камеры: покой → перемещение → поворот → приближение. Камера вернётся обратно.':'Запись кадров: двигайте камеру WASD и мышью в течение 15 секунд.';
    }
    record.onclick=()=>start(false);flight.onclick=()=>start(true);
    copy.onclick=async()=>{try{await navigator.clipboard.writeText(report);}catch{panel.focus();}};
    return {
        get running(){return active;},
        beginFrame(now){
            if(!active)return;
            pollGpu();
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
            if(!active||!ext||query||pending.length>=8||gl.getQuery(ext.TIME_ELAPSED_EXT,gl.CURRENT_QUERY))return;
            query=gl.createQuery();gl.beginQuery(ext.TIME_ELAPSED_EXT,query);
        },
        frame(now,metrics){
            if(!active)return;
            if(query){gl.endQuery(ext.TIME_ELAPSED_EXT);pending.push(query);query=null;}
            if(previous&&frames.length<5000)frames.push({...metrics,at:+(now-started).toFixed(1),frameMs:now-previous});
            previous=now;
            if(now-started>=durationMs){stop();return;}
            if(now-displayed>500){panel.textContent=`${label}: запись ${((now-started)/1000).toFixed(1)} / ${durationMs/1000}с; кадров ${frames.length}`;displayed=now;}
        },
        stop,
        destroy(){stop();tools.remove();panel.remove();},
    };
}
