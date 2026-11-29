// Convex planar patches, clipped before meshing. Persisted roof sections remain
// ordinary LocationObjects; rendering never has to reconstruct a whole building.
const EPS = 1e-7;
const rectangle = (x0,z0,x1,z1) => [[x0,z0],[x1,z0],[x1,z1],[x0,z1]];
const area = p => Math.abs(p.reduce((a,v,i)=>a+v[0]*p[(i+1)%p.length][1]-v[1]*p[(i+1)%p.length][0],0))/2;
const value = (p,x,z) => p[0]*x+p[1]*z+p[2];

function clip(poly, a,b,c) {
    const out=[];
    for(let i=0;i<poly.length;i++) {
        const p=poly[i],q=poly[(i+1)%poly.length],u=a*p[0]+b*p[1]+c,v=a*q[0]+b*q[1]+c;
        if(u>=-EPS)out.push(p);
        if((u>EPS&&v<-EPS)||(u<-EPS&&v>EPS)) {
            const t=u/(u-v);out.push([p[0]+t*(q[0]-p[0]),p[1]+t*(q[1]-p[1])]);
        }
    }
    return out.length>=3&&area(out)>EPS?out:[];
}
function intersect(p,q) {
    for(let i=0;i<q.length&&p.length;i++) {
        const a=q[i],b=q[(i+1)%q.length];p=clip(p,a[1]-b[1],b[0]-a[0],a[0]*b[1]-b[0]*a[1]);
    }
    return p;
}
function subtract(p,q) {
    const out=[];
    for(let i=0;i<q.length&&p.length;i++) {
        const u=q[i],v=q[(i+1)%q.length],a=u[1]-v[1],b=v[0]-u[0],c=u[0]*v[1]-v[0]*u[1];
        const outside=clip(p,-a,-b,-c);if(outside.length)out.push(outside);
        p=clip(p,a,b,c);
    }
    return out;
}

export function validateRoofBodies(bodies) {
    if(!Array.isArray(bodies)||!bodies.length||bodies.length>16)return 'Нужно от 1 до 16 прямоугольных корпусов';
    for(const b of bodies) {
        if(![b.x,b.z,b.width,b.depth,b.eave,b.pitch,b.overhang].every(Number.isFinite)
            ||b.width<=0||b.depth<=0||b.eave<1.8||b.eave>20||b.pitch<0||b.pitch>60||b.overhang<0||b.overhang>.6
            ||!Number.isInteger(b.level)||b.level<-10||b.level>10
            ||b.basePlane&&(!Array.isArray(b.basePlane)||b.basePlane.length!==3||!b.basePlane.every(Number.isFinite))
            ||!['flat','shed','gable'].includes(b.type)||!['north','south','east','west'].includes(b.direction))return 'Некорректные размеры или параметры кровли';
    }
    for(let i=0;i<bodies.length;i++)for(let j=0;j<bodies.length;j++) {
        const high=bodies[i],low=bodies[j];if(high.level<=low.level)continue;
        const x0=Math.max(high.x,low.x),x1=Math.min(high.x+high.width,low.x+low.width);
        const z0=Math.max(high.z,low.z),z1=Math.min(high.z+high.depth,low.z+low.depth);
        if(x1<x0-EPS||z1<z0-EPS)continue;
        if(x1-x0<=EPS&&z1-z0<=EPS)continue;
        let crossing=false;
        if(x1-x0>EPS&&z1-z0>EPS)crossing=roofSurface([high,low],rectangle(x0,z0,x1,z1),false).some(p=>p.body===1);
        else {
            const xs=[x0,x1,(low.x+low.width/2),(high.x+high.width/2)].filter(x=>x>=x0-EPS&&x<=x1+EPS);
            const zs=[z0,z1,(low.z+low.depth/2),(high.z+high.depth/2)].filter(z=>z>=z0-EPS&&z<=z1+EPS);
            crossing=xs.some(x=>zs.some(z=>roofHeight([low],x,z)>roofHeight([high],x,z)+.001));
        }
        if(crossing)return 'Обратная врезка крыш разной этажности не поддерживается: уменьшите высоту/уклон нижнего корпуса или направьте скат от высокой стены';
    }
    return null;
}

