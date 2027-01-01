import {Box3, DoubleSide, Matrix4, Ray, Vector3} from '../lib/three.core.js';
import {MeshBVH} from '../lib/three-mesh-bvh.module.js';

import {floorContourSweep} from './mesh-contact-contour.mjs';

const trees = new WeakMap();
const resolution = 32;
const empty = 255;

// The lowest hit above each sample, measured relative to the tool pivot.
// Yaw and translation can be applied to the baked grid without resampling it.
export function bakeUnderside(root, pose = new Matrix4()) {
  root.updateWorldMatrix(true,true);
  const inverseRoot = root.matrixWorld.clone().invert();
  const bounds = new Box3(), meshes = [];
  root.traverseVisible(node => {
    if (!node.isMesh || !node.geometry?.attributes.position?.count) return;
    const geometry = node.geometry;
    if (!trees.has(geometry)) trees.set(geometry,new MeshBVH(geometry,{indirect:true}));
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    const frame = pose.clone().multiply(inverseRoot).multiply(node.matrixWorld);
    bounds.union(geometry.boundingBox.clone().applyMatrix4(frame));
    meshes.push({geometry,tree:trees.get(geometry),frame,inverse:frame.clone().invert()});
  });
  const size = bounds.getSize(new Vector3());
  if (!meshes.length || !(size.x>0 && size.z>0)) throw Error('Tool has no projected contact area');
  const n = resolution, values = new Uint8Array(n*n).fill(empty);
  const rows = new Uint8Array(n).fill(empty), columns = rows.slice();
  const ray = new Ray(new Vector3(),new Vector3(0,1,0)), local = new Ray(), point = new Vector3();
  const stepX = size.x/n, stepZ = size.z/n;
  let hits=0;
  for (let j=0;j<n;j++) for (let i=0;i<n;i++) {
    ray.origin.set(bounds.min.x+(i+.5)*stepX,bounds.min.y-Math.max(size.y,stepX,stepZ),bounds.min.z+(j+.5)*stepZ);
    let y=Infinity;
    for (const {tree,inverse,frame} of meshes) {
      const hit=tree.raycastFirst(local.copy(ray).applyMatrix4(inverse),DoubleSide);
      if (hit) y=Math.min(y,point.copy(hit.point).applyMatrix4(frame).y);
    }
    if (!Number.isFinite(y)) continue;
    const q = size.y ? Math.max(0,Math.min(254,Math.round(254*(y-bounds.min.y)/size.y))) : 0;
    values[j*n+i]=q;
    rows[j]=Math.min(rows[j],q);
    columns[i]=Math.min(columns[i],q);
    hits++;
  }
  if (!hits) throw Error('Tool has no sampled underside');
  const radius=Math.hypot(Math.max(Math.abs(bounds.min.x),Math.abs(bounds.max.x)),Math.max(Math.abs(bounds.min.z),Math.abs(bounds.max.z)));
  // Cache sections where just the lowest texels can touch the exposed bed.
  const rowWidths=new Uint8Array(n), columnWidths=new Uint8Array(n);
  const rowNext=rows.slice().fill(empty), columnNext=columns.slice().fill(empty);
  for(let j=0;j<n;j++) for(let i=0;i<n;i++){
    const q=values[j*n+i];
    if(q===empty) continue;
    if(q===rows[j]) rowWidths[j]++; else rowNext[j]=Math.min(rowNext[j],q);
    if(q===columns[i]) columnWidths[i]++; else columnNext[i]=Math.min(columnNext[i],q);
  }
  const floorContour=(from,to,yaw,pitch)=>floorContourSweep(meshes,from,to,yaw,pitch);
  return {floorContour,n,values,rows,columns,sampledMinY:bounds.min.y+Math.min(...rows)*size.y/254,rowWidths,columnWidths,rowNext,columnNext,stepX,stepZ,minX:bounds.min.x,minZ:bounds.min.z,minY:bounds.min.y,maxY:bounds.max.y,unitY:size.y/254,radius,hits};
}

// Carry = surviving old direction. Weight = the direction acquired on this
// sweep. Sliding works the exposed skin while a cut uncovers fresh material.
// Both rates integrate over distance so splitting a drag preserves the result.
const rubDistance=.025;
function rub(contact,travel,continuousCut=0) {
  const work=travel/rubDistance, decay=work+continuousCut/.012;
  if (decay<=0) return;
  const retained=Math.exp(-decay);
  // A long rub divided into mouse events travels the same distance.
  // Only the exposed orientation saturates with each increment.
  contact.work+=work;
  contact.keep*=retained;
  contact.weight=contact.weight*retained+(work/decay)*-Math.expm1(-decay);
}

function uncover(contact,cut) {
  if (cut<=1e-8) return;
  const retained=Math.exp(-cut/.012);
  contact.keep*=retained;
  contact.weight*=retained;
}

