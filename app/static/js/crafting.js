import {Server} from './api.js';
import {showNotification} from './utils.js';
import {modificationTitle,modificationTargetLabel,renderModificationParts,renderModificationMap} from './modificationOptions.js';

const el=(tag,text,css)=>{const e=document.createElement(tag);if(text!=null)e.textContent=text;if(css)e.className=css;return e;};
const button=(text,action)=>{const b=el('button',text,'btn btn-secondary');b.type='button';b.onclick=action;return b;};
const select=(label,rows)=>{
    const e=el('select',null,'form-control');e.setAttribute('aria-label',label);
    for(const [value,text] of rows){const option=el('option',text);option.value=value;e.append(option);}return e;
};
const signed=value=>`${value>=0?'+':''}${value}`;
const materialList=materials=>materials.length?materials.map(m=>`${m.name} × ${m.quantity}`).join(', '):'Материалов не получится';
const workCard=(title,css='')=>{const card=el('section',null,`crafting-info-card ${css}`);card.append(el('h4',title));return card;};
const sceneDescription=(scene,lobbyId)=>{
    const box=el('div',null,'crafting-scene');
    if(!scene){box.append(el('p','Персонаж не находится в подлокации. Уточните место работы у игрока.'));return box;}
    const link=el('a',scene.name);link.href=`/lobbies/${lobbyId}/page?location=${scene.location_id}`;link.target='_blank';link.rel='noopener';
    link.title='Открыть место работы в новой вкладке';box.append(link);
    box.append(el('p',`Клетка (${scene.x}, ${scene.y}) · ${scene.floor===0?'Наземный этаж':`Этаж ${scene.floor}`} · Глобальная карта (${scene.world_x}, ${scene.world_z})`,'crafting-muted'));
    if(scene.description){const description=el('details',null,'crafting-scene-description');description.append(el('summary','Описание места'),el('p',scene.description));box.append(description);}
    return box;
};
const ammoRecipeCategory=id=>({'recipe-v22':1,'recipe-v23':2,'recipe-v24':3,
    'recipe-v25':1,'recipe-v26':2,'recipe-v27':3,'recipe-v28':1,'recipe-v29':2,'recipe-v30':3})[id];
const fixedAmmoVariant=id=>['recipe-v22','recipe-v23','recipe-v24'].includes(id)?'handmade':
    ['recipe-v28','recipe-v29','recipe-v30'].includes(id)?'improved':null;
const recipeLabel=recipe=>{
    const fixed=fixedAmmoVariant(recipe.id),category=ammoRecipeCategory(recipe.id);
    return fixed?`${fixed==='handmade'?'Кустарные':'Улучшенные'} патроны категории ${category}`
        :recipe.output_count>1?recipe.output_name:recipe.name;
};

export function craftingAdditionalTabLabel(snapshot) {
    const hasFlamethrowers=Boolean(snapshot.flamethrowers?.length);
    const hasBuckshot=snapshot.buckshot_tuning!=null;
    const hasHistory=Boolean(snapshot.state?.history?.length);
    if(hasFlamethrowers&&hasBuckshot)return hasHistory?'Огнемёты, картечь и история':'Огнемёты и картечь';
    if(hasFlamethrowers)return hasHistory?'Огнемёты и история':'Огнемёты';
    if(hasBuckshot)return hasHistory?'Картечь и история':'Доработка картечи';
    return hasHistory?'История работ':null;
}

