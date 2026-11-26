const {test}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const read=n=>fs.readFileSync(path.join(__dirname,'../app/static/js',n),'utf8');
const url=s=>'data:text/javascript;base64,'+Buffer.from(s).toString('base64');
async function modules(){
    const architecture=url(read('locationArchitecture.js'));
    return {A:await import(architecture),I:await import(url(read('locationInteriorGenerator.js').replace("'./locationArchitecture.js'",JSON.stringify(architecture)))),
        H:await import(url(read('locationHouseGenerator.js').replace("'./locationRoofSections.js'",JSON.stringify(url(read('locationRoofSections.js'))))))};
}
test('layouts preserve shell, shafts, manual edits and unrelated floors across shapes and damage',async()=>{
    const {I,H,A}=await modules();
    for(const shape of ['rectangle','L','U','C','T','cross','compound']) for(const condition of ['intact','worn','damaged','ruins']) {
        const source=H.planBuildingShell({minX:2,minZ:2,width:12,depth:12,shape,storeys:2,basements:1,condition,buildingId:'b',seed:'test'}).objects;
        source.forEach((o,i)=>o.id=i+1);
        const before=JSON.stringify(source);
        for(const level of [-1,0,1]) {
            const options={buildingId:'b',level,seed:'test',wealth:'rich'};
            const plan=I.planBuildingInterior(source,options);
            assert.equal(plan.error,undefined,`${shape}/${condition}/${level}`);
            assert.deepEqual(plan,I.planBuildingInterior(source,options));
            assert.equal(JSON.stringify(source),before);
            assert.ok(plan.objects.every(o=>['wall','door'].includes(o.type)&&o.properties.level===level));
            for(const c of plan.connections) {
                assert.ok(source.some(o=>o.type==='floor'&&A.structureLevel(o)===level&&(()=>{const p=A.structurePose(o);return Math.abs(c.x-p.x)<p.width/2+.01&&Math.abs(c.z-p.z)<p.depth/2+.01})()));
            }
            const generated=plan.objects.map((o,i)=>({...o,id:10000+i}));
            const other=I.planBuildingInterior([...source,...generated],{...options,level:level+1});
            if(!other.error)assert.deepEqual(other.replacedIds,[]);
            assert.deepEqual(I.planBuildingInterior([...source,...generated],options).replacedIds,generated.map(o=>o.id));
        }
    }
});
test('wealth and purpose change room count and minimum room areas',async()=>{
    const {I,H}=await modules();
    const source=H.planBuildingShell({minX:2,minZ:2,width:16,depth:16,buildingId:'b'}).objects;
    const plan=options=>I.planBuildingInterior(source,{buildingId:'b',...options});
    const poor=plan({wealth:'poor'}),ordinary=plan({wealth:'ordinary'}),rich=plan({wealth:'rich'});
    assert.ok(poor.rooms.length<ordinary.rooms.length);
    assert.ok(ordinary.rooms.length<rich.rooms.length);
    assert.ok(rich.rooms.filter(r=>!r.name.includes('коридор')&&r.name!=='Санузел').every(r=>r.cells.length>=16));
    assert.ok(rich.rooms.find(r=>r.name==='Санузел').cells.length>=9);
    assert.ok(plan({buildingType:'warehouse'}).rooms.length<ordinary.rooms.length);
    assert.ok(plan({condition:'ruins'}).objects.length<ordinary.objects.length);
});

test('Новые комнаты отгорожены на всей длине стыков, окна уступают перегородкам',async()=>{
    const {I,H,A}=await modules();
    let displacedWindows=0;
    for (const shape of ['rectangle','L','U','C','T','cross','compound']) {
        for (const buildingType of ['residential','shop','warehouse','workshop','cafe','clinic','office','school','garage','bathhouse']) {
            for (const seed of ['a','b']) {
                const source=H.planBuildingShell({minX:2,minZ:2,width:16,depth:16,shape,roofType:'gable',
                    storeys:2,basements:1,buildingType,buildingId:'b',seed}).objects;
                for (const level of [-1,0,1]) {
                    const layout=I.planBuildingInterior(source,{buildingId:'b',level,seed,adjustGeneratedWindows:true});
                    assert.equal(layout.error,undefined);
                    const windows=source.filter(o=>o.type==='window'&&A.structureLevel(o)===level);
                    const walls=layout.objects.filter(o=>o.type==='wall');
                    const conflicts=new Set(layout.conflictingWindows);
                    displacedWindows+=conflicts.size;
                    for (const window of windows) {
                        assert.equal(conflicts.has(window),walls.some(wall=>I.partitionMeetsWindow(wall,window)));
                        assert.ok(source.some(wall=>wall.type==='wall'&&A.doorOnWall(window,wall)));
                    }
                    for (const door of layout.objects.filter(o=>o.type==='door')) {
                        assert.ok(walls.some(wall=>A.doorOnWall(door,wall)));
                    }
                    const owners=new Map(layout.rooms.flatMap(r=>r.cells.map(c=>[`${c.x}:${c.z}`,r.id])));
                    const boundaries=[...layout.objects,...source.filter(o=>o.type==='wall'&&A.structureLevel(o)===level)]
                        .map(A.structurePose);
                    for (const [cell,id] of owners) {
                        const [x,z]=cell.split(':').map(Number);
                        for (const [dx,dz] of [[1,0],[0,1]]) {
                            const next=owners.get(`${x+dx}:${z+dz}`);
                            if (!next || next===id) continue;
                            for (const offset of [-.4,0,.4]) {
                                const ex=x+.5+dx/2+dz*offset,ez=z+.5+dz/2+dx*offset;
                                assert.ok(boundaries.some(p=>Math.abs(dx?p.axis.z:p.axis.x)>.99
                                    && Math.abs((ex-p.x)*p.axis.x+(ez-p.z)*p.axis.z)<p.width/2+.02
                                    && Math.abs((ex-p.x)*p.normal.x+(ez-p.z)*p.normal.z)<.22+p.depth/2),
                                    `${shape}, ${buildingType}, этаж ${level}, ${id}/${next}, клетка ${cell}`);
                            }
                        }
                    }
                }
            }
        }
    }
    assert.ok(displacedWindows>0);
});
