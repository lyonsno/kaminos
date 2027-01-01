// The two views share a receiver-local slope. Individual facets sample one of
// eight residual slopes. The integral averages all eight under one diffuse key.
import {Vector3} from '../lib/three.core.js';
import {TSL} from '../lib/three.webgpu.js';

import {powderWGSL,ridgeWGSL} from './powder-response.mjs';

const roughDiffuse=TSL.wgslFn(powderWGSL);
const filteredRidges=TSL.wgslFn(ridgeWGSL);

const {Fn,attribute,cos,float,fwidth,hash,mix,normalWorldGeometry,positionLocal,
  sin,smoothstep,uniform,vec2,vec3,vec4}=TSL;
export const facetParameters = Object.freeze({
  scatter:   {label:'Bounce reflectance',initial:.72,min:0,max:1,step:.01},
  reduction: {label:'Ridge divisor',initial:1,min:1,max:10,step:.1},
  width:     {label:'Facet width (scene units)',initial:.0045,min:.0001,max:1,step:.0005},
  loose:     {label:'Loose slope',initial:.48,min:0,max:3,step:.02},
  packed:    {label:'Packed slope',initial:.14,min:0,max:3,step:.02},
  alignment: {label:'Scrape alignment',initial:.65,min:0,max:1,step:.02},
  coherence: {label:'Shared slope fraction',initial:.9,min:0,max:1,step:.02},
  scrub:     {label:'Scrub texture',initial:1,min:0,max:1,step:.02},
  finish:    {label:'Rubbed finish',initial:1,min:0,max:1,step:.02},
  spacing:   {label:'Ridge spacing (scene units)',initial:.012,min:.0001,max:1,step:.001},
  azimuth:   {label:'Ash light azimuth (°)',initial:0,min:-180,max:180,step:2},
  elevation: {label:'Ash light elevation (°)',initial:10,min:0,max:90,step:1},
  fill:      {label:'Ambient fill',initial:.08,min:0,max:1,step:.01},
});
export const facetViews=Object.freeze({
  scene:'Analytic ash · scene lights', compare:'Facets | mean light', facets:'Individual facets', integral:'Mean light return',
  scale:'Powder · full size | smaller',response:'Projected facets | powder',powder:'Powder · lab light',
  fit:'Projected facets | fitted return',fitError:'Fit error ×6',
  filtered:'Filtered facets', normals:'Data · facet normals',
});

// Pick the closest jittered grain center. The bounded jitter keeps that
// center in the surrounding 3x3 cells. An independent hash assigns its slope.
const facetIndex=Fn(([uv])=>{
  const cell=uv.floor(), within=uv.fract();
  const best=float(4).toVar(), owner=TSL.uint(0).toVar();
  for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++){
    const step=vec2(i,j), site=cell.add(step);
    const key=site.x.toInt().toUint().mul(73856093).bitXor(site.y.toInt().toUint().mul(19349663));
    const jitter=vec2(hash(key),hash(key.bitXor(1597334677))).sub(.5).mul(.64);
    const delta=step.add(.5).add(jitter).sub(within);
    const d=delta.dot(delta);
    owner.assign(d.lessThan(best).select(key,owner));
    best.assign(best.min(d));
  }
  return hash(owner.bitXor(1274126177)).mul(8).floor().min(7);
});

// Derivative of a cubic B-spline through independent unit-interval heights.
// Each span shares three knots with the next, so slopes join continuously
// without repeating a waveform down the lip. Mean square over spans is 1/18.
const ridgeSlope=Fn(([x,seed])=>{
  const knot=x.floor().toInt(), f=x.fract();
  const h=i=>hash(knot.add(TSL.int(i)).toUint().bitXor(seed));
  const a=h(-1), b=h(0), c=h(1), d=h(2);
  return b.sub(a).mul(f.oneMinus().pow2()).mul(.5)
    .add(c.sub(b).mul(f.mul(f.oneMinus()).add(.5)))
    .add(d.sub(c).mul(f.pow2()).mul(.5));
});

