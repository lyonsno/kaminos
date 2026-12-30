// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {receivingSurface} from '../experiments/flumpf-kiln-fixture.mjs';
import {yardGrateSurface} from '../experiments/flumpf-grate-support.mjs';
import {Box3,BoxGeometry,Mesh} from '../lib/three.core.js';
import {createFlumpf} from '../ash/support-patches.mjs';
import {bakeUnderside,shoeSweep} from '../ash/mesh-underside.mjs';
import {createFloorHistoryMaterials} from '../ash/floor-history-material.mjs';
import {exposed,skinDepth} from '../ash/floor-work.mjs';
import {createFacetInspection} from '../ash/facet-response.mjs';

function bed(poreFraction=0){
  const f=createFlumpf({rail:null,floorHistory:true,poreFraction});
  assert.equal(f.pitch,.02);
  f.add('floor',.32,.32,.04*f.tileSize**2,0);
  return f;
}

function lift(earlier=false,width=.03){
  const f=bed();
  if(typeof earlier==='number'){
    // A narrow skimming pass works either half of a donor. Mass, velocity
    // and impact point of the subsequent sideways cut are identical.
    const shoe=bakeUnderside(new Mesh(new BoxGeometry(.022,.024,.008).translate(0,.012,0)));
    const a=[.26,.04,earlier],b=[.38,.04,earlier];
    f.sweep(a,b,shoe.radius,shoeSweep(shoe,a,b,0));
    assert.equal(f.parcels.length,0);
  }else if(earlier)for(let j=10;j<22;j++)for(let i=14;i<18;i++){
    f.floorHistory.record((i+.5)*f.pitch,(j+.5)*f.pitch,.04,Math.SQRT1_2,Math.SQRT1_2,1);
  }
  const pad=bakeUnderside(new Mesh(new BoxGeometry(width,.03,.036).translate(0,.015,0)));
  const a=[.32,.034,.24], b=[.32,.034,.40];
  f.sweep(a,b,pad.radius,shoeSweep(pad,a,b,0));
  const p=f.parcels.find(q=>q.vx>0 && q.z>.30 && q.z<.32);
  assert.ok(p && p.volume>0);
  return p;
}

function atlas(f){
  const floor=createFloorHistoryMaterials({color:0xffffff,roughness:.95},undefined,true,createFacetInspection());
  try{
    floor.update(f,new Map(),true);
    const {data,width}=floor.get('0,0').map.image;
    assert.equal(width,256);
    return data;
  }finally{floor.clear();}
}

// Replay one real packet at controlled impact coordinates in a flat receiver.
function land(p,x,count=1){
  const f=bed(),dt=1/30;
  for(let i=0;i<count;i++)f.parcels.push({...p,x:x-p.vx*dt,z:.31-p.vz*dt,
    y:.041,vy:-.25,volume:p.volume/count,closed:p.closed/count});
  assert.ok(Math.abs(f.advance(dt)-p.volume)<1e-12);
  assert.equal(f.settlement().slumpedVolume,0);
  assert.ok(Math.abs(f.height('floor',x,.31)-.04-p.volume/f.pitch**2)<1e-12);
  const pixels=atlas(f);
  let work=0,moment=0,weightedX=0;
  for(let i=0;i<pixels.length;i+=4){
    const weight=255-pixels[i];
    work+=weight;
    moment+=pixels[i+2]-128;
    weightedX+=weight*((i/4)%256+.5)*f.tileSize/256;
  }
  assert.ok(work>0);
  return {f,pixels,centroid:weightedX/work,work,moment};
}

test('the optical centre follows impact within one mass cell and across its boundary',()=>{
  const p=lift(false,.04); // centred contact across two complete cells
  for(const x of [.345,.359,.361]){
    const {centroid}=land(p,x);
    assert.ok(Math.abs(centroid-x)<.00075,'impact '+x+' left its centre at '+centroid);
  }
  assert.deepEqual(land(p,.359,7).pixels,land(p,.359).pixels);
});

test('equal cuts carry the exposed work of the excavated bed into the new bank',()=>{
  const loose=lift(),scored=lift(true);
  assert.equal(scored.volume,loose.volume);
  const a=land(loose,.35),b=land(scored,.35);
  assert.ok(b.work>a.work && b.moment>a.moment,'donor history must survive identical flight');
  for(let j=14;j<17;j++)for(let i=16;i<19;i++)b.f.add('floor',(i+.5)*.02,(j+.5)*.02,.013*.02**2);
  assert.ok(!b.f.floorHistory.sample(.35,.31)?.strength,'a full dusting hides imported work');
});

