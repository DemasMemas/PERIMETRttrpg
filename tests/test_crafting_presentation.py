"""Данные окна работ: место заявки и добыча до разбора совпадают с игрой."""
from copy import deepcopy
import pytest
from app.extensions import db
from app.models.templates import ItemTemplate
from app.services.crafting_rules import catalog
from app.services.salvage import preview,resolve
from test_crafting import workshop,call
from test_quick_skill_checks import checks
from test_salvage import salvage_workshop,Die


def test_recipe_request_keeps_condition_and_original_scene_after_movement(client,workshop,auth_headers):
    actor=workshop['actor_character'];place=workshop['actor_location']
    response=call(client,workshop,auth_headers,'request_tool',recipe_id='recipe-m19')
    assert response.status_code==200,response.json
    saved=response.json['result']
    assert saved['conditions']==['В округе должна быть мебель из дерева или готовые доски']
    assert saved['scene']['location_id']==workshop['location'].id
    assert saved['scene']['name']==workshop['location'].name
    assert saved['scene']['x']==1
    place.pos_x=9;place.floor_level=1;db.session.commit()
    url=f'/lobbies/{actor.lobby_id}/crafting-requests'
    response=client.get(url,headers=auth_headers(workshop['actor_user']))
    request,=response.json['requests']
    assert request['scene_recorded'] and request['conditions']==saved['conditions']
    assert request['scene']['x']==1 and request['scene']['floor']==0
    assert request['current_scene']['x']==9 and request['current_scene']['floor']==1
    assert client.get(url,headers=auth_headers(workshop['target_user'])).status_code==403
    decision=call(client,workshop,auth_headers,'approve_tool',request_id=saved['id'],modifier=0,
        approved=False,comment='Досок рядом нет — найдите материал для баррикады.')
    assert decision.status_code==200,decision.json
    assert decision.json['result']['comment']=='Досок рядом нет — найдите материал для баррикады.'
    assert decision.json['data']['crafting']['tool_requests'][-1]['status']=='rejected'
    assert client.get(url,headers=auth_headers(workshop['actor_user'])).json['requests']==[]


def test_legacy_request_recovers_condition_but_does_not_invent_submission_scene(client,workshop,auth_headers):
    actor=workshop['actor_character'];data=deepcopy(actor.data)
    data['crafting']={'tool_requests':[{'id':'old-request','recipe_id':'recipe-m19',
        'recipe_name':'Деревянная баррикада','status':'pending','environment':True}]}
    actor.data=data;db.session.commit()
    request,=client.get(f'/lobbies/{actor.lobby_id}/crafting-requests',headers=auth_headers(workshop['actor_user'])).json['requests']
    assert 'мебель из дерева' in request['conditions'][0]
    assert request['scene_recorded'] is False and 'scene' not in request
    assert request['current_scene']['name']==workshop['location'].name
    assert 'conditions' not in actor.data['crafting']['tool_requests'][0]


def test_salvage_quote_explains_bonus_and_never_reserves_item(client,salvage_workshop,auth_headers):
    actor=salvage_workshop['actor_character'];before=deepcopy(actor.data);revision=actor.revision
    result=call(client,salvage_workshop,auth_headers,'quote_salvage',path=['inventory','pockets',4],tool_path=['inventory','pockets',3])
    assert result.status_code==200,result.json
    quote=result.json['result']
    assert sum(row['value'] for row in quote['breakdown'])==quote['bonus']
    assert any('Инженерия 13' in row['label'] for row in quote['breakdown'])
    assert sum(row['roll_max']-row['roll_min']+1 for row in quote['outcomes'])==100
    assert actor.data==before and actor.revision==revision


def test_salvage_preview_and_start_agree_that_combat_blocks_work(client,salvage_workshop,auth_headers):
    from app.models import LocationCombatState
    case=salvage_workshop
    LocationCombatState.query.filter_by(location_id=case['location'].id).one().status='active'
    db.session.commit()
    quote=call(client,case,auth_headers,'quote_salvage',path=['inventory','pockets',4])
    assert quote.status_code==200,quote.json
    assert any('вне боя' in text for text in quote.json['result']['missing'])
    started=call(client,case,auth_headers,'salvage',path=['inventory','pockets',4])
    assert started.status_code==400 and 'вне боя' in started.json['error']['message']


@pytest.mark.parametrize('kind,category,quantity',[
    ('weapon','weapon',1),('armor','armor',1),('grenade','grenade',1),
    ('electronics','device',1),('ammo','ammo',20),('ammo','ammo',30),('ammo','ammo',50)])
@pytest.mark.parametrize('features', ['ordinary','utilizer','shift'])
def test_every_preview_die_result_matches_actual_salvage(workshop,kind,category,quantity,features):
    for name in {m['name'] for band in catalog()['salvage'][kind] for m in band['materials']}:
        if not ItemTemplate.query.filter_by(name=name).first():
            db.session.add(ItemTemplate(name=name,category='crafting_material',attributes={}))
    db.session.flush()
    data=deepcopy(workshop['actor_character'].data)
    data['inventory']['pockets']=[{'name':'КПК' if kind=='electronics' else 'Предмет для разбора',
        'category':category,'quantity':quantity,'itemClass':'1','stage':2,'durability':60,'maxDurability':100}]
    if features=='utilizer':data['basic']={'background':{'ruleId':'background-o'}}
    if features=='shift':data['features']={'specialTraits':[{'ruleId':'trait-b10'}]}
    before=deepcopy(data)
    prepared=preview(data,{'path':['inventory','pockets',0],'quantity':quantity})
    job={**prepared,'salvage_kind':kind,'escrow':[{'item':prepared['item']}]}
    for roll in range(1,101):
        outcome=next(row for row in prepared['outcomes'] if row['roll_min']<=roll<=row['roll_max'])
        result=resolve(data,job,rng=Die(11,roll) if features=='utilizer' else Die(roll))
        assert result['materials']==outcome['materials'],(kind,features,roll)
    assert prepared['utilizer_risk_percent']==(10 if features=='utilizer' else 0)
    assert data==before
