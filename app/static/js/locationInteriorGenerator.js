import { doorOnWall, doorFrameStyle, doorTrimLayout, openingHasInfill, openingHostWall,
    structurePose, structureLevel, structureBuildingId, surfaceHasBreach } from './locationArchitecture.js';

export function partitionMeetsWindow(partition, window) {
    const p=structurePose(partition), w=structurePose(window);
    if (Math.abs(p.axis.x*w.axis.x+p.axis.z*w.axis.z)>.1
        || p.height+Number(partition.properties?.elevation||0)<=Number(window.properties?.elevation||0)) return false;
    const dx=w.x-p.x,dz=w.z-p.z;
    return Math.abs(dx*p.axis.x+dz*p.axis.z)<(p.width+w.depth)/2+.08
        && Math.abs(dx*w.axis.x+dz*w.axis.z)<(w.width+p.depth)/2+.08;
}

function fitGeneratedDoorSwings(objects, kept) {
    const walls = [...kept, ...objects].filter(object => object.type === 'wall');
    const wallPoses = walls.map(structurePose);
    for (const door of objects) {
        if (door.type !== 'door' || !door.properties.is_open || !openingHasInfill(door)) continue;
        const pose = structurePose(door);
        const host = openingHostWall(door, walls);
        if (!host) continue;
        const trim = doorTrimLayout(pose.width, pose.height, doorFrameStyle(door, [host]));
        const nearby = wallPoses.filter((wall, index) => walls[index] !== host
            && wall.height > .12 && Math.hypot(wall.x - pose.x, wall.z - pose.z) < wall.width / 2 + pose.width + .2);
        const clearsWalls = sign => {
            const hingeX = pose.x + sign * pose.axis.x * trim.pivotX;
            const hingeZ = pose.z + sign * pose.axis.z * trim.pivotX;
            for (let step = 1; step <= 6; step++) {
                const angle = step * Math.PI / 12;
                const x = sign * (pose.axis.x * Math.cos(angle) + pose.normal.x * Math.sin(angle));
                const z = sign * (pose.axis.z * Math.cos(angle) + pose.normal.z * Math.sin(angle));
                for (const reach of [.08, .28, .48, .68, .86, 1]) {
                    const px = hingeX + x * trim.panelWidth * reach;
                    const pz = hingeZ + z * trim.panelWidth * reach;
                    const clearance = reach >= .68 && reach <= .86 ? .105 : .06;
                    if (nearby.some(wall => {
                        const dx = px - wall.x, dz = pz - wall.z;
                        return Math.abs(dx * wall.axis.x + dz * wall.axis.z) < wall.width / 2 + clearance
                            && Math.abs(dx * wall.normal.x + dz * wall.normal.z) < wall.depth / 2 + clearance;
                    })) return false;
                }
            }
            return true;
        };
        if (clearsWalls(1)) continue;
        if (clearsWalls(-1)) door.properties.rotation = (pose.angle + Math.PI) % (2 * Math.PI);
        else door.properties.is_open = false;
    }
}

