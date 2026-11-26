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
