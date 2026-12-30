import {MeshStandardNodeMaterial} from '../lib/three.webgpu.js';
import {BufferGeometry, Float32BufferAttribute, Uint8BufferAttribute, Vector3, Group, Mesh} from '../lib/three.core.js';

import {clipFace,coatingFaces,coatingCorners,coatingHeight,coatingTop,coatingTriangles,remainingCeiling,triangleHeight,unfilledCut} from './coating-contact.mjs';
import {createFloorHistoryMaterials} from './floor-history-material.mjs';
import {createSurfaceInspection} from './surface-inspection.mjs';
import {applyPacking,scrapeGrainMaterial} from './scrape-grain-material.mjs';
import {contourSubcell} from './receiver-contour.mjs';
import {copyFloorRange,queueUpload,updateCoatingDraw,overwriteCoatingRegion} from './coating-draw.mjs';
import {coatingBlockSide} from './support-footprint.mjs';
import {supportPatchTile} from './support-patch-geometry.mjs';

import {applyDepositFringe,depthCoverage,footprintCoverage,FLOOR_COVERAGE_TAG,floorDepthBias} from './deposit-fringe.mjs';

const cornersUV = [[0,0],[1,0],[0,1],[1,1]];
function appendQuad(indices,a,b,c,d,center) {
  if (center === undefined) indices.push(a,c,b,b,c,d);
  else indices.push(a,c,center,c,d,center,d,b,center,b,a,center);
}

function appendPressedFace(indices,vertex,triangle,ceiling) {
  const append=polygon=>{
    if (polygon.length<3) return;
    const first=vertex(polygon[0].u,polygon[0].v);
    let previous=vertex(polygon[1].u,polygon[1].v);
    for (let i=2;i<polygon.length;i++) {
      const next=vertex(polygon[i].u,polygon[i].v);
      indices.push(first,previous,next);
      previous=next;
    }
  };
  if (Array.isArray(ceiling)) {
    for (const face of coatingFaces(triangle,ceiling))
      if (face.some(p=>p.h>p.base+1e-12)) append(face);
    return;
  }
  // Where the sole goes through metal there is no exposed ash to draw.
  const wet=clipFace(triangle,p=>ceiling-p.base);
  if (wet.length<3 || wet.every(p=>p.base>=ceiling)) return;
  if (wet.some(p=>p.top>ceiling) && wet.some(p=>p.top<ceiling)) {
    append(clipFace(wet,p=>ceiling-p.top));
    append(clipFace(wet,p=>p.top-ceiling));
  } else append(wet);
}

// Adjacent cells keep separate optical attributes even at the same position.
// Average lighting normals only across intact coating at the same elevation.
function smoothCoatingCorners(geometry,corners) {
  const {position,normal} = geometry.attributes;
  for (const indices of corners.values()) {
    if (indices.length < 2) continue;
    for (let i=0;i<indices.length;i++) {
      const first=indices[i];
      if (first===-1) continue;
      const y=position.getY(first);
      let x=normal.getX(first), up=normal.getY(first), z=normal.getZ(first);
      for (let j=i+1;j<indices.length;j++) {
        const next=indices[j];
        if (next!==-1 && position.getY(next)===y) {
          x+=normal.getX(next); up+=normal.getY(next); z+=normal.getZ(next);
        }
      }
      const length=Math.hypot(x,up,z) || 1;
      for (let j=i;j<indices.length;j++) {
        const next=indices[j];
        if (next!==-1 && position.getY(next)===y) {
          normal.setXYZ(next,x/length,up/length,z/length);
          indices[j]=-1;
        }
      }
    }
  }
}