test('settling carries only exposed material, preserving its axis across a downhill step',()=>{
  function slump(cover){
    const f=bed(),p=f.pitch,x=.31,z=.31,area=p*p;
    // Isolate the left outlet. In a four-way split each side gets
    // only a quarter of this much material in the same step.
    for(const [dx,dz] of [[1,0],[0,1],[0,-1]])f.add('floor',x+p*dx,z+p*dz,.018*area);
    f.add('floor',x,z,(.034-cover)*area);
    f.floorHistory.record(x,z,.074-cover,Math.SQRT1_2,Math.SQRT1_2,1);
    if(cover)f.add('floor',x,z,cover*area);
    f.parcels.push({x,z,y:.075,vy:-.25,vx:0,vz:0,volume:.0002*area,floorLevel:5});
    f.advance(1/30);
    assert.ok(f.settlement().slumpedVolume>0);
    return f.floorHistory.sample(x-p,z);
  }
  const moved=slump(0);
  assert.ok(moved?.strength>.15,'a leftward slump lost the worked surface');
  assert.ok(Math.abs(moved.direction[1]-Math.SQRT1_2)<1e-6);
  assert.ok(!slump(.013)?.strength,'clean overburden cannot pick up the mark below');
});

test('four simultaneous exits divide one worked skin and preserve the axis',()=>{
  const f=bed(),p=f.pitch,x=.31,z=.31,area=p*p;
  f.add('floor',x,z,.034*area);
  f.floorHistory.record(x,z,.074,Math.SQRT1_2,Math.SQRT1_2,1);
  f.parcels.push({x,z,y:.075,vy:-.25,vx:0,vz:0,volume:.0002*area,floorLevel:5});
  f.advance(1/30);
  const fall=(.0342-1.05*p)/2;
  const layer=1-Math.exp(-1);
  const released=layer*(fall-.0002)/.012;
  assert.ok(Math.abs(f.floorHistory.sample(x,z).strength-(layer-released))<1e-9);
  for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]){
    assert.ok(Math.abs(f.height('floor',x+p*dx,z+p*dz)-.04-fall/4)<1e-12);
    for(let k=0;k<8;k++){
      const distance=p*(.5+(k+.5)/8);
      const mark=f.floorHistory.sample(x+dx*distance,z+dz*distance);
      const share=(2-(2*k+1)/8)/4;
      assert.ok(Math.abs(mark?.strength-released*(1-.0002/.012)*share)<1e-9,
        'each side receives its share of one excavation at sample '+k);
      assert.ok(Math.abs(mark.direction[1]-Math.SQRT1_2)<1e-6);
    }
  }
});

test('a patch shedding and receiving the same amount moves its old work first',()=>{
  const f=bed(),p=f.pitch,x=.31,z=.31;
  for(let j=13;j<=17;j++)for(let i=13;i<=15;i++)
    f.add('floor',(i+.5)*p,(j+.5)*p,(i===15 ? .032 : .064)*p*p);
  f.floorHistory.record(x,z,.072,0,1,1);
  f.floorHistory.record(x-p,z,.104,1,0,1);
  f.parcels.push({x,z,y:.073,vy:-.25,vx:0,vz:0,volume:1e-12*p*p,floorLevel:5});
  f.advance(1/30);
  assert.ok(Math.abs(f.height('floor',x,z)-.072)<2e-12);
  const next=f.floorHistory.sample(x+p,z);
  assert.ok(next?.strength>0 && next.direction[1]===1,'only the old bed reaches the low side');
  const incoming=f.floorHistory.sample(x-.008,z),outgoing=f.floorHistory.sample(x+.008,z);
  assert.ok(incoming.strength<outgoing.strength,'inflow across the left edge must change the middle cell');
});

