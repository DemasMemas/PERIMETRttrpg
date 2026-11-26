from marshmallow import Schema, fields, post_dump

class ItemTemplateSchema(Schema):
    uses_catalog_descriptions = True

    @post_dump
    def weapon_compatibility(self, data, **kwargs):
        from app.services.catalog_descriptions import describe_template, glove_description, glove_name
        from app.services.weapon_catalog import normalize_template
        if data.get('category') == 'gloves':
            data['name'] = glove_name(data['name'])
        gloves = glove_description(data)
        if gloves:
            data['description'] = gloves
        if data.get('category') == 'consumable':
            from app.services.consumable_effects import enrich_imported_consumable
            attributes = data.get('attributes') or {}
            profile = enrich_imported_consumable(
                attributes, data.get('description') or '',
                name=data.get('name'), subcategory=data.get('subcategory'),
            )
            if profile is not None:
                if 'addiction' in profile:
                    from app.services.addictions import resolve_addiction_profile
                    profile = {**profile, 'addiction': resolve_addiction_profile(
                        profile, attributes.get('catalog_name') or data.get('name'), data.get('price'),
                    )}
                data['attributes'] = {**attributes, 'consumable': profile}
            if data.get('name', '').casefold() == 'активированный уголь (таблетка)' and not (profile or {}).get('editor_version'):
                data['description'] = describe_template(data)
        if data.get('name','').casefold() in {'фонарик','улучшенный фонарик','налобный фонарик','налобный фонарь'} and data.get('category')!='weapon_module':
            from app.services.catalog_descriptions import describe_template
            data['description']=describe_template(data)
        data = normalize_template(data)
        from app.services.magazine_compatibility import serialize_magazine_compatibility
        data = serialize_magazine_compatibility(data)
        if self.uses_catalog_descriptions:
            from app.services.equipment_catalog import public_catalog_description
            data['description'] = public_catalog_description(data)
        return data

    id = fields.Int(dump_only=True)
    name = fields.Str(required=True)
    category = fields.Str(required=True)
    subcategory = fields.Str(load_default=None)
    item_class = fields.Str(load_default=None)
    description = fields.Str(load_default='')
    price = fields.Int(load_default=0)
    weight = fields.Float(load_default=0.0)
    volume = fields.Float(load_default=0.0)
    attributes = fields.Dict(load_default=dict)
    compatible_ids = fields.List(fields.Int(), load_default=list)
    created_at = fields.DateTime(dump_only=True)
    updated_at = fields.DateTime(dump_only=True)
