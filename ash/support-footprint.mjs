import {impactShares,rememberLanding,landingProfile,landingSources,firstRim} from './landing-history.mjs';
import {measureLandingPress} from './landing-press.mjs';
import {partitionCut} from './packing.mjs';
import {pressCell} from './mesh-imprint.mjs';
import {coatingHeight,cutHeight,imprintSide,remainingCeiling,triangleHeight,unfilledCut} from './coating-contact.mjs';

import {sampleReceiverContour,coatContour,matchedContour,contourAt,separateMetal} from './receiver-contour.mjs';

const cardinal = [[-1,0],[1,0],[0,-1],[0,1]];
const sub=f=>Math.max(0,Math.min(imprintSide-1,Math.floor(f*imprintSide)));
// The final positions are Float32, including inside the cell. Comparing
// analytic UVs at a vertical tooth can pick the other wall of the cut.
function samplesAt(x,lo,hi){
  for(let k=1;k<imprintSide;k++){
    const edge=Math.fround(lo+(k/imprintSide)*(hi-lo));
    if(x<edge)return [k-1];
    if(x===edge)return [k-1,k];
  }
  return [imprintSide-1];
}
// In the gap between an analytic boundary and its rounded position,
// evaluate the edge of the piece actually drawn at the impact.
const sampleUV=(t,i)=>Math.max(i/imprintSide,Math.min(t,(i+1)/imprintSide));
const directions = [...cardinal,[-1,-1],[1,-1],[-1,1],[1,1]];
export const ashRepose = .85;
export const coatingBlockSide = 8;

export function pipeFootprintDepth(axialClearance, radius, angle) {
  // The projected width left before the ash reaches the side of the pipe.
  return ashRepose * Math.max(0, Math.min(axialClearance, radius * (1 - Math.abs(Math.sin(angle)))));
}

