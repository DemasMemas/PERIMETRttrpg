const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const context = vm.createContext({});
const modules = new Map();
function load(name) {
    if (!modules.has(name)) {
        const source = readFileSync(path.join(__dirname, '../app/static/js', name), 'utf8');
        modules.set(name, new vm.SourceTextModule(source, {context}));
    }
    return modules.get(name);
}
const source = load('locationInteriorFinishes.js');
const ready = source.link(name => load(name)).then(() => source.evaluate());
const stable = value => JSON.parse(JSON.stringify(value));

test('отделка комнаты сохраняет общий пол, другую комнату и этаж', async () => {
    await ready;
    const {planInteriorFinishes} = source.namespace;
    const setup = {building_id:'home', level:0, dimensions:{width:4,depth:2,height:.12}, surface_state:'breached', cover_hp:200};
    const slab = {id:1,type:'floor',tile_x:2,tile_y:1,properties:setup};
    const upper = {...slab,id:2,properties:{...setup,level:1}};
    const neighbor = {...slab,id:3,properties:{...setup,building_id:'next'}};
    const west = {id:'west',cells:[{x:1,z:1},{x:1,z:0}]};
    const east = {id:'east',cells:[{x:2,z:1},{x:2,z:0}]};
    const options = {buildingId:'home', level:0, rooms:[west,east], room:west, floor:{material:'parquet',tint:null}};
    const changes = planInteriorFinishes([slab, upper, neighbor], options);
    assert.equal(changes.length, 1);
    assert.equal(changes[0].object, slab);
    assert.deepEqual(stable(changes[0].properties.interior_finishes[0].areas), [[1,0,2,2]]);
    assert.deepEqual(Object.keys(changes[0].properties), ['interior_finishes']);
    Object.assign(slab.properties, changes[0].properties);
    const whole = planInteriorFinishes([slab, upper, neighbor], {...options,room:null});
    assert.deepEqual(stable(whole[0].properties), {surface_material:'parquet',surface_tint:null,interior_finishes:[]});
    assert.equal(slab.properties.cover_hp, 200);
    assert.equal(slab.properties.surface_state, 'breached');
});

test('общая плита разрезается по зоне отделки без накладывающихся треугольников', async () => {
    await ready;
    const {partitionFinishTriangle} = source.namespace;
    const tile = {key:'tile',areas:[[0,0,1,1]]}, parquet = {key:'wood',areas:[[0,0,2,2]]};
    const triangle = [[0,0],[2,0],[0,2]];
    const result = partitionFinishTriangle(triangle, vertex => vertex, [tile,parquet]);
    const area = poly => Math.abs(poly.reduce((sum, [x,y], i) => {
        const [nx,ny] = poly[(i + 1) % poly.length];
        return sum + x*ny - y*nx;
    }, 0)) / 2;
    const areaOf = region => result.filter(fragment => fragment.region === region)
        .reduce((sum, fragment) => sum + area(fragment.polygon), 0);
    assert.equal(areaOf(tile), 1);
    assert.equal(areaOf(parquet), 1);
    assert.equal(areaOf(null), 0);
});

test('покрас комнаты захватывает внутреннюю половину откоса и сохраняет наружную', async () => {
    await ready;
    const THREE = await import('../app/static/js/threeRuntime.js');
    const geometry = new THREE.BoxGeometry(.12, 1, .3);
    const jamb = new THREE.Mesh(geometry);
    const room = {key:'paint',frame:[5,5,0],axis:1,normal:0,areas:[[4,5,6,6]]};
    const pieces = source.namespace.splitInteriorFinishGeometry(THREE, geometry, jamb, true, [room], true);
    const painted = pieces.find(piece => piece.region === room).geometry;
    const original = pieces.find(piece => !piece.region).geometry;
    assert.ok(Math.min(...Array.from(painted.getAttribute('position').array).filter((_, i) => i%3===2)) >= -1e-6);
    assert.ok(Math.max(...Array.from(original.getAttribute('position').array).filter((_, i) => i%3===2)) <= 1e-6);
    assert.ok(Array.from(painted.getAttribute('normal').array).some((value, i) => i%3===0 && Math.abs(value)>.99));
    geometry.dispose();
    for (const piece of pieces) piece.geometry.dispose();
});

