import { Server } from './api.js';
import { getErrorMessage } from './utils.js';

const categories = {
    combat: 'Бой', movement: 'Движение', inventory: 'Предметы и экипировка',
    medicine: 'Медицина', roll: 'Броски', trade: 'Обмен и торговля', crafting: 'Работа и ремесло', other: 'Прочее',
};
const actionsByCategory = {
    movement: new Set(['move', 'jump', 'mutant_jump', 'recover_jump_balance', 'change_posture', 'change_facing', 'body_transport']),
    medicine: new Set(['medical_procedure', 'surgeon_reduction', 'bleeding_pressure', 'auto_injector', 'prosthesis', 'recover_concussion']),
    inventory: new Set(['draw_weapon', 'stow_weapon', 'weapon_grip', 'reload_weapon', 'load_ammunition', 'reload_underbarrel',
        'clear_weapon_jam', 'consumable_use', 'use_item', 'change_equipment', 'change_equipment_module', 'belt_attachment',
        'filter_recharge', 'portable_light', 'prepare_water', 'pour_water', 'equipment_care', 'spend_resources']),
    combat: new Set(['attack', 'defend', 'evade', 'aim', 'brace_weapon', 'leave_cover', 'start_combat', 'end_combat', 'end_turn',
        'explosive_attack', 'redirect_grenade', 'throw_item', 'place_gunpoint', 'gunpoint_shot', 'grapple', 'escape_anomaly']),
};

function categoryFor(entry) {
    if (Object.hasOwn(categories, entry.kind)) return entry.kind;
    if (entry.action === 'skill_check') return 'roll';
    for (const [category, actions] of Object.entries(actionsByCategory)) {
        if (actions.has(entry.action)) return category;
    }
    return /^(melee_|grapple_|mutant_)/.test(entry.action || '') ? 'combat' : 'other';
}

export function journalResources(entry) {
    return [`${Number(entry.action_points) || 0} ОД`, `${Number(entry.movement_points) || 0} ОП`,
        `${Number(entry.free_actions) || 0} СД`].join(' · ');
}

export function journalCheckText(check) {
    const rolls = (check.rolls || []).filter(value => Number.isFinite(value));
    const parts = [check.label || 'Проверка'];
    if (check.zone) parts.push(check.zone);
    if (rolls.length) parts.push(`${rolls.length > 1 ? 'Кубы' : 'Куб'}: ${rolls.join(' / ')}`);
    else if (check.automatic) parts.push('без броска');
    if (Number.isFinite(check.total)) parts.push(`итог ${check.total}`);
    if (Number.isFinite(check.difficulty)) parts.push(`СЛ ${Number(check.difficulty.toFixed(2))}`);
    if (Number.isFinite(check.threshold)) parts.push(`нужно ${check.comparison || '≤'} ${Number(check.threshold.toFixed(2))}`);
    if (typeof check.success === 'boolean') parts.push(check.success ? 'успех' : 'провал');
    if (check.reason) parts.push(check.reason);
    if (check.result) parts.push(check.result);
    return parts.join(' · ');
}

const legacyTraumas = {additional_trauma:'Тип травмы в старой записи не сохранён',fracture:'Перелом',concussion:'Контузия',
    hearing_damage:'Повреждение слуха',bleeding:'Кровотечение',shock:'Болевой шок',limb_loss:'Утрата конечности'};
const readableTrauma = text => String(text).replace(/\b(additional_trauma|fracture|concussion|hearing_damage|bleeding|shock|limb_loss)\b/g,
    code=>legacyTraumas[code]);

