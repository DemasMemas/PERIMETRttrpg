"""Определяет, какие уникальные правила каталога доступны артефакту."""


def artifact_catalog_name(item):
    attributes = item.get('attributes')
    attributes = attributes if isinstance(attributes, dict) else {}
    if 'artifact_properties' in attributes:
        return None
    name = attributes.get('catalog_name') or item.get('name')
    return name if isinstance(name, str) else None
