// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {createFlumpf} from '../ash/support-patches.mjs';

const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-10,`${a} differs from ${b}`);

test('coverage grows along a support, coalesces equal neighbors, and preserves a bare gap',()=>{
 const field=createFlumpf({tileSize:1,depth:3,rail:{x:0,y:.55,z:.5,radius:.1,length:2}});
 for(let u=-.9375;u<-.5;u+=.125)for(let v=.0625;v<.5;v+=.125)field.add('floor',u,v,.0005);
 assert.equal(field.patches('floor').length,1);
 field.add('floor',-.1875,.1875,.002);
 assert.equal(field.height('floor',-.375,.1875),0);
 const hits=field.depositColumn(-.7,.5,.0001,1.2);
 assert.equal(hits.support,'rail');
 for(const x of [-.6,-.5,-.4,-.3])field.depositColumn(x,.5,.0001,1.2);
 assert.ok(field.patches('rail').some(p=>p.u<-.65));
 assert.ok(field.patches('rail').some(p=>p.u+p.size>-.31));
 close(field.volume(),.0105);
});

test('a sweep cuts across a tile boundary and transfers only local mass into parcels and a retained berm',()=>{
 const field=createFlumpf({tileSize:1,depth:4});
 for(let x=-.96875;x<1;x+=.0625)for(let z=-.46875;z<.5;z+=.0625)field.add('floor',x,z,.12*.0625**2);
 field.add('floor',1.25,1.25,.002);
 const distant=p=>p.u>=1&&p.v>=1;
 const far=field.patches('floor').filter(distant);
 const initial=field.volume();
 field.takeDirty();
 const change=field.sweep([-.7,.02,0],[.7,.02,0],.125);
 assert.ok(change.removed>0);
 assert.ok(change.tiles.includes('-1,-1')&&change.tiles.includes('0,0'));
 assert.equal(change.tiles.some(id=>id.startsWith('1,')),false);
 assert.ok(field.height('floor',-.03125,.03125)<.03);
 assert.ok(field.height('floor',.03125,.03125)<.03);
 close(field.volume(),initial);
 assert.ok(field.parcels.length>0);
 for(let i=0;i<360&&field.active();i++)field.advance(1/30);
 assert.equal(field.active(),false);
 assert.equal(field.parcels.length,0);
 assert.ok(field.patches('floor').some(p=>p.height>.12&&Math.abs(p.v+p.size/2)>.125));
 assert.deepEqual(field.patches('floor').filter(distant),far);
 assert.ok(field.height('floor',.03125,.03125)<.03);
 close(field.volume(),initial);
 assert.equal(field.advance(1/30),0);
});

test('an untouched shoulder slumps into the cut before the scrape packets land',()=>{
 const field=createFlumpf({tileSize:1,depth:4});
 for(let x=-.46875;x<.5;x+=.0625)for(let z=-.46875;z<.5;z+=.0625)field.add('floor',x,z,.12*.0625**2);
 const initial=field.volume();
 field.sweep([-.3,.02,0],[.3,.02,0],.125);
 const uncut=field.height('floor',.03125,.15625);
 const removed=field.height('floor',.03125,.09375);
 const packetCount=field.parcels.length;
 field.advance(1/30);
 assert.equal(field.parcels.length,packetCount);
 assert.ok(field.height('floor',.03125,.15625)<uncut);
 assert.ok(field.height('floor',.03125,.09375)>removed);
 close(field.volume(),initial);
});

