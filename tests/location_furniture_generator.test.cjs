const {test}=require('node:test'),assert=require('node:assert/strict');
const {modules,fixture}=require('./location_furniture_fixture.cjs');

test('Гостиная, кухня, спальня и санузел имеют отдельные входы из прихожей',async()=>{
    const {H,I,A}=await modules();
    for(const [width,depth,seed] of [[12,16,'corridor'],[14,12,4],[12,16,24]]) {
        const shell=H.planBuildingShell({minX:0,minZ:0,width,depth,storeys:1,seed,buildingId:'b',roofType:'gable'});
        const plan=I.planBuildingInterior(shell.objects,{buildingId:'b',seed,adjustGeneratedWindows:true});
        assert.deepEqual(plan.rooms.map(r=>r.name).sort(),['Гостиная','Кухня','Прихожая и коридор','Санузел','Спальня'].sort());
        const roomByCell=new Map(plan.rooms.flatMap(r=>r.cells.map(c=>[`${c.x}:${c.z}`,r.name])));
        const links=plan.objects.filter(o=>o.type==='door').map(o=>{
            const p=A.structurePose(o);
            return [-1,1].map(s=>roomByCell.get(`${Math.floor(p.x+s*.45*p.normal.x)}:${Math.floor(p.z+s*.45*p.normal.z)}`));
        });
        for(const room of ['Гостиная','Кухня','Спальня','Санузел'])assert.ok(links.some(pair=>pair.includes(room)&&pair.includes('Прихожая и коридор')),room);
        assert.equal(links.filter(pair=>pair.includes('Санузел')).length,1);
        if(seed===4)assert.ok(links.some(pair=>pair.includes('Кухня')&&pair.includes('Спальня')));
        if(seed===24)assert.ok(plan.objects.some(o=>o.type==='door'&&o.properties.has_door===false));
    }
});

test('Два подъезда, одинаковые стены квартир и окна по одним осям на трёх этажах',async()=>{
    const {H,I,A,F}=await modules(),buildingId='block',storeys=3;
    const options={minX:2,minZ:3,width:16,depth:16,storeys,buildingId,buildingType:'apartments',roofType:'flat',seed:'apartments'};
    const shell=H.planBuildingShell(options);
    assert.equal(shell.error,undefined);
    assert.equal(shell.objects.filter(o=>o.name==='Вход в подъезд').length,2);
    const wallLayout=[],windows=[],all=[...shell.objects];
    for(let level=0;level<storeys;level++) {
        const plan=I.planBuildingInterior(all,{buildingId,level,adjustGeneratedWindows:true});
        assert.equal(plan.error,undefined);
        assert.equal(plan.conflictingWindows.length,0);
        assert.equal(plan.objects.filter(o=>o.name.startsWith('Квартира №')).length,4);
        wallLayout.push(plan.objects.filter(o=>o.type==='wall').map(o=>A.structurePose(o)));
        windows.push(shell.objects.filter(o=>o.type==='window'&&A.structureLevel(o)===level).map(o=>A.structurePose(o)));
        all.push(...plan.objects);
        assert.equal(shell.objects.filter(o=>o.type==='stairs'&&A.structureLevel(o)===level).length,level<storeys-1?2:0);
    }
    assert.deepEqual(wallLayout[0],wallLayout[1]);assert.deepEqual(wallLayout[1],wallLayout[2]);
    assert.deepEqual(windows[0],windows[1]);assert.deepEqual(windows[1],windows[2]);
    const furniture=F.planBuildingFurniture(all,{buildingId,scope:'building',seed:options.seed});
    const props=level=>furniture.objects.filter(o=>A.structureLevel(o)===level).map(o=>[o.type,o.tile_x,o.tile_y]);
    assert.ok(props(0).length>0&&props(1).length>0&&props(2).length>0);
    assert.notDeepEqual(props(0),props(1));assert.notDeepEqual(props(1),props(2));
});