function makeFootprintSurface(surface,showHistory,block,bounds=null) {
  if(surface.coatingTriangles){
    const {positions,indices,coverage,packing}=surface.coatingTriangles(block);
    return geometryFor(positions,indices,coverage,packing);
  }
  const intactCorners=new Map();
  function shareNormal(key,index) {
    const group=intactCorners.get(key);
    if (group) group.push(index);
    else intactCorners.set(key,[index]);
  }
  const positions = [], indices = [], colors = [], shear = [], packing = [], coverage = [];
  function appendCell(cell,quad=surface.coating(cell),part=0) {
    if(quad.parts){
      quad.parts.forEach((piece,i)=>appendCell(cell,piece,i));
      return;
    }
    const center = depthCoverage(cell.thickness), corners = quad.positions;
    // A measured shoulder can span an empty cell. Its vertex coverage
    // already encodes the taper, so no occupancy mask may clip it again.
    if(quad.faces && !quad.coated)return;
    let dry=0;
    const sameLevel = (di,dj,bit) => {
      const n = surface.neighbors(cell.i+di,cell.j+dj);
      if (n && Math.abs(n.y-cell.y)<=.8*surface.pitch) {
        if(n.thickness>0)return depthCoverage(n.thickness);
        dry|=bit;
      } else if(!quad.faces)dry|=bit;
      return 0;
    };
    const west=sameLevel(-1,0,1), east=sameLevel(1,0,2), south=sameLevel(0,-1,4), north=sameLevel(0,1,8);
    const sw=sameLevel(-1,-1,16), se=sameLevel(1,-1,32), nw=sameLevel(-1,1,64), ne=sameLevel(1,1,128);
    const rim = [(center+west+south+sw)/4, (center+east+south+se)/4,
      (center+west+north+nw)/4, (center+east+north+ne)/4];
    const solid = rim.every(value => value === 255);
    const exposed = quad.faces ? 0 : dry & (15 | (west && south ? 16 : 0) | (east && south ? 32 : 0)
      | (west && north ? 64 : 0) | (east && north ? 128 : 0));
    const degree = surface.poreFraction && cell.thickness ? cell.closed/(cell.thickness*surface.cellArea(cell))*(1-surface.poreFraction)/surface.poreFraction : 0;
    const mark = surface.exposedMark(cell,part);
    const imprint = mark?.strength>0 ? mark.imprint : null;
    const physicalCut=unfilledCut(mark?.imprint,cell.thickness)>0;
    const n = imprint || physicalCut ? Math.sqrt(mark.imprint.relief.length) : 1;
    for (let j=0;j<n;j++) for (let i=0;i<n;i++) {
      const k = j*n+i;
      const ceiling=remainingCeiling(mark,cell.thickness,k);
      const tint = imprint ? 1-mark.strength*(.11*imprint.worked[k]/255+Math.min(.30,Math.max(0,-imprint.relief[k]/surface.pitch))) : 1;
      const vertex = (u,v,face=null) => {
        const y=face ? (face.h ?? face.top) : coatingHeight(quad,u,v,ceiling);
        positions.push(corners[0]+u*(corners[3]-corners[0]),y,corners[2]+v*(corners[8]-corners[2]));
        let density;
        if (face) {
          density=face.coverage===undefined ? depthCoverage(y-face.base) : 255*face.coverage;
          // A clipped layer has the opacity of what remains, independent
          // of the discarded mound which once stood above the sole.
          if(y<face.top)density=depthCoverage(y-face.base);
        }
        else {
          let scale=1;
          if (ceiling!==Infinity) {
            const base=triangleHeight(quad.bare,u,v), top=coatingTop(quad,u,v);
            if (top>base) scale=depthCoverage(cell.thickness*(y-base)/(top-base))/Math.max(1,center);
          }
          const across=(1-v)*((1-u)*rim[0]+u*rim[1])+v*((1-u)*rim[2]+u*rim[3]);
          // Taper an isolated coating from its loaded centre to its shared corners.
          const weight=1-2*Math.max(Math.abs(u-.5),Math.abs(v-.5));
          density=(across+(center-(rim[0]+rim[1]+rim[2]+rim[3])/4)*weight)*scale;
        }
        // Move the optical centre toward the retained hits. This bubble
        // vanishes on all four seams, including an edge opened by a new
        // neighbor. Preserve the measured cut and the actual metal outline.
        const shift=exposed ? .4*16*u*(1-u)*v*(1-v) : 0;
        const s=shift ? u-shift*cell.offsetU : u, t=shift ? v-shift*cell.offsetV : v;
        coverage.push(Math.round(Math.max(0,Math.min(255,density))),Math.round(255*s),Math.round(255*t),exposed);
        if (surface.poreFraction) packing.push(degree);
        if (showHistory) {
          colors.push(tint,tint,tint);
          shear.push((imprint?.shear?.[2*k]??0)*(mark?.strength??0),(imprint?.shear?.[2*k+1]??0)*(mark?.strength??0));
        }
        return positions.length/3-1;
      };
      if(quad.faces && n===1 && ceiling===Infinity){
        // Undisturbed triangles share positions, depth and lighting. A cut
        // keeps independent vertices and optical history on either side.
        const indicesByPoint=new Map();
        for(const triangle of quad.faces){
          // Keep the slot through changes of spread, including fully dry
          // triangles. Their coverage and physical elevation are both zero.
          if(cell.thickness ? triangle.every(p=>!p.loaded) : triangle.every(p=>!p.coverage))continue;
          for(const p of triangle){
            let index=indicesByPoint.get(p);
            if(index===undefined){
              index=vertex(p.u,p.v,p);
              indicesByPoint.set(p,index);
              const uEdge=p.u===0 || p.u===1, vEdge=p.v===0 || p.v===1;
              if(uEdge || vEdge){
                const x=cell.i+p.u,z=cell.j+p.v;
                shareNormal(uEdge && vEdge ? x+z*(surface.width+1) : x+'/'+z,index);
              }
            }
            indices.push(index);
          }
        }
        continue;
      }
      if(quad.faces){
        const cuts=Array.isArray(ceiling) ? ceiling : [{cap:ceiling,remaining:1}];
        for(const polygon of contourSubcell(quad.faces,i,j,n))for(const face of coatingFaces(polygon,cuts)){
          if(face.length<3 || face.every(p=>p.h<=p.base))continue;
          const start=positions.length/3;
          for(const p of face)vertex(p.u,p.v,p);
          for(let t=2;t<face.length;t++)indices.push(start,start+t-1,start+t);
        }
        continue;
      }
      if (ceiling!==Infinity) {
        const points=coatingCorners(quad,i,j);
        for (const ids of coatingTriangles(i,j)) appendPressedFace(indices,vertex,ids.map(id=>points[id]),ceiling);
        continue;
      }
      const a = positions.length/3;
      for (const [du,dv] of cornersUV) {
        if (n===1) {
          const key=cell.i+du+(cell.j+dv)*(surface.width+1);
          const index=positions.length/3;
          shareNormal(key,index);
        }
        vertex((i+du)/n,(j+dv)/n);
      }
      const extra = (!solid || quad.crown>0) && n===1;
      if (extra) vertex(.5,.5);
      if (quad.crown && n>1 && i===j) indices.push(a,a+2,a+3,a,a+3,a+1);
      else appendQuad(indices,a,a+1,a+2,a+3,extra ? a+4 : undefined);
    }
  }
  let x0=(block%surface.blockCols)*coatingBlockSide, z0=Math.floor(block/surface.blockCols)*coatingBlockSide;
  let x1=Math.min(x0+coatingBlockSide,surface.width),z1=Math.min(z0+coatingBlockSide,surface.depth);
  if(bounds) {
    x0=Math.max(x0,bounds.x0);x1=Math.min(x1,bounds.x1);
    z0=Math.max(z0,bounds.z0);z1=Math.min(z1,bounds.z1);
  }
  const cells=new Map();
  function appendAt(x,z,owned=false) {
    const cell=surface.neighbors(x,z);
    if(!cell || !surface.hasCoating(cell))return;
    const vertex=positions.length/3,index=indices.length;
    appendCell(cell);
    if(owned && indices.length>index)cells.set(cell,{vertex,index,vertexCount:positions.length/3-vertex,indexCount:indices.length-index});
  }
  for(let z=z0;z<z1;z++)for(let x=x0;x<x1;x++)appendAt(x,z,true);
  if (!indices.length) return null;
  const vertexCount=positions.length/3, indexCount=indices.length;
  // Include neighboring faces for normals, then retain only geometry owned by this block.
  for(let x=x0-1;x<=x1;x++){appendAt(x,z0-1);appendAt(x,z1);}
  for(let z=z0;z<z1;z++){appendAt(x0-1,z);appendAt(x1,z);}
  const geometry=geometryFor(positions,indices,coverage,surface.poreFraction ? packing : null);
  geometry.userData.cells=cells;
  smoothCoatingCorners(geometry,intactCorners);
  if (showHistory) {
    geometry.setAttribute('color',new Float32BufferAttribute(colors,3));
    geometry.setAttribute('scrapeShear',new Float32BufferAttribute(shear,2));
  }
  if(indices.length!==indexCount || positions.length!==3*vertexCount) {
    for(const attr of Object.values(geometry.attributes)){
      attr.array=attr.array.slice(0,vertexCount*attr.itemSize);
      attr.count=vertexCount;
    }
    geometry.setIndex(indices.slice(0,indexCount));
    geometry.computeBoundingSphere();
  }
  return geometry;
}

