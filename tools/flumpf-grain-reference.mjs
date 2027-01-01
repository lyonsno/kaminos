// Offline visibility control for the two-foot lab. The patch spans 160 mm,
// centered between the two tracks. Keep packing and the exposed history but
// remove the large trench so its outline and shadows cannot answer for us.
import {Group,Mesh,BoxGeometry} from '../lib/three.core.js';
import {bakeUnderside,shoeSweep} from '../ash/mesh-underside.mjs';
import {createFlumpf} from '../ash/support-patches.mjs';
import {exposed,exposedFinish} from '../ash/floor-work.mjs';
import {coveredFraction,skinSide} from '../ash/mesh-contact-contour.mjs';

export function grainPatch(field){
  const pitch=field.pitch/skinSide;
  if(pitch!==.0025 || !field.floorHistory)throw Error('Expected 2.5 mm ash history');
  const out=new Float32Array(64*64*5);
  for(let j=0;j<64;j++)for(let i=0;i<64;i++){
    const x=(i-10+.5)*pitch,z=(j-56+.5)*pitch;
    const k=(j*64+i)*5;
    out[k]=field.packingAt('floor',x,z);
    const mark=field.floorHistory.sample(x,z);
    const s=mark?.surface;
    if(!s)continue;
    const index=(j%skinSide)*skinSide+(i-10+64)%skinSide;
    for(const part of s.samples?.[index]??s.uniform){
      const a=coveredFraction(part.mask),v=exposed(part.layers,mark.cover);
      out[k+1]+=a*v.work;
      out[k+2]+=a*v.x;
      out[k+3]+=a*v.z;
      out[k+4]+=a*exposedFinish(part.finish,mark.cover);
    }
  }
  return out;
}

// The same window after each operation. Use a pad larger than the window
// so its silhouette cannot reveal which operation occurred.
export function historyPatches(){
  const f=createFlumpf({rail:null,floorHistory:true,poreFraction:.25});
  const p=f.pitch;
  function add(h){
    for(let j=-16;j<13;j++)for(let i=-10;i<15;i++)
      f.add('floor',(i+.5)*p,(j+.5)*p,h*p*p);
  }
  function save(){
    while(f.active())f.advance(1/30);
    return grainPatch(f);
  }
  add(.04);
  const loose=save();
  const plane=new BoxGeometry(.28,.04,.24).translate(0,.02,0);
  const pad=bakeUnderside(new Group().add(new Mesh(plane)));
  const stroke=(a,b)=>f.sweep(a,b,pad.radius,shoeSweep(pad,a,b,0));
  const center=[.055,.036,-.06];
  stroke([.055,.05,-.06],center);
  const press=save();
  const a=[.055,.036,-.085],b=[.055,.036,-.035];
  for(let i=0;i<3;i++){stroke(a,b);stroke(b,a);}
  const rub=save();
  add(.006);
  const dust=save();
  return {loose,press,rub,dust};
}

