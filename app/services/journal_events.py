"""Связные записи боя: источник → цель → попадания → проверки результата."""
from app.services.journal_details import ZONES, number, SKIP

ORGANS={'heart':'сердце','brain':'мозг','skull':'череп','leftEye':'левый глаз','rightEye':'правый глаз',
        'leftEar':'левое ухо','rightEar':'правое ухо','nose':'нос','jaw':'челюсть','lungs':'лёгкие',
        'liver':'печень','stomach':'желудок','spine':'позвоночник'}
TRAUMA_NAMES={'fracture':'Перелом','concussion':'Контузия','hearing_damage':'Повреждение слуха',
    'bleeding':'Кровотечение','limb_loss':'Утрата конечности','amputation':'Ампутация',
    'mangled_limb':'Искореженная конечность','shock':'Болевой шок','organ_loss':'Утрата органа',
    'burn':'Ожог','dislocation':'Вывих','additional_trauma':'Дополнительная травма'}


def trauma_text(item):
    if not isinstance(item,dict):return str(item)
    if item.get('type')=='none':return ''
    parts=[]
    if str(item.get('type','')).startswith('bleeding_') or item.get('type')=='bleeding' or item.get('kind') in {'internal','external'}:
        kind='Внутреннее' if '_internal_' in str(item.get('type')) or item.get('kind')=='internal' else 'Внешнее'
        stage={'light':'лёгкое','medium':'среднее','severe':'тяжёлое','extreme':'крайне тяжёлое'}.get(item.get('stage') or str(item.get('type')).split('_')[-1],'степень не сохранена')
        parts.append(f'{kind} кровотечение · {stage}')
    elif item.get('type')=='additional_trauma':
        if item.get('fracture'):parts.append('Перелом')
        if item.get('shock'):parts.append('Болевой шок')
        if item.get('pain'):parts.append(f"Боль +{item['pain']}")
        if item.get('bleeding'):
            bleeding=item['bleeding'];parts.append(('Внутреннее' if bleeding.get('kind')=='internal' else 'Внешнее')+' кровотечение · '+
                {'light':'лёгкое','medium':'среднее','severe':'тяжёлое','extreme':'крайне тяжёлое'}.get(bleeding.get('stage'),'степень не сохранена'))
        organ=item.get('organ')
        if organ:parts.append('Повреждение: '+ORGANS.get(organ,'органа'))
        if item.get('fall_or_drop'):parts.append('Падение или потеря предмета из руки')
        if not parts:parts.append('Без дополнительного эффекта')
    else:
        parts.append(str(item.get('name') or TRAUMA_NAMES.get(item.get('type'),'Травма')))
        if item.get('type')=='hearing_damage' and number(item.get('deafness')):parts.append(f"Глухота {item['deafness']}%")
        if number(item.get('hours')):parts.append(f"{item['hours']} ч")
        if number(item.get('rounds')):parts.append(f"{item['rounds']} раунд.")
        if item.get('exhaustion'):parts.append(f"Истощение +{item['exhaustion']}")
    areas=item.get('areas') or ([item.get('area') or item.get('zone')] if item.get('area') or item.get('zone') else [])
    if areas:parts.append(', '.join(ZONES.get(area,area) for area in areas if isinstance(area,str)))
    return ' · '.join(parts)


def check(node,purpose,die=20,**extras):
    if not isinstance(node,dict):return None
    rolls=node.get('rolls') if isinstance(node.get('rolls'),list) else [node.get('roll')]
    rolls=[r for r in rolls if number(r)]
    automatic=bool(node.get('automatic_hit') or node.get('automatic_failure') or node.get('blocked'))
    if node.get('automatic_hit'):rolls=[]
    if not rolls and not automatic:return None
    result={'label':purpose,'rolls':rolls,'die':die,**extras}
    for key in ('total','difficulty','modifier'):
        if number(node.get(key)):result[key]=node[key]
    success=node.get('success',node.get('hit'))
    if type(success) is bool:result['success']=success
    if automatic and not rolls:result['automatic']=True
    if node.get('failure_reason'):result['reason']=node['failure_reason']
    return result