export function createFootprintSurface({id, pitch, minX, minZ, width, depth, sample, measuredContour=false, bareMaxY=Infinity},poreFraction=0) {
  if (typeof id !== 'string' || !id || !Number.isFinite(pitch) || pitch <= 0 ||
      ![minX,minZ].every(Number.isFinite) || ![width,depth].every(n => Number.isSafeInteger(n) && n > 0) ||
      typeof sample !== 'function') throw Error('Invalid ash receiving footprint');
  const cells = new Array(width * depth);
  const occupied = new Set();
  const neighbors = (i, j) => i >= 0 && i < width && j >= 0 && j < depth ? cells[i + j * width] : undefined;
  const area = pitch * pitch;
  const maxX = minX + width*pitch, maxZ = minZ + depth*pitch;
  const left = Math.min(minX,Math.fround(minX)), right = Math.max(maxX,Math.fround(maxX));
  const front = Math.min(minZ,Math.fround(minZ)), back = Math.max(maxZ,Math.fround(maxZ));
  const queues = [];
  const dirtyBlocks=new Map();
  const blockCols=Math.ceil(width/coatingBlockSide);
  let unstable = new Set();

  // Shared eighth-cell probes are static in receiver space. A falling grain
  // pays for a cell's contour once, even across subsequent deposits and cuts.
  const metalSamples=new Map();
  function sampleGrid(i,j) {
    const key=i+j*(8*width+1);
    if(!metalSamples.has(key)) metalSamples.set(key,sample(minX+i*pitch/8,minZ+j*pitch/8));
    return metalSamples.get(key);
  }

  for (let j = 0; j < depth; j++) for (let i = 0; i < width; i++) {
    const x = minX + (i + .5) * pitch, z = minZ + (j + .5) * pitch;
    let anchorU=.5,anchorV=.5;
    let y = measuredContour ? sampleGrid(8*i+4,8*j+4) : sample(x,z);
    if(measuredContour && !Number.isFinite(y)) {
      y=-Infinity;
      for(const du of [-.25,.25])for(const dv of [-.25,.25]) {
        const hit=sampleGrid(8*i+4+8*du,8*j+4+8*dv);
        if(Number.isFinite(hit) && hit>y){y=hit;anchorU=.5+du;anchorV=.5+dv;}
      }
    }
    if (Number.isFinite(y)) cells[i + j * width] = {i, j, x, z, y, anchorU, anchorV, thickness:0, closed:0, distance:Infinity, next:null};
  }

  function canTraverse(from, to, di, dj) {
    return to && to.y - from.y <= ashRepose * pitch * Math.hypot(di,dj) &&
      (!di || !dj || (neighbors(from.i + di, from.j) && neighbors(from.i, from.j + dj)));
  }

  // Trace shortest routes back from spill edges. Diagonal moves cost one grid
  // step too, which makes the distance a conservative estimate of radius.
  for (const cell of cells) {
    if (!cell) continue;
    const opening = cardinal.find(([di,dj]) => !neighbors(cell.i+di,cell.j+dj));
    if (!opening) continue;
    const [di,dj] = opening;
    cell.distance = .5 * pitch;
    cell.next = {x:cell.x + di * pitch,z:cell.z + dj * pitch};
    queues.push(cell);
  }
  for (let index = 0; index < queues.length; index++) {
    const next = queues[index];
    for (const [di,dj] of directions) {
      const cell = neighbors(next.i + di, next.j + dj);
      if (cell?.distance === Infinity && canTraverse(cell, next, -di, -dj)) {
        const drop = cell.y - next.y > ashRepose * pitch * Math.hypot(di,dj);
        cell.distance = drop ? .5 * pitch : next.distance + pitch;
        cell.drop = drop;
        cell.next = next;
        queues.push(cell);
      }
    }
  }

  // An enclosed pocket can fill to its lip before runoff crosses it.
  // The second pass connects pockets to the same acyclic outlet graph.
  for (let index = 0; index < queues.length; index++) {
    const next = queues[index];
    for (const [di,dj] of directions) {
      const cell = neighbors(next.i + di, next.j + dj);
      if (cell?.distance !== Infinity) continue;
      cell.distance = next.distance + pitch;
      cell.spillY = Math.max(next.y, next.spillY ?? -Infinity);
      cell.next = next;
      queues.push(cell);
    }
  }

  function invalidateCoating(cell,topology=false) {
    // Height and coverage use adjacent cells; shared lighting normals add one more cell.
    const bx0=Math.floor(Math.max(0,cell.i-2)/coatingBlockSide), bz0=Math.floor(Math.max(0,cell.j-2)/coatingBlockSide);
    const bx1=Math.floor(Math.min(width-1,cell.i+2)/coatingBlockSide), bz1=Math.floor(Math.min(depth-1,cell.j+2)/coatingBlockSide);
    for(let bz=bz0;bz<=bz1;bz++)for(let bx=bx0;bx<=bx1;bx++) {
      const key=bx+bz*blockCols, old=dirtyBlocks.get(key);
      if(old===null)continue;
      if(topology && bx===Math.floor(cell.i/coatingBlockSide) && bz===Math.floor(cell.j/coatingBlockSide))
        dirtyBlocks.set(key,null);
      else if(!old)dirtyBlocks.set(key,{x0:cell.i-2,x1:cell.i+3,z0:cell.j-2,z1:cell.j+3});
      else {
        old.x0=Math.min(old.x0,cell.i-2);old.x1=Math.max(old.x1,cell.i+3);
        old.z0=Math.min(old.z0,cell.j-2);old.z1=Math.max(old.z1,cell.j+3);
      }
    }
  }

  function change(cell, delta, closed=0, pressed=false) {
    if (!delta && !closed) return;
    const wasWet=cell.thickness>0;
    // Bulk outflow takes a well-mixed share of the surviving material.
    if(delta<0 && cell.banks && !pressed){
      const keep=1+delta/cell.thickness;
      for(const bank of cell.banks){
        bank.fixed*=keep;
        bank.live*=keep;
        bank.weight=bank.fixed+bank.live;
        bank.liveClosed*=keep;
        bank.bedClosed*=keep;
        if(bank.bed)for(const [p,amount] of bank.bed)bank.bed.set(p,amount*keep);
      }
    }
    if(pressed && cell.banks){
      // Sum surviving layers directly. Subtracting the large swept bank
      // from the whole can erase a small deposit across a slot.
      cell.banks=cell.banks.filter(bank=>bank.weight>0);
      cell.thickness=cell.closed=0;
      for(const bank of cell.banks){
        cell.thickness+=bank.weight;
        cell.closed+=bank.bedClosed+bank.liveClosed;
      }
    }else{
      cell.thickness+=delta;
      cell.closed=Math.max(0,cell.closed+closed);
    }
    if (!measuredContour && cell.mark && cell.thickness < cell.mark.elevation) {
      if (cell.thickness <= cell.mark.bottom) delete cell.mark;
      else {
        cell.mark.strength *= (cell.thickness-cell.mark.bottom)/(cell.mark.elevation-cell.mark.bottom);
        cell.mark.elevation=cell.thickness;
      }
    }
    if (cell.thickness > 0) occupied.add(cell);
    else {
      occupied.delete(cell);
      cell.offsetU=cell.offsetV=cell.covUU=cell.covUV=cell.covVV=0;
      delete cell.banks;
    }
    unstable.add(cell);
    invalidateSamples(cell,true);
    invalidateCoating(cell,wasWet!==(cell.thickness>0));
  }

  function invalidateSamples(cell,wake=false) {
    cell.lobes=null;
    for (let dj=-1; dj<=1; dj++) for (let di=-1; di<=1; di++) {
      const neighbor = neighbors(cell.i+di,cell.j+dj);
      if (!neighbor) continue;
      neighbor.quad = null;
      // A seam lobe can use the fresh moments on the other side.
      if(neighbor.hasJoint)neighbor.lobes=null;
      if(measuredContour){
        neighbor.samples=null;
        neighbor.sources=null;
        neighbor.nearby=true;
      }
      if (wake && (!di || !dj) && neighbor.thickness > 0) unstable.add(neighbor);
    }
  }

  // The receiver is static for the lifetime of its chart. Reuse exact mesh
  // samples across adjacent cells and later deposits on the same fitting.
  const cornerSamples=new Map();
  // A local cut changes the remaining stock. Preserve the height envelope
  // outside the cut rather than shrinking the entire cell and its neighbors.
  function envelopeDepth(cell) {
    if(measuredContour)return cell.thickness;
    return cell.thickness+unfilledCut(cell.mark?.imprint,cell.thickness);
  }
  // The sampled metal and its subdivisions are independent of which
  // cells hold stock. Probe lazily so untouched hardware stays cheap.
  function probe(cell) {
    if(cell && cell.contour===undefined){
      const i=8*cell.i,j=8*cell.j;
      cell.bare=[sampleGrid(i,j),sampleGrid(i+8,j),sampleGrid(i,j+8),sampleGrid(i+8,j+8)]
        .map(h=>Number.isFinite(h) ? h : cell.y);
      cell.contour=sampleReceiverContour(cell,pitch,sample,sampleGrid,cell.bare);
    }
  }
  function hasCoating(cell) {
    if(cell.thickness>0)return true;
    if(!measuredContour || !cell.nearby)return false;
    cell.sources??=landingSources(neighbors,cell);
    return cell.sources.length>0;
  }
  function partitionFaces(cell,quad) {
    if(!(cell.mesh.parts>1))return;
    quad.parts=Array.from({length:cell.mesh.parts},()=>({...quad,faces:[]}));
    quad.faces.forEach((tri,i)=>{
      tri.part=cell.mesh.triangles[i].part;
      quad.parts[tri.part].faces.push(tri);
    });
  }
  function metalMesh(cell) {
    if(!cell.mesh){
      for(const [i,j] of directions)probe(neighbors(cell.i+i,cell.j+j));
      cell.mesh=matchedContour(cell,neighbors,cell.bare,sampleGrid);
    }
    return cell.mesh;
  }
  function measuredGeometry(cell) {
    probe(cell);
    const bare=cell.bare,positions=[];
    for(let k=0;k<4;k++)positions.push(Math.fround(minX+(cell.i+k%2)*pitch),
      bare[k],Math.fround(minZ+(cell.j+(k>>1))*pitch));
    const quad={bare,positions,envelope:envelopeDepth(cell),highestTop:Math.max(...bare)};
    if(hasCoating(cell)){
      const sources=cell.sources??=landingSources(neighbors,cell);
      quad.faces=coatContour(metalMesh(cell),landingProfile(neighbors,pitch,cell,sources,ashRepose));
      quad.coated=false;
      for(const tri of quad.faces)for(const p of tri){
        if(p.coverage>0)quad.coated=true;
        quad.highestTop=Math.max(quad.highestTop,p.top);
      }
      partitionFaces(cell,quad);
    }else if(cell.contour){
      quad.faces=cell.contour.triangles;
      for(const tri of quad.faces)for(const p of tri)quad.highestTop=Math.max(quad.highestTop,p.base);
    }
    return quad;
  }
  function geometry(cell) {
    if (cell.quad) return cell.quad;
    if(measuredContour)return cell.quad=measuredGeometry(cell);
    const positions = [], bare = [];
    let atMargin=false;
    for (const [du,dv] of [[-1,-1],[1,-1],[-1,1],[1,1]]) {
      let base = 0, thickness = 0, samples = 0, wet = 0, sloped = false;
      for (const dx of [0,du]) for (const dz of [0,dv]) {
        const neighbor = neighbors(cell.i+dx,cell.j+dz);
        if (neighbor && Math.abs(neighbor.y-cell.y) <= .8 * pitch) {
          base += neighbor.y;
          thickness += envelopeDepth(neighbor);
          samples++;
          if (neighbor.thickness>0) wet++;
          if (neighbor.y!==cell.y) sloped=true;
        }
      }
      base/=samples;
      const i=cell.i+(du+1)/2, j=cell.j+(dv+1)/2;
      const x=minX+i*pitch, z=minZ+j*pitch;
      if (sloped || samples<4) {
        const key=i+j*(width+1);
        if (!cornerSamples.has(key)) cornerSamples.set(key,sample(x,z));
        const hit=cornerSamples.get(key);
        // A ray beyond the lip can hit a lower shelf. Stay on this sheet.
        if (Number.isFinite(hit) && Math.abs(hit-base)<=.8*pitch) base=hit;
      }
      const exposed=wet<4;
      atMargin ||= exposed;
      bare.push(Math.fround(base));
      positions.push(Math.fround(x),Math.fround(base+(exposed ? 0 : thickness/samples)),Math.fround(z));
    }
    const top=[positions[1],positions[4],positions[7],positions[10]];
    // The rim lands on the receiver. A sparse cell still has a loaded
    // centre; the four triangles through it describe both tool and ash contact.
    const envelope=envelopeDepth(cell);
    const crown=atMargin && cell.thickness>0
      ? Math.max(0,envelope-(top[1]-bare[1]+top[2]-bare[2])*.5) : 0;
    const highestTop=Math.max(...top,(top[1]+top[2])*.5+crown);
    cell.quad = {positions,bare,top,crown,envelope,highestTop};
    return cell.quad;
  }

  // A bare chart may have a mesh bound before its first detailed probe.
  // Include the Float32 corner heights used in the rendered triangles.
  const bareTop=Math.max(bareMaxY,Math.fround(bareMaxY));
  function contact(x,z,ceiling,bottom=-Infinity) {
    if (x < left || x > right || z < front || z > back) return null;
    const i = Math.floor((x-minX)/pitch), j = Math.floor((z-minZ)/pitch);
    let hit = null;
    const ii = [i], jj = [j];
    // Float32 corners in the displayed mesh can straddle the analytic grid.
    if (x <= Math.fround(minX + i*pitch)) ii.push(i-1);
    if (x >= Math.fround(minX + (i+1)*pitch)) ii.push(i+1);
    if (z <= Math.fround(minZ + j*pitch)) jj.push(j-1);
    if (z >= Math.fround(minZ + (j+1)*pitch)) jj.push(j+1);
    for (const v of jj) for (const u of ii) {
      const candidate = neighbors(u,v);
      if (!candidate || (bottom>bareTop+1e-7 && !hasCoating(candidate))) continue;
      const quad = geometry(candidate);
      // The coating envelope includes measured ridges and the centre
      // crown. A scrape can only lower it. Keep the contact calculation
      // for the step that actually crosses it, including at a seam.
      if (bottom>quad.highestTop+1e-7) continue;
      const {positions:p,bare} = quad;
      if (x < p[0] || x > p[3] || z < p[2] || z > p[8]) continue;
      const dx = (x-p[0])/(p[3]-p[0]), dz = (z-p[2])/(p[8]-p[2]);
      // Both surfaces share the triangulation. A center-height sample is
      // unable to represent either half of a sloped cell.
      const face=quad.faces && contourAt(quad.faces,dx,dz);
      if(quad.faces && !face)continue;
      const baseY = face ? face.base : triangleHeight(bare,dx,dz);
      let ashY=baseY;
      if (candidate.thickness || quad.coated) {
        const mark=exposedMark(candidate,face?.part);
        if(face && (mark || quad.parts && candidate.marks)){
          const xs=samplesAt(x,p[0],p[3]),zs=samplesAt(z,p[2],p[8]);
          for(const j of zs)for(const i of xs){
            // Component numbers are local to a tooth. An unrestricted
            // triangle lookup can choose the other side even at a UV tie.
            const piece=quad.parts ? contourAt(quad.faces,sampleUV(dx,i),sampleUV(dz,j),i,j) : face;
            if(!piece)continue;
            const cut=quad.parts ? candidate.marks[piece.part] : mark;
            const limit=remainingCeiling(cut,candidate.thickness,i+j*imprintSide);
            ashY=Math.max(ashY,limit===Infinity ? face.top : cutHeight(piece.top,piece.base,limit,piece));
          }
        }else{
          ashY=face ? face.top : coatingHeight(quad,dx,dz,
            remainingCeiling(mark,candidate.thickness,sub(dx)+sub(dz)*imprintSide));
        }
      }
      const y = ashY <= ceiling ? ashY : baseY;
      if (y <= ceiling && (!hit || y >= hit.y)) hit = {cell:candidate,y};
    }
    return hit;
  }

  function cellArea(cell) {
    if(measuredContour)probe(cell);
    return area*(cell.contour?.fraction??1);
  }
  function room(cell) {
    let limit = ashRepose * cell.distance;
    if (cell.next.i !== undefined && !cell.drop) {
      const neighborTop = cell.next.y + cell.next.thickness;
      const stride = Math.hypot(cell.next.x - cell.x, cell.next.z - cell.z);
      limit = Math.min(limit, Math.max(0, neighborTop + ashRepose * stride - cell.y));
    }
    limit = Math.max(limit, (cell.spillY ?? cell.y) - cell.y);
    return Math.max(0,limit-cell.thickness)*cellArea(cell);
  }

  function incident(i,j){
    const cell=neighbors(i,j);
    probe(cell);
    return cell;
  }

  function land(cell, volume, closed=0, x=cell.x, z=cell.z, capacity=room(cell),region) {
    const area=cellArea(cell);
    if(!area || !volume)return 0;
    const retained=Math.min(volume,capacity);
    if(retained>0){
      // A direct bulk seed may lack coordinates. Slides and slope
      // transfers supply the point reached from the incoming side.
      const centre=x===cell.x && z===cell.z;
      const u=centre ? cell.anchorU-.5 : (x-cell.x)/pitch;
      const v=centre ? cell.anchorV-.5 : (z-cell.z)/pitch;
      const packed=closed*(retained/volume);
      rememberLanding(cell,u,v,retained/area,measuredContour,packed,incident,region,metalMesh);
      change(cell,retained/area,packed);
    }
    return retained;
  }

  function contactCoordinate(value,origin,index){
    const lo=Math.fround(origin+index*pitch),hi=Math.fround(origin+(index+1)*pitch);
    return (value-lo)/(hi-lo);
  }

  // Follow a bulk transfer or overflow glide from its actual side.
  // If the destination centre is beyond a rim, land halfway along
  // the contiguous strip we entered. An earlier gap sheds the load.
  function transfer(cell,next,x,z){
    if(!measuredContour)return next;
    probe(cell);
    const outlet=next.i===undefined;
    if(!outlet)probe(next);
    const di=next.i-cell.i,dj=next.j-cell.j;
    if(!cell.contour && !next.contour && !(di && dj))return next;
    // All shares remember the original impact. Begin transfer on
    // this owner's side of the common edge. A rounded contact can
    // lie just outside the nominal lip, so preserve its admitted UV.
    let a=.5+(x-cell.x)/pitch,b=.5+(z-cell.z)/pitch;
    if(cell.contour && !contourAt(cell.contour.triangles,a,b)){
      const pu=contactCoordinate(x,minX,cell.i),pv=contactCoordinate(z,minZ,cell.j);
      if(contourAt(cell.contour.triangles,pu,pv)){a=pu;b=pv;}
    }
    const u=cell.i+Math.max(0,Math.min(1,a)),v=cell.j+Math.max(0,Math.min(1,b));
    x=cell.x+(u-cell.i-.5)*pitch;
    z=cell.z+(v-cell.j-.5)*pitch;
    const dx=(next.x-x)/pitch,dz=(next.z-z)/pitch;
    const tx=di ? 1-.5/Math.abs(dx) : 0,tz=dj ? 1-.5/Math.abs(dz) : 0;
    const entry=Math.max(tx,tz);
    const at=t=>({x:x+t*dx*pitch,z:z+t*dz*pitch});
    // Detach below the metal at the exit. A sloping sheet can be
    // lower here than at its centre and would catch the same ash again.
    function shed(t,from){
      const a=u+t*dx-from.i,b=v+t*dz-from.j;
      const face=from.contour && contourAt(from.contour.triangles,a,b);
      const y=face ? face.base : triangleHeight(from.bare,a,b);
      const point=at(t);
      // A vertical fall keeps its world x/z. Use the same rounded
      // corners as contact at that point or the same sheet can catch
      // its own runoff indefinitely on a slope.
      const pu=contactCoordinate(point.x,minX,from.i);
      const pv=contactCoordinate(point.z,minZ,from.j);
      const bare=from.contour ? contourAt(from.contour.triangles,pu,pv)?.base : triangleHeight(from.bare,pu,pv);
      const matched=contourAt(metalMesh(from).triangles,pu,pv);
      return {...point,shed:true,y:Math.min(y,bare??y,matched?.base??y)};
    }
    const end=firstRim(cell,u,v,dx,dz);
    if(outlet)return end<=1 ? shed(end,cell) : next;
    if(end<=entry+1e-12)return shed(end,cell);
    let from=cell;
    if(di && dj && tx!==tz){
      const via=tx<tz ? neighbors(next.i,cell.j) : neighbors(cell.i,next.j);
      if(!via)return shed(Math.min(tx,tz),cell);
      probe(via);
      const lip=firstRim(via,u,v,dx,dz);
      if(lip<=entry+1e-12)return shed(lip,via);
      from=via;
    }
    if(!next.contour)return next;
    const lip=firstRim(next,u,v,dx,dz);
    const t=(entry+Math.min(1,lip))/2;
    if(lip<=entry || !contourAt(next.contour.triangles,u+t*dx-next.i,v+t*dz-next.j))
      return shed(entry,from);
    return lip<=1 ? at(t) : next;
  }

  function relax(spill) {
    const work = unstable;
    if (!work.size) return;
    unstable = new Set();
    // Read the whole active front at the same instant. A neighbor that
    // receives material this tick can pass it on only on the next tick.
    const donors=[],receivers=new Map(),runoff=[];
    for (const cell of work) {
      if(!cell.thickness)continue;
      let sum=0,depth=0;
      let downhill;
      for (const [di,dj] of cardinal) {
        const neighbor = neighbors(cell.i+di,cell.j+dj);
        if (!neighbor || Math.abs(neighbor.y-cell.y) > ashRepose*pitch) continue;
        const excess = cell.y+cell.thickness-neighbor.y-neighbor.thickness-ashRepose*pitch;
        if (excess <= .001) continue;
        sum+=excess;
        depth=Math.max(depth,excess*.5);
        (downhill??=[]).push({neighbor,excess});
      }
      if(!sum)continue;
      // Share the steepest pair's half-step among all downhill faces.
      // Four exits cannot each withdraw half of the same deposit.
      depth=Math.min(depth,cell.thickness);
      const share=depth/cell.thickness;
      donors.push({cell,depth,closed:cell.closed*share});
      const volume=depth*cellArea(cell);
      for(const {neighbor,excess} of downhill){
        const fraction=excess/sum;
        function route(amount,packed,point){
          if(point.shed){runoff.push({cell,amount,packed,point});return;}
          let group=receivers.get(neighbor);
          if(!group)receivers.set(neighbor,group={volume:0,moves:[]});
          group.volume+=amount;
          group.moves.push({amount,packed,point});
        }
        if(cell.banks)for(const b of cell.banks){
          const x=cell.x+pitch*(b.region.anchor ? b.region.anchor.u-.5 : b.offsetU);
          const z=cell.z+pitch*(b.region.anchor ? b.region.anchor.v-.5 : b.offsetV);
          route(volume*fraction*(b.weight/cell.thickness),
            (b.liveClosed+b.bedClosed)*fraction*share,transfer(cell,neighbor,x,z));
        }else route(volume*fraction,cell.closed*fraction*share,neighbor);
      }
    }
    for(const {cell,depth,closed} of donors)change(cell,-depth,-closed);
    // Reserve clearance for competing moves together, before any credit.
    for(const [cell,group] of receivers)group.keep=Math.min(1,room(cell)/group.volume);
    for(const [cell,{moves,keep}] of receivers)for(const {amount,packed,point} of moves){
      const retained=land(cell,amount,packed,point.x,point.z,amount*keep);
      if(amount>retained)runoff.push({cell,amount:amount-retained,packed:packed*((amount-retained)/amount),point});
    }
    for(const {cell,amount,packed,point} of runoff)spill(cell,amount,packed,point);
  }

  function exposedMark(cell,part=0) {
    const m=measuredContour ? cell.marks?.[part] : cell.mark;
    if(!m)return null;
    return {...m,strength:m.strength*Math.max(0,1-Math.max(0,cell.thickness-m.elevation)/.012)};
  }

  return {
    id, pitch, width, depth, blockCols, area, cellArea, poreFraction, neighbors, land, contact, relax, transfer,
    impactShares:measuredContour ? (cell,x,z)=>impactShares(cell,x,z,pitch,incident,metalMesh) : null,
    landingRoom:measuredContour ? room : null,
    press(sweep,from,to,displace,packingRate=null) {
      const lo=(a,b,origin)=>Math.max(0,Math.floor((Math.min(a,b)-sweep.radius-origin)/pitch));
      const hi=(a,b,origin,count)=>Math.min(count-1,Math.floor((Math.max(a,b)+sweep.radius-origin)/pitch));
      const x0=lo(from[0],to[0],minX),x1=hi(from[0],to[0],minX,width);
      const z0=lo(from[2],to[2],minZ),z1=hi(from[2],to[2],minZ,depth);
      const touched=[];
      let compacted=0;
      for (let j=z0;j<=z1;j++) for (let i=x0;i<=x1;i++) {
        const cell=neighbors(i,j);
        if (!cell || !hasCoating(cell)) continue;
        const quad=geometry(cell);
        if(measuredContour && !quad.coated)continue;
        if(measuredContour && cell.contour && !cell.mesh.parts){
          separateMetal(cell.mesh);
          partitionFaces(cell,quad);
        }
        const pieces=quad.parts??[quad];
        for(let part=0;part<pieces.length;part++){
          const result=pressCell(sweep,cell.x,cell.z,pitch,cell.y,cell.thickness,exposedMark(cell,part),pieces[part]);
          if(result)touched.push({cell,part,result});
        }
      }
      // Every collision in the stroke samples the same pre-contact surface.
      const pack=(cell,depth,cut,closed)=>{
        if(!packingRate || !cut)return {collapsed:0,carried:0};
        const area=cellArea(cell);
        return partitionCut(depth*area,cut*area,closed/(depth*area),poreFraction,
          packingRate(cell.x,cell.z,cell.y,pitch));
      };
      const debits=measuredContour ? measureLandingPress(touched,neighbors,geometry,pitch,ashRepose,pack)
        : new Map(touched.map(({cell,result})=>[cell,result]));
      for (const [cell,result] of debits) {
        // When every contributor was cleared, transfer the exact remaining
        // stock. Summing the layer debits can strand a rounding residue.
        const cleared=measuredContour && cell.banks.every(bank=>bank.weight===0);
        const cutDepth=cleared ? cell.thickness : Math.min(cell.thickness,result.removed);
        const volume=cutDepth*cellArea(cell);
        const part=measuredContour ? result : pack(cell,cell.thickness,cutDepth,cell.closed);
        if(cleared)part.carried=cell.closed+part.collapsed;
        change(cell,-cutDepth,cleared ? -cell.closed : part.collapsed-part.carried,true);
        compacted+=part.collapsed;
        if (volume>part.collapsed) displace(cell,volume-part.collapsed,result.cutTop,part.carried);
      }
      for(const {cell,part,result} of touched){
        const mark={imprint:result.imprint,elevation:cell.thickness,bottom:Math.max(0,cell.thickness-.012),strength:1};
        if(measuredContour){
          (cell.marks??=[])[part]=!result.expired &&
            (cell.thickness || unfilledCut(result.imprint,cell.thickness)>0) ? mark : null;
        }else if(cell.thickness)cell.mark=mark;
        else delete cell.mark;
        if(!debits.get(cell)?.removed){
          // A new surface mark changes the profile even without local mass loss.
          invalidateSamples(cell);
          invalidateCoating(cell);
        }
      }
      return compacted;
    },
    exposedMark, coating:geometry, hasCoating,
    quad(cell) {return geometry(cell).positions;},
    get pending() {return unstable.size;},
    locate(x,z) {return neighbors(Math.floor((x - minX) / pitch), Math.floor((z - minZ) / pitch));},
    crown(minY) {
      let best;
      for (const cell of cells) {
        if (!cell || cell.y < minY || cell.spillY !== undefined) continue;
        if (!best || cell.distance > best.distance || (cell.distance === best.distance && cell.y > best.y)) best = cell;
      }
      return best;
    },
    occupied: () => [...occupied],
    get count() {return occupied.size;},
    get changed() {return dirtyBlocks.size>0;},
    acknowledge() {dirtyBlocks.clear();},
    takeDirtyBlocks(reconstruct) {
      if (reconstruct) for(const cell of occupied) {
        if(measuredContour)invalidateCoating(cell,true);
        else dirtyBlocks.set(Math.floor(cell.i/coatingBlockSide)+Math.floor(cell.j/coatingBlockSide)*blockCols,null);
      }
      const blocks=[...dirtyBlocks];
      dirtyBlocks.clear();
      return blocks;
    },
  };
}
