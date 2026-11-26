// Последнее пассивное наведение обрабатывается один раз за кадр и не чаще заданного интервала.
export function createFrameHover(run,{request=requestAnimationFrame,cancel=cancelAnimationFrame,
    busy=()=>false,intervalMs=40}={}) {
    let frame=null,pending=null,previous=-Infinity;
    function clear(){if(frame!==null)cancel(frame);frame=null;pending=null;}
    function flush(now){
        frame=null;
        if(!pending||busy()){pending=null;return;}
        if(now-previous<intervalMs){frame=request(flush);return;}
        const event=pending;pending=null;previous=now;run(event);
    }
    return {push(event){pending=event;if(frame===null)frame=request(flush);},clear};
}