test('квартиры на одной плите получают разную отделку, подъезд — бетон и двухцветную штукатурку', async () => {
    await ready;
    const {applyGeneratedApartmentFinishes, planInteriorFinishes, partitionFinishTriangle} = source.namespace;
    const properties = {building_id:'home',level:0};
    const slab = {type:'floor',tile_x:1,tile_y:0,properties:{...properties,
        offset_x:.5,dimensions:{width:3,depth:1,height:.12}}};
    const wall = {type:'wall',tile_x:0,tile_y:0,properties:{...properties,
        offset_z:-.5,dimensions:{width:1,depth:.2,height:2.4}}};
    const room = (group,x) => ({group,name:`${group} · Комната`,cells:[{x,z:0}]});
    const rooms = [room('Подъезд 1',0),room('Квартира №1',1),room('Квартира №2',2)];
    const scope = {buildingId:'home',level:0};
    applyGeneratedApartmentFinishes([slab,wall],rooms,{...scope,seed:'12'});
    const floors = slab.properties.interior_finishes;
    assert.equal(floors[0].material,'megascans_concrete_floor');
    assert.notEqual(floors[1].material,floors[2].material);
    const [wallBase, band] = wall.properties.interior_finishes;
    assert.notEqual(wallBase.tint,band.tint);
    const surface = partitionFinishTriangle([[0,.5,0],[1,.5,2],[0,.5,2]], v=>v,[band,wallBase]);
    assert.ok(surface.some(p=>p.region===band && p.polygon.every(v=>v[2]<=band.maxY+1e-8)));
    assert.ok(surface.some(p=>p.region===wallBase && p.polygon.every(v=>v[2]>=band.maxY-1e-8)));
    const [change] = planInteriorFinishes([slab,wall],{...scope,scoped:true,
        rooms:[rooms[2]],floor:{material:'cc0_linoleum_brown'}});
    assert.deepEqual(change.properties.interior_finishes.slice(0,2),floors.slice(0,2));
    assert.equal(change.properties.interior_finishes.at(-1).material,'cc0_linoleum_brown');
    assert.equal(change.object,slab);
});

test('примыкания делят длинную стену и отделка сохраняется отдельно для каждой стороны',async()=>{
    await ready;
    const {wallFinishSectors}=load('./locationArchitecture.js').namespace;
    const {partitionFinishTriangle,updateWallFinishSections}=source.namespace;
    const wall={type:'wall',tile_x:5,tile_y:4,properties:{dimensions:{width:8,depth:.2,height:2.4}}};
    const crossing=(x,z,level=0)=>({...wall,tile_x:x,tile_y:z,properties:{rotation:Math.PI/2,level,dimensions:{width:4,depth:.2,height:2.4}}});
    assert.deepEqual(stable(wallFinishSectors(wall,[wall,crossing(3,2),crossing(7,4),crossing(4,4,1),crossing(5,12)])),
        [{from:0,to:.25},{from:.25,to:.75},{from:.75,to:1}]);
    let sections=updateWallFinishSections([],{side:1,from:0,to:1,finish:{material:'paint'}});
    sections=updateWallFinishSections(sections,{side:-1,from:.25,to:.75,finish:{material:'tiles'}});
    sections=updateWallFinishSections(sections,{side:1,from:.25,to:.75,finish:null});
    assert.deepEqual(stable(sections),[{side:1,from:0,to:.25,material:'paint'},
        {side:1,from:.75,to:1,material:'paint'},{side:-1,from:.25,to:.75,material:'tiles'}]);
    const region={wallBand:{x:0,z:0,axis:{x:1,z:0},normal:{x:0,z:1},from:-1,to:1,side:1}};
    const result=partitionFinishTriangle([[-2,-1],[2,1],[-2,1]], v=>v, [region]);
    assert.ok(result.some(p=>p.region===region&&p.polygon.every(([x,z])=>Math.abs(x)<=1+1e-6&&z>=-1e-6)));
    assert.ok(result.some(p=>!p.region));
});

test('в месте примыкания перегородки соседние части фасада сходятся без щели',async()=>{
    await ready;
    const {wallVisualPlan}=load('./locationArchitecture.js').namespace;
    const make=(tile_x,tile_y,rotation=0)=>({type:'wall',tile_x,tile_y,
        properties:{rotation,dimensions:{width:2,depth:.2,height:2.4}}});
    const left=make(3,3),right=make(5,3),branch=make(4,2,Math.PI/2);
    const walls=[left,right,branch];
    assert.equal(wallVisualPlan(left,walls).spans.at(-1).end,1);
    assert.equal(wallVisualPlan(right,walls).spans[0].start,-1);
    assert.ok(Math.abs(wallVisualPlan(branch,walls).spans[0].start+.902)<1e-6);
});

test('краска только снизу сохраняет отделку всей высоты и противоположную сторону',async()=>{
    await ready;
    const {updateWallFinishSections,partitionFinishTriangle}=source.namespace;
    const whole={side:1,from:0,to:1,material:'brick'};
    const opposite={side:-1,from:0,to:1,material:'tiles'};
    const lower=updateWallFinishSections([whole,opposite],{side:1,from:.25,to:.75,lower:true,
        finish:{material:'paint',maxY:1.2}});
    assert.deepEqual(stable(lower.slice(0,2)),[whole,opposite]);
    const band={x:0,z:0,axis:{x:1,z:0},normal:{x:0,z:1},from:-1,to:1,side:1};
    const paint={...lower[2],wallBand:band},brick={...whole,wallBand:{...band,from:-2,to:2}};
    const pieces=partitionFinishTriangle([[-2,.1,0],[2,.1,0],[0,.1,2.4]],vertex=>vertex,[paint,brick]);
    assert.ok(pieces.some(({region,polygon})=>region===paint&&polygon.every(([x,,y])=>Math.abs(x)<=1.00001&&y<=1.20001)));
    assert.ok(pieces.some(({region,polygon})=>region===brick&&polygon.some(([, ,y])=>y>1.2)));
    assert.deepEqual(stable(updateWallFinishSections(lower,{side:1,from:0,to:1,lower:true,finish:null})),[whole,opposite]);
});
