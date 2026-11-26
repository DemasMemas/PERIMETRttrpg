import {modificationTitle,modificationTargetLabel,renderModificationParts,renderModificationMap} from './modificationOptions.js';
import {renderRepairPreview,gasMaskRepairState,gasMaskRepairUnavailable} from './repairPresentation.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const rubles = value => `${Number(value).toLocaleString('ru-RU')} ₽`;
const tradeNotices = new Set();

export function tradeResultNotice(result) {
    const key = `${result.id}:${result.status}`;
    const messages = {completed:result.payload?._merchant ? 'Сделка завершена' : 'Обмен завершён',
        pending:'Предложение обмена отправлено',rejected:'Предложение обмена отклонено',cancelled:'Предложение обмена отменено'};
    if (!messages[result.status] || tradeNotices.has(key)) return null;
    if (result.status === 'pending' && ['completed','rejected','cancelled'].some(status=>tradeNotices.has(`${result.id}:${status}`))) return null;
    tradeNotices.add(key);
    if (tradeNotices.size>500) tradeNotices.delete(tradeNotices.values().next().value);
    return {message:messages[result.status],type:result.status==='completed'?'success':'system'};
}
export const categoryNames = {weapon:'Оружие',melee_weapon:'Ближний бой',armor:'Броня',helmet:'Шлемы',
    gas_mask:'Противогазы',mask:'Маски',ammo:'Патроны',magazine:'Магазины',grenade:'Гранаты',
    consumable:'Расходники',tool:'Инструменты',crafting_material:'Материалы',
    container:'Контейнеры',backpack:'Рюкзаки',vest:'Разгрузки',pouch:'Подсумки',
    weapon_module:'Оружейные модули',headphones:'Наушники',glasses:'Очки',gloves:'Перчатки',
    jewelry:'Бижутерия',device:'Приборы',detector:'Детекторы',artifact:'Артефакты',
    misc:'Прочее',belt:'Пояса',armor_plate:'Бронеплиты',exoskeleton_module:'Модули экзоскелета'};

export function tradeEntryKey(entry) {
    return entry.item?.id != null ? `id:${entry.item.id}` : `path:${JSON.stringify(entry.path)}`;
}

export function tradeOffer(entries, selected) {
    return entries.filter(entry => selected.has(tradeEntryKey(entry))).map(entry => ({
        item_id: entry.item?.id ?? null, path: [...entry.path], name: entry.item?.name || 'Предмет',
        amount: selected.get(tradeEntryKey(entry)),
    }));
}

export function merchantTotals(entries, selected, prices, purchasePrices = {}, salePrices = {}) {
    const total = (side, field) => entries[side].reduce((sum, entry) => sum
        + (selected[side].get(tradeEntryKey(entry)) || 0) * merchantEntryPrice(entry, prices, field, purchasePrices, salePrices), 0);
    const sale = total('actor', 'buy'), purchase = total('target', 'sell');
    return {sale, purchase, actorMoney:Math.max(0, purchase-sale), targetMoney:Math.max(0, sale-purchase)};
}

function merchantEntryPrice(entry, prices, side, purchasePrices, salePrices) {
    const quoted = side === 'buy' ? salePrices[JSON.stringify(entry.path)] : undefined;
    return quoted ?? merchantUnitPrice(entry.item, prices, side, purchasePrices);
}

export function merchantUnitPrice(item, prices, side, purchasePrices = {}) {
    const templateId = String(item?.templateId);
    if (side === 'sell' && Object.hasOwn(purchasePrices, templateId)) return purchasePrices[templateId];
    const price = Number(prices[templateId]?.[side] || 0);
    if (item?.category !== 'tool') return price;
    const maximum = Number(item.maxUses ?? item.attributes?.max_uses ?? item.attributes?.uses);
    if (!Number.isSafeInteger(maximum) || maximum <= 0) return price;
    const remaining = Number(item.uses ?? item.attributes?.uses_remaining ?? maximum);
    return Number.isSafeInteger(remaining) && remaining >= 0 && remaining <= maximum
        ? Math.floor(price * remaining / maximum) : price;
}

