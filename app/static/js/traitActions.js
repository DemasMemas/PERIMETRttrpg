import {Server} from './api.js';
import {showNotification} from './utils.js';

export function renderScoutingResult(container, check, targets) {
    const summary = document.createElement('strong');
    summary.textContent = `Проверка · ${check.success ? 'успех' : 'провал'}`;
    const roll = document.createElement('p');
    roll.textContent = `Итог ${check.total} · СЛ ${check.difficulty}`;
    const seen = document.createElement('p');
    seen.textContent = targets.length ? `Замечено целей · ${targets.length}`
        : check.success ? 'В этом направлении открытых целей не видно.' : 'Проверка не выявила целей.';
    container.replaceChildren(summary, roll, seen);
    if (!targets.length) return;
    const list = document.createElement('ul');
    for (const target of targets) {
        const item = document.createElement('li');
        item.textContent = `${target.name} · (${target.x.toFixed(1)}, ${target.y.toFixed(1)}) · этаж ${target.floor_level ?? 0}`;
        list.append(item);
    }
    container.append(list);
}

export async function showTraitAction(characterId,data,kind) {
    if(kind==='scout_location')return showScouting(characterId,data);
    const scene=await import('./locationScene.js');
    const locationId=scene.getCurrentLocationId();
    if(!window.isLocationActive||!locationId)throw new Error('Сначала разместите персонажа в подлокации');
    const state=await Server.getLocationCombatState(window.currentLobbyId,locationId);
    scene.setCombatState(state);
    const actor=state.characters.find(actor=>Number(actor.character_id)===Number(characterId));
    if(!actor)throw new Error('Персонаж не размещён в подлокации');
    document.getElementById('trait-action-modal')?.remove();
    const modal=document.createElement('div');modal.id='trait-action-modal';modal.className='modal';
    modal.innerHTML='<form class="modal-content" style="max-width:540px;display:grid;gap:12px"><h3></h3><div class="trait-fields" style="display:grid;gap:10px"></div><div class="trait-result" style="white-space:pre-line" role="status"></div><button class="btn btn-primary" type="submit">Выполнить</button><button class="btn btn-secondary trait-close" type="button">Закрыть</button></form>';
    const form=modal.querySelector('form'),fields=modal.querySelector('.trait-fields');
    modal.querySelector('h3').textContent=kind==='brigadier_order'?'Указание союзнику':'Уклонение';
    if(kind==='brigadier_order'){
        fields.innerHTML='<label>Союзник <select name="target" class="form-control" required></select></label><label>Вид указания <select name="detailed" class="form-control"><option value="no">Быстрое · 2 ОД · +3 следующему броску</option><option value="yes">Подробное · 4 ОД · +3 и Преимущество</option></select></label><label>Указание <textarea name="text" class="form-control" required maxlength="500"></textarea></label>';
        for(const other of state.characters)if((actor.ally_character_ids||[]).includes(other.character_id))form.elements.target.add(new Option(other.name,other.character_id));
        if(!form.elements.target.options.length)throw new Error('Нет союзников из команды или группы на локации');
    } else fields.textContent='Штраф атакующему: 5 + Бонус Ловкости. Действует до начала следующего своего хода.';
    modal.querySelector('.trait-close').onclick=()=>modal.remove();
    modal.onclick=event=>{if(event.target===modal)modal.remove();};
    form.onsubmit=async event=>{
        event.preventDefault();const button=form.querySelector('[type="submit"]');button.disabled=true;
        try{
            const payload={location_character_id:actor.location_character_id,action_key:kind};
            if(kind==='brigadier_order')Object.assign(payload,{target_character_id:Number(form.elements.target.value),attribute_choice:{detailed:form.elements.detailed.value==='yes',text:form.elements.text.value},pending_action_id:crypto.randomUUID()});
            const result=await Server.performLocationCombatAction(window.currentLobbyId,locationId,payload);
            scene.setCombatState(result.state);
            if(result.pending_action)scene.registerTraitDeferredAction(result.pending_action_id,payload);
            modal.remove();showNotification(result.pending_action?'Действие начато, ожидает полной оплаты':kind==='brigadier_order'?'Союзнику отправлено указание':'Уклонение действует до следующего хода','system');
        }catch(error){showNotification(error.message||'Действие не выполнено','system');}
        finally{button.disabled=false;}
    };
    document.body.append(modal);modal.style.display='flex';
}

