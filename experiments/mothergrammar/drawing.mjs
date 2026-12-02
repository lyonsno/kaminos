import {Vector3, Euler, PerspectiveCamera, Group, Mesh, BufferGeometry, Float32BufferAttribute, MeshStandardMaterial, DoubleSide, Color} from '../../lib/three.core.js';
import {createViewProjection} from '../../view-projection.mjs';
import {piecePoint,profileMatrix} from './structures.mjs';
import {spanMounts,featureId} from './grammar.mjs';

const v=a=>new Vector3(...a);
const corners=[[-.82,-1],[.82,-1],[1,-.73],[1,.73],[.82,1],[-.82,1],[-1,.73],[-1,-.73]];
const palette={opening:0x9cbdc1,'mount-a':0xf6a66c,'mount-b':0xf6a66c,section:0x79d9ca};
const mix=(a,b,t)=>a.clone().lerp(b,t);
function circle(center,x,y,r) {
  return Array.from({length:48},(_,i)=>{
    const angle=2*Math.PI*i/48;
    return center.clone().addScaledVector(x,r*Math.cos(angle)).addScaledVector(y,r*Math.sin(angle));
  });
}
// Both views consume these faces. The conditioning renderer chooses the strength and softness of each mark.
export function makeParts(model) {
  const parts=[];
  function part(id,kind,opacity,softness) {
    const faces=[];
    const shape={id,kind,opacity,softness,faces}; parts.push(shape);
    return {
      face(points,tone){faces.push({points,tone});},
      strip(a,b,tone){for(let i=0;i<a.length;i++){const j=(i+1)%a.length;faces.push({points:[a[i],a[j],b[j],b[i]],tone:typeof tone==='function'?tone(i):tone});}}
    };
  }
  const {opening}=model, rotation=new Euler(...opening.rotation);
  const rim=(w,d,y)=>corners.map(([x,z])=>new Vector3(w*x,y,d*z).multiply(v(opening.scale)).applyEuler(rotation).add(v(opening.position)));
  const shell=part('opening','opening',1,.85);
  const outer=rim(1.13,.80,0),inner=rim(.98,.66,0),floor=rim(.92,.60,-.28);
  shell.strip(outer,rim(1.11,.78,-.33),i=>120+15*Math.cos(i));
  shell.strip(outer,inner,i=>197+15*Math.cos(i));
  shell.strip(inner,floor,i=>95+20*Math.cos(i));
  shell.face(floor,110);

  for(const piece of model.pieces??[]){
    const project=point=>v(piecePoint(model,piece,point));
    const frames=new Map(piece.profiles.map(p=>[p,profileMatrix(model,piece,p)]));
    const loop=(p,inset=1,dz=0)=>corners.map(([x,y])=>new Vector3(x*inset/2,y*inset/2,dz).applyMatrix4(frames.get(p)));
    // Preserve the bearing as two small eyes even with the inter-section skin turned off.
    const bearing=part(piece.id+'/hinge','hinge',.88,1.2);
    for(const side of [-1,1]){
      const at=(x,r)=>circle(new Vector3(x,0,0),new Vector3(0,1,0),new Vector3(0,0,1),r).map(p=>project(p.toArray()));
      const x=side*piece.profiles[0].width/2;
      const a=at(x,.10),b=at(x+side*.075,.10),hole=at(x+side*.075,.052);
      bearing.strip(a,b,124);bearing.strip(b,hole,170);bearing.strip(hole,at(x,.052),105);
    }
    for(const [i,p] of piece.profiles.entries()){
      if(i&&piece.fill>0){
        const skin=part(null,'connection',piece.fill,4);
        skin.strip(loop(piece.profiles[i-1]),loop(p),j=>128+32*Math.cos(j*Math.PI/4));
      }
      const rib=part(piece.id+'/'+p.id,'profile',.82,1.6);
      const front=loop(p,1,.5),back=loop(p,1,-.5);
      rib.strip(front,back,j=>127+32*Math.cos(j*Math.PI/4));
      rib.strip(front,loop(p,.83,.5),156);rib.strip(back,loop(p,.83,-.5),137);
    }
  }
  for(const body of [model,...model.pistons??[]]){
    const id=body.id;
    const [a,b]=spanMounts(model,body).map(v),axis=b.clone().sub(a).normalize();
    const lateral=new Vector3().crossVectors(axis,Math.abs(axis.z)<.9?new Vector3(0,0,1):new Vector3(0,1,0)).normalize();
    const other=new Vector3().crossVectors(axis,lateral);
    const ring=(center,r)=>circle(center,lateral,other,r);
    const stations=[...body.sections].sort((l,r)=>l.t-r.t);
    if(body.occupancy>0)for(let i=1;i<stations.length;i++){
      const l=stations[i-1],r=stations[i];
      const sleeve=part(null,'connection',body.occupancy,3.5);
      // The narrower consecutive section determines the next implied cylinder.
      const radius=Math.min(l.radius,r.radius);
      sleeve.strip(ring(mix(a,b,l.t),radius),ring(mix(a,b,r.t),radius),j=>130+45*Math.cos(j*Math.PI/24));
    }
    for(const s of stations){
      const center=mix(a,b,s.t),width=.032;
      const back=center.clone().addScaledVector(axis,-width),front=center.clone().addScaledVector(axis,width);
      const band=part(featureId(id,s.id),'section',.86,1.35);
      band.strip(ring(back,s.radius),ring(front,s.radius),j=>117+48*Math.cos(j*Math.PI/24));
      band.strip(ring(front,s.radius),ring(front,s.radius*.76),180);
      band.strip(ring(back,s.radius),ring(back,s.radius*.76),147);
      band.strip(ring(back,s.radius*.76),ring(front,s.radius*.76),102);
    }
    for(const [i,m] of [a,b].entries()){
      const pin=part(featureId(id,i?'mount-b':'mount-a'),'mount',.85,1.3);
      const x=new Vector3(1,0,0),y=new Vector3(0,1,0);
      const back=m.clone().add(new Vector3(0,0,-.085)),front=m.clone().add(new Vector3(0,0,.085));
      const loop=(p,r)=>circle(p,x,y,r);
      pin.strip(loop(front,.145),loop(front,.069),176);
      pin.strip(loop(back,.145),loop(back,.069),145);
      pin.strip(loop(back,.145),loop(front,.145),j=>120+32*Math.cos(j*Math.PI/24));
      pin.strip(loop(back,.069),loop(front,.069),97);
    }
  }
  return parts;
}
export function buildHandles(parts) {
  const group=new Group();
  for(const part of parts){
    const points=[],colors=[];
    const base=new Color(part.kind==='mount'?palette['mount-a']:part.kind==='profile'?0xcca2e5:part.kind==='hinge'?0xe6c384:palette[part.id]??palette.section);
    for(const {points:polygon,tone} of part.faces){
      const color=base.clone().multiplyScalar(tone/175);
      for(let j=1;j<polygon.length-1;j++)for(const p of [polygon[0],polygon[j],polygon[j+1]]){
        points.push(p.x,p.y,p.z); colors.push(color.r,color.g,color.b);
      }
    }
    const geo=new BufferGeometry();
    geo.setAttribute('position',new Float32BufferAttribute(points,3));
    geo.setAttribute('color',new Float32BufferAttribute(colors,3));geo.computeVertexNormals();
    const guide=part.kind==='connection';
    const mat=new MeshStandardMaterial({vertexColors:true,side:DoubleSide,roughness:.65,metalness:.12,transparent:guide,opacity:guide?part.opacity*.48:1,depthWrite:!guide});
    const mesh=new Mesh(geo,mat);mesh.userData.feature=part.id;group.add(mesh);
  }
  return group;
}
export function viewCamera(view,aspect=1) {
  const camera=new PerspectiveCamera(view.fov,aspect,view.near,view.far);
  camera.position.fromArray(view.position);camera.up.fromArray(view.up);camera.lookAt(v(view.target));
  camera.zoom=view.zoom;
  if(view.projection?.orthographic)createViewProjection({camera,target:()=>v(view.target)}).setOrthographic(true);
  else camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return camera;
}
export function paintPlate(canvas,layer,parts,view,world) {
  const camera=viewCamera(view);
  const size=canvas.width,ctx=canvas.getContext('2d'),buf=layer.getContext('2d');
  ctx.fillStyle='#b7b7b7';ctx.fillRect(0,0,size,size);
  const point=p=>{
    const cameraPoint=p.clone().applyMatrix4(world).applyMatrix4(camera.matrixWorldInverse);
    const ndc=cameraPoint.clone().applyMatrix4(camera.projectionMatrix);
    return [(ndc.x+1)*size/2,(1-ndc.y)*size/2,-cameraPoint.z];
  };
  const depth=points=>points.reduce((s,p)=>s+p[2],0)/points.length;
  const projected=parts.map(part=>{
    const faces=part.faces.map(f=>({...f,points:f.points.map(point)})).filter(f=>f.points.every(p=>p[2]>view.near&&p[2]<view.far));
    faces.sort((a,b)=>depth(b.points)-depth(a.points));
    return {...part,faces,z:faces.length?faces.reduce((s,f)=>s+depth(f.points),0)/faces.length:0};
  });
  for(const part of projected.sort((a,b)=>b.z-a.z)){
    buf.clearRect(0,0,size,size);
    for(const {points,tone} of part.faces){
      const shade=Math.round(tone);buf.fillStyle='rgb('+shade+' '+shade+' '+shade+')';buf.strokeStyle=buf.fillStyle;
      buf.beginPath();buf.moveTo(...points[0].slice(0,2));
      for(const [x,y] of points.slice(1))buf.lineTo(x,y);
      buf.closePath();buf.fill();buf.lineWidth=.55;buf.stroke();
    }
    ctx.save();ctx.globalAlpha=part.opacity;ctx.filter='blur('+part.softness+'px)';ctx.drawImage(layer,0,0);ctx.restore();
  }
}
