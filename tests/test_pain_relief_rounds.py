"""Препарат и естественное снижение боли на настоящей очереди боевых ходов."""
from copy import deepcopy
import pytest
from app.extensions import db
from app.services.combat import CombatService
from app.services.consumable_effects import parse_consumable_effects
from app.services.general_consumable import _apply_profile
from test_combat_gunpoint import create_gunpoint_combat


def test_morphine_and_natural_recovery_add_up_on_real_turn_and_round_boundaries(app):
    user,location,actor,_,placed_actor,placed_target,_=create_gunpoint_combat()
    data=deepcopy(actor.data);health=data['health'];health['painLevel']=9;health['temperature']=36
    profile=parse_consumable_effects('Морфин. Ампула.')
    _apply_profile(health,profile,profile['direct'],{'name':'Морфин','templateId':42},in_combat=True)
    actor.data=data;db.session.commit()
    assert actor.data['health']['painLevel']==9
    levels=[]
    for _ in range(3):
        CombatService.end_turn(location.id,user.id,location_character_id=placed_actor.id)
        after_medication=actor.data['health']['painLevel']
        CombatService.end_turn(location.id,user.id,location_character_id=placed_target.id)
        levels.append((after_medication,actor.data['health']['painLevel']))
    assert levels==[(6,5),(2,1),(0,0)]


@pytest.mark.parametrize('name,expected',[
    ('Аспирин (Таблетка)', [8,4,0,0]),
    ('Анальгин (Таблетка)', [8,6,4,2]),
    ('Ибупрофен (Таблетка)', [7,5,3,1]),
    ('Настойка боярышника', [8,6,4,2]),
])
def test_tablet_delay_and_natural_recovery_follow_real_rounds(app,name,expected,monkeypatch):
    monkeypatch.setattr('app.services.combat.random.randint',lambda low,high:high)
    user,location,actor,_,placed_actor,placed_target,_=create_gunpoint_combat()
    data=deepcopy(actor.data);health=data['health'];health['painLevel']=9;health['temperature']=36
    profile=parse_consumable_effects(name+'.')
    _apply_profile(health,profile,profile['direct'],{'name':name,'templateId':42},in_combat=True)
    actor.data=data;db.session.commit()
    levels=[]
    for _ in expected:
        CombatService.end_turn(location.id,user.id,location_character_id=placed_actor.id)
        CombatService.end_turn(location.id,user.id,location_character_id=placed_target.id)
        levels.append(actor.data['health']['painLevel'])
    assert levels==expected


@pytest.mark.parametrize('name,delay,duration,pain,temperature',[
    ('Аспирин (Таблетка)',2,2,3,35),
    ('Анальгин (Таблетка)',2,8,1,36.5),
    ('Ибупрофен (Таблетка)',1,10,1,35.5),
    ('Настойка боярышника',2,3,1,36),
])
def test_every_pain_relief_pulse_and_one_temperature_change(app,monkeypatch,name,delay,duration,pain,temperature):
    monkeypatch.setattr('app.services.combat.random.randint',lambda low,high:high)
    user,location,actor,_,placed_actor,placed_target,_=create_gunpoint_combat()
    data=deepcopy(actor.data);health=data['health'];health.update(painLevel=5,temperature=36)
    profile=parse_consumable_effects(name+'.')
    _apply_profile(health,profile,profile['direct'],{'name':name,'templateId':42},in_combat=True)
    actor.data=data;db.session.commit()
    pulses=[]
    for turn in range(1,delay+duration+2):
        # Боль восполняется только для измерения каждой дозы, чтобы нулевой
        # остаток не скрывал лишнее срабатывание или преждевременное окончание.
        data=deepcopy(actor.data);data['health']['painLevel']=5
        actor.data=data;db.session.commit()
        CombatService.end_turn(location.id,user.id,location_character_id=placed_actor.id)
        after=actor.data['health']['painLevel']
        pulses.append(5-after)
        assert actor.data['health']['temperature']==(36 if turn<delay else temperature)
        CombatService.end_turn(location.id,user.id,location_character_id=placed_target.id)
        assert actor.data['health']['painLevel']==max(0,after-1)
        db.session.expire_all()
    assert pulses==[0]*(delay-1)+[pain]*duration+[0,0]


def test_delayed_temperature_uses_normal_default_for_old_sheet_without_temperature():
    from app.services.effects import apply_expired_effects_to_health
    health={'painLevel':5,'effects':[]}
    delayed=parse_consumable_effects('Анальгин (Таблетка).')['effects'][0]
    delayed={**delayed,'remaining':1}
    apply_expired_effects_to_health(health,[delayed])
    assert health['temperature']==36.5


