import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export function createMetalDoorLeaf(THREE, variant, {width:w, height:h, depth}, painted, metal) {
    const leaf = new THREE.Group();
    const parts = new Map([[painted, []], [metal, []]]);
    const box = (width, height, thickness, x, y, z, material = painted) => {
        parts.get(material).push(new THREE.BoxGeometry(width,height,thickness).translate(x,y,z));
    };
    const tube = (geometry, x, y, z) => parts.get(metal).push(geometry.translate(x,y,z));
    const grille = variant === 'door_grille', sealed = variant === 'door_sealed';
    const entrance = variant === 'door_entrance';
    const d = Math.min(depth, sealed ? .115 : .066), edge = grille ? .052 : .037;
    const face = d/2;
    if (grille) {
        for (const x of [edge/2,w-edge/2]) box(edge,h,d,x,h/2,0);
        for (const y of [edge/2,h-edge/2,h*.48,h*.7]) box(w,edge,d,w/2,y,0);
        for (let i=1;i<8;i++) box(.021,h-edge*2,.027,edge+(w-edge*2)*i/8,h/2,0);
        box(w*.19,.21,d+.02,w*.89,h*.54,0);
    } else if (sealed) {
        const shape = new THREE.Shape();
        const cut = Math.min(w*.16,h*.11);
        shape.moveTo(cut,0);
        for (const [x,y] of [[w-cut,0],[w,cut],[w,h-cut],[w-cut,h],[cut,h],[0,h-cut],[0,cut]]) shape.lineTo(x,y);
        shape.closePath();
        const cover = new THREE.ExtrudeGeometry(shape,{depth:d-.016,bevelThickness:.008,bevelSize:.008,bevelSegments:1});
        const uv = cover.getAttribute('uv');
        for (let i=0;i<uv.count;i++) uv.setXY(i,uv.getX(i)/w,uv.getY(i)/h);
        parts.get(painted).push(cover.translate(0,0,-face+.008));
    } else {
        box(w,h,d,w/2,h/2,0);
    }

    for (const side of [-1,1]) {
        const z = side*face;
        if (sealed) {
            const wheel = Math.min(.19,w*.23);
            const hubY = h*.54;
            const wheelZ = z+side*.083;
            box(w*.71,.077,.024,w/2,h*.29,z);
            box(w*.71,.077,.024,w/2,h*.79,z);
            tube(new THREE.TorusGeometry(wheel,.016,6,22),w*.55,hubY,wheelZ);
            for (const angle of [0,Math.PI/3,2*Math.PI/3]) {
                tube(new THREE.CylinderGeometry(.011,.011,wheel*2,6).rotateZ(angle),w*.55,hubY,wheelZ);
            }
            tube(new THREE.CylinderGeometry(.038,.038,.09,10).rotateX(Math.PI/2),w*.55,hubY,z+side*.04);
            for (const y of [h*.2,h*.8]) box(.11,.045,.046,w*.91,y,z,metal);
            continue;
        }
        if (!grille) {
            for (const x of [edge,w-edge]) box(edge,h-.04,.015,x,h/2,z);
            for (const y of [edge,h-edge]) box(w-edge*2,edge,.014,w/2,y,z);
            if (!entrance) {
                for (const y of [h*.22,h*.46,h*.73]) box(w*.62,.047,.023,w/2,y,z);
            } else {
                // Накладка внизу защищает полотно в проходе, сверху остаётся глазок.
                box(w*.84,.13,.012,w/2,.15,z);
                tube(new THREE.CylinderGeometry(.021,.021,.025,10).rotateX(Math.PI/2),w*.53,h*.76,z);
                if (side < 0) {
                    const panelY=h*.72, panelX=w*.83;
                    box(.092,.154,.024,panelX,panelY,z-.01,metal);
                    for (let row=0;row<4;row++)for(let col=0;col<3;col++) {
                        box(.013,.013,.009,panelX+(col-1)*.021,panelY+(1.5-row)*.024,z-.024);
                    }
                }
            }
        }
        const handleX=w*(grille?.9:.83), handleY=h*.51;
        if (entrance) {
            for (const y of [handleY-.087,handleY+.087]) {
                box(.046,.038,.014,handleX,y,z+side*.006,metal);
                box(.035,.027,.053,handleX,y,z+side*.037,metal);
            }
            box(.025,.206,.028,handleX,handleY,z+side*.067,metal);
        } else {
            box(.07,.13,.016,handleX,handleY,z,metal);
            box(w*.19,.026,.041,handleX-w*.075,handleY+.022,z+side*.032,metal);
        }
    }
    for (const y of [h*.2,h*.79]) tube(new THREE.CylinderGeometry(.025,.025,.15,10),.016,y,face);
    for (const [material, geometries] of parts) {
        const normalized=geometries.map(geometry => geometry.index ? geometry.toNonIndexed() : geometry);
        leaf.add(new THREE.Mesh(mergeGeometries(normalized),material));
        for (const geometry of new Set([...geometries,...normalized])) geometry.dispose();
    }
    return leaf;
}