function geometryFor(positions,indices,coverage,packing) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('ashCoverage',new Uint8BufferAttribute(coverage,4,true));
  if (packing) geometry.setAttribute('ashPacking',new Float32BufferAttribute(packing,1));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

// A truncated end tile has its own spacing. Sample each halo cell in the
// tile that owns it so both sides reconstruct the same rail seam.
function railSampleAxis(index, count, extent, field) {
  const centers = [];
  let first;
  for (let t=index-2;t<=index+2;t++) {
    const lo=Math.max(t*field.tileSize,-extent), hi=Math.min((t+1)*field.tileSize,extent);
    if (t===index) first=centers.length;
    const cells=Math.ceil((hi-lo)/field.pitch-1e-8);
    for (let k=0;k<cells;k++) centers.push(lo+(k+.5)*(hi-lo)/cells);
  }
  return Array.from({length:count+4},(_,k)=>centers[first+k-2] ?? Infinity);
}

function makeSurface(field, support, i, j,region=null,history=false) {
  const tile = support === 'rail' ? field.railTile(i,j) : supportPatchTile(field,support,i,j,region);
  if (!tile) return null;
  if(tile.vAxis){
    const coverage=[];
    for(const h of tile.heights)coverage.push(depthCoverage(h),0,0,0);
    return geometryFor(tile.positions,tile.indices,coverage,tile.packing);
  }
  const {nu,nv} = tile;
  const stride=nu+1, sampleStride=nu+4;
  const sampleIndex=(x,z)=>x+2+(z+2)*sampleStride;
  const raw = new Uint8Array(sampleStride*(nv+4));
  if (tile.depths) {
    for (let k=0;k<raw.length;k++) raw[k]=depthCoverage(tile.depths[k]);
  } else {
    const u=railSampleAxis(i,nu,field.rail.length/2,field);
    const v=railSampleAxis(j,nv,field.rail.radius*Math.PI/2,field);
    for (let z=0;z<v.length;z++) for (let x=0;x<u.length;x++)
      raw[x+z*sampleStride]=depthCoverage(field.height(support,u[x],v[z]));
  }
  const smooth = new Uint8Array(raw.length);
  for (let z=-1;z<=nv;z++) for (let x=-1;x<=nu;x++) {
    const k=sampleIndex(x,z);
    smooth[k]=footprintCoverage(raw,sampleStride,k);
  }
  const positions=Array.from(tile.positions), packing=tile.packing?.slice(), uv=[], coverage=[], indices=[];
  const coverageTag=support==='floor' ? FLOOR_COVERAGE_TAG : 0;
  for (let z=0;z<=nv;z++) for (let x=0;x<=nu;x++) {
    const k=sampleIndex(x,z);
    if (tile.depths) {
      const h=tile.depths, offset=3*(x+z*stride)+1;
      const wet=(h[k]>0)+(h[k-1]>0)+(h[k-sampleStride]>0)+(h[k-sampleStride-1]>0);
      // The last grains lie on the plate. Keep a sub-grain separation for depth precision.
      if (wet===3) positions[offset]*=.5;
      else if (wet<3) positions[offset]=wet ? Math.min(positions[offset],floorDepthBias) : floorDepthBias;
    }
    coverage.push(Math.round((smooth[k]+smooth[k-1]+smooth[k-sampleStride]+smooth[k-sampleStride-1])/4),0,0,coverageTag);
    if (history) uv.push(x/nu,z/nv);
  }
  // Each floor cell is absent (-2), a quad (-1), or a fan around its center vertex.
  const faces=tile.depths ? new Int32Array(nu*nv).fill(-2) : null;
  for (let offset=0;offset<tile.indices.length;offset+=6) {
    const a=tile.indices[offset], b=a+1, c=a+stride, d=c+1;
    const x=a%stride,z=Math.floor(a/stride),k=sampleIndex(x,z);
    let mid;
    // Resolve narrow strands and scraped channels that would vanish between
    // shared corner samples. Ordinary mound triangles retain their original diagonal.
    const narrowX=raw[k]>0 && raw[k-1]===0 && raw[k+1]===0;
    const narrowZ=raw[k]>0 && raw[k-sampleStride]===0 && raw[k+sampleStride]===0;
    const cut=raw[k]===0 && ((raw[k-1]>0 && raw[k+1]>0)||(raw[k-sampleStride]>0 && raw[k+sampleStride]>0));
    if (narrowX || narrowZ || cut) {
      mid=coverage.length/4;
      coverage.push(raw[k],0,0,coverageTag);
      for (let axis=0;axis<3;axis++) positions.push((positions[3*b+axis]+positions[3*c+axis])/2);
      if (tile.depths) positions[3*mid+1]=tile.depths[k];
      if (history) uv.push((x+.5)/nu,(z+.5)/nv);
      if (packing) packing.push((packing[b]+packing[c])/2);
    }
    if(faces)faces[x+z*nu]=mid??-1;
    appendQuad(indices,a,b,c,d,mid);
  }
  const geometry=geometryFor(positions,indices,coverage,packing);
  if(faces)geometry.userData.floorFaces=faces;
  if (history) geometry.setAttribute('uv',new Float32BufferAttribute(uv,2));
  return geometry;
}