// Plans only partitions. Slabs, shafts, stairs, exterior walls and hand placed
// objects retain their IDs and geometry, including damage already in the shell.
export function planBuildingInterior(source, { buildingId, level = 0, seed = '0',
    buildingType, wealth, condition, materials, partitionMaterial, adjustGeneratedWindows = false } = {}) {
    if (!buildingId || !Number.isInteger(level) || !Array.isArray(source)) return { error: 'Выберите здание и этаж' };
    const peers = source.filter(o => structureBuildingId(o) === buildingId);
    const floor = peers.filter(o => structureLevel(o) === level);
    const previous = floor.filter(o => ['wall','door'].includes(o.type) && o.properties?.layout_generation?.version === 1);
    const kept = floor.filter(o => !previous.includes(o));
    const spec = kept.find(o => o.properties?.building_generation)?.properties.building_generation;
    buildingType ??= spec?.buildingType || 'residential';
    wealth ??= spec?.wealth || 'ordinary';
    condition ??= spec?.condition || 'intact';
    partitionMaterial ??= materials?.partition || spec?.materials?.partition || '';
    if (!['poor', 'ordinary', 'rich'].includes(wealth)
        || !['intact', 'worn', 'damaged', 'ruins'].includes(condition)
        || !['residential','apartments','shop','warehouse','workshop','cafe','clinic','office','school','garage','bathhouse'].includes(buildingType)) return { error: 'Неизвестные параметры планировки' };
    const slabs = kept.filter(o => o.type === 'floor');
    if (!slabs.length) return { error: 'На выбранном этаже нет перекрытия' };
    if (slabs.some(o => Math.abs(Number(o.properties?.elevation || 0) - Number(slabs[0].properties?.elevation || 0)) > .01)) {
        return { error: 'Для планировки нужен пол на одной высоте' };
    }
    const elevation = Number(slabs[0].properties?.elevation || 0);
    const poses = slabs.map(structurePose);
    const inside = (p, x, z, margin = 0) => Math.abs((x-p.x)*p.axis.x+(z-p.z)*p.axis.z) <= p.width/2+margin
        && Math.abs((x-p.x)*p.normal.x+(z-p.z)*p.normal.z) <= p.depth/2+margin;
    const holes = kept.filter(o => ['floor_opening', 'hatch'].includes(o.type)).map(structurePose);
    const circulation = peers.filter(o => ['stairs', 'ladder'].includes(o.type)
        && [level, level-1].includes(structureLevel(o))).map(structurePose);
    const incoming = peers.filter(o => ['stairs', 'ladder'].includes(o.type)
        && structureLevel(o) === level-1).map(structurePose);
    const windows = kept.filter(o=>o.type==='window');
    const fixedWindows = windows.filter(o=>!(adjustGeneratedWindows && o.properties?.building_generation));
    const windowPoses=windows.map(structurePose);
    const protectedPoses = [...holes, ...circulation, ...fixedWindows.map(structurePose),
        ...kept.filter(o => {
            if (['floor', 'roof', 'ceiling', 'floor_opening', 'hatch', 'window'].includes(o.type)
                || adjustGeneratedWindows && o.properties?.structural_debris) return false;
            if (o.type !== 'wall') return true;
            const p=structurePose(o);
            return [-1,1].every(s=>poses.some(f=>inside(f,p.x+s*p.normal.x*.4,p.z+s*p.normal.z*.4)));
        }).map(structurePose)];
    const corners = poses.flatMap(p => [-1,1].flatMap(a => [-1,1].map(b => ({
        x:p.x+a*p.width/2*p.axis.x+b*p.depth/2*p.normal.x,
        z:p.z+a*p.width/2*p.axis.z+b*p.depth/2*p.normal.z,
    }))));
    const minX = Math.floor(Math.min(...corners.map(p=>p.x))), maxX = Math.ceil(Math.max(...corners.map(p=>p.x)));
    const minZ = Math.floor(Math.min(...corners.map(p=>p.z))), maxZ = Math.ceil(Math.max(...corners.map(p=>p.z)));
    if ((maxX-minX)*(maxZ-minZ) > 4096) return { error: 'Планировка поддерживает контур до 4096 м²' };
    const key = (x,z) => `${x}:${z}`;
    const cells = [];
    for (let z=minZ;z<maxZ;z++) for(let x=minX;x<maxX;x++) {
        // Sample the entire tile, rather than bridging a courtyard or a collapsed slab.
        if ([-.49,0,.49].every(dx=>[-.49,0,.49].every(dz=>
            poses.some(p=>inside(p,x+.5+dx,z+.5+dz)) && !holes.some(p=>inside(p,x+.5+dx,z+.5+dz))
            && !incoming.some(p=>inside(p,x+.5+dx,z+.5+dz))))) cells.push({x,z});
    }
    if (!cells.length) return { error: 'Нет целых участков пола для планировки' };
    if(buildingType==='apartments'&&level>=0) {
        if(!spec?.entranceCount)return {error:'Для квартир нужны подъезды и лестницы многоквартирного дома'};
        return planApartmentFloor({kept,previous,cells,spec,minX,minZ,buildingId,level,elevation,
            seed,wealth,condition,partitionMaterial,adjustGeneratedWindows});
    }
    const neighbors = c => [[c.x-1,c.z],[c.x+1,c.z],[c.x,c.z-1],[c.x,c.z+1]].map(([x,z])=>key(x,z));
    const components = list => {
        const remaining = new Map(list.map(c=>[key(c.x,c.z),c])), result=[];
        while (remaining.size) {
            const start=remaining.values().next().value, queue=[start]; remaining.delete(key(start.x,start.z));
            for(let i=0;i<queue.length;i++) for(const k of neighbors(queue[i])) if(remaining.has(k)) {
                queue.push(remaining.get(k));remaining.delete(k);
            }
            result.push(queue);
        }
        return result;
    };
    const random = text => {
        let h=2166136261;for(const c of `${seed}:${level}:${text}`) h=Math.imul(h^c.charCodeAt(0),16777619);
        return (h>>>0)/4294967296;
    };
    const minimum = buildingType==='warehouse' ? 24 : wealth==='rich' ? 16 : wealth==='poor' ? 18 : 10;
    const limit = ({residential:{poor:4,ordinary:5,rich:8},shop:{poor:2,ordinary:4,rich:6},warehouse:{poor:1,ordinary:2,rich:3},garage:{poor:1,ordinary:2,rich:3}}[buildingType]
        ||{poor:4,ordinary:6,rich:8})[wealth];
    const residential=level>=0&&buildingType==='residential';
    const hasHall=level>=0&&!['warehouse','garage'].includes(buildingType);
    const straightHall=residential&&!holes.length&&!circulation.length&&cells.length===(maxX-minX)*(maxZ-minZ);
    const hall=new Set(), cellMap=new Map(cells.map(c=>[key(c.x,c.z),c]));
    if(hasHall) {
        const entrance=peers.find(o=>o.type==='door'&&structureLevel(o)===0&&o.properties?.building_generation);
        const entry=entrance&&structurePose(entrance);
        const startPose=entry?{x:entry.x+entry.normal.x*.6,z:entry.z+entry.normal.z*.6}:{x:minX+1.5,z:minZ+1.5};
        const nearest=p=>cells.reduce((best,c)=>Math.hypot(c.x+.5-p.x,c.z+.5-p.z)<Math.hypot(best.x+.5-p.x,best.z+.5-p.z)?c:best);
        const start=nearest(startPose), queue=[start], parents=new Map([[key(start.x,start.z),null]]);
        for(let i=0;i<queue.length;i++)for(const k of neighbors(queue[i]))if(cellMap.has(k)&&!parents.has(k)) {
            parents.set(k,key(queue[i].x,queue[i].z));queue.push(cellMap.get(k));
        }
        // A continuous entrance hall serves the stairs and cellar. Private rooms
        // are carved from what remains, rather than inheriting a portal by chance.
        const goals=[start,...holes.map(nearest),...circulation.flatMap(p=>[-1,1].map(side=>nearest({
            x:p.x+side*(p.depth/2+.5)*p.normal.x,z:p.z+side*(p.depth/2+.5)*p.normal.z})))];
        const reservePath=(goal,radius)=>{for(let k=key(goal.x,goal.z);k!=null&&parents.has(k);k=parents.get(k)) {
            const c=cellMap.get(k);
            for(let dz=-radius;dz<=radius;dz++)for(let dx=-radius;dx<=radius;dx++)if(cellMap.has(key(c.x+dx,c.z+dz)))hall.add(key(c.x+dx,c.z+dz));
        }};
        if (residential) {
            const alongZ = !entry || Math.abs(entry.normal.z) >= Math.abs(entry.normal.x);
            const side = alongZ ? 'x' : 'z', axis = alongZ ? 'z' : 'x';
            const near = alongZ ? minZ : minX, far = alongZ ? maxZ : maxX;
            const center = Math.floor(alongZ ? (minX+maxX)/2 : (minZ+maxZ)/2)-1;
            const sideMin=alongZ?minX:minZ, sideMax=alongZ?maxX:maxZ;
            const offsets=circulation.length||holes.length?[0]:[0,-1,1,-2,2];
            const lanes=offsets.map(offset=>center+offset).filter(lane=>lane>=sideMin+3&&lane+2<=sideMax-3);
            const conflicts=lane=>windowPoses.filter(w=>Math.abs(w.axis[side])>.9
                && [lane-.2,lane+2.2].some(edge=>Math.abs(w[side]-edge)<w.width/2+.18)).length;
            const entranceLane=lanes.filter(lane=>start[side]>=lane&&start[side]<lane+2);
            const lane = (straightHall&&entranceLane.length?entranceLane:lanes)
                .sort((a,b)=>conflicts(a)-conflicts(b)||Math.abs(a-center)-Math.abs(b-center))[0]??center;
            const middle=lane+1;
            const step = start[axis] < (near+far)/2 ? 1 : -1;
            const spineStart = nearest({[axis]:start[axis]+.5,[side]:middle});
            reservePath(spineStart,0);
            const edgeInset=straightHall?0:1;
            for(let t=start[axis]; step>0?t<far-edgeInset:t>=near+edgeInset; t+=step) {
                for(const s of [lane,lane+1]) {
                    const cell=cellMap.get(alongZ?key(s,t):key(t,s));
                    if(cell && parents.has(key(cell.x,cell.z))) {
                        if (neighbors(cell).some(k=>hall.has(k))) hall.add(key(cell.x,cell.z));
                        else reservePath(cell,0);
                    }
                }
            }
        }
        for(const goal of goals)reservePath(goal,cells.length<64||residential?0:1);
        if(!straightHall)for(const c of cells)if(Math.abs(c.x-start.x)<=1&&Math.abs(c.z-start.z)<=1)hall.add(key(c.x,c.z));
        // Одиночная ниша в коридоре оставляет три коротких возврата одной перегородки.
        const notches = cells.filter(c => !hall.has(key(c.x,c.z)) && neighbors(c).filter(k => hall.has(k)).length >= 3);
        for (const c of notches) hall.add(key(c.x,c.z));
    }
    const rooms = components(cells.filter(c=>!hall.has(key(c.x,c.z)))).map(cells=>({cells}));
    if (hasHall) for (const room of [...rooms]) {
        const footprint = new Set(room.cells.map(c => key(c.x,c.z)));
        const hasUsableWidth = room.cells.some(({x,z}) => [[1,0],[0,1],[1,1]]
            .every(([dx,dz]) => footprint.has(key(x+dx,z+dz))));
        if (room.cells.length >= 9 && hasUsableWidth) continue;
        for(const c of room.cells) hall.add(key(c.x,c.z));
        rooms.splice(rooms.indexOf(room),1);
    }
    const cuts=[];
    if(hall.size)for(const axis of ['x','z']) {
        const seams=new Map();
        for(const c of cells)for(const side of [-1,1]) {
            const other={x:c.x+(axis==='x'?side:0),z:c.z+(axis==='z'?side:0)};
            if(!hall.has(key(c.x,c.z))||!cellMap.has(key(other.x,other.z))||hall.has(key(other.x,other.z)))continue;
            // Put hall partitions inside the private room. The server rounds
            // wall footprints to cells; a seam on the boundary consumes the
            // last corridor tile at a corner beside a staircase.
            const at=c[axis]+(side>0?1:0)+side*.2,e={x:axis==='x'?at:c.x+.5,z:axis==='z'?at:c.z+.5};
            if(!seams.has(at))seams.set(at,[]);seams.get(at).push(e);
        }
        for(const [at,edges] of seams)cuts.push({axis,at,edges,hall:true});
    }
    let compactBathroom=false;
    while(rooms.length+(hall.size?1:0)<limit) {
        let best=null;
        for(const room of rooms) for(const axis of ['x','z']) {
            const lo=Math.min(...room.cells.map(c=>c[axis])),hi=Math.max(...room.cells.map(c=>c[axis]));
            for(let at=lo+2;at<=hi-1;at++) {
                const a=room.cells.filter(c=>c[axis]<at),b=room.cells.filter(c=>c[axis]>=at);
                const compact=residential&&!compactBathroom
                    && Math.min(a.length,b.length)>=9&&Math.min(a.length,b.length)<=16&&Math.max(a.length,b.length)>=minimum;
                if(Math.min(a.length,b.length)<minimum&&!compact || components(a).length!==1 || components(b).length!==1) continue;
                if(residential&&[a,b].some(part=>!part.some(c=>neighbors(c).some(k=>hall.has(k))))) continue;
                const aset=new Set(a.map(c=>key(c.x,c.z)));
                const boundary=b.filter(c=>aset.has(key(c.x-(axis==='x'?1:0),c.z-(axis==='z'?1:0))));
                const bset=new Set(b.map(c=>key(c.x,c.z)));
                // Wall thickness occupies both neighbouring server tiles. Keep
                // three metres on each side, including narrow wings of concave shapes.
                if(boundary.some(c=>!aset.has(key(c.x-(axis==='x'?3:0),c.z-(axis==='z'?3:0)))
                    || !bset.has(key(c.x+(axis==='x'?2:0),c.z+(axis==='z'?2:0))))) continue;
                const edges=boundary
                    .map(c=>({x:axis==='x'?at:c.x+.5,z:axis==='z'?at:c.z+.5}));
                // Never cut an approach to an existing doorway, ladder, hatch,
                // manual furnishing or wall. Holes remain the shell's responsibility.
                if(!edges.length || edges.some(e=>protectedPoses.some(p=>inside(p,e.x,e.z,.8)))) continue;
                const windowConflicts=windowPoses.filter(w=>Math.abs(w.axis[axis])>.9&&edges.some(e=>
                    Math.abs(e[axis]-w[axis])<w.width/2+.17
                    && Math.abs(e[axis==='x'?'z':'x']-w[axis==='x'?'z':'x'])<.64)).length;
                const shortSpan=list=>Math.min(...['x','z'].map(axis=>Math.max(...list.map(c=>c[axis]))-Math.min(...list.map(c=>c[axis]))+1));
                const strip=level>=0&&buildingType==='residential'&&!compactBathroom
                    && Math.min(shortSpan(a),shortSpan(b))<=4&&Math.min(a.length,b.length)>=24;
                const score=-100000*windowConflicts+(compact?10000-Math.min(a.length,b.length):strip?1000:0)
                    +Math.min(a.length,b.length)+random(`${axis}:${at}:${lo}:${hi}`)*3;
                if(!best || score>best.score) best={room,a,b,axis,at,edges,score,compact};
            }
        }
        if(!best) break;
        rooms.splice(rooms.indexOf(best.room),1,{cells:best.a},{cells:best.b});
        cuts.push(best);
        if(best.compact)compactBathroom=true;
    }
    const generation={version:1,seed:String(seed),buildingType,wealth,condition,partitionMaterial};
    const partitionFinish = partitionMaterial ? {surface_material:partitionMaterial} : {};
    const objects=[],connections=[];
    const add=(type,x,z,width,rotation,height,extra={})=>{
        const tile_x=Math.max(minX,Math.min(maxX-1,Math.floor(x))),tile_y=Math.max(minZ,Math.min(maxZ-1,Math.floor(z)));
        const object={type,name:type==='wall'?'Внутренняя перегородка':'Межкомнатный проход',tile_x,tile_y,
            properties:{building_id:buildingId,level,offset_x:x-tile_x-.5,offset_z:z-tile_y-.5,
                rotation,elevation,dimensions:{width,depth:type==='wall'?.14:.18,height},layout_generation:generation,...extra}};
        objects.push(object);
        return object;
    };
    const regions = [...rooms, {cells:cells.filter(c=>hall.has(key(c.x,c.z)))}];
    const hallIndex = rooms.length;
    const regionAt = new Map(regions.flatMap((r,i)=>r.cells.map(c=>[key(c.x,c.z),i])));
    const pairs = new Map(), wallPoses=kept.filter(o=>o.type==='wall').map(structurePose);
    const parents = regions.map((_,i)=>i);
    const root = (i,tree=parents) => {
        while (tree[i]!==i) i=tree[i];
        return i;
    };
    for (const {axis,at,edges,hall:isHall} of cuts) {
        const along=axis==='x'?'z':'x', boundary=Math.round(at), cross=axis==='x';
        for (const e of edges) {
            const cell=Math.floor(e[along]);
            const low=regionAt.get(cross ? key(boundary-1,cell) : key(cell,boundary-1));
            const high=regionAt.get(cross ? key(boundary,cell) : key(cell,boundary));
            if (low==null || high==null || low===high) continue;
            const id=[Math.min(low,high),Math.max(low,high)].join(':');
            if (!pairs.has(id)) pairs.set(id,{low,high,lines:new Map(),open:false});
            const pair=pairs.get(id), lineKey=`${axis}:${at}`;
            // Нет стены в проходе к шахте или в проёме существующей двери.
            // Такую общую зону впоследствии показываем одним помещением.
            if (isHall && protectedPoses.some(p=>[-.35,0,.35].some(delta=>
                inside(p,e.x+(cross?0:delta),e.z+(cross?delta:0),.04)))) {
                const covered = [-.4,0,.4].every(delta=>wallPoses.some(p=>{
                    const dx=(cross?boundary:e.x+delta)-p.x, dz=(cross?e.z+delta:boundary)-p.z;
                    return Math.abs(p.axis[along])>.99
                        && Math.abs(dx*p.axis.x+dz*p.axis.z)<p.width/2+.02
                        && Math.abs(dx*p.normal.x+dz*p.normal.z)<p.depth/2+.22;
                }));
                if (!covered) pair.open=true;
                continue;
            }
            if (!pair.lines.has(lineKey)) pair.lines.set(lineKey,{axis,along,at,edges:new Map()});
            pair.lines.get(lineKey).edges.set(cell,e);
        }
    }
    const portalAllowed = (e, axis) => [-1,1].every(side=>{
        const x=e.x+(axis==='x'?side*.56:0),z=e.z+(axis==='z'?side*.56:0);
        return cellMap.has(key(Math.floor(x),Math.floor(z))) && !wallPoses.some(p=>inside(p,x,z,.32))
            && ![...holes,...circulation].some(p=>inside(p,x,z,.24));
    });
    const solidRuns=[],accessPoints=[];
    for(const pair of pairs.values()) {
        if (pair.open) {
            parents[root(pair.high)] = root(pair.low);
            continue;
        }
        const runs=[];
        for (const line of pair.lines.values()) {
            const {edges,along}=line;
            for (const e of [...edges.values()].sort((a,b)=>a[along]-b[along])) {
                const run=runs.at(-1);
                if (run?.line === line && Math.abs(run.edges.at(-1)[along]+1-e[along])<.01) run.edges.push(e);
                else runs.push({line,edges:[e]});
            }
        }
        const candidates=runs.flatMap(run=>run.edges
            .filter((e,index)=>portalAllowed(e,run.line.axis)
                && (run.edges.length<=2 || index>0 && index<run.edges.length-1))
            .map(door=>({run,door})));
        const access=candidates[Math.floor(random(`door:${pair.low}:${pair.high}`)*candidates.length)];
        if (!access) {
            parents[root(pair.high)] = root(pair.low);
            continue;
        }
        for (const run of runs) {
            const {axis,at,along}=run.line;
            const wall={low:pair.low,high:pair.high,axis,at,start:run.edges[0][along]-.5,end:run.edges.at(-1)[along]+.5,
                door:null};
            solidRuns.push(wall);
            if (access.run===run) accessPoints.push({wall,door:access.door});
        }
    }
    if (residential) {
        // Если штатный вход упирается в окно, шахту или неподходящий угол,
        // расширяем коридор, сохраняя для других комнат собственные входы.
        for (;;) {
            const hallRoot=root(hallIndex), direct=new Set([hallRoot]);
            for(const {wall} of accessPoints) {
                const a=root(wall.low),b=root(wall.high);
                if(a===hallRoot)direct.add(b);
                if(b===hallRoot)direct.add(a);
            }
            const indirect=regions.findIndex((_,index)=>!direct.has(root(index)));
            if(indirect<0)break;
            const join=accessPoints.find(({wall})=>{
                const a=root(wall.low),b=root(wall.high),missing=root(indirect);
                return a===missing&&direct.has(b)||b===missing&&direct.has(a);
            });
            if (join) {
                const a=root(join.wall.low),b=root(join.wall.high);
                parents[a===root(indirect)?b:a]=hallRoot;
            } else {
                // Изолированный обвалом участок не становится жилой комнатой.
                parents[root(indirect)]=hallRoot;
            }
        }
    }
    // Сначала свяжем общие комнаты и коридор. Маленькая комната получает
    // свой вход, но не обязана становиться проходом в соседнее помещение.
    const doorOrder = ({wall:{low,high}}) => {
        const small = i => root(i)!==root(hallIndex) && regions[i].cells.length<=16;
        return (small(low)||small(high) ? 2 : 0) + (root(low)===root(hallIndex)||root(high)===root(hallIndex) ? 0 : 1);
    };
    const connected=parents.slice();
    accessPoints.sort((a,b)=>doorOrder(a)-doorOrder(b));
    for (const {wall,door} of accessPoints) {
        if(residential&&root(wall.low)!==root(hallIndex)&&root(wall.high)!==root(hallIndex))continue;
        const a=root(wall.low,connected),b=root(wall.high,connected);
        if (a===b) continue;
        connected[b]=a;
        wall.door=door;
    }
    const activeRuns=solidRuns.filter(run=>root(run.low)!==root(run.high));
    for (const run of activeRuns) {
            const {axis,at,door}=run;
            const cross = axis === 'x', along=cross?'z':'x';
            // Стыкуем по границе клеток. Сохраняем перекрытие границы для проходов и укрытий.
            // Видимый торец подрезается по поверхности соседней стены в wallVisualPlan.
            const gridLine = Math.round(at);
            const crossing = activeRuns.filter(other => other.axis !== axis && gridLine >= other.start && gridLine <= other.end);
            const joinedEnd = (edge, outward) => {
                const matches = crossing.filter(other => Math.round(other.at) === edge);
                const positions = [edge, ...matches.map(other => other.at)];
                return outward < 0 ? Math.min(...positions) : Math.max(...positions);
            };
            const start = joinedEnd(run.start, -1);
            const end = joinedEnd(run.end, 1);
            const rotation=cross?-Math.PI/2:0;
            const damageKey=`damage:${axis}:${at}:${run.start+.5}`;
            const roll=(random(damageKey)+random(`${run.end}:${damageKey}:wall`)*13)%1;
            const missing=condition==='ruins'&&roll<.55 || condition==='damaged'&&roll<.08;
            if(missing)continue;
            const broken=condition==='ruins'||condition==='damaged'&&roll<.36;
            if(broken) {
                const spans=door ? [[start,door[along]-.6],[door[along]+.6,end]] : [[start,end]];
                for(const [lo,hi] of spans) if(hi-lo>=.7) {
                    add('wall',cross?at:(lo+hi)/2,cross?(lo+hi)/2:at,
                        hi-lo,rotation,.5+roll,{visual_asset:'inner_wall',...partitionFinish,structural_damage:{version:1,
                            seed:`${seed}:partition:${level}:${axis}:${at}:${lo}:${hi}`}});
                }
            } else {
                const state = condition==='worn' ? 'worn' : condition==='damaged' ? 'chipped' : '';
                run.builtWall=add('wall',cross?at:(start+end)/2,cross?(start+end)/2:at,end-start,rotation,2.4,{visual_asset:'inner_wall',...partitionFinish,
                    ...(state ? {surface_state:state} : {})});
                if (door) {
                    const hallAtLow=root(run.low)===root(hallIndex);
                    const intoRoom=hallAtLow===cross?rotation+Math.PI:rotation;
                    add('door',door.x,door.z,Math.min(1.1,2*Math.min(door[along]-start,end-door[along])-.12),
                        residential?intoRoom:rotation,2,{is_open:true,color:wealth==='rich'?'#78654e':'#665c4c'});
                }
            }
            if (door) connections.push({x:door.x,z:door.z});
    }
    const merged=new Map();
    regions.forEach((region,i)=>{
        const id=root(i), together=merged.get(id)||{cells:[]};
        together.cells.push(...region.cells);
        merged.set(id,together);
    });
    rooms.splice(0,rooms.length,...[...merged].filter(([id])=>id!==root(hallIndex)).map(([,r])=>r));
    for (const c of merged.get(root(hallIndex)).cells) hall.add(key(c.x,c.z));
    const purposeRoles={
        workshop:['Мастерская','Инструментальная','Подсобное помещение','Кабинет'],
        cafe:['Обеденный зал','Кухня','Моечная посуды','Кладовая'],
        clinic:['Кабинет осмотра','Процедурная','Медицинское хранилище','Кабинет'],
        office:['Кабинет','Архив','Комната персонала','Кабинет'],
        school:['Класс','Класс','Учительская','Столовая'],
        garage:['Гараж','Мастерская','Кладовая'],
        bathhouse:['Парная','Моечная','Предбанник','Кладовая']
    };
    if(level>=0&&buildingType!=='residential')rooms.sort((a,b)=>b.cells.length-a.cells.length);
    const roles=level<0?(buildingType==='residential'&&level===-1?['Котельная','Прачечная','Кладовая']:['Техническое помещение','Кладовая'])
        :buildingType==='warehouse'?['Склад','Подсобное помещение','Техническое помещение']
        :buildingType==='shop'?['Торговый зал','Склад','Кабинет','Подсобное помещение']
        :purposeRoles[buildingType]||['Спальня','Кухня','Санузел','Гостиная · прихожая','Кабинет','Спальня','Кладовая','Гостевая'];
    if (level>=0 && buildingType==='residential') {
        rooms.sort((a,b)=>b.cells.length-a.cells.length);
        if(rooms.length>=3)rooms.splice(2,0,rooms.pop());
    }
    const roomPlan=rooms.map((r,i)=>({id:`room-${level}-${i}`,
        name:(buildingType==='cafe'||buildingType==='residential'&&level===-1)&&i>=roles.length?'Кладовая':roles[i%roles.length],cells:r.cells}));
    if(residential) {
        const bySize=[...roomPlan].sort((a,b)=>a.cells.length-b.cells.length);
        for(const r of roomPlan)r.name='Спальня';
        const bathroom=bySize.length>=3?bySize[0]:null;
        if(bathroom)bathroom.name='Санузел';
        const separateToilet=level>0&&bySize.length>=6?bySize.find(r=>r!==bathroom):null;
        if(separateToilet){bathroom.name='Ванная';separateToilet.name='Туалет';}
        const living=bySize.filter(r=>r!==bathroom&&r!==separateToilet).sort((a,b)=>b.cells.length-a.cells.length);
        if(level===0&&living.length) {
            living[0].name=living.length===1?'Жилая комната с кухней':living.length===2?'Кухня-гостиная':'Гостиная';
            if(living.length>2)living[1].name='Кухня';
            if(living.length>=5)living[2].name='Столовая';
            if(living.length>=6)living[3].name='Кабинет';
        } else if(level>0&&living.length>=3) {
            living[1].name='Детская';
            living.at(-1).name='Гардеробная';
        }
    } else if(level>=0&&roomPlan.length>=4&&!['warehouse','garage'].includes(buildingType)) {
        const utility=roomPlan.filter(r=>!['Кухня','Моечная посуды','Обеденный зал'].includes(r.name));
        [...utility].sort((a,b)=>a.cells.length-b.cells.length)[0].name='Туалет';
    }
    if(hall.size)roomPlan.push({id:`hall-${level}`,name:residential&&level===0?'Прихожая и коридор':buildingType==='clinic'?'Приёмная и коридор':'Коридор и лестничная площадка',cells:cells.filter(c=>hall.has(key(c.x,c.z)))});
    // Sanitary rooms must be leaves of the actual circulation graph. A room
    // between two destinations cannot become a toilet merely for being small.
    const owners=new Map(roomPlan.flatMap(r=>r.cells.map(c=>[key(c.x,c.z),r])));
    const exits=new Map(roomPlan.map(r=>[r,new Set()]));
    const walls=[...kept,...objects].filter(o=>o.type==='wall').map(structurePose);
    const portals=[...kept,...objects].filter(o=>o.type==='door').map(structurePose);
    for(const r of roomPlan)for(const c of r.cells)for(const [dx,dz]of [[1,0],[-1,0],[0,1],[0,-1]]){
        const other=owners.get(key(c.x+dx,c.z+dz));if(!other||other===r)continue;
        const x=c.x+.5+dx*.5,z=c.z+.5+dz*.5;
        if(!walls.some(w=>inside(w,x,z,.26))||portals.some(w=>inside(w,x,z,.3)))exits.get(r).add(other.id);
    }
    const directResidential=adjustGeneratedWindows&&residential&&['intact','worn'].includes(condition);
    const leaf=r=>(directResidential||exits.get(r).size===1)&&!r.cells.some(c=>circulation.some(p=>inside(p,c.x+.5,c.z+.5,.7)))
        &&!r.name.includes('коридор')&&!r.name.includes('Коридор');
    for(const r of roomPlan.filter(r=>/^(Санузел|Туалет|Ванная)$/.test(r.name)))if(!leaf(r)){
        const replacement=roomPlan.filter(q=>leaf(q)&&!['Кухня','Гостиная','Санузел','Туалет','Ванная'].includes(q.name))
            .sort((a,b)=>a.cells.length-b.cells.length)[0];
        if(replacement){const name=replacement.name;replacement.name=r.name;r.name=name;}else r.name='Кладовая';
    }
    if (residential && ['intact','worn'].includes(condition) && random('optional-room-passage')<.4) {
        const roomOf=index=>owners.get(key(regions[index].cells[0].x,regions[index].cells[0].z));
        const choices=accessPoints.filter(({wall,door})=>{
            if(wall.door||!wall.builtWall)return false;
            const a=roomOf(wall.low),b=roomOf(wall.high);
            const along=wall.axis==='x'?'z':'x';
            return a!==b&&[a,b].every(room=>room&&!room.id.startsWith('hall-')&&!['Туалет','Санузел'].includes(room.name))
                && Math.min(door[along]-wall.start,wall.end-door[along])>=.67;
        });
        const passage=choices[Math.floor(random('room-passage')*choices.length)];
        if(passage) {
            const {wall,door}=passage,arch=random('room-arch')<.5;
            const edge=wall.axis==='x'?door.z:door.x;
            const width=arch?Math.min(1.7,2*Math.min(edge-wall.start,wall.end-edge)-.2):1.05;
            const portal=add('door',door.x,door.z,width,wall.builtWall.properties.rotation,2.1,
                {has_door:!arch,is_open:true,color:'#665c4c'});
            if(arch)portal.name='Открытый межкомнатный проход';
            connections.push({x:door.x,z:door.z});
        }
    }
    const conflictingWindows = adjustGeneratedWindows ? kept.filter(o=>o.type==='window' && o.properties?.building_generation
        && objects.some(partition=>partition.type==='wall' && partitionMeetsWindow(partition,o))) : [];
    fitGeneratedDoorSwings(objects, kept);
    if(objects.length) objects[0].properties.layout_rooms=roomPlan;
    return {objects,rooms:roomPlan,connections,generation,conflictingWindows,replacedIds:previous.map(o=>o.id).filter(Number.isInteger)};
}

