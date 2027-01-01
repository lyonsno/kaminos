import * as T from '../../lib/three.webgpu.js';
import {posedCoatingPoint,peelHistory} from './source.mjs';
import {recipe,width,length,pointAt} from './spray-cure.mjs';

const {nx,nz,primer}=recipe;
const unit=.22, stock=recipe.stock; // scene units/mm; steel backing in µm
const border=[];
function makeSupport(state){
  const support=[],normal=[];
  const at=(x,z)=>posedCoatingPoint(state,(x/width-.5)*.85-.015,(z-length/2)*.85/width);
  const scenePerBeam=width*unit/.85;
  for(let j=0;j<nz;j++)for(let i=0;i<nx;i++){
    const [x,z]=pointAt(i,j),p=at(x,z),eps=.001;
    const tangent=(a,b)=>new T.Vector3().fromArray(a).sub(new T.Vector3().fromArray(b));
    const n=tangent(at(x,z+eps),at(x,z-eps)).cross(tangent(at(x+eps,z),at(x-eps,z))).normalize();
    support.push(new T.Vector3(...p).multiplyScalar(scenePerBeam));
    normal.push(n);
  }
  return {support,normal};
}
const original=makeSupport(peelHistory(.78));
for(let i=0;i<nx;i++)border.push(i);
for(let j=1;j<nz;j++)border.push(j*nx+nx-1);
for(let i=nx-2;i>=0;i--)border.push((nz-1)*nx+i);
for(let j=nz-2;j>0;j--)border.push(j*nx);
const index=[];
for(let j=0;j<nz-1;j++)for(let i=0;i<nx-1;i++){
  const a=j*nx+i;index.push(a,a+nx,a+1,a+1,a+nx,a+nx+1);
}
const layerColors=[0x71868c,0xb9633f,0x166f6a]; // steel, primer, enamel
export const materials=layerColors.map((hex,i)=>({color:new T.Color(hex).toArray(),
  roughness:[.32,.68,.19][i],metalness:i===0?.91:0}));