export function journalEntryEvents(entry) {
    if(entry.events?.length)return entry.events;
    if(!entry.hit_details?.length)return [];
    const roots=entry.hit_details.filter(hit=>Number.isFinite(hit.blast_damage)||Number.isFinite(hit.fragment_damage)).map(hit=>hit.label);
    const subjects=new Map();
    for(const hit of entry.hit_details){
        const parent=roots.find(root=>hit.label?.startsWith(root+' ')&&/^\d+$/.test(hit.label.slice(root.length+1)));
        const name=parent||hit.label||'Цель';
        if(!subjects.has(name))subjects.set(name,{name,hits:[],checks:[]});
        const target=subjects.get(name);
        target.hits.push({...hit,traumas:(hit.traumas||[]).map(readableTrauma)});
    }
    const unassigned=[];
    for(const check of entry.checks||[]){
        const target=[...subjects.values()].find(t=>check.label===t.name||check.label?.startsWith(t.name+' ·'));
        if(target)target.checks.push(check);else unassigned.push(check);
    }
    for(const target of subjects.values())target.damage_total=target.hits.reduce((sum,hit)=>
        sum+['damage','blast_damage','fragment_damage'].reduce((amount,key)=>amount+(Number(hit[key])||0),0),0);
    return [{kind:roots.length?'explosion':'attack',title:roots.length?'Последствия взрыва':entry.label,
        targets:[...subjects.values()],checks:unassigned,legacy:true}];
}

function node(tag,text,className) {
    const element=document.createElement(tag);if(text!=null)element.textContent=text;
    if(className)element.className=className;return element;
}

function checksBlock(rows,label='Подробности бросков') {
    const details=node('details',null,'journal-roll-details');
    details.append(node('summary',`${label} (${rows.length})`));
    for(const check of rows){
        const line=node('div',null,'journal-roll');
        line.append(node('strong',check.label||'Проверка'));
        const values=[];
        if(check.rolls?.length){
            const dice=check.die?`к${check.die}`:'Кубы';
            values.push(`${dice}: ${check.rolls.join(' / ')}`);
        }else if(check.automatic)values.push('Без броска');
        if(Number.isFinite(check.total))values.push(`итог ${Number(check.total.toFixed(2))}`);
        if(Number.isFinite(check.difficulty))values.push(`сложность ${Number(check.difficulty.toFixed(2))}`);
        if(Number.isFinite(check.threshold))values.push(`нужно ${check.comparison||'≤'} ${Number(check.threshold.toFixed(2))}`);
        if(check.zone)values.push(check.zone);
        line.append(node('div',values.join(' · ')));
        if(typeof check.success==='boolean')line.append(node('span',check.success?'Успех':'Провал',check.success?'journal-success':'journal-failure'));
        if(check.result)line.append(node('div',readableTrauma(check.result)));
        if(check.reason)line.append(node('div',check.reason));
        details.append(line);
    }
    return details;
}

function targetBlock(target) {
    const block=node('section',null,'journal-target');
    const heading=node('div',null,'journal-target-heading');
    heading.append(node('strong',target.name||'Цель'));
    if(target.condition)heading.append(node('span',target.condition,'journal-failure'));
    else if(target.outcome)heading.append(node('span',target.outcome,target.outcome==='Промах'?'journal-muted':'journal-success'));
    block.append(heading);
    if(target.weapon_name)block.append(node('small',`Оружие: ${target.weapon_name}`));
    if(target.context)block.append(node('small',target.context));
    for(const text of target.notes||[])block.append(node('div',text));
    if(Number.isFinite(target.damage_total))block.append(node('div',`Получено урона: ${target.damage_total}`,'journal-damage-total'));
    const hitChecks=(target.checks||[]).filter(check=>check.label?.startsWith('Попадание'));
    const firstCheck=hitChecks.length===1?hitChecks[0]:null;
    if(firstCheck)block.append(node('div',journalCheckText(firstCheck),'journal-hit-check'));
    if(target.hits?.length){
        const table=node('table',null,'journal-hits');
        const head=node('tr');for(const title of ['Куда','Урон','Травмы и последствия'])head.append(node('th',title));
        const thead=node('thead');thead.append(head);table.append(thead);
        const body=node('tbody');
        for(const hit of target.hits){
            const row=node('tr'),zone=node('td',hit.zone||'Тело');
            if(hit.label&&hit.label!=='Основное попадание')zone.append(node('small',hit.label));
            if(hit.distribution?.length)zone.append(node('small','Пропорционально ОЗ зон'));
            const damage=[];
            for(const [key,label] of [['damage','Урон'],['blast_damage','Волна'],['fragment_damage','Осколки']]){
                if(Number.isFinite(hit[key]))damage.push(`${label}: ${hit[key]}`);
            }
            row.append(zone,node('td',damage.join('\n')||'—'),node('td',hit.traumas?.length?hit.traumas.map(readableTrauma).join('\n'):'Нет'));
            body.append(row);
        }
        table.append(body);block.append(table);
    }
    const checks=(target.checks||[]).filter(check=>check!==firstCheck);
    if(checks.length)block.append(checksBlock(checks,'Кубы и проверки этой цели'));
    return block;
}