export function validateTrade({actorOffer, targetOffer, actorMoney, targetMoney, actorBalance, targetBalance}) {
    for (const [value, available] of [[actorMoney, actorBalance], [targetMoney, targetBalance]]) {
        if (!Number.isSafeInteger(value) || value < 0) return 'Укажите целое неотрицательное число рублей.';
        if (value > available) return 'В предложении указано больше денег, чем есть у персонажа.';
    }
    if (!Number.isSafeInteger(actorBalance - actorMoney + targetMoney)
        || !Number.isSafeInteger(targetBalance - targetMoney + actorMoney)) return 'Слишком большая сумма.';
    for (const offer of [actorOffer, targetOffer]) {
        for (let index = 0; index < offer.length; index++) {
            const entry = offer[index];
            if (!Number.isSafeInteger(entry.amount) || entry.amount < 1) return 'Количество должно быть положительным целым числом.';
            if (offer.some((other, otherIndex) => otherIndex !== index && other.path.length <= entry.path.length
                && other.path.every((part, partIndex) => part === entry.path[partIndex]))) {
                return 'Выберите контейнер целиком или вещи внутри него.';
            }
        }
    }
    if (!actorOffer.length && !targetOffer.length && !actorMoney && !targetMoney) return 'Выберите вещи или деньги для передачи.';
    return '';
}

