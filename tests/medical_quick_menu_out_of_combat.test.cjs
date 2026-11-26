const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../app/static/js/locationScene.js'), 'utf8');

function functionSource(startText, endText) {
    const start = source.indexOf(startText);
    const end = source.indexOf(endText, start);
    assert.ok(start >= 0 && end > start);
    return source.slice(start, end).replace('export function ', 'function ');
}

function harness({ controlled = true, condition = 'active' } = {}) {
    const notices = [];
    const selected = [];
    const context = vm.createContext({
        combatState: null,
        findCombatCharacterByCharacterId: () => null,
        window: {},
        canControlCharacter: () => controlled,
        getLocationCharacterCondition: () => ({ state: condition }),
        getLocationCharacterById: id => ({ characterId: id, name: `Target ${id}` }),
        closeCombatMenus() {}, hideStructureInteraction() {},
        showNotification: message => notices.push(message),
    });
    vm.runInContext(`
        let pendingCombatAction = null;
        function clearPendingCombatAction() { pendingCombatAction = null; }
        ${functionSource('export function beginPendingCombatAction(', 'export function clearPendingCombatAction(')}
        ${functionSource('async function resolveCombatTargetSelection(', 'async function resolveCombatStructureSelection(')}
    `, context);
    const begin = () => context.beginPendingCombatAction({
        actorCharacterId: 1,
        actionKey: 'use_item',
        onResolve: async selection => { selected.push(selection); return true; },
    });
    return { context, begin, selected, notices };
}

test('quick medical target selection works outside combat, including the actor', async () => {
    const h = harness();
    assert.equal(h.begin(), true);
    assert.equal(await h.context.resolveCombatTargetSelection(1), true);
    assert.equal(h.selected.length, 1);
    assert.equal(h.selected[0].targetCharacterId, 1);
    assert.equal(vm.runInContext('pendingCombatAction', h.context), null);

    assert.equal(h.begin(), true);
    assert.equal(await h.context.resolveCombatTargetSelection(2), true);
    assert.equal(h.selected[1].targetCharacterId, 2);
});

test('quick medical target selection rejects uncontrolled or incapacitated actors', () => {
    assert.equal(harness({ controlled: false }).begin(), false);
    assert.equal(harness({ condition: 'dead' }).begin(), false);
});

test('starting combat cancels an unpaid out-of-combat medical selection', async () => {
    const h = harness();
    assert.equal(h.begin(), true);
    h.context.combatState = { status: 'active' };
    assert.equal(await h.context.resolveCombatTargetSelection(2), false);
    assert.equal(h.selected.length, 0);
    assert.equal(vm.runInContext('pendingCombatAction', h.context), null);
});

test('quick menu applies a blood collection kit to the doctor without requesting consent', async () => {
    const calls = [];
    const helper = functionSource(
        'async function applyQuickMedicalConsumable(',
        'export async function showMedicalConsumableMenu('
    ).replace("import('./characterSheet.js')", 'Promise.resolve(sheet)');
    const context = vm.createContext({
        sheet: { async useCharacterInventoryItem(...args) { calls.push(args); return true; } },
        canControlCharacter: () => true,
        getLocationCharacterCondition: () => ({ state: 'active' }),
        findCombatCharacterByCharacterId: () => ({ location_character_id: 10 }),
        Server: { async inspectLocationCharacter() { throw new Error('Self treatment must not inspect a patient'); } },
    });
    vm.runInContext(helper, context);
    const entry = { path: ['inventory', 'pockets', 0], item: { id: 'kit' } };
    assert.equal(await context.applyQuickMedicalConsumable(1, entry, 1), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][2].targetCharacterId, 1);
    assert.equal(calls[0][2].requestTreatmentConsent, undefined);
});

test('quick menu requests consent when treating another conscious character', async () => {
    const calls = [];
    const helper = functionSource(
        'async function applyQuickMedicalConsumable(',
        'export async function showMedicalConsumableMenu('
    ).replace("import('./characterSheet.js')", 'Promise.resolve(sheet)');
    const context = vm.createContext({
        sheet: { async useCharacterInventoryItem(...args) { calls.push(args); return true; } },
        canControlCharacter: () => true,
        getLocationCharacterCondition: () => ({ state: 'active' }),
        findCombatCharacterByCharacterId: () => ({ location_character_id: 10 }),
        window: { currentLobbyId: 8 },
        getCurrentLocationId: () => 4,
        Server: { async inspectLocationCharacter() { return { target_data: { health: {} } }; } },
        requestTreatmentConsent: async () => ({ allowed: true, requestId: 7 }),
    });
    vm.runInContext(helper, context);
    assert.equal(await context.applyQuickMedicalConsumable(1, { path: [0], item: { id: 'kit' } }, 2), true);
    assert.equal(calls[0][2].targetCharacterId, 2);
    assert.equal((await calls[0][2].requestTreatmentConsent({})).requestId, 7);
    assert.equal(calls[0][2].interactionContext.actorLocationCharacterId, 10);
});

