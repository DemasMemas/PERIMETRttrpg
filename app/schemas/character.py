# app/schemas/character.py
from marshmallow import Schema, fields, validate
from app.services.character_roles import follows_world_time, is_mutant, is_npc

class CharacterCreateSchema(Schema):
    name = fields.Str(required=True, validate=validate.Length(min=1, max=100))
    data = fields.Dict(load_default=dict)

class CharacterSchema(Schema):
    id = fields.Int(dump_only=True)
    name = fields.Str()
    owner_id = fields.Int()
    owner_username = fields.Method("get_owner_username")
    data = fields.Method('get_data')
    visible_to = fields.List(fields.Int())
    editable_to = fields.List(fields.Int())
    time_active = fields.Bool()
    listed_for_rest = fields.Method('get_listed_for_rest')
    created_at = fields.DateTime()
    updated_at = fields.DateTime()
    revision = fields.Int(dump_only=True)

    def get_data(self, obj):
        return obj.data_snapshot()

    def get_listed_for_rest(self, obj):
        return follows_world_time(obj) or (obj.time_active and is_npc(obj) and not is_mutant(obj))

    def get_owner_username(self, obj):
        return obj.owner.username if obj.owner is not None else None
