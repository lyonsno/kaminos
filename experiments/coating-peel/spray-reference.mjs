import {Vector3} from '../../lib/three.core.js';
import {recipe,width,length} from './spray-cure.mjs';
import {materials as defaultMaterials,makeCoupon} from './spray-display.mjs';

const names=['Steel','Primer','Enamel'];
function cross(p,q,t){
  const mix=(a,b)=>a.map((v,i)=>v+t*(b[i]-v));
  return {p:mix(p.p,q.p),n:mix(p.n,q.n),uv:mix(p.uv,q.uv),balance:p.balance+t*(q.balance-p.balance),steel:p.steel+t*(q.steel-p.steel)};
}
function clip(face,field,above){
  const out=[];
  for(let i=0;i<face.length;i++){
    const a=face[i],b=face[(i+1)%face.length];
    const keepA=(a[field]>0)===above,keepB=(b[field]>0)===above;
    if(keepA)out.push(a);
    if(keepA!==keepB)out.push(cross(a,b,-a[field]/(b[field]-a[field])));
  }
  return out;
}
// The tracer intersects explicitly clipped triangles, with one material identity
// per face. The live pipeline instead classifies interpolated film thickness.
export function referenceSource(surface,config,materials=defaultMaterials,history,carrier){
  const identity=config.comparison==='primer'?(config.long?'sprayed-primer-ridge':'smooth-primer'):
    (config.long?'long-leveling':'short-leveling');
  const drawn=makeCoupon(surface,{lights:null},history,carrier),layers=[[],[],[]];
  function emit(poly,layer,translucent=false){
    for(let j=1;j+1<poly.length;j++){
      const corners=[poly[0],poly[j],poly[j+1]],vertices=corners.map(v=>v.p);
      const e=new Vector3().fromArray(vertices[1]).sub(new Vector3().fromArray(vertices[0]));
      const f=new Vector3().fromArray(vertices[2]).sub(new Vector3().fromArray(vertices[0]));
      if(e.cross(f).lengthSq()<1e-24)continue;
      const finish=corners.map(v=>{
        const color=materials[layer].color;
        const normal=new Vector3(...v.n);if(normal.lengthSq()===0)normal.copy(e);
        return {color,uv:v.uv,normal:normal.normalize().toArray()};
      });
      layers[layer].push({a:vertices[0],b:vertices[1],c:vertices[2],materialIndex:layer,
        ...(translucent?{coating:{substrate:1,opticalDepth:corners.map(v=>Math.max(0,v.balance)/recipe.pigmentLength)}}:{}),
        identity,surface:names[layer],finish,
        rest:corners.map(v=>[v.uv[0]*width,0,v.uv[1]*length])});
    }
  }
  function faces(mesh,fixedLayer){
    const g=mesh.geometry,attrs=g.attributes;
    const corners=Array.from({length:attrs.position.count},(_,k)=>({
      p:new Vector3().fromBufferAttribute(attrs.position,k).toArray(),
      n:new Vector3().fromBufferAttribute(attrs.normal,k).toArray(),
      uv:attrs.uv?[attrs.uv.getX(k),attrs.uv.getY(k)]:[0,0],balance:attrs.coatBalance?.getX(k)??0,steel:attrs.steelBalance?.getX(k)??0,
    }));
    for(let i=0;i<g.index.count;i+=3){
      const vs=[0,1,2].map(n=>corners[g.index.getX(i+n)]);
      if(fixedLayer!==undefined){emit(vs,fixedLayer);continue;}
      const lo=Math.min(...vs.map(v=>v.balance)),hi=Math.max(...vs.map(v=>v.balance));
      if(lo>0)emit(vs,2,true);
      else if(vs.every(v=>v.steel<=0))emit(vs,0);
      else if(hi<=0&&vs.every(v=>v.steel>0))emit(vs,1);
      else{
        emit(clip(vs,'balance',true),2,true);
        emit(clip(clip(vs,'balance',false),'steel',true),1);
        emit(clip(vs,'steel',false),0);
      }
    }
  }
  try{
    faces(drawn.top);drawn.sides.forEach(faces);faces(drawn.bottom,0);
    return {schema:'kaminos.spray-reference.v1',materials,config,triangles:layers.flat()};
  }finally{
    const mats=new Set();drawn.root.traverse(o=>{o.geometry?.dispose();if(o.material)mats.add(o.material);});
    for(const m of mats)m.dispose();
  }
}
