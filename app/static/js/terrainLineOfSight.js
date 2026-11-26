import { tileHeight, tileSurfaceTriangles } from './locationTerrain.js';
const EPS=1e-6;
function triangleHit(origin, direction, a, b, c) {
    const abX = b[0]-a[0], abY = b[1]-a[1], abZ = b[2]-a[2];
    const acX = c[0]-a[0], acY = c[1]-a[1], acZ = c[2]-a[2];
    const px = direction[1]*acZ - direction[2]*acY;
    const py = direction[2]*acX - direction[0]*acZ;
    const pz = direction[0]*acY - direction[1]*acX;
    const determinant = abX*px + abY*py + abZ*pz;
    if (Math.abs(determinant) < 1e-9) return null;
    const ox = origin[0]-a[0], oy = origin[1]-a[1], oz = origin[2]-a[2];
    const u = (ox*px + oy*py + oz*pz) / determinant;
    if (u < -EPS || u > 1+EPS) return null;
    const qx = oy*abZ - oz*abY, qy = oz*abX - ox*abZ, qz = ox*abY - oy*abX;
    const v = (direction[0]*qx + direction[1]*qy + direction[2]*qz) / determinant;
    if (v < -EPS || u+v > 1+EPS) return null;
    const t = (acX*qx + acY*qy + acZ*qz) / determinant;
    return t > EPS && t < 1-EPS ? t : null;
}
// Вершины склонов интерполируются между соседними высотами клеток.
// Верхняя граница действительна до следующей версии геометрии локации.
export function createTerrainLineCache(tiles) {
    let width = 0, maximum = -Infinity;
    for (let z = 0; z < tiles.length; z++) {
        const row = tiles[z];
        width = Math.max(width, row.length);
        for (let x = 0; x < row.length; x++) {
            if (row[x] && row[x].terrain !== 'water') maximum = Math.max(maximum, tileHeight(tiles, x, z));
        }
    }
    return { tiles, width, maximum, cells: new Map() };
}

export function terrainLineHit(tiles,start,end,cache=new Map(),accept=()=>true){
    const bounds = cache.tiles === tiles ? cache : null;
    if (bounds && Math.min(start[1],end[1]) > bounds.maximum + EPS) return null;
    const dx=end[0]-start[0], dz=end[2]-start[2];
    const direction=[dx,end[1]-start[1],dz];
    // Для луча сверху сохраняем исходные координаты при пересечении треугольников.
    // Обход клеток начинаем там, где луч впервые может задеть землю.
    let entered = bounds && start[1] > bounds.maximum + EPS && direction[1] < 0
        ? (bounds.maximum + EPS - start[1]) / direction[1] : 0;
    let x=Math.floor(start[0]+dx*entered),z=Math.floor(start[2]+dz*entered);
    const cells = bounds ? bounds.cells : cache.cells ? new Map() : cache;
    const sx=dx>0?1:-1,sz=dz>0?1:-1,dtx=dx?Math.abs(1/dx):Infinity,dtz=dz?Math.abs(1/dz):Infinity;
    let tx=dx?((dx>0?x+1:x)-start[0])/dx:Infinity,tz=dz?((dz>0?z+1:z)-start[2])/dz:Infinity;
    const width=bounds?.width ?? Math.max(0,...tiles.map(row=>row.length));
    const limit=tiles.length+width+4;
    for(let i=0;i<limit;i++){
        const leaving=Math.min(tx,tz,1),tile=tiles[z]?.[x];
        if(tile&&tile.terrain!=='water'){
            const key=bounds ? z*width+x : x+':'+z;
            let data=cells.get(key);
            if(!data){const triangles=tileSurfaceTriangles(tiles,x,z);data={triangles,maximum:Math.max(...triangles.flatMap(t=>t.map(p=>p[1])))};cells.set(key,data);}
            if(data.maximum>=Math.min(start[1]+direction[1]*entered,start[1]+direction[1]*leaving)-EPS){
                let best=null;
                for(const triangle of data.triangles){
                    const t=triangleHit(start,direction,...triangle);
                    if(t!==null){const hit={t,x:start[0]+dx*t,z:start[2]+dz*t,height:start[1]+direction[1]*t};
                        if(accept(hit)&&(!best||t<best.t))best=hit;}
                }
                if(best)return best;
            }
        }
        if(leaving>=1)break;
        entered=leaving;
        if(tx<=leaving){x+=sx;tx+=dtx;}
        if(tz<=leaving){z+=sz;tz+=dtz;}
    }
    return null;
}
// Семантика существующего opening_at: закрытый люк перекрывает даже лестничный проём.
export function terrainOpeningAt(objects,level,x,z){
    const levelOf=o=>Number(o.properties?.level??o.level??0);
    const contains=o=>{
        const p=o.properties||{},d=p.dimensions||{},defaults={stairs:[1.2,3.6],ladder:[.9,.9],hatch:[1,1],floor_opening:[1,1]}[o.type]||[2,2];
        const dx=x-(Number(o.tile_x)+.5+Number(p.offset_x||0)),dz=z-(Number(o.tile_y)+.5+Number(p.offset_z||0)),a=Number(p.rotation||0);
        return Math.abs(dx*Math.cos(a)-dz*Math.sin(a))<Number(d.width||defaults[0])/2-.00001
            &&Math.abs(dx*Math.sin(a)+dz*Math.cos(a))<Number(d.depth||defaults[1])/2-.00001;
    };
    const hatches=objects.filter(o=>o.type==='hatch'&&levelOf(o)===level&&contains(o));
    if(hatches.some(o=>!o.properties?.is_open))return false;
    return Boolean(hatches.length)||objects.some(o=>(o.type==='floor_opening'&&levelOf(o)===level
        ||['stairs','ladder'].includes(o.type)&&levelOf(o)+1===level)&&contains(o));
}
