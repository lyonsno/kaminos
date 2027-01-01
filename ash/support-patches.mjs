import {partitionCut,strokePackingRate} from './packing.mjs';
import {landFootprint,mixFootprints,transferSlumps} from './scrape-transfer.mjs';
import {releaseScrapeLips} from './scrape-lips.mjs';
import {shoeSweep} from './mesh-underside.mjs';
import {pressCell} from './mesh-imprint.mjs';
import {createFloorHistory} from './floor-surface-history.mjs';
import {createFootprintSurface, pipeFootprintDepth} from './support-footprint.mjs';
import {intersectRailTile, pipeMetalHeight, supportPatchTile} from './support-patch-geometry.mjs';

const tileId = (i, j) => `${i},${j}`;
const clamp = (v, low, high) => Math.max(low, Math.min(high, v));
const thickness = (node, size) => (node?.volume ?? 0) / (size * size);
const adjacent = [[-1,0],[1,0],[0,-1],[0,1]];
const gravity = 2.4;

function quadrant(u, v, x, z, half) {
  const right = u >= x + half;
  const far = v >= z + half;
  return {index: Number(right) + 2 * Number(far), x: x + (right ? half : 0), z: z + (far ? half : 0)};
}

function replace(children, merge = true) {
  const volume = children.reduce((sum, child) => sum + (child?.volume ?? 0), 0);
  const closed=children.reduce((sum,c)=>sum+(c?.closed??0),0);
  if (volume === 0) return undefined;
  if (merge && children.every(child => child && !child.children && Math.abs(child.volume - volume / 4) <= volume * 1e-12 && Math.abs((child.closed??0)-closed/4)<=volume*1e-12)) {
    return {volume,closed};
  }
  return {volume, closed, leaves: children.reduce((sum, child) => sum + (child?.leaves ?? Number(Boolean(child))), 0), children};
}

function branch(node) {
  return node?.children?.slice() ?? Array.from({length: 4}, () => node && {volume: node.volume / 4, closed:(node.closed??0)/4});
}

function addMass(node, x, z, size, depth, u, v, volume, area, closed, changed) {
  if (depth === 0) {
    changed?.(x,z,size);
    return uniformAdd(node, volume, closed);
  }
  const half = size / 2;
  const hit = quadrant(u, v, x, z, half);
  const children = branch(node);
  children[hit.index] = addMass(children[hit.index], hit.x, hit.z, half, depth - 1, u, v, volume, area, closed, changed);
  return replace(children, !area || area(x, z, size) >= size * size * (1 - 1e-12));
}

function uniformAdd(node, volume, closed) {
  if (!node?.children) {
    const next = (node?.volume ?? 0) + volume;
    return next > 0 ? {volume: next,closed:Math.max(0,(node?.closed??0)+closed)} : undefined;
  }
  return replace(node.children.map(child => uniformAdd(child, volume / 4, closed/4)));
}

function pathContact(x, z, from, to) {
  const dx = to[0] - from[0], dz = to[2] - from[2];
  const square = dx * dx + dz * dz;
  const along = square > 0 ? clamp(((x - from[0]) * dx + (z - from[2]) * dz) / square, 0, 1)
    : Number(to[1] < from[1]);
  const cx = from[0] + dx * along, cz = from[2] + dz * along;
  return {cx, cz, distance: Math.hypot(x - cx, z - cz), bottom: Math.max(0, from[1] + along * (to[1] - from[1]))};
}