export function roofPatches(bodies, overhang = true) {
    const patches=[];
    bodies.forEach((b,body)=>{
        if(bodies.some(other=>other.level>b.level&&other.x<=b.x+EPS&&other.z<=b.z+EPS
            &&other.x+other.width>=b.x+b.width-EPS&&other.z+other.depth>=b.z+b.depth-EPS))return;
        const margin=overhang?b.overhang:0;
        const x0=b.x-margin,z0=b.z-margin,x1=b.x+b.width+margin,z1=b.z+b.depth+margin;
        const slope=b.type==='flat'?0:Math.tan(b.pitch*Math.PI/180);
        const base=b.level*2.4+b.eave;
        const push=(plane,poly)=>{
            const tilt=b.basePlane||[0,0,0];
            plane=[plane[0]+tilt[0],plane[1]+tilt[1],plane[2]+tilt[2]-tilt[0]*b.x-tilt[1]*b.z];
            let parts=[poly];
            if(overhang)for(let j=0;j<bodies.length;j++) {
                if(j===body)continue;
                const q=bodies[j];
                // Eaves project only into exterior air, never erase the lower
                // roof where it meets a taller facade.
                const forbidden=subtract(rectangle(q.x,q.z,q.x+q.width,q.z+q.depth),rectangle(b.x,b.z,b.x+b.width,b.z+b.depth));
                for(const cut of forbidden)parts=parts.flatMap(p=>subtract(p,cut));
            }
            for(const part of parts)patches.push({plane,poly:part,body});
        };
        if(b.type==='flat')push([0,0,base],rectangle(x0,z0,x1,z1));
        else if(b.direction==='north'||b.direction==='south') {
            if(b.type==='shed')push(b.direction==='south'?[0,slope,base-slope*b.z]:[0,-slope,base+slope*(b.z+b.depth)],rectangle(x0,z0,x1,z1));
            else {
                const middle=b.z+b.depth/2;
                push([0,slope,base-slope*b.z],rectangle(x0,z0,x1,middle));
                push([0,-slope,base+slope*(b.z+b.depth)],rectangle(x0,middle,x1,z1));
            }
        } else if(b.type==='shed')push(b.direction==='east'?[slope,0,base-slope*b.x]:[-slope,0,base+slope*(b.x+b.width)],rectangle(x0,z0,x1,z1));
        else {
            const middle=b.x+b.width/2;
            push([slope,0,base-slope*b.x],rectangle(x0,z0,middle,z1));
            push([-slope,0,base+slope*(b.x+b.width)],rectangle(middle,z0,x1,z1));
        }
    });
    return patches;
}

// Upper envelope: lower roofs end at the facade of a taller body. Equal-height
// intersecting gables meet along the exact plane intersection (valley), once.
export function roofSurface(bodies, bounds, overhang=true) {
    const patches=roofPatches(bodies,overhang),result=[];
    patches.forEach((patch,index)=>{
        let parts=[intersect(patch.poly,bounds)].filter(p=>p.length);
        for(let j=0;j<patches.length&&parts.length;j++) {
            if(j===index)continue;
            const other=patches[j],delta=other.plane.map((v,k)=>v-patch.plane[k]);
            let occluder;
            if(delta.every(v=>Math.abs(v)<EPS)) {
                if(j>index)continue;
                occluder=other.poly;
            } else occluder=clip(other.poly,...delta);
            if(occluder.length)parts=parts.flatMap(p=>subtract(p,occluder));
        }
        for(const poly of parts)result.push({body:patch.body,plane:patch.plane,points:poly.map(([x,z])=>[x,value(patch.plane,x,z),z])});
    });
    return result;
}

export function roofHeight(bodies,x,z) {
    const heights=roofPatches(bodies,false).filter(p=>p.poly.every((v,i)=>{
        const q=p.poly[(i+1)%p.poly.length];return (q[0]-v[0])*(z-v[1])-(q[1]-v[1])*(x-v[0])>=-EPS;
    })).map(p=>value(p.plane,x,z));
    return heights.length?Math.max(...heights):null;
}

// Compact JSON polygon solids. Coordinates are local to each editable object.
export function roofSolid(polygons, x,z,base, thickness=.13) {
    const positions=[];
    const tri=(a,b,c)=>positions.push(...a,...b,...c);
    for(const {points} of polygons) {
        const top=points.map(p=>[p[0]-x,p[1]-base+thickness,p[2]-z]);
        const bottom=top.map(p=>[p[0],p[1]-thickness,p[2]]);
        for(let i=1;i<top.length-1;i++){tri(top[0],top[i+1],top[i]);tri(bottom[0],bottom[i],bottom[i+1]);}
        for(let i=0;i<top.length;i++) {
            const j=(i+1)%top.length;tri(top[i],top[j],bottom[j]);tri(top[i],bottom[j],bottom[i]);
        }
    }
    return positions;
}

function lowerRoofFragment(polygons, x, z, fragment) {
    if (!fragment) return polygons;
    const {di,dj,dropPerMeter,hinge} = fragment;
    return polygons.map(({points, ...polygon}) => ({...polygon, points:points.map(([px,y,pz]) =>
        [px, y - Math.max(0, hinge - di*(px-x) - dj*(pz-z))*dropPerMeter, pz])}));
}

function roofPatchesAroundOpenings(bodies, bounds, openings) {
    return roofSurface(bodies,bounds).flatMap(({points,plane,body}) => {
        let parts = [points.map(([x,,z]) => [x,z])];
        for (const opening of openings) {
            if (opening.body === body) parts = parts.flatMap(part => subtract(part,opening.points));
        }
        return parts.map(poly => ({body,plane,points:poly.map(([x,z])=>[x,value(plane,x,z),z])}));
    });
}

