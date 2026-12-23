import {DataTexture, LinearFilter, LinearMipmapLinearFilter, NearestFilter, RGBAFormat} from '../lib/three.core.js';

import {ASH_GRAIN_REFERENCE_PITCH,scrapeGrainMaterial} from './scrape-grain-material.mjs';

// Grain is reconstructed in floor coordinates. The physical mark supplies the
// axis and amount of exposed shear. Mip filtering averages it at a distance.
import {skinSide as grainSamples,coveredFraction} from './mesh-contact-contour.mjs';
import {printExposure} from './floor-surface-history.mjs';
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
  const across = (-dz*x+dx*z)/ASH_GRAIN_REFERENCE_PITCH;
  const along = (dx*x+dz*z)/ASH_GRAIN_REFERENCE_PITCH;
  const phase = 2*Math.PI*(across*1.15 + .10*Math.sin(along*1.4+across*.7));
  // Fade to the mean of the squared cosine if coarse atlas texels cannot
  // resolve this band. Measured imprints above keep their recorded samples.
  const cyclesPerTexel = 1.23*pitch/(grainSamples*ASH_GRAIN_REFERENCE_PITCH);
  const resolved = Math.max(0,Math.min(1,(.5-cyclesPerTexel)/.28));
  const furrow = .375+(((.5+.5*Math.cos(phase)) ** 2)-.375)*resolved;
  return Math.round(255*(1-mark.strength*(.075+.23*furrow)));
}

export function createFloorHistoryMaterials(baseMaterial,getBase=()=>baseMaterial,packingRelief=true,inspection=null) {
  const tiles = new Map();
  function release(id) {
    const tile = tiles.get(id);
    if (tile) {tile.texture.dispose(); tile.edges?.dispose(); tile.material.dispose(); tiles.delete(id);}
  }
  function allocate(id,side,pitch,packing) {
    const pixels = new Uint8Array(side*side*4);
    const clean=[255,128,128,0];
    for(let i=0;i<pixels.length;i+=4) pixels.set(clean,i);
    const texture = new DataTexture(pixels,side,side,RGBAFormat);
    texture.magFilter = LinearFilter;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    const material = scrapeGrainMaterial(baseMaterial,texture,pitch,packing,null,packingRelief,inspection);
    const tile = {texture,material,pixels,visible:new Set()};
    tiles.set(id,tile);
    return tile;
  }
  function addEdges(tile,side,pitch,packing){
    const edges=new DataTexture(new Uint8Array(side*side*4),side,side,RGBAFormat);
    edges.magFilter=NearestFilter;
    edges.minFilter=NearestFilter;
    tile.edges=edges;
    tile.material.dispose();
    tile.material=scrapeGrainMaterial(baseMaterial,tile.texture,pitch,packing,edges,packingRelief,inspection);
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
        let mark = history.sample(x+field.pitch/2,z+field.pitch/2);
        // Opposing arrivals can cancel to roundoff. An unresolvable
        // landing cannot create area coverage on an otherwise bare cell.
        if (mark?.direction && Math.round(127*mark.strength)===0) mark=null;
        if (mark?.strength > 0) {
          tile ??= allocate(id,side,field.pitch,Boolean(field.poreFraction));
          tile.visible.add(index);
        } else if (!tile?.visible.delete(index)) continue;
        const strength=mark?.strength??0;
        const imprint=mark?.imprint, shear=imprint?.shear, background=imprint?.background;
        const backgroundStrength=mark?.backgroundStrength??strength, earlier=imprint?.earlier;
        // Landed lips and simple strokes store one undirected axis per cell.
        // Encode it like the mesh's per-sample shear. pressCell already
        // carries preceding exposure into both shear and skin strength.
        // Apply current cover to each independently.
        const dx=mark?.direction?.[0]??0, dz=mark?.direction?.[1]??0;
        const axisX=dx*dx-dz*dz, axisZ=2*dx*dz;
        if(imprint?.skin?.line && !tile.edges)addEdges(tile,side,field.pitch,Boolean(field.poreFraction));
        const n=shear || background ? Math.sqrt(imprint.worked.length) : 0;
        for (let sz=0;sz<grainSamples;sz++) for (let sx=0;sx<grainSamples;sx++) {
          const offset = 4*((iz*grainSamples+sz)*side+ix*grainSamples+sx);
          const k=Math.floor(sz*n/grainSamples)*n+Math.floor(sx*n/grainSamples);
          const skin=imprint?.skin, sk=sz*grainSamples+sx;
          const b=background?.length===2 ? 0 : 2*sk;
          const bx=background ? background[b]*backgroundStrength : 0;
          const bz=background ? background[b+1]*backgroundStrength : 0;
          const prior=earlier?.[3*sk];
          const printStrength=prior ? printExposure(mark,sk) : mark?.printStrength??strength;
          // An optically negligible deposit must not replace a partial
          // footprint with a fully covered texel or erase its edge chord.
          const mixed=Math.round(127*bx)!==0 || Math.round(127*bz)!==0;
          if(tile.edges){
            const data=tile.edges.image.data, line=mixed || !printStrength ? null : skin?.line;
            for(let n=0;n<4;n++)data[offset+n]=line?.[4*sk+n]??0;
          }
          const worked=skin ? skin.strength[sk]/255*printStrength : printStrength;
          const area=!printStrength ? 0 : skin ? coveredFraction(skin.mask[sk]) : 1;
          const value=skin ? Math.round(255*(1-worked*(.11+Math.min(.30,skin.cut[sk]/field.pitch))))
            : strength ? grain(x+(sx+.5)*field.pitch/grainSamples,z+(sz+.5)*field.pitch/grainSamples,mark,field.pitch) : 255;
          let outside=255;
          if (mixed && area<1) {
            const angle=.5*Math.atan2(bz,bx);
            outside=grain(x+(sx+.5)*field.pitch/grainSamples,z+(sz+.5)*field.pitch/grainSamples,
              {direction:[Math.cos(angle),Math.sin(angle)],strength:Math.hypot(bx,bz)},field.pitch);
          }
          tile.pixels[offset]=Math.round(outside*(1-area)+area*value);
          tile.pixels[offset+3]=mixed ? 255 : Math.round(255*area);
          const mx=prior ? earlier[3*sk+1] : shear?.[2*k]??axisX;
          const mz=prior ? earlier[3*sk+2] : shear?.[2*k+1]??axisZ;
          tile.pixels[offset+1]=128+Math.round(127*(bx+mx*printStrength*area));
          tile.pixels[offset+2]=128+Math.round(127*(bz+mz*printStrength*area));
        }
      }
      if (tile?.visible.size) {
        tile.texture.needsUpdate = true;
        if(tile.edges)tile.edges.needsUpdate=true;
      }
      else release(id);
      const mesh = meshes.get('floor/'+id);
      if (mesh) mesh.material = get(id);
    }
  }
  function get(id) {return tiles.get(id)?.material ?? getBase();}
  return {get,update,clear() {for (const id of tiles.keys()) release(id);}};
}
