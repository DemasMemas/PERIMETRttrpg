const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Исполняем штатные привязки r162. Подменяем только команды драйвера.
const source = fs.readFileSync(path.join(__dirname,
    '../app/static/vendor/three-0.162.0/build/three.module.min.js'), 'utf8');
function vendorFunction(name, next) {
    const start = source.indexOf('function ' + name + '(');
    const end = source.indexOf('function ' + next + '(', start);
    assert.ok(start >= 0 && end > start);
    return source.slice(start, end);
}

test('участки делят геометрию, но повторно используют каждый свою настройку входов GPU', async () => {
    const T = await import('../app/static/js/threeRuntime.js');
    let current, created = 0, pointers = 0;
    const deleted = new Set();
    const gl = {
        getParameter: () => 16, createVertexArray: () => ++created,
        bindVertexArray: vao => { current = vao; },
        deleteVertexArray(vao) { assert.ok(!deleted.has(vao)); deleted.add(vao); },
        bindBuffer() {}, enableVertexAttribArray() {}, disableVertexAttribArray() {},
        vertexAttribDivisor() {}, vertexAttribPointer() { pointers++; },
    };
    const createBindings = new Function('Pt','return ('+vendorFunction('Sa','ba')+')')(T.IntType);
    const state = createBindings(gl, {}, {get: attr => ({
        buffer: attr, type: 5126, bytesPerElement: 4,
    })}, {isWebGL2: true});
    const geom = new T.BoxGeometry(), mat = new T.MeshBasicMaterial();
    const meshes = [new T.InstancedMesh(geom, mat, 3), new T.InstancedMesh(geom, mat, 5)];
    for (const mesh of meshes) mesh.userData.cacheInstanceBindings = true;
    const program = {id: 1, getAttributes: () => ({
        position: {location: 0, locationSize: 1}, instanceMatrix: {location: 1, locationSize: 4},
    })};
    const draw = (mesh, shader = program) => { state.setup(mesh, mat, shader, geom, null); return current; };
    const [a,b] = meshes.map(mesh => draw(mesh));
    assert.notEqual(a,b);
    assert.equal(pointers,10);
    for (const mesh of meshes) { mesh.instanceMatrix.needsUpdate=true; draw(mesh); }
    assert.equal(pointers,10);
    meshes[0].instanceMatrix = meshes[0].instanceMatrix.clone();
    assert.equal(draw(meshes[0]),a);
    assert.equal(pointers,15,'замена атрибута обновляет привязку существующего VAO');
    const extra = { ...program, id: 2 };
    const second = draw(meshes[0],extra);
    state.releaseStatesOfProgram(extra);
    state.releaseInstanceStates(meshes[0]);
    assert.deepEqual(deleted,new Set([a,second]));
    assert.equal(draw(meshes[1]),b);
    mat.wireframe=true;
    const wire = draw(meshes[1]);
    assert.notEqual(wire,b);
    state.releaseStatesOfGeometry(geom);
    state.releaseInstanceStates(meshes[1]);
    assert.deepEqual(deleted,new Set([a,b,second,wire]));
    draw(meshes[0]);
    state.abandonBindings();
    state.releaseInstanceStates(meshes[0]);
    state.dispose();
    assert.equal(deleted.size,4,'после потери контекста старые дескрипторы не удаляются повторно');
});

test('короткий массив матриц переотправляется после правки на месте и при смене программы', () => {
    const set = new Function('ho','uo','po','return ('+vendorFunction('Ho','ko')+')')(
        value=>value,(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]),
        (a,b)=>{for(let i=0;i<b.length;i++)a[i]=b[i];});
    const calls=[];
    const gl={uniformMatrix4fv:(addr,_transpose,values)=>calls.push([addr,values[0]])};
    const a={size:1,addr:'a',cache:[]}, b={size:1,addr:'b',cache:[]};
    const values=new Float32Array(16);
    set.call(a,gl,values);set.call(a,gl,values);set.call(b,gl,values);
    values[0]=3;set.call(a,gl,values);
    assert.deepEqual(calls,[['a',0],['b',0],['a',3]]);
});
