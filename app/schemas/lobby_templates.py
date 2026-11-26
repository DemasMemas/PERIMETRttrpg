import math

from marshmallow import Schema, fields, validates_schema, pre_load, ValidationError
from .templates import ItemTemplateSchema

class LobbyItemTemplateSchema(ItemTemplateSchema):
    uses_catalog_descriptions = False

    lobby_id = fields.Int(dump_only=True)
    created_by = fields.Int(dump_only=True)
    templateVersion = fields.Method('version_id', dump_only=True)

    @pre_load
    def validate_before_conversion(self, data, **kwargs):
        price = data.get('price') if isinstance(data, dict) else None
        if isinstance(price, bool) or isinstance(price, float) and (not math.isfinite(price) or not price.is_integer()):
            raise ValidationError({'price': ['Укажите цену целым числом рублей']})
        if isinstance(data, dict) and data.get('category', getattr(self, 'item_category', None)) == 'artifact':
            from app.services.artifact_template_rules import prepare_artifact_editor_data
            return prepare_artifact_editor_data(data)
        return data

    @validates_schema
    def validate_item_values(self, data, **kwargs):
        errors = {}
        if data.get('category') == 'modification':
            errors['category'] = ['Улучшения устанавливаются через действующие ветки модификаций снаряжения']
        if 'name' in data and not data['name'].strip():
            errors['name'] = ['Введите название предмета']
        for key,limit in (('name',100),('category',50),('subcategory',50),('item_class',50)):
            if isinstance(data.get(key),str) and len(data[key]) > limit:
                errors[key] = [f'Не больше {limit} символов']
        for key, label in (('price', 'Цена'), ('weight', 'Вес'), ('volume', 'Объём')):
            if key in data and (not math.isfinite(data[key]) or data[key] < 0):
                errors[key] = [f'{label} не может быть отрицательной или бесконечной величиной']
        if data.get('price',0)>2_147_483_647:
            errors['price']=['Цена не может превышать 2147483647 ₽']

        def finite_values(value):
            if isinstance(value, float) and not math.isfinite(value):
                return False
            if isinstance(value, dict):
                return all(finite_values(entry) for entry in value.values())
            if isinstance(value, list):
                return all(finite_values(entry) for entry in value)
            return True

        if not finite_values(data.get('attributes')):
            errors['attributes'] = ['Характеристики содержат недопустимое число']
        from app.services.template_validation import validate_attributes
        attribute_errors = validate_attributes(data.get('category',getattr(self,'item_category',None)), data.get('attributes') or {})
        if attribute_errors:
            errors['attributes'] = attribute_errors
        elif data.get('category',getattr(self,'item_category',None))=='jewelry':
            slot=(data.get('attributes') or {}).get('slot_type')
            if slot:data['subcategory']=slot
        if errors:
            raise ValidationError(errors)

    def version_id(self, template):
        if isinstance(template, dict):
            return template.get('templateVersion')
        from app.services.lobby_template_versions import current_version
        version = current_version(template)
        return version.id if version else None