function coverHitBlock(impacts) {
    const section = node('section', null, 'journal-target');
    section.append(node('strong', 'Попадания в укрытия'));
    for (const impact of impacts) {
        const line = node('div', null, 'journal-roll');
        const shot = impact.shot_number ? `Выстрел ${impact.shot_number} · ` : '';
        line.append(node('strong', `${shot}${impact.name}`));
        const parts = [impact.penetrated ? 'Пробито' : 'Остановило пулю'];
        if (Number.isFinite(impact.hp)) {
            const before = Number.isFinite(impact.hp_before) ? `${impact.hp_before} → ` : '';
            parts.push(`ОЗ ${before}${impact.hp}/${impact.max_hp}`);
        }
        line.append(node('div', parts.join(' · ')));
        section.append(line);
    }
    return section;
}

export function renderJournalEntry(entry) {
    const events=journalEntryEvents(entry),card=node('article',null,'action-journal-entry');
    card.dataset.actionId=entry.id;card.dataset.actionStatus=entry.status;
    const header=node('header',null,'journal-entry-heading');
    const title=events.find(event=>event.kind==='explosion')?.title||events[0]?.title||entry.label;
    header.append(node('strong',title));
    const time=node('time',new Date(entry.timestamp).toLocaleTimeString('ru'));time.dateTime=entry.timestamp;header.append(time);card.append(header);
    const detonation=events.some(event=>event.kind==='explosion')&&entry.action==='end_turn';
    card.append(node('div',`${detonation?'При завершении хода':'Персонаж'}: ${entry.character_name||'не указан'}`,'journal-actor'));
    if(entry.status!=='completed')card.append(node('div',entry.status_label||entry.status,'journal-status'));
    const paid=Number(entry.action_points)||Number(entry.movement_points)||Number(entry.free_actions);
    if(entry.kind!=='roll'&&paid)card.append(node('div',`Затрачено: ${journalResources(entry)}`,'journal-payment'));
    if(entry.ammunition?.length)card.append(node('div','Израсходовано: '+entry.ammunition.map(i=>`${i.name} ×${i.quantity}`).join('; '),'journal-ammunition'));
    if(entry.location_name)card.append(node('small',`Место: ${entry.location_name}`,'journal-place'));
    if(entry.remaining_action_points>0&&entry.status==='paying')card.append(node('div',`Осталось доплатить: ${entry.remaining_action_points} ОД`));
    if(entry.reason)card.append(node('div',getErrorMessage({error:entry.reason}),'journal-failure'));
    for(const event of events){
        const section=node('section',null,'journal-event');
        if(events.length>1)section.append(node('h4',event.title));
        const source=event.source_name||(['attack','throw'].includes(event.kind)&&entry.action!=='end_turn'?entry.character_name:null);
        if(source)section.append(node('div',`Источник: ${source}`,'journal-source'));
        if(event.instrument)section.append(node('div',`Средство: ${event.instrument}`));
        if(event.position&&Number.isFinite(event.position.x)&&Number.isFinite(event.position.y))section.append(node('small',
            `Точка: ${Number(event.position.x.toFixed(1))}; ${Number(event.position.y.toFixed(1))}`));
        if(event.context)section.append(node('p',event.context));
        if(event.cover_hits?.length)section.append(coverHitBlock(event.cover_hits));
        for(const target of event.targets||[])section.append(targetBlock(target));
        if(!event.targets?.length&&event.kind==='explosion'&&!event.context)section.append(node('div','Персонажи не задеты'));
        if(event.checks?.length)section.append(checksBlock(event.checks,event.legacy?'Старые кубы без сохранённой привязки к цели':'Броски действия'));
        card.append(section);
    }
    if(!events.length){
        if(entry.outcome)card.append(node('div',entry.outcome,'journal-outcome'));
        if(entry.checks?.length){
            if(entry.checks.length===1)card.append(node('div',journalCheckText(entry.checks[0]),'journal-hit-check'));
            else card.append(checksBlock(entry.checks,'Проверки действия'));
        }
    }
    return card;
}