test('a groove stays on its receiver when a later cut moves the worked grains',()=>{
  const f=bed();
  const shoe=bakeUnderside(new Mesh(new BoxGeometry(.03,.03,.036).translate(0,.015,0)));
  const a=[.32,.04,.24],b=[.32,.04,.40];
  f.sweep(a,b,shoe.radius,shoeSweep(shoe,a,b,0));
  assert.equal(f.parcels.length,0);
  const c=[.32,.034,.24],d=[.32,.034,.40];
  f.sweep(c,d,shoe.radius,shoeSweep(shoe,c,d,0));
  const p=f.parcels.find(q=>q.vx>0 && q.z>.30 && q.z<.32);
  const {f:receiver,pixels,work}=land(p,.35);
  const loose=land(lift(),.35);
  assert.ok(work>loose.work);
  const mark=receiver.floorHistory.sample(.35,.31);
  assert.equal(mark.imprint,undefined);
  assert.ok(mark.direction[0]>.99,'the landing earns a new axis, the old groove stays behind');
  assert.ok(pixels.every((v,i)=>i%4!==1 || v>=128),'no imported groove turned the lip');
});

test('the diagonal comparison crosses only the settled right bed',async()=>{
  const {prepareShoes}=await import('../experiments/flumpf-shoe-fixture.mjs');
  const f=createFlumpf({rail:null,floorHistory:true,poreFraction:.25});
  const root=new Mesh(new BoxGeometry(.035,.056,.1).translate(0,.028,0));
  const tool={root,reference:bakeUnderside(root)};
  const cross=prepareShoes(f,{tools:[tool],base:0,receiver:{depth:0}},tool,'cross');
  assert.ok(f.active() && f.parcels.length);
  while(f.active())f.advance(1/30);
  const left=()=>f.patches('floor').filter(p=>p.u<0);
  const before=left(),stock=f.volume();
  for(const x of [-.64,.64]){
    assert.ok(f.height('floor',x+.12,.12*Math.sqrt(3))<.05);
    assert.ok(f.height('floor',x+.12*Math.sqrt(3),-.12)>.05);
  }
  cross();
  assert.ok(f.active() && f.parcels.length);
  while(f.active())f.advance(1/30);
  assert.deepEqual(left(),before);
  assert.ok(f.height('floor',.64+.12*Math.sqrt(3),-.12)<.05);
  assert.ok(Math.abs(f.volume()-stock)<1e-12);
});

test('a slump moves more of the worked face than the far side of the same cell',()=>{
  const f=bed(),p=f.pitch,x=.31,z=.31;
  // Isolate the step across +X. The shelf extends beyond the awake cells.
  for(let j=11;j<20;j++)for(let i=10;i<=15;i++)f.add('floor',(i+.5)*p,(j+.5)*p,.031*p*p);
  f.floorHistory.record(x,z,.071,Math.SQRT1_2,Math.SQRT1_2,1);
  f.parcels.push({x,z,y:.072,vy:-.25,vx:0,vz:0,volume:1e-12*p*p,floorLevel:5});
  f.advance(1/30);
  const at=u=>f.floorHistory.sample(u,z)?.strength??0;
  assert.ok(at(x-.008)>at(x+.008),'the far edge of the donor should retain more work');
  assert.ok(at(x+p-.008)>at(x+p+.008),'more grains come to rest by the shared edge');
  let sum=0;
  for(let i=0;i<16;i++)sum+=at(.30+(i+.5)*p/8);
  assert.ok(Math.abs(sum/8-(1-Math.exp(-1)))<1e-8,'the loss reaches the other side once');
});

test('a thick worked deposit retains its lower material after the top slumps away',()=>{
  const p=lift(),f=bed(),x=.35,z=.31,dt=1/30;
  const volume=.052*f.pitch**2;
  f.parcels.push({...p,x:x-p.vx*dt,z:z-p.vz*dt,y:.041,vy:-.25,volume,closed:0});
  f.advance(dt);
  const left=f.height('floor',x,z)-.04;
  assert.ok(left>.012 && left<.052-.012);
  assert.ok(f.floorHistory.sample(x,z)?.strength>.1,'the remaining worked ash should still be visible');
});

test('an exact boundary hit leaves its work on the occupied side and never on bare floor',()=>{
  const p=lift(),f=createFlumpf({rail:null,floorHistory:true});
  f.parcels.push({...p,x:.42,z:.31,y:.001,vx:0,vz:.02,vy:-.25});
  assert.equal(f.advance(1/30),p.volume);
  const [patch]=f.patches('floor');
  assert.ok(f.floorHistory.sample(patch.u+.01,.31)?.strength>0);
  assert.equal(f.floorHistory.sample(patch.u+.03,.31),null);
});

