import {shape as b,sideNames,index,size,abdomen} from './body.mjs';
export const vec=()=>new Float64Array(size);
export function dot(a,b) {
  let result=0;
  for(let i=0;i<size;i++) result+=a[i]*b[i];
  return result;
}
export function add(a,b,x) {
  for(let i=0;i<size;i++) a[i]+=x*b[i];
  return a;
}
const basis=i=>{const a=vec();a[i]=1;return a;};

// Absolute position, its derivatives with respect to every generalized
// coordinate, and the acceleration term with q'' held at zero.
export function layout(q,v,contents=0) {
  const nodes={},masses=[],contacts=[],bones=[];
  const pelvis={angle:q[2],j:basis(2)};
  function turn(parent,key) {
    const i=index(key),j=parent.j.slice();
    j[i]++;
    return {angle:parent.angle+q[i],j};
  }
  function point(p,r,x,y,slide=null,axis=0) {
    const co=Math.cos(r.angle),si=Math.sin(r.angle),omega=dot(r.j,v);
    const u=x*co-y*si,w=x*si+y*co;
    const a={x:p.x+u,y:p.y+w,jx:add(p.jx.slice(),r.j,-w),jy:add(p.jy.slice(),r.j,u),
      bx:p.bx-omega*omega*u,by:p.by-omega*omega*w};
    if(slide) {
      const i=index(slide),dx=axis?-si:co,dy=axis?co:si;
      a.jx[i]+=dx;a.jy[i]+=dy;
      a.bx-=2*omega*v[i]*dy;a.by+=2*omega*v[i]*dx;
    }
    return a;
  }
  function mass(p,m,r,len=0,radius=0) {
    masses.push({p,mass:m,j:r.j,I:m*(len*len/12+radius*radius/2)});
  }
  function contact(name,radius,pad=null) {
    contacts.push({name,radius,pad,p:nodes[name]});
  }
  function rod(from,to,r,len,m) {
    mass(point(nodes[from],r,len/2,0),m,r,len);
    nodes[to]=point(nodes[from],r,len,0);
    bones.push([from,to]);
  }
  const hip=nodes.D0={x:q[0],y:q[1],jx:basis(0),jy:basis(1),bx:0,by:0};
  mass(hip,b.mass.pelvis,pelvis,b.pelvis);
  nodes.P=point(hip,pelvis,-b.pelvis/2,0);
  nodes.V=point(hip,pelvis,0,-b.hipBelly);
  contact('P',.055);contact('V',b.skin);contact('D0',.05);
  const spine=[pelvis];
  for(let i=0;i<b.spine.length;i++) {
    spine.push(turn(spine[i],'spine'+i));
    rod('D'+i,'D'+(i+1),spine[i+1],b.spine[i],(b.mass.spine-contents)/6);
    contact('D'+(i+1),b.skin);
  }
  const neck=turn(spine[6],'neck0'),head=turn(neck,'neck1');
  rod('D6','N',neck,b.neck[0],b.mass.neck/2);
  rod('N','H',head,b.neck[1],b.mass.neck/2);
  mass(nodes.H,b.mass.head,head,0,b.head);
  contact('N',b.skin);contact('H',b.head);
  for (const [i,k] of b.ribStations.entries()) {
    const r=turn(spine[k],'rib'+i),top=nodes['D'+k];
    nodes['F'+i]=point(top,r,0,-b.rib);
    mass(point(top,r,0,-b.rib/2),b.mass.rib,r,b.rib);
    contact('F'+i,b.skin);
    if(i===0) {
      // A belongs to the last lumbar link, F0 to the hinged first rib.
      // Start at their midpoint and bow towards the chest in the rib frame.
      // Both moving anchors contribute to M's Jacobian and acceleration.
      nodes.A=point(top,spine[k],-b.diaphragmOffset,0);
      const half=point(top,spine[k],-b.diaphragmOffset/2,0);
      nodes.M=point(half,r,q[index('bow')],-b.rib/2,'bow');
      mass(nodes.M,b.mass.bow,r);
    }
  }
  // Belly coordinate is a radial translation, positive towards the floor
  // in the low pose. Use a local frame facing backwards for that slider.
  const down={angle:spine[1].angle+Math.PI,j:spine[1].j};
  nodes.B=point(nodes.D1,down,0,q[index('belly')],'belly',1);
  mass(nodes.B,b.mass.belly,spine[1]);contact('B',b.skin);
  // A carried point mass attached to the mean of the boundary samples.
  // The same linear combination applies to velocity and convective
  // acceleration, so both gravity and inertia load the moving chamber.
  let cargo;
  if(contents>0){
    cargo={x:0,y:0,jx:vec(),jy:vec(),bx:0,by:0};
    for(const id of abdomen){
      const p=nodes[id],w=1/abdomen.length;
      for(const k of ['x','y','bx','by'])cargo[k]+=w*p[k];
      add(cargo.jx,p.jx,w);add(cargo.jy,p.jy,w);
    }
    mass(cargo,contents,pelvis);
  }
  for(const s of sideNames) {
    const thigh=turn(pelvis,s+'Hip'),shank=turn(thigh,s+'Knee'),foot=turn(shank,s+'Ankle');
    rod('D0',s+'Knee',thigh,b.thigh,b.mass.thigh);
    rod(s+'Knee',s+'Ankle',shank,b.shank,b.mass.shank);
    const a=nodes[s+'Ankle'],y=b.soleRadius-b.ankle,span=b.foot-2*b.soleRadius;
    mass(point(a,foot,b.heel+span/2,y),b.mass.foot,foot,b.foot);
    nodes[s+'Heel']=point(a,foot,b.heel,y);
    nodes[s+'Toe']=point(a,foot,b.heel+span,y);
    for(const name of ['Heel','Toe']) contact(s+name,b.soleRadius,s+'Foot');
    nodes[s+'Slide']=point(nodes.D6,spine[6],b.shoulder[0]+q[index(s+'Slide')],b.shoulder[1],s+'Slide');
    const arm=turn(spine[6],s+'Shoulder'),fore=turn(arm,s+'Elbow'),hand=turn(fore,s+'Wrist');
    rod(s+'Slide',s+'Elbow',arm,b.upper,b.mass.upper);
    rod(s+'Elbow',s+'Wrist',fore,b.forearm,b.mass.forearm);
    const w=nodes[s+'Wrist'];
    mass(point(w,hand,0,-b.handRadius),b.mass.hand,hand,b.hand);
    for(const [id,sign] of [['Palm',-1],['Tip',1]]) {
      nodes[s+id]=point(w,hand,sign*(b.hand/2-b.handRadius),-b.handRadius);
      contact(s+id,b.handRadius,s+'Hand');
    }
    for (const name of ['Knee','Elbow','Wrist','Ankle','Slide']) contact(s+name,b.bone);
  }
  const a=nodes.leftSlide,both=nodes.rightSlide;
  const mean=(a,b)=>a.map((x,i)=>(x+b[i])/2);
  nodes.yoke={x:(a.x+both.x)/2,y:(a.y+both.y)/2,jx:mean(a.jx,both.jx),jy:mean(a.jy,both.jy)};
  return {nodes,masses,contacts,bones,cargo};
}

