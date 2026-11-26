import { rememberEquipmentChoice } from './equipmentChoices.js';

export function prostheticLimb(data,zone) {
    if (!(data.health?.effects || []).some(e=>e.type==='amputation'&&e.area===zone&&e.active!==false)) return null;
    const parts=data.health?.prostheses?.[zone] || {},base=parts.base,hand=parts.hand;
    const usable=item=>item?.attributes?.prosthesis && !item.broken && Number(item.durability)>0
        && (!(item.attributes.prosthesis.batteries || item.attributes.prosthesis.artifact_class) || item.energy_seconds>0);
    if (!usable(base) || base.attributes.prosthesis.provides_base && !usable(hand)) return null;
    const items=base.attributes.prosthesis.provides_base?[base,hand]:[base];
    return {efficiency:items.reduce((sum,item)=>sum+item.attributes.prosthesis.efficiency-(item.missed_lubrications||0),0)};
}

export function renderProstheses(container,data,operate,canEdit,characterId) {
    const inventory=[];
    const visit=(value,path)=>{
        if (Array.isArray(value)) value.forEach((item,index)=>visit(item,[...path,index]));
        else if(value && typeof value==='object') {
            if(value.name)inventory.push({item:value,path});
            for(const key of ['contents','pouches'])if(value[key])visit(value[key],[...path,key]);
        }
    };
    for(const [key,items] of Object.entries(data.inventory || {}))visit(items,['inventory',key]);
    for(const [key,item] of Object.entries(data.equipment || {}))visit(item,['equipment',key]);
    const available=inventory.filter(v=>v.item.attributes?.prosthesis);
    const entries=Object.entries(data.health?.prostheses || {}).flatMap(([zone,parts])=>Object.entries(parts).map(([slot,item])=>({zone,slot,item})));
    const meta=data.health?.combatMeta || {};
    if(!available.length && !entries.length && !meta.prosthesisSurgeryId && !meta.prosthesisSurgeryPatientId && !meta.prosthesisSurgeryResult)return;
    const section=document.createElement('section');section.className='loadout-group prostheses';
    const heading=document.createElement('h4');heading.textContent='Протезы';section.append(heading);
    if(meta.prosthesisSurgeryId || meta.prosthesisSurgeryPatientId){
        const status=document.createElement('p');status.textContent='Идёт операция с протезом. Окончание определяется игровым временем.';section.append(status);
        const cancel=document.createElement('button');cancel.type='button';cancel.className='btn btn-sm btn-secondary';cancel.textContent='Прервать операцию';cancel.disabled=!canEdit;
        cancel.onclick=()=>{if(window.confirm('Прервать операцию? Расходники уже потрачены.'))operate({operation:'cancel_surgery'})};section.append(cancel);
    }else if(meta.prosthesisSurgeryResult){
        const result=meta.prosthesisSurgeryResult,status=document.createElement('p');
        status.textContent=`Последняя операция: ${result.success?'успех':result.reason?'прервана':'провал'}${result.roll!=null?` · d20: ${result.roll}, СЛ ${result.difficulty}`:''}. Расходники потрачены.`;section.append(status);
    }
    const active=window.locationCombatState?.status==='active';
    const disabled=!canEdit || active && window.locationCombatState.current_character?.character_id!==characterId;
    const button=(row,text,payload,blocked=false)=>{
        const b=document.createElement('button');b.type='button';b.className='btn btn-sm btn-secondary';
        b.textContent=text;b.disabled=disabled || blocked;b.onclick=()=>operate(payload);row.append(b);
    };
    const labels={leftArm:'Левая рука',rightArm:'Правая рука',leftLeg:'Левая нога',rightLeg:'Правая нога'};
    for(const {zone,slot,item} of entries) {
        const row=document.createElement('div');row.className='prosthesis-row';
        const p=item.attributes?.prosthesis || {},text=document.createElement('p');
        const efficiency=(p.efficiency||0)-(item.missed_lubrications||0);
        text.textContent=`${labels[zone]} · ${item.name} · прочность ${item.durability}/${p.durability} · эффективность ${efficiency}${item.broken?' · сломан':p.batteries||p.artifact_class?` · питание ${Math.ceil((item.energy_seconds||0)/60)} мин`:''}${item.lubrication_remaining?` · смазка: ещё ${Math.ceil(item.lubrication_remaining/60)} мин`:''}`;
        row.append(text);
        if(['strap','base'].includes(p.mount) && (slot==='hand'||!data.health.prostheses[zone].hand))
            button(row,`Снять${active?` · ${slot==='hand'?5:3} ОД`:''}`,{operation:'remove',zone});
        if(p.mount==='clamp'&&slot==='base'&&!data.health.prostheses[zone].hand){
            const b=document.createElement('button');b.type='button';b.className='btn btn-sm btn-secondary';
            b.textContent='Снять операцией · 1 ч';b.disabled=disabled||active||Boolean(meta.prosthesisSurgeryId||meta.prosthesisSurgeryPatientId);
            b.onclick=()=>window.openProsthesisSurgery(characterId);row.append(b);
        }
        const supplies=inventory.filter(({item:source})=>!source.attributes?.rechargeable_battery
            && (/батаре|набор смазочных приспособлений/i.test(source.name)||source.category==='artifact'));
        if(supplies.length){
            const select=document.createElement('select');select.className='form-control';select.disabled=disabled||active;
            supplies.forEach(({item:source,path},index)=>{const o=document.createElement('option');o.value=source.id || JSON.stringify(path);o.textContent=source.name;select.append(o)});
            rememberEquipmentChoice(select,`${characterId}:prosthesis:${zone}:${slot}`);row.append(select);
            const b=document.createElement('button');b.type='button';b.className='btn btn-sm btn-secondary';b.textContent='Использовать для протеза';b.disabled=disabled||active||item.broken;
            b.onclick=()=>{const source=supplies.find(({item,path})=>(item.id||JSON.stringify(path))===select.value);if(source)operate({operation:/набор смазочных/i.test(source.item.name)?'lubricate':'power',zone,slot,path:source.path})};row.append(b);
        }
        const cells = p.batteries ? inventory.filter(({item:source,path}) =>
            source.attributes?.rechargeable_battery && Number(source.attributes.charge_percent ?? 100) > 0
            && Number(source.quantity ?? 1) >= 1 && !path.includes('installedModules'))
            .flatMap(entry => Array.from({length: Math.min(p.batteries, Math.floor(Number(entry.item.quantity ?? 1)))},
                (_, index) => ({...entry, unit: index + 1}))) : [];
        if (cells.length) {
            const label = document.createElement('label');
            label.textContent = `Выберите аккумуляторы · ${p.batteries} шт.`;
            const select = document.createElement('select');
            select.className = 'form-control';
            select.multiple = true;
            select.size = Math.min(4, Math.max(2, cells.length));
            select.disabled = disabled || active || item.broken;
            cells.forEach(({item:cell,unit}, index) => {
                const option = document.createElement('option');
                option.value = String(index);
                option.textContent = `${cell.name}${Number(cell.quantity ?? 1) > 1 ? ` · ${unit}-я из стопки` : ''} · ${Number(cell.attributes.charge_percent ?? 100).toFixed(1)}%`;
                option.selected = cells.length === p.batteries;
                select.append(option);
            });
            label.append(select);
            row.append(label);
            const install = document.createElement('button');
            install.type = 'button';
            install.className = 'btn btn-sm btn-secondary';
            install.textContent = 'Установить аккумуляторы';
            const update = () => { install.disabled = select.disabled || select.selectedOptions.length !== p.batteries; };
            select.onchange = update;
            update();
            install.onclick = () => operate({operation:'power',zone,slot,
                battery_paths:[...select.selectedOptions].map(option => cells[Number(option.value)].path)});
            row.append(install);
        }
        section.append(row);
    }
    for(const {item,path} of available){
        const row=document.createElement('div'),caption=document.createElement('span');caption.textContent=item.name+' ';row.append(caption);
        const rule=item.attributes.prosthesis, surgical=['clamp','integrated'].includes(rule.mount);
        const select=document.createElement('select');select.className='form-control';select.disabled=disabled;
        for(const [zone,label] of Object.entries(labels)){const o=document.createElement('option');o.value=zone;o.textContent=label;select.append(o)}if(!surgical)row.append(select);
        rememberEquipmentChoice(select,`${characterId}:prosthesis-target:${item.id||JSON.stringify(path)}`);
        const b=document.createElement('button');b.type='button';b.className='btn btn-sm btn-secondary';b.disabled=disabled||surgical&&active||Boolean(meta.prosthesisSurgeryId||meta.prosthesisSurgeryPatientId);
        b.textContent=surgical?`Операция · ${rule.installation.duration_seconds/3600} ч`:`Установить${active?` · ${rule.mount==='base'?5:10} ОД`:''}`;
        b.onclick=()=>surgical?window.openProsthesisSurgery(characterId):
            operate({operation:'install',zone:select.value,path});row.append(b);section.append(row);
    }
    container.append(section);
}