test('moving the original rub within a donor moves the extra work within the same landing',()=>{
  const a=lift(.305),b=lift(.315),plain=lift();
  for(const key of ['volume','closed','vx','vz','x','y','z'])assert.equal(a[key],b[key]);
  const base=land(plain,.35).pixels;
  function offset(p){
    const {pixels}=land(p,.35);
    let weighted=0,total=0;
    for(let i=0;i<base.length;i+=4){
      const work=base[i]-pixels[i];
      total+=work;
      weighted+=work*((Math.floor(i/1024)+.5)*.0025-.31);
    }
    assert.ok(total>0);
    return weighted/total;
  }
  assert.ok(offset(a)<-.002 && offset(b)>.002);
});

test('a split spill from metal preserves the rub in the floor texture at equal bulk and packing',()=>{
  const bar=new Mesh(new BoxGeometry(.03,.006,.03).translate(.315,.077,.315));
  bar.updateMatrixWorld(true);
  const rec=receivingSurface(bar,'bar',new Box3().setFromObject(bar),.035,new Map());
  rec.createSurface=yardGrateSurface;
  function spill(p){
    const f=createFlumpf({rail:null,floorHistory:true,poreFraction:.25,receivers:[rec]});
    f.add('floor',.32,.32,.04*f.tileSize**2,0);
    // Keep a distant reference mark in both textures. A clean fall
    // with zero lateral velocity may otherwise need no atlas at all.
    f.floorHistory.record(.11,.11,.04,1,0,1);
    const dt=1/30,before=f.volume();
    f.parcels.push({...p,x:.311-p.vx*dt,z:.313-p.vz*dt,y:.081,vy:-.25,volume:16e-6,closed:3.2e-6});
    f.advance(dt);
    assert.ok(f.parcels.some(q=>q.glide) && f.footprints[0].bulkVolume>0);
    for(let i=0;i<300 && f.active();i++)f.advance(dt);
    const held=f.footprints[0].bulkVolume;
    assert.ok(!f.active() && held>0 && held<16e-6 && f.settlement().footprintShedVolume>0);
    assert.ok(Math.abs(f.volume()-before-19.2e-6)<1e-12);
    const pixels=atlas(f);
    const a=[.32,.038,.26],b=[.32,.038,.38];
    const shoe=bakeUnderside(new Mesh(new BoxGeometry(.08,.02,.03).translate(0,.01,0)));
    const cut=f.sweep(a,b,shoe.radius,shoeSweep(shoe,a,b,0));
    assert.ok(cut.removed>0);
    const work=f.parcels.reduce((sum,q)=>{
      const samples=q.footprint.samples;
      for(let i=1;i<samples.length;i+=4)sum+=q.volume*samples[i];
      return sum;
    },0);
    return {held,pixels,work};
  }
  const plain=spill(lift()),rubbed=spill(lift(true));
  assert.equal(plain.held,rubbed.held);
  let diff=0;
  for(let i=0;i<plain.pixels.length;i+=4)diff+=plain.pixels[i]-rubbed.pixels[i];
  assert.ok(diff>0,'the previously worked grains should change the floor texture');
  assert.ok(rubbed.work>plain.work,'a second scrape picks up extra work from the spill');
});

function sole(width,length){
  return bakeUnderside(new Mesh(new BoxGeometry(width,.024,length).translate(0,.012,0)));
}
function sweep(f,ref,a,b){
  return f.sweep(a,b,ref.radius,shoeSweep(ref,a,b,0));
}
function touch(f,x,z,width){
  const ref=sole(width,width),a=[x,.08,z],b=[x,f.height('floor',x,z),z];
  for(const s of [sweep(f,ref,a,b),sweep(f,ref,b,a)]){
    assert.equal(s.removed+s.compacted+s.packets,0);
  }
}
function settled(f){
  while(f.active())f.advance(1/30);
  return atlas(f);
}
function texel(pixels,x,z){
  const start=4*(Math.floor(x/.0025)+256*Math.floor(z/.0025));
  return Array.from(pixels.subarray(start,start+4));
}

