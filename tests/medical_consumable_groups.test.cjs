const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('app/static/js/characterSheet.js', 'utf8');
const templates = JSON.parse(fs.readFileSync('app/data/equipment_catalog.json', 'utf8')).templates
    .filter(template => template.category === 'consumable');
const load = file => import(`data:text/javascript;base64,${Buffer.from(fs.readFileSync(file, 'utf8')).toString('base64')}`);
const helpers = Promise.all([load('app/static/js/medicalConsumables.js'), load('app/static/js/effects.js')]);

test('предмет комнаты сохраняет профиль экземпляра после изменения или удаления шаблона', async () => {
    const [{medicalConsumableProfile}] = await helpers;
    const item = {templateId:1000001,templateVersion:1,subcategory:'Старая группа',
        attributes:{consumable:{direct:{pain_delta:-1},effects:[]}}};
    const edited = {subcategory:'Другая группа',attributes:{consumable:{direct:{pain_delta:-2,medical_difficulty:12}}}};
    for (const template of [edited,undefined]) {
        const profile = medicalConsumableProfile(item,template);
        assert.deepEqual(profile.direct,{pain_delta:-1});
        assert.equal(profile.section,'Старая группа');
    }
});
const extract = name => {
    const match = new RegExp(`(?:async )?function ${name}\\(`).exec(source);
    assert.ok(match, name);
    return source.slice(match.index, source.indexOf('\n}', match.index) + 2);
};
function inventory(names) {
    return names.map((name, index) => {
        const template = templates.find(template => template.name === name);
        assert.ok(template, name);
        return { rootLabel: 'Карманы', path: ['inventory', index], item: {
            id: `item-${index}`, name, templateId: index + 1, category: 'consumable', quantity: 5,
        } };
    });
}
async function setup(entries) {
    const [groupHelpers, effects] = await helpers;
    const context = vm.createContext({ ...groupHelpers,
        activeTourniquetAreas: effects.activeTourniquetAreas, bleedingIsSuppressed: effects.bleedingIsSuppressed,
        loadTemplatesForLobby: async () => entries.map(entry => ({
            ...templates.find(template => template.name === entry.item.name), id: entry.item.templateId,
        })),
        BLEEDING_STAGE_RANK: { light: 1, medium: 2, severe: 3, extreme: 4 },
        BLEEDING_STAGE_LABEL: { light: 'лёгкое', medium: 'среднее', severe: 'тяжёлое', extreme: 'крайнее' },
        getMedicalTreatmentActionPoints: (_direct, cost) => cost,
        getMedicalApplicationCostLabel: value => `${value} ОД`,
        getEffectAreaLabel: area => area, getBleedingEffectLabel: effect => effect.type,
        getInjuryEffectLabel: effect => effect.type,
        chooseConsumableApplication: () => { throw Error('Окно выбора при подборе открываться не должно'); },
    });
    for (const name of ['getInventoryItemAvailableUses', 'getBleedingInfo', 'getBleedingTreatmentOutcome',
        'resolveMedicalApplication', 'getMedicalConsumableMenuGroups']) vm.runInContext(extract(name), context);
    // Все проверяемые предметы имеют каталоговый лимит зарядов; спички здесь не используются.
    context.matchboxCapacity = () => 1;
    return patient => context.getMedicalConsumableMenuGroups(entries, patient);
}
const patient = effects => ({ health: { current: 700, max: 700, effects, zones: {
    leftArm: { current: 100, max: 100 }, rightArm: { current: 100, max: 100 },
} } });
const recommendedNames = groups => groups[0].entries.map(entry => entry.item.name);

test('перелом: шины и ампула с cure_fracture из реального каталога; без назначения обычной хирургии', async () => {
    const ampoule = templates.find(template => template.attributes?.consumable?.direct?.cure_fracture);
    assert.ok(ampoule);
    const entries = inventory(['Шина', ampoule.name, 'Бинт', 'Хирургический набор "Крест"']);
    const groups = await (await setup(entries))(patient([{ type: 'fracture', area: 'leftArm' }]));
    assert.deepEqual(recommendedNames(groups), ['Шина', ampoule.name]);
    assert.equal(groups[0].label, 'Подходит для травм');
    assert.equal(groups.slice(1).reduce((sum, group) => sum + group.entries.length, 0), entries.length);
});

test('зафиксированный перелом и неактивная травма не рекомендуют шину', async () => {
    const get = await setup(inventory(['Шина']));
    for (const effect of [{ type: 'fracture', area: 'leftArm', regular_fixation_seconds: 0 },
        { type: 'fracture', area: 'leftArm', active: false }]) {
        assert.deepEqual(recommendedNames(await get(patient([effect]))), []);
    }
});