test('в ветхих квартирах сохраняется кухонное оборудование и место подключения сантехники',async()=>{
    const {A}=await modules();
    const {source,rooms,plan}=await fixture({shellOptions:{width:20,depth:14,storeys:2,basements:0,
        condition:'worn',buildingType:'apartments',roofType:'flat'}});
    const wallSpans=source.filter(o=>o.type==='wall').map(o=>{
        const level=A.structureLevel(o);
        return {level,...A.wallVisualPlan(o,source.filter(peer=>A.structureLevel(peer)===level))};
    });
    for(const fixture of plan.objects.filter(o=>['household_sink','household_washbasin'].includes(o.type))) {
        const sink=A.structurePose(fixture);
        assert.ok(wallSpans.some(({level,pose,spans})=>{
            if(level!==A.structureLevel(fixture))return false;
            const facing=pose.normal.x*sink.normal.x+pose.normal.z*sink.normal.z;
            if(Math.abs(facing)<.99)return false;
            const dx=sink.x-pose.x,dz=sink.z-pose.z;
            const gap=(dx*pose.normal.x+dz*pose.normal.z)*facing-(sink.depth+pose.depth)/2;
            const along=dx*pose.axis.x+dz*pose.axis.z;
            return gap>=0&&gap<.025&&spans.some(span=>span.bottom<.25&&span.top>=sink.height
                &&along-sink.width/2>=span.start&&along+sink.width/2<=span.end);
        }),`${fixture.type} · ${fixture.properties.furniture_generation.room_id}`);
    }
    for(const room of rooms.filter(r=>/Кухня|с кухней|Санузел/.test(r.name))) {
        const equipment=plan.objects.filter(o=>o.properties.furniture_generation.room_id===room.id);
        const has=type=>equipment.some(o=>o.type===`household_${type}`);
        if(!room.name.endsWith('Санузел')) {
            for(const item of ['cooker','refrigerator','sink'])assert.ok(has(item),`${room.id}: ${item}`);
        } else {
            assert.ok(has('toilet'), room.id);
            assert.ok(has('washbasin')||equipment.some(o=>o.name==='Трубы под раковину'),room.id);
            assert.ok(has('bathtub')||has('shower')||equipment.some(o=>o.name==='Трубы под ванну'),room.id);
        }
    }
    assert.ok(plan.objects.some(o=>o.type==='household_cooker'&&o.properties.wall_gas_connection));
    for(const type of ['household_kitchen_wall_cabinet','household_bath_mat','household_dropped_towel']) {
        assert.ok(plan.objects.some(o=>o.type===type),type);
    }
});

test('Мебель падает при генерации руин, а пролом не служит опорой для постера',async()=>{
    const {H,I,F,A}=await modules();
    let hasFallen=false;
    for(const seed of [0,4,7,17]) {
        const shell=H.planBuildingShell({minX:2,minZ:2,width:14,depth:16,seed,buildingId:'b',roofType:'gable',condition:'ruins'});
        const layout=I.planBuildingInterior(shell.objects,{buildingId:'b',seed,adjustGeneratedWindows:true});
        const source=[...shell.objects,...layout.objects],plan=F.planBuildingFurniture(source,{buildingId:'b',scope:'building',seed});
        const fallen=plan.objects.filter(o=>o.properties.tilt_x||o.properties.tilt_z);
        if(fallen.length)hasFallen=true;
        for(const o of fallen) {
            const p=A.structurePose(o),size=A.tiltedStructureSize(p,o.properties.tilt_x,o.properties.tilt_z);
            const room=plan.rooms.find(r=>r.id===o.properties.furniture_generation.room_id);
            assert.ok(F.furnitureFootprint({...p,...size}).every(c=>room.cells.some(r=>r.x===c.x&&r.z===c.z)));
        }
    }
    assert.ok(hasFallen);
    const wall={type:'wall',tile_x:0,tile_y:0,properties:{dimensions:{width:3,depth:.2,height:2.4}}};
    const poster={type:'poster',tile_x:0,tile_y:0,properties:{offset_z:.14,elevation:1,dimensions:{width:.5,depth:.03,height:.6}}};
    assert.ok(F.hasFurnitureSupport([wall],poster));
    wall.properties.surface_state='breached';
    assert.ok(!F.hasFurnitureSupport([wall],poster));
});

