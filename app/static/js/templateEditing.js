import {itemTooltipModel} from './itemPresentation.js';
import {percentFieldLabel, toPercentInput, fromPercentInput} from './itemFieldUnits.js';
import {renderArtifactPropertyEditor} from './artifactTemplateEditor.js';

export const templateCategories = {
    weapon:'Оружие', melee_weapon:'Ближний бой', armor:'Броня', helmet:'Шлемы',
    gas_mask:'Противогазы', backpack:'Рюкзаки', vest:'Разгрузки', weapon_module:'Оружейные модули',
    magazine:'Магазины', ammo:'Патроны', consumable:'Расходники', crafting_material:'Материалы',
    artifact:'Артефакты', armor_plate:'Бронеплиты', belt:'Пояса', container:'Контейнеры',
    detector:'Детекторы', device:'Приборы', exoskeleton_module:'Модули экзоскелета',
    gas_mask_module:'Фильтры противогазов', glasses:'Очки', gloves:'Перчатки',
    grenade:'Гранаты', headphones:'Наушники',
    jewelry:'Бижутерия', mask:'Маски', misc:'Прочие предметы',
    pouch:'Подсумки', tool:'Инструменты',
};

export function canCreateRoomTemplate(category) {
    return Object.hasOwn(templateCategories, category) && !['belt', 'exoskeleton_module'].includes(category);
}

export function templatePurchaseCategories(category) {
    const tiers = (label, levels = ['1', '2', '3', 'Н']) => levels.map(level => [level, `${label} ${level}`]);
    if (['weapon', 'melee_weapon', 'grenade', 'weapon_module'].includes(category)) return tiers('Оружие');
    if (['armor', 'armor_plate', 'helmet', 'gas_mask', 'gas_mask_module', 'mask'].includes(category)) {
        return [...tiers('Броня'), ...(category === 'armor' ? [['Экзоскелет', 'Экзоскелет']] : [])];
    }
    if (category === 'consumable') return [...tiers('Медикаменты'), ['Еда', 'Еда'], ['Прочее', 'Прочее']];
    if (category === 'ammo') return tiers('Патроны', ['1', '2', '3']);
    if (category === 'misc') return [['Прочее', 'Прочее'], ['Части мутантов', 'Части мутантов']];
    const label = { food: 'Еда', artifact: 'Артефакты', mutant_part: 'Части мутантов' }[category] || 'Прочее';
    return [[label, label]];
}

export function fillTemplateChoice(select, choices, current, placeholder = 'Не указано', normalize = String) {
    const value = String(current ?? '');
    select.replaceChildren(new Option(placeholder, ''), ...choices.map(([key, label]) => new Option(label, key)));
    select.value = choices.find(([key]) => normalize(key) === normalize(value))?.[0] ?? '';
}

export function fillTemplatePurchaseClass(select, choices, current) {
    const fixed = choices.length === 1;
    if (fixed) {
        const [value, label] = choices[0];
        select.replaceChildren(new Option(label, value));
        select.value = value;
    } else {
        fillTemplateChoice(select, choices, current);
    }
    const label = select.closest('label');
    if (label) label.hidden = fixed;
}

export function templateCaliberChoices(ammunition, weapons, normalize) {
    const choices = new Map();
    for (const item of [...ammunition, ...weapons]) {
        const value = String(item.attributes?.caliber || '').trim();
        if (!value || /^одноразовый$/iu.test(value)) continue;
        const key = normalize(value);
        if (!key) continue;
        if (!choices.has(key)) choices.set(key, value);
    }
    return [...choices.values()]
        .sort((a, b) => a.localeCompare(b, 'ru', {numeric:true}))
        .map(value => [value, value]);
}

export function compatibleWeaponGroups(weapons, selected = []) {
    const remaining = new Set(selected.map(String));
    const groups = new Map(), seen = new Set();
    for (const weapon of weapons) {
        const id = String(weapon.id);
        if (seen.has(id)) continue;
        seen.add(id);
        const group = String(weapon.subcategory || '').trim() || 'Без вида оружия';
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push({id, name:weapon.name, selected:remaining.delete(id)});
    }
    const result = [...groups].sort(([a], [b]) => a.localeCompare(b, 'ru'));
    for (const [, rows] of result) rows.sort((a, b) => a.name.localeCompare(b.name, 'ru', {numeric:true}));
    if (remaining.size) result.push(['Ранее выбранные модели', [...remaining].map(id => ({
        id, name:`Оружие №${id} недоступно в каталоге`, selected:true,
    }))]);
    return result;
}

export function renderCompatibleWeaponChoices(container, weapons, selected) {
    container.replaceChildren(...compatibleWeaponGroups(weapons, selected).map(([title, rows]) => {
        const group = element('details'), summary = element('summary');
        const update = () => {
            const count = group.querySelectorAll('input:checked').length;
            summary.textContent = count ? `${title} · выбрано ${count}` : title;
        };
        group.append(summary);
        for (const row of rows) {
            const label = element('label'), input = element('input');
            input.type = 'checkbox';
            input.value = row.id;
            input.checked = row.selected;
            label.append(input, document.createTextNode(row.name));
            group.append(label);
        }
        group.open = rows.some(row => row.selected);
        group.addEventListener('change', update);
        update();
        return group;
    }));
}

export function applyMagazineWeaponChoices(attributes, weapons) {
    attributes.compatible_weapons = weapons;
    delete attributes.compatible_weapon_names;
    delete attributes.compatible_weapons_restricted;
}

export function renderAmmoTemplateVariants(container, options, selected) {
    const chosen = new Set(selected);
    container.replaceChildren(...options.map(([value,label]) => {
        const row = element('label'), checkbox = element('input');
        checkbox.type = 'checkbox';
        checkbox.value = value;
        checkbox.checked = chosen.has(value);
        row.append(checkbox,document.createTextNode(label));
        return row;
    }));
}

export function applyAmmoTemplateVariants(attributes, variants) {
    attributes.ammo_variants = variants;
    attributes.ammo_variant = null;
    delete attributes.ammo_kind;
    delete attributes.special_version;
}

export const helmetTemplateKinds = [
    ['headwear', 'Головные уборы'], ['open', 'Шлемы без забрала'],
    ['visor', 'Шлемы с забралом'], ['gas_mask', 'Шлемы-противогазы'],
];