@pytest.mark.parametrize('chunks',[[6]*11,[3]*22,[66]])
def test_analgin_world_time_preserves_all_eight_doses_across_time_chunks(chunks):
    from app.services.effects import advance_timed_effects
    health={'painLevel':100,'temperature':36,'effects':[]}
    profile=parse_consumable_effects('Анальгин (Таблетка).')
    _apply_profile(health,profile,profile['direct'],{'name':'Анальгин','templateId':42},in_combat=False)
    # Верхняя граница боли — 10; для подсчёта полных восьми доз отключаем
    # естественное восстановление и записываем дельты каждого срабатывания.
    health['painLevel']=10
    for seconds in chunks:
        health['effects']=advance_timed_effects(health,health['effects'],seconds,
            advance_medication_turns=True)
    assert health['painLevel']==2
    assert health['temperature']==36.5
    assert not any(effect['type'] in {'delayed_treatment','periodic_adjustment'} for effect in health['effects'])


def test_old_official_profile_gets_real_repeated_relief_but_custom_profile_keeps_its_rules():
    from app.services.consumable_effects import enrich_imported_consumable
    description='Срабатывает через 2 хода. Облегчение боли на 1 уровень. Время работы 8 ходов.'
    old={'direct':{'duration':2,'delay':2},'effects':[{'type':'delayed_treatment',
        'name':'Анальгин: ожидание действия','remaining':2,'tick':'turn_end',
        'activate_effects':[{'type':'analgesia','value':1,'remaining':8,'tick':'turn_end'}]}]}
    attrs={'catalog_name':'Анальгин (Таблетка)','raw_description':description,'consumable':old}
    updated=enrich_imported_consumable(attrs,description)
    delayed,=[effect for effect in updated['effects'] if effect['type']=='delayed_treatment']
    continuation,=delayed['activate_effects']
    assert continuation['type']=='periodic_adjustment' and continuation['remaining']==7
    assert 'duration' not in updated['direct'] and 'delay' not in updated['direct']
    assert attrs['consumable']==old
    edited={**old,'editor_version':2}
    custom=enrich_imported_consumable({**attrs,'consumable':edited},description)
    assert custom['effects']==edited['effects']


def test_active_analgesia_from_old_sheet_also_reduces_pain_each_turn():
    from app.services.effects import apply_periodic_effects_to_health,apply_expired_effects_to_health
    health={'painLevel':8,'temperature':36,'effects':[]}
    effect={'type':'analgesia','value':2,'remaining':3,'tick':'turn_end'}
    for expected in (6,4,2):
        apply_periodic_effects_to_health(health,[effect])
        assert health['painLevel']==expected
    apply_periodic_effects_to_health(health,[{**effect,'remaining':0}])
    apply_periodic_effects_to_health(health,[{**effect,'active':False}])
    apply_periodic_effects_to_health(health,[{**effect,'blocks_new_pain':True}])
    assert health['painLevel']==2
    apply_expired_effects_to_health(health,[{'type':'delayed_treatment','active':False,
        'remaining':1,'tick':'turn_end','adjustments':[{'field':'temperature','delta':5}]}])
    assert health['temperature']==36


def test_blood_loss_freeze_protects_all_five_end_of_turn_checks(app,monkeypatch):
    from app.services.effects import apply_effect_to_health
    monkeypatch.setattr('app.services.combat.random.randint',lambda low,high:low)
    user,location,actor,_,placed_actor,placed_target,_=create_gunpoint_combat()
    data=deepcopy(actor.data);health=data['health'];health['temperature']=36
    apply_effect_to_health(health,{'type':'bleeding_external_light','area':'leftArm'})
    profile=parse_consumable_effects('Кровоостанавливающее "Желе".')
    _apply_profile(health,profile,profile['direct'],{'name':'Желе','templateId':42},in_combat=True)
    actor.data=data;db.session.commit()
    for turn in range(5):
        result=CombatService.end_turn(location.id,user.id,location_character_id=placed_actor.id)
        assert result['bleeding_check'] is None, f'Желе должно защищать и в ход {turn+1}'
        CombatService.end_turn(location.id,user.id,location_character_id=placed_target.id)
    result=CombatService.end_turn(location.id,user.id,location_character_id=placed_actor.id)
    assert result['bleeding_check'] is not None
