"""Последствия окончательного промаха после решения о перебросе."""
from copy import deepcopy
import math
import random

from app.models import LocationCharacter


def directions(attacker,target,people):
    """Стороны относительно направления выстрела: за, слева, перед, справа."""
    dx,dy=target.pos_x-attacker.pos_x,target.pos_y-attacker.pos_y
    length=math.hypot(dx,dy)
    if length<=1e-7:
        return {}
    fx,fy=dx/length,dy/length
    slots={}
    for person in people:
        if person.id in {attacker.id,target.id} or (person.floor_level or 0)!=(target.floor_level or 0):
            continue
        nx,ny=person.pos_x-target.pos_x,person.pos_y-target.pos_y
        distance=math.hypot(nx,ny)
        along=nx*fx+ny*fy
        across=fx*ny-fy*nx
        in_line=abs(across)<=.4 and length+along>0
        if distance>=2 and not in_line:
            continue
        side=(1 if along>=0 else 3) if abs(along)>=abs(across) else (2 if across<0 else 4)
        if side not in slots or distance<slots[side][0]:
            slots[side]=(distance,person)
    return {side:row[1] for side,row in slots.items()}


def resolve(attacker,details,results,saved_shots=None):
    from app.services.combat import CombatService as C
    if not any(not miss.get('hit') and not miss.get('accidental_shot') and not miss.get('flash_round') for miss in results):
        return
    people=[person for person in C._unique_location_characters(
        LocationCharacter.query.filter_by(location_id=attacker.location_id).all())
        if person.character and C._character_condition(person.character.data or {})['state']!='dead']
    by_character={person.character_id:person for person in people}
    cached=iter(saved_shots or [])
    for miss in results:
        if miss.get('hit') or miss.get('accidental_shot') or miss.get('flash_round'):
            continue
        shot=next(cached,None)
        target=by_character.get(miss.get('target_character_id'))
        if not target:
            continue
        slots=directions(attacker,target,people)
        shield=C._live_shield_target(target)
        if shield:
            slots={side:person for side,person in slots.items() if person.id!=shield.id}
            slots[3]=shield
        if not slots and not shield:
            continue
        roll=random.randint(1,6)
        victim=slots.get(roll)
        outcome={'roll':roll,'target_character_id':victim.character_id if victim else None,
            'target_name':C._display_name(victim.character) if victim else None}
        miss['accidental_shot']=outcome
        if not victim:
            continue
        secondary=deepcopy(shot['details'] if shot else details)
        secondary['cover']=C._cover_analysis(attacker.location_id,attacker,victim)
        secondary['target_distance']=C._character_distance(attacker,victim)
        secondary['_defer_miss_consequences']=False
        hit=C._resolve_attack(victim,attacker,secondary,forced_roll=20,
            aimed_zone=None,ignore_live_shield=True,
            **({'profile_override':shot['profile'],'profile_adjusted':True} if shot else {}))
        hit.update(automatic_hit=True,roll=None,rolls=[],total=None)
        outcome['result']=hit
        miss['combined_damage']=miss.get('damage',0)+hit.get('combined_damage',hit.get('damage',0))


def reroll(attacker,details,saved,decision):
    """В очереди перебрасываются лишь промахи, уже нанесённый урон не повторяется."""
    from sqlalchemy.orm.attributes import flag_modified
    from app.services.combat import CombatService as C
    from app.services.exceptions import ValidationError
    shots=saved['retry_shots']
    results=[];jams=[]
    weapons=attacker.character.data.get('weapons') or []
    replaced={};shared={}
    for shot in shots:
        if (shot.get('jam') or {}).get('id'):
            replaced.setdefault(shot['details'].get('weapon_index',-1),[]).append(shot['jam'])
    for shot in shots:
        target=LocationCharacter.query.filter_by(location_id=attacker.location_id,
            character_id=shot['target_character_id']).first()
        if target is None:raise ValidationError('Цель переброса больше недоступна')
        check_details=deepcopy(shot['details'])
        check_details['must_do_retry']=True
        index=check_details.get('weapon_index',-1)
        weapon=weapons[index] if 0<=index<len(weapons) else None
        share=check_details.get('fire_mode') in {'unaimed','rapid','aimed'}
        result=C._resolve_attack(target,attacker,check_details,aimed_zone=shot.get('target_zone'),
            profile_override=shot['profile'],profile_adjusted=True,forced_roll=shared.get(index) if share else None)
        if share:shared[index]=result.get('roll')
        result.pop('_retry_shot',None)
        result['shot_number']=shot['shot_number']
        if weapon is not None:
            jam=C._replace_must_do_weapon_jams(weapon,replaced.pop(index,[]),result.get('roll'),character_data=attacker.character.data)
            result['weapon_jam_after_shot']=jam
            if jam.get('triggered'):jams.append(jam)
        results.append(result)
    resolve(attacker,details,results,shots)
    details.update(results=results,hits=sum(bool(hit.get('hit')) for hit in results),shot_count=len(results),
        damage_total=sum(hit.get('combined_damage',hit.get('damage',0)) for hit in results),
        weapon_jams=jams,awaiting_retry=False)
    decision['checks']=[{'label':f"{hit.get('target_name','Цель')} · выстрел {hit['shot_number']}",
        'roll':hit.get('roll'),'rolls':hit.get('rolls'),'total':hit.get('total'),
        'difficulty':hit.get('difficulty'),'success':bool(hit.get('hit'))} for hit in results]
    decision['check']=decision['checks'][0] if decision['checks'] else {}
    if not any(hit.get('hit') for hit in results):
        decision['stress_manifestation']=C.apply_stress_trigger(attacker,0,trigger='must_do_it_failure',force_manifest=True)
    flag_modified(attacker.character,'data')
    return details
