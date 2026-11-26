import {Server} from './api.js';
import {showNotification} from './utils.js';
import {itemCategoryLabel,itemTooltipModel} from './itemPresentation.js';

function element(tag,text,className) {
    const node=document.createElement(tag);
    if(text!=null) node.textContent=text;
    if(className) node.className=className;
    return node;
}

export function downloadTransfer(data,name) {
    const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
    const link=element('a');link.href=url;link.download=name;link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
}

async function readFile(file) {
    if(!file) return null;
    if(file.size>8_000_000) throw Error('Файл слишком большой: предел 8 МБ');
    try{return JSON.parse(await file.text());}
    catch{throw Error('Не удалось прочитать JSON. Выберите файл экспорта.');}
}

function review(title,note,build,apply) {
    if(document.getElementById('template-transfer-modal')) throw Error('Сначала завершите открытый импорт');
    return new Promise(resolve=>{
        const modal=element('div',null,'modal');modal.id='template-transfer-modal';modal.style.display='flex';
        const content=element('div',null,'modal-content template-transfer-content');
        const form=element('form');form.append(element('h3',title),element('p',note));
        const controls=build(form),error=element('p',null,'error');error.setAttribute('role','alert');
        const actions=element('div',null,'form-actions');
        const cancel=element('button','Отмена','btn btn-secondary');cancel.type='button';
        const submit=element('button','Импортировать','btn btn-primary');submit.type='submit';
        cancel.onclick=()=>{modal.remove();resolve(null);};
        actions.append(cancel,submit);form.append(error,actions);content.append(form);modal.append(content);document.body.append(modal);
        form.onsubmit=async event=>{
            event.preventDefault();error.textContent='';submit.disabled=cancel.disabled=true;
            try{const result=await apply(controls);modal.remove();resolve(result);}
            catch(problem){error.textContent=problem.message||'Не удалось импортировать';submit.disabled=cancel.disabled=false;}
        };
    });
}

export async function importTemplateFile(lobbyId,file,onError=()=>{}) {
    try{
        const packageData=await readFile(file);if(!packageData)return null;
        const preview=await Server.transferTemplates(lobbyId,packageData,true);
        return await review('Импорт шаблонов комнаты',
            'Будут добавлены шаблоны и сохранённые версии их правил. Повторный импорт использует уже перенесённые версии. Существующие шаблоны и вещи сохранят свои правила.',
            form=>{
                const list=element('ul',null,'template-transfer-list');
                for(const item of preview.templates)list.append(element('li',
                    `${item.name} · ${itemCategoryLabel({category:item.category})} · версий: ${item.versions}${item.active?'':' · только архив выданных вещей'}`));
                form.append(list);return null;
            },async()=>{
                const result=await Server.transferTemplates(lobbyId,packageData,false);
                showNotification(`Шаблоны импортированы: новых ${result.created}, уже были в комнате ${result.reused}`,'success');
                return result;
            });
    }catch(error){const message=error.message||'Не удалось импортировать шаблоны';onError(message);showNotification(message,'system');return null;}
}

export async function importCharacterFile({characterId,revision,file,isCurrent}) {
    const packageData=await readFile(file);if(!packageData)return null;
    const preview=await Server.transferCharacterFile(characterId,{action:'preview',package:packageData});
    return review('Импорт листа персонажа',
        preview.references.length
            ?'Сначала импортируйте шаблоны в эту комнату через «Управление шаблонами». Затем выберите правила для каждой вещи. Импорт заменит содержимое листа; ID, количество, заряды и прочность экземпляров сохраняются. Совпадающие правила предложены по умолчанию — проверьте выбор.'
            :'Импорт заменит содержимое текущего листа. Кастомных вещей для сопоставления нет.',
        form=>{
            const selects=[];
            for(const ref of preview.references){
                const row=element('label',null,'template-transfer-row');
                row.append(element('strong',`${ref.name} · ${itemCategoryLabel({category:ref.category})} · объектов: ${ref.count}`));
                const select=element('select',null,'form-control');select.required=true;
                select.append(new Option('Выберите шаблон и версию в этой комнате',''));
                const options=preview.options.filter(option=>!ref.category||ref.category===option.category);
                for(const option of options)select.append(new Option(option.label,String(option.value)));
                const matches=options.filter(option=>ref.origin_key&&ref.origin_key===option.origin_key);
                if(matches.length===1)select.value=String(matches[0].value);
                row.append(select);
                const detail=element('div',null,'template-transfer-rules');
                const describe=()=>{
                    detail.replaceChildren();
                    const chosen=options.find(option=>String(option.value)===select.value);
                    if(chosen?.template){
                        const view=itemTooltipModel(chosen.template);
                        for(const text of [...view.metrics,...view.rules])detail.append(element('div',text));
                    }
                };
                select.onchange=describe;describe();row.append(detail);
                if(!options.length)row.append(element('small','Нет подходящих шаблонов. Отмените импорт листа и сначала импортируйте файл шаблонов.'));
                form.append(row);selects.push({key:ref.key,select});
            }
            return selects;
        },async selects=>{
            if(!isCurrent())throw Error('Лист закрыт или выбран другой персонаж. Откройте импорт заново.');
            const bindings=Object.fromEntries(selects.map(({key,select})=>[key,Number(select.value)]));
            return Server.transferCharacterFile(characterId,{action:'import',package:packageData,bindings,character_revision:revision});
        });
}
