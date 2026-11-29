// Детерминированные небольшие обломки. Ни опорные поверхности, ни коллизии
// здесь не создаются: геометрия следует уже сохранённым разрушениям.
export const SURFACE_STATES = [
    ['intact', 'Целое'],
    ['worn', 'Ветхое'],
    ['chipped', 'Со сколами'],
    ['breached', 'Сквозной пролом'],
];

function randomFor(seed) {
    let state=2166136261;
    for(const char of String(seed))state=Math.imul(state^char.charCodeAt(0),16777619);
    return ()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296;};
}

export function damagedWall(object) {
    const p=object?.properties||{};
    return Boolean(object?.type==='wall'&&!p.roof_wall&&(p.structural_damage?.version===1
        || p.exterior_wall&&['damaged','ruins'].includes(p.building_generation?.condition)
            &&Number(p.dimensions?.height)<1.4
        || p.layout_generation?.version===1&&['damaged','ruins'].includes(p.layout_generation.condition)
            &&Number(p.dimensions?.height)>0&&Number(p.dimensions.height)<2.4));
}

export function damagedOpening(object) {
    const p=object?.properties||{},d=p.dimensions||{};
    return object?.type==='floor_opening'&&!p.follows_slab_breach&&(p.structural_damage?.version===1
        || ['damaged','ruins'].includes(p.building_generation?.condition)&&d.width>=1.2&&d.depth>=1.2);
}

export function brokenWallOutline(width,height,seed,profile) {
    const random=randomFor(seed),count=Math.max(4,Math.ceil(width/.34)),top=[],step=width/count;
    const peak=profile===0?0:profile===1?count-1:Math.floor(random()*count);
    // Короткие полки и сколы вместо одинаковых острых зубцов по всей стене.
    for(let i=0;i<count;i++){
        const distance=Math.abs(i-peak)/(count-1);
        const progress=profile===0||profile===1?.94-.60*distance+.08*random()
            : profile===2?.77-.25*Math.sin(i/(count-1)*Math.PI)+.15*random():.43+.52*random();
        const y=-height/2+height*(i===peak?1:progress),x=-width/2+step*i;
        top.push([x+(i===0?0:step*.12*random()),y],
            [x+step*(i===count-1?1:.78+.12*random()),y-height*random()*.05]);
    }
    return [[-width/2,-height/2],[width/2,-height/2],...top.reverse()];
}

// supports содержат только реальные части перекрытий, уже с вырезанными
// лестницами и проёмами. Общие границы соседних дыр не дают обломков.
export function openingFracturePlan(pose,supports,seed) {
    const random=randomFor(seed),fragments=[];
    const supported=(x,z)=>{
        const wx=pose.x+x*pose.axis.x+z*pose.normal.x,wz=pose.z+x*pose.axis.z+z*pose.normal.z;
        return supports.some(p=>{const dx=wx-p.x,dz=wz-p.z;
            return Math.abs(dx*p.axis.x+dz*p.axis.z)<=p.width/2+.001
                &&Math.abs(dx*p.normal.x+dz*p.normal.z)<=p.depth/2+.001;});
    };
    const edges=[{length:pose.width,at:t=>[t,-pose.depth/2],out:[0,-1],angle:0},
        {length:pose.width,at:t=>[-t,pose.depth/2],out:[0,1],angle:Math.PI},
        {length:pose.depth,at:t=>[-pose.width/2,-t],out:[-1,0],angle:Math.PI/2},
        {length:pose.depth,at:t=>[pose.width/2,t],out:[1,0],angle:-Math.PI/2}];
    for(const edge of edges){
        const count=Math.max(2,Math.ceil(edge.length/.32)),spacing=edge.length/count;
        for(let i=0;i<count;i++){
            const t=-edge.length/2+(i+.5)*spacing,[x,z]=edge.at(t),[dx,dz]=edge.out;
            if(!supported(x+dx*.05,z+dz*.05)||!supported(x+dx*.15,z+dz*.15))continue;
            if(random()<.24)continue;
            const length=Math.min(.12+random()*.50,Math.min(pose.width,pose.depth)*.30);
            fragments.push({x,z,angle:edge.angle,width:spacing*(.7+.25*random()),length,
                drop:.04+random()*.18,splinter:random(),joist:i%5===2});
        }
    }
    return fragments;
}