export function renderTradeEditor(modal, {actor, target, actorEntries, targetEntries, quantity, onSubmit, onClose,
                                        merchant=null, merchantPurchasePrices={}, merchantSalePrices={}, onConfigure=null, onRepair=null,
                                        onModification=null, onHaggle=null}) {
    const shop = merchant?.enabled === true;
    const prices = merchant?.prices || {};
    const selected = {actor: new Map(), target: new Map()};
    const balances = {actor: Number(actor.data?.inventory?.money || 0), target: Number(target.data?.inventory?.money || 0)};
    const allowed = (entry, side) => !entry.item?.createdByPlayer && prices[String(entry.item?.templateId)]?.[side] != null;
    const entries = {actor: shop ? actorEntries.filter(entry=>allowed(entry,'buy')) : actorEntries,
        target: shop ? targetEntries.filter(entry=>entry.path[0]==='inventory'&&allowed(entry,'sell')) : targetEntries};
    modal.innerHTML = `<div class="modal-content character-trade">
        <div class="character-trade-heading"><div><h3>${shop ? 'Торговля' : 'Обмен'}</h3><small>${shop ? 'В бою — 2 ОД. Сделка выполняется сразу.' : 'В бою — 2 ОД после согласия'}</small></div>
        <button type="button" class="btn btn-secondary trade-close" aria-label="Закрыть">×</button></div>
        <div class="character-trade-sides">${[['actor', actor], ['target', target]].map(([side, character]) => `
            <section class="character-trade-side" data-trade-side="${side}">
                <h4>${escape(character.name)}</h4><div>Доступно: ${rubles(balances[side])}</div>
                <label class="trade-money-label">${shop ? (side === 'actor' ? 'Доплатить торговцу' : 'Получить от торговца') : (side === 'actor' ? 'Передать деньги' : 'Запросить деньги')}
                    <span><input type="number" min="0" max="${balances[side]}" step="1" value="0" class="form-control trade-money" ${shop ? 'readonly' : ''} aria-label="${side === 'actor' ? 'Передать рублей' : 'Запросить рублей'}"> ₽</span></label>
                <small class="trade-balance"></small>
                <div class="trade-filters"><input type="search" class="form-control trade-search" placeholder="Поиск по названию" aria-label="Найти предмет">
                    <select class="form-control trade-category" aria-label="Категория"><option value="">Все категории</option>${[...new Set(entries[side].map(entry => entry.item?.category || 'misc'))]
                        .sort((a,b) => (categoryNames[a] || 'Прочее').localeCompare(categoryNames[b] || 'Прочее','ru'))
                        .map(key => `<option value="${escape(key)}">${escape(categoryNames[key] || 'Прочее')}</option>`).join('')}</select></div>
                <div class="trade-item-list"></div>
            </section>`).join('')}</div>
        <div class="trade-summary" aria-live="polite"></div><div class="trade-error" role="status"></div>
        ${shop && onHaggle ? `<div class="trade-haggle-status" aria-live="polite" hidden></div>` : ''}
        <div class="form-actions">${onConfigure ? '<button type="button" class="btn btn-secondary trade-configure">Настроить услуги НПС</button>' : ''}
            ${onRepair ? '<button type="button" class="btn btn-secondary trade-repair">Ремонт у механика</button>' : ''}
            ${onModification ? '<button type="button" class="btn btn-secondary trade-modification">Установить модификацию</button>' : ''}
            ${target.data?.merchant?.enabled ? `<button type="button" class="btn btn-secondary trade-mode">${shop ? 'Обычный обмен' : 'Торговля по прайсу'}</button>` : ''}
            <button type="button" class="btn btn-secondary trade-reset">Очистить выбор</button>
            ${shop && onHaggle ? `<select class="form-control trade-haggle-skill" aria-label="Навык для торга">
                <option value="barter">Бартер</option><option value="persuasion">Убеждение</option>
                <option value="deception">Обман</option><option value="intimidation">Устрашение</option></select>
                <button type="button" class="btn btn-secondary trade-haggle">Торговаться</button>` : ''}
            <button type="button" class="btn btn-primary trade-confirm">${shop ? 'Заключить сделку' : 'Предложить обмен'}</button></div></div>`;
    const sides = Object.fromEntries(['actor','target'].map(side => [side, modal.querySelector(`[data-trade-side="${side}"]`)]));
    const money = side => Number(sides[side].querySelector('.trade-money').value);
    const offer = side => tradeOffer(entries[side], selected[side]);
    const haggleButton = modal.querySelector('.trade-haggle');
    let negotiation = null;
    let submitting = false;
    const payload = () => ({actor_offer:offer('actor'), target_offer:offer('target'),
        actor_money:money('actor'), target_money:money('target'), merchant_mode:shop,
        actor_revision:actor.data?._revision ?? actor.revision, target_revision:target.data?._revision ?? target.revision});
    const update = () => {
        const quote = negotiation ? {sale:negotiation.sale_total, purchase:negotiation.purchase_total,
            actorMoney:negotiation.actor_money, targetMoney:negotiation.target_money}
            : shop ? merchantTotals(entries, selected, prices, merchantPurchasePrices, merchantSalePrices) : null;
        if (quote) {
            sides.actor.querySelector('.trade-money').value = quote.actorMoney;
            sides.target.querySelector('.trade-money').value = quote.targetMoney;
        }
        const actorMoney = money('actor'), targetMoney = money('target');
        for (const side of ['actor','target']) {
            const delta = side === 'actor' ? targetMoney - actorMoney : actorMoney - targetMoney;
            sides[side].querySelector('.trade-balance').textContent = `После обмена: ${rubles(balances[side] + delta)}`;
        }
        const summary = side => {
            const count = offer(side).reduce((sum, entry) => sum + entry.amount, 0);
            return `${count} шт. · ${rubles(money(side))}`;
        };
        const settlement = actorMoney ? `Доплачиваете ${rubles(actorMoney)}` : `Получаете ${rubles(targetMoney)}`;
        modal.querySelector('.trade-summary').textContent = quote
            ? `Продаёте: ${rubles(quote.sale)}     Покупаете: ${rubles(quote.purchase)}${negotiation ? ` · После торга: ${settlement}` : ''}`
            : `Отдаёте: ${summary('actor')}     Получаете: ${summary('target')}`;
        const error = validateTrade({actorOffer:offer('actor'),targetOffer:offer('target'),actorMoney,targetMoney,
            actorBalance:balances.actor,targetBalance:balances.target});
        modal.querySelector('.trade-error').textContent = error;
        modal.querySelector('.trade-confirm').disabled = submitting || Boolean(error);
        if (haggleButton) {
            const rounds = negotiation?.rounds.length || 0;
            const items = [...offer('actor'), ...offer('target')];
            haggleButton.disabled = submitting || rounds >= (negotiation?.max_rounds ?? 3)
                || (!rounds && !actorMoney && !targetMoney)
                || !items.length || items.some(item => !Number.isSafeInteger(item.amount) || item.amount < 1);
            haggleButton.textContent = rounds ? 'Следующий раунд' : 'Торговаться';
            const status = modal.querySelector('.trade-haggle-status');
            status.hidden = !rounds;
            if (rounds) {
                const round = negotiation.rounds.at(-1);
                const outcome = round.change > 0 ? 'Цена стала выгоднее' : round.change < 0 ? 'Цена стала хуже' : 'Цена прежняя';
                const advantage = round.actor.advantage
                    ? ` · «Оптовик»: ${round.actor.rolls.join(' и ')}, взято ${round.actor.roll}` : '';
                status.textContent = `Раунд ${rounds} из ${negotiation.max_rounds} · Вы ${round.actor.total}, торговец ${round.target.total}${advantage} · ${outcome}`;
            }
        }
    };
    const renderList = side => {
        const panel = sides[side], container = panel.querySelector('.trade-item-list');
        const search = panel.querySelector('.trade-search').value.trim().toLocaleLowerCase('ru');
        const category = panel.querySelector('.trade-category').value;
        container.replaceChildren();
        for (const entry of entries[side]) {
            if (search && !String(entry.item?.name || '').toLocaleLowerCase('ru').includes(search)) continue;
            if (category && entry.item?.category !== category) continue;
            const key = tradeEntryKey(entry), available = quantity(entry.item);
            const row = document.createElement('div');
            row.className = 'trade-item-row';
            row.innerHTML = `<label><input type="checkbox" ${selected[side].has(key) ? 'checked' : ''} ${negotiation ? 'disabled' : ''}><span><strong>${escape(entry.item?.name || 'Предмет')}</strong>
                <small>${escape(entry.rootLabel || '')} · доступно ${available}${shop ? ` · ${rubles(merchantEntryPrice(entry, prices, side==='actor'?'buy':'sell', merchantPurchasePrices, merchantSalePrices))}/шт.` : ''}</small></span></label>
                <input type="number" class="form-control trade-quantity" value="${selected[side].get(key) ?? 1}" min="1" max="${available}" step="1" aria-label="Количество: ${escape(entry.item?.name)}" ${selected[side].has(key) && !negotiation ? '' : 'disabled'}>`;
            const checkbox = row.querySelector('[type="checkbox"]'), input = row.querySelector('.trade-quantity');
            checkbox.onchange = () => {
                input.disabled = !checkbox.checked;
                if (checkbox.checked) selected[side].set(key, Number(input.value));
                else selected[side].delete(key);
                update();
            };
            input.oninput = () => {
                input.value = Math.min(available, Number(input.value));
                selected[side].set(key, Number(input.value));
                update();
            };
            container.appendChild(row);
        }
        if (!container.childElementCount) container.textContent = entries[side].length ? 'Ничего не найдено' : 'Нет предметов для обмена';
    };
    for (const side of ['actor','target']) {
        sides[side].querySelector('.trade-search').oninput = () => renderList(side);
        sides[side].querySelector('.trade-category').onchange = () => renderList(side);
        sides[side].querySelector('.trade-money').oninput = update;
        renderList(side);
    }
    modal.querySelector('.trade-close').onclick = () => { if (!submitting) onClose(); };
    const configure = modal.querySelector('.trade-configure');
    if (configure) configure.onclick = () => { if (!submitting) onConfigure(); };
    const repair = modal.querySelector('.trade-repair');
    if (repair) repair.onclick = () => { if (!submitting) onRepair(); };
    const modification=modal.querySelector('.trade-modification');
    if (modification) modification.onclick=()=>{if(!submitting)onModification();};
    const mode = modal.querySelector('.trade-mode');
    if (mode) mode.onclick = () => { if (!submitting) renderTradeEditor(modal, {
        actor,target,actorEntries,targetEntries,quantity,onSubmit,onClose,onConfigure,onRepair,onModification,onHaggle,
        merchant:shop ? null : target.data.merchant,merchantPurchasePrices,
    }); };
    modal.querySelector('.trade-reset').onclick = () => {
        if (submitting) return;
        negotiation = null;
        for (const side of ['actor','target']) {
            selected[side].clear();
            sides[side].querySelector('.trade-money').value = 0;
            renderList(side);
        }
        update();
    };
    if (haggleButton) haggleButton.onclick = async () => {
        if (submitting || haggleButton.disabled) return;
        submitting = true;
        modal.querySelectorAll('input,select,button').forEach(input => { input.disabled = true; });
        let error;
        try {
            negotiation = await onHaggle(payload(), modal.querySelector('.trade-haggle-skill').value, negotiation?.rounds.length || 0);
        } catch (failure) {
            error = failure;
        } finally {
            submitting = false;
            modal.querySelectorAll('input,select,button').forEach(input => { input.disabled = false; });
            for (const side of ['actor','target']) renderList(side);
            update();
            if (error) modal.querySelector('.trade-error').textContent = error.message || 'Не удалось провести раунд торга.';
        }
    };
    modal.querySelector('.trade-confirm').onclick = async () => {
        if (submitting || modal.querySelector('.trade-confirm').disabled) return;
        submitting = true;
        modal.querySelectorAll('input,select,button').forEach(input => { input.disabled = true; });
        try {
            await onSubmit({...payload(), ...(negotiation ? {haggle_id:negotiation.id, haggle_round:negotiation.rounds.length} : {})});
        } catch (error) {
            submitting = false;
            modal.querySelectorAll('input,select,button').forEach(input => { input.disabled = false; });
            for (const side of ['actor','target']) renderList(side);
            update();
            modal.querySelector('.trade-error').textContent = error.message || 'Обмен не отправлен. Попробуйте ещё раз.';
        }
    };
    update();
}

