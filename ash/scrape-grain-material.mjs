// The stored moment is a doubled angle weighted by sliding work. Render two
// spatial bands along that orientation; their footprint in screen pixels
// controls filtering as the camera moves, without touching the simulation.
import {applyDepositFringe} from './deposit-fringe.mjs';
import {workedFloorResponse} from './facet-response.mjs';
import {skinSide} from './mesh-contact-contour.mjs';
import {MeshStandardNodeMaterial, TSL} from '../lib/three.webgpu.js';

const {atan, attribute, cos, float, fwidth, mix, positionLocal, sin, smoothstep, texture, uniform, vec2}=TSL;

// Keep the wavelength of the original 0.02-unit floor look when the contact
// mesh changes pitch. This reference is a material scale in receiver units.
export const ASH_GRAIN_REFERENCE_PITCH=.02;

function furrow(cycles) {
  const visible=smoothstep(.18,.5,fwidth(cycles)).oneMinus();
  return cos(cycles.mul(2*Math.PI)).mul(visible);
}

// Relief stays in receiver coordinates and is filtered when a pixel covers
// several grains. Packing changes the lighting even on a freshly landed pad.
export function applyPacking(material,moment=null,relief=true) {
  const p=attribute('ashPacking','float').clamp(0,1);
  material.roughnessNode=mix(.96,.59,p);
  if (!relief) return material;
  const coord=positionLocal.xz.div(ASH_GRAIN_REFERENCE_PITCH);
  const a=coord.x.mul(2.31).add(coord.y.mul(1.73));
  const b=coord.y.mul(3.17).sub(coord.x.mul(1.23));
  let slope=vec2(furrow(a),furrow(b)).mul(mix(.19,.038,p));
  if (moment) {
    const angle=atan(moment.y,moment.x.add(moment.length().lessThan(.001).select(1,0))).mul(.5);
    const cross=vec2(sin(angle).negate(),cos(angle));
    slope=slope.add(cross.mul(moment.length().min(1)).mul(.13).mul(furrow(coord.dot(cross).mul(2.4))));
  }
  const perturb=TSL.modelViewMatrix.mul(TSL.vec4(slope.x,0,slope.y,0)).xyz;
  material.normalNode=TSL.materialNormal.add(perturb).normalize();
  return material;
}

export function scrapeGrainMaterial(base, map, pitch, packing=false,edges=null,packingRelief=true,inspection=null,print=null) {
  const material=new MeshStandardNodeMaterial({color:base.color,roughness:base.roughness});
  let moment, work, finish, tone=float(1);
  if (map) {
    material.map=map;
    if(!inspection?.facetWork){
      material.bumpMap=map;
      material.bumpScale=.0018;
    }
    const packed=texture(map);
    // Alpha is geometric area coverage of the retained swept sole. Resolve
    // its half-coverage contour at pixel scale; keep the mip area at distance.
    const area=packed.a;
    const width=fwidth(area).mul(.5).clamp(.025,.49);
    let edge=smoothstep(float(.5).sub(width),float(.5).add(width),area);
    const grid=positionLocal.xz.mul(skinSide/pitch);
    if(edges){
      // The endpoints are local to this texel; nearest sampling preserves
      // their identity. Reconstruct the measured chord at the actual fragment.
      const line=texture(edges),axis=line.zw.sub(line.xy),p=grid.fract().sub(line.xy);
      const distance=axis.x.mul(p.y).sub(axis.y.mul(p.x));
      const footprint=fwidth(grid);
      const aa=axis.x.abs().mul(footprint.y).add(axis.y.abs().mul(footprint.x)).mul(.5).max(.00001);
      edge=axis.dot(axis).greaterThan(0).select(smoothstep(aa.negate(),aa,distance),edge);
    }
    const texelSpan=fwidth(grid).length();
    const coverage=mix(edge,area,smoothstep(.5,1.5,texelSpan));
    // The sampled channels are premultiplied by worked area, so filtering
    // across clean ash cannot wash out the material inside a measured edge.
    const weight=coverage.div(area.max(1/255));
    if(inspection?.facetWork){
      work=packed.r.oneMinus().mul(weight).clamp(0,1);
      if(print){
        const history=texture(print);
        tone=history.r.mul(weight).clamp(0,1).oneMinus();
        finish=history.g.mul(weight).clamp(0,1);
      }
    }
    else tone=float(1).sub(packed.r.oneMinus().mul(weight)).clamp(0,1);
    moment=packed.gb.mul(255).sub(128).div(127).mul(weight);
  } else {
    material.vertexColors=true;
    moment=attribute('scrapeShear','vec2');
  }
  if(work){
    // The red byte now measures exposure. Neither paint it into the
    // albedo nor take its derivative as if it were physical height.
    material.colorNode=uniform(material.color).mul(tone);
    material.normalNode=workedFloorResponse(material,packing,moment,work,finish,inspection.finishScale);
    inspection.track(material,packing,moment,work,finish);
    return applyDepositFringe(material);
  }
  const strength=moment.length().min(1);
  const angle=atan(moment.y,moment.x.add(strength.lessThan(.001).select(1,0))).mul(.5);
  const axis=vec2(cos(angle),sin(angle)), normal=vec2(axis.y.negate(),axis.x);
  const p=positionLocal.xz.div(ASH_GRAIN_REFERENCE_PITCH);
  const across=p.dot(normal),along=p.dot(axis);
  // Phase and continuity vary along the stroke. Axial reversal flips the
  // phase sign but leaves both the cosine grooves and their envelope intact.
  const bend=sin(along.mul(1.85).add(across.mul(.78))).mul(.32)
    .add(sin(along.mul(3.17).sub(across.mul(1.1))).mul(.17));
  const band=across.mul(1.16).add(bend);
  const fine=across.mul(6.3).add(bend.mul(1.7)).add(sin(along.mul(2.1)).mul(.23));
  const continuity=cos(along.mul(2.76).add(across.mul(1.43))).mul(.27)
    .add(cos(along.mul(1.29).sub(across.mul(2.37))).mul(.22)).add(.51);
  const scored=float(.90).add(continuity.mul(furrow(band).mul(.105).add(furrow(fine).mul(.093))));
  material.colorNode=uniform(material.color).mul(tone).mul(mix(1,scored,strength));
  if (packing) applyPacking(material,moment,packingRelief);
  inspection?.track(material,packing,moment,work);
  return applyDepositFringe(material);
}