export function journalHitText(hit) {
    const parts = [hit.label || 'Попадание'];
    if (hit.zone) parts.push(hit.zone);
    if (Number.isFinite(hit.damage)) parts.push(`урон ${hit.damage}`);
    if (Number.isFinite(hit.blast_damage)) parts.push(`волна ${hit.blast_damage}`);
    if (Number.isFinite(hit.fragment_damage)) parts.push(`осколки ${hit.fragment_damage}`);
    if (hit.traumas?.length) parts.push(`травмы: ${hit.traumas.join('; ')}`);
    return parts.join(' · ');
}

export function initActionJournal() {
    const panel = document.getElementById('panel-chat');
    const messages = panel?.querySelector('.chat-messages');
    if (!messages || panel.querySelector('.action-journal')) return;
    const list = document.createElement('div');
    list.className = 'action-journal';
    list.setAttribute('role', 'log');
    list.setAttribute('aria-label', 'Последние действия');
    const toolbar = document.createElement('label');
    toolbar.className = 'action-journal-filter';
    toolbar.textContent = 'Категория';
    const category = document.createElement('select');
    category.className = 'form-control';
    category.add(new Option('Все действия', 'all'));
    for (const [value, label] of Object.entries(categories)) category.add(new Option(label, value));
    toolbar.append(category);
    messages.after(toolbar, list);
    let generation = 0, timer;
    let entries = [], showLatest = true;
    const isOpen = () => !panel.hidden && !panel.classList.contains('collapsed') && panel.dataset.chatView === 'actions';
    const render = () => {
        const oldTop = list.scrollTop;
        const followLatest = showLatest || list.scrollHeight - list.clientHeight - oldTop < 12;
        list.replaceChildren();
        const visible = category.value === 'all' ? entries : entries.filter(entry => categoryFor(entry) === category.value);
        if (!visible.length) list.textContent = category.value === 'all' ? 'Записанных действий пока нет' : 'В этой категории пока нет действий';
        visible.forEach(entry => list.append(renderJournalEntry(entry)));
        list.scrollTop = followLatest && list.lastElementChild ? list.lastElementChild.offsetTop : oldTop;
        showLatest = false;
    };
    const refresh = async () => {
        if (!isOpen()) return;
        const request = ++generation, lobbyId = window.currentLobbyId;
        try {
            const result = await Server.getActionJournal(lobbyId);
            if (request !== generation || lobbyId !== window.currentLobbyId || !isOpen()) return;
            entries = [...new Map(result.entries.map(entry => [`${entry.character_id}:${entry.id}`, entry])).values()];
            render();
        } catch (error) {
            if (request === generation && isOpen()) list.textContent = error.message || 'Не удалось загрузить действия';
        }
    };
    const schedule = () => { clearTimeout(timer); timer = setTimeout(refresh, 30); };
    category.addEventListener('change', () => { showLatest = true; render(); });
    let open = isOpen();
    new MutationObserver(() => {
        const current = isOpen();
        if (current === open) return;
        open = current;
        if (open) { showLatest = true; schedule(); }
        else generation++;
    }).observe(panel, {attributes:true, attributeFilter:['data-chat-view','hidden','class']});
    window.addEventListener('action-journal-updated', schedule);
    refresh();
}
