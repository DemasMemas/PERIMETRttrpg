import cProfile


from app.extensions import db
from app.models import LocationObject
from app.services.combat import CombatService
from test_grenade_rules import grenade_game


def test_unrelated_floor_does_not_scan_passages(grenade_game):
    actor=grenade_game['actor_location'];target=grenade_game['target_location']
    target.pos_x,target.pos_y=actor.pos_x+1,actor.pos_y
    db.session.add(LocationObject(location_id=actor.location_id,type='floor',tile_x=30,tile_y=30,
        properties={'level':1,'dimensions':{'width':2,'depth':2,'height':.12}}));db.session.commit()
    profile=cProfile.Profile();profile.enable()
    try:result=CombatService._cover_analysis(actor.location_id,actor,target)
    finally:profile.disable()
    assert not any(getattr(entry.code,'co_name',None)=='opening_at' for entry in profile.getstats())
    assert not result['zones']


def test_crossed_floor_still_blocks_and_real_opening_still_passes(grenade_game):
    actor=grenade_game['actor_location'];target=grenade_game['target_location']
    target.pos_x,target.pos_y,target.floor_level=actor.pos_x+2,actor.pos_y,1
    floor=LocationObject(location_id=actor.location_id,type='floor',tile_x=3,tile_y=5,
        properties={'level':1,'building_id':'cover-test','dimensions':{'width':4,'depth':4,'height':.12}})
    db.session.add(floor);db.session.commit()
    assert CombatService._cover_analysis(actor.location_id,actor,target)['zones']['head']['object_id']==floor.id
    hole=LocationObject(location_id=actor.location_id,type='floor_opening',tile_x=3,tile_y=5,
        properties={'level':1,'building_id':'cover-test','dimensions':{'width':4,'depth':4,'height':.12}})
    db.session.add(hole);db.session.commit()
    assert 'head' not in CombatService._cover_analysis(actor.location_id,actor,target)['zones']
