"""Отдельный перенос шаблонов и явное сопоставление экземпляров при импорте листа."""
from collections import OrderedDict
from copy import deepcopy
from hashlib import sha256
import json
import math
import re

from app.extensions import db
from app.models.lobby_templates import LobbyItemTemplate
from app.models.lobby_template_version import LobbyItemTemplateVersion as Version
from app.services.exceptions import ValidationError
from app.services.lobby_template_versions import LOCAL_OFFSET, TEMPLATE_FIELDS, template_snapshot, resolve_version
from app.services.portable_lights import walk

FORMAT = 'perimeter-templates'
SHEET_FORMAT = 'perimeter-character'


def fingerprint(snapshot):
    try:
        return sha256(json.dumps(snapshot, sort_keys=True, ensure_ascii=False, allow_nan=False,
                                 separators=(',', ':')).encode()).hexdigest()
    except (TypeError, ValueError, RecursionError):
        raise ValidationError('Файл содержит некорректные значения')


def version_key(version):
    return version.origin_key or fingerprint(version.snapshot)


def check_size(value):
    try:
        size=len(json.dumps(value, ensure_ascii=False, allow_nan=False))
    except (TypeError, ValueError, RecursionError):
        raise ValidationError('Файл содержит некорректные значения')
    if size>8_000_000:raise ValidationError('Файл слишком большой: предел 8 МБ')


def export_templates(lobby_id):
    groups=OrderedDict()
    current={row.id:row for row in LobbyItemTemplate.query.filter_by(lobby_id=lobby_id).order_by(LobbyItemTemplate.id)}
    for row in Version.query.filter_by(lobby_id=lobby_id).order_by(Version.id):
        group=groups.setdefault(row.template_id, {'source_id':row.template_id+LOCAL_OFFSET,
            'active':row.template_id in current,'versions':[]})
        group['versions'].append({'key':version_key(row),'snapshot':deepcopy(row.snapshot)})
    for identity,template in current.items():
        group=groups.setdefault(identity, {'source_id':identity+LOCAL_OFFSET,'active':True,'versions':[]})
        snapshot=template_snapshot(template)
        if not group['versions'] or group['versions'][-1]['snapshot']!=snapshot:
            group['versions'].append({'key':fingerprint(snapshot),'snapshot':snapshot})
    # Повторное возвращение к тем же правилам не требует дублировать их в файле.
    for group in groups.values():
        unique=OrderedDict()
        for version in group['versions']:
            unique.pop(version['key'],None);unique[version['key']]=version
        group['versions']=list(unique.values())
    return {'format':FORMAT,'version':1,'templates':list(groups.values())}


def validated_package(package):
    from app.schemas.lobby_templates import LobbyItemTemplateSchema
    from app.services.custom_consumable_profile import validate_custom_consumable
    check_size(package)
    if not isinstance(package,dict) or set(package)!={'format','version','templates'} or package['format']!=FORMAT or type(package['version']) is not int or package['version']!=1:
        raise ValidationError('Выберите файл экспорта шаблонов «Периметра»')
    groups=package['templates']
    if not isinstance(groups,list) or not 1<=len(groups)<=500:raise ValidationError('В файле должно быть от 1 до 500 шаблонов')
    source_ids=set();keys=set();total=0
    for group in groups:
        if not isinstance(group,dict) or set(group)!={'source_id','active','versions'} or type(group['source_id']) is not int or group['source_id']<LOCAL_OFFSET or type(group['active']) is not bool:
            raise ValidationError('Некорректная запись шаблона')
        if group['source_id'] in source_ids:raise ValidationError('Шаблон указан в файле дважды')
        source_ids.add(group['source_id'])
        if not isinstance(group['versions'],list) or not 1<=len(group['versions'])<=100:raise ValidationError('У шаблона должно быть от 1 до 100 версий')
        for version in group['versions']:
            total+=1
            if not isinstance(version,dict) or set(version)!={'key','snapshot'} or not isinstance(version['key'],str) or not re.fullmatch('[0-9a-f]{64}',version['key']):
                raise ValidationError('Некорректная версия шаблона')
            # Один набор правил может встречаться у разных исходных шаблонов.
            snapshot=version['snapshot']
            if not isinstance(snapshot,dict) or set(snapshot)!=set(TEMPLATE_FIELDS):raise ValidationError('В версии отсутствуют поля шаблона')
            candidate={k:v for k,v in snapshot.items() if v is not None or k not in {'subcategory','item_class','description'}}
            loaded=LobbyItemTemplateSchema().load(candidate)
            if not isinstance(loaded['name'],str) or not 1<=len(loaded['name'].strip())<=100 or not 1<=len(loaded['category'])<=50:
                raise ValidationError('Укажите название и категорию шаблона')
            if loaded['price']<0 or any(not math.isfinite(loaded[k]) or loaded[k]<0 for k in ('weight','volume')):
                raise ValidationError('Цена, масса и объём не могут быть отрицательными')
            validate_custom_consumable(loaded['category'],loaded['attributes'])
            # Не нормализуем сохранённый снимок: это точные правила старой вещи.
            fingerprint(snapshot)
            marker=(group['source_id'],version['key'])
            if marker in keys:raise ValidationError('Версия указана в файле дважды')
            keys.add(marker)
    if total>2000:raise ValidationError('В файле слишком много версий')
    return groups


