const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
async function setup(){
    const requests=[],listeners={},window={currentLobbyId:1,currentCharacterId:10,isLocationActive:false,isGM:false,addEventListener:(key,cb)=>listeners[key]=cb};
    const context=vm.createContext({window,Date,Number,encodeURIComponent});
    const api=new vm.SyntheticModule(['Server'],function(){this.setExport('Server',{getRadiationAccess:(lobbyId,characterId)=>new Promise(resolve=>requests.push({lobbyId,characterId,resolve}))});},{context});
    const source=fs.readFileSync(path.join(__dirname,'../app/static/js/radiationReadings.js'),'utf8');
    const module=new vm.SourceTextModule(source,{context});await module.link(()=>api);await module.evaluate();
    return {window,requests,listeners,api:module.namespace};
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));
test('Показания скрыты до разрешения сервера и сбрасываются при смене персонажа',async()=>{
    const s=await setup();assert.equal(s.api.radiationTooltipLine(5),'');assert.equal(s.requests.length,1);
    s.requests[0].resolve({can_read:true});await flush();assert.match(s.api.radiationTooltipLine(5),/Радиация: 5/);
    s.window.currentCharacterId=11;assert.equal(s.api.radiationTooltipLine(5),'');
    s.requests[1].resolve({can_read:false});await flush();assert.equal(s.api.radiationTooltipLine(5),'');
    s.window.isGM=true;assert.match(s.api.radiationTooltipLine(5),/Радиация: 5/);
});
test('Запоздалое разрешение и выключенный дозиметр не возвращают показания',async()=>{
    const s=await setup();s.api.radiationTooltipLine(3);s.window.currentCharacterId=11;s.api.radiationTooltipLine(3);
    s.requests[0].resolve({can_read:true});await flush();assert.equal(s.api.radiationTooltipLine(3),'');
    s.requests[1].resolve({can_read:true});await flush();assert.match(s.api.radiationTooltipLine(3),/Радиация/);
    s.listeners['character-item-operation-finished']();assert.equal(s.api.radiationTooltipLine(3),'');
});

test('Доступное показание описывает погоду, а показание в помещении остаётся исходным',async()=>{
    const s=await setup();
    assert.equal(s.api.radiationTooltipLine(4),'');
    s.requests[0].resolve({can_read:true});await flush();
    assert.equal(s.api.radiationTooltipLine(4),'Радиация: 4<br>');
    s.window.weatherSettings={rain:{enabled:true,intensity:.5}};
    assert.equal(s.api.radiationTooltipLine(4),'Радиация: 4 (Дождь ×1.5 = 6)<br>');
    s.window.weatherSettings.rain.intensity=.6;
    assert.equal(s.api.radiationTooltipLine(4),'Радиация: 4 (Ливень ×2 = 8)<br>');
    assert.equal(s.api.radiationTooltipLine(4,false),'Радиация: 4<br>');
});

test('Фон, источники и ливень читаются в одной строке', async () => {
    const s = await setup();
    const car = { label: 'Машина', power: 5 }, barrel = { label: 'Бочка', power: 3 };
    s.window.isGM = true;
    assert.equal(s.api.radiationTooltipLine(0, true, [car, barrel]),
        'Радиация: 0 (5 из-за «Машина», 3 из-за «Бочка» = 8)<br>');
    assert.equal(s.api.radiationTooltipLine(3, true, [barrel]),
        'Радиация: 3 (3 из-за «Бочка» = 6)<br>');
    s.window.weatherSettings = { rain: { enabled: true, intensity: .8 } };
    assert.equal(s.api.radiationTooltipLine(3, true, [barrel]),
        'Радиация: 3 (3 из-за «Бочка») (Ливень ×2) = 12<br>');
    assert.equal(s.api.radiationTooltipLine(3, false, [barrel]),
        'Радиация: 3 (3 из-за «Бочка» = 6)<br>');
    s.window.isGM = false;
    assert.equal(s.api.radiationTooltipLine(0, true, [car, barrel]), '');
    s.requests[0].resolve({ can_read: true });
    await flush();
    assert.equal(s.api.radiationTooltipLine(0, true, [car, barrel]),
        'Радиация: 0 (8 от объектов) (Ливень ×2) = 16<br>');
});

test('Зона следует за поворотом и переносом ассета, этажи учитываются отдельно', async () => {
    const { locationAssetRadiation } = await import('../app/static/js/locationRadiation.js');
    const location = {
        grid_width: 7, grid_height: 7,
        tiles_data: Array.from({ length: 7 }, () => Array.from({ length: 7 }, () => ({}))),
        objects: [{ id: 1, tile_x: 3, tile_y: 3, properties: {
            radiation_source: { power: 5, radius: 0, width: 1, depth: 3 },
        } }],
    };
    const scan = level => locationAssetRadiation(location, level, asset => asset.level ?? 0,
        asset => asset.properties.level ?? 0).cells;
    const near = (cells, x, z) => cells.has(z * location.grid_width + x);
    assert.equal(near(scan(0), 3, 4), true);
    assert.equal(near(scan(0), 4, 3), false);
    location.objects[0].properties.rotation = Math.PI / 2;
    assert.equal(near(scan(0), 3, 4), false);
    assert.equal(near(scan(0), 4, 3), true);
    location.objects[0].tile_x = 1;
    location.objects[0].properties.level = 1;
    assert.equal(scan(0).size, 0);
    assert.equal(near(scan(1), 0, 3), true);
    assert.equal(near(scan(1), 4, 3), false);
});