// Periodic opaque ellipsoids in units of the grain lattice. z is up.
// Each bucket holds the grains overlapping it in that bucket's local frame.
export function grainBed(side){
  if(!Number.isInteger(side)||side<1)throw Error('Invalid grain bed size');
  const cells=Array.from({length:side*side},()=>[]);
  const index=(i,j)=>((j%side+side)%side)*side+(i%side+side)%side;
  let top=0,nx,ny,nz;
  function add(x,y,rx,ry,height,angle,center=0){
    if(!(rx>0 && ry>0 && height>0) || ![x,y,rx,ry,height,angle,center].every(Number.isFinite))
      throw Error('Invalid grain dimensions or position');
    const r=Math.max(rx,ry),s=Math.sin(angle),c=Math.cos(angle);
    const u=1/(rx*rx),v=1/(ry*ry);
    const a=c*c*u+s*s*v,b=c*s*(u-v),d=s*s*u+c*c*v,e=1/(height*height);
    top=Math.max(top,center+height);
    for(let j=Math.floor(y-r);j<=y+r;j++)for(let i=Math.floor(x-r);i<=x+r;i++)
      cells[index(i,j)].push({x:x-i,y:y-j,center,a,b,d,e});
  }
  function hit(x,y,z,dx,dy,dz){
    nx=ny=0;nz=1;
    // At grazing incidence displacements below the surface bias over one
    // lattice unit are numerically coplanar. Resolve a tie upward, preserving
    // the sign of near-horizontal rays and allowing hits across tile seams.
    if(Math.abs(dz)<1e-7)dz=dz<0?-1e-7:1e-7;
    const ground=dz<0?-z/dz:Infinity;
    const end=dz<0?ground:(top-z)/dz;
    let i=Math.floor(x),j=Math.floor(y);
    const sx=dx<0?-1:1,sy=dy<0?-1:1;
    let tx=dx?(i+(dx>0?1:0)-x)/dx:Infinity,ty=dy?(j+(dy>0?1:0)-y)/dy:Infinity;
    let best=ground;
    for(let t=0;t<end && t<best;){
      for(const q of cells[index(i,j)]){
        const X=x-i-q.x,Y=y-j-q.y,Z=z-q.center;
        const U=q.a*dx+q.b*dy,V=q.b*dx+q.d*dy;
        const A=dx*U+dy*V+q.e*dz*dz,B=X*U+Y*V+q.e*Z*dz;
        const C=X*(q.a*X+q.b*Y)+Y*(q.b*X+q.d*Y)+q.e*Z*Z-1;
        const disc=B*B-A*C;
        if(disc<=0)continue;
        const h=(-B-Math.sqrt(disc))/A;
        if(h<=1e-8 || h>=best)continue;
        best=h;
        nx=q.a*X+q.b*Y+h*U;ny=q.b*X+q.d*Y+h*V;nz=q.e*(Z+h*dz);
      }
      if(tx<ty){t=tx;i+=sx;tx+=Math.abs(1/dx);}
      else {t=ty;j+=sy;ty+=Math.abs(1/dy);}
    }
    return best;
  }
  // Orthographic view through (x,y,0). Next-event estimate at every hit.
  // Output in units of albedo/pi for a unit beam. All surfaces reflect .72.
  function light(x,y,eye,lamp,random){
    let z=top+.01,dx=-eye[0],dy=-eye[1],dz=-eye[2];
    if(!(dz<0 && lamp[2]>0))throw Error('Directions must be above the bed');
    x+=dx*z/dz;y+=dy*z/dz;
    let weight=1;
    const out=[0,0,0,0,0];
    for(let depth=0;;depth++){
      const h=hit(x,y,z,dx,dy,dz);
      if(h===Infinity)break;
      const inv=1/Math.sqrt(nx*nx+ny*ny+nz*nz),a=nx*inv,b=ny*inv,c=nz*inv;
      x+=h*dx+1e-7*a;y+=h*dy+1e-7*b;z+=h*dz+1e-7*c;
      const cosine=Math.max(0,a*lamp[0]+b*lamp[1]+c*lamp[2]);
      if(!depth){out[0]=cosine;out[4]=+(z<2e-7);}
      if(cosine>0 && hit(x,y,z,...lamp)===Infinity)
        out[Math.min(depth+1,3)]+=cosine*weight;
      // Cosine sampling cancels the Lambert factor. Russian roulette
      // beyond the first two reflections, without a fixed bounce limit.
      if(depth<2)weight*=.72;
      else if(random()>=.72)break;
      const r=random(),phi=2*Math.PI*random(),w=Math.sqrt(1-r);
      const u=Math.sqrt(r)*Math.cos(phi),v=Math.sqrt(r)*Math.sin(phi);
      // Build the tangent pair from the nearer pole. An underside hit
      // can have c = -1, where the north-pole rotation is singular.
      const sign=c<0?-1:1,k=(a*u+b*v)/(1+sign*c);
      dx=u+a*(w-k);dy=v+b*(w-k);dz=c*w-sign*(a*u+b*v);
    }
    return out;
  }
  return {add,hit,light};
}

// Periodic, opaque, overlapping lobes model two staggered layers of
// aggregates. The lower crowns emerge between upper grains. Recesses and
// the backs of the grains take part in indirect lighting. A diffuse floor
// seals the underside. Neither volume nor the closure law is calibrated.
export function workedGrains(patch,divisor){
  if(![1,3,10].includes(divisor)||patch?.length!==64*64*5 ||
     !patch.every((x,i)=>Number.isFinite(x) && x<=1 && x>=(i%5===2||i%5===3?-1:0)))
    throw Error('Invalid scale or patch');
  const side=32*divisor,scene=grainBed(side);
  for(let j=0;j<side;j++)for(let i=0;i<side;i++){
    // Use a fixed 32×32 motif. The three pitches repeat the same shape
    // statistics even where the supporting contact history changes.
    let seed=1+i%32+32*(j%32);
    const rand=()=>{
      seed=(Math.imul(seed,747796405)+2891336453)>>>0;
      const word=Math.imul((seed>>>(4+(seed>>>28)))^seed,277803737);
      return ((word^(word>>>22))>>>0)/4294967296;
    };
    const x=i+.15+.70*rand(),y=j+.15+.70*rand();
    const k=5*(Math.floor(y*64/side)*64+Math.floor(x*64/side));
    const p=patch[k],work=patch[k+1],a=patch[k+2],b=patch[k+3],rub=patch[k+4];
    const axis=.5*Math.atan2(b,a),stretch=1+.38*Math.min(work,Math.hypot(a,b),1);
    // Compress the top layer into the pores. Wear flattens just the crowns.
    const height=(1-.68*p)*(1-.48*rub);
    const rise=.42+(.32+.28*rand())*height;
    const radius=(.34+.18*rand())*(1+.23*p);
    const lower=.46+.14*rand();
    scene.add(i+.35*rand(),j+.35*rand(),lower,lower*.94,lower,rand()*Math.PI,.29);
    scene.add(x,y,radius*stretch,radius/stretch,radius*height,axis,rise);
    for(let l=0;l<2;l++){
      const angle=rand()*2*Math.PI,r=radius*(.34+.25*rand());
      scene.add(x+.87*radius*Math.cos(angle),y+.87*radius*Math.sin(angle),r,1.15*r,
        r*height,angle,rise-(.12+.25*rand())*radius*height);
    }
  }
  return {side,light:scene.light};
}