REFERENCE_KEYS={'templateId','template_id','compatible_ids','compatible_weapons'}


def remap_references(value,mapping,key=None):
    if isinstance(value,dict):return {k:remap_references(v,mapping,k) for k,v in value.items()}
    if isinstance(value,list):return [remap_references(v,mapping,key) for v in value]
    if key in REFERENCE_KEYS and type(value) is int and value>=LOCAL_OFFSET:
        if value not in mapping:raise ValidationError('Не найден зависимый шаблон. Экспортируйте связанные шаблоны вместе')
        return mapping[value]
    return value


def import_templates(lobby_id,user_id,package):
    """Повтор файла переиспользует точные версии, существующие правила не меняются."""
    groups=validated_package(package)
    from app.models import Lobby
    db.session.get(Lobby,lobby_id,with_for_update=True)
    existing=Version.query.filter_by(lobby_id=lobby_id).order_by(Version.id).all()
    targets={};created=0;reused=0
    for group in groups:
        wanted={v['key'] for v in group['versions']}
        matches=[v for v in existing if version_key(v) in wanted]
        # Предпочитаем одну существующую линию истории, не объединяем разные шаблоны.
        identities={v.template_id for v in matches}
        identity=min(identities) if identities else None
        if identity is None:
            template=LobbyItemTemplate(lobby_id=lobby_id,created_by=user_id,**deepcopy(group['versions'][-1]['snapshot']))
            db.session.add(template);db.session.flush();identity=template.id;created+=1
        else:reused+=1
        targets[group['source_id']]=identity+LOCAL_OFFSET
    for group in groups:
        identity=targets[group['source_id']]-LOCAL_OFFSET
        old=[v for v in existing if v.template_id==identity]
        for version in group['versions']:
            snapshot=remap_references(version['snapshot'],targets)
            match=next((v for v in old if version_key(v)==version['key']),None)
            if match:
                if match.snapshot!=snapshot:raise ValidationError('Происхождение версии совпало, но правила различаются. Импорт отменён')
                continue
            if old:raise ValidationError('В комнате есть другая история этого шаблона. Импорт не перезаписывает её')
            db.session.add(Version(lobby_id=lobby_id,template_id=identity,snapshot=snapshot,origin_key=version['key']))
        if not old:
            template=db.session.get(LobbyItemTemplate,identity)
            for key,val in remap_references(group['versions'][-1]['snapshot'],targets).items():setattr(template,key,val)
            if not group['active']:db.session.delete(template)
    db.session.flush()
    return {'created':created,'reused':reused}


def references(data):
    if not isinstance(data,dict):raise ValidationError('Лист должен быть объектом JSON')
    check_size(data)
    for key in ('inventory','equipment'):
        if key in data and not isinstance(data[key],dict):raise ValidationError('Раздел снаряжения должен быть объектом JSON')
    if 'weapons' in data and not isinstance(data['weapons'],list):raise ValidationError('Оружие должно быть списком')
    result=OrderedDict()
    for path,item in walk(data,True):
        identity=item.get('templateId')
        if type(identity) is int and identity>=LOCAL_OFFSET:
            key=f"{identity}:{item.get('templateVersion','legacy')}"
            row=result.setdefault(key,{'key':key,'name':str(item.get('name') or 'Предмет')[:100],
                'category':item.get('category'),'count':0,'paths':[]})
            row['count']+=1;row['paths'].append(path)
    present={int(key.split(':')[0]) for key in result}
    def dependency(node,key=None):
        if isinstance(node,dict):
            for name,value in node.items():dependency(value,name)
        elif isinstance(node,list):
            for value in node:dependency(value,key)
        elif key in REFERENCE_KEYS and type(node) is int and node>=LOCAL_OFFSET and node not in present:
            result[f'{node}:legacy']={'key':f'{node}:legacy','name':'Связанный шаблон',
                'category':None,'count':1,'paths':[]};present.add(node)
    for key in ('inventory','equipment','weapons'):dependency(data.get(key))
    return list(result.values())


