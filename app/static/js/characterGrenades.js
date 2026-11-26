import {
    Box3, BoxGeometry, CylinderGeometry, Group, LatheGeometry, Mesh, MeshStandardMaterial,
    TorusGeometry, Vector2,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const GRENADE_MODELS = Object.freeze({
    rgd5: 'Граната РГД-5',
    f1: 'Граната Ф-1',
    rgn: 'Граната РГН',
    rgo: 'Граната РГО',
    bang793: 'Граната Bang-79-3',
    vog25: 'Подствольная граната Вог-25',
    n1012: 'Подствольная граната N-101-2',
    og12: 'Граната ОГ-12',
    underbarrel_gas: 'Подствольный газовый',
    underbarrel_smoke: 'Подствольный дымовой',
    underbarrel_flash: 'Подствольный светошумовой',
    zarya: 'Светошумовая граната Заря',
    flashm2: 'Светошумовая граната Flash-M2',
    fakel: 'Светошумовая граната Факел',
    molotov: 'Коктейль Молотова',
    napalm: 'Зажигательная граната Napalm-AN',
    rg60tb: 'Термобарическая граната РГ-60ТБ',
    cheremukha: 'Химическая граната Черемуха',
    refresher: 'Химическая граната Refresher',
    rdg6: 'Дымовая граната РДГ-6',
    screen: 'Дымовая граната Screen',
    improvised_bomb: 'Кустарная бомба',
});

const normalizeName = name => String(name || '').toLowerCase().replace(/[^а-яa-z0-9]/gu, '');
const keysByName = new Map(Object.entries(GRENADE_MODELS).flatMap(([key, name]) => [
    [normalizeName(name), key], [normalizeName(name.replace(/граната /iu, '')), key],
]));
keysByName.set('м67', 'bang793');
keysByName.set('m67', 'bang793');

export function grenadeModel(item) {
    if (item?.category && item.category !== 'grenade') return;
    const key = item?.attributes?.explosive_key;
    if (Object.hasOwn(GRENADE_MODELS, key)) return key;
    return keysByName.get(normalizeName(item?.attributes?.catalog_name || item?.name));
}

export function isLauncherGrenade(item) {
    if (item?.category !== 'grenade') return false;
    const key = grenadeModel(item);
    return Boolean(item.attributes?.caliber || item.caliber
        || /^подствольн/iu.test(String(item.subcategory || '').trim())
        || Object.hasOwn(underbarrelTips, key) || key === 'og12'
        || /^(?:граната\s+)?(?:рош|rosh)[\s-]*92$/iu.test(String(item.name || '').trim()));
}

const palette = {
    olive: 0x575b38, darkOlive: 0x454b34, green: 0x62703d, fadedGreen: 0x798260,
    khaki: 0x8f8059, ochre: 0xa19154, rubber: 0x343733, charcoal: 0x474c47,
    steel: 0x81847c, alloy: 0x9b9b8c, white: 0xbab4a2, red: 0x8e483c,
    blue: 0x475e65, glass: 0x4c502c, cloth: 0xa3997b, brass: 0x8b7d55, yellow: 0xb9a05e,
    ivory: 0xcfcec5, slate: 0x535750,
};
const models = new Map();
const unit = .038;
const underbarrelTips = {
    vog25: 'darkOlive', n1012: 'darkOlive', underbarrel_gas: 'green',
    underbarrel_smoke: 'steel', underbarrel_flash: 'yellow',
};

function createParts() {
    const parts = new Map();
    function add(shade, geometry) {
        if (!parts.has(shade)) parts.set(shade, []);
        parts.get(shade).push(geometry);
    }
    return {
        parts,
        profile(shade, points, sides = 18, yaw = 0) {
            add(shade, new LatheGeometry(points.map(([r, y]) => new Vector2(r, y)), sides).rotateY(yaw));
        },
        ring(shade, radius, y, height = .1, sides = 18, yaw = 0) {
            add(shade, new CylinderGeometry(radius, radius, height, sides).rotateY(yaw).translate(0, y, 0));
        },
        box(shade, width, height, depth, x, y, z, roll = 0) {
            add(shade, new BoxGeometry(width, height, depth).rotateZ(roll).translate(x, y, z));
        },
        loop(shade, x, y, z) {
            add(shade, new TorusGeometry(.215, .039, 5, 14).rotateY(.5).translate(x, y, z));
        },
        radials(shade, radius, y, count, width, height, depth) {
            for (let i = 0; i < count; i++) {
                const angle = 2 * Math.PI * i / count;
                add(shade, new BoxGeometry(width, height, depth).translate(0, y, radius).rotateY(angle));
            }
        },
    };
}

// Наружные детали читаются с игровой камеры. Размеры заданы в условных единицах модели.
function top(parts, y, radius, shade = 'charcoal', lever = 'steel') {
    parts.ring(shade, .28, y + .09, .18, 10);
    parts.box(lever, radius + .20, .085, .23, (radius - .16) / 2, y + .19, 0, -.07);
    parts.box(lever, .086, .67, .235, radius + .008, y - .15, 0, .08);
    parts.loop('steel', -.29, y + .17, .14);
}

function paleCap(parts, y) {
    parts.profile('ivory', [[0,y-.05],[.52,y-.05],[.58,y+.04],[.57,y+.52],
        [.52,y+.73],[.35,y+.88],[.16,y+.92],[0,y+.92]]);
    parts.radials('ivory', .545, y+.32, 14, .042, .52, .06);
    parts.box('alloy', .092, .94, .19, -.66, y-.04, .04, -.09);
    parts.loop('steel', -.55, y+.49, .17);
}

function segmentedBody(parts, shade, rings, panels, sides) {
    parts.profile(shade, rings, sides);
    for (const [radius, y, height] of panels) {
        parts.radials(shade, radius, y, sides, .32, height, .095);
    }
}

function canister(parts, {
    shade, trim = 'charcoal', stripe, stripeY = 1.42, radius = .65, height = 2.38,
    cap = 'charcoal', edges = true, grooves = false, vents = false, lid = false,
}) {
    parts.profile(shade, [[0,.1],[radius*.90,.1],[radius,.20],[radius,height-.11],
        [radius*.91,height],[0,height]]);
    if (edges) {
        parts.ring(trim, radius + .019, .22, .11);
        parts.ring(trim, radius + .015, height - .13, .10);
    }
    if (stripe) parts.ring(stripe, radius + .006, stripeY, .15);
    if (grooves) parts.radials(shade, radius*.99, height*.49, 12, .13, height*.68, .065);
    if (vents) {
        for (const y of [.60, height - .54]) parts.radials('rubber', radius - .008, y, 8, .10, .12, .039);
    }
    if (lid) parts.ring(cap, radius*.92, height + .065, .16);
    else top(parts, height, radius, cap);
}

function underbarrel(parts) {
    parts.profile('darkOlive', [[0,0],[.43,0],[.49,.10],[.49,1.45],[.44,1.54],[0,1.54]]);
    parts.ring('charcoal', .51, .23, .10);
    parts.ring('charcoal', .50, .52, .07);
    parts.ring('brass', .50, .92, .075);
    parts.profile('tip', [[.44,1.50],[.45,1.61],[.37,1.83],[.22,1.96],[.08,1.99],[0,1.99]]);
}

const exteriors = {
    rgd5(parts) {
        parts.profile('olive', [[0,.04],[.28,.04],[.53,.21],[.69,.54],[.73,.89],
            [.69,1.19],[.54,1.50],[.28,1.69],[0,1.70]]);
        parts.ring('darkOlive', .73, .85, .05);
        top(parts, 1.68, .63);
    },
    f1(parts) {
        segmentedBody(parts, 'darkOlive', [[0,.09],[.42,.09],[.58,.22],[.66,.62],[.67,1.33],
            [.53,1.66],[.27,1.84],[0,1.84]], [[.56,.33,.23],[.63,.66,.34],[.65,1.05,.35],[.57,1.43,.34]], 10);
        top(parts, 1.82, .58);
    },
    rgn(parts) {
        parts.profile('fadedGreen', [[0,.1],[.45,.11],[.67,.34],[.75,.74],[.74,1.03],
            [.63,1.33],[.43,1.55],[0,1.65]]);
        parts.ring('green', .755, .84, .07);
        paleCap(parts, 1.53);
    },
    rgo(parts) {
        segmentedBody(parts, 'olive', [[0,.10],[.39,.11],[.63,.32],[.73,.56],[.79,.86],
            [.74,1.11],[.60,1.41],[.35,1.63],[0,1.66]], [[.50,.32,.16],[.64,.55,.22],[.71,.75,.15]], 12);
        parts.ring('darkOlive', .796, .90, .08);
        paleCap(parts, 1.54);
    },
    bang793(parts) {
        parts.profile('olive', [[0,.07],[.34,.13],[.61,.30],[.75,.58],[.78,.88],
            [.68,1.18],[.48,1.43],[.27,1.54],[0,1.55]], 20);
        top(parts, 1.52, .67, 'olive');
    },
    og12(parts) {
        parts.profile('ochre', [[0,0],[.23,0],[.23,3.04],[.28,3.09],[.28,4.82],[0,4.82]], 12);
        parts.profile('blue', [[0,.02],[.23,.03],[.235,1.66],[.23,1.72],[0,1.72]], 12);
        parts.profile('steel', [[.27,4.80],[.23,4.99],[.13,5.24],[.13,5.36],[0,5.37]], 12);
        parts.ring('brass', .252, 1.77, .075, 12);
        for (const y of [2.07,2.24,2.41,2.58,2.75,2.92,3.23,3.40,3.57,3.74,3.91,4.08,4.25,4.42]) {
            parts.ring('khaki', y < 3 ? .245 : .293, y, .047, 12);
        }
    },
    zarya(parts) {
        parts.profile('charcoal', [[0,0],[.28,.035],[.49,.15],[.66,.31],[.78,.56],[.82,.88],[0,.88]]);
        parts.radials('slate', .77, .66, 16, .09, .40, .088);
        parts.radials('rubber', .56, .24, 12, .094, .10, .08);
        parts.ring('slate', .834, .87, .09);
        parts.profile('ivory', [[0,.90],[.78,.90],[.73,1.10],[.62,1.31],[.40,1.51],
            [.26,1.63],[.26,1.98],[0,1.98]]);
        parts.profile('steel', [[0,1.96],[.17,1.96],[.17,2.64],[.12,2.75],[0,2.75]], 12);
        parts.box('alloy', .09, .47, .17, -.35, 1.64, .06);
        parts.box('alloy', .09, .67, .17, -.57, 1.17, .06, -.72);
        parts.loop('steel', -.27, 2.04, .16);
    },
    flashm2(parts) {
        canister(parts, { shade:'charcoal', trim:'steel', stripe:'alloy', radius:.60, height:2.57, vents:true });
    },
    fakel(parts) {
        canister(parts, { shade:'blue', trim:'charcoal', stripe:'ochre', stripeY:1.86, radius:.58, height:2.68, cap:'alloy' });
        parts.radials('charcoal', .57, 1.21, 6, .16, .72, .08);
        parts.ring('ochre', .59, .85, .075);
    },
    molotov(parts) {
        parts.profile('glass', [[0,.04],[.39,.04],[.51,.14],[.53,.28],[.53,1.71],
            [.49,1.94],[.21,2.19],[.17,2.45],[.19,2.53],[0,2.54]], 16);
        parts.ring('khaki', .537, .97, .48, 16);
        parts.ring('cloth', .185, 2.48, .19, 10);
        parts.box('cloth', .25,.32,.12,.09,2.61,.03,-.55);
        parts.box('khaki', .15,.28,.10,.23,2.66,.025,-.9);
    },
    napalm(parts) {
        canister(parts, {shade:'charcoal',trim:'steel',stripe:'red',stripeY:1.64,height:2.63,cap:'darkOlive'});
        parts.ring('red', .66, 1.38, .065);
    },
    rg60tb(parts) {
        parts.profile('slate', [[0,.02],[.28,.06],[.50,.18],[.66,.40],[.73,.63],[.73,.70],[0,.70]]);
        parts.profile('rubber', [[0,.67],[.724,.67],[.738,.86],[.73,1.33],
            [.67,1.54],[.54,1.69],[.32,1.77],[0,1.78]]);
        parts.profile('slate', [[0,1.70],[.25,1.70],[.25,2.08],[.16,2.16],[0,2.16]], 12);
        parts.box('steel', .10, .72, .19, .67, 1.62, 0, -.28);
        parts.box('steel', .47, .085, .19, .38, 1.99, 0, -.11);
        parts.loop('steel', .32, 2.04, .14);
    },
    cheremukha(parts) {
        canister(parts, {shade:'white',trim:'brass',height:1.91,radius:.73,grooves:true,cap:'steel'});
        parts.ring('brass', .74, .18, .25);
    },
    refresher(parts) {
        canister(parts, {shade:'alloy',trim:'steel',stripe:'red',stripeY:.83,height:2.48,cap:'darkOlive'});
        parts.radials('charcoal', .645, .45, 6, .095, .13, .027);
    },
    rdg6(parts) {
        canister(parts, {shade:'khaki',trim:'charcoal',radius:.60,height:2.91,stripe:'charcoal',stripeY:2.12,lid:true});
        parts.ring('brass', .57, .13, .16);
    },
    screen(parts) {
        canister(parts, {shade:'darkOlive',trim:'olive',stripe:'white',stripeY:1.9,radius:.68,height:2.65,cap:'green'});
        parts.ring('fadedGreen', .68, 2.58, .12);
    },
    improvised_bomb(parts) {
        parts.profile('charcoal', [[0,.08],[.56,.08],[.71,.20],[.71,1.40],[.55,1.55],[0,1.55]], 4, Math.PI/4);
        parts.ring('rubber', .725, .30, .25, 4, Math.PI/4);
        parts.ring('rubber', .725, 1.27, .25, 4, Math.PI/4);
        parts.box('ochre', .46,.37,.016,0,.86,.505);
        for (const x of [-.13, 0, .13]) parts.box('charcoal',.074,.29,.008,x,.86,.513,-.47);
    },
};

function modelParts(key) {
    if (models.has(key)) return models.get(key);
    const builder = createParts();
    if (Object.hasOwn(exteriors, key)) exteriors[key](builder);
    else underbarrel(builder);
    const bounds = new Box3();
    const result = [...builder.parts].map(([shade, parts]) => {
        const geometry = mergeGeometries(parts);
        parts.forEach(part => part.dispose());
        geometry.scale(unit * (key === 'molotov' ? 1.33 : 1),
            unit * (key === 'molotov' ? 1.65 : 1), unit * (key === 'molotov' ? 1.33 : 1));
        geometry.computeBoundingBox();
        bounds.union(geometry.boundingBox);
        geometry.userData.characterEquipmentShared = true;
        return { geometry, shade };
    });
    // Начало координат у места подвеса. Центр выкладки на земле вычисляет сцена.
    for (const { geometry } of result) geometry.translate(0, -bounds.max.y, 0);
    models.set(key, result);
    return result;
}

export function createGrenadeModel(key) {
    if (!Object.hasOwn(GRENADE_MODELS, key)) return null;
    const model = new Group();
    model.name = 'grenade_' + key;
    const variant = Object.hasOwn(underbarrelTips, key);
    for (const { geometry, shade: surface } of modelParts(variant ? 'underbarrel' : key)) {
        const shade = surface === 'tip' ? underbarrelTips[key] : surface;
        const mesh = new Mesh(geometry, new MeshStandardMaterial({
            color: palette[shade],
            roughness: shade === 'glass' ? .39 : shade === 'steel' ? .67 : .89,
            metalness: shade === 'steel' || shade === 'alloy' ? .22 : 0,
        }));
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        model.add(mesh);
    }
    return model;
}
