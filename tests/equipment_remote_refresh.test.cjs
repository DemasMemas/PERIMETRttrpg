const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../app/static/js/characterSheet.js'),'utf8');
const start=source.indexOf('async function applyRemoteSheetData('),end=source.indexOf('function queueRemoteSheetData(',start);
const artifactBonusSource=fs.readFileSync(path.join(__dirname,'../app/static/js/artifactSkillBonuses.js'),'utf8').replace(/^export /gm,'');
const equipmentBonusSource = fs.readFileSync(path.join(__dirname,'../app/static/js/itemModifications.js'),'utf8').replace(/^export /gm,'')
    + source.slice(source.indexOf('function getIntegratedHelmetProfile('),source.indexOf('function getIntegratedHelmetName('))
    + source.slice(source.indexOf('function getEquipmentCharismaBonus('),source.indexOf('async function renderSkillsTab('));

test('удалённое надевание и снятие бижутерии обновляет временную Харизму без правки ручного бонуса',async()=>{
    const bonuses=[];
    const context=vm.createContext({currentCharacterId:1,currentCharacterData:{_revision:1,equipment:{}},
        normalizeCharacterEffects(){},diffCharacterData:()=>({scalarPaths:['equipment.ring.charismaBonus'],structuralPaths:[]}),
        captureSheetViewState:()=>null,patchRemoteScalarFields:()=>new Set(),
        pathTouches:(p,r)=>p===r||p.startsWith(r+'.'),backgroundIs:()=>false,
        renderSkillsTab(data){bonuses.push(context.getEquipmentCharismaBonus(data));},
        renderEquipmentTab(){},recalculateInventoryTotals(){},rerenderContainer(){},
        applySheetEditPermissions(){},restoreSheetViewState(){}});
    vm.runInContext(artifactBonusSource+equipmentBonusSource+source.slice(start,end),context);
    await context.applyRemoteSheetData({_revision:2,equipment:{ring:{charismaBonus:.25}},skills:{social:{charisma:{bonus:0}}}},1);
    await context.applyRemoteSheetData({_revision:3,equipment:{},skills:{social:{charisma:{bonus:0}}}},1);
    assert.deepEqual(bonuses,[.25,0]);
    assert.equal(context.currentCharacterData.skills.social.charisma.bonus,0);
});


test('поля навыков и лимит веса обновляются при изменении соответствующих бонусов',async()=>{
    let skills=0,weight=0;
    const context=vm.createContext({currentCharacterId:1,currentCharacterData:{_revision:1},
        normalizeCharacterEffects(){},diffCharacterData:()=>({scalarPaths:[],structuralPaths:[]}),
        captureSheetViewState:()=>null,patchRemoteScalarFields:()=>new Set(),
        pathTouches:(p,r)=>p===r||p.startsWith(r+'.'),backgroundIs:()=>false,
        renderSkillsTab(){skills++;},recalculateInventoryTotals(){weight++;},
        applySheetEditPermissions(){},restoreSheetViewState(){}});
    vm.runInContext(artifactBonusSource+equipmentBonusSource+source.slice(start,end),context);
    await context.applyRemoteSheetData({_revision:2,_artifact_profile:{movement_penalty:2}},1);
    assert.deepEqual([skills,weight],[0,0]);
    await context.applyRemoteSheetData({_revision:3,_artifact_profile:{skill_other:5}},1);
    assert.deepEqual([skills,weight],[1,0]);
    await context.applyRemoteSheetData({_revision:4,_artifact_profile:{skill_other:5,skill_strength:2}},1);
    assert.deepEqual([skills,weight],[2,1]);
});