export function polygon(nodes,ids) {
  const gradient=vec(),ps=ids.map(id=>nodes[id]);
  let area=0;
  for (let i=0;i<ps.length;i++) {
    const a=ps.at(i-1),p=ps[i],b=ps[(i+1)%ps.length];
    area+=p.x*b.y-p.y*b.x;
    add(gradient,p.jx,.5*(b.y-a.y));add(gradient,p.jy,.5*(a.x-b.x));
  }
  if (!(area>0)) throw Error('Invalid chamber boundary orientation');
  const cross=(a,b,c)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
  for(let i=0;i<ps.length;i++) {
    const a=ps.at(i-1),b=ps[i];
    if(a.x===b.x&&a.y===b.y) throw Error('Collapsed chamber boundary');
    for(let j=i+2;j<ps.length;j++) {
      if (!i&&j===ps.length-1) continue;
      const u=ps[j-1],w=ps[j];
      if(Math.max(a.x,b.x)<Math.min(u.x,w.x)||Math.min(a.x,b.x)>Math.max(u.x,w.x)||
        Math.max(a.y,b.y)<Math.min(u.y,w.y)||Math.min(a.y,b.y)>Math.max(u.y,w.y)) continue;
      if(cross(a,b,u)*cross(a,b,w)<=0 && cross(u,w,a)*cross(u,w,b)<=0) throw Error('Crossed chamber boundary');
    }
  }
  return {area:area*.5,gradient};
}

export function pathLength(nodes,ids) {
  const gradient=vec();
  let length=0;
  for(let i=1;i<ids.length;i++) {
    const p=nodes[ids[i-1]],q=nodes[ids[i]],x=q.x-p.x,y=q.y-p.y,l=Math.hypot(x,y);
    length+=l;
    add(gradient,p.jx,-x/l);add(gradient,q.jx,x/l);
    add(gradient,p.jy,-y/l);add(gradient,q.jy,y/l);
  }
  return {length,gradient};
}