// Сдвигаем окна вдоль того же фасада. Сначала пробуем сохранить общий ряд на всех этажах.
export function fitGeneratedWindows(objects, conflicts) {
    const result=[...objects],rest=new Set(conflicts);
    const stepOffsets=Array.from({length:12},(_,i)=>(Math.floor(i/2)+1)*.5*(i%2?-1:1));
    const move=(window, offset)=>{
        const pose=structurePose(window),x=pose.x+offset*pose.axis.x,z=pose.z+offset*pose.axis.z;
        const tile_x=Math.abs(pose.axis.x)>.01?Math.floor(x):window.tile_x;
        const tile_y=Math.abs(pose.axis.z)>.01?Math.floor(z):window.tile_y;
        return {...window,tile_x,tile_y,properties:{...window.properties,offset_x:x-tile_x-.5,offset_z:z-tile_y-.5}};
    };
    const fits=(window,skip)=>{
        const peers=result.filter(o=>o&&!skip.has(o)&&structureLevel(o)===structureLevel(window)
            &&structureBuildingId(o)===structureBuildingId(window));
        return peers.some(wall=>{
            if(wall.type!=='wall'||!wall.properties.exterior_wall||surfaceHasBreach(wall)||wall.properties.structural_damage)return false;
            const opening=doorOnWall(window,wall),pose=structurePose(wall);
            if(!opening||Math.abs(opening.along)+opening.width/2+.12>pose.width/2)return false;
            return !peers.some(other=>{
                if(other.type==='wall')return partitionMeetsWindow(other,window);
                if(!['door','window'].includes(other.type))return false;
                const adjacent=doorOnWall(other,wall);
                return adjacent&&Math.abs(adjacent.along-opening.along)<(adjacent.width+opening.width)/2+.15;
            });
        });
    };
    const shift=group=>{
        const skip=new Set(group);
        for(const offset of stepOffsets) {
            const moved=group.map(window=>move(window,offset));
            if(!moved.every(window=>fits(window,skip)))continue;
            group.forEach((window,index)=>{result[result.indexOf(window)]=moved[index];rest.delete(window);});
            return true;
        }
        return false;
    };
    for(const window of rest) {
        const pose=structurePose(window);
        const aligned=result.filter(other=>{
            if(other?.type!=='window'||!other.properties.building_generation||structureBuildingId(other)!==structureBuildingId(window))return false;
            const p=structurePose(other);
            return Math.hypot(p.x-pose.x,p.z-pose.z)<.02&&Math.abs(p.axis.x*pose.axis.x+p.axis.z*pose.axis.z)>.999;
        });
        if((aligned.length>1&&shift(aligned))||shift([window]))continue;
        result[result.indexOf(window)]=null;
    }
    return result.filter(Boolean);
}

