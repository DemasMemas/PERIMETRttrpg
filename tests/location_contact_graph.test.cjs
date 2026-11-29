const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

async function setup() {
    const THREE = await import('../app/static/js/threeRuntime.js');
    const source = fs.readFileSync(path.join(__dirname,'../app/static/js/locationContactShadowGraph.js'),'utf8');
    const {installContactShadowMaskGraph} = await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
    const scene = new THREE.Scene();scene.matrixWorldAutoUpdate=false;
    const camera = new THREE.PerspectiveCamera(60,1,.1,100);camera.position.z=10;camera.updateMatrixWorld();
    const snapshots=[];
    const material = (transparent=false,depthWrite=true) => new THREE.MeshStandardMaterial({transparent,depthWrite,opacity:transparent?.4:1});
    const addMesh = (parent,name,transparent=false,depthWrite=true) => {
        const mesh=new THREE.Mesh(new THREE.BoxGeometry(),material(transparent,depthWrite));
        mesh.name=name;parent.add(mesh);return mesh;
    };
    const opaque=addMesh(scene,'ordinary opaque');
    const group=new THREE.Group();group.name='group';group.renderOrder=4;scene.add(group);
    const glass=addMesh(group,'depth glass',true,true);glass.renderOrder=3;
    const smoke=addMesh(group,'no-depth smoke',true,false);
    const ignored=addMesh(group,'treat as opaque',true,false);ignored.userData.treatAsOpaque=true;
    const exempt=addMesh(group,'cannot receive AO');exempt.userData.cannotReceiveAO=true;
    const opaqueParent=addMesh(scene,'opaque parent');
    const hiddenByOpaque=addMesh(opaqueParent,'transparent under opaque',true,true);
    const hiddenGroup=new THREE.Group();hiddenGroup.name='hidden ancestor';hiddenGroup.visible=false;scene.add(hiddenGroup);
    addMesh(hiddenGroup,'FOV hidden glass',true,true);
    const offLayer=addMesh(scene,'other layer glass',true,false);offLayer.layers.set(2);
    const layered=new THREE.Group();layered.name='other layer group';layered.layers.set(2);layered.renderOrder=99;scene.add(layered);
    addMesh(layered,'default-layer child',true,true);
    const groupWithLight=new THREE.Group();groupWithLight.name='lights';groupWithLight.renderOrder=8;scene.add(groupWithLight);
    const light=new THREE.PointLight();light.name='visible light';groupWithLight.add(light);
    const offLayerLight=new THREE.DirectionalLight();offLayerLight.name='other layer light';offLayerLight.layers.set(2);scene.add(offLayerLight);
    const hiddenLight=new THREE.PointLight();hiddenLight.name='FOV hidden light';hiddenGroup.add(hiddenLight);
    const rain=new THREE.LineSegments(new THREE.BufferGeometry(),new THREE.LineBasicMaterial({transparent:true,depthWrite:false}));
    rain.name='rain lines';group.add(rain);
    const sprite=new THREE.Sprite(new THREE.SpriteMaterial({transparent:true,depthWrite:false}));sprite.name='sprite';group.add(sprite);
    const points=new THREE.Points(new THREE.BufferGeometry(),new THREE.PointsMaterial({transparent:true,depthWrite:false}));points.name='points';group.add(points);
    const grouped=addMesh(group,'array material');
    grouped.material=[material(true,false),material(true,true)];grouped.userData.cannotReceiveAO=true;
    grouped.geometry.clearGroups();grouped.geometry.addGroup(0,3,1);grouped.geometry.addGroup(3,3,0);
    const empty=new THREE.Group();empty.name='empty edge group';scene.add(empty);
    scene.updateMatrixWorld(true);

    function renderSet(root) {
        const meshes=[],lights=[];
        function visit(node,groupOrder=0) {
            if(!node.visible)return;
            if(node.layers.test(camera.layers)) {
                if(node.isGroup)groupOrder=node.renderOrder;
                else if(node.isLight)lights.push(node.name);
                else if(node.material) {
                    if(Array.isArray(node.material)) {
                        for(const part of node.geometry.groups)if(node.material[part.materialIndex]?.visible)
                            meshes.push([node.name,groupOrder,node.renderOrder,part.materialIndex,node.parent?.name]);
                    } else if(node.material.visible)meshes.push([node.name,groupOrder,node.renderOrder,null,node.parent?.name]);
                }
            }
            for(const child of node.children)visit(child,groupOrder);
        }
        visit(root);return {meshes,lights};
    }
    const renderer={shadowMap:{enabled:true,autoUpdate:true,needsUpdate:false},render(scene,bit){
        snapshots.push({bit,...renderSet(scene)});
        this.onRender?.(scene,bit);
    }};
    const pass={scene,renderTransparency(renderer){
        const nodes=[],masks=[];
        this.scene.traverseVisible(node=>{
            if(!node.material)return;
            const transparent=node.material.transparent&&!node.userData.treatAsOpaque;
            nodes.push(node);masks.push(((transparent&&!node.material.depthWrite)||node.userData.cannotReceiveAO?1:0)
                |(transparent&&node.material.depthWrite?2:0));
        });
        try {
            for(const bit of [1,2]) {
                for(let i=0;i<nodes.length;i++)nodes[i].visible=Boolean(masks[i]&bit);
                renderer.render(this.scene,bit);
            }
        } finally {for(const node of nodes)node.visible=true;}
        return 'masks rendered';
    }};
    const refs=new Map();
    scene.traverse(node=>refs.set(node,{children:node.children,parent:node.parent,matrix:node.matrixWorld.clone(),visible:node.visible,material:node.material}));
    function assertRestored() {
        for(const [node,before]of refs){
            assert.equal(node.children,before.children,node.name+' children array');
            assert.equal(node.parent,before.parent,node.name+' parent');
            assert.ok(node.matrixWorld.equals(before.matrix),node.name+' matrix');
            assert.equal(node.visible,before.visible,node.name+' visibility');
            assert.equal(node.material,before.material,node.name+' material');
        }
    }
    return {THREE,scene,camera,renderer,pass,snapshots,installContactShadowMaskGraph,assertRestored,
        opaque,group,glass,smoke,ignored,exempt,hiddenByOpaque,hiddenGroup,light,empty};
}