// Steer the amplitudes of bed-fixed profiles using the exposed work axis.
// Rotating the profiles themselves would make them jump on stroke reversal.
// Each contributes the gradient of a height profile, strongest across the
// stroke. Only the orientation and exposure come from the simulation.
const neighborhood=Fn(([point,shear,amount,share])=>{
  // Opposing doubled angles can cancel after hard work. As the axis
  // vanishes, distribute that work equally over the same eight profiles.
  const sum=vec2(0).toVar();
  // Derivatives are evaluated before the branch. Distant and untouched
  // fragments need no knot lookups when only the slope variance survives.
  TSL.If(share.greaterThan(0),()=>{
    const axis=shear.div(amount.max(1e-6));
    for(let i=0;i<8;i++){
      const angle=(i+.25)*Math.PI/8;
      const direction=vec2(Math.cos(angle),Math.sin(angle));
      const doubled=vec2(Math.cos(2*angle),Math.sin(2*angle));
      const across=float(.5).sub(axis.dot(doubled).mul(.5)); // sin² at full alignment
      const weight=across.mul(across).mul(across);
      const x=point.dot(direction).mul(2.5).add(i*.618);
      const slope=ridgeSlope(x,TSL.uint((i+1)*19349663));
      sum.addAssign(direction.mul(weight.mul(slope)));
    }
    // Sum of squared weights over the eight axes, for r = |axis|².
    // Normalizing only for perfect alignment would lose most of the
    // shared variance on a crossed track. Give it back as profiles shrink.
    const r=axis.dot(axis);
    const energy=r.mul(5/16).add(45/8).mul(r).add(15/2).mul(r).add(1).div(8);
    const scale=share.mul(shear.dot(shear).add(1)).mul(18).div(energy).sqrt();
    sum.mulAssign(scale);
  });
  return vec3(sum,share.oneMinus().max(0).sqrt());
});

function slopes(packed,moment,work,u,finish) {
  const p=packed ? attribute('ashPacking','float').clamp(0,1) : float(0);
  // Continued rubbing narrows the whole slope distribution. The resolved
  // ridges and residual facets share one scale, preserving their variance
  // split when the camera moves. Bulk shape stays put.
  const width=mix(u.loose,u.packed,p);
  const fineScale=finish.mul(-.78).add(1);
  const spread=width.mul(fineScale);
  // The measured double-angle vector defines a traceless stretch tensor.
  // At zero shear it becomes isotropic without needing a fallback angle.
  const m=moment ?? vec2(0,0);
  const shear=m.mul(u.alignment).div(m.length().max(1));
  // Independent byte rounding can put |moment| just above work. Bound
  // the recovered fraction, and retain the direction-only comparison.
  const directed=m.length().min(1);
  const amount=work ? mix(directed,work.max(directed),u.scrub) : directed;
  const point=positionLocal.xz.div(u.spacing);
  const unresolved=smoothstep(.16,.4,fwidth(point).length());
  const coherent=amount.mul(u.coherence);
  const share=coherent.mul(unresolved.oneMinus());
  const tilt=moment ? neighborhood(point,shear,amount,share) : vec3(0,0,1);
  // Only the variance lost to filtering belongs here. The remaining
  // microscale response already has its own packing-dependent roughness.
  const lost=coherent.mul(unresolved).mul(shear.dot(shear).add(1)).mul(spread.pow2());
  return {spread,fineScale,shear,tilt,lost,amount};
}

// The scene resolves one shared slope in the floor's local frame. The
// standard material handles the lights, shadows and packed roughness.
// Keep the eight individual returns and grain search in the lab views.
const defaults=Object.fromEntries(Object.entries(facetParameters).map(([k,s])=>[k,s.initial]));
export function workedFloorResponse(material,packed,moment,work,rub,scale=1,u=defaults) {
  const finish=rub ? rub.mul(scale) : float(0);
  const {tilt,spread,lost,fineScale}=slopes(packed,moment,work,u,finish);
  const n=TSL.normalLocal.normalize();
  const reference=n.x.abs().lessThan(.95).select(vec3(1,0,0),vec3(0,0,1));
  const tangent=reference.sub(n.mul(reference.dot(n))).normalize();
  const offset=tangent.mul(tilt.x).add(tangent.cross(n).mul(tilt.y)).mul(spread);
  // Approximate the unresolved lobe by adding slope variance to alpha²,
  // where the standard material uses alpha = perceptual roughness².
  const base=packed ? mix(.96,.59,attribute('ashPacking','float').clamp(0,1)) : float(material.roughness);
  // Scale GGX alpha by the same width ratio as the lab's individual facets.
  material.roughnessNode=base.pow2().mul(fineScale).pow2().add(lost).min(1).sqrt().sqrt();
  return TSL.transformNormalToView(n.add(offset)).normalize();
}