// An unchanged local triangulation can keep its GPU allocations. Reconstruct the affected
// vertices with the production stencil, including one ring of faces for normals.
function updateFloorRegion(field,i,j,side,changed,target) {
  const x0=Math.max(0,changed.x0-i*side-2), z0=Math.max(0,changed.z0-j*side-2);
  const x1=Math.min(side,changed.x1-i*side+2), z1=Math.min(side,changed.z1-j*side+2);
  const region={x0:Math.max(0,x0-1),z0:Math.max(0,z0-1),x1:Math.min(side,x1+1),z1:Math.min(side,z1+1)};
  if(region.x1-region.x0===side && region.z1-region.z0===side)return 0;
  const patch=makeSurface(field,'floor',i,j,region);
  if(!patch)return 0;
  try {
    const width=region.x1-region.x0, stride=side+1, sourceStride=width+1;
    const centers=[];
    for(let z=region.z0;z<region.z1;z++)for(let x=region.x0;x<region.x1;x++){
      const from=patch.userData.floorFaces[(z-region.z0)*width+x-region.x0];
      const to=target.userData.floorFaces[z*side+x];
      if(from<0 || to<0){
        if(from!==to)return 0;
      } else if(x>=x0 && x<x1 && z>=z0 && z<z1)centers.push([from,to]);
    }
    for(const [name,attribute] of Object.entries(target.attributes)) {
      if(name==='uv')continue; // Existing history atlas addresses are tile-relative.
      const source=patch.attributes[name].array, n=attribute.itemSize;
      for(let z=z0;z<=z1;z++) {
        const start=((z-region.z0)*sourceStride+x0-region.x0)*n;
        const dest=(z*stride+x0)*n, size=(x1-x0+1)*n;
        attribute.array.set(source.subarray(start,start+size),dest);
        queueUpload(attribute,dest,dest+size);
      }
      for(const [from,to] of centers){
        attribute.array.set(source.subarray(from*n,(from+1)*n),to*n);
        queueUpload(attribute,to*n,(to+1)*n);
      }
    }
    const point=new Vector3();
    function include(vertex){
      point.fromBufferAttribute(target.attributes.position,vertex);
      target.boundingSphere.expandByPoint(point);
      target.boundingBox?.expandByPoint(point);
    }
    for(let z=z0;z<=z1;z++)for(let x=x0;x<=x1;x++)include(z*stride+x);
    for(const [,to] of centers)include(to);
    return (x1-x0+1)*(z1-z0+1)+centers.length;
  } finally {patch.dispose();}
}