test('Гидравлическая тележка подходит складу, а жилые кладовые получают бытовую мебель',async()=>{
    const {F}=await modules();
    const makeFloor=buildingType=>({type:'floor',tile_x:10,tile_y:7,properties:{building_id:'b',level:-1,
        offset_x:-.5,offset_z:-.5,dimensions:{width:18,depth:10,height:.12},
        layout_generation:{buildingType,wealth:'rich'},
        layout_rooms:Array.from({length:3},(_,i)=>({id:`store-${i}`,name:'Кладовая',
            cells:Array.from({length:60},(_,j)=>({x:1+i*6+j%6,z:2+Math.floor(j/6)}))}))}});
    const generate=(type,seed)=>F.planBuildingFurniture([makeFloor(type)],{buildingId:'b',scope:'building',seed});
    let industrialCart=false;
    for (const seed of ['0','1','2','3']) {
        const residential=generate('residential',seed);
        assert.ok(residential.objects.some(o=>o.type==='household_storage_rack'));
        assert.ok(residential.objects.every(o=>!['household_pallet_jack','household_pallet'].includes(o.type)));
        const warehouse=generate('warehouse',seed);
        const carts=warehouse.objects.filter(o=>o.type==='household_pallet_jack');
        assert.ok(carts.length<=1);
        industrialCart ||= carts.length===1;
    }
    assert.ok(industrialCart);
});

test('catalog furniture uses saved BLD-04 rooms without touching architecture, across shapes and damage',async()=>{
    const {F,C,A}=await modules();
    for(const shape of ['rectangle','L','U','C','T','cross','compound'])for(const condition of ['intact','worn','damaged','ruins']){
        const {source,rooms,plan}=await fixture({shellOptions:{shape,condition,wealth:'rich'}});
        const before=JSON.stringify(source);
        assert.equal(plan.error,undefined,`${shape}/${condition}`);
        assert.deepEqual(plan,F.planBuildingFurniture(source,{buildingId:'b',scope:'building',seed:'furniture'}));
        assert.equal(JSON.stringify(source),before);
        assert.ok(plan.objects.length<=256);
        for(const o of plan.objects){
            assert.ok(C.findLocationAsset(o.type));
            assert.ok(!['floor','wall','door','stairs','ladder','hatch','floor_opening'].includes(o.type));
            assert.ok(F.isUnchangedFurniture(o));
            const room=rooms.find(r=>r.id===o.properties.furniture_generation.room_id&&r.level===o.properties.level);
            assert.ok(room);
            const keys=new Set(room.cells.map(c=>`${c.x}:${c.z}`));
            assert.ok(F.furnitureFootprint(A.structurePose(o)).every(c=>keys.has(`${c.x}:${c.z}`)));
        }
        if(condition==='intact')assert.ok(plan.objects.length>0,shape);
    }
});

