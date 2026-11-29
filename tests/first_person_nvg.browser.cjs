const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({page, request, token, lobby, offered, loc, npc, safeSession}) => {
    const api = `/lobbies/${lobby.id}`;
    const clock = await request(api, null, token, 'GET');
    const day = clock.game_day + 1;
    const time = minutes => request(api+'/time', {game_day:day,game_time_minutes:minutes}, token, 'PATCH');
    await time(600);
    const item = (name, id) => {
        const template = offered.global.find(value => value.name === name);
        assert.ok(template, name);
        return {id, templateId: template.id, name, category: template.category, quantity: 1,
            itemClass: template.item_class, weight: template.weight, volume: template.volume,
            attributes: structuredClone(template.attributes)};
    };
    const helmet = item('Шлем Гусар', 'test-integrated-visor');
    const nvg = item(offered.global.find(value => value.attributes?.slot_type === 'nvg').name, 'test-visor-nvg');
    const observer = await request(api+'/characters', {name:'Наблюдатель ПНВ', data:{
        equipment:{helmet}, inventory:{money:100000, pockets:[nvg], backpack:[]},
    }}, token);
    const observerUrl = `/lobbies/characters/${observer.id}`;
    const placement = await request(loc+'/spawn_character', {character_id:observer.id,tile_x:45,tile_y:49}, token);
    await request(loc+'/characters/'+observer.id+'/facing', {facing_x:-1,facing_y:0}, token, 'PATCH');
    await page.evaluate('(async()=>{window.nvgScene=(await import("/static/js/locationScene.js")).sceneGraphicsForTest();return true})()');
    const openAppearance = async () => {
        await page.until('document.querySelector(".equipment-panel-tab[data-panel=appearance]")', 'Вкладка внешности');
        await page.evaluate('document.querySelector(".equipment-panel-tab[data-panel=appearance]").click();true');
    };
    const positionField = key => `document.querySelector('[name="appearance.${key}"]')`;
    const selectPosition = async (key, value) => {
        const field = positionField(key);
        await page.until(`${field}?.checkVisibility()`, 'Доступно положение внешнего вида');
        await page.evaluate(`(()=>{const field=${field};field.value=${JSON.stringify(value)};field.dispatchEvent(new Event("change",{bubbles:true}));return true})()`);
    };
    const rig = `nvgScene.characters.get(${observer.id})?.humanAppearanceModel`;
    const hasRaisedVisor = `${rig}?.getObjectByName("gear_helmet_gusar")?.children.some(mesh=>mesh.morphTargetInfluences?.[mesh.morphTargetDictionary?.raised_visor]===1)`;
    const crafting = await request(observerUrl+'/crafting', null, token, 'GET');
    const visor = crafting.targets.find(target => target.parent_path?.join('.') === 'equipment.helmet');
    assert.ok(visor);
    await page.evaluate(`window.openCharacterSheet(${observer.id},'equipment').then(()=>true)`);
    await page.until('document.querySelector(".loadout-slot[data-equipment-open=helmet]")', 'Шлем в листе');
    await page.evaluate('document.querySelector(".loadout-slot[data-equipment-open=helmet]").click();true');
    const openMap = JSON.stringify('[data-modification-target="equipment.helmet"]');
    await page.until(`document.querySelector(${openMap})`, 'Ветки шлема в листе');
    await page.evaluate(`document.querySelector(${openMap}).click();true`);
    await page.until('Array.from(document.querySelectorAll(".modification-parts button")).some(button=>button.textContent==="Забрало")', 'Части шлема в мастерской');
    await page.evaluate('Array.from(document.querySelectorAll(".modification-parts button")).find(button=>button.textContent==="Забрало").click();true');
    await page.until(`document.querySelector(".modification-map-heading")?.textContent.includes("Свои слоты") && document.querySelector('[data-modification-id="armor-g18"]')`, 'Ветка забрала со своим счётчиком');
    await page.evaluate('document.getElementById("crafting-modal").closeCrafting();true');
    await openAppearance();
    assert.equal(await page.evaluate(`${positionField('nvgPosition')}.checkVisibility()`), false);
    await selectPosition('visorPosition', 'up');
    await page.until(hasRaisedVisor, 'Положение забрала сохранено и видно на игровой модели');
    await page.evaluate('window.closeCharacterSheet();true');

    const mechanic = await request(`/lobbies/characters/${npc.id}`, null, token, 'GET');
    const fresh = await request(observerUrl, null, token, 'GET');
    await request(loc+'/professional-modification', {
        actor_location_character_id:placement.location_character_id, specialist_character_id:npc.id,
        target_path:visor.path, item_id:visor.item.id, rule_id:'armor-g18', operation_id:'integrated-visor-device-mount',
        actor_revision:fresh.data._revision, specialist_revision:mechanic.data._revision, execute:true,
    }, token);
    await page.evaluate(`window.openCharacterSheet(${observer.id},'equipment').then(()=>true)`);
    await page.evaluate('document.querySelector(".loadout-slot[data-equipment-open=helmet]").click();true');
    const install = '[data-widget-slots="equipment.helmet.installedModules.0"] button[onclick*="visor_device"]';
    await page.until(`document.querySelector(${JSON.stringify(install)})`, 'Место для ПНВ на встроенном забрале');
    await page.evaluate(`document.querySelector(${JSON.stringify(install)}).click();true`);
    await page.until('document.querySelector("#confirm-universal-module")', 'ПНВ доступен для установки');
    await page.evaluate('(async()=>{document.querySelector("#universal-module-select").selectedIndex=0;await document.querySelector("#confirm-universal-module").onclick();return true})()');
    await page.until(`window.locationCombatState?.characters.find(person=>person.character_id===${observer.id})?.equipped_devices?.pnv1p`, 'Активный ПНВ получен по сети');
    await openAppearance();
    assert.equal(await page.evaluate(`${positionField('visorPosition')}.checkVisibility()`), false);
    await selectPosition('nvgPosition', 'up');
    await page.until(`${rig}?.userData.characterDeviceModels?.pnv1p==="pnv1p_raised_fixed_visor"`, 'ПНВ визуально поднят на модели');
    assert.equal(await page.evaluate(hasRaisedVisor), false);
    const raisedDevice = (await request(observerUrl+'/portable-lights', null, token, 'GET')).lights.find(light=>light.kind==='nvg');
    assert.equal(raisedDevice.binding.on, true, 'Положение модели ПНВ не отключает прибор');
    await selectPosition('nvgPosition', 'down');
    await page.until(`${rig}?.userData.characterDeviceModels?.pnv1p==="pnv1p_fixed_visor"`, 'ПНВ визуально опущен на модели');
    await page.evaluate('window.closeCharacterSheet();true');

    const torch = item('Налобный фонарик', 'test-time-headlamp');
    torch.lightPower = {uses_left:1, elapsed_seconds:0};
    const holder = await request(api+'/characters', {name:'Неподвижный фонарь', data:{
        inventory:{pockets:[torch]},
    }}, token);
    const holderPlacement = await request(loc+'/spawn_character', {character_id:holder.id,tile_x:43,tile_y:49}, token);
    await request(loc+'/characters/'+holder.id+'/facing', {facing_x:1,facing_y:0}, token, 'PATCH');
    const scene = await request(loc, null, token, 'GET');
    await request(loc, {lighting:{...scene.lighting,mode:'world'}}, token, 'PUT');
    const pos = await page.evaluate(`(()=>{
        const {renderer,controls,camera,characters}=nvgScene;
        const actor=characters.get(${observer.id}).model.position;
        controls.enableDamping=false;controls.target.copy(actor);camera.position.copy(actor);
        camera.position.y+=7;camera.position.x-=5;camera.position.z+=5;controls.update();camera.updateMatrixWorld();
        const point=actor.clone();point.y+=.9;point.project(camera);
        const rect=renderer.domElement.getBoundingClientRect();
        return {x:rect.left+(point.x+1)*rect.width/2,y:rect.top+(1-point.y)*rect.height/2};
    })()`);
    for (const type of ['mousePressed','mouseReleased']) {
        await page.call('Input.dispatchMouseEvent', {type,...pos,button:'right',buttons:type==='mousePressed'?2:0,clickCount:1});
    }
    await page.until('Array.from(document.querySelectorAll("#combat-action-menu button")).some(button=>button.textContent.includes("От первого лица"))', 'Открыто меню персонажа');
    await page.evaluate('Array.from(document.querySelectorAll("#combat-action-menu button")).find(button=>button.textContent.includes("От первого лица")).click();true');
    await page.until('nvgScene.renderer.domElement.dataset.nightVision==="pnv1p"', 'ПНВ от первого лица');
    const gain = () => page.evaluate('Number(nvgScene.renderer.domElement.style.getPropertyValue("--nvg-brightness"))');
    const dayGain = await gain();
    const shot = async name => fs.writeFileSync(path.join(safeSession.artifacts,name+'.png'),
        Buffer.from((await page.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
    await shot('nvg-day');
    // Перемотка назад меняет освещение, не расходуя питание.
    await time(120);
    await page.until('Number(nvgScene.renderer.domElement.style.getPropertyValue("--nvg-brightness"))>1.2', 'Ночное усиление после смены времени');
    assert.ok(await gain() > dayGain);
    await request(api+'/weather', {fog:{enabled:false}}, token, 'PATCH');
    await page.until('nvgScene.scene.fog.density===0', 'Ясная ночь');
    await shot('nvg-night');
    await request(api+'/weather', {fog:{enabled:true,intensity:.6}}, token, 'PATCH');
    await page.until('Math.abs(nvgScene.scene.fog.density-(.15+1.45*.6)/25)<.001', 'Туман не привязан к точке взгляда');
    for (const operation of ['prepare','toggle']) {
        const holderUrl = `/lobbies/characters/${holder.id}`;
        const state = await request(holderUrl, null, token, 'GET');
        await request(holderUrl+'/portable-lights', {
            operation,path:['inventory','pockets',0],source_id:torch.id,mount:'head',
            character_revision:state.data._revision,
        }, token);
    }
    const sources = `window.locationCombatState?.characters.find(person=>person.character_id===${holder.id})?.portable_lights`;
    await page.until(`${sources}?.length===1`, 'Фонарь включён и виден на сцене');
    await page.until('Number(document.querySelector(".location-first-person").style.getPropertyValue("--nvg-glare-opacity"))>.4', 'Луч даёт засвет в ПНВ');
    assert.equal(await page.evaluate(`window.locationCombatState.characters.find(person=>person.character_id===${observer.id}).portable_illumination.nvg_blindness`),0);
    const glareVeil = 'Number(document.querySelector(".location-first-person").style.getPropertyValue("--nvg-glare-veil"))';
    await page.until(`${glareVeil}>.8`, 'Прямой луч снижает контраст по всему полю зрения');
    await shot('nvg-fog-torch');
    const look = (x, y) => request(loc+'/characters/'+observer.id+'/facing', {facing_x:x,facing_y:y}, token, 'PATCH');
    const glareX = 'parseFloat(document.querySelector(".location-first-person").style.getPropertyValue("--nvg-glare-x"))';
    await look(-3, 1);
    await page.until(`Math.abs(${glareX}-50)>10 && ${glareVeil}>.7`, 'Сильный засвет сохраняется при смещении линзы в сторону');
    await shot('nvg-fog-torch-off-axis');
    await look(-1, 0);
    await page.until(`Math.abs(${glareX}-50)<5`, 'Линза вернулась в центр');
    const moveLamp = async distance => {
        await request(loc+'/spawn_character', {character_id:holder.id,tile_x:45-distance,tile_y:49,force_relocate:true}, token);
        await page.until(`window.locationCombatState?.characters.find(person=>person.character_id===${holder.id})?.x===${45-distance}`,
            `Фонарь переставлен на ${distance} м`);
    };
    for (const distance of [1, 8, 16, 24]) {
        await moveLamp(distance);
        await page.until(`${glareVeil}>.75`, `Прямой засвет сохраняется на ${distance} м`);
    }
    await moveLamp(27);
    await page.until(`${glareVeil}===0`, 'За дальностью луча засвет пропадает');
    await moveLamp(2);
    await page.until(`${glareVeil}>.75`, 'Засвет вернулся при приближении фонаря');
    const face = x => request(loc+'/characters/'+holder.id+'/facing', {facing_x:x,facing_y:0}, token, 'PATCH');
    await face(-1);
    await page.until('!document.querySelector(".location-first-person").style.getPropertyValue("--nvg-glare-opacity")', 'Засвет пропал после поворота фонаря');
    await face(1);
    await page.until('Number(document.querySelector(".location-first-person").style.getPropertyValue("--nvg-glare-opacity"))>.9', 'Прямой луч даёт сильный засвет');
    await request(loc+'/combat/start', {
        location_character_ids:[holderPlacement.location_character_id,placement.location_character_id],
        initiator_location_character_id:holderPlacement.location_character_id,initiator_first:true,
    }, token);
    await page.until(`window.locationCombatState.characters.find(person=>person.character_id===${observer.id}).portable_illumination.nvg_blindness===100`, 'Ослепление в бою');
    await page.evaluate(`window.openCharacterSheet(${observer.id},'basic').then(()=>true)`);
    await page.until('document.querySelector("[data-nvg-blindness]")?.checkVisibility()', 'Слепота 100 в эффектах листа');
    await page.evaluate('window.closeCharacterSheet();true');
    await time(130);
    await page.until(`${sources}?.length===0`, 'Фонарь погас по часам без перемещения');
    assert.equal(await page.evaluate(`window.locationCombatState.characters.find(person=>person.character_id===${observer.id}).portable_illumination.nvg_blindness`),0);
    await shot('nvg-fog');
    await page.evaluate('Array.from(document.querySelectorAll(".location-first-person button")).find(button=>button.textContent==="Вернуться на карту").click();true');
    await request(api+'/weather', {fog:{enabled:false}}, token, 'PATCH');
    const views = await page.evaluate(`(async()=>{
        const appearance = await import('/static/js/characterAppearance.js');
        const T = await import('three');
        const {scene,renderer,characters} = nvgScene;
        const actor = characters.get(${observer.id});
        const model = actor.humanAppearanceModel;
        const helmets = ['kysa_2','gusar','shz_13m','karbovanets','volk_a'];
        const devices = ['pnv1p','sidr','supernova','flashlight_visor','pnv1p_raised','sidr_raised','supernova_raised','raised_visor'];
        const camera = new T.PerspectiveCamera(24, renderer.domElement.width/renderer.domElement.height,.03,90);
        const forward = new T.Vector3(Math.sin(actor.model.rotation.y),0,Math.cos(actor.model.rotation.y));
        const side = new T.Vector3(forward.z,0,-forward.x);
        const center = actor.model.position.clone().add(new T.Vector3(0,1.735,0)).addScaledVector(forward,.08);
        const tile = 216, canvas = document.createElement('canvas');
        canvas.width = devices.length*tile; canvas.height = helmets.length*tile;
        const context = canvas.getContext('2d');
        const ambient = scene.children.find(node=>node.isAmbientLight);
        const oldIntensity = ambient.intensity;
        ambient.intensity = .58;
        const key = new T.DirectionalLight(0xfff1de, 1.1);
        key.position.copy(center).addScaledVector(forward,2).add(new T.Vector3(0,2,0));
        key.target.position.copy(center);
        scene.add(key,key.target);
        const views = [];
        try {
            for (const [front,profile] of [[1,.12],[.15,1],[.15,-1]]) {
                camera.position.copy(center).addScaledVector(forward,front).addScaledVector(side,profile);
                camera.lookAt(center);
                for (const [row,helmet] of helmets.entries()) for (const [column,device] of devices.entries()) {
                    const visorRaised = device === 'raised_visor';
                    appearance.applyCharacterAppearanceModel(model, {gear:['helmet_'+helmet],visorPosition:visorRaised?'up':'down'}, 'standing',
                        {immediate:true,devices:visorRaised?{}:{[device]:device.endsWith('_raised')?null:'#9ee867'}});
                    if (visorRaised) {
                        const parts = model.getObjectByName('gear_helmet_'+helmet)?.children || [];
                        if (!parts.some(part => part.morphTargetInfluences?.[part.morphTargetDictionary?.raised_visor] === 1)) {
                            throw Error('Забрало не поднялось: '+helmet);
                        }
                    } else if (!model.userData.characterDeviceModels[device]?.endsWith('_fixed_visor')) {
                        throw Error('Нет посадки '+helmet+' / '+device);
                    }
                    scene.updateMatrixWorld(true);
                    renderer.render(scene,camera);
                    const image = renderer.domElement, crop = Math.min(image.width,image.height);
                    context.drawImage(image, (image.width-crop)/2, (image.height-crop)/2, crop, crop,
                        column*tile,row*tile,tile,tile);
                    context.fillStyle='#19201b';context.fillRect(column*tile,(row+1)*tile-25,tile,25);
                    context.fillStyle='#f3f1e7';context.font='12px sans-serif';
                    context.fillText(helmet+' / '+device,column*tile+7,(row+1)*tile-8);
                }
                views.push(canvas.toDataURL('image/png').split(',')[1]);
            }
        } finally {
            scene.remove(key,key.target);
            ambient.intensity=oldIntensity;
            appearance.applyCharacterAppearanceModel(model, actor.model.userData.characterAppearance, 'standing',
                {immediate:true,devices:actor.model.userData.characterDevices});
        }
        return views;
    })()`);
    for (const [index,name] of ['visor-front','visor-right','visor-left'].entries()) {
        fs.writeFileSync(path.join(safeSession.artifacts,name+'.png'),Buffer.from(views[index],'base64'));
    }
    console.log('ПНВ в локации: дневное и ночное усиление, туман, разряд фонаря без движения и установка ПНВ на встроенное забрало.');
};
