import {Server} from './api.js';

let currentKey='',allowed=false,pending=false,generation=0,expires=0;
export function invalidateRadiationReadings(){generation++;currentKey='';allowed=false;pending=false;expires=0;}
function formatRadiationLine(value, outdoors, sources) {
    const radiation = Math.max(0, Number(value) || 0);
    const rain = window.weatherSettings?.rain;
    const weatherApplies = outdoors && rain?.enabled;
    const intensity = Number(rain?.intensity ?? .5);
    const storm = Number.isFinite(intensity) && intensity > .5;
    const multiplier = storm ? 2 : 1.5;
    const weather = `${storm ? 'Ливень' : 'Дождь'} ×${multiplier}`;
    if (sources?.length) {
        const canNameSources = window.isGM && !window.locationScoutView;
        const contribution = sources.reduce((sum, source) => sum + source.power, 0);
        const explanation = canNameSources
            ? sources.map(source => `${source.power} из-за «${source.label}»`).join(', ')
            : `${Number(contribution.toFixed(6))} от объектов`;
        const total = radiation + contribution;
        if (!weatherApplies) {
            return `Радиация: ${radiation} (${explanation} = ${Number(total.toFixed(6))})<br>`;
        }
        return `Радиация: ${radiation} (${explanation}) (${weather}) = ${Number((total * multiplier).toFixed(6))}<br>`;
    }
    if (!weatherApplies) return `Радиация: ${radiation}<br>`;
    const dose = Number((radiation * multiplier).toFixed(6));
    return `Радиация: ${radiation} (${weather} = ${dose})<br>`;
}

export function radiationTooltipLine(value, outdoors = true, sources){
    if(window.isGM&&!window.locationScoutView)return formatRadiationLine(value,outdoors,sources);
    const characterId=window.isLocationActive?(window.currentLocationCharacterId||window.currentCharacterId):window.currentCharacterId;
    const locationId=window.isLocationActive?window.currentLocationId:null;
    const lobbyId=window.currentLobbyId,key=`${lobbyId}:${locationId}:${characterId}`;
    if(key!==currentKey){invalidateRadiationReadings();currentKey=key;}
    if(Date.now()>expires&&!pending&&lobbyId&&characterId){
        pending=true;const requestGeneration=generation;
        Server.getRadiationAccess(lobbyId,characterId,locationId).then(result=>{
            if(requestGeneration===generation){allowed=result.can_read===true;expires=Date.now()+5000;}
        }).catch(()=>{if(requestGeneration===generation){allowed=false;expires=Date.now()+5000;}})
            .finally(()=>{if(requestGeneration===generation)pending=false;});
    }
    return allowed?formatRadiationLine(value,outdoors,sources):'';
}
window.addEventListener('pda-game-time-updated',invalidateRadiationReadings);
window.addEventListener('character-item-operation-finished',invalidateRadiationReadings);
