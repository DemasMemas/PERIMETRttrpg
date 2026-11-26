"""Полные сроки разных семейств препаратов: доза, период и разовые изменения."""
import pytest
import json
import re
from pathlib import Path
from app.services.consumable_effects import enrich_imported_consumable

def catalog_profile(name):
    normalize=lambda value:re.sub(r'["«»]','',value.casefold())
    templates=json.loads((Path(__file__).parents[1]/'app/data/equipment_catalog.json').read_text(encoding='utf-8'))['templates']
    template=next(template for template in templates if normalize(template['name'])==normalize(name))
    return enrich_imported_consumable(template['attributes'],template['description'],name=template['name'],subcategory=template.get('subcategory'))
from app.services.effects import advance_timed_effects
from app.services.general_consumable import _apply_profile


@pytest.mark.parametrize('name,percent,capacity,initial_exhaustion,final_exhaustion', [
    ('Препарат "Радист"-Л', 100, 50, 1, 1),
    ('Препарат "Радист"', 100, 100, 0, 3),
    ('Противорадиационное "Брезент"-ПБ', 50, 100, 1, 1),
])
def test_catalog_radiation_drugs_spend_capacity_and_expire(name, percent, capacity, initial_exhaustion, final_exhaustion):
    from app.services.combat import CombatService

    health = {'current': 700, 'max': 700, 'exhaustion': 0, 'radiation': 0, 'effects': []}
    data = {'health': health}
    profile = catalog_profile(name)
    _apply_profile(health, profile, profile['direct'], {'name': name, 'templateId': 42}, in_combat=False)
    assert health['exhaustion'] == initial_exhaustion
    assert CombatService._apply_incoming_radiation(data, 8, binary=True)['received'] == 8 * (100-percent)/100
    effect = next(effect for effect in health['effects'] if effect['type'] == 'radiation_filter')
    assert effect['remaining_capacity'] == capacity - 8 * percent / 100
    data['equipment'] = {'armor': {'protection': {'radiation': .25}}}
    exposure = CombatService._apply_incoming_radiation(data, 8)
    assert exposure['equipment_received'] == 6
    assert exposure['received'] == 6 * (100-percent)/100
    effect = next(effect for effect in health['effects'] if effect['type'] == 'radiation_filter')
    assert effect['remaining_capacity'] == capacity - 14 * percent / 100
    for _ in range(4):
        health['effects'] = advance_timed_effects(health, health['effects'], 6, advance_medication_turns=True)
    assert health['exhaustion'] == final_exhaustion
    health['effects'] = advance_timed_effects(health, health['effects'], 86400 - 24)
    assert CombatService._apply_incoming_radiation(data, 8, binary=True)['received'] == 8
    assert CombatService._apply_incoming_radiation(data, 8)['received'] == 6


@pytest.mark.parametrize('name,turns,expected',[
    ('Регенеративный стимулятор Альфа',8,{'current':500,'exhaustion':3}),
    ('Регенеративный стимулятор Бета',10,{'current':850,'exhaustion':2}),
    ('Регенеративный стимулятор Звезда',10,{'current':1100,'exhaustion':1}),
    ('Борщевик',10,{'current':350,'intoxication':50}),
    ('Самопальный Стимпак',2,{'current':300,'intoxication':30}),
    ('Военный стимпак',2,{'current':500}),
    ('Научный стимпак',3,{'current':850,'radiation':35}),
    ('Антирад-А',4,{'radiation':40,'exhaustion':1}),
    ('Антирад-Б',4,{'radiation':30,'exhaustion':1}),
    ('Антирад-Г',10,{'radiation':20,'exhaustion':1}),
    ('Антирад. Препарат "Йод-Плюс" (Таблетка)',10,{'radiation':25,'exhaustion':1}),
    ('Жаропонижающее средство "Мороз"',4,{'temperature':35}),
    ('Препарат "Радист"',3,{'exhaustion':3}),
])
def test_full_course_applies_every_dose_and_then_stops(name,turns,expected):
    health={'current':100,'max':2000,'temperature':39,'painLevel':5,'exhaustion':0,
            'radiation':50,'intoxication':0,'effects':[]}
    profile=catalog_profile(name)
    _apply_profile(health,profile,profile['direct'],{'name':name,'templateId':42},in_combat=False)
    for _ in range(turns):
        health['effects']=advance_timed_effects(health,health['effects'],6,advance_medication_turns=True)
    assert {field:health.get(field) for field in expected}==expected
    health['effects']=advance_timed_effects(health,health['effects'],6,advance_medication_turns=True)
    assert {field:health.get(field) for field in expected}==expected


@pytest.mark.parametrize('name,turns,after',[
    ('Стимулятор Гора',5,[8,7,6,5,5]),
    ('Питательный стимулятор',3,[8,7,9]),
])
def test_stimulant_pain_relief_is_periodic_and_aftermath_fires_once(name,turns,after):
    health={'current':700,'max':700,'temperature':36,'painLevel':9,'exhaustion':3,'effects':[]}
    profile=catalog_profile(name)
    assert 'pain_delta' not in profile['direct']
    _apply_profile(health,profile,profile['direct'],{'name':name,'templateId':42},in_combat=False)
    levels=[]
    for _ in range(turns):
        health['effects']=advance_timed_effects(health,health['effects'],6,advance_medication_turns=True)
        levels.append(health['painLevel'])
    assert levels==after
    health['effects']=advance_timed_effects(health,health['effects'],6,advance_medication_turns=True)
    assert health['painLevel']==after[-1]


@pytest.mark.parametrize('name,delta',[('Водка',.5),('Самогон',1),('Стимулятор Сова',2)])
def test_next_day_aftermath_really_executes_once(name,delta):
    health={'current':700,'max':700,'temperature':36,'painLevel':0,'exhaustion':2,'effects':[]}
    profile=catalog_profile(name)
    _apply_profile(health,profile,profile['direct'],{'name':name,'templateId':42},in_combat=False)
    before=health['exhaustion']
    health['effects']=advance_timed_effects(health,health['effects'],86399,advance_medication_turns=True)
    assert health['exhaustion']==before
    health['effects']=advance_timed_effects(health,health['effects'],1,advance_medication_turns=True)
    assert health['exhaustion']==before+delta
    health['effects']=advance_timed_effects(health,health['effects'],86400,advance_medication_turns=True)
    assert health['exhaustion']==before+delta


def test_infection_growth_protection_expires_after_three_days():
    health={'current':700,'max':700,'temperature':36,'painLevel':0,'exhaustion':0,'infection':70,'effects':[]}
    profile=catalog_profile('Стимулятор Полукровка')
    _apply_profile(health,profile,profile['direct'],{'name':'Полукровка','templateId':42},in_combat=False)
    assert health['infection']==20
    health['effects']=advance_timed_effects(health,health['effects'],259199,advance_medication_turns=True)
    assert any(effect['type']=='infection_growth_block' for effect in health['effects'])
    health['effects']=advance_timed_effects(health,health['effects'],1,advance_medication_turns=True)
    assert not any(effect['type']=='infection_growth_block' for effect in health['effects'])