function extruded(THREE,points,thickness) {
    const shape=new THREE.Shape();shape.moveTo(...points[0]);
    for(const point of points.slice(1))shape.lineTo(...point);
    shape.closePath();
    const geometry=new THREE.ExtrudeGeometry(shape,{depth:thickness,steps:1,bevelEnabled:false});
    // Тот же порядок атрибутов, что у цилиндров арматуры: существующее
    // объединение частей сравнивает их перед сборкой общего буфера.
    const uv=geometry.getAttribute('uv');geometry.deleteAttribute('uv');geometry.setAttribute('uv',uv);
    // Единый индекс позволяет существующему объединению частей собрать
    // обломки в один вызов отрисовки и один силуэт для карты теней.
    geometry.setIndex(Array.from({length:geometry.attributes.position.count},(_,i)=>i));
    return geometry;
}

export function createBrokenWallGeometry(THREE,width,height,depth,seed,profile) {
    return extruded(THREE,brokenWallOutline(width,height,seed,profile),depth).translate(0,0,-depth/2);
}

export function createChippedWallCornerGeometry(THREE,width,height,depth,left,right) {
    const x=width/2,y=height/2;
    const w=Math.min(.17,width*.18),h=Math.min(.16,height*.19);
    const points=[[-x,-y],[x,-y],...(right?[[x,y-h],[x-w*.36,y-h*.64],[x-w*.69,y-h*.27],[x-w,y]]:[[x,y]]),
        ...(left?[[-x+w,y],[-x+w*.58,y-h*.2],[-x+w*.35,y-h*.61],[-x,y-h*1.12]]:[[-x,y]])];
    return extruded(THREE,points,depth).translate(0,0,-depth/2);
}

export function createBreachWallParts(THREE, polygons, depth, material) {
    return polygons.map(points=>{
        const geometry=extruded(THREE,points,depth).translate(0,0,-depth/2);
        const {normal}=geometry.attributes, colors=[];
        for (let i=0;i<normal.count;i++) {
            const cut=Math.abs(normal.getZ(i))<.65;
            colors.push(cut?.52:1,cut?.47:1,cut?.40:1);
        }
        geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
        return new THREE.Mesh(geometry,material);
    });
}

function plankGeometry(THREE,width,length,thickness,splinter) {
    const half=width/2;
    const points=[[-half,-.045],[half,-.045],[half,length*(.76+.20*splinter)],
        [half*.2,length*.87],[-half*.12,length*(.62+.12*splinter)],[-half,length]];
    return extruded(THREE,points,thickness).rotateX(Math.PI/2);
}

function fractureColors(THREE,geometry,kind) {
    const normals=geometry.attributes.normal,colors=[];
    for(let i=0;i<normals.count;i++){
        const cut=Math.abs(normals.getY(i))<.7;
        colors.push(cut?(kind==='wood'?1.2:.68):1,
            cut?(kind==='wood'?1.12:.65):1,cut?(kind==='wood'?.94:.59):1);
    }
    geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
}

export function createOpeningFractures(THREE,fragments,material,kind='wood') {
    const group=new THREE.Group();
    material.vertexColors=true;
    for(const f of fragments){
        const thickness=kind==='wood'?.025:kind==='metal'?.014:.07;
        const mesh=new THREE.Mesh(plankGeometry(THREE,f.width,f.length,thickness,f.splinter),material);
        // Начало остаётся у уцелевшего края, свободный конец свисает в провал.
        const position=mesh.geometry.attributes.position;
        for(let i=0;i<position.count;i++){
            const fraction=Math.max(0,position.getZ(i))/f.length;
            position.setY(i,position.getY(i)-f.drop*fraction);
        }
        mesh.geometry.computeVertexNormals();mesh.position.set(f.x,(f.y||0)+.012,f.z);mesh.rotation.y=f.angle;group.add(mesh);
        fractureColors(THREE,mesh.geometry,kind);
        if(f.joist){
            const joist=new THREE.Mesh(plankGeometry(THREE,.13,Math.max(.25,f.length),.14,1-f.splinter),material);
            const jp=joist.geometry.attributes.position;
            for(let i=0;i<jp.count;i++)jp.setY(i,jp.getY(i)-Math.max(0,jp.getZ(i))*.7);
            joist.geometry.computeVertexNormals();fractureColors(THREE,joist.geometry,kind);
            joist.rotation.y=f.angle;joist.position.set(f.x,(f.y||0)-.08,f.z);group.add(joist);
        }
    }
    return group;
}