export function roofSectionProperties(bodies, bounds, x,z,level, owner=0, fragment=null, openings=[]) {
    const polygons=lowerRoofFragment(roofPatchesAroundOpenings(bodies,bounds,openings),x,z,fragment);
    const heights=polygons.flatMap(p=>p.points.map(v=>v[1]));
    if(!heights.length)return null;
    const base=Math.min(...heights);
    const localBounds=bounds.map(p=>[p[0]-x,p[1]-z]);
    const dimensions={width:Math.max(...bounds.map(p=>p[0]))-Math.min(...bounds.map(p=>p[0])),
        depth:Math.max(...bounds.map(p=>p[1]))-Math.min(...bounds.map(p=>p[1])),height:Math.max(...heights)-base+.13};
    return {roof_section:{version:1,bodies:JSON.parse(JSON.stringify(bodies)),bounds:localBounds,owner,origin:[x,z],level,
        base:base-level*2.4,nativeSize:{...dimensions},...(fragment ? {fragment} : {}),
        ...(openings.length || fragment ? {footprint:polygons.map(p=>p.points.map(([px,,pz])=>[px-x,pz-z]))} : {}),
        ...(openings.length ? {openings:openings.map(o=>({body:o.body,points:o.points.map(([px,pz])=>[px-x,pz-z])}))} : {})},
        roof_geometry:roofSolid(polygons,x,z,base),elevation:base-level*2.4,
        dimensions,passable:true};
}

export function roofSectionPanels(section, footprints) {
    const [x, z] = section.origin;
    const bounds = section.bounds.map(([px, pz]) => [x + px, z + pz]);
    const openings = (section.openings || []).map(o=>({body:o.body,points:o.points.map(([px,pz])=>[px+x,pz+z])}));
    const patches = roofPatchesAroundOpenings(section.bodies, bounds, openings);
    if (!footprints) return lowerRoofFragment(patches, x, z, section.fragment);
    const panels = patches.flatMap(({points, plane, body}) => {
        const footprint = points.map(([px, , pz]) => [px, pz]);
        return footprints.map(part => intersect(footprint, part.map(([px, pz])=>[x+px,z+pz])))
            .filter(part=>part.length)
            .map(part=>({plane, body, points:part.map(([px,pz])=>[px,value(plane,px,pz),pz])}));
    });
    return lowerRoofFragment(panels, x, z, section.fragment);
}

export function roofSectionWithBreach(section, footprints) {
    const [x, z] = section.origin;
    return roofSolid(roofSectionPanels(section, footprints), x, z, section.base + section.level * 2.4);
}

export function roofBodyDefaults(body,index=0) {
    return {id:body.id||`body-${index}`,x:body.x,z:body.z,width:body.width,depth:body.depth,
        level:body.level??0,eave:body.eave??2.4,type:body.type||'gable',pitch:body.pitch??25,
        direction:body.direction||(body.width>=body.depth?'south':'east'),overhang:body.overhang??.25};
}

// Maximal rectangles of an orthogonal union; overlap is intentional, but only
// their clipped upper envelope is rendered. No roof spans an unoccupied court.
export function roofBodiesFromRects(rects, settings={}) {
    const xs=[...new Set(rects.flatMap(r=>[r.x,r.x+r.width]))].sort((a,b)=>a-b);
    const zs=[...new Set(rects.flatMap(r=>[r.z,r.z+r.depth]))].sort((a,b)=>a-b);
    if(xs.length>40||zs.length>40)return {error:'Слишком сложный контур: разбейте кровлю на несколько групп'};
    const occupied=(i,j)=>rects.some(r=>xs[i]>=r.x-EPS&&xs[i+1]<=r.x+r.width+EPS&&zs[j]>=r.z-EPS&&zs[j+1]<=r.z+r.depth+EPS);
    const candidates=[];
    for(let a=0;a<zs.length-1;a++) {
        const columns=Array(xs.length-1).fill(true);
        for(let b=a;b<zs.length-1;b++) {
            for(let i=0;i<columns.length;i++)columns[i]&&=occupied(i,b);
            let start=-1;
            for(let i=0;i<=columns.length;i++) {
                if(columns[i]&&start<0)start=i;
                if(!columns[i]&&start>=0){candidates.push({x:xs[start],z:zs[a],width:xs[i]-xs[start],depth:zs[b+1]-zs[a]});start=-1;}
            }
        }
    }
    const maximal=candidates.filter((r,i)=>!candidates.some((s,j)=>j!==i&&s.x<=r.x&&s.z<=r.z&&s.x+s.width>=r.x+r.width&&s.z+s.depth>=r.z+r.depth&&(s.width*s.depth>r.width*r.depth)));
    if(maximal.length>16)return {error:'Контур требует более 16 корпусов; разделите группу кровли'};
    return {bodies:maximal.map((b,i)=>roofBodyDefaults({...b,...settings},i))};
}

export function roofRect(x,z,width,depth) {return rectangle(x,z,x+width,z+depth);}

export function isInteriorPartition(object) {
    const p=object.properties;
    return object.type==='wall' && !p?.exterior_wall && (p?.stairwell || p?.visual_asset==='inner_wall'
        || p?.layout_generation || /перегородка/i.test(object.name || ''));
}

export function defaultRoofSurface(type) {
    return type==='flat' ? 'megascans_concrete_floor' : 'megascans_corrugated_metal';
}

