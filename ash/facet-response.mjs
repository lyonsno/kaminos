// A receiver-local model of exposed slopes. Individual facets and the mean
// evaluate the same eight equally probable orientations under one diffuse key.
import {Vector3} from '../lib/three.core.js';
import {TSL} from '../lib/three.webgpu.js';

const {Fn,attribute,cos,float,fwidth,hash,mix,normalWorldGeometry,positionLocal,
  sin,smoothstep,uniform,vec2,vec3,vec4}=TSL;
export const facetParameters = Object.freeze({
  width:     {label:'Facet width (scene units)',initial:.0045,min:.0001,max:1,step:.0005},
  loose:     {label:'Loose slope',initial:.48,min:0,max:3,step:.02},
  packed:    {label:'Packed slope',initial:.14,min:0,max:3,step:.02},
  alignment: {label:'Scrape alignment',initial:.65,min:0,max:1,step:.02},
  azimuth:   {label:'Ash light azimuth (°)',initial:0,min:-180,max:180,step:2},
  elevation: {label:'Ash light elevation (°)',initial:10,min:0,max:90,step:1},
  fill:      {label:'Ambient fill',initial:.08,min:0,max:1,step:.01},
});
export const facetViews=Object.freeze({
  compare:'Facets | integral', facets:'Individual facets', integral:'Mean light return',
  filtered:'Camera-filtered material', normals:'Facet normals',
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

function facetNodes(packed,moment,u) {
  const p=packed ? attribute('ashPacking','float').clamp(0,1) : float(0);
  const spread=mix(u.loose,u.packed,p);
  // The measured double-angle vector defines a traceless stretch tensor.
  // At zero shear it becomes isotropic without needing a fallback angle.
  const m=moment ?? vec2(0,0);
  const shear=m.mul(u.alignment).div(m.length().max(1));
  const n=normalWorldGeometry.normalize();
  const reference=n.x.abs().lessThan(.95).select(vec3(1,0,0),vec3(0,0,1));
  const tangent=reference.sub(n.mul(reference.dot(n))).normalize();
  const bitangent=tangent.cross(n);
  function normal(x,z) {
    const sx=x.sub(x.mul(shear.x).add(z.mul(shear.y))).mul(spread);
    const sz=z.sub(x.mul(shear.y)).add(z.mul(shear.x)).mul(spread);
    return n.add(tangent.mul(sx)).add(bitangent.mul(sz)).normalize();
  }
  const lit=normal=>normal.dot(u.light).max(0);
  const color=value=>vec4(vec3(.79,.73,.65).mul(mix(value,1,u.fill)),1);

  // Changing light, zoom, packing or shear preserves grain identities.
  const uv=positionLocal.xz.div(u.width);
  const k=facetIndex(uv);
  const theta=k.add(.5).mul(Math.PI/4);
  const sample=normal(cos(theta),sin(theta));
  let mean=float(0);
  for(let i=0;i<8;i++){
    const angle=(i+.5)*Math.PI/4;
    mean=mean.add(lit(normal(float(Math.cos(angle)),float(Math.sin(angle)))));
  }
  mean=mean.div(8);
  const footprint=fwidth(uv);
  const unresolved=smoothstep(.20,1,footprint.x.max(footprint.y));
  return {facets:color(lit(sample)),integral:color(mean),filtered:color(mix(lit(sample),mean,unresolved)),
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
    material.outputNode=nodes[mode==='compare'?'facets':mode];
    material.needsUpdate=true;
  };
  function release({target}){
    live.get(target)?.integral?.dispose();
    live.delete(target);
    target.removeEventListener('dispose',release);
  }
  return {
    get mode(){return mode;}, read:()=>({...values}), configure,
    track(material,packed=false,moment=null){
      const nodes=facetNodes(packed,moment,u);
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
          if(!entry.integral){entry.integral=source.clone();entry.integral.outputNode=entry.nodes.integral;}
          restored.push([mesh,source]);mesh.material=entry.integral;
        }
        return draw();
      } finally {for(const [mesh,source] of restored)mesh.material=source;}
    },
  };
}