function planApartmentFloor({kept,previous,cells,spec,minX,minZ,buildingId,level,elevation,
    seed,wealth,condition,partitionMaterial,adjustGeneratedWindows}) {
    const {width,depth,entranceCount}=spec;
    const sectionWidth=width/entranceCount, objects=[], rooms=[], connections=[];
    const generation={version:1,layout:'apartments',seed:String(seed),buildingType:'apartments',wealth,condition,partitionMaterial};
    const surface=condition==='worn'?'worn':condition==='intact'?'':'chipped';
    const add=(type,name,x,z,length,rotation,height)=>{
        const apartmentDoor=name.startsWith('Квартира №');
        x+=minX;z+=minZ;
        const tile_x=Math.min(minX+width-1,Math.floor(x)),tile_y=Math.min(minZ+depth-1,Math.floor(z));
        objects.push({type,name,tile_x,tile_y,properties:{building_id:buildingId,level,elevation,rotation,
            offset_x:x-tile_x-.5,offset_z:z-tile_y-.5,dimensions:{width:length,depth:type==='wall'?.16:.18,height},
            layout_generation:generation,
            ...(type==='wall'?{visual_asset:'inner_wall',...(partitionMaterial?{surface_material:partitionMaterial}:{}),
                ...(surface?{surface_state:surface}:{})}:{is_open:!apartmentDoor,has_door:true,
                    color:apartmentDoor?'#514438':'#665c4c'})}});
    };
    const boundary=(x,z,length,rotation,door,name='Межкомнатная дверь',doorRotation=rotation)=>{
        add('wall','Перегородка',x,z,length,rotation,2.4);
        if(door) {
            add('door',name,door[0],door[1],1.05,doorRotation,2);
            connections.push({x:minX+door[0],z:minZ+door[1]});
        }
    };
    const room=(id,name,left,front,right,back)=>{
        const inside=cells.filter(c=>c.x>=minX+left&&c.x<minX+right&&c.z>=minZ+front&&c.z<minZ+back);
        const finishCells=[];
        if(id.startsWith('entrance-'))for(let z=front;z<back;z++)for(let x=left;x<right;x++){
            finishCells.push({x:minX+x,z:minZ+z});
        }
        if(inside.length)rooms.push({id:`apartments-${level}-${id}`,name,cells:inside,
            ...(finishCells.length?{finishCells}:{})});
    };
    for(let index=0;index<entranceCount;index++) {
        const x=index*sectionWidth,end=x+sectionWidth, stairs=x+4, bathroom=end-2;
        const rearStart=depth===12?7:8;
        const frontNumber=1+index*2+level*entranceCount*2, rearNumber=frontNumber+1;
        const vertical=-Math.PI/2;
        if(index>0)boundary(x,depth/2,depth,vertical);
        // Верхняя и нижняя площадки выходят в один подъезд. Из разных
        // концов площадки ведут самостоятельные двери в обе квартиры.
        boundary(stairs,rearStart/2,rearStart,vertical,[stairs,1.5],`Квартира №${frontNumber}`,Math.PI/2);
        boundary((x+end)/2,rearStart,sectionWidth,0,[x+3,rearStart],`Квартира №${rearNumber}`);
        room(`entrance-${index}`,`Подъезд ${index+1} · коридор`,x,0,stairs,rearStart);

        boundary(bathroom,2,4,vertical,[bathroom,2.5],'Дверь санузла',Math.PI/2);
        boundary((stairs+end)/2,4,end-stairs,0,[stairs+1.5,4]);
        room(`hall-${frontNumber}`,`Квартира №${frontNumber} · Прихожая`,stairs,0,bathroom,4);
        room(`bath-${frontNumber}`,`Квартира №${frontNumber} · Санузел`,bathroom,0,end,4);
        if(end-stairs>=6) {
            boundary(end-3,(4+rearStart)/2,rearStart-4,vertical,[end-3,5.5],'Дверь спальни',Math.PI/2);
            room(`living-${frontNumber}`,`Квартира №${frontNumber} · Кухня-гостиная`,stairs,4,end-3,rearStart);
            room(`bedroom-${frontNumber}`,`Квартира №${frontNumber} · Спальня`,end-3,4,end,rearStart);
        } else {
            room(`living-${frontNumber}`,`Квартира №${frontNumber} · Жилая комната с кухней`,stairs,4,end,rearStart);
        }

        const rearServiceEnd=rearStart+3,serviceCenter=rearStart+1.5;
        boundary(x+2,serviceCenter,3,vertical,[x+2,rearStart+1.5]);
        boundary(stairs,serviceCenter,3,vertical,[stairs,rearStart+1.5],'Дверь кухни',Math.PI/2);
        boundary((x+end)/2,rearServiceEnd,sectionWidth,0,[x+3,rearServiceEnd]);
        room(`bath-${rearNumber}`,`Квартира №${rearNumber} · Санузел`,x,rearStart,x+2,rearServiceEnd);
        room(`hall-${rearNumber}`,`Квартира №${rearNumber} · Прихожая`,x+2,rearStart,stairs,rearServiceEnd);
        room(`kitchen-${rearNumber}`,`Квартира №${rearNumber} · Кухня`,stairs,rearStart,end,rearServiceEnd);
        room(`living-${rearNumber}`,`Квартира №${rearNumber} · Спальня`,x,rearServiceEnd,end,depth);
    }
    const conflictingWindows=adjustGeneratedWindows?kept.filter(o=>o.type==='window'&&o.properties?.building_generation
        &&objects.some(p=>p.type==='wall'&&partitionMeetsWindow(p,o))):[];
    fitGeneratedDoorSwings(objects, kept);
    if(objects.length)objects[0].properties.layout_rooms=rooms;
    return {objects,rooms,connections,generation,conflictingWindows,replacedIds:previous.map(o=>o.id).filter(Number.isInteger)};
}