export function wallRoofProperties(object,bodies) {
    const original=object;
    object=roofWallBasisObject(object);
    const p=object.properties||{},d=p.dimensions||{},angle=p.rotation||0;
    const x=object.tile_x+.5+(p.offset_x||0),z=object.tile_y+.5+(p.offset_z||0);
    const bounds=rectangle(-d.width/2,-d.depth/2,d.width/2,d.depth/2).map(([a,b])=>[x+a*Math.cos(angle)+b*Math.sin(angle),z-a*Math.sin(angle)+b*Math.cos(angle)]);
    const level=p.level||0,base=level*2.4+(p.elevation||0),delta=p.roof_ground_delta||0,positions=[];
    const local=point=>{const dx=point[0]-x,dz=point[2]-z;return [dx*Math.cos(angle)-dz*Math.sin(angle),point[1]-base+delta,dx*Math.sin(angle)+dz*Math.cos(angle)];};
    const tri=(a,b,c)=>positions.push(...local(a),...local(b),...local(c));
    for(const {points,plane} of roofSurface(bodies,bounds)) {
        // Top of the normal wall remains a normal editable dimension. Only the
        // extra triangular/trapezoidal closure is derived from roof planes.
        const [ax,az,constant]=plane;
        const poly=clip(points.map(v=>[v[0],v[2]]),ax,az,constant-base-d.height+delta);
        if(!poly.length)continue;
        const top=poly.map(([px,pz])=>[px,ax*px+az*pz+constant,pz]);
        if(top.every(v=>v[1]-base+delta<=d.height+EPS))continue;
        const bottom=top.map(v=>[v[0],base+d.height-delta,v[2]]);
        for(let i=1;i<top.length-1;i++){tri(top[0],top[i+1],top[i]);tri(bottom[0],bottom[i],bottom[i+1]);}
        for(let i=0;i<top.length;i++){const j=(i+1)%top.length;tri(top[i],top[j],bottom[j]);tri(top[i],bottom[j],bottom[i]);}
    }
    const frame=original.properties?.roof_wall?.frame||{x,z,angle,level,elevation:p.elevation||0,width:d.width,depth:d.depth};
    return {roof_wall:{version:1,bodies:JSON.parse(JSON.stringify(bodies)),frame},roof_wall_geometry:positions};
}

function roofDamageRoll(seed) {
    let hash=2166136261;
    for (const ch of seed) hash=Math.imul(hash^ch.charCodeAt(0),16777619);
    hash=Math.imul(hash^(hash>>>16),0x45d9f3b);
    hash=Math.imul(hash^(hash>>>16),0x45d9f3b);
    return ((hash^(hash>>>16))>>>0)/4294967296;
}

function generatedRoofOpenings(bodies, condition, seed) {
    if (!['damaged','ruins'].includes(condition)) return [];
    return bodies.flatMap((b,body) => {
        const ruins = condition === 'ruins';
        const roll = key => roofDamageRoll(`${seed}:breach:${body}:${key}`);
        const cx = b.x + b.width * (.38 + .25 * roll('x'));
        const cz = b.z + b.depth * (.36 + .28 * roll('z'));
        const rx = b.width * (ruins ? .48 : .22) * (.9 + .23 * roll('w'));
        const rz = b.depth * (ruins ? .49 : .23) * (.9 + .23 * roll('d'));
        // Пересекающиеся изломы дают общий контур через несколько секций.
        // Его положение не зависит от сетки размещения панелей.
        const cuts = [[cx,cz,rx,rz], [cx+rx*.62,cz-rz*.27,rx*.54,rz*.54]];
        if (b.width*b.depth>=80) {
            const west = cx>b.x+b.width/2;
            cuts.push([b.x+b.width*(west?.16:.83),b.z+b.depth*(.38+.34*roll('edge')),
                b.width*(ruins?.27:.13),b.depth*(ruins?.32:.13)]);
        }
        return cuts.map(([x,z,width,depth],i) => ({
            body,
            points: Array.from({length:8},(_,j)=>{
                const angle=(j+roll(`angle:${i}`))*Math.PI/4;
                const radius=.92+roll(`corner:${i}:${j}`)*.12;
                return [x+Math.cos(angle)*width*radius,z+Math.sin(angle)*depth*radius];
            }),
        }));
    });
}

