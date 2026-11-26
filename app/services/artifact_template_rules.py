"""Свойства, которые можно собрать из действующих правил артефактов."""

import math

from marshmallow import ValidationError

from app.services.world_rules import artifact_catalog


CLASSES = {'trash': 'Мусор', '1': '1 класс', '2': '2 класс', '3': '3 класс', 'x': 'X класс'}


def _number(label='Величина', initial=1, maximum=1000, *, minimum=1, step=1, key='value'):
    return {'key': key, 'label': label, 'initial': initial, 'minimum': minimum,
            'maximum': maximum, 'step': step}


def _property(key, label, positive=None, negative=None, *, parameters=()):
    return {'key': key, 'label': label, 'positive': positive, 'negative': negative,
            'parameters': list(parameters)}


def _signed(key, label, *, phrase=None, unit='', reverse=False):
    phrase = phrase or label
    plus, minus = ('-', '+') if reverse else ('+', '-')
    return _property(key, label, f'{phrase} {plus}{{value}}{unit}', f'{phrase} {minus}{{value}}{unit}',
                     parameters=[_number('Проценты', 5, 100) if unit == '%' else _number()])


def _conditional(key, label, phrase, *, percent=False, reverse=False):
    unit = '%' if percent else ''
    plus, minus = ('-', '+') if reverse else ('+', '-')
    condition = ', если накоплено хотя бы {radiation} радиации'
    return _property(
        f'{key}_with_radiation', f'{label} при накопленной радиации',
        f'{phrase} {plus}{{value}}{unit}{condition}', f'{phrase} {minus}{{value}}{unit}{condition}',
        parameters=[_number('Проценты', 5, 100) if percent else _number(),
                    _number('Минимум радиации', 20, 1000, key='radiation')],
    )


def _thermal_reaction(key, label, *, percent=False, reverse=False):
    unit = '%' if percent else ''
    plus, minus = ('-', '+') if reverse else ('+', '-')
    phrase = f'При получении термического урона {label.lower()} '
    return _property(
        f'{key}_after_thermal_damage', f'{label} после термического урона',
        phrase + f'{plus}{{value}}{unit} на {{rounds}} раунда',
        phrase + f'{minus}{{value}}{unit} на {{rounds}} раунда',
        parameters=[_number('Проценты', 5, 100) if percent else _number(),
                    _number('Длительность, раундов', 2, 100, key='rounds')],
    )


PROPERTIES = [
    *[_signed(key, label) for key, label in (
        ('awareness', 'Внимательность'), ('accuracy', 'Точность'), ('stealth', 'Скрытность'),
        ('will', 'Воля'), ('strength', 'Сила'), ('strength_bonus', 'Бонус Силы'),
        ('physical_skills', 'Физические навыки'), ('other_skills', 'Прочие навыки'),
        ('throw_range', 'Дополнительная дальность метания'),
    )],
    _signed('movement_penalty', 'Штраф перемещения', reverse=True),
    _signed('bleeding', 'Тяжесть кровотечений', reverse=True),
    _signed('protection_all', 'Все защиты', unit='%'),
    *[_signed(f'protection_{key}', f'Защита от {name}', unit='%') for key, name in (
        ('physical', 'физического урона'), ('chemical', 'химического урона'),
        ('thermal', 'термического урона'), ('electric', 'электрического урона'),
        ('radiation', 'радиации'), ('psi', 'псионического урона'),
    )],
    _signed('melee_damage', 'Урон в ближнем бою', unit='%'),
    _signed('incoming_physical', 'Входящий физический урон', unit='%', reverse=True),
    _property('incoming_thermal', 'Дополнительный термический урон',
              negative='Увеличен Термический урон +{value}%', parameters=[_number('Проценты', 10, 100)]),
    _property('radiation', 'Радиация за перемещение',
              '-{value} Радиация за перемещение', '+{value} Радиация за перемещение', parameters=[_number()]),
    _property('health', 'ОЗ за перемещение',
              'Общее здоровье +{value} за перемещение', 'Общее здоровье -{value} за перемещение',
              parameters=[_number('ОЗ', 25)]),
    _property('pain_movement', 'Боль за перемещение',
              'Облегчает боль на {value} уровень за перемещение', 'Усиливает боль на {value} уровень за перемещение',
              parameters=[_number('Уровни боли', 1, 10)]),
    _property('pain_round', 'Облегчение боли каждый раунд',
              'Облегчает боль на {value} уровень каждый раунд', parameters=[_number('Уровни боли', 1, 10)]),
    _property('armor_wear', 'Снижение урона по броне',
              'Получаемый урон по броне снижен на {value}', parameters=[_number('Единицы урона', 10)]),
    _property('running_cost', 'Дополнительные ОД на бег и спринт',
              negative='Бег и Спринт занимают на {value} ОД больше', parameters=[_number('ОД', 1, 20)]),
    _property('breath', 'Дополнительная длительность одышки',
              negative='Одышка на {value} раунд дольше', parameters=[_number('Раунды', 1, 20)]),
    _property('healing_boost', 'Усиление восстановления здоровья',
              'Восстановление здоровья из любых источников {value}%',
              parameters=[_number('От обычного, %', 125, 1000, minimum=101)]),
    _property('healing_penalty', 'Ослабление восстановления здоровья',
              negative='Восстановление здоровья из любых источников {value}%',
              parameters=[_number('От обычного, %', 75, 99)]),
    _property('radiation_clear', 'Вывод всей радиации каждую минуту',
              'Выводит всю радиацию каждую минуту'),
    _property('radiation_health_cost', 'Трата ОЗ за выведение радиации',
              negative='За каждую выведенную единицу радиации снижает Общее здоровье на {value}',
              parameters=[_number('ОЗ за единицу радиации', 5)]),
    _conditional('accuracy', 'Точность', 'Точность'),
    _conditional('movement_penalty', 'Штраф перемещения', 'Штраф перемещения', reverse=True),
    _conditional('protection_all', 'Все защиты', 'Все защиты', percent=True),
    *[_conditional(f'protection_{key}', f'Защита от {name}', f'Защита от {name}', percent=True)
      for key, name in (
          ('physical', 'физического урона'), ('chemical', 'химического урона'),
          ('thermal', 'термического урона'), ('electric', 'электрического урона'),
          ('radiation', 'радиации'), ('psi', 'псионического урона'),
      )],
    _thermal_reaction('movement_penalty', 'Штраф перемещения', reverse=True),
    _thermal_reaction('physical_protection', 'Защита от физического урона', percent=True),
    _thermal_reaction('bleeding', 'Тяжесть кровотечений', reverse=True),
    _property('physical_backlash', 'Шанс получить ожог при физическом уроне',
              negative='При получении физического урона шанс {chance}% получить {value} термического урона',
              parameters=[_number('Шанс, %', 25, 100, key='chance'), _number('Урон', 10)]),
    _property('electric_backlash', 'Дополнительный электрический урон при ранении',
              negative='При получении урона дополнительно наносит {value} электрического урона',
              parameters=[_number('Урон', 10)]),
    *[_property(f'block_{key}', f'Запрет на {label}', negative=f'Не позволяет использовать {phrase}')
      for key, label, phrase in (
          ('radio', 'радиосвязь', 'рацию'), ('detector', 'детекторы', 'детектор'),
          ('compass', 'компас', 'компас'), ('electronics', 'электроприборы', 'электроприборы'),
      )],
]
PROPERTY_BY_KEY = {item['key']: item for item in PROPERTIES}