export function createSlabBreachRim(THREE, outline, sampleHeight, kind, seed) {
    const random = randomFor(seed), fragments = [];
    for (let i=0; i<outline.length; i++) {
        if (i%3 !== 1 || fragments.length>=6) continue;
        const [ax,az] = outline[i], [bx,bz] = outline[(i+1)%outline.length];
        const dx=bx-ax, dz=bz-az, edge=Math.hypot(dx,dz);
        if (edge<.11) continue;
        const x=(ax+bx)/2, z=(az+bz)/2, nx=-dz/edge, nz=dx/edge;
        const y=sampleHeight(x-nx*.025,z-nz*.025);
        if (y==null) continue;
        fragments.push({x,z,y,nx,nz,angle:Math.atan2(nx,nz),width:Math.min(edge*.63,.26),
            length:.14+random()*.26,drop:.11+random()*.28,splinter:random(), joist:kind==='wood'&&i%6===1});
    }
    if (!fragments.length) return new THREE.Group();
    const material=new THREE.MeshStandardMaterial({color:kind==='masonry'?'#49433d':kind==='wood'?'#695340':'#42382e',
        roughness:.94,metalness:kind==='metal'?.35:0});
    if (kind!=='masonry') return createOpeningFractures(THREE,fragments,material,kind);
    const group=new THREE.Group();
    const up=new THREE.Vector3(0,1,0);
    for (const f of fragments) {
        const start=new THREE.Vector3(f.x-f.nx*.04,f.y-.035,f.z-f.nz*.04);
        const elbow=new THREE.Vector3(f.x+f.nx*f.length*.56,f.y-.06,f.z+f.nz*f.length*.56);
        const end=new THREE.Vector3(f.x+f.nx*f.length,f.y-f.drop,f.z+f.nz*f.length);
        for (const [a,b] of [[start,elbow],[elbow,end]]) {
            const axis=b.clone().sub(a);
            const rod=new THREE.Mesh(new THREE.CylinderGeometry(.012,.012,axis.length(),5),material);
            rod.position.copy(a).lerp(b,.5);
            rod.quaternion.setFromUnitVectors(up,axis.normalize());
            group.add(rod);
        }
    }
    return group;
}

export function floorSpallGeometry(THREE, locations, height, supports, seed) {
    const random=randomFor(seed), positions=[], colors=[];
    const vertex = ([x,z], tone, alpha) => {
        positions.push(x,height,z); colors.push(tone,tone*.97,tone*.93,alpha);
    };
    const crack = ([x,z], [ex,ez], startWidth, endWidth) => {
        const span=Math.hypot(ex-x,ez-z), nx=(z-ez)/span, nz=(ex-x)/span;
        const edges=[[x+nx*startWidth,z+nz*startWidth],[x-nx*startWidth,z-nz*startWidth],
            [ex-nx*endWidth,ez-nz*endWidth],[ex+nx*endWidth,ez+nz*endWidth]];
        if (!edges.every(([x,z])=>supports(x,z))) return;
        for (const i of [0,1,2,0,2,3]) vertex(edges[i],.27,.45);
    };
    for (const {x,z,span} of locations) {
        const angle=random()*Math.PI*2, start=[x,z];
        let previous=start;
        for(let segment=0;segment<3;segment++) {
            const direction=angle+(random()-.5)*1.2, length=span*(.15+random()*.23);
            const end=[previous[0]+Math.cos(direction)*length,previous[1]+Math.sin(direction)*length];
            crack(previous,end,.006-segment*.001,.005-segment*.002);
            previous=end;
        }
    }
    if (!positions.length) return null;
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,4));
    geometry.computeVertexNormals();
    return geometry;
}