export function planEditableRoofs(objects,bodies,{condition='intact',seed='0',buildingId,group='roof',groundHeight=()=>0,material}={}) {
    const error=validateRoofBodies(bodies);if(error)return {error};
    material ||= defaultRoofSurface(bodies[0].type);
    const floors=objects.filter(o=>o.type==='floor');
    const anchor=floors.reduce((best,o)=>groundHeight(o.tile_x,o.tile_y)>groundHeight(best.x,best.z)?{x:o.tile_x,z:o.tile_y}:best,
        {x:Math.floor(bodies[0].x),z:Math.floor(bodies[0].z)});
    const xs=new Set(),zs=new Set();
    for(const b of bodies) {
        for(const [set,start,length] of [[xs,b.x,b.width],[zs,b.z,b.depth]]) {
            for(let t=0;t<length;t+=2)set.add(start+t);
            set.add(start+length);
        }
    }
    const margin=Math.max(...bodies.map(b=>b.overhang));
    xs.add(Math.min(...xs)-margin);xs.add(Math.max(...xs)+margin);
    zs.add(Math.min(...zs)-margin);zs.add(Math.max(...zs)+margin);
    const x=[...xs].sort((a,b)=>a-b),z=[...zs].sort((a,b)=>a-b),roofs=[];
    const fallen = [];
    const cuts = generatedRoofOpenings(bodies,condition,seed);
    const addPanel = (bounds,cx,cz,level,owner,surfaceState,fragment=null,openings=[]) => {
        const properties = roofSectionProperties(bodies,bounds,cx,cz,level,owner,fragment,openings);
        if (!properties) return false;
        roofs.push({type:'roof',name:fragment ? 'Остаток кровли' : 'Кровля',tile_x:Math.floor(cx),tile_y:Math.floor(cz),properties:{
            building_id:buildingId,level,offset_x:cx-Math.floor(cx)-.5,offset_z:cz-Math.floor(cz)-.5,
            rotation:0,roof_group:group,roof_ground_anchor:anchor,color:'#575b52',...properties,
            ...(surfaceState ? {surface_state:surfaceState} : {}), ...(material ? {surface_material:material} : {}) }});
        return true;
    };
    for(let j=0;j<z.length-1;j++)for(let i=0;i<x.length-1;i++) {
        const cx=(x[i]+x[i+1])/2,cz=(z[j]+z[j+1])/2,bounds=rectangle(x[i],z[j],x[i+1],z[j+1]);
        const surface=roofSurface(bodies,bounds);if(!surface.length)continue;
        const owner=surface.reduce((a,b)=>area(a.points.map(v=>[v[0],v[2]]))>=area(b.points.map(v=>[v[0],v[2]]))?a:b).body;
        const level=bodies[owner].level;
        const hash=Math.floor(roofDamageRoll(`${seed}:${i}:${j}`)*4294967296);
        const openings = cuts.map(o=>({...o,points:intersect(o.points,bounds)})).filter(o=>o.points.length);
        if (openings.length) {
            const body=bodies[owner];
            const removedCenter = openings.some(o=>o.body===owner && o.points.every(([px,pz],k)=>{
                const [qx,qz]=o.points[(k+1)%o.points.length];
                return (qx-px)*(cz-pz)-(qz-pz)*(cx-px)>=-EPS;
            }));
            if (removedCenter && cx>body.x && cx<body.x+body.width && cz>body.z && cz<body.z+body.depth) {
                fallen.push({x:cx,z:cz,level});
            }
        }
        const finish = condition==='worn' ? 'worn' : ['damaged','ruins'].includes(condition) && hash%3===0 ? 'chipped' : '';
        if (!addPanel(bounds,cx,cz,level,owner,finish,null,openings) || hash%3!==0) continue;
        const solid = roofPatchesAroundOpenings(bodies,bounds,openings);
        const edges = openings.filter(o=>o.body===owner).flatMap(o=>o.points.map((a,k)=>[a,o.points[(k+1)%o.points.length]]));
        for (const [[ax,az],[bx,bz]] of edges) {
            const dx=bx-ax,dz=bz-az, span=Math.hypot(dx,dz), mx=(ax+bx)/2,mz=(az+bz)/2;
            if (span < .45 || mx<=x[i]+.02 || mx>=x[i+1]-.02 || mz<=z[j]+.02 || mz>=z[j+1]-.02) continue;
            const tx=dx/span,tz=dz/span,di=tz,dj=-tx;
            const sx=mx+di*.035,sz=mz+dj*.035;
            // С внешней стороны кромки должен оставаться целый участок своего ската.
            if (!solid.some(p=>p.body===owner && p.points.every(([px,,pz],k)=>{
                const [qx,,qz]=p.points[(k+1)%p.points.length];
                return (qx-px)*(sz-pz)-(qz-pz)*(sx-px)>=-EPS;
            }))) continue;
            const tab=Math.min(.31,span*.34), length=.21+(hash%11)*.021;
            const flap=[[-tab,0],[tab,0],[tab*.78,length*.58],[tab*.19,length],[-tab*.67,length*.79]]
                .map(([u,v])=>[mx+tx*u-di*v,mz+tz*u-dj*v]);
            const fx=mx-di*length/2,fz=mz-dj*length/2;
            addPanel(flap,fx,fz,level,owner,'chipped',{di,dj,hinge:di*(mx-fx)+dj*(mz-fz),
                dropPerMeter:material?.startsWith('megascans_concrete_') ? .22 : .68});
            break;
        }
    }
    const walls=objects.filter(o=>{
        if(o.type!=='wall'||(o.properties?.dimensions?.height||0)<1.8||isInteriorPartition(o))return false;
        const p=o.properties,x=o.tile_x+.5+(p.offset_x||0),z=o.tile_y+.5+(p.offset_z||0);
        if (p.exterior_wall && p.structural_damage?.version===1 && p.surface_state==='breached') return false;
        const peers=bodies.filter(b=>x>=b.x-EPS&&x<=b.x+b.width+EPS&&z>=b.z-EPS&&z<=b.z+b.depth+EPS);
        return peers.length&&Math.max(...peers.map(b=>b.level))===(p.level||0);
    });
    const joints=condition==='ruins'?[]:planRoofJoints(bodies,{buildingId,group,anchor,groundHeight});
    return {objects:[...roofs,...joints],fallen,walls:walls.map(object=>{
        const delta=groundHeight(anchor.x,anchor.z)-groundHeight(object.tile_x,object.tile_y);
        return {object,properties:{roof_group:group,roof_ground_anchor:anchor,roof_ground_delta:delta,
            ...wallRoofProperties({...object,properties:{...object.properties,roof_ground_delta:delta}},bodies)}};
    }),bodies};
}