export async function showCrafting({characterId,lobbyId,onSaved,recipeId='',stationId,modificationTarget}){
    document.getElementById('crafting-modal')?.closeCrafting?.();
    const modal=el('div',null,'modal');modal.id='crafting-modal';modal.style.display='flex';
    const panel=el('div',null,'modal-content');panel.style.cssText='max-width:900px;max-height:90vh;overflow:hidden;display:flex;flex-direction:column';
    modal.append(panel);document.body.append(modal);
    const header=el('div',null,'block-header'),windowTitle=el('h3','Создание, модификации и разбор');header.append(windowTitle);
    const socket=window.socket;
    const handlers={};
    const close=()=>{
        document.removeEventListener('keydown',onKey);
        for(const [name,handler] of Object.entries(handlers))socket?.off?.(name,handler);
        modal.remove();
    };
    modal.closeCrafting=close;
    const onKey=event=>{if(event.key==='Escape')close();};document.addEventListener('keydown',onKey);
    header.append(button('×',close));panel.append(header);
    const body=el('div',null,'crafting-body');panel.append(body);
    let snapshot,busy=false,selectedRecipe=recipeId,searchValue='',generation=0,snapshotGeneration=0;
    let operationError='',view='workshop',requestsGeneration=0,blockedFinishJob;
    const meatBatchSettings = new Map();
    const requestDrafts=new Map();
    let activeTab=modificationTarget?'modifications':'creation',selectedGroup='Все';
    const targetKey=entry=>String(entry.item.id || JSON.stringify(entry.path));
    const modSelection={target:modificationTarget && String(modificationTarget.id || JSON.stringify(modificationTarget.path))};
    const act=async(operation,payload={},targetId=characterId,revision=snapshot.revision)=>{
        if(busy)return;busy=true;operationError='';
        body.querySelectorAll('button,select,input').forEach(e=>{e.disabled=true;});
        try{
            const response=await Server.craft(targetId,{operation,operation_id:crypto.randomUUID(),character_revision:revision,...payload});
            if (payload.enqueue && response.result?.queued_at != null) showNotification('Работа добавлена в очередь','success');
            if(operation==='modify' && !payload.enqueue)activeTab='creation';
            if(targetId===characterId)await onSaved?.(response.data);
            await refresh();return response;
        }catch(error){
            operationError = error.message || 'Не удалось выполнить действие с крафтом.';
            showNotification(operationError,'system');
            await refresh();
        }
        finally{busy=false;}
    };
    const refresh=async()=>{
        const requested=++snapshotGeneration;
        const fresh=await Server.getCrafting(characterId);
        if(requested!==snapshotGeneration||!modal.isConnected)return;
        snapshot=fresh;
        if(view==='requests'){await showRequests();return;}
        windowTitle.textContent='Создание, модификации и разбор';
        body.replaceChildren();
        if (operationError) {
            const error = el('p', operationError, 'error-message');
            error.setAttribute('role', 'alert');
            body.append(error);
        }
        const toolbar=el('div',null,'crafting-toolbar');
        toolbar.append(button('Обновить',refresh));
        if(snapshot.is_gm)toolbar.append(button('Заявки на условия рецептов',showRequests));
        const job=snapshot.state.current;
        if (view === 'queue' && !job) view = 'workshop';
        const queueMode = view === 'queue';
        if (queueMode) {
            toolbar.append(button('К текущей работе',()=>{view='workshop';activeTab='creation';void refresh();}));
        } else if (snapshot.queue_allowed) {
            toolbar.append(button('Добавить в очередь',()=>{view='queue';activeTab='salvage';void refresh();}));
        }
        panel.classList.toggle('crafting-workshop',activeTab==='modifications');
        if(job && !queueMode && activeTab==='modifications'){
            toolbar.append(button('К текущей работе',()=>{activeTab='creation';void refresh();}));
            body.append(toolbar);
            renderModifications(body,true);
            return;
        }
        body.append(toolbar);
        if(job && !queueMode){
            const minutes=Math.ceil(job.remaining_seconds/60);
            const status=job.phase==='preparing'
                ? `Подготовка · осталось ${minutes} мин. ${job.at_station?'Побудьте рядом с аппаратом.':'Вернитесь к аппарату, чтобы продолжить.'}`
                : job.phase==='running'?`Аппарат работает сам · осталось ${minutes} мин. Можно уйти.`
                : job.phase==='ready'?(job.at_station?'Партия готова.':'Партия готова. Вернитесь к аппарату за результатом.')
                : job.remaining_seconds>0?`Работа идёт. Осталось ${minutes} мин игрового времени.`:'Время работы прошло. Можно завершить работу.';
            body.append(el('h4',job.name),el('p',status));
            if(job.station_usage?.tool_use_saved)body.append(el('p','«Конструктор» сохранил заряд инструмента станка.'));
            if(job.kind==='book'){
                body.append(el('p','Чтение книги продолжается в КПК → Файлы.'));
                return;
            }
            if(job.kind==='salvage'){
                const summary=workCard('Разбор снаряжения');
                summary.append(el('p',`В работе: ${job.escrow[0]?.item.name||job.name} × ${job.quantity}. До завершения предмет недоступен.`),
                    el('p',`При завершении: к100 ${signed(job.bonus)}. Чем выше итог, тем больше добыча.`),
                    el('p','После завершения предмет исчезнет, а материалы попадут в инвентарь. До завершения работу можно отменить и вернуть предмет.','crafting-warning'));
                body.append(summary);
            }
            else if(job.kind==='buckshot_tuning')body.append(el('p','Доработанная картечь теряет 25 урона за метр после пятого.'));
            else body.append(el('p',`Итоговая СЛ: ${job.quote.difficulty}. ${job.quote.automatic_success?'Автоуспех.':'Успех: к100 строго выше СЛ.'}`));
            const choices=[];
            if(!job.quote.automatic_success&&!job.quote.failure_loss.all){
                for(let i=0;i<job.quote.failure_loss.chosen;i++){
                    body.append(el('label','Потерять при неудаче — на ваш выбор'));
                    const choice=select('Компонент при неудаче',job.escrow.map((e,index)=>[index,`${e.item.name} · зарезервировано ${e.amount}`]));body.append(choice);choices.push(choice);
                }
            }
            const finishMessage = el('p', null, 'crafting-warning');
            finishMessage.setAttribute('role', 'alert');
            finishMessage.hidden = true;
            const blockedReason = job.salvage_roll?.awaiting_gm
                ? 'Для завершения разбора дождитесь решения ГМа.'
                : job.remaining_seconds > 0
                    ? `Время работы ещё не истекло. Осталось ${minutes} мин игрового времени.`
                    : job.phase && !job.at_station ? 'Вернитесь к аппарату, чтобы забрать результат.' : '';
            const explainWait = ()=>{
                blockedFinishJob = job.id;
                finishMessage.hidden = false;
                finishMessage.textContent = blockedReason;
            };
            if (blockedReason && blockedFinishJob === job.id) explainWait();
            const finish=button(job.kind==='buckshot_tuning'?'Забрать картечь':job.phase?'Забрать результат · к100':'Завершить · к100', ()=>{
                if (blockedReason) return explainWait();
                return act('finish',{job_id:job.id,chosen_loss:choices.map(e=>Number(e.value))});
            });
            finish.dataset.waiting = String(Boolean(blockedReason));
            body.append(finish);
            if(job.salvage_roll?.awaiting_gm){
                body.append(el('p',`Результат ${job.salvage_roll.total}: в книге эта строка не заполнена. Предмет сохранён, нужен выбор ГМа.`));
                if(snapshot.is_gm){
                    const bands=snapshot.catalog.salvage[job.salvage_kind];
                    const ruling=select('Решение ГМа по разбору',bands.map((band,index)=>[index,`${band.maximum==null?'150+':'До '+band.maximum}: ${band.source_text}`]).filter(([index])=>bands[index].materials.length));
                    body.append(ruling,button('ГМ: применить строку таблицы',()=>act('finish',{job_id:job.id,salvage_band:Number(ruling.value)})));
                }
            }
            const cancelMessage = job.kind === 'modification'
                ? 'Отменить установку? Заряды и материалы за начатую работу будут списаны.'
                : 'Отменить работу и вернуть зарезервированные компоненты?';
            body.append(button('Отменить работу',async()=>{if(window.confirm(cancelMessage))await act('cancel',{job_id:job.id});}));
            body.append(finishMessage);
            renderQueue(body);
            if(job.escrow.length)body.append(el('h4','Зарезервированные компоненты'));
            for(const entry of job.escrow)body.append(el('p',`${entry.item.name} × ${entry.amount}`));
            return;
        }
        if (queueMode) {
            body.append(el('p','Работы идут по порядку. Время второй работы начнёт идти, когда пройдёт время первой. Каждый результат нужно забрать отдельно.','crafting-muted'));
            renderQueue(body);
        }
        const tabs=el('div',null,'crafting-tabs');tabs.setAttribute('role','tablist');body.append(tabs);
        const panes={creation:el('section',null,'crafting-pane'),modifications:el('section',null,'crafting-pane'),salvage:el('section',null,'crafting-pane'),other:el('section',null,'crafting-pane')};
        const extraLabel=craftingAdditionalTabLabel(snapshot);
        const availableTabs = queueMode ? [['creation','Создание'],['modifications','Модификации'],['salvage','Разбор']]
            : [['creation','Создание'],['modifications','Модификации'],['salvage','Разбор'],...(extraLabel?[['other',extraLabel]]:[])];
        if(!availableTabs.some(([key])=>key===activeTab))activeTab='creation';
        for(const [key,label] of availableTabs){
            const tab=button(label,()=>{activeTab=key;activateTab();});tab.setAttribute('role','tab');tab.dataset.craftingTab=key;tabs.append(tab);
            panes[key].dataset.craftingPane=key;body.append(panes[key]);
        }
        const activateTab=()=>{
            panel.classList.toggle('crafting-workshop',activeTab==='modifications');
            for(const [key,pane] of Object.entries(panes)){pane.hidden=key!==activeTab;const tab=tabs.querySelector(`[data-crafting-tab="${key}"]`);if(tab){tab.setAttribute('aria-selected',String(key===activeTab));tab.classList.toggle('is-active',key===activeTab);}}
        };
        activateTab();
        const filter=el('input',null,'form-control');filter.type='search';filter.placeholder='Поиск рецепта';filter.setAttribute('aria-label','Поиск рецепта');filter.value=searchValue;panes.creation.append(filter);
        const recipes=select('Рецепт',snapshot.catalog.recipes.map(r=>[r.id,`${r.group} · ${recipeLabel(r)}`]));recipes.hidden=true;panes.creation.append(recipes);
        if(selectedRecipe&&snapshot.catalog.recipes.some(r=>r.id===selectedRecipe))recipes.value=selectedRecipe;
        const categories=el('div',null,'crafting-categories'),layout=el('div',null,'crafting-recipe-layout'),cards=el('div',null,'crafting-recipe-cards');
        const detail=el('div',null,'crafting-recipe-detail');layout.append(cards,detail);panes.creation.append(categories,layout);
        const groups=['Все',...new Set(snapshot.catalog.recipes.map(r=>r.group))];
        if(!groups.includes(selectedGroup))selectedGroup='Все';
        const paintCards=()=>{
            categories.replaceChildren();cards.replaceChildren();
            for(const group of groups){const category=button(group,()=>{selectedGroup=group;paintCards();});category.classList.toggle('is-active',selectedGroup===group);category.setAttribute('aria-pressed',String(selectedGroup===group));categories.append(category);}
            const matched=snapshot.catalog.recipes.filter(recipe=>(selectedGroup==='Все'||recipe.group===selectedGroup)&&
                `${recipeLabel(recipe)} ${recipe.group} ${recipe.tools_text}`.toLocaleLowerCase().includes(searchValue.toLocaleLowerCase()));
            for(const recipe of matched){
                const card=button('',()=>{recipes.value=recipe.id;void show();paintCards();});card.className='crafting-recipe-card';card.classList.toggle('is-selected',recipes.value===recipe.id);
                card.append(el('span','◈','crafting-recipe-icon'),el('strong',recipeLabel(recipe)),el('small',`${recipe.group} · ${recipe.duration_text}`));cards.append(card);
            }
            if(!matched.length)cards.append(el('p','Рецепты не найдены.'));
        };
        const show=async()=>{
            ++generation;selectedRecipe=recipes.value;detail.replaceChildren();
            const recipe=snapshot.catalog.recipes.find(r=>r.id===recipes.value);if(!recipe)return;
            detail.append(el('small',recipe.group),el('h4',recipeLabel(recipe)),el('p',`Время: ${recipe.duration_text}.`));
            const ammoCategory=ammoRecipeCategory(recipe.id),fixedVariant=fixedAmmoVariant(recipe.id);
            const ammoChoices=ammoCategory?snapshot.ammo_options.filter(option=>option.category===ammoCategory):[];
            const ammo=ammoCategory?select('Калибр патронов',ammoChoices.map(option=>[option.id,`${option.name} · ${option.price} ₽/шт.`])):null;
            const ammoVariant=ammoCategory?select('Вид патронов',[]):null;
            const fillAmmoVariants=()=>{
                if(!ammoVariant)return;
                const selected=ammoChoices.find(option=>option.id===Number(ammo.value));
                const previous=ammoVariant.value;ammoVariant.replaceChildren();
                const variants=fixedVariant?[[fixedVariant,fixedVariant==='handmade'?'Кустарные':'Улучшенные']]:[['base','Обычные'],['bp','БП'],['ep','ЭП']];
                for(const [kind,label] of variants)if(fixedVariant||kind==='base'||selected?.variants.includes(kind)){
                    const option=el('option',label);option.value=kind;ammoVariant.append(option);
                }
                if([...ammoVariant.options].some(option=>option.value===previous))ammoVariant.value=previous;
            };
            if(ammo){detail.append(el('label','Калибр'),ammo,el('label','Вид патронов'),ammoVariant);fillAmmoVariants();}
            const grenades=snapshot.inventory.filter(e=>e.item.category==='grenade'&&e.tripwire_compatible);
            const grenadeChoices=[];
            if(['recipe-m8','recipe-m9'].includes(recipe.id)){
                detail.append(el('p','Подствольные гранаты, ОГ-12, коктейль Молотова и кустарная бомба не подходят для растяжки.'));
                for(let i=0;i<(recipe.id==='recipe-m9'?2:1);i++){
                    const choice=select(`Граната ${i+1}`,grenades.map((entry,index)=>[index,`${entry.item.name} × ${entry.item.quantity||1}`]));
                    if(grenades[i])choice.value=String(i);
                    grenadeChoices.push(choice);detail.append(el('label',`Граната ${i+1}`),choice);
                }
            }
            const parts=recipe.tools_text.split(',').at(-1).split('/');
            const tool=select(recipe.batch_max?'Посуда':'Вариант приготовления',(ammoCategory===2?[65]:recipe.difficulty_options.length?recipe.difficulty_options:[0]).map((difficulty,i)=>[i,`${parts[i]?.trim()||'По рецепту'} · исходная СЛ ${difficulty}`]));
            const batch = recipe.batch_max ? select('Количество кусков мяса',
                Array.from({length:recipe.batch_max}, (_, index) => [index + 1, String(index + 1)])) : null;
            if (batch) {
                const previous = meatBatchSettings.get(recipe.id);
                if (previous) {
                    batch.value = previous.count;
                    tool.value = previous.tool;
                }
                detail.append(el('label', 'Количество кусков мяса'), batch, el('label', 'Посуда'), tool);
            } else if(recipe.difficulty_options.length>1)detail.append(tool);
            const approval=snapshot.state.tool_requests?.filter(r=>r.recipe_id===recipe.id&&r.environment&&r.status==='approved'&&!r.used).at(-1);
            const preview=el('div');detail.append(preview);
            const updateQuote=async()=>{
                const quoteGeneration=++generation;preview.replaceChildren(el('p','Считаем компоненты…'));
                try{
                    const ammoPayload=ammo?{ammo_template_id:Number(ammo.value),ammo_variant:ammoVariant.value}:{};
                    if(stationId)ammoPayload.station_id=stationId;
                    if(grenadeChoices.length)ammoPayload.grenade_paths=grenadeChoices.map(choice=>grenades[Number(choice.value)]?.path||[]);
                    if (batch) {
                        ammoPayload.batch_count = Number(batch.value);
                        meatBatchSettings.set(recipe.id, {count: batch.value, tool: tool.value});
                    }
                    const response=await Server.craft(characterId,{operation:'quote',recipe_id:recipe.id,tool_option:Number(tool.value),approval_id:approval?.id,...ammoPayload});
                    if(quoteGeneration!==generation||!modal.isConnected)return;
                    const plan=response.result;preview.replaceChildren(el('p',`Результат: ${plan.recipe.output_name} × ${plan.recipe.output_count}`),
                        el('p',`Итоговая СЛ ${plan.difficulty}${plan.automatic_success?' · автоуспех':''}`));
                    if (plan.meat_inputs?.length) {
                        preview.append(el('p', `В партии: ${plan.meat_inputs.map(item => `${item.name} × ${item.amount}`).join(', ')}`));
                    }
                    if(plan.station_name)preview.append(el('p',`Устройство: ${plan.station_name}${plan.spoil_chance?` · риск порчи результата ${plan.spoil_chance}%`:''}`));
                    if(plan.generator_difficulty_bonus)preview.append(el('p',`Питание от генератора · −${plan.generator_difficulty_bonus} к СЛ`));
                    if(approval)preview.append(el('p','ГМ подтвердил условие сцены. СЛ не меняется.'));
                    if(plan.constructor_materials)preview.append(el('p','«Конструктору» нужны два комплекта материалов до первого успеха.'));
                    let statusIndex=0;
                    for(const component of plan.recipe.components){
                        if(/^доступ к |^в округе должна быть мебель из дерева или готовые доски$|^трава$/i.test(component.name)){
                            if(/^трава$/i.test(component.name))preview.append(el('p',component.name));continue;
                        }
                        const status=plan.component_status?.[statusIndex++];
                        const options=status?.alternatives || component.alternatives || [component];
                        preview.append(el('p',options.map(option=>
                            `${option.name} ${option.available ?? 0}/${option.required ?? option.quantity}`).join(' или ')));
                    }
                    if(plan.extra_component_status?.length){
                        preview.append(el('h4','Дополнительный комплект'));
                        for(const status of plan.extra_component_status){
                            preview.append(el('p',status.alternatives.map(option=>
                                `${option.name} ${option.available}/${option.required}`).join(' или ')));
                        }
                    }
                    for(const missing of plan.other_missing || plan.missing)if(!missing.startsWith('Нужно подтверждение условий ГМом:'))preview.append(el('p',missing,'error-message'));
                    const queueBlocked = queueMode && (plan.station_id || plan.preparation_seconds);
                    if (queueBlocked) preview.append(el('p','Для работы у станка или аппарата сначала завершите текущую работу.','crafting-warning'));
                    const start=button(queueMode?'Поставить создание в очередь':plan.preparation_seconds?'Начать подготовку':'Начать создание',
                        ()=>act('start',{recipe_id:recipe.id,tool_option:Number(tool.value),approval_id:approval?.id,enqueue:queueMode,...ammoPayload}));
                    start.disabled=plan.missing.length>0 || Boolean(queueBlocked);preview.append(start);
                }catch(error){if(quoteGeneration===generation)preview.replaceChildren(el('p',error.message));}
            };
            tool.onchange=updateQuote;
            if (batch) batch.onchange=updateQuote;
            for(const choice of grenadeChoices)choice.onchange=updateQuote;
            if(ammo){ammo.onchange=()=>{fillAmmoVariants();void updateQuote();};ammoVariant.onchange=updateQuote;}
            await updateQuote();
            if(!modal.isConnected||selectedRecipe!==recipe.id)return;
            const conditions=recipe.components.filter(component=>/^доступ к |^в округе должна быть мебель из дерева или готовые доски$/i.test(component.name));
            if(conditions.length){
                const condition=workCard('ГМ должен проверить место работы','crafting-condition-card');
                for(const component of conditions)condition.append(el('p',component.name,'crafting-condition-text'));
                condition.append(sceneDescription(snapshot.scene,lobbyId),el('p','Отправьте заявку. ГМ проверит это условие в указанном месте и ответит в окне «Заявки на условия рецептов». Подтверждение нужно для одной работы; материалы и инструменты всё равно понадобятся.'));
                const latest=snapshot.state.tool_requests?.filter(r=>r.recipe_id===recipe.id&&r.environment).at(-1);
                if(latest)condition.append(el('p',latest.used?'Предыдущее подтверждение уже использовано.':({pending:'Заявка отправлена — ожидаем решения ГМа.',approved:'ГМ подтвердил условие. Можно начать работу, если выполнены остальные требования.',rejected:'ГМ не подтвердил условие. Уточните, чего не хватает, прежде чем отправлять новую заявку.'}[latest.status]),'crafting-status'));
                if(latest?.comment)condition.append(el('p',`Ответ ГМа: ${latest.comment}`));
                const ask=button('Отправить заявку ГМу',()=>act('request_tool',{recipe_id:recipe.id}));
                ask.disabled=Boolean(latest&&!latest.used&&['pending','approved'].includes(latest.status));condition.append(ask);detail.append(condition);
            }
        };
        recipes.onchange=()=>{void show();paintCards();};
        filter.oninput=()=>{
            searchValue=filter.value;
            paintCards();
        };
        paintCards();
        if(snapshot.targets.length)renderModifications(panes.modifications,false,queueMode);
        else panes.modifications.append(el('p','Нет снаряжения для модификации.'));
        renderSalvage(panes.salvage, queueMode);
        renderFlamethrowers(panes.other);
        if(snapshot.buckshot_tuning!=null){
            const tuning=el('section');tuning.append(el('h4','Доработка картечи 12×70'));
            tuning.append(el('p','Один игровой час, до 100 патронов. Урон падает на 25 за метр после пятого.'));
            if(snapshot.buckshot_tuning){
                const amount=el('input',null,'form-control');
                Object.assign(amount,{type:'number',min:1,max:snapshot.buckshot_tuning,step:1,value:snapshot.buckshot_tuning});
                amount.setAttribute('aria-label','Количество картечи для доработки');
                const start=button('Начать доработку',()=>{if(amount.reportValidity())return act('tune_buckshot',{quantity:Number(amount.value)});});
                amount.required=true;tuning.append(amount,start);
            }else tuning.append(el('p','В инвентаре нет картечи для доработки.'));
            panes.other.append(tuning);
        }
        if(snapshot.state.history?.length){
            panes.other.append(el('h4','Последние работы'));
            for(const result of snapshot.state.history.slice(-5).reverse()){
                const status=result.cancelled?'отменено':result.spoiled_by_station?'результат испорчен кустарным станком':result.success?'готово':'неудача';
                let details='';
                if(result.roll!=null){
                    if(result.kind==='salvage'){
                        const modifier=result.bonus<0?` − ${Math.abs(result.bonus)}`:result.bonus>0?` + ${result.bonus}`:'';
                        const materials=result.materials.map(m=>`${m.name} × ${m.quantity}`).join(', ')||'без добычи';
                        details=` · к100 ${result.roll}${modifier} = ${result.total} · ${materials}`;
                    }else{
                        details=` · к100 ${result.roll}, СЛ ${result.difficulty}`;
                    }
                }
                panes.other.append(el('p',`${result.name} · ${status}${details}`));
            }
        }
        await show();
    };
    const renderFlamethrowers=container=>{
        if(!snapshot.flamethrowers?.length)return;
        const section=el('details',null,'crafting-flamethrowers');section.open=true;section.append(el('summary','Огнемёты'));container.append(section);
        for(const entry of snapshot.flamethrowers){
            const weapon=entry.weapon,kind=weapon.attributes.flamethrower;
            section.append(el('h4',weapon.name),el('p',entry.resources.map((item,i)=>`${i?'Воздух':'Топливо'}: ${item?`${item.name} · ${item.uses??item.attributes?.uses_remaining??0}`:'не установлен'}`).join(' · ')));
            if(!snapshot.placement){section.append(el('p','Разместите персонажа на подлокации.'));continue;}
            for(const [i,mount] of ['fuel','air'].entries())if(entry.resources[i])section.append(button(i?'Снять воздушный баллон · 4 ОД':'Снять топливный бак · 8 ОД',async()=>{
                if(busy)return;busy=true;
                try{
                    const p=snapshot.placement,payload={location_character_id:p.actor_id,action_key:'flamethrower_service',weapon_index:entry.index,equipment_slot:mount,
                        equipment_operation:'detach',pending_action_id:crypto.randomUUID()};
                    const result=await Server.performLocationCombatAction(p.lobby_id,p.location_id,payload);
                    if(result.pending_action){const scene=await import('./locationScene.js');scene.registerDeferredCombatAction(result.pending_action_id,payload);}
                    const saved=await Server.getCharacter(characterId);await onSaved?.(saved.data);await refresh();
                }catch(error){showNotification(error.message,'system');}finally{busy=false;}
            }));
            const sources=snapshot.inventory.filter(e=>e.item.attributes?.flamethrower_air||e.item.attributes?.flamethrower_tank===kind);
            if(sources.length){
                const supply=select('Ёмкость огнемёта',sources.map((e,i)=>[i,`${e.item.name} · ${e.item.uses??e.item.attributes?.uses_remaining??0}`]));
                const mount=select('Крепление топливного бака',[['backpack','Вместо рюкзака'],['belt','Вместо пояса']]);
                section.append(supply);if(kind==='jet')section.append(mount);
                section.append(button('Заменить ёмкость · бак 8 ОД / воздух 4 ОД + доступ',async()=>{
                    if(busy)return;busy=true;
                    try{
                        const p=snapshot.placement,payload={location_character_id:p.actor_id,action_key:'flamethrower_service',weapon_index:entry.index,
                            item_path:sources[Number(supply.value)].path,equipment_slot:mount.value,pending_action_id:crypto.randomUUID()};
                        const result=await Server.performLocationCombatAction(p.lobby_id,p.location_id,payload);
                        if(result.pending_action){const scene=await import('./locationScene.js');scene.registerDeferredCombatAction(result.pending_action_id,payload);}
                        const saved=await Server.getCharacter(characterId);await onSaved?.(saved.data);await refresh();
                    }catch(error){showNotification(error.message,'system');}finally{busy=false;}
                }));
            }
            for(const mode of ['short','long'])section.append(button(mode==='short'?'Короткий залп · 3 ОД':`Длинный залп · ${kind==='jet'?5:4} ОД`,async()=>{
                if(window.locationCombatState?.status!=='active'){showNotification('Для залпа начните бой. Перед стрельбой возьмите огнемёт в руки.','system');return;}
                close();window.closeCharacterSheet?.();const scene=await import('./locationScene.js');
                scene.queueCombatActionFromSheet({actorCharacterId:characterId,actionKey:'flamethrower_fire',weaponIndex:entry.index,fireMode:mode,
                    targetType:kind==='reactive'&&mode==='short'?'character':'point',source:'sheet'});
            }));
        }
    };
    const renderQueue = container => {
        const queue = snapshot.state.queue || [];
        if (!queue.length) return;
        const card = workCard('Очередь работ');
        const list = el('ol');
        for (const job of queue) {
            const row = el('li');
            const status = job.remaining_seconds === 0 ? 'Время прошло. Можно забрать результат после предыдущей работы.'
                : job.starts_in_seconds > 0 ? `Начнётся через ${Math.ceil(job.starts_in_seconds / 60)} мин · готовность через ${Math.ceil(job.remaining_seconds / 60)} мин`
                    : `В работе · осталось ${Math.ceil(job.remaining_seconds / 60)} мин`;
            const cancellation = job.kind === 'modification' && job.starts_in_seconds === 0
                ? `Отменить «${job.name}»? Набор вернётся. Заряды и материалы за начатую установку будут списаны.`
                : `Убрать «${job.name}» из очереди и вернуть зарезервированные компоненты?`;
            row.append(el('strong',job.name), el('p',status,'crafting-muted'),
                button('Убрать из очереди', async ()=>{
                    if (window.confirm(cancellation)){
                        await act('cancel',{job_id:job.id});
                    }
                }));
            list.append(row);
        }
        card.append(list);
        container.append(card);
    };
    const renderSalvage=(container,queueMode)=>{
        container.append(el('h4','Разбор предметов'));
        const candidates=snapshot.inventory.filter(e=>e.salvage_kind && (e.salvage_kind!=='ammo'||Number(e.item.quantity)>=20));
        const tools=snapshot.inventory.filter(e=>e.salvage_tool_bonus>0);
        const intro=el('p','Получите материалы из ненужного снаряжения. Работать можно вне боя; время работы проходит вместе с игровым временем комнаты. Выберите предмет — ниже появятся расчёт броска и возможная добыча.','crafting-muted');
        container.append(intro);
        if(!candidates.length)container.append(el('p','Сейчас нечего разобрать. Подходят оружие, броня, гранаты, электроника и стопки от 20 одинаковых патронов. Сначала перенесите предмет в доступный инвентарь.','crafting-empty'));
        if(!candidates.length)return;
        const section=el('div',null,'crafting-salvage-layout');container.append(section);
        const settings=workCard('1. Что разбираем'),preview=workCard('2. Что получится');section.append(settings,preview);
        const target=select('Предмет для разбора',candidates.map((e,i)=>[i,`${e.item.name} · в наличии ${e.item.quantity||1}`]));
        const tool=select('Инструмент для разбора',[['','Без инструмента · +0'],...tools.map((e,i)=>[i,`${e.item.name} · ${signed(e.salvage_tool_bonus)} к броску`])]);
        const amountRow=el('label','Количество патронов','crafting-salvage-amount');
        const amount=el('input',null,'form-control');amount.type='number';amount.min=20;amount.step=1;amount.required=true;amount.setAttribute('aria-label','Количество для разбора');
        amountRow.append(amount);
        const targetLabel=el('label','Предмет для разбора','crafting-field');targetLabel.append(target);
        const toolLabel=el('label','Инструмент','crafting-field');toolLabel.append(tool);
        const info=el('p',null,'crafting-muted');
        settings.append(targetLabel,amountRow,toolLabel,el('p','Можно работать без инструмента. Выбранный инструмент даёт бонус и остаётся у персонажа.','crafting-muted'),info);
        let quoteVersion=0;
        const payload=()=>({path:candidates[Number(target.value)].path,quantity:Number(amount.value),
            ...(tool.value!==''?{tool_path:tools[Number(tool.value)].path}:{})});
        const updatePreview=async()=>{
            const version=++quoteVersion;
            preview.replaceChildren(el('h4','2. Что получится'));
            if(!amount.disabled&&!amount.checkValidity()){
                preview.append(el('p',`Выберите от 20 до ${amount.max} одинаковых патронов. Количество должно быть целым.`,'crafting-warning'));return;
            }
            preview.append(el('p','Рассчитываем время и добычу…'));
            try{
                const result=(await Server.craft(characterId,{operation:'quote_salvage',...payload()})).result;
                if(version!==quoteVersion||!preview.isConnected)return;
                preview.replaceChildren(el('h4','2. Что получится'));
                const facts=el('div',null,'crafting-facts');
                for(const [label,value] of [['Предмет',`${result.name} × ${result.quantity}`],['Время',`${result.duration_seconds/60} минут`],['Бросок при завершении',`к100 ${signed(result.bonus)}`]]){
                    const fact=el('div');fact.append(el('small',label),el('strong',value));facts.append(fact);
                }
                preview.append(facts);
                const calculation=el('details',null,'crafting-calculation');calculation.append(el('summary','Из чего складывается бросок'));
                for(const row of result.breakdown){const line=el('div',null,'crafting-calculation-row');line.append(el('span',row.label),el('strong',signed(row.value)));calculation.append(line);}
                preview.append(calculation);
                if(result.modifications)preview.append(el('p',`Модификаций: ${result.modifications}. Каждая увеличивает выход материалов на 25%.`));
                if(result.utilizer_risk_percent)preview.append(el('p','«Утилизатор»: добыча × 1,5, но есть 10% риска потерять все материалы.','crafting-warning'));
                if(result.result_shift)preview.append(el('p',`Особые черты сдвигают добычу на ${Math.abs(result.result_shift)} ${result.result_shift>0?'ступень выше':'ступень ниже'}. Это уже учтено в таблице.`));
                preview.append(el('h5','Возможная добыча'));
                const table=el('table',null,'crafting-outcomes'),thead=el('thead'),tr=el('tr');
                for(const label of ['Выпадет на к100','Шанс к100','Материалы'])tr.append(el('th',label));thead.append(tr);table.append(thead);
                const tbody=el('tbody');
                for(const outcome of result.outcomes){const row=el('tr');row.append(el('td',outcome.roll_min===outcome.roll_max?outcome.roll_min:`${outcome.roll_min}–${outcome.roll_max}`),el('td',`${outcome.roll_max-outcome.roll_min+1}%`),el('td',materialList(outcome.materials)));tbody.append(row);}
                table.append(tbody);preview.append(table,el('p','Бонусы уже учтены: первый столбец показывает именно число на кубе. Количество материалов округляется вниз.','crafting-muted'));
                preview.append(el('p',`После завершения ${result.name} × ${result.quantity} исчезнет. Материалы будут выданы в инвентарь. До завершения можно отменить работу и вернуть предмет.`,'crafting-warning'));
                for(const missing of result.missing||[])preview.append(el('p',missing,'crafting-warning'));
                const start=button(queueMode?'Поставить разбор в очередь':'Начать разбор',()=>act('salvage',{...payload(),enqueue:queueMode}));start.disabled=Boolean(result.missing?.length);start.classList.add('crafting-salvage-start');preview.append(start);
            }catch(error){if(version===quoteVersion&&preview.isConnected)preview.replaceChildren(el('h4','Разбор пока недоступен'),el('p',error.message,'crafting-warning'));}
        };
        const update=()=>{
            const entry=candidates[Number(target.value)];
            const isAmmo=entry.salvage_kind==='ammo';
            amountRow.hidden=amount.disabled=!isAmmo;
            amount.value=isAmmo?20:1;
            amount.max=entry.item.quantity||1;
            info.textContent=isAmmo?'Разбирается выбранное количество. Остаток патронов сохранится.':'Разбирается один экземпляр. Перед работой извлеките содержимое и снимите навесные модули.';
            void updatePreview();
        };
        target.onchange=update;update();
        tool.onchange=updatePreview;amount.oninput=updatePreview;
    };
    const renderModifications=(container,readOnly=false,queueMode=false)=>{
        if(!snapshot.targets.length){container.append(el('p','Нет снаряжения для модификации.'));return;}
        const targets=select('Предмет для модификации',snapshot.targets.map(entry=>[targetKey(entry),modificationTargetLabel(entry)]));
        if(modSelection.target!=null){
            if(!snapshot.targets.some(entry=>targetKey(entry)===modSelection.target)){
                const missing=el('option','Для выбранного предмета нет схемы');missing.value='';missing.disabled=true;targets.prepend(missing);
                modSelection.target='';
            }
            targets.value=modSelection.target;
        }
        const label=el('label','Предмет для модификации','modification-target-label');label.append(targets);container.append(label);
        const parts=el('div',null,'modification-parts');parts.setAttribute('aria-label','Части шлема');container.append(parts);
        const form=el('div',null,'modification-workspace');container.append(form);let quoteVersion=0;
        const redraw=()=>{
            modSelection.target=targets.value;
            const target=snapshot.targets.find(entry=>targetKey(entry)===targets.value);
            form.replaceChildren();
            if(!target){parts.hidden=true;return;}
            renderModificationParts(parts,snapshot.targets,target,entry=>{targets.value=targetKey(entry);redraw();});
            const choices=snapshot.catalog.modifications.filter(r=>r.family===target.slots.family);
            const map=el('div',null,'modification-map'),sidebar=el('aside',null,'modification-inspector');
            const ruleInfo=el('div',null,'modification-inspector-info'),fields=el('div',null,'modification-inspector-fields');
            form.append(map,sidebar);sidebar.append(ruleInfo,fields);
            const toolName=choices[0]?.kind==='weapon'?/оружейник/i:/бронник/i;
            const tools=[...snapshot.inventory,...(snapshot.stations||[]).map(station=>({item:{name:station.name},stationId:station.id}))]
                .filter(entry=>toolName.test(entry.item.name||''));
            const tool=select('Инструменты для модификации',tools.length
                ? tools.map((entry,i)=>[i,entry.stationId?`${entry.item.name} · рядом · 1 заряд за работу`:`${entry.item.name} · ${entry.uses} зарядов`])
                : [['','Нет подходящих инструментов']]);
            if(tools[modSelection.tool])tool.value=modSelection.tool;
            const toolLabel=el('label','Набор инструментов или станок');toolLabel.append(tool);fields.append(toolLabel);
            const double=el('input');double.type='checkbox';double.checked=!!modSelection.double;
            const doubleLabel=el('label','20 зарядов вместо 10 · СЛ −25','modification-checkbox');doubleLabel.prepend(double);fields.append(doubleLabel);
            const replacement=select('Заменяемая модификация',[]);
            const replacementLabel=el('label','Замена');replacementLabel.append(replacement);fields.append(replacementLabel);
            const materialSection=el('details');materialSection.append(el('summary','Дополнительные материалы · −1 СЛ за 150\u00a0₽'));
            const materialInputs=[];
            for(const entry of snapshot.inventory.filter(e=>e.item.category==='crafting_material')){
                const label=el('label',`${entry.item.name} · ${entry.item.price||0} ₽/шт.`),input=el('input',null,'form-control');
                input.type='number';input.min=0;input.max=entry.uses;input.step=1;input.value=0;
                input.setAttribute('aria-label','Потратить: '+entry.item.name);label.append(input);materialSection.append(label);materialInputs.push({entry,input});
            }
            fields.append(materialSection);
            const preview=el('div',null,'modification-preview');preview.setAttribute('role','status');sidebar.append(preview);
            let rule;
            const update=async()=>{
                const version=++quoteVersion;modSelection.tool=Number(tool.value);modSelection.double=double.checked;
                const selectedTool=tools[Number(tool.value)];
                double.disabled=Boolean(selectedTool?.stationId);
                if(double.disabled)double.checked=false;
                preview.replaceChildren();
                if(!rule||fields.hidden)return;
                materialSection.hidden=rule.kind==='weapon';
                preview.append(el('p','Рассчитываем установку…'));
                const payload={rule_id:rule.id,target_path:target.path,tool_path:selectedTool?.path,station_id:selectedTool?.stationId,
                    double_charges:double.checked,replace_rule_id:replacement.value||null,
                    material_contributions:rule.kind==='weapon'?[]:materialInputs.filter(r=>Number(r.input.value)>0).map(r=>({path:r.entry.path,quantity:Number(r.input.value)}))};
                try{
                    const response=await Server.craft(characterId,{operation:'quote_modification',...payload});
                    if(version!==quoteVersion||!preview.isConnected)return;
                    const plan=response.result;
                    preview.replaceChildren();
                    if(plan.station_name)preview.append(el('p',`${plan.station_name} · риск порчи результата ${plan.spoil_chance}%`));
                    if(plan.generator_difficulty_bonus)preview.append(el('p',`Питание от генератора · −${plan.generator_difficulty_bonus} к СЛ`));
                    if(plan.material_value)preview.append(el('p',`Материалы на ${plan.material_value} ₽ будут потрачены при начале установки.`));
                    preview.append(el('p',`Итоговая СЛ ${plan.difficulty} · ${plan.tool_uses===1?'1 заряд':`${plan.tool_uses} зарядов`} · ${plan.duration_seconds/60} мин`),el('p',`Установка у специалиста: ${plan.professional_price} ₽`));
                    if (queueMode && plan.station_id) {
                        preview.append(el('p','Для модификации на станке сначала завершите текущую работу.','crafting-warning'));
                    } else {
                        if (queueMode) preview.append(el('p','Набор и материалы будут заняты до окончания работы. При отмене до её начала заряды и материалы сохранятся.','crafting-muted'));
                        preview.append(button(queueMode?'Поставить модификацию в очередь':'Установить самостоятельно',
                            ()=>act('modify',{...payload,enqueue:queueMode})));
                    }
                }catch(error){if(version===quoteVersion)preview.replaceChildren(el('p',error.message));}
            };
            const unavailableReason=rule=>rule.scientist_only?'Только у учёного'
                :!rule.automatic_installation?'Установка недоступна':'';
            const selectRule=selected=>{
                rule=selected;modSelection.rule=rule?.id;
                const installed=(target.item.modifications||[]).filter(record=>record.ruleId);
                const owned=installed.find(record=>record.ruleId===rule?.id);
                const unavailable=rule&&unavailableReason(rule);
                fields.hidden=!rule||Boolean(owned)||readOnly||Boolean(unavailable);
                ruleInfo.replaceChildren();
                if(rule){
                    const title=modificationTitle(rule),description=owned?.description||rule.description;
                    ruleInfo.append(el('small',`${rule.branch||rule.family} · Уровень ${rule.level||1}`),el('h4',title));
                    if(description&&description!==title)ruleInfo.append(el('p',description));
                    if(owned)ruleInfo.append(el('p',owned.gunsmith?'Установлено · Оружейник ×1,5':'Установлено'));
                    else if(readOnly)ruleInfo.append(el('p','Завершите текущую работу, чтобы начать установку.'));
                    else if(unavailable)ruleInfo.append(el('p',unavailable));
                }
                const candidates=installed.filter(record=>record.level===(rule?.level||1));
                const none=el('option','Без замены');none.value='';replacement.replaceChildren(none);
                for(const record of candidates){const option=el('option',record.name||record.ruleId);option.value=record.ruleId;replacement.append(option);}
                replacementLabel.hidden=!candidates.length;
                if(rule?.kind==='weapon'&&candidates.length)replacement.value=candidates[0].ruleId;
                void update();
            };
            selectRule(renderModificationMap(map,{target,rules:choices,selectedId:modSelection.rule,onSelect:selectRule,unavailableReason}));
            tool.onchange=update;double.onchange=update;replacement.onchange=update;
            for(const row of materialInputs)row.input.onchange=update;
        };
        targets.onchange=redraw;redraw();
    };
    const showRequests=async()=>{
        const previousScroll=view==='requests'?body.scrollTop:0;
        const focusedComment=document.activeElement?.dataset.recipeRequestComment;
        const caret=document.activeElement?.selectionStart;
        view='requests';panel.classList.remove('crafting-workshop');
        windowTitle.textContent='Заявки на условия рецептов';
        const requested=++requestsGeneration;
        const toolbar=el('div',null,'crafting-toolbar');
        toolbar.append(button('К рецептам',()=>{view='workshop';void refresh();}),button('Обновить заявки',showRequests));
        body.replaceChildren(toolbar);
        const guide=workCard('Как ответить на заявку','crafting-request-guide');
        const steps=el('ol');
        for(const step of ['Откройте место работы по ссылке и проверьте выделенное условие рецепта.',
            'Если условие выполнено — подтвердите. Если нет — отклоните. В пояснении игроку укажите, чего не хватает.'])steps.append(el('li',step));
        guide.append(steps,el('p','Вы разрешаете одну работу по этому рецепту. Подтверждение не создаёт предмет, не выдаёт материалы и не меняет сложность броска. После ответа игрок возвращается к рецепту и сам начинает работу.','crafting-muted'));body.append(guide);
        if(operationError)body.append(el('p',operationError,'error-message'));
        const list=el('div',null,'crafting-request-list');list.append(el('p','Загружаем заявки…'));body.append(list);
        try{
            const response=await Server.getCraftingRequests(lobbyId);
            if(requested!==requestsGeneration||view!=='requests'||!modal.isConnected)return;
            list.replaceChildren();
            if(!response.requests.length)list.append(el('p','Новых заявок нет. Игрок отправляет заявку из нужного рецепта кнопкой «Отправить заявку ГМу».','crafting-empty'));
            for(const request of response.requests){
                const card=workCard(request.recipe_name,'crafting-request-card');
                const heading=el('div',null,'crafting-request-heading');heading.append(el('strong',request.character_name),el('span','Ожидает решения','crafting-status'));card.prepend(heading);
                const layout=el('div',null,'crafting-request-layout');
                const condition=el('div');condition.append(el('h5','Что нужно проверить'));
                for(const text of request.conditions||[])condition.append(el('p',text,'crafting-condition-text'));
                if(!request.conditions?.length)condition.append(el('p','Условие старого рецепта не найдено. Уточните его у игрока; подтвердить такую заявку нельзя.','crafting-warning'));
                const place=el('div');place.append(el('h5',request.scene_recorded?'Где подана заявка':'Где персонаж сейчас'));
                place.append(sceneDescription(request.scene_recorded?request.scene:request.current_scene,lobbyId));
                if(!request.scene_recorded)place.append(el('p','Старая заявка: место подачи не записано. Показано текущее положение персонажа.','crafting-muted'));
                if(request.scene_recorded&&['location_id','x','y','floor'].some(key=>request.scene?.[key]!==request.current_scene?.[key])){
                    place.append(el('p','После подачи заявки положение персонажа изменилось. Уточните, где он собирается работать.','crafting-warning'),el('h5','Сейчас персонаж здесь'),sceneDescription(request.current_scene,lobbyId));
                }
                if(request.requested_day!=null){const minutes=request.requested_minutes||0;place.append(el('p',`Подана: день ${request.requested_day}, ${String(Math.floor(minutes/60)).padStart(2,'0')}:${String(minutes%60).padStart(2,'0')} игрового времени`,'crafting-muted'));}
                layout.append(condition,place);card.append(layout);
                const draft=requestDrafts.get(request.id)||{value:'',open:false};
                const explanation=el('details',null,'crafting-scene-description');explanation.open=draft.open;
                explanation.append(el('summary','Добавить пояснение игроку'));
                const noteLabel=el('label','Комментарий для игрока (необязательно)','crafting-field');
                const note=el('textarea',null,'form-control');note.rows=2;note.maxLength=500;note.placeholder='Например: рядом только металлическая мебель. Найдите доски.';note.setAttribute('aria-label','Комментарий для игрока');note.dataset.recipeRequestComment=request.id;note.value=draft.value;
                note.oninput=()=>requestDrafts.set(request.id,{value:note.value,open:explanation.open});
                explanation.ontoggle=()=>requestDrafts.set(request.id,{value:note.value,open:explanation.open});
                noteLabel.append(note);explanation.append(noteLabel);card.append(explanation);
                const actions=el('div',null,'crafting-request-actions');
                for(const [label,approved] of [['Условие выполнено — подтвердить',true],['Условие не выполнено — отклонить',false]]){
                    const decide=button(label,async()=>{
                        const result=await act('approve_tool',{request_id:request.id,modifier:0,approved,comment:note.value.trim()},request.character_id,request.revision);
                        if(result){requestDrafts.delete(request.id);showNotification(`${request.character_name}: ${approved?'условие подтверждено для одной работы':'заявка отклонена'}.`,'system');}
                    });
                    decide.disabled=approved&&!request.conditions?.length;if(approved)decide.classList.add('crafting-approve');actions.append(decide);
                }
                card.append(actions);list.append(card);
            }
            if(focusedComment){
                const note=[...list.querySelectorAll('textarea')].find(input=>input.dataset.recipeRequestComment===focusedComment);
                if(note){note.focus({preventScroll:true});if(caret!=null)note.setSelectionRange(caret,caret);}
            }
            body.scrollTop=previousScroll;
        }catch(error){if(requested===requestsGeneration&&view==='requests')list.replaceChildren(el('p',`Не удалось загрузить заявки: ${error.message}`,'error-message'));}
    };
    const refreshIfIdle=()=>{if(!modal.isConnected){close();return;}if(!busy)void refresh().catch(()=>{});};
    handlers.character_data_updated=event=>{if(view==='requests'||Number(event?.character_id)===Number(characterId))refreshIfIdle();};
    handlers.lobby_time_updated=()=>{if(view!=='queue' && snapshot?.state.current)refreshIfIdle();};
    handlers.character_moved=event=>{
        if(Number(event?.character_id)===Number(characterId)&&snapshot?.state.current?.phase)refreshIfIdle();
    };
    handlers.location_object_updated=event=>{
        if(stationId===event?.object?.id)refreshIfIdle();
    };
    for(const [name,handler] of Object.entries(handlers))socket?.on?.(name,handler);
    try{await refresh();}catch(error){body.replaceChildren(el('p',error.message));}
}
