"""Подробности уже выполненного действия: без бросков кубов и повторения эффектов."""
from collections import Counter
import math


SKIP={'state','character','characters','current_character','data','health','inventory','weapons',
      'profile','source','snapshot','target_data','actor_data','attack_details','explosive_retry',
      'failed_results','retry_shots','actionJournal','available_actions','updates','jams_before_shot','weapon_jams_before_shot'}
ZONES={'head':'голова','chest':'грудь','abdomen':'живот','belly':'живот',
       'left_arm':'левая рука','right_arm':'правая рука','left_leg':'левая нога','right_leg':'правая нога',
       'leftArm':'левая рука','rightArm':'правая рука','leftLeg':'левая нога','rightLeg':'правая нога'}
LABELS={'attack':'Атака','explosive':'Граната','delay_check':'Задержка гранаты','must_do_it':'Должен это сделать',
        'check':'Проверка','save':'Спасбросок','will_check':'Воля','agility_check':'Ловкость',
        'accidental_shot':'Случайное попадание','narrative_action':'Действие','anomaly':'Аномалия',
        'radiation':'Радиация','pain_shock_check':'Болевой шок'}
TRAUMAS={'fracture':'Перелом','bleeding':'Кровотечение','concussion':'Контузия',
         'hearing_damage':'Повреждение слуха','organ_loss':'Утрата органа','limb_loss':'Утрата конечности',
         'dislocation':'Вывих','burn':'Ожог','frostbite':'Обморожение','sprain':'Растяжение',
         'none':'Без дополнительной травмы'}


def number(value):
    return type(value) in (int,float) and math.isfinite(value)


def collect(result):
    checks=[];hits=[];seen_checks=set();seen_hits=set();count=0
    def visit(node,label='Проверка',depth=0):
        nonlocal count
        if depth>10 or count>=4096:
            return
        count+=1
        if isinstance(node,list):
            for index,item in enumerate(node):
                visit(item,f'{label} {index+1}',depth+1)
            return
        if not isinstance(node,dict):
            return
        name=next((node.get(key) for key in ('target_name','skill_label','label','name')
                   if isinstance(node.get(key),str) and node.get(key)),label)[:160]
        if node.get('shot_number') is not None:
            name+=f" · выстрел {node['shot_number']}"
        rolls=[value for value in node.get('rolls',[]) if number(value)] if isinstance(node.get('rolls'),list) else []
        rolled=node.get('roll')
        if number(rolled) and not rolls:
            rolls=[rolled]
        if node.get('automatic_hit'):
            rolls=[]
        automatic=bool(node.get('automatic_hit') or node.get('automatic_failure') or node.get('blocked'))
        if rolls or automatic:
            check={'label':name,'rolls':rolls}
            if isinstance(node.get('target_zone'),str):check['zone']=ZONES.get(node['target_zone'],node['target_zone'])
            if automatic and not rolls:check['automatic']=True
            if isinstance(node.get('failure_reason'),str):check['reason']=node['failure_reason']
            for key in ('total','difficulty','modifier'):
                if number(node.get(key)):check[key]=node[key]
            if type(node.get('success')) is bool:check['success']=node['success']
            elif type(node.get('hit')) is bool:check['success']=node['hit']
            signature=repr(check)
            if signature not in seen_checks and len(checks)<256:
                seen_checks.add(signature);checks.append(check)
        zone=node.get('zone') or node.get('fragment_zone') or ('тело' if number(node.get('blast_damage')) else None)
        if isinstance(zone,str) and any(number(node.get(key)) for key in ('damage','combined_damage','fragment_damage','blast_damage')):
            hit={'label':name,'zone':ZONES.get(zone,zone)}
            for key in ('damage','combined_damage','fragment_damage','blast_damage'):
                if number(node.get(key)):hit[key]=node[key]
            trauma=node.get('additional_traumas') or node.get('traumas') or []
            trauma=list(trauma) if isinstance(trauma,list) else []
            blast_traumas=node.get('blast_traumas') or ([node['blast_trauma']] if node.get('blast_trauma') else [])
            if isinstance(blast_traumas,list):trauma+=blast_traumas
            if node.get('concussion'):trauma.append({'type':'concussion'})
            if isinstance(trauma,list):
                from app.services.journal_events import trauma_text
                hit['traumas']=[text for item in trauma if isinstance(item,dict) and (text:=trauma_text(item))]
            signature=repr(hit)
            if signature not in seen_hits and len(hits)<256:
                seen_hits.add(signature);hits.append(hit)
        # Эти броски находятся в полях результата, а не в отдельном check.
        for key,caption in (('contact_roll','Контактный взрыватель'),('scatter_roll','Отклонение'),
                            ('strength_roll','Клин оружия'),('loss_roll','Травма конечности'),
                            ('zone_roll','Зона попадания'),('fragment_zone_roll','Зона попадания осколков'),
                            ('concussion_roll','Контузия'),('station_spoil_roll','Порча материалов станком'),
                            ('utilizer_risk_roll','Риск Утилизатора: потеря при 1–10')):
            if number(node.get(key)):
                check={'label':caption,'rolls':[node[key]]}
                if repr(check) not in seen_checks and len(checks)<256:
                    seen_checks.add(repr(check));checks.append(check)
        for key,item in node.items():
            if key=='blast_trauma' and node.get('blast_traumas'):continue
            if key not in SKIP and (not isinstance(key,str) or not key.startswith('_') and not key.endswith('_snapshot')) and isinstance(item,(dict,list)):
                visit(item,LABELS.get(key,name),depth+1)
    visit(result)
    details={'checks':checks,'hit_details':hits}
    from app.services.journal_events import build_events
    events=build_events(result)
    if events:details['events']=events
    return details


def ammunition(data):
    """Снимок количества заряженных боеприпасов и ручных гранат для фактической разницы."""
    result=Counter()
    def add(item,quantity=None,fallback=None):
        if not isinstance(item,dict):return
        attrs=item.get('attributes') if isinstance(item.get('attributes'),dict) else {}
        name=item.get('name') or attrs.get('caliber') or item.get('caliber') or fallback
        amount=item.get('quantity',0) if quantity is None else quantity
        if isinstance(amount,str):
            try:amount=float(amount)
            except ValueError:amount=0
        if isinstance(name,str) and number(amount) and amount>0:
            result[name]+=amount
    for weapon in data.get('weapons') or []:
        if not isinstance(weapon,dict):continue
        magazine=weapon.get('installedMagazine') or {}
        stacks=magazine.get('ammo') if isinstance(magazine,dict) else None
        if not stacks:stacks=weapon.get('fixedAmmo')
        if isinstance(stacks,list) and stacks:
            for stack in stacks:add(stack)
        elif weapon.get('ammo') is not None:
            attrs=weapon.get('attributes') if isinstance(weapon.get('attributes'),dict) else {}
            add({'name':attrs.get('caliber') or weapon.get('caliber') or 'Боеприпас '+str(weapon.get('name') or 'оружия')},weapon['ammo'])
        for module in weapon.get('installedModules') or []:
            if isinstance(module,dict) and isinstance(module.get('loadedGrenade'),dict):
                add(module['loadedGrenade'],1)
    def inventory(items):
        if isinstance(items,list):
            for item in items:inventory(item)
        elif isinstance(items,dict):
            if items.get('category')=='grenade':add(items)
            for key,value in items.items():
                if key!='attributes' and isinstance(value,(dict,list)):inventory(value)
    inventory(data.get('inventory') or {})
    return result