// A lower roof may meet a gable end (or a higher mono-pitch edge) on the same
// storey. Close the height discontinuity with a real, editable facade piece.
export function planRoofJoints(bodies,{buildingId,group,anchor={x:0,z:0},groundHeight=()=>0}={}) {
    const joints=new Map();
    for(let i=0;i<bodies.length;i++)for(let j=0;j<bodies.length;j++) {
        if(i===j||bodies[i].level!==bodies[j].level)continue;
        const a=bodies[i],b=bodies[j];
        for(const [vertical,coordinate,start,end] of [[true,a.x,a.z,a.z+a.depth],[true,a.x+a.width,a.z,a.z+a.depth],
            [false,a.z,a.x,a.x+a.width],[false,a.z+a.depth,a.x,a.x+a.width]]) {
            const side0=vertical?b.x:b.z,side1=side0+(vertical?b.width:b.depth);
            if(coordinate<side0-EPS||coordinate>side1+EPS)continue;
            const low=Math.max(start,vertical?b.z:b.x),high=Math.min(end,vertical?b.z+b.depth:b.x+b.width);
            for(let t=low;t<high-EPS;t+=2) {
                const stop=Math.min(t+2,high),middle=(t+stop)/2;
                const changed=[.2,.5,.8].some(f=>{
                    const v=t+(stop-t)*f,x=vertical?coordinate:v,z=vertical?v:coordinate;
                    const h1=roofHeight(bodies,x+(vertical?.001:0),z+(vertical?0:.001));
                    const h2=roofHeight(bodies,x-(vertical?.001:0),z-(vertical?0:.001));
                    return h1!==null&&h2!==null&&Math.abs(h1-h2)>.01;
                });
                if(!changed)continue;
                const key=[vertical,coordinate,t,stop].join(':');if(joints.has(key))continue;
                const x=vertical?coordinate:middle,z=vertical?middle:coordinate;
                const tile_x=Math.floor(x),tile_y=Math.floor(z);
                const object={type:'wall',name:'Примыкание кровли',tile_x,tile_y,properties:{
                    building_id:buildingId,level:a.level,offset_x:x-tile_x-.5,offset_z:z-tile_y-.5,
                    rotation:vertical?-Math.PI/2:0,elevation:2.4,dimensions:{width:stop-t,depth:.12,height:.01},
                    roof_group:group,roof_joint:key,roof_ground_anchor:anchor,roof_ground_delta:groundHeight(anchor.x,anchor.z)-groundHeight(tile_x,tile_y),passable:true,color:'#aaa18e'}};
                Object.assign(object.properties,wallRoofProperties(object,bodies));joints.set(key,object);
            }
        }
    }
    return [...joints.values()];
}

export function rebuildRoofSection(object,bodies) {
    const p=object.properties,s=p.roof_section;
    if(!s)return null;
    const [x,z]=s.origin;
    const openings = (s.openings || []).map(o=>({body:o.body,points:o.points.map(([px,pz])=>[px+x,pz+z])}));
    const result=roofSectionProperties(bodies,s.bounds.map(v=>[v[0]+x,v[1]+z]),x,z,s.level??p.level??0,s.owner,s.fragment,openings);
    if(!result)return null;
    result.elevation+=(p.elevation||0)-s.base;
    result.dimensions.width=p.dimensions.width;result.dimensions.depth=p.dimensions.depth;
    result.dimensions.height*=p.dimensions.height/(s.nativeSize?.height||p.dimensions.height);
    return result;
}

export function createSavedRoofGeometry(THREE,positions) {
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    const uv=[];for(let i=0;i<positions.length;i+=3)uv.push(positions[i]*.5,positions[i+2]*.5);
    geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
    geometry.setAttribute('color',new THREE.Float32BufferAttribute(new Float32Array(positions.length).fill(1),3));
    geometry.computeVertexNormals();return geometry;
}

// Один повтор карты Megascans длиной 2 м содержит семь трапециевидных волн.
const roofSheetTextureMeters = 2;
const roofSheetPitch = roofSheetTextureMeters / 7;
const roofSheetFolds = [.025, .442, .546, .921];