test('fallout lands on the rendered pipe coating beyond the bare pipe footprint',async()=>{
 const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
 const {Raycaster,Vector3}=await import('../lib/three.core.js');
 const rail={x:0,y:.44,z:-.62,radius:.063,length:1.6};
 const field=createFlumpf({rail});
 for(let i=-39;i<39;i++)for(let j=-5;j<=4;j++){
  field.add('rail',(i+.5)*field.pitch,(j+.5)*field.pitch,.005*field.pitch**2);
 }
 const surface=createSupportPatchSurface();
 try {
  surface.update(field);
  surface.root.updateMatrixWorld(true);
  const x=-.29333334,z=rail.z-.06537;
  const hits=new Raycaster(new Vector3(x,1,z),new Vector3(0,-1,0)).intersectObject(surface.root,true);
  assert.ok(hits.length&&Math.abs(z-rail.z)>rail.radius);
  const hit=field.column(x,z,1);
  assert.equal(hit.support,'rail');
  assert.ok(Math.abs(hit.y-hits[0].point.y)<1e-6);
  const dust=.0000002;
  const total=field.volume()+dust;
  const previousCoating=field.patches('rail').reduce((sum,p)=>sum+p.volume,0);
  field.emit({x,y:.8,z,volume:dust});
  for(let i=0;i<120&&field.active();i++)field.advance(1/30);
  assert.equal(field.active(),false);
  assert.equal(field.patchCount('floor'),0);
  close(field.patches('rail').reduce((sum,p)=>sum+p.volume,0),previousCoating+dust);
  close(field.volume(),total);
  const below=hit.y-.004;
  assert.equal(field.column(x,z,below).support,'floor');
  field.emit({x,y:below,z,volume:.00001});
  field.advance(1/30);
  assert.equal(field.parcels.length,1);
  for(let i=0;i<120&&field.active();i++)field.advance(1/30);
  close(field.patches('floor').reduce((sum,p)=>sum+p.volume,0),.00001);
  close(field.volume(),total+.00001);
 } finally {surface.dispose();}
});

test('pipe receiving covers the actual Float32 seam between axial tiles',async()=>{
 const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
 const {Raycaster,Vector3}=await import('../lib/three.core.js');
 const rail={x:0,y:.44,z:-.62,radius:.063,length:1.6};
 const field=createFlumpf({rail});
 for(let i=-35;i<-28;i++)for(let j=-5;j<=4;j++){
  field.add('rail',(i+.5)*field.pitch,(j+.5)*field.pitch,.005*field.pitch**2);
 }
 const surface=createSupportPatchSurface();
 try {
  surface.update(field);
  surface.root.updateMatrixWorld(true);
  for(const x of [-.64000001,-.64,-.63999999,-.63999998]){
   const z=rail.z-.06537;
   const hits=new Raycaster(new Vector3(x,1,z),new Vector3(0,-1,0)).intersectObject(surface.root,true);
   assert.ok(hits.length);
   const hit=field.column(x,z,1);
   assert.equal(hit.support,'rail',String(x));
   assert.ok(Math.abs(hit.y-hits[0].point.y)<1e-6);
  }
 } finally {surface.dispose();}
});

test('sustained fallout leaves a pipe coating and sheds the surplus through the air onto both sides',()=>{
 const rail={x:0,y:.44,z:.52,radius:.063,length:1.6};
 const field=createFlumpf({rail});
 const volume=.000016;
 for(let i=0;i<30;i++){
  for(const side of [-1,1])field.emit({x:.21,z:rail.z+side*.019,y:.9,volume,floorLevel:4});
  field.advance(1/30);
 }
 let fellBelowPipe=false;
 for(let i=0;i<240&&field.active();i++){
  field.advance(1/30);
  fellBelowPipe ||= field.parcels.some(p=>p.y<rail.y&&Math.abs(p.z-rail.z)>rail.radius);
  close(field.volume(),60*volume);
 }
 assert.equal(field.active(),false);
 assert.ok(field.patches('rail').length>0,'thin coating remains on the pipe');
 assert.ok(Math.max(...field.patches('rail').map(p=>p.height))<.02,'coating cannot grow into a fin');
 assert.ok(fellBelowPipe,'excess becomes airborne below the pipe before settling');
 close(field.settlement().railShedVolume,field.patches('floor').reduce((sum,p)=>sum+p.volume,0));
 for(const side of [-1,1]){
  assert.ok(field.patches('floor').some(p=>side*(p.v+p.size/2-rail.z)>rail.radius));
 }
 close(field.volume(),60*volume);
});

test('ordinary fallout wakes floor slumping at the landing footprint',()=>{
 const field=createFlumpf();
 const x=.071,z=-.113,level=4,size=field.pitch*2,volume=.0002;
 field.emit({x,z,y:.01,volume,floorLevel:level});
 for(let i=0;i<240&&field.active();i++)field.advance(1/30);
 assert.equal(field.active(),false);
 assert.ok(field.settlement().slumpedVolume>0);
 assert.ok(field.height('floor',x,z)<volume/(size*size));
 assert.ok(field.patches('floor').some(p=>p.u>=.08||p.v>=-.08));
 close(field.volume(),volume);
});