export function helmetTemplateKind(template) {
    const attrs = template?.attributes || {};
    if (helmetTemplateKinds.some(([key]) => key === attrs.helmet_kind)) return attrs.helmet_kind;
    if (attrs.soft_headwear || attrs.modification_category === 'Ушанка'
        || /^ушанка$/iu.test(attrs.catalog_name || template?.name || '')) return 'headwear';
    if (attrs.requires_filter || attrs.is_helmet_gas_mask || attrs.modification_category === 'Шлема-противогазы'
        || Array.isArray(attrs.slots) && attrs.slots.some(slot => slot?.type === 'filter')) return 'gas_mask';
    if (/^(?:шлем\s+)?(?:витязь\s*4в76|ударник(?:-м)?|первопроходец)$/iu.test(template?.name || '')) return 'open';
    return attrs.integrated_visor || attrs.modification_category === 'Шлема с забралом' ? 'visor' : 'open';
}

export function applyHelmetTemplateKind(template, kind) {
    const attrs = template.attributes;
    const mask = kind === 'gas_mask', face = mask || kind === 'visor';
    const ushanka = kind === 'headwear' && (attrs.appearance_model === 'headwear_ushanka'
        || [attrs.catalog_name, template.name].some(name => /^ушанка$/iu.test(String(name || '').trim())));
    attrs.helmet_kind = kind;
    attrs.soft_headwear = kind === 'headwear';
    attrs.integrated_visor = face;
    attrs.requires_filter = mask;
    attrs.is_helmet_gas_mask = mask;
    attrs.modification_category = {headwear:ushanka ? 'Ушанка' : null,open:'Шлема без забрала',
        visor:'Шлема с забралом',gas_mask:'Шлема-противогазы'}[kind];
    attrs.slots = (Array.isArray(attrs.slots) ? attrs.slots : []).filter(slot => slot && !['nvg','filter'].includes(slot.type));
    if (mask) attrs.slots.push({type:'filter',label:'Фильтр',maxItems:1});
    attrs.protection_zones = (Array.isArray(attrs.protection_zones) ? attrs.protection_zones : []).filter(zone => zone !== 'face');
    if (face) attrs.protection_zones.push('face');
}

export function templateSubcategoryChoices(category, templates) {
    const kinds = new Set(templates.filter(item => category !== 'weapon' || item.source === 'global')
        .map(item => item.subcategory).filter(Boolean));
    return [...kinds].map(kind => [kind,kind]);
}

const meleeAttackKinds = ['Режущий','Колющий','Рубящий','Дробящий','Вспарывающий','Круговой'];
const meleeWeightClasses = [['Легкое','Лёгкое'],['Тяжелое','Тяжёлое'],['Очень тяжелое','Очень тяжёлое']];
const meleeBleeding = [['Нет','Нет'],['Легкое','Лёгкое'],['Среднее','Среднее'],
    ['Сильное','Сильное'],['Экстремальное','Экстремальное']];
const pouchCategories = [['med','Медикаменты'],['magazine','Магазины'],['ammo','Патроны'],
    ['grenade','Гранаты'],['armor_plate','Бронеплиты']];
const caseCategories = [...pouchCategories.filter(([key]) => key !== 'armor_plate'),
    ['weapon','Огнестрельное оружие'],['melee_weapon','Оружие ближнего боя']];
const containerKinds = [['case','Кейс для вещей'],['equipped','Контейнер для ношения артефакта на броне'],
    ['storage','Контейнер для хранения артефакта']];
const jewelrySlots = [['ring','Кольцо'],['necklace','Ожерелье или амулет'],
    ['earrings','Серьги'],['bracelet','Браслет']];
const repairKinds = [['weapon','Ремонт оружия'],['armor','Восстановление стадий брони'],
    ['armor_current_stage','Ремонт текущей стадии брони'],['restore_tool','Восстановление ремонтного набора']];
const repairParameters = {
    duration_minutes:repairKinds.map(([key])=>key),
    engineering_min:['weapon','armor','armor_current_stage'],
    repair_amount:['weapon'],
    minimum_durability:['weapon'],
    repair_stages:['armor'],
    restore_fraction:['restore_tool'],
    consumed_on_use:['weapon','armor','armor_current_stage'],
    max_item_class:['weapon','armor','armor_current_stage'],
    maximum_damage_stage:['armor','armor_current_stage'],
};
const grenadeStats = {
    radius:['Радиус действия, м',0,1_000_000],
    fragment:['Урон осколков',0,1_000_000],
    penetration:['Бронепробитие осколков, %',0,100],
    blast_base:['Урон волны в центре',0,1_000_000],
    blast_falloff:['Потеря урона волны за метр',0,1_000_000],
    duration_rounds:['Длительность эффекта, раундов',1,1_000_000,1],
};

const fields = {
    damage:'Урон', accuracy:'Точность', armor_piercing:'Бронепробитие, %', penetration:'Бронепробитие, %',
    bleeding:'Кровотечение', range:'Дальность, м', effective_range:'Эффективная дальность, м',
    max_durability:'Максимальная прочность', durability:'Прочность', capacity:'Вместимость',
    max_uses:'Количество использований', uses:'Количество использований',
    power:'Заряд, %', charge_percent:'Заряд, %', charge_days:'Запас батареи, суток',
    battery_duration_seconds:'Работа от батареи, секунд', filter_charges:'Заряд фильтра',
    bonus:'Снижение СЛ обнаружения аномалии', avoidance_chance:'Шанс избежать аномалии в показаниях КПК, %',
    accuracy_penalty:'Штраф точности', awareness_penalty:'Штраф Внимательности',
    awareness_bonus:'Бонус Внимательности на слух', charisma_bonus:'Бонус Харизмы',
    ergonomics_penalty:'Штраф эргономики', movement_penalty:'Штраф перемещения',
    noise_absorption:'Поглощение шума', deafening_coef:'Коэффициент контузии',
    flash_protection:'Коэффициент ослепления', eye_physical_protection:'Защита глаз, %',
    anomaly_protection_bonus:'Защита от аномалий', craft_difficulty_modifier:'Поправка сложности создания',
    patient_infection_multiplier:'Коэффициент заражения пациента',
    melee_strength_learning_multiplier:'Коэффициент обучения Силе в ближнем бою',
    sterile_duration_seconds:'Стерильность, секунд',
    mount_volume:'Место на разгрузке', external_volume:'Внешний объём', access_action_points:'Доступ, ОД',
    radiation_limit:'Экранирование радиации артефакта', radiation:'Радиация',
    radius:'Радиус, м', radius_growth:'Рост радиуса, м', duration:'Длительность, ходов',
    activation_time:'Задержка срабатывания, ходов', fire_duration:'Горение, ходов',
    blindness:'Ослепление', noise:'Шум', caliber:'Калибр', material:'Материал',
    positive_effect:'Положительное свойство', negative_effect:'Отрицательное свойство',
    special_property:'Особое свойство', effect:'Действие', hourly_rent:'Аренда за час, ₽',
    total_capacity:'Вместимость разгрузки', weight_reduction:'Снижение штрафа нагрузки',
    limit:'Вместимость рюкзака', fuel:'Топливо', reading_seconds:'Чтение, секунд',
    skill_level_limit:'Предельный уровень навыка', scouting_bonus:'Бонус разведки',
    salvage_bonus:'Бонус разбора', training_extra_xp:'Дополнительный опыт обучения',
    electrical_anomaly_immune:'Защита от электрических аномалий', immune_to_electric:'Защита от электричества',
    night_vision:'Ночное зрение', rechargeable_battery:'Аккумуляторная батарея',
    radiation_shielded:'Радиационное экранирование', anomaly_protected:'Защита от аномалий',
    incompatible_with_visor:'Несовместимо с забралом', incompatible_with_gasmask:'Несовместимо с противогазом',
};
const extras = {
    melee_weapon:['damage','accuracy','armor_piercing','max_durability'],
    tool:['max_uses'], pouch:['capacity','mount_volume'], detector:['bonus','avoidance_chance'],
    glasses:['eye_physical_protection','flash_protection'], headphones:['awareness_bonus','deafening_coef'],
};

