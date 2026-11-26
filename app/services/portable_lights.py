"""Переносной свет: питание, подготовка, оплачиваемое переключение и луч."""
from copy import deepcopy
import math
from types import SimpleNamespace
from uuid import uuid4

from sqlalchemy.orm.attributes import flag_modified

from app.extensions import db
from app.models import LobbyCharacter, LocationCharacter, LocationCombatState, LocationObject, Location
from app.services.exceptions import ValidationError, PermissionDenied, ConflictError, NotFoundError
from app.services.held_items import SIDES, hand_layout, items as held_items
from app.services.transaction import atomic_operation
from app.services.action_journal import journaled
from app.services import power_cells
from app.utils.defaults import CHARACTER_SIGHT_RANGE

BEAM_RANGE = CHARACTER_SIGHT_RANGE
BEAM_END_WIDTH=5
NVG_VIEW_TANGENT = math.tan(math.radians(58 / 2))

def mount_height(mount,posture='standing'):
    values={'head':(1.65,1.15,.32),'belt':(1,.65,.22)}.get(mount,(1.2,.8,.28))
    return values[{'standing':0,'sitting':1,'prone':2}.get(posture,0)]


def mount_forward(mount, posture='standing'):
    if posture == 'prone':
        return {'head': .80, 'belt': .42}.get(mount, .74)
    return .35

NAMES={'фонарик':'hand','улучшенный фонарик':'improved','налобный фонарик':'head','налобный фонарь':'head'}
GLOW_COLORS = {'#dcf0aa', '#f9666b', '#68beff', '#ffd265'}
DEFAULT_GLOW_COLOR = '#dcf0aa'
PDA_SCREEN_COLOR = '#b6ded0'


def glow(item):
    return str((item or {}).get('name') or '').strip().casefold() in {'светящаяся палочка','хис'}


def _take_single_glow(parent, index):
    item = parent[index]
    if item.get('quantity', 1) <= 1:
        return item
    item['quantity'] -= 1
    single = {**deepcopy(item), 'quantity': 1, 'id': str(uuid4())}
    parent.insert(index + 1, single)
    return single


def glow_range(item):
    return 8 if str((item or {}).get('name') or '').strip().casefold()=='хис' else 5


def glow_duration(item):
    return 1800 if str((item or {}).get('name') or '').strip().casefold()=='хис' else 600


def glow_color(item):
    color = (item.get('glowState') or {}).get('color')
    return color if isinstance(color, str) and color in GLOW_COLORS else DEFAULT_GLOW_COLOR


def definition(item):
    from app.services.electronics import is_dosimeter
    if is_dosimeter(item):return 'dosimeter'
    attrs=(item or {}).get('attributes') or {}
    kind=attrs.get('portable_light') or NAMES.get(str((item or {}).get('name') or '').strip().casefold())
    if attrs.get('flashlight') or (str((item or {}).get('name') or '').strip().casefold()=='фонарик'
            and ((item or {}).get('category')=='weapon_module' or (item or {}).get('slotType')=='handguard')):kind='module'
    if glow(item):return 'glow'
    if attrs.get('device_kind') == 'pda' or str(attrs.get('catalog_name') or (item or {}).get('name') or '').strip().casefold()=='кпк':return 'pda'
    return kind if kind in {'hand','improved','head','module'} else None


def walk(data,all_items=False):
    result=[]
    def visit(value,path):
        if isinstance(value,list):
            for index,item in enumerate(value):visit(item,path+[index])
        elif isinstance(value,dict):
            if all_items or definition(value):result.append((path,value))
            for key in ('contents','pouches','installedModules'):
                if isinstance(value.get(key),list):visit(value[key],path+[key])
            if all_items:
                for key in ('installedMagazine','loadedGrenade'):
                    if isinstance(value.get(key),dict):visit(value[key],path+[key])
                for key in ('fixedAmmo','ammo'):
                    if isinstance(value.get(key),list):visit(value[key],path+[key])
    for key,items in (data.get('inventory') or {}).items():visit(items,['inventory',key])
    for key,item in (data.get('equipment') or {}).items():visit(item,['equipment',key])
    visit(data.get('weapons') or [],['weapons'])
    return result


def bindings(data):
    return (((data or {}).get('health') or {}).get('combatMeta') or {}).get('portableLights') or []


def nvg_items(data):
    return [(path,item) for path,item in walk(data,all_items=True)
            if item.get('slotType')=='nvg' or (item.get('attributes') or {}).get('night_vision')]


def nvg_on(item):
    return item.get('active',True) and item.get('enabled',True) and not item.get('raised',False)


def head_light_mount(data, path, item):
    from app.services.equipment_modifications import helmet_light_mount, visor_light_mount
    from app.services.helmet_compatibility import has_rigid_shell

    if helmet_light_mount(data, path, item):
        return 'headlamp_shroud'
    if visor_light_mount(data, path):
        return 'headlamp_visor' if definition(item) == 'head' else 'flashlight_visor'
    installed = path and path[-2] == 'installedModules'
    if not installed and definition(item) == 'head' and not has_rigid_shell(
            (data.get('equipment') or {}).get('helmet')):
        return 'headlamp'
    return None


def _light_model(data, path, item, mount, hand=None):
    if mount == 'head' or mount is None and item.get('slotType') == 'light' and path[-2] == 'installedModules':
        return head_light_mount(data, path, item)

    kind = definition(item)
    if mount not in {'hand', 'belt'} or kind not in {'glow', 'hand', 'improved', 'head'}:
        return None
    if mount == 'belt' and not belt_light_mount(data, path, item):
        return None
    shape = ('his' if glow_range(item) == 8 else 'glowstick') if kind == 'glow' else 'flashlight'
    suffix = '_left' if mount == 'hand' and hand == 'left' else ''
    return f'{shape}_{mount}{suffix}'


def _light_hands(data, prepared, actor):
    hands = {binding['id']: binding.get('hand') for binding in prepared
             if binding.get('mount') == 'hand' and binding.get('id')}
    if any(side not in SIDES for side in hands.values()):
        # Для старых сохранений используем то же распределение, что и в инвентаре.
        hands.update((entry['item']['id'], entry['sides'][0])
                     for entry in hand_layout(data, actor) if entry['kind'] == 'light')
    return hands


def validate_worn_headlamp(current, updated):
    from app.services.helmet_compatibility import has_rigid_shell
    if has_rigid_shell((current.get('equipment') or {}).get('helmet')) or not has_rigid_shell(
            (updated.get('equipment') or {}).get('helmet')):
        return
    worn = {binding.get('id') for binding in bindings(current) if binding.get('mount') == 'head'}
    if any(item.get('id') in worn and definition(item) == 'head' and path[-2] != 'installedModules'
           for path, item in walk(updated)):
        raise ValidationError('Сначала снимите налобный фонарь с ремешком')


