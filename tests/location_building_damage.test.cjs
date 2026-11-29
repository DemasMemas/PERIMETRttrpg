const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const load=()=>import('data:text/javascript;base64,'+Buffer.from(fs.readFileSync(path.join(__dirname,'../app/static/js/locationBuildingDamage.js'),'utf8')).toString('base64'));
const {modules}=require('./location_furniture_fixture.cjs');
const pose={x:0,z:0,width:2,depth:2,axis:{x:1,z:0},normal:{x:0,z:1}};
test('Обломки закреплены только на уцелевшей стороне, соседние проёмы не образуют решётку',async()=>{
    const D=await load(),supports=[{...pose,x:0,z:-2}];
    const fragments=D.openingFracturePlan(pose,supports,'hole');
    assert.ok(fragments.length>=2);
    assert.ok(fragments.every(f=>f.z===-1&&f.angle===0&&f.length<=.60&&f.drop>0));
    assert.deepEqual(fragments,D.openingFracturePlan(pose,supports,'hole'));
    assert.deepEqual(D.openingFracturePlan(pose,[],'hole'),[]);
    assert.deepEqual(D.openingFracturePlan({...pose,x:2},supports,'hole'),[]);
    const rotated={...pose,x:10,z:10,axis:{x:0,z:-1},normal:{x:1,z:0}};
    assert.equal(D.openingFracturePlan(rotated,[{...rotated,x:8}], 'hole').length,fragments.length);
});
test('Рваный профиль остаётся в физических размерах стены и воспроизводится по seed',async()=>{
    const D=await load(),points=D.brokenWallOutline(2,.8,'wall');
    assert.deepEqual(points,D.brokenWallOutline(2,.8,'wall'));
    assert.notDeepEqual(points,D.brokenWallOutline(2,.8,'another'));
    assert.ok(points.every(([x,y])=>x>=-1&&x<=1&&y>=-.4&&y<=.4));
    const top=points.slice(2).map(p=>p[1]);assert.ok(new Set(top).size>4);
    assert.equal(Math.max(...top),.4);
    assert.equal(D.damagedWall({type:'wall',properties:{exterior_wall:true,dimensions:{height:.8},building_generation:{condition:'damaged'}}}),true);
    assert.equal(D.damagedWall({type:'wall',properties:{dimensions:{height:.8}}}),false);
    assert.equal(D.damagedOpening({type:'floor_opening',properties:{dimensions:{width:.9,depth:3.6},building_generation:{condition:'damaged'}}}),false);
});

test('Каждый кусок профнастила и бетона касается пола',async()=>{
    const D=await load(), T=await import('../app/static/vendor/three-0.162.0/build/three.module.min.js');
    const source=fs.readFileSync(path.join(__dirname,'../app/static/js/locationSimpleModels.js'),'utf8');
    const {createCorrugatedPanelGeometry}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
    for(const material of ['metal','masonry']) {
        const pile=D.createCollapseDebris(T,{width:1.55,depth:.85,height:.4},new T.MeshStandardMaterial(),
            {material,seed:'grounded'},createCorrugatedPanelGeometry);
        assert.ok(pile.children.length>=3);
        for(const piece of pile.children) {
            piece.geometry.computeBoundingBox();
            assert.ok(Math.abs(piece.position.y+piece.geometry.boundingBox.min.y)<1e-6);
            assert.ok(piece.geometry.boundingBox.max.y>.012);
        }
    }
});
test('Обломки стен, пола и крыши опираются на уцелевшие перекрытия',async()=>{
    const {H,A}=await modules(),options={minX:2,minZ:2,width:14,depth:14,storeys:3,
        roofType:'gable',buildingId:'damage',seed:'damage',wealth:'ordinary'};
    for(const condition of ['intact','worn','damaged','ruins']){
        const plan=H.planBuildingShell({...options,condition});assert.equal(plan.error,undefined);
        assert.ok(plan.objects.filter(o=>o.type==='window').every(o=>typeof o.properties.has_glass==='boolean'));
        const debris=plan.objects.filter(o=>o.properties.structural_debris);
        if (['intact','worn'].includes(condition)) {
            assert.equal(debris.length,0);
            assert.equal(plan.objects.filter(o => o.type==='floor_opening').length,0);
            assert.equal(plan.objects.filter(o => o.type==='roof').length,
                H.planBuildingShell(options).objects.filter(o => o.type==='roof').length);
            continue;
        }
        assert.ok(debris.length>0&&debris.length<=48);
        for (const type of ['wall','floor','roof']) assert.ok(debris.some(o=>o.properties.structural_debris.source===type),type);
        assert.ok(debris.some(o=>o.properties.structural_debris.source==='floor'
            && o.properties.level===o.properties.structural_debris.source_level));
        if (condition==='damaged') assert.ok(plan.objects.some(o=>o.properties.roof_section?.fragment));
        for(const o of debris){
            assert.equal(o.type,'household_rubble');assert.equal(o.properties.passable,true);
            assert.equal(o.properties.cover_enabled,false);assert.equal(o.properties.blocks_vision,false);
            const p=A.structurePose(o),level=A.structureLevel(o),source=o.properties.structural_debris;
            assert.equal(source.profile,'collapse');
            assert.ok(!/megascans|fab|low/i.test(o.name));
            if (source.source==='roof') assert.equal(source.material,'metal');
            assert.ok(level<=source.source_level);
            const distance=Math.hypot(p.x-source.source_x,p.z-source.source_z);
            if (source.source==='wall') assert.ok(distance<.92);
            else if (source.source==='roof' || level<source.source_level) assert.ok(distance<1e-8);
            else assert.ok(distance>1 && distance<1.5);
            const supported=plan.objects.filter(f=>f.type==='floor'&&A.structureLevel(f)===level).some(f=>{
                const q=A.floorVisualPose(f,plan.objects),dx=p.x-q.x,dz=p.z-q.z;
                return A.floorSlabParts(f,plan.objects).some(r=>A.floorPartContains(r,dx,dz));
            });assert.ok(supported,'Завал не висит над проёмом');
        }
        assert.ok(plan.objects.filter(o=>o.type==='floor').every(o=>o.properties.surface_state!=='chipped'));
        assert.deepEqual(plan,H.planBuildingShell({...options,condition}));
        for (const opening of plan.objects.filter(o=>o.properties.follows_slab_breach)) {
            const p = A.structurePose(opening);
            const floor = plan.objects.find(o=>o.type==='floor' && o.properties.level===opening.properties.level
                && o.properties.surface_state==='breached' && A.structurePose(o).x===p.x && A.structurePose(o).z===p.z);
            assert.ok(floor, 'Спуск расположен в центре рваного пролома');
            const parts = A.floorSlabParts(floor,plan.objects);
            assert.ok(parts.some(r=>A.floorPartContains(r,.92,0)) && !parts.some(r=>A.floorPartContains(r,0,0)));
        }
    }
});

