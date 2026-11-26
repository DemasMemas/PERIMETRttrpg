"""Распознавание штатных открытых шлемов в каталоге и старых сохранениях."""

import re


_OPEN_HELMETS = re.compile(
    r'(?:(?:шлем\s+)?(?:витязь\s+4[вbv]76|ударник(?:[\s\-–‑]+м)?|первопроходец)'
    r'|советский\s+кот[её]лок\s+68г|(?:прочее\s+)?ушанка)',
    re.IGNORECASE,
)
_SOFT_HEADWEAR = re.compile(r'берет|шапка|кепка|панама|(?:прочее\s+)?ушанка|головной предмет на выбор', re.IGNORECASE)
_GAS_MASK_HELMETS = re.compile(r'(?:шлем\s+)?(?:блокпост|воевода|кузнец)', re.IGNORECASE)
RESPIRATOR_NAME = re.compile(r'^(?:противогаз\s+)?респиратор$', re.IGNORECASE)


def is_respirator(item, template=None):
    if not item:
        return False
    attrs = item.get('attributes')
    catalog_name = attrs.get('catalog_name') if isinstance(attrs, dict) else None
    template_attrs = (template.attributes or {}) if template else {}
    name = catalog_name or template_attrs.get('catalog_name') or (template.name if template else None) or item.get('model') or item.get('name')
    return isinstance(name, str) and bool(RESPIRATOR_NAME.fullmatch(name.strip()))


def is_gas_mask_helmet(item, template=None):
    if not isinstance(item, dict) or not item:
        return False
    attrs = dict(template.attributes or {}) if template else {}
    if isinstance(item.get('attributes'), dict):
        attrs.update(item['attributes'])
    if attrs.get('helmet_kind') in ('headwear', 'open', 'visor', 'gas_mask'):
        return attrs['helmet_kind'] == 'gas_mask'
    name = str((template.name if template else None) or attrs.get('catalog_name') or item.get('name') or '').strip()
    return bool(attrs.get('requires_filter') or attrs.get('modification_category') == 'Шлема-противогазы'
                or _GAS_MASK_HELMETS.fullmatch(name) or 'противогазо-шлем' in name.casefold())


def has_rigid_shell(item):
    if not isinstance(item, dict) or not item or item.get('category') in {'mask', 'gas_mask'}:
        return False
    from app.services.combat import CombatService
    from app.services.cosmetic_masks import cosmetic_mask_name
    if cosmetic_mask_name(item):
        return False
    attrs = CombatService._template_attributes(item)
    if attrs.get('soft_headwear') is not None:
        return not attrs['soft_headwear']
    name = attrs.get('catalog_name') or item.get('model') or item.get('name') or ''
    return not isinstance(name, str) or not _SOFT_HEADWEAR.fullmatch(name.strip())


def visor_stat(value):
    """A legacy "raised / lowered" value uses the lowered value with a fixed visor."""
    if isinstance(value, str):
        _, separator, lowered = value.partition('/')
        if separator:
            try:
                return float(lowered.strip().replace(',', '.'))
            except ValueError:
                pass
    return value


def has_open_helmet_shell(item, template_name=None):
    attrs = item.get('attributes')
    if isinstance(attrs, dict) and attrs.get('helmet_kind') in ('headwear', 'open', 'visor', 'gas_mask'):
        return attrs['helmet_kind'] in ('headwear', 'open')
    catalog_name = attrs.get('catalog_name') if isinstance(attrs, dict) else None
    canonical_name = template_name or catalog_name
    names = (canonical_name,) if canonical_name else (item.get('model'), item.get('name'))
    return any(isinstance(name, str) and _OPEN_HELMETS.fullmatch(name.strip()) for name in names)
