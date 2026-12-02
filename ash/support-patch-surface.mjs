import {BufferGeometry, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial} from '../lib/three.core.js';

import {createFloorHistoryMaterials} from './floor-history-material.mjs';
import {supportPatchTile} from './support-patch-geometry.mjs';

function makeFootprintSurface(surface) {
  const positions = [], indices = [];
  for (const cell of surface.occupied()) {
    const offset = positions.length / 3;
    positions.push(...surface.quad(cell));
    indices.push(offset,offset+2,offset+1,offset+1,offset+2,offset+3);
  }
  if (!indices.length) return null;
  return geometryFor({positions,indices});
}

function geometryFor(tile) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(tile.positions, 3));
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
  const tiles = new Map();
  const floorMaterials = createFloorHistoryMaterials(material);
  let rebuilds = 0;
  let displayedField = null;
  return {
    root,
    clear() {
      for (const mesh of tiles.values()) {root.remove(mesh);mesh.geometry.dispose();}
      tiles.clear();
      floorMaterials.clear();
      displayedField = null;
    },
    update(field) {
      const reconstruct = displayedField !== field;
      if (reconstruct && displayedField) this.clear();
      for (const surface of field.footprints) {
        if (!surface.changed && !(reconstruct && surface.count)) continue;
        const key = `footprint/${surface.id}`;
        const previous = tiles.get(key);
        const geometry = makeFootprintSurface(surface);
        if (previous) {
          previous.geometry.dispose();
          previous.geometry = geometry;
        } else {
          const mesh = new Mesh(geometry, material);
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
        const mesh = new Mesh(geometry, support === 'floor' ? floorMaterials.get(i+','+j) : material);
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
    dispose() {this.clear();material.dispose();},
  };
}