export function createCorrugatedRoofGeometry(THREE, panels, {section, width, height, depth, profile, patternMeters, flatProfile = false}) {
    const [originX, originZ] = section?.origin || [0, 0];
    const native = section?.nativeSize;
    const scaleX = native ? width / native.width : 1;
    const scaleY = native ? height / native.height : 1;
    const scaleZ = native ? depth / native.depth : 1;
    const profileHeight = Math.min(profile?.height ?? .026, height * .65);
    const thickness = Math.min(.004, height * .2);
    const textureMeters = patternMeters || roofSheetTextureMeters;
    const samples = profile?.samples;
    const pitch = samples ? textureMeters : roofSheetPitch;
    const steps = samples ? samples.map((_, index) => index / samples.length) : roofSheetFolds;
    const base = section ? section.base + section.level * 2.4 : profileHeight + thickness - height;
    const positions = [], uvs = [], colors = [], waveOffsets = [];
    const triangle = (a, b, c, shade) => {
        for (const [x, y, z, u, v, wave] of [a, b, c]) {
            positions.push(x, y, z);
            uvs.push(u, v);
            colors.push(shade, shade, shade);
            waveOffsets.push(wave);
        }
    };
    const alongXFor = body => ['east', 'west'].includes(section?.bodies[body]?.direction);
    const edgeKey = (a, b, body) => [alongXFor(body), ...[a, b].map(p => p.map(v => Math.round(v * 1e6)).join(',')).sort()].join(':');
    const edgeCounts = new Map();
    for (const {points, body} of panels) {
        for (let i = 0; i < points.length; i++) {
            const key = edgeKey(points[i], points[(i + 1) % points.length], body);
            edgeCounts.set(key, (edgeCounts.get(key) || 0) + 1);
        }
    }

    for (const {points, plane, body} of panels) {
        const alongX = alongXFor(body);
        const pitchScale = alongX ? scaleZ : scaleX;
        const across = (x, z) => (alongX ? -z : x) * pitchScale;
        const slopeScale = alongX ? Math.hypot(scaleX, plane[0] * scaleY) : Math.hypot(scaleZ, plane[1] * scaleY);
        const along = (x, z) => (alongX ? x : z) * slopeScale;
        const originU = across(originX, originZ);
        const originV = along(originX, originZ);
        const polygon = points.map(([x, , z]) => [x - originX, z - originZ]);
        const uValues = polygon.map(([x, z]) => across(x, z) + originU);
        const minU = Math.min(...uValues), maxU = Math.max(...uValues);
        const folds = [minU];
        for (let wave = Math.floor(minU / pitch); !flatProfile && wave * pitch < maxU; wave++) {
            for (const fold of steps) {
                const u = (wave + fold) * pitch;
                if (u > minU + EPS && u < maxU - EPS) folds.push(u);
            }
        }
        folds.push(maxU);
        const fragment = section?.fragment;
        const [low, rise, crest, fall] = roofSheetFolds;
        const vertex = ([x, z], underside = false) => {
            const u = across(x, z) + originU;
            const cycles = u / pitch;
            let phase = cycles - Math.floor(cycles);
            let waveHeight;
            if (samples) {
                const sample = phase * samples.length;
                const index = Math.floor(sample);
                const start = samples[index];
                waveHeight = start + (samples[(index + 1) % samples.length] - start) * (sample - index);
            } else {
                if (phase < low) phase += 1;
                waveHeight = Math.max(0, Math.min(1, (phase - rise) / (crest - rise),
                    (1 + low - phase) / (1 + low - fall)));
            }
            const drop = fragment ? Math.max(0, fragment.hinge - fragment.di * x - fragment.dj * z) * fragment.dropPerMeter : 0;
            const wave = flatProfile ? 0 : profileHeight * waveHeight;
            const y = (value(plane, x + originX, z + originZ) - base - drop) * scaleY + wave + (underside ? 0 : thickness);
            return [x * scaleX, y, z * scaleZ, u / textureMeters, (along(x, z) + originV) / textureMeters, wave];
        };
        const duX = across(1, 0), duZ = across(0, 1);
        // Полосы сходятся по общей фазе. Торцы добавляются только по контуру листа.
        for (let i = 1; i < folds.length; i++) {
            const strip = clip(clip(polygon, duX, duZ, originU - folds[i - 1]), -duX, -duZ, folds[i] - originU);
            if (!strip.length) continue;
            const top = strip.map(point => vertex(point));
            const bottom = strip.map(point => vertex(point, true));
            for (let j = 1; j < strip.length - 1; j++) {
                triangle(top[0], top[j + 1], top[j], 1);
                triangle(bottom[0], bottom[j], bottom[j + 1], .84);
            }
        }
        for (let i = 0; i < polygon.length; i++) {
            if (edgeCounts.get(edgeKey(points[i], points[(i + 1) % points.length], body)) > 1) continue;
            const a = polygon[i], b = polygon[(i + 1) % polygon.length];
            const distance = Math.hypot((b[0] - a[0]) * scaleX, (b[1] - a[1]) * scaleZ);
            const spanU = uValues[(i + 1) % polygon.length] - uValues[i];
            const cuts = Math.abs(spanU) < EPS ? [0, 1] :
                [0, ...folds.map(u => (u - uValues[i]) / spanU).filter(t => t > EPS && t < 1 - EPS), 1].sort((a, b) => a - b);
            const rim = (t, underside) => {
                const [x, y, z, , , wave] = vertex([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], underside);
                // Для среза берём узкую полосу текстуры с плоской стороны ребра.
                return [x, y, z, .12 + (underside ? 0 : thickness / textureMeters), distance * t / textureMeters, wave];
            };
            for (let j = 1; j < cuts.length; j++) {
                const a0 = rim(cuts[j - 1], false), a1 = rim(cuts[j], false);
                const b0 = rim(cuts[j - 1], true), b1 = rim(cuts[j], true);
                triangle(a0, a1, b1, .74);
                triangle(a0, b1, b0, .74);
            }
        }
    }
    const geometry = new THREE.BufferGeometry();
    const uv = new THREE.Float32BufferAttribute(uvs, 2);
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', uv);
    geometry.setAttribute('uv2', uv.clone());
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.setAttribute('roofWaveOffset', new THREE.Float32BufferAttribute(waveOffsets, 1));
    geometry.computeVertexNormals();
    return geometry;
}