// Clip a receiver sample's path through the tool-local grid. Full-length
// level sweeps along either map axis reduce to a single cross-section lookup.
// Short strokes, ends and oblique sweeps visit just the intersected texels.
export function shoeSweep(map,from,to,yaw,yawStep=0) {
  const {n,values,rows,columns,stepX,stepZ,minX,minZ,minY,unitY}=map;
  const c=Math.cos(yaw),s=Math.sin(yaw);
  const dx=from[0]-to[0], dz=from[2]-to[2];
  const du=(c*dx-s*dz)/stepX, dv=(s*dx+c*dz)/stepZ, dy=to[1]-from[1];
  const decode=(q,y)=>q===empty ? Infinity : y+minY+q*unitY;
  const translation=Math.hypot(dx,dz);
  function height(x,z,contact,ashTop=Infinity) {
    let speed=translation;
    if (contact) {
      // This step is evaluated at its midpoint orientation. Rigid twist
      // contributes local tangential travel even when the pivot is fixed.
      contact.dx=-dx+yawStep*(z-(from[2]+to[2])*.5);
      contact.dz=-dz-yawStep*(x-(from[0]+to[0])*.5);
      contact.keep=1;
      contact.weight=0;
      contact.work=0;
      if (yawStep) speed=Math.hypot(contact.dx,contact.dz);
    }
    const rx=x-from[0],rz=z-from[2];
    const u=(c*rx-s*rz-minX)/stepX, v=(s*rx+c*rz-minZ)/stepZ;
    let enter=0,leave=1;
    if (Math.abs(du)<1e-10) {if (u<0 || u>=n) return Infinity;}
    else {
      const a=-u/du,b=(n-u)/du;
      enter=Math.max(enter,Math.min(a,b)); leave=Math.min(leave,Math.max(a,b));
    }
    if (Math.abs(dv)<1e-10) {if (v<0 || v>=n) return Infinity;}
    else {
      const a=-v/dv,b=(n-v)/dv;
      enter=Math.max(enter,Math.min(a,b)); leave=Math.min(leave,Math.max(a,b));
    }
    if (enter>=leave) return Infinity;
    if (dy===0) {
      const alongZ=Math.abs(du)<1e-10 && Math.abs(dv)*(leave-enter)>=n-1e-8;
      const alongX=Math.abs(dv)<1e-10 && Math.abs(du)*(leave-enter)>=n-1e-8;
      if (alongX || alongZ) {
        const index=Math.floor(alongZ ? u : v);
        const bottom=decode((alongZ ? columns : rows)[index],from[1]);
        if (!contact || bottom>ashTop+1e-8) return bottom;
        const next=(alongZ ? map.columnNext : map.rowNext)[index];
        if (next===empty || decode(next,from[1])>ashTop+1e-8) {
          uncover(contact,ashTop-bottom);
          const occupied=(alongZ ? map.columnWidths : map.rowWidths)[index];
          rub(contact,speed*occupied/Math.abs(alongZ ? dv : du));
          return bottom;
        }
      }
    }
    let t=enter, lowest=Infinity;
    while (t<leave) {
      const probe=Math.min((t+leave)/2,t+1e-8/Math.max(1,Math.abs(du),Math.abs(dv)));
      const i=Math.min(n-1,Math.max(0,Math.floor(u+probe*du)));
      const j=Math.min(n-1,Math.max(0,Math.floor(v+probe*dv)));
      const endU=Math.abs(du)<1e-10 ? Infinity : ((du>0?i+1:i)-u)/du;
      const endV=Math.abs(dv)<1e-10 ? Infinity : ((dv>0?j+1:j)-v)/dv;
      const next=Math.min(leave,endU,endV);
      const q=values[j*n+i],bottom=decode(q,from[1]+dy*(dy<0?next:t));
      const surface=Math.min(ashTop,lowest);
      if (contact && q!==empty && bottom<=surface+1e-8) {
        const entry=decode(q,from[1]+dy*t);
        uncover(contact,surface-entry);
        if (dy===0) rub(contact,speed*(next-t));
        if (dy<0) {
          const begins=t+Math.max(0,(entry-surface)/-dy);
          rub(contact,speed*Math.max(0,next-begins),Math.max(0,Math.min(entry,surface)-bottom));
        }
      }
      lowest=Math.min(lowest,bottom);
      if (next<=t) break;
      t=next;
    }
    return lowest;
  }
  // Loading uses the sampled underside along this contact lane. The broad
  // phase uses transformed mesh bounds, which may extend below every foot.
  let section;
  function soleOffsetAt(x,z,fallback=map.sampledMinY??minY) {
    let y;
    if (translation>0) {
      // Project onto the cross-section through the pivot. The same line has
      // the same section if the host delivers the stroke in smaller pieces.
      const ux=-dx/translation,uz=-dz/translation;
      const across=(z-from[2])*ux-(x-from[0])*uz;
      const wx=-uz*across,wz=ux*across;
      const u=(c*wx-s*wz-minX)/stepX,v=(s*wx+c*wz-minZ)/stepZ;
      if (Math.abs(dv)<1e-9*translation/stepZ) y=decode(rows[Math.floor(v)]??empty,0);
      else if (Math.abs(du)<1e-9*translation/stepX) y=decode(columns[Math.floor(u)]??empty,0);
      else {
        const r=map.radius+Math.max(stepX,stepZ);
        section??=shoeSweep(map,[-ux*r,0,-uz*r],[ux*r,0,uz*r],yaw);
        y=section.height(wx,wz);
      }
    } else y=height(x,z)-Math.min(from[1],to[1]);
    return Number.isFinite(y) ? y : fallback;
  }
  let contour;
  const floorSkin=map.floorContour && ((x,z,pitch,...state)=>{
    contour??=map.floorContour(from,to,yaw,pitch);
    return contour(x,z,pitch,...state);
  });
  const level=translation && !dy && !yawStep ? {work:translation/rubDistance,
    x:(dx*dx-dz*dz)/translation**2,z:2*dx*dz/translation**2} : null;
  return {floorSkin,level,map,yaw,radius:map.radius,minY:Math.min(from[1],to[1])+minY,maxY:Math.max(from[1],to[1])+map.maxY,height,soleOffsetAt};
}
