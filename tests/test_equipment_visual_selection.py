"""Выбор существующей внешности не подменяет игровые свойства предмета."""
import pytest
from app.services.character_appearance import equipment_visual, allowed_equipment_models, public_character_appearance
from app.services.template_validation import validate_attributes
from app.services.helmet_compatibility import is_respirator
from app.services.vest_equipment import pouch_model, vest_visuals


@pytest.mark.parametrize('category,slot,model',[
    ('armor','armor',next(iter(allowed_equipment_models('armor',{})))) ,
    ('helmet','helmet','helmet_udarnik'),('gas_mask','gasMask','gasmask_gp7'),
    ('backpack','backpack','backpack_bfrr'),('glasses','glasses','glasses_deglass'),
    ('gloves','gloves','gloves_leather'),('headphones','headphones','headphones_gssh'),
    ('mask','mask','mask_ghost'),('jewelry','ring','ring_gold'),
])
def test_new_named_equipment_uses_selected_existing_model(category,slot,model):
    attrs={'appearance_model':model}
    if category=='jewelry':attrs['slot_type']='ring'
    assert not validate_attributes(category,attrs)
    item={'templateId':1000001,'name':'Предмет с новым названием','attributes':attrs}
    assert equipment_visual(item,slot)==model
    assert model in public_character_appearance({'equipment':{slot:item}},include_belt=False)['gear']


@pytest.mark.parametrize('category,attrs',[
    ('helmet',{'appearance_model':'/static/foreign.glb'}),
    ('helmet',{'appearance_model':'backpack_bfrr'}),
    ('jewelry',{'slot_type':'earrings','appearance_model':'ring_gold'}),
    ('jewelry',{'slot_type':{},'appearance_model':'ring_gold'}),
    ('weapon',{'appearance_model':'helmet_udarnik'}),
    ('helmet',{'appearance_model':{}}),
])
def test_model_must_belong_to_equipment_type(category,attrs):
    assert validate_attributes(category,attrs)


def test_model_changes_only_appearance_and_preserves_old_name_fallback():
    item={'templateId':7,'name':'ГП-7','attributes':{'appearance_model':'gasmask_respirator'}}
    assert equipment_visual(item,'gasMask')=='gasmask_respirator'
    assert not is_respirator(item)
    assert equipment_visual({'templateId':7,'name':'Шлем Гусар'},'helmet')=='helmet_gusar'
    bracelet={'templateId':7,'name':'Мой браслет','attributes':{'appearance_model':'bracelet_gold'}}
    assert equipment_visual(bracelet,'bracelet1')=='bracelet_right_gold'
    assert equipment_visual(bracelet,'bracelet2')=='bracelet_left_gold'


def test_pouch_shape_does_not_change_plate_limits():
    pouch={'templateId':7,'name':'Мой подсумок','attributes':{'appearance_model':'pouch_plate'}}
    assert pouch_model(pouch)=='utility'
    assert pouch_model(pouch,appearance=True)=='plate'
    assert vest_visuals({'vest':{'templateId':8,'pouches':[pouch]}})['pouches']==['plate']
