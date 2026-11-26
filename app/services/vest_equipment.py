from app.services.exceptions import ValidationError
from app.services.item_template_lookup import resolve_item_template


POUCH_MODELS = (
    ('Подсумок для бронеплит', 'plate'), ('Вещев', 'utility'),
    ('Медицинск', 'medical'), ('Магазинн', 'magazine'),
    ('Патронн', 'ammo'), ('Гранатн', 'grenade'),
)


def pouch_model(pouch, appearance=False):
    if not isinstance(pouch, dict):
        return None
    attributes = pouch.get('attributes') or {}
    selected=attributes.get('appearance_model')
    if appearance and isinstance(selected,str) and selected.startswith('pouch_') and selected[6:] in {kind for _,kind in POUCH_MODELS}:
        return selected[6:]
    if any(isinstance(slot, dict) and slot.get('type') == 'armor_plate'
           for slot in attributes.get('slots') or pouch.get('slots') or []):
        return 'plate'
    for field in ('subcategory', 'name'):
        label = str(pouch.get(field) or '').strip().casefold()
        for prefix, model in POUCH_MODELS:
            if label.startswith(prefix.casefold()):
                return model
    return 'utility' if pouch.get('type') or pouch.get('templateId') else None


def vest_visuals(equipment):
    vest = (equipment or {}).get('vest')
    if not isinstance(vest, dict) or not (vest.get('templateId') or vest.get('model')):
        return None
    attributes = vest.get('attributes') or {}
    configured = vest.get('pouches') or ([] if attributes.get('modular') else attributes.get('pouches') or [])
    pouches = [model for pouch in configured
               if (model := pouch_model(pouch,appearance=True))]
    result = {'pouches': pouches}
    if equipment.get('armor'):
        result['armor'] = True
    if attributes.get('loader_attachment'):
        from app.services.magazine import is_magazine_feeder
        mounted = any(isinstance(module, dict) and module.get('slotType') == 'vest_loader'
                      and is_magazine_feeder(module, module.get('attributes') or {})
                      for module in vest.get('installedModules') or [])
        result['loader'] = 'filled' if mounted else 'empty'
    return result


def validate_vest(current, incoming, lobby_id):
    previous = (current.get('equipment') or {}).get('vest') or {}
    vest = (incoming.get('equipment') or {}).get('vest') or {}
    if not vest:
        return
    pouches = vest.get('pouches') or []
    if not isinstance(pouches, list):
        raise ValidationError('Подсумки разгрузки должны быть списком')
    if not pouches and not (vest.get('attributes') or {}).get('modular'):
        pouches = (vest.get('attributes') or {}).get('pouches') or []

    def count(holders):
        def is_plate(pouch):
            if not isinstance(pouch, dict):
                return False
            if pouch_model(pouch) == 'plate':
                return True
            template = resolve_item_template({'templateId': pouch.get('templateId') or pouch.get('type')}, lobby_id)
            return bool(template and template.category == 'pouch' and pouch_model({
                'subcategory': template.subcategory, 'name': template.name, 'attributes': template.attributes,
            }) == 'plate')
        return sum(is_plate(pouch) for pouch in holders)

    same_vest = all(previous.get(key) == vest.get(key) for key in ('templateId', 'id', 'model'))
    if len(pouches) > 2:
        plates = count(pouches)
        previous_pouches = previous.get('pouches') or (previous.get('attributes') or {}).get('pouches') or []
        if plates > 2 and (not same_vest or plates > count(previous_pouches)):
            raise ValidationError('На разгрузку помещается не больше двух подсумков для бронеплит')

    mounted = [module for module in vest.get('installedModules') or []
               if isinstance(module, dict) and module.get('slotType') == 'vest_loader']
    if not mounted:
        return
    template = resolve_item_template(vest, lobby_id)
    attributes = template.attributes if template else vest.get('attributes')
    if len(mounted) != 1 or not (attributes or {}).get('loader_attachment'):
        raise ValidationError('Нужно свободное крепление для снаряжателя магазина')
    from app.services.magazine import is_magazine_feeder
    if not is_magazine_feeder(mounted[0]):
        raise ValidationError('В это крепление ставится только снаряжатель магазина')