def export_character(character):
    data=character.data_snapshot();refs=references(data)
    for ref in refs:
        item=data
        if ref['paths']:
            for part in ref['paths'][0]:item=item[part]
        else:item={'templateId':int(ref['key'].split(':')[0])}
        version=resolve_version(item,character.lobby_id)
        row=db.session.get(Version,version.template_version) if version else None
        if version and not ref['paths']:ref.update(name='Связь: '+version.name,category=version.category)
        ref['origin_key']=version_key(row) if row else None
        ref.pop('paths')
    return {'format':SHEET_FORMAT,'version':1,'data':data,'templates':refs}


def unpack_character(package):
    if not isinstance(package,dict):raise ValidationError('Лист должен быть объектом JSON')
    if package.get('format')==SHEET_FORMAT:
        if type(package.get('version')) is not int or package.get('version')!=1 or not isinstance(package.get('templates'),list):raise ValidationError('Неизвестная версия файла листа')
        return package.get('data'),package['templates']
    return package,[]


def preview_character(lobby_id,package):
    data,manifest=unpack_character(package)
    refs=references(data)
    origins={r.get('key'):r.get('origin_key') for r in manifest if isinstance(r,dict) and isinstance(r.get('key'),str)}
    current={row.id for row in LobbyItemTemplate.query.filter_by(lobby_id=lobby_id)}
    options=[];ordinals={}
    for row in Version.query.filter_by(lobby_id=lobby_id).order_by(Version.id):
        ordinals[row.template_id]=ordinals.get(row.template_id,0)+1
        options.append({'value':row.id,'name':row.snapshot['name'],'category':row.snapshot['category'],
            'label':f"{row.snapshot['name']} · версия {ordinals[row.template_id]}"+(' · архив' if row.template_id not in current else ''),
            'origin_key':version_key(row),'template':deepcopy(row.snapshot)})
    for ref in refs:
        ref.pop('paths');ref['origin_key']=origins.get(ref['key'])
    return {'references':refs,'options':options}


def bind_character(lobby_id,package,bindings):
    source,_=unpack_character(package);data=deepcopy(source)
    refs=references(data)
    if not isinstance(bindings,dict) or set(bindings)!={r['key'] for r in refs}:
        raise ValidationError('Сопоставьте каждый кастомный предмет с шаблоном этой комнаты')
    selected={};mapping={}
    for ref in refs:
        value=bindings[ref['key']]
        row=db.session.get(Version,value) if type(value) is int else None
        if row is None or row.lobby_id!=lobby_id:raise ValidationError('Выбранная версия отсутствует в этой комнате')
        if ref['category'] and row.snapshot['category']!=ref['category']:raise ValidationError('Категории предмета и выбранного шаблона различаются')
        selected[ref['key']]=row
        old=int(ref['key'].split(':')[0]);new=row.template_id+LOCAL_OFFSET
        if old in mapping and mapping[old]!=new:raise ValidationError('Версии одного исходного шаблона должны быть связаны с одним шаблоном комнаты')
        mapping[old]=new
    for domain in ('inventory','equipment','weapons'):
        if domain in data:data[domain]=remap_references(data[domain],mapping)
    for ref in refs:
        row=selected[ref['key']]
        for path in ref['paths']:
            item=data
            for part in path:item=item[part]
            item['templateId']=row.template_id+LOCAL_OFFSET;item['templateVersion']=row.id
            # Правила берём из выбранной серверной версии; состояние экземпляра
            # (ID, количество, ОЗ, остаток зарядов и установленные модули) остаётся.
            old_attrs=item.get('attributes') if isinstance(item.get('attributes'),dict) else {}
            runtime={key:deepcopy(old_attrs[key]) for key in ('uses_remaining','remaining_days','remaining_seconds') if key in old_attrs}
            item['attributes']={**deepcopy(row.snapshot.get('attributes') or {}),**runtime}
    return data
