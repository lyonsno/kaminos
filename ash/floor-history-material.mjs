import {DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat} from '../lib/three.core.js';

// Grain is reconstructed in floor coordinates. The physical mark supplies the
// axis and amount of exposed shear. Mip filtering averages it at a distance.
const grainSamples = 8;
function grain(x,z,mark,pitch) {
  if (mark.imprint) {
    const {relief,worked}=mark.imprint;
    const side=Math.sqrt(relief.length);
    const ix=Math.floor((x/pitch-Math.floor(x/pitch))*side);
    const iz=Math.floor((z/pitch-Math.floor(z/pitch))*side);
    const k=iz*side+ix;
    return Math.round(255*(1-mark.strength*(.11*worked[k]/255+Math.min(.30,Math.max(0,-relief[k]/pitch)))));
  }
  let [dx,dz] = mark.direction;
  if (dx < 0 || (dx === 0 && dz < 0)) {dx = -dx; dz = -dz;}
  const across = (-dz*x+dx*z)/pitch, along = (dx*x+dz*z)/pitch;
  const phase = 2*Math.PI*(across*1.15 + .10*Math.sin(along*1.4+across*.7));
  const furrow = (.5+.5*Math.cos(phase)) ** 2;
  return Math.round(255*(1-mark.strength*(.075+.23*furrow)));
}

export function createFloorHistoryMaterials(baseMaterial) {
  const tiles = new Map();
  function release(id) {
    const tile = tiles.get(id);
    if (tile) {tile.texture.dispose(); tile.material.dispose(); tiles.delete(id);}
  }
  function allocate(id,side) {
    const pixels = new Uint8Array(side*side*4).fill(255);
    const texture = new DataTexture(pixels,side,side,RGBAFormat);
    texture.magFilter = LinearFilter;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    const material = baseMaterial.clone();
    material.map = texture;
    material.bumpMap = texture;
    material.bumpScale = .0018;
    const tile = {texture,material,pixels,visible:new Set()};
    tiles.set(id,tile);
    return tile;
  }
  function update(field,meshes,includeRetained) {
    const history = field.floorHistory;
    if (!history) return;
    const cells = history.cells, side = cells*grainSamples;
    for (const [id,indices] of history.takeChanged(includeRetained)) {
      const [i,j] = id.split(',').map(Number);
      let tile = tiles.get(id);
      for (const index of indices) {
        const ix = index%cells, iz = Math.floor(index/cells);
        const x = i*field.tileSize+ix*field.pitch, z = j*field.tileSize+iz*field.pitch;
        const mark = history.sample(x+field.pitch/2,z+field.pitch/2);
        if (mark?.strength > 0) {
          tile ??= allocate(id,side);
          tile.visible.add(index);
        } else if (!tile?.visible.delete(index)) continue;
        for (let sz=0;sz<grainSamples;sz++) for (let sx=0;sx<grainSamples;sx++) {
          const value = mark?.strength > 0
            ? grain(x+(sx+.5)*field.pitch/grainSamples,z+(sz+.5)*field.pitch/grainSamples,mark,field.pitch)
            : 255;
          const offset = 4*((iz*grainSamples+sz)*side+ix*grainSamples+sx);
          tile.pixels.fill(value,offset,offset+3);
        }
      }
      if (tile?.visible.size) tile.texture.needsUpdate = true;
      else release(id);
      const mesh = meshes.get('floor/'+id);
      if (mesh) mesh.material = get(id);
    }
  }
  function get(id) {return tiles.get(id)?.material ?? baseMaterial;}
  return {get,update,clear() {for (const id of tiles.keys()) release(id);}};
}
