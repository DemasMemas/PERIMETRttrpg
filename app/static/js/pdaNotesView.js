const node = (tag, text) => {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    return el;
};

export function createPdaNotesView({change}) {
    const element = node('section');
    element.className = 'pda-note-files';
    const content = node('div');
    const status = node('p');
    status.setAttribute('role', 'alert');
    element.append(node('h3', 'Текстовые заметки'), content, status);
    let accountId, notes, canEdit, draft, busy = false, expanded;

    function button(label, action) {
        const control = node('button', label);
        control.type = 'button';
        control.className = 'btn btn-secondary';
        control.disabled = busy;
        control.onclick = action;
        return control;
    }

    async function submit(payload) {
        if (busy || !canEdit) return;
        busy = true;
        status.textContent = '';
        for (const field of content.querySelectorAll('button,input,textarea')) field.disabled = true;
        try {
            notes = await change(payload);
            expanded = payload.replacement_id || payload.note_id;
            draft = null;
        } catch (error) {
            status.textContent = error.message;
        } finally {
            busy = false;
            render();
        }
    }

    function edit(note) {
        status.textContent = '';
        draft = {...note, id: note?.id || crypto.randomUUID()};
        if (note?.id === 'legacy') draft.replacement_id = crypto.randomUUID();
        render();
        content.querySelector('input')?.focus();
    }

    function render() {
        content.replaceChildren();
        if (!accountId) {
            content.append(node('p','Войдите в аккаунт КПК, чтобы открыть заметки.'));
        } else if (notes == null) {
            content.append(node('p','Загрузка заметок…'));
        } else if (draft && canEdit) {
            const form = node('form');
            form.className = 'pda-note-editor';
            const title = node('input');
            title.value = draft.title || '';
            title.maxLength = 80;
            title.required = true;
            const body = node('textarea');
            body.value = draft.body || '';
            body.maxLength = 10000;
            body.required = true;
            title.oninput = () => { draft.title = title.value; };
            body.oninput = () => { draft.body = body.value; };
            for (const [label, field] of [['Название заметки',title],['Текст заметки',body]]) {
                const wrapper = node('label',label);
                wrapper.append(field);
                form.append(wrapper);
            }
            const save = button('Сохранить заметку',null);
            save.type = 'submit';
            const actions = node('div');
            actions.className = 'pda-storage-actions';
            actions.append(save, button('Отмена', () => { draft = null; status.textContent = ''; render(); }));
            form.append(actions);
            form.onsubmit = event => {
                event.preventDefault();
                void submit({operation:'note_save', note_id:draft.id, replacement_id:draft.replacement_id,
                    title:title.value, body:body.value, version:draft.version});
            };
            content.append(form);
        } else {
            if (canEdit) content.append(button('Создать заметку',() => edit()));
            if (!notes.length) content.append(node('p','Заметок пока нет.'));
            for (const note of notes) {
                const file = node('details');
                file.className = 'pda-file-card';
                file.open = note.id === expanded;
                file.ontoggle = () => {
                    if (!file.isConnected) return;
                    if (file.open) expanded = note.id;
                    else if (expanded === note.id) expanded = null;
                };
                const body = node('p',note.body);
                body.className = 'pda-note-text';
                file.append(node('summary',note.title), body);
                if (canEdit) {
                    const actions = node('div');
                    actions.className = 'pda-storage-actions';
                    const remove = button('Удалить',() => {
                        remove.replaceWith(button('Подтвердить удаление',() => submit({
                            operation:'note_delete', note_id:note.id, version:note.version,
                        })));
                    });
                    actions.append(button('Редактировать',() => edit(note)),remove);
                    file.append(actions);
                }
                content.append(file);
            }
        }
    }

    return {element, show(nextAccount, nextNotes, editable) {
        const changedAccount = accountId !== nextAccount;
        if (changedAccount) {
            draft = null;
            expanded = null;
            status.textContent = '';
        }
        accountId = nextAccount;
        canEdit = editable;
        const changedNotes = JSON.stringify(notes) !== JSON.stringify(nextNotes);
        notes = nextNotes;
        if (!busy && (changedAccount || changedNotes && !draft || !content.childElementCount)) render();
    }};
}