def target_view(node,kind):
    target={'name':str(node.get('target_name') or node.get('name') or 'Цель'),
        'character_id':node.get('target_character_id',node.get('character_id')),'hits':[],'checks':[]}
    if node.get('weapon_name'):target['weapon_name']=node['weapon_name']
    notes=[]
    for key,label in (('blindness','Ослепление'),('deafness','Повреждение слуха')):
        if number(node.get(key)) and node[key]>0:notes.append(f'{label}: {node[key]}%')
    if node.get('flash_blocked'):notes.append('Вспышку закрыло укрытие')
    if notes:target['notes']=notes
    def add_check(value):
        if value:target['checks'].append(value)
    if kind=='attack':
        add_check(check(node,'Попадание'+(f" · выстрел {node['shot_number']}" if node.get('shot_number') else '')))
        target['outcome']='Попадание' if node.get('hit') else 'Промах'
        target.update(shot_count=1,hits_count=int(bool(node.get('hit'))))
    zone=node.get('zone') or node.get('fragment_zone')
    trauma=list(node.get('additional_traumas') or node.get('traumas') or [])+list(node.get('bleedings') or [])
    trauma+=node.get('blast_traumas') or ([node['blast_trauma']] if node.get('blast_trauma') else [])
    if node.get('concussion'):trauma.append({'type':'concussion'})
    for key in ('catastrophic_limb_injury',):
        if isinstance(node.get(key),dict):trauma.append(node[key])
    if any(number(node.get(field)) for field in ('damage','blast_damage','fragment_damage')) and (kind=='explosion' or node.get('hit')):
        hit={'zone':ZONES.get(zone,zone) or 'тело','label':f"Выстрел {node['shot_number']}" if node.get('shot_number') else 'Основное попадание',
            'traumas':list(dict.fromkeys(text for t in trauma if (text:=trauma_text(t))))}
        for key in ('damage','blast_damage','fragment_damage'):
            if number(node.get(key)):hit[key]=node[key]
        target['hits'].append(hit)
        if kind=='explosion':
            if 'fragment_zone_damage' in node:
                hit['zone']='всё тело';hit['label']='Основные осколки'
                hit['distribution']=node['fragment_zone_damage']
            wave=hit.pop('blast_damage',0)
            wave_traumas=hit['traumas'];hit['traumas']=[]
            target['hits'].append({'zone':'всё тело','label':'Взрывная волна','blast_damage':wave,'traumas':wave_traumas,
                **({'distribution':node['blast_zone_damage']} if 'blast_zone_damage' in node else {})})
    if number(node.get('zone_roll')):add_check(check({'roll':node['zone_roll']},'Выбор зоны попадания',20,result=ZONES.get(zone,zone)))
    if number(node.get('fragment_zone_roll')):add_check(check({'roll':node['fragment_zone_roll']},
        'Зона проверки защиты от основных осколков' if 'fragment_zone_damage' in node else 'Зона основных осколков',6,result=ZONES.get(zone,zone)))
    if number(node.get('concussion_roll')):
        add_check(check({'roll':node['concussion_roll'],'success':bool(node.get('concussion'))},'Проверка контузии',100,
            **({'threshold':node['concussion_chance'],'comparison':'≤'} if number(node.get('concussion_chance')) else {})))
    for index,injury in enumerate(node.get('blast_traumas') or ([node['blast_trauma']] if node.get('blast_trauma') else [])):
        if injury:add_check(check(injury,f'Травма от волны {index+1}',6,result=trauma_text(injury)))
    for index,injury in enumerate(node.get('additional_traumas') or []):
        add_check(check(injury,f'Вид травмы {index+1}',20,result=trauma_text(injury)))
        if number(injury.get('chance_roll')):add_check(check({'roll':injury['chance_roll']},f'Проверка дополнительной травмы {index+1}',100,
            **({'threshold':injury['chance_threshold'],'comparison':'≥'} if number(injury.get('chance_threshold')) else {})))
    extra_checks=node.get('fragment_checks') or []
    for index,extra in enumerate(extra_checks):
        extra_zone=extra.get('target_zone')
        add_check(check(extra,f'Дополнительные осколки {index+1}',6,zone=ZONES.get(extra_zone,extra_zone)))
        if number(extra.get('zone_roll')):add_check(check({'roll':extra['zone_roll']},f'Зона дополнительных осколков {index+1}',6,result=ZONES.get(extra_zone,extra_zone)))
        for injury in extra.get('traumas') or []:
            add_check(check(injury,f'Травма от дополнительных осколков {index+1}',20,result=trauma_text(injury)))
        if number(extra.get('applied_damage')) and extra['applied_damage']>0:
            target['hits'].append({'zone':ZONES.get(extra_zone,extra_zone),'label':f'Дополнительные осколки {index+1}',
                'damage':extra['applied_damage'],'traumas':[text for t in extra.get('traumas') or [] if (text:=trauma_text(t))]})
    if not extra_checks or not any('applied_damage' in c for c in extra_checks):
        for index,extra in enumerate(node.get('extra_fragment_traumas') or []):
            target['hits'].append({'zone':ZONES.get(extra.get('zone'),extra.get('zone')),'label':f'Дополнительные осколки {index+1}',
                'damage':extra.get('damage',0),'traumas':[text for t in extra.get('traumas') or [] if (text:=trauma_text(t))]})
    for key,label in (('bleeding_check','Проверка кровотечения'),('pain_shock_check','Болевой шок')):
        add_check(check(node.get(key),label))
    target['damage_total']=sum(sum(h.get(key,0) for key in ('damage','blast_damage','fragment_damage')) for h in target['hits'])
    if node.get('death') or node.get('health_state')=='dead':target['condition']='Погиб'
    elif node.get('health_state')=='pain_shock':target['condition']='Болевой шок'
    elif node.get('health_state')=='critical':target['condition']='Без сознания'
    return target


