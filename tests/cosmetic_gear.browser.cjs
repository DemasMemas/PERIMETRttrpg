const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({page, request, token, lobby, offered, loc, safeSession}) => {
    const item = name => {
        const template = offered.global.find(entry => entry.name === name);
        assert.ok(template, name);
        return {id: 'cosmetic-' + template.id, name, templateId: template.id, category: template.category,
            quantity: 1, attributes: template.attributes};
    };
    const equipment = {
        gloves: item('Военные перчатки М2'), gasMask: item('Противогаз Респиратор'), headphones: item('ТактикКiт'),
        necklace: item('Золотой амулет'), bracelet1: item('Браслет'), bracelet2: item('Золотой браслет'),
    };
    const api = '/lobbies/' + lobby.id;
    const combat = await request(loc+'/combat',null,token,'GET');
    if(combat.status==='active') await request(loc+'/combat/end',{},token);
    const clock = await request(api,null,token,'GET');
    await request(api+'/time',{game_day:clock.game_day+1,game_time_minutes:720},token,'PATCH');
    await request(api+'/weather',{fog:{enabled:false},rain:{enabled:false}},token,'PATCH');
    const character = await request(api+'/characters',{name:'Проверка косметики',data:{appearance:{top:'trench_coat'},
        equipment,inventory:{pockets:[item('Противоосколочные очки ВоенЖизнь')]} }},token);
    await request(loc+'/spawn_character',{character_id:character.id,tile_x:41,tile_y:48},token);
    await request(loc+'/characters/'+character.id+'/facing',{facing_x:0,facing_y:1},token,'PATCH');
    const rig = `nvgScene.characters.get(${character.id})?.humanAppearanceModel`;
    const glove = `${rig}?.getObjectByName('gear_gloves_military_m2')?.children.find(
        child=>child.material?.name==='cosmetic_glove_military_m2')`;
    await page.until(`${glove}?.isSkinnedMesh && ${glove}.visible`,
        'Надетые перчатки получены с сервера в игровой сцене');
    await page.evaluate(`window.openCharacterSheet(${character.id},'equipment').then(()=>true)`);
    await page.evaluate("window.equipGlassesFromInventory(['inventory','pockets',0]).then(()=>true)");
    await page.until(`${rig}?.getObjectByName('gear_glasses_voenzhizn')?.children.some(child=>child.visible) &&
        ${rig}.getObjectByName('gear_gasmask_respirator')?.children.some(child=>child.visible)`,
        'Противоосколочные очки надеты с респиратором и видны на карте');
    await page.evaluate('document.querySelector(".equipment-panel-tab[data-panel=appearance]").click();true');
    const colorControl = 'document.querySelector("[name=\\"appearance.militaryM2GlovesColor\\"]")';
    await page.until(`${colorControl}?.checkVisibility()`, 'На листе виден цвет надетых перчаток');
    await page.evaluate(`(()=>{const control=${colorControl};control.value='khaki';
        control.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
    await page.until(`${glove}?.material.color.clone().convertLinearToSRGB().getHexString()==='948268'`,
        'Смена цвета перчаток дошла до модели на карте');
    const saved = await request('/lobbies/characters/'+character.id,null,token,'GET');
    assert.equal(saved.data.appearance.militaryM2GlovesColor, 'khaki');
    await page.evaluate('window.closeCharacterSheet();true');
    const shot = async name => fs.writeFileSync(path.join(safeSession.artifacts,name+'.png'),
        Buffer.from((await page.call('Page.captureScreenshot',{format:'png'})).data,'base64'));
    for(const posture of ['standing','sitting','prone']){
        if(posture!=='standing') await request(loc+'/characters/'+character.id+'/posture',{posture},token,'PATCH');
        await page.until(`${rig}?.userData.characterAppearancePose==='${posture}' &&
                ${rig}.getObjectByName('Head').getWorldPosition(nvgScene.camera.position.clone()).y
                - nvgScene.characters.get(${character.id}).model.position.y < ${posture==='prone'?.44:posture==='sitting'?1.4:2}`,
            'На игровой карте сменилась поза');
        if(posture!=='standing') await new Promise(resolve=>setTimeout(resolve,850));
        await page.evaluate(`(()=>{
            const {camera,controls}=nvgScene,actor=nvgScene.characters.get(${character.id}).model;
            controls.enableDamping=false;
            controls.target.copy(actor.position).add({x:0,y:${posture==='prone'?.31:posture==='sitting'?.95:1.25},z:${posture==='prone'?.52:0}});
            camera.position.copy(controls.target).add({x:${posture==='prone'?1.45:-1.42},y:${posture==='prone'?.9:.73},z:2.1});
            controls.update();
            return true;
        })()`);
        await shot('cosmetic-game-'+posture);
        await page.evaluate(`(()=>{
            const {camera,controls}=nvgScene,actor=nvgScene.characters.get(${character.id}).model;
            controls.target.copy(actor.position).add({x:0,y:${posture==='prone'?.24:posture==='sitting'?.60:.76},z:${posture==='prone'?-.27:0}});
            camera.position.copy(controls.target).add({x:.48,y:${posture==='prone'?1.05:.43},z:-1.55});
            controls.update();
            return true;
        })()`);
        await shot('coat-game-rear-'+posture);
    }
    const models = ['gloves_military_m2','glasses_voenzhizn','gasmask_respirator','headphones_tactickit',
        'necklace_amulet_gold','bracelet_right_silver','bracelet_left_gold'];
    const result = await page.evaluate(`(async()=>{
        const T=await import('three');
        const {HUMAN_APPEARANCE_ASSET,HUMAN_APPEARANCE_DIMENSIONS,applyCharacterAppearanceModel}=await import('/static/js/characterAppearance.js');
        const {mountLocationModel,releaseLocationModel}=await import('/static/js/locationModelAssets.js');
        const actor=${rig}, visible=key=>{const object=actor.getObjectByName('gear_'+key);
            return Boolean(object&&(object.isSkinnedMesh ? object.visible : object.children.some(child=>child.visible)));};
        const mounted=${JSON.stringify(models)}.filter(visible);
        const root=new T.Group(), stage=new T.Scene();
        stage.add(root,new T.HemisphereLight(0xe1e7ee,0x666259,1.5));
        const key=new T.DirectionalLight(0xfff1d7,2.0);
        key.position.set(1.8,3.6,4);
        stage.add(key);
        const model=await new Promise((resolve,reject)=>mountLocationModel(root,HUMAN_APPEARANCE_ASSET,HUMAN_APPEARANCE_DIMENSIONS,resolve,reject));
        root.add(model);
        const renderer=new T.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});
        renderer.setSize(1200,780);
        renderer.setClearColor(0x232729);
        renderer.setScissorTest(true);
        const sheet=document.createElement('canvas');
        sheet.width=1200; sheet.height=780;
        const ink=sheet.getContext('2d');
        const photos=[];
        const groups=[
            ['Очки','glasses',['deglass','caucasus','pilot','welding','stekiko','armlife','spasbrat','voenzhizn']],
            ['Наушники','headphones',['gssh','proushi','strelok','zashush','tactickit','plugs','plugs_m']],
            ['Перчатки','gloves',['medical','work','leather','fingerless','wraps','military','military_m2']],
            ['Украшения','jewelry',[['necklace_silver'],['necklace_gold'],['necklace_heavy'],
                ['necklace_amulet'],['necklace_amulet_gold'],
                ['earrings_silver'],['earrings_gold'],['ring_silver','bracelet_right_silver'],['ring_gold','bracelet_left_gold']]],
            ['Посадка','fit',['standing','sitting','prone']],
            ['Совместимость','helmet',[['helmet_udarnik','headphones_gssh','glasses_deglass'],
                ['headphones_plugs_m','earrings_gold'],['helmet_68g','headphones_tactickit']]],
        ];
        for (const [title,family,variants] of groups) {
            const labels=[];
            variants.forEach((variant,index)=>{
                const fit=family==='fit';
                const gear=fit?['gloves_military_m2','bracelet_left_gold','necklace_amulet_gold']:
                    family==='jewelry'||family==='helmet'?variant:[family+'_'+variant];
                const pose=fit?variant:'standing';
                applyCharacterAppearanceModel(model,{gear,top:fit?'trench_coat':'sweater',militaryM2GlovesColor:'khaki'},pose,{immediate:true});
                if (fit && model.getObjectByName('base_hands').visible) throw new Error('Кожа осталась поверх перчаток');
                if (family==='helmet' && gear[0].startsWith('helmet_')){
                    const headset=model.getObjectByName('gear_'+gear[1]);
                    if (!headset.children.some(child=>child.visible&&child.material.name.startsWith('cosmetic_earcup_')) ||
                        headset.children.some(child=>child.visible&&child.material.name==='cosmetic_headband')) {
                        throw new Error('Посадка наушников под шлемом не применена');
                    }
                    if (gear.includes('headphones_gssh')
                        && !headset.children.some(child=>child.visible&&child.material.name==='cosmetic_gssh_webbing')) {
                        throw new Error('Крепления ГСШ-01 пропали при надетом шлеме');
                    }
                }
                const head=['glasses','headphones','helmet'].includes(family)||gear[0].startsWith('earrings');
                const torso=gear[0].startsWith('necklace');
                const hands=gear[0].startsWith('ring_');
                const size=fit?.59:head?.23:torso?.30:hands?.19:.47;
                const target=new T.Vector3(0,fit?(pose==='prone'?.31:pose==='sitting'?.80:1):head?1.67:torso?1.43:1.01,head?.03:0);
                if(hands)target.set(-.30,.92,.045);
                const camera=new T.OrthographicCamera(-size*400/260,size*400/260,size,-size,.05,10);
                camera.position.copy(target).add(new T.Vector3(hands?-2.4:fit?2.4:family==='headphones'||family==='helmet'?1.7:.43,fit?1:.14,2.3));
                camera.lookAt(target);
                const column=index%3, row=Math.floor(index/3);
                renderer.setViewport(column*400,520-row*260,400,260);
                renderer.setScissor(column*400,520-row*260,400,260);
                renderer.render(stage,camera);
                labels.push([fit?pose:gear.map(value=>value.replace(/^(?:gloves|glasses|headphones)_/,'')).join(' / '),column,row]);
            });
            ink.clearRect(0,0,1200,780);
            ink.drawImage(renderer.domElement,0,0);
            ink.font='16px sans-serif'; ink.fillStyle='#ddd9cc';
            for(const [name,column,row] of labels) ink.fillText(title+' · '+name,column*400+12,row*260+239);
            photos.push(sheet.toDataURL());
            renderer.setScissor(0,0,1200,780); renderer.clear();
        }
        // Ладонь и тыльная сторона обеих военных перчаток в одном масштабе.
        for (const [row,style] of ['military','military_m2'].entries()) {
            const gear = 'gloves_' + style;
            applyCharacterAppearanceModel(model,{gear:[gear]},'standing',{immediate:true});
            model.updateMatrixWorld(true);
            const mesh = model.getObjectByName('gear_' + gear).children.find(child=>child.isSkinnedMesh);
            const wrist = mesh.skeleton.bones.find(bone=>bone.name.replace('.','')==='WristR');
            const finger = mesh.skeleton.bones.find(bone=>bone.name.replace('.','')==='Ring2R');
            const center = wrist.getWorldPosition(new T.Vector3()).lerp(finger.getWorldPosition(new T.Vector3()),.58);
            for (const [column,side] of [-1,1].entries()) {
                const camera = new T.OrthographicCamera(-.19,.19,.12,-.12,.02,8);
                camera.position.copy(center).add(new T.Vector3(side*.85,.16,side*.10));
                camera.lookAt(center);
                renderer.setViewport(column*600,390-row*390,600,390);
                renderer.setScissor(column*600,390-row*390,600,390);
                renderer.render(stage,camera);
            }
        }
        photos.push(renderer.domElement.toDataURL());
        releaseLocationModel(root);
        renderer.dispose();
        return {mounted,photos};
    })()`);
    assert.deepEqual(result.mounted, models);
    result.photos.forEach((photo, index) => fs.writeFileSync(path.join(safeSession.artifacts, 'cosmetic-'+index+'.png'),
        Buffer.from(photo.split(',')[1], 'base64')));
    console.log('Косметика в локации: военные перчатки с двух сторон, смена цвета, посадка в трёх позах и очки с респиратором.');
};