test('незафиксированный перелом: хирургические наборы учитывают число оставшихся зарядов', async () => {
    const entries = inventory(['Хирургический набор "Крест"']);
    const get = await setup(entries);
    const target = patient([{ type: 'fracture_unfixed', area: 'leftArm' }]);
    entries[0].item.quantity = 1; entries[0].item.uses = 2;
    assert.deepEqual(recommendedNames(await get(target)), []);
    entries[0].item.uses = 3;
    assert.deepEqual(recommendedNames(await get(target)), [entries[0].item.name]);
});

test('бинт: наружное, внутреннее, закрытое кровотечение и подавление жгутом', async () => {
    const get = await setup(inventory(['Бинт']));
    assert.deepEqual(recommendedNames(await get(patient([{ type: 'bleeding_external_light', area: 'leftArm' }]))), ['Бинт']);
    for (const effects of [[{ type: 'bleeding_internal_light', area: 'torso' }],
        [{ type: 'bleeding_external_light', area: 'leftArm', closed: true }],
        [{ type: 'bleeding_external_light', area: 'leftArm' }, { type: 'tourniquet', area: 'leftArm', active: true }]]) {
        assert.deepEqual(recommendedNames(await get(patient(effects))), []);
    }
});

test('тяжёлое кровотечение: один бинт не обещает недоступное применение двух бинтов', async () => {
    const entries = inventory(['Бинт']);
    const get = await setup(entries);
    entries[0].item.quantity = 1;
    const target = patient([{ type: 'bleeding_external_severe', area: 'leftArm' }]);
    assert.deepEqual(recommendedNames(await get(target)), []);
    entries[0].item.quantity = 2;
    assert.deepEqual(recommendedNames(await get(target)), ['Бинт']);
});

test('обезболивающие с отложенным действием тоже подходят при боли', async () => {
    const get = await setup(inventory(['Анальгин (Таблетка)', 'Морфин', 'Вода']));
    const target = patient([]); target.health.painLevel = 5;
    assert.deepEqual(recommendedNames(await get(target)), ['Анальгин (Таблетка)', 'Морфин']);
    target.health.painLevel = 0;
    assert.deepEqual(recommendedNames(await get(target)), []);
});

test('Пси подбирается по пациенту; отсутствие данных не подменяется состоянием врача', async () => {
    const entries = inventory(['Стимулятор Психолог-М', 'Бинт', 'Вода']);
    const get = await setup(entries);
    const target = patient([]); target.health.psyState = 20;
    const before = JSON.stringify(target);
    assert.deepEqual(recommendedNames(await get(target)), ['Стимулятор Психолог-М']);
    assert.deepEqual(recommendedNames(await get(patient([]))), []);
    assert.deepEqual(recommendedNames(await get(null)), []);
    assert.equal(JSON.stringify(target), before);
});

test('пустые стопки и исчерпанные наборы не показываются как имеющиеся', async () => {
    const entries = inventory(['Шина', 'Хирургический набор "Крест"']);
    entries[0].item.quantity = 0;
    entries[1].item.quantity = 1; entries[1].item.uses = 0;
    const groups = await (await setup(entries))(patient([{ type: 'fracture', area: 'leftArm' }]));
    assert.equal(groups.length, 1);
    assert.deepEqual(recommendedNames(groups), []);
});

test('каталоговый профиль имеет тот же приоритет над сохранённым, что и применение', async () => {
    const entries = inventory(['Вода']);
    entries[0].item.attributes = { consumable: { direct: { psy_delta: -10 } } };
    const [helper] = await helpers;
    const profile = helper.medicalConsumableProfile(entries[0].item, {
        subcategory: 'Продукты', attributes: { consumable: { direct: { psy_delta: 0 } } },
    });
    assert.equal(profile.direct.psy_delta, 0);
    assert.equal(profile.section, 'Продукты');
});

test('стресс зависит от боя; боль и кровопотеря используют настоящие поля здоровья', async () => {
    const [helper] = await helpers;
    const entry = { medicalProfile: { direct: { stress_in_combat_delta: -3 }, effects: [{ type: 'blood_recovery', value: 1 }] } };
    const target = { health: { stress: 4, blood: 'light' } };
    assert.deepEqual(helper.medicalConsumableReasons(entry, target, true), ['Стресс', 'Кровопотеря']);
    assert.deepEqual(helper.medicalConsumableReasons(entry, target, false), ['Кровопотеря']);
});