// The yard has many small floor tiles sharing one material. Keep local
// triangulation on the CPU, with one packed draw per 4×4 group for culling.
// Only tiles with visible history need private textures and UVs.
function floorDraws(root) {
  const groups=new Map(),pending=new Map();
  function tile(i,j,geometry,partial=false){
    const x=Math.floor(i/4),z=Math.floor(j/4),id=x+','+z;
    const key=i-4*x+4*(j-4*z);
    if(partial){
      // Apply before repacking. Even if an adjacent tile grows later this
      // tick, moveSpans will then move the current vertices.
      const packed=groups.get(id).geometry,span=packed.userData.coatingSpans.get(key);
      for(const [name,attr] of Object.entries(geometry.attributes)){
        const dest=packed.attributes[name],offset=span.vertex*attr.itemSize;
        for(const {start,count} of attr.updateRanges){
          copyFloorRange(dest,offset+start,attr.array.subarray(start,start+count));
        }
        attr.clearUpdateRanges();
      }
      packed.boundingSphere.union(geometry.boundingSphere);
      if(packed.boundingBox){geometry.computeBoundingBox();packed.boundingBox.union(geometry.boundingBox);}
      return;
    }
    if(!pending.has(id))pending.set(id,new Map());
    pending.get(id).set(key,geometry);
  }
  function flush(material){
    for(const [id,changes] of pending){
      const mesh=groups.get(id);
      const next=updateCoatingDraw(mesh?.geometry,changes,{batchFloor:true});
      if(mesh && next!==mesh.geometry)mesh.geometry.dispose();
      if(!next){
        if(mesh){root.remove(mesh);groups.delete(id);}
      } else if(mesh)mesh.geometry=next;
      else {
        const added=new Mesh(next,material);
        added.receiveShadow=true;
        root.add(added);
        groups.set(id,added);
      }
    }
    pending.clear();
  }
  function clear(){
    for(const mesh of groups.values()){root.remove(mesh);mesh.geometry.dispose();}
    groups.clear();pending.clear();
  }
  return {tile,flush,clear};
}

