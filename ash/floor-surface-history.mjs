import {skinSide} from './mesh-contact-contour.mjs';
import {settleWork,depositWork,erodeWork,exposed,skinDepth,uncovered} from './floor-work.mjs';

// A corner can land its entire visible footprint on adjacent ash. The
// cell accepting the mass still adjusts its print and bed height. Zero
// local cover keeps the old grains exposed there.
const noCover=new Float64Array(4*skinSide**2);

// A shoe reshapes the cell. The sweep accounts for cuts at each probe,
// so its effect on mean thickness must leave the cover plane in place.
// Between sweeps, deposits and erosion move that plane uniformly by the
// change in thickness relative to the last recorded top.
function coverHeight(mark,h) {
  return mark ? mark.surface.plane+(h-mark.top) : h;
}
export function createFloorHistory(tileSize, pitch, height) {
  const tiles = new Map(), changed = new Map();
  const cells = Math.round(tileSize / pitch);
  function where(x,z) {
    const gx = Math.floor(x/pitch), gz = Math.floor(z/pitch);
    const i = Math.floor(gx/cells), j = Math.floor(gz/cells);
    return {i,j,key:i+','+j,index:gx-i*cells+(gz-j*cells)*cells};
  }
  function dirty(key,index) {
    if (!changed.has(key)) changed.set(key,new Set());
    changed.get(key).add(index);
  }
  function sample(x,z) {
    const {key,index} = where(x,z), mark = tiles.get(key)?.get(index);
    if (!mark) return null;
    const h=height('floor',x,z), cover=coverHeight(mark,h);
    if(mark.imprint){
      const strength=mark.strength*uncovered(mark.elevation,h);
      return {...mark,strength,height:h,cover};
    }
    const local=v=>Math.floor((v/pitch-Math.floor(v/pitch))*skinSide);
    const parts=mark.surface.uniform??mark.surface.samples[local(x)+skinSide*local(z)];
    const {x:mx,z:mz,work}=exposed(parts[0].layers,cover);
    const angle=.5*Math.atan2(mz,mx);
    const direction=mz===0 ? (mx<0 ? [0,1] : [1,0]) : [Math.cos(angle),Math.sin(angle)];
    return {...mark,direction,strength:Math.hypot(mx,mz),work,height:h,cover};
  }
  function clear(tile,key,index) {
    if (!tile?.delete(index)) return;
    dirty(key,index);
    if (!tile.size) tiles.delete(key);
  }
  function record(x,z,h,dx,dz,work) {
    recordMoment(x,z,h,dx*dx-dz*dz,2*dx*dz,work);
  }
  function recordMoment(x,z,h,mx,mz,work) {
    const {key,index} = where(x,z);
    let tile = tiles.get(key);
    if (h <= 0) {clear(tile,key,index); return;}
    if (!(work > 0)) return;
    if (!tile) {tile = new Map(); tiles.set(key,tile);}
    const previous = tile.get(index);
    // A deposit works both the sole print and the gaps around it. Only
    // its new contribution starts at h. The older print stays underneath.
    const surface=depositWork(previous?.surface,coverHeight(previous,h),mx,mz,work,skinSide,h);
    store(tile,key,index,previous,h,surface,work);
  }
  function store(tile,key,index,previous,h,surface,work){
    // The mechanical relief used by the next press still responds only
    // to the bulk landing in this cell, independent of its optical spread.
    const mark=previous?.imprint ? {...previous,surface,strength:previous.strength*Math.exp(-work)} : {surface};
    mark.top=h;
    mark.bottom=Math.min(previous?.bottom??Infinity,Math.max(0,h-skinDepth));
    tile.set(index,mark);
    dirty(key,index);
  }
  function settle(x,z,h,samples=noCover,depth=0,work=0,slump=false,inventory){
    const {key,index}=where(x,z);
    const previous=tiles.get(key)?.get(index);
    if(!previous && !inventory && !samples.some((v,i)=>i%4===1 && v>0))return;
    if(!tiles.has(key))tiles.set(key,new Map());
    const tile=tiles.get(key);
    const surface=settleWork(previous?.surface,coverHeight(previous,h),depth,samples,slump,inventory);
    store(tile,key,index,previous,h,surface,work);
    const mark=tile.get(index);
    // A bulk height no longer bounds the depth of the local layers.
    // Keep the early-clear threshold conservative after uneven cover.
    let deepest=0;
    for(let k=0;k<samples.length;k+=4)deepest=Math.max(deepest,samples[k]);
    mark.bottom=Math.max(0,Math.min(h-deepest,mark.bottom+Math.min(0,depth-deepest)));
  }
  function impress(x,z,h,imprint,surface) {
    const {key,index}=where(x,z);
    if (h<=0) {clear(tiles.get(key),key,index); return;}
    if (!tiles.has(key)) tiles.set(key,new Map());
    const tile=tiles.get(key),base=Math.max(0,h-skinDepth);
    tile.set(index,{imprint,surface,elevation:h,base,strength:1,top:h,
      bottom:Math.min(base,tile.get(index)?.bottom??Infinity)});
    dirty(key,index);
  }
  function erode(x,z,heightAfter,slice) {
    const {key,index} = where(x,z), tile = tiles.get(key);
    const mark = tile?.get(index);
    if (!mark) return;
    if ((!slice && !mark.surface.stock && heightAfter <= mark.bottom) || heightAfter <= 0) {clear(tile,key,index); return;}
    if (slice || heightAfter < mark.top) {
      mark.surface=erodeWork(mark.surface,coverHeight(mark,heightAfter),slice);
      if(slice)mark.bottom=Math.max(0,mark.bottom-slice.depth);
      mark.top=heightAfter;
    }
    if (mark.strength>0 && heightAfter < mark.elevation) {
      mark.strength *= Math.max(0,heightAfter-mark.base)/(mark.elevation-mark.base);
      mark.elevation = heightAfter;
    }
    dirty(key,index);
  }
  function materialChanged(x,z,size,slice) {
    const {key,i,j} = where(x,z), tile = tiles.get(key);
    if (!tile) return;
    const count = Math.round(size/pitch);
    const loX = Math.floor((x-i*tileSize)/size)*count;
    const loZ = Math.floor((z-j*tileSize)/size)*count;
    function update(index) {
      if (!tile.has(index)) return;
      const cx = i*tileSize+(index%cells+.5)*pitch;
      const cz = j*tileSize+(Math.floor(index/cells)+.5)*pitch;
      erode(cx,cz,height('floor',cx,cz),slice);
    }
    if (count*count <= tile.size) {
      for (let v=loZ; v<loZ+count; v++) for (let u=loX; u<loX+count; u++) update(u+v*cells);
    } else {
      for (const index of tile.keys()) {
        const u = index%cells, v = Math.floor(index/cells);
        if (u>=loX && u<loX+count && v>=loZ && v<loZ+count) update(index);
      }
    }
  }
  return {cells,settle,record,recordMoment,impress,erode,materialChanged,sample,takeChanged(includeRetained = false) {
    if (includeRetained) {
      for (const [key,tile] of tiles) for (const index of tile.keys()) dirty(key,index);
    }
    const work = new Map(changed);
    changed.clear();
    return work;
  }};
}