async function showScouting(characterId, data) {
    const scene = await import('./locationScene.js');
    const locationId = window.isLocationActive ? scene.getCurrentLocationId() : null;
    const lobbyId = window.currentLobbyId;
    const [initialPoint, state] = await Promise.all([
        Server.getLocationScoutPoint(characterId),
        locationId ? Server.getLocationCombatState(lobbyId, locationId) : null,
    ]);
    let configured = initialPoint;
    const actor = state?.characters.find(person => Number(person.character_id) === Number(characterId));
    document.getElementById('trait-action-modal')?.remove();
    const modal = document.createElement('div');
    modal.id = 'trait-action-modal';
    modal.className = 'modal';
    modal.innerHTML = `
        <form class="modal-content scout-dialog" role="dialog" aria-modal="true" aria-labelledby="scout-dialog-title">
            <h3 id="scout-dialog-title">Осмотр территории</h3>
            <fieldset class="scout-sources">
                <legend>Откуда смотреть</legend>
                <label class="scout-source">
                    <input type="radio" name="scout_source" value="current" aria-describedby="scout-current-description">
                    <span><strong>С места персонажа</strong>
                    <span class="scout-source-text" id="scout-current-description">Осмотр в направлении взгляда персонажа.</span>
                    <span class="scout-source-status scout-current-status"></span></span>
                </label>
                <div class="scout-point-card">
                    <label class="scout-source">
                        <input type="radio" name="scout_source" value="point" aria-describedby="scout-remote-description">
                        <span><strong>Из точки на карте</strong>
                        <span class="scout-source-text" id="scout-remote-description">Отдельный обзор из точки ГМа. Персонаж остаётся на месте.</span>
                        <span class="scout-source-status scout-point"></span></span>
                    </label>
                    <button type="button" class="btn btn-secondary scout-configure"></button>
                </div>
            </fieldset>
            <label class="scout-instrument">Чем смотреть <select name="instrument" class="form-control"></select></label>
            <section class="scout-rules" aria-label="Сложность и бонусы">
                <p class="scout-difficulty"><strong>СЛ 12</strong><span>Вычтите бонусы Внимательности, Тактики и предмета.</span></p>
                <dl class="scout-bonuses">
                    <div><dt>Оружие</dt><dd><strong>Дальность ÷ 5</strong><small>округляется вниз</small></dd></div>
                    <div><dt>Обычный бинокль</dt><dd><strong>+10</strong><small>с 06:00 до 22:00</small></dd></div>
                    <div><dt>Бинокль Ночной</dt><dd><strong>+10</strong><small>круглосуточно</small></dd></div>
                    <div><dt>Бинокль с дальномером</dt><dd><strong>+15</strong><small>круглосуточно</small></dd></div>
                </dl>
            </section>
            <div class="scout-availability" role="status"></div>
            <div class="trait-result scout-result" role="status"></div>
            <div class="scout-actions">
                <button class="btn btn-secondary trait-close" type="button">Закрыть</button>
                <button class="btn btn-primary" type="submit"></button>
            </div>
        </form>`;
    const form = modal.querySelector('form');
    const {scout_source: source, instrument} = form.elements;
    const [currentSource, pointSource] = source;
    const sources = form.querySelector('.scout-sources');
    const submit = form.querySelector('[type="submit"]');
    const configure = modal.querySelector('.scout-configure');
    const resultText = modal.querySelector('.trait-result');
    const binoculars = [];
    const visit = (value, path) => {
        if (Array.isArray(value)) {
            value.forEach((item, index) => visit(item, [...path, index]));
            return;
        }
        if (!value || typeof value !== 'object') return;
        if (value.templateId && value.category === 'misc' && /^Бинокль/.test(value.name || '')) {
            binoculars.push({name: value.name, path});
        }
        for (const key of ['contents', 'pouches', 'storedItem']) visit(value[key], [...path, key]);
    };
    for (const root of ['inventory', 'equipment']) {
        for (const [key, value] of Object.entries(data[root] || {})) visit(value, [root, key]);
    }

    const refresh = (preferredSource = source.value) => {
        currentSource.disabled = !actor;
        pointSource.disabled = !configured.point;
        source.value = preferredSource === 'point' && configured.point ? 'point'
            : actor ? 'current' : configured.point ? 'point' : '';

        const point = source.value === 'point' ? configured.point : null;
        const blocked = state?.status === 'active' && (!point || point.location_id === locationId);
        const saved = configured.point;
        modal.querySelector('.scout-current-status').textContent = actor
            ? `Миниатюра размещена · этаж ${actor.floor_level ?? 0}`
            : 'Сначала разместите персонажа в открытой подлокации.';
        modal.querySelector('.scout-point').textContent = saved
            ? `Точка ГМа · ${configured.location_name} · (${saved.x.toFixed(1)}, ${saved.y.toFixed(1)}) · этаж ${saved.floor_level}`
            : 'Точку ещё не задали.';
        modal.querySelector('.scout-availability').textContent = blocked ? 'Осмотр территории доступен до начала боя.' : '';
        submit.disabled = !source.value || blocked;
        submit.textContent = point ? 'Открыть обзор' : actor ? 'Осмотреться на месте' : 'Начать осмотр';
        configure.hidden = !window.isGM || !locationId || state?.status === 'active';
        configure.textContent = saved ? 'Изменить точку на карте' : 'Поставить точку на карте';

        const previousInstrument = instrument.value;
        const drawnWeapon = actor ? (data.weapons || [])[actor.drawn_weapon_index] : null;
        instrument.replaceChildren(new Option(
            !point && drawnWeapon ? `${drawnWeapon.name || 'Оружие'} · в руках` : 'Без оптики', '',
        ));
        if (point) {
            for (const [index, weapon] of (data.weapons || []).entries()) {
                const range = Number(weapon.range ?? weapon.attributes?.range) || 0;
                instrument.add(new Option(`${weapon.name || 'Оружие'} · дальность ${range}`, `weapon:${index}`));
            }
        }
        binoculars.forEach((item, index) => instrument.add(new Option(item.name, `item:${index}`)));
        if ([...instrument.options].some(option => option.value === previousInstrument)) instrument.value = previousInstrument;
        instrument.disabled = !source.value || blocked;
    };
    sources.addEventListener('change', () => {
        resultText.textContent = '';
        refresh();
    });
    instrument.addEventListener('change', () => { resultText.textContent = ''; });
    configure.onclick = async () => {
        modal.style.display = 'none';
        const sheet = document.getElementById('character-sheet-modal');
        const display = sheet?.style.display;
        if (sheet) sheet.style.display = 'none';
        try {
            const point = await scene.chooseScoutObservationPoint();
            if (!point || !modal.isConnected) return;
            configured = await Server.setLocationScoutPoint(characterId, point);
            resultText.textContent = '';
            refresh('point');
        } catch (error) {
            resultText.textContent = error.message;
        } finally {
            if (sheet) sheet.style.display = display;
            modal.style.display = 'flex';
            configure.focus();
        }
    };
    modal.querySelector('.trait-close').onclick = () => modal.remove();
    modal.onclick = event => { if (event.target === modal) modal.remove(); };
    form.onsubmit = async event => {
        event.preventDefault();
        if (submit.disabled) return;
        submit.disabled = sources.disabled = instrument.disabled = configure.disabled = true;
        resultText.textContent = 'Выполняется осмотр…';
        try {
            const [type, index] = instrument.value.split(':');
            const choice = type === 'item' ? {item_path: binoculars[Number(index)].path}
                : type === 'weapon' ? {weapon_index: Number(index)} : {};
            if (source.value === 'point') {
                const details = await Server.scoutFromPoint(characterId, choice);
                if (!modal.isConnected) return;
                modal.remove();
                window.closeCharacterSheet?.();
                await window.enterLocation(details.location_id, {scoutView: {...details, returnLocationId: locationId}});
                scene.setLocationViewLevel(details.point.floor_level);
            } else {
                const result = await Server.performLocationCombatAction(lobbyId, locationId, {
                    location_character_id: actor.location_character_id, action_key: 'scout_location', attribute_choice: choice,
                });
                scene.setCombatState(result.state);
                const {check, targets} = result.narrative_action;
                scene.setScoutedCharacters(targets, characterId);
                renderScoutingResult(resultText, check, targets);
            }
        } catch (error) {
            resultText.textContent = error.message || 'Осмотр не выполнен';
        } finally {
            sources.disabled = configure.disabled = false;
            refresh();
        }
    };
    refresh();
    document.body.append(modal);
    modal.style.display = 'flex';
}