def cover_hit_view(name, damage, penetrated, shot_number=None):
    damage = damage if isinstance(damage, dict) else {}
    return {
        'name': name or 'Укрытие', 'penetrated': penetrated, 'shot_number': shot_number,
        'hp_before': damage.get('hp_before'), 'hp': damage.get('hp'), 'max_hp': damage.get('max_hp'),
    }


def build_events(result):
    events=[];visited=0
    def visit(node,key='',depth=0):
        nonlocal visited
        visited+=1
        if depth>10 or visited>4096:return
        if isinstance(node,list):
            for value in node:visit(value,key,depth+1)
            return
        if not isinstance(node,dict):return
        if isinstance(node.get('targets'),list) and 'epicenter' in node and ('profile' in node or 'radius' in node):
            events.append({'kind':'explosion','title':'Взрыв: '+str(node.get('name') or 'граната'),
                'event_id':node.get('event_id'),
                'source_name':node.get('source_name'),'source_character_id':node.get('source_character_id'),
                'instrument':node.get('name'),'position':node.get('epicenter'),
                'targets':[target_view(t,'explosion') for t in node['targets'] if isinstance(t,dict)],'checks':[]})
            if node.get('area'):events[-1]['context']='Создана область действия. Последующие воздействия происходят по правилам этой области.'
            return
        if key=='attack' and isinstance(node.get('results'),list):
            modes={'unaimed':'Неприцельный выстрел','rapid':'Беглая стрельба','aimed':'Прицельный выстрел','burst':'Стрельба очередью','area':'Стрельба по площади'}
            title='Стрельба из двух оружий' if node.get('paired_fire') else modes.get(node.get('fire_mode'),'Ближняя атака' if node.get('melee') else 'Атака')
            event={'kind':'attack','title':title,'instrument':node.get('weapon_name'),'targets':[],'checks':[]}
            cover_hits = []
            for t in node['results']:
                if not isinstance(t, dict):continue
                if t.get('cover_hit') is True:
                    cover_hits.append(cover_hit_view(t.get('target_name'), t.get('cover_damage'),
                                                    t.get('cover_penetrated'), t.get('shot_number')))
                    for impact in t.get('cover_continuation', []):
                        cover_hits.append(cover_hit_view(impact.get('object_name'), impact.get('damage'),
                                                        impact.get('penetrated'), t.get('shot_number')))
                    if t.get('continuation_blocked_by_terrain'):
                        cover_hits.append(cover_hit_view('Рельеф', None, False, t.get('shot_number')))
                    dice = check({**t, 'total': t.get('roll')}, 'Выстрел по укрытию')
                    if dice:
                        event['checks'].append(dice)
                    continuation = t.get('target_behind_cover_result')
                    if isinstance(continuation, dict) and not (continuation.get('blocked_by_cover') or continuation.get('blocked_by_terrain')):
                        event['targets'].append(target_view(continuation, 'attack'))
                else:
                    event['targets'].append(target_view(t,'attack'))
                accidental=t.get('accidental_shot') or {}
                if isinstance(accidental.get('result'),dict):
                    other=target_view({**accidental['result'],'target_name':accidental.get('target_name')},'attack')
                    other['context']='Случайное попадание после промаха по '+str(t.get('target_name') or 'основной цели')
                    die=check(accidental,'Направление случайного попадания',6)
                    if die:other['checks'].insert(0,die)
                    event['targets'].append(other)
            merged={}
            for target in event['targets']:
                identity=(target['character_id'],target['name'],target.get('weapon_name'),target.get('context'))
                if identity not in merged:merged[identity]=target;continue
                saved=merged[identity];saved['hits']+=target['hits'];saved['checks']+=target['checks']
                saved['damage_total']+=target['damage_total']
                saved['shot_count']=saved.get('shot_count',0)+target.get('shot_count',0)
                saved['hits_count']=saved.get('hits_count',0)+target.get('hits_count',0)
                saved['outcome']=f"Попаданий: {saved['hits_count']} из {saved['shot_count']}"
                if target.get('condition'):saved['condition']=target['condition']
            event['targets']=list(merged.values())
            if cover_hits:event['cover_hits']=cover_hits
            events.append(event);return
        if key=='explosive' and 'roll' in node:
            checks=[c for c in [check(node,'Метание / выстрел гранатой'),check(node.get('delay_check'),'Задержка гранаты')] if c]
            events.append({'kind':'throw','title':'Бросок: '+str(node.get('item_name') or 'граната'),
                'instrument':node.get('item_name'),'position':node.get('impact'),'checks':checks,'targets':[],
                'context':'Ожидает решения о перебросе' if node.get('awaiting_retry') else
                    'Запал установлен: ожидается детонация' if not node.get('detonated') else 'Граната взорвалась'})
        for child,value in node.items():
            if child not in SKIP and (not isinstance(child,str) or not child.startswith('_')) and isinstance(value,(dict,list)):
                visit(value,child,depth+1)
    visit(result)
    # Короткий запал разрешается отдельно для каждой цели и затем для объектов.
    # Объединяем только по настоящему ID гранаты, не по похожему имени или месту.
    combined=[];explosions={}
    for event in events:
        identity=event.get('event_id') if event['kind']=='explosion' else None
        if not identity or identity not in explosions:
            combined.append(event)
            if identity:explosions[identity]=event
            continue
        saved=explosions[identity]
        saved['targets']+=event['targets']
        saved['checks']+=event['checks']
        if event.get('context'):saved['context']=event['context']
    return combined
