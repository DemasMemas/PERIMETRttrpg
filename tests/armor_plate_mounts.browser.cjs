const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

async function backpackDimensions(page, characterModel, includeLoader = false) {
    return page.evaluate(`(()=>{
        const actor = ${characterModel};
        actor.updateMatrixWorld(true);
        const pack = actor.getObjectByName('equipment_backpack');
        const solid = pack.children.filter(mesh =>
            ['backpack_canvas', 'backpack_lid', 'backpack_pocket', 'backpack_frame', 'backpack_pull'].includes(mesh.name));
        if (${includeLoader}) solid.push(actor.getObjectByName('vest_wood'));
        const samples = solid.flatMap(mesh => {
            const count = mesh.geometry.getAttribute('position').count;
            return Array.from({length: 9}, (_, i) => mesh.localToWorld(
                mesh.getVertexPosition(Math.floor(i * (count - 1) / 8), actor.position.clone())));
        });
        const references = samples.slice(0, 9);
        return samples.flatMap(point => references.map(reference => point.distanceTo(reference)));
    })()`);
}

function assertBackpackDimensions(initial, actual, label) {
    assert.ok(initial.length > 0);
    assert.equal(actual.length, initial.length, label);
    const deviation = Math.max(...actual.map((length, i) => Math.abs(length - initial[i])));
    assert.ok(deviation < .0001, `${label}. Изменение размера на ${deviation * 1000} мм`);
}