def equipped_device_visuals(data, active_sources, *, actor=None, objects=None, jammers=None):
    """Публичные модели подготовленных и установленных приборов."""
    from app.services.equipment_modifications import helmet_module_available

    active = {source['id']: source for source in active_sources if not source.get('ignition_aura')}
    prepared = {binding.get('id'): binding for binding in bindings(data) if binding.get('id')}
    hands = _light_hands(data, prepared.values(), actor)
    helmet = (data.get('equipment') or {}).get('helmet')
    has_helmet_modules = isinstance(helmet, dict) and bool(helmet.get('installedModules'))
    models = {}
    if prepared or has_helmet_modules:
        for path, item in walk(data):
            binding = prepared.get(item.get('id'), {})
            if not (model := _light_model(data, path, item, binding.get('mount'), hands.get(item.get('id')))):
                continue
            source = active.get(item.get('id'))
            models[model] = source.get('color', '#ffe5b5') if source else None

    if has_helmet_modules:
        mounted = [item for path, item in nvg_items(data) if helmet_module_available(data, path)]
        active_nvg = None
        if any(nvg_on(item) and (item.get('lightPower') or {}).get('uses_left', 10) > 0 for item in mounted):
            from app.services.artifact_jamming import for_actor
            from app.services.weapon_modules import active_nvg_module
            jammed_by = for_actor(actor, sources=jammers, objects=objects) if actor is not None else None
            active_nvg = active_nvg_module(data, jammed_by=jammed_by)
        for item in mounted:
            name = str((item.get('attributes') or {}).get('source_name') or item.get('name') or '').casefold()
            model = next((key for word, key in (
                ('пнв-1п', 'pnv1p'), ('сидр', 'sidr'), ('supernova', 'supernova'),
            ) if word in name), None)
            if model:
                models[model + ('_raised' if item.get('raised') else '')] = '#9ee867' if item is active_nvg else None
    if (pda := held_pda(data)) is not None:
        from app.services.artifact_effects import device_block_reason
        from app.services.artifact_jamming import for_actor

        status = pda_state(pda)
        jammed_by = for_actor(actor, sources=jammers, objects=objects) if actor is not None else None
        powered = status['on'] and status['charge_percent'] > 0 and not device_block_reason(
            data, pda, jammed_by=jammed_by)
        models['pda_hand'] = PDA_SCREEN_COLOR if powered else None
    return models


def power(item):
    from app.services.combat import CombatService
    state=item.setdefault('lightPower',{'uses_left':10,'elapsed_seconds':0})
    state['uses_left']=max(0,min(10,CombatService._coerce_int(state.get('uses_left'),10)))
    state['elapsed_seconds']=max(0,min(599,CombatService._coerce_float(state.get('elapsed_seconds'),0)))
    return state


def preserve(current,incoming):
    from app.services.electronics import preserve as preserve_electronics
    preserve_electronics(current,incoming)
    power_cells.preserve(current,incoming)
    old=(((current or {}).get('health') or {}).get('combatMeta') or {})
    meta=incoming.setdefault('health',{}).setdefault('combatMeta',{})
    if 'pdaDynamo' in old:meta['pdaDynamo']=deepcopy(old['pdaDynamo'])
    else:meta.pop('pdaDynamo',None)
    if 'heldPda' in old:meta['heldPda']=deepcopy(old['heldPda'])
    else:meta.pop('heldPda',None)
    if 'portableLights' in old:meta['portableLights']=deepcopy(old['portableLights'])
    else:meta.pop('portableLights',None)
    states={item.get('id'):item.get('lightPower') for _,item in walk(current or {}) if item.get('id')}
    for _,item in walk(incoming):
        if item.get('id') in states:
            if states[item['id']] is None:item.pop('lightPower',None)
            else:item['lightPower']=deepcopy(states[item['id']])
    old_glow={item.get('id'):item.get('glowState') for _,item in walk(current or {}) if glow(item) and item.get('id')}
    for _,item in walk(incoming):
        if glow(item) and item.get('id') in old_glow:
            if old_glow[item['id']] is None:item.pop('glowState',None)
            else:item['glowState']=deepcopy(old_glow[item['id']])
    def pda_identity(path,item):return item.get('id') or (tuple(path),item.get('templateId'),item.get('name'))
    old_pda={pda_identity(path,item):item.get('pdaState') for path,item in walk(current or {})
        if definition(item)=='pda'}
    old_network={pda_identity(path,item):item.get('pdaNetwork') for path,item in walk(current or {}) if definition(item)=='pda'}
    for path,item in walk(incoming):
        if definition(item)=='pda' and pda_identity(path,item) in old_pda:
            previous=old_pda[pda_identity(path,item)]
            if previous is None:item.pop('pdaState',None)
            else:item['pdaState']=deepcopy(previous)
        if definition(item)=='pda':
            identity_key=pda_identity(path,item);network=old_network.get(identity_key)
            if identity_key not in old_network:item['pdaNetwork']={'account_id':None}
            elif network is None:item.pop('pdaNetwork',None)
            else:item['pdaNetwork']=deepcopy(network)
    def identity(path,item):return item.get('id') or (*path,item.get('templateId'),item.get('name'))
    previous={identity(path,item):item for path,item in nvg_items(current or {})}
    belt=(((current or {}).get('equipment') or {}).get('belt') or {})
    primary=(belt.get('storedItem') or {}).get('savedAttributes') or {}
    for key,stored in (('storedItem',primary),('extraStoredItem',belt.get('extraStoredItem') or {})):
        for index,module in enumerate(stored.get('installedModules') or []):
            if isinstance(module,dict) and (module.get('slotType')=='nvg' or (module.get('attributes') or {}).get('night_vision')):
                path=['equipment','belt',key,'installedModules',index]
                previous[identity(path,module)]=module
    for path,item in nvg_items(incoming):
        old=previous.get(identity(path,item))
        if old:
            for key in ('lightPower','active','enabled','raised'):
                if key in old:item[key]=deepcopy(old[key])
                else:item.pop(key,None)
        else:item['lightPower']={'uses_left':10,'elapsed_seconds':0}


def held_hand(data):
    return bool(occupied_hands(data))


def occupied_hands(data):
    return len({side for entry in hand_layout(data) if entry['kind'] in {'light', 'heldPda', 'pdaDynamo'}
                for side in entry['sides']})


def belt_light_mount(data,path,item=None):
    from app.services.equipment_modifications import rule
    belt=(data.get('equipment') or {}).get('belt') or {}
    if not rule(belt,'belt_light_mount') or belt.get('protectionDisabled'):return False
    if not isinstance(path,list) or not (path[:2] in (['inventory','pockets'],['inventory','backpack'])
            or path[:3] in (['equipment','belt','pouches'],['equipment','vest','pouches'])):return False
    if item is None:item=next((entry for entry_path,entry in walk(data) if entry_path==path),None)
    return definition(item) in {'hand','improved','head','glow'}


def belt_light_items(data):
    """Масса закреплённых источников, ещё не учтённая как содержимое подсумков пояса."""
    ids={binding.get('id') for binding in bindings(data) if binding.get('mount')=='belt'}
    return [item for path,item in walk(data) if item.get('id') in ids and belt_light_mount(data,path,item)
        and path[:3]!=['equipment','belt','pouches']]


def held_pda(data):
    identity=(((data.get('health') or {}).get('combatMeta') or {}).get('heldPda') or {}).get('id')
    if not identity:
        return None
    return next((item for _,item in walk(data) if item.get('id')==identity and definition(item)=='pda'),None)


def dynamo_device(data):
    from app.services.equipment_modifications import installed
    identity=(((data.get('health') or {}).get('combatMeta') or {}).get('pdaDynamo') or {}).get('id')
    return next((item for _,item in walk(data) if identity and item.get('id')==identity and definition(item)=='pda'
        and not pda_state(item).get('broken') and any(mod.get('ruleId')=='pda-b7' for mod in installed(item))),None)


def pda_state(item):
    stored=item.get('pdaState') if isinstance(item,dict) else None
    if not isinstance(stored,dict):return {'on':True,'charge_percent':100.0}
    charge=stored.get('charge_percent',100)
    charge=float(charge) if type(charge) in {int,float} and math.isfinite(charge) else 0.0
    return {'on':stored.get('on') is not False and not stored.get('broken'),'charge_percent':max(0.0,min(100.0,charge)),
        **({'broken':True} if stored.get('broken') else {})}


def pda_ready(data, *, jammed_by=None):
    from app.services.artifact_effects import device_block_reason
    return any(pda_state(item)['on'] and pda_state(item)['charge_percent']>0
        and not device_block_reason(data,item,jammed_by=jammed_by) for _,item in walk(data) if definition(item)=='pda')


