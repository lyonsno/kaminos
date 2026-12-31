import {DataTexture, LinearFilter, LinearMipmapLinearFilter, NearestFilter, RGFormat, RGBAFormat} from '../lib/three.core.js';

import {ASH_GRAIN_REFERENCE_PITCH,scrapeGrainMaterial} from './scrape-grain-material.mjs';

// Grain is reconstructed in floor coordinates. The physical mark supplies the
// axis and amount of exposed shear. Mip filtering averages it at a distance.
import {skinSide as grainSamples,coveredFraction} from './mesh-contact-contour.mjs';
import {exposed,exposedFinish} from './floor-work.mjs';
function grain(x,z,dx,dz,strength,pitch) {
  if (dx < 0 || (dx === 0 && dz < 0)) {dx = -dx; dz = -dz;}
  const across = (-dz*x+dx*z)/ASH_GRAIN_REFERENCE_PITCH;
  const along = (dx*x+dz*z)/ASH_GRAIN_REFERENCE_PITCH;
  const phase = 2*Math.PI*(across*1.15 + .10*Math.sin(along*1.4+across*.7));
  // Fade to the mean of the squared cosine if coarse atlas texels cannot
  // resolve this band. Measured imprints above keep their recorded samples.
  const cyclesPerTexel = 1.23*pitch/(grainSamples*ASH_GRAIN_REFERENCE_PITCH);
  const resolved = Math.max(0,Math.min(1,(.5-cyclesPerTexel)/.28));
  const furrow = .375+(((.5+.5*Math.cos(phase)) ** 2)-.375)*resolved;
  return Math.round(255*(1-strength*(.075+.23*furrow)));
}

export function createFloorHistoryMaterials(baseMaterial,getBase=()=>baseMaterial,packingRelief=true,inspection=null) {
  const tiles = new Map();
  function release(id) {
    const tile = tiles.get(id);
    if (tile) {tile.texture.dispose(); tile.edges?.dispose(); tile.print?.dispose(); tile.material.dispose(); tiles.delete(id);}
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
  function attachSkin(tile,skin,side,pitch,packing) {
    // Print and accumulated finish share one filtered lookup. They can
    // change independently of packing and of the directional moment.
    const newPrint=inspection?.facetWork && !tile.print;
    const newEdges=skin?.line && !tile.edges;
    if(!newPrint && !newEdges)return;
    if(newPrint){
      const print=new DataTexture(new Uint8Array(side*side*2),side,side,RGFormat);
      print.magFilter=LinearFilter;
      print.minFilter=LinearMipmapLinearFilter;
      print.generateMipmaps=true;
      tile.print=print;
    }
    if(newEdges){
      const edges=new DataTexture(new Uint8Array(side*side*4),side,side,RGBAFormat);
      edges.magFilter=NearestFilter;
      edges.minFilter=NearestFilter;
      tile.edges=edges;
    }
    tile.material.dispose();
    tile.material=scrapeGrainMaterial(baseMaterial,tile.texture,pitch,packing,tile.edges,packingRelief,inspection,tile.print);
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
        const mark=history.sample(x+field.pitch/2,z+field.pitch/2);
        if(!mark && !tile?.visible.has(index))continue;
        tile??=allocate(id,side,field.pitch,Boolean(field.poreFraction));
        const skin=mark?.imprint?.skin, surface=mark?.surface;
        if(skin || (inspection?.facetWork && surface))attachSkin(tile,skin,side,field.pitch,Boolean(field.poreFraction));
        let visible=false;
        for(let sz=0;sz<grainSamples;sz++)for(let sx=0;sx<grainSamples;sx++){
          const offset=4*((iz*grainSamples+sz)*side+ix*grainSamples+sx);
          const sk=sz*grainSamples+sx;
          let mask=0,red=255,mx=0,mz=0,print=0,finish=0;
          // Integrate disjoint areas only after resolving each contribution
          // at its own burial depth. The facet bench uses the existing tone
          // byte for 1 − work. The regular material still gets its tint.
          const parts=surface?.samples?.[sk]??surface?.uniform;
          if(parts)for(const part of parts){
            const v=exposed(part.layers,mark.cover);
            const printed=Math.round(255*v.print)>0;
            const slow=inspection?.facetWork && part.finish ? exposedFinish(part.finish,mark.cover) : 0;
            if(!printed && !Math.round(255*slow) && !(inspection?.facetWork ? Math.round(255*v.work)
              : Math.round(127*v.x) || Math.round(127*v.z)))continue;
            const area=coveredFraction(part.mask);
            finish+=area*slow;
            mask|=part.mask;
            mx+=area*v.x;mz+=area*v.z;
            if(printed)print+=area*255*v.print*(.11+Math.min(.30,skin.cut[sk]/field.pitch));
            if(inspection?.facetWork)red-=area*255*v.work;
            else if(!printed){
              const angle=.5*Math.atan2(v.z,v.x);
              red-=area*(255-grain(x+(sx+.5)*field.pitch/grainSamples,z+(sz+.5)*field.pitch/grainSamples,
                Math.cos(angle),Math.sin(angle),Math.hypot(v.x,v.z),field.pitch));
            }
          }
          if(tile.edges){
            const data=tile.edges.image.data,line=mask && skin?.mask[sk]===mask ? skin.line : null;
            for(let n=0;n<4;n++)data[offset+n]=line?.[4*sk+n]??0;
          }
          if(tile.print){
            const data=tile.print.image.data;
            data[offset/2]=Math.round(print);
            data[offset/2+1]=Math.round(255*finish);
            visible ||= data[offset/2+1]>0;
          }else red-=print;
          tile.pixels[offset]=Math.round(Math.max(0,red));
          tile.pixels[offset+1]=128+Math.round(127*mx);
          tile.pixels[offset+2]=128+Math.round(127*mz);
          tile.pixels[offset+3]=Math.round(255*coveredFraction(mask));
          visible ||= mask!==0;
        }
        if(visible)tile.visible.add(index);
        else tile.visible.delete(index);
      }
      if (tile?.visible.size) {
        tile.texture.needsUpdate = true;
        if(tile.edges)tile.edges.needsUpdate=true;
        if(tile.print)tile.print.needsUpdate=true;
      }
      else release(id);
      const mesh = meshes.get('floor/'+id);
      if (mesh) mesh.material = get(id);
    }
  }
  function get(id) {return tiles.get(id)?.material ?? getBase();}
  return {get,update,clear() {for (const id of tiles.keys()) release(id);}};
}