// Пустые предметы используют только уже поддержанные движком типы свойств.
export function blankTemplate(category) {
    if (!canCreateRoomTemplate(category)) throw Error('Для этой категории используйте готовые предметы каталога');
    const attributes = {
        melee_weapon:{damage:40,accuracy:0,armor_piercing:0,max_durability:100,
            weight_class:'Легкое',bleeding:'Нет',allowed_attacks:['Колющий']},
        artifact:{artifact_class:'trash',artifact_properties:{positive:[],negative:[]}},
        armor_plate:{slot_type:'armor_plate',material:'Плита',max_durability:10,protection:{physical:0}},
        container:{artifact_container_kind:'equipped',radiation_limit:1,capacity:0},
        detector:{avoidance_chance:0}, device:{device_kind:'dosimeter',power:100,battery_duration_seconds:604800},
        gas_mask_module:{slot_type:'filter',filter_charges:20,max_durability:20,durability:20},
        glasses:{charisma_bonus:0,eye_physical_protection:0,flash_protection:1},
        gloves:{charisma_bonus:0},
        grenade:{explosive_key:'rgd5'},
        headphones:{awareness_bonus:0,deafening_coef:1,noise_absorption:0},
        jewelry:{slot_type:'ring',charisma_bonus:0,unique_per_type:true},
        mask:{catalog_name:'Балаклава',armor_type:'Текстиль',material:'Текстиль',max_durability:1,
            charisma_bonus:0,accuracy_penalty:0,ergonomics_penalty:0,
            protection:{physical:0,chemical:0,thermal:0,electric:0,radiation:0},protection_zones:['face']},
        misc:{}, pouch:{capacity:1,mount_volume:1,allowed_categories:[]},
        tool:{max_uses:0},crafting_material:{craft_material:true,consumed_on_use:true},
    }[category];
    if (!attributes) throw Error('Для этой категории используйте специальный конструктор');
    return {name:'',category,subcategory:null,description:'',price:0,weight:0,volume:0,
        compatible_ids:[],attributes:structuredClone(attributes)};
}

export function finalizeTemplateProperties(payload) {
    const result=structuredClone(payload), attrs=result.attributes;
    if(result.subcategory==='')result.subcategory=null;
    if(result.item_class==='')result.item_class=null;
    if(result.category==='ammo' && Object.hasOwn(result,'item_class'))attrs.purchase_category=result.item_class || '';
    if(result.category==='helmet' && attrs.helmet_kind)applyHelmetTemplateKind(result,attrs.helmet_kind);
    if(result.category==='jewelry')result.subcategory=attrs.jewelry_kind=attrs.slot_type;
    if(result.category==='armor_plate'){
        if(attrs.material)result.subcategory=attrs.material;
        if(Object.hasOwn(attrs,'max_durability'))attrs.durability=attrs.max_durability;
    }
    if(result.category==='mask'&&attrs.material)result.subcategory=attrs.material;
    if(result.category==='container'){
        if(['equipped','storage'].includes(attrs.artifact_container_kind)){
            const worn=attrs.artifact_container_kind==='equipped';
            result.subcategory=worn?'Использование':'Хранение';
            for(const key of ['capacity','allowed_categories','access_action_points','radiation_shielded','anomaly_protected'])delete attrs[key];
        }else{
            result.subcategory='Кейсы';
            delete attrs.artifact_container_kind;
            delete attrs.radiation_limit;
        }
    }
    if(result.category==='pouch'){
        const original=Array.isArray(attrs.slots)?attrs.slots:[];
        const slots=original.filter(slot=>slot?.type!=='armor_plate');
        if(attrs.allowed_categories?.includes('armor_plate'))slots.push(original.find(slot=>slot?.type==='armor_plate')
            || {type:'armor_plate',label:'Бронеплита',maxItems:1});
        if(slots.length)attrs.slots=slots;
        else delete attrs.slots;
    }
    if(!attrs.appearance_model)delete attrs.appearance_model;
    if(result.category==='gas_mask_module' && attrs.slot_type==='filter') {
        result.subcategory='filter';
        attrs.durability=attrs.max_durability=attrs.filter_charges;
        if(attrs.consumable?.direct)attrs.consumable.direct.filter_charges=attrs.filter_charges;
    }
    if(result.category==='exoskeleton_module')attrs.remaining_days=attrs.charge_days;
    if(result.category==='device' && ['timer','remote_detonator'].includes(attrs.device_kind)){
        result.subcategory='Электроника';
        delete attrs.power;
        delete attrs.battery_duration_seconds;
    }
    if(result.category==='device' && attrs.device_kind==='dosimeter')result.subcategory='Детекторы';
    if(result.category==='grenade'){
        for(const key of ['radius','duration','range','radius_growth','fire_duration','blindness','activation_time']){
            if(attrs.explosive_key)delete attrs[key];
        }
        if(result.subcategory==='Ручные')delete attrs.caliber;
        if(attrs.effective_range==null)delete attrs.effective_range;
        if(attrs.noise==null)delete attrs.noise;
    }
    if(result.category==='gloves'){
        if(!attrs.sterile_duration_seconds){
            delete attrs.sterile_duration_seconds;
            delete attrs.patient_infection_multiplier;
        }
        if(!attrs.unarmed_damage_factor){
            delete attrs.unarmed_damage_factor;
            delete attrs.unarmed_damage_minimum;
        }
    }
    if(result.category==='tool'){
        if(!attrs.repair_profile?.kind)delete attrs.repair_profile;
        else {
            const profile=attrs.repair_profile;
            for(const [key,kinds] of Object.entries(repairParameters)){
                if(!kinds.includes(profile.kind)||profile[key]==null)delete profile[key];
            }
            if(profile.kind!=='weapon')delete profile.can_lubricate_prostheses;
        }
        if(Object.hasOwn(attrs,'max_uses')){
            if(attrs.repair_profile || attrs.max_uses>0)attrs.uses=attrs.max_uses;
            else {
                delete attrs.max_uses;
                delete attrs.uses;
            }
        }
    }
    return result;
}