test('изменение протеза и фонаря перерисовывает экипировку без отдельного боевого события',async()=>{
    for(const changed of ['health.prostheses.leftLeg.base.energy_seconds','health.combatMeta.portableLights.0.on','inventory.pockets.0.lightPower.uses_left']){
        let equipment=0;
        const context=vm.createContext({currentCharacterId:1,currentCharacterData:{_revision:1},
            normalizeCharacterEffects(){},diffCharacterData:()=>({scalarPaths:[changed],structuralPaths:[]}),
            captureSheetViewState:()=>null,patchRemoteScalarFields:()=>new Set(),
            pathTouches:(p,r)=>p===r||p.startsWith(r+'.'),backgroundIs:()=>false,
            refreshHealthPanel(){},renderBasicTab(){},renderSkillsTab(){},renderInventoryTab(){},renderSettingsTab(){},renderNotesTab(){},
            renderEquipmentTab(){equipment++;},applySheetEditPermissions(){},restoreSheetViewState(){}});
        vm.runInContext(artifactBonusSource+equipmentBonusSource+source.slice(start,end),context);
        await context.applyRemoteSheetData({_revision:2,health:{prostheses:{}}},1);
        assert.equal(equipment,1,changed);
    }
});

test('изменение профиля артефакта обновляет навыки и переносимый вес без переоткрытия',async()=>{
    let skills=0,inventory=0;
    const context=vm.createContext({currentCharacterId:1,currentCharacterData:{_revision:1},
        normalizeCharacterEffects(){},diffCharacterData:()=>({scalarPaths:[],structuralPaths:[]}),
        captureSheetViewState:()=>null,patchRemoteScalarFields:()=>new Set(),
        pathTouches:(p,r)=>p===r||p.startsWith(r+'.'),backgroundIs:()=>false,
        refreshHealthPanel(){},renderBasicTab(){},renderEquipmentTab(){},renderSettingsTab(){},renderNotesTab(){},
        renderSkillsTab(){skills++;},recalculateInventoryTotals(){inventory++;},
        renderInventoryTab(){assert.fail('Содержимое инвентаря не изменилось');},
        applySheetEditPermissions(){},restoreSheetViewState(){}});
    vm.runInContext(artifactBonusSource+equipmentBonusSource+source.slice(start,end),context);
    await context.applyRemoteSheetData({_revision:2,_artifact_profile:{skill_physical:3}},1);
    assert.equal(skills,1);
    assert.equal(inventory,1);
});

test('перемещение между карманами и рюкзаком обновляет только эти списки',async()=>{
    const paths=[];
    const context=vm.createContext({currentCharacterId:1,currentCharacterData:{_revision:1},
        normalizeCharacterEffects(){},diffCharacterData:()=>({scalarPaths:[],
            structuralPaths:['inventory.pockets','inventory.backpack']}),
        captureSheetViewState:()=>null,patchRemoteScalarFields:()=>new Set(),
        pathTouches:(p,r)=>p===r||p.startsWith(r+'.'),backgroundIs:()=>false,
        refreshHealthPanel(){},renderEquipmentTab(){},renderSettingsTab(){},renderNotesTab(){},
        renderInventoryTab(){assert.fail('Весь инвентарь не должен обновляться');},
        rerenderContainer(path){paths.push(path.join('.'));},recalculateInventoryTotals(){},
        applySheetEditPermissions(){},restoreSheetViewState(){}});
    vm.runInContext(artifactBonusSource+equipmentBonusSource+source.slice(start,end),context);
    await context.applyRemoteSheetData({_revision:2},1);
    assert.deepEqual(paths,['inventory.pockets','inventory.backpack']);
});

test('удалённая смена внешности обновляет действующий предпросмотр',async()=>{
    let preview=0;
    const context=vm.createContext({currentCharacterId:1,currentCharacterData:{_revision:1},
        normalizeCharacterEffects(){},diffCharacterData:()=>({scalarPaths:['appearance.top'],structuralPaths:[]}),
        captureSheetViewState:()=>null,patchRemoteScalarFields:()=>new Set(),
        pathTouches:(p,r)=>p===r||p.startsWith(r+'.'),backgroundIs:()=>false,
        refreshHealthPanel(){},renderBasicTab(){},renderSkillsTab(){},renderInventoryTab(){},renderSettingsTab(){},renderNotesTab(){},
        renderEquipmentTab(){assert.fail('Пересборка экипировки не нужна');},
        syncEquipmentAppearancePanel(){preview++;},applySheetEditPermissions(){},restoreSheetViewState(){}});
    vm.runInContext(artifactBonusSource+equipmentBonusSource+source.slice(start,end),context);
    await context.applyRemoteSheetData({_revision:2,appearance:{top:'gorka'}},1);
    assert.equal(preview,1);
});
