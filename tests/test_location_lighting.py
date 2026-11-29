import pytest
from types import SimpleNamespace

from app.models import Location
from app.extensions import db
from app.services.exceptions import ValidationError
from app.services.location_lighting import normalize_location_lighting
from app.services.combat import CombatService


def test_location_lighting_rejects_invalid_sources():
    with pytest.raises(ValidationError):
        normalize_location_lighting({'mode': 'manual', 'ambient_color': 'red'}, 20, 20)
    with pytest.raises(ValidationError):
        normalize_location_lighting({'local_lights': [{}]}, 20, 20)
    with pytest.raises(ValidationError):
        normalize_location_lighting({'local_lights': [{
            'x': 21, 'z': 2, 'height': 2, 'color': '#ffffff',
            'intensity': 1, 'distance': 5,
        }]}, 20, 20)
    with pytest.raises(ValidationError):
        normalize_location_lighting({'local_lights': [{
            'x': 2, 'z': 2, 'height': 2, 'color': '#ffffff',
            'intensity': 1, 'distance': 5, 'kind': 'laser',
        }]}, 20, 20)
    spot = normalize_location_lighting({'local_lights': [{
        'x': 2, 'z': 2, 'height': 2, 'color': '#ffffff',
        'intensity': 1, 'distance': 5, 'kind': 'spot', 'azimuth': 90,
    }]}, 20, 20)['local_lights'][0]
    assert (spot['kind'], spot['azimuth']) == ('spot', 90)


def test_location_lighting_keeps_fixture_dimensions():
    light = {
        'x': 2, 'z': 2, 'height': 2, 'color': '#ffffff',
        'intensity': 1, 'distance': 5,
        'dimensions': {'width': 1.2, 'depth': 0.3, 'height': 0.5},
    }
    result = normalize_location_lighting({'local_lights': [light]}, 20, 20)
    assert result['local_lights'][0]['dimensions'] == light['dimensions']
    light['dimensions'] = {'width': 0, 'depth': 0.3, 'height': 0.5}
    with pytest.raises(ValidationError):
        normalize_location_lighting({'local_lights': [light]}, 20, 20)


def test_location_numeric_precision_and_lamp_minimum_dimensions():
    lighting = normalize_location_lighting({
        'ambient_intensity': 0.37549, 'directional_azimuth': 12.345,
    }, 20, 20)
    assert lighting['ambient_intensity'] == 0.375
    assert lighting['directional_azimuth'] == 12.345
    for value in ('', ' ', None, float('nan'), float('inf')):
        with pytest.raises(ValidationError):
            normalize_location_lighting({'ambient_intensity': value}, 20, 20)
    light = {
        'x': 2, 'z': 2, 'height': 2, 'color': '#ffffff', 'intensity': 0.375,
        'distance': 5, 'kind': 'spot', 'azimuth': 12.345,
        'dimensions': {'width': 0.05, 'depth': 0.02, 'height': 0.05},
    }
    assert normalize_location_lighting({'local_lights': [light]}, 20, 20)['local_lights'][0]['azimuth'] == 12.345
    light['dimensions']['width'] = 0.005
    with pytest.raises(ValidationError):
        normalize_location_lighting({'local_lights': [light]}, 20, 20)


def test_location_lighting_preserves_gm_hidden_flag():
    light = {'x': 2, 'z': 2, 'height': 2, 'color': '#ffffff', 'intensity': 1, 'distance': 5}
    assert normalize_location_lighting({'local_lights': [light]}, 20, 20)['local_lights'][0]['gm_hidden'] is False
    light['gm_hidden'] = True
    assert normalize_location_lighting({'local_lights': [light]}, 20, 20)['local_lights'][0]['gm_hidden'] is True
    light['gm_hidden'] = 1
    with pytest.raises(ValidationError):
        normalize_location_lighting({'local_lights': [light]}, 20, 20)


def test_location_lighting_accepts_many_sources_and_validates_dark_cells():
    lamp = {'x': 2, 'z': 2, 'height': 2, 'color': '#ffffff', 'intensity': 2, 'distance': 5}
    result = normalize_location_lighting({
        'local_lights': [lamp.copy() for _ in range(12)],
        'dark_tiles': [{'x': 1, 'z': 1}, {'x': 2, 'z': 1}],
    }, 5, 5)
    assert len(result['local_lights']) == 12
    assert result['dark_tiles'] == [{'x': 1, 'z': 1}, {'x': 2, 'z': 1}]
    for invalid in ([{'x': 5, 'z': 1}], [{'x': 1, 'z': 1}, {'x': 1, 'z': 1}], [{'x': 1.5, 'z': 1}]):
        with pytest.raises(ValidationError):
            normalize_location_lighting({'dark_tiles': invalid}, 5, 5)