export function createFlumpf({
  tileSize = .64, depth = 5, rail = {x: 0, y: .45, z: .52, radius: .065, length: 1.55}, receivers = [], floorHistory = false, poreFraction = 0,
} = {}) {
  if (!(tileSize > 0 && Number.isFinite(tileSize)) || !Number.isSafeInteger(depth) || depth < 0 || depth > 16 ||
      (rail !== null && (!rail || ![rail.x, rail.y, rail.z, rail.radius, rail.length].every(Number.isFinite) ||
      (rail.segments!==undefined && (!Number.isSafeInteger(rail.segments) || rail.segments<4 || rail.segments%4!==0)) || rail.radius <= 0 || rail.length <= 0 || rail.y < 0))) throw Error('Invalid Flumpf supports');
  if (!Number.isFinite(poreFraction) || poreFraction<0 || poreFraction>=1) throw Error('Invalid ash pore fraction');
  rail = rail && Object.freeze({...rail});
  const railU = (rail?.length ?? 0) / 2, railV = (rail?.radius ?? 0) * Math.PI / 2;
  const footprints = receivers.map(receiver=>(receiver.createSurface??createFootprintSurface)(receiver,poreFraction));
  const railArea = (u, v, size) => Math.max(0, Math.min(u + size, railU) - Math.max(u, -railU)) *
    Math.max(0, Math.min(v + size, railV) - Math.max(v, -railV));
  const measuredHeight = (support, node, u, v, size) => {
    if (!node) return 0;
    return support === 'rail' ? node.volume / railArea(u, v, size) : thickness(node, size);
  };
  const pitch = tileSize / 2 ** depth;
  let history = floorHistory ? createFloorHistory(tileSize,pitch,height) : null;
  const supports = {floor: new Map(), rail: new Map()};
  const totals = {floor: 0, rail: 0};
  const dirty = new Map();
  const railGeometry = new Map();
  let airborne = [];
  let settledVolume = 0;
  let slopeWork = new Set();
  let stroke, ridge;
  let slumpedVolume = 0;
  let railShedVolume = 0;
  let footprintShedVolume = 0;

  function wakeSlope(i, j) {
    slopeWork.add(tileId(i, j));
    for (const [di,dj] of adjacent) slopeWork.add(tileId(i + di, j + dj));
  }

  function map(support) {
    if (!Object.hasOwn(supports, support)) throw Error('Unknown ash support');
    return supports[support];
  }

  // Track the actual quadtree leaves that changed, in global finest-cell indices.
  // A whole-tile invalidation dominates later edits.
  function changedFloor(x,z,size) {
    const i=Math.floor((x+size/2)/tileSize), j=Math.floor((z+size/2)/tileSize);
    const key='floor/'+tileId(i,j), previous=dirty.get(key);
    const x0=Math.round(x/pitch), z0=Math.round(z/pitch), cells=Math.round(size/pitch);
    const x1=x0+cells-1,z1=z0+cells-1;
    if (!previous) dirty.set(key,{support:'floor',i,j,bounds:{x0,z0,x1,z1}});
    else if(previous.bounds) {
      const b=previous.bounds;
      b.x0=Math.min(x0,b.x0); b.z0=Math.min(z0,b.z0);
      b.x1=Math.max(x1,b.x1); b.z1=Math.max(z1,b.z1);
    }
  }

  function write(support, i, j, node) {
    const id = tileId(i, j);
    const tiles = map(support);
    const old = tiles.get(id);
    if (old === node) return false;
    if (node) tiles.set(id, node);
    else tiles.delete(id);
    totals[support] += (node?.leaves ?? Number(Boolean(node))) - (old?.leaves ?? Number(Boolean(old)));
    settledVolume += (node?.volume ?? 0) - (old?.volume ?? 0) + (node?.closed??0) - (old?.closed??0);
    if (support === 'rail') {
      dirty.set(`rail/${id}`, {support,i,j});
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) railGeometry.delete(tileId(i + dx, j + dz));
    }
    return true;
  }

  function add(support, u, v, volume, level = depth) {
    const tiles = map(support);
    if (![u, v, volume].every(Number.isFinite) || volume <= 0 ||
        !Number.isInteger(level) || level < 0 || level > depth) throw Error('Invalid ash deposit');
    if (support === 'rail' && (Math.abs(u) >= railU || Math.abs(v) >= railV || level !== depth)) {
      throw Error('Ash contact lies outside the pipe support');
    }
    stroke=undefined;
    addAt(support, u, v, volume, level, tiles);
  }

  function addAt(support, u, v, volume, level, tiles = map(support), closed=0, slice, impact) {
    const i = Math.floor(u / tileSize), j = Math.floor(v / tileSize);
    // At an exact division, repeated quadtree bisection and floor(u/pitch)
    // can round to opposite leaves. Reuse the leaf that accepted this hit.
    const changed=impact ? (x,z,size)=>{
      impact.i=Math.round(x/pitch);
      impact.j=Math.round(z/pitch);
      changedFloor(x,z,size);
    } : changedFloor;
    write(support, i, j, addMass(tiles.get(tileId(i, j)), i * tileSize, j * tileSize, tileSize, level, u, v, volume,
      support === 'rail' ? railArea : null,closed,support === 'floor' ? changed : null));
    if (history && support === 'floor') {
      if(impact)history.materialChanged((impact.i+.5)*pitch,(impact.j+.5)*pitch,pitch);
      else history.materialChanged(u,v,tileSize / 2 ** level,slice);
    }
  }

  function height(support, u, v, readRatio=false) {
    if (support === 'rail' && (Math.abs(u) >= railU || Math.abs(v) >= railV)) {
      if (readRatio && typeof readRatio==='object') readRatio.closedDepth=0;
      return 0;
    }
    const i = Math.floor(u / tileSize);
    const j = Math.floor(v / tileSize);
    let x = i * tileSize;
    let z = j * tileSize;
    let size = tileSize;
    let node = map(support).get(tileId(i, j));
    while (node?.children) {
      size /= 2;
      const next = quadrant(u, v, x, z, size);
      x = next.x;
      z = next.z;
      node = node.children[next.index];
    }
    if (readRatio===true) return node?.volume ? node.closed/node.volume : 0;
    const h=measuredHeight(support,node,x,z,size);
    if (readRatio) readRatio.closedDepth=node?.volume ? h*node.closed/node.volume : 0;
    return h;
  }

  function railTile(i, j) {
    const id = tileId(i, j);
    if (!railGeometry.has(id)) railGeometry.set(id, supportPatchTile({tileSize, pitch, rail, height,poreFraction}, 'rail', i, j));
    return railGeometry.get(id);
  }

  function column(x, z, ceiling = Infinity, bottom = -Infinity) {
    const floor = height('floor', x, z);
    let result = {support:'floor', u:x, v:z, y:floor};
    for (const surface of footprints) {
      const hit = surface.contact(x,z,ceiling,bottom);
      if (hit && hit.y >= result.y) result = {support:'footprint', surface, ...hit, x, z};
    }
    const u = x - (rail?.x ?? 0);
    if (rail && Math.abs(u) < railU && ceiling >= rail.y) {
      const i = Math.floor(u / tileSize);
      const axial = [i];
      // The rendered endpoints are rounded to f32. At the shared endpoint,
      // either adjacent tile can contain the visible triangle.
      if (x <= Math.fround(rail.x + i * tileSize)) axial.push(i - 1);
      if (x >= Math.fround(rail.x + (i + 1) * tileSize)) axial.push(i + 1);
      const across = (z - rail.z) / rail.radius;
      let top = null;
      if (Math.abs(across) < 1) {
        const angle = Math.asin(across);
        const y = rail.y + pipeMetalHeight(rail,z-rail.z);
        if (y <= ceiling) top = {u, v: angle * rail.radius, y};
      }
      for (const column of axial) {
        for (let j = Math.floor(-railV / tileSize); j < Math.ceil(railV / tileSize); j++) {
          const tile = railTile(column, j);
          const hit = tile && intersectRailTile(tile, x, z, ceiling);
          if (hit && (!top || hit.y > top.y)) top = hit;
        }
      }
      if (top && top.y >= result.y) {
        return {support: 'rail', ...top, v: clamp(top.v, -railV + 1e-12, railV - 1e-12)};
      }
    }
    return result;
  }

  function depositColumn(x, z, volume, ceiling = Infinity, floorLevel = depth) {
    if (!Number.isFinite(volume) || volume<=0 || !Number.isInteger(floorLevel) || floorLevel<0 || floorLevel>depth)
      throw Error('Invalid ash deposit');
    stroke=undefined;
    const hit = column(x, z, ceiling);
    if (hit.support === 'footprint') {
      const parcel={volume,floorLevel};
      const parts=splitImpact(hit,parcel);
      if(parts)settleLandings(parts);
      else landOnFootprint(hit,parcel);
    }
    else if (hit.support === 'rail') landOnRail(hit,{volume,floorLevel});
    else add('floor',hit.u,hit.v,volume,floorLevel);
    return hit;
  }

  function emit({x, y, z, volume, closed=0, vx = 0, vy = -.08, vz = 0, floorLevel = depth}) {
    if (![x, y, z, volume, vx, vy, vz].every(Number.isFinite) || !Number.isFinite(closed) || closed<0 || closed>volume*poreFraction/(1-poreFraction)+volume*1e-10 || y < 0 || volume <= 0 ||
        !Number.isInteger(floorLevel) || floorLevel < 0 || floorLevel > depth) throw Error('Invalid airborne ash');
    airborne.push({x, y, z, volume, closed, vx, vy, vz, floorLevel});
  }

  function sweep(from, to, radius, shoe = null) {
    if (shoe) radius = shoe.radius;
    if (![from, to].every(point => Array.isArray(point) && point.length === 3 && point.every(Number.isFinite)) ||
        !(radius > 0 && Number.isFinite(radius))) throw Error('Invalid ash scrape');
    if (shoe && !history) history=createFloorHistory(tileSize,pitch,height);
    const loX = Math.floor((Math.min(from[0], to[0]) - radius) / tileSize);
    const hiX = Math.floor((Math.max(from[0], to[0]) + radius) / tileSize);
    const loZ = Math.floor((Math.min(from[2], to[2]) - radius) / tileSize);
    const hiZ = Math.floor((Math.max(from[2], to[2]) + radius) / tileSize);
    const tiles = [];
    const displaced = new Map(),frontBins = new Map();
    const landingLevel = shoe ? depth : Math.max(depth - 1, 0);
    // Until time advances, consecutive observations of a straight, level
    // slide describe ONE floor cut. Only remeasure overlapping cells, with
    // their pre-contact stock, and route the union through its actual lips.
    // A change of sole, pose or heading starts a new physical stroke.
    const level=shoe?.level;
    const continuing=stroke && level && shoe.map===stroke.map && shoe.yaw===stroke.yaw &&
      from.every((v,k)=>Math.abs(stroke.end[k]-v)<1e-12) &&
      level.x*stroke.x+level.z*stroke.z>0 &&
      Math.abs(level.x*stroke.z-level.z*stroke.x)<1e-10 &&
      (from[0]-stroke.start[0])*(to[0]-from[0])+(from[2]-stroke.start[2])*(to[2]-from[2])>0;
    if(!continuing)stroke=level && shoe.map ? {start:from.slice(),map:shoe.map,yaw:shoe.yaw,x:level.x,z:level.z,
      original:new Map(),cuts:new Map(),count:0,removed:0} : null;
    if(stroke)stroke.end=to.slice();
    const whole=continuing ? shoeSweep(shoe.map,stroke.start,to,shoe.yaw) : shoe;
    const floorCuts=shoe ? [] : null;
    const landingPitch = tileSize / 2 ** landingLevel;
    let removed = 0, compacted=0;
    const packingRate=poreFraction ? strokePackingRate(from,to,shoe?.soleOffsetAt) : null;
    let visited = 0, packets = 0, floorContact = false;

    const dx = to[0] - from[0], dz = to[2] - from[2];
    const span = Math.hypot(dx,dz);
    function displace(contact,u,v,top,volume,closed) {
      const nx = contact.distance > 1e-10 ? (u - contact.cx) / contact.distance : span > 0 ? -dz / span : 1;
      const nz = contact.distance > 1e-10 ? (v - contact.cz) / contact.distance : span > 0 ? dx / span : 0;
      const reach = radius + 1.6 * pitch + 1.15 * (radius - contact.distance);
      packet(contact.cx+nx*reach,contact.cz+nz*reach,top,volume,nx*.09,nz*.09,landingPitch,closed);
    }
    function packet(px,pz,top,volume,vx,vz,binPitch,closed,footprint,source) {
      const bins=source ? frontBins : displaced;
      const key = tileId(Math.floor(px/binPitch),Math.floor(pz/binPitch));
      const previous = bins.get(key);
      if (previous) {
        const fraction = (volume+closed)/(previous.volume+previous.closed+volume+closed);
        previous.vx += fraction*(vx-previous.vx);
        previous.vz += fraction*(vz-previous.vz);
        previous.y = Math.max(previous.y,top);
        if(footprint)previous.footprint=mixFootprints(previous.footprint,footprint,volume/(previous.volume+volume));
        previous.volume += volume;
        previous.closed += closed;
      }
      else bins.set(key, {x: px, z: pz, y: top, volume, closed, vx, vz, ...(footprint && {footprint})});
      if(source)(bins.get(key).sources??=[]).push(source);
      removed += volume;
    }
    function release(cuts,cellPitch,floor=false) {
      const speed=.24*Math.sqrt(gravity*cellPitch);
      releaseScrapeLips(cuts,cellPitch,(x,z,top,volume,dx,dz,closed,footprint,source)=>{
        packet(x,z,top,volume,dx*speed,dz*speed,cellPitch,closed,footprint,source);
      },floor ? {shoe,dx,dz,from,to,height} : null);
      const lift=.25*cellPitch,vy=.25*Math.sqrt(gravity*cellPitch);
      emitPackets(lift,vy);
      if(frontBins.size){
        ridge={map:shoe.map,end:to.slice(),dx,dz,first:airborne.length,sources:new Map()};
        emitPackets(lift,vy,frontBins);
      }
    }
    function emitPackets(lift,vy,bins=displaced) {
      for (const parcel of bins.values()) {
        parcel.y=Math.max(parcel.y,height('floor',parcel.x,parcel.z))+lift;
        if(parcel.sources){
          ridge.sources.set(parcel,parcel.sources);
          delete parcel.sources;
        }
        parcel.vy=vy;
        parcel.floorLevel=landingLevel;
        parcel.fromScrape=true;
        airborne.push(parcel);
      }
      packets+=bins.size;
      bins.clear();
    }
    function cut(node, x, z, size, level) {
      if (!node) return node;
      visited++;
      const u = x + size / 2, v = z + size / 2;
      const contact = pathContact(u, v, from, to);
      if (contact.distance > radius + size * Math.SQRT1_2) return node;
      const bottom = Math.max(0,shoe ? shoe.minY : Math.min(from[1],to[1]));
      // A single non-negative subcell can hold at most the full mass of its cell.
      if (shoe && !node.children && (shoe.maxY<0 || bottom>thickness(node,size)*16+1e-8)) return node;
      if (!shoe && !node.children && thickness(node,size) <= bottom - (history ? 1e-8 : 0)) return node;
      if (level > 0) {
        const half = size / 2;
        const children = branch(node);
        const next = children.map((child, n) => cut(child, x + (n % 2) * half, z + Math.floor(n / 2) * half, half, level - 1));
        if (next.every((child, n) => child === children[n])) return node;
        return replace(next);
      }
      if (contact.distance >= radius + (shoe ? size*Math.SQRT1_2 : 0)) return node;
      const key=stroke && tileId(Math.floor(u/pitch),Math.floor(v/pitch));
      const prior=continuing && stroke.original.get(key);
      const current=node;
      if(prior)node=prior.node;
      const area=size*size, ratio=(node.closed??0)/node.volume;
      let collapsed=0, carried=0;
      let pressed;
      // The imprint needs the displaced fraction before the shared probe
      // scratch is reused. Closing pores does not remove worked material.
      function partition(requested,rate){
        const volume=Math.min(requested,node.volume);
        if (packingRate) {
          ({collapsed,carried}=partitionCut(node.volume,volume,ratio,poreFraction,rate??packingRate(u,v,0,size)));
        }
        collapsed=Math.min(collapsed,volume);
        carried=clamp(carried,0,(node.closed??0)+collapsed);
        const eject=volume-collapsed;
        return {removed:eject/volume,material:(eject+carried)/((1+ratio)*volume)};
      }
      if (shoe) {
        const mark=prior ? prior.mark : history.sample(u,v);
        pressed=pressCell(prior ? whole : shoe,u,v,size,0,thickness(node,size),mark,null,true,partition,packingRate);
        if (!pressed) return current;
        if(stroke && !prior)stroke.original.set(key,{node,mark});
        floorContact=true;
        contact.bottom=pressed.mean;
        contact.cutTop=pressed.cutTop;
        contact.cutVolume=pressed.removed*area;
      }
      const volume = shoe ? Math.min(node.volume,contact.cutVolume) : Math.max(0,node.volume-contact.bottom*size*size);
      const retained = node.volume-volume;
      // Anchor cover to the same volume/area used by the next height
      // query. Rounding the mean separately can split one optical layer.
      if (pressed) history?.impress(u,v,retained/area,pressed.imprint,pressed.surface);
      if (!shoe && history && contact.bottom <= thickness(node,size) + 1e-8) {
        const h = retained / (size*size);
        if (volume > 0) history.erode(u,v,h);
        if (span > 0) {
          const along = ((u-from[0])*dx+(v-from[2])*dz)/span;
          const perpendicular = ((v-from[2])*dx-(u-from[0])*dz)/span;
          const chord = Math.sqrt(Math.max(0,radius*radius-perpendicular*perpendicular));
          const travel = Math.max(0,Math.min(span,along+chord)-Math.max(0,along-chord));
          history.record(u,v,h,dx/span,dz/span,travel / .025);
        }
      }
      if (volume <= 0) return node;
      changedFloor(x,z,size);
      if(!shoe || !history)partition(volume);
      const eject=volume-collapsed;
      if(stroke){
        const origin=stroke.original.get(key);
        compacted-=origin.collapsed??0;
        origin.collapsed=collapsed;
      }
      compacted+=collapsed;
      if (eject>0) {
        if (shoe) {
          const parcel={i:Math.floor(u/pitch),j:Math.floor(v/pitch),x:u,z:v,top:contact.cutTop,volume:eject,closed:carried,footprint:pressed.footprint};
          if(stroke)stroke.cuts.set(key,parcel);
          else floorCuts.push(parcel);
        } else displace(contact,u,v,0,eject,carried);
      }
      wakeSlope(Math.floor(u / pitch), Math.floor(v / pitch));
      return retained > 0 ? {volume: retained, closed:(node.closed??0)+collapsed-carried} : undefined;
    }

    function process(i, j, node) {
      if (i < loX || i > hiX || j < loZ || j > hiZ || !node) return;
      const next = cut(node, i * tileSize, j * tileSize, tileSize, depth);
      if (write('floor', i, j, next)) tiles.push(tileId(i, j));
    }
    if ((hiX - loX + 1) * (hiZ - loZ + 1) <= supports.floor.size) {
      for (let j = loZ; j <= hiZ; j++) for (let i = loX; i <= hiX; i++) {
        process(i, j, supports.floor.get(tileId(i, j)));
      }
    } else {
      for (const [id, node] of supports.floor) process(...id.split(',').map(Number), node);
    }
    // The moving lip can push its loose ridge again. Re-evaluate its
    // sources as side exits get closer, without cutting or packing twice.
    // A lift, reversal or different tool leaves the packets in free flight.
    if(!continuing && ridge && shoe && shoe.map===ridge.map &&
       from.every((v,k)=>Math.abs(ridge.end[k]-v)<1e-12) &&
       dx*ridge.dx+dz*ridge.dz>0 && span>=Math.abs(to[1]-from[1])){
      const carry=[];
      let bulk=0,top=-Infinity;
      for(const [parcel,sources] of ridge.sources){
        carry.push(...sources);
        bulk+=parcel.volume;
        top=Math.max(top,parcel.y);
      }
      if(to[1]+(shoe.map.sampledMinY??shoe.map.minY)<=top){
        airborne.splice(ridge.first,ridge.sources.size);
        if(stroke){
          stroke.carry=carry;
          stroke.removed=bulk;
        }else{
          floorCuts.push(...carry);
          removed-=bulk;
        }
      }
    }
    ridge=undefined;
    let raisedRemoved=0;
    if(stroke){
      // Replace only the launches of this still-unadvanced floor cut.
      // Raised receivers and independently emitted packets stay intact.
      if(stroke.count)airborne.splice(stroke.first,stroke.count);
      stroke.first=airborne.length;
      // Opposing lips can feed a single bin. Resolve the same outlet
      // first regardless of the order in which the tool reached them.
      const cuts=Array.from(stroke.cuts.values());
      if(stroke.carry)cuts.push(...stroke.carry);
      release(cuts.sort((a,b)=>a.j-b.j || a.i-b.i),pitch,true);
      const total=removed;
      removed-=stroke.removed;
      stroke.removed=total;
      const priorCount=stroke.count;
      stroke.count=packets;
      packets-=priorCount;
    } else if (shoe) release(floorCuts,pitch,true);
    else emitPackets(.045,.2);
    if (shoe) for (const surface of footprints) {
      // The fixed casting accepts fallout only. A shoe can still cut
      // the floor and the pressable receivers sharing its field.
      if (surface.kind==='casting') continue;
      const cuts=[];
      compacted+=surface.press(shoe,from,to,(cell,volume,top,closed)=>{
        cuts.push({i:cell.i,j:cell.j,x:cell.x,z:cell.z,top,volume,closed});
        settledVolume-=volume+closed;
        raisedRemoved+=volume;
      },packingRate);
      release(cuts,surface.pitch);
    }
    return {removed, compacted, raisedRemoved, tiles, visited, packets, floorContact};
  }

  function landOnRail(hit, parcel) {
    const {u, v} = hit;
    const u0 = Math.floor(u / pitch) * pitch;
    const v0 = Math.floor(v / pitch) * pitch;
    const area = railArea(u0, v0, pitch);
    const midArc = (Math.max(v0, -railV) + Math.min(v0 + pitch, railV)) / 2;
    const midAxial = (Math.max(u0, -railU) + Math.min(u0 + pitch, railU)) / 2;
    const holdingDepth = pipeFootprintDepth(railU - Math.abs(midAxial), rail.radius, midArc / rail.radius);
    const overflow = Math.max(0, area * (height('rail', u, v) - holdingDepth) + parcel.volume);
    const retained = parcel.volume - overflow;
    const oldBulk=area*height('rail',u,v);
    const mixedRatio=((parcel.closed??0)+oldBulk*height('rail',u,v,true))/(oldBulk+parcel.volume);
    const spillClosed=overflow*mixedRatio, closedDelta=(parcel.closed??0)-spillClosed;
    if (retained !== 0 || closedDelta!==0) addAt('rail',u,v,retained,depth,supports.rail,closedDelta);
    if (overflow > 0) {
      railShedVolume += overflow;
      const angle = Math.abs(v) / rail.radius;
      const side = Math.sign(v) || Math.sign(parcel.vz) || 1;
      airborne.push({
        x: rail.x + u, y: hit.y, z: rail.z + side * (rail.radius + holdingDepth) * Math.sin(angle),
        volume: overflow, closed:spillClosed, floorLevel: parcel.floorLevel,
        slide: {angle, side, radius: rail.radius + holdingDepth, speed: .16},
      });
    }
    return Math.max(0, retained);
  }

  function slideOnRail(parcel, dt) {
    const {angle, side, radius, speed} = parcel.slide;
    const nextSpeed = speed + gravity * Math.sin(angle) * dt;
    const nextAngle = angle + (speed + nextSpeed) * .5 * dt / radius;
    if (nextAngle < Math.PI / 2) {
      const clearance = railU - Math.abs(parcel.x - rail.x);
      const surfaceRadius = rail.radius + Math.min(radius - rail.radius, pipeFootprintDepth(clearance, rail.radius, nextAngle));
      return {
        ...parcel, y: Math.min(parcel.y, rail.y + surfaceRadius * Math.cos(nextAngle)),
        z: rail.z + side * surfaceRadius * Math.sin(nextAngle),
        slide: {...parcel.slide, angle: nextAngle, speed: nextSpeed},
      };
    }
    // Detach on the downhill side, below the pipe's upward receiving surface.
    const fall = Math.max(0, dt - (Math.PI / 2 - angle) * radius / ((speed + nextSpeed) * .5));
    return {
      x: parcel.x, y: rail.y - nextSpeed * fall - 1e-7, z: rail.z + side * (rail.radius + .045 * fall),
      vx: 0, vy: -nextSpeed, vz: side * .045, volume: parcel.volume, closed:parcel.closed, floorLevel: parcel.floorLevel,
    };
  }

  // A cut describes fractions of a packet. Each moving fragment keeps
  // that same immutable record. Only its volume and closed space divide.
  function carryCut(source,fragment){
    if(source?.fromScrape){
      fragment.fromScrape=true;
      fragment.footprint=source.footprint;
    }
    return fragment;
  }

  function splitImpact(hit,parcel) {
    const {surface,cell,x,z}=hit;
    const parts=surface.impactShares?.(cell,x,z,parcel);
    if(!parts)return;
    // Give rounding residue to the largest share. A positive parent can
    // have children too small to represent, even after a valid split.
    let bulk=parcel.volume,space=parcel.closed??0;
    const pieces=[];
    parts.sort((a,b)=>a.weight-b.weight);
    for(const part of parts){
      const {cell,weight,region}=part,last=part===parts.at(-1);
      const volume=last ? bulk : Math.min(bulk,parcel.volume*weight);
      if(!volume)continue;
      const closed=volume===bulk ? space : Math.min(space,(parcel.closed??0)*weight);
      pieces.push({hit:{support:'footprint',surface,cell,x,z,region,y:hit.y},
        parcel:carryCut(parcel,{volume,closed,floorLevel:parcel.floorLevel})});
      bulk-=volume;space-=closed;
    }
    return pieces;
  }

  function landOnFootprint(hit, parcel, capacity) {
    const {surface,cell,x,z}=hit;
    const retained = surface.land(cell,parcel.volume,parcel.closed,x,z,capacity,hit.region);
    const closed=parcel.closed??0,stored=closed*(retained/parcel.volume);
    settledVolume += retained+stored;
    const excess = parcel.volume - retained;
    if (excess > 0) {
      return retained+startFootprintGlide(surface,cell,x,z,excess,parcel.floorLevel,closed-stored,hit.y,hit.region,parcel);
    }
    return retained;
  }

  function startFootprintGlide(surface,cell,x,z,volume,floorLevel,closed,fromY,region,source) {
    let target=surface.transfer(cell,cell.next,x,z,fromY,region,volume,closed);
    // A blocked share stays at its contact. Retry that landing alone
    // on the next advance, without duplicating any retained fraction.
    if(target.blocked)target={...target,x,z,y:target.startY,destination:cell,region};
    if(target.retained){
      settledVolume+=volume+closed;
      return volume;
    }
    airborne.push(carryCut(source,{
      x,z,y:target.startY??cell.y+cell.thickness,volume,closed,floorLevel,glide:{surface,cell,target},
    }));
    return 0;
  }

  function glideOnFootprint(parcel, dt, pending, landings) {
    const {surface,cell,target} = parcel.glide;
    // A cast lip can turn several times in one step. Traverse the segments
    // along the metal before resuming free fall at the open end.
    let stride=.8*dt;
    if(target.via){
      let cursor=parcel.glide.cursor??0;
      while(cursor<target.via.length){
        const q=target.via[cursor];
        const dx=q.x-parcel.x,dy=q.y-parcel.y,dz=q.z-parcel.z;
        const length=Math.hypot(dx,dy,dz);
        if(length>stride){
          const t=stride/length;
          pending.push({...parcel,x:parcel.x+t*dx,y:parcel.y+t*dy,z:parcel.z+t*dz,
            glide:{...parcel.glide,cursor}});
          return;
        }
        parcel={...parcel,x:q.x,y:q.y,z:q.z};
        stride-=length;cursor++;
      }
      parcel.glide={...parcel.glide,cursor};
    }
    // Neighbouring deposits can redirect a later landing. Keep the
    // destination chosen for this glide until the packet arrives.
    const next = target.destination ?? cell.next;
    const dx = target.x - parcel.x, dz = target.z - parcel.z;
    const remaining = target.via ? Math.hypot(dx,target.y-parcel.y,dz) : Math.hypot(dx,dz);
    const y = target.shed || target.destination ? target.y : cell.drop || next.i===undefined ? cell.y : next.y+next.thickness;
    if (remaining > stride) {
      const fraction = stride / remaining;
      pending.push({
        ...parcel, x:parcel.x + dx * fraction, z:parcel.z + dz * fraction,
        y:parcel.y + (y - parcel.y) * fraction,
      });
    } else if (target.shed || cell.drop) {
      if(target.shed)footprintShedVolume+=parcel.volume;
      pending.push(carryCut(parcel,{
        x:target.x, z:target.z, y:y - 1e-7,
        vx:0, vy:-.08, vz:0, volume:parcel.volume, closed:parcel.closed, floorLevel:parcel.floorLevel,dir:target.dir,
      }));
    } else if (target.destination || next.i !== undefined) {
      landings.push({hit:{support:'footprint',surface,cell:next,x:target.x,z:target.z,y,region:target.region}, parcel});
    } else {
      const exitX = next.x - cell.x, exitZ = next.z - cell.z;
      footprintShedVolume += parcel.volume;
      pending.push({
        x:next.x, z:next.z, y:cell.y - 1e-7, volume:parcel.volume,closed:parcel.closed,
        vx:.25 * exitX / surface.pitch, vz:.25 * exitZ / surface.pitch, vy:-.08,
        floorLevel:parcel.floorLevel,
      });
    }
  }

  function wakeLanding(u, v, level) {
    const count = 2 ** (depth - level);
    const i = Math.floor(u / (count * pitch)) * count;
    const j = Math.floor(v / (count * pitch)) * count;
    if (count === 1) {
      wakeSlope(i, j);
      return;
    }
    // A uniform addition changes the gradient only at the footprint boundary.
    const edge = count - 1;
    for (let offset = 0; offset < count; offset++) {
      wakeSlope(i + offset, j);
      wakeSlope(i + offset, j + edge);
      wakeSlope(i, j + offset);
      wakeSlope(i + edge, j + offset);
    }
  }

  function advance(dt,exitPlane) {
    if (!(dt > 0 && Number.isFinite(dt))) throw Error('Invalid ash timestep');
    stroke=undefined;
    const previous=ridge;
    ridge=undefined;
    if (!active()) return 0;
    const pending = [];
    const landings = [];
    for (const parcel of airborne) {
      if (parcel.glide) {
        glideOnFootprint(parcel, dt, pending, landings);
        continue;
      }
      if (parcel.slide) {
        pending.push(slideOnRail(parcel, dt));
        continue;
      }
      const x = parcel.x + parcel.vx * dt, z = parcel.z + parcel.vz * dt;
      const vy = Math.max(-1.2, parcel.vy - gravity * dt);
      const y = parcel.y + (parcel.vy + vy) * .5 * dt;
      const hit = vy < 0 ? column(x, z, parcel.y, y) : null;
      if (hit && y <= hit.y) {
        const parts=hit.support==='footprint' && splitImpact(hit,parcel);
        if(parts)landings.push(...parts);
        else landings.push({hit,parcel});
      } else {
        const next={...parcel,x,y,z,vy};
        // An optional thin screen can deflect grains that cleared it.
        // Use the crossing, so a falling grain gets exactly one impulse.
        if(exitPlane && parcel.y>=exitPlane.y && y<exitPlane.y)exitPlane.deflect(next);
        // Leading packets were emitted together, so their surviving
        // subsequence is still contiguous. Landing ends this contact.
        const sources=previous?.sources.get(parcel);
        if(sources){
          ridge??={...previous,first:pending.length,sources:new Map()};
          ridge.sources.set(next,sources);
        }
        pending.push(next);
      }
    }
    airborne = pending;
    const landed=settleLandings(landings);
    for (const surface of footprints) surface.relax((cell,volume,closed,point)=>{
      settledVolume -= volume+closed;
      if(point.shed){
        footprintShedVolume+=volume;
        airborne.push({x:point.x,z:point.z,y:point.y-1e-7,vx:0,vy:-.08,vz:0,volume,closed,floorLevel:depth});
      }else startFootprintGlide(surface,cell,point.x,point.z,volume,depth,closed);
    });
    relaxSlopes();
    return landed;
  }

  function settleLandings(landings) {
    let landed=0;
    // Every hit saw the same surface. Reserve its share of that clearance
    // before any landing can change the stock here or at the outlet.
    let groups,lips;
    for(const landing of landings){
      const {hit,parcel}=landing;
      if(!hit.surface?.landingRoom)continue;
      groups??=new Map();
      let group=groups.get(hit.cell);
      if(!group){
        group={room:hit.surface.landingRoom(hit.cell),volume:0};
        groups.set(hit.cell,group);
      }
      group.volume+=parcel.volume;
    }
    const firstSpill=airborne.length;
    for (const landing of landings) {
      const group=groups?.get(landing.hit.cell);
      const {hit,parcel}=landing;
      if (hit.support === 'rail') {
        landed += landOnRail(hit, parcel);
      } else if (hit.support === 'footprint') {
        const capacity=group && group.volume>group.room ? parcel.volume*(group.room/group.volume)
          : group ? parcel.volume : undefined;
        landed += landOnFootprint(hit, parcel, capacity);
      } else {
        addAt('floor', hit.u, hit.v, parcel.volume, parcel.floorLevel,supports.floor,parcel.closed??0,
          null,parcel.footprint && hit);
        wakeLanding(hit.u, hit.v, parcel.floorLevel);
        landed += parcel.volume;
      }
    }
    // All simultaneous overflow leaves the resolved pile, including
    // the first packet emitted while filling the available clearance.
    let blocked;
    for(let i=firstSpill;i<airborne.length;i++){
      const q=airborne[i],cell=q.glide?.cell;
      if(q.glide?.target.blocked)blocked=q;
      if(cell && groups?.has(cell))q.y=q.glide.target.startY??cell.y+cell.thickness;
    }
    // All hits saw the same surface. Cover it once at the final height,
    // with the work-weighted axis of the material landing in this step.
    if(history)for(const {hit,parcel} of landings){
      if(hit.support==='floor' && parcel.fromScrape && parcel.footprint)
        receiver(lips??=new Map(),hit.i,hit.j).depth+=parcel.volume/(pitch*pitch);
    }
    if(history)for(const {hit,parcel} of landings){
      if(hit.support==='floor' && parcel.fromScrape)markLip(hit,parcel,lips??=new Map());
    }
    if (lips) for (const {x,z,h,mx,mz,work,samples,depth,fineWork,inventory} of lips.values()) {
      if(samples || depth)history.settle(x,z,h,samples,depth,fineWork,false,inventory);
      if(work)history.recordMoment(x,z,h,mx/work,mz/work,work);
    }
    // Report only after all simultaneous hits have an owner.
    if(blocked)throw Error('blocked runoff at '+[blocked.x,blocked.y,blocked.z]);
    return landed;
  }

  function receiver(lips,i,j){
    const key=tileId(i,j);
    if(!lips.has(key)){
      const x=(i+.5)*pitch,z=(j+.5)*pitch,h=height('floor',x,z);
      lips.set(key,{x,z,h,mx:0,mz:0,work:0,depth:0,fineWork:0});
    }
    const cell=lips.get(key);
    return cell.h>0 ? cell : null;
  }

  // A mesh packet spans neighbouring texels even when all its bulk
  // remains in one cell. Unprofiled landings keep their former extent.
  function markLip(hit,parcel,lips) {
    const speed = Math.hypot(parcel.vx,parcel.vz);
    if (!speed && !parcel.footprint) return;
    const size = tileSize / 2**parcel.floorLevel;
    const count = Math.round(size/pitch);
    const work = (parcel.volume/(size*size))/.012 * speed/.09;
    if(parcel.footprint){
      const cell=receiver(lips,hit.i,hit.j);
      cell.fineWork+=work;
      landFootprint(hit,parcel,pitch,(i,j)=>receiver(lips,i,j));
      return;
    }
    if (!(work>0)) return;
    const dx=parcel.vx/speed,dz=parcel.vz/speed;
    const ux = Math.floor(hit.u/size)*count, uz = Math.floor(hit.v/size)*count;
    for (let j=0;j<count;j++) for (let i=0;i<count;i++) {
      const lip=receiver(lips,ux+i,uz+j);
      if(!lip)continue;
      lip.mx+=work*(dx*dx-dz*dz);
      lip.mz+=work*2*dx*dz;
      lip.work+=work;
    }
  }

  function relaxSlopes() {
    if(!slopeWork.size)return;
    const work=slopeWork;
    slopeWork=new Set();
    // Measure every slide on the same bed, before any neighbor can
    // receive ash or dilute the packing of a donor in this step.
    const slopes=[],cells=new Map(),limit=1.05*pitch;
    function endpoint(i,j){
      const key=tileId(i,j);
      let c=cells.get(key);
      if(!c){
        c={i,j,degree:0,volume:0,closed:0};
        cells.set(key,c);
      }
      c.degree++;
      return c;
    }
    for(const id of work){
      const [i,j]=id.split(',').map(Number);
      const u=(i+.5)*pitch,v=(j+.5)*pitch;
      const h=height('floor',u,v);
      if(h<=limit+.001)continue;
      for(const [di,dj] of adjacent){
        const x=(i+di+.5)*pitch,z=(j+dj+.5)*pitch;
        const excess=h-height('floor',x,z)-limit;
        if(excess<=.001)continue;
        const from=endpoint(i,j),to=endpoint(i+di,j+dj);
        from.ratio??=poreFraction ? height('floor',u,v,true) : 0;
        slopes.push({from,to,excess});
      }
    }
    // One isolated pair splits its excess equally. At a junction
    // bound both the total loss and total gain by half the steepest
    // excess, even when all four neighbors feed the same low spot.
    for(const {from,to,excess} of slopes){
      const volume=.5*excess*pitch*pitch/Math.max(from.degree,to.degree);
      const carried=volume*from.ratio;
      from.volume-=volume;
      from.closed-=carried;
      to.volume+=volume;
      to.closed+=carried;
      if(history){
        const mean=volume/(pitch*pitch);
        (from.exits??=[]).push({to,mean});
        from.outflow=(from.outflow??0)+mean;
        to.inflow=(to.inflow??0)+mean;
      }
      slumpedVolume+=volume;
    }
    if(history && slopes.length)transferSlumps(cells,history,pitch);
    for(const {i,j,volume,closed,slice,gain,inflow,mark} of cells.values()){
      const x=(i+.5)*pitch,z=(j+.5)*pitch;
      // Equal inflow and outflow can replace the surface even where
      // the bulk height is unchanged. Remove the old layer first.
      if(slice && gain)history.erode(x,z,mark.height-slice.depth,slice);
      addAt('floor',x,z,volume,depth,supports.floor,closed,gain ? undefined : slice);
      if(gain)history.settle(x,z,height('floor',x,z),gain,inflow,0,true);
      wakeSlope(i,j);
    }
  }

  function patches(support) {
    const out = [];
    function visit(node, u, v, size) {
      if (!node) return;
      if (!node.children) {out.push({u, v, size, volume: node.volume, ...(poreFraction && {closed:node.closed}), height: measuredHeight(support, node, u, v, size)});return;}
      const half = size / 2;
      node.children.forEach((child, n) => visit(child, u + (n % 2) * half, v + Math.floor(n / 2) * half, half));
    }
    for (const [key, node] of map(support)) {
      const [i,j] = key.split(',').map(Number);
      visit(node, i * tileSize, j * tileSize, tileSize);
    }
    return out;
  }

  function active() {
    return airborne.length > 0 || slopeWork.size > 0 || footprints.some(surface=>surface.pending > 0);
  }

  return {
    tileSize,pitch,poreFraction,rail,footprints,
    packingAt(support,u,v) {return poreFraction ? height(support,u,v,true)*(1-poreFraction)/poreFraction : 0;}, get floorHistory() {return history;}, railTile, add, column, depositColumn, height, patches, emit, sweep, advance,
    active,
    settlement() {return {queuedSlopeCells: slopeWork.size, slumpedVolume, railShedVolume, footprintShedVolume};},
    patchCount(support) {map(support);return totals[support];},
    hasTile(support, i, j) {return map(support).has(tileId(i, j));},
    get parcels() {return airborne;},
    volume: () => settledVolume + airborne.reduce((sum, p) => sum + p.volume+(p.closed??0), 0),
    takeDirty(includeRetained = false) {
      if (includeRetained) {
        for (const [support, tiles] of Object.entries(supports)) {
          for (const id of tiles.keys()) {
            const [i,j] = id.split(',').map(Number);
            dirty.set(support+'/'+id,{support,i,j});
          }
        }
      }
      const work = [...dirty.values()];
      dirty.clear();
      return work;
    },
  };
}