export function templateEditPayload(original, edited, {preservePrice=false}={}) {
    const payload = {};
    for (const key of ['name','category','subcategory','item_class','description','price','weight','volume','compatible_ids']) {
        if (Object.hasOwn(original || {}, key)) payload[key] = structuredClone(original[key]);
        if (Object.hasOwn(edited, key)) payload[key] = structuredClone(edited[key]);
    }
    if (original) {
        if (!Object.hasOwn(edited,'description')) payload.description = original.description ?? '';
        if (preservePrice) payload.price = original.price ?? 0;
        if (edited.subcategory == null) payload.subcategory = original.subcategory ?? null;
    }
    payload.attributes = {...structuredClone(original?.attributes || {}), ...structuredClone(edited.attributes || {})};
    if (payload.compatible_ids == null) payload.compatible_ids = [];
    for (const key of ['protection','modifiers']) {
        if (edited.attributes?.[key] && !Array.isArray(edited.attributes[key])) {
            payload.attributes[key] = {...original?.attributes?.[key], ...edited.attributes[key]};
        }
    }
    return payload;
}

function element(tag, text, className) {
    const node=document.createElement(tag);
    if(text!=null)node.textContent=text;
    if(className)node.className=className;
    return node;
}

export function confirmTemplateDeletion(name) {
    return new Promise(resolve=>{
        const modal=element('div',null,'modal');modal.id='template-delete-modal';
        modal.style.display='flex';modal.style.zIndex='1400';
        const content=element('div',null,'modal-content');content.style.maxWidth='560px';
        content.append(element('h3','Удалить шаблон из каталога?'),element('strong',name),
            element('p','Новые вещи по этому шаблону выдавать будет нельзя. Уже выданные вещи, их состояние и сохранённые правила останутся у персонажей.'));
        const actions=element('div',null,'form-actions');
        const cancel=element('button','Отмена','btn btn-secondary'),confirm=element('button','Удалить шаблон','btn btn-danger');
        cancel.type=confirm.type='button';
        const finish=value=>{document.removeEventListener('keydown',escape);modal.remove();resolve(value);};
        const escape=event=>{if(event.key==='Escape')finish(false);};
        cancel.onclick=()=>finish(false);confirm.onclick=()=>finish(true);
        actions.append(cancel,confirm);content.append(actions);modal.append(content);document.body.append(modal);
        document.addEventListener('keydown',escape);cancel.focus();
    });
}

// Расширяет существующий менеджер для категорий без отдельной формы.
// Массивы слотов, совместимости и специальные правила копируются целиком.
export function appendTemplateModelChoice(parent, category, source, getModelOptions, {createEmpty=false,onChange=()=>{}}={}) {
    const slotType=category==='jewelry'?jewelrySlot(source):source?.attributes?.slot_type;
    const options=getModelOptions?.(category,slotType)||[];
    if(!options.length)return null;
    const box=element('fieldset'),label=element('label','Модель на персонаже','form-group');
    box.dataset.templateModelChoice='';
    const select=element('select',null,'form-control');select.dataset.templateModel='';
    select.setAttribute('aria-label','Модель на персонаже');
    const fill=(choices,value)=>{
        select.replaceChildren();
        if(!createEmpty)select.append(new Option('По исходному предмету',''));
        for(const option of choices)select.append(new Option(option.label,option.value));
        select.value=choices.some(option=>option.value===value)?value:createEmpty?choices[0].value:'';
    };
    const defaultModel=category==='pouch'&&createEmpty?'pouch_utility':undefined;
    fill(options,source?.attributes?.appearance_model||defaultModel);
    label.append(select);box.append(label,element('p','Меняет только внешний вид на персонаже. Защита, свойства и совместимость задаются отдельно.'));
    parent.append(box);select.onchange=onChange;
    return {select,refresh(slotType){const choices=getModelOptions(category,slotType);fill(choices,choices[0]?.value);}};
}

function jewelrySlot(source){
    const slot=source?.attributes?.slot_type || source?.attributes?.jewelry_kind || source?.subcategory;
    if(slot==='amulet')return 'necklace';
    return jewelrySlots.some(([key])=>key===slot)?slot:'ring';
}