for(const groove of [true,false]){
  test('a tangent touch keeps '+(groove ? 'a buried groove fixed' : 'the free lip direction mobile')+' through the next cut',()=>{
    function replay(press){
      const f=bed(.25),pad=sole(.03,.036);
      const pass=y=>sweep(f,pad,[.32,y,.24],[.32,y,.40]);
      if(groove){
        pass(.04);
        f.add('floor',.32,.32,.001*f.tileSize**2,0);
        if(press)touch(f,.32,.31,.08);
        pass(.035);
      }else{
        pass(.034);
        while(f.active())f.advance(1/30);
        if(press)touch(f,.35,.31,.019);
        sweep(f,sole(.019,.019),[.35,.08,.31],[.35,.02,.31]);
      }
      const p=f.parcels.find(p=>groove ? p.vx>0 && p.z>.30 && p.z<.32 : p.vz>0);
      const bank=texel(settled(f),...(groove ? [.346,.311] : [.35,.326]));
      return {volume:p.volume,closed:p.closed,axis:p.footprint.samples[2],bank};
    }
    const plain=replay(false),touched=replay(true);
    assert.ok(plain.volume>0 && plain.bank[0]<255);
    assert.ok(groove ? plain.axis===0 : plain.axis>0);
    // Contour splits can move the accumulated Float32 moment by one ulp.
    assert.ok(Math.abs(plain.axis-touched.axis)<=Math.abs(plain.axis)*2**-23);
    assert.equal(touched.volume,plain.volume);
    assert.equal(touched.closed,plain.closed);
    assert.deepEqual(touched.bank,plain.bank);
  });
}

test('a tangent touch does not trap a free direction during a slump',()=>{
  function slide(press){
    const f=bed(),p=f.pitch,x=.31,z=.31;
    f.add('floor',x,z,.034*p*p);
    f.floorHistory.record(x,z,f.height('floor',x,z),Math.SQRT1_2,Math.SQRT1_2,1);
    if(press)touch(f,x,z,.019);
    f.parcels.push({x,z,y:.075,vy:-.25,vx:0,vz:0,volume:.0002*p*p,floorLevel:5});
    return texel(settled(f),x-p+.005,z);
  }
  const plain=slide(false);
  assert.ok(plain[2]>128);
  assert.deepEqual(slide(true),plain);
});

test('translating the whole narrow cut moves its bank within the bulk pitch',()=>{
  function rightBank(x){
    const f=bed(.25);
    sweep(f,sole(.008,.036),[x,.006,.24],[x,.006,.40]);
    const pixels=settled(f);
    let work=0,centre=0;
    for(let i=0;i<24;i++){
      const u=x+.005+(i+.5)*.0025; // just outside the right edge of the tooth
      const w=255-texel(pixels,u,.31125)[0];
      work+=w;centre+=u*w;
    }
    assert.ok(work>0);
    return centre/work;
  }
  const a=rightBank(.305),b=rightBank(.315),c=rightBank(.325);
  assert.ok(Math.abs(b-a-.01)<.0025 && Math.abs(c-b-.01)<.0025,'centres '+[a,b,c]);
});

test('clipping a rub to an isolated landing preserves each probe’s work and axis',()=>{
  for(const prior of [.305,.315,true])for(const [x,z] of [
    [.35,.300001],[.35,.31],[.35,.319999],[.340001,.300001],[.359999,.319999],
  ]){
    const p=lift(prior),f=createFlumpf({rail:null,floorHistory:true}),dt=1/30;
    const {samples,x:u,z:v}=p.footprint;
    // Count the incoming optical dose before saturation and take out
    // the rubbing earned on this flight. A mask cannot change either.
    const dx=x-u,dz=z-v,speed=Math.hypot(p.vx,p.vz)/.09;
    const incoming=[1,speed,speed*(dx*dx-dz*dz)/(dx*dx+dz*dz),speed*2*dx*dz/(dx*dx+dz*dz)];
    for(let k=0;k<samples.length;k++)if(k%4)incoming[k%4]+=samples[k];
    assert.ok(incoming[1]>speed);
    const received=[0,0,0,0],{settle}=f.floorHistory;
    f.floorHistory.settle=(cx,cz,h,parts,...rest)=>{
      assert.ok(Math.abs(cx-.35)<1e-9 && Math.abs(cz-.31)<1e-9);
      for(let i=0;i<parts.length;i++)received[i%4]+=parts[i];
      settle(cx,cz,h,parts,...rest);
    };
    f.parcels.push({...p,x:x-p.vx*dt,z:z-p.vz*dt,y:.001,vy:-.25});
    assert.equal(f.advance(dt),p.volume);
    assert.equal(f.settlement().slumpedVolume,0);
    for(let i=0;i<4;i++){
      const amount=received[i]*.0025**2*(i ? .012 : 1)/p.volume;
      assert.ok(Math.abs(amount-incoming[i])<1e-7,
        'prior '+prior+' at '+[x,z]+' channel '+i+': '+amount+' expected '+incoming[i]);
    }
  }
});