module.exports = async ({page, request, token, lobby, offered, loc, npc, safeSession}) => {
    assert.equal(process.env.VTT_SAFE_SCENARIO, 'equipment');
    assert.ok(safeSession.verified);
    const pouch = offered.global.find(template => template.category === 'pouch'
        && template.attributes?.slots?.some(slot => slot.type === 'armor_plate'));
    const vest = offered.global.find(template => template.category === 'vest' && template.attributes?.modular
        && template.attributes.discount_pouch_type === pouch?.subcategory && template.attributes.total_capacity >= 9);
    const front = offered.global.find(template => template.name === 'Бронеплита Барьер-1');
    const back = offered.global.find(template => template.name === 'Бронеплита Гора-4');
    assert.ok(pouch && vest && front && back, 'В каталоге есть разгрузка и два подходящих вида плит');
    const item = (template,id) => ({id,templateId:template.id,name:template.name,category:template.category,
        attributes:structuredClone(template.attributes),weight:template.weight,volume:template.volume,quantity:1});
    const plate = (template,id) => ({...item(template,id),durability:template.attributes.durability,
        maxDurability:template.attributes.max_durability,stage:1});
    const belt = offered.global.find(template => template.category === 'belt');
    const ammunition = offered.global.find(template => template.category === 'ammo' && template.name === '9x19');
    assert.ok(belt && ammunition);
    const readCharacter = id => request('/lobbies/characters/'+id,null,token,'GET');
    const loadBandolier = async (character, placement, equippedBelt) => {
        await request(loc+'/professional-modification',{
            actor_location_character_id:placement.location_character_id,specialist_character_id:npc.id,
            target_path:['equipment','belt'],item_id:equippedBelt.id,rule_id:'armor-g74',execute:true,
            operation_id:'vest-bandolier-'+character.id,actor_revision:(await readCharacter(character.id)).data._revision,
            specialist_revision:(await readCharacter(npc.id)).data._revision,
        },token);
        const {data} = await readCharacter(character.id);
        const index = data.inventory.pockets.findIndex(entry => entry.id === 'bandolier-test-ammo');
        await request('/lobbies/characters/'+character.id+'/belt-attachment',{
            operation:'mount',kind:'cartridge',belt_id:equippedBelt.id,character_revision:data._revision,quantity:50,
            source:{path:['inventory','pockets',index],snapshot:data.inventory.pockets[index]},
        },token);
    };
    const plateBelt = item(belt,'plate-belt');
    const owner = await request(`/lobbies/${lobby.id}/characters`,{name:'Испытатель передней и задней бронеплиты',data:{
        equipment:{belt:plateBelt,vest:{...item(vest,'plate-vest'),model:vest.id,pouches:[]}},
        inventory:{money:100000,pockets:[item(pouch,'plate-pouch-front'),item(pouch,'plate-pouch-back'),
            item(pouch,'plate-pouch-extra'),
            plate(front,'plate-front'),plate(back,'plate-back'),
            {...item(ammunition,'bandolier-test-ammo'),quantity:50}],backpack:[]},
    }},token);
    const ownerPlacement = await request(loc+'/spawn_character',{character_id:owner.id,tile_x:47,tile_y:48},token);
    await loadBandolier(owner, ownerPlacement, plateBelt);
    const read = () => readCharacter(owner.id);
    const openInventory = () => page.evaluate(`window.openCharacterSheet(${owner.id},'inventory').then(()=>true)`);
    await openInventory();
    for (const [index,template] of [front,back].entries()) {
        await page.evaluate('window.addVestPouch();true');
        await page.until("document.querySelector('#pouch-select-modal select option')",'Подсумок для плиты в выборе');
        await page.evaluate("document.querySelector('#pouch-select-modal .pouch-confirm').click();true");
        const pouchPath = ['equipment','vest','pouches',index];
        const mount = `[data-path="${pouchPath.join(',')}"] button[onclick*="installModuleFromSlot"]`;
        await page.until(`document.querySelector(${JSON.stringify(mount)})?.getClientRects().length`,'Крепление плиты в разгрузке');
        await page.evaluate(`document.querySelector(${JSON.stringify(mount)}).click();true`);
        await page.until(`Array.from(document.querySelectorAll('#universal-module-select option')).some(option=>option.textContent===${JSON.stringify(template.name)})`,'Выбор нужной бронеплиты');
        await page.evaluate(`(async()=>{const select=document.querySelector('#universal-module-select');
            select.value=Array.from(select.options).find(option=>option.textContent===${JSON.stringify(template.name)}).value;
            await document.querySelector('#confirm-universal-module').onclick();return true})()`);
    }
    const saved = await read();
    assert.deepEqual(saved.data.equipment.vest.pouches.map(entry=>[entry.id,entry.installedModules[0].id]),
        [['plate-pouch-front','plate-front'],['plate-pouch-back','plate-back']]);
    assert.deepEqual(saved.data.inventory.pockets.map(entry=>entry.id),['plate-pouch-extra']);
    await page.evaluate('window.addVestPouch();true');
    await page.until("!document.querySelector('#pouch-select-modal') && document.body.innerText.includes('Нет подходящих свободных креплений')",
        'Третий подсумок отсутствует в выборе даже при свободном объёме');
    const invalid = structuredClone(saved.data);
    invalid.equipment.vest.pouches.push(invalid.inventory.pockets.pop());
    await assert.rejects(request('/lobbies/characters/'+owner.id,{data:invalid},token,'PUT'), /двух подсумков/);
    await page.evaluate('window.closeCharacterSheet();true');
    await openInventory();
    const expectProtection = (front,back) => page.until(`(()=>{const summary=document.querySelector('[data-vest-protection]');
        return summary?.getClientRects().length&&summary.textContent.includes('перед ${front}%, спина ${back}%')})()`,
    `Защита плит в листе ${front}% / ${back}%`);
    await expectProtection(15,40);
    assert.deepEqual(await page.evaluate("Array.from(document.querySelectorAll('[data-plate-position]'), label=>label.textContent)"),
        ['Спереди','Сзади']);
    const updateVest = async (edit) => {
        await page.evaluate('window.closeCharacterSheet();true');
        const {data} = await read();
        edit(data.equipment.vest);
        await request('/lobbies/characters/'+owner.id,{data},token,'PUT');
        await openInventory();
    };
    await updateVest(worn => {
        delete worn.pouches[0].type;
        const plate = worn.pouches[1].installedModules[0];
        plate.protection = {physical:55};
        plate.stage = 4;
    });
    await expectProtection(15,44);
    await updateVest(worn => { worn.protectionDisabled = true; });
    await expectProtection(0,0);
    const disabled = (await read()).data.equipment.vest;
    assert.deepEqual(disabled.pouches.map(entry=>entry.installedModules[0].id),['plate-front','plate-back']);
    await page.evaluate('window.closeCharacterSheet();true');
    const api = '/lobbies/' + lobby.id;
    const tactical = offered.global.find(template => template.category === 'vest' && template.attributes?.loader_attachment);
    const feeder = offered.global.find(template => template.name === 'Снаряжатель магазина');
    const ready = offered.global.find(template => template.name === 'Разгрузка ВиТ-101');
    const medical = offered.global.find(template => template.category === 'pouch' && template.subcategory === 'Медицинский');
    const backpack = offered.global.find(template => template.category === 'backpack' && template.name === 'Рюкзак');
    assert.ok(tactical && feeder && ready && belt && medical && ammunition && backpack);
    const equippedBelt = {
        ...item(belt,'belt-for-rig'),
        pouches:[{...item(medical,'belt-medical'),subcategory:medical.subcategory}],
    };
    const wearer = await request(api+'/characters',{name:'Испытатель разгрузки',data:{
        appearance:{top:'sweater'},
        equipment:{vest:{...item(ready,'ready-vest'),model:ready.id},
            belt:equippedBelt},
        inventory:{money:100000,pockets:[item(tactical,'tactical-vest'),item(feeder,'feeder-real'),
            {...item(ammunition,'bandolier-test-ammo'),quantity:50}, item(backpack,'test-standard-backpack')]},
    }},token);
    const wearerPlacement = await request(loc+'/spawn_character',{character_id:wearer.id,tile_x:47,tile_y:49},token);
    const readWearer = () => readCharacter(wearer.id);
    await loadBandolier(wearer, wearerPlacement, equippedBelt);
    await request(loc+'/spawn_character',{character_id:wearer.id,tile_x:43,tile_y:47,force_relocate:true},token);
    await page.evaluate("(async()=>{window.vestScene=(await import('/static/js/locationScene.js')).sceneGraphicsForTest();return true})()");
    const worn = `vestScene.characters.get(${wearer.id})?.humanAppearanceModel`;
    await page.until(`${worn}?.getObjectByName('equipment_vest_harness')?.children.length > 0
        && ${worn}?.getObjectByName('pouch_medical')?.visible
        && JSON.parse(${worn}.userData.characterAppearanceSignature)[0].vest.pouches.length===10`,
    'ВиТ-101 с десятью штатными подсумками и медицинский подсумок пояса на модели');
    const capture = async (name, who, posture, {rear = false, side = false, lid = false} = {}) => {
        await page.evaluate(`(()=>{
            const {camera,controls}=vestScene, actor=vestScene.characters.get(${who.id}).model;
            controls.enableDamping=false;
            controls.target.copy(actor.position).add({x:0,y:${posture==='prone'?.31:posture==='sitting'?.83:1.28},z:${posture==='prone'?.52:0}});
            camera.position.copy(controls.target).add({x:${side?1.52:.86},y:${side?.07:posture==='prone'?.81:.30},
                z:${side?.32:rear?-1.37:1.37}});
            if (${lid}) {
                controls.target.copy(actor.position).add({x:0,y:1.465,z:-.215});
                camera.position.copy(controls.target).add({x:${side?.53:.31},y:.24,z:${side?-.22:-.56}});
            }
            controls.update();return true;
        })()`);
        fs.writeFileSync(path.join(safeSession.artifacts,name+'.png'),
            Buffer.from((await page.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
    };
    await request(loc+'/characters/'+owner.id+'/facing',{facing_x:0,facing_y:1},token,'PATCH');
    await request(loc+'/characters/'+wearer.id+'/facing',{facing_x:0,facing_y:1},token,'PATCH');
    await page.until(`JSON.parse(${worn}.userData.characterAppearanceSignature)[0].belt.ammo.length===50
        && ${worn}.getObjectByName('equipment_bandolier')?.parent.name==='equipment_vest_harness'`,
    'Полный патронташ с 50 патронами надет с ВиТ-101');
    assert.ok(await page.evaluate(`(()=>{
        const panel=${worn}.getObjectByName('equipment_bandolier');
        return panel.children.length>0 && panel.children.every(mesh=>{
            mesh.geometry.computeBoundingBox();
            const {min,max}=mesh.geometry.boundingBox;
            return mesh.isSkinnedMesh && min.x>-.16 && max.x<.16 && min.z>.1;
        });
    })()`), 'Настил патронташа и патроны закреплены на передней части разгрузки');
    await page.until("!document.body.innerText.includes('Нет подходящих свободных креплений')", 'Уведомления закрылись');
    await capture('vest-ready', wearer, 'standing');
    await capture('vest-bandolier-side', wearer, 'standing', {side:true});
    await page.until(`vestScene.characters.get(${owner.id})?.humanAppearanceModel
        ?.getObjectByName('equipment_bandolier')?.parent.name==='equipment_vest_harness'`,
    'Патронташ закреплён поверх переднего кармана бронеплиты');
    await capture('vest-front-plate', owner, 'standing');
    await capture('vest-back-plate', owner, 'standing', {rear:true});
    const plateModel = `vestScene.characters.get(${owner.id})?.humanAppearanceModel`;
    const plateDimensions = () => page.evaluate(`(()=>{
        const model=${plateModel};
        model.updateMatrixWorld(true);
        const nylon=model.getObjectByName('vest_nylon');
        const points=nylon.geometry.getAttribute('position');
        // Плечевые лямки выше этой отметки. Из двух нижних кромок берём
        // точки обоих карманов и проверяем их вместе с патронташем.
        const samples=[[],[]];
        for(let i=0;i<points.count;i++){
            if(points.getY(i)>=1.285)continue;
            samples[points.getZ(i)>.046?0:1].push(i);
        }
        if(samples.some(indices=>indices.length<10))return [];
        const vertices=samples.flatMap(indices=>Array.from({length:9},(_,i)=>
            nylon.localToWorld(nylon.getVertexPosition(indices[Math.floor(i*(indices.length-1)/8)],model.position.clone()))));
        const bandolier=model.getObjectByName('equipment_bandolier').getObjectByName('vest_nylon');
        const onPlate=bandolier.localToWorld(bandolier.getVertexPosition(30,model.position.clone()));
        return [...vertices,onPlate].flatMap(point=>vertices.map(vertex=>point.distanceTo(vertex)));
    })()`);
    const standPlateDimensions = await plateDimensions();
    for (const posture of ['sitting', 'prone']) {
        await request(loc+'/characters/'+owner.id+'/posture',{posture},token,'PATCH');
        await page.until(`${plateModel}?.userData.characterAppearancePose==='${posture}'`, 'Подсумки в позе '+posture);
        await new Promise(resolve=>setTimeout(resolve,posture==='prone'?2200:1400));
        assertBackpackDimensions(standPlateDimensions, await plateDimensions(), 'Подсумки для плит и патронташ в позе '+posture);
    }
    await page.evaluate(`window.openCharacterSheet(${wearer.id},'inventory').then(()=>true)`);
    const backpackEquip = `Array.from(document.querySelectorAll('#sheet-tab-inventory .inventory-item-grid'))
        .find(row=>row.querySelector('strong')?.textContent==='Рюкзак')?.querySelector('[data-widget-key=equip]')`;
    await page.until(`${backpackEquip}?.checkVisibility()`, 'Кнопка надевания рюкзака');
    await page.evaluate(`${backpackEquip}.click();true`);
    const backpackBody = `${worn}?.getObjectByName('backpack_canvas')`;
    await page.until(`${backpackBody}?.visible && ${backpackBody}.skeleton===${worn}.getObjectByName('base').skeleton`,
        'Надетый рюкзак использует скелет персонажа на игровой карте');
    assert.equal((await readWearer()).data.equipment.backpack.id, 'test-standard-backpack');
    assert.ok(await page.evaluate(`(()=>{
        const positions=${worn}.getObjectByName('backpack_pull').geometry.getAttribute('position');
        const rightSide=[];
        for(let i=0;i<positions.count;i++) if(positions.getX(i)>.14) rightSide.push(positions.getY(i));
        return rightSide.length>0 && Math.max(...rightSide)<1.24;
    })()`), 'Язычок основного отсека находится у нижнего края молнии');
    await page.evaluate('window.closeCharacterSheet();true');
    await capture('backpack-standing-rear', wearer, 'standing', {rear:true});
    await capture('backpack-standing-side', wearer, 'standing', {side:true});
    await capture('backpack-standing-front', wearer, 'standing');
    await page.evaluate(`window.openCharacterSheet(${wearer.id},'equipment').then(()=>true)`);
    await page.evaluate("document.querySelector('.equipment-panel-tab[data-panel=appearance]').click();true");
    await page.until("document.querySelector('[data-character-appearance-preview] canvas')?.checkVisibility()",
        'Предпросмотр снаряжения во вкладке Внешность');
    fs.writeFileSync(path.join(safeSession.artifacts,'vest-appearance.png'),
        Buffer.from((await page.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
    const [previewX, previewY] = await page.evaluate(`(()=>{
        const rect=document.querySelector('[data-character-appearance-preview] canvas').getBoundingClientRect();
        return [Math.round(rect.left+8), Math.round(rect.top+rect.height*.48)];
    })()`);
    await page.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:previewX,y:previewY});
    await page.call('Input.dispatchMouseEvent',{type:'mousePressed',x:previewX,y:previewY,button:'left',buttons:1,clickCount:1});
    await page.call('Input.dispatchMouseEvent',{type:'mouseMoved',x:previewX+180,y:previewY,button:'left',buttons:1});
    await page.call('Input.dispatchMouseEvent',{type:'mouseReleased',x:previewX+198,y:previewY,button:'left',buttons:0,clickCount:1});
    fs.writeFileSync(path.join(safeSession.artifacts,'backpack-appearance-rear.png'),
        Buffer.from((await page.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
    const colorControl = `document.querySelector('[name="appearance.backpackColor"]')`;
    await page.until(`${colorControl}?.checkVisibility() && ${colorControl}.value==='olive'`,
        'Цвет надетого рюкзака доступен в настройках внешности');
    const beforeColor = await page.evaluate(`(()=>({
        mesh:${backpackBody}.uuid,
        material:${backpackBody}.material.uuid,
        shadowPose:${worn}.userData.shadowPoseRevision,
    }))()`);
    await page.evaluate(`(()=>{
        const control=${colorControl};
        control.value='navy';
        control.dispatchEvent(new Event('change',{bubbles:true}));
        return true;
    })()`);
    const displayHex = mesh => `${mesh}?.material.color.getHexString()`;
    await page.until(`${displayHex(backpackBody)}==='2b4160'
        && ${displayHex(`${worn}.getObjectByName('backpack_pocket')`)}==='233651'
        && ${displayHex(`${worn}.getObjectByName('backpack_pull')`)}==='7a7768'`,
    'Карта обновляет цвет ткани и сохраняет цвет фурнитуры');
    assert.deepEqual(await page.evaluate(`(()=>({
        mesh:${backpackBody}.uuid,
        material:${backpackBody}.material.uuid,
        shadowPose:${worn}.userData.shadowPoseRevision,
    }))()`), beforeColor, 'Перекраска переиспользует геометрию, материал и солнечную тень');
    assert.equal((await readWearer()).data.appearance.backpackColor,'navy');
    fs.writeFileSync(path.join(safeSession.artifacts,'backpack-navy-appearance.png'),
        Buffer.from((await page.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
    await page.evaluate('window.closeCharacterSheet();true');
    await capture('backpack-navy-rear', wearer, 'standing', {rear:true});
    await page.evaluate(`window.openCharacterSheet(${wearer.id},'inventory').then(()=>true)`);
    await page.evaluate("window.equipVestFromInventory(['inventory','pockets',0]).then(()=>true)");
    const mountButton = 'button[onclick*="installModuleFromSlot"][onclick*="vest_loader"]';
    await page.until(`document.querySelector(${JSON.stringify(mountButton)})?.getClientRects().length`, 'Пустое крепление на «Тактике»');
    await page.evaluate(`document.querySelector(${JSON.stringify(mountButton)}).click();true`);
    await page.until("document.querySelector('#universal-module-select option')?.textContent==='Снаряжатель магазина'",
        'Крепление принимает снаряжатель магазина');
    await page.evaluate(`(async()=>{document.querySelector('#universal-module-select').selectedIndex=0;
        await document.querySelector('#confirm-universal-module').onclick();return true})()`);
    await page.until(`${worn}?.getObjectByName('vest_wood')?.visible`, 'Закреплённый снаряжатель появился в игровой сцене');
    assert.ok(await page.evaluate(`(()=>{
        const loader=${worn}.getObjectByName('vest_wood');
        loader.geometry.computeBoundingBox();
        return loader.geometry.boundingBox.max.z<0;
    })()`), 'На «Тактике» крепление снаряжателя освобождает место для передних рядов');
    const mounted = await readWearer();
    assert.equal(mounted.data.equipment.vest.installedModules[0].id,'feeder-real');
    assert.ok(!mounted.data.inventory.pockets.some(entry=>entry.id==='feeder-real'));
    await page.evaluate('window.closeCharacterSheet();true');
    const standingDimensions = await backpackDimensions(page, worn, true);
    for (const posture of ['standing','sitting','prone']) {
        if (posture !== 'standing') await request(loc+'/characters/'+wearer.id+'/posture',{posture},token,'PATCH');
        await page.until(`${worn}?.userData.characterAppearancePose==='${posture}'
            && ${worn}.getObjectByName('vest_wood')?.visible && ${backpackBody}?.visible`,
        'Разгрузка и рюкзак видны в позе '+posture);
        if (posture !== 'standing') await new Promise(resolve=>setTimeout(resolve,1200));
        assertBackpackDimensions(standingDimensions, await backpackDimensions(page, worn, true),
            'Рюкзак и крепление снаряжателя в позе '+posture);
        await capture('vest-game-'+posture, wearer, posture);
        if (posture !== 'standing') await capture('vest-bandolier-side-'+posture, wearer, posture, {side:true});
        if (posture !== 'standing') await capture('backpack-'+posture+'-rear', wearer, posture, {rear:true});
    }
    await page.evaluate(`window.openCharacterSheet(${wearer.id},'inventory').then(()=>true)`);
    await page.evaluate("window.universalUninstallModuleByPath(['equipment','vest'],'vest_loader').then(()=>true)");
    await page.until(`${worn}?.getObjectByName('equipment_vest_harness') && !${worn}.getObjectByName('vest_wood')`,
        'Снятый снаряжатель исчез с модели');
    assert.ok((await readWearer()).data.inventory.backpack.some(entry=>entry.id==='feeder-real'));
    const removeBackpack = `document.querySelector('button[onclick="unequipBackpack()"]')`;
    await page.until(`${removeBackpack}?.checkVisibility()`, 'Кнопка снятия рюкзака');
    await page.evaluate(`${removeBackpack}.click();true`);
    await page.until(`!${worn}.getObjectByName('equipment_backpack')`, 'Снятый рюкзак исчез с модели');
    const takenOff = (await readWearer()).data;
    assert.ok(takenOff.inventory.pockets.find(entry=>entry.id==='test-standard-backpack')
        .contents.some(entry=>entry.id==='feeder-real'));
    await page.evaluate(`window.closeCharacterSheet();window.openCharacterSheet(${wearer.id},'equipment').then(()=>true)`);
    await page.evaluate("document.querySelector('.equipment-panel-tab[data-panel=appearance]').click();true");
    await page.until(`${colorControl}?.closest('label')?.hidden && ${colorControl}.value==='navy'`,
        'Настройка скрывается, а выбранный цвет сохранён');
    await page.evaluate('window.closeCharacterSheet();true');
    const standalone = await request(api+'/characters',{name:'Проверка рюкзака без разгрузки',data:{
        appearance:{top:'gorka'}, equipment:{backpack:item(backpack,'standalone-backpack')},
    }},token);
    await request(loc+'/spawn_character',{character_id:standalone.id,tile_x:43,tile_y:45},token);
    await request(loc+'/characters/'+standalone.id+'/facing',{facing_x:0,facing_y:1},token,'PATCH');
    await page.until(`vestScene.characters.get(${standalone.id})?.humanAppearanceModel
        ?.getObjectByName('equipment_backpack')?.children.length>0`, 'Рюкзак отображается на «Горке» без разгрузки');
    await capture('backpack-gorka-rear', standalone, 'standing', {rear:true});
    const variants = [
        ['Сумка','satchel'], ['Вещмешок','drawstring'], ['Спортивный рюкзак','sport'],
        ['Разгрузочный рюкзак','load_bearing'], ['Большой рюкзак','large'], ['БФРР','bfrr'],
    ];
    const standModel = `vestScene.characters.get(${standalone.id})?.humanAppearanceModel`;
    const setBackpackPosture = async posture => {
        await request(loc+'/characters/'+standalone.id+'/posture',{posture},token,'PATCH');
        await page.until(`${standModel}?.userData.characterAppearancePose==='${posture}'`,
            'Рюкзак в позе '+posture);
    };
    let frameDimensions;
    for (const [name, model] of variants) {
        const template = offered.global.find(entry => entry.category === 'backpack' && entry.name === name);
        assert.ok(template, `Модель ${name} есть в каталоге`);
        const {data} = await readCharacter(standalone.id);
        data.equipment.backpack = item(template, 'backpack-' + model);
        data.appearance.backpackColor = 'khaki';
        await request('/lobbies/characters/'+standalone.id,{data},token,'PUT');
        await page.until(`${displayHex(`${standModel}?.getObjectByName('backpack_canvas')`)}==='99845c'
            && JSON.parse(${standModel}.userData.characterAppearanceSignature)[0].gear.includes('backpack_${model}')`,
        'На карте видна экипированная модель «'+name+'» в выбранном цвете');
        assert.ok(await page.evaluate(`(()=>{
            return ${standModel}.getObjectByName('equipment_backpack').children.every(({geometry})=>{
                geometry.computeBoundingBox();
                const {min,max}=geometry.boundingBox;
                return min.y>.9 && max.y<1.6 && [...min,...max].every(Number.isFinite);
            });
        })()`), `Геометрия «${name}» имеет конечные размеры`);
        await capture('backpack-'+model+'-rear', standalone, 'standing', {rear:true});
        if (model === 'large') {
            assert.ok(await page.evaluate(`(()=>{
                const pack=${standModel}.getObjectByName('equipment_backpack');
                const positions=name=>{
                    const attribute=pack.getObjectByName('backpack_'+name).geometry.getAttribute('position');
                    return new Set(Array.from({length:attribute.count}, (_,i)=>
                        [attribute.getX(i),attribute.getY(i),attribute.getZ(i)].map(value=>value.toFixed(5)).join(',')));
                };
                const hem=[...positions('piping')];
                const body=positions('canvas'), lid=positions('lid');
                return hem.filter(vertex=>body.has(vertex)).length>=8 && hem.filter(vertex=>lid.has(vertex)).length>=8;
            })()`), 'Корпус, кант и клапан большого рюкзака сходятся по общему шву');
            await capture('backpack-large-lid', standalone, 'standing', {lid:true});
            await capture('backpack-large-lid-side', standalone, 'standing', {lid:true, side:true});
        }
        const dimensions = await backpackDimensions(page, standModel);
        if (model === 'bfrr') {
            frameDimensions = dimensions;
            continue;
        }
        for (const posture of ['sitting', 'prone']) {
            await setBackpackPosture(posture);
            await new Promise(resolve=>setTimeout(resolve,1200));
            assertBackpackDimensions(dimensions, await backpackDimensions(page, standModel), name+' в позе '+posture);
            if (model === 'large') await capture('backpack-large-'+posture, standalone, posture, {side:true});
        }
        await setBackpackPosture('standing');
    }
    await page.evaluate(`window.openCharacterSheet(${standalone.id},'equipment').then(()=>true)`);
    await page.evaluate("document.querySelector('.equipment-panel-tab[data-panel=appearance]').click();true");
    await page.until(`${colorControl}?.checkVisibility() && ${colorControl}.value==='khaki'`,
        'Для БФРР доступен выбор цвета во «Внешности»');
    await page.evaluate('window.closeCharacterSheet();true');
    for (const posture of ['sitting','prone']) {
        await setBackpackPosture(posture);
        await page.until(`${standModel}.getObjectByName('backpack_frame')?.visible`, 'Рама БФРР остаётся на модели в позе '+posture);
        await new Promise(resolve=>setTimeout(resolve,1200));
        assertBackpackDimensions(frameDimensions, await backpackDimensions(page, standModel), 'БФРР в позе '+posture);
        await capture('backpack-bfrr-'+posture, standalone, posture, {side:true});
    }
    const fittedSatchel = offered.global.find(entry => entry.category === 'backpack' && entry.name === 'Сумка');
    const {data: layered} = await readWearer();
    layered.equipment.backpack = item(fittedSatchel, 'layered-satchel');
    await request('/lobbies/characters/'+wearer.id,{data:layered},token,'PUT');
    await request(loc+'/characters/'+wearer.id+'/posture',{posture:'standing'},token,'PATCH');
    await page.until(`${worn}?.userData.characterAppearancePose==='standing'
        && ${backpackBody}?.visible && ${worn}.getObjectByName('equipment_bandolier')?.children.length>0`,
    'Лямка сумки отображается вместе с патронташем и разгрузкой');
    await page.until(`(()=>{
        const actor=vestScene.characters.get(${wearer.id});
        const head=actor.humanAppearanceModel.getObjectByName('Head');
        return head.getWorldPosition(head.position.clone()).y > actor.model.position.y + 1.4;
    })()`, 'Персонаж закончил подъём');
    await capture('backpack-satchel-front', wearer, 'standing');
    console.log(JSON.stringify({armorPlateMounts:true,front:15,back:40,damaged:44,disabled:0,physicalInstancesSaved:true}));
};