export function openTemplatePropertiesEditor({category, templates=[], template=null, createEmpty=false,
    getModelOptions, caliberChoices=[], normalizeCaliber=String, compatibleWeapons=null, ammoChoices=null, artifactEditor=null,
    grenadeEditor=[], onSave}) {
    if (!template && !canCreateRoomTemplate(category)) throw Error('Для этой категории используйте готовые предметы каталога');
    document.getElementById('template-properties-modal')?.remove();
    const modal=element('div',null,'modal');modal.id='template-properties-modal';modal.style.display='flex';
    modal.style.zIndex='1400';
    const content=element('div',null,'modal-content equipment-template-dialog');
    const form=element('form',null,'template-editor-form');form.noValidate=true;
    const header=element('header',null,'template-editor-header');
    header.append(element('h3',`${template?'Изменить шаблон':createEmpty?'Создать шаблон':'Создать на основе предмета'} · ${templateCategories[category]}`));
    if(template)header.append(element('p','Изменения применятся к новым экземплярам в этой комнате.'));
    form.append(header);
    const body=element('div',null,'template-properties-fields'), preview=element('section',null,'template-properties-preview'),
        error=element('p',null,'error');error.setAttribute('role','alert');
    const purchaseClasses=templatePurchaseCategories(category);
    let source=template || (createEmpty?blankTemplate(category):null), controls=[], modelChoice;
    const addField=(parent,label,value,key,type=null,percentage=false)=>{
        const original=value;
        if(percentage)value=toPercentInput(value);
        const row=element('label',label,'form-group');row.style.display='block';
        const input=element(type==='textarea'?'textarea':'input',null,'form-control');
        if(type!=='textarea')input.type=type || (typeof value==='number'?'number':'text');
        if(input.type==='number')input.step='any';
        if(input.type==='checkbox')input.checked=Boolean(value);else input.value=value??'';
        input.setAttribute('aria-label',label);row.append(input);parent.append(row);
        controls.push({key,input,number:input.type==='number',boolean:input.type==='checkbox',percentage,original});
        input.oninput=renderPreview;return input;
    };
    const addSelect=(label, key, choices, value, normalize, parent=body, placeholder)=>{
        const row=element('label',label,'form-group'),select=element('select',null,'form-control');
        fillTemplateChoice(select,choices,value,placeholder,normalize);
        select.setAttribute('aria-label',label);
        row.append(select);parent.append(row);
        controls.push({key,input:select});select.onchange=renderPreview;
        return select;
    };
    const addNumber=(parent,label,value,key,{min,max,step='any',percentage=false}={})=>{
        const field=addField(parent,label,value,key,'number',percentage);
        if(min!=null)field.min=min;
        if(max!=null)field.max=max;
        field.step=step;
        return field;
    };
    const addChecks=(parent,title,key,choices,selected,note)=>{
        const section=element('fieldset',null,'template-ammo-variants');
        section.append(element('legend',title));
        if(note)section.append(element('small',note));
        const options=element('div');
        renderAmmoTemplateVariants(options,choices,selected || []);
        options.onchange=renderPreview;
        section.append(options);
        parent.append(section);
        controls.push({key,readValue:()=>[...options.querySelectorAll('input:checked')].map(input=>input.value)});
    };
    const showInputs=(section,shown)=>{
        section.hidden=!shown;
        for(const input of section.querySelectorAll('input,select'))input.disabled=!shown;
    };
    let weaponChoices, variantChoices, meleeChoices, readArtifactRules;
    const read=()=>{
        const result=templateEditPayload(source,{});
        // Название копии не должно менять распознавание исходной игровой модели.
        if (!template && !createEmpty && !result.attributes.catalog_name) result.attributes.catalog_name=source.name;
        result.category=category;
        for(const {key,input,number,boolean,percentage,original,readValue} of controls){
            if(input?.disabled)continue;
            let value=readValue?readValue():boolean?input.checked:number?Number(input.value):input.value.trim();
            if(number && (!input.value.trim() || !Number.isFinite(value) || !input.checkValidity())){
                throw Error(`Проверьте поле «${input.getAttribute('aria-label')}»`);
            }
            if(percentage)value=fromPercentInput(value,original);
            let target=result;
            for(const segment of key.slice(0,-1))target=target[segment] ||= {};
            target[key.at(-1)]=value;
        }
        if(category==='artifact'){
            if(!result.attributes.anomaly_type || !result.attributes.artifact_class){
                throw Error('Выберите вид аномалий и класс редкости');
            }
            result.item_class=result.attributes.artifact_class;
            if(readArtifactRules)Object.assign(result.attributes,readArtifactRules());
        }else if(purchaseClasses.length===1)result.item_class=purchaseClasses[0][0];
        if(modelChoice)result.attributes.appearance_model=modelChoice.select.value;
        if(weaponChoices)applyMagazineWeaponChoices(result.attributes,[...weaponChoices.querySelectorAll('input:checked')]
            .map(input=>Number(input.value)));
        if(variantChoices)applyAmmoTemplateVariants(result.attributes,[...variantChoices.querySelectorAll('input:checked')].map(input=>input.value));
        if(meleeChoices){
            result.attributes.allowed_attacks=[...meleeChoices.querySelectorAll('input:checked')].map(input=>input.value);
            if(!result.attributes.allowed_attacks.length)throw Error('Выберите хотя бы один вид атаки');
            if(!result.attributes.bleeding || !result.attributes.weight_class)throw Error('Выберите класс веса и кровотечение');
        }
        if(!result.name?.trim())throw Error('Введите название');
        if([result.price,result.weight,result.volume].some(value=>value<0))throw Error('Цена, вес и объём не могут быть отрицательными');
        if(!Number.isSafeInteger(result.price))throw Error('Укажите цену целым числом рублей');
        return finalizeTemplateProperties(result);
    };
    function renderPreview(){
        error.textContent='';
        preview.replaceChildren(element('h4','Карточка предмета'));
        try{const view=itemTooltipModel(read());preview.append(element('strong',view.name));
            for(const text of new Set([...view.metrics,...view.rules]))preview.append(element('div',text));}
        catch(problem){preview.append(element('p',problem.message,'template-empty'));}
    }
    const render=()=>{
        body.replaceChildren();controls=[];
        weaponChoices=null;
        variantChoices=null;
        meleeChoices=null;
        readArtifactRules=null;
        body.append(element('h4','Основное','template-editor-section'));
        addField(body,'Название',template||createEmpty?source.name:`${source.name} · копия`,['name']);
        addField(body,'Описание',source.description || '',['description'],'textarea');
        modelChoice=appendTemplateModelChoice(body,category,source,getModelOptions,{createEmpty,onChange:renderPreview});
        if(category==='helmet'){
            addSelect('Тип головного убора',['attributes','helmet_kind'],helmetTemplateKinds,helmetTemplateKind(source));
        } else if(!['jewelry','ammo','magazine','weapon_module','artifact','armor_plate','container','grenade','device','gas_mask_module','mask'].includes(category)
            && !(createEmpty&&category==='misc')){
            const kinds=templateSubcategoryChoices(category,templates);
            if(kinds.length)addSelect(category==='weapon'?'Вид оружия':'Разновидность предмета',['subcategory'],kinds,source.subcategory);
        }
        if(category!=='artifact' && purchaseClasses.length>1){
            addSelect('Категория покупки',['item_class'],purchaseClasses,
                source.item_class || (category==='ammo' ? source.attributes?.purchase_category : ''));
        }
        for(const [key,label] of [['price','Цена, ₽'],['weight','Вес, кг'],['volume','Объём']])addField(body,label,source[key]??0,[key]);
        const attrs=source.attributes||{};
        if(['artifact','melee_weapon','ammo','magazine'].includes(category)||Object.keys(attrs).some(key=>key in fields)){
            body.append(element('h4','Игровые свойства','template-editor-section'));
        }
        if(Object.keys(attrs).some(key=>/multiplier|coef|flash_protection/.test(key)))body.append(element('p','100% от обычного — без изменения; 50% — вдвое меньше; 200% — вдвое больше.'));
        for(const key of new Set([...Object.keys(attrs),...(extras[category]||[])])){
            if(!fields[key])continue;
            if(category==='artifact' && ['positive_effect','negative_effect','special_property'].includes(key))continue;
            if(category==='ammo'&&key==='activation_time')continue;
            if(category==='melee_weapon'&&key==='bleeding')continue;
            if(category==='armor_plate'&&['material','durability'].includes(key))continue;
            if(category==='mask'&&key==='material')continue;
            if(category==='container'&&['capacity','radiation_limit','access_action_points','radiation_shielded','anomaly_protected'].includes(key))continue;
            if(category==='detector'&&key==='electrical_anomaly_immune'&&!['artifact','radio'].includes(attrs.type))continue;
            if(category==='glasses'&&['eye_physical_protection','incompatible_with_visor','incompatible_with_gasmask'].includes(key))continue;
            if(category==='gloves'&&['patient_infection_multiplier','sterile_duration_seconds','craft_difficulty_modifier','anomaly_protection_bonus'].includes(key))continue;
            if(category==='grenade'&&['radius','duration','range','effective_range','caliber','noise','activation_time',
                'radius_growth','fire_duration','blindness'].includes(key))continue;
            if(category==='device'&&attrs.device_kind==='dosimeter'&&['power','battery_duration_seconds'].includes(key))continue;
            if(category==='tool'&&['uses','max_uses'].includes(key))continue;
            if(category==='gas_mask_module'&&attrs.slot_type==='filter'&&['durability','max_durability'].includes(key))continue;
            const value=attrs[key]??(category==='tool'&&key==='max_uses'?attrs.uses??0:['positive_effect','negative_effect'].includes(key)?'':0);
            if(key==='caliber' && ['weapon','magazine','weapon_module'].includes(category)){
                addSelect('Калибр',['attributes',key],caliberChoices,value,normalizeCaliber);
            } else if(value!=null&&typeof value!=='object')addField(body,percentFieldLabel(key)||fields[key],value,['attributes',key],typeof value==='boolean'?'checkbox':null,Boolean(percentFieldLabel(key)));
        }
        if(category==='magazine' && compatibleWeapons && !attrs.loadingTool && !attrs.loadingDevice){
            const field=element('fieldset',null,'template-compatible-weapons');
            field.append(element('legend','Совместимое оружие'),
                element('small','Если модели не отмечены, действует совместимость по калибру.'));
            weaponChoices=element('div');
            field.append(weaponChoices);body.append(field);
            renderCompatibleWeaponChoices(weaponChoices,compatibleWeapons,attrs.compatible_weapons || []);
            weaponChoices.onchange=renderPreview;
        }
        if(category==='ammo' && ammoChoices){
            const field=element('fieldset',null,'template-ammo-variants');
            field.append(element('legend','Дополнительные вариации'),
                element('small','Обычные патроны доступны всегда. Вариант выбирается при добавлении.'));
            variantChoices=element('div');
            field.append(variantChoices);body.append(field);
            renderAmmoTemplateVariants(variantChoices,ammoChoices.options,ammoChoices.selected(attrs));
        }
        if(category==='melee_weapon'){
            addSelect('Класс веса',['attributes','weight_class'],meleeWeightClasses,attrs.weight_class || 'Легкое');
            addSelect('Кровотечение',['attributes','bleeding'],meleeBleeding,attrs.bleeding || 'Нет');
            const attacks=element('fieldset',null,'template-ammo-variants');
            attacks.append(element('legend','Виды атак'));
            meleeChoices=element('div');
            attacks.append(meleeChoices);body.append(attacks);
            renderAmmoTemplateVariants(meleeChoices,meleeAttackKinds.map(kind=>[kind,kind]),attrs.allowed_attacks || []);
            meleeChoices.onchange=renderPreview;
        }
        if(category==='armor_plate'){
            const materials=[...new Set(templates.filter(item=>item.source!=='local')
                .map(item=>item.attributes?.material).filter(Boolean))];
            if(!materials.length)materials.push('Плита','Текстиль');
            addSelect('Материал',['attributes','material'],materials.map(material=>[material,material]),
                attrs.material || materials[0]);
        }
        if(category==='pouch')addChecks(body,'Что можно положить в подсумок',['attributes','allowed_categories'],
            pouchCategories,attrs.allowed_categories,'Оставьте список пустым для подсумка общего назначения.');
        if(category==='container'){
            const type=addSelect('Назначение',['attributes','artifact_container_kind'],containerKinds,attrs.artifact_container_kind || 'case');
            type.remove(0);
            type.value=attrs.artifact_container_kind || 'case';
            const caseFields=element('fieldset'),caseGrid=element('div',null,'template-properties-fields');
            caseFields.append(element('legend','Кейс для вещей'),caseGrid);
            addNumber(caseGrid,'Вместимость',attrs.capacity??0,['attributes','capacity'],{min:0});
            addNumber(caseGrid,'Доступ в бою, ОД',attrs.access_action_points??0,['attributes','access_action_points'],{min:0,step:1});
            addField(caseGrid,'Защищает содержимое от аномалий',attrs.anomaly_protected??false,['attributes','anomaly_protected'],'checkbox');
            addField(caseGrid,'Экранирует радиацию',attrs.radiation_shielded??false,['attributes','radiation_shielded'],'checkbox');
            addChecks(caseGrid,'Что можно положить в кейс',['attributes','allowed_categories'],caseCategories,
                attrs.allowed_categories,'Оставьте список пустым для кейса общего назначения.');
            const artifactFields=element('fieldset'),artifactGrid=element('div',null,'template-properties-fields');
            artifactFields.append(element('legend','Экранирование артефакта'),artifactGrid);
            const label=element('label','Допускается любая радиоактивность','form-group'),unlimited=element('input');
            unlimited.type='checkbox';
            unlimited.checked=attrs.radiation_limit===null;
            label.prepend(unlimited);
            artifactGrid.append(label);
            const limit=addNumber(artifactGrid,'Допустимая радиация артефакта',attrs.radiation_limit??0,['attributes','radiation_limit'],{min:0});
            controls.push({key:['attributes','radiation_limit'],readValue:()=>unlimited.checked?null:Number(limit.value)});
            body.append(caseFields,artifactFields);
            const update=()=>{
                showInputs(caseFields,type.value==='case');
                showInputs(artifactFields,type.value!=='case');
                limit.disabled=type.value==='case'||unlimited.checked;
                limit.parentElement.style.display=unlimited.checked?'none':'';
                renderPreview();
            };
            type.onchange=unlimited.onchange=update;
            update();
        }
        if(category==='detector'&&!['artifact','radio'].includes(attrs.type)){
            const existing=attrs.anomaly_immunities||[];
            const electrical=addField(body,'Прибор защищён от электрических аномалий',
                attrs.electrical_anomaly_immune===true || existing.some(type=>['electric','electrical'].includes(type)),
                ['attributes','electrical_anomaly_immune'],'checkbox');
            controls.push({key:['attributes','anomaly_immunities'],readValue:()=>[
                ...existing.filter(type=>!['electric','electrical'].includes(type)),
                ...(electrical.checked?['electrical']:[]),
            ]});
        }
        if(category==='glasses'){
            const stored=Number(attrs.eye_physical_protection??0);
            addNumber(body,'Защита глаз, %',stored>1?stored/100:stored,['attributes','eye_physical_protection'],
                {min:0,max:100,percentage:true});
            body.append(element('p','Очки с защитой глаз можно носить с открытым шлемом.'));
        }
        if(category==='gloves'){
            const kinds=[['regular','Обычные перчатки'],['medical','Медицинские перчатки'],['wraps','Обвязки для рукопашной']];
            const initial=attrs.sterile_duration_seconds?'medical':attrs.unarmed_damage_factor?'wraps':'regular';
            const type=addSelect('Назначение перчаток',['attributes','sterile_duration_seconds'],kinds,initial);
            type.remove(0);
            type.value=initial;
            controls.at(-1).readValue=()=>type.value==='medical'?3600:undefined;
            controls.push({key:['attributes','patient_infection_multiplier'],readValue:()=>type.value==='medical'?0.5:undefined});
            controls.push({key:['attributes','unarmed_damage_factor'],readValue:()=>type.value==='wraps'?15:undefined});
            controls.push({key:['attributes','unarmed_damage_minimum'],readValue:()=>type.value==='wraps'?25:undefined});
            const details=element('p');
            const update=()=>{
                details.hidden=type.value==='regular';
                details.textContent=type.value==='medical'
                    ? 'Стерильность держится 1 час и восстанавливается спиртом или водкой. Стерильные перчатки снижают риск заражения пациента вдвое.'
                    : 'Урон без оружия равен 15 × бонус Силы, минимум 25.';
                renderPreview();
            };
            body.append(details);
            type.onchange=update;
            update();
            const modifier=addNumber(body,'Снижает СЛ создания на',Math.abs(attrs.craft_difficulty_modifier??0),
                ['attributes','craft_difficulty_modifier'],{min:0,max:5,step:1});
            controls.at(-1).readValue=()=>-Number(modifier.value);
            addNumber(body,'Дополнительная защита от аномалий, %',attrs.anomaly_protection_bonus??0,
                ['attributes','anomaly_protection_bonus'],{min:0,max:100});
        }
        if(category==='device'&&(createEmpty||['dosimeter','timer','remote_detonator'].includes(attrs.device_kind))){
            const deviceChoices=[['dosimeter','Дозиметр'],['timer','Таймер'],['remote_detonator','Дистанционный взрыватель']];
            const type=addSelect('Назначение прибора',['attributes','device_kind'],deviceChoices,attrs.device_kind);
            type.remove(0);
            type.value=attrs.device_kind;
            const settings=element('fieldset'),grid=element('div',null,'template-properties-fields');
            settings.append(element('legend','Питание дозиметра'),grid);
            addNumber(grid,'Начальный заряд, %',attrs.power??100,['attributes','power'],{min:0,max:100});
            const hours=addNumber(grid,'Работа от батареи, часов',(attrs.battery_duration_seconds??604800)/3600,
                ['attributes','battery_duration_seconds'],{min:1/3600});
            controls.at(-1).readValue=()=>Number(hours.value)*3600;
            body.append(settings);
            const update=()=>{showInputs(settings,type.value==='dosimeter');renderPreview();};
            type.onchange=update;
            update();
        }
        if(category==='tool'){
            const profile=attrs.repair_profile||{};
            const type=addSelect('Назначение инструмента',['attributes','repair_profile','kind'],repairKinds,
                profile.kind,undefined,body,attrs.craft_workbench?'Рабочий станок':'Инструмент для рецептов');
            addNumber(body,'Количество применений, 0 для инструмента без счётчика',attrs.max_uses??attrs.uses??0,
                ['attributes','max_uses'],{min:0,step:1});
            const details=element('fieldset'),grid=element('div',null,'template-properties-fields');
            details.append(element('legend','Условия и результат ремонта'),grid);
            body.append(details);
            const fieldsByKind=[];
            const addToolNumber=(key,label,value,min=0,max,percentage=false)=>{
                const input=addNumber(grid,label,profile[key]??value,['attributes','repair_profile',key],
                    {min,max,step:percentage?'any':1,percentage});
                fieldsByKind.push([input,repairParameters[key]]);
            };
            addToolNumber('duration_minutes','Игровое время, минут',0);
            addToolNumber('engineering_min','Минимальный уровень Инженерии',0);
            addToolNumber('repair_amount','Восстановит прочности оружия',10,1);
            addToolNumber('minimum_durability','Текущая прочность оружия должна быть выше',0);
            addToolNumber('repair_stages','Восстановит стадий брони',1,1,4);
            addToolNumber('restore_fraction','Восстановит прочности набора, %',0.5,0.01,100,true);
            const uses=addField(grid,'Расходуется целиком',profile.consumed_on_use??false,['attributes','repair_profile','consumed_on_use'],'checkbox');
            fieldsByKind.push([uses,repairParameters.consumed_on_use]);
            const itemClass=addSelect('Максимальная категория снаряжения',['attributes','repair_profile','max_item_class'],
                ['1','2','3'].map(number=>[number,number]),profile.max_item_class,undefined,grid,'Любая категория');
            controls.at(-1).readValue=()=>itemClass.value?Number(itemClass.value):null;
            fieldsByKind.push([itemClass,repairParameters.max_item_class]);
            const stage=addSelect('Последняя допустимая стадия брони',['attributes','repair_profile','maximum_damage_stage'],
                ['1','2','3','4','5'].map(number=>[number,`Стадия ${number}`]),profile.maximum_damage_stage,undefined,grid,'Любая стадия');
            controls.at(-1).readValue=()=>stage.value?Number(stage.value):null;
            fieldsByKind.push([stage,repairParameters.maximum_damage_stage]);
            const update=()=>{
                details.hidden=!type.value;
                for(const [input,kinds] of fieldsByKind){
                    const shown=kinds.includes(type.value);
                    input.disabled=!shown;
                    input.parentElement.style.display=shown?'':'none';
                }
                renderPreview();
            };
            type.onchange=update;
            update();
        }
        for(const [key,label] of Object.entries({physical:'Физическая',chemical:'Химическая',thermal:'Термическая',electric:'Электрическая',radiation:'Радиационная'})){
            if(!attrs.protection || !Object.hasOwn(attrs.protection,key))continue;
            const raw=Number(attrs.protection[key]),fraction=category==='armor_plate'&&raw>1?raw/100:raw;
            addNumber(body,`${label} защита, %`,fraction,['attributes','protection',key],{min:0,max:100,percentage:true});
        }
        if(category==='jewelry'){
            const select=addSelect('Место ношения',['attributes','slot_type'],jewelrySlots,jewelrySlot(source));
            select.remove(0);
            select.value=jewelrySlot(source);
            select.onchange=()=>{modelChoice?.refresh(select.value);renderPreview();};
        }
        if(category==='artifact'){
            addSelect('Вид аномалий',['attributes','anomaly_type'],
                artifactEditor.anomaly_types.map(type=>[type,type]),attrs.anomaly_type);
            addSelect('Класс редкости',['attributes','artifact_class'],
                ['trash','1','2','3','x'].map(key=>[key,artifactEditor.classes[key]]),
                attrs.artifact_class || source.item_class || 'trash');
            if(createEmpty || attrs.artifact_properties){
                readArtifactRules=renderArtifactPropertyEditor(body,artifactEditor,attrs.artifact_properties,renderPreview);
            }else{
                const inherited=element('fieldset');
                inherited.append(element('legend','Свойства исходного артефакта'));
                for(const [key,label] of [['positive_effect','Положительные'],['negative_effect','Отрицательные'],['special_property','Особое']]){
                    if(attrs[key])inherited.append(element('p',`${label} · ${attrs[key]}`));
                }
                body.append(inherited);
            }
        }
        if(category==='grenade'){
            const normalized=name=>String(name||'').toLocaleLowerCase('ru').replace(/[^а-яёa-z0-9]/gu,'');
            const title=normalized(attrs.catalog_name||source.name);
            const initial=attrs.explosive_key||grenadeEditor.find(rule=>title.includes(normalized(rule.label)))?.key;
            const type=addSelect('Тип гранаты',['attributes','explosive_key'],grenadeEditor.map(rule=>[rule.key,rule.label]),initial);
            const getRule=()=>{
                const rule=grenadeEditor.find(rule=>rule.key===type.value);
                if(!rule)throw Error('Выберите тип гранаты');
                return rule;
            };
            controls.push({key:['subcategory'],readValue:()=>getRule().projectile_range?'Подствольные':'Ручные'});
            const details=element('fieldset'),grid=element('div',null,'template-properties-fields');
            details.append(element('legend','Запал и действие'),grid);
            body.append(details);
            const update=()=>{
                controls=controls.filter(({input})=>!input||!grid.contains(input));
                grid.replaceChildren();
                const rule=grenadeEditor.find(rule=>rule.key===type.value);
                details.hidden=!rule;
                if(rule){
                    const inherited=rule.key===initial?attrs:{};
                    const fuse={round:'Через раунд',turn_end:'В конце хода',contact:'При падении',instant:'Мгновенно'}[rule.fuse];
                    grid.append(element('p',`Запал · ${fuse}`));
                    for(const [key,value] of Object.entries(rule.stats)){
                        const [label,min,max,step]=grenadeStats[key];
                        if(rule.key==='improvised_bomb'&&key!=='radius')continue;
                        addNumber(grid,label,inherited.explosive_profile?.[key]??value,['attributes','explosive_profile',key],
                            {min,max,step});
                    }
                    if(rule.projectile_range)addNumber(grid,'Предельная дальность выстрела, м',
                        inherited.effective_range??rule.projectile_range,['attributes','effective_range'],{min:1});
                    if(rule.noise!=null)addNumber(grid,'Шум',inherited.noise??rule.noise,['attributes','noise'],{min:0});
                }
                renderPreview();
            };
            controls.push({key:['attributes','explosive_profile'],readValue:()=>({})});
            controls.push({key:['attributes','effective_range'],readValue:()=>getRule().projectile_range});
            controls.push({key:['attributes','noise'],readValue:()=>getRule().noise});
            controls.push({key:['attributes','caliber'],readValue:()=>type.value===initial?attrs.caliber??null:null});
            type.onchange=update;
            update();
        }
        renderPreview();
    };
    if(!template&&!createEmpty){
        const sourceLabel=element('label','Исходный предмет','form-group'), select=element('select',null,'form-control');
        select.setAttribute('aria-label','Исходный предмет');
        for(let index=0;index<templates.length;index++)select.append(new Option(templates[index].name,String(index)));
        sourceLabel.classList.add('template-editor-source');
        sourceLabel.append(select);header.append(sourceLabel);
        if(!templates.length)throw Error('В этой категории нет исходных предметов для копирования');
        source=templates[0];select.onchange=()=>{source=templates[Number(select.value)];render();};
    }
    const actions=element('div',null,'form-actions'),save=element('button','Сохранить шаблон','btn btn-primary'),cancel=element('button','Отмена','btn btn-secondary');
    save.type='submit';cancel.type='button';cancel.onclick=()=>modal.remove();actions.append(save,cancel);
    const workspace=element('div',null,'template-editor-workspace');
    const footer=element('footer',null,'template-editor-footer');
    workspace.append(body,preview);footer.append(error,actions);
    form.append(workspace,footer);content.append(form);modal.append(content);document.body.append(modal);render();
    form.onsubmit=async event=>{
        event.preventDefault();error.textContent='';
        try{
            const payload=read();
            save.disabled=cancel.disabled=true;
            save.textContent='Сохраняю…';
            await onSave(payload);
            modal.remove();
        }catch(problem){
            error.textContent=problem.message||'Не удалось сохранить шаблон';
            save.disabled=cancel.disabled=false;
            save.textContent='Сохранить шаблон';
        }
    };
}