export function stripLights(azimuth,elevation){
  const a=azimuth*Math.PI/180,b=elevation*Math.PI/180;
  const axis=new T.Vector3(Math.cos(a)*Math.cos(b),Math.sin(b),Math.sin(a)*Math.cos(b));
  const across=new T.Vector3(-Math.sin(a),0,Math.cos(a));
  // Seven quadrature positions across one fixed-width strip in the far field.
  return Array.from({length:7},(_,i)=>({type:'directional',
    position:axis.clone().addScaledVector(across,(i-3)*.10).normalize().toArray(),
    color:[1.4,1.37,1.32].map(v=>v/7)}));
}
export function makeLamp(){
  const keys=stripLights(0,45).map(()=>new T.DirectionalLight());
  const ambient=new T.AmbientLight(0xffffff,.48);
  const lights=T.TSL.lights([...keys,ambient]);
  return {lights,move(a,b){stripLights(a,b).forEach((s,i)=>{
    const light=keys[i];light.color.setRGB(...s.color);light.position.fromArray(s.position);
    light.updateMatrixWorld(true);light.target.updateMatrixWorld(true);
  });}};
}
export function makeCoupon(surface,lighting,history,carrier){
  const {support,normal}=carrier??(history?makeSupport(history):original);
  function put(attr,i,k,um){
    const p=support[k],n=normal[k],h=um*.001*unit;
    attr.setXYZ(i,p.x+n.x*h,p.y+n.y*h,p.z+n.z*h);
  }
  const meshRoot=new T.Group(),g=new T.BufferGeometry(),count=nx*nz;
  const pos=new T.Float32BufferAttribute(new Float32Array(count*3),3);
  const left=new T.Float32BufferAttribute(new Float32Array(count),1);
  const toSteel=new T.Float32BufferAttribute(new Float32Array(count),1);
  const uv=new T.Float32BufferAttribute(new Float32Array(count*2),2);
  for(let j=0,k=0;j<nz;j++)for(let i=0;i<nx;i++,k++)uv.setXY(k,i/(nx-1),j/(nz-1));
  g.setIndex(index);g.setAttribute('position',pos);g.setAttribute('coatBalance',left);g.setAttribute('steelBalance',toSteel);g.setAttribute('uv',uv);
  const m=new T.MeshStandardNodeMaterial({side:T.FrontSide});
  m.lightsNode=lighting.lights;
  const {attribute,color,float,mix,select}=T.TSL;
  const balance=attribute('coatBalance','float'), enamel=balance.greaterThan(1e-8), steel=attribute('steelBalance','float').lessThanEqual(1e-8);
  const [metal,ground,paint]=layerColors.map(x=>color(new T.Color(x)));
  // Thin pigment transmits more of the primer. The interface itself is sharp.
  const opacity=float(1).sub(balance.max(0).div(-recipe.pigmentLength).exp());
  m.colorNode=select(steel,metal,mix(ground,paint,opacity));
  m.roughnessNode=select(enamel,float(.19),select(steel,float(.32),float(.68)));
  m.metalnessNode=select(steel,float(.91),float(0));
  const top=new T.Mesh(g,m);top.name='Sprayed face';meshRoot.add(top);
  const sides=layerColors.map((clr,layer)=>{
    const geom=new T.BufferGeometry(),n=border.length,ids=[];
    const attr=new T.Float32BufferAttribute(new Float32Array(n*2*3),3);
    for(let i=0;i<n;i++){const a=i*2,b=((i+1)%n)*2;ids.push(a,b+1,b,a,a+1,b+1);}
    const rimUv=new T.Float32BufferAttribute(new Float32Array(n*4),2);
    for(let i=0;i<n;i++)for(const k of [2*i,2*i+1])rimUv.setXY(k,uv.getX(border[i]),uv.getY(border[i]));
    geom.setAttribute('uv',rimUv);
    geom.setIndex(ids);geom.setAttribute('position',attr);
    const mat=new T.MeshStandardNodeMaterial({color:clr,roughness:materials[layer].roughness,metalness:layer===0?.91:0,side:T.DoubleSide});
    mat.lightsNode=lighting.lights;
    const mesh=new T.Mesh(geom,mat);meshRoot.add(mesh);
    return mesh;
  });
  function refresh(){
    for(let k=0;k<count;k++){
      const b=surface.film[k]-surface.cut[k];
      const height=(surface.primer?.[k]??primer)+b;
      put(pos,k,k,height);left.setX(k,b);toSteel.setX(k,height);
    }
    toSteel.needsUpdate=true;pos.needsUpdate=true;left.needsUpdate=true;g.computeVertexNormals();g.computeBoundingSphere();g.computeBoundingBox();
    for(let layer=0;layer<3;layer++){
      const geom=sides[layer].geometry,attr=geom.attributes.position;
      for(let i=0;i<border.length;i++){
        const k=border[i],localPrimer=surface.primer?.[k]??primer,topHeight=localPrimer+surface.film[k]-surface.cut[k];
        const levels=[-stock,Math.min(0,topHeight),Math.min(localPrimer,topHeight),topHeight];
        put(attr,2*i,k,levels[layer]);put(attr,2*i+1,k,levels[layer+1]);
      }
      attr.needsUpdate=true;geom.computeVertexNormals();geom.computeBoundingSphere();
    }
  }
  const backing=new T.BufferGeometry();
  const backPos=new T.Float32BufferAttribute(new Float32Array(count*3),3);
  for(let k=0;k<count;k++)put(backPos,k,k,-stock);
  backing.setAttribute('uv',uv);backing.setIndex([...index].reverse());backing.setAttribute('position',backPos);backing.computeVertexNormals();
  const bottom=new T.Mesh(backing,sides[0].material);meshRoot.add(bottom);
  refresh();
  return {root:meshRoot,top,sides,bottom,refresh};
}
