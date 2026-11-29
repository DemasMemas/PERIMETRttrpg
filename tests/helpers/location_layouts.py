"""Геометрия подлокаций для изолированных браузерных проверок."""
import math

from app.services.anomaly_profiles import anomaly_catalog

SCENE_WIDTH = 38
SCENE_HEIGHT = 34
STRESS_WIDTH = 64
STRESS_HEIGHT = 56
SIZE = 96


def base_terrain():
    tiles = []
    for z in range(SCENE_HEIGHT):
        row = []
        for x in range(SCENE_WIDTH):
            height = round(1 + 0.08 * math.sin(x / 3) * math.cos(z / 4), 2)
            terrain = 'grass'
            if 3 <= x <= 16 and 3 <= z <= 15:
                terrain, height = 'rock', 1
            elif 20 <= x <= 35 and 2 <= z <= 18:
                terrain, height = 'rock', 1
            elif abs(z - (20 + math.sin(x / 4))) < 1.4:
                terrain, height = 'sand', 1
            elif x >= 25 and z >= 25:
                terrain = 'swamp'
            if x <= 2 and 6 <= z <= 10:
                terrain = 'sand'
            if 27 <= x <= 33 and 26 <= z <= 30 and math.hypot(x - 30, z - 28) < 3.4:
                terrain, height = 'water', 0.65
            if 10 <= x <= 18 and 24 <= z <= 31:
                terrain, height = 'rock', 1
            if 30 <= x <= 36 and 19 <= z <= 24:
                terrain, height = 'rock', 1
            hill_distance = math.hypot(x - 5, z - 20)
            if 2 <= x <= 9 and 17 <= z <= 23 and hill_distance < 4.5:
                height = round(1 + 1.4 * max(0, 1 - (hill_distance / 4.5) ** 2) ** 2, 2)
            if 22 <= x <= 26 and 21 <= z <= 24:
                height = 2.6
            row.append({'terrain': terrain, 'height': height, 'objects': [], 'radiation': 0})
        tiles.append(row)

    decor = (
        ('tree', 1, 2), ('tree', 1, 12), ('tree', 2, 25), ('tree', 7, 31),
        ('tree', 19, 22), ('tree', 22, 30), ('tree', 36, 23), ('tree', 36, 30),
        ('rock', 20, 25), ('rock', 23, 27), ('rock', 25, 22),
        ('tent', 4, 24), ('tent', 6, 25),
    )
    for kind, x, z in decor:
        tiles[z][x]['objects'].append({'type': kind})
    tiles[3][9]['objects'].append({
        'type': 'poster', 'x': 0, 'z': 0.13, 'elevation': 1.6,
        'rotation': -90, 'color': '#d9b97b',
        'dimensions': {'width': 0.8, 'depth': 0.035, 'height': 1.1},
    })

    colors = {
        'void': '#9a88c7', 'electric': '#7bc5ee', 'fire': '#f6a258',
        'radiation': '#a5c961', 'acid': '#a8d26e', 'psi': '#ba9bd2',
    }
    for index, anomaly in enumerate(anomaly_catalog()):
        x = 20 + (index % 8) * 2
        z = 2 + (index // 8) * 3
        visual = anomaly.get('visual') or 'void'
        tiles[z][x]['objects'].append({
            'type': 'anomaly', 'anomalyKey': anomaly['key'],
            'anomalyName': anomaly['name'], 'anomalyRank': anomaly.get('rank'),
            'anomalyCategory': anomaly.get('category'), 'anomalyType': visual,
            'color': colors.get(visual, '#9a88c7'), 'x': 0, 'z': 0,
        })
    tiles[11][34]['radiation'] = 2
    tiles[14][34]['radiation'] = 4
    return tiles


def extended_terrain():
    base = base_terrain()
    tiles = []
    for z in range(STRESS_HEIGHT):
        row = []
        for x in range(STRESS_WIDTH):
            if x < SCENE_WIDTH and z < SCENE_HEIGHT:
                row.append(base[z][x])
                continue
            terrain = 'grass'
            height = round(1 + 0.05 * math.sin(x / 4) * math.cos(z / 6), 2)
            if x >= 38 and abs(z - (20 + 1.5 * math.sin(x / 5))) < 1.5:
                terrain, height = 'sand', 1
            elif 40 <= x <= 45 and 40 <= z <= 45:
                terrain, height = 'rock', 1.35
            elif x >= 51 and z >= 37:
                terrain = 'swamp'
            if 54 <= x <= 60 and 44 <= z <= 50 and math.hypot(x - 57, z - 47) < 3.5:
                terrain, height = 'water', 0.65
            row.append({'terrain': terrain, 'height': height, 'objects': [], 'radiation': 0})
        tiles.append(row)
    for index in range(45):
        x = 38 + (index * 17) % 26
        z = 34 + (index * 23) % 22
        tile = tiles[z][x]
        if tile['terrain'] == 'grass':
            tile['objects'].append({'type': 'tree' if index % 3 == 0 else 'rock'})
    return tiles


def multi_level_layout():
    tiles = [[{'terrain': 'grass', 'height': 1, 'objects': [], 'radiation': 0}
              for _ in range(SIZE)] for _ in range(SIZE)]
    for y in range(SIZE):
        for x in range(SIZE):
            if 4 <= x % 32 <= 28 and 4 <= y % 32 <= 28:
                tiles[y][x]['terrain'] = 'rock'
            if 54 <= x <= 59 and 53 <= y <= 58:
                tiles[y][x]['terrain'] = 'water'
    objects = []
    def add(name,kind,x,y,w,d,h,**props):
        if isinstance(props.get('cover_class'),int):
            props['cover_class']={20:'medium',40:'strong',60:'very_strong'}[props['cover_class']]
        objects.append({'name':name,'type':kind,'tile_x':x,'tile_y':y,'properties':{
            'dimensions':{'width':w,'depth':d,'height':h}, 'color':'#8d8778', **props}})
    for x,cover in ((42,20),(48,40),(54,60)):
        add(f'Полное укрытие {cover}', 'wall',x,16,3,.25,2.4,cover_class=cover)
        add(f'Низкое укрытие {cover}', 'wall',x,22,3,.25,.8,cover_class=cover)
    def room(x,y,building,level=0):
        add('Пол комнаты','floor',x,y,12,12,.12,building_id=building,level=level,cover_class=60)
        for dx,dy,w,rotation in ((0,-6,12,0),(0,6,12,0),(-6,0,12,math.pi/2),(6,0,12,math.pi/2)):
            add('Стена комнаты','wall',x+dx,y+dy,w,.25,2.4,building_id=building,level=level,rotation=rotation,cover_class=40)
    room(16,48,'grenade-cloud-room')
    add('Дверь дыма/газа','door',16,54,1.4,.2,2.1,is_open=False,building_id='grenade-cloud-room')
    add('Окно дыма/газа','window',10,48,1.5,.2,1.2,elevation=.9,rotation=math.pi/2,is_open=False,building_id='grenade-cloud-room')
    add('Перегородка с обходом','wall',16,48,7,.2,2.4,cover_class=20,building_id='grenade-cloud-room')
    room(80,48,'grenade-storeys')
    room(80,48,'grenade-storeys',1)
    add('Межэтажный пролом','floor_opening',82,48,2,2,.12,building_id='grenade-storeys',level=1)
    add('Лестница на второй этаж','stairs',76,48,1.5,4,2.4,building_id='grenade-storeys',level=0,to_level=1)
    add('Вход двухэтажного дома','door',80,54,1.4,.2,2.1,is_open=True,building_id='grenade-storeys')
    add('Мост над водой','floor',56,55,2,6,.15,elevation=1,cover_class=20)
    room(48,80,'grenade-flash-room')
    add('Дверь вспышки','door',48,74,1.4,.2,2.1,is_open=False,building_id='grenade-flash-room')
    add('Окно вспышки','window',54,80,1.5,.2,1.2,elevation=.9,rotation=math.pi/2,is_open=True,building_id='grenade-flash-room')
    for x,y in ((77,76),(80,76),(83,76)):
        add('Ящик снабжения','military_crate',x,y,1,.8,.65,contents=[])
    return tiles,objects