export function createCollapseDebris(THREE, dimensions, material, damage, makeSheet) {
    const group = new THREE.Group(), random = randomFor(damage.seed);
    const {width,depth,height} = dimensions;
    const irregularPolygon = (w,d,count) => Array.from({length:count},(_,i)=>{
        const a=(i+random()*.44)*2*Math.PI/count, radius=.76+random()*.24;
        return [Math.cos(a)*w*radius/2,Math.sin(a)*d*radius/2];
    });
    const add = (geometry,x,y,z,bearing,shade) => {
        geometry.computeBoundingBox();
        geometry.translate(0,-geometry.boundingBox.min.y,0);
        fractureColors(THREE,geometry,damage.material);
        const colors=geometry.attributes.color;
        for(let i=0;i<colors.count;i++) colors.setXYZ(i,colors.getX(i)*shade,colors.getY(i)*shade,colors.getZ(i)*shade);
        const mesh=new THREE.Mesh(geometry,material);
        mesh.rotation.y=bearing;mesh.position.set(x,y,z);group.add(mesh);
    };
    material.vertexColors=true;
    if (damage.material==='metal') {
        for(let i=0;i<3;i++) {
            const w=width*(i===0?.67:.35),d=depth*(i===0?.63:.42);
            const sheet=makeSheet(THREE,{start:-w/2,end:w/2,bottom:-d/2,top:d/2},.022).rotateX(-Math.PI/2);
            sheet.deleteAttribute('uv2');
            const p=sheet.attributes.position;
            const turn=random()*2-1;
            for(let v=0;v<p.count;v++) {
                const across=p.getX(v)/w,along=p.getZ(v)/d;
                p.setZ(v,p.getZ(v)*(1-.25*Math.sin(across*10+i)));
                p.setY(v,p.getY(v)+Math.abs(across+along*turn)*height*.23+along*along*height*.33);
            }
            sheet.computeVertexNormals();
            add(sheet,(i-1)*width*.28,0,(i%2-.5)*depth*.32,(i-1)*.64,.76+random()*.16);
        }
        return group;
    }
    const wood=damage.material==='wood';
    for(let i=0;i<9;i++) {
        const major=i<3,w=width*(major?.42+random()*.16:.08+random()*.13);
        const d=depth*(wood?(major?.14:.06):(major?.39+random()*.19:.10+random()*.17));
        const thickness=Math.max(.016,height*(wood?(major?.16:.07):major?.37+random()*.33:.12+random()*.17));
        const shape=wood?[[-w/2,-d/2],[w*.32,-d/2],[w/2,-d*.12],[w*.39,d/2],[-w*.43,d/2],[-w*.34,d*.05]]
            : irregularPolygon(w,d,5+i%4);
        const geometry=extruded(THREE,shape,thickness).rotateX(-Math.PI/2);
        const x=(random()-.5)*(width-w)*.86,z=(random()-.5)*(depth-d)*.78;
        if (!wood && major) {
            const p=geometry.attributes.position;
            const incline=.14+random()*.3;
            for(let j=0;j<p.count;j++) {
                const px=p.getX(j), pz=p.getZ(j), py=p.getY(j);
                const taper=.96 - .28*py/thickness + .08*Math.sin(px*12+pz*17);
                p.setXYZ(j,px*taper,py*(1+incline*px/w + .32*Math.sin(px*13+pz*10)),pz*taper);
            }
            geometry.computeVertexNormals();
        }
        add(geometry,x,0,z,(random()-.5)*(wood?1.5:.85),.69+random()*.25);
    }
    return group;
}

export function createWallDebris(THREE,dimensions,material,kind,seed) {
    const group=new THREE.Group(),random=randomFor(seed),{width,depth,height}=dimensions;
    material.vertexColors=true;
    for(let i=0;i<9;i++){
        const w=width*(i===0?.62:i===1?.35:.09+random()*.09),d=depth*(i<2?.55:.16+random()*.16);
        const points=[[-w/2,-d/2],[w*.38,-d*.43],[w/2,d*.13],[w*.15,d/2],[-w*.39,d*.36]];
        const thickness=Math.min(height*.35,kind==='wood'?.035:.07);
        const geometry=extruded(THREE,points,thickness).rotateX(Math.PI/2);
        fractureColors(THREE,geometry,kind);
        const mesh=new THREE.Mesh(geometry,material);
        mesh.position.set((random()-.5)*(width-w)*.85,thickness+random()*(height-thickness)*.65,
            (random()-.5)*(depth-d)*.75);
        mesh.rotation.set((random()-.5)*.16,(random()-.5)*.65,(random()-.5)*.18);
        group.add(mesh);
    }
    if(kind!=='wood'){
        const points=[[-width*.2,.06,-depth*.12],[width*.08,height*.72,depth*.06],[width*.22,height*.53,depth*.12]];
        for(let i=1;i<points.length;i++){
            const a=new THREE.Vector3(...points[i-1]),b=new THREE.Vector3(...points[i]),delta=b.clone().sub(a);
            const geometry=new THREE.CylinderGeometry(.009,.009,delta.length(),6);
            const colors=Array.from({length:geometry.attributes.position.count},()=>[.23,.22,.19]).flat();
            geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
            const rod=new THREE.Mesh(geometry,material);rod.position.copy(a.add(b).multiplyScalar(.5));
            rod.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),delta.normalize());group.add(rod);
        }
    }
    return group;
}