test('a corner landing can raise a cell while all its optical cover falls next door',()=>{
  function replay(neighbour){
    const f=createFlumpf({rail:null,floorHistory:true,poreFraction:.25}),area=f.pitch**2;
    f.add('floor',.32,.32,.021*f.tileSize**2,0);
    f.add('floor',.29,.31,.019*area);
    f.add('floor',.31,.29,.019*area);
    f.add('floor',.33,.29,neighbour*area);
    const pad=sole(.018,.011),tip=sole(.004,.004);
    for(let i=0;i<5;i++)sweep(f,pad,[.31,.021,.306],[.31,.021,.314]);
    const press=y=>sweep(f,tip,[.3025,.08,.3025],[.3025,y,.3025]);
    press(.019);
    const before=texel(atlas(f),.31125,.31125);
    assert.ok(before[0]<255);
    // These two feet release a corner packet and a second packet whose
    // landing frame depends on the height of the adjacent patch.
    const feet=new Mesh(new BoxGeometry(.004,.02,.004).translate(-.0275,.048,.0075));
    feet.add(new Mesh(new BoxGeometry(.004,.02,.004).translate(-.0075,.010,-.0125)));
    sweep(f,bakeUnderside(feet),[.309,.001,.31],[.31,.001,.31]);
    const after=texel(settled(f),.31125,.31125);
    assert.equal(f.settlement().slumpedVolume,0);
    const mark=f.floorHistory.sample(.31,.31);
    assert.ok(mark.height>.021);
    const contact=press(.01974);
    return {before,after,top:mark.top,height:mark.height,strength:mark.strength,
      touches:contact.floorContact,compacted:contact.compacted};
  }
  const early=replay(.010),together=replay(.009);
  assert.deepEqual(early,together);
  assert.deepEqual(early.after,early.before);
  assert.equal(early.top,early.height);
  assert.ok(early.touches && early.compacted>0);
});

test('a corner cut landing by an isolated corner stays on its supporting ash',()=>{
  const source=bed(),f=createFlumpf({rail:null,floorHistory:true});
  sweep(source,sole(.004,.004),[.3025,.08,.3025],[.3025,.034,.3025]);
  const p=source.parcels.find(p=>p.vx>0);
  const edge=.30000001;
  f.parcels.push({...p,x:edge,z:edge,y:.001,vx:.03,vz:0,vy:-.25});
  assert.equal(f.advance(1/240),p.volume);
  const pixels=atlas(f);
  assert.ok(texel(pixels,.30125,.30125)[0]<255);
  assert.equal(f.floorHistory.sample(.29875,.29875),null);
});

test('a zero-volume shoe move reports when it touches the floor history',async()=>{
  const {moveShoe,prepareShoes}=await import('../experiments/flumpf-shoe-fixture.mjs');
  const f=createFlumpf({rail:null,floorHistory:true,poreFraction:.25});
  const root=new Mesh(new BoxGeometry(.035,.056,.1).translate(0,.028,0));
  const tool={root,reference:bakeUnderside(root)};
  prepareShoes(f,{tools:[tool],base:0,receiver:{depth:0}},tool,'cross');
  for(const [x,y,z,touching] of [
    [-1.075,.15,-.78,false],[.91,.15,-.062,false],[.91,.056,-.062,true],[.97,.056,-.062,true],
  ]){
    root.position.set(x,y,z);
    const event=moveShoe(f,tool,0);
    assert.equal(event.removed+event.compacted+event.packets,0);
    assert.equal(Boolean(event.floorContact),touching);
  }
});