// Ten-term least-squares residual on a smooth shoe and a crossed comb.
// The input is the slope ellipse around the resolved normal. A and B
// span the residual slope before normalization. Their projections onto
// the lamp and eye describe horizon clipping and shared visibility.
// This fit approximates the projected eight-facet lab below, on flat
// 2.5 mm receiver samples with the default slope settings. Other widths,
// macrosurface orientations and user settings are extrapolations.
function fittedReturn(center,A,B,L,V){
  const length=center.length(), m=center.div(length);
  const tangent=p=>p.sub(m.mul(m.dot(p))).div(length);
  const a=tangent(A), b=tangent(B);
  const x=m.dot(L), y=m.dot(V);
  const energy=a.dot(a).add(b.dot(b)).mul(.5);
  const u=vec2(a.dot(L),b.dot(L)),v=vec2(a.dot(V),b.dot(V));
  const r=u.length(),s=v.length();
  const clip=r.sub(x.abs()).max(0);
  const ratio=clip.div(r.max(.00001));
  const vis=s.sub(y.abs()).max(0).div(s.max(.00001));
  const gate=x.div(r.max(.00001)).mul(.5).add(.5).clamp(0,1);
  const cov=u.dot(v).mul(.5).mul(gate).div(y.max(s).max(.00001));
  const base=x.max(0);
  const terms=[base.mul(energy),base.mul(energy.pow2()),clip,clip.mul(ratio),clip.mul(energy),
    cov,cov.mul(vis),cov.mul(energy),cov.mul(gate.mul(2).sub(1)),base.mul(energy).mul(vis)];
  // Keep the original 95% half/difference, 5% cosine-guided fit
  // for this comparison, independent of the best score on a given bed.
  const weights=[-.494413330,.301872052,.145332137,.204098663,-.190934156,
    1.137969425,.613022221,-.735859677,-.073806981,-.020018153];
  // The eight azimuths are signed permutations of (cos π/8, sin π/8).
  // Test their exact projected support before fitting. A whole ring can
  // face away on a bank even when the lamp illuminates the center.
  const av=A.dot(V).abs(),bv=B.dot(V).abs();
  const extent=av.max(bv).mul(Math.cos(Math.PI/8)).add(av.min(bv).mul(Math.sin(Math.PI/8)));
  const fit=terms.reduce((sum,t,i)=>sum.add(t.mul(weights[i])),base).clamp(0,1);
  return center.dot(V).add(extent).greaterThan(0).select(fit,0);
}


function facetNodes(packed,moment,work,u,rub) {
  const finish=rub ? rub.mul(u.finish) : float(0);
  const {spread,shear,tilt,amount}=slopes(packed,moment,work,u,finish);
  const n=normalWorldGeometry.normalize();
  const reference=n.x.abs().lessThan(.95).select(vec3(1,0,0),vec3(0,0,1));
  const tangent=reference.sub(n.mul(reference.dot(n))).normalize();
  const bitangent=tangent.cross(n);
  const eye=TSL.cameraPosition.sub(TSL.positionWorld).normalize();
  const lit=normal=>normal.dot(u.light).max(0);
  const color=value=>vec4(vec3(.79,.73,.65).mul(mix(value,1,u.fill)),1);

  // Both response panes use precisely the same slope realization.
  // Keep the old reference and its fit together on the original filter.
  function distribution(slope){
    const center=n.add(tangent.mul(slope.x.mul(spread))).add(bitangent.mul(slope.y.mul(spread)));
    const d=slope.z.mul(spread);
    const A=tangent.mul(shear.x.oneMinus()).sub(bitangent.mul(shear.y)).mul(d);
    const B=bitangent.mul(shear.x.add(1)).sub(tangent.mul(shear.y)).mul(d);
    const normal=(x,z)=>center.add(A.mul(x)).add(B.mul(z)).normalize();
    return {center,A,B,d,normal};
  }
  function filtered(divisor){
    const point=positionLocal.xz.mul(2.5).mul(divisor).div(u.spacing);
    return distribution(filteredRidges(point,point.dFdx(),point.dFdy(),shear,amount,u.coherence));
  }
  function powder({center,d}){
    const local=v=>vec3(tangent.dot(v),bitangent.dot(v),n.dot(v));
    const resolved=vec2(tangent.dot(center),bitangent.dot(center));
    return color(roughDiffuse(local(u.light),local(eye),resolved,d,shear,u.scatter,spread));
  }
  const {center,A,B,normal}=distribution(tilt);
  const fine=filtered(u.reduction);
  // Changing light, zoom, packing or shear preserves grain identities.
  const uv=positionLocal.xz.div(u.width);
  const k=facetIndex(uv);
  const theta=k.add(.5).mul(Math.PI/4);
  const sample=normal(cos(theta),sin(theta));
  function ring(facetNormal){
    let sum=float(0),weighted=float(0),area=float(0);
    for(let i=0;i<8;i++){
      const angle=(i+.5)*Math.PI/4;
      const facet=facetNormal(float(Math.cos(angle)),float(Math.sin(angle)));
      const light=lit(facet),weight=facet.dot(eye).max(0);
      sum=sum.add(light);
      weighted=weighted.add(light.mul(weight));
      area=area.add(weight);
    }
    return {mean:sum.div(8),projected:weighted.div(area.max(1e-10))};
  }
  const {mean,projected}=ring(normal);
  const fitted=fittedReturn(center,A,B,u.light,eye);
  const footprint=fwidth(uv);
  const unresolved=smoothstep(.20,1,footprint.x.max(footprint.y));
  return {facets:color(lit(sample)),integral:color(mean),filtered:color(mix(lit(sample),mean,unresolved)),
    scale:powder(filtered(1)),response:color(ring(fine.normal).projected),powder:powder(fine),
    fit:color(projected),fitted:color(fitted),fitError:vec4(vec3(fitted.sub(projected).abs().mul(6)),1),
    normals:vec4(sample.mul(.5).add(.5),1)};
}