def test_open_window_is_a_shooting_aperture_but_not_a_movement_door():
    wall = SimpleNamespace(type='wall', tile_x=2, tile_y=2, properties={
        'dimensions': {'width': 3, 'depth': 0.2, 'height': 2.4},
    })
    window = SimpleNamespace(type='window', tile_x=2, tile_y=2, properties={
        'elevation': 1, 'is_open': True,
        'dimensions': {'width': 1.2, 'depth': 0.14, 'height': 1},
    })
    shooter = SimpleNamespace(pos_x=2, pos_y=1)
    target = SimpleNamespace(pos_x=2, pos_y=3)
    assert CombatService._door_is_in_wall(window, wall)
    assert CombatService._line_through_door(shooter, target, window, wall, 1.5)
    assert not CombatService._line_through_door(shooter, target, window, wall, 0.5)
    assert CombatService._object_movement_profile(window)['blocked']


def test_gm_can_save_location_lighting_without_regenerating_tiles(client, create_user, auth_headers):
    gm = create_user('lighting-gm')
    player = create_user('lighting-player')
    lobby_response = client.post('/lobbies/', headers=auth_headers(gm), json={
        'name': 'Lighting test', 'map_type': 'empty', 'chunks_width': 2, 'chunks_height': 2,
    })
    lobby_id = lobby_response.get_json()['id']
    client.post(f'/lobbies/{lobby_id}/join', headers=auth_headers(player))
    tiles = [[{'terrain': 'grass', 'height': 1, 'objects': []} for _ in range(5)] for _ in range(5)]
    created = client.post(f'/lobbies/{lobby_id}/locations', headers=auth_headers(gm), json={
        'name': 'Dark room', 'world_tile_x': 10, 'world_tile_z': 10,
        'grid_width': 5, 'grid_height': 5, 'tiles_data': tiles,
    })
    assert created.status_code == 201
    location_id = created.get_json()['id']
    url = f'/lobbies/{lobby_id}/locations/{location_id}'
    lighting = {
        'mode': 'manual', 'ambient_intensity': 0.1, 'directional_intensity': 0,
        'dark_tiles': [{'x': 2, 'z': 2}],
        'local_lights': [{
            'x': 2.5, 'z': 2.5, 'height': 2, 'color': '#ffc477',
            'intensity': 3, 'distance': 6, 'kind': 'spot', 'azimuth': 45,
        }],
    }
    assert client.put(url, headers=auth_headers(player), json={'lighting': lighting}).status_code == 403
    updated = client.put(url, headers=auth_headers(gm), json={'lighting': lighting})
    assert updated.status_code == 200
    assert updated.get_json()['lighting']['ambient_intensity'] == 0.1
    stored = db.session.get(Location, location_id)
    assert stored.tiles_data == tiles
    assert stored.lighting['mode'] == 'manual'
    assert stored.lighting['local_lights'][0]['color'] == '#ffc477'
    assert stored.lighting['local_lights'][0]['kind'] == 'spot'
    assert stored.lighting['local_lights'][0]['azimuth'] == 45
    assert stored.lighting['dark_tiles'] == [{'x': 2, 'z': 2}]
    assert client.get(url, headers=auth_headers(gm)).get_json()['lighting'] == stored.lighting
    light_url = f'{url}/tile-light'
    assert client.get(f'{light_url}?x=2&z=2', headers=auth_headers(gm)).get_json() == {'level': 1.0, 'dark': False}
    assert client.get(f'{light_url}?x=2&z=2', headers=auth_headers(player)).status_code == 403
    assert client.get(f'{light_url}?x=7&z=2', headers=auth_headers(gm)).status_code == 400
    no_lamp = {**lighting, 'local_lights': []}
    assert client.put(url, headers=auth_headers(gm), json={'lighting': no_lamp}).status_code == 200
    assert client.get(f'{light_url}?x=2&z=2', headers=auth_headers(gm)).get_json() == {'level': 0.07, 'dark': True}
    invalid = client.put(url, headers=auth_headers(gm), json={'lighting': {'mode': 'manual', 'ambient_intensity': 9}})
    assert invalid.status_code == 400
    assert db.session.get(Location, location_id).lighting['local_lights'] == []


def test_resizing_location_cannot_leave_lamps_outside_grid(client, create_user, auth_headers):
    gm = create_user('lighting-resize-gm')
    lobby_id = client.post('/lobbies/', headers=auth_headers(gm), json={
        'name': 'Resize lights', 'map_type': 'empty', 'chunks_width': 1, 'chunks_height': 1,
    }).get_json()['id']
    tiles = [[{'terrain': 'grass', 'height': 1, 'objects': []} for _ in range(6)] for _ in range(6)]
    created = client.post(f'/lobbies/{lobby_id}/locations', headers=auth_headers(gm), json={
        'name': 'Room', 'world_tile_x': 2, 'world_tile_z': 2,
        'grid_width': 6, 'grid_height': 6, 'tiles_data': tiles,
        'lighting': {'local_lights': [{
            'x': 5.5, 'z': 5.5, 'height': 2, 'color': '#ffffff',
            'intensity': 2, 'distance': 6,
        }]},
    })
    assert created.status_code == 201
    location_id = created.get_json()['id']
    updated = client.put(f'/lobbies/{lobby_id}/locations/{location_id}',
                         headers=auth_headers(gm), json={'grid_width': 5, 'grid_height': 5})
    assert updated.status_code == 400
    db.session.expire_all()
    assert db.session.get(Location, location_id).grid_width == 6