def advance_pda(data,seconds):
    if seconds<=0:return False
    changed=False
    for _,item in walk(data):
        if definition(item)!='pda':continue
        state=pda_state(item)
        if not state['on'] or state['charge_percent']<=0:continue
        from app.services.equipment_modifications import installed
        endurance=2 if any(mod.get('ruleId')=='pda-b4' for mod in installed(item)) else 1
        jammer=bool((item.get('pdaNetwork') or {}).get('jammer_on') and any(mod.get('ruleId')=='pda-b16' for mod in installed(item)))
        state['charge_percent']=max(0.0,state['charge_percent']-seconds/(7200*endurance)-(seconds*100/60 if jammer else 0))
        if not state['charge_percent'] and item.get('pdaNetwork'):item['pdaNetwork']['jammer_on']=False
        item['pdaState']=state;changed=True
    meta=(data.get('health') or {}).get('combatMeta') or {}
    charging=meta.get('pdaDynamo')
    if charging:
        from app.services.artifact_effects import device_block_reason
        device=dynamo_device(data)
        if not device or device_block_reason(data,device):meta.pop('pdaDynamo',None)
        else:
            elapsed=max(0,float(charging.get('elapsed_seconds',0)))+seconds
            minutes=int(elapsed//60);charging['elapsed_seconds']=elapsed%60
            status=pda_state(device);status['charge_percent']=min(100,status['charge_percent']+minutes)
            device['pdaState']=status
            if status['charge_percent']>=100:meta.pop('pdaDynamo',None)
        changed=True
    return changed


def advance_glow(data,seconds):
    changed=False
    items={item.get('id'):item for _,item in walk(data) if glow(item)}
    for item in items.values():
        state=item.get('glowState')
        if not isinstance(state,dict) or not state.get('activated'):continue
        before=state.get('remaining_seconds',0)
        state['remaining_seconds']=max(0,float(before)-max(0,seconds))
        changed=changed or state['remaining_seconds']!=before
    for binding in bindings(data):
        item=items.get(binding.get('id'))
        if item and binding.get('on') and (item.get('glowState') or {}).get('remaining_seconds',0)<=0:
            binding['on']=False;changed=True
    return changed


def advance_ground(location_id,seconds):
    from app.extensions import socketio
    from app.schemas.location import LocationObjectSchema
    updated=[]
    for obj in LocationObject.query.filter_by(location_id=location_id).all():
        if not (obj.properties or {}).get('contents'):continue
        props=deepcopy(obj.properties or {})
        ground_inventory = {'backpack': props['contents'], 'pockets': []}
        changed=advance({'inventory': ground_inventory},seconds)
        if changed:
            props['contents'].extend(ground_inventory['pockets'])
            obj.properties=props;updated.append(obj)
            db.session.flush()
            socketio.emit('location_object_updated',{'location_id':location_id,
                'object':LocationObjectSchema().dump(obj)},room=f'location_{location_id}')
    return updated


def _advance_power(state,binding,seconds,battle_end):
    if binding.get('on'):
        elapsed=max(0,float(state.get('elapsed_seconds') or 0))+max(0,seconds)
        used=int(elapsed//600)
        state['uses_left']=max(0,int(state.get('uses_left',10))-used)
        state['elapsed_seconds']=elapsed%600 if state['uses_left'] else 0
        if seconds>0:binding['period_used']=bool(state['elapsed_seconds']) if used else True
        if state['uses_left']==0:binding['on']=False
    if battle_end and (binding.get('battle_used') or binding.get('on')) and binding.get('period_used',True):
        state['uses_left']=max(0,int(state.get('uses_left',10))-1)
        state['elapsed_seconds']=0;binding['battle_used']=False;binding['period_used']=False
        if not state['uses_left']:binding['on']=False


def advance(data,seconds=0,*,battle_end=False):
    items={item.get('id'):(path,item) for path,item in walk(data)}
    from app.services.equipment_care import advance as advance_care
    changed=advance_care(data,seconds)
    from app.services.electronics import advance as advance_electronics
    changed=advance_electronics(data,seconds) or changed
    changed=advance_glow(data,seconds) or changed
    changed=advance_pda(data,seconds) or changed
    for binding in bindings(data):
        path,item=items.get(binding.get('id'),(None,None))
        if not item:continue
        mount = binding.get('mount')
        if binding.get('on') and (mount == 'belt' and not belt_light_mount(data,path,item)
                                 or mount == 'head' and not head_light_mount(data,path,item)):
            binding['on']=False;changed=True
        if glow(item) or definition(item)=='pda':continue
        state=power(item);before=deepcopy((state,binding))
        _advance_power(state,binding,seconds,battle_end)
        if 'scheduled_on' in state:state['scheduled_on']=binding.get('on',False)
        changed=changed or before!=(state,binding)
    bound_ids={entry.get('id') for entry in bindings(data)}
    for identity,(_,item) in items.items():
        if identity in bound_ids or not (item.get('lightPower') or {}).get('scheduled_on'):continue
        status=power(item);before=deepcopy(status);binding={'on':True}
        _advance_power(status,binding,seconds,battle_end)
        status['scheduled_on']=binding['on'];changed=changed or before!=status
    for path,item in nvg_items(data):
        state=power(item);before=deepcopy(item)
        mounted=path[:3]==['equipment','helmet','installedModules']
        binding={key:state[key] for key in ('battle_used','period_used') if key in state}
        binding['on']=bool(mounted and nvg_on(item))
        _advance_power(state,binding,seconds,battle_end)
        for key in ('battle_used','period_used'):
            if key in binding:state[key]=binding[key]
        if not state['uses_left']:item['active']=False
        changed=changed or before!=item
    from app.services.electronics import items as electronic_items
    for _, item in electronic_items(data):
        if not item.get('rechargeableBattery'):
            continue
        state_key, charge_key = {
            'pda': ('pdaState', 'charge_percent'),
            'dosimeter': ('deviceState', 'remaining_seconds'),
        }.get(definition(item), ('lightPower', 'uses_left'))
        if (item.get(state_key) or {}).get(charge_key) == 0:
            changed = power_cells.eject(data, item, 0) or changed
    return changed


def used_in_battle(data):
    return any(binding.get('battle_used') for binding in bindings(data)) or any(
        (item.get('lightPower') or {}).get('battle_used') for _, item in nvg_items(data)
    )


def start_battle(data):
    changed=(data.get('health',{}).get('combatMeta',{}).pop('pdaDynamo',None) is not None)
    for binding in bindings(data):
        if binding.get('mount')=='belt' and binding.get('on'):
            path,item=next(((path,item) for path,item in walk(data) if item.get('id')==binding.get('id')),(None,None))
            if not belt_light_mount(data,path,item):binding['on']=False;changed=True
        if binding.get('on'):
            binding['battle_used']=binding['period_used']=True;changed=True
    for path,item in nvg_items(data):
        if path[:3]==['equipment','helmet','installedModules'] and nvg_on(item) and power(item)['uses_left']:
            power(item).update(battle_used=True,period_used=True);changed=True
    return changed


def _advance_lobby_devices(lobby,seconds):
    from app.services.equipment_care import has_timers
    updated=[]
    for character in LobbyCharacter.query.filter_by(lobby_id=lobby.id).all():
        has_glow=any(glow(item) and (item.get('glowState') or {}).get('remaining_seconds',0)>0
            for _,item in walk(character.data or {}))
        has_pda=any(definition(item)=='pda' for _,item in walk(character.data or {}))
        has_dosimeter=any(definition(item)=='dosimeter' for _,item in walk(character.data or {}))
        has_scheduled=any((item.get('lightPower') or {}).get('scheduled_on') for _,item in walk(character.data or {}))
        if not bindings(character.data) and not nvg_items(character.data or {}) and not has_timers(character.data or {}) and not has_glow and not has_pda and not has_dosimeter and not has_scheduled:continue
        data=deepcopy(character.data or {})
        if advance(data,seconds):
            character.data=data;flag_modified(character,'data');updated.append(character)
    if seconds>0:
        for location in Location.query.filter_by(lobby_id=lobby.id).all():advance_ground(location.id,seconds)
    return updated


def advance_lobby(lobby,seconds):
    from app.services.item_controllers import advance as advance_controllers,next_due
    from app.services.pda_access import advance as advance_access,next_due as next_access
    from app.services.pda_spam import advance as advance_spam,next_due as next_spam
    from app.services.generators import advance_lobby as advance_generators
    advance_generators(lobby, seconds)
    remaining=max(0,seconds);updated={}
    while remaining>0:
        step=min(next_due(lobby.id,remaining),next_access(lobby.id,remaining),next_spam(lobby.id,remaining))
        for character in _advance_lobby_devices(lobby,step):updated[character.id]=character
        for result in advance_controllers(lobby.id,step):
            for identity in result.get('affected_character_ids',[]):
                character=db.session.get(LobbyCharacter,identity)
                if character:updated[identity]=character
        advance_access(lobby.id,step)
        for character in advance_spam(lobby,step):updated[character.id]=character
        remaining=max(0,remaining-step)
    return list(updated.values())


def ready_sources(actor,*,objects=None,jammers=None):
    from app.services.combat import CombatService
    from app.services.artifact_effects import device_block_reason, ignition_aura_range
    from app.services.artifact_jamming import for_actor
    data=(actor.character.data if actor.character else {}) or {}
    result=[]
    radius=ignition_aura_range(data)
    if radius and not actor.gm_hidden:
        height=mount_height('belt',actor.posture)
        result.append({'id':f'ignition-aura-{actor.id}','mount':'belt','radial':True,'improved':True,
            'ignition_aura':True,'range':radius,'mount_height':height,
            'x':actor.pos_x+.5,'z':actor.pos_y+.5,'floor_level':actor.floor_level or 0,
            'y':CombatService.physical_position(actor,objects=objects)['height']+height})
    prepared = bindings(data)
    active=[binding for binding in prepared if binding.get('on')]
    if not active:return result
    hands = _light_hands(data, prepared, actor)
    jammed_by=for_actor(actor,sources=jammers,objects=objects)
    items = {item.get('id'): (path, item) for path, item in walk(data)}
    weapons=data.get('weapons') or [];primary=actor.drawn_weapon_index
    for binding in active:
        path, item = items.get(binding.get('id'), (None, None))
        if not item or device_block_reason(data,item,jammed_by=jammed_by):continue
        if glow(item):
            if (item.get('glowState') or {}).get('remaining_seconds',0)<=0:continue
        elif (item.get('lightPower') or {}).get('uses_left',10)<=0:continue
        mount=binding.get('mount')
        if mount=='belt' and not belt_light_mount(data,path,item):continue
        if mount == 'head' and not head_light_mount(data, path, item):
            continue
        if mount in {'weapon','taped'} and not (type(primary) is int and 0<=primary<len(weapons)
                and weapons[primary].get('id')==binding.get('weapon_id')):continue
        facing=math.hypot(actor.facing_x or 0,actor.facing_y or 0) or 1
        radial=glow(item)
        forward = mount_forward(mount, actor.posture) if not radial else 0
        hand = (hands.get(binding['id']) or 'right') if mount == 'hand' else None
        model = _light_model(data, path, item, mount, hand)
        result.append({'id':binding['id'],'mount':mount,'improved':definition(item)=='improved' or radial,
            'radial':radial,'range':glow_range(item) if radial else BEAM_RANGE,'end_width':BEAM_END_WIDTH,'mount_height':mount_height(mount,actor.posture),
            **({'color': glow_color(item)} if radial else {}),
            **({'visual_model': model} if model else {}),
            **({'hand': hand} if hand else {}),
            'x':actor.pos_x+.5+forward*(actor.facing_x or 0)/facing,
            'z':actor.pos_y+.5+forward*(actor.facing_y or 0)/facing,
            'y':CombatService.physical_position(actor,objects=objects)['height']+
                mount_height(mount,actor.posture),
            'facing_x':actor.facing_x,'facing_y':actor.facing_y,'floor_level':actor.floor_level or 0})
    return result


def ground_sources(location_id,objects=None):
    sources=[]
    objects=objects if objects is not None else LocationObject.query.filter_by(location_id=location_id).all()
    for obj in objects:
        if obj.type!='ground_item':continue
        for item in (obj.properties or {}).get('contents') or []:
            if not glow(item) or (item.get('glowState') or {}).get('remaining_seconds',0)<=0:continue
            sources.append({'id':f'ground-glow-{obj.id}-{item.get("id")}', 'mount':'ground',
                'radial':True,'improved':True,'range':glow_range(item),'color':glow_color(item),'x':obj.tile_x+.5,'z':obj.tile_y+.5,
                'y':.15,'floor_level':(obj.properties or {}).get('floor_level',0)})
    return sources


def active_his_sources(location_id):
    """Непрерывные звуковые источники ХИС для проверок и будущей аудиосистемы."""
    result=[]
    for actor in LocationCharacter.query.filter_by(location_id=location_id).all():
        if not actor.character:continue
        seen=set()
        for _,item in walk(actor.character.data or {},True):
            if str(item.get('name') or '').strip().casefold()!='хис':continue
            if (item.get('glowState') or {}).get('remaining_seconds',0)<=0:continue
            identity=item.get('id') or id(item)
            if identity in seen:continue
            seen.add(identity)
            result.append({'id':f'his-{actor.id}-{identity}','kind':'conversation','continuous':True,
                'x':actor.pos_x+.5,'z':actor.pos_y+.5,'floor_level':actor.floor_level or 0,
                'remaining_seconds':item['glowState']['remaining_seconds'],'holder_character_id':actor.character_id})
    for obj in LocationObject.query.filter_by(location_id=location_id,type='ground_item').all():
        for item in (obj.properties or {}).get('contents') or []:
            if str(item.get('name') or '').strip().casefold()!='хис':continue
            if (item.get('glowState') or {}).get('remaining_seconds',0)<=0:continue
            result.append({'id':f'his-ground-{obj.id}-{item.get("id") or "item"}',
                'kind':'conversation','continuous':True,'x':obj.tile_x+.5,'z':obj.tile_y+.5,
                'floor_level':(obj.properties or {}).get('floor_level',0),
                'remaining_seconds':item['glowState']['remaining_seconds'],'holder_character_id':None})
    return result


def covers(actor,target,*,objects=None,jammers=None,sources=None):
    from app.services.combat import CombatService
    if sources is None:
        sources=ready_sources(actor,objects=objects,jammers=jammers)
    if actor.id==target.id:return [source for source in sources if source.get('ignition_aura')]
    if not sources:return []
    # Проверка тела и перекрытий использует действующую геометрию света/взрывов.
    dx=target.pos_x-actor.pos_x;dz=target.pos_y-actor.pos_y
    dy=CombatService.physical_position(target,objects=objects)['height']-CombatService.physical_position(actor,objects=objects)['height']
    length=math.sqrt(dx*dx+dz*dz+dy*dy)
    fx, fz = actor.facing_x or 0, actor.facing_y or 0
    facing = math.hypot(fx, fz)
    dot = (dx * fx + dz * fz) / (length * facing) if length > 1e-9 and facing else 1
    visible=[]
    for source in sources:
        if length>source['range']+1e-9:
            continue
        if source.get('ignition_aura'):
            if (actor.floor_level or 0)==(target.floor_level or 0):
                visible.append(source)
        elif source.get('radial'):
            visible.append(source)
        elif facing:
            angle=math.atan(source['end_width']/2/source['range'])
            if dot>=math.cos(angle)-1e-9:
                visible.append(source)
    if not visible:return []
    if CombatService._cover_analysis(actor.location_id,actor,target,objects=objects).get('zones',{}).get('head'):
        return []
    return visible


def _flashlight_view(target, source, eye_height):
    """Строгая доля луча в оптике и отдельный визуальный ореол у её края."""
    fx, fz = target.facing_x or 0, target.facing_y or 0
    length = math.hypot(fx, fz)
    fx, fz = (fx / length, fz / length) if length else (0, 1)
    dx, dz = source['x'] - target.pos_x - .5, source['z'] - target.pos_y - .5
    depth = dx * fx + dz * fz
    if depth <= 0:
        return 0, 0
    screen_x = (dx * fz - dz * fx) / depth
    screen_y = (source['y'] - eye_height) / depth
    radius = source['end_width'] / (2 * source['range'])
    distance = math.hypot(screen_x, screen_y)
    view = NVG_VIEW_TANGENT
    # У близкого источника ореол виден немного дальше границы самого луча.
    halo = max(0, min(1, (view + radius + .22 - distance) / .22))
    spill = .42 * halo * halo * max(0, 1 - depth / 7)
    if distance >= view + radius:
        return 0, spill
    if distance <= abs(view - radius):
        return min(1, (view / radius)**2), spill
    # Площадь пересечения двух кругов равна сумме двух круговых сегментов.
    a = math.acos(max(-1, min(1, (distance**2 + radius**2 - view**2) / (2 * distance * radius))))
    b = math.acos(max(-1, min(1, (distance**2 + view**2 - radius**2) / (2 * distance * view))))
    area = radius**2 * (a - math.sin(2 * a)/2) + view**2 * (b - math.sin(2 * b)/2)
    return area / (math.pi * radius**2), spill


def _night_vision_flashlight(target, source, eye_height, objects):
    from app.services.combat import CombatService

    dx, dz = target.pos_x + .5 - source['x'], target.pos_y + .5 - source['z']
    fx, fz = source['facing_x'] or 0, source['facing_y'] or 0
    facing = math.hypot(fx, fz)
    if not facing or math.hypot(dx, eye_height - source['y'], dz) > source['range']:
        return None
    depth = (dx * fx + dz * fz) / facing
    if depth <= 0:
        return None
    # Проверяем направление от линзы. Ближний край учитывает ширину лица.
    side = abs(dx * fz - dz * fx) / facing
    width = depth * source['end_width'] / (2 * source['range'])
    if side >= width + .13:
        return None
    coverage, spill = _flashlight_view(target, source, eye_height)
    strength = max(coverage, spill) * min(1, (width + .13 - side) / .13)
    if strength <= 0:
        return None
    emitter = SimpleNamespace(pos_x=source['x'] - .5, pos_y=source['z'] - .5, floor_level=source['floor_level'])
    if CombatService._cover_analysis(target.location_id, emitter, target, objects=objects,
                                    eye_ray=(source['y'], eye_height))['zones'].get('point'):
        return None
    return {
        'coverage': coverage, 'strength': strength, 'centered_beam': side <= width,
        'id': source['id'], 'x': source['x'], 'y': source['y'], 'z': source['z'],
    }


def illumination(target,*,actors=None,objects=None,jammers=None,nvg=False,combat_state=None):
    from app.services.combat import CombatService
    if not getattr(target,'location_id',None) or not getattr(target,'location',None):
        return {'lit':False,'penalty':None,'base_dark':False,'direct_beam':False,'nvg_glare':None,'nvg_blindness':0}
    lights=[]
    if actors is None:
        from app.services.artifact_jamming import local_sources
        actors=LocationCharacter.query.filter_by(location_id=target.location_id).all()
        jammers=local_sources(target.location_id,actors) if jammers is None else jammers
    scene_objects=objects if objects is not None else LocationObject.query.filter_by(location_id=target.location_id).all()
    direct_beam = False
    glare = None
    blindness = 0
    participants = set(combat_state.turn_order or []) if combat_state and combat_state.status == 'active' else set()
    eye_height = None
    for actor in actors:
        sources = ready_sources(actor, objects=scene_objects, jammers=jammers)
        incoming = covers(actor, target, objects=scene_objects, sources=sources)
        lights.extend(incoming)
        if any(not source['radial'] for source in incoming) and CombatService._is_in_facing_arc(target, actor.pos_x, actor.pos_y):
            direct_beam = True
        if not nvg or actor.id == target.id or actor.gm_hidden:
            continue
        for source in sources:
            if source.get('radial'):
                continue
            if eye_height is None:
                eye_offset = {'sitting': 1.05, 'prone': .35}.get(target.posture, 1.65)
                eye_height = CombatService.physical_position(target, objects=scene_objects)['height'] + eye_offset
            exposure = _night_vision_flashlight(target, source, eye_height, scene_objects)
            if exposure is None:
                continue
            if glare is None or exposure['strength'] > glare['strength']:
                glare = exposure
            if exposure['centered_beam'] and exposure['coverage'] >= .5 and actor.id in participants and target.id in participants:
                blindness = 100
    from app.services.lighting_rules import _light_path_open
    for source in ground_sources(target.location_id,scene_objects):
        if source['floor_level']!=(target.floor_level or 0):continue
        if math.hypot(source['x']-target.pos_x-.5,source['z']-target.pos_y-.5)<=source['range'] and _light_path_open(
            (source['x'],source['z']),(target.pos_x+.5,target.pos_y+.5),scene_objects):lights.append(source)
    return {'lit':bool(lights),'penalty':0 if any(light['improved'] for light in lights) else 3 if lights else None,
        'base_dark':CombatService._is_dark_at_character(target.location,target,objects=scene_objects),
        'direct_beam':direct_beam, 'nvg_glare':glare, 'nvg_blindness':blindness}


def shooting(actor,target,fire_mode):
    from app.services.combat import CombatService
    from app.services.weapon_modules import uses_nvg
    from app.services.artifact_jamming import for_actor,local_sources
    people=LocationCharacter.query.filter_by(location_id=actor.location_id).all()
    jammers=local_sources(actor.location_id,people)
    scene_objects=LocationObject.query.filter_by(location_id=actor.location_id).all()
    jammed_by=for_actor(actor,sources=jammers,objects=scene_objects)
    nvg=uses_nvg(actor.character.data or {},jammed_by=jammed_by)
    light=illumination(target,actors=people,objects=scene_objects,jammers=jammers)
    state = LocationCombatState.query.filter_by(location_id=actor.location_id).first() if nvg else None
    incoming=illumination(actor,actors=people,objects=scene_objects,jammers=jammers,nvg=nvg,combat_state=state)
    facing=incoming['direct_beam']
    penalty=(1 if fire_mode=='aimed' else 3) if facing and not nvg else 0
    from app.services.lighting_rules import world_is_dark
    dark=world_is_dark(actor.location.lobby.game_time_minutes) or CombatService._is_dark_at_character(actor.location,actor,objects=scene_objects) or light['base_dark']
    return {'accuracy':-penalty if dark else 0, 'lit':light['lit'], 'improved':light['penalty']==0,
        'blinded':bool(incoming['nvg_blindness']), 'jammed_by':jammed_by}


def ergonomics(actor,weapon):
    from app.services.combat import CombatService
    character=getattr(actor,'character',None)
    data=character.data if character and isinstance(character.data,dict) else {}
    if any(binding.get('mount')=='taped' and binding.get('weapon_id')==weapon.get('id') for binding in bindings(data)):return -15
    if not held_hand(data):return 0
    return 0 if CombatService._is_pistol_weapon(weapon) else -25


def missing_templates(existing,subcategory=None):
    if subcategory:return []
    names={str(item.get('name') or '').strip().casefold() for item in existing if item.get('category')!='weapon_module'}
    return [{'id':-32001-index,'name':name,'category':'misc','subcategory':None,'price':price,'weight':.5,'volume':1,
        'compatible_ids':[],'description':f'Конус света: {BEAM_RANGE} м, ширина на конце {BEAM_END_WIDTH} м. Батарейка: 10 использований. Включить или выключить — 1 ОД.',
        'attributes':{'portable_light':kind}}
        for index,(name,kind,price) in enumerate([('Фонарик','hand',400),('Улучшенный фонарик','improved',1500),('Налобный фонарик','head',1500)])
        if name.casefold() not in names]


def hand_action_cost(data, path, item, *, ignition=False, hand=None, actor=None):
    from app.services.held_items import SIDES, switch_cost, validate_take
    from app.services.inventory_access import calculate_inventory_access

    identity = item.get('id')
    meta = ((data.get('health') or {}).get('combatMeta') or {})
    sides = SIDES if definition(item) == 'pda' else validate_take(data, actor, hand=hand)
    if identity and (meta.get('heldPda') or {}).get('id') == identity:
        return 0
    if identity and (meta.get('pdaDynamo') or {}).get('id') == identity:
        return switch_cost(data, identity, sides=sides, actor=actor)
    binding = next((entry for entry in bindings(data) if entry.get('id') == identity), None)
    if binding and binding.get('mount') == 'hand':
        # Перекладывание не требует повторно доставать уже удерживаемый прибор.
        return (1 if ignition or binding.get('hand', 'right') != sides[0] else 0) + switch_cost(data, identity, sides=sides, actor=actor)
    retrieval = int(calculate_inventory_access(data, path, item)['retrieval_action_points'])
    return (1 + retrieval if ignition else max(1, retrieval)) + switch_cost(data, identity, sides=sides, actor=actor)


@journaled(kind='portable_light')
@atomic_operation
def operate(character_id,user_id,payload):
    from app.services.character import CharacterService
    from app.services.combat import CombatService
    from app.services.inventory_access import calculate_inventory_access
    from app.services.held_items import stow_for_switch, stow_weapons, validate_take
    if not isinstance(payload,dict) or set(payload)-{'operation','path','mount','weapon_index','character_revision','battery_path','source_id','book_path','enabled','profile','color','hand'}:
        raise ValidationError('Некорректные параметры фонаря')
    color = payload.get('color')
    if 'color' in payload and (payload.get('operation') != 'ignite' or not isinstance(color, str) or color not in GLOW_COLORS):
        raise ValidationError('Выберите цвет до активации источника света')
    character=LobbyCharacter.query.filter_by(id=character_id).with_for_update().populate_existing().first()
    if not character:raise NotFoundError('Персонаж не найден')
    CharacterService.check_access(character,user_id,edit=True)
    if type(payload.get('character_revision')) is not int or payload['character_revision']!=character.revision:raise ConflictError()
    data=deepcopy(character.data or {});path=payload.get('path')
    selected=next((item for item_path,item in [*walk(data),*nvg_items(data)] if item_path==path),None)
    if not selected:raise ValidationError('Фонарь перемещён или отсутствует')
    if 'source_id' in payload and selected.get('id')!=payload['source_id']:raise ConflictError('Фонарь перемещён. Выберите его заново.')
    active = CombatService.active_combat_placements({character_id}, for_update=True)
    if len(active)>1:raise ValidationError('Персонаж участвует в нескольких боях')
    actor, state = active[0] if active else (None, None)
    if actor:
        is_gm=CombatService._ensure_access(actor.location,user_id)
        if state.current_location_character_id!=actor.id or not CombatService._can_end_turn_for_character(actor,user_id,is_gm=is_gm):
            raise PermissionDenied('Фонарём можно управлять только в свой ход')
        CombatService.ensure_character_can_act(actor)
    elif CombatService._character_condition(data)['state']!='active':raise ValidationError('Персонаж не может управлять фонарём')
    selected.setdefault('id',str(uuid4()));states=data.setdefault('health',{}).setdefault('combatMeta',{}).setdefault('portableLights',[])
    binding=next((item for item in states if item['id']==selected['id']),None)
    operation=payload.get('operation');cost=0
    hand_switch = ()
    hand = payload.get('hand')
    from app.services.electronics import burned
    if burned(selected) and operation not in {'prepare','stow','pda_hold','pda_stow','pda_dynamo_stop'}:
        raise ValidationError('Прибор сгорел: использование и ремонт невозможны')
    from app.services.artifact_effects import require_device_available
    from app.services.electronics import state as dosimeter_state
    switching_off=(operation=='dosimeter_toggle' and dosimeter_state(selected)['on']
        or operation=='pda_toggle' and pda_state(selected)['on']
        or operation=='toggle' and (binding and binding.get('on') or any(item is selected for _,item in nvg_items(data)) and nvg_on(selected)))
    if not switching_off and operation not in {'prepare','stow','battery','dosimeter_battery','pda_battery','pda_hold','pda_stow','pda_dynamo_stop'}:
        from app.services.artifact_jamming import for_character
        require_device_available(data,selected,jammed_by=for_character(character,actor=actor))
    if definition(selected)=='dosimeter':
        if selected.get('quantity',1)!=1:raise ValidationError('Разделите стопку дозиметров')
        from app.services.electronics import state as device_state,battery_duration
        dose_power=device_state(selected)
        dose_duration=battery_duration(selected)
        if operation=='dosimeter_toggle':
            if not dose_power['on'] and dose_power['remaining_seconds']<=0:raise ValidationError('Сначала замените батарейку дозиметра')
            dose_power['on']=not dose_power['on'];cost=1 if actor else 0
        elif operation=='dosimeter_battery':
            battery=CombatService._inventory_item_at_path(data,payload.get('battery_path'))
            if not power_cells.usable(battery):raise ValidationError('Выберите заряженную батарейку')
            if actor:
                if not CombatService._has_usable_free_hand(actor):raise ValidationError('Для замены батарейки нужна свободная рука')
                cost=3+int(calculate_inventory_access(data,payload['battery_path'],battery)['retrieval_action_points'])
            charge = power_cells.swap(data, selected, payload['battery_path'],
                dose_power['remaining_seconds'] * 100 / dose_duration)
            dose_power['remaining_seconds'] = dose_duration * charge / 100
        else:raise ValidationError('Выберите действие дозиметра')
        if actor and actor.action_points_current<cost:raise ValidationError('Недостаточно ОД для дозиметра')
        selected['deviceState']=dose_power
        if actor:actor.action_points_current-=cost
        character.data=data;flag_modified(character,'data')
        return character,actor,{'operation':operation,'action_points':cost,'source_id':selected['id']}
    if definition(selected)=='pda':
        if operation not in {'pda_toggle','pda_battery','pda_import_book','pda_dynamo_start','pda_dynamo_stop','pda_jammer','pda_hold','pda_stow','pda_wipe','pda_profile'}:
            raise ValidationError('Выберите действие с КПК')
        status=pda_state(selected)
        if status.get('broken') and operation not in {'pda_hold','pda_stow'}:raise ValidationError('КПК вышел из строя')
        if operation=='pda_profile':
            from app.services.pda_profiles import switch,active,require_owner
            from app.services.pda_accounts import _assign,account_for_device
            require_owner(selected, character.id)
            from app.services.pda_heartbeat import linked
            if not linked(character.lobby_id, selected, character.id):raise ValidationError('КПК заблокирован датчиком сердцебиения')
            if not status['on'] or status['charge_percent']<=0:raise ValidationError('Включите заряженный КПК')
            cost=3 if actor and active(selected)!=payload.get('profile') else 0
            if actor and actor.action_points_current<cost:raise ValidationError('Недостаточно ОД для переключения профиля')
            character.data=data
            _assign(character,selected,account_for_device(character,selected))
            switch(selected,payload.get('profile'))
        elif operation=='pda_wipe':
            from app.services.pda_wipe import erase
            if not status['on'] or status['charge_percent']<=0:raise ValidationError('Включите заряженный КПК')
            cost=3 if actor else 0
            if actor and actor.action_points_current<cost:raise ValidationError('Недостаточно ОД для очистки КПК')
            character.data=data
            details=erase(character.lobby_id,selected)
        elif operation in {'pda_hold','pda_stow'}:
            meta=data.setdefault('health',{}).setdefault('combatMeta',{})
            if operation=='pda_stow':
                if (meta.get('heldPda') or {}).get('id')!=selected['id']:raise ValidationError('Этот КПК не находится в руке')
                meta.pop('heldPda',None);cost=1 if actor else 0
                if selected in held_items(data):
                    from app.services.held_items import store_held
                    store_held(data, selected)
            elif (meta.get('heldPda') or {}).get('id')!=selected['id']:
                hand_switch = validate_take(data, actor, required_hands=2)
                cost = hand_action_cost(data, path, selected, actor=actor) if actor else 0
                stow_for_switch(data, selected['id'], sides=hand_switch, actor=actor)
                meta.pop('pdaDynamo', None)
                meta['heldPda']={'id':selected['id']}
        elif operation=='pda_jammer':
            from app.services.equipment_modifications import installed
            if not any(mod.get('ruleId')=='pda-b16' for mod in installed(selected)):raise ValidationError('На КПК нет глушилки')
            if type(payload.get('enabled')) is not bool:raise ValidationError('Выберите состояние глушилки')
            if not status['on'] or status['charge_percent']<=0:raise ValidationError('Включите заряженный КПК')
            network=selected.setdefault('pdaNetwork',{})
            cost=1 if actor and bool(network.get('jammer_on'))!=payload['enabled'] else 0
            network['jammer_on']=payload['enabled']
        elif operation in {'pda_dynamo_start','pda_dynamo_stop'}:
            meta=data.setdefault('health',{}).setdefault('combatMeta',{})
            if operation=='pda_dynamo_stop':
                if (meta.get('pdaDynamo') or {}).get('id')!=selected['id']:raise ValidationError('Динамо-машина этого КПК не используется')
                meta.pop('pdaDynamo',None)
            else:
                if actor:raise ValidationError('Динамо-машина недоступна в бою')
                from app.services.equipment_modifications import installed
                if not any(mod.get('ruleId')=='pda-b7' for mod in installed(selected)):raise ValidationError('На КПК нет динамо-машины')
                if status['charge_percent']>=100:raise ValidationError('КПК полностью заряжен')
                from app.services.weapon_grip import functional_arms
                present=LocationCharacter.query.filter_by(character_id=character_id).first()
                was_held=(meta.get('heldPda') or {}).get('id')==selected['id']
                if (held_hand(data) and not was_held) or meta.get('pdaDynamo'):raise ValidationError('Рука уже занята переносным устройством')
                if was_held:meta.pop('heldPda',None)
                elif present:
                    if not CombatService._has_usable_free_hand(present):raise ValidationError('Для динамо-машины нужна свободная рука')
                elif functional_arms(data)-int(bool(meta.get('heldWaterItem')))-int(bool(meta.get('bodyTransport')))-len(held_items(data))<1:
                    raise ValidationError('Для динамо-машины нужна свободная рука')
                meta['pdaDynamo']={'id':selected['id'],'elapsed_seconds':0}
        elif operation=='pda_toggle':
            if not status['on'] and status['charge_percent']<=0:
                raise ValidationError('Сначала замените батарейку КПК')
            status['on']=not status['on']
            cost=1 if actor else 0
        elif operation=='pda_import_book':
            if actor:raise ValidationError('Запись файла на КПК доступна вне боя')
            if not status['on'] or status['charge_percent']<=0:
                raise ValidationError('Для записи файла нужен включённый заряженный КПК')
            book_path=payload.get('book_path')
            book=next((item for item_path,item in walk(data,True) if item_path==book_path
                and item_path[:1]==['inventory'] and item_path[:len(path)]!=path),None)
            from app.services.item_template_lookup import resolve_item_template
            template=resolve_item_template(book,character.lobby_id) if book else None
            if not template or (template.attributes or {}).get('book_kind') not in {'skill','equipment'}:
                raise ValidationError('Выберите электронную книгу из инвентаря')
            from app.services.magazine import inventory_slot
            parent,index=inventory_slot(data,book_path)
            moved=deepcopy(book)
            quantity=book.get('quantity',1)
            if type(quantity) is not int or quantity<1:raise ValidationError('Некорректное количество книг')
            if quantity==1:parent.pop(index)
            else:
                book['quantity']=quantity-1
                moved['quantity']=1
                moved['id']=str(uuid4())
            moved['volume']=0
            selected.setdefault('contents',[]).append(moved)
            from app.services.pda_profiles import enabled as has_profiles,assign_file,active
            if has_profiles(selected):assign_file(selected,moved['id'],active(selected))
        else:
            battery=CombatService._inventory_item_at_path(data,payload.get('battery_path'))
            if not power_cells.usable(battery):
                raise ValidationError('Выберите заряженную батарейку для КПК')
            if actor:
                if held_pda(data) is selected:
                    validate_take(data, actor, required_hands=2)
                elif not CombatService._has_usable_free_hand(actor):
                    raise ValidationError('Для замены батарейки нужна свободная действующая рука')
                cost=3+int(calculate_inventory_access(data,payload['battery_path'],battery)['retrieval_action_points'])
            status['charge_percent'] = power_cells.swap(data, selected, payload['battery_path'], status['charge_percent'])
        if actor and actor.action_points_current<cost:
            raise ValidationError(f'Недостаточно ОД для КПК: нужно {cost}')
        if hand_switch:
            stow_weapons(data, [actor] if actor else LocationCharacter.query.filter_by(character_id=character_id).all(),
                         sides=hand_switch, actor=actor)
        selected['pdaState']=status
        if actor:actor.action_points_current-=cost
        character.data=data;flag_modified(character,'data')
        return character,actor,{'operation':operation,'action_points':cost,'source_id':selected['id'],
            **(details if operation=='pda_wipe' else {})}
    nvg=any(item is selected for _,item in nvg_items(data))
    if nvg:
        if path[:3]!=['equipment','helmet','installedModules'] or operation not in {'toggle','battery'}:
            raise ValidationError('Выберите установленный ПНВ и переключение или замену батарейки')
        from app.services.equipment_modifications import helmet_module_available
        if operation=='toggle' and not helmet_module_available(data,path):
            raise ValidationError('Сначала снимите ПНВ с разрушенного крепления')
        binding={'on':bool(nvg_on(selected)),**{key:power(selected)[key] for key in ('period_used','battle_used') if key in power(selected)}}
    if glow(selected) and operation not in {'ignite','prepare','stow'}:
        raise ValidationError('Одноразовый источник света нельзя выключить или перезарядить')
    if operation=='ignite':
        mounted = bool(binding and binding.get('mount') == 'belt')
        if not glow(selected) or (binding and not mounted) or selected.get('glowState'):
            raise ValidationError('Источник уже активирован')
        if mounted and not belt_light_mount(data, path, selected):
            raise ValidationError('Крепление на поясе недоступно')
        if not mounted and path[0]!='inventory':raise ValidationError('Выберите источник света в инвентаре')
        if not LocationCharacter.query.filter_by(character_id=character_id).first():
            raise ValidationError('Активировать источник света можно на подлокации')
        if mounted:
            validate_take(data, actor)
            if actor and not CombatService._has_usable_free_hand(actor):
                raise ValidationError('Для источника света нужна свободная действующая рука')
            cost = 1 if actor else 0
        else:
            hand_switch = validate_take(data, actor, hand=hand)
            cost = hand_action_cost(data, path, selected, ignition=True, hand=hand_switch[0], actor=actor) if actor else 0
            stow_for_switch(data, selected['id'], sides=hand_switch, actor=actor)
        from app.services.magazine import inventory_slot
        parent,index=inventory_slot(data,path)
        if not mounted:
            selected = _take_single_glow(parent, index)
        selected.setdefault('id',str(uuid4()))
        selected['glowState']={'activated':True,'remaining_seconds':glow_duration(selected)}
        if color is not None:
            selected['glowState']['color'] = color
        if mounted:
            binding['on'] = True
        else:
            states.append({'id':selected['id'],'mount':'hand','on':True,'hand':hand_switch[0]})
    if operation=='prepare':
        mount=payload.get('mount') or ('head' if definition(selected)=='head' else 'weapon' if definition(selected)=='module' else 'hand')
        previous=binding
        remount=bool(previous and previous.get('mount') in {'hand','belt'}
                     and mount in {'hand','belt'} and (mount=='hand' or previous.get('mount')=='hand'))
        if binding and not remount:raise ValidationError('Фонарь уже подготовлен')
        if mount not in {'hand','head','weapon','taped','belt'}:raise ValidationError('Выберите крепление фонаря')
        if mount=='belt':
            if not belt_light_mount(data,path,selected):raise ValidationError('Наденьте пояс с креплением для освещения')
            if any(entry.get('mount')=='belt' and entry.get('id')!=selected['id'] for entry in states):
                raise ValidationError('Сначала снимите другой источник света с пояса')
            if actor:
                if not remount and not CombatService._has_usable_free_hand(actor):raise ValidationError('Для крепления нужна свободная действующая рука')
                cost=3
        if actor and mount in {'head','taped'}:
            if not CombatService._has_usable_free_hand(actor):raise ValidationError('Для крепления нужна свободная действующая рука')
            cost=1+int(calculate_inventory_access(data,path,selected)['retrieval_action_points'])
        if mount == 'head':
            if not head_light_mount(data, path, selected):
                raise ValidationError('На шлем фонарь ставится только на «Крепление для ПНВ» или «Систему креплений» забрала')
            if any(entry.get('mount') == 'head' for entry in states):
                raise ValidationError('Сначала снимите другой налобный фонарь')
        if definition(selected)=='module' and mount!='weapon':raise ValidationError('Оружейный модуль крепится к оружию')
        glow_active = False
        if glow(selected):
            glow_state = selected.get('glowState') or {}
            glow_active = glow_state.get('remaining_seconds', 0) > 0
            if not (mount == 'belt' and (glow_active or not glow_state) or mount == 'hand' and glow_active):
                raise ValidationError('Этот источник света нельзя снова активировать')
            if not glow_state:
                from app.services.magazine import inventory_slot
                selected = _take_single_glow(*inventory_slot(data, path))
        binding={'id':selected['id'],'mount':mount,'on':not burned(selected) and bool(glow_active or (previous or {}).get('on') or (selected.get('lightPower') or {}).get('scheduled_on')),
            **{key:previous[key] for key in ('battle_used','period_used') if previous and key in previous}}
        if mount in {'weapon','taped'}:
            index=payload.get('weapon_index')
            weapons=data.get('weapons') or []
            if type(index) is not int or not 0<=index<len(weapons):raise ValidationError('Выберите оружие для фонаря')
            if mount=='weapon' and path[:3]!=['weapons',index,'installedModules']:raise ValidationError('Фонарь должен быть установлен модулем этого оружия')
            weapons[index].setdefault('id',str(uuid4()));binding['weapon_id']=weapons[index]['id']
        if mount=='hand':
            hand_switch = validate_take(data, actor, hand=hand)
            cost = hand_action_cost(data, path, selected, hand=hand_switch[0], actor=actor) if actor else 0
            was_lit = stow_for_switch(data, selected['id'], sides=hand_switch, actor=actor)
            binding['hand'] = hand_switch[0]
            if not actor and not glow(selected) and was_lit:
                binding['on'] = not burned(selected) and power(selected)['uses_left'] > 0
        if remount:states[:]=[entry for entry in states if entry.get('id')!=selected['id']]
        states.append(binding)
        if not glow(selected):power(selected)
    elif operation=='toggle':
        if not binding:raise ValidationError('Сначала подготовьте фонарь')
        if not binding.get('on') and binding.get('mount')=='belt' and not belt_light_mount(data,path,selected):
            raise ValidationError('Крепление на поясе недоступно')
        if not binding.get('on') and binding.get('mount')=='head' and not head_light_mount(data,path,selected):
            raise ValidationError('Сначала снимите фонарь с разрушенного или снятого крепления')
        if not binding.get('on') and power(selected)['uses_left']<=0:raise ValidationError('Батарейка фонаря разряжена')
        cost=1 if actor else 0;binding['on']=not binding.get('on')
        if 'scheduled_on' in power(selected):power(selected)['scheduled_on']=binding['on']
        if binding['on']:binding['period_used']=True
        if actor:binding['battle_used']=True
    elif operation in {'stow','battery'}:
        if actor:
            from app.services.weapon_grip import functional_arms
            if functional_arms(data)<1:raise ValidationError('Для смены батарейки или крепления нужна действующая рука')
            cost=1
        if operation=='stow':
            if not binding:raise ValidationError('Фонарь не подготовлен')
            if binding.get('mount')=='weapon':raise ValidationError('Оружейный модуль снимается через слот оружия')
            states[:]=[item for item in states if item['id']!=selected['id']]
            if selected in held_items(data):
                from app.services.held_items import store_held
                store_held(data, selected)
        else:
            battery=CombatService._inventory_item_at_path(data,payload.get('battery_path'))
            if not power_cells.usable(battery, flashlight=True):raise ValidationError('Выберите заряженную батарейку')
            if actor:
                if not CombatService._has_usable_free_hand(actor):raise ValidationError('Для замены батарейки нужна свободная действующая рука')
                cost+=int(calculate_inventory_access(data,payload['battery_path'],battery)['retrieval_action_points'])
            previous = power(selected)
            charge = power_cells.swap(data, selected, payload['battery_path'],
                max(0, (previous['uses_left'] * 600 - previous['elapsed_seconds']) / 60), flashlight=True)
            uses = math.ceil(charge / 10)
            selected['lightPower'] = {'uses_left': uses, 'elapsed_seconds': min(599.999, max(0, uses * 600 - charge * 60))}
    elif operation!='ignite':raise ValidationError('Неизвестное действие фонаря')
    if actor and actor.action_points_current<cost:raise ValidationError(f'Недостаточно ОД для фонаря: нужно {cost}')
    if nvg:
        selected['active']=binding['on'];selected['enabled']=True;selected['raised']=False
        for key in ('period_used','battle_used'):
            if key in binding:power(selected)[key]=binding[key]
    if hand_switch:
        if selected in held_items(data):
            data.setdefault('health', {}).setdefault('combatMeta', {}).setdefault('heldItemHands', {})[selected['id']] = hand_switch[0]
        stow_weapons(data, [actor] if actor else LocationCharacter.query.filter_by(character_id=character_id).all(),
                     sides=hand_switch, actor=actor)
    if actor:actor.action_points_current-=cost
    character.data=data;flag_modified(character,'data')
    return character,actor,{'operation':operation,'action_points':cost,'source_id':selected['id']}