export function createFacetInspection(initial={}) {
  let mode='compare';
  const values={}, u={light:uniform(new Vector3())}, live=new Map();
  for(const [key,spec] of Object.entries(facetParameters)){
    values[key]=spec.initial;
    if(key!=='azimuth' && key!=='elevation') u[key]=uniform(spec.initial);
  }
  function configure(changes){
    for(const [key,value] of Object.entries(changes)){
      const spec=facetParameters[key];
      if(!Object.hasOwn(facetParameters,key)||!Number.isFinite(value)||value<spec.min||value>spec.max)
        throw RangeError('Invalid facet control '+key);
    }
    Object.assign(values,changes);
    for(const key of Object.keys(changes)) if(u[key]) u[key].value=values[key];
    const az=values.azimuth*Math.PI/180, el=values.elevation*Math.PI/180;
    u.light.value.set(Math.cos(el)*Math.cos(az),Math.sin(el),Math.cos(el)*Math.sin(az));
  }
  configure(initial);
  const paint=(material,nodes)=>{
    material.outputNode=mode==='scene' ? null : nodes[mode==='compare'?'facets':mode];
    material.normalNode=mode==='scene' ? nodes.scene : null;
    material.needsUpdate=true;
  };
  function release({target}){
    live.get(target)?.integral?.dispose();
    live.delete(target);
    target.removeEventListener('dispose',release);
  }
  return {
    facetWork:true,
    get mode(){return mode;}, read:()=>({...values}), configure,
    track(material,packed=false,moment=null,work=null,rub=null){
      const nodes=facetNodes(packed,moment,work,u,rub);
      nodes.scene=work ? workedFloorResponse(material,packed,moment,work,rub,u.finish,u) : material.normalNode;
      live.set(material,{nodes});material.addEventListener('dispose',release);
      paint(material,nodes);return material;
    },
    set(next){
      if(!Object.hasOwn(facetViews,next)) throw Error('Unknown ash facet view');
      if(mode===next)return;
      mode=next;
      for(const [material,{nodes}] of live)paint(material,nodes);
    },
    drawIntegral(root,draw){
      const restored=[];
      try {
        for(const mesh of root.children){
          const source=mesh.material, entry=live.get(source);
          if(!entry)continue;
          // Clone only after the production material has its coverage mask.
          entry.integral??=source.clone();
          const right=mode==='fit' ? entry.nodes.fitted :
            (mode==='scale'||mode==='response') ? entry.nodes.powder : entry.nodes.integral;
          if(entry.integral.outputNode!==right){
            entry.integral.outputNode=right;
            entry.integral.needsUpdate=true;
          }
          restored.push([mesh,source]);mesh.material=entry.integral;
        }
        return draw();
      } finally {for(const [mesh,source] of restored)mesh.material=source;}
    },
  };
}