test('room, floor and building replacement preserve manual, moved and filled objects',async()=>{
    const {F}=await modules();
    const {source,plan}=await fixture();
    assert.ok(plan.objects.length>=3);
    const generated=plan.objects.map((o,i)=>({...o,id:10000+i,revision:1}));
    const moved=JSON.parse(JSON.stringify(generated[0]));moved.properties.offset_x+=.2;
    const filled=JSON.parse(JSON.stringify(generated[1]));filled.properties.contents=[{id:'loot',name:'Keepsake'}];
    const manual={...JSON.parse(JSON.stringify(generated[2])),id:20000};delete manual.properties.furniture_generation;
    const scene=[...source,moved,filled,...generated.slice(2),manual];
    const room=generated[2].properties.furniture_generation.room_id,level=generated[2].properties.level;
    const next=F.planBuildingFurniture(scene,{buildingId:'b',scope:'room',roomId:room,level,seed:'another'});
    assert.equal(next.error,undefined);
    assert.ok(!next.replacedIds.includes(moved.id)&&!next.replacedIds.includes(filled.id)&&!next.replacedIds.includes(manual.id));
    assert.ok(next.replacedIds.every(id=>generated.some(o=>o.id===id&&o.properties.level===level&&o.properties.furniture_generation.room_id===room)));
    const empty=F.planBuildingFurniture(scene,{buildingId:'b',scope:'floor',level,empty:true});
    assert.deepEqual(empty.objects,[]);
    assert.ok(empty.replacedIds.every(id=>scene.find(o=>o.id===id).properties.level===level));
    assert.ok(!empty.replacedIds.includes(manual.id));
    assert.ok(!F.planBuildingFurniture(scene,{buildingId:'b',scope:'building',empty:true}).replacedIds.includes(filled.id));
});

test('purpose, wealth, damage and empty shells are independent furniture inputs',async()=>{
    const {F}=await modules();
    const {source,rooms}=await fixture({noLayout:true,shellOptions:{width:16,depth:16,storeys:1,basements:0}});
    const room=rooms[0];
    const plan=opts=>F.planBuildingFurniture(source,{buildingId:'b',scope:'room',roomId:room.id,level:0,seed:'quality',...opts});
    assert.ok(plan({wealth:'rich'}).objects.length>plan({wealth:'poor'}).objects.length);
    assert.ok(plan({condition:'ruins'}).objects.length<plan({condition:'intact'}).objects.length);
    const bedroom=plan({role:'bedroom',wealth:'rich'});
    assert.ok(bedroom.objects.some(o=>o.type==='household_bed_double'));
    assert.ok(plan({role:'kitchen'}).objects.some(o=>o.type==='household_cooker'));
    assert.ok(plan({role:'bathroom'}).objects.some(o=>o.type==='household_toilet'));
    assert.deepEqual(plan({empty:true}).objects,[]);
    assert.ok(plan({scope:'room',roomId:'missing'}).error);
});

test('rotated floors, hatch clearances and floor height use real support rather than terrain alone',async()=>{
    const {F,A}=await modules();
    const floor={id:1,revision:1,type:'floor',name:'Raised floor',tile_x:8,tile_y:8,
        properties:{building_id:'b',level:-1,rotation:.37,elevation:.4,dimensions:{width:12,depth:10,height:.12}}};
    const hatch={id:2,revision:1,type:'hatch',name:'Hatch',tile_x:8,tile_y:8,
        properties:{building_id:'b',level:-1,dimensions:{width:1,depth:1,height:.08}}};
    const groundHeight=(x,z)=>x===8&&z===8?2:1;
    const plan=F.planBuildingFurniture([floor,hatch],{buildingId:'b',scope:'floor',level:-1,wealth:'rich',groundHeight});
    assert.ok(plan.objects.length>0);
    const p=A.structurePose(floor);
    for(const o of plan.objects){
        if(!o.properties.passable)assert.ok(Math.abs(groundHeight(o.tile_x,o.tile_y)+o.properties.elevation-2.435)<.0001);
        else assert.ok(groundHeight(o.tile_x,o.tile_y)+o.properties.elevation>=2.435);
        const pose=A.structurePose(o);
        for(const x of [-pose.width/2,pose.width/2])for(const z of [-pose.depth/2,pose.depth/2]){
            const dx=pose.x+x*pose.axis.x+z*pose.normal.x-p.x,dz=pose.z+x*pose.axis.z+z*pose.normal.z-p.z;
            assert.ok(Math.abs(dx*p.axis.x+dz*p.axis.z)<=p.width/2+.0001);
            assert.ok(Math.abs(dx*p.normal.x+dz*p.normal.z)<=p.depth/2+.0001);
        }
        assert.ok(!F.furnitureFootprint(pose).some(c=>c.x===8&&c.z===8));
    }
});
