import * as T from '../../lib/three.webgpu.js';
import {recipe} from './spray-cure.mjs';

// These are two new supports for a *transferred* cured thickness field.
// Square-to-disk UVs compress at the four shoulders. This isn't a new spray solve.
export function press(shape){
  if(shape!=='dish'&&shape!=='lid')throw Error('Unknown enamel support');
  function point(u,v){
    const x=u*Math.sqrt(1-.47*v*v),z=v*Math.sqrt(1-.47*u*u);
    const r=Math.hypot(x,z),angle=Math.atan2(z,x);
    if(shape==='dish'){
      const flute=Math.cos(10*angle)*r**4,scale=1+.038*flute;
      return new T.Vector3(.81*x*scale,.047+.093*r**5+.034*r**9+.012*flute,.56*z*scale);
    }
    const flute=Math.cos(16*angle)*r**4,scale=1+.021*flute;
    return new T.Vector3(.49*x*scale,.146+.39*(1-r*r)+.012*flute,.455*z*scale);
  }
  const support=[],normal=[],eps=.0001;
  for(let j=0;j<recipe.nz;j++)for(let i=0;i<recipe.nx;i++){
    const u=2*i/(recipe.nx-1)-1,v=2*j/(recipe.nz-1)-1;
    support.push(point(u,v));
    normal.push(point(u,v+eps).sub(point(u,v-eps)).cross(point(u+eps,v).sub(point(u-eps,v))).normalize());
  }
  return {support,normal,point};
}

// Indices 0, 1 and 2 retain Paint's steel, primer and enamel.
const [stone,red,cream,brass,ink]=[3,4,5,6,7];
export const finishes=[
  [0x373442,.59,0],[0xc32112,.23,0],[0xffebc5,.22,0],[0xe2a55a,.235,.88],[0x301d26,.34,.22]
].map(([hex,roughness,metalness])=>({color:new T.Color(hex).toArray(),roughness,metalness}));

function part(parent,geometry,index){
  const mesh=new T.Mesh(geometry,null);
  mesh.userData.finish=index;parent.add(mesh);
  return mesh;
}
function turned(group,profile,index){
  return part(group,new T.LatheGeometry(profile.map(([r,h])=>new T.Vector2(r,h)),64),index);
}
function trim(group,r,y,tube,index=brass){
  const rim=part(group,new T.TorusGeometry(r,tube,10,72),index);
  rim.rotation.x=Math.PI/2;rim.position.y=y;
}

export function bottle(){
  const b=new T.Group();
  b.name='Vermilion · striped scent bottle';
  turned(b,[[0,0],[.214,0],[.234,.009],[.244,.035],[.239,.06],[.215,.077]],brass);
  turned(b,[[.215,.077],[.246,.11],[.286,.171],[.30,.225]],red);
  turned(b,[[.30,.225],[.305,.26],[.306,.30]],cream);
  turned(b,[[.306,.30],[.306,.355],[.299,.414],[.28,.477]],red);
  turned(b,[[.28,.477],[.266,.51],[.242,.555]],cream);
  turned(b,[[.242,.555],[.20,.60],[.137,.645],[.112,.682],[.107,.726]],red);
  turned(b,[[.107,.726],[.14,.735],[.14,.756],[.112,.762],[.112,.846],[.128,.853],[.125,.87],[0,.87]],brass);
  trim(b,.302,.239,.005);trim(b,.25,.541,.005);trim(b,.111,.805,.007,ink);
  const ring=part(b,new T.TorusGeometry(.124,.038,16,64),brass);
  ring.position.y=1.01;
  const button=part(b,new T.SphereGeometry(.048,32,16),red);
  button.position.y=1.01;
  const stem=part(b,new T.CylinderGeometry(.011,.011,.12,16),brass);
  stem.position.y=.949;
  return b;
}

export function rolledEdge(carrier){
  const points=[];
  for(let i=0;i<4;i++)for(let j=0;j<72;j++){
    const s=2*j/72-1;
    const [u,v]=[[s,-1],[1,s],[-s,1],[-1,-s]][i];
    points.push(carrier.point(u,v));
  }
  const edge=new T.Group();
  part(edge,new T.TubeGeometry(new T.CatmullRomCurve3(points,true),points.length, .011,8,true),brass);
  return edge;
}

export function casket(){
  const base=new T.Group();
  turned(base,[[0,0],[.39,0],[.42,.028],[.425,.088],[.455,.108],[.451,.15],[0,.15]],ink);
  trim(base,.415,.028,.011);trim(base,.449,.108,.015);trim(base,.429,.066,.005);
  base.scale.z=.93;
  turned(base,[[.067,.531],[.082,.55],[.06,.566],[.035,.582],[.035,.617]],brass);
  const finial=part(base,new T.SphereGeometry(.062,32,16),brass);
  finial.position.y=.64;finial.scale.y=.82;
  return base;
}
export function floor(){
  // A low studio sweep keeps the horizon out of the close-up without
  // blocking the backlight at the two viewing stations.
  const g=new T.PlaneGeometry(60,60,1,60).rotateX(-Math.PI/2);
  const attr=g.attributes.position;
  for(let i=0;i<attr.count;i++){
    const d=Math.max(0,-attr.getZ(i)-3);
    attr.setY(i,.145*(d-1+Math.exp(-d)));
  }
  g.computeVertexNormals();
  g.addGroup(0,g.index.count,0);
  return g;
}
export const floorFinish=stone;

export function meshFaces(group,inverse=new T.Matrix4()){
  const faces=[];
  group.traverseVisible(mesh=>{
    const materialIndex=mesh.userData.finish;
    if(materialIndex===undefined)return;
    const matrix=inverse.clone().multiply(mesh.matrixWorld),n=new T.Matrix3().getNormalMatrix(matrix);
    const {index,attributes:{position,normal}}=mesh.geometry;
    const points=[],finish=[];
    for(let k=0;k<position.count;k++){
      points.push(new T.Vector3().fromBufferAttribute(position,k).applyMatrix4(matrix));
      finish.push({color:finishes[materialIndex-3].color,uv:[0,0],
        normal:new T.Vector3().fromBufferAttribute(normal,k).applyNormalMatrix(n).toArray()});
    }
    const tri=new T.Triangle();
    for(let k=0;k<index.count;k+=3){
      const i=index.getX(k),j=index.getX(k+1),l=index.getX(k+2);
      if(tri.set(points[i],points[j],points[l]).getArea()<1e-14)continue;
      faces.push({a:points[i].toArray(),b:points[j].toArray(),c:points[l].toArray(),materialIndex,
        finish:[finish[i],finish[j],finish[l]]});
    }
  });
  return faces;
}

// The shared teacher maps its source through the registration root once.
export function coatedFaces(local,mesh,inverse){
  const matrix=inverse.clone().multiply(mesh.matrixWorld);
  const normal=new T.Matrix3().getNormalMatrix(matrix);
  const p=a=>new T.Vector3(...a).applyMatrix4(matrix).toArray();
  return local.map(f=>({...f,a:p(f.a),b:p(f.b),c:p(f.c),finish:f.finish.map(c=>({...c,
    normal:new T.Vector3(...c.normal).applyNormalMatrix(normal).toArray()}))}));
}

// While native placement changes, draw the actual meshes with the fast fit.
// Resume the trace on the first stationary frame, without a wall-clock timer.
export function placement(previous){
  return {defer(current){
    const moved=current!==previous;
    previous=current;
    return moved;
  }};
}