test('quick menu closes before opening the self-treatment injury picker', () => {
    assert.match(source, /querySelector\('\.medical-target-self'\)\.onclick = async \(\) => \{\s*try \{\s*closeMedicalConsumableMenu\(\);\s*await applyQuickMedicalConsumable\(/);
});

function menuHarness({ patientAvailable = true } = {}) {
    class Element {
        constructor(tag = 'div') { this.tagName = tag; this.children = []; this.style = {}; this.open = false; }
        appendChild(child) { this.children.push(child); return child; }
        getBoundingClientRect() { return { width: 500, height: 400 }; }
    }
    const body = new Element();
    const close = new Element('button');
    const menu = new Element();
    menu.querySelector = selector => selector === '.medical-menu-body' ? body : close;
    const actor = { basic: { name: 'Врач' }, health: { psyState: 0 } };
    const patient = { basic: { name: 'Пациент' }, health: { psyState: 20 } };
    const entry = { path: ['inventory', 'pockets', 0], item: { id: 'medicine', name: 'Препарат', quantity: 1 },
        medicalProfile: { direct: {} } };
    const inspections = [], selections = [], applications = [];
    const context = vm.createContext({
        medicalConsumableMenu: menu, medicalConsumableMenuState: null, pendingStructureAction: null,
        ensureMedicalConsumableMenu() {}, window: { currentLobbyId: 1, innerWidth: 1440, innerHeight: 900 },
        Server: { getCharacter: async () => ({ data: actor }), getLocationCombatState: async () => ({ status: 'active' }),
            inspectLocationCharacter: async (...args) => { inspections.push(args);
                if (!patientAvailable) throw Error('Нет доступа к пациенту');
                return { target_data: patient };
            } },
        sheet: { getMedicalConsumableMenuGroups: async (_entries, selectedPatient) => {
            selections.push(selectedPatient);
            return [{ label: 'Подходит для травм', recommended: true, entries: selectedPatient?.health?.psyState ? [entry] : [] },
                { label: 'Стимуляторы', entries: [entry] }];
        } },
        getCurrentLocationId: () => 2, combatState: { status: 'active' }, setCombatState() {},
        findCombatCharacterByCharacterId: () => ({ location_character_id: 10 }),
        getMedicalConsumableEntries: () => [entry], escapeHtml: text => String(text),
        addBleedingPressureChoices() {}, document: { createElement: tag => new Element(tag) },
        closeMedicalConsumableMenu() {},
        applyQuickMedicalConsumable: async (...args) => applications.push(args),
        showNotification: message => { throw Error(message); },
    });
    const code = functionSource('export async function showMedicalConsumableMenu(', 'function closeNarrativeActionModal(')
        .replace('export async function ', 'async function ')
        .replace("import('./characterSheet.js')", 'Promise.resolve(sheet)');
    vm.runInContext(code, context);
    return { context, body, menu, actor, patient, inspections, selections, applications };
}

test('окно медицины: все категории изначально закрыты; рекомендации для выбранного пациента', async () => {
    const h = menuHarness();
    await h.context.showMedicalConsumableMenu(1, 2, 10);
    assert.equal(h.selections[0], h.patient);
    assert.deepEqual(h.inspections[0], [1, 2, 2, 10]);
    assert.equal(h.body.children.length, 2);
    assert.ok(h.body.children.every(section => section.tagName === 'details' && section.open === false));
    assert.match(h.body.children[0].children[0].textContent, /^Подходит для травм · 1$/);
    const row = h.body.children[0].children[1].children[0];
    await row.onclick({ stopPropagation() {} });
    assert.equal(h.applications[0][2], 2);
    assert.deepEqual(Array.from(h.applications[0][1].path), ['inventory', 'pockets', 0]);
});

test('окно для себя не осматривает другого персонажа', async () => {
    const h = menuHarness();
    await h.context.showMedicalConsumableMenu(1);
    assert.equal(h.selections[0], h.actor);
    assert.equal(h.inspections.length, 0);
    assert.match(h.body.children[0].children[0].textContent, /· 0$/);
});

test('ошибка осмотра пациента оставляет обычные категории, не подбирая препараты по врачу', async () => {
    const h = menuHarness({ patientAvailable: false });
    await h.context.showMedicalConsumableMenu(1, 2, 10);
    assert.equal(h.selections[0], null);
    assert.equal(h.body.children[1].children[1].children.length, 1);
    assert.match(h.body.children[0].children[1].children[0].textContent, /Не удалось получить состояние пациента/);
});