export function renderProfessionalRepairEditor(modal,{entries,balance,onQuote,onSubmit,onClose}) {
    const options=entries.filter(entry=>entry.item&&(
        ['weapon','melee_weapon','armor','helmet','gas_mask'].includes(entry.item.category)||entry.path[0]==='weapons'||entry.item.model));
    modal.innerHTML=`<div class="modal-content character-trade merchant-editor">
        <div class="character-trade-heading"><h3>Ремонт и обслуживание у механика</h3><button type="button" class="btn btn-secondary repair-close" aria-label="Закрыть">×</button></div>
        <p>Доступно: ${rubles(balance)}. Цена рассчитывается по каталогу и виду услуги.</p>
        <label>Предмет <select class="form-control repair-item">${options.map((entry,index)=>
            `<option value="${index}">${escape(entry.item.name||entry.item.model||'Предмет')}</option>`).join('')}</select></label>
        <label>Вид ремонта <select class="form-control repair-mode"></select></label>
        <div class="trade-summary repair-quote" aria-live="polite"></div><div class="trade-error" role="status"></div>
        <div class="form-actions"><button type="button" class="btn btn-secondary repair-check">Рассчитать</button>
            <button type="button" class="btn btn-primary repair-confirm" disabled>Оплатить ремонт</button></div></div>`;
    const itemSelect=modal.querySelector('.repair-item'),modeSelect=modal.querySelector('.repair-mode');
    const confirm=modal.querySelector('.repair-confirm'),message=modal.querySelector('.trade-error'),summary=modal.querySelector('.repair-quote');
    let quoted=null,operationId=null,busy=false;
    const refresh=()=>{
        const entry=options[Number(itemSelect.value)];
        const gasMask=gasMaskRepairState(entry?.item);
        modeSelect.disabled=Boolean(gasMask);
        modal.querySelector('.repair-check').disabled=Boolean(gasMask);
        if(gasMask){
            modeSelect.innerHTML='<option>Противогаз не ремонтируется</option>';
            quoted=null;operationId=null;confirm.disabled=true;message.textContent='';
            renderRepairPreview(summary,{before:gasMask,error:gasMaskRepairUnavailable});
            return;
        }
        modeSelect.innerHTML=entry?.path[0]==='weapons'||entry?.item?.model||['weapon','melee_weapon'].includes(entry?.item?.category)
            ? '<option value="weapon">Починить оружие</option>'
            : '<option value="armor_stage">Восстановить стадию брони</option><option value="armor_durability">Восстановить прочность текущей стадии</option>'
                +(entry?.item?.category==='armor'&&entry.item.reanimationCharge===false
                    &&entry.item.modifications?.some(mod=>mod.ruleId==='armor-d31')
                    ? '<option value="protocol_recharge">Перезарядить протокол реанимации</option>' : '');
        quoted=null;operationId=null;confirm.disabled=true;summary.textContent='';message.textContent='';
    };
    itemSelect.onchange=refresh;modeSelect.onchange=()=>{quoted=null;operationId=null;confirm.disabled=true;summary.textContent='';
        confirm.textContent=modeSelect.value==='protocol_recharge'?'Оплатить перезарядку':'Оплатить ремонт';};
    modal.querySelector('.repair-close').onclick=()=>{if(!busy)onClose();};
    modal.querySelector('.repair-check').onclick=async()=>{
        const entry=options[Number(itemSelect.value)];if(!entry)return;
        busy=true;message.textContent='';confirm.disabled=true;
        try{
            quoted={entry,mode:modeSelect.value,result:await onQuote(entry,modeSelect.value)};
            operationId=crypto.randomUUID();
            const outcome=quoted.result.result;
            renderRepairPreview(summary,{result:outcome});
            const cost=document.createElement('p');
            cost.textContent=`${quoted.result.item_name}: стоимость ${rubles(quoted.result.price)}. Ваши деньги: ${rubles(balance)} → ${rubles(balance-quoted.result.price)}.`;
            summary.append(cost);
            const skill=document.createElement('p');skill.textContent='Ремонт выполняет механик. Навык Инженерии вашего персонажа и собственные инструменты не требуются.';summary.append(skill);
            confirm.disabled=quoted.result.price>balance;
            if(quoted.result.price>balance)message.textContent=`Не хватает ${rubles(quoted.result.price-balance)} на ремонт.`;
        }catch(error){quoted=null;message.textContent=error.message||'Не удалось рассчитать ремонт';}
        finally{busy=false;}
    };
    confirm.onclick=async()=>{
        if(busy||!quoted)return;
        busy=true;confirm.disabled=true;message.textContent='';
        try{await onSubmit(quoted.entry,quoted.mode,operationId);}
        catch(error){message.textContent=error.message||'Не удалось оплатить ремонт';confirm.disabled=false;}
        finally{busy=false;}
    };
    if(options.length)refresh();
    else {itemSelect.innerHTML='<option>Нет подходящих предметов</option>';modal.querySelector('.repair-check').disabled=true;}
}

