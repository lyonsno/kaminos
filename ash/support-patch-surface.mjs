import {MeshStandardNodeMaterial} from '../lib/three.webgpu.js';
import {BufferGeometry, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial} from '../lib/three.core.js';

import {coatingFraction,coatingHeight,remainingCeiling} from './mesh-imprint.mjs';
import {createFloorHistoryMaterials} from './floor-history-material.mjs';
import {applyPacking,scrapeGrainMaterial} from './scrape-grain-material.mjs';
import {supportPatchTile} from './support-patch-geometry.mjs';

const cornersUV=[[0,0],[1,0],[0,1],[1,1]];
function makeFootprintSurface(surface,showHistory) {
  const positions = [], indices = [], colors=[], shear=[],packing=[];
  for (const cell of surface.occupied()) {
    const quad=surface.coating(cell),corners=quad.positions;
    const degree=surface.poreFraction ? cell.closed/(cell.thickness*surface.area)*(1-surface.poreFraction)/surface.poreFraction : 0;
    if (!showHistory) {
      if(surface.poreFraction) packing.push(degree,degree,degree,degree);
      const offset=positions.length/3;
      positions.push(...corners);
      indices.push(offset,offset+2,offset+1,offset+1,offset+2,offset+3);
      continue;
    }
    const mark=surface.exposedMark(cell);
    const imprint=mark?.strength>0 ? mark.imprint : null;
    const n=imprint ? Math.sqrt(imprint.relief.length) : 1;
    for (let j=0;j<n;j++) for (let i=0;i<n;i++) {
      const offset=positions.length/3;
      const k=j*n+i;
      const fraction=coatingFraction(quad,k,remainingCeiling(mark,cell.thickness,k));
      const value=imprint ? 1-mark.strength*(.11*imprint.worked[k]/255+Math.min(.30,Math.max(0,-imprint.relief[k]/surface.pitch))) : 1;
      for (const [du,dv] of cornersUV) {
        const u=(i+du)/n,v=(j+dv)/n;
        positions.push(corners[0]+u*(corners[3]-corners[0]),coatingHeight(quad,u,v,fraction),
          corners[2]+v*(corners[8]-corners[2]));
        if(surface.poreFraction) packing.push(degree);
        colors.push(value,value,value);
        shear.push((imprint?.shear?.[2*k]??0)*(mark?.strength??0),(imprint?.shear?.[2*k+1]??0)*(mark?.strength??0));
      }
      indices.push(offset,offset+2,offset+1,offset+1,offset+2,offset+3);
    }
  }
  if (!indices.length) return null;
  const geometry=geometryFor({positions,indices,packing:surface.poreFraction ? packing : null});
  if (showHistory) {
    geometry.setAttribute('color',new Float32BufferAttribute(colors,3));
    geometry.setAttribute('scrapeShear',new Float32BufferAttribute(shear,2));
  }
  return geometry;
}

function geometryFor(tile) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(tile.positions, 3));
  if (tile.packing) geometry.setAttribute('ashPacking',new Float32BufferAttribute(tile.packing,1));
  geometry.setIndex(tile.indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

function makeSurface(field, support, i, j) {
  const tile = support === 'rail' ? field.railTile(i, j) : supportPatchTile(field, support, i, j);
  if (!tile) return null;
  const geometry = geometryFor(tile);
  if (field.floorHistory && support === 'floor') {
    const uv = new Float32Array((tile.nu+1)*(tile.nv+1)*2);
    for (let v=0;v<=tile.nv;v++) for (let u=0;u<=tile.nu;u++) {
      const offset = (v*(tile.nu+1)+u)*2;
      uv[offset] = u/tile.nu;
      uv[offset+1] = v/tile.nv;
    }
    geometry.setAttribute('uv',new Float32BufferAttribute(uv,2));
  }
  return geometry;
}

export function createSupportPatchSurface() {
  const root = new Group();
  root.name = 'Accumulated ash';
  const material = new MeshStandardMaterial({color: 0xb4a99a, roughness: .95});
  const footprintMaterials=new Map();
  function footprintMaterial(pitch,packing){
    const key=[pitch,packing].join('/');
    if(!footprintMaterials.has(key)) footprintMaterials.set(key,scrapeGrainMaterial(material,null,pitch,packing));
    return footprintMaterials.get(key);
  }
  const tiles = new Map();
  let packedBase=null;
  const floorMaterials=createFloorHistoryMaterials(material,()=>packedBase??material);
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
      if(field.poreFraction && !packedBase) packedBase=applyPacking(new MeshStandardNodeMaterial({color:material.color}),field.pitch);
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
      for (const {support, i, j} of field.takeDirty(reconstruct)) {
        // The surface stencil shares border samples between neighboring tiles.
        for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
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
    read() {return {surfaceTiles: tiles.size, surfaceRebuilds: rebuilds};},
    dispose() {this.clear();material.dispose();for(const m of footprintMaterials.values()) m.dispose();footprintMaterials.clear();},
  };
}