export function wallRoofMeshGeometry(object,spans,ceilingHeight=Infinity) {
    const actualWidth=object.properties.dimensions.width;
    object=roofWallBasisObject(object);
    spans=spans.map(s=>({...s,start:s.start*object.properties.dimensions.width/actualWidth,end:s.end*object.properties.dimensions.width/actualWidth}));
    const p=object.properties,d=p.dimensions,angle=p.rotation||0,level=p.level||0;
    const x=object.tile_x+.5+(p.offset_x||0),z=object.tile_y+.5+(p.offset_z||0);
    const base=level*2.4+(p.elevation||0),delta=p.roof_ground_delta||0,positions=[];
    const world=(a,b)=>[x+a*Math.cos(angle)+b*Math.sin(angle),z-a*Math.sin(angle)+b*Math.cos(angle)];
    const local=v=>{const dx=v[0]-x,dz=v[2]-z;return [dx*Math.cos(angle)-dz*Math.sin(angle),v[1]-base+delta,dx*Math.sin(angle)+dz*Math.cos(angle)];};
    const tri=(a,b,c)=>positions.push(...local(a),...local(b),...local(c));
    for(const span of spans) {
        const bounds=rectangle(span.start,-d.depth/2,span.end,d.depth/2).map(v=>world(...v));
        const bottom=base+span.bottom-delta;
        const ceiling=Math.min(base+ceilingHeight-delta,Math.abs(span.top-d.height)<.001?Infinity:base+span.top-delta);
        for(const {points,plane:[ax,az,constant]} of roofSurface(p.roof_wall.bodies,bounds)) {
            const poly=clip(points.map(v=>[v[0],v[2]]),ax,az,constant-bottom);
            if(!poly.length)continue;
            const pieces=Number.isFinite(ceiling)?[
                {poly:clip(poly,-ax,-az,ceiling-constant),plane:[ax,az,constant]},
                {poly:clip(poly,ax,az,constant-ceiling),plane:[0,0,ceiling]},
            ]:[{poly,plane:[ax,az,constant]}];
            for(const part of pieces) {
                if(!part.poly.length)continue;
                const top=part.poly.map(([px,pz])=>[px,value(part.plane,px,pz),pz]),low=top.map(v=>[v[0],bottom,v[2]]);
                for(let i=1;i<top.length-1;i++){tri(top[0],top[i+1],top[i]);tri(low[0],low[i],low[i+1]);}
                for(let i=0;i<top.length;i++){const j=(i+1)%top.length;tri(top[i],top[j],low[j]);tri(top[i],low[j],low[i]);}
            }
        }
    }
    return positions;
}

export function roofWallBasisObject(object) {
    const p=object.properties,frame=p?.roof_wall?.frame;
    if(!frame)return object;
    return {...object,tile_x:Math.floor(frame.x),tile_y:Math.floor(frame.z),properties:{...p,
        offset_x:frame.x-Math.floor(frame.x)-.5,offset_z:frame.z-Math.floor(frame.z)-.5,
        rotation:frame.angle,level:frame.level,elevation:frame.elevation,
        dimensions:{...p.dimensions,width:frame.width,depth:frame.depth}}};
}

export function transformedRoofAnchor(object) {
    const p=object.properties,anchor=p?.roof_ground_anchor;
    if(!anchor)return null;
    const section=p.roof_section,frame=p.roof_wall?.frame;
    if(!section&&!frame)return anchor;
    const [ox,oz]=section?.origin||[frame.x,frame.z],angle=(p.rotation||0)-(frame?.angle||section?.angle||0);
    const x=object.tile_x+.5+(p.offset_x||0),z=object.tile_y+.5+(p.offset_z||0);
    const dx=anchor.x+.5-ox,dz=anchor.z+.5-oz;
    return {x:Math.floor(x+dx*Math.cos(angle)+dz*Math.sin(angle)+EPS),z:Math.floor(z-dx*Math.sin(angle)+dz*Math.cos(angle)+EPS)};
}
