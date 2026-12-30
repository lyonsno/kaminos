import * as T from '../../lib/three.webgpu.js';
import {chalk,oxideGrain,coatingFinish} from './source.mjs';
import {weldedCorners} from './hand-release.mjs';
import {bedHeight,plate} from './hand-sheet.mjs';

const uv=p=>[(p.x+1.03)/2.06,(p.z+.76)/1.52];
function surfaceMap(finish){
  const w=384,h=284,rgba=new Uint8Array(w*h*4);
  for(let j=0;j<h;j++)for(let i=0;i<w;i++){
    const x=(i+.5)*2.06/w-1.03,z=(j+.5)*1.52/h-.76;
    const grain=oxideGrain(x,z),enamel=chalk(x,z),wear=finish==='oxide'?grain.hue:enamel;
    const palette=coatingFinish.palette[coatingFinish[finish](wear)].color;
    const grit=((i*73856093 ^ j*19349663)>>>0)%251/250;
    const micro=finish==='oxide'?.42+.41*grain.hue+.54*grit:.78+.12*enamel+.12*grit;
    const color=new T.Color(...palette).multiplyScalar(micro).convertLinearToSRGB();
    rgba.set([color.r*255,color.g*255,color.b*255,255],4*(j*w+i));
  }
  const map=new T.DataTexture(rgba,w,h);map.colorSpace=T.SRGBColorSpace;map.magFilter=T.LinearFilter;
  map.minFilter=T.LinearMipmapLinearFilter;map.generateMipmaps=true;map.needsUpdate=true;return map;
}
function layer(capacity,options){
  const geom=new T.BufferGeometry();
  for(const [key,width] of [['position',3],['normal',3],['uv',2]])geom.setAttribute(key,new T.BufferAttribute(new Float32Array(capacity*width),width).setUsage(T.DynamicDrawUsage));
  const mesh=new T.Mesh(geom,new T.MeshStandardMaterial(options));
  mesh.frustumCulled=false;mesh.castShadow=true;mesh.receiveShadow=true;return mesh;
}
export function createHandMesh(sheet){
  const root=new T.Group();root.name='Weathered enamel on steel';
  const count=sheet.cells.length,top=layer(count*3,{map:surfaceMap('enamel'),roughness:.43}),
    back=layer(count*3,{map:surfaceMap('under'),roughness:.84}),
    rim=layer(count*18,{color:0x9e704e,roughness:.78});
  top.name='Enamel';back.name='Paint underside';rim.name='Fracture edge';
  const bed=new T.PlaneGeometry(plate.halfWidth*2,plate.halfDepth*2,68,50);bed.rotateX(-Math.PI/2);
  const pos=bed.attributes.position;
  for(let i=0;i<pos.count;i++){
    // The boundary vertices have been rounded to Float32.
    const x=Math.min(plate.halfWidth,Math.max(-plate.halfWidth,pos.getX(i)));
    const z=Math.min(plate.halfDepth,Math.max(-plate.halfDepth,pos.getZ(i)));
    pos.setY(i,bedHeight(x,z));
    bed.attributes.uv.setXY(i,(pos.getX(i)+1.03)/2.06,(pos.getZ(i)+.76)/1.52);
  }
  bed.computeVertexNormals();
  const oxideMap=surfaceMap('oxide');
  const oxide=new T.Mesh(bed,new T.MeshStandardMaterial({map:oxideMap,bumpMap:oxideMap,bumpScale:.009,roughness:.92}));
  oxide.name='Oxide bed';oxide.receiveShadow=true;
  const steel=new T.Mesh(new T.BoxGeometry(2.058,.065,1.518),new T.MeshStandardMaterial({color:0x51342b,roughness:.82}));
  steel.position.y=plate.bottom+.065/2;steel.name='Steel edge';root.add(steel,oxide,top,back,rim);
  const mat=new T.Mesh(new T.BoxGeometry(1,.018,1),new T.MeshStandardMaterial({color:0x373d42,roughness:.95}));
  mat.name='Catch mat';mat.position.y=plate.bottom-.009;mat.receiveShadow=true;root.add(mat);
  const n=new T.Vector3(),v=new T.Vector3(),vertices=Array.from({length:3*count},()=>new T.Vector3());
  const normals=vertices.map(()=>new T.Vector3());
  const faceIds=[],rimIds=[];const parent=new Int32Array(3*count),sizes=new Int32Array(3*count);
  function update(state){
    const {cells,seams}=state;
    // Average corners only around intact welds. A split may have two positions
    // at the same material address, each belonging to a different flake.
    for(let i=0;i<parent.length;i++){sizes[i]=0;vertices[i].set(0,0,0);normals[i].set(0,0,0);}
    weldedCorners(cells,seams,parent);
    for(const c of cells)if(!c.removed)for(let i=0;i<3;i++){
      const idx=parent[c.id*3+i];vertices[idx].add(c.p[i]);sizes[idx]++;
    }
    for(let i=0;i<sizes.length;i++)if(sizes[i])vertices[i].divideScalar(sizes[i]);
    for(const c of cells)if(!c.removed){
      const indices=c.p.map((_,i)=>parent[c.id*3+i]),[a,b,d]=indices.map(i=>vertices[i]);
      n.subVectors(b,a).cross(v.subVectors(d,a));
      for(const i of indices)normals[i].add(n);
    }
    for(let i=0;i<sizes.length;i++)if(sizes[i])normals[i].normalize();
    // The mat sits flush with the bottom of the plate. Extend its apron
    // for long pulls so a recovered scrap always has visible support.
    let mx=1.75,mz=1.36;
    for(let i=0;i<sizes.length;i++)if(sizes[i]){
      mx=Math.max(mx,Math.abs(vertices[i].x)+.08);
      mz=Math.max(mz,Math.abs(vertices[i].z)+.08);
    }
    mat.scale.set(2*mx,1,2*mz);
    let nt=0,nr=0;faceIds.length=0;rimIds.length=0;
    function write(m,i,q,rest){m.geometry.attributes.position.setXYZ(i,q.x,q.y,q.z);m.geometry.attributes.uv.setXY(i,...uv(rest));}
    for(const c of cells)if(!c.removed){
      const pts=c.p.map((_,i)=>vertices[parent[c.id*3+i]]);
      const ns=pts.map((_,i)=>normals[parent[c.id*3+i]]);
      const hi=pts.map((p,i)=>p.clone().addScaledVector(ns[i],.008)),lo=pts.map((p,i)=>p.clone().addScaledVector(ns[i],-.008));
      faceIds.push(c.id);
      for(let i=0;i<3;i++){
        write(top,nt+i,hi[i],c.rest[i]);write(back,nt+2-i,lo[i],c.rest[i]);
        const q=ns[i];top.geometry.attributes.normal.setXYZ(nt+i,q.x,q.y,q.z);back.geometry.attributes.normal.setXYZ(nt+2-i,-q.x,-q.y,-q.z);
        if(c.edges[i]&&!c.edges[i].broken)continue;
        const j=(i+1)%3;rimIds.push(c.id,c.id);
        for(const [q,k] of [[hi[i],i],[lo[i],i],[lo[j],j],[hi[i],i],[lo[j],j],[hi[j],j]])write(rim,nr++,q,c.rest[k]);
      }
      nt+=3;
    }
    for(const [m,length] of [[top,nt],[back,nt],[rim,nr]]){
      const g=m.geometry,previous=g.drawRange.count;
      if(Number.isFinite(previous)&&length<previous)g.attributes.position.array.fill(0,3*length,3*previous);
      g.setDrawRange(0,length);g.attributes.position.needsUpdate=true;g.attributes.uv.needsUpdate=true;
      if(m===rim)g.computeVertexNormals();else g.attributes.normal.needsUpdate=true;g.computeBoundingSphere();g.computeBoundingBox();
    }
  }
  update(sheet);
  return {root,top,back,rim,oxide,steel,mat,faceIds,rimIds,update};
}
