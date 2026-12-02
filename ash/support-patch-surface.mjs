import {BufferGeometry, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial} from '../lib/three.core.js';

import {supportPatchTile} from './support-patch-geometry.mjs';

function makeFootprintSurface(surface) {
  const positions = [], indices = [];
  for (const cell of surface.occupied()) {
    const offset = positions.length / 3;
    for (const [du,dv] of [[-1,-1],[1,-1],[-1,1],[1,1]]) {
      let thickness = 0, base = 0, samples = 0;
      for (const dx of [0,du]) for (const dz of [0,dv]) {
        const neighbor = surface.neighbors(cell.i+dx,cell.j+dz);
        if (neighbor && Math.abs(neighbor.y-cell.y) <= .8 * surface.pitch) {
          thickness += neighbor.thickness;
          base += neighbor.y;
          samples++;
        }
      }
      positions.push(
        cell.x + du * surface.pitch/2, (base+thickness)/samples+.001, cell.z + dv*surface.pitch/2,
      );
    }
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
  return tile && geometryFor(tile);
}

export function createSupportPatchSurface() {
  const root = new Group();
  root.name = 'Accumulated ash';
  const material = new MeshStandardMaterial({color: 0xb4a99a, roughness: .95});
  const tiles = new Map();
  let rebuilds = 0;
  return {
    root,
    clear() {
      for (const mesh of tiles.values()) {root.remove(mesh);mesh.geometry.dispose();}
      tiles.clear();
    },
    update(field) {
      for (const surface of field.footprints) {
        if (!surface.changed) continue;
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
      for (const {support, i, j} of field.takeDirty()) {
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
        const mesh = new Mesh(geometry, material);
        mesh.receiveShadow = true;
        root.add(mesh);
        tiles.set(key, mesh);
        rebuilds++;
      }
      return work.size;
    },
    read() {return {surfaceTiles: tiles.size, surfaceRebuilds: rebuilds};},
    dispose() {this.clear();material.dispose();},
  };
}
