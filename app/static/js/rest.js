import { Server } from './api.js';
import { showNotification } from './utils.js';

let submitting = false;

function modal() {
    return document.getElementById('lobby-rest-modal');
}

function setAllCharacters(checked) {
    modal()?.querySelectorAll('input[name="lobby-rest-character"]:not(:disabled)')
        .forEach(input => { input.checked = checked; });
}

export async function openLobbyRestModal() {
    if (!window.isGM) return;
    const dialog = modal();
    const list = document.getElementById('lobby-rest-character-list');
    if (!dialog || !list) return;
    dialog.style.display = 'flex';
    list.innerHTML = '<div>Загрузка персонажей...</div>';
    try {
        const characters = (await Server.getLobbyCharacters(window.currentLobbyId)).filter(character => character.listed_for_rest);
        list.innerHTML = '';
        if (!characters.length) {
            list.textContent = 'Нет персонажей для отдыха.';
            return;
        }
        characters.forEach(character => {
            const row = document.createElement('div');
            row.className = 'lobby-rest-character';
            const participantLabel = document.createElement('label');
            participantLabel.className = 'lobby-rest-participant';
            const participant = document.createElement('input');
            participant.type = 'checkbox';
            participant.name = 'lobby-rest-character';
            participant.value = character.id;
            const active = character.world_time_active ?? character.time_active;
            participant.checked = active !== false;
            participant.disabled = active === false;
            const name = document.createElement('span');
            name.textContent = character.name || `Персонаж #${character.id}`;
            const sleepMode = character.data?.health?.combatMeta?.sleepMode || 'none';
            const sleepPlace = document.createElement('small');
            sleepPlace.textContent = ` · ${({none:'без удобств',bed:'кровать',tent:'палатка',sleeping_bag:'спальный мешок'})[sleepMode] || 'без удобств'}`;
            if (participant.disabled) sleepPlace.textContent = ' · время на паузе';
            participantLabel.append(participant, name, sleepPlace);
            row.classList.toggle('time-inactive', participant.disabled);
            row.append(participantLabel);
            list.appendChild(row);
        });
    } catch (error) {
        list.textContent = error.message || 'Не удалось загрузить персонажей';
    }
}

export function closeLobbyRestModal() {
    const dialog = modal();
    if (dialog && !submitting) dialog.style.display = 'none';
}

export async function startLobbyRest(type) {
    if (submitting || !window.isGM) return;
    const selected = [...(modal()?.querySelectorAll('input[name="lobby-rest-character"]:checked') || [])]
        .map(input => Number(input.value))
        .filter(Number.isFinite);
    if (!selected.length) {
        showNotification('Выберите хотя бы одного персонажа');
        return;
    }
    submitting = true;
    try {
        const result = await Server.startLobbyRest(window.currentLobbyId, type, selected);
        submitting = false;
        closeLobbyRestModal();
        const names = (result.characters || []).map(character => character.name).join(', ');
        showNotification(
            `${type === 'sleep' ? 'Сон завершён' : 'Отдых завершён'}: ${names}`,
            'success',
        );
    } catch (error) {
        submitting = false;
        showNotification(error.message || 'Не удалось завершить отдых');
    }
}

document.addEventListener('click', event => {
    if (event.target === modal()) closeLobbyRestModal();
});

document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && modal()?.style.display !== 'none') {
        closeLobbyRestModal();
    }
});

document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('lobby-rest-select-all')
        ?.addEventListener('click', () => setAllCharacters(true));
    document.getElementById('lobby-rest-clear')
        ?.addEventListener('click', () => setAllCharacters(false));
});
