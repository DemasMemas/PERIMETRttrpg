// Вместимость подсумка задаётся его моделью, отдельно от внешнего объёма.
export function applyPouchTemplate(pouch, template) {
    const attributes = structuredClone(template.attributes || {});
    const capacity = attributes.capacity ?? attributes.limit ?? template.volume ?? 0;
    Object.assign(pouch, {
        type: template.id, name: template.name, capacity, internalVolume: capacity,
        subcategory: template.subcategory,
        weight: template.weight ?? 0, volume: template.volume ?? 0, attributes,
        allowed_categories: structuredClone(attributes.allowed_categories || []),
    });
    delete pouch.allowedCategories;
    return pouch;
}

export function vestPouches(template) {
    return structuredClone(template.attributes?.pouches || []).map(pouch => ({
        ...pouch,
        internalVolume: pouch.internalVolume ?? pouch.capacity ?? pouch.attributes?.capacity ?? 0,
        contents: pouch.contents || [],
    }));
}

const vestPouchModels = [
    ['подсумок для бронеплит', 'plate'], ['вещев', 'utility'], ['медицинск', 'medical'],
    ['магазинн', 'magazine'], ['патронн', 'ammo'], ['гранатн', 'grenade'],
];

export const VEST_POUCH_MODELS = vestPouchModels.map(([, model]) => model);

export function vestPouchModel(pouch, appearance = false) {
    if (!pouch) return null;
    const selected=typeof pouch.attributes?.appearance_model==='string'?pouch.attributes.appearance_model.replace(/^pouch_/, ''):null;
    if(appearance && VEST_POUCH_MODELS.includes(selected))return selected;
    const slots = pouch.attributes?.slots || pouch.slots;
    if (Array.isArray(slots) && slots.some(slot => slot?.type === 'armor_plate')) return 'plate';
    for (const name of [pouch.subcategory, pouch.name]) {
        const label = String(name || '').trim().toLowerCase();
        const match = vestPouchModels.find(([prefix]) => label.startsWith(prefix));
        if (match) return match[1];
    }
    return pouch.type || pouch.templateId ? 'utility' : null;
}

export function isAmmoFeederTool(item) {
    return item?.category === 'magazine'
        && (item.attributes?.loadingTool === 'feeder' || /снаряжатель магазина|подавач/iu.test(item.name || ''));
}

export function vestAppearance(equipment, template) {
    const vest = equipment?.vest;
    if (!vest?.templateId && !vest?.model) return undefined;
    const attributes = { ...template?.attributes, ...vest.attributes };
    const pouches = vest.pouches?.length || attributes.modular ? vest.pouches || [] : attributes.pouches || [];
    return {
        pouches: pouches.map(pouch=>vestPouchModel(pouch,true)).filter(Boolean),
        ...(equipment.armor && { armor: true }),
        ...(attributes.loader_attachment && {
            loader: vest.installedModules?.some(module => module?.slotType === 'vest_loader' && isAmmoFeederTool(module))
                ? 'filled' : 'empty',
        }),
    };
}

export function beltPouchAppearance(belt) {
    if (!belt?.templateId && !belt?.model) return undefined;
    const pouchKinds = Array.isArray(belt.pouches)
        ? belt.pouches.filter(pouch => pouch && Object.keys(pouch).length)
            .slice(0, 7).map(pouch => vestPouchModel(pouch,true) || 'utility')
        : [];
    return { pouches: pouchKinds.length, pouchKinds };
}

export function returnPouchContents(data, pouches) {
    const items = (pouches || []).flatMap(pouch => Array.isArray(pouch?.contents) ? pouch.contents : []);
    if (!items.length) return;
    data.inventory ||= {};
    data.inventory.backpack ||= [];
    data.inventory.backpack.push(...items);
    for (const pouch of pouches) if (Array.isArray(pouch?.contents)) pouch.contents = [];
}

export function moveUnpackedItemsToPockets(data, capacity, volumeOf) {
    const inventory = data?.inventory;
    if (data?.equipment?.backpack || !Array.isArray(inventory?.backpack) || !inventory.backpack.length) return false;
    const pockets = Array.isArray(inventory.pockets) ? inventory.pockets : [];
    let available = capacity - pockets.reduce((sum, item) => sum + volumeOf(item), 0);
    if (!Number.isFinite(available)) return false;
    const remaining = [];
    for (const item of inventory.backpack) {
        const volume = volumeOf(item);
        if (!Number.isFinite(volume) || volume < 0 || volume > available + 1e-7) {
            remaining.push(item);
            continue;
        }
        pockets.push(item);
        available -= volume;
    }
    if (remaining.length === inventory.backpack.length) return false;
    inventory.pockets = pockets;
    inventory.backpack = remaining;
    return true;
}

export function applyVestTemplate(data, template) {
    data.equipment ||= {};
    const previous = data.equipment.vest || {};
    for (const pouch of previous.pouches || []) {
        if (pouch?.id && pouch.category === 'pouch') {
            data.inventory ||= {};
            data.inventory.backpack ||= [];
            data.inventory.backpack.push(pouch);
        } else returnPouchContents(data, [pouch]);
    }
    data.equipment.vest = {
        ...previous, templateId: template.id, model: String(template.id), name: template.name,
        attributes: structuredClone(template.attributes || {}), description: template.description || '',
        price: template.price ?? 0,
        weight: template.weight ?? 0, volume: template.volume ?? 0,
        pouches: vestPouches(template), totalCapacity: template.attributes?.total_capacity ?? 0,
    };
}

export function vestMountVolume(vest, templates = []) {
    const attrs = vest.attributes || {};
    return (vest.pouches || []).reduce((total, pouch) => {
        const template = templates.find(item => Number(item.id) === Number(pouch.type));
        const base = Number(pouch.attributes?.mount_volume ?? pouch.volume
            ?? template?.attributes?.mount_volume ?? template?.volume ?? 0);
        const kind = pouch.subcategory || template?.subcategory || pouch.name || '';
        const discount = attrs.discount_pouch_type;
        const multiplier = discount && kind.startsWith(discount) ? Number(attrs.pouch_volume_multiplier ?? 1) : 1;
        return total + (Number.isFinite(base) && Number.isFinite(multiplier) ? Math.max(0, base * multiplier) : 0);
    }, 0);
}

export function pouchCapacity(pouch, belt = null) {
    const base = Number(pouch?.internalVolume ?? pouch?.capacity ?? pouch?.attributes?.capacity ?? 0);
    if (!Number.isFinite(base) || base < 0) return 0;
    if (!belt || belt.protectionDisabled || pouch?.subcategory !== 'Медицинский') return base;
    const factor = (belt.modifications || [])
        .filter(record => record?.ruleId === 'armor-g66')
        .reduce((maximum, record) => Math.max(maximum, Number(record.rules?.medical_pouch_capacity_multiplier) || 1), 1);
    return Math.floor(base * factor);
}
