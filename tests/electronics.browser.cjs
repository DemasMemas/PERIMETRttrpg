// Электроника в Припяти: отдельная БД, настоящий интерфейс и игровой ход времени.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {loadFixture,waitForDocument}=require('./durable_reload.browser.cjs');
module.exports=async({page,request,token,lobby,base,connect,debugPort,safeSession})=>{
    assert.equal(process.env.VTT_SAFE_SCENARIO,'electronics');assert.ok(safeSession.verified);
    const api=`/lobbies/${lobby.id}`,{fixture}=loadFixture();
    const location=await request(api+'/locations',{...fixture,objects:undefined,world_tile_x:7,world_tile_z:8},token),loc=api+'/locations/'+location.id;
    await request(loc+'/objects/batch',{objects:fixture.objects},token);
    const actor=await request(api+'/characters',{name:'Проверка электроники',data:{
        features:{specialTraits:[{name:'Программист'}]},skills:{other:{engineering:{base:100}}},inventory:{pockets:[{
        id:'dynamo-device',name:'КПК',category:'misc',quantity:1,pdaState:{on:false,charge_percent:50}},
        {name:'Электронные материалы',category:'crafting_material',quantity:1},
        {name:'Паяльные инструменты 50/50',category:'tool',quantity:1,uses:2,maxUses:50}],backpack:[]},health:{current:700,max:700,effects:[]}}},token);
    const craft='/lobbies/characters/'+actor.id+'/crafting';
    const started=await request(craft,{operation:'install_pda_modification',operation_id:'dynamo-install',character_revision:actor.data._revision,
        target_path:['inventory','pockets',0],item_id:'dynamo-device',rule_id:'pda-b7',tool_path:['inventory','pockets',2]},token);
    const installClock=await request(api,null,token,'GET'),ready=installClock.game_day*1440+installClock.game_time_minutes+60;
    await request(api+'/time',{game_day:Math.floor(ready/1440),game_time_minutes:ready%1440},token,'PATCH');
    const beforeFinish=await request('/lobbies/characters/'+actor.id,null,token,'GET');
    const installed=await request(craft,{operation:'finish',operation_id:'dynamo-finish',character_revision:beforeFinish.data._revision,
        job_id:started.result.id,chosen_loss:[]},token);assert.ok(installed.result.success);
    const spawned=await request(loc+'/spawn_character',{character_id:actor.id,tile_x:41,tile_y:48},token);
    const href=base+api+'/page?location='+location.id,epoch=await page.evaluate('performance.timeOrigin');
    await page.call('Page.navigate',{url:href});await waitForDocument(page,{href,afterEpoch:epoch,label:'Электроника в Припяти'});
    await page.until(`window.currentLocationId===${location.id}&&document.getElementById('scene-loading-screen').classList.contains('is-hidden')`,'Сцена готова');
    await page.evaluate(`window.currentLocationCharacterId=${actor.id};window.openCharacterSheet(${actor.id},'inventory').then(()=>true)`);
    await page.until("document.querySelector('[data-widget-key=use]')",'Использование КПК');
    await page.evaluate("document.querySelector('[data-widget-key=use]').click();true");
    await page.until("document.querySelector('[data-pda-dynamo]')?.textContent.includes('Крутить')",'Кнопка динамо доступна при выключенном экране');
    const layout=await page.evaluate("(()=>{const b=document.querySelector('[data-pda-dynamo]').getBoundingClientRect(),p=document.querySelector('.pda-shell').getBoundingClientRect();return b.x>=p.x&&b.right<=p.right&&b.bottom<=p.bottom&&b.height>0})()");assert.ok(layout);
    await page.evaluate("document.querySelector('[data-pda-dynamo]').click();true");
    await page.until("document.querySelector('[data-pda-dynamo]')?.textContent.includes('Прекратить')",'Зарядка запущена');
    const clock=await request(api,null,token,'GET'),absolute=clock.game_day*1440+clock.game_time_minutes+1;
    await request(api+'/time',{game_day:Math.floor(absolute/1440),game_time_minutes:absolute%1440},token,'PATCH');
    await page.until("document.querySelector('[data-pda-charge]')?.textContent.includes('51.0%')",'Заряд обновлён по сетевому событию игрового времени');
    await request(loc+'/combat/start',{location_character_ids:[spawned.location_character_id],initiator_location_character_id:spawned.location_character_id,initiator_first:true},token);
    const fresh=await request('/lobbies/characters/'+actor.id,null,token,'GET');assert.ok(!fresh.data.health.combatMeta?.pdaDynamo);
    await request(loc+'/combat/end',{},token);
    console.log('Динамо-машина: кнопка при выключенном экране, начало зарядки, +1% за минуту и остановка при начале боя проверены в Припяти.');
    await page.evaluate("document.querySelector('[data-pda-close]')?.click();window.closeCharacterSheet();true");
    await request(api+'/weather',{rain:{enabled:false,intensity:0},fog:{enabled:false,intensity:0}},token,'PATCH');
    const pdaUrl='/lobbies/characters/'+actor.id;
    const operatePda=async operation=>{
        const {data}=await request(pdaUrl,null,token,'GET');
        return request(pdaUrl+'/portable-lights',{operation,path:['inventory','pockets',0],
            source_id:'dynamo-device',character_revision:data._revision},token);
    };
    const bindPdaGraphics=client=>client.evaluate(`(async()=>{
        window.pdaGraphics=(await import('/static/js/locationScene.js')).sceneGraphicsForTest();
        window.pdaActor=()=>pdaGraphics.scene.children.find(node=>node.userData.characterId===${actor.id});
        window.pdaModel=()=>pdaActor()?.getObjectByName('gear_device_pda_hand');
        window.pdaScreen=()=>pdaModel()?.children.find(mesh=>mesh.material.name==='device_pda_hand_emitter');
        return true;
    })()`);
    await bindPdaGraphics(page);
    await operatePda('pda_hold');
    await page.until("pdaScreen()?.visible && pdaScreen().material.emissive.getHex()===0",'КПК в руке с выключенным экраном');
    await page.evaluate(`(()=>{
        const {camera,controls}=pdaGraphics,actor=pdaActor();
        controls.enableDamping=false;
        controls.target.copy(actor.position).add({x:0,y:1.05,z:0});
        camera.position.copy(controls.target).add({x:-2.4,y:1.2,z:2.2});
        controls.update();
        return true;
    })()`);
    const pdaShot=async name=>fs.writeFileSync(path.join(safeSession.artifacts,name),
        Buffer.from((await page.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
    await pdaShot('pda-screen-off.png');
    await operatePda('pda_toggle');
    await page.until("pdaScreen()?.visible && pdaScreen().material.emissive.getHex()===0xb6ded0",'Экран включён по сетевому событию');
    const pdaVisual=(await request(loc+'/combat',null,token,'GET')).characters.find(character=>character.character_id===actor.id);
    assert.equal(pdaVisual.equipped_devices.pda_hand,'#b6ded0');
    assert.deepEqual(pdaVisual.portable_lights,[]);
    await pdaShot('pda-screen-on.png');
    await page.evaluate(`(()=>{
        const {camera,controls}=pdaGraphics,actor=pdaActor();
        camera.position.copy(actor.position).add({x:1.2,y:2.3,z:2.2});
        controls.update();
        return true;
    })()`);
    await pdaShot('pda-screen-other-angle.png');
    await operatePda('pda_stow');
    await page.until("pdaModel()?.children.every(mesh=>!mesh.visible)",'Убранный КПК скрыт');
    await operatePda('pda_toggle');
    const groundScreen=(id,on)=>`(()=>{
        const root=pdaGraphics.roots.find(node=>node.userData.locationObjectId===${id});
        let screen;
        root?.traverse(node=>{if(node.material?.name==='device_pda_hand_emitter')screen=node;});
        return screen?.material.emissive.getHex()===${on?0xb6ded0:0}
            && root.userData.groundLightEmitters.size===0;
    })()`;
    for(const on of [false,true]){
        const ground=await request(loc+'/objects',{name:'КПК',type:'ground_item',tile_x:42,tile_y:49+Number(on),
            properties:{is_ground_item:true,passable:true,contents:[
                {id:'ground-pda-'+on,name:'КПК',quantity:1,pdaState:{on,charge_percent:50}},
            ]}},token);
        await page.until(groundScreen(ground.id,on),'КПК на земле сохраняет состояние экрана');
    }
    console.log('КПК: модель в руке и на земле, выключенный и включённый экран, без отдельного источника света.');
    await request('/auth/register',{username:'dosimeter-player',email:'dosimeter@example.test',password:'synthetic-device-test'},null);
    const playerLogin=await request('/auth/login',{username:'dosimeter-player',password:'synthetic-device-test'},null),playerToken=playerLogin.access_token;
    await request(api+'/join',{},playerToken);
    const dose=await request(api+'/templates',{name:'Дозиметр',category:'device',price:500,weight:.25,volume:.5,
        attributes:{device_kind:'dosimeter',battery_duration_seconds:604800}},token);
    const player=await request(api+'/characters',{name:'Игрок с дозиметром',data:{inventory:{pockets:[{
        id:'dose-one',name:'Дозиметр',category:'device',templateId:dose.id+1000000,quantity:1,attributes:dose.attributes},
        {id:'dose-battery',name:'Батарейки',category:'device',quantity:1}],backpack:[]},health:{current:700,max:700,effects:[]}}},playerToken);
    await request(loc+'/spawn_character',{character_id:player.id,tile_x:43,tile_y:48},token);
    assert.equal((await request(api+'/radiation-access?character_id='+player.id,null,playerToken,'GET')).can_read,false);
    const doseEpoch=await page.evaluate('performance.timeOrigin');
    await page.evaluate(`localStorage.setItem('access_token',${JSON.stringify(playerToken)});localStorage.setItem('user_id',${JSON.stringify(String(playerLogin.user_id))});localStorage.setItem('currentCharacterId','${player.id}');localStorage.setItem('currentLocationCharacterId','${player.id}');true`);
    await page.call('Page.navigate',{url:href});await waitForDocument(page,{href,afterEpoch:doseEpoch,label:'Игрок с дозиметром'});
    await page.until(`window.currentLocationId===${location.id}&&document.getElementById('scene-loading-screen').classList.contains('is-hidden')`,'Сцена игрока');
    assert.equal(await page.evaluate('window.isGM'),false);
    await page.evaluate(`window.openCharacterSheet(${player.id},'inventory').then(()=>true)`);
    await page.until("document.querySelector('[data-widget-key=use]')",'Дозиметр доступен игроку');
    await page.evaluate("document.querySelector('[data-widget-key=use]').click();true");
    await page.until("document.getElementById('dosimeter-modal')?.innerText.includes('Выключен')",'Окно дозиметра');
    await page.evaluate("[...document.querySelectorAll('#dosimeter-modal button')].find(b=>b.textContent==='Включить').click();true");
    await page.until("document.getElementById('dosimeter-modal')?.innerText.includes('Включён')",'Дозиметр включён');
    assert.equal((await request(api+'/radiation-access?character_id='+player.id,null,playerToken,'GET')).can_read,true);
    await page.evaluate("(async()=>{window.R=await import('/static/js/radiationReadings.js');window.__firstDoseReading=R.radiationTooltipLine(7)})()");
    await page.until("R.radiationTooltipLine(7).includes('Радиация: 7')",'Показания радиации разрешены для игрока');
    await page.evaluate("[...document.querySelectorAll('#dosimeter-modal button')].find(b=>b.textContent==='Выключить').click();true");
    await page.until("document.getElementById('dosimeter-modal')?.innerText.includes('Выключен')",'Дозиметр выключен');
    assert.equal(await page.evaluate("R.radiationTooltipLine(7)"),'');
    await page.evaluate("[...document.querySelectorAll('#dosimeter-modal button')].find(b=>b.textContent==='Заменить батарейку').click();true");
    await page.until("!document.querySelector('#dosimeter-modal select')",'Израсходована одна батарейка');
    console.log('Дозиметр: игрок включает и выключает прибор, получает и теряет показания радиации, замена расходует одну батарейку.');
    await page.evaluate("[...document.querySelectorAll('#dosimeter-modal button')].find(b=>b.textContent==='Закрыть').click();true");
    const playerFresh=await request('/lobbies/characters/'+player.id,null,token,'GET');
    playerFresh.data.inventory.pockets.push({id:'radio-player',name:'КПК',category:'misc',quantity:1});
    await request('/lobbies/characters/'+player.id,{data:playerFresh.data},token,'PUT');
    const actorFresh=await request('/lobbies/characters/'+actor.id,null,token,'GET');
    await request('/lobbies/characters/'+actor.id+'/portable-lights',{operation:'pda_toggle',path:['inventory','pockets',0],source_id:'dynamo-device',character_revision:actorFresh.data._revision},token);
    await request(api+'/weather',{sun:{enabled:true,intensity:1},rain:{enabled:false,intensity:0},fog:{enabled:false,intensity:0},emission:{enabled:false,intensity:0}},token,'PATCH');
    for(const [id,auth,login]of [[actor.id,token,'radio-actor'],[player.id,playerToken,'radio-player']])
        await request('/lobbies/characters/'+id+'/pda-account/register',{login,password:'synthetic-radio-password'},auth);
    let protocol,context,peer;
    try{
        const version=await(await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json();protocol=await connect(version.webSocketDebuggerUrl);
        context=await protocol.call('Target.createBrowserContext');const target=await protocol.call('Target.createTarget',{url:base,browserContextId:context.browserContextId});
        const tabs=await(await fetch(`http://127.0.0.1:${debugPort}/json`)).json();peer=await connect(tabs.find(t=>t.id===target.targetId).webSocketDebuggerUrl);
        await peer.call('Page.enable');await peer.call('Runtime.enable');await waitForDocument(peer,{href:base,label:'Второй КПК'});
        await peer.evaluate(`localStorage.setItem('access_token',${JSON.stringify(token)});localStorage.setItem('user_id','${lobby.gm_id}');true`);
        await peer.call('Emulation.setDeviceMetricsOverride',{width:1920,height:1080,deviceScaleFactor:1,mobile:false});
        const peerEpoch=await peer.evaluate('performance.timeOrigin');await peer.call('Page.navigate',{url:href});
        await waitForDocument(peer,{href,afterEpoch:peerEpoch,label:'ГМ со вторым КПК'});
        await peer.until(`window.currentLocationId===${location.id}&&document.getElementById('scene-loading-screen').classList.contains('is-hidden')`,'Вторая сцена');
        const open=async(client,id,device)=>{
            await client.evaluate(`window.currentLocationCharacterId=${id};window.openCharacterSheet(${id},'inventory').then(()=>true)`);
            await client.until(`Boolean([...document.querySelectorAll('[data-widget-identity]')].find(e=>JSON.parse(e.dataset.widgetIdentity).id===${JSON.stringify(device)}))`,'Физический КПК в инвентаре');
            await client.evaluate(`(()=>{const row=[...document.querySelectorAll('[data-widget-identity]')].find(e=>JSON.parse(e.dataset.widgetIdentity).id===${JSON.stringify(device)});row.querySelector('[data-widget-key=use]').click()})()`);
            await client.until("document.getElementById('pda-shell-modal')",'Открыт КПК');
            await client.evaluate("[...document.querySelectorAll('#pda-shell-modal nav button')].find(b=>b.textContent==='Общий чат').click();true");
            await client.until("document.querySelector('[data-radio-status]')?.textContent.includes('Дальность передачи: 300')",'Сеть КПК готова');
        };
        await open(peer,actor.id,'dynamo-device');
        await page.call('Page.bringToFront');
        await page.evaluate('window.closeCharacterSheet();true');
        await bindPdaGraphics(page);
        await request(loc+'/characters/'+player.id+'/facing',{facing_x:-1,facing_y:0},playerToken,'PATCH');
        await page.until("pdaActor()?.visible && pdaActor()?.userData.pdaUsing === true && pdaScreen()?.visible",
            'Другой игрок видит открытый КПК');
        const deviceState=await request(pdaUrl,null,token,'GET');
        assert.equal(deviceState.data.health?.combatMeta?.heldPda,undefined,'Открытие окна не занимает слот руки в сохранении');
        for(const posture of ['standing','sitting','prone']){
            if(posture!=='standing')await request(loc+'/characters/'+actor.id+'/posture',{posture},token,'PATCH');
            await page.until(`pdaActor()?.userData.humanPose === '${posture}'`,'Поза КПК обновилась у наблюдателя');
            await page.evaluate(`(()=>{
                const {camera,controls}=pdaGraphics,actor=pdaActor();
                controls.enableDamping=false;
                controls.target.copy(actor.position).add({x:0,y:${posture==='prone'?.28:.9},z:0});
                camera.position.copy(controls.target).add({x:-2,y:${posture==='prone'?1.45:1.6},z:1.9});
                controls.update();
                return true;
            })()`);
            const sample=await page.evaluate(`(async()=>{
                const {Box3,Matrix4,Quaternion,Vector3}=await import('three');
                const screen=pdaScreen(),skeleton=screen.skeleton;
                const bone=name=>skeleton.bones.find(b=>b.name.replace('.','')===name);
                const wrist=bone('WristR'),leftWrist=bone('WristL'),head=bone('Head');
                const forearm=wrist.parent;
                const inverse=skeleton.boneInverses[skeleton.bones.indexOf(wrist)];
                const wristRestInverse=new Quaternion().setFromRotationMatrix(
                    inverse.clone().invert().premultiply(skeleton.boneInverses[skeleton.bones.indexOf(forearm)])).invert();
                const forearmRest=new Quaternion().setFromRotationMatrix(skeleton.boneInverses[skeleton.bones.indexOf(forearm)]
                    .clone().invert().premultiply(skeleton.boneInverses[skeleton.bones.indexOf(forearm.parent)]));
                const forearmAxis=wrist.position.clone().normalize();
                const elbowAxis=forearmAxis.clone().applyQuaternion(forearmRest);
                const headInverse=skeleton.boneInverses[skeleton.bones.indexOf(head)];
                const headBind=headInverse.clone().invert();
                const eyes=new Vector3(0,1.72,.135).applyMatrix4(headInverse);
                const forward=new Vector3(0,0,1).transformDirection(headInverse);
                const face=new Box3(new Vector3(-.095,1.55,-.064),new Vector3(.095,1.826,.175));
                const skin=pdaActor().getObjectByName('base_hands');
                const indices=skin.geometry.attributes.skinIndex;
                const armVertices=Array.from({length:indices.count},(_,i)=>i).filter(i=>
                    /^(Wrist|LowerArm|Thumb|Index|Middle|Ring|Pinky).*L$/.test(skeleton.bones[indices.getX(i)].name));
                const padIndex=skeleton.bones.indexOf(bone('Index4L'));
                const free=['Middle4L','Ring4L','Pinky4L'].map(bone);
                screen.geometry.computeBoundingBox();
                const bounds=screen.geometry.boundingBox;
                const center=bounds.getCenter(new Vector3()).setY(bounds.min.y).applyMatrix4(screen.bindMatrix).applyMatrix4(inverse);
                const contact=new Vector3(),finger=new Vector3(),start=performance.now();
                const point=new Vector3(),headRotation=new Quaternion(),toBind=new Matrix4(),toScreen=new Matrix4();
                const twist=rotation=>2*Math.atan2(Math.abs(point.set(rotation.x,rotation.y,rotation.z).dot(forearmAxis)),Math.abs(rotation.w));
                let nearest=Infinity,farthest=0,otherDepth=.2,screenHeight=Infinity,clearance=Infinity,gazeError=0,freeDrift=0,wristTwist=0,elbowTwist=0;
                let startFree;
                do {
                    await new Promise(requestAnimationFrame);
                    if(performance.now()-start>2300){
                        wrist.localToWorld(contact.copy(center));
                        screenHeight=Math.min(screenHeight,contact.y-pdaActor().position.y);
                        head.localToWorld(finger.copy(eyes));
                        point.copy(forward).applyQuaternion(head.getWorldQuaternion(headRotation));
                        gazeError=Math.max(gazeError,point.angleTo(finger.subVectors(contact,finger)));
                        wristTwist=Math.max(wristTwist,twist(headRotation.copy(wrist.quaternion).multiply(wristRestInverse)));
                        point.copy(forearmAxis).applyQuaternion(forearm.quaternion);
                        headRotation.setFromUnitVectors(elbowAxis,point).multiply(forearmRest).invert().multiply(forearm.quaternion);
                        elbowTwist=Math.max(elbowTwist,twist(headRotation));
                        toBind.copy(head.matrixWorld).invert().premultiply(headBind);
                        toScreen.copy(wrist.matrixWorld).multiply(inverse).multiply(screen.bindMatrix).invert();
                        let padDepth=Infinity;
                        for(const i of armVertices){
                            skin.getVertexPosition(i,point).applyMatrix4(skin.matrixWorld);
                            clearance=Math.min(clearance,face.distanceToPoint(finger.copy(point).applyMatrix4(toBind)));
                            point.applyMatrix4(toScreen);
                            if(point.x<bounds.min.x || point.x>bounds.max.x || point.z<bounds.min.z || point.z>bounds.max.z)continue;
                            const depth=bounds.min.y-point.y;
                            if(indices.getX(i)===padIndex)padDepth=Math.min(padDepth,depth);
                            else otherDepth=Math.min(otherDepth,depth);
                        }
                        if(Number.isFinite(padDepth)){
                            nearest=Math.min(nearest,padDepth);farthest=Math.max(farthest,padDepth);
                        }
                        const marks=[leftWrist,...free].map(joint=>joint.getWorldPosition(new Vector3()).applyMatrix4(toScreen));
                        startFree??=marks;
                        freeDrift=Math.max(freeDrift,...marks.map((mark,i)=>mark.distanceTo(startFree[i])));
                    }
                } while(performance.now()-start<3550);
                return {nearest,farthest,otherDepth,freeDrift,screenHeight,clearance,gazeError,wristTwist,elbowTwist,armVertices:armVertices.length};
            })()`);
            await pdaShot('pda-using-'+posture+'.png');
            assert.ok(sample.nearest>=0&&sample.nearest<.005&&sample.farthest-sample.nearest>.010&&sample.screenHeight>.055,
                `${posture}: подушечка касается поверхности экрана и отходит ${JSON.stringify(sample)}`);
            assert.ok(sample.freeDrift<.007 && sample.otherDepth>.002,
                `${posture}: кисть и свободные пальцы при нажатии остаются над экраном ${JSON.stringify(sample)}`);
            assert.ok(sample.wristTwist<.05 && sample.elbowTwist<1.75,
                `${posture}: разворот руки с КПК распределён между плечом и предплечьем ${JSON.stringify(sample)}`);
            assert.ok(sample.armVertices>0&&sample.clearance>.012&&sample.gazeError<.07,
                `${posture}: кисть проходит перед лицом, оптическая ось направлена в экран ${JSON.stringify(sample)}`);
            if(posture==='prone'){
                for(const [angle,x,z]of [['front',.4,2.35],['side',-2.35,.2]]){
                    await page.evaluate(`(()=>{
                        const {camera,controls}=pdaGraphics,actor=pdaActor();
                        controls.target.copy(actor.position).add({x:0,y:.28,z:.45});
                        camera.position.copy(controls.target).add({x:${x},y:.78,z:${z}});
                        controls.update();
                        return true;
                    })()`);
                    await pdaShot('pda-using-prone-'+angle+'.png');
                }
            }
        }
        await peer.evaluate("document.querySelector('[data-pda-close]').click();true");
        await page.until("pdaActor()?.userData.pdaUsing === false && pdaModel()?.children.every(mesh=>!mesh.visible)",
            'Закрытие окна убрало жест и временный КПК у наблюдателя');
        await request(loc+'/characters/'+actor.id+'/posture',{posture:'standing'},token,'PATCH');
        console.log('Работа с КПК: второй клиент видит касания экрана стоя, в приседе и лёжа, закрытие окна убирает жест.');
        await open(page,player.id,'radio-player');await open(peer,actor.id,'dynamo-device');
        await page.evaluate("(()=>{const field=document.querySelector('[aria-label=\"Сообщение КПК\"]');field.value='Сигнал игрока';field.dispatchEvent(new Event('input'));const form=document.querySelector('[data-radio-send]');form.requestSubmit();form.requestSubmit()})()");
        await peer.until("document.querySelector('[data-radio-messages]')?.textContent.includes('Сигнал игрока')",'Второй КПК получил сообщение по сети');
        assert.equal(await peer.evaluate("[...document.querySelectorAll('.pda-radio-message')].filter(e=>e.textContent.includes('Сигнал игрока')).length"),1);
        await peer.evaluate("(()=>{const field=document.querySelector('[aria-label=\"Сообщение КПК\"]');field.value='Ответ ГМа';field.dispatchEvent(new Event('input'));document.querySelector('[data-radio-send]').requestSubmit()})()");
        await page.until("document.querySelector('[data-radio-messages]')?.textContent.includes('Ответ ГМа')",'Игрок получил ответ');
        await page.evaluate("[...document.querySelectorAll('#pda-shell-modal nav button')].find(b=>b.textContent==='Контакты').click();true");
        await page.until("document.querySelector('[data-radio-signals]')?.textContent.includes('radio-actor')",'КПК обнаружен как сигнал');
        await page.evaluate("(()=>{const input=document.querySelector('[aria-label=\"Логин контакта КПК\"]');input.value='radio-actor';document.querySelector('[data-radio-add]').requestSubmit()})()");
        await page.until("document.querySelector('[data-radio-saved] input')?.checked",'Друг сохранён в аккаунте');
        const bounds=await peer.evaluate("(()=>{const panel=document.querySelector('.pda-shell').getBoundingClientRect(),button=document.querySelector('[data-radio-send] button').getBoundingClientRect();return button.width>0&&button.x>=panel.x&&button.right<=panel.right&&button.bottom<=panel.bottom})()");assert.ok(bounds,'На 1920×1080 кнопка отправки находится внутри КПК');
        console.log('Сеть КПК: обычный игрок и ГМ обмениваются сообщениями в двух клиентах, двойной submit не дублирует сообщение, друг сохраняется; интерфейс проверен на 1920×1080.');
        let source=await request('/lobbies/characters/'+actor.id,null,token,'GET');
        source.data.inventory.pockets.push({id:'b8-materials',name:'Электронные материалы',category:'crafting_material',quantity:2});
        await request('/lobbies/characters/'+actor.id,{data:source.data},token,'PUT');
        source=await request('/lobbies/characters/'+actor.id,null,token,'GET');
        const solder=source.data.inventory.pockets.findIndex(item=>item.name.includes('Паяльные инструменты'));
        const job=await request(craft,{operation:'install_pda_modification',operation_id:'b8-install',character_revision:source.data._revision,
            target_path:['inventory','pockets',0],item_id:'dynamo-device',rule_id:'pda-b8',tool_path:['inventory','pockets',solder]},token);
        const nextClock=await request(api,null,token,'GET'),future=nextClock.game_day*1440+nextClock.game_time_minutes+60;
        await request(api+'/time',{game_day:Math.floor(future/1440),game_time_minutes:future%1440},token,'PATCH');
        source=await request('/lobbies/characters/'+actor.id,null,token,'GET');
        const finish=await request(craft,{operation:'finish',operation_id:'b8-finish',character_revision:source.data._revision,job_id:job.result.id,chosen_loss:[]},token);
        assert.ok(finish.result.success);
        const sourceSelection={item_path:['inventory','pockets',0],item_id:'dynamo-device',location_id:location.id};
        await request('/lobbies/characters/'+actor.id+'/pda-network',{...sourceSelection,operation:'contact',login:'radio-player',friendly:true},token);
        await peer.call('Page.bringToFront');
        await peer.evaluate("[...document.querySelectorAll('#pda-shell-modal nav button')].find(b=>b.textContent==='Контакты').click();true");
        await peer.until("!document.querySelector('[data-radio-proximity]')?.hidden",'Детектор приближения установлен по правилам');
        await peer.evaluate("window.__b8Beeps=0;window.__b8Alerts=[];window.addEventListener('pda-proximity-alert',e=>__b8Alerts.push(e.detail));const original=AudioContext.prototype.createOscillator;AudioContext.prototype.createOscillator=function(...args){__b8Beeps++;window.__b8LastBeepAt=performance.now();return original.apply(this,args)};true");
        const soundPoint=await peer.evaluate("(()=>{const r=document.querySelector('[data-radio-test-sound]').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()");
        for(const type of ['mouseMoved','mousePressed','mouseReleased'])await peer.call('Input.dispatchMouseEvent',{type,...soundPoint,button:type==='mouseMoved'?'none':'left',buttons:type==='mousePressed'?1:0,clickCount:type==='mouseMoved'?0:1});
        await peer.until('__b8Beeps>0','Реальный AudioContext создаёт звуковой сигнал');
        await peer.until('performance.now()-__b8LastBeepAt>=500','Проверочный звук завершён до появления нового сигнала');
        const baseline=await peer.evaluate('__b8Beeps');
        await peer.evaluate("document.querySelector('[data-pda-close]').click();window.closeCharacterSheet();true");
        const stranger=await request(api+'/characters',{name:'Незнакомый сигнал',data:{inventory:{pockets:[{id:'unknown-pda',name:'КПК',category:'misc',quantity:1}],backpack:[]}}},token);
        await request(loc+'/spawn_character',{character_id:stranger.id,tile_x:44,tile_y:48},token);
        const scanUrl='/lobbies/characters/'+actor.id+'/pda-proximity?lobby_id='+lobby.id+'&location_id='+location.id;
        const detected=await request(scanUrl,null,token,'GET');assert.equal(detected.devices[0].signals.length,1,'Друг не вызывает тревогу');
        try{
            await peer.until('__b8Alerts.some(e=>e.sound)','Закрытый КПК сообщил о незнакомом сигнале');
            await peer.until('__b8Beeps>'+baseline,'Детектор создал звуковой сигнал');
        }catch(error){
            console.log('Диагностика детектора:',JSON.stringify(await peer.evaluate("({alerts:__b8Alerts,beeps:__b8Beeps,hidden:document.hidden,location:window.currentLocationId,character:window.currentCharacterId,localCharacter:window.currentLocationCharacterId,caches:Object.keys(sessionStorage).filter(k=>k.startsWith('pda-proximity:')).map(k=>[k,sessionStorage.getItem(k)])})()")));
            throw error;
        }
        await peer.evaluate(`window.openCharacterSheet(${actor.id},'inventory').then(()=>true)`);await usePdaAgain();
        async function usePdaAgain(){
            await peer.until("Boolean([...document.querySelectorAll('[data-widget-identity]')].find(e=>JSON.parse(e.dataset.widgetIdentity).id==='dynamo-device'))",'КПК для выключения звука');
            await peer.evaluate("[...document.querySelectorAll('[data-widget-identity]')].find(e=>JSON.parse(e.dataset.widgetIdentity).id==='dynamo-device').querySelector('[data-widget-key=use]').click();true");
            await peer.until("document.getElementById('pda-shell-modal')",'КПК открыт');
            await peer.evaluate("[...document.querySelectorAll('#pda-shell-modal nav button')].find(b=>b.textContent==='Контакты').click();true");
            await peer.until("!document.querySelector('[data-radio-proximity]')?.hidden",'Управление звуковым сигналом');
        }
        await peer.evaluate("document.querySelector('[data-radio-proximity-sound]').click();true");
        await peer.until("(async()=>!(await (await import('/static/js/api.js')).Server.getPdaNetwork("+actor.id+","+JSON.stringify(sourceSelection)+")).source.proximity_sound)()",'Звук выключен на физическом КПК');
        await peer.evaluate("document.querySelector('[data-pda-close]').click();window.closeCharacterSheet();true");
        const toggleStranger=async()=>{
            const item=await request('/lobbies/characters/'+stranger.id,null,token,'GET');
            return request('/lobbies/characters/'+stranger.id+'/portable-lights',{operation:'pda_toggle',path:['inventory','pockets',0],source_id:'unknown-pda',character_revision:item.data._revision},token);
        };
        await toggleStranger();
        const monitorUser=await peer.evaluate("localStorage.getItem('user_id')"),cache=`pda-proximity:${monitorUser}:${lobby.id}:${actor.id}`;
        await peer.until(`JSON.parse(sessionStorage.getItem(${JSON.stringify(cache)})||'[]').length===0`,'Уход сигнала замечен');
        const quietBaseline=await peer.evaluate('__b8Beeps'),count=await peer.evaluate('__b8Alerts.length');
        await toggleStranger();await peer.until(`__b8Alerts.length>${count}&&__b8Alerts.at(-1).sound===false`,'Повторное появление показано без звука');
        assert.equal(await peer.evaluate('__b8Beeps'),quietBaseline);
        console.log('Детектор приближения: установлен штатным рецептом; друг не вызывает тревогу, незнакомый КПК вызывает настоящий звуковой сигнал при закрытом интерфейсе; отключение звука сохраняется на устройстве.');
        source=await request('/lobbies/characters/'+actor.id,null,token,'GET');
        source.data.inventory.pockets.push({id:'second-radio-device',name:'КПК',category:'misc',quantity:1});
        await request('/lobbies/characters/'+actor.id,{data:source.data},token,'PUT');
        await open(peer,actor.id,'second-radio-device');
        await peer.evaluate("document.querySelector('[data-pda-account]').click();true");
        await peer.until("document.querySelector('.pda-account-mode-link')",'Новый физический КПК не наследует чужой вход');
        await peer.evaluate("document.querySelector('.pda-account-mode-link').click();true");
        await peer.until("document.querySelector('.pda-account-submit')?.textContent==='Создать аккаунт'",'Регистрация на втором КПК');
        await peer.evaluate("(()=>{const login=document.querySelector('[aria-label=\"Логин КПК\"]'),password=document.querySelector('[aria-label=\"Пароль КПК\"]');login.focus();login.value='second-radio-account';login.dispatchEvent(new Event('input'));password.focus();password.value='synthetic-device-password';password.dispatchEvent(new Event('input'));document.querySelector('.pda-account-form').requestSubmit()})()");
        await peer.until("document.querySelector('[data-pda-account]')?.textContent.includes('second-radio-account')",'Вход выполнен на втором устройстве');
        await peer.evaluate("[...document.querySelectorAll('#pda-shell-modal nav button')].find(b=>b.textContent==='Заметки').click();true");
        await peer.until("document.querySelector('[aria-label=\"Заметки аккаунта КПК\"]')",'Заметки нового аккаунта');
        await peer.evaluate("document.querySelector('[aria-label=\"Заметки аккаунта КПК\"]').value='Заметка второго аккаунта';[...document.querySelectorAll('#pda-shell-modal button')].find(b=>b.textContent==='Сохранить заметки').click();true");
        await peer.until("[...document.querySelectorAll('.notification')].some(e=>e.textContent.includes('Заметки сохранены'))",'Заметки сохранены в выбранном аккаунте');
        await peer.evaluate("document.querySelector('[data-pda-close]').click();window.closeCharacterSheet();true");
        await open(peer,actor.id,'dynamo-device');
        await peer.until("document.querySelector('[data-pda-account]')?.textContent.includes('radio-actor')",'Первый КПК сохранил прежний аккаунт');
        await peer.evaluate("[...document.querySelectorAll('#pda-shell-modal nav button')].find(b=>b.textContent==='Заметки').click();true");
        await peer.until("document.querySelector('[aria-label=\"Заметки аккаунта КПК\"]')",'Заметки первого аккаунта');
        assert.equal(await peer.evaluate("document.querySelector('[aria-label=\"Заметки аккаунта КПК\"]').value"),'');
        await peer.evaluate("document.querySelector('[data-pda-close]').click();window.closeCharacterSheet();true");
        await open(peer,actor.id,'second-radio-device');await peer.evaluate("document.querySelector('[data-pda-account]').click();true");
        await peer.until("[...document.querySelectorAll('#pda-shell-modal button')].some(b=>b.textContent==='Выйти из аккаунта')",'Выход со второго КПК');
        await peer.evaluate("[...document.querySelectorAll('#pda-shell-modal button')].find(b=>b.textContent==='Выйти из аккаунта').click();true");
        await peer.until("document.querySelector('.pda-account-form')",'Второй КПК вышел из аккаунта');
        const firstAccount=await request('/lobbies/characters/'+actor.id+'/pda-account?item_path='+encodeURIComponent(JSON.stringify(['inventory','pockets',0]))+'&item_id=dynamo-device',null,token,'GET');
        assert.equal(firstAccount.account.login,'radio-actor');
        console.log('Физические аккаунты: два КПК одного персонажа имеют разные входы и заметки; регистрация и выход на втором не меняют первый.');
        await require('./pda_access.browser.cjs')({page,peer,request,token,playerToken,actor,player,lobby,location,loc,api,open,safeSession});
    }finally{
        if(peer)peer.close();
        if(protocol){if(context)await protocol.call('Target.disposeBrowserContext',{browserContextId:context.browserContextId}).catch(()=>{});protocol.close();}
    }
};