test('Стены, перегородки, полы и крыша принимают раздельные материалы',async()=>{
    const {H,I}=await modules();
    const materials={wall:'megascans_concrete_industrial',partition:'megascans_worn_wooden_planks',
        floor:'megascans_concrete_floor',roof:'megascans_corrugated_metal'};
    const plan=H.planBuildingShell({minX:2,minZ:2,width:12,depth:12,storeys:2,roofType:'gable',
        buildingId:'finishes',condition:'worn',materials});
    const layout=I.planBuildingInterior(plan.objects,{buildingId:'finishes',level:0});
    assert.ok(layout.objects.some(o=>o.type==='wall'));
    for(const o of [...plan.objects,...layout.objects]) {
        const type = o.properties.stairwell || o.type==='wall' && o.properties.layout_generation ? 'partition' : o.type;
        if (!materials[type]) continue;
        assert.equal(o.properties.surface_material,materials[type]);
        assert.equal(o.properties.surface_state,'worn');
    }
});

test('генератор сохраняет опору под перегородкой, а свободные проломы имеют разные контуры',async()=>{
    const {A}=await modules();
    const slab=x=>({type:'floor',tile_x:x,tile_y:6,properties:{
        building_id:'test',level:1,building_generation:{version:1},surface_state:'breached',
        surface_breach_variant:4,dimensions:{width:2,depth:2,height:.12},
    }});
    const opening=x=>({type:'floor_opening',tile_x:x,tile_y:6,properties:{building_id:'test',level:1,follows_slab_breach:true}});
    const under=slab(6),separate=slab(10);
    const wall={type:'wall',tile_x:6,tile_y:6,properties:{building_id:'test',level:1,dimensions:{width:4,depth:.2,height:2.4}}};
    const saved=A.protectGeneratedFloorSupports([under,separate,opening(6),opening(10),wall]);
    assert.ok(!A.surfaceHasBreach(under));
    assert.ok(A.surfaceHasBreach(separate));
    assert.deepEqual(saved.filter(o=>o.type==='floor_opening').map(o=>o.tile_x),[10]);
    assert.equal(new Set([0,4,8,12].map(id=>JSON.stringify(A.slabBreachOutline(2,2,id)))).size,4);
});

test('Частично разрушенные перегородки старых планировок получают сколы, целые стены и перемычки сохраняются',async()=>{
    const {damagedWall}=await load();
    const wall=(condition,height)=>({type:'wall',properties:{visual_asset:'inner_wall',dimensions:{height},layout_generation:{version:1,condition,seed:'old'}}});
    for(const condition of ['damaged','ruins']){
        for(const height of [.5,1.2,1.49,2.3])assert.equal(damagedWall(wall(condition,height)),true);
        assert.equal(damagedWall(wall(condition,2.4)),false);
        assert.equal(damagedWall({...wall(condition,.9),properties:{...wall(condition,.9).properties,roof_wall:{}}}),false);
    }
    for(const condition of ['intact','worn'])assert.equal(damagedWall(wall(condition,1.2)),false);
    const {H,I}=await modules(),shell=H.planBuildingShell({minX:2,minZ:2,width:16,depth:16,storeys:1,buildingId:'b',seed:'partitions',condition:'intact'});
    let partial=0;
    for(let seed=0;seed<8;seed++){
        const plan=I.planBuildingInterior(shell.objects,{buildingId:'b',level:0,condition:'ruins',seed:String(seed)});
        assert.equal(plan.error,undefined);
        for(const o of plan.objects.filter(o=>o.type==='wall')){
            if(o.properties.dimensions.height<2.4){partial++;assert.equal(o.properties.structural_damage.version,1);assert.ok(o.properties.structural_damage.seed);}
            else assert.equal(o.properties.structural_damage,undefined);
        }
    }
    assert.ok(partial>0);
});