export function createSupportPatchSurface({packingRelief=true,batchFloor=false,workedFloor=false,inspection=createSurfaceInspection(workedFloor)}={}) {
  const root = new Group();
  root.name = 'Accumulated ash';
  const material = applyDepositFringe(new MeshStandardNodeMaterial({color: 0xb4a99a, roughness: .95}));
  inspection.track(material);
  const footprintMaterials=new Map();
  function footprintMaterial(pitch,packing){
    const key=[pitch,packing].join('/');
    if(!footprintMaterials.has(key)) footprintMaterials.set(key,scrapeGrainMaterial(material,null,pitch,packing,null,packingRelief,inspection));
    return footprintMaterials.get(key);
  }
  const tiles = new Map(), batches=floorDraws(root);
  let packedBase=null;
  const floorMaterials=createFloorHistoryMaterials(material,()=>packedBase??material,packingRelief,inspection);
  let rebuilds = 0, floorPartialUpdates=0, floorVerticesUpdated=0;
  let displayedField = null;
  return {
    root,
    clear() {
      for (const mesh of tiles.values()) {root.remove(mesh);mesh.geometry.dispose();}
      tiles.clear();batches.clear();
      floorMaterials.clear();
      packedBase?.dispose();packedBase=null;
      displayedField = null;
    },
    update(field) {
      const reconstruct = displayedField !== field;
      if (reconstruct && displayedField) this.clear();
      if(field.poreFraction && !packedBase) packedBase=inspection.track(applyDepositFringe(applyPacking(new MeshStandardNodeMaterial({color:material.color}),null,packingRelief)),true);
      for (const surface of field.footprints) {
        if(!surface.changed && !reconstruct)continue;
        const key='footprint/'+surface.id,mesh=tiles.get(key),changes=new Map();
        const showHistory=surface.hasScrape;
        const refreshCoating=reconstruct || (showHistory && !mesh?.geometry.hasAttribute('scrapeShear'));
        for(const [block,bounds] of surface.takeDirtyBlocks(refreshCoating)){
          const span=mesh?.geometry.userData.coatingSpans.get(block);
          if(bounds && span && !refreshCoating) {
            const patch=makeFootprintSurface(surface,showHistory,block,bounds);
            const updated=patch && overwriteCoatingRegion(mesh.geometry,span,patch,bounds);
            patch?.dispose();
            if(updated){rebuilds++;continue;}
          }
          const patch=makeFootprintSurface(surface,showHistory,block);
          if(patch || mesh?.geometry.userData.coatingSpans.has(block))changes.set(block,patch);
        }
        if(!changes.size)continue;
        const geometry=updateCoatingDraw(mesh?.geometry,changes);
        for(const patch of changes.values())patch?.dispose();
        if(mesh && mesh.geometry!==geometry)mesh.geometry.dispose();
        if(!geometry){root.remove(mesh);tiles.delete(key);continue;}
        const coatingMaterial=showHistory ? footprintMaterial(surface.pitch,Boolean(field.poreFraction)) : packedBase??material;
        if(mesh){mesh.geometry=geometry;mesh.material=coatingMaterial;}
        else {
          const added=new Mesh(geometry,coatingMaterial);
          added.userData.ashReceiver=surface.id;
          added.receiveShadow=true;
          root.add(added);
          tiles.set(key,added);
        }
        rebuilds+=changes.size;
      }
      const work = new Map();
      const haloTiles = Math.ceil(2*field.pitch/field.tileSize);
      const side=Math.round(field.tileSize/field.pitch);
      for (const {support,i,j,bounds} of field.takeDirty(reconstruct)) {
        const x0=bounds ? Math.floor((bounds.x0-2)/side) : i-haloTiles;
        const z0=bounds ? Math.floor((bounds.z0-2)/side) : j-haloTiles;
        const x1=bounds ? Math.floor((bounds.x1+2)/side) : i+haloTiles;
        const z1=bounds ? Math.floor((bounds.z1+2)/side) : j+haloTiles;
        for(let z=z0;z<=z1;z++)for(let x=x0;x<=x1;x++) {
          const key=`${support}/${x},${z}`, old=work.get(key);
          if(!old) work.set(key,{support,i:x,j:z,bounds:bounds && {...bounds}});
          else if(!bounds) old.bounds=null;
          else if(old.bounds){
            old.bounds.x0=Math.min(old.bounds.x0,bounds.x0);old.bounds.z0=Math.min(old.bounds.z0,bounds.z0);
            old.bounds.x1=Math.max(old.bounds.x1,bounds.x1);old.bounds.z1=Math.max(old.bounds.z1,bounds.z1);
          }
        }
      }
      // A print can appear or disappear without any height change.
      // Rebuild just that tile when its texture enters or leaves the draw.
      floorMaterials.update(field,tiles,reconstruct,(i,j)=>{
        work.set('floor/'+i+','+j,{support:'floor',i,j});
      });
      for (const [key,{support,i,j,bounds}] of work) {
        const old = tiles.get(key);
        const base=packedBase??material;
        const tileMaterial=support==='floor' ? floorMaterials.get(i+','+j) : base;
        const textured=tileMaterial!==base;
        const batch=batchFloor && !textured && support==='floor';
        if(bounds && old?.geometry.userData.floorFaces) {
          const count=updateFloorRegion(field,i,j,side,bounds,old.geometry);
          if(count){
            if(batch)batches.tile(i,j,old.geometry,true);
            floorPartialUpdates++;floorVerticesUpdated+=count;continue;
          }
        }
        if (old) {
          if(old.parent===root)root.remove(old);
          else batches.tile(i,j,null);
          old.geometry.dispose();tiles.delete(key);
        }
        const adjacent = [-1, 0, 1];
        if (!adjacent.some(dz => adjacent.some(dx => field.hasTile(support, i + dx, j + dz)))) continue;
        const geometry = makeSurface(field, support, i, j,null,textured);
        if (!geometry) continue;
        const mesh = new Mesh(geometry,tileMaterial);
        mesh.receiveShadow = true;
        if(batch)batches.tile(i,j,geometry);else root.add(mesh);
        tiles.set(key, mesh);
        rebuilds++;
      }
      batches.flush(packedBase??material);
      displayedField = field;
      return work.size;
    },
    setView:inspection.set,
    read() {return {surfaceView:inspection.mode,surfaceTiles: tiles.size, surfaceRebuilds: rebuilds,floorPartialUpdates,floorVerticesUpdated};},
    dispose() {this.clear();material.dispose();for(const m of footprintMaterials.values()) m.dispose();footprintMaterials.clear();},
  };
}
