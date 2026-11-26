import {Server} from './api.js';
import {showNotification} from './utils.js';
import {testPdaSignal} from './pdaProximity.js';

export function createPdaNetworkView({characterId,findSource,getData,operateHardware,canEdit,service=Server}){
    const element=document.createElement('section');element.className='pda-network';
    element.innerHTML=`<p data-radio-status></p><button type="button" data-radio-jammer hidden></button>
        <div data-radio-proximity hidden><label><input type="checkbox" data-radio-proximity-sound> Звуковой сигнал о незнакомом КПК</label><button type="button" data-radio-test-sound>Проверить звук</button></div><p role="alert" data-radio-error></p>
        <div data-radio-instruments hidden aria-live="polite"></div>
        <div data-radio-chat><div data-radio-sos class="pda-storage-actions"><button type="button">Передать SOS</button>
        <span role="status" data-radio-sos-status></span></div>
        <div class="pda-radio-messages" data-radio-messages aria-live="polite"></div>
        <form data-radio-send><label>Получатель<select aria-label="Получатель сообщения КПК"></select></label>
        <label>Сообщение<textarea aria-label="Сообщение КПК" rows="3" maxlength="2000"></textarea></label>
        <label data-note-field hidden>Прикрепить заметку<select data-note-attachment></select></label><button type="submit">Передать</button></form>
        <div data-radio-spam hidden><button type="button" data-radio-spam-start>Спам-атака · 5 раундов</button><span data-radio-spam-status></span></div></div>
        <div data-radio-contacts hidden><div data-contact-list><section data-radio-identity hidden><form data-radio-alias><label>Имя в эфире<input autocomplete="off" aria-label="Имя в эфире" maxlength="100"></label><button type="submit">Применить</button></form><p data-radio-alias-hint></p></section>
        <h4>Сигналы поблизости</h4><div data-radio-signals></div><h4>Сохранённые контакты</h4><div data-radio-saved></div>
        <form data-radio-add><label>Логин контакта<input aria-label="Логин контакта КПК" autocomplete="off" maxlength="32"></label><button type="submit">Добавить в друзья</button></form></div>
        <section data-contact-thread hidden><button type="button" data-contact-back>К контактам</button>
        <h4 data-contact-name></h4><p data-contact-connection></p>
        <div class="pda-radio-messages" data-contact-messages aria-label="Личная переписка" aria-live="polite"></div>
        <form data-contact-send><label>Личное сообщение<textarea rows="3" maxlength="2000"></textarea></label>
        <label data-note-field hidden>Прикрепить заметку<select data-note-attachment></select></label>
        <button type="submit">Отправить</button></form></section></div>`;
    for(const button of element.querySelectorAll('button'))button.classList.add('btn','btn-secondary');
    const status=element.querySelector('[data-radio-status]'),error=element.querySelector('[data-radio-error]'),jammer=element.querySelector('[data-radio-jammer]');
    const send=element.querySelector('[data-radio-send]'),receiver=send.querySelector('select'),text=send.querySelector('textarea');
    const add=element.querySelector('[data-radio-add]'),login=add.querySelector('input');
    const proximity=element.querySelector('[data-radio-proximity]'),sound=element.querySelector('[data-radio-proximity-sound]');
    const spam=element.querySelector('[data-radio-spam]'),spamButton=spam.querySelector('button');
    const sos=element.querySelector('[data-radio-sos]'),sosButton=sos.querySelector('button');
    const sosStatus=sos.querySelector('[data-radio-sos-status]');
    const identity=element.querySelector('[data-radio-identity]'),aliasForm=identity.querySelector('form'),aliasInput=aliasForm.querySelector('input');
    const contactList = element.querySelector('[data-contact-list]');
    const thread = element.querySelector('[data-contact-thread]');
    const threadFeed = thread.querySelector('[data-contact-messages]');
    const threadForm = thread.querySelector('form');
    const threadText = threadForm.querySelector('textarea');
    const publicNote = send.querySelector('[data-note-attachment]');
    const privateNote = threadForm.querySelector('[data-note-attachment]');
    let mode = '', contactId = null, pendingThread = null, refreshPending = false;
    const currentContact = () => snapshot?.contacts.find(contact => contact.account_id === contactId);
    let active=false,closed=false,busy=false,loading=false,timer=null,snapshot=null,pendingMessage=null,pendingSpam=null,pendingAlias=null,aliasDirty=false,actionError='';
    let pendingSos=null;
    const node=(tag,value)=>{const el=document.createElement(tag);el.textContent=value;if(tag==='button')el.classList.add('btn','btn-secondary');return el;};
    const selection=()=>{
        const source=findSource();if(!source)throw Error('КПК перемещён. Откройте его заново.');
        return {item_path:source.path,item_id:source.item.id||null,
            location_id:window.isLocationActive?Number(window.currentLocationId)||null:null};
    };
    const controls=()=>{
        const unavailable=busy||!canEdit||!snapshot?.account;
        sosButton.disabled=unavailable||Boolean(snapshot?.source.blocked);
        threadText.disabled = !canEdit || !snapshot?.account || busy;
        privateNote.disabled = unavailable;
        threadForm.querySelector('button').disabled = unavailable || !currentContact()?.can_send
            || Boolean(snapshot?.source.blocked) || !(threadText.value.trim() || privateNote.value);
        for(const input of send.querySelectorAll('input,textarea,select,button'))input.disabled=unavailable||Boolean(snapshot?.source.blocked);
        for(const input of add.querySelectorAll('input,button'))input.disabled=unavailable;
        for(const input of element.querySelectorAll('[data-radio-signals] button,[data-radio-saved] button,[data-radio-saved] input'))input.disabled=unavailable;
        const state=window.locationCombatState,offTurn=state?.status==='active'&&Number(state.current_character?.character_id)!==Number(characterId);
        jammer.disabled=busy||!canEdit||offTurn;jammer.title=offTurn?'Только в свой ход':'';
        sound.disabled=busy||!canEdit;
        const physical=receiver.value.startsWith('device:');
        publicNote.closest('label').hidden = physical || !snapshot?.note_files?.length;
        privateNote.closest('label').hidden = !snapshot?.note_files?.length;
        send.querySelector('[type=submit]').disabled ||= physical || !(text.value.trim() || publicNote.value);
        spamButton.disabled=unavailable||offTurn||Boolean(snapshot?.source.blocked)||Boolean(snapshot?.source.spam_remaining)||!physical||receiver.selectedOptions[0]?.disabled;
        spamButton.textContent=`Спам-атака · ${state?.status==='active'?'3 ОД · ':''}5 раундов`;
        spam.querySelector('[data-radio-spam-status]').textContent=snapshot?.source.spam_remaining?`Осталось сигналов: ${snapshot.source.spam_remaining}`:
            physical?'Каждый сигнал — шум 10.':'Для атаки выберите КПК в списке получателей.';
        const aliasUnavailable=busy||!canEdit||offTurn||!snapshot?.source.alias_ready||Boolean(snapshot?.source.alias_blocked);
        aliasInput.disabled=aliasUnavailable;
        const aliasButton=aliasForm.querySelector('button');aliasButton.disabled=aliasUnavailable||aliasInput.value.normalize('NFKC').trim()===(snapshot?.source.sender_name||'');
        aliasButton.textContent=state?.status==='active'?'Применить · 3 ОД':'Применить';
    };
    function noteOptions(select, notes) {
        if (document.activeElement === select) return false;
        const previous = select.value;
        select.replaceChildren(new Option('Без вложения', ''), ...notes.map(note => new Option(note.title, note.id)));
        if (notes.some(note => note.id === previous)) select.value = previous;
        return previous !== select.value;
    }
    function paint(){
        if(!snapshot)return;
        const source=snapshot.source;
        if (noteOptions(publicNote, snapshot.note_files || [])) pendingMessage = null;
        if (noteOptions(privateNote, snapshot.note_files || [])) pendingThread = null;
        status.textContent=`Дальность передачи: ${source.transmit_range} м${source.blocked?' · '+source.blocked:''}${snapshot.account?'':' · войдите в аккаунт для переписки и контактов'}`;
        jammer.hidden=!source.has_jammer;jammer.textContent=source.jammer_on?'Выключить глушилку':'Включить глушилку · радиус 25 м';
        proximity.hidden=!source.has_proximity;sound.checked=source.proximity_sound!==false;
        spam.hidden=!source.has_spam;
        identity.hidden=!source.has_alias;
        if(!aliasDirty)aliasInput.value=source.sender_name||'';
        identity.querySelector('[data-radio-alias-hint]').textContent=source.alias_blocked||(source.alias_ready?
            'Получатели увидят это имя. Пустое поле возвращает имя аккаунта.':'Подмена имени требует обновления сервера.');
        const instruments=element.querySelector('[data-radio-instruments]');instruments.replaceChildren();
        if(snapshot.instruments===null)instruments.append(node('p','На КПК нет мини-осциллографа.'));
        else if(!snapshot.instruments?.length)instruments.append(node('p','Активных доступных приборов нет.'));
        else for(const reading of snapshot.instruments){
            const row=node('article','');row.className='pda-instrument';row.append(node('strong',reading.name));
            if(reading.kind==='dosimeter')row.append(node('p',`Радиация: ${reading.radiation}`));
            else{
                row.append(node('p','Детектор аномалий включён'));
                if(reading.avoidance_chance!==undefined)row.append(node('p',`Шанс избежать аномалии: ${reading.avoidance_chance}%`));
                if(reading.bonus!==undefined)row.append(node('p',`Бонус при встрече с аномалией: ${reading.bonus}`));
            }
            instruments.append(row);
        }
        const privateChat = mode === 'contacts' && contactId !== null;
        paintMessages(privateChat ? threadFeed : element.querySelector('[data-radio-messages]'), privateChat);
        if (privateChat) {
            const contact = currentContact();
            thread.querySelector('[data-contact-name]').textContent = contact?.login || 'Личная переписка';
            thread.querySelector('[data-contact-connection]').textContent = contact?.can_send ? 'Связь есть' : 'Контакт сейчас вне связи';
        }
        if(document.activeElement!==receiver){
            const previous=receiver.value,previousLabel=receiver.selectedOptions[0]?.textContent;receiver.replaceChildren();const all=node('option','Общий радиоканал');all.value='';receiver.append(all);
            const accounts=new Map([...snapshot.contacts,...snapshot.signals].filter(v=>v.account_id&&v.account_id!==snapshot.account?.id).map(v=>[v.account_id,v]));
            for(const [id,account]of accounts){const option=node('option',account.login);option.value=id;receiver.append(option);}
            if(source.has_spam){const group=document.createElement('optgroup');group.label='КПК для спам-атаки';
                snapshot.signals.filter(signal=>signal.can_send).forEach((signal,index)=>{const option=node('option',`${signal.login} · КПК ${index+1}`);option.value='device:'+signal.signal_id;group.append(option);});
                if(group.children.length)receiver.append(group);}
            if(previous&&![...receiver.options].some(option=>option.value===previous)){
                const retained=node('option',previousLabel||'Выбранный контакт');retained.value=previous;retained.disabled=previous.startsWith('device:');receiver.append(retained);
            }
            receiver.value=previous;
        }
        const signals=element.querySelector('[data-radio-signals]');signals.replaceChildren();
        for(const signal of snapshot.signals){
            const row=node('div',`${signal.login}${signal.friendly?' · друг':''}${signal.can_send?'':' · сигнал принят, ответ вне дальности'}`);row.className='pda-radio-contact';
            if(signal.position){const p=signal.position;row.append(node('small',p.location_id?
                `Координаты: ${p.x.toFixed(1)}, ${p.y.toFixed(1)} · этаж ${p.level}`:`Клетка мира: ${p.tile_x}, ${p.tile_y}`));}
            if(signal.account_id&&signal.account_id!==snapshot.account?.id&&!signal.friendly){const friend=node('button','В друзья');friend.type='button';friend.disabled=busy||!canEdit||!snapshot.account;
                friend.onclick=()=>act({operation:'contact',target_account_id:signal.account_id,target_signal_id:signal.signal_id,friendly:true});row.append(friend);}
            signals.append(row);
        }
        if(!snapshot.signals.length)signals.append(node('p',source.blocked?'Сигналы подавлены.':'Доступных сигналов нет.'));
        const saved=element.querySelector('[data-radio-saved]');saved.replaceChildren();
        for(const contact of snapshot.contacts){
            const row=node('div',`${contact.login} · ${contact.can_send?'передача доступна':'нет доступного сигнала'}`);row.className='pda-radio-contact';
            const chat = node('button', 'Открыть чат');
            chat.type = 'button';
            chat.setAttribute('aria-label', `Открыть чат · ${contact.login}`);
            chat.onclick = () => openThread(contact.account_id, contact.login);
            const label=node('label','Друг '),check=document.createElement('input');check.type='checkbox';check.checked=contact.friendly;check.disabled=busy||!canEdit;
            check.onchange=()=>act({operation:'contact',target_account_id:contact.account_id,friendly:check.checked});label.append(check);row.append(label);
            const remove=node('button','Удалить контакт');remove.type='button';remove.disabled=busy||!canEdit;
            remove.onclick=()=>act({operation:'remove_contact',target_account_id:contact.account_id});row.append(chat, remove);saved.append(row);
        }
        if(!snapshot.contacts.length)saved.append(node('p','Сохранённых контактов нет.'));
        controls();
    }
    function paintMessages(feed, privateChat) {
        const bottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40;
        const openNotes = new Set([...feed.querySelectorAll('details[open]')].map(el => el.dataset.messageId));
        feed.replaceChildren();
        for (const message of snapshot.messages) {
            const author = privateChat ? (message.outgoing ? 'Вы' : message.sender)
                : message.outgoing ? (message.recipient ? 'Вы → ' + message.recipient : 'Вы · общий канал')
                    : message.sender + (message.spam ? ' · спам-атака' : message.recipient ? ' · личное' : ' · общий канал');
            const row = node('article', '');
            row.className = 'pda-radio-message';
            if (privateChat) row.classList.add(message.outgoing ? 'pda-message-outgoing' : 'pda-message-incoming');
            row.append(node('strong', author));
            if (message.text) row.append(node('div', message.text));
            if (message.note) {
                const attached = node('details','');
                attached.className = 'pda-note-attachment';
                attached.dataset.messageId = message.id;
                attached.open = openNotes.has(String(message.id));
                const body = node('div',message.note.body);
                body.className = 'pda-note-text';
                attached.append(node('summary', `Заметка · ${message.note.title}`),body);
                row.append(attached);
            }
            feed.append(row);
        }
        if (!snapshot.messages.length) feed.append(node('p','Сообщений пока нет.'));
        if (bottom) feed.scrollTop = feed.scrollHeight;
    }
    function openThread(accountId, name = '') {
        contactId = accountId;
        contactList.hidden = accountId !== null;
        thread.hidden = accountId === null;
        thread.querySelector('[data-contact-name]').textContent = name;
        thread.querySelector('[data-contact-connection]').textContent = '';
        threadText.value = '';
        privateNote.value = '';
        pendingThread = null;
        actionError = '';
        threadFeed.replaceChildren(node('p', 'Загружаю переписку…'));
        controls();
        void refresh();
    }
    async function refresh(){
        if(!active||closed||busy)return;
        if (loading) { refreshPending = true; return; }
        loading=true;
        const threadId = mode === 'contacts' ? contactId : null;
        const view = mode;
        try{
            const fresh=await service.getPdaNetwork(characterId,{...selection(),contact_id:threadId});
            if (closed || !active || view !== mode || (mode === 'contacts' && contactId !== threadId)) return;
            snapshot=fresh;error.textContent=actionError;paint();
        }
        catch(failure){if(!closed){error.textContent=failure.message;controls();}}
        finally{
            loading=false;
            if (refreshPending) { refreshPending = false; void refresh(); }
        }
    }
    async function act(payload){
        if(busy||!canEdit)return;busy=true;actionError='';error.textContent='';controls();
        try{
            let response;
            if(payload.operation==='jammer'){
                const source=findSource();if(!source)throw Error('КПК перемещён');
                await operateHardware({operation:'pda_jammer',path:source.path,source_id:source.item.id,enabled:payload.enabled});
            }else response=await service.changePdaNetwork(characterId,{...selection(),...payload,character_revision:snapshot?.source.character_revision??getData()?._revision});
            if(payload.operation==='send'){
                if (payload.require_delivery) { pendingThread = null; threadText.value = ''; privateNote.value = ''; }
                else { pendingMessage=null;text.value='';publicNote.value='';showNotification('Сообщение передано в эфир','system'); }
            }
            if (payload.operation === 'sos') {
                pendingSos = null;
                sosStatus.textContent = `SOS доставлен. Получателей: ${response.result.recipient_count}.`;
            }
            if(payload.operation==='spam'){pendingSpam=null;text.value='';showNotification('Спам-атака запущена на 5 раундов','system');}
            if(payload.operation==='sender_name'){pendingAlias=null;aliasDirty=false;showNotification(payload.sender_name.trim()?'Имя в эфире сохранено':'В эфире снова видно имя аккаунта','system');}
            if(payload.operation==='contact')login.value='';
        }catch(failure){actionError=failure.message;error.textContent=actionError;}
        finally{busy=false;controls();await refresh();}
    }
    send.onsubmit=event=>{event.preventDefault();if(!(text.value.trim()||publicNote.value)||receiver.value.startsWith('device:'))return;
        pendingMessage ||= {operation:'send',operation_id:crypto.randomUUID(),text:text.value,
            ...(publicNote.value ? {note_id: publicNote.value} : {}),
            target_account_id:receiver.value?Number(receiver.value):null};void act(pendingMessage);};
    thread.querySelector('[data-contact-back]').onclick = () => openThread(null);
    threadText.oninput = () => { pendingThread = null; controls(); };
    threadForm.onsubmit = event => {
        event.preventDefault();
        if (!(threadText.value.trim() || privateNote.value) || !currentContact()?.can_send) return;
        pendingThread ||= {operation:'send', operation_id:crypto.randomUUID(), text:threadText.value,
            ...(privateNote.value ? {note_id: privateNote.value} : {}),
            target_account_id:contactId, require_delivery:true};
        void act(pendingThread);
    };
    sosButton.onclick=()=>{
        sosStatus.textContent='';
        pendingSos ||= {operation:'sos',operation_id:crypto.randomUUID()};
        void act(pendingSos);
    };
    text.oninput=()=>{pendingMessage=null;pendingSpam=null;controls();};receiver.onchange=()=>{pendingMessage=null;pendingSpam=null;controls();};
    publicNote.onchange = () => { pendingMessage = null; controls(); };
    privateNote.onchange = () => { pendingThread = null; controls(); };
    spamButton.onclick=()=>{if(!text.value.trim()||!receiver.value.startsWith('device:')){error.textContent='Введите текст сообщения и выберите КПК';return;}
        pendingSpam ||= {operation:'spam',operation_id:crypto.randomUUID(),text:text.value,target_signal_id:receiver.value.slice(7)};void act(pendingSpam);};
    add.onsubmit=event=>{event.preventDefault();if(login.value.trim())void act({operation:'contact',login:login.value,friendly:true});};
    aliasInput.oninput=()=>{pendingAlias=null;aliasDirty=true;controls();};
    aliasForm.onsubmit=event=>{event.preventDefault();pendingAlias||={operation:'sender_name',operation_id:crypto.randomUUID(),sender_name:aliasInput.value};void act(pendingAlias);};
    jammer.onclick=()=>act({operation:'jammer',enabled:!snapshot?.source.jammer_on});
    sound.onchange=()=>act({operation:'proximity_sound',enabled:sound.checked});
    element.querySelector('[data-radio-test-sound]').onclick=()=>{void testPdaSignal();};
    const onUpdate=()=>{void refresh();};window.addEventListener('pda-network-updated',onUpdate);
    window.addEventListener('pda-game-time-updated',onUpdate);
    controls();
    return {element,refresh,setActive(value,nextMode){
        const changed = mode !== nextMode;
        mode = nextMode;
        active=value;element.querySelector('[data-radio-chat]').hidden=mode!=='chat';element.querySelector('[data-radio-contacts]').hidden=mode!=='contacts';
        element.querySelector('[data-radio-instruments]').hidden=mode!=='instruments';
        status.hidden=mode==='instruments';jammer.style.display=mode==='instruments'?'none':'';proximity.style.display=mode==='instruments'?'none':'';
        if(active&&!timer){timer=setInterval(onUpdate,5000);void refresh();}else if(!active&&timer){clearInterval(timer);timer=null;}
        else if (active && changed) void refresh();
    },close(){closed=true;active=false;if(timer)clearInterval(timer);window.removeEventListener('pda-network-updated',onUpdate);window.removeEventListener('pda-game-time-updated',onUpdate);}};
}