test('clearing a thin rubbed margin lifts its exposed work after a neighbouring delivery',()=>{
  function replay(h,rub){
    const f=createFlumpf({rail:null,floorHistory:true,poreFraction:.25});
    f.add('floor',.37,.31,h*f.pitch**2);
    const first=rub ? sweep(f,sole(.0049,.006),[.3625,h,.29],[.3625,h,.33])
      : sweep(f,sole(.0049,.0198),[.3625,.04,.31],[.3625,h,.31]);
    assert.equal(first.removed+first.compacted,0);
    const pad=sole(.0198,.0198);
    f.add('floor',.33,.31,.04*f.pitch**2);
    sweep(f,pad,[.33,.08,.31],[.33,0,.31]);
    const before=texel(settled(f),.36125,.30875);
    assert.ok(Math.abs(f.height('floor',.37,.31)-h)<1e-12);
    assert.equal(f.settlement().slumpedVolume,0);
    // The sole covers all contour samples. A complete cut reaches
    // everything still visible, even when the optical cover exceeds h.
    const mark=f.floorHistory.sample(.37,.31);
    const visible=mark.surface.samples.reduce((sum,parts)=>{
      assert.equal(parts.length,1);
      return sum+exposed(parts[0].layers,mark.cover).work;
    },0);
    const cut=sweep(f,pad,[.37,.04,.31],[.37,0,.31]);
    assert.equal(f.height('floor',.37,.31),0);
    const work=f.parcels.reduce((sum,q)=>sum+q.volume*q.footprint.samples.reduce(
      (v,a,k)=>v+(k%4===1 ? a : 0),0),0)/cut.removed;
    const recovered=work*h*mark.surface.samples.length/skinDepth;
    assert.ok(Math.abs(recovered-visible)<1e-5,'picked up '+recovered+' of '+visible);
    return {before,work,removed:cut.removed,after:settled(f)};
  }
  for(const h of [.001,.0022,.01]){
    const plain=replay(h,false),rubbed=replay(h,true);
    assert.equal(plain.removed,rubbed.removed);
    assert.ok(plain.before[0]>rubbed.before[0]);
    assert.ok(rubbed.work>plain.work,'work at '+h+' m: '+[plain.work,rubbed.work]);
    assert.ok(rubbed.after.some((v,k)=>v!==plain.after[k]));
  }
});

test('trace ash beside a corner cannot take the work away from the next cut',()=>{
  const source=bed();
  source.floorHistory.record(.31,.31,.04,Math.SQRT1_2,Math.SQRT1_2,1);
  sweep(source,sole(.004,.004),[.3025,.08,.3025],[.3025,.034,.3025]);
  const p=source.parcels.find(p=>p.vx>0);
  function replay(depth){
    const f=createFlumpf({rail:null,floorHistory:true});
    if(depth)f.add('floor',.29,.29,depth*f.pitch**2);
    f.parcels.push({...p,x:.30000001,z:.30000001,y:.001,vx:.03,vz:0,vy:-.25});
    assert.equal(f.advance(1/240),p.volume);
    assert.equal(f.settlement().slumpedVolume,0);
    const pixels=atlas(f);
    let work=0,x=0,z=0;
    for(let j=0;j<16;j++)for(let i=0;i<16;i++){
      const u=.28+(i+.5)*.0025,v=.28+(j+.5)*.0025;
      const w=255-texel(pixels,u,v)[0];
      work+=w;x+=u*w;z+=v*w;
    }
    const cut=sweep(f,sole(.019,.019),[.31,.01,.31],[.31,0,.31]);
    assert.ok(Math.abs(cut.removed-p.volume)<1e-14);
    const pickup=c=>f.parcels.reduce((sum,q)=>sum+q.volume*q.footprint.samples.reduce(
      (v,a,k)=>v+(k%4===c ? a : 0),0),0)/cut.removed;
    return {x:x/work,z:z/work,dose:pickup(1),axis:pickup(3)};
  }
  const isolated=replay(0),dust=replay(1e-6),partial=replay(.006),deep=replay(.016);
  const shift=q=>Math.hypot(q.x-isolated.x,q.z-isolated.z);
  assert.ok(isolated.dose>0 && isolated.axis>0);
  assert.ok(shift(dust)<.0001,'1 µm of dust shifted the mark '+shift(dust)+' m');
  for(const c of ['dose','axis']){
    assert.ok(Math.abs(dust[c]/isolated[c]-1)<.001);
    assert.ok(dust[c]>partial[c] && partial[c]>deep[c]);
  }
  assert.ok(shift(dust)<shift(partial) && shift(partial)<shift(deep));
});
