import {appearanceWGSL,resolution,modelRows} from './appearance.mjs';
import {pigmentWGSL} from './pigment.mjs';
import {Mesh, BoxGeometry, PlaneGeometry, BufferGeometry, Float32BufferAttribute, DoubleSide, Group,
  MeshBasicNodeMaterial, DataTexture, RGBAFormat, FloatType, NearestFilter} from '../../lib/three.webgpu.js';
import {cameraPosition, modelWorldMatrixInverse, positionLocal, vec4, float, uv, uniform, frontFacing, wgslFn, texture} from '../../lib/three.tsl.js';
import {section} from './section.mjs';
import {angles,samples,width,rows,selectPose} from './basis.mjs';

const halfSpan = .47;
const pigment = wgslFn(pigmentWGSL);
const trained = wgslFn(appearanceWGSL);
const appearance = wgslFn(`fn paintColor(model:texture_2d<f32>, q:vec2<f32>, face:i32, learned:i32)->vec3<f32>{
  if(learned==1){return trainedPigment(model,q,face);}
  return lipPigment(q,face);
}`,[trained,pigment]);

// Every shaded fragment makes the same bounded set of lookups. The atlas
// already contains both visible branches' material addresses, including folds.
const address = wgslFn(`fn lipAddress(table:texture_2d<f32>, p:f32, a:f32, side:i32)->vec3<f32>{
  let k=min(i32(floor(a)),${angles-2}); let f=a-f32(k);
  let r=2*k+side;
  let limits=mix(textureLoad(table,vec2<i32>(0,r),0).xy,textureLoad(table,vec2<i32>(0,r+2),0).xy,f);
  let span=limits.y-limits.x;
  if(span<=0.00001 || p<limits.x || p>limits.y){return vec3<f32>(0.,-1.,0.);}
  let q=clamp((p-limits.x)/span,0.,1.)*${samples-1}.0;
  let j=min(i32(floor(q)),${samples-2})+1;let t=q-f32(j-1);
  let v0=mix(textureLoad(table,vec2<i32>(j,r),0).xyz,textureLoad(table,vec2<i32>(j+1,r),0).xyz,t);
  let v1=mix(textureLoad(table,vec2<i32>(j,r+2),0).xyz,textureLoad(table,vec2<i32>(j+1,r+2),0).xyz,t);
  return mix(v0,v1,f);
}`);
const transfer=wgslFn(`fn lipTransfer(table:texture_2d<f32>,base:vec3<f32>,eye:vec3<f32>)->vec4<f32>{
  let d=eye-base;
  var hitUV=vec4<f32>(0.);
  var nearest=-1e15;
  if(abs(d.y)>1e-7){
    let along=-base.y/d.y;
    let ground=base.xz+along*d.xz;
    if(along<1. && abs(ground.x-.48)<=1.06 && abs(ground.y)<=.825){
      hitUV=vec4<f32>(ground,2.,1.);nearest=along;
    }
  }
  let across=dot(d.xy,d.xy);
  if(across<1e-12){return hitUV;}
  let signY=select(-1.,1.,d.y>=0.);
  let axis=signY*d.xy*inverseSqrt(across);
  let angle=atan2(axis.x,axis.y);
  let a=clamp((angle/3.14159265+.5)*${angles-1}.0,0.,${angles-1}.0);
  let p=base.x*axis.y-base.y*axis.x;
  for(var side=0;side<2;side++){
    let hit=lipAddress(table,p,a,side);
    let along=dot(hit.zy-base.xy,d.xy)/across;
    let v=base.z+along*d.z;
    if(hit.y>=0. && along<1. && along>nearest && abs(v)<=${halfSpan}){
      nearest=along;hitUV=vec4<f32>(hit.x,v,f32(select(1-side,side,d.y>=0.)),1.);
    }
  }
  return hitUV;
}`,[address]);

function carrier(material) {
  const geometry=new PlaneGeometry(2.12,1.65);
  geometry.rotateX(-Math.PI/2); geometry.translate(.48,0,0);
  return new Mesh(geometry,material);
}

function referenceStrip(color) {
  const segments=192, geometry=new BufferGeometry(), coords=[], indices=[];
  for(let i=0;i<=segments;i++) {
    coords.push(i/segments,-halfSpan,i/segments,halfSpan);
    if(i<segments) {const a=i*2;indices.push(a,a+1,a+2,a+2,a+1,a+3);}
  }
  const points=new Float32BufferAttribute(new Float32Array(coords.length*1.5),3);
  geometry.setAttribute('position',points);
  geometry.setAttribute('uv',new Float32BufferAttribute(coords,2)); geometry.setIndex(indices);
  const material=new MeshBasicNodeMaterial({side:DoubleSide});
  material.colorNode=color(uv(),frontFacing.select(float(0).toInt(),float(1).toInt()));
  const mesh=new Mesh(geometry,material);
  return {mesh, update(lift,curl){
    for(let i=0;i<=segments;i++) {
      const [x,h]=section(lift,curl,i/segments);
      points.setXYZ(2*i,x,h,-halfSpan); points.setXYZ(2*i+1,x,h,halfSpan);
    }
    points.needsUpdate=true; geometry.computeBoundingSphere();geometry.computeBoundingBox();
  }};
}

export function makeSpecimen(packed,weights=new Float32Array(resolution*modelRows*4)) {
  const model=new DataTexture(weights,resolution,modelRows,RGBAFormat,FloatType);
  model.minFilter=model.magFilter=NearestFilter;model.generateMipmaps=false;model.needsUpdate=true;
  const useLearned=uniform(0,'int');
  const color=(q,face)=>appearance(texture(model),q,face,useLearned);
  const group=new Group(), geometric=new Group(), strip=referenceStrip(color);
  const backing=new MeshBasicNodeMaterial({side:DoubleSide});
  backing.colorNode=color(positionLocal.xz,float(2).toInt());
  geometric.add(carrier(backing),strip.mesh);
  const buffer=new Float32Array(width*rows*4);
  const atlas=new DataTexture(buffer,width,rows,RGBAFormat,FloatType);
  atlas.minFilter=atlas.magFilter=NearestFilter;atlas.generateMipmaps=false;
  const sheet=new MeshBasicNodeMaterial();
  const sample=transfer(texture(atlas),positionLocal,modelWorldMatrixInverse.mul(vec4(cameraPosition,1)).xyz).toVar();
  sheet.colorNode=color(sample.xy,sample.z.toInt());sheet.maskNode=sample.w.greaterThan(.5);
  sheet.addEventListener('dispose',()=>{atlas.dispose();model.dispose();});
  const flat=carrier(sheet);
  const bounds=new BoxGeometry(2.12,.84,1.65);
  bounds.translate(.48,.405,0);
  const envelope=new Mesh(bounds,sheet);envelope.name='Fixed lookup envelope';
  geometric.name='Geometric reference';flat.name='Baked directional material';group.name='Paint lip and oxide';
  group.add(geometric,flat,envelope);
  // Lift the entire inspection window off the shared studio floor.
  group.position.y=.20;
  return {group,update({lift,curl,mode}) {
    useLearned.value=Number(mode==='learned' || mode==='learnedGeometry');
    geometric.visible=mode==='reference' || mode==='learnedGeometry';flat.visible=mode==='window';envelope.visible=!geometric.visible && !flat.visible;
    if(geometric.visible) strip.update(lift,curl);
    else {selectPose(packed,lift,mode==='lift'?0:curl,buffer);atlas.needsUpdate=true;}
  }};
}