test('сокращённый граф сохраняет набор и порядок масок, света, слои и иерархию vendor',async()=>{
    const state=await setup();
    const {scene,renderer,pass,snapshots,installContactShadowMaskGraph,assertRestored}=state;
    pass.renderTransparency(renderer);
    const expected=snapshots.splice(0);
    const originalChildren=scene.children;
    const release=installContactShadowMaskGraph(pass);
    renderer.onRender=()=>{
        assert.notEqual(scene.children,originalChildren);
        assert.equal(renderer.shadowMap.enabled,true);
        assert.equal(renderer.shadowMap.autoUpdate,false);
        assert.equal(renderer.shadowMap.needsUpdate,false);
    };
    assert.equal(pass.renderTransparency(renderer),'masks rendered');
    assert.deepEqual(snapshots,expected);
    assert.ok(expected[0].meshes.some(item=>item[0]==='rain lines'));
    assert.ok(expected[0].meshes.some(item=>item[0]==='sprite'));
    assert.ok(expected[0].meshes.some(item=>item[0]==='points'));
    assert.ok(expected[0].meshes.some(item=>item[0]==='cannot receive AO'));
    assert.ok(expected[0].meshes.some(item=>item[0]==='array material'&&item[3]===1));
    assert.ok(expected.every(frame=>frame.meshes.every(item=>item[0]!=='transparent under opaque')));
    assert.deepEqual(expected[0].lights,['visible light']);
    assertRestored();assert.equal(renderer.shadowMap.autoUpdate,true);assert.equal(renderer.shadowMap.needsUpdate,false);
    release();
});

test('children-буферы переиспользуются и после прохода не удерживают дочерние объекты',async()=>{
    const {scene,renderer,pass,installContactShadowMaskGraph,assertRestored}=await setup();
    const release=installContactShadowMaskGraph(pass);
    const seen=[];
    renderer.onRender=()=>seen.push(scene.children);
    pass.renderTransparency(renderer);
    const first=seen[0];assert.equal(first.length,0);
    pass.renderTransparency(renderer);
    assert.equal(seen[2],first,'тот же буфер следующего кадра');
    assert.equal(first.length,0,'после finally в буфере нет ссылок на детей');
    assertRestored();release();release();
});

