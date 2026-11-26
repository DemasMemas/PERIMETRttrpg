"""Ингибитор отменяет лечение и последствия после минуты, сохраняя травмы."""
from copy import deepcopy
import pytest
from app.services.consumable_effects import parse_consumable_effects
from app.services.effects import advance_timed_effects
from app.services.general_consumable import _apply_profile


@pytest.mark.parametrize('chunks', [[59,1], [6]*10, [60]])
def test_inhibitor_delay_cancels_medicines_and_their_crash_then_sleeps_one_hour(chunks):
    health={'current':900,'max':900,'temperature':36,'painLevel':5,'exhaustion':3,
        'effects':[
            {'type':'amputation','area':'leftArm','source':'injury'},
            {'type':'organ_loss','area':'ear','source':'injury'},
            {'type':'bleeding_external_medium','area':'chest','source':'injury'},
            {'type':'custom','source':'artifact:1','name':'Артефакт'},
            {'type':'stimulant_crash','source':'consumable-template:1','medication_clock':True,
             'remaining':10,'tick':'turn_end','temporary_health_return':200,
             'onExpire':[{'field':'current','delta':-250},{'field':'max','delta':-200}]},
            {'type':'deferred_adjustment','source':'consumable-template:1','medication_clock':True,
             'remaining':1,'tick':'hour_start','adjustments':[{'field':'exhaustion','delta':5}]},
        ],'combatMeta':{'consumableModifiers':[
            {'source':'consumable-template:1','stat':'strength','value':5,'remaining':10,'tick':'turn_end'},
            {'source':'artifact:1','stat':'strength','value':2}], 'blockedPain':5,'addictionBlockedUntilMinute':1440}}
    profile=parse_consumable_effects('Ингибитор. Ампула.')
    assert profile['status_removals']==[]
    _apply_profile(health,profile,profile['direct'],{'name':'Ингибитор','templateId':2},in_combat=False)
    assert health['exhaustion']==3
    passed=0
    for elapsed in chunks:
        passed+=elapsed
        health['effects']=advance_timed_effects(health,health['effects'],elapsed,advance_medication_turns=True)
        if passed==59:
            assert health['exhaustion']==3
            assert not any(effect['type']=='sleep' for effect in health['effects'])
    assert health['exhaustion']==0
    assert health['max']==700 and health['current']==700
    assert {effect['type'] for effect in health['effects']}=={'amputation','organ_loss','custom','sleep'}
    assert health['combatMeta']['consumableModifiers']==[{'source':'artifact:1','stat':'strength','value':2}]
    assert 'blockedPain' not in health['combatMeta']
    assert 'addictionBlockedUntilMinute' not in health['combatMeta']
    sleep=next(effect for effect in health['effects'] if effect['type']=='sleep')
    assert sleep['remaining_seconds']==3600 and sleep['emission_protection'] is True
    health=deepcopy(health)
    health['effects']=advance_timed_effects(health,health['effects'],3599,advance_medication_turns=True)
    assert any(effect['type']=='sleep' for effect in health['effects'])
    health['effects']=advance_timed_effects(health,health['effects'],1,advance_medication_turns=True)
    assert not any(effect['type']=='sleep' for effect in health['effects'])
    assert health['exhaustion']==0 and health['current']==700