def _group(key):
    if key.endswith('_with_radiation'):
        return 'При накопленной радиации'
    if key.endswith(('_after_thermal_damage', '_backlash')):
        return 'После получения урона'
    if key.startswith(('protection_', 'incoming_')) or key == 'armor_wear':
        return 'Защита'
    if key.startswith(('health', 'healing_', 'pain_', 'radiation')) or key == 'bleeding':
        return 'Здоровье и радиация'
    if key.startswith('block_'):
        return 'Устройства'
    if key in {'movement_penalty', 'running_cost', 'breath', 'melee_damage', 'throw_range'}:
        return 'Перемещение и бой'
    return 'Навыки'


def artifact_editor_catalog():
    return {
        'classes': CLASSES,
        'anomaly_types': list(dict.fromkeys(item['anomaly_type'] for item in artifact_catalog())),
        'properties': [{**rule, 'group': _group(rule['key'])} for rule in PROPERTIES],
    }


def _validated_value(value, parameter):
    if (type(value) not in (int, float) or not math.isfinite(value)
            or not parameter['minimum'] <= value <= parameter['maximum']
            or parameter['step'] == 1 and not float(value).is_integer()):
        raise ValidationError('Укажите допустимое число для свойства артефакта')
    return int(value) if parameter['step'] == 1 else round(value, 2)


def prepare_artifact_editor_data(data):
    attrs = data.get('attributes')
    if not isinstance(attrs, dict) or 'artifact_properties' not in attrs:
        return data
    rarity = attrs.get('artifact_class')
    if not isinstance(rarity, str) or rarity not in CLASSES or attrs.get('anomaly_type') not in artifact_editor_catalog()['anomaly_types']:
        raise ValidationError({'attributes': ['Выберите класс редкости и вид аномалий']})
    selections = attrs['artifact_properties']
    if not isinstance(selections, dict) or set(selections) != {'positive', 'negative'}:
        raise ValidationError({'attributes': ['Укажите положительные и отрицательные свойства']})
    seen = set()
    texts = {}
    for side in ('positive', 'negative'):
        rows = selections[side]
        if not isinstance(rows, list) or len(rows) > len(PROPERTIES):
            raise ValidationError({'attributes': ['Некорректный список свойств артефакта']})
        phrases = []
        for row in rows:
            key = row.get('key') if isinstance(row, dict) else None
            rule = PROPERTY_BY_KEY.get(key) if isinstance(key, str) else None
            if not rule or not rule[side] or key in seen:
                raise ValidationError({'attributes': ['Выберите доступное свойство без повторов']})
            seen.add(key)
            values = row.get('values')
            if not isinstance(values, dict) or set(values) != {param['key'] for param in rule['parameters']}:
                raise ValidationError({'attributes': ['Укажите величины выбранного свойства']})
            checked = {param['key']: _validated_value(values[param['key']], param) for param in rule['parameters']}
            phrases.append(rule[side].format_map(checked))
        texts[f'{side}_effect'] = '. '.join(phrases) or 'Нет'
    return {**data, 'item_class': attrs['artifact_class'], 'attributes': {**attrs, **texts}}