test('маска берёт прозрачные детали из цветного прохода и сохраняет исключения AO и свет', async () => {
    const {renderer,pass,glass,smoke,exempt,snapshots,installContactShadowMaskGraph,assertRestored}=await setup();
    const transparent = [{object: smoke}];
    const transmissive = [{object: glass}];
    const release = installContactShadowMaskGraph(pass, () => ({transparent,transmissive}));
    renderer.onRender = () => { transparent.length = 0; transmissive.length = 0; };
    pass.renderTransparency(renderer);
    assert.ok(snapshots[0].meshes.some(([name]) => name === smoke.name));
    assert.ok(snapshots[0].meshes.some(([name]) => name === exempt.name));
    assert.ok(snapshots[1].meshes.some(([name]) => name === glass.name));
    assert.ok(snapshots.every(frame => frame.meshes.every(([name]) => name !== 'sprite')));
    assert.deepEqual(snapshots[0].lights, ['visible light']);
    assertRestored();
    release();
});

test('маски используют видимые источники света и исключения AO из цветового прохода', async () => {
    const {scene,renderer,pass,glass,smoke,exempt,light,snapshots,
        installContactShadowMaskGraph,assertRestored} = await setup();
    const lights = [light];
    const list = {opaque:[{object:exempt}],transparent:[{object:smoke},{object:glass}],transmissive:[]};
    const release = installContactShadowMaskGraph(pass,() => list,() => lights);
    const inputTraversal = scene.traverseVisible;
    let traversals = 0;
    scene.traverseVisible = function (visit) {
        traversals++;
        return inputTraversal.call(this,visit);
    };
    renderer.onRender = () => {
        lights.length = 0;
        list.opaque.length = list.transparent.length = 0;
    };
    try {
        pass.renderTransparency(renderer);
        assert.equal(traversals,1,'обход выполняет только проход N8AO');
        assert.ok(snapshots[0].meshes.some(([name]) => name === exempt.name));
        assert.ok(snapshots[1].meshes.some(([name]) => name === glass.name));
        assert.deepEqual(snapshots.map(frame => frame.lights),[['visible light'],['visible light']]);
        assertRestored();
    } finally {
        scene.traverseVisible = inputTraversal;
        release();
    }
});

test('исключение восстанавливает граф и сохраняет новый запрос обновления тени',async()=>{
    const {renderer,pass,installContactShadowMaskGraph,assertRestored}=await setup();
    const original=pass.renderTransparency,release=installContactShadowMaskGraph(pass);
    renderer.onRender=()=>{renderer.shadowMap.needsUpdate=true;throw Error('mask failed');};
    assert.throws(()=>pass.renderTransparency(renderer),/mask failed/);
    assertRestored();
    assert.equal(renderer.shadowMap.autoUpdate,true);assert.equal(renderer.shadowMap.needsUpdate,true);
    assert.equal(renderer.shadowMap.enabled,true);
    release();assert.equal(pass.renderTransparency,original);
});

test('неподготовленные матрицы, overrideMaterial и грязная тень идут обычным путём',async()=>{
    for(const mode of ['matrices','override','shadow']) {
        const {THREE,scene,renderer,pass,installContactShadowMaskGraph,assertRestored}=await setup();
        const originalChildren=scene.children;
        if(mode==='matrices')scene.matrixWorldAutoUpdate=true;
        if(mode==='override')scene.overrideMaterial=new THREE.MeshBasicMaterial();
        if(mode==='shadow')renderer.shadowMap.needsUpdate=true;
        const release=installContactShadowMaskGraph(pass);
        renderer.onRender=()=>{
            assert.equal(scene.children,originalChildren);
            assert.equal(renderer.shadowMap.autoUpdate,true);
            assert.equal(renderer.shadowMap.needsUpdate,mode==='shadow');
        };
        pass.renderTransparency(renderer);assertRestored();release();scene.overrideMaterial?.dispose();
    }
});

test('пустая маска убирает непрозрачные ветки, но возвращает все исходные ссылки',async()=>{
    const {THREE,installContactShadowMaskGraph}=await setup();
    const scene=new THREE.Scene();scene.matrixWorldAutoUpdate=false;
    const box=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshBasicMaterial());scene.add(box);
    const children=scene.children;
    const pass={scene,renderTransparency(){assert.equal(this.scene.children.length,0);}};
    const release=installContactShadowMaskGraph(pass);
    pass.renderTransparency({shadowMap:{enabled:false,autoUpdate:false,needsUpdate:false}});
    assert.equal(scene.children,children);assert.equal(box.parent,scene);assert.equal(box.visible,true);
    release();box.geometry.dispose();box.material.dispose();
});
