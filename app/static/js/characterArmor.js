import {
    BackSide, BoxGeometry, BufferGeometry, CatmullRomCurve3, Color, ColorManagement, CylinderGeometry, DataTexture, DoubleSide, FrontSide,
    ExtrudeGeometry, Float32BufferAttribute, Group, LinearSRGBColorSpace, MathUtils, MeshStandardMaterial, Quaternion, Shape, SkinnedMesh, SphereGeometry,
    LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, TorusGeometry, TubeGeometry, Uint16BufferAttribute, Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import profiles from '../models/characters/armor-visuals.json' with { type: 'json' };
import { torsoRadii } from './characterBelt.js';
import { appendBindSurfaceWeights, createBindSurfaceSampler, createHorizontalBindSurfaceSampler, createSleeveLayer, trimSleevePlate } from './characterEmblems.js';

export const ARMOR_MODELS = profiles;
export const ARMOR_COLORS = Object.freeze({
    original: ['#ffffff', 'Исходный'], olive: ['#62674b', 'Олива'],
    sand: ['#a18b61', 'Песочный'], charcoal: ['#464a4c', 'Графитовый'],
    brown: ['#75593f', 'Коричневый'], navy: ['#465768', 'Тёмно-синий'],
});
export const armorModel = gear => gear.find(model => model.startsWith('armor_'))?.slice(6);
const layouts = new WeakMap();
const finishTextures = new Map();
const steelTilesPerSide = 4;
const steelTileSize = 128;
const shellTextureScale = 42;
const EXO_BACKPACK_FRAME = Object.freeze({ halfWidth:.086, shelfY:1.157, packZ:-.202 });
const shoulderProfiles = {
    traveler: {center:.246,angle:.12,length:.174,wrap:.181,corners:2.9},
    falcon: {center:.245,angle:.14,length:.163,wrap:.171,corners:3.8},
    scales: {center:.239,angle:.18,length:.154,wrap:.174,corners:3.3},
    cupola_m: {center:.248,angle:.13,length:.176,wrap:.188,corners:2.7},
};

export function armorUnderlayer(armor, appearance) {
    if (!armor || armor.style === 'carrier') return appearance;
    return { ...appearance, top: armor.style === 'jacket' ? 'gorka' : 'sweater',
        bottom: armor.style === 'jacket' ? appearance.bottom : 'tactical' };
}

export function armorPalette(armor, key, outputColorSpace) {
    const chosen = ARMOR_COLORS[key] || ARMOR_COLORS.original;
    const color = swatch => {
        const result = new Color(swatch);
        return !ColorManagement.enabled && outputColorSpace !== LinearSRGBColorSpace ? result.convertSRGBToLinear() : result;
    };
    const original = !key || key === 'original';
    const cloth = color(original ? armor.cloth : chosen[0]);
    const panel = color(original ? armor.panel : chosen[0]);
    if (!original) panel.multiplyScalar(1.21);
    const cupola = armor.helmet === 'rectangle';
    const falcon = armor === ARMOR_MODELS.falcon;
    const raider = armor === ARMOR_MODELS.raider;
    const scales = armor === ARMOR_MODELS.scales;
    const shutter = armor === ARMOR_MODELS.shutter;
    const coffin = armor === ARMOR_MODELS.coffin;
    const traveler = armor === ARMOR_MODELS.traveler;
    const guardian = armor === ARMOR_MODELS.guardian;
    const foundry = armor === ARMOR_MODELS.foundry;
    const pshn = armor === ARMOR_MODELS.pshn;
    const exo = armor === ARMOR_MODELS.exo;
    const wind = armor === ARMOR_MODELS.wind;
    return { cloth, panel, dark: cloth.clone().multiplyScalar(.54), seal: color('#353634'),
        mount: exo ? color('#3e4036') : pshn ? color('#866e48').lerp(cloth,.30) : wind ? cloth.clone().multiplyScalar(.57)
            : foundry ? color('#86694c').lerp(cloth,.26) : guardian ? color('#85704c').lerp(cloth,.20)
            : coffin ? color('#3b4140') : shutter ? cloth.clone().lerp(color('#756345'),.42)
            : scales ? cloth.clone().lerp(color('#927652'),.49)
                : raider ? cloth.clone().lerp(color('#837052'),.56) : cloth.clone().multiplyScalar(cupola ? .49 : .66),
        insert: exo ? panel.clone().lerp(color('#554b38'),.30) : guardian ? panel.clone().lerp(color('#98865a'),.31)
            : shutter ? panel.clone().lerp(color('#444640'),.31)
            : traveler || pshn || wind ? panel.clone().multiplyScalar(.72) : coffin ? panel.clone().lerp(color('#55463b'),.32).multiplyScalar(.77)
                : cupola ? panel.clone().lerp(color('#65614e'),.23)
                    : raider ? panel.clone().lerp(color('#343935'),.64) : panel.clone().lerp(cloth,.32).multiplyScalar(.88),
        padding: traveler ? panel.clone() : panel.clone().lerp(cloth,.23).multiplyScalar(falcon ? .56 : raider ? .71 : .87),
        metal: color('#666a66'), visor: color(armor.helmet === 'rectangle' ? '#253732'
            : armor.helmet === 'bubble' ? '#2b4444'
            : exo ? '#7c8987' : coffin ? '#34464a' : armor.helmet === 'hood' ? '#40565b' : '#526a6b') };
}

function wearNoise(x, y, seed) {
    const bits = Math.imul(x+31,374761393) + Math.imul(y+17,668265263) + Math.imul(seed+1,69069);
    return (Math.imul(bits ^ (bits >>> 13),1274126177) >>> 8) / 0x1000000;
}

function weatheredSteelPixel(localX, localY, tile, pixel, color, relief, oxidized) {
    const x = (localX+.5)/steelTileSize*2-1, y = (localY+.5)/steelTileSize*2-1;
    const side = tile % 4;
    const inward = 1-[x,-x,y,-y][side];
    const along = side < 2 ? y : x;
    const grain = wearNoise(localX,localY,tile);
    const center = wearNoise(0,0,tile)*1.3-.65;
    const width = .08 + .28*wearNoise(1,0,tile);
    const patch = Math.max(0,1-Math.abs(along-center)/width);
    const edgeChip = MathUtils.smoothstep(patch-inward*2.1+(grain-.52)*.24,.29,.78);
    const pit = grain > .96 ? (grain-.96)*16 : 0;
    const scratchY = wearNoise(2,0,tile)*1.08-.54;
    const scratchX = wearNoise(3,0,tile)*.84-.42;
    const shear = wearNoise(4,0,tile)*1.7-.85;
    const scratchLine = Math.abs(y-scratchY-shear*(x-scratchX));
    const scratch = (1-MathUtils.smoothstep(scratchLine,0,.018))
        * (1-MathUtils.smoothstep(Math.abs(x-scratchX),.07,.34))*grain;
    const steel = Math.min(255,230 + 12*(grain-.5) - 32*pit + 26*scratch);
    let oxide = edgeChip;
    if (oxidized) {
        const fromSeam = Math.hypot((inward-.27)*1.9,(along-center)*1.36);
        const brokenEdge = .10*Math.sin(18*x+13*y+tile)+.07*Math.cos(26*y-29*x);
        const deposit = MathUtils.smoothstep(.39-fromSeam+brokenEdge+(grain-.5)*.10,.10,.32);
        oxide = Math.max(deposit*.69,edgeChip);
    }
    color.set([steel-(oxidized ? 13 : 11)*oxide,steel-(oxidized ? 77 : 61)*oxide,steel-(oxidized ? 125 : 87)*oxide,255],pixel);
    relief.set([128-43*pit-28*scratch-18*oxide,208+33*oxide-24*scratch,128,255],pixel);
}

function armorTexture(finish) {
    if (finishTextures.has(finish)) return finishTextures.get(finish);
    const oxidized = finish === 'oxidizedSteel';
    const weathered = finish === 'weatheredSteel' || oxidized;
    const size = weathered ? steelTileSize*steelTilesPerSide : 128;
    const color = new Uint8Array(size*size*4), relief = new Uint8Array(color.length);
    const coatedFabric = finish === 'coatedFabric';
    const scrapedComposite = finish === 'scrapedComposite';
    const twill = finish === 'twill';
    const fabric = finish === 'canvas' || finish === 'webbing' || coatedFabric;
    const steel = finish === 'steel';
    for (let y=0;y<size;y++) for (let x=0;x<size;x++) {
        const index = 4*(y*size+x);
        if (weathered) {
            const tile = Math.floor(x/steelTileSize) + steelTilesPerSide*Math.floor(y/steelTileSize);
            weatheredSteelPixel(x%steelTileSize,y%steelTileSize,tile,index,color,relief,oxidized);
            continue;
        }
        const h = ((Math.imul(x+23,1597334677)^Math.imul(y+83,3812015801))>>>9)&255;
        const grain = h/255-.5;
        const u = x*2*Math.PI/size, v = y*2*Math.PI/size;
        const warp = Math.cos(u*(finish === 'webbing' ? 32 : 16));
        const weft = Math.cos(v*16);
        const weave = Math.cos(u*8)*Math.cos(v*8) > 0 ? warp : weft;
        const wear = .57*Math.sin(3*u+v)*Math.cos(2*v-u)+.43*Math.sin(5*v+u)*Math.cos(4*u-v);
        const scrape = Math.cos(v*19+u*3)>.989 && Math.cos(u*4-v)>.42 ? 1 : 0;
        if (scrapedComposite) {
            const stroke = Math.abs(Math.sin(u-3*v+.8*Math.sin(v+u)));
            const scratches = (1-MathUtils.smoothstep(stroke,.012,.095))
                * MathUtils.smoothstep(Math.cos(u+v)*Math.cos(2*v-u),.48,.94);
            const worn = MathUtils.smoothstep(.6*Math.sin(u+v)*Math.cos(2*v)+.4*wear,.12,.70);
            const shade = 229-20*worn+26*scratches+14*grain;
            color.set([shade-3*worn,shade,shade+5*worn,255],index);
            const height = 128-16*scratches+16*grain;
            relief.set([height,214+30*worn-19*scratches,height,255],index);
            continue;
        }
        if (twill) {
            const thread = .61*Math.cos(16*(u-v))+.24*weave+.15*Math.cos(32*u);
            const reinforcement = Math.max(0,Math.cos(4*u),Math.cos(4*v))**10;
            const tone = 233+11*thread-7*reinforcement+7*wear+6*grain;
            const height = 128+46*thread+8*reinforcement+9*grain;
            color.set([tone,tone,tone,255],index);
            relief.set([height,242+8*wear,height,255],index);
            continue;
        }
        const shade = Math.round(coatedFabric ? 233+3*weave+12*wear+7*grain : fabric ? 232+8*weave+10*wear+8*grain
            : 225+steel*15*scrape+15*wear+10*grain);
        const bump = Math.round(coatedFabric ? 128+12*weave+11*grain : fabric ? 128+43*weave+13*grain : 128+19*wear+20*grain);
        const rough = Math.round(coatedFabric ? 224+12*wear : fabric ? 246+5*weave : 240+12*wear-steel*19*scrape);
        color.set([shade,shade,shade,255],index);
        relief.set([bump,rough,bump,255],index);
    }
    const makeMap = pixels => {
        const map = new DataTexture(pixels,size,size);
        map.wrapS = map.wrapT = RepeatWrapping;
        map.generateMipmaps = true;
        map.minFilter = LinearMipmapLinearFilter;
        map.magFilter = LinearFilter;
        map.anisotropy = 4;
        map.needsUpdate = true;
        return map;
    };
    const result = {map:makeMap(color),relief:makeMap(relief)};
    finishTextures.set(finish,result);
    return result;
}

function scaledSphere(x,y,z, a,b,c, widthSegments = 14, heightSegments = 10) {
    return new SphereGeometry(1, widthSegments, heightSegments).scale(a,b,c).translate(x,y,z);
}

function bridge(from, to, radius) {
    const a = new Vector3(...from), b = new Vector3(...to);
    const axis = b.clone().sub(a);
    const geometry = new CylinderGeometry(radius, radius * .94, axis.length(), 8);
    const rotation = new Quaternion().setFromUnitVectors(new Vector3(0,1,0),axis.normalize());
    geometry.applyQuaternion(rotation).translate(...a.lerp(b,.5));
    return geometry;
}

function airHose(emit, points, radius, bone) {
    const path = new CatmullRomCurve3(points.map(point => new Vector3(...point)));
    emit('seal', new TubeGeometry(path, 18, radius, 8, false), bone);
    for (let i = 1; i < 16; i++) {
        const u = i / 16;
        const collar = new TorusGeometry(radius, .002, 4, 8);
        collar.lookAt(path.getTangentAt(u));
        collar.translate(...path.getPointAt(u));
        emit('dark', collar, bone);
    }
}

function fittedSurface(rows, columns, sample) {
    const geometry = new BufferGeometry();
    const positions = [], texture = [], indices = [];
    for (let row = 0; row < rows; row++) {
        for (let column = 0; column <= columns; column++) {
            const point = sample(row, column / columns);
            positions.push(...point);
            texture.push(column / columns * 8, row / (rows - 1) * 8);
            if (!row || !column) continue;
            const d = row * (columns + 1) + column;
            const b = d - columns - 1;
            indices.push(b - 1, b, d - 1, b, d, d - 1);
        }
    }
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(texture, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
}

function rigidSectionAnchor(hit) {
    if (!hit) return undefined;
    const anchor = {joints:[],weights:[],strength:1};
    appendBindSurfaceWeights(hit,anchor.joints,anchor.weights);
    return anchor;
}

function rigidSurface(sample) {
    const anchor = rigidSectionAnchor(sample(0,0).hit);
    return (u,v) => ({...sample(u,v),anchor});
}

function liftArmorSurface(sample, clearance) {
    return (u,v) => {
        const surface = sample(u,v);
        const point = surface.point ?? surface.hit?.point.toArray();
        return {...surface,point:point?.map((coordinate,i) => coordinate+clearance*surface.normal[i])};
    };
}

function torsoPlateFit(garment) {
    const front = createBindSurfaceSampler(garment,[0,0,.047],[0,0,1],[1,0,0]);
    const anchors = new Map();
    const anchorAt = height => {
        if (!anchors.has(height)) anchors.set(height,rigidSectionAnchor(front(0,height)));
        return anchors.get(height);
    };
    return {
        surface: (sample,height) => {
            const anchor = anchorAt(height);
            return (u,v) => ({...sample(u,v),anchor});
        },
        anchor: anchorAt,
        weights: height => {
            const anchor = anchorAt(height);
            if (!anchor) return 'Abdomen';
            return (_y,joints,weights) => {
                joints.push(...anchor.joints);
                weights.push(...anchor.weights);
            };
        },
    };
}

function torsoPlateLiner(emit, garment, direction, upper, lower, anchor) {
    const [upperY,upperWidth] = upper, [lowerY,lowerWidth] = lower;
    const center = (upperY+lowerY)/2;
    const width = Math.min(upperWidth,lowerWidth)*.73;
    const height = (upperY-lowerY)*.47;
    const normal = [0,0,direction];
    const cast = createBindSurfaceSampler(garment,[0,center,.047],normal,[direction,0,0]);
    const outline = roundedContour(width,height,.52,.13);
    layerOnGarment(emit,(u,v) => ({hit:cast(u,v),normal,anchor}),'padding',outline,
        [[1,-.001],[1,.003],[.91,.005],[.70,.006],[.38,.006]]);
}

function rigidAttachment(emit, bone) {
    return (finish, geometry) => {
        geometry.deleteAttribute('skinIndex');
        geometry.deleteAttribute('skinWeight');
        emit(finish,geometry,bone);
    };
}

function cupolaChest(emit, garment) {
    const fit = torsoPlateFit(garment);
    const normal = [0,0,1];
    const sampleFront = createBindSurfaceSampler(garment,[0,1.384,.047],normal,[1,0,0]);
    const chest = fit.anchor(1.384);
    const front = (finish,outline,rings,{x = 0,y = 0,cap = true,anchor = chest} = {}) => {
        const shell = projectedShell(outline,rings,(u,v) => ({hit:sampleFront(x+u,y+v),normal,anchor}),cap);
        if (shell) emit(finish,shell,null);
    };
    const outline = roundedContour(.145,.100,.35,-.13).map(([x,y]) => [x,y-.014*(x/.145)**2]);
    front('mount',outline,[[1.07,-.004],[1.05,.007],[1.01,.015]],{cap:false});
    front('padding',outline,[[1.01,.015],[.97,.020],[.90,.021]],{cap:false});
    front('insert',outline,[[.90,.021],[.86,.029],[.73,.031],[.54,.031],[.35,.031],[.17,.031]]);

    for (const sign of [-1,1]) {
        const webbing = garmentSurface(garment,[sign*.136,1.417,.05],.07);
        const strip = roundedContour(.021,.131,.26).map(([x,y]) => [x+.075*sign*y,y]);
        const strap = webbing(strip,[[1,-.001],[1,.005],[.88,.008],[.66,.008],[.42,.008],[.20,.008]]);
        if (strap) emit('mount',strap,null);

        const x = sign*.109;
        front('seal',roundedContour(.019,.022,.28),[[1,.028],[1,.040],[.81,.043],[.64,.043],[.60,.036]],
            {x,y:.052,cap:false});
        front('padding',roundedContour(.012,.041,.40),[[1,.020],[.90,.033],[.66,.035],[.32,.035]],{x,y:.059});
        front('metal',roundedContour(.004,.004,.92),[[1,.031],[.8,.034]],{x,y:-.058});
    }
    const webbingRow = roundedContour(.129,.010,.25);
    for (const height of [1.350,1.378]) {
        const y = height-1.384;
        front('padding',webbingRow,[[1,.029],[.98,.034],[.89,.036],[.53,.036],[.25,.036]],{y});
        for (const x of [-.086,-.043,0,.043,.086]) {
            front('mount',roundedContour(.0014,.008,.34),[[1,.037],[.8,.038]],{x,y});
        }
    }
    torsoPlateLiner(emit,garment,1,[1.384,.145],[1.231,.127]);
    // Нахлёст двух нижних пластин позволяет корпусу сгибаться под нагрудником.
    for (const [height,width,offset] of [[1.286,.135,.026],[1.231,.127,.020]]) {
        const lobe = roundedContour(width,.037,.38,.09).map(([x,y]) => [x,y+.010*(x/width)**2]);
        const y = height-1.384;
        const anchor = fit.anchor(height);
        front('mount',lobe,[[1.015,-.003],[1,.007],[.94,offset-.009]],{y,anchor,cap:false});
        front('insert',lobe,[[.94,offset-.009],[.83,offset],[.65,offset],[.38,offset],[.18,offset]],{y,anchor});
    }
    const back = roundedContour(.160,.100,.39,.02);
    const rearNormal = [0,0,-1];
    const sampleBack = createBindSurfaceSampler(garment,[0,1.365,.047],rearNormal,[-1,0,0]);
    const rear = fit.anchor(1.345);
    const backSurface = (x,y) => {
        const hit = sampleBack(x,y);
        return {hit,normal:rearNormal,anchor:rear,point:hit && [hit.point.x,hit.point.y,hit.point.z-.006]};
    };
    layerOnGarment(emit,backSurface,'mount',back,[[1.02,-.006],[1.01,.004],[.94,.009]],false);
    layerOnGarment(emit,backSurface,'insert',back,[[.94,.009],[.83,.017],[.61,.017],[.28,.017]]);
    emit('seal',new CylinderGeometry(.102,.112,.035,24).scale(1,1,.84).translate(0,1.514,.044),'Chest');
}

function roundedContour(width,height,power = .66,taper = 0) {
    const round = value => Math.sign(value)*Math.abs(value)**power;
    return Array.from({length:24},(_,i) => {
        const angle = i*Math.PI/12;
        const vertical = round(Math.sin(angle));
        return [width*round(Math.cos(angle))*(1+taper*vertical),height*vertical];
    });
}

function curvedShell(outline,rings,project,cap = true) {
    const positions = [], texture = [], indices = [];
    const count = outline.length;
    const add = (x,y,depth) => {
        positions.push(...project(x,y,depth));
        texture.push(x*shellTextureScale,y*shellTextureScale);
    };
    for (const [scale,depth] of rings) {
        for (const [x,y] of outline) add(x*scale,y*scale,depth);
    }
    for (let row=1;row<rings.length;row++) {
        for (let i=0;i<count;i++) {
            const a = (row-1)*count+i, b = (row-1)*count+(i+1)%count;
            indices.push(a,b,a+count,b,b+count,a+count);
        }
    }
    if (cap) {
        const last = (rings.length-1)*count, middle = rings.length*count;
        add(0,0,rings.at(-1)[1]);
        for (let i=0;i<count;i++) indices.push(last+i,last+(i+1)%count,middle);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position',new Float32BufferAttribute(positions,3));
    geometry.setAttribute('uv',new Float32BufferAttribute(texture,2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
}

function projectedShell(outline,rings,sample,cap = true) {
    const joints = [], influences = [];
    let complete = true;
    const geometry = curvedShell(outline,rings,(x,y,depth) => {
        const {hit,normal,point,anchor} = sample(x,y,depth);
        if (!hit) {
            complete = false;
            return [0,0,0];
        }
        appendBindSurfaceWeights(hit,joints,influences,anchor);
        return (point ?? hit.point.toArray()).map((coordinate,index) => coordinate+normal[index]*depth);
    },cap);
    if (!complete) {
        geometry.dispose();
        return null;
    }
    geometry.setAttribute('skinIndex',new Uint16BufferAttribute(joints,4));
    geometry.setAttribute('skinWeight',new Float32BufferAttribute(influences,4));
    return geometry;
}

function sleeveSurface(sources, center, centerAngle) {
    const samplers = new Map();
    return (x,y) => {
        const angle = centerAngle-y/.086;
        let sampler = samplers.get(angle);
        if (!sampler) {
            const normal = [0,Math.cos(angle),Math.sin(angle)];
            sampler = { normal, sample: createBindSurfaceSampler(sources,center,normal,[1,0,0]) };
            samplers.set(angle,sampler);
        }
        return {hit:sampler.sample(x,0),normal:sampler.normal};
    };
}

function garmentSurface(sources, center, centerAngle) {
    const sample = sleeveSurface(sources,center,centerAngle);
    return (outline,rings,cap) => projectedShell(outline,rings,sample,cap);
}

function shoulderGuard(emit,sign,weight,sleeves) {
    if (!sleeves.length) return;
    const length = .067+.006*weight, arc = .076+.006*weight;
    const centerX = sign*.278, angle = .39;
    const outline = roundedContour(length,arc,.62).map(([x,y]) => {
        const cuff = sign*x/length;
        const wrap = y > 0 ? 1.59 : 1;
        return [x*(cuff > 0 ? .86 : 1),y*wrap*(1-.19*cuff)+.012*cuff];
    });
    const shell = garmentSurface(sleeves,[centerX,1.428,.065],angle);
    const attach = rigidAttachment(emit,sign > 0 ? 'UpperArmL' : 'UpperArmR');
    // Веса с рукава удерживают края чехла на ткани при сгибании плеча.
    const rim = [.95,.011];
    const edge = shell(outline,[[1.02,-.001],[1,.005],rim],false);
    const face = shell(outline,[rim,[.87,.018],[.71,.023],[.54,.022],[.37,.021],[.18,.021]]);
    if (!edge || !face) {
        edge?.dispose();
        face?.dispose();
        return;
    }
    const strapOutline = roundedContour(.011+.001*weight,arc*.61,.32).map(([x,y]) => [x+.17*sign*y,y]);
    const ribbon = garmentSurface([{geometry:face}],[centerX+sign*length*.46,1.428,.065],angle+.05);
    const strap = ribbon(strapOutline,[[1,.0015],[.92,.004],[.65,.004],[.32,.004]]);
    const buckleOutline = roundedContour(.012,.014,.28);
    const buckle = garmentSurface([{geometry:face}],[centerX+sign*length*.38,1.428,.065],angle+.36);
    const clasp = buckle(buckleOutline,[[1,.004],[1,.008],[.85,.009],[.70,.009]],false);
    if (strap) attach('dark',strap,null);
    if (clasp) attach('seal',clasp,null);
    attach('mount',edge,null);
    attach('padding',face,null);
}

function cupolaGuards(emit) {
    for (const sign of [-1,1]) {
        const side = sign > 0 ? 'L' : 'R';
        const thigh = 'UpperLeg'+side;
        const knee = roundedContour(.064,.055,.38,.07);
        const kneeSurface = (x,y,depth) => [sign*.121+x,.537+y,.178-6.2*x*x-1.2*y*y+depth];
        emit('mount',curvedShell(knee,[[1.04,-.014],[1.02,.005],[.90,.011]],kneeSurface,false),thigh);
        emit('insert',curvedShell(knee,[[.90,.011],[.78,.023],[.56,.026],[.24,.026]],kneeSurface),thigh);
        for (const center of [.551,.574]) for (const edge of [-1,1]) {
            const strap = fittedSurface(2,8,(row,u) => {
                const sweep = edge*(.43+u*1.05);
                const height = center+(row-.5)*edge*.013;
                return [sign*.121+(.089-u*.009)*Math.sin(sweep),height,
                    .075+(.105-u*.011)*Math.cos(sweep)];
            });
            emit('dark',strap,thigh);
        }
    }
}

// Высота, полуразмеры, скругление, сужение книзу и выступ каждого сегмента.
const chestPlates = {
    scales: [[1.336,.164,.140,.29,-.06,.022]],
};

const backPlates = {
    scales: [[1.350,.151,.120,.29,.09,.019]],
};

function layerOnGarment(emit, sample, finish, outline, rings, cap = true) {
    const geometry = projectedShell(outline,rings,sample,cap);
    if (geometry) emit(finish,geometry,null);
}

function torsoSurface(garment, rib, center, direction) {
    const normal = [0,0,direction];
    const cast = createBindSurfaceSampler(garment,center,normal,[direction,0,0]);
    return (x,y) => {
        const hit = cast(x,y);
        if (hit && Math.abs(hit.point.z-rib(center[0]+direction*x,center[1]+y,direction)) < .095) {
            return {hit, normal};
        }
        return {hit:null, normal};
    };
}

const suitBreastplateContour = [
    [1,-.47],[.96,.27],[.79,.70],[.59,.94],[.30,.85],[-.30,.85],[-.59,.94],[-.79,.70],
    [-.96,.27],[-1,-.47],[-.80,-.95],[-.53,-.74],[-.28,-.69],[.28,-.69],[.53,-.74],[.80,-.95],
];

const shutterPlateContours = [
    [[1,-.63],[.92,.46],[.74,.83],[-.46,1],[-1,.90],[-1,-.67],[-.40,-.72],[.70,-1]],
    [[.94,-.72],[1,.39],[-.17,.89],[-1,1],[-1,-.62],[-.34,-.70],[.72,-1]],
    [[.87,-.61],[1,.37],[.21,.83],[-1,1],[-1,-.98],[.54,-1]],
];

const raiderChestContours = [
    [[1,-.54],[.94,.64],[.70,.87],[-.73,.99],[-1,.79],[-1,-.68],[-.73,-.85],[.64,-1]],
    [[1,-.51],[.96,.53],[.69,.83],[-.76,.97],[-1,.79],[-.96,-.73],[-.69,-.92],[.62,-1]],
    [[1,-.32],[.97,.61],[.64,.86],[-.74,.90],[-1,.69],[-.94,-.78],[-.67,-.96],[.55,-.89]],
];
const exoChestContour = [
    [1,-.37],[.94,.32],[.83,.73],[.64,.97],[.35,.82],[-.35,.82],[-.64,.97],[-.83,.73],
    [-.94,.32],[-1,-.37],[-.90,-.86],[-.62,-.98],[-.38,-.74],[.38,-.74],[.62,-.98],[.90,-.86],
];

function shoulderWebbing(emit, garment, sign, frontX, frontY, backX, backY, width, finish, offset = .011, anchor) {
    const samplers = Array.from({length:21},(_,row) => {
        const t = row/20;
        const angle = Math.PI*(.5-t);
        const x = sign*MathUtils.lerp(frontX,backX,t);
        const y = MathUtils.lerp(frontY,backY,t);
        const normal = [0,Math.cos(angle),Math.sin(angle)];
        const cast = createBindSurfaceSampler(garment,[x,y,.047],normal,[1,0,0]);
        const clearance = anchor ? MathUtils.lerp(.004,offset,MathUtils.smoothstep(Math.min(t,1-t),0,.18)) : offset;
        return u => ({hit:cast((u-.5)*width,0),normal,anchor,clearance});
    });
    fittedGarmentRibbon(emit,samplers.length,4,(row,u) => samplers[row](u),offset,finish);
}

function torsoSideWebbing(emit, garment, sign, front, back, width, finish, buckle, offset = .013, anchor) {
    const surface = (t,height) => {
        const sweep = Math.PI*t;
        const normal = [sign*Math.sin(sweep),0,Math.cos(sweep)];
        const x = sign*MathUtils.lerp(front[0],back[0],t)*normal[2]**2;
        const y = MathUtils.lerp(front[1],back[1],t)-.017*Math.sin(sweep);
        const cast = createBindSurfaceSampler(garment,[x,y,.047],normal,[normal[2],0,-normal[0]],anchor ? .30 : .216);
        return {hit:cast(0,height),normal,anchor};
    };
    if (buckle) {
        if (anchor) {
            const strap = (t,v) => {
                // Концы закреплены под плитами, середина повторяет сгиб бока.
                const seam = 1-MathUtils.smoothstep(Math.min(t,1-t),.09,.29);
                return {...surface(t,v),anchor:{...anchor,strength:seam},clearance:MathUtils.lerp(.010,.003,seam)};
            };
            fittedGarmentRibbon(emit,5,24,(row,u) => strap(sign > 0 ? u : 1-u,(row/4-.5)*width),offset,finish);
            const fixture = rigidSurface((u,v) => strap(.25+sign*u/.45,v));
            layerOnGarment(emit,fixture,'seal',roundedContour(.015,.020,.24),
                [[1,.010],[1,.017],[.84,.018],[.68,.010]],false);
            layerOnGarment(emit,fixture,'metal',roundedContour(.010,.003,.30),[[1,.017],[.86,.020]]);
            return;
        }
        // Видимые концы выходят из тканевой боковины к краям плит.
        for (const [start,end,inner] of [[0,.30,.30],[.73,1,.73]]) {
            fittedGarmentRibbon(emit,3,12,(row,u) => {
                const t = MathUtils.lerp(start,end,sign > 0 ? u : 1-u);
                const clearance = MathUtils.lerp(-.003,.007,MathUtils.smoothstep(Math.abs(t-inner),0,.086));
                return {...surface(t,(row/2-.5)*width),clearance};
            },offset,finish);
        }
        const fixture = rigidSurface((u,v) => surface(.19+sign*u/.45,v));
        layerOnGarment(emit,fixture,'seal',roundedContour(.015,.020,.24),
            [[1,.007],[1,.013],[.84,.014],[.68,.008]],false);
        layerOnGarment(emit,fixture,'metal',roundedContour(.010,.003,.30),[[1,.013],[.86,.016]]);
    } else fittedGarmentRibbon(emit,3,20,(row,u) => surface(sign > 0 ? u : 1-u,(row/2-.5)*width),offset,finish);
}

function scalesPlate(emit, surface, outline, depth, finish = 'panel') {
    layerOnGarment(emit,surface,'seal',[...outline].reverse(),[[1,-.006],[.72,-.006],[.45,-.006]]);
    layerOnGarment(emit,surface,'mount',outline,[[1,-.006],[1,.003],[.97,.006]],false);
    layerOnGarment(emit,surface,'insert',outline,[[.97,.006],[.94,.009],[.87,.009]],false);
    layerOnGarment(emit,surface,finish,outline,
        [[.87,.009],[.82,depth],[.67,depth],[.45,depth],[.23,depth]]);
}

function scalesPlateBacking(emit, outline, cloth, plate, finish = 'mount') {
    // Опора сшита с одеждой по периметру, а верхняя кромка следует за щитком.
    const edge = (x,y,depth) => (depth < 0 ? cloth : plate)(x,y);
    layerOnGarment(emit,edge,finish,outline,[[.98,-.004],[1.012,-.001],[1,.002]],false);
}

function fittedShoulder(emit, garment, sign, key) {
    const profile = shoulderProfiles[key];
    const geometry = createSleeveLayer(garment[0],sign,{...profile,lift:.005});
    if (!geometry) return;
    geometry.userData.sleeveEmblem = {
        placement:sign > 0 ? 'leftSleeve' : 'rightSleeve',sign,center:profile.center,angle:profile.angle,size:.076,
    };
    emit('shoulder',geometry,null);
}

function raiderShoulder(emit,garment,sign) {
    const center = .219, angle = .26;
    const sleeve = createSleeveLayer(garment[0],sign,{center,angle,length:.145,wrap:.184});
    if (!sleeve) return;
    const contour = roundedContour(.50,.50,.63).map(([along,across]) => [
        along, across*(1-.34*along),
    ]);
    const {face,edge} = trimSleevePlate(sleeve,contour,.010);
    sleeve.dispose();
    face.userData.sleeveEmblem = {
        placement:sign > 0 ? 'leftSleeve' : 'rightSleeve',sign,center,angle,size:.071,
    };
    emit('panel',face,null);
    emit('seal',edge,null);
}

function finishShoulder(material,key) {
    material.polygonOffset = true;
    material.polygonOffsetFactor = -1;
    material.polygonOffsetUnits = -1;
    material.customProgramCacheKey = () => 'shoulder-guard-' + key;
    material.onBeforeCompile = shader => {
        shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
            vec2 sleeve = vMapUv;
            float taper = mix(1.10,.77,smoothstep(-.27,.50,sleeve.x));
            vec2 guard = 2.0*abs(vec2(sleeve.x,sleeve.y/taper));
            float perimeter = pow(guard.x,${shoulderProfiles[key].corners.toFixed(2)}) + pow(guard.y,${shoulderProfiles[key].corners.toFixed(2)});
            if (perimeter > 1.0) discard;
            #include <map_fragment>
            float border = smoothstep(.77,.83,perimeter);
            float edge = smoothstep(.91,.99,perimeter);
            diffuseColor.rgb *= mix(1.03,.68,border) + .17*edge;
            ${key === 'cupola_m' ? `
                float strap = (1.0-smoothstep(.050,.063,abs(sleeve.x-.272))) * (1.0-smoothstep(.320,.365,abs(sleeve.y)));
                float clasp = (1.0-smoothstep(.056,.072,abs(sleeve.x-.272))) * (1.0-smoothstep(.047,.054,abs(sleeve.y+.22)));
                diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.055,.047,.036),strap*.85);
                diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.105,.092,.067),clasp);
            ` : ''}
        `);
    };
}

function scalesTorsoPlate(emit, surface, cloth, width, height, depth, front) {
    const outline = roundedContour(width,height,front ? .21 : .33,front ? .045 : .13)
        .map(([x,y]) => [x*(1-.065*(y/height)**2),y-.017*(x/width)**4]);
    scalesPlate(emit,surface,outline,depth,front ? 'panel' : 'padding');
    scalesPlateBacking(emit,outline,cloth,surface);
    const seam = (x,y) => surface(x,y-height*(front ? .25 : .37)+.010*(x/width)**2);
    const edge = roundedContour(width*.83,front ? .009 : .005,.27);
    layerOnGarment(emit,seam,'insert',edge,[[1,depth-.001],[1,depth+.002],[.88,depth+.004],[.46,depth+.004]]);
    layerOnGarment(emit,(u,v) => seam(u,v+.002),'mount',roundedContour(width*.73,.0018,.37),
        [[1,depth+.003],[.84,depth+.0047]]);
}

function armyVestSurface(garment, direction, anchor) {
    const normal = [0,0,direction];
    const height = 1.309;
    const cast = createBindSurfaceSampler(garment,[0,height,.047],normal,[direction,0,0]);
    const hit = cast(0,0);
    const curve = (x,y) => -1.38*x*x-1.05*y*y+direction*.06*y;
    let depth = hit ? direction*(hit.point.z-.047) : .149;
    // Гладкая форма чехла огибает одежду от плеч до живота.
    for (const x of [-.143,-.100,-.050,0,.050,.100,.143]) {
        for (const y of [-.183,-.140,-.096,-.051,0,.038,.079,.115,.148]) {
            const sample = cast(x,y);
            if (sample) depth = Math.max(depth,direction*(sample.point.z-.047)-curve(x,y));
        }
    }
    return (x,y) => {
        const firm = MathUtils.lerp(.48,1,MathUtils.smoothstep(y,-.169,-.078));
        return {hit:firm < 1 ? cast(x,y) ?? hit : hit,normal,
            anchor:anchor && {...anchor,strength:firm},
            point:[direction*x,height+y,.047+direction*(depth+curve(x,y)+.004)]};
    };
}

function armyVest(emit, garment) {
    const fit = torsoPlateFit(garment);
    const anchor = fit.anchor(1.375);
    for (const direction of [1,-1]) {
        const surface = armyVestSurface(garment,direction,anchor);
        const front = direction === 1;
        const width = front ? .161 : .154;
        const outline = roundedContour(width,.174,.24,.025).map(([x,y]) => [
            x*(1-.12*MathUtils.smoothstep(y,.108,.174)),y-.016*(1-MathUtils.smoothstep(y,-.174,-.055))-.010*(x/width)**4,
        ]);
        layerOnGarment(emit,surface,'dark',[...outline].reverse(),[[1,-.008],[.80,-.008],[.46,-.008]]);
        layerOnGarment(emit,surface,'mount',outline,[[1,-.008],[1,.003],[.982,.009]],false);
        layerOnGarment(emit,surface,'cloth',outline,
            [[.982,.009],[.956,.016],[.91,.020],[.74,.020],[.55,.020],[.36,.020],[.16,.020]]);
        const rows = front ? [-.133,-.092,-.051,-.010,.031,.072] : [-.126,-.085,-.044,-.003,.038];
        for (const y of rows) {
            const band = (u,v) => surface(u,y+v);
            const bandWidth = front ? .137 : .126;
            layerOnGarment(emit,band,'mount',roundedContour(bandWidth,.012,.24),
                [[1,.017],[1,.025],[.96,.027],[.67,.027],[.32,.027]]);
            for (const x of [-.110,-.073,-.037,0,.037,.073,.110]) {
                layerOnGarment(emit,(u,v) => band(x+u,v),'dark',roundedContour(.0011,.010,.32),
                    [[1,.027],[.82,.028]]);
            }
        }
        if (front) for (const sign of [-1,1]) {
            const buckle = (u,v) => surface(sign*.106+u,.131+v);
            layerOnGarment(emit,buckle,'seal',roundedContour(.018,.014,.34),
                [[1,.020],[1,.032],[.78,.033],[.57,.033],[.55,.020]],false);
        }
    }
    for (const sign of [-1,1]) {
        shoulderWebbing(emit,garment,sign,.106,1.445,.102,1.450,.044,'mount');
        torsoSideWebbing(emit,garment,sign,[.104,1.212],[.100,1.225],.122,'padding',false,.018);
    }
}

function torsoArmor(emit, armor, key, rib, garment) {
    const front = torsoSurface(garment,rib,[0,1.350,.047],1);
    const fit = torsoPlateFit(garment);
    const at = (sample,x,y) => (u,v) => sample(u+x,v+y);
    const jacket = armor.style === 'jacket';
    const chest = chestPlates[key];
    const rear = backPlates[key];
    const scales = key === 'scales';
    const scalesAnchor = scales ? fit.anchor(1.336) : undefined;
    for (const [direction,sections] of [[1,chest],[-1,rear]]) {
        for (const [y,w,h,round,taper,depth] of sections) {
            const fabric = direction > 0 ? at(front,0,y-1.350) : torsoSurface(garment,rib,[0,y,.047],direction);
            scalesTorsoPlate(emit,fit.surface(liftArmorSurface(fabric,.006),chest[0][0]),fabric,w,h,depth,direction > 0);
        }
    }
    if (armor.pockets && !jacket) {
        for (const sign of [-1,1]) {
            if (scales) {
                scalesPocket(emit,at(front,sign*.141,-.221));
            } else {
                flapPocket(emit,at(front,sign*.157,-.208),.044,.041,'cloth');
            }
        }
    }
    for (const sign of [-1,1]) {
        const [chestY,chestWidth,chestHeight] = chest[0];
        const [backY,backWidth,backHeight] = rear[0];
        const frontX = chestWidth < .090 ? .121 : Math.min(.132,chestWidth*.78);
        const backX = Math.min(.121,backWidth*.69);
        const x = sign*frontX;
        shoulderWebbing(emit,garment,sign,frontX,chestY+chestHeight*.28,backX,backY+backHeight*.47,
            scales ? .050 : .038,'mount',.011,scalesAnchor);
        const buckleY = 1.410 + chest[0][2]*.40;
        if (scales) {
            const buckle = fit.surface(liftArmorSurface(at(front,x,1.434-1.350),.006),chestY);
            const contour = roundedContour(.023,.017,.24).map(([u,v]) => [u,v-sign*.28*u]);
            layerOnGarment(emit,buckle,'seal',contour,[[1,.016],[1,.024],[.83,.026],[.69,.018]],false);
            layerOnGarment(emit,at(buckle,0,.007),'metal',roundedContour(.016,.0035,.36),
                [[1,.024],[.87,.029],[.64,.029]]);
        } else {
            const buckle = at(front,x,buckleY-1.350);
            layerOnGarment(emit,rigidSurface(buckle),'seal',roundedContour(.019,.015,.38),
                [[1,.012],[1,.034],[.76,.035],[.59,.035],[.55,.020]],false);
        }
        if (armor.thigh) {
            const [frontY,width,height] = chest[1] ?? chest[0];
            const [rearY,rearWidth,rearHeight] = rear.at(-1);
            // Вводим стропу под край самой нижней секции, которая подходит по высоте.
            const seat = Math.min(width*.78,.108);
            torsoSideWebbing(emit,garment,sign,[seat,frontY-(chest.length === 1 ? height*.44 : 0)],
                [Math.min(rearWidth*.69,.104),rearY-rearHeight*.25],
                scales ? .047 : .036,'mount',scales,.013,scalesAnchor);
        }
    }
}

function flapPocket(emit, sample, width, height, fabric) {
    const pocket = roundedContour(width,height,.34,.10);
    layerOnGarment(emit,sample,'mount',pocket,[[1.03,-.001],[1.02,.005],[.98,.008]],false);
    layerOnGarment(emit,sample,fabric,pocket,[[.98,.008],[.94,.014],[.83,.016],[.59,.016],[.27,.016]]);
    // Клапан накрывает верхний край кармана, линии его сгиба лежат целиком сверху.
    const flap = roundedContour(width*1.04,height*.40,.29,.15);
    const flapSurface = (x,y) => sample(x,y+height*.67);
    layerOnGarment(emit,flapSurface,fabric,flap,
        [[1,.018],[1,.022],[.92,.026],[.69,.026],[.26,.026]]);
    layerOnGarment(emit,(x,y) => flapSurface(x,y-height*.08),'metal',roundedContour(.0037,.0037,.85),
        [[1,.026],[1,.028],[.7,.029]]);
}

function scalesPocket(emit, sample) {
    const center = sample(0,0).hit;
    const left = sample(-.027,0).hit;
    const right = sample(.027,0).hit;
    const high = sample(0,.027).hit;
    const low = sample(0,-.027).hit;
    if (!center || !left || !right || !high || !low) return;
    const dx = (right.point.z-left.point.z)/.054;
    const dy = (high.point.z-low.point.z)/.054;
    const anchor = {joints:[],weights:[],strength:.78};
    appendBindSurfaceWeights(center,anchor.joints,anchor.weights);
    // Дно и клапан используют общую неглубокую форму поверх ткани.
    const pocket = (u,v) => {
        const {hit,normal} = sample(u,v);
        if (!hit) return {hit,normal};
        const z = center.point.z+.005+dx*u+dy*v-1.9*u*u;
        return {hit,normal,anchor,point:[hit.point.x,hit.point.y,z]};
    };
    flapPocket(emit,pocket,.036,.034,'cloth');
}

function jacketDetails(emit, armor, key, rib, garment) {
    const front = torsoSurface(garment,rib,[0,1.292,.047],1);
    const shifted = (x,y) => (u,v) => front(u+x,v+y-1.292);
    layerOnGarment(emit,front,'dark',roundedContour(.006,.212,.28),
        [[1,-.002],[1,.005],[.91,.009],[.65,.009],[.27,.009]]);
    layerOnGarment(emit,shifted(0,1.447),'metal',roundedContour(.005,.012,.38),
        [[1,.007],[1,.012],[.7,.013]]);
    for (const sign of [-1,1]) {
        if (!armor.plate) flapPocket(emit,rigidSurface(shifted(sign*.103,1.345)),.049,.034,'panel');
        if (key === 'leather') {
            // Нижние карманы помещаются между подсумками и ниже ремня.
            flapPocket(rigidAttachment(emit,'Body'),shifted(sign*.071,.973),.040,.030,'panel');
        }
    }
}

function legSurface(trousers, center, angle = 0, radius = .071, reach = .103) {
    return (u,v) => {
        const sweep = angle + u/radius;
        const normal = [Math.sin(sweep),0,Math.cos(sweep)];
        const cast = createBindSurfaceSampler(trousers,center,normal,[normal[2],0,-normal[0]],reach);
        return {hit:cast(0,v),normal};
    };
}

function fittedGarmentRibbon(emit, rows, columns, sample, offset, finish) {
    const joints = [], weights = [];
    let complete = true;
    const band = fittedSurface(rows,columns,(row,u) => {
        const {hit,normal,anchor,clearance = offset} = sample(row,u);
        if (!hit) {
            complete = false;
            return [0,0,0];
        }
        appendBindSurfaceWeights(hit,joints,weights,anchor);
        return hit.point.toArray().map((value,i) => value+clearance*normal[i]);
    });
    if (complete) {
        band.setAttribute('skinIndex',new Uint16BufferAttribute(joints,4));
        band.setAttribute('skinWeight',new Float32BufferAttribute(weights,4));
        emit(finish,band,null);
    } else {
        band.dispose();
    }
}

function fittedWebbing(emit, surface, width, finish) {
    fittedGarmentRibbon(emit,2,24,(row,u) => surface(u*2*Math.PI,(row-.5)*width),.006,finish);
}

function legWebbing(emit, trousers, center, width, radius, finish = 'mount') {
    const surface = legSurface(trousers,center,0,radius);
    fittedWebbing(emit,(angle,y) => surface(angle*radius,y),width,finish);
}

function falconCargoPocket(emit, trousers, sign) {
    const center = [sign*.122,.710,.067];
    const surface = legSurface(trousers,center,sign*.71,.080);
    const {hit,normal} = surface(0,0);
    if (!hit) return;
    const tangent = [normal[2],0,-normal[0]];
    const thigh = 'UpperLeg'+(sign > 0 ? 'L' : 'R');
    const add = (finish,outline,rings,shift = 0,cap = true) => {
        const shell = curvedShell(outline,rings,(u,v,depth) => {
            const y = v+shift;
            const rise = depth - 3.7*u*u + y*.09;
            return [hit.point.x+tangent[0]*u+normal[0]*rise,hit.point.y+y,
                hit.point.z+tangent[2]*u+normal[2]*rise];
        },cap);
        emit(finish,shell,thigh);
    };
    const width = sign > 0 ? .047 : .040;
    const bag = roundedContour(width,.063,.25,.055);
    add('mount',bag,[[1,-.010],[1,.015],[.96,.022]],0,false);
    add('dark',bag,[[.96,.022],[.89,.026],[.54,.026]]);
    add('mount',roundedContour(width*1.03,.023,.28,.12),
        [[1,.022],[1,.027],[.94,.030],[.70,.030]],.045);
    add('cloth',roundedContour(width*.89,.017,.30,.12),[[1,.030],[.93,.033],[.67,.033]],.046);
    add('padding',roundedContour(.007,.021,.26),[[1,.026],[.95,.034],[.76,.035]],.016);
    add('seal',roundedContour(.006,.006,.55),[[1,.034],[.85,.037],[.56,.037]],.015);
}

function outerElbowGuard(emit, garment, sign) {
    const center = [sign*.374,1.432,.060];
    const elbow = garmentSurface(garment,center,0);
    const outline = roundedContour(.045,.068,.52,.13);
    const forearm = 'LowerArm'+(sign > 0 ? 'L' : 'R');
    fittedWebbing(emit,(angle,x) => {
        const normal = [0,Math.cos(angle),Math.sin(angle)];
        const cast = createBindSurfaceSampler(garment,center,normal,[1,0,0],.102);
        return {hit:cast(x,0),normal};
    },.033,'insert');
    for (const [finish,rings,cap] of [
        ['mount',[[1,-.003],[1,.005],[.95,.009]],false],
        ['padding',[[.95,.009],[.88,.013],[.80,.013]],false],
        ['panel',[[.80,.013],[.75,.017],[.57,.018],[.30,.018]],true],
    ]) {
        const section = elbow(outline,rings,cap);
        if (!section) continue;
        section.deleteAttribute('skinIndex');
        section.deleteAttribute('skinWeight');
        emit(finish,section,forearm);
    }
}

function windKneeGuard(emit, trousers, sign) {
    const center = [sign*.121,.543,.084];
    const cast = createBindSurfaceSampler(trousers,center,[0,0,1],[1,0,0]);
    const middle = cast(0,0);
    if (!middle) return;
    const anchor = {...rigidSectionAnchor(middle),strength:.73};
    const plate = (u,v) => ({hit:cast(u,v),normal:[0,0,1],anchor});
    const outline = roundedContour(.064,.065,.51,.085);
    for (const height of [.518,.570]) {
        legWebbing(emit,trousers,[center[0],height,center[2]],.018,.071,'dark');
    }
    layerOnGarment(emit,plate,'mount',outline,[[1.04,-.004],[1.03,.004],[.98,.009]],false);
    layerOnGarment(emit,plate,'insert',outline,[[.98,.009],[.94,.013],[.85,.013]],false);
    layerOnGarment(emit,plate,'panel',outline,[[.85,.013],[.80,.018],[.67,.021],[.44,.021],[.19,.021]]);
    for (const x of [-.023,.023]) {
        layerOnGarment(emit,(u,v) => plate(x+u,.031+v),'metal',roundedContour(.003,.003,.78),
            [[1,.020],[.91,.023],[.62,.024]]);
    }
}

function suitCollar(emit, falcon) {
    const collar = [
        [1.505,.098,.081],[1.520,.082,.075],[1.544,.078,.070],[1.558,.077,.067],
        [1.562,.072,.062],[1.554,.068,.058],[1.525,.069,.058],
    ];
    const wrap = ([y,width,depth],u) => {
        const angle = 2*Math.PI*u;
        const front = Math.max(0,Math.cos(angle));
        return [width*Math.sin(angle),y-front**6*(falcon ? .008 : .019),.033+depth*Math.cos(angle)];
    };
    emit('mount',fittedSurface(collar.length,24,(row,u) => wrap(collar[row],u)),'Chest');
    emit('padding',fittedSurface(2,24,(row,u) => {
        const [x,y,z] = wrap(collar[row+2],u);
        return [x*1.016,y,z+(z-.033)*.016];
    }),'Chest');
}

function weatheredSteelPlate(emit, outline, surface, bone, studs, finish = 'panel', curved = false) {
    const [x,y,z] = surface(0,0,0).map(value=>Math.round(value*1000));
    const tile = Math.floor(wearNoise(x,y,z)*steelTilesPerSide**2);
    const xs = outline.map(([u])=>u*shellTextureScale), ys = outline.map(([,v])=>v*shellTextureScale);
    const bounds = [Math.min(...xs),Math.max(...xs),Math.min(...ys),Math.max(...ys)];
    const part = (material, geometry, steel = false) => {
        if (steel) mapSteelTile(geometry,tile,bounds);
        if (typeof bone !== 'function') {
            emit(material,geometry,bone);
            return;
        }
        const positions = geometry.getAttribute('position');
        const joints = [], weights = [];
        for (let i=0;i<positions.count;i++) bone(positions.getY(i),joints,weights,positions.getX(i),positions.getZ(i));
        geometry.setAttribute('skinIndex',new Uint16BufferAttribute(joints,4));
        geometry.setAttribute('skinWeight',new Float32BufferAttribute(weights,4));
        emit(material,geometry,null);
    };
    const rim = curved ? subdividePlateOutline(outline) : outline;
    part('dark',curvedShell(rim,[[1.025,-.005],[1.025,.001],[1,.004]],surface,false));
    const backing = curved ? [[1.025,-.005],[.80,-.005],[.60,-.005],[.40,-.005],[.20,-.005]] : [[1.025,-.005]];
    part('dark',curvedShell([...rim].reverse(),backing,surface));
    part('insert',curvedShell(rim,[[1,.004],[1,.009],[.94,.015]],surface,false),true);
    // Лицевая поверхность и фаска имеют раздельные нормали вдоль кромки.
    // Промежуточные кольца повторяют обхват, иначе хорды между гранями срезают ткань.
    const face = curved ? [[.94,.015],[.76,.015],[.56,.015],[.37,.015],[.18,.015]] : [[.94,.015]];
    part(finish,curvedShell(rim,face,surface),true);
    const rivet = roundedContour(.0043,.0043,.85);
    for (const [x,y] of studs) {
        const local = (u,v,d) => surface(x+u,y+v,d);
        part('seal',curvedShell(rivet,[[1.24,.014],[1.12,.017]],local));
        part('metal',curvedShell(rivet,[[1,.017],[.72,.019]],local));
    }
}

function subdividePlateOutline(outline) {
    return outline.flatMap(([x,y],i) => {
        const [nextX,nextY] = outline[(i+1)%outline.length];
        return [[x,y],[(2*x+nextX)/3,(2*y+nextY)/3],[(x+2*nextX)/3,(y+2*nextY)/3]];
    });
}

function mapSteelTile(geometry,tile,[minU,maxU,minV,maxV]) {
    const column = tile % steelTilesPerSide, row = Math.floor(tile/steelTilesPerSide);
    const uv = geometry.getAttribute('uv');
    for (let i=0;i<uv.count;i++) {
        const u = MathUtils.clamp((uv.getX(i)-minU)/(maxU-minU),0,1);
        const v = MathUtils.clamp((uv.getY(i)-minV)/(maxV-minV),0,1);
        uv.setXY(i,(column+.025+.95*u)/steelTilesPerSide,(row+.025+.95*v)/steelTilesPerSide);
    }
}

function fittedArmorPlate(emit, fit, outline, finish) {
    const add = (material,rings,cap = true,perimeter = outline) => {
        const surface = fit(perimeter,rings,cap);
        if (surface) emit(material,surface,null);
    };
    add('seal',[[1.018,-.004],[1.018,.003],[.985,.006]],false);
    add('seal',[[1.018,-.004],[.72,-.004],[.39,-.004]],true,[...outline].reverse());
    add('insert',[[.985,.006],[.96,.010],[.91,.010]],false);
    add(finish,[[.91,.010],[.875,.013],[.69,.013],[.46,.013],[.23,.013]]);
}

function fitRaiderFabricWeights(geometry, skeleton) {
    const positions = geometry.getAttribute('position');
    const indices = geometry.getAttribute('skinIndex');
    const weights = geometry.getAttribute('skinWeight');
    const bones = ['Hips','Abdomen','Chest'].map(name => skeleton.bones.findIndex(bone => bone.name === name));
    if (bones.some(index => index < 0)) return;
    const [hips,abdomen,chest] = bones;
    const shoulders = ['UpperArmR','UpperArmL'].map(name =>
        skeleton.bones.findIndex(bone => bone.name.replace('.', '') === name));
    for (let i = 0; i < positions.count; i++) {
        const x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i);
        const outside = Math.abs(x);
        // Под боковыми плитами ткань облегает рёбра и меньше тянется за плечом.
        const ribs = MathUtils.smoothstep(outside,.14,.20)
            *(1-MathUtils.smoothstep(Math.abs(z-.047),.038,.113))
            *MathUtils.smoothstep(y,1.095,1.165)*(1-MathUtils.smoothstep(y,1.270,1.345))
            *(1-MathUtils.smoothstep(outside,.252,.281));
        if (ribs) positions.setX(i,x-Math.sign(x)*.060*ribs);
        const shoulder = shoulders[+(x > 0)];
        const sleeve = shoulder < 0 ? 0 : MathUtils.smoothstep(outside,.179,.230)
            *(1-MathUtils.smoothstep(outside,.308,.362))*MathUtils.smoothstep(y,1.405,1.45);
        const fitted = new Map();
        let torsoWeight = 0, armWeight = sleeve;
        for (let slot = 0; slot < 4; slot++) {
            const index = indices.getComponent(i,slot), weight = weights.getComponent(i,slot)*(1-sleeve);
            if (index === shoulder) {
                armWeight += weight*(1-ribs);
                torsoWeight += weight*ribs;
            }
            else if (y <= 1.465 && bones.includes(index)) torsoWeight += weight;
            else if (weight > 0) fitted.set(index,(fitted.get(index) ?? 0)+weight);
        }
        if (!torsoWeight && !sleeve) continue;
        // Нижняя кромка куртки движется с поясом. Под нагрудником
        // ткань и жёсткое крепление используют одну и ту же кость.
        const waist = 1-MathUtils.smoothstep(y,1.121,1.172);
        const back = 1-MathUtils.smoothstep(z,-.035,.020);
        const upper = MathUtils.lerp(MathUtils.smoothstep(y,1.183,1.209),
            MathUtils.smoothstep(y,1.193,1.254),back);
        if (armWeight > 0) fitted.set(shoulder,armWeight);
        fitted.set(hips,(fitted.get(hips) ?? 0)+torsoWeight*waist);
        fitted.set(abdomen,(fitted.get(abdomen) ?? 0)+torsoWeight*(1-waist)*(1-upper));
        fitted.set(chest,(fitted.get(chest) ?? 0)+torsoWeight*(1-waist)*upper);
        const sorted = [...fitted].sort((a,b) => b[1]-a[1]).slice(0,4);
        const sum = sorted.reduce((total,[,weight]) => total+weight,0);
        for (let slot = 0; slot < 4; slot++) {
            indices.setComponent(i,slot,sorted[slot]?.[0] ?? 0);
            weights.setComponent(i,slot,(sorted[slot]?.[1] ?? 0)/sum);
        }
    }
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
}

function fitScalesFabricWeights(geometry, skeleton) {
    const chest = skeleton.bones.findIndex(bone => bone.name === 'Chest');
    if (chest < 0) return;
    const {position,skinIndex,skinWeight} = geometry.attributes;
    for (let vertex = 0; vertex < position.count; vertex++) {
        const x = Math.abs(position.getX(vertex));
        const y = position.getY(vertex);
        // Панцирь и ткань под ним двигаются вместе. За его краем остаётся исходный сгиб.
        const grip = (1-MathUtils.smoothstep(x,.178,.235))
            *MathUtils.smoothstep(y,1.144,1.192)*(1-MathUtils.smoothstep(y,1.496,1.544));
        if (grip === 0) continue;
        const influences = new Map([[chest,grip]]);
        for (let slot = 0; slot < 4; slot++) {
            const bone = skinIndex.getComponent(vertex,slot);
            const weight = skinWeight.getComponent(vertex,slot)*(1-grip);
            if (weight > 0) influences.set(bone,(influences.get(bone) ?? 0)+weight);
        }
        const strongest = [...influences].sort((a,b) => b[1]-a[1]).slice(0,4);
        const total = strongest.reduce((sum,[,weight]) => sum+weight,0);
        for (let slot = 0; slot < 4; slot++) {
            skinIndex.setComponent(vertex,slot,strongest[slot]?.[0] ?? 0);
            skinWeight.setComponent(vertex,slot,(strongest[slot]?.[1] ?? 0)/total);
        }
    }
}

function raiderSuit(emit, garment, trousers) {
    const fit = torsoPlateFit(garment);
    const shape = (outline,width,height) => outline.map(([x,y]) => [x*width,y*height]);
    const mount = bone => rigidAttachment(emit,bone);
    const plate = (surface,outline,finish,seed,bone) => fittedArmorPlate(bone ? mount(bone) : emit,(perimeter,rings,cap) => {
        const geometry = projectedShell(perimeter,rings,surface,cap);
        const uv = geometry?.getAttribute('uv');
        for (let i=0;i<(uv?.count ?? 0);i++) {
            uv.setXY(i,uv.getX(i)*.37+seed*.173,uv.getY(i)*.37+seed*.327);
        }
        return geometry;
    },outline,finish);
    const onTorso = (x,y,direction,offset) => {
        const normal = [0,0,direction];
        const cast = createBindSurfaceSampler(garment,[x,y,.047],normal,[direction,0,0]);
        return (u,v) => {
            const hit = cast(u,v);
            return {hit,normal,
                point:hit && [hit.point.x,hit.point.y,hit.point.z+direction*offset]};
        };
    };
    const bib = [[1,.44],[.97,.75],[.76,.94],[.35,1],[-.35,1],[-.76,.94],[-.97,.75],[-1,.44],
        [-.96,.03],[-.86,-.50],[-.71,-.87],[-.52,-.99],[.52,-.99],[.71,-.87],[.86,-.50],[.96,.03]];
    const carrier = shape(bib,.166,.148);
    const front = onTorso(0,1.331,1,.001);
    layerOnGarment(emit,front,'dark',carrier,[[1,-.001],[1,.004],[.95,.007],[.77,.007],[.42,.007]]);
    const backPlate = [[1,-.35],[.98,.48],[.69,.88],[.36,1],[-.36,1],[-.69,.88],[-.98,.48],
        [-1,-.35],[-.78,-.77],[-.49,-1],[.49,-1],[.78,-.77]];
    const back = onTorso(0,1.352,-1,.006);
    plate(back,shape(backPlate,.140,.090),'insert',19,'Chest');
    const sideSample = createHorizontalBindSurfaceSampler(garment);
    const plates = [
        [1.400,.083,.078,.065,.009],
        [1.298,.072,.067,.036,.010],
        [1.235,.061,.056,.026,.010],
    ];
    const thigh = [[1,-.39],[.97,.39],[.72,.83],[.21,.97],[-.70,.94],[-1,.48],[-.94,-.51],
        [-.55,-.97],[.62,-1]];
    const kneecap = [[1,-.22],[.94,.56],[.58,.94],[-.44,.97],[-.89,.66],[-1,-.11],
        [-.73,-.86],[-.37,-1],[.56,-.93]];
    const rivet = roundedContour(.0034,.0034,.72);
    for (const sign of [-1,1]) {
        for (const [row,[y,x,width,height,depth]] of plates.entries()) {
            const outline = shape(raiderChestContours[row],sign*width,height);
            if (sign < 0) outline.reverse();
            const surface = fit.surface(onTorso(sign*x,y,1,depth),y);
            plate(surface,outline,'panel',row+sign*4);
            layerOnGarment(emit,(u,v) => surface(u+sign*width*.58,v+height*.38),'metal',rivet,
                [[1,.012],[.86,.015],[.60,.016]]);
        }
        shoulderWebbing(emit,garment,sign,.111,1.417,.102,1.400,.048,'mount',.008);
        const strap = rigidSurface(onTorso(sign*.111,1.475,1,.002));
        layerOnGarment(emit,strap,'seal',roundedContour(.021,.016,.28),
            [[1,.008],[1,.016],[.79,.017],[.64,.009]],false);
        for (const [height,backHeight,ribHeight] of [[1.226,1.287,1.153],[1.284,1.301,1.193]]) {
            const section = (angle,v,mountHeight = height) => {
                const nx = Math.sin(angle), nz = Math.cos(angle);
                const y = mountHeight-.016*nx*nx+(backHeight-mountHeight)*MathUtils.smoothstep(-nz,.04,.79)+v;
                return {hit:sideSample(0,y,.047,nx,nz),normal:[nx,0,nz]};
            };
            // Стропа проходит внутри тканевой боковины под рукой.
            const strapSections = [[.46,.97,.97],[2.24,Math.PI-.54,2.24]];
            for (const [start,end,innerEnd] of strapSections) {
                fittedGarmentRibbon(emit,3,12,(row,t) => {
                    const sweep = MathUtils.lerp(start,end,sign > 0 ? t : 1-t);
                    const clearance = MathUtils.lerp(-.004,.003,MathUtils.smoothstep(Math.abs(sweep-innerEnd),0,.12));
                    return {...section(sign*sweep,(row/2-.5)*.022),clearance};
                },.003,'mount');
            }
            const flank = (u,v) => section(sign*1.65+u/.175,v,ribHeight);
            const anchor = rigidSectionAnchor(flank(0,0).hit);
            // Кромка частично следует за тканью, чтобы не отставать при наклоне корпуса.
            if (anchor) anchor.strength = .45;
            const surface = (u,v) => ({...flank(u,v),anchor});
            const outline = shape([[-1,-.61],[-.81,-1],[.81,-1],[1,-.62],
                [1,.67],[.79,1],[-.83,1],[-1,.64]],.048,.018);
            layerOnGarment(emit,surface,'seal',outline,[[1,-.003],[1,.002],[.94,.004]],false);
            layerOnGarment(emit,surface,'seal',[...outline].reverse(),[[1,-.003],[.65,-.003]]);
            layerOnGarment(emit,surface,'insert',outline,[[.94,.004],[.88,.007],[.62,.007],[.35,.007]]);
        }
        const side = sign > 0 ? 'L' : 'R';
        raiderShoulder(emit,garment,sign);

        const elbowCenter = [sign*.392,1.432,.062];
        fittedWebbing(emit,(angle,u) => {
            const normal = [0,Math.cos(angle),Math.sin(angle)];
            const cast = createBindSurfaceSampler(garment,elbowCenter,normal,[1,0,0],.11);
            return {hit:cast(u,0),normal};
        },.028,'mount');
        const elbow = garmentSurface(garment,elbowCenter,.10);
        fittedArmorPlate(mount('LowerArm'+side),elbow,shape(kneecap,.036,.061),'insert');

        for (const [outline,y,angle,width,height,finish,bone] of [
            [thigh,.717,.27,.076,.091,'panel','UpperLeg'],
            [kneecap,.522,.10,.065,.060,'insert','LowerLeg'],
        ]) {
            const center = [sign*.121,y,.077];
            const sample = legSurface(trousers,center,sign*angle,.089);
            const surface = (u,v) => {
                const {hit,normal} = sample(u,v);
                const lift = bone === 'LowerLeg' ? .009 : .004;
                return {hit,normal,
                    point:hit && [hit.point.x+normal[0]*lift,hit.point.y,hit.point.z+normal[2]*lift]};
            };
            const contour = shape(outline,sign*width,height);
            if (sign < 0) contour.reverse();
            plate(surface,contour,finish,y*13+sign,bone+side);
            for (const offset of [-.032,.034]) {
                legWebbing(emit,trousers,[center[0],y+offset,center[2]],.019,.081);
            }
        }
    }
    suitCollar(emit,false);
}

function falconSuit(emit, garment, trousers) {
    const fit = torsoPlateFit(garment);
    const scale = (shape,width,height) => shape.map(([u,v]) => [u*width,v*height]);
    const plate = (surface,outline,finish) => fittedArmorPlate(emit,
        (perimeter,rings,cap) => projectedShell(perimeter,rings,surface,cap),outline,finish);
    const shifted = (surface,x,y) => (u,v) => surface(u+x,v+y);
    const facedTorso = (height,direction,offset = 0,anchorHeight = height) => {
        const normal = [0,0,direction];
        const cast = createBindSurfaceSampler(garment,[0,height,.047],normal,[direction,0,0]);
        return fit.surface((u,v) => {
            const hit = cast(u,v);
            return {hit,normal,point:hit && [hit.point.x,hit.point.y,hit.point.z+direction*offset]};
        },anchorHeight);
    };
    const chest = facedTorso(1.365,1);
    const insert = facedTorso(1.383,1,.012,1.365);
    const abdomen = facedTorso(1.216,1,.003);
    const back = facedTorso(1.332,-1,.004);
    torsoPlateLiner(emit,garment,1,[1.365,.176],[1.216,.112]);
    // Нижний вырез даёт место секции живота. Широкие боковины закрывают концы строп.
    const yoke = [[1,-.64],[.85,-.07],[.80,.55],[.65,.89],[.39,1],[-.39,1],[-.65,.89],
        [-.80,.55],[-.85,-.07],[-1,-.64],[-.88,-.97],[-.60,-.84],[-.33,-.55],[.33,-.55],[.60,-.84],[.88,-.97]];
    const face = [[1,.18],[.93,.64],[.69,.94],[.31,1],[-.31,1],[-.69,.94],[-.93,.64],[-1,.18],
        [-.75,-.82],[-.46,-.93],[.46,-.93],[.75,-.82]];
    const square = [[1,-.31],[.96,.61],[.68,.93],[-.68,.93],[-.96,.61],[-1,-.31],
        [-.68,-.98],[.68,-.98]];
    plate(chest,scale(yoke,.176,.104),'insert');
    plate(insert,scale(face,.128,.071),'panel');
    plate(abdomen,scale(square,.112,.082),'insert');
    plate(facedTorso(1.211,1,.014,1.216),scale(square,.078,.059),'panel');
    plate(back,scale([[1,-.44],[.95,.62],[.59,1],[-.59,1],[-.95,.62],[-1,-.44],[-.67,-1],[.67,-1]],.140,.112),'panel');
    layerOnGarment(emit,shifted(insert,0,.044),'mount',roundedContour(.050,.007,.36),
        [[1,.013],[1,.0145],[.88,.015],[.54,.015]]);

    const knee = [[1,-.25],[.94,.51],[.54,.94],[.16,1],[-.42,.93],[-.90,.50],[-1,-.19],
        [-.73,-.83],[-.33,-1],[.52,-.97]];
    const buckle = roundedContour(.015,.011,.27);
    for (const side of [-1,1]) {
        shoulderWebbing(emit,garment,side,.101,1.421,.092,1.410,.043,'mount',.009);
        torsoSideWebbing(emit,garment,side,[.147,1.294],[.101,1.280],.041,'mount',false,.006);
        layerOnGarment(emit,shifted(chest,side*.105,.098),'metal',buckle,
            [[1,.008],[1,.018],[.80,.019],[.67,.010]],false);
        for (const y of [.116,.130]) {
            layerOnGarment(emit,shifted(chest,side*.103,y),'insert',roundedContour(.015,.0016,.35),
                [[1,.010],[.91,.011],[.65,.0115]]);
        }
        fittedShoulder(emit,garment,side,'falcon');

        const cuff = [side*.531,1.431,.077];
        fittedWebbing(emit,(angle,u) => {
            const normal = [0,Math.cos(angle),Math.sin(angle)];
            const cast = createBindSurfaceSampler(garment,cuff,normal,[1,0,0],.10);
            return {hit:cast(u,0),normal};
        },.023,'mount');
        falconCargoPocket(emit,trousers,side);

        const kneeCenter = [side*.121,.520,.079];
        const kneeSample = legSurface(trousers,kneeCenter,side*.12,.088);
        const attach = rigidAttachment(emit,side > 0 ? 'LowerLegL' : 'LowerLegR');
        for (const height of [.506,.563]) {
            legWebbing(emit,trousers,[kneeCenter[0],height,kneeCenter[2]],.019,.080);
        }
        const outline = scale(knee,side*.072,.071);
        if (side < 0) outline.reverse();
        layerOnGarment(attach,kneeSample,'mount',outline,[[1.05,-.004],[1.05,.005],[1,.008]],false);
        layerOnGarment(attach,kneeSample,'mount',[...outline].reverse(),[[1.05,-.004],[.70,-.004],[.35,-.004]]);
        layerOnGarment(attach,kneeSample,'insert',outline,[[1,.008],[.95,.012],[.84,.012]],false);
        layerOnGarment(attach,kneeSample,'panel',outline,
            [[.84,.012],[.77,.017],[.57,.017],[.34,.017],[.15,.017]]);
        layerOnGarment(attach,shifted(kneeSample,side*.021,.036),'seal',roundedContour(.004,.004,.77),
            [[1,.013],[.84,.016],[.61,.016]]);
    }
    suitCollar(emit,true);
    const collarSeam = fittedSurface(2,28,(row,u) => {
        const angle = 2*Math.PI*u;
        return [.079*Math.sin(angle),1.545+row*.002-.008*Math.max(0,Math.cos(angle))**6,.033+.071*Math.cos(angle)];
    });
    emit('insert',collarSeam,'Chest');
}

function fieldArmorSuit(emit, garment, trousers) {
    const fit = torsoPlateFit(garment);
    const scale = (outline,width,height) => outline.map(([u,v]) => [u*width,v*height]);
    const plate = (surface,outline,finish) => fittedArmorPlate(emit,
        (perimeter,rings,cap) => projectedShell(perimeter,rings,surface,cap),outline,finish);
    const fastener = roundedContour(.0042,.0042,.85);
    const stud = (surface,x,y,attach = emit) => layerOnGarment(attach,(u,v) => surface(x+u,y+v),
        'metal',fastener,[[1,.0125],[.90,.0155],[.55,.016]]);
    const torso = (height,direction,clearance) => {
        const normal = [0,0,direction];
        const cast = createBindSurfaceSampler(garment,[0,height,.047],normal,[direction,0,0]);
        return fit.surface((u,v) => {
            const hit = cast(u,v);
            return {hit,normal,point:hit && [hit.point.x,hit.point.y,
                hit.point.z+direction*clearance]};
        },height);
    };
    const chest = torso(1.363,1,.009);
    const back = torso(1.314,-1,.004);
    torsoPlateLiner(emit,garment,1,[1.363,.166],[1.151,.104]);
    const lamella = [[1,-.31],[.94,.52],[.62,.88],[.30,.98],[-.30,.98],[-.62,.88],[-.94,.52],
        [-1,-.31],[-.82,-.80],[-.56,-.98],[.56,-.98],[.82,-.80]];
    const backOutline = [[1,-.64],[.96,.46],[.63,.90],[.28,1],[-.28,1],[-.63,.90],[-.96,.46],
        [-1,-.64],[-.72,-.93],[-.35,-1],[.35,-1],[.72,-.93]];
    plate(chest,scale(suitBreastplateContour,.166,.098),'panel');
    plate(back,scale(backOutline,.136,.139),'panel');
    // Нижние кромки перекрывают следующий сегмент, как у пластин на общей подкладке.
    for (const [height,width,length,clearance] of [[1.238,.127,.062,.004],[1.151,.104,.056,.001]]) {
        const surface = torso(height,1,clearance);
        plate(surface,scale(lamella,width,length),'panel');
        for (const x of [-.61*width,.61*width]) stud(surface,x,-.016);
    }
    layerOnGarment(emit,chest,'insert',roundedContour(.0018,.057,.38),
        [[1,.013],[.92,.0145],[.66,.015]]);

    const elbowOutline = [[1,-.43],[.96,.45],[.62,.91],[-.34,1],[-.85,.71],[-1,.18],
        [-.94,-.47],[-.57,-.94],[.59,-1]];
    const kneeOutline = [[1,-.24],[.94,.48],[.68,.85],[.30,1],[-.30,1],[-.68,.85],
        [-.94,.48],[-1,-.24],[-.72,-.84],[-.36,-1],[.36,-1],[.72,-.84]];
    const buckle = roundedContour(.013,.010,.33);
    for (const sign of [-1,1]) {
        const side = sign > 0 ? 'L' : 'R';
        shoulderWebbing(emit,garment,sign,.092,1.415,.087,1.417,.036,'mount',.010);
        torsoSideWebbing(emit,garment,sign,[.121,1.325],[.106,1.301],.044,'mount',false,.007);
        const chestCast = createBindSurfaceSampler(garment,[sign*.092,1.460,.047],[0,0,1],[1,0,0]);
        layerOnGarment(emit,(u,v) => ({hit:chestCast(u,v),normal:[0,0,1]}),'metal',buckle,
            [[1,.010],[1,.016],[.79,.017],[.66,.010]],false);
        stud(chest,sign*.136,-.030);
        stud(back,sign*.098,.047);
        stud(back,sign*.096,-.071);

        const elbowCenter = [sign*.371,1.432,.060];
        const elbow = garmentSurface(garment,elbowCenter,.06);
        const outline = scale(elbowOutline,.061,.081).map(([u,v]) => [sign*u,v]);
        if (sign < 0) outline.reverse();
        fittedWebbing(emit,(angle,u) => {
            const normal = [0,Math.cos(angle),Math.sin(angle)];
            const cast = createBindSurfaceSampler(garment,elbowCenter,normal,[1,0,0],.102);
            return {hit:cast(u,0),normal};
        },.035,'mount');
        fittedArmorPlate(rigidAttachment(emit,'LowerArm'+side),elbow,outline,'panel');

        const kneeCenter = [sign*.121,.522,.077];
        const knee = legSurface(trousers,kneeCenter,sign*.12,.085);
        const attach = rigidAttachment(emit,'LowerLeg'+side);
        legWebbing(emit,trousers,[kneeCenter[0],.556,kneeCenter[2]],.018,.080,'mount');
        legWebbing(emit,trousers,[kneeCenter[0],.506,kneeCenter[2]],.019,.080,'mount');
        fittedArmorPlate(attach,(outline,rings,cap) => projectedShell(outline,rings,knee,cap),
            scale(kneeOutline,.065,.059),'padding');
        for (const x of [-.029,.029]) stud(knee,x,.025,attach);
    }
    suitCollar(emit,false);
}

function travelerJacket(emit, garment) {
    const fit = torsoPlateFit(garment);
    const castFront = createBindSurfaceSampler(garment,[0,1.362,.047],[0,0,1],[1,0,0]);
    const castBack = createBindSurfaceSampler(garment,[0,1.339,.047],[0,0,-1],[-1,0,0]);
    const onFront = (x,y) => (u,v) => ({hit:castFront(x+u,y+v-1.362),normal:[0,0,1]});
    const chest = [[.98,-.63],[.95,.53],[.36,1],[-.91,.80],[-1,.25],[-.92,-.82],[-.54,-1],[.69,-.93]];
    const back = [[1,-.44],[.91,.71],[.42,.99],[-.42,.99],[-.91,.71],[-1,-.44],[-.74,-1],[.74,-1]];
    const rearSurface = fit.surface((u,v) => {
        const hit = castBack(u,v);
        return {hit,normal:[0,0,-1],point:hit && [hit.point.x,hit.point.y,hit.point.z-.003]};
    },1.339);
    fittedArmorPlate(emit,(outline,rings,cap) => projectedShell(outline,rings,rearSurface,cap),
        back.map(([u,v]) => [u*.145,v*.077]),'panel');
    const rivet = roundedContour(.0033,.0033,.86);
    for (const sign of [-1,1]) {
        const plate = chest.map(([u,v]) => [sign*u*.076,v*.074]);
        if (sign < 0) plate.reverse();
        const chestSurface = onFront(sign*.083,1.371);
        const front = fit.surface((u,v) => {
            const {hit,normal} = chestSurface(u,v);
            const clearance = .008*MathUtils.smoothstep(sign*u,.025,.069);
            return {hit,normal,point:hit && [hit.point.x,hit.point.y,hit.point.z+clearance]};
        },1.371);
        fittedArmorPlate(emit,(outline,rings,cap) => projectedShell(outline,rings,front,cap),plate,'panel');
        layerOnGarment(emit,(u,v) => front(u+sign*.047,v-.045),'metal',rivet,[[1,.012],[.88,.015],[.64,.016]]);
        layerOnGarment(emit,(u,v) => rearSurface(u+sign*.103,v+.040),'metal',rivet,[[1,.012],[.88,.015],[.64,.016]]);

        fittedShoulder(emit,garment,sign,'traveler');
        torsoSideWebbing(emit,garment,sign,[.134,1.333],[.105,1.291],.031,'mount',false,.007);

        const width = sign > 0 ? .058 : .047;
        const pocket = onFront(sign*.091,.975);
        const bag = [[.94,-.73],[1,.65],[.75,.95],[-.85,.95],[-1,.63],[-.94,-.74],[-.69,-.96],[.70,-.96]]
            .map(([u,v]) => [u*width,v*.043]);
        const flap = [[1,-.46],[1,.56],[.76,.92],[-.76,.92],[-1,.56],[-1,-.46],[-.61,-.94],[.61,-.94]]
            .map(([u,v]) => [u*width*1.04,v*.015]);
        const atFlap = (u,v) => pocket(u,v+.026);
        layerOnGarment(emit,pocket,'dark',bag,[[1.04,-.002],[1,.004],[.95,.006]],false);
        layerOnGarment(emit,pocket,'cloth',bag,[[.95,.006],[.89,.010],[.63,.011],[.33,.011]]);
        for (const x of [-width*.51,width*.51]) {
            layerOnGarment(emit,(u,v) => pocket(u+x,v-.013),'dark',roundedContour(.0017,.018,.34),
                [[1,.0106],[.92,.0112],[.56,.0113]]);
        }
        layerOnGarment(emit,atFlap,'dark',flap,[[1,.009],[1,.013],[.93,.014]],false);
        layerOnGarment(emit,atFlap,'cloth',flap,[[.93,.014],[.86,.016],[.62,.016],[.31,.016]]);
        layerOnGarment(emit,(u,v) => atFlap(u,v-.005),'metal',rivet,[[1,.0155],[.86,.018],[.65,.019]]);
    }
    suitZipperSlider(emit,garment);

    // Отложенный ворот с открытым передом лежит поверх горловины куртки.
    const collar = [
        [1.483,.111,.092,.040], [1.506,.104,.085,.037], [1.536,.092,.076,.042],
        [1.547,.078,.070,.047], [1.537,.072,.064,.042], [1.511,.070,.060,.028],
    ];
    const point = ([y,width,depth,dip],u,offset=0) => {
        const a = MathUtils.lerp(.25,2*Math.PI-.25,u);
        return [(width+offset)*Math.sin(a),y-dip*Math.max(0,Math.cos(a))**4,.043+(depth+offset)*Math.cos(a)];
    };
    emit('cloth',fittedSurface(4,32,(row,u) => point(collar[row],u)),'Chest');
    emit('dark',fittedSurface(3,32,(row,u) => point(collar[row+3],u)),'Chest');
}

function guardianPlate(emit, outline, surface, attach) {
    const piece = (finish,rings,cap,perimeter = outline) => {
        const geometry = curvedShell(perimeter,rings,surface,cap);
        if (typeof attach === 'function') {
            const positions = geometry.getAttribute('position');
            const joints = [], weights = [];
            for (let i=0;i<positions.count;i++) attach(positions.getY(i),joints,weights);
            geometry.setAttribute('skinIndex',new Uint16BufferAttribute(joints,4));
            geometry.setAttribute('skinWeight',new Float32BufferAttribute(weights,4));
        }
        emit(finish,geometry,typeof attach === 'string' ? attach : null);
    };
    piece('dark',[[1.028,-.004],[1.028,.003],[.99,.006]],false);
    piece('dark',[[1.028,-.004],[.55,-.004]],true,[...outline].reverse());
    piece('insert',[[.99,.006],[.965,.009],[.923,.009]],false);
    piece('panel',[[.923,.009],[.90,.012],[.68,.012],[.42,.012],[.18,.012]],true);
}

function guardianSuit(emit, garment, trousers) {
    const torso = torsoPlateFit(garment);
    const breast = [[1,-.50],[.92,.53],[.60,.96],[-.20,.92],[-.89,.70],[-1,.53],
        [-1,-.59],[-.91,-.81],[.51,-.98]];
    const ribs = [[1,.03],[.84,.86],[-.91,.99],[-1,.67],[-1,-.65],[-.32,-.66],[.43,-1],[.71,-.64]];
    const abdomen = [[1,.18],[.76,.71],[.27,.66],[-.10,.96],[-.99,.98],[-1,-.99],[.45,-.99],[.83,-.72]];
    const spine = [[1,-.49],[.91,.54],[.61,.99],[-.61,.99],[-.91,.54],[-1,-.49],[-.76,-.98],[.76,-.98]];
    const chestRows = [
        [breast,1.388,.091,.089,.085,.210],
        [ribs,1.262,.084,.081,.061,.205],
        [abdomen,1.176,.073,.069,.049,.199],
    ];
    torsoPlateLiner(emit,garment,1,[1.408,.161],[1.133,.131]);
    torsoPlateLiner(emit,garment,-1,[1.421,.156],[1.136,.131]);
    for (const [y,w,h,z,slope] of [[1.367,.164,.103,.129,.01],[1.235,.129,.051,.120,.135],[1.155,.111,.033,.108,.15]]) {
        const surface = (u,v,d) => [-u,y+v,-z+slope*v+.09*Math.abs(u)+.25*Math.max(0,Math.abs(u)-.070)-d];
        guardianPlate(emit,spine.map(([u,v])=>[u*w,v*h]),surface,torso.weights(y));
    }
    // Разрез спереди открывает нижнюю мягкую часть воротника.
    const collar = [
        [1.500,.100,.085,.036],[1.524,.095,.078,.036],[1.557,.090,.074,.034],
        [1.569,.082,.069,.030],[1.567,.074,.063,.032],[1.529,.070,.059,.024],
    ];
    const collarPoint = (row,u) => {
        const [y,w,d,dip] = collar[row];
        const a = MathUtils.lerp(.27,2*Math.PI-.27,u);
        return [w*Math.sin(a),y-dip*Math.max(0,Math.cos(a))**6,.040+d*Math.cos(a)];
    };
    emit('dark',fittedSurface(3,28,collarPoint),'Chest');
    emit('insert',fittedSurface(3,28,(row,u)=>collarPoint(row+2,u)),'Chest');
    emit('dark',fittedSurface(2,28,(row,u)=>collarPoint(row+4,u)),'Chest');
    for (const sign of [-1,1]) {
        shoulderWebbing(emit,garment,sign,.107,1.436,.109,1.410,.047,'mount',.009);
        for (const [shape,y,x,w,h,z] of chestRows) {
            const outline = shape.map(([u,v])=>[sign*u*w,v*h]);
            if (sign < 0) outline.reverse();
            const surface = (u,v,d) => [sign*x+u,y+v,z-.19*sign*u
                -.25*Math.max(0,sign*u-.033)-.076*v-.17*Math.max(0,y+v-1.418)+d];
            guardianPlate(emit,outline,surface,torso.weights(y));
        }
        const loop = (u,v,d) => [sign*.113+u,1.454+v,.201-.15*Math.abs(.113+sign*u)-.32*v+d];
        emit('dark',curvedShell(roundedContour(.022,.012,.32),
            [[1,.012],[1,.020],[.90,.021],[.64,.014]],loop,false),'Chest');
        emit('mount',curvedShell(roundedContour(.018,.0037,.5),[[1,.018],[.80,.021]],loop),'Chest');
        for (const [y,backY] of [[1.316,1.337],[1.224,1.241]]) {
            torsoSideWebbing(emit,garment,sign,[.123,y],[.111,backY],.035,'mount',true,.009,torso.anchor(y));
        }
        guardianLimbs(emit,garment,trousers,sign);
    }
    guardianPelvisGuard(emit);
}

function apronDepth(x,y) {
    return .200+.087*(y-.930)-.92*x*x;
}

function guardianPelvisGuard(emit) {
    const sections = [
        [.845,.003],[.855,.024],[.875,.043],[.901,.061],[.930,.078],[.959,.091],
        [.985,.098],[1.000,.101],[1.013,.103],[1.023,.103],[1.031,.103],[1.050,.105],
        [1.070,.109],[1.078,.111],[1.088,.115],[1.107,.118],[1.123,.111],[1.140,.096],
    ];
    const point = (row,u,depth = 0) => {
        const [y,width] = sections[row];
        const x = width*(2*u-1);
        const bevel = MathUtils.smoothstep(Math.abs(2*u-1),.87,1);
        return [x,y,apronDepth(x,y)-.002*bevel+depth];
    };
    const rows = sections.length;
    emit('panel',fittedSurface(rows,16,point),'Body');
    emit('dark',fittedSurface(rows,8,(row,u)=>point(row,1-u,-.006)),'Body');
    for (const side of [0,1]) {
        emit('insert',fittedSurface(rows,2,(row,u)=>point(row,side,-.006*(side ? u : 1-u))),'Body');
    }
    for (const row of [0,rows-1]) {
        emit('dark',fittedSurface(2,16,(edge,u)=>point(row,row===0 ? 1-u : u,-.006*edge)),'Body');
    }
}

function guardianArmGuards(emit, garment, sign) {
    const forearm = sign > 0 ? 'LowerArmL' : 'LowerArmR';
    const sample = sleeveSurface(garment,[0,1.432,.066],0);
    const at = (distance, angle) => sample(sign*distance,-.086*angle);
    const surface = (center,angle) => (u,v,depth) => {
        const {hit,normal} = at(center+sign*u,angle-v/.086);
        const radius = .085-.083*(center+sign*u-.28);
        const point = hit?.point ?? new Vector3(sign*center+u,1.432+normal[1]*radius,.066+normal[2]*radius);
        return point.toArray().map((value,i)=>value+normal[i]*(.004+depth));
    };
    const strap = (distance,width,angle,bone) => {
        const anchor = bone ? rigidAttachment(emit,bone) : emit;
        fittedGarmentRibbon(anchor,3,32,(row,u)=>at(distance+(row-1)*width/2,sign*u*Math.PI*2),
            .007,'mount');
        const face = (u,v) => at(distance+sign*u,angle-v/.086);
        layerOnGarment(anchor,face,'seal',roundedContour(width*.58,.014,.42),
            [[1,.007],[1,.012],[.86,.014],[.64,.014]]);
        layerOnGarment(anchor,face,'mount',roundedContour(width*.28,.012,.45),
            [[1,.014],[.82,.016]]);
    };
    // Кромка налокотника повторяет грани рукава на обеих сторонах сгиба.
    const elbow = createSleeveLayer(garment[0],sign,{center:.343,angle:.11,length:.110,wrap:.150});
    if (elbow) {
        const contour = roundedContour(.49,.49,.61,.09);
        const backing = trimSleevePlate(elbow,contour,.007);
        const cap = trimSleevePlate(elbow,contour.map(([u,v])=>[u*.88,v*.88]),.013);
        elbow.dispose();
        emit('dark',backing.face,null);
        emit('dark',backing.edge,null);
        emit('panel',cap.face,null);
        emit('insert',cap.edge,null);
    }
    // Наруч огибает переднюю и наружную сторону предплечья, с вырезом у локтя.
    const guard = [[.066,-.045],[.069,.039],[.052,.060],[-.042,.072],[-.064,.058],[-.069,.030],
        [-.057,.002],[-.046,-.057],[-.026,-.083],[.044,-.065]].map(([u,v])=>[sign*u,v]);
    if (sign < 0) guard.reverse();
    guardianPlate(emit,guard,surface(.469,.83),forearm);
    strap(.364,.027,1.31);
    strap(.433,.025,-1.06,forearm);
    strap(.511,.025,-1.12,forearm);
}

function guardianLimbs(emit, garment, trousers, sign) {
    const side = sign > 0 ? 'L' : 'R';
    const shoulderCenter = .222, shoulderAngle = .39;
    const sleeve = createSleeveLayer(garment[0],sign,{center:shoulderCenter,angle:shoulderAngle,length:.135,wrap:.220});
    if (sleeve) {
        const contour = roundedContour(.50,.50,.58).map(([along,across]) => [along,across*(1-.18*along)]);
        const backing = trimSleevePlate(sleeve,contour,.006);
        const {face,edge} = trimSleevePlate(sleeve,contour.map(([u,v])=>[u*.89,v*.92]),.011);
        sleeve.dispose();
        face.userData.sleeveEmblem = {
            placement:sign > 0 ? 'leftSleeve' : 'rightSleeve',sign,center:shoulderCenter,angle:shoulderAngle,size:.070,
        };
        emit('dark',backing.face,null);
        emit('dark',backing.edge,null);
        emit('panel',face,null);
        emit('insert',edge,null);
    }
    guardianArmGuards(emit,garment,sign);
    const joint = [[1,-.24],[.96,.41],[.59,.91],[-.50,1],[-.88,.61],[-1,-.24],[-.63,-.86],[.56,-1]];
    const thigh = [[.97,-.65],[1,.58],[.77,.86],[-.21,1],[-.72,.73],[-1,.43],
        [-.93,-.66],[-.71,-1],[.72,-.96]];
    const greave = [[.74,-.79],[1,.66],[.72,.97],[-.69,1],[-1,.71],[-.82,-.71],[-.55,-1],[.57,-.97]];
    const mirror = (shape,w,h) => {
        const contour = shape.map(([u,v])=>[sign*u*w,v*h]);
        return sign > 0 ? contour : contour.reverse();
    };
    const centerX = sign*.121, centerZ = .076;
    const legSection = legSectionSampler(trousers,centerX,centerZ);
    for (const [shape,y,w,h,angle,radius,bone,strapYs] of [
        [thigh,.746,.097,.123,.29,.086,'UpperLeg',[.684,.797]],
        [joint,.532,.079,.066,.13,.089,'LowerLeg',[.532]],
        [greave,.329,.089,.119,.20,.077,'LowerLeg',[.259,.400]],
    ]) {
        const surface = (u,v,d) => {
            const {hit,normal} = legSection(y+v,sign*angle+u/.091);
            const fitted = hit ? normal[0]*(hit.point.x-centerX)+normal[2]*(hit.point.z-centerZ) : radius;
            const mount = .010+.006*(1-MathUtils.smoothstep(v,-h,-h*.35));
            const r = Math.max(radius+.08*v,fitted+mount)+d;
            return [centerX+normal[0]*r,y+v,centerZ+normal[2]*r];
        };
        guardianPlate(emit,subdividePlateOutline(mirror(shape,w,h)),surface,bone+side);
        for (const stop of strapYs) {
            fittedGarmentRibbon(emit,4,36,(row,u)=>legSection(stop+(row/3-.5)*.032,u*Math.PI*2),.008,'mount');
            const fixture = rigidSurface((u,v)=>legSection(stop+v,sign*1.23+u/.082));
            layerOnGarment(emit,fixture,'seal',roundedContour(.012,.018,.34),
                [[1,.007],[1,.012],[.83,.014],[.62,.009]],false);
        }
    }
}

function legSectionSampler(trousers,centerX,centerZ) {
    const sections = new Map();
    // Луч изнутри берёт ближайшую стенку этой штанины со всех сторон.
    return (height,sweep) => {
        let section = sections.get(sweep);
        if (!section) {
            const normal = [Math.sin(sweep),0,Math.cos(sweep)];
            const cast = createBindSurfaceSampler(trousers,[centerX,0,centerZ],
                [-normal[0],0,-normal[2]],[normal[2],0,-normal[0]],0);
            section = {cast,normal};
            sections.set(sweep,section);
        }
        return {hit:section.cast(0,-height),normal:section.normal};
    };
}

function foundrySuit(emit,garment,trousers) {
    const fit = torsoPlateFit(garment);
    const bib = [[1,-.46],[.88,.04],[.82,.78],[.58,.94],[.37,.83],[-.37,.83],[-.58,.94],
        [-.82,.78],[-.88,.04],[-1,-.46],[-.86,-.85],[-.70,-.77],[-.54,-.46],[.54,-.46],[.70,-.77],[.86,-.85]];
    const lower = [[1,.70],[.77,.98],[-.77,.98],[-1,.70],[-.87,-.69],[-.62,-.96],[.62,-.96],[.87,-.69]];
    const rear = [[1,-.53],[.95,.42],[.70,.88],[.44,1],[-.44,1],[-.70,.88],[-.95,.42],
        [-1,-.53],[-.80,-.91],[-.54,-1],[.54,-1],[.80,-.91]];
    torsoPlateLiner(emit,garment,1,[1.442,.182],[1.134,.139]);
    torsoPlateLiner(emit,garment,-1,[1.434,.178],[1.091,.143]);
    suitCollar(emit,false);
    const chest = createBindSurfaceSampler(garment,[0,0,.047],[0,0,1],[1,0,0]);
    for (const [shape,y,w,h,z,bow] of [[bib,1.375,.196,.128,.241,1.77],[lower,1.201,.129,.117,.212,1.06]]) {
        const waistAnchor = shape === lower ? fit.anchor(1.190) : undefined;
        const surface = (u,v,d) => {
            const height = y+v;
            const profile = z-bow*u*u-.13*v;
            const shoulder = MathUtils.smoothstep(height,1.424,1.481);
            const fabric = (shape === lower || shoulder > 0) ? chest(u,height)?.point.z : undefined;
            const fitDepth = shape === lower ? .87 : shoulder;
            const seat = fabric === undefined ? profile : MathUtils.lerp(profile,fabric+.003,fitDepth);
            return [u,height,seat+d];
        };
        const fixed = fit.weights(shape === bib ? y : 1.190);
        const attachment = waistAnchor ? (height,joints,weights,x) => {
            const hit = chest(x,height);
            if (hit) appendBindSurfaceWeights(hit,joints,weights,{...waistAnchor,strength:.22});
            else fixed(height,joints,weights);
        } : fixed;
        const studs = shape === bib ? [[-.127,.083],[.127,.083],[-.153,-.067],[.153,-.067]]
            : [[-.083,.082],[.083,.082]];
        weatheredSteelPlate(emit,shape.map(([u,v])=>[u*w,v*h]),surface,
            attachment,studs,'panel',true);
    }
    for (const [shape,y,w,h,z] of [[rear,1.351,.185,.132,.144],[lower,1.175,.148,.092,.121]]) {
        const back = createBindSurfaceSampler(garment,[0,y,.047],[0,0,-1],[-1,0,0]);
        const anchor = fit.anchor(y);
        const surface = (u,v,d) => {
            const profile = -z+2.14*u*u+.21*Math.max(v,0);
            const fabric = back(u,v)?.point.z ?? profile;
            const profileShare = shape === rear ? .26 : 0;
            return [-u,y+v,MathUtils.lerp(fabric-.003,profile,profileShare)-d];
        };
        const fixed = fit.weights(y);
        const attachment = shape === rear || !anchor ? fixed : (height,joints,weights,x) => {
            const hit = back(-x,height-y);
            if (hit) appendBindSurfaceWeights(hit,joints,weights,{...anchor,strength:.24});
            else fixed(height,joints,weights);
        };
        weatheredSteelPlate(emit,shape.map(([u,v])=>[u*w,v*h]),surface,attachment,
            [[-.66*w,.63*h],[.66*w,.63*h]],'panel',true);
    }
    const groin = [[.75,1],[-.75,1],[-1,.66],[-.93,-.23],[-.70,-.73],[-.38,-.98],
        [.38,-.98],[.70,-.73],[.93,-.23],[1,.66]];
    const apron = (x,y,d) => [x,.940+y,apronDepth(x,.940+y)+.001+d*.30];
    weatheredSteelPlate(emit,groin.map(([u,v])=>[u*.090,v*.091]),apron,'Body',[],'panel',true);
    for (const sign of [-1,1]) {
        shoulderWebbing(emit,garment,sign,.114,1.438,.108,1.406,.052,'mount',.010);
        const shoulderSeat = sleeveSurface(garment,[0,1.432,.066],.56);
        const fixing = (u,v)=>shoulderSeat(sign*.119+u,v+.033);
        layerOnGarment(rigidAttachment(emit,'Chest'),fixing,'metal',roundedContour(.021,.030,.25),
            [[1,.008],[1,.013],[.82,.017],[.51,.017]]);
        for (const [y,backY] of [[1.260,1.280],[1.194,1.190]]) {
            torsoSideWebbing(emit,garment,sign,[.107,y],[.124,backY],.044,'mount',true,.010,fit.anchor(y));
        }
        foundryArm(emit,garment,sign);
        foundryLeg(emit,trousers,sign);
    }
}

function foundryArm(emit,garment,sign) {
    const shoulder = roundedContour(.492,.49,.42,.13)
        .map(([u,v])=>[u,v*(1-.22*u)-.045*u]);
    const upperFlap = [[.48,-.18],[.43,.20],[.20,.44],[-.38,.48],[-.49,.30],[-.49,-.35],
        [-.37,-.49],[.15,-.37]];
    const elbow = [[.47,-.27],[.43,.26],[.13,.46],[-.24,.47],[-.48,.24],[-.48,-.24],
        [-.28,-.48],[.18,-.48]];
    for (const [contour,center,angle,length,wrap,depth] of [
        [shoulder,.223,.60,.146,.223,.017],
        [upperFlap,.290,.76,.060,.142,.010],
        [elbow,.336,.24,.076,.130,.014],
    ]) {
        const sleeve = createSleeveLayer(garment[0],sign,{center,angle,length,wrap});
        if (!sleeve) continue;
        const liner = trimSleevePlate(sleeve,contour,.004);
        const plate = trimSleevePlate(sleeve,contour.map(([u,v])=>[u*.89,v*.90]),depth);
        sleeve.dispose();
        const tile = Math.floor(wearNoise(1000*center,13,sign)*steelTilesPerSide**2);
        mapSteelTile(plate.face,tile,[-.49,.49,-.49,.49]);
        mapSteelTile(plate.edge,tile,[-.49,.49,-.49,.49]);
        if (contour === shoulder) plate.face.userData.sleeveEmblem = {
            placement:sign > 0 ? 'leftSleeve' : 'rightSleeve',sign,center,angle,size:.074,
        };
        emit('dark',liner.face,null);
        emit('dark',liner.edge,null);
        emit('insert',plate.edge,null);
        emit('panel',plate.face,null);
    }
    const sleeve = sleeveSurface(garment,[0,1.432,.066],0);
    const arm = sign > 0 ? 'LowerArmL' : 'LowerArmR';
    const shell = (u,v,d) => {
        const x = sign*.475+u;
        const {hit,normal} = sleeve(x,v-.080);
        const point = hit?.point.toArray() ?? [x,1.432+.064*normal[1],.066+.064*normal[2]];
        return point.map((value,i)=>value+normal[i]*(.003+d));
    };
    const outline = [[.065,-.041],[.065,.040],[.043,.057],[-.040,.074],[-.066,.061],
        [-.072,.038],[-.064,.012],[-.051,-.058],[-.031,-.073],[.039,-.059]].map(([u,v])=>[sign*u,v]);
    if (sign < 0) outline.reverse();
    weatheredSteelPlate(emit,outline,shell,arm,[[-sign*.045,.037],[sign*.047,-.034]],'panel',true);
    for (const [x,width] of [[.339,.027],[.435,.025],[.513,.025]]) {
        const attach = x < .4 ? emit : rigidAttachment(emit,arm);
        fittedGarmentRibbon(attach,3,32,(row,u)=>sleeve(sign*(x+(row-1)*width/2),-sign*u*Math.PI*2*.086),
            .007,'mount');
        const fixture = (u,v)=>sleeve(sign*x+u,v+.065);
        layerOnGarment(attach,fixture,'seal',roundedContour(.012,.015,.32),
            [[1,.007],[1,.013],[.80,.014],[.60,.008]],false);
    }
}

function foundryLeg(emit,trousers,sign) {
    const side = sign > 0 ? 'L' : 'R';
    const x = sign*.121, z = .076;
    const sample = legSectionSampler(trousers,x,z);
    const thigh = [[1,-.76],[1,.68],[.79,.93],[-.31,1],[-.74,.68],[-.95,.36],[-.93,-.77],[-.69,-.98],[.71,-1]];
    const knee = [[.99,-.55],[1,.49],[.72,.94],[-.68,1],[-1,.63],[-.97,-.60],[-.62,-.95],[.66,-.97]];
    const shin = [[.80,-.69],[.96,.51],[.77,1],[-.73,.90],[-1,.73],[-.84,-.78],[-.53,-1],[.62,-.87]];
    const rearThigh = [[.97,-.54],[1,.62],[.66,.94],[-.58,1],[-1,.70],[-.87,-.54],[-.56,-.91],[.61,-.90]];
    const calf = [[.81,-.66],[1,.44],[.71,.93],[-.63,.98],[-.94,.52],[-.83,-.68],[-.52,-.96],[.51,-.97]];
    for (const [shape,height,w,h,angle,bone,strapYs] of [
        [thigh,.750,.089,.105,sign*.28,'UpperLeg',[.686,.795]],
        [knee,.533,.069,.060,sign*.10,'LowerLeg',[.530]],
        [shin,.331,.074,.116,sign*.16,'LowerLeg',[.269,.391]],
        // Задние пластины не заходят за подколенный сгиб и используют те же стропы.
        [rearThigh,.756,.072,.094,Math.PI-sign*.36,'UpperLeg',[]],
        [calf,.331,.063,.099,Math.PI-sign*.28,'LowerLeg',[]],
    ]) {
        const outline = shape.map(([u,v])=>[sign*u*w,v*h]);
        if (sign < 0) outline.reverse();
        const surface = (u,v,d) => {
            const {hit,normal} = sample(height+v,angle+u/.088);
            const point = hit?.point.toArray() ?? [x+normal[0]*.080,height+v,z+normal[2]*.080];
            return point.map((value,i)=>value+normal[i]*(.006+d));
        };
        weatheredSteelPlate(emit,outline,surface,bone+side,[[sign*.47*w,.57*h],[-sign*.51*w,-.59*h]],'panel',true);
        for (const y of strapYs) {
            fittedGarmentRibbon(emit,3,32,(row,u)=>sample(y+(row-1)*.016,u*Math.PI*2),.008,'mount');
            const fixture = rigidSurface((u,v)=>sample(y+v,sign*1.21+u/.085));
            layerOnGarment(emit,fixture,'seal',roundedContour(.011,.017,.33),
                [[1,.007],[1,.013],[.87,.015],[.62,.009]],false);
        }
    }
}

function windCollar(emit) {
    const rings = [
        [1.497,.096,.088],[1.517,.092,.085],[1.549,.084,.079],
        [1.574,.081,.077],[1.578,.073,.069],[1.519,.070,.065],
    ];
    const point = (row,u) => {
        const [y,width,depth] = rings[row];
        const angle = MathUtils.lerp(.095,2*Math.PI-.095,u);
        const front = Math.max(0,Math.cos(angle));
        return [width*Math.sin(angle),y-.013*front**4,.035+depth*Math.cos(angle)];
    };
    emit('dark',fittedSurface(2,32,point),'Chest');
    emit('panel',fittedSurface(4,32,(row,u)=>point(row+1,u)),'Chest');
    emit('dark',fittedSurface(2,32,(row,u)=>point(row+4,u)),'Chest');
    const tab = (u,v,d) => [.006+u,1.536+v,.126+d-.60*Math.abs(u)];
    emit('mount',curvedShell(roundedContour(.021,.013,.22),
        [[1,-.003],[1,.002],[.86,.005],[.45,.005]],tab),'Chest');
    emit('metal',curvedShell(roundedContour(.004,.004,.8),[[1,.005],[.74,.008]],tab),'Chest');
}

function shapedSleeveGuard(emit, garment, sign, section, contour, depth, emblemSize = 0) {
    const sleeve = createSleeveLayer(garment[0],sign,section);
    if (!sleeve) return;
    const backing = trimSleevePlate(sleeve,contour,.004);
    const plate = trimSleevePlate(sleeve,contour.map(([u,v])=>[u*.89,v*.90]),depth);
    sleeve.dispose();
    if (emblemSize) plate.face.userData.sleeveEmblem = {
        placement:sign > 0 ? 'leftSleeve' : 'rightSleeve', sign,
        center:section.center, angle:section.angle, size:emblemSize,
    };
    emit('dark',backing.face,null);
    emit('dark',backing.edge,null);
    emit('insert',plate.edge,null);
    emit('panel',plate.face,null);
}

function pshnCarapace(emit) {
    // Каждое сечение проходит от середины груди до середины спины через бок.
    const lower = [
        [0,1.272,.231],[.067,1.272,.230],[.108,1.248,.210],[.150,1.216,.180],
        [.178,1.207,.133],[.192,1.219,.052],[.180,1.218,-.014],[.159,1.204,-.072],
        [.124,1.180,-.109],[.072,1.174,-.126],[0,1.174,-.132],
    ];
    const ridge = [
        [0,1.345,.271],[.074,1.345,.268],[.118,1.352,.249],[.164,1.345,.209],
        [.193,1.320,.149],[.204,1.305,.055],[.191,1.315,-.031],[.165,1.343,-.103],
        [.138,1.351,-.146],[.079,1.353,-.160],[0,1.353,-.166],
    ];
    const upper = [
        [0,1.469,.188],[.064,1.473,.185],[.110,1.493,.167],[.141,1.463,.130],
        [.170,1.400,.105],[.181,1.362,.055],[.175,1.375,-.021],[.154,1.430,-.079],
        [.122,1.480,-.106],[.070,1.479,-.118],[0,1.468,-.124],
    ];
    const stations = (section,u) => {
        const index = Math.round(u*20);
        const mirror = index <= 10 ? -1 : 1;
        const [x,y,z] = section[Math.abs(10-index)];
        return [mirror*x,y,z];
    };
    const edge = (point, thickness, height) => [
        point[0]*thickness,point[1]+height,.047+(point[2]-.047)*thickness,
    ];
    const band = (finish,from,to,tile,flip = false) => {
        const geometry = fittedSurface(2,20,(row,u)=>(row ? to : from)(flip ? 1-u : u));
        if (tile !== undefined) {
            const {position,uv} = geometry.attributes;
            for (let i=0;i<uv.count;i++) {
                uv.setXY(i,2*Math.min(uv.getX(i),8-uv.getX(i)),position.getY(i));
            }
            mapSteelTile(geometry,tile,[0,8,1.170,1.501]);
        }
        emit(finish,geometry,'Chest');
    };
    const point = section => u => stations(section,u);
    const bevel = (section,t,h) => u => edge(stations(section,u),t,h);
    band('panel',bevel(lower,1,.008),point(ridge),4);
    band('panel',point(ridge),bevel(upper,1,-.007),4);
    band('insert',point(lower),bevel(lower,1,.008),4);
    band('insert',bevel(upper,1,-.007),bevel(upper,.940,0),4);
    band('dark',bevel(lower,.930,.004),point(lower));
    band('dark',bevel(lower,.930,.004),bevel(upper,.940,0),undefined,true);
    for (const sign of [-1,1]) {
        for (const station of [1,8]) {
            const [x,y,z] = upper[station].map((p,i)=>MathUtils.lerp(p,ridge[station][i],.23));
            const direction = station < 5 ? 1 : -1;
            const rivet = (u,v,d)=>[sign*x+direction*u,y+v,z+direction*(d-.36*v)];
            emit('metal',curvedShell(roundedContour(.0046,.0046,.73),
                [[1,.002],[1,.004],[.76,.006]],rivet),'Chest');
        }
    }
}

function pshnCollar(emit) {
    const profile = [
        [1.451,.125,.144,.131],[1.474,.121,.138,.124],[1.489,.115,.125,.111],
        [1.582,.110,.110,.101],[1.599,.103,.102,.093],[1.598,.090,.089,.081],[1.474,.086,.085,.077],
    ];
    const point = (row,u) => {
        const angle = Math.PI*2*u;
        const [y,width,frontDepth,backDepth] = profile[row];
        const cos = Math.cos(angle), dip = Math.max(0,cos);
        return [width*Math.sin(angle),y-.037*dip**3,.037+cos*(cos > 0 ? frontDepth : backDepth)];
    };
    const add = (finish,first,last,tile) => {
        const geometry = fittedSurface(last-first+1,24,(row,u)=>point(row+first,u));
        if (tile !== undefined) mapSteelTile(geometry,tile,[0,8,0,8]);
        emit(finish,geometry,'Chest');
    };
    add('dark',0,1);
    add('insert',1,2,6);
    add('panel',2,4,6);
    add('insert',4,5,6);
    add('dark',5,6);
}

function pshnTorso(emit,garment) {
    pshnCarapace(emit);
    pshnCollar(emit);
    const fit = torsoPlateFit(garment);
    const sample = createHorizontalBindSurfaceSampler(garment);
    const belly = [[1,.62],[.78,.97],[-.78,.97],[-1,.62],[-.92,-.45],[-.65,-.90],
        [-.38,-1],[.38,-1],[.65,-.90],[.92,-.45]];
    const bellyHeight = 1.183;
    const anchor = fit.anchor(bellyHeight);
    const fixed = fit.weights(bellyHeight);
    const seat = (u,v,d) => {
        const height = bellyHeight+v;
        const fabric = sample(u,height,.047,0,1)?.point.z;
        const profile = .211-1.5*u*u-.17*Math.max(v,0);
        return [u,height,Math.max(fabric === undefined ? profile : fabric+.004,profile-.016)+d];
    };
    const weights = (height,joints,values,x) => {
        const hit = sample(x,height,.047,0,1);
        if (hit && anchor) appendBindSurfaceWeights(hit,joints,values,{...anchor,strength:.10});
        else fixed(height,joints,values);
    };
    weatheredSteelPlate(emit,belly.map(([u,v])=>[u*.121,v*.087]),seat,weights,
        [[-.069,.057],[.069,.057],[-.078,-.048],[.078,-.048]],'panel',true);
    const apron = [[.79,1],[-.79,1],[-1,.56],[-.93,-.15],[-.66,-.73],[-.31,-.98],
        [.31,-.98],[.66,-.73],[.93,-.15],[1,.56]];
    weatheredSteelPlate(emit,apron.map(([u,v])=>[u*.091,v*.103]),
        (x,y,d)=>[x,.951+y,apronDepth(x,.951+y)+.004+d*.58],'Body',[],'panel',true);
}

function pshnLimbs(emit,garment,sampleTrouser,sign) {
    const side = sign > 0 ? 'L' : 'R';
    const shoulder = roundedContour(.49,.49,.61,.10)
        .map(([u,v])=>[u,v*(1-.22*u)-u*.027]);
    shapedSleeveGuard(emit,garment,sign,{center:.224,angle:.48,length:.151,wrap:.226},shoulder,.016,.070);
    shapedSleeveGuard(emit,garment,sign,{center:.287,angle:.77,length:.057,wrap:.131},
        [[.46,-.34],[.41,.34],[.23,.46],[-.29,.45],[-.48,.31],[-.48,-.43],[.27,-.47]],.010);
    shapedSleeveGuard(emit,garment,sign,{center:.343,angle:.13,length:.087,wrap:.149},
        roundedContour(.48,.49,.55,.09),.013);
    const sleeve = sleeveSurface(garment,[0,1.432,.066],0);
    const arm = 'LowerArm'+side;
    const naruch = [[.068,-.060],[.072,.017],[.052,.055],[-.045,.068],[-.070,.042],[-.072,-.040],
        [-.047,-.067],[.045,-.076]].map(([u,v])=>[sign*u,v]);
    if (sign < 0) naruch.reverse();
    const sleevePlate = (u,v,d) => {
        const x = sign*.458+u;
        const {hit,normal} = sleeve(x,v-.059);
        const point = hit?.point.toArray() ?? [x,1.432+normal[1]*.073,.066+normal[2]*.073];
        return point.map((value,i)=>value+normal[i]*(.004+d));
    };
    weatheredSteelPlate(emit,naruch,sleevePlate,arm,[[-sign*.042,.038],[sign*.042,-.039]],'panel',true);
    for (const [x,width] of [[.296,.023],[.354,.028],[.416,.025],[.515,.028]]) {
        const attach = x > .4 ? rigidAttachment(emit,arm) : emit;
        fittedGarmentRibbon(attach,3,32,(row,u)=>sleeve(sign*(x+(row-1)*width/2),-sign*u*2*Math.PI*.086),
            .008,'mount');
        layerOnGarment(attach,(u,v)=>sleeve(sign*x+u,v+.059),'seal',roundedContour(.012,.013,.26),
            [[1,.008],[1,.014],[.81,.016],[.65,.010]],false);
    }
    const x = sign*.121, z = .076;
    const sample = (height,sweep) => {
        const normal = [Math.sin(sweep),0,Math.cos(sweep)];
        return {hit:sampleTrouser(x,height,z,-normal[0],-normal[2]),normal};
    };
    const thigh = [[1,-.65],[1,.59],[.77,.94],[-.55,1],[-.89,.78],[-1,.40],[-1,-.66],[-.71,-.95],[.62,-1]];
    const greave = [[.81,-.81],[.93,.66],[.82,.98],[-.73,.94],[-1,.73],[-.89,-.70],[-.64,-1],[.53,-.96]];
    for (const [shape,y,w,h,angle,bone,strapYs] of [
        [thigh,.741,.096,.114,.27,'UpperLeg',[.689,.790]],
        [roundedContour(1,1,.55,.04),.546,.074,.065,.13,null,[.530,.563]],
        [greave,.338,.079,.119,.17,'LowerLeg',[.270,.396]],
    ]) {
        const outline = shape.map(([u,v])=>[sign*u*w,v*h]);
        if (sign < 0) outline.reverse();
        const surface = (u,v,d) => {
            const {hit,normal} = sample(y+v,sign*angle+u/.088);
            const point = hit?.point.toArray() ?? [x+.080*normal[0],y+v,z+.080*normal[2]];
            return point.map((value,i)=>value+normal[i]*(.005+d));
        };
        const center = bone ? null : sample(y,sign*angle).hit;
        const kneeAnchor = rigidSectionAnchor(center);
        const kneeWeights = kneeAnchor ? (height,joints,weights,x,z) => {
            const hit = sample(height,Math.atan2(x-sign*.121,z-.076)).hit ?? center;
            appendBindSurfaceWeights(hit,joints,weights,{...kneeAnchor,strength:.78});
        } : 'LowerLeg'+side;
        weatheredSteelPlate(emit,outline,surface,bone ? bone+side : kneeWeights,
            [[-.51*w,.56*h],[.48*w,-.60*h]],'panel',true);
        for (const stop of strapYs) {
            fittedGarmentRibbon(emit,4,32,(row,u)=>sample(stop+(row/3-.5)*.032,2*Math.PI*u),.008,'mount');
            const fixture = rigidSurface((u,v)=>sample(stop+v,sign*1.24+u/.086));
            layerOnGarment(bone ? rigidAttachment(emit,bone+side) : emit,fixture,'seal',
                roundedContour(.012,.017,.24),[[1,.008],[1,.013],[.82,.015],[.64,.008]],false);
        }
    }
}

function windSuit(emit,garment,trousers) {
    const fit = torsoPlateFit(garment);
    const yoke = [[1,-.53],[.85,-.24],[.76,.28],[.79,.75],[.64,.98],[.36,.86],
        [-.36,.86],[-.64,.98],[-.79,.75],[-.76,.28],[-.85,-.24],[-1,-.53],
        [-.94,-.91],[-.70,-.75],[-.42,-.54],[.42,-.54],[.70,-.75],[.94,-.91]];
    const center = [[.91,.65],[.64,.97],[-.64,.97],[-.91,.65],[-.82,-.69],[-.59,-1],[.59,-1],[.82,-.69]];
    const back = [[1,-.37],[.92,.58],[.64,.90],[.42,1],[-.42,1],[-.64,.90],[-.92,.58],
        [-1,-.37],[-.59,-.94],[-.34,-1],[.34,-1],[.59,-.94]];
    for (const [shape,dir,y,w,h] of [
        [yoke,1,1.366,.195,.121], [center,1,1.184,.126,.112], [back,-1,1.317,.166,.152],
    ]) {
        const normal = [0,0,dir];
        const cast = createBindSurfaceSampler(garment,[0,y,.047],normal,[dir,0,0]);
        const anchor = fit.anchor(y);
        const surface = (u,v) => ({hit:cast(u,v),normal,anchor:anchor ? {...anchor,strength:.30} : undefined});
        const outline = shape.map(([u,v])=>[u*w,v*h]);
        layerOnGarment(emit,surface,'dark',outline,[[1.02,-.001],[1.02,.004],[.99,.006]],false);
        layerOnGarment(emit,surface,'mount',outline,[[.99,.006],[.96,.009],[.91,.009]],false);
        layerOnGarment(emit,surface,'panel',outline,
            [[.91,.009],[.89,.012],[.70,.015],[.52,.015],[.33,.015],[.16,.015]]);
    }
    windCollar(emit);
    for (const sign of [-1,1]) {
        shoulderWebbing(emit,garment,sign,.119,1.438,.105,1.413,.054,'mount',.011);
        for (const [frontY,backY] of [[1.261,1.275],[1.168,1.181]]) {
            torsoSideWebbing(emit,garment,sign,[.108,frontY],[.112,backY],.038,'mount',true,.008,fit.anchor(frontY));
        }
        const cast = createBindSurfaceSampler(garment,[sign*.115,1.441,.047],[0,0,1],[1,0,0]);
        for (const stop of [0,.021]) {
            layerOnGarment(emit,(u,v)=>({hit:cast(u,v+stop),normal:[0,0,1]}),'seal',
                roundedContour(.025,.005,.19),[[1,.015],[1,.023],[.83,.024],[.53,.024]]);
        }
        shapedSleeveGuard(emit,garment,sign,{center:.229,angle:.41,length:.145,wrap:.201},
            roundedContour(.47,.49,.46,.13),.013,.069);
        shapedSleeveGuard(emit,garment,sign,{center:.345,angle:.16,length:.091,wrap:.143},
            roundedContour(.46,.48,.50,.07),.012);
        const sleeve = sleeveSurface(garment,[0,1.432,.066],0);
        for (const distance of [.331,.369,.527]) {
            fittedGarmentRibbon(emit,3,32,(row,u)=>sleeve(sign*(distance+(row-1)*.011),-sign*u*2*Math.PI*.086),
                .007,'mount');
        }
        windKneeGuard(emit,trousers,sign);
    }
    const thighPocket = legSurface(trousers,[.121,.704,.075],.91,.080);
    flapPocket(rigidAttachment(emit,'UpperLegL'),thighPocket,.039,.055,'panel');
}

function addWindQuilting(shader, fabric) {
    shader.vertexShader = 'varying vec3 vWindFabric;\n'+shader.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\nvWindFabric = position;');
    shader.fragmentShader = 'varying vec3 vWindFabric;\n'+shader.fragmentShader.replace('#include <color_fragment>',`
        #include <color_fragment>
        {
        vec3 p = vWindFabric;
        float x = abs(p.x);
        float sleeve = smoothstep(.259,.309,x)* (1.0-smoothstep(.539,.550,x));
        float trouser = smoothstep(.072,.107,abs(p.z-.076))*(1.0-smoothstep(.954,.986,p.y));
        vec2 uv = vec2(mix(p.x,(p.y-1.43)+abs(p.z-.066)*.42,sleeve),mix(p.y,x,sleeve));
        vec2 stitch = abs(fract(vec2(uv.y+uv.x*.73,uv.y-uv.x*.73)*14.5+.5)-.5);
        vec2 aa = max(fwidth(uv)*14.5,vec2(.012));
        vec2 hems = 1.0-smoothstep(vec2(.021)-aa,vec2(.021)+aa,stitch);
        float quilting = max(hems.x,hems.y)*(1.0-smoothstep(.06,.26,max(aa.x,aa.y)));
        float insert = max(sleeve,trouser);
        ${fabric ? `diffuseColor.rgb *= 1.0-.19*insert-.15*quilting*insert;` :
            `float centerSeam = 1.0-smoothstep(.001,.0028+fwidth(x),x);
            diffuseColor.rgb *= 1.0-.19*quilting-.24*centerSeam;`}
        }
    `);
}

function shutterTorso(emit, garment) {
    const sampleTorso = createHorizontalBindSurfaceSampler(garment);
    const fit = torsoPlateFit(garment);
    const front = [
        [1.369,.088,.087,.107,.220,.26],
        [1.241,.073,.071,.043,.217,.064],
        [1.162,.066,.064,.045,.211,.14],
    ];
    const rear = [
        [1.367,.166,.102,.127,.012],
        [1.213,.144,.053,.122,.12],
        [1.139,.126,.031,.110,.11],
    ];
    torsoPlateLiner(emit,garment,1,[front[0][0],.160],[front.at(-1)[0],.130]);
    torsoPlateLiner(emit,garment,-1,rear[0],rear.at(-1));
    const rearOutline = [[1,-.68],[.96,.43],[.69,.91],[.27,1],[-.27,1],[-.69,.91],
        [-.96,.43],[-1,-.68],[-.79,-1],[.79,-1]];
    for (const [y,w,h,z,slope] of rear) {
        const surface = (u,v,d) => [-u,y+v,-z+slope*v+.29*Math.max(0,y+v-1.366)
            +.105*Math.abs(u)+.29*Math.max(0,Math.abs(u)-.070)-d];
        weatheredSteelPlate(emit,rearOutline.map(([u,v])=>[u*w,v*h]),surface,fit.weights(y),
            [[-.63*w,.49*h],[.63*w,.49*h],[-.66*w,-.61*h],[.66*w,-.61*h]]);
    }
    for (const sign of [-1,1]) {
        front.forEach(([y,x,w,h,z,slope],index) => {
            const outline = shutterPlateContours[index].map(([u,v])=>[sign*u*w,v*h]);
            if (sign < 0) outline.reverse();
            const surface = (u,v,d) => [sign*x+u,y+v,z-slope*v-.28*sign*u
                -.30*Math.max(0,sign*u-.035)+d];
            weatheredSteelPlate(emit,outline,surface,fit.weights(y),[[-sign*.69*w,.55*h],[sign*.61*w,-.47*h]]);
        });
        shoulderWebbing(emit,garment,sign,.123,1.422,.115,1.434,.045,'mount');
        const flank = [[1,-.64],[.98,.54],[.77,.93],[-.70,1],[-1,.63],[-.98,-.61],[-.74,-.94],[.77,-1]]
            .map(([u,v])=>[u*.102,v*.028]);
        for (const height of [1.161,1.236]) {
            // В подмышке стрела может попасть в рукав. Опускаем стропу под пройму,
            // где боковина и стропа обхватывают одну и ту же поверхность корпуса.
            const bandHeight = angle => height-.052*Math.abs(Math.sin(angle))**2;
            const sample = (angle,y) => sampleTorso(0,y,.047,Math.sin(angle),Math.cos(angle));
            fittedGarmentRibbon(emit,3,24,(row,t) => {
                const angle = sign*MathUtils.lerp(.55,Math.PI-.66,sign > 0 ? t : 1-t);
                const y = bandHeight(angle)+(row/2-.5)*.027;
                return {hit:sample(angle,y),normal:[Math.sin(angle),0,Math.cos(angle)]};
            },.005,'mount');
            const surface = (u,v,depth) => {
                const angle = sign*Math.PI/2 + u/.153;
                const nx = Math.sin(angle), nz = Math.cos(angle);
                const y = bandHeight(angle)+v;
                const point = sample(angle,y)?.point;
                const x = point?.x ?? .210*nx;
                const z = point?.z ?? .047+.152*nz;
                return [x+nx*(.008+depth),y,z+nz*(.008+depth)];
            };
            const bind = fit.weights(bandHeight(Math.PI/2));
            weatheredSteelPlate(emit,flank,surface,bind,[[.072,0],[-.070,0]],'insert',true);
        }
    }
    suitCollar(emit,false);
    const groin = [[1,.65],[.75,1],[-.75,1],[-1,.65],[-.74,-.20],[-.38,-1],[.38,-1],[.74,-.20]]
        .map(([x,y])=>[x*.081,y*.089]);
    const groinSurface = (x,y,d) => [x,.944+y,.217+.10*y-.25*Math.abs(x)+d];
    for (const sign of [-1,1]) {
        const loop = (u,v,d) => {
            const y = 1.049+v;
            const recess = .018*MathUtils.smoothstep(y,1.040,1.074);
            return groinSurface(sign*.041+u,y-.944,-.017+recess+d);
        };
        emit('mount',curvedShell(roundedContour(.012,.031,.24),[[1,0],[1,.004],[.88,.006]],loop),'Hips');
    }
    weatheredSteelPlate(emit,groin,groinSurface,'Hips',[[-.038,.052],[.038,.052],[0,-.060]]);
}

function shutterLimbs(emit, model, garment, bottom) {
    const trousers = model.getObjectByName('bottom_'+bottom)?.getObjectsByProperty('isSkinnedMesh',true) ?? [];
    const shoulder = [[1,-.66],[.96,.68],[.58,1],[-.48,.91],[-.98,.64],[-1,-.48],[-.55,-.91],[.58,-1]];
    const cuff = [[1,-.60],[.97,.59],[.67,.92],[-.64,1],[-1,.52],[-.91,-.77],[-.53,-1],[.61,-.88]];
    const elbow = [[.99,-.32],[1,.38],[.59,.84],[-.32,1],[-.79,.63],[-1,.10],[-.80,-.54],[-.35,-.94],[.59,-.85]];
    const bicep = [[1,-.68],[1,.68],[.74,1],[-.72,.96],[-1,.62],[-1,-.64],[-.72,-.97],[.79,-1]];
    const thigh = [[1,-.72],[1,.58],[.74,.88],[-.34,1],[-.82,.78],[-1,.43],[-.98,-.76],[-.71,-1],[.72,-1]];
    const knee = [[1,-.24],[.91,.58],[.55,.94],[-.59,.97],[-.94,.51],[-1,-.43],[-.56,-.96],[.52,-1]];
    const shin = [[.78,-.74],[1,.70],[.76,.99],[-.73,.95],[-1,.63],[-.79,-.74],[-.55,-.99],[.47,-1]];
    for (const sign of [-1,1]) {
        const side = sign > 0 ? 'L' : 'R';
        const outline = (shape,w,h) => {
            const points = shape.map(([u,v])=>[sign*u*w,v*h]);
            return sign > 0 ? points : points.reverse();
        };
        const armPlate = (shape,x,w,h,angle,radius,slope,bone,finish) => {
            const center = [sign*x,1.432,.064];
            const sampleCache = new Map();
            const shoulder = finish === 'padding';
            const surface = (u,v,d) => {
                const angleAt = angle-v/radius;
                const ny = Math.cos(angleAt), nz = Math.sin(angleAt);
                if (!sampleCache.has(v)) sampleCache.set(v,
                    createBindSurfaceSampler(garment,center,[0,ny,nz],[1,0,0],.16));
                const hit = sampleCache.get(v)(u,0);
                const cloth = hit ? (hit.point.y-center[1])*ny+(hit.point.z-center[2])*nz : 0;
                const r = Math.max(radius+slope*sign*u,cloth+(shoulder ? .017 : .011))+d;
                return [sign*x+u,center[1]+r*ny,center[2]+r*nz];
            };
            weatheredSteelPlate(emit,outline(shape,w,h),surface,bone+side,
                [[sign*.55*w,.53*h],[-sign*.50*w,-.55*h]],finish,true);
        };
        const band = (x,width) => {
            fittedWebbing(emit,(angle,u) => {
                const normal = [0,Math.cos(angle),Math.sin(angle)];
                const cast = createBindSurfaceSampler(garment,[sign*x,1.432,.064],normal,[1,0,0],.12);
                return {hit:cast(u,0),normal};
            },width,'mount');
        };
        band(.297,.024);
        band(.361,.032);
        band(.434,.024);
        band(.520,.026);
        armPlate(shoulder,.232,.064,.100,.36,.076,.19,'UpperArm','padding');
        armPlate(bicep,.296,.036,.093,.43,.081,.025,'UpperArm','panel');
        armPlate(elbow,.352,.049,.087,.05,.073,-.07,'LowerArm','panel');
        armPlate(cuff,.475,.078,.104,.44,.073,-.12,'LowerArm','panel');

        const legPlate = (shape,y,w,h,angle,radius,slope,bone,strapYs) => {
            for (const height of strapYs) legWebbing(emit,trousers,[sign*.121,height,.077],.031,.082);
            const center = [sign*.121,y,.077];
            const sampleCache = new Map();
            const surface = (u,v,d) => {
                const angleAt = sign*angle+u/radius;
                const nx = Math.sin(angleAt), nz = Math.cos(angleAt);
                if (!sampleCache.has(u)) sampleCache.set(u,
                    createBindSurfaceSampler(trousers,center,[nx,0,nz],[nz,0,-nx],.132));
                const hit = sampleCache.get(u)(0,v);
                const cloth = hit ? (hit.point.x-center[0])*nx+(hit.point.z-center[2])*nz : 0;
                const r = Math.max(radius+slope*v,cloth+.011)+d;
                return [center[0]+r*nx,y+v,center[2]+r*nz];
            };
            weatheredSteelPlate(emit,outline(shape,w,h),surface,bone+side,
                [[-sign*.46*w,.54*h],[sign*.51*w,-.57*h]],'panel',true);
        };
        legPlate(thigh,.751,.118,.146,.34,.094,-.04,'UpperLeg',[.668,.803]);
        legPlate(knee,.531,.092,.073,.14,.092,.020,'LowerLeg',[.518]);
        legPlate(shin,.315,.101,.137,.27,.079,.15,'LowerLeg',[.234,.385]);
    }
}

function coffinTorso(emit, garment) {
    const fit = torsoPlateFit(garment);
    const armorFace = [[1,-.60],[.94,.53],[.65,.94],[.29,1],[-.51,.91],[-.92,.68],[-1,.14],[-.95,-.76],[-.59,-1],[.67,-.95]];
    const housing = [[1,-.56],[.98,.53],[.70,.94],[.44,1],[-.44,1],[-.70,.94],[-.98,.53],[-1,-.56],[-.76,-1],[.76,-1]];
    const frontY = 1.270, rearY = 1.270;
    const front = createBindSurfaceSampler(garment,[0,frontY,.047],[0,0,1],[1,0,0]);
    const rear = createBindSurfaceSampler(garment,[0,rearY,.047],[0,0,-1],[-1,0,0]);
    const project = (cast,height,direction,depth) => (u,v,d) => {
        const hit = cast(u,v);
        const shell = depth-.29*Math.abs(u)-.17*Math.abs(v);
        return [direction*u,height+v,direction*(Math.max(shell,(hit?.point.z ?? 0)*direction+.005)+d)];
    };
    const chassis = fit.anchor(1.320);
    const attachment = (cast,center,direction) => {
        if (!chassis) return 'Abdomen';
        return (height,joints,weights,x) => {
            const hit = cast(direction*x,height-center);
            if (hit) appendBindSurfaceWeights(hit,joints,weights,{...chassis,strength:.25});
            else {
                joints.push(...chassis.joints);
                weights.push(...chassis.weights);
            }
        };
    };
    const frontSurface = project(front,frontY,1,.178);
    const frontBind = attachment(front,frontY,1);
    const carrier = housing.map(([u,v]) => [u*.180,v*.174]);
    weatheredSteelPlate(emit,carrier,(u,v,d) => frontSurface(u,v,d-.005),frontBind,[],'insert',true);
    for (const sign of [-1,1]) {
        const plate = armorFace.map(([u,v]) => [u*sign*.083,v*.156]);
        if (sign < 0) plate.reverse();
        weatheredSteelPlate(emit,plate,(u,v,d) => frontSurface(u+sign*.084,v,d+.012),frontBind,
            [[-.054,.119],[.054,.119],[-.049,-.103],[.049,-.103]],'panel',true);
        shoulderWebbing(emit,garment,sign,.121,1.409,.107,1.410,.049,'mount');
        for (const [y,backY] of [[1.308,1.320],[1.190,1.204]]) {
            torsoSideWebbing(emit,garment,sign,[.131,y],[.112,backY],.046,'mount',true,.010,fit.anchor(y));
        }
    }
    const rearSurface = project(rear,rearY,-1,.133);
    const rearBind = attachment(rear,rearY,-1);
    weatheredSteelPlate(emit,housing.map(([u,v]) => [u*.156,v*.192]),rearSurface,rearBind,
        [[-.110,.132],[.110,.132],[-.096,-.138],[.096,-.138]],'insert',true);
    const crossbar = roundedContour(.114,.017,.25,.09);
    weatheredSteelPlate(emit,crossbar,(u,v,d) => rearSurface(u,v+.136,d+.009),rearBind,
        [[-.082,0],[.082,0]],'panel',true);
}

function coffinLimbs(emit, garment, trousers) {
    const shoulder = [[1,-.67],[.97,.49],[.61,.91],[-.38,1],[-.84,.70],[-1,.18],[-.87,-.81],[-.47,-1],[.55,-.95]];
    const joint = [[.94,-.48],[.99,.45],[.61,.93],[-.61,.93],[-.99,.45],[-.94,-.48],[-.63,-.97],[.63,-.97]];
    for (const sign of [-1,1]) {
        const side = sign > 0 ? 'L' : 'R';
        const armPlate = (shape,x,w,arc,angle,radius,bone,finish) => {
            const origin = [sign*x,1.432,.066];
            const shoulderPlate = bone === 'UpperArm';
            const samples = new Map();
            const arm = (u,v,d) => {
                const sweep = angle-v/radius;
                const ny = Math.cos(sweep), nz = Math.sin(sweep);
                if (!samples.has(v)) samples.set(v,createBindSurfaceSampler(garment,origin,[0,ny,nz],[1,0,0],.17));
                const hit = samples.get(v)(u,0);
                const cloth = hit ? (hit.point.y-origin[1])*ny+(hit.point.z-origin[2])*nz : 0;
                const taper = radius+sign*u*(shoulderPlate ? .21 : -.08);
                const r = Math.max(taper,cloth+(shoulderPlate ? .019 : .011))+d;
                return [origin[0]+u,origin[1]+r*ny,origin[2]+r*nz];
            };
            const outline = shape.map(([u,v]) => [sign*u*w,v*arc]);
            if (sign < 0) outline.reverse();
            weatheredSteelPlate(emit,outline,arm,bone+side,
                [[sign*.51*w,-.52*arc],[-sign*.45*w,.50*arc]],finish,true);
        };
        fittedWebbing(emit,(angle,u) => {
            const normal = [0,Math.cos(angle),Math.sin(angle)];
            const cast = createBindSurfaceSampler(garment,[sign*.381,1.432,.066],normal,[1,0,0],.13);
            return {hit:cast(u,0),normal};
        },.025,'mount');
        armPlate(shoulder,.234,.071,.106,.37,.079,'UpperArm','padding');
        armPlate(joint,.381,.042,.067,.08,.075,'LowerArm','panel');

        const center = [sign*.121,.533,.077];
        const samples = new Map();
        const knee = (u,v,d) => {
            const angle = sign*.16+u/.086;
            const nx = Math.sin(angle), nz = Math.cos(angle);
            if (!samples.has(u)) samples.set(u,createBindSurfaceSampler(trousers,center,[nx,0,nz],[nz,0,-nx],.13));
            const hit = samples.get(u)(0,v);
            const cloth = hit ? (hit.point.x-center[0])*nx+(hit.point.z-center[2])*nz : 0;
            const r = Math.max(.086+v*.055,cloth+.010)+d;
            return [center[0]+nx*r,center[1]+v,center[2]+nz*r];
        };
        const outline = joint.map(([u,v]) => [u*.069,v*.071]);
        legWebbing(emit,trousers,[center[0],.518,center[2]],.037,.080,'mount');
        weatheredSteelPlate(emit,outline,knee,'LowerLeg'+side,[[-.030,.035],[.030,.035],[0,-.045]],'panel',true);
    }
}

function scalesLimbGuards(emit, garment, trousers, sign) {
    const side = sign > 0 ? 'L' : 'R';
    fittedShoulder(emit,garment,sign,'scales');
    outerElbowGuard(emit,garment,sign);

    for (const [bone,y,angle,w,h,depth] of [
        ['UpperLeg',.744,.40,.071,.100,.016],
        ['LowerLeg',.523,.09,.062,.055,.012],
    ]) {
        const center = [sign*.121,y,.075];
        const thigh = bone === 'UpperLeg';
        const normal = [0,0,1];
        const cast = createBindSurfaceSampler(trousers,center,normal,[1,0,0]);
        const surface = thigh ? legSurface(trousers,center,sign*angle,.090)
            : (u,v) => {
                const hit = cast(u,v);
                if (!hit) return {hit,normal};
                const z = Math.max(hit.point.z+.007,.172-4.5*u*u-.40*v*v);
                return {hit,normal,point:[hit.point.x,hit.point.y,z]};
            };
        // У коленного сустава чашка и окантовка разделяют веса штанов.
        const attach = thigh ? rigidAttachment(emit,bone+side) : emit;
        const plate = roundedContour(w,h,thigh ? .24 : .39,.10);
        scalesPlate(attach,surface,plate,depth);
        const strapY = y - (thigh ? .035 : .014);
        legWebbing(emit,trousers,[center[0],strapY,center[2]],.028,.079);
        const fixture = legSurface(trousers,[center[0],strapY,center[2]],sign*1.12,.081);
        layerOnGarment(attach,fixture,'seal',roundedContour(.010,.015,.27),
            [[1,.005],[1,.010],[.81,.012],[.64,.006]],false);
        layerOnGarment(attach,fixture,'metal',roundedContour(.0027,.012,.27),[[1,.011],[.82,.014]]);
    }
}

function limbGuards(emit, armor, key, model, garment, bottom) {
    const trousers = model.getObjectByName('bottom_'+bottom)?.getObjectsByProperty('isSkinnedMesh',true) ?? [];
    for (const sign of [-1,1]) {
        if (key === 'scales') {
            scalesLimbGuards(emit,garment,trousers,sign);
            continue;
        }
        if (armor.forearm) {
            const weight = armor.forearm;
            const arm = garmentSurface(garment,[sign*.464,1.432,.081],.33);
            const outline = roundedContour(.052+weight*.008,.026+weight*.006,.51,.04).map(([x,y]) => [x,y*(1-sign*x*3.4)]);
            const band = arm(outline,[[1.04,-.001],[1.02,.005],[.95,.010]],false);
            if (band) emit('mount',band,null);
            const face = arm(outline,[[.95,.010],[.87,.018+weight*.003],[.70,.020+weight*.003],[.35,.020+weight*.003]]);
            if (face) emit('insert',face,null);
            if (weight >= 2) {
                const elbow = garmentSurface(garment,[sign*.371,1.432,.076],-.11);
                const cap = roundedContour(.034,.038,.52,.10);
                const catchPlate = elbow(cap,[[1,-.002],[1,.007],[.92,.018],[.80,.021],[.45,.021]]);
                if (catchPlate) emit('insert',catchPlate,null);
            }
        }
        if (armor.shoulder >= 2) {
            const arm = garmentSurface(garment,[sign*.332,1.431,.072],.37);
            const attach = rigidAttachment(emit,sign > 0 ? 'UpperArmL' : 'UpperArmR');
            const outline = roundedContour(.031,.053,.37,.08);
            const bicep = arm(outline,[[1,-.001],[1,.008],[.90,.013],[.76,.016],[.43,.016]]);
            if (bicep) attach('insert',bicep);
        }
        const guards = [
            [armor.thigh,.753,.053,.081],
            [armor.knees,.541,.058,.051],
            [armor.shins,.352,.050,.096],
        ];
        for (const [enabled,y,w,h] of guards) {
            if (!enabled) continue;
            const center = [sign*.124,y,.093];
            const normal = [0,0,1];
            const sample = createBindSurfaceSampler(trousers,center,normal,[1,0,0]);
            const surface = (x,v) => ({hit:sample(x,v),normal});
            const outline = roundedContour(w,h,hard ? .41 : .52,.12);
            const thickness = hard ? .025 : .017;
            layerOnGarment(emit,surface,'mount',outline,[[1.04,-.002],[1.02,.005],[.95,.010]],false);
            layerOnGarment(emit,surface,hard ? 'panel' : 'insert',outline,
                [[.95,.010],[.87,thickness],[.71,thickness+.002],[.40,thickness+.002],[.19,thickness+.002]]);
            if (y === .541 || hard) {
                const bandY = y + (y === .541 ? .022 : -.038);
                for (const edge of [-1,1]) {
                    const contour = roundedContour(.034,.007,.36);
                    const strap = (u,v) => {
                        const angle = edge*1.03+u/.058;
                        const normal = [Math.sin(angle),0,Math.cos(angle)];
                        const cast = createBindSurfaceSampler(trousers,[center[0],bandY+v,center[2]],normal,
                            [Math.cos(angle),0,-Math.sin(angle)],.095);
                        return {hit:cast(0,0),normal};
                    };
                    layerOnGarment(emit,strap,'dark',contour,[[1,-.001],[1,.004],[.88,.006],[.61,.006],[.25,.006]]);
                }
            }
        }
    }
}

function cupolaHelmet(emit) {
    const shellZ = .028;
    const rimHeight = front => 1.630+.080*Math.max(0,front)**2-.024*Math.max(0,-front)**2;
    const cap = [
        [0,.135,.123], [.014,.146,.131], [.040,.151,.132], [.069,.140,.123],
        [.096,.112,.102], [.118,.066,.064], [.122,.043,.042], [.126,0,0],
    ];
    const capPoint = ([rise,width,depth],u) => {
        const angle = u*2*Math.PI;
        const front = Math.cos(angle);
        const base = MathUtils.lerp(rimHeight(front),1.692,Math.min(1,rise/.118));
        return [width*Math.sin(angle),base+rise,shellZ+depth*front];
    };
    const liner = scaledSphere(0,1.635,.044,.109,.092,.100,24,14);
    const dome = fittedSurface(cap.length,40,(row,u) => capPoint(cap[row],u));
    // Затылочная кромка возвращается внутрь к подшлемнику, закрывая зазор снизу.
    const brim = [[-.015,.096,.075],[-.015,.127,.118],[-.008,.132,.119],[0,.135,.123]];
    const lip = fittedSurface(brim.length,40,(row,u) => capPoint(brim[row],u));
    // Заднюю кромку рамки держим внутри оболочки даже у скруглённых висков.
    const sampleShell = createBindSurfaceSampler([dome,lip,liner].map(geometry=>({geometry})),
        [0,1.701,.072],[0,0,1],[1,0,0]);

    const outline = roundedContour(.096,.052,.45,.10).map(([x,y]) => {
        const filterClearance = y < 0 ? .009*Math.exp(-(x*x)/.0016) : 0;
        return [x,y+filterClearance];
    });
    const glass = (x,y,depth) => [x,1.701+y,.177-2.54*x*x-.94*y*y+depth];
    const outerSeal = (x,y,depth) => {
        const point = glass(x,y,depth);
        if (depth === null) {
            point[2] = (sampleShell(x,y)?.point.z ?? point[2]-.020)-.005;
        }
        return point;
    };
    const housingEdge = [1.155,-.007], rimEdge = [1.115,.001], glassEdge = [1.015,0];
    emit('insert',curvedShell(outline,[[1.173,null],housingEdge],outerSeal,false),'Head');
    emit('seal',curvedShell(outline,[housingEdge,rimEdge],glass,false),'Head');
    emit('seal',liner,'Head');
    emit('insert',dome,'Head');
    emit('mount',lip,'Head');
    emit('panel',curvedShell(outline,[rimEdge,[1.083,.005],[1.044,.005],glassEdge],glass,false),'Head');
    emit('visor',curvedShell(outline,[glassEdge,[.78,0],[.56,0],[.34,0],[.15,0]],glass),'Head');

    const mask = roundedContour(.086,.057,.60,.21);
    const maskSurface = (x,y,depth) => [x,1.582+y,.158-4.3*x*x+depth];
    emit('seal',curvedShell(mask,[[1.12,-.055],[1.075,-.013],[.91,.016],[.59,.024]],maskSurface),'Head');
    emit('metal',new CylinderGeometry(.027,.033,.022,14).rotateX(Math.PI/2).translate(0,1.585,.185),'Head');
    emit('seal',new CylinderGeometry(.021,.024,.006,12).rotateX(Math.PI/2).translate(0,1.585,.198),'Head');
    for (const side of [-1,1]) {
        emit('seal',scaledSphere(side*.125,1.631,.037,.024,.033,.032,14,8),'Head');
        emit('insert',scaledSphere(side*.141,1.631,.037,.010,.023,.022,12,8),'Head');

        const maskPort = [side*.060,1.566,.181];
        const maskJoint = [side*.045,1.586,.165];
        const helmetPort = [side*.113,1.608,.111];
        const helmetJoint = [side*.100,1.628,.092];
        emit('metal',bridge(maskJoint,maskPort,.018),'Head');
        emit('metal',bridge(helmetJoint,helmetPort,.021),'Head');
        airHose(emit,[maskPort,[side*.070,1.539,.190],[side*.097,1.535,.164],
            [side*.119,1.558,.134],helmetPort],.011,'Head');
    }
}

// Подъём и радиусы рядов, размеры и скругление проёма для каждого шлема.
const helmetShapes = {
    hood: {rim:1.568, width:.131, depth:.127, lens:[.038,.034,.88], lensY:1.676},
    exo: {rim:1.605, width:.150, depth:.135, rise:.188, lens:[.107,.022,.39], lensY:1.684},
};

function bindHoodRows(geometry, skeleton, weightsByRow, columns) {
    const head = skeleton.bones.findIndex(bone => bone.name === 'Head');
    const chest = skeleton.bones.findIndex(bone => bone.name === 'Chest');
    const joints = [], weights = [];
    for (const headWeight of weightsByRow) {
        for (let i=0;i<=columns;i++) {
            joints.push(head,chest,0,0);
            weights.push(headWeight,1-headWeight,0,0);
        }
    }
    geometry.setAttribute('skinIndex',new Uint16BufferAttribute(joints,4));
    geometry.setAttribute('skinWeight',new Float32BufferAttribute(weights,4));
}

function fieldCupolaHelmet(emit, model) {
    const bone = 'Head';
    const sections = [
        [1.482,.120,.099,.093,0], [1.505,.103,.084,.084,0], [1.524,.082,.073,.074,.18],
        [1.545,.080,.075,.082,.45], [1.563,.091,.086,.094,.80], [1.581,.111,.099,.114,1],
        [1.608,.125,.113,.128,1], [1.647,.132,.121,.133,1], [1.692,.134,.121,.136,1],
        [1.730,.130,.116,.130,1], [1.766,.119,.106,.114,1], [1.795,.091,.081,.087,1],
        [1.814,.048,.046,.050,1], [1.823,0,0,0,1],
    ];
    const point = (row,angle,offset = 0) => {
        const [y,width,back,front] = sections[row];
        const cosine = Math.cos(angle), sine = Math.sin(angle);
        const tuck = .0028*Math.cos(angle*6+row*.51)*Math.sin(row*Math.PI/(sections.length-1));
        return [sine*(width+tuck+offset),y,.038+cosine*((cosine > 0 ? front : back)+tuck+offset)];
    };
    const skeleton = model.getObjectByName('base').skeleton;
    const hood = fittedSurface(sections.length,36,(row,u) => point(row,u*2*Math.PI));
    bindHoodRows(hood,skeleton,sections.map(row => row[4]),36);
    emit('cloth',hood,null);
    const seal = fittedSurface(3,36,(row,u) => point(row+2,u*2*Math.PI,.002));
    bindHoodRows(seal,skeleton,sections.slice(2,5).map(row => row[4]),36);
    emit('seal',seal,null);
    for (const sign of [-1,1]) {
        emit('dark',fittedSurface(8,2,(row,u) => point(row+5,sign*(1.91+(u-.5)*.044),.0016)),bone);
    }

    const mask = (u,v,d) => [u,1.613+v,.191-3.9*u*u-1.4*v*v+d];
    const apron = roundedContour(.105,.048,.52,.17);
    emit('seal',curvedShell(apron,[[1.04,-.031],[1,-.006],[.95,.002],[.76,.008],[.32,.008]],mask),bone);

    const opening = roundedContour(.112,.060,.55,.10).map(([u,v]) => [u,v+.012*(u/.112)**2]);
    const normal = [0,0,1];
    const cast = createBindSurfaceSampler([{geometry:hood}],[0,1.690,.038],normal,[1,0,0]);
    const face = (u,v) => ({hit:cast(u,v),normal});
    // Край обоймы утоплен в капюшон по всему контуру, включая верхние углы.
    layerOnGarment(emit,face,'dark',opening,[[1.06,-.007],[1.045,.002],[1.015,.008]],false);
    layerOnGarment(emit,face,'seal',opening,[[1.015,.008],[.987,.012],[.947,.009]],false);
    layerOnGarment(emit,face,'visor',opening,[[.947,.009],[.80,.013],[.61,.015],[.41,.016],[.19,.016]]);

    const mouth = [0,1.603,.205];
    emit('seal',new CylinderGeometry(.027,.031,.032,18).rotateX(Math.PI/2).translate(...mouth),bone);
    emit('metal',new TorusGeometry(.022,.0028,5,18).translate(mouth[0],mouth[1],.221),bone);
    for (let row=-2;row<=2;row++) {
        const y = row*.0065;
        emit('metal',new BoxGeometry(1.8*Math.sqrt(.019**2-y*y),.0026,.0025)
            .translate(mouth[0],mouth[1]+y,.221),bone);
    }
    for (const sign of [-1,1]) {
        const side = [sign*.126,1.625,.067];
        emit('seal',new CylinderGeometry(.022,.025,.017,14).rotateZ(Math.PI/2).translate(...side),bone);
        emit('metal',new TorusGeometry(.016,.0026,5,14).rotateY(Math.PI/2)
            .translate(sign*.135,side[1],side[2]),bone);
        airHose(emit,[[sign*.027,1.59,.206],[sign*.055,1.577,.182],[sign*.092,1.577,.149],
            [sign*.117,1.594,.115],[sign*.130,1.608,.078]],.007,bone);
    }
}

function coffinHelmet(emit, model) {
    const bone = 'Head';
    const shells = [
        [1.477,.119,.101,.098,0], [1.510,.106,.092,.095,0], [1.530,.092,.077,.089,.14],
        [1.550,.092,.079,.092,.47], [1.572,.102,.094,.105,.83], [1.594,.116,.104,.124,1],
        [1.612,.135,.117,.138,1], [1.641,.148,.130,.149,1], [1.688,.149,.133,.153,1],
        [1.730,.140,.124,.144,1], [1.771,.123,.106,.123,1], [1.801,.089,.080,.088,1],
        [1.820,.043,.048,.045,1], [1.827,0,0,0,1],
    ];
    const point = (row,angle,offset = 0) => {
        const [y,width,back,front] = shells[row];
        const cosine = Math.cos(angle);
        return [(width+offset)*Math.sin(angle),y,.038+cosine*((cosine > 0 ? front : back)+offset)];
    };
    const neck = fittedSurface(7,36,(row,u) => point(row,u*2*Math.PI));
    const skeleton = model.getObjectByName('base').skeleton;
    bindHoodRows(neck,skeleton,shells.slice(0,7).map(row => row[4]),36);
    emit('seal',neck,null);
    const dome = fittedSurface(8,36,(row,u) => point(row+6,u*2*Math.PI));
    emit('panel',dome,bone);
    emit('insert',fittedSurface(3,36,(row,u) => point(row+5,u*2*Math.PI,[.001,.005,.002][row])),bone);
    for (const sign of [-1,1]) {
        // Два продольных стыка корпуса идут от рамки до нижней кромки затылка.
        emit('insert',fittedSurface(3,22,(row,u) => {
            const t = Math.PI*u, x = sign*(.059-.012*Math.sin(t))+(row-1)*.002;
            const normal = [0,Math.sin(t),Math.cos(t)];
            const cast = createBindSurfaceSampler([{geometry:dome}],[x,1.650,.038],normal,[1,0,0],.25);
            const hit = cast(0,0);
            return [x,hit.point.y+normal[1]*.003,hit.point.z+normal[2]*.003];
        }),bone);
    }

    const visor = roundedContour(.117,.060,.39,.10).map(([u,v]) => [u,v+.012*Math.max(0,1-(u/.039)**2)*(v<0)]);
    const normal = [0,0,1];
    const cast = createBindSurfaceSampler([{geometry:dome},{geometry:neck}],[0,1.692,.038],normal,[1,0,0]);
    const optical = (u,v,d) => [u,1.692+v,cast(u,v).point.z+d];
    emit('seal',curvedShell(visor,[[1.05,-.006],[1.05,.004],[1.015,.012]],optical,false),bone);
    emit('panel',curvedShell(visor,[[1.015,.012],[.985,.018],[.934,.018]],optical,false),bone);
    emit('insert',curvedShell(visor,[[.934,.018],[.912,.015],[.895,.014]],optical,false),bone);
    emit('visor',curvedShell(visor,[[.895,.014],[.72,.018],[.53,.019],[.34,.020],[.16,.020]],optical),bone);

    const mask = (u,v,d) => [u,1.604+v,.185-3.70*u*u-1.74*v*v+d];
    emit('seal',curvedShell(roundedContour(.106,.041,.46,.18),[[1.06,-.037],[1,-.004],[.94,.007],[.73,.012],[.33,.012]],mask),bone);
    const filterY = 1.599, filterZ = .217;
    emit('insert',new CylinderGeometry(.034,.037,.034,20).rotateX(Math.PI/2).translate(0,filterY,filterZ),bone);
    emit('seal',new CylinderGeometry(.025,.026,.006,20).rotateX(Math.PI/2).translate(0,filterY,filterZ+.017),bone);
    emit('metal',new TorusGeometry(.030,.0034,5,20).translate(0,filterY,filterZ+.018),bone);
    for (let i=-2;i<=2;i++) {
        const y = i*.007;
        emit('metal',new BoxGeometry(1.85*Math.sqrt(.022**2-y*y),.0019,.0026).translate(0,filterY+y,filterZ+.021),bone);
    }
    for (const sign of [-1,1]) {
        const ear = [sign*.148,1.655,.039];
        const cup = roundedContour(.042,.057,.73,.09);
        const cap = (u,v,d) => [ear[0]+sign*(d-1.65*u*u-1.02*v*v),ear[1]+v,ear[2]-sign*u];
        emit('seal',curvedShell(cup,[[1.04,-.021],[1.04,.004],[1,.012]],cap,false),bone);
        emit('panel',curvedShell(cup,[[1,.012],[.91,.020],[.78,.024],[.65,.024]],cap,false),bone);
        emit('insert',curvedShell(cup,[[.65,.024],[.56,.028],[.28,.028]],cap),bone);
        for (const h of [-.016,0,.016]) {
            const vent = (u,v,d) => cap(u,v+h,d+.028);
            emit('seal',curvedShell(roundedContour(.009,.0017,.29),[[1,.001],[.83,.002]],vent),bone);
        }
        const maskPort = [sign*.062,1.593,.207];
        const helmetPort = [sign*.139,1.611,.065];
        emit('metal',bridge([sign*.052,1.600,.195],maskPort,.018),bone);
        emit('metal',bridge([sign*.149,1.626,.058],helmetPort,.017),bone);
        airHose(emit,[maskPort,[sign*.092,1.570,.202],[sign*.130,1.556,.170],
            [sign*.152,1.566,.121],[sign*.150,1.589,.081],helmetPort],.012,bone);
    }
}

function chemicalHood(emit, model) {
    // Каждый ряд задаёт поперечник ткани. Первые ряды вшиты под плечи,
    // а края открытых рядов образуют общий шов капюшона и маски.
    const panels = [
        [1.486,.125,.096,.089,0,0,0], [1.507,.101,.087,.083,0,.06,.002],
        [1.529,.086,.081,.077,0,.22,.003], [1.550,.092,.079,.095,0,.64,.003],
        [1.566,.104,.103,.128,.58,.95,.004], [1.595,.122,.117,.140,.76,1,.004],
        [1.629,.132,.133,.143,.86,1,.006], [1.663,.133,.138,.147,.91,1,.005],
        [1.698,.128,.135,.151,.86,1,.005], [1.730,.123,.124,.146,.69,1,.005],
        [1.752,.116,.112,.139,.38,1,.004], [1.759,.111,.107,.132,0,1,.004],
        [1.785,.096,.094,.098,0,1,.005], [1.809,.072,.071,.079,0,1,.004],
        [1.827,.039,.045,.044,0,1,.002], [1.837,0,0,0,0,1,0],
    ];
    const point = (row, angle, offset = 0) => {
        const [y,width,back,front,,,fold] = panels[row];
        const nx = Math.sin(angle), nz = Math.cos(angle);
        const wrinkle = fold*(.72*Math.cos(4*angle-row*.64)+.28*Math.sin(7*angle+row*.31));
        return [nx*(width+wrinkle+offset),y,.041+nz*((nz > 0 ? front : back)+wrinkle+offset)];
    };
    const skeleton = model.getObjectByName('base').skeleton;
    const head = skeleton.bones.findIndex(bone=>bone.name === 'Head');
    const chest = skeleton.bones.findIndex(bone=>bone.name === 'Chest');
    const layer = (finish, first, rows, columns, sample) => {
        const geometry = fittedSurface(rows,columns,(row,u)=>sample(first+row,u));
        const joints = [], weights = [];
        for (let row=first;row<first+rows;row++) {
            const influence = panels[row][5];
            for (let col=0;col<=columns;col++) {
                joints.push(head,chest,0,0);
                weights.push(influence,1-influence,0,0);
            }
        }
        geometry.setAttribute('skinIndex',new Uint16BufferAttribute(joints,4));
        geometry.setAttribute('skinWeight',new Float32BufferAttribute(weights,4));
        emit(finish,geometry,null);
    };
    layer('cloth',0,panels.length,36,(row,u) => {
        const opening = panels[row][4];
        return point(row,MathUtils.lerp(opening,2*Math.PI-opening,u));
    });
    layer('seal',3,9,24,(row,u) => {
        const opening = panels[row][4];
        const left = point(row,-opening), right = point(row,opening);
        const x = MathUtils.lerp(left[0],right[0],u);
        const y = left[1];
        const bulge = Math.sin(Math.PI*u)**.62*MathUtils.smoothstep(opening,0,.52);
        const nose = .019*MathUtils.smoothstep(y,1.590,1.626)*(1-MathUtils.smoothstep(y,1.641,1.659));
        const center = .154+.011*(1-MathUtils.smoothstep(y,1.630,1.664))+nose;
        return [x,y,MathUtils.lerp(MathUtils.lerp(left[2],right[2],u),center-1.35*x*x,bulge)];
    });
    for (const sign of [-1,1]) {
        layer('panel',3,9,2,(row,u)=>point(row,sign*(panels[row][4]+.056*u),.0018));
        layer('panel',5,10,2,(row,u)=>point(row,sign*(1.56+(u-.5)*.055),.0016));
    }
}

function helmetNeck({rim,width,depth,frontClearance = 0}, emit, model) {
    const columns = 32;
    const coverage = [
        [1.493,.112,.095,.041,0,0], [1.511,.108,.093,.041,0,0],
        [1.528,.090,.080,.042,.16,.002], [1.543,.084,.075,.042,.42,.005],
        [1.566,.090,.080,.041,.70,.010],
        [rim-.016,width*.76,depth*.77,.039,1,.014],
        [rim+.004,width*.84,depth*.84,.039,1,.018],
    ];
    const geometry = fittedSurface(coverage.length,columns,(row,u) => {
        const [y,rx,rz,centerZ,,lift] = coverage[row];
        const angle = u*2*Math.PI;
        const front = Math.cos(angle);
        return [rx*Math.sin(angle),y+lift*Math.max(0,front),
            centerZ+rz*front+frontClearance*Math.max(0,front)**2];
    });
    const skeleton = model.getObjectByName('base').skeleton;
    bindHoodRows(geometry,skeleton,coverage.map(row => row[4]),columns);
    emit('seal',geometry,null);
}

function shell(helmet, emit, model) {
    if (helmet === 'rectangle') {
        cupolaHelmet(emit);
        helmetNeck({rim:1.612,width:.145,depth:.134,frontClearance:.025},emit,model);
        return;
    }
    if (helmet === 'bubble') { fieldCupolaHelmet(emit,model); return; }
    if (helmet === 'reinforced') { coffinHelmet(emit,model); return; }
    const {rim,width,depth,rise,lens,lensY} = helmetShapes[helmet];
    const hood = helmet === 'hood', exo = helmet === 'exo';
    const bone = 'Head', centerZ = .039;
    if (hood) chemicalHood(emit,model);
    else {
        const rows = [[0,.88],[.07,.97],[.22,1],[.46,.99],[.69,.86],[.85,.63],[.97,.34],[1,0]];
        const dome = fittedSurface(rows.length,32,(row,u) => {
            const [height,radius] = rows[row];
            const angle = u*2*Math.PI;
            const front = Math.cos(angle);
            const lift = (1-height)*Math.max(0,front)*.018;
            return [width*radius*Math.sin(angle),rim+rise*height+lift,centerZ+depth*radius*front];
        });
        if (exo) mapSteelTile(dome,11,[0,8,0,8]);
        emit('panel',dome,bone);
        const trim = fittedSurface(3,32,(row,u) => {
            const angle = u*2*Math.PI;
            const radius = [.73,.89,.89][row];
            return [width*radius*Math.sin(angle),rim+Math.max(0,Math.cos(angle))*.018+(row-2)*.006,
                centerZ+depth*radius*Math.cos(angle)];
        });
        emit('mount',trim,bone);
        emit('seal',scaledSphere(0,rim+.014,.043,width*.78,.052,depth*.76,20,10),bone);
    }
    if (!hood) {
        const apron = roundedContour(exo ? .112 : .117,exo ? .063 : .072,.48,.16);
        const apronSurface = (x,y,offset) => [x,1.601+y,(exo ? .145 : .169)-4.4*x*x-1.1*y*y+offset];
        emit('seal',curvedShell(apron,[[1.15,-.035],[1.04,-.004],[.91,.012],[.58,.018],[.22,.018]],apronSurface),bone);
        helmetNeck(helmetShapes[helmet],emit,model);
    }

    for (const x of hood ? [-.049,.049] : [0]) {
        const outline = roundedContour(...lens,hood ? 0 : exo ? .18 : .09);
        const glass = (u,v,offset) => [u+x,lensY+v,.185-
            5.0*(x+u)**2-.6*v*v+offset];
        emit(hood || exo ? 'seal' : 'mount',curvedShell(outline,
            [[1.19,exo ? -.046 : -.024],[1.14,-.006],[1.10,.002]],glass,false),bone);
        emit('metal',curvedShell(outline,[[1.10,.002],[1.045,.003],[1,0]],glass,false),bone);
        emit('visor',curvedShell(outline,[[1,0],[.76,.003],[.50,.005],[.22,.006]],glass),bone);
    }
    if (!hood) {
        for (const sign of [-1,1]) {
            if (exo) {
                const cover = roundedContour(.045,.062,.39,.04);
                const back = (u,v,d) => [sign*(.150+d-2.1*u*u-.68*v*v),1.643+v,.038-sign*u];
                emit('seal',curvedShell(cover,[[1.04,-.017],[1.03,.003],[.96,.009]],back,false),bone);
                const plate = curvedShell(cover,[[.96,.009],[.92,.015],[.86,.019],[.56,.019],[.22,.019]],back);
                mapSteelTile(plate,sign > 0 ? 9 : 6,[-2,2,-3,3]);
                emit('panel',plate,bone);
                exoServo(emit,[sign*.144,1.638,.036],[sign,0,0],.023,bone);
                continue;
            }
            const ear = [sign*.131,1.635,.035];
            const shield = roundedContour(exo ? .051 : .047,exo ? .065 : .060,.42,.10);
            const flank = (u,v,offset) => [sign*(.121+offset-1.8*u*u),ear[1]+v,ear[2]-sign*u];
            emit('seal',curvedShell(shield,[[1.08,-.021],[1.04,.004],[.95,.010],[.66,.012],[.31,.012]],flank),bone);
            const pivot = new CylinderGeometry(.023,.024,.009,12).rotateZ(Math.PI/2).translate(ear[0]+sign*.008,ear[1]+.013,ear[2]);
            emit('metal',pivot,bone);
        }
    }
    if (exo) {
        const chin = [[.128,-.009],[.119,.056],[.066,.052],[0,.043],[-.066,.052],[-.119,.056],
            [-.128,-.009],[-.092,-.044],[-.051,-.065],[.051,-.065],[.092,-.044]];
        const jaw = (x,y,d) => [x,1.612+y,.185-5.1*x*x-.39*Math.max(0,-y)+d];
        weatheredSteelPlate(emit,chin,jaw,bone,[[-.086,.028],[.086,.028],[-.058,-.037],[.058,-.037]],'panel',true);
        for (const sign of [-1,1]) {
            const joint = (x,y,d) => jaw(sign*.033+x-sign*y*.22,y-.010,d);
            emit('seal',curvedShell(roundedContour(.0018,.036,.36),
                [[1,.015],[.94,.0165],[.61,.017]],joint),bone);
        }
        emit('seal',new CylinderGeometry(.014,.018,.012,12).rotateX(Math.PI/2).translate(0,1.562,.171),bone);
    } else {
        const filter = hood ? .030 : .035;
        emit('seal',new CylinderGeometry(filter,filter*1.15,hood ? .043 : .026,16).rotateX(Math.PI/2)
            .translate(0,1.592,hood ? .181 : .189),bone);
        emit('metal',new TorusGeometry(filter*.84,.003,6,16).translate(0,1.592,hood ? .204 : .202),bone);
        for (let row = -2; row <= 2; row++) {
            emit(hood ? 'metal' : 'mount',new BoxGeometry(filter*1.42,.0028,.005).translate(0,1.592+row*.007,.202),bone);
        }
        if (!hood) {
            for (const sign of [-1,1]) {
                const inlet = [sign*.084,1.603,.134];
                emit('metal',bridge([sign*.052,1.586,.177],[sign*.064,1.581,.173],.013),bone);
                emit('seal',scaledSphere(...inlet,.018,.019,.016,12,7),bone);
                airHose(emit,[[sign*.062,1.581,.173],[sign*.079,1.556,.163],
                    [sign*.109,1.567,.114],[sign*.109,1.587,.104],inlet],.009,bone);
            }
        }
    }
}

function suitZipperSlider(emit, garment) {
    const body = createHorizontalBindSurfaceSampler(garment);
    const front = (x,y) => ({hit:body(x,y,.047,0,1),normal:[0,0,1]});
    layerOnGarment(emit,(x,y) => front(x,y+1.492),'metal',roundedContour(.0057,.010,.34),
        [[1,.0035],[1,.007],[.70,.0075]]);
}

function addSuitStitching(shader, suitModel = 'chemical') {
    const fieldCupola = suitModel === 'cupola';
    const coffin = suitModel === 'coffin';
    const traveler = suitModel === 'traveler';
    const scales = suitModel === 'scales';
    const fieldArmor = ['suit','falcon','raider','scales'].includes(suitModel);
    // Швы и тесьма молнии следуют за вершинами ткани при сгибе позвоночника.
    shader.vertexShader = 'varying vec3 vChemicalFabric;\n'+shader.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\n vChemicalFabric = position;');
    shader.fragmentShader = `
        varying vec3 vChemicalFabric;
        float chemicalEdge(float distance, float width) {
            float soft = max(fwidth(distance) * .72, .0006);
            return 1.0-smoothstep(width-soft,width+soft,distance);
        }
    `+shader.fragmentShader.replace('#include <color_fragment>',`#include <color_fragment>
        vec3 suit = vChemicalFabric;
        float across = abs(suit.x);
        float front = smoothstep(.075,.124,suit.z);
        float closure = ${traveler ? 'smoothstep(.915,.936,suit.y)' : suitModel !== 'chemical'
            ? 'smoothstep(1.006,1.031,suit.y)' : 'smoothstep(.900,.927,suit.y)'}
            *(1.0-smoothstep(1.503,1.522,suit.y))*front;
        float zipX = ${suitModel !== 'chemical' ? 'across' : 'abs(suit.x + .020*(1.0-smoothstep(.915,1.066,suit.y)))'};
        float zipFlap = chemicalEdge(zipX,${traveler ? '.015' : '.022'})*.19;
        float zipTape = chemicalEdge(zipX,.007)*.46;
        float teeth = .09*(.5+.5*cos(suit.y*1500.0))*(1.0-smoothstep(.002,.005,fwidth(suit.y)));
        zipTape += chemicalEdge(zipX,.004)*teeth;
        float waistY = 1.015-.020*(suit.z-.047);
        float waist = ${traveler ? '0.0' : 'chemicalEdge(abs(suit.y-waistY),.012)*.16'};
        float waistSeam = ${traveler ? '0.0' : 'chemicalEdge(abs(abs(suit.y-waistY)-.010),.0013)*.23'};
        float shoulder = clamp((across-.059)/.150,0.0,1.0);
        float shoulderY = 1.504-.071*shoulder-.032*shoulder*shoulder;
        float yoke = chemicalEdge(abs(suit.y-shoulderY),.0032)
            * smoothstep(.052,.068,across)*(1.0-smoothstep(.202,.224,across))*.32;
        float sleeve = smoothstep(.284,.312,across)*(1.0-smoothstep(.532,.554,across));
        float sleeveSeam = chemicalEdge(abs(suit.y-1.447+.034*(across-.32)),.0028)
            * sleeve*smoothstep(.107,.135,suit.z)*.31;
        float cuff = smoothstep(.530,.539,across)*.23;
        float hem = chemicalEdge(abs(suit.y-.212),.0024)*(1.0-smoothstep(.202,.219,across))*.20;
        float legSide = smoothstep(.151,.177,across)*(1.0-smoothstep(.055,.079,abs(suit.z-.071)));
        float legSeam = chemicalEdge(abs(suit.z-.081+.018*(suit.y-.47)),.0027)
            * legSide*smoothstep(.217,.259,suit.y)*(1.0-smoothstep(.814,.880,suit.y))*.29;
        diffuseColor.rgb *= (1.0-closure*(zipFlap+zipTape))*(1.0-waist-waistSeam-yoke-sleeveSeam-cuff-hem-legSeam);
        ${fieldArmor ? `
        float yokeShape = suit.y-shoulderY;
        float yokePanel = smoothstep(-.003,.002,yokeShape)*smoothstep(.050,.076,across)
            *(1.0-smoothstep(.204,.248,across));
        float yokeThread = chemicalEdge(abs(yokeShape-.006),.0011)*smoothstep(.071,.086,across)
            *(1.0-smoothstep(.193,.221,across));
        float cuffEdge = chemicalEdge(abs(across-.519),.0017)*smoothstep(1.350,1.390,suit.y);
        diffuseColor.rgb *= 1.0-.16*yokePanel+.10*yokeThread-.19*cuffEdge;
        ` : ''}
        ${suitModel === 'falcon' ? `
        float shinPanel = chemicalEdge(abs(across-.122),.054)*smoothstep(.090,.121,suit.z)
            *smoothstep(.218,.249,suit.y)*(1.0-smoothstep(.441,.490,suit.y));
        float trouserCrease = sin(suit.y*119.0+across*58.0+.9*sin(suit.z*53.0));
        float kneeCreases = .04*trouserCrease*smoothstep(.251,.337,suit.y)
            *(1.0-smoothstep(.651,.723,suit.y))*smoothstep(.069,.123,suit.z);
        float elbowCreases = .032*sin(across*166.0+(suit.y-1.432)*37.0)
            *smoothstep(.293,.336,across)*(1.0-smoothstep(.381,.435,across));
        diffuseColor.rgb *= 1.0-.14*shinPanel+kneeCreases+elbowCreases;
        ` : ''}
        ${scales ? `
        float cuffBand = smoothstep(.508,.514,across)*(1.0-smoothstep(.549,.557,across));
        float cuffThread = chemicalEdge(abs(across-.518),.0015)+chemicalEdge(abs(across-.545),.0015);
        float armFolds = .042*sin(across*180.0+(suit.y-1.43)*64.0)
            *smoothstep(.333,.369,across)*(1.0-smoothstep(.431,.480,across));
        float kneeFolds = .055*cos(suit.y*132.0+across*66.0)
            *smoothstep(.440,.478,suit.y)*(1.0-smoothstep(.604,.655,suit.y));
        float gusset = smoothstep(.167,.176,across)*(1.0-smoothstep(.066,.105,abs(suit.z-.055)))
            *smoothstep(.224,.247,suit.y)*(1.0-smoothstep(.814,.858,suit.y));
        diffuseColor.rgb *= 1.0-.16*cuffBand+.08*cuffThread+armFolds+kneeFolds-.11*gusset;
        ` : ''}
        ${traveler ? `
        float wristTab = (smoothstep(.514,.521,across)-smoothstep(.539,.545,across))*.24;
        float wristThread = chemicalEdge(abs(across-.518),.0014)*.15;
        float sideSeam = chemicalEdge(abs(suit.z-.046-.069*(suit.y-1.21)),.0018)
            *smoothstep(.151,.180,across)*smoothstep(.920,.940,suit.y)*(1.0-smoothstep(1.262,1.286,suit.y));
        diffuseColor.rgb *= 1.0-wristTab-wristThread-.25*sideSeam;
        ` : ''}
        ${coffin ? `
        float gaiter = (1.0-smoothstep(.252,.261,suit.y))*.34;
        float wrist = smoothstep(.518,.527,across)*.28;
        float cuffStitch = chemicalEdge(abs(across-.539),.0028)*.16;
        diffuseColor.rgb *= 1.0-gaiter-wrist-cuffStitch;
        ` : ''}
        ${fieldCupola ? `
        // Пришитые усиления задаются на ткани и сгибаются вместе с коленями.
        float kneeAngle = atan(across-.121,max(.001,suit.z-.075));
        vec2 knee = abs(vec2(kneeAngle/.80,(suit.y-.545)/.066));
        float bound = pow(pow(knee.x,3.4)+pow(knee.y,3.4),1.0/3.4);
        float kneeFront = smoothstep(.082,.102,suit.z);
        float reinforcement = (1.0-smoothstep(.96,1.01,bound))*kneeFront;
        float stitching = chemicalEdge(abs(bound-.88),.026)*kneeFront;
        diffuseColor.rgb *= mix(vec3(1.0),vec3(.48,.57,.44),reinforcement)*(1.0-.18*stitching);
        ` : ''}
    `);
}

function shapeSuitFabric(geometry, trousers, fieldCupola) {
    const positions = geometry.getAttribute('position');
    const paint = geometry.getAttribute('color');
    for (let i=0;i<positions.count;i++) {
        let x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i);
        const across = Math.abs(x), sign = Math.sign(x);
        let crease = 0, cuff = 0;
        if (trousers) {
            const leg = 1-MathUtils.smoothstep(y,.805,.880);
            const clearBoot = MathUtils.smoothstep(y,.215,.298);
            const centerX = sign*.120, centerZ = .073;
            const angle = Math.atan2(x-centerX,z-centerZ);
            const knee = MathUtils.smoothstep(y,.36,.48)*(1-MathUtils.smoothstep(y,.60,.73))*(fieldCupola ? .42 : 1);
            crease = knee*(.70*Math.sin(64*y+2.6*Math.sin(angle)+sign*.8)
                + .30*Math.cos(4*angle+25*y));
            const width = 1+leg*clearBoot*(-.081+.10*crease);
            const waist = MathUtils.smoothstep(y,.940,.994);
            x = (centerX+(x-centerX)*width)*(1-.058*waist);
            z = .050+(centerZ+(z-centerZ)*width-.050)*(1-.055*waist);
            y += .014*knee*leg*Math.sin(3*angle+5*y+sign*.9) + .018*MathUtils.smoothstep(y,.990,1.025);
            cuff = .70*(1-MathUtils.smoothstep(y,.188,.245));
        } else {
            const sleeve = MathUtils.smoothstep(across,.246,.319);
            const angle = Math.atan2(y-1.431,z-.073);
            const elbow = MathUtils.smoothstep(across,.285,.333)*(1-MathUtils.smoothstep(across,.441,.508));
            const wrist = MathUtils.smoothstep(across,.481,.542);
            crease = elbow*(.67*Math.sin(151*across+1.8*Math.sin(angle)+sign*.93)
                +.33*Math.cos(5*angle-39*across));
            const width = 1+sleeve*(-.054-.050*wrist+.13*crease);
            const waist = 1-MathUtils.smoothstep(y,.985,1.138);
            x *= 1-.092*waist;
            y = 1.431+(y-1.431)*width + (fieldCupola ? .018 : .036)*waist;
            z = .073+(z-.073)*width;
            z = .050+(z-.050)*(1-.162*waist);
            x += sign*.008*elbow*Math.cos(angle*2+.96*sign);
            cuff = MathUtils.smoothstep(across,.527,.560);
        }
        positions.setXYZ(i,x,y,z);
        const wear = Math.sin(x*26+y*16)*Math.cos(z*27-y*11);
        const shade = MathUtils.clamp(.92+.048*wear+.10*crease-.18*cuff,.65,1);
        paint.setXYZ(i,shade,shade,shade);
    }
    refreshFabricNormals(geometry);
}

function shapeTravelerJacket(geometry,skeleton) {
    const positions = geometry.getAttribute('position');
    const paint = geometry.getAttribute('color');
    const joints = geometry.getAttribute('skinIndex');
    const weights = geometry.getAttribute('skinWeight');
    const abdomen = skeleton.bones.findIndex(bone => bone.name === 'Abdomen');
    const chest = skeleton.bones.findIndex(bone => bone.name === 'Chest');
    for (let i=0;i<positions.count;i++) {
        const x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i);
        const across = Math.abs(x);
        const sleeve = MathUtils.smoothstep(across,.288,.387)*(1-MathUtils.smoothstep(across,.492,.551));
        const taper = 1-MathUtils.smoothstep(y,.930,1.118);
        const hem = 1-MathUtils.smoothstep(y,.877,.997);
        const quarter = Math.atan2(y-1.431,z-.071);
        const ripple = Math.sin((across-.35)*67+1.6*Math.sin(quarter))*sleeve;
        const radius = 1-.096*sleeve+.029*ripple;
        // Сзади подол перекрывает пояс брюк при сгибе в тазу.
        const rear = 1-MathUtils.smoothstep(z,-.020,.068);
        const seat = rear*(1-MathUtils.smoothstep(y,.931,1.057));
        const flank = .013*MathUtils.smoothstep(across,.141,.221)*(1-MathUtils.smoothstep(y,1.011,1.084));
        positions.setXYZ(i,x*(1-taper*(.085-.045*rear))+Math.sign(x)*flank,1.431+(y-1.431)*radius+(.049-.019*rear)*hem,
            .047+(.024+(z-.071)*radius)*(1-.047*taper)-.029*seat);
        const wear = Math.sin(x*27+y*15)*Math.cos(z*24-y*13);
        const shade = .94+.038*wear+.033*ripple-.05*hem;
        paint.setXYZ(i,shade,shade,shade);

        // Под жёсткими вставками ткань плотнее следует за грудью. Сгиб остаётся ниже пластин.
        const support = .88*MathUtils.smoothstep(y,1.121,1.349)*(1-MathUtils.smoothstep(across,.151,.229));
        if (!support) continue;
        let lower = -1, upper = -1;
        for (let j=0;j<4;j++) {
            if (joints.getComponent(i,j) === abdomen) lower = j;
            if (joints.getComponent(i,j) === chest) upper = j;
        }
        if (lower < 0 || upper < 0) continue;
        const moved = weights.getComponent(i,lower)*support;
        weights.setComponent(i,lower,weights.getComponent(i,lower)-moved);
        weights.setComponent(i,upper,weights.getComponent(i,upper)+moved);
    }
    refreshFabricNormals(geometry);
}

function fitJacketHem(geometry, skeleton, fittedTraveler) {
    const position = geometry.getAttribute('position');
    const joints = geometry.getAttribute('skinIndex');
    const weights = geometry.getAttribute('skinWeight');
    const body = skeleton.bones.findIndex(bone => bone.name === 'Body');
    if (body < 0) return;
    for (let i=0;i<position.count;i++) {
        const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
        const hem = 1-MathUtils.smoothstep(y,.958,1.095);
        const beltSupport = MathUtils.smoothstep(y,.913,.969)*(1-MathUtils.smoothstep(y,1.122,1.208));
        if (!hem && !beltSupport) continue;
        const rear = 1-MathUtils.smoothstep(z,-.027,.068);
        const allowance = hem*(.013+.013*rear);
        const radius = Math.hypot(x,z-.047);
        if (radius > .0001) position.setXYZ(i,x*(1+allowance/radius),
            y+(fittedTraveler ? .012 : .042)*hem*rear,z+(z-.047)*allowance/radius);
        const blend = Math.max(beltSupport,hem*(.88*rear+.50*(1-rear)));
        // Совмещаем опору подола с поясом брюк. Спереди остаётся запас на подъём бедра.
        blendFabricJoint(joints,weights,i,body,blend);
    }
    refreshFabricNormals(geometry);
}

function blendFabricJoint(joints,weights,vertex,bone,blend) {
    const total = new Map([[bone,blend]]);
    for (let j=0;j<4;j++) {
        const joint = joints.getComponent(vertex,j);
        total.set(joint,(total.get(joint) ?? 0)+weights.getComponent(vertex,j)*(1-blend));
    }
    const selected = [...total].sort((a,b)=>b[1]-a[1]).slice(0,4);
    const sum = selected.reduce((value,[,weight])=>value+weight,0);
    for (let j=0;j<4;j++) {
        joints.setComponent(vertex,j,selected[j]?.[0] ?? 0);
        weights.setComponent(vertex,j,(selected[j]?.[1] ?? 0)/sum);
    }
}

function fitApronFabric(geometry,skeleton,width,top) {
    const {position,skinIndex,skinWeight} = geometry.attributes;
    const body = skeleton.bones.findIndex(bone=>bone.name === 'Body');
    if (body < 0) return;
    for (let i=0;i<position.count;i++) {
        const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
        const side = 1-MathUtils.smoothstep(Math.abs(x),width,width+.062);
        const above = 1-MathUtils.smoothstep(y,top,top+.040);
        const front = MathUtils.smoothstep(z,.105,.159);
        const blend = side*above*front;
        if (blend === 0) continue;
        const padding = apronDepth(x,y)-.006;
        position.setZ(i,MathUtils.lerp(z,Math.min(z,padding),blend));
        blendFabricJoint(skinIndex,skinWeight,i,body,blend);
    }
    refreshFabricNormals(geometry);
}

function refreshFabricNormals(geometry) {
    const positions = geometry.getAttribute('position');
    geometry.computeVertexNormals();
    const normals = geometry.getAttribute('normal');
    const merged = new Map();
    const vertexKeys = [];
    const normal = new Vector3();
    // Экспорт разделяет вершины по УФ. Ткань должна остаться гладкой на этих стыках.
    for (let i=0;i<positions.count;i++) {
        const key = [positions.getX(i),positions.getY(i),positions.getZ(i)]
            .map(value=>Math.round(value*100000)).join('/');
        if (!merged.has(key)) merged.set(key,new Vector3());
        merged.get(key).add(normal.fromBufferAttribute(normals,i));
        vertexKeys.push(key);
    }
    for (const average of merged.values()) average.normalize();
    vertexKeys.forEach((key,i) => {
        const average = merged.get(key);
        normals.setXYZ(i,average.x,average.y,average.z);
    });
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
}

function exoCargoFrame(emit) {
    const {halfWidth,shelfY,packZ} = EXO_BACKPACK_FRAME;
    const chest = 'Chest';
    const railZ = packZ+.009;
    const bar = (finish,w,h,d,x,y,z) => emit(finish,new BoxGeometry(w,h,d).translate(x,y,z),chest);
    for (const direction of [-1,1]) {
        const x = direction*halfWidth;
        bar('seal',.026,.345,.026,x,shelfY+.153,railZ);
        bar('metal',.009,.273,.006,x,1.328,packZ-.004);
        for (const y of [1.208,1.437]) {
            bar('seal',.044,.043,.060,x,y,railZ+.033);
            bar('mount',.056,.050,.014,x,y,railZ+.069);
            bar('metal',.016,.026,.006,x,y,packZ-.010);
        }
        bar('insert',.024,.006,.052,x,shelfY-.003,packZ-.028);
    }
    for (const y of [shelfY-.019,1.318,1.473]) bar('seal',.193,.023,.023,0,y,railZ+.011);

    // Полка и боковые опоры имеют общую поверхность. Накладки выступают до уровня дна рюкзака.
    const inner = halfWidth-.015;
    const outer = halfWidth+.015;
    const shelf = new Shape();
    shelf.moveTo(-outer,-.0125);
    for (const [x,z] of [
        [-inner,-.0125],[-inner,.0055],[inner,.0055],[inner,-.0125],[outer,-.0125],
        [outer,.0665],[inner,.0665],[inner,.0585],[-inner,.0585],[-inner,.0665],[-outer,.0665],
    ]) shelf.lineTo(x,z);
    shelf.closePath();
    const tray = new ExtrudeGeometry(shelf,{depth:.015,bevelEnabled:false})
        .rotateX(-Math.PI/2).translate(0,shelfY-.018,packZ);
    emit('seal',tray,chest);

    const dockY = 1.096;
    bar('seal',.215,.093,.081,0,dockY,-.154);
    bar('mount',.189,.066,.040,0,dockY,-.113);
    for (const x of [-.053,.053]) {
        bar('metal',.091,.076,.011,x,dockY,-.196);
        const cartridge = roundedContour(.039,.029,.30,.03);
        const rear = (u,v,d) => [x-u,dockY+v,-.201-d];
        weatheredSteelPlate(emit,cartridge,rear,chest,[],'insert');
        bar('seal',.036,.015,.018,x,dockY+.014,-.221);
        bar('metal',.027,.006,.006,x,dockY+.017,-.231);
        bar('seal',.042,.005,.004,x,dockY-.011,-.218);
        bar('seal',.025,.004,.004,x,dockY-.021,-.218);
    }
    bar('seal',.019,.055,.012,0,dockY,-.217);
}

function exoCable(emit, points, radius, bone) {
    const curve = new CatmullRomCurve3(points.map(point => new Vector3(...point)));
    emit('seal',new TubeGeometry(curve,12,radius,6,false),bone);
}

function exoServo(emit, position, axis, radius, bone) {
    const center = new Vector3(...position);
    const normal = new Vector3(...axis);
    const rotation = new Quaternion().setFromUnitVectors(new Vector3(0,1,0),normal);
    const ring = (finish,size,width,offset) => emit(finish,new CylinderGeometry(size,size,width,14)
        .applyQuaternion(rotation).translate(...center.clone().addScaledVector(normal,offset)),bone);
    ring('seal',radius,.034,0);
    ring('metal',radius*.92,.007,.018);
    ring('seal',radius*.76,.013,.023);
    ring('metal',radius*.52,.005,.031);
    ring('seal',radius*.38,.007,.034);
}

function exoDrive(emit, base, tip, bone, radius) {
    const at = factor => base.map((coordinate,index) => MathUtils.lerp(coordinate,tip[index],factor));
    emit('seal',bridge(base,tip,radius*.61),bone);
    emit('metal',bridge(at(.54),at(.93),radius*.53),bone);
    emit('seal',bridge(at(.05),at(.62),radius),bone);
    for (const t of [.08,.57,.95]) emit('metal',bridge(at(t-.025),at(t+.025),radius*1.04),bone);
}

function exoTorso(emit,garment) {
    const sample = createHorizontalBindSurfaceSampler(garment);
    const sampleFlank = createHorizontalBindSurfaceSampler(garment,.182);
    const fit = torsoPlateFit(garment);
    const torso = (direction,y,depth,curve,facet = 0) => (u,v,d) => {
        const x = direction*u;
        const z = sample(x,y+v,.047,0,direction)?.point.z;
        const foldedEdge = facet*(Math.max(0,Math.abs(x)-.096)+.60*Math.max(0,-v-.041));
        const armorDepth = depth-curve*x*x-.12*Math.max(v,0)-foldedEdge;
        return [x,y+v,direction*(Math.max(direction*(z ?? .047)+.009,armorDepth)+d)];
    };
    const chest = exoChestContour.map(([u,v])=>[u*.193,v*.116]);
    const breast = torso(1,1.371,.206,1.18,.28);
    const back = torso(-1,1.371,.142,1.21,.16);
    weatheredSteelPlate(emit,chest,breast,'Chest',
        [[-.156,.018],[.156,.018],[-.092,.084],[.092,.084],[-.140,-.068],[.140,-.068]],'panel',true);
    const dorsal = [[.88,-.79],[1,-.34],[.94,.44],[.75,.80],[.47,.98],[-.47,.98],[-.75,.80],
        [-.94,.44],[-1,-.34],[-.88,-.79],[-.59,-.98],[.59,-.98]];
    weatheredSteelPlate(emit,dorsal.map(([u,v])=>[u*.181,v*.120]),back,'Chest',
        [[-.114,.083],[.114,.083],[-.143,-.040],[.143,-.040]],'panel',true);
    const abdomen = [[.78,-1],[1,-.47],[.98,.65],[.66,1],[-.66,1],[-.98,.65],[-1,-.47],[-.78,-1]];
    for (const [side,y,w,h,depth] of [
        [1,1.244,.157,.062,.198],[1,1.166,.150,.033,.193],[1,1.120,.141,.023,.187],
        [-1,1.233,.160,.047,.129],[-1,1.175,.155,.037,.125],[-1,1.094,.147,.045,.122],
    ]) {
        weatheredSteelPlate(emit,abdomen.map(([u,v])=>[u*w,v*h]),torso(side,y,depth,1.43),fit.weights(y),
            [[-.76*w,.31*h],[.76*w,.31*h]],'panel',true);
    }
    // Широкий верх опирается на пояс, под ним края уходят от сгиба бедра.
    const apron = [[.30,-1],[.48,-.69],[.66,-.03],[1,.72],[.85,1],[-.85,1],
        [-1,.72],[-.66,-.03],[-.48,-.69],[-.30,-1]];
    weatheredSteelPlate(emit,apron.map(([u,v])=>[u*.186,v*.089]),
        (x,y,d)=>[x,.985+y,apronDepth(x,.985+y)-.004+d*.56],'Body',
        [[-.115,.044],[.115,.044]],'panel',true);
    const neck = [[1.492,.092,.096],[1.518,.090,.089],[1.538,.086,.083],[1.554,.084,.076],[1.565,.077,.068]];
    const throat = (height,width,depth,t) => {
        const angle = t*2*Math.PI;
        return [width*Math.sin(angle),height-.020*Math.max(0,Math.cos(angle))**3,.041+depth*Math.cos(angle)];
    };
    emit('mount',fittedSurface(neck.length,20,(row,u)=>throat(...neck[row],u)),'Chest');
    for (const [y,w,d] of neck.slice(0,-1)) {
        emit('seal',fittedSurface(3,20,(row,u)=>throat(y+(row-1)*.005,w+.004,d+.004,u)),'Chest');
    }
    for (const sign of [-1,1]) {
        shoulderWebbing(emit,garment,sign,.119,1.443,.102,1.441,.048,'mount',.018);
        for (const y of [1.264,1.328]) {
            torsoSideWebbing(emit,garment,sign,[.126,y],[.123,y+.009],.049,'mount',true,.010,fit.anchor(y));
        }
        const flank = [[.88,-.67],[1,.36],[.62,.90],[-.68,1],[-.97,.60],[-.93,-.71],[-.64,-.91],[.49,-1]];
        for (const [y,width] of [[1.319,.087],[1.256,.079],[1.191,.075]]) {
            const side = (u,v,d) => {
                const angle = sign*1.57+u/.156;
                const normal = [Math.sin(angle),Math.cos(angle)];
                const hit = sampleFlank(0,y+v,.047,...normal)?.point;
                const radius = hit ? hit.x*normal[0]+(hit.z-.047)*normal[1] : .148;
                const clearance = MathUtils.clamp(radius,.135,.180)+.008+d*.56;
                return [normal[0]*clearance,y+v,.047+normal[1]*clearance];
            };
            weatheredSteelPlate(emit,flank.map(([u,v])=>[u*width,v*.035]),side,fit.weights(y),
                [[-.57*width,.009],[.57*width,.009]],'insert',true);
        }
        const port = [sign*.088,1.487,.116];
        emit('metal',bridge([sign*.091,1.464,.139],port,.017),'Chest');
        airHose(emit,[port,[sign*.119,1.513,.096],[sign*.111,1.536,.043],
            [sign*.104,1.513,-.035],[sign*.095,1.467,-.092]],.011,'Chest');
        exoCable(emit,[[sign*.092,1.207,-.166],[sign*.143,1.194,-.121],
            [sign*.164,1.170,-.064],[sign*.157,1.118,.017]],.008,'Chest');
    }
}

function exoLimbs(emit, garment, trousers, base) {
    const sleeve = sleeveSurface(garment,[0,1.432,.067],0);
    const bootSurface = createBindSurfaceSampler([base],[0,.100,.210],[0,1,0],[1,0,0],.15);
    for (const sign of [-1,1]) {
        const side = sign > 0 ? 'L' : 'R';
        const upper = 'UpperLeg'+side, lower = 'LowerLeg'+side;
        const arm = 'LowerArm'+side, shoulder = 'UpperArm'+side;
        const point = (x,y,z) => [x*sign,y,z];
        const hip = point(.208,.942,.047), knee = point(.205,.534,.089), ankle = point(.183,.205,.072);
        exoServo(emit,hip,[sign,0,0],.052,upper);
        exoServo(emit,knee,[sign,0,0],.043,lower);
        exoServo(emit,ankle,[sign,0,0],.031,lower);
        exoDrive(emit,hip,knee,upper,.020);
        exoDrive(emit,knee,ankle,lower,.019);
        exoCable(emit,[hip,point(.235,.837,.046),point(.233,.703,.047),
            point(.220,.606,.063),knee],.007,upper);
        exoCable(emit,[knee,point(.237,.472,.057),point(.226,.385,.044),
            point(.207,.283,.052),ankle],.006,lower);
        const leg = [[.80,-.91],[1,-.60],[.99,.66],[.70,1],[-.69,1],[-.99,.65],[-1,-.56],[-.75,-.92]];
        for (const [y,w,h,angle,bone,bands,finish] of [
            [.733,.081,.113,sign*.28,upper,[.653,.806],'panel'],
            [.532,.070,.059,sign*.09,lower,[.552],'panel'],
            [.344,.072,.117,sign*.23,lower,[.258,.414],'panel'],
            [.738,.068,.108,Math.PI-sign*.22,upper,[],'insert'],
            [.348,.060,.100,Math.PI-sign*.22,lower,[],'insert'],
        ]) {
            const rear = Math.cos(angle) < 0;
            const calf = rear && bone === lower;
            const center = point(.122,y,rear ? .045 : .076);
            const sample = legSurface(trousers,center,angle,.086,rear ? .140 : .103);
            const plate = (u,v,d) => {
                const {hit,normal} = sample(u,v);
                const radius = hit
                    ? (hit.point.x-center[0])*normal[0]+(hit.point.z-center[2])*normal[2]
                    : calf ? .047+v*.18 : .078;
                const floor = rear ? .080+v*.10 : .091+v*.13;
                const seated = calf ? radius+.002+d*.64 : Math.max(radius,floor)+(bone === upper ? .009 : .004)+d;
                return [center[0]+normal[0]*seated,y+v,center[2]+normal[2]*seated];
            };
            for (const height of bands) legWebbing(rigidAttachment(emit,bone),trousers,point(.122,height,.076),.032,.086);
            weatheredSteelPlate(emit,leg.map(([u,v])=>[u*w,v*h]),plate,bone,
                [[-.53*w,.60*h],[.53*w,.60*h],[-.53*w,-.58*h],[.53*w,-.58*h]],finish,true);
        }
        const boot = [[.63,-.95],[.98,-.54],[1,.49],[.77,.96],[-.77,.96],[-1,.49],[-.98,-.54],[-.63,-.95]];
        const instep = (u,v,d) => {
            const x = sign*.120+u;
            const y = bootSurface(x,v)?.point.y ?? .070+.43*v;
            return [x,y+.003+d,.210-v];
        };
        weatheredSteelPlate(emit,boot.map(([u,v])=>[u*.063,v*.037]),instep,'Foot'+side,
            [[-.038,.022],[.038,.022]],'insert',true);

        const shoulderJoint = point(.218,1.526,.060), elbow = point(.338,1.511,.058), wrist = point(.516,1.483,.061);
        exoServo(emit,shoulderJoint,[0,1,0],.046,shoulder);
        exoServo(emit,elbow,[0,1,0],.034,arm);
        exoDrive(emit,shoulderJoint,elbow,shoulder,.019);
        exoDrive(emit,elbow,wrist,arm,.017);
        exoCable(emit,[shoulderJoint,point(.268,1.548,.029),point(.339,1.527,.036),elbow],.006,shoulder);
        exoCable(emit,[elbow,point(.408,1.525,.047),point(.466,1.508,.046),wrist],.006,arm);
        const shoulderPlate = [[.47,-.35],[.47,.29],[.31,.46],[-.28,.49],[-.48,.34],
            [-.47,-.32],[-.24,-.49],[.27,-.49]];
        shapedSleeveGuard(emit,garment,sign,{center:.253,angle:.44,length:.160,wrap:.195},shoulderPlate,.022,.062);
        const cuff = [[.96,-.55],[.98,.54],[.72,.92],[-.69,.94],[-.97,.53],[-.99,-.65],[-.63,-.98],[.68,-.98]];
        for (const [x,w,h,angle,bone,finish] of [
            [.359,.031,.053,.80,arm,'panel'],
            [.464,.064,.064,.93,arm,'panel'],
            [.274,.054,.050,-.98,shoulder,'insert'],
            [.457,.059,.056,-.93,arm,'insert'],
        ]) {
            const plate = (u,v,d) => {
                const {hit,normal} = sleeve(sign*x+u,v-angle*.086);
                const p = hit?.point.toArray() ?? [sign*x+u,1.432+normal[1]*.064,.067+normal[2]*.064];
                return p.map((value,index)=>value+normal[index]*(.007+d));
            };
            weatheredSteelPlate(emit,cuff.map(([u,v])=>[u*w,v*h]),plate,bone,
                [[-.52*w,.59*h],[.52*w,-.59*h]],finish,true);
        }
        for (const x of [.300,.418,.516]) {
            fittedGarmentRibbon(rigidAttachment(emit,x > .39 ? arm : shoulder),2,28,
                (row,u) => sleeve(sign*x+(row-.5)*.030,-sign*u*2*Math.PI*.086),.008,'mount');
        }
    }
}

function buildArmor(armor, key, outfit, emit, garment, model) {
    if (key === 'exo') {
        const trousers = model.getObjectByName('bottom_'+outfit.bottom)?.getObjectsByProperty('isSkinnedMesh',true) ?? [];
        exoTorso(emit,garment);
        exoLimbs(emit,garment,trousers,model.getObjectByName('base'));
        shell(armor.helmet,(finish,geometry,bone) => {
            if (bone === 'Head') geometry.scale(.87,1,1);
            emit(finish,geometry,bone);
        },model);
        exoCargoFrame((finish,geometry,bone) => emit(finish,geometry,bone,false));
        return;
    }
    if (key === 'army') {
        armyVest(emit,garment);
        return;
    }
    if (key === 'suit' || key === 'falcon' || key === 'raider') {
        const trousers = model.getObjectByName('bottom_'+outfit.bottom)?.getObjectsByProperty('isSkinnedMesh',true) ?? [];
        if (key === 'falcon') falconSuit(emit,garment,trousers);
        else if (key === 'raider') raiderSuit(emit,garment,trousers);
        else fieldArmorSuit(emit,garment,trousers);
        return;
    }
    if (key === 'traveler') {
        travelerJacket(emit,garment);
        return;
    }
    if (key === 'chemical' || key === 'cupola') {
        suitZipperSlider(emit,garment);
        shell(armor.helmet,emit,model);
        return;
    }
    if (key === 'shutter') {
        shutterTorso(emit,garment);
        shutterLimbs(emit,model,garment,outfit.bottom);
        return;
    }
    if (key === 'guardian' || key === 'foundry') {
        const trousers = model.getObjectByName('bottom_'+outfit.bottom)?.getObjectsByProperty('isSkinnedMesh',true) ?? [];
        if (key === 'guardian') guardianSuit(emit,garment,trousers);
        else foundrySuit(emit,garment,trousers);
        return;
    }
    if (key === 'pshn' || key === 'wind') {
        const trousers = model.getObjectByName('bottom_'+outfit.bottom)?.getObjectsByProperty('isSkinnedMesh',true) ?? [];
        if (key === 'pshn') {
            pshnTorso(emit,garment);
            const torso = torsoPlateFit(garment);
            const sampleTrouser = createHorizontalBindSurfaceSampler(trousers,0);
            for (const sign of [-1,1]) {
                shoulderWebbing(emit,garment,sign,.118,1.436,.106,1.414,.052,'mount',.010);
                torsoSideWebbing(emit,garment,sign,[.098,1.171],[.108,1.190],.042,'mount',true,.009,torso.anchor(1.184));
                pshnLimbs(emit,garment,sampleTrouser,sign);
            }
        } else windSuit(emit,garment,trousers);
        return;
    }
    if (key === 'coffin') {
        const trousers = model.getObjectByName('bottom_'+outfit.bottom)?.getObjectsByProperty('isSkinnedMesh',true) ?? [];
        coffinTorso(emit,garment);
        coffinLimbs(emit,garment,trousers);
        shell(armor.helmet,emit,model);
        return;
    }
    const rib = (x,y,dir = 1) => {
        const [width,depth] = torsoRadii(outfit.top,y);
        return .047 + dir * (depth * Math.sqrt(Math.max(.08, 1 - (x/width)**2)) + .007);
    };
    const cupola = key === 'cupola_m';
    if (cupola) cupolaChest(emit,garment);
    else if (armor.plate) torsoArmor(emit,armor,key,rib,garment);
    if (armor.style === 'jacket') {
        jacketDetails(emit,armor,key,rib,garment);
    } else if (!cupola && armor.style !== 'carrier') {
        const hazmat = armor.style === 'hazmat';
        if (key === 'scales') {
            suitCollar(emit,false);
        } else if (!armor.helmet) {
            const collar = new CylinderGeometry(.074,.089,.024,20).scale(1,1,.91).translate(0,1.513,.043);
            emit('mount',collar,'Chest');
        }
        if (hazmat) {
            const front = torsoSurface(garment,rib,[0,1.285,.047],1);
            const foldedFlap = roundedContour(.023,.208,.28).map(([x,y]) => [x-y*.05,y]);
            layerOnGarment(emit,front,'panel',foldedFlap,[[1,0],[1,.006],[.81,.008],[.50,.008],[.27,.008]]);
            layerOnGarment(emit,(x,y) => front(x+.016,y+.173),'metal',
                roundedContour(.005,.012,.33),[[1,.006],[1,.010],[.65,.011]]);
        }
    }
    if (cupola) {
        for (const sign of [-1,1]) {
            const side = sign === 1 ? 'L' : 'R';
            emit('dark',new CylinderGeometry(.051,.052,.029,14).rotateZ(Math.PI/2)
                .scale(1,1,1.11).translate(sign*.554,1.432,.084),'LowerArm'+side);
        }
    } else if (armor.forearm || armor.thigh || armor.knees || armor.shins) {
        limbGuards(emit,armor,key,model,garment,outfit.bottom);
    }
    if (armor.helmet) shell(armor.helmet,emit,model);
}

function clear(model) {
    const layout = layouts.get(model);
    if (!layout) return;
    layout.root.removeFromParent();
    for (const mesh of layout.root.children) {
        mesh.geometry.dispose();
        mesh.material.dispose();
    }
    for (const {mesh,original,geometry,originalMaterial} of layout.fittedClothes) {
        mesh.geometry = original;
        if (mesh.material !== originalMaterial) {
            mesh.material.dispose();
            mesh.material = originalMaterial;
        }
        geometry.dispose();
    }
    layouts.delete(model);
}

function fitArmorFabric(model, armor, key, outfit) {
    const fitted = [];
    const jacket = armor.style === 'jacket';
    const leather = jacket && key !== 'traveler';
    const layers = jacket ? [['top_gorka', false]]
        : armor.style === 'carrier' ? [] : [['top_'+outfit.top,false],['bottom_'+outfit.bottom,true]];
    const leatherMaterial = leather ? model.getObjectByName('top_leather_coat')
        ?.getObjectsByProperty('isSkinnedMesh',true).find(mesh => mesh.material.name === 'coat_leather')?.material : null;
    for (const [name, lower] of layers) {
        model.getObjectByName(name)?.traverse(mesh => {
            if (!mesh.isSkinnedMesh || !mesh.geometry.hasAttribute('color')) return;
            const original = mesh.geometry;
            const geometry = original.clone();
            const paint = geometry.getAttribute('color');
            const positions = geometry.getAttribute('position');
            if (key === 'traveler') shapeTravelerJacket(geometry,mesh.skeleton);
            else if (key === 'chemical' || key === 'cupola') {
                shapeSuitFabric(geometry,lower,key === 'cupola');
            } else for (let i = 0; i < positions.count; i++) {
                const x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i);
                const wear = Math.sin(x*22 + y*13) * Math.cos(z*26-y*19);
                // Приглушаем старые вставки и сохраняем слабые переходы тона на складках.
                const minimum = jacket ? .88 : lower ? .80 : .73;
                const shade = MathUtils.lerp(minimum,1,paint.getX(i)) - .072*(1+wear);
                paint.setXYZ(i,shade,shade,shade);
            }
            if (key === 'raider' && !lower) fitRaiderFabricWeights(geometry,mesh.skeleton);
            if (key === 'scales' && !lower) fitScalesFabricWeights(geometry,mesh.skeleton);
            if (key === 'guardian' && !lower) fitApronFabric(geometry,mesh.skeleton,.111,1.139);
            if (key === 'foundry' && !lower) fitApronFabric(geometry,mesh.skeleton,.101,1.049);
            if (key === 'pshn' && !lower) fitApronFabric(geometry,mesh.skeleton,.096,1.054);
            if (key === 'exo' && !lower) fitApronFabric(geometry,mesh.skeleton,.060,1.074);
            if (jacket) fitJacketHem(geometry,mesh.skeleton,key === 'traveler');
            const originalMaterial = mesh.material;
            const material = originalMaterial.clone();
            if (leatherMaterial && originalMaterial.name === 'gorka_jacket') {
                material.map = leatherMaterial.map;
                material.normalMap = leatherMaterial.normalMap;
                material.normalScale.copy(leatherMaterial.normalScale);
                material.roughness = key === 'bandit' ? .79 : .72;
            } else {
                const coated = key === 'chemical';
                const twill = ['suit','falcon','raider','scales','guardian','foundry','pshn','wind','exo'].includes(key);
                const fabric = armorTexture(coated ? 'coatedFabric' : twill ? 'twill' : 'canvas');
                material.map = fabric.map;
                material.normalMap = null;
                material.bumpMap = fabric.relief;
                material.bumpScale = coated ? .0008 : twill ? .0010 : .0014;
                material.roughnessMap = fabric.relief;
                material.roughness = coated ? .84 : .97;
                if (twill || ['chemical','cupola','coffin','traveler'].includes(key)) {
                    material.onBeforeCompile = shader => {
                        addSuitStitching(shader,key);
                        if (key === 'wind') addWindQuilting(shader,true);
                    };
                    material.customProgramCacheKey = () => 'suit-fabric-' + key;
                }
            }
            mesh.material = material;
            mesh.geometry = geometry;
            fitted.push({mesh,original,geometry,originalMaterial});
        });
    }
    return fitted;
}

export function applyCharacterArmor(model, appearance) {
    const key = armorModel(appearance.gear);
    const profile = ARMOR_MODELS[key];
    const outfit = armorUnderlayer(profile,appearance);
    const outfitKey = key && [key,outfit.top].join('/');
    let layout = layouts.get(model);
    if (layout?.key !== outfitKey) {
        clear(model);
        layout = undefined;
    }
    if (!profile) return;
    const skin = model.getObjectByName('base');
    if (!skin?.isSkinnedMesh) return;
    if (!layout) {
        const root = new Group();
        root.name = 'equipment_armor';
        root.userData.fittedWaist = profile.style === 'jacket';
        skin.parent.add(root);
        layout = { root, key: outfitKey, fittedClothes: fitArmorFabric(model,profile,key,outfit) };
        const mainPlate = chestPlates[key]?.[0];
        if (shoulderProfiles[key] || ['exo','shutter','coffin','suit','raider','guardian','foundry','pshn','wind'].includes(key)) root.userData.formedShoulder = true;
        if (key === 'pshn' || key === 'wind') {
            root.userData.chestEmblem = {center:[.089,1.378,.05],size:.069};
            root.userData.backEmblem = {center:[0,1.357,.05],size:.083};
        }
        root.userData.clothSleeveEmblems = key === 'suit';
        if (mainPlate) {
            const [height,width] = mainPlate;
            root.userData.chestEmblem = { center: [width < .090 ? width+.009 : .041,height,.050], size: .065 };
            root.userData.backEmblem = { center:[0,backPlates[key][0][0],.050],
                size:key === 'wind' ? .076 : .107, panel:key === 'wind' };
        }
        if (key === 'army') {
            root.userData.chestEmblem = {center:[.043,1.424,.05],size:.050};
            root.userData.backEmblem = {center:[0,1.418,.05],size:.059};
        }
        if (key === 'suit') {
            root.userData.chestEmblem = {center:[.048,1.365,.05],size:.064};
            root.userData.backEmblem = {center:[0,1.330,.05],size:.102,panel:true};
        }
        if (key === 'falcon') {
            root.userData.chestEmblem = {center:[.054,1.366,.05],size:.055};
            root.userData.backEmblem = {center:[0,1.353,.05],size:.093,panel:true};
        }
        if (key === 'raider') {
            root.userData.chestEmblem = {center:[.084,1.392,.05],size:.067};
            root.userData.backEmblem = {center:[0,1.354,.05],size:.091};
        }
        if (key === 'guardian') {
            root.userData.chestEmblem = {center:[.094,1.394,.05],size:.067};
            root.userData.backEmblem = {center:[0,1.369,.05],size:.105,panel:true};
            root.userData.frontBeltSupport = (x,y) =>
                apronDepth(x,y)-.038*MathUtils.smoothstep(Math.abs(x),.109,.144);
        }
        if (key === 'foundry') {
            root.userData.chestEmblem = {center:[.060,1.394,.05],size:.067};
            root.userData.backEmblem = {center:[0,1.371,.05],size:.101,panel:true};
            root.userData.frontBeltSupport = (x,y) => apronDepth(x,y)+.006
                -.045*MathUtils.smoothstep(Math.abs(x),.069,.099);
        }
        if (key === 'shutter') {
            root.userData.chestEmblem = {center:[.092,1.367,.05],size:.067};
            root.userData.backEmblem = {center:[0,1.363,.05],size:.106,panel:true};
            root.userData.shoulderEmblem = {x:.226,angle:.36};
        }
        if (key === 'coffin') {
            root.userData.chestEmblem = {center:[.082,1.350,.05],size:.066};
            root.userData.backEmblem = {center:[0,1.342,.05],size:.075};
            root.userData.shoulderEmblem = {x:.234,angle:.37};
        }
        if (key === 'exo') {
            root.userData.backpackFrame = EXO_BACKPACK_FRAME;
            root.userData.chestEmblem = {center:[.077,1.392,.05],size:.069};
            root.userData.backEmblem = {center:[0,1.383,.05],size:.067,panel:true};
            root.userData.frontBeltSupport = (x,y) => apronDepth(x,y)+.013
                -.061*MathUtils.smoothstep(Math.abs(x),.054,.099);
        }
        if (key === 'traveler') {
            root.userData.chestEmblem = {center:[.083,1.376,.05],size:.060};
            root.userData.backEmblem = {center:[0,1.323,.05],size:.091,panel:true};
        }
        layouts.set(model,layout);
        const batches = new Map();
        const emblemSurfaces = {};
        const jointIndices = new Map(skin.skeleton.bones.map((bone,index)=>[bone.name.replace('.', ''),index]));
        const fittingVertices = new Map();
        const emit = (finish,geometry,bone,fitEquipment = true) => {
            const index = jointIndices.get(bone);
            if (bone && index === undefined) { geometry.dispose(); return; }
            const emblem = geometry.userData.sleeveEmblem;
            const mesh = geometry.index ? geometry.toNonIndexed() : geometry;
            if (mesh !== geometry) geometry.dispose();
            if (!mesh.hasAttribute('skinIndex')) {
                const positions = mesh.getAttribute('position');
                const count = positions.count;
                const indices = new Uint16Array(count*4), weights = new Float32Array(count*4);
                for (let i=0;i<count;i++) {
                    const offset = i*4;
                    if (bone) {
                        indices[offset]=index;
                        weights[offset]=1;
                    } else {
                        const y = positions.getY(i);
                        const upper = y > 1.22;
                        const blend = upper ? MathUtils.clamp((y-1.22)/.19,0,1) : MathUtils.clamp((y-1.01)/.21,0,1);
                        indices[offset] = jointIndices.get(upper ? 'Abdomen' : 'Hips');
                        indices[offset+1] = jointIndices.get(upper ? 'Chest' : 'Abdomen');
                        weights[offset] = 1-blend;
                        weights[offset+1] = blend;
                    }
                }
                mesh.setAttribute('skinIndex',new Uint16BufferAttribute(indices,4));
                mesh.setAttribute('skinWeight',new Float32BufferAttribute(weights,4));
            }
            const batch = batches.get(finish) || [];
            if (key === 'exo' && fitEquipment) {
                fittingVertices.set(finish,(fittingVertices.get(finish) ?? 0)+mesh.attributes.position.count);
            }
            if (emblem) {
                const start = batch.reduce((count,piece) => count+piece.attributes.position.count,0);
                const {placement,...uv} = emblem;
                emblemSurfaces[placement] = {mesh:'armor_'+finish,start,count:mesh.attributes.position.count,...uv};
            }
            batch.push(mesh);
            batches.set(finish,batch);
        };
        const garment = model.getObjectByName('top_'+outfit.top)?.getObjectsByProperty('isSkinnedMesh',true) ?? [];
        buildArmor(profile,key,outfit,emit,garment,model);
        if (key === 'cupola_m') {
            for (const sign of [-1,1]) fittedShoulder(emit,garment,sign,key);
            cupolaGuards(emit);
        }
        if (Object.keys(emblemSurfaces).length) root.userData.emblemSurfaces = emblemSurfaces;
        const guardWeight = profile.shoulder;
        if (guardWeight && !root.userData.formedShoulder) {
            for (const sign of [-1,1]) shoulderGuard(emit,sign,guardWeight,garment);
        }
        for (const [finish,batch] of batches) {
            const geometry = mergeGeometries(batch);
            batch.forEach(piece=>piece.dispose());
            const flexible = ['cloth','dark','mount'].includes(finish) || finish === 'padding' && !['shutter','coffin','traveler','suit','raider'].includes(key)
                || finish === 'panel' && ['cupola_m','leather','bandit','army','chemical','wind'].includes(key);
            const coatedSteel = ['shutter','foundry','pshn','exo','coffin'].includes(key)
                && ['panel','insert','padding'].includes(finish);
            const wornSteel = ['shutter','foundry','pshn','exo'].includes(key) && coatedSteel;
            const mappedWear = wornSteel || key === 'coffin' && ['insert','padding'].includes(finish);
            const plate = ['panel','insert','padding'].includes(finish);
            const scraped = (key === 'raider' || key === 'guardian') && plate;
            const twoSided = flexible || plate || finish === 'seal';
            const texture = finish === 'visor' || finish === 'seal' ? null : armorTexture(
                flexible ? finish === 'mount' ? 'webbing' : key === 'chemical' ? 'coatedFabric' : 'canvas'
                    : mappedWear ? key === 'foundry' ? 'oxidizedSteel' : 'weatheredSteel' : scraped ? 'scrapedComposite'
                        : coatedSteel || finish === 'metal' ? 'steel' : 'composite');
            const material = new MeshStandardMaterial({
                side: twoSided ? DoubleSide : FrontSide,
                shadowSide: twoSided && !flexible ? BackSide : null,
                map: texture?.map ?? null, roughnessMap: texture?.relief ?? null,
                bumpMap: texture?.relief ?? null,
                bumpScale: flexible ? .0012 : wornSteel ? .0009 : .0005,
                roughness: finish === 'visor' ? (key === 'chemical' ? .39 : .24) : flexible ? .96 : wornSteel ? .84
                    : coatedSteel ? .71 : finish === 'metal' ? .57 : .86,
                metalness: wornSteel ? .22 : coatedSteel || finish === 'metal' ? .30 : finish === 'visor' ? .08 : 0,
            });
            if (finish === 'shoulder') finishShoulder(material,key);
            if (key === 'wind' && finish === 'panel') {
                material.onBeforeCompile = shader => addWindQuilting(shader,false);
                material.customProgramCacheKey = () => 'wind-quilted-panels';
            }
            const mesh = new SkinnedMesh(geometry,material);
            mesh.name = 'armor_' + finish;
            if (key === 'exo') mesh.userData.fittingVertexCount = fittingVertices.get(finish) ?? 0;
            mesh.userData.characterTorsoGearGeometry = true;
            mesh.bind(skin.skeleton,skin.bindMatrix);
            mesh.matrix.copy(skin.matrix);
            mesh.matrixAutoUpdate = false;
            mesh.castShadow = finish !== 'shoulder' && skin.castShadow;
            mesh.receiveShadow = true;
            mesh.frustumCulled = false;
            root.add(mesh);
        }
    }
    const palette = armorPalette(profile,appearance.armorColor,model.userData.outputColorSpace);
    for (const mesh of layout.root.children) {
        const finish = mesh.name.slice(6);
        const tint = finish === 'shoulder' ? (key === 'scales' ? 'panel' : 'padding') : finish;
        mesh.material.color.copy(palette[tint]);
        mesh.material.userData.darkBaseColor?.copy(mesh.material.color);
    }
}
