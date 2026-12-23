const skinDepth = .012;
function uncovered(elevation,h) {
  return Math.max(0,1-Math.max(0,h-elevation)/skinDepth);
}

// Contact can renew the surface on one side of the cell while leaving
// the other side under older dust. These samples keep their own height.
export function printExposure(mark,k) {
  const height=mark.imprint?.earlier?.[3*k];
  return height ? mark.printWeight*uncovered(height,mark.height) : mark.printStrength??mark.strength;
}

// Records only contacted floor cells. The depth of each imprint is measured
// from the same support as the settled mass, so cover has units of length.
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
  function exposure(mark,h) {
    return mark.strength*uncovered(mark.elevation,h);
  }
  function sample(x,z) {
    const {key,index} = where(x,z), mark = tiles.get(key)?.get(index);
    if (!mark) return null;
    const h=height('floor',x,z), result={...mark,strength:exposure(mark,h),height:h,uncoveredStrength:mark.strength};
    // The newer landing and the underlying print have distinct cover depths.
    // Work can weaken the print, but cannot bring it to the top of the bed.
    const print=mark.imprint;
    if (print) {
      result.printWeight=mark.strength*(print.printWeight??1);
      result.printStrength=result.printWeight*uncovered(print.printElevation??mark.elevation,h);
      result.backgroundStrength=mark.strength*uncovered(print.backgroundElevation??mark.elevation,h);
    }
    return result;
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
    // Double-angle components blend undirected furrows. Exponential decay
    // composes by distance when one drag is delivered in several events.
    const old = previous ? exposure(previous,h)*Math.exp(-work) : 0;
    const weight = -Math.expm1(-work);
    // A landing works the whole cell, including the gaps in a sole print.
    // Keep its moment separate from the contour until another shoe rubs it.
    // A uniform landing only needs one pair until a stroke splits it.
    const print=previous?.imprint;
    if (print && old>0) {
      const background=new Float32Array(print.background?.length??2);
      const carry=previous.strength*uncovered(print.backgroundElevation??previous.elevation,h)*Math.exp(-work);
      for (let k=0;k<background.length;k+=2) {
        background[k]=carry*(print.background?.[k]??0)+weight*mx;
        background[k+1]=carry*(print.background?.[k+1]??0)+weight*mz;
      }
      const printElevation=print.printElevation??previous.elevation;
      const printWeight=previous.strength*Math.exp(-work)*(print.printWeight??1);
      impress(x,z,h,{...print,background,backgroundElevation:h,printElevation,printWeight});
      return;
    }
    const [px,pz] = previous?.direction ?? [0,0];
    const axisX = old*(px*px-pz*pz) + weight*mx;
    const axisZ = old*2*px*pz + weight*mz;
    const strength = Math.hypot(axisX,axisZ);
    const angle = .5*Math.atan2(axisZ,axisX);
    const direction = axisZ === 0 ? (axisX < 0 ? [0,1] : [1,0]) : [Math.cos(angle),Math.sin(angle)];
    tile.set(index,{direction,elevation:h,bottom:Math.max(0,h-skinDepth),strength});
    dirty(key,index);
  }
  function impress(x,z,h,imprint) {
    const {key,index}=where(x,z);
    if (h<=0) {clear(tiles.get(key),key,index); return;}
    if (!tiles.has(key)) tiles.set(key,new Map());
    tiles.get(key).set(index,{imprint,elevation:h,bottom:Math.max(0,h-skinDepth),strength:1});
    dirty(key,index);
  }
  function erode(x,z,heightAfter) {
    const {key,index} = where(x,z), tile = tiles.get(key);
    const mark = tile?.get(index);
    if (!mark) return;
    if (heightAfter <= mark.bottom || heightAfter <= 0) {clear(tile,key,index); return;}
    if (heightAfter < mark.elevation) {
      mark.strength *= (heightAfter-mark.bottom)/(mark.elevation-mark.bottom);
      mark.elevation = heightAfter;
    }
    dirty(key,index);
  }
  function materialChanged(x,z,size) {
    const {key,i,j} = where(x,z), tile = tiles.get(key);
    if (!tile) return;
    const count = Math.round(size/pitch);
    const loX = Math.floor((x-i*tileSize)/size)*count;
    const loZ = Math.floor((z-j*tileSize)/size)*count;
    function update(index) {
      if (!tile.has(index)) return;
      const cx = i*tileSize+(index%cells+.5)*pitch;
      const cz = j*tileSize+(Math.floor(index/cells)+.5)*pitch;
      erode(cx,cz,height('floor',cx,cz));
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
  return {cells,record,recordMoment,impress,erode,materialChanged,sample,takeChanged(includeRetained = false) {
    if (includeRetained) {
      for (const [key,tile] of tiles) for (const index of tile.keys()) dirty(key,index);
    }
    const work = new Map(changed);
    changed.clear();
    return work;
  }};
}
