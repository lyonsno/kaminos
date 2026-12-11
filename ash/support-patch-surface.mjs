import {MeshStandardNodeMaterial} from '../lib/three.webgpu.js';
import {BufferGeometry, Float32BufferAttribute, Uint8BufferAttribute, Group, Mesh} from '../lib/three.core.js';

import {clipFace,coatingFaces,coatingCorners,coatingHeight,coatingTop,coatingTriangles,remainingCeiling,triangleHeight,unfilledCut} from './coating-contact.mjs';
import {createFloorHistoryMaterials} from './floor-history-material.mjs';
import {createSurfaceInspection} from './surface-inspection.mjs';
import {applyPacking,scrapeGrainMaterial} from './scrape-grain-material.mjs';
import {contourSubcell} from './receiver-contour.mjs';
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

function makeFootprintSurface(surface,showHistory) {
  const intactCorners=new Map();
  function shareNormal(key,index) {
    const group=intactCorners.get(key);
    if (group) group.push(index);
    else intactCorners.set(key,[index]);
  }
  const positions = [], indices = [], colors = [], shear = [], packing = [], coverage = [];
  for (const cell of surface.occupied()) {
    const center = depthCoverage(cell.thickness);
    const sameLevel = (di,dj) => {
      const n = surface.neighbors(cell.i+di,cell.j+dj);
      return n && Math.abs(n.y-cell.y)<=.8*surface.pitch ? depthCoverage(n.thickness) : 0;
    };
    const west=sameLevel(-1,0), east=sameLevel(1,0), south=sameLevel(0,-1), north=sameLevel(0,1);
    const sw=sameLevel(-1,-1), se=sameLevel(1,-1), nw=sameLevel(-1,1), ne=sameLevel(1,1);
    const rim = [(center+west+south+sw)/4, (center+east+south+se)/4,
      (center+west+north+nw)/4, (center+east+north+ne)/4];
    const solid = rim.every(value => value === 255);
    const exposed = (west ? 0 : 1) | (east ? 0 : 2) | (south ? 0 : 4) | (north ? 0 : 8)
      | (west && south && !sw ? 16 : 0) | (east && south && !se ? 32 : 0)
      | (west && north && !nw ? 64 : 0) | (east && north && !ne ? 128 : 0);
    const quad = surface.coating(cell), corners = quad.positions;
    const degree = surface.poreFraction ? cell.closed/(cell.thickness*surface.cellArea(cell))*(1-surface.poreFraction)/surface.poreFraction : 0;
    const mark = surface.exposedMark(cell);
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
        if (face) coverage.push(depthCoverage(y-face.base),0,0,0);
        else {
          let scale=1;
          if (ceiling!==Infinity) {
            const base=triangleHeight(quad.bare,u,v), top=coatingTop(quad,u,v);
            if (top>base) scale=depthCoverage(cell.thickness*(y-base)/(top-base))/Math.max(1,center);
          }
          const across=(1-v)*((1-u)*rim[0]+u*rim[1])+v*((1-u)*rim[2]+u*rim[3]);
          // Taper an isolated coating from its loaded centre to its shared corners.
          const weight=1-2*Math.max(Math.abs(u-.5),Math.abs(v-.5));
          const density=(across+(center-(rim[0]+rim[1]+rim[2]+rim[3])/4)*weight)*scale;
          coverage.push(Math.round(Math.max(0,Math.min(255,density))),Math.round(255*u),Math.round(255*v),exposed);
        }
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
          if(triangle.every(p=>p.top<=p.base))continue;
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
  if (!indices.length) return null;
  const geometry=geometryFor(positions,indices,coverage,surface.poreFraction ? packing : null);
  smoothCoatingCorners(geometry,intactCorners);
  if (showHistory) {
    geometry.setAttribute('color',new Float32BufferAttribute(colors,3));
    geometry.setAttribute('scrapeShear',new Float32BufferAttribute(shear,2));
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

function makeSurface(field, support, i, j) {
  const tile = support === 'rail' ? field.railTile(i,j) : supportPatchTile(field,support,i,j);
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
  const history=field.floorHistory && support==='floor';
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
    appendQuad(indices,a,b,c,d,mid);
  }
  const geometry=geometryFor(positions,indices,coverage,packing);
  if (history) geometry.setAttribute('uv',new Float32BufferAttribute(uv,2));
  return geometry;
}

export function createSupportPatchSurface({packingRelief=true}={}) {
  const root = new Group();
  root.name = 'Accumulated ash';
  const material = applyDepositFringe(new MeshStandardNodeMaterial({color: 0xb4a99a, roughness: .95}));
  const inspection=createSurfaceInspection();
  inspection.track(material);
  const footprintMaterials=new Map();
  function footprintMaterial(pitch,packing){
    const key=[pitch,packing].join('/');
    if(!footprintMaterials.has(key)) footprintMaterials.set(key,scrapeGrainMaterial(material,null,pitch,packing,null,packingRelief,inspection));
    return footprintMaterials.get(key);
  }
  const tiles = new Map();
  let packedBase=null;
  const floorMaterials=createFloorHistoryMaterials(material,()=>packedBase??material,packingRelief,inspection);
  let rebuilds = 0;
  let displayedField = null;
  return {
    root,
    clear() {
      for (const mesh of tiles.values()) {root.remove(mesh);mesh.geometry.dispose();}
      tiles.clear();
      floorMaterials.clear();
      packedBase?.dispose();packedBase=null;
      displayedField = null;
    },
    update(field) {
      const reconstruct = displayedField !== field;
      if (reconstruct && displayedField) this.clear();
      if(field.poreFraction && !packedBase) packedBase=inspection.track(applyDepositFringe(applyPacking(new MeshStandardNodeMaterial({color:material.color}),null,packingRelief)),true);
      for (const surface of field.footprints) {
        if (!surface.changed && !(reconstruct && surface.count)) continue;
        const key = `footprint/${surface.id}`;
        const previous = tiles.get(key);
        const geometry = makeFootprintSurface(surface,Boolean(field.floorHistory));
        if (!geometry) {
          if (previous) {root.remove(previous);previous.geometry.dispose();tiles.delete(key);}
        } else if (previous) {
          previous.geometry.dispose();
          previous.geometry = geometry;
          previous.material = field.floorHistory ? footprintMaterial(surface.pitch,Boolean(field.poreFraction)) : packedBase??material;
        } else {
          const mesh = new Mesh(geometry, field.floorHistory ? footprintMaterial(surface.pitch,Boolean(field.poreFraction)) : packedBase??material);
          mesh.receiveShadow = true;
          root.add(mesh);
          tiles.set(key,mesh);
        }
        surface.acknowledge();
        rebuilds++;
      }
      const work = new Map();
      const haloTiles = Math.ceil(2*field.pitch/field.tileSize);
      for (const {support, i, j} of field.takeDirty(reconstruct)) {
        // The surface stencil shares border samples between neighboring tiles.
        for (let dz = -haloTiles; dz <= haloTiles; dz++) for (let dx = -haloTiles; dx <= haloTiles; dx++) {
          work.set(`${support}/${i + dx},${j + dz}`, [support, i + dx, j + dz]);
        }
      }
      for (const [key, [support, i, j]] of work) {
        const old = tiles.get(key);
        if (old) {root.remove(old);old.geometry.dispose();tiles.delete(key);}
        const adjacent = [-1, 0, 1];
        if (!adjacent.some(dz => adjacent.some(dx => field.hasTile(support, i + dx, j + dz)))) continue;
        const geometry = makeSurface(field, support, i, j);
        if (!geometry) continue;
        const mesh = new Mesh(geometry, support === 'floor' ? floorMaterials.get(i+','+j) : packedBase??material);
        mesh.receiveShadow = true;
        root.add(mesh);
        tiles.set(key, mesh);
        rebuilds++;
      }
      floorMaterials.update(field,tiles,reconstruct);
      displayedField = field;
      return work.size;
    },
    setView:inspection.set,
    read() {return {surfaceView:inspection.mode,surfaceTiles: tiles.size, surfaceRebuilds: rebuilds};},
    dispose() {this.clear();material.dispose();for(const m of footprintMaterials.values()) m.dispose();footprintMaterials.clear();},
  };
}
