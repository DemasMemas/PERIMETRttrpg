"""Фон клеток и излучение размещённых ассетов подлокации."""
import math

from app.services.exceptions import ValidationError
from app.services.location_navigation import STOREY_HEIGHT, level_of, number, value

ASSET_RADIATION = 'radiation_source'


def validate_source(properties):
    source = properties.get(ASSET_RADIATION)
    if source is None:
        return
    if (not isinstance(source, dict) or set(source) != {'power', 'radius', 'width', 'depth'}
            or type(source['power']) not in (int, float) or not .1 <= source['power'] <= 10
            or type(source['radius']) is not int or not 0 <= source['radius'] <= 10
            or any(type(source[key]) not in (int, float) or not 0 < source[key] <= 30
                   for key in ('width', 'depth'))):
        raise ValidationError('Проверьте мощность и дальность источника радиации')


def asset_radiation_shape(asset, tile_x=None, tile_y=None):
    decor = tile_x is not None
    props = asset if decor else (value(asset, 'properties') or {})
    source = props.get(ASSET_RADIATION)
    if not isinstance(source, dict):
        return None
    power = number(source.get('power'), 0)
    if not .1 <= power <= 10:
        return None
    radius = source.get('radius')
    if type(radius) is not int or not 0 <= radius <= 10:
        return None
    dimensions = props.get('dimensions')
    if isinstance(dimensions, list):
        dimensions = dict(zip(('width', 'depth'), dimensions))
    scale = (number(props.get('scale'), 1) or 1) if decor and not isinstance(dimensions, dict) else 1
    dimensions = dimensions if isinstance(dimensions, dict) else {}
    width = min(30, max(.005, number(dimensions.get('width'), number(source.get('width'), 1) * scale)))
    depth = min(30, max(.005, number(dimensions.get('depth'), number(source.get('depth'), 1) * scale)))
    if decor:
        x = tile_x + .5 + number(props.get('x'), 0)
        y = tile_y + .5 + number(props.get('z'), 0)
        angle = math.radians(number(props.get('rotation'), 0))
    else:
        x = number(value(asset, 'tile_x'), 0) + .5 + number(props.get('offset_x'), 0)
        y = number(value(asset, 'tile_y'), 0) + .5 + number(props.get('offset_z'), 0)
        angle = number(props.get('rotation'), 0)
    return x, y, width / 2, depth / 2, math.cos(angle), math.sin(angle), radius + .5, power


def asset_radiation_at(shape, tile_x, tile_y):
    # Проверяем пересечение повёрнутого контура с клеткой, расширенной на дальность.
    x, y, width, depth, cos, sin, reach, power = shape
    dx, dy = tile_x + .5 - x, tile_y + .5 - y
    c, s = abs(cos), abs(sin)
    margin = reach * (c + s) - 1e-7
    if (abs(dx) < reach + width * c + depth * s - 1e-7
            and abs(dy) < reach + width * s + depth * c - 1e-7
            and abs(dx * cos - dy * sin) < width + margin
            and abs(dx * sin + dy * cos) < depth + margin):
        return power
    return 0


def radiation_at(location, x, y, level=0):
    tiles = getattr(location, 'tiles_data', None)
    if not isinstance(tiles, list) or not (0 <= y < len(tiles) and 0 <= x < len(tiles[y])):
        return 0.0
    tile = tiles[y][x]
    if not isinstance(tile, dict):
        return 0.0
    total = max(0, number(tile.get('radiation'), 0))
    for asset in getattr(location, 'objects', ()) or ():
        if (ASSET_RADIATION in (value(asset, 'properties') or {})
                and level_of(asset) == level and (shape := asset_radiation_shape(asset))):
            total += asset_radiation_at(shape, x, y)
    for ty, row in enumerate(tiles):
        for tx, cell in enumerate(row):
            for asset in (cell.get('objects') or ()) if isinstance(cell, dict) else ():
                if not isinstance(asset, dict) or ASSET_RADIATION not in asset:
                    continue
                explicit = number(asset.get('level'), None)
                asset_level = (explicit if explicit is not None and int(explicit) == explicit
                               else max(0, math.floor(number(asset.get('elevation'), 0) / STOREY_HEIGHT)))
                if asset_level == level and (shape := asset_radiation_shape(asset, tx, ty)):
                    total += asset_radiation_at(shape, x, y)
    return round(total, 6)