export function renderProfessionalModificationEditor(modal,{targets,rules,canInstall=()=>true,balance,onQuote,onSubmit,onUnlockQuote,onUnlockSubmit,onClose}) {
    const options=(targets||[]).filter(entry=>entry?.item && entry?.slots?.family);
    modal.innerHTML=`<div class="modal-content character-trade modification-service">
        <div class="character-trade-heading"><div><h3>Установка модификации</h3><small>Услуга специалиста · сразу после оплаты</small></div>
            <button type="button" class="btn btn-secondary modification-close" aria-label="Закрыть">×</button></div>
        <div class="modification-service-body">
            <label class="modification-target-label">Ваш предмет<select class="form-control modification-item">${options.map((entry,index)=>
                `<option value="${index}">${escape(modificationTargetLabel(entry))}</option>`).join('')}</select></label>
            <div class="modification-parts" aria-label="Части шлема" hidden></div>
            <div class="modification-workspace">
            <div class="modification-map"></div>
            <aside class="modification-inspector">
                <div class="modification-item-card"></div>
                ${onUnlockQuote?'<button type="button" class="btn btn-secondary modification-unlock">Открыть слот у механика · 2500 ₽</button>':''}
                <div class="modification-inspector-info modification-rule-details"></div>
                <label>Замена<select class="form-control modification-replace"></select></label>
                <div class="modification-service-price"><small>На руках · ${rubles(balance)}</small><strong class="modification-price-value">Выберите улучшение</strong></div>
                <div class="trade-error modification-error" role="status"></div>
                <div class="form-actions"><button type="button" class="btn btn-secondary modification-check">Рассчитать стоимость</button>
                    <button type="button" class="btn btn-primary modification-confirm" disabled>Оплатить и установить</button></div>
            </aside></div></div></div>`;
    const itemSelect=modal.querySelector('.modification-item'),map=modal.querySelector('.modification-map');
    const parts=modal.querySelector('.modification-parts');
    const replaceSelect=modal.querySelector('.modification-replace'),card=modal.querySelector('.modification-item-card');
    const details=modal.querySelector('.modification-rule-details'),price=modal.querySelector('.modification-price-value');
    const error=modal.querySelector('.modification-error'),confirm=modal.querySelector('.modification-confirm');
    const unlock=modal.querySelector('.modification-unlock');
    const check=modal.querySelector('.modification-check');
    let quoted=null,operationId=null,busy=false,selected,quoteVersion=0;
    const reset=()=>{
        quoteVersion++;quoted=null;operationId=null;confirm.disabled=true;
        price.textContent=selected?'Стоимость по запросу':'Выберите улучшение';error.textContent='';
    };
    const current=()=>options[Number(itemSelect.value)];
    const unavailableReason=rule=>rule.kind!=='pda'&&!rule.automatic_installation?'Установка недоступна'
        :!canInstall(rule)?(rule.scientist_only?'Только у учёного':'Специалист не устанавливает'):'';
    const renderRule=rule=>{
        selected=rule;reset();
        const records=(current()?.item?.modifications||[]).filter(value=>value?.ruleId);
        const owned=records.find(record=>record.ruleId===selected?.id);
        details.replaceChildren();
        if(selected){
            const title=modificationTitle(selected),description=owned?.description||selected.description;
            const caption=document.createElement('small'),heading=document.createElement('h4');
            caption.textContent=selected.kind==='pda'?selected.difficulty_group:`${selected.branch||selected.family} · Уровень ${selected.level}`;
            heading.textContent=title;details.append(caption,heading);
            if(description&&description!==title){const text=document.createElement('p');text.textContent=description;details.append(text);}
            if(owned)price.textContent=owned.gunsmith?'Установлено · Оружейник ×1,5':'Установлено';
            else if(unavailableReason(selected))price.textContent=unavailableReason(selected);
        }
        const installed=records.filter(value=>value.level===selected?.level);
        replaceSelect.innerHTML='<option value="">Без замены</option>'+installed.map(value=>
            `<option value="${escape(value.ruleId)}">${escape(value.name||value.ruleId)}</option>`).join('');
        replaceSelect.parentElement.hidden=!installed.length||Boolean(owned)||selected?.kind==='pda';
        if(selected?.kind==='weapon'&&installed.length)replaceSelect.value=installed[0].ruleId;
        check.disabled=!selected||Boolean(owned)||Boolean(unavailableReason(selected));
    };
    const renderItem=()=>{
        reset();const entry=current();if(!entry)return;
        renderModificationParts(parts,options,entry,target=>{itemSelect.value=options.indexOf(target);renderItem();});
        const item=entry.item,slots=entry.slots,installed=(item.modifications||[]).filter(value=>value?.ruleId);
        const pda=slots.family==='КПК';
        if(unlock){unlock.hidden=pda;unlock.disabled=pda||slots.available>=slots.maximum;}
        const glyph=entry.path?.[0]==='weapons'||item.category==='weapon'?'⌖':'◇';
        card.innerHTML=pda?`<div class="modification-item-heading"><span class="modification-item-glyph" aria-hidden="true">▣</span>
            <div><strong>${escape(item.name||'КПК')}</strong><small>Электронные модификации</small></div></div>
            <div class="modification-installed">${installed.length?installed.map(value=>`<span>${escape(value.name||value.ruleId)}</span>`).join(''):'Пока нет улучшений'}</div>`:
            `<div class="modification-item-heading"><span class="modification-item-glyph" aria-hidden="true">${glyph}</span>
            <div><strong>${escape(item.name||item.model||'Предмет')}</strong><small>${escape(slots.family)} · Класс ${escape(slots.factor??'—')}</small></div></div>
            <div class="modification-slots" aria-label="Слоты модификаций">${Array.from({length:slots.maximum},(_,index)=>
                `<span class="${index<installed.length?'filled':index>=slots.available?'locked':''}" title="${index<installed.length?'Занят':index>=slots.available?'Закрыт':'Свободен'}"></span>`).join('')}</div>
            <small>${installed.length} занято · ${Math.max(0,slots.available-installed.length)} свободно · ${slots.maximum-slots.available} закрыто</small>
            <div class="modification-installed">${installed.length?installed.map(value=>`<span>${escape(value.name||value.ruleId)}</span>`).join(''):'Пока нет улучшений'}</div>`;
        const available=(rules||[]).filter(value=>pda?value.kind==='pda':value.family===slots.family);
        renderRule(renderModificationMap(map,{target:entry,rules:available,onSelect:renderRule,unavailableReason}));
    };
    itemSelect.onchange=renderItem;replaceSelect.onchange=reset;
    modal.querySelector('.modification-close').onclick=()=>{if(!busy)onClose();};
    if(unlock)unlock.onclick=async()=>{
        const entry=current();if(busy||!entry)return;
        busy=true;unlock.disabled=true;error.textContent='';
        try{
            const plan=await onUnlockQuote(entry);
            if(plan.price>balance)throw Error('Не хватает денег на открытие слота');
            if(current()===entry&&window.confirm(`Открыть слот на «${entry.item.name||entry.item.model}» у механика за ${rubles(plan.price)}?`)){
                await onUnlockSubmit(entry,crypto.randomUUID());
            }
        }catch(reason){error.textContent=reason.message||'Не удалось открыть слот';}
        finally{busy=false;unlock.disabled=current()?.slots.available>=current()?.slots.maximum;}
    };
    check.onclick=async()=>{
        const entry=current(),rule=selected,replace=replaceSelect.value||null;
        if(busy||!entry||!rule)return;
        const version=++quoteVersion;
        busy=true;error.textContent='';confirm.disabled=true;
        price.textContent='Рассчитываем установку…';
        try{
            const result=await onQuote(entry,rule,replace);
            if(version!==quoteVersion)return;
            quoted={entry,selected:rule,replace,result};operationId=crypto.randomUUID();
            price.textContent=`К оплате ${rubles(result.price)}`;
            confirm.disabled=result.price>balance;
            if(result.price>balance)error.textContent='Не хватает денег на установку.';
        }catch(reason){
            if(version!==quoteVersion)return;
            quoted=null;price.textContent='Установка недоступна';error.textContent=reason.message||'Не удалось рассчитать установку';
        }
        finally{busy=false;}
    };
    confirm.onclick=async()=>{
        if(busy||!quoted)return;
        busy=true;confirm.disabled=true;error.textContent='';
        const version=quoteVersion;
        try{await onSubmit(quoted.entry,quoted.selected,quoted.replace,operationId);}
        catch(reason){if(version===quoteVersion){error.textContent=reason.message||'Не удалось установить улучшение';confirm.disabled=false;}}
        finally{busy=false;}
    };
    if(options.length)renderItem();
    else {itemSelect.innerHTML='<option>Нет подходящих предметов</option>';modal.querySelector('.modification-check').disabled=true;}
}
