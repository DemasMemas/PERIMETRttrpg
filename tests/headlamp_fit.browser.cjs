const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ page, request, token, lobby, offered, loc, npc, safeSession }) => {
    const api = '/lobbies/'+lobby.id;
    const combat = await request(loc+'/combat',null,token,'GET');
    if(combat.status==='active') await request(loc+'/combat/end',{},token);
    const clock = await request(api,null,token,'GET');
    await request(api+'/time',{game_day:clock.game_day+1,game_time_minutes:720},token,'PATCH');
    const item = (name, id) => {
        const t = offered.global.find(entry=>entry.name===name);
        assert.ok(t, name);
        return {id,name,templateId:t.id,category:t.category,itemClass:t.item_class,quantity:1,
            attributes:structuredClone(t.attributes)};
    };
    const lamp = item('Налобный фонарик','fitted-headlamp');
    const character = await request(api+'/characters',{name:'Проверка налобного фонаря',data:{
        appearance:{top:'leather_coat'},equipment:{
            helmet:item('Панама','headwear'),gasMask:item('Противогаз ГП-9В','gasmask'),
        },inventory:{money:100000,pockets:[lamp],backpack:[item('Шлем Витязь 4В76','helmet-shroud')]},
    }},token);
    const url = '/lobbies/characters/'+character.id;
    const placement = await request(loc+'/spawn_character',{character_id:character.id,tile_x:46,tile_y:48},token);
    const rig = `nvgScene.characters.get(${character.id})?.model.getObjectByName('human_appearance')`;
    const open = () => page.evaluate(`window.openCharacterSheet(${character.id},'equipment').then(()=>true)`);
    const tab = name => page.evaluate(`document.querySelector('.equipment-panel-tab[data-panel=${name}]').click();true`);
    const close = () => page.evaluate('window.closeCharacterSheet();true');
    const row = '[data-light-id="fitted-headlamp"]';
    const button = operation => `document.querySelector('${row} [data-light-operation=${operation}]')`;
    const get = () => request(url,null,token,'GET');
    const lights = () => request(url+'/portable-lights',null,token,'GET');
    const shot = async name => fs.writeFileSync(path.join(safeSession.artifacts,name+'.png'),
        Buffer.from((await page.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
    const using = (key, model) => `${rig}?.userData.characterDeviceModels?.${key}===${JSON.stringify(model)}`;

    await page.until(`Boolean(${rig}?.getObjectByName('gear_headwear_panama'))`,'Модель персонажа с панамой загружена');
    await open();
    await tab('detector');
    await page.until(`${button('prepare')}?.textContent==='Надеть' && !${button('prepare')}.disabled`,'Панама и противогаз допускают ремешок');
    await page.evaluate(`${button('prepare')}.click();true`);
    await page.until(using('headlamp','headlamp_panama'),'На карте выбран ремешок по форме панамы');
    await page.evaluate(`(async()=>{
        const {SkinnedMesh}=await import('three');
        const before=SkinnedMesh.prototype.onBeforeRender;
        SkinnedMesh.prototype.onBeforeRender=function(renderer,...args){
            if(renderer!==nvgScene.renderer
                && (this.parent?.name==='gear_device_headlamp_panama' || this.name==='gear_device_headlamp_panama')) {
                window.headlampPreviewRendered=true;
                SkinnedMesh.prototype.onBeforeRender=before;
            }
            before.call(this,renderer,...args);
        };
        return true;
    })()`);
    await tab('appearance');
    await page.until("document.querySelector('[data-character-appearance-preview] canvas')",'Модель во вкладке Внешность');
    await page.until('window.headlampPreviewRendered===true','Подогнанный фонарь отрисован во вкладке Внешность');
    await shot('headlamp-appearance');
    await close();
    await page.evaluate(`(()=>{
        const {camera,controls}=nvgScene,actor=nvgScene.characters.get(${character.id}).model;
        controls.enableDamping=false;
        controls.target.copy(actor.position).add({x:0,y:1.48,z:.03});
        camera.position.copy(controls.target).add({x:-1.15,y:.70,z:1.45});
        controls.update();
        return true;
    })()`);
    await shot('headlamp-panama-mask');
    assert.equal((await lights()).lights.find(light=>light.id===lamp.id).head_visual,'headlamp');

    await open();
    await tab('detector');
    await page.until(button('stow'),'Ременной фонарь можно снять');
    await page.evaluate(`${button('stow')}.click();true`);
    await page.until(`!${rig}?.userData.characterDeviceModels?.headlamp`,'Фонарь снят');
    await close();
    await request(url+'/equipment-action',{operation:'unequip',slot:'helmet'},token);
    await request(url+'/equipment-action',{operation:'unequip',slot:'gasMask'},token);
    await open();
    await tab('detector');
    await page.until(`${button('prepare')} && !${button('prepare')}.disabled`,'Ремешок доступен без головного убора');
    await page.evaluate(`${button('prepare')}.click();true`);
    await page.until(using('headlamp','headlamp'),'На голой голове выбран подходящий ремешок');
    await close();
    await shot('headlamp-bare-head');
    await open();
    await tab('detector');
    await page.until(button('stow'),'Фонарь на ремешке можно снять');
    await page.evaluate(`${button('stow')}.click();true`);
    await page.until(`!${rig}?.userData.characterDeviceModels?.headlamp`,'Фонарь без головного убора снят');
    await close();
    const fresh = await get();
    const itemPath = ['pockets','backpack'].map(section=>['inventory',section,
        fresh.data.inventory[section].findIndex(item=>item.id==='helmet-shroud')]).find(path=>path[2]>=0);
    assert.ok(itemPath);
    await request(url+'/equipment-action',{operation:'equip',slot:'helmet',item_path:itemPath},token);
    const rejected = (await lights()).lights.find(light=>light.id===lamp.id);
    assert.equal(rejected.head_prepare_available,false);
    await open();
    await tab('detector');
    await page.until(`${button('prepare')}?.disabled`,'Ремешок поверх шлема недоступен');
    await close();
    const [owner, specialist] = await Promise.all([get(),request('/lobbies/characters/'+npc.id,null,token,'GET')]);
    await request(loc+'/professional-modification',{
        actor_location_character_id:placement.location_character_id,specialist_character_id:npc.id,
        target_path:['equipment','helmet'],item_id:'helmet-shroud',rule_id:'armor-g25',operation_id:'headlamp-shroud',
        actor_revision:owner.data._revision,specialist_revision:specialist.data._revision,execute:true,
    },token);
    await open();
    await page.evaluate("document.querySelector('.loadout-slot[data-equipment-open=helmet]').click();true");
    const install = '[data-widget-slots="equipment.helmet"] button[onclick*="helmet_device"]';
    await page.until(`document.querySelector(${JSON.stringify(install)})`,'Шрауд предлагает выбор прибора');
    await page.evaluate(`document.querySelector(${JSON.stringify(install)}).click();true`);
    await page.until('document.querySelector("#universal-module-select option")','Налобный фонарь доступен для установки');
    await page.evaluate('(async()=>{document.querySelector("#universal-module-select").selectedIndex=0;await document.querySelector("#confirm-universal-module").onclick();return true})()');
    await page.until(using('headlamp_shroud','headlamp_shroud_vityaz'),'На шлеме появился фонарь без ремешка');
    assert.equal((await lights()).lights.find(light=>light.id===lamp.id).head_visual,'headlamp_shroud');
    await close();
    await shot('headlamp-shroud');
    console.log('Налобный фонарь: без головного убора, панама с ГП-9В, предпросмотр, запрет ремешка на шлеме и установка на шрауд.');
};
