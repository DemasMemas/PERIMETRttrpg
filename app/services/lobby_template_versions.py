"""Версия правил экземпляра не зависит от дальнейшего редактирования шаблона."""
from copy import deepcopy
from types import SimpleNamespace

from app.extensions import db
from app.models.lobby_template_version import LobbyItemTemplateVersion
from app.services.exceptions import ValidationError


TEMPLATE_FIELDS = ('name', 'category', 'subcategory', 'item_class', 'description',
                   'price', 'weight', 'volume', 'attributes', 'compatible_ids')
LOCAL_OFFSET = 1_000_000


def template_snapshot(template):
    return {key: deepcopy(getattr(template, key)) for key in TEMPLATE_FIELDS}


def versions(lobby_id, template_id):
    return LobbyItemTemplateVersion.query.filter_by(lobby_id=lobby_id, template_id=template_id)


def current_version(template):
    version = versions(template.lobby_id, template.id).order_by(LobbyItemTemplateVersion.id.desc()).first()
    return version if version and version.snapshot == template_snapshot(template) else None


def save_version(template):
    version = current_version(template)
    if version is None:
        version = LobbyItemTemplateVersion(lobby_id=template.lobby_id, template_id=template.id,
                                          snapshot=template_snapshot(template))
        db.session.add(version)
        db.session.flush()
    return version


def resolve_version(item, lobby_id):
    """Без метки старый экземпляр использует первую сохранённую версию."""
    template_id = int(item['templateId']) - LOCAL_OFFSET
    query = versions(lobby_id, template_id)
    if 'templateVersion' in item:
        version_id = item['templateVersion']
        if type(version_id) is not int or version_id <= 0:
            return None
        version = query.filter_by(id=version_id).first()
    else:
        version = query.order_by(LobbyItemTemplateVersion.id).first()
    if version is None:
        return None
    return SimpleNamespace(id=template_id, lobby_id=lobby_id, template_version=version.id,
                           **deepcopy(version.snapshot))


def bind_item_versions(current_data, incoming_data, lobby_id):
    """Сохранение листа не позволяет заменить версию существующей вещи."""
    from app.models.lobby_templates import LobbyItemTemplate
    from app.services.portable_lights import walk

    old = {(item.get('id'), item.get('templateId')): item for _, item in walk(current_data or {}, True)
           if item.get('id')}
    for path, item in walk(incoming_data, True):
        template_id = item.get('templateId')
        if type(template_id) is not int or template_id < LOCAL_OFFSET:
            continue
        previous = old.get((item.get('id'), template_id))
        if previous is None and not item.get('id'):
            previous = current_data
            for key in path:
                try:
                    previous = previous[key]
                except (KeyError, IndexError, TypeError):
                    previous = None
                    break
            if not isinstance(previous, dict) or previous.get('templateId') != template_id:
                previous = None
        if previous is not None:
            canonical = resolve_version(previous, lobby_id)
            if canonical is not None:
                item['templateVersion'] = canonical.template_version
                continue
        elif 'templateVersion' in item:
            if resolve_version(item, lobby_id) is None:
                raise ValidationError('Версия предмета отсутствует в этой комнате. Импортируйте его шаблон заново')
            continue
        legacy = resolve_version(item, lobby_id)
        if legacy is not None:
            item['templateVersion'] = legacy.template_version
            continue
        template = LobbyItemTemplate.query.filter_by(
            id=template_id-LOCAL_OFFSET, lobby_id=lobby_id).with_for_update().first()
        if template is None:
            raise ValidationError('Шаблон предмета отсутствует в этой комнате')
        item['templateVersion'] = save_version(template).id
