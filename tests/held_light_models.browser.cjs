const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({page, request, token, lobby, offered, loc, safeSession}) => {
    const api = '/lobbies/' + lobby.id;
    const clock = await request(api, null, token, 'GET');
    await request(api+'/time', {game_day:clock.game_day+1, game_time_minutes:720}, token, 'PATCH');
    await request(api+'/weather', {fog:{enabled:false}, rain:{enabled:false}}, token, 'PATCH');
    await page.until('nvgScene.scene.fog.density===0', 'Ясная погода для проверки формы');
    const items = ['Фонарик', 'ХИС', 'Светящаяся палочка'].map((name, index) => {
        const template = offered.global.find(value => value.name === name && value.category !== 'weapon_module');
        assert.ok(template, name);
        return {id:'hand-light-'+index, templateId:template.id, name, category:template.category,
            quantity:1, weight:template.weight, volume:template.volume, attributes:template.attributes};
    });
    const actor = await request(api+'/characters', {name:'Проверка источников в двух руках',
        data:{appearance:{top:'gorka',bottom:'jeans'}, inventory:{pockets:items}}}, token);
    const url = '/lobbies/characters/'+actor.id;
    await request(loc+'/spawn_character', {character_id:actor.id,tile_x:42,tile_y:48}, token);
    await request(loc+'/characters/'+actor.id+'/facing', {facing_x:0,facing_y:1}, token, 'PATCH');
    const act = async (index, operation, hand) => {
        const current = await request(url, null, token, 'GET');
        await request(url+'/portable-lights', {operation, ...(hand ? {hand,mount:'hand'} : {}),
            path:['inventory','pockets',index], source_id:items[index].id,
            character_revision:current.data._revision}, token);
    };
    const rig = `nvgScene.characters.get(${actor.id}).humanAppearanceModel`;
    const attached = (model, side) => `(()=>{
        const rig=${rig};
        const part=rig?.getObjectByName('gear_device_${model}')?.children.find(node=>
            node.material?.name==='device_${model}_emitter');
        return part?.visible && part.skeleton.bones[part.geometry.attributes.skinIndex.getX(0)].name.replace('.','')==='Wrist${side}';
    })()`;
    const wristAtCuff = side => `(() => {
        const actor = ${rig}, hand = actor.getObjectByName('base_hands');
        const sleeve = actor.getObjectByName('top_gorka');
        const wrist = hand.skeleton.bones.find(bone => bone.name.replace('.', '') === 'Wrist${side}');
        const origin = wrist.getWorldPosition(hand.position.clone());
        const axis = origin.clone().sub(wrist.parent.getWorldPosition(hand.position.clone())).normalize();
        const palm = wrist.children.find(bone => bone.name.startsWith('Middle1'));
        const bend = axis.angleTo(palm.getWorldPosition(hand.position.clone()).sub(origin));
        const sign = ${side === 'L' ? 1 : -1};
        const depth = (mesh, filter) => {
            const result = [];
            const position = mesh.geometry.attributes.position;
            const point = origin.clone();
            for (let i = 0; i < position.count; i++) {
                if (!filter(sign * position.getX(i))) continue;
                mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld);
                result.push(point.sub(origin).dot(axis));
            }
            return result;
        };
        const cuff = depth(sleeve, x => x > .566);
        const forearmInside = depth(hand, x => x > .51 && x < .54);
        const wristSection = depth(hand, x => x > .594 && x < .602);
        return bend < .64 && cuff.length > 0 && forearmInside.length > 0 && wristSection.length > 0
            && Math.min(...cuff) - Math.max(...forearmInside) > .012
            && Math.min(...wristSection) - Math.max(...cuff) > .005;
    })()`;
    const deviceGripShape = {
        flashlight: {radius:.0167, emitterOffset:.103, start:-.085, end:.072},
        his: {radius:.0123, emitterOffset:-.003, start:-.100, end:.100, axis:[.0337,-.2849,.958]},
        glowstick: {radius:.00738, emitterOffset:-.003, start:-.073, end:.073, axis:[.0546,-.2884,.956]},
    };
    const fingertipGaps = (key, side) => `(() => {
        const shape=${JSON.stringify(deviceGripShape[key.split('_')[0]])};
        const actor=${rig}, hand=actor.getObjectByName('base_hands');
        const device=actor.getObjectByName('gear_device_'+${JSON.stringify(key)});
        const lens=device.children.find(node=>
            node.material?.name===${JSON.stringify('device_'+key+'_emitter')});
        const wristIndex=lens.geometry.attributes.skinIndex.getX(0);
        const lensToWorld=lens.skeleton.bones[wristIndex].matrixWorld.clone()
            .multiply(lens.skeleton.boneInverses[wristIndex]).multiply(lens.bindMatrix);
        const scale=lensToWorld.getMaxScaleOnAxis();
        const axis=shape.axis
            ? hand.position.clone().set(${side === 'L' ? -1 : 1}*shape.axis[0],shape.axis[1],shape.axis[2])
            : lens.geometry.userData.handheldLightAxis.clone();
        axis.transformDirection(lensToWorld);
        const center=lens.geometry.boundingBox.getCenter(hand.position.clone())
            .applyMatrix4(lensToWorld).addScaledVector(axis,-shape.emitterOffset*scale);
        const names=['Index4','Middle4','Ring4','Pinky4','Thumb3'];
        const joints=new Map(names.map(name=>[
            hand.skeleton.bones.findIndex(bone=>bone.name.replace('.','')===name+'${side}'),name,
        ]));
        const gaps=Object.fromEntries(names.map(name=>[name,1]));
        const {position,skinWeight,skinIndex}=hand.geometry.attributes;
        const components=['getX','getY','getZ','getW'];
        const point=center.clone();
        for(let i=0;i<position.count;i++) {
            const component=components.reduce((a,b)=>skinWeight[a](i)>=skinWeight[b](i)?a:b);
            const name=joints.get(skinIndex[component](i));
            if(!name) continue;
            hand.getVertexPosition(i,point).applyMatrix4(hand.matrixWorld).sub(center).divideScalar(scale);
            const along=axis.dot(point);
            if(along<shape.start || along>shape.end) continue;
            const radius=point.addScaledVector(axis,-along).length();
            gaps[name]=Math.min(gaps[name],Math.abs(radius-shape.radius));
        }
        const ground=nvgScene.characters.get(${actor.id}).model.position.y;
        let clearance=Infinity;
        for(const part of device.children) {
            if(!part.isSkinnedMesh || !part.visible) continue;
            for(let i=0;i<part.geometry.attributes.position.count;i++) {
                part.getVertexPosition(i,point).applyMatrix4(part.matrixWorld);
                clearance=Math.min(clearance,point.y-ground);
            }
        }
        return {gaps,clearance};
    })()`;
    const emittersCoincide = (keys, type) => `(() => {
        const actor=${rig};
        return ${JSON.stringify(keys)}.every(key => {
            const mesh=actor.getObjectByName('gear_device_'+key).children.find(part=>
                part.material?.name==='device_'+key+'_emitter');
            const index=mesh.geometry.attributes.skinIndex.getX(0);
            mesh.geometry.computeBoundingBox();
            const point=mesh.geometry.boundingBox.getCenter(mesh.position.clone())
                .applyMatrix4(mesh.bindMatrix).applyMatrix4(mesh.skeleton.boneInverses[index]);
            const wrist=mesh.skeleton.bones[index];
            wrist.localToWorld(point);
            const parentIndex=mesh.skeleton.bones.indexOf(wrist.parent);
            const rest=mesh.skeleton.boneInverses[index].clone().invert()
                .premultiply(mesh.skeleton.boneInverses[parentIndex]);
            const delta=wrist.quaternion.clone().multiply(wrist.quaternion.clone().setFromRotationMatrix(rest).invert());
            const axis=wrist.position.clone().normalize();
            const twist=Math.abs(axis.x*delta.x+axis.y*delta.y+axis.z*delta.z);
            const elbow=wrist.parent, upper=elbow.parent;
            const upperIndex=mesh.skeleton.bones.indexOf(upper);
            const neutral=elbow.quaternion.clone().setFromRotationMatrix(mesh.skeleton.boneInverses[parentIndex]
                .clone().invert().premultiply(mesh.skeleton.boneInverses[upperIndex]));
            const elbowAxis=axis.clone().applyQuaternion(elbow.quaternion);
            const bindAxis=axis.clone().applyQuaternion(neutral);
            neutral.premultiply(neutral.clone().setFromUnitVectors(bindAxis,elbowAxis));
            const forearmRoll=neutral.invert().multiply(elbow.quaternion);
            const elbowTwist=Math.abs(axis.x*forearmRoll.x+axis.y*forearmRoll.y+axis.z*forearmRoll.z);
            return mesh.visible && twist<.04 && elbowTwist<.66 && nvgScene.scene.children.some(node=>{
                if(!node.${type} || node.intensity<=0 || node.position.distanceTo(point)>=.018) return false;
                if(!node.isSpotLight) return true;
                const axis=mesh.geometry.userData.handheldLightAxis;
                if(!axis || axis.lengthSq()<.99) return false;
                const heading=axis.clone().transformDirection(mesh.bindMatrix)
                    .transformDirection(mesh.skeleton.boneInverses[index]).transformDirection(wrist.matrixWorld);
                const beam=node.target.position.clone().sub(node.position).normalize();
                return beam.dot(heading)>.995;
            });
        });
    })()`;
    await act(0, 'prepare', 'left');
    await page.until(attached('flashlight_hand_left', 'L'), 'Выключенный фонарь в левой кисти');
    await act(0, 'toggle');
    await page.until(emittersCoincide(['flashlight_hand_left'], 'isSpotLight'), 'Луч начинается у линзы в левой руке');
    let currentPosture = 'standing';
    const setPosture = async posture => {
        if (currentPosture !== posture) {
            await request(loc+'/characters/'+actor.id+'/posture',{posture},token,'PATCH');
            currentPosture = posture;
        }
        await page.until(`${rig}?.userData.characterAppearancePose==='${posture}'`, 'Поза на игровой карте');
    };
    const capture = async (posture, label) => {
        await page.until(`(async()=>{
            const model=${rig};
            const revision=model.userData.shadowPoseRevision;
            await new Promise(resolve=>setTimeout(resolve,160));
            return model.userData.shadowPoseRevision===revision;
        })()`, 'Персонаж закончил менять позу');
        await page.evaluate(`(()=>{
            const {camera,controls,characters}=nvgScene,person=characters.get(${actor.id}).model;
            controls.enableDamping=false;
            controls.target.copy(person.position).add({x:0,y:${posture==='prone'?.35:posture==='sitting'?.9:1.3},z:${posture==='prone'?.45:0}});
            camera.position.copy(controls.target).add({x:-1.28,y:.68,z:1.78});
            controls.update();return true;
        })()`);
        const {data} = await page.call('Page.captureScreenshot',{format:'png'});
        fs.writeFileSync(path.join(safeSession.artifacts,label+'-'+posture+'.png'),Buffer.from(data,'base64'));
    };
    const captureWrist = async (side, label) => {
        await page.evaluate(`(() => {
            const { camera, controls } = nvgScene;
            const model = ${rig};
            const wrist = model.getObjectByName('base_hands').skeleton.bones
                .find(bone => bone.name.replace('.', '') === 'Wrist${side}');
            controls.minDistance = .35;
            wrist.getWorldPosition(controls.target);
            camera.position.copy(controls.target)
                .add({ x: ${side === 'L' ? .62 : -.62}, y: .17, z: .55 });
            controls.update();
            return true;
        })()`);
        const {data} = await page.call('Page.captureScreenshot', {format:'png'});
        fs.writeFileSync(path.join(safeSession.artifacts, label+'.png'), Buffer.from(data, 'base64'));
    };
    for (const [hand, key, postures] of [
        ['left','flashlight_hand_left',['standing','sitting','prone']],
        ['right','flashlight_hand',['prone','sitting','standing']],
    ]) {
        for (const posture of postures) {
            await setPosture(posture);
            await page.until(emittersCoincide([key], 'isSpotLight'), `Локоть и луч фонаря: ${hand}, ${posture}`);
            const side = hand === 'left' ? 'L' : 'R';
            assert.ok(await page.evaluate(wristAtCuff(side)), `Стык рукава и кисти с фонарём: ${hand}, ${posture}`);
            await capture(posture, 'torch-'+hand);
            if (hand === 'right') await captureWrist(side, 'wrist-flashlight-'+posture);
            const {gaps}=await page.evaluate(fingertipGaps(key, side));
            assert.ok(Object.values(gaps).every(gap=>gap<.005),
                `Пальцы на рукояти: ${hand}, ${posture}, ${JSON.stringify(gaps)}`);
        }
        await act(0, 'toggle');
        await act(0, 'stow');
        if (hand === 'left') {
            await act(0, 'prepare', 'right');
            await act(0, 'toggle');
        }
    }
    await act(1, 'ignite', 'right');
    await page.until(attached('his_hand', 'R'), 'Горящий ХИС в правой кисти');
    await act(2, 'ignite', 'left');
    await page.until(attached('glowstick_hand_left', 'L'), 'Палочка закреплена на левой кисти');
    for (const [mirrored, postures] of [
        [false,['standing','sitting','prone']],
        [true,['prone','sitting','standing']],
    ]) {
        const pair=mirrored ? [['his_hand_left','L'],['glowstick_hand','R']]
            : [['his_hand','R'],['glowstick_hand_left','L']];
        if (mirrored) {
            await act(2, 'stow');
            await act(1, 'stow');
            await act(1, 'prepare', 'left');
            await act(2, 'prepare', 'right');
        }
        for (const posture of postures) {
            await setPosture(posture);
            await page.until(emittersCoincide(pair.map(([key])=>key), 'isPointLight'),
                'Два источника света совпадают с моделями в кистях');
            await capture(posture, mirrored ? 'hand-lights-mirrored' : 'hand-lights');
            for (const [key,side] of pair) {
                assert.ok(await page.evaluate(wristAtCuff(side)), `Стык рукава и кисти с трубкой: ${key}, ${posture}`);
                if (!mirrored) await captureWrist(side, 'wrist-'+key+'-'+posture);
                const {gaps,clearance}=await page.evaluate(fingertipGaps(key,side));
                assert.ok(Object.values(gaps).every(gap=>gap<.006),
                    `Пальцы на трубке: ${key}, ${posture}, ${JSON.stringify(gaps)}`);
                assert.ok(Number.isFinite(clearance) && clearance>0, `Трубка над полом: ${key}, ${posture}`);
            }
        }
    }
    await act(2,'stow');
    await act(1,'stow');
    console.log('Припять: фонарь, ХИС и палочка проверены в обеих руках во всех позах.');
};
