// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {createSupportPatchSurface} from '../ash/support-patch-surface.mjs';
import {BoxGeometry,Mesh,Raycaster,Vector3} from '../lib/three.core.js';
import {bakeUnderside,shoeSweep} from '../ash/mesh-underside.mjs';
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
  field.emit({x,y:.8,z,volume:dust});
  for(let i=0;i<120&&!field.parcels.some(p=>p.slide);i++)field.advance(1/30);
  assert.ok(field.parcels.some(p=>p.slide),'the downward packet contacts the coated flank before shedding');
  assert.equal(field.patchCount('floor'),0);
  for(let i=0;i<120&&field.active();i++)field.advance(1/30);
  assert.equal(field.active(),false);
  close(field.volume(),total);
  // Restore the seeded contact geometry for the separate upward capture check.
  const supported=createFlumpf({rail});
  for(let i=-39;i<39;i++)for(let j=-5;j<=4;j++){
   supported.add('rail',(i+.5)*supported.pitch,(j+.5)*supported.pitch,.005*supported.pitch**2);
  }
  const below=hit.y-.004;
  assert.equal(supported.column(x,z,below).support,'floor');
  supported.emit({x,y:below,z,volume:.00001});
  supported.advance(1/30);
  assert.equal(supported.parcels.length,1);
  for(let i=0;i<120&&supported.active();i++)supported.advance(1/30);
  close(supported.patches('floor').reduce((sum,p)=>sum+p.volume,0),.00001);
  close(supported.volume(),total-dust+.00001);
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
 assert.ok(Math.max(...field.patches('rail').map(p=>p.height))<rail.radius,'coating cannot grow into a fin');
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

test('pipe crown depth scales with the local receiving footprint',()=>{
 function coatedHeight(radius) {
  const rail={x:0,y:.44,z:.52,radius,length:1.6};
  const field=createFlumpf({rail});
  for(let i=0;i<70;i++)field.emit({x:.21,z:rail.z+.002,y:.95,volume:.000016});
  for(let i=0;i<240&&field.active();i++)field.advance(1/30);
  close(field.volume(),70*.000016);
  return Math.max(...field.patches('rail').map(p=>p.height));
 }
 const narrow=coatedHeight(.043), wide=coatedHeight(.16);
 assert.ok(wide>2*narrow,'a wider crown needs to hold a deeper pile');
 assert.ok(wide<.16,'crown depth stays inside the support scale');
});

test('sampled roofs keep a pile scaled to their footprint and excess skitters off the edge',()=>{
 const receivers=[
  {id:'narrow',pitch:.04,minX:-.4,minZ:0,width:20,depth:3,sample:()=>.6},
  {id:'wide',pitch:.04,minX:1,minZ:0,width:20,depth:11,sample:()=>.7},
 ];
 const field=createFlumpf({receivers});
 for(const [x,z] of [[.02,.06],[1.42,.22]])for(let i=0;i<60;i++)field.emit({x,z,y:1.1,volume:.00004});
 let skitter=false, fall=false;
 for(let i=0;i<360&&field.active();i++){
  field.advance(1/30);
  skitter ||= field.parcels.some(p=>p.glide&&p.y>.6);
  fall ||= field.parcels.some(p=>!p.glide&&Math.abs(p.vz)>0&&p.y<.6);
 }
 assert.equal(field.active(),false);
 assert.equal(field.column(.02,.06,1.1).support,'footprint','narrow geometry receives fallout');
 const [narrow,wide]=field.footprints.map(surface=>Math.max(...surface.occupied().map(cell=>cell.thickness)));
 assert.ok(narrow>0 && wide>narrow,'a wide roof needs to hold a deeper pile');
 assert.ok(narrow<=.06&&wide<=.22,'no column grows taller than its local footprint radius');
 assert.ok(skitter&&fall,'overflow moves over the support before entering free fall');
 assert.ok(field.patchCount('floor')>0);
 close(field.volume(),120*.00004);
});

test('ash in a pocket with a high lip drains after the lip is reached',()=>{
 const pitch=.035,start=3*pitch,end=6*pitch,center=(start+end)/2;
 const field=createFlumpf({rail:null,receivers:[{
  id:'pocket',pitch,minX:0,minZ:0,width:9,depth:9,
  sample:(x,z)=>x>start&&x<end&&z>start&&z<end ? .55 : .61,
 }]});
 const count=80,volume=.000054;
 for(let i=0;i<count;i++)field.emit({x:center,z:center,y:.8,volume});
 for(let i=0;i<420&&field.active();i++)field.advance(1/30);
 assert.equal(field.active(),false,'overflow cannot keep returning to the same pocket');
 assert.ok(field.patchCount('floor')>0);
 close(field.volume(),count*volume);
});

test('local repose is respected beside the outlet of a partially filled pocket',()=>{
 const pitch=.035, start=3*pitch, end=6*pitch, center=(start+end)/2;
 const field=createFlumpf({rail:null,receivers:[{
  id:'partial-pocket',pitch,minX:0,minZ:0,width:9,depth:9,
  sample:(x,z)=>x>start&&x<end&&z>start&&z<end ? .55 : .61,
 }]});
 for(let i=0;i<8;i++)field.emit({x:center,z:center,y:.8,volume:.000054});
 for(let i=0;i<420&&field.active();i++)field.advance(1/30);
 assert.equal(field.active(),false);
 const support=field.footprints[0];
 for(let j=3;j<6;j++)for(let i=3;i<6;i++){
  const cell=support.neighbors(i,j);
  for(const [di,dj] of [[1,0],[0,1]]){
   const other=support.neighbors(i+di,j+dj);
   if(other.y!==cell.y)continue;
   assert.ok(Math.abs(cell.thickness-other.thickness)<=.85*pitch+.00100001,'settled heights respect repose beside empty cells');
  }
 }
 close(field.volume(),8*.000054);
});

test('fallout on a mesh footprint meets the rendered ash triangle at the interior and cell seam',async()=>{
 const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
 const {Raycaster,Vector3}=await import('../lib/three.core.js');
 const field=createFlumpf({rail:null,receivers:[{
  id:'flat',pitch:.04,minX:0,minZ:0,width:11,depth:11,sample:()=>.6,
 }]});
 field.depositColumn(.22,.22,.00004);
 const surface=createSupportPatchSurface();
 try{
  surface.update(field);
  surface.root.updateMatrixWorld(true);
  for(const x of [.22,.23,Math.fround(.24)-1e-9,Math.fround(.24)]){
   const z=.22;
   const visible=new Raycaster(new Vector3(x,1,z),new Vector3(0,-1,0)).intersectObject(surface.root,true)[0];
   assert.ok(visible,'the occupied quad covers the witness');
   const contact=field.column(x,z,1);
   assert.equal(contact.support,'footprint');
   assert.ok(Math.abs(contact.y-visible.point.y)<1e-6,'contact meets the triangle that draws the ash');
   assert.ok(field.column(x,z,visible.point.y-.001).y<visible.point.y,'a packet below the coating cannot jump back up');
  }
 }finally{surface.dispose();}
});

test('on a sloped receiver a falling packet crosses the rendered coating before landing',async()=>{
 const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
 const {Raycaster,Vector3}=await import('../lib/three.core.js');
 const field=createFlumpf({rail:null,receivers:[{
  id:'slope',pitch:.04,minX:0,minZ:0,width:11,depth:11,sample:x=>.6+.5*x,
 }]});
 const deposit=.0000032, incoming=.0000003;
 field.depositColumn(.22,.22,deposit);
 const x=.205,z=.22;
 const surface=createSupportPatchSurface();
 try {
  surface.update(field);
  surface.root.updateMatrixWorld(true);
  const visible=new Raycaster(new Vector3(x,1,z),new Vector3(0,-1,0)).intersectObject(surface.root,true)[0];
  assert.ok(visible);
  assert.ok(Math.abs(field.column(x,z,1).y-visible.point.y)<1e-6,'contact must meet the displayed slope');
  const below=visible.point.y-.001;
  assert.ok(field.column(x,z,below).y<=below,'fallout below the coat still sees the bare roof');
  field.emit({x,z,y:.7105,volume:incoming});
  field.advance(.01);
  assert.equal(field.parcels.length,1,'the flake is still above the coating');
  for(let i=0;i<30&&field.active();i++)field.advance(.01);
  assert.equal(field.active(),false);
  assert.equal(field.patchCount('floor'),0);
  close(field.volume(),deposit+incoming);
 }finally{surface.dispose();}
});

test('crossed strokes remember the last contact, burial follows thickness, and bare floor clears it', () => {
  function crossed(reverse) {
    const f = createFlumpf({rail:null, depth:4, floorHistory:true});
    f.add('floor', .32, .32, .08 * .64 ** 2, 0);
    const cx = .30, cz = .30;
    const east = [[.08,.05,cz],[.54,.05,cz]];
    const north = [[cx,.05,.08],[cx,.05,.54]];
    for (const segment of reverse ? [north,east] : [east,north]) f.sweep(...segment,.105);
    return f;
  }
  const a = crossed(false), b = crossed(true);
  const x = .30, z = .30;
  const mark = f => f.floorHistory?.sample(x,z);
  assert.deepEqual(mark(a)?.direction,[0,1], 'north stroke should remain on the surface');
  assert.deepEqual(mark(b)?.direction,[1,0]);
  close(a.height('floor',x,z), b.height('floor',x,z));
  const initial = mark(a).strength;
  a.sweep([x,.10,z-.12],[x,.10,z+.12],.12);
  close(mark(a).strength,initial);
  a.depositColumn(x,z,.003*a.pitch**2,.3);
  assert.ok(mark(a).strength > 0 && mark(a).strength < initial);
  a.depositColumn(x,z,.04*a.pitch**2,.3);
  assert.equal(mark(a).strength,0);
  a.sweep([x-.11,0,z],[x+.11,0,z],.12);
  a.add('floor',x,z,.05*a.pitch**2);
  assert.equal(mark(a),null);
  close(b.volume(),.08*.64**2);
});

test('short drags accumulate the same exposed shear as a continuous pass, including a change of direction', () => {
  const rub = steps => {
    const f = createFlumpf({rail:null,tileSize:1,depth:4,floorHistory:true});
    const c = .40625;
    f.add('floor',c,c,.08,0);
    f.sweep([c-.1,.05,c],[c+.1,.05,c],.14);
    for (let i=0;i<steps;i++) f.sweep([c,.05,c+i*.03/steps],[c,.05,c+(i+1)*.03/steps],.14);
    return f.floorHistory.sample(c,c);
  };
  const one = rub(1), many = rub(8);
  close(one.strength,many.strength);
  assert.ok(one.strength < .99 && one.strength > 0,'a short crossing works the previous impression progressively');
});

test('the scraper lip receives a lateral mark from displaced packets when they land', () => {
  const f = createFlumpf({rail:null,tileSize:.64,depth:5,floorHistory:true});
  f.add('floor',.32,.32,.05*.64**2,0);
  f.sweep([.12,.034,.30],[.50,.034,.30],.09);
  let steps = 0;
  while(f.parcels.length && steps++<100) f.advance(1/30);
  assert.equal(f.parcels.length,0);
  const samples = [];
  for (let ix=8;ix<=22;ix++) for(let iz=0;iz<32;iz++) {
    const x=(ix+.5)*f.pitch,z=(iz+.5)*f.pitch;
    if(Math.abs(z-.30)>.09) samples.push(f.floorHistory.sample(x,z));
  }
  assert.ok(samples.some(mark=>mark?.strength>0 && Math.abs(mark.direction[1])>.9),'a transferred lip should record transverse motion');
});

test('cutting under a scored layer exposes fresh material before applying the new stroke', () => {
  function deepCut(earlier) {
    const f = createFlumpf({floorHistory:true,rail:null});
    const x=.31, z=.31;
    f.add('floor',x,z,.09*.64**2,0);
    if (earlier) f.sweep([x-.2,.065,z],[x+.2,.065,z],.13);
    f.sweep([x,.008,z],[x,.008,z+.001],.13);
    return f.floorHistory.sample(x,z);
  }
  const marked = deepCut(true), fresh = deepCut(false);
  assert.deepEqual(marked.direction,fresh.direction,'an excavated layer must not leave its old axis in the cut');
  close(marked.strength,fresh.strength);
});

test('rebuilding the display restores exposed floor marks from an idle field', async () => {
  const {createSupportPatchSurface} = await import('../ash/support-patch-surface.mjs');
  const field = createFlumpf({rail:null, depth:4, floorHistory:true});
  field.add('floor',.32,.32,.08*.64**2,0);
  field.sweep([.08,.05,.30],[.54,.05,.30],.105);
  const surface = createSupportPatchSurface();
  const markedTexture = () => surface.root.children.find(mesh => mesh.material.map)?.material.map;
  try {
    surface.update(field);
    const original = markedTexture();
    assert.ok(original);
    const pixels = original.image.data.slice();
    surface.clear();
    surface.update(field);
    const restored = markedTexture();
    assert.ok(restored,'rebuilding an unchanged field must restore its geometry and history map');
    assert.notEqual(restored,original);
    assert.deepEqual(restored.image.data,pixels);
    assert.equal(surface.update(field),0);
  } finally {surface.dispose();}
});

test('a sparse deposit supplies fragment-scale coverage from the material on each side of a tile seam', async()=>{
  const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
  const f=createFlumpf({rail:null,tileSize:.08,depth:2});
  f.add('floor',-.01,.03,.018*f.pitch**2);
  const draw=createSupportPatchSurface();
  try {
    draw.update(f);
    const deposits=draw.root.children.map(mesh=>mesh.geometry);
    // At x=0 two tiles describe the same transition from solid ash into bare floor.
    const edges=[];
    for (const g of deposits) {
      const p=g.getAttribute('position'), coverage=g.getAttribute('ashCoverage');
      assert.ok(coverage,'the renderer needs the physical coverage at each shared corner');
      for (let i=0;i<p.count;i++) {
        if (Math.abs(p.getX(i))<1e-7 && Math.abs(p.getZ(i)-.02)<1e-7) edges.push(coverage.getX(i));
      }
    }
    assert.ok(edges.length>=2 && edges[0]>0 && edges[0]<1,'the rim straddles both tiles');
    assert.ok(edges.every(value=>value===edges[0]),'neighboring tiles must reconstruct identical coverage');
    assert.equal(draw.update(f),0,'a camera revisit needs no material or geometry rebuild');
  } finally {draw.dispose();}
});

test('an isolated millimetre of floor dust gets a drawable footprint', async () => {
  const {createSupportPatchSurface} = await import('../ash/support-patch-surface.mjs');
  const field = createFlumpf({rail:null,tileSize:.08,depth:2});
  field.add('floor',.03,.03,.001 * field.pitch**2);
  const surface = createSupportPatchSurface();
  try {
    surface.update(field);
    assert.ok(surface.root.children.some(mesh => mesh.geometry.index.count > 0), 'thin dust never reaches the material if its tile is dropped');
  } finally {surface.dispose();}
});

test('a thin dusting can appear on the rail before it forms a mound', async () => {
  const {createSupportPatchSurface} = await import('../ash/support-patch-surface.mjs');
  const field = createFlumpf({tileSize:.08,depth:2});
  field.add('rail',.03,.01,.001*field.pitch**2);
  const surface = createSupportPatchSurface();
  try {
    surface.update(field);
    assert.ok(surface.root.children.length,'the pipe lost its thin coat before shading');
  } finally {surface.dispose();}
});

test('a roof deposit feathers into its exposed side without cutting the shared side', async () => {
  const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
  const receiver={id:'ledge',pitch:.04,minX:0,minZ:0,width:7,depth:7,sample:()=>.3};
  const field=createFlumpf({rail:null,receivers:[receiver]});
  for (const x of [.10,.14]) field.depositColumn(x,.10,.005*.04**2,.8);
  const draw=createSupportPatchSurface();
  try {
    draw.update(field);
    const g=draw.root.children[0].geometry;
    const corners=g.getAttribute('ashCoverage');
    assert.equal(corners.itemSize,4,'footprint fragments need their distance to exposed sides');
    const p=g.getAttribute('position');
    const flags=new Set();
    for(let k=0;k<p.count;k++) if(Math.abs(p.getX(k)-.12)<1e-6) flags.add(Math.round(corners.getW(k)*255));
    assert.deepEqual(flags,new Set([1|4|8,2|4|8]),'both cells share the inside edge and feather the outer three');
  } finally {draw.dispose();}
});

test('a one-cell tile updates both sides of the wider optical stencil', async () => {
  const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
  const field=createFlumpf({rail:null,tileSize:.1,depth:0});
  const draw=createSupportPatchSurface(), fresh=createSupportPatchSurface();
  const rim=surface=>surface.root.children.flatMap(({geometry:g})=>{
    const p=g.attributes.position, cov=g.attributes.ashCoverage, values=[];
    for (let k=0;k<p.count;k++) if(Math.abs(p.getX(k)-.2)<1e-6 && Math.abs(p.getZ(k))<1e-6) values.push(cov.getX(k));
    return values;
  }).sort();
  try {
    field.add('floor',.25,.05,.01*.1**2);
    draw.update(field);
    field.add('floor',.05,.05,.015*.1**2);
    draw.update(field);fresh.update(field);
    assert.deepEqual(rim(draw),rim(fresh),'the live tile edge must match a full reconstruction');
  } finally {draw.dispose();fresh.dispose();}
});

test('the inside of an L-shaped deposit receives the same exposed corner on all three cells', async () => {
  const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
  const field=createFlumpf({rail:null,receivers:[{id:'elbow',pitch:.04,minX:0,minZ:0,width:8,depth:8,sample:()=>.3}]});
  for(const [x,z] of [[.10,.10],[.14,.10],[.10,.14]]) field.depositColumn(x,z,.005*.04**2,.8);
  const draw=createSupportPatchSurface();
  try {
    draw.update(field);
    const {position,ashCoverage}=draw.root.children[0].geometry.attributes;
    const missing=[];
    for(let k=0;k<position.count;k++) {
      if(Math.abs(position.getX(k)-.12)>1e-6 || Math.abs(position.getZ(k)-.12)>1e-6) continue;
      const u=ashCoverage.getY(k),v=ashCoverage.getZ(k),flags=Math.round(255*ashCoverage.getW(k));
      const sides=(u ? 2 : 1)|(v ? 8 : 4);
      const corner=16 << (u+2*v);
      missing.push(Boolean(flags & (sides|corner)));
    }
    assert.deepEqual(missing,[true,true,true],'all incident cells must see the missing roof quadrant');
  } finally {draw.dispose();}
});

test('a clipped rail tile reconstructs the same optical rim as its full-size neighbor', async () => {
  const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
  const field=createFlumpf({rail:{x:0,y:.4,z:0,radius:.05,length:.169},tileSize:.08,depth:2});
  for(let j=-3;j<4;j++) field.add('rail',.07,(j+.5)*.02,.005*.02**2);
  const draw=createSupportPatchSurface();
  try {
    draw.update(field);
    const shared=new Map();
    for (const {geometry} of draw.root.children) {
      const {position,ashCoverage}=geometry.attributes;
      for(let k=0;k<position.count;k++) {
        if(Math.abs(position.getX(k)-.08)>1e-6) continue;
        const key=position.getZ(k);
        if(!shared.has(key)) shared.set(key,[]);
        shared.get(key).push(ashCoverage.getX(k));
      }
    }
    const pairs=[...shared.values()].filter(values=>values.length>=2 && values[0]>0);
    assert.ok(pairs.length>0);
    for(const values of pairs) assert.ok(values.every(v=>v===values[0]),'rail tiles disagree on the optical frontier');
  } finally {draw.dispose();}
});

test('intact ash on a continuous roof shares its lighting normal along a sloped ridge', async () => {
  const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
  const receiver={id:'roof',pitch:.04,minX:0,minZ:0,width:9,depth:9,sample:()=>.3};
  const field=createFlumpf({rail:null,receivers:[receiver]});
  for(let j=2;j<=6;j++) for(let i=2;i<=6;i++) {
    const h=i<4 ? .004 : i===4 ? .013 : .021;
    field.depositColumn((i+.5)*.04,(j+.5)*.04,h*.04**2,.8);
  }
  const draw=createSupportPatchSurface();
  try {
    draw.update(field);
    const {position,normal}=draw.root.children[0].geometry.attributes;
    const slopes=[];
    for(let k=0;k<position.count;k++) if(Math.abs(position.getX(k)-.16)<1e-6 && Math.abs(position.getZ(k)-.16)<1e-6) slopes.push(normal.getX(k));
    assert.ok(slopes.length>=2 && Math.abs(slopes[0])>.005);
    assert.ok(Math.max(...slopes)-Math.min(...slopes)<1e-6,'adjacent unbroken coating quads shade as a single surface');
  } finally {draw.dispose();}
});

test('the powder at a dry floor boundary rests on its receiver and an isolated strand still rises', async()=>{
  const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
  const f=createFlumpf({rail:null,tileSize:.16,depth:2});
  f.add('floor',.06,.06,.016*.04**2);
  const draw=createSupportPatchSurface();
  try{
    draw.update(f);
    const v=draw.root.children.flatMap(m=>{
      const a=m.geometry.attributes.position;
      return Array.from({length:a.count},(_,k)=>[a.getX(k),a.getY(k),a.getZ(k)]);
    });
    const yAt=(x,z)=>Math.max(...v.filter(p=>Math.abs(p[0]-x)<1e-6&&Math.abs(p[2]-z)<1e-6).map(p=>p[1]));
    assert.ok(Math.abs(yAt(.04,.04))<.0001,'the exposed perimeter should meet the floor');
    assert.ok(yAt(.06,.06)>.003,'the deposit must retain a raised core');
  }finally{draw.dispose();}
});

test('a sparse raised coat meets the measured slope at its rim and still receives contact at its crown', async()=>{
  const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
  const {Raycaster,Vector3}=await import('../lib/three.core.js');
  const y=(x,z)=>.33+.38*x+.25*z;
  const f=createFlumpf({rail:null,receivers:[{id:'lip',pitch:.04,minX:0,minZ:0,width:6,depth:6,sample:y}]});
  f.depositColumn(.02,.10,.012*.04**2,.7);
  const draw=createSupportPatchSurface();
  try{
    draw.update(f);draw.root.updateMatrixWorld(true);
    for(const [x,z,kind] of [[.00001,.08001,'edge'],[.02,.10,'crown'],[.012,.106,'middle']]){
      const hit=new Raycaster(new Vector3(x,1,z),new Vector3(0,-1,0)).intersectObject(draw.root,true)[0];
      assert.ok(hit);
      const depth=hit.point.y-y(x,z);
      if(kind==='edge') assert.ok(Math.abs(depth)<.00012,'the visible lip should touch the actual inclined support');
      if(kind==='crown') assert.ok(depth>.002,'the occupied centre remains raised');
      assert.ok(Math.abs(f.column(x,z,1).y-hit.point.y)<1e-6,'fallout and drawing use the same reconstructed surface');
    }
  }finally{draw.dispose();}
});

test('unbounded fallout finds the upper bare receiver even when the lower one is registered last',()=>{
  const receiver=(id,y)=>({id,pitch:.04,minX:0,minZ:0,width:4,depth:4,sample:()=>y});
  const field=createFlumpf({rail:null,receivers:[receiver('upper',.6),receiver('lower',.3)]});
  const hit=field.column(.06,.06);
  assert.equal(hit.surface.id,'upper');
  assert.equal(hit.y,Math.fround(.6));
  assert.equal(field.column(.06,.06,.4).surface.id,'lower');
});

test('switching ash inspection preserves the settled bed and applies the view to new tiles', async () => {
  const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
  const field=createFlumpf({rail:null,poreFraction:.25,floorHistory:true});
  const surface=createSupportPatchSurface();
  try {
    field.add('floor',.1,.1,.0001);
    surface.update(field);
    const original=surface.root.children[0], geometry=original.geometry;
    const before=surface.read().surfaceRebuilds, volume=field.volume();
    assert.equal(surface.read().surfaceView,'material');
    surface.setView('packing');
    assert.ok(original.material.outputNode);
    assert.equal(original.geometry,geometry);
    assert.equal(surface.read().surfaceRebuilds,before);
    assert.equal(field.volume(),volume);
    field.add('floor',1.4,1.4,.0001);
    surface.update(field);
    assert.ok(surface.root.children.every(mesh=>mesh.material.outputNode));
    assert.throws(()=>surface.setView('missing'));
    assert.equal(surface.read().surfaceView,'packing');
    surface.setView('material');
    assert.ok(surface.root.children.every(mesh=>mesh.material.outputNode===null));
  } finally {surface.dispose();}
});

test('a dusted diagonal metal lip ends on the supporting triangle, including its partly covered outer cell', async()=>{
  const {BufferGeometry, Float32BufferAttribute, Mesh, MeshBasicMaterial, DoubleSide, Box3, Raycaster, Vector3}=await import('../lib/three.core.js');
  const {receivingSurface}=await import('../experiments/flumpf-kiln-fixture.mjs');
  const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
  const g=new BufferGeometry();
  g.setAttribute('position',new Float32BufferAttribute([0,.3,0,0,.3,.23,.23,.3,0],3));
  const metal=new Mesh(g,new MeshBasicMaterial({side:DoubleSide}));
  metal.updateMatrixWorld(true);
  const f=createFlumpf({rail:null,receivers:[receivingSurface(metal,'lip',new Box3().setFromObject(metal),.04,new Map())]});
  for(const x of [.05,.09,.13,.17])for(const z of [.05,.09,.13,.17])
    if(x+z<.23)f.depositColumn(x,z,.009*.04**2);
  const draw=createSupportPatchSurface();
  try {
    draw.update(f);draw.root.updateMatrixWorld(true);
    const visible=(x,z)=>new Raycaster(new Vector3(x,1,z),new Vector3(0,-1,0)).intersectObject(draw.root,true).find(hit=>hit.point.y>.2)?.point.y;
    assert.equal(visible(.118,.116),undefined,'a ray past the metal still sees a floating coat');
    assert.equal(f.column(.118,.116).support,'floor','fallout past the lip must clear the raised support');
    assert.equal(f.column(.133,.094).support,'footprint','a real sliver outside a centre sample must still receive');
    const core=visible(.13,.09),toe=visible(.1379,.092);
    assert.ok(core>.3005 && toe>=.29999 && toe<.30015,`ash should converge to metal: ${core}, ${toe}`);
    for(const [x,z] of [[.13,.09],[.1379,.092]])
      assert.ok(Math.abs(f.column(x,z).y-visible(x,z))<1e-6,'the next particle and the camera meet the same face');
  } finally {draw.dispose();g.dispose();metal.material.dispose();}
});

test('an end-loaded pipe tapers to bare metal at the axial cut',async()=>{
  const rail={x:0,y:.44,z:0,radius:.063,length:.31,segments:32};
  const field=createFlumpf({rail});
  for(let i=4;i<=7;i++)for(let j=-2;j<2;j++)
    field.add('rail',(i+.5)*field.pitch,(j+.5)*field.pitch,.008*field.pitch**2);
  const tile=field.railTile(0,0);
  const end=tile.positions[3*tile.nu+1];
  assert.ok(Math.abs(end-(rail.y+rail.radius))<.00001,`pipe end has a hovering ash edge at ${end}`);
  assert.ok(field.column(.125,0).y>rail.y+rail.radius+.002);
});

test('a thin coat follows a curved fitting and clears a bore between supported cell centres',()=>{
  const pitch=.04;
  const metal=(x,z)=>Math.hypot(x-.08,z-.08)<.012 ? -Infinity : .3+.008*Math.sin(2*Math.PI*(x-.02)/.08);
  const receiver={id:'perforated strip',pitch,minX:0,minZ:0,width:6,depth:6,sample:metal,measuredContour:true};
  const f=createFlumpf({rail:null,receivers:[receiver]});
  assert.equal(f.column(.08,.08).support,'floor','a small bore through a row of supported cells must stay open');
  for(const [x,z] of [[.07,.14],[.09,.14]]) {
    assert.ok(Math.abs(f.column(x,z).y-metal(x,z))<.001,'the receiving surface must follow the metal under a thin coat');
  }
});

test('smooth curvature on an uncut metal coating shares lighting at a triangulated interior sample',async()=>{
  const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
  const h=(x,z)=>.3+.45*((x-.08)**2+(z-.08)**2);
  const f=createFlumpf({rail:null,receivers:[{id:'curved steel',pitch:.04,minX:0,minZ:0,width:4,depth:4,sample:h,measuredContour:true}]});
  for(let i=0;i<4;i++)for(let j=0;j<4;j++)f.depositColumn((i+.5)*.04,(j+.5)*.04,.003*.04**2);
  const draw=createSupportPatchSurface();
  try {
    draw.update(f);
    const {position,normal}=draw.root.children[0].geometry.attributes;
    const normals=[];
    for(let i=0;i<position.count;i++)if(Math.abs(position.getX(i)-.06)<1e-6 && Math.abs(position.getZ(i)-.06)<1e-6)normals.push(normal.getX(i));
    assert.ok(normals.length);
    assert.ok(Math.max(...normals)-Math.min(...normals)<1e-5,'a continuous dusting should not catch light along the internal triangle edges');
  }finally{draw.dispose();}
});

test('fallout follows a continuous incline through a chart corner while a separate elevation stays separate',()=>{
  const receiver={id:'incline',pitch:.04,minX:0,minZ:0,width:6,depth:6,measuredContour:true};
  const y=(x,z)=>.3+.7*x+z;
  const sheet=createFlumpf({rail:null,receivers:[{...receiver,sample:y}]});
  const x=.0805,z=.0805;
  const hit=sheet.column(x,z);
  assert.equal(hit.support,'footprint');
  assert.ok(Math.abs(hit.y-y(x,z))<1e-6);
  const step=createFlumpf({rail:null,receivers:[{...receiver,sample:(x,z)=>x+z<.164 ? .16 : y(x,z)}]});
  assert.ok(step.column(x,z).y<=.160001,'a separate low shelf cannot hold the high coating');
});

test('a direct dose on the last pipe cell sheds the volume that the barrel cannot hold',()=>{
  const rail={x:0,y:.44,z:0,radius:.063,length:1.6,segments:32},f=createFlumpf({rail});
  const hit=f.depositColumn(.797,0,.00015);
  assert.equal(hit.support,'rail');
  assert.ok(f.settlement().railShedVolume>0);
  assert.ok(f.parcels.length);
  close(f.volume(),.00015);
  assert.ok(f.height('rail',hit.u,hit.v)<.01);
});

test('a dusted flat fitting leaves shifted bores open to falling ash and the view underneath',async()=>{
  const {Raycaster,Vector3}=await import('../lib/three.core.js');
  const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
  for(const [x,z] of [[.055,.055],[.055,.060],[.0575,.0625]]) {
    const pitch=.04;
    const metal=(u,v)=>Math.hypot(u-x,v-z)<.004 ? -Infinity : .3;
    const f=createFlumpf({rail:null,receivers:[{id:'bored metal',pitch,minX:0,minZ:0,width:4,depth:4,sample:metal,measuredContour:true}]});
    for(let j=0;j<4;j++)for(let i=0;i<4;i++)f.depositColumn((i+.5)*pitch,(j+.5)*pitch,.003*pitch**2);
    f.depositColumn(x+.01,z,.003*pitch**2);
    const draw=createSupportPatchSurface();
    try {
      draw.update(f);draw.root.updateMatrixWorld(true);
      const coat=(u,v)=>new Raycaster(new Vector3(u,1,v),new Vector3(0,-1,0)).intersectObject(draw.root,true).some(hit=>hit.point.y>.2);
      assert.equal(f.column(x,z).support,'floor',`a grain should clear the bore at ${x}, ${z}`);
      assert.equal(coat(x,z),false,'the settled coating must have the same opening');
      assert.equal(f.column(x+.01,z).support,'footprint');
      assert.equal(coat(x+.01,z),true,'adjacent wet metal keeps its coat');
    }finally{draw.dispose();}
  }
});

test('the coat follows a small round flange between the boundary probes',()=>{
  const pitch=.04, x=.063, z=.058, radius=.013;
  const sample=(u,v)=>Math.hypot(u-x,v-z)<=radius ? .24 : -Infinity;
  const f=createFlumpf({rail:null,receivers:[{id:'flange',pitch,minX:0,minZ:0,width:3,depth:3,measuredContour:true,sample}]});
  for(let k=0;k<80;k++) {
    const a=2*Math.PI*(k+.31)/80;
    for(const sign of [-1,1]){
      const r=radius+sign*pitch/160;
      assert.equal(f.column(x+r*Math.cos(a),z+r*Math.sin(a)).support,sign<0?'footprint':'floor','round outer rim at '+k+' side '+sign);
    }
  }
});

test('refining a round rim preserves the interior coating across adjoining triangles',async()=>{
  const {createFootprintSurface}=await import('../ash/support-footprint.mjs');
  const {contourAt}=await import('../ash/receiver-contour.mjs');
  const surface=createFootprintSurface({id:'rim',pitch:.04,minX:0,minZ:0,width:1,depth:1,
    measuredContour:true,sample:(x,z)=>Math.hypot(x-.023,z-.018)<=.018 ? .24 : -Infinity});
  const cell=surface.neighbors(0,0);
  surface.land(cell,.005*surface.cellArea(cell));
  const {faces}=surface.coating(cell);
  const left=contourAt(faces,.5-1e-7,.875),right=contourAt(faces,.5+1e-7,.875);
  assert.ok(left && right);
  assert.ok(Math.abs(left.top-right.top)<1e-7, `coating jumps from ${left.top} to ${right.top}`);
});

test('light fallout biases the optical footprint toward the impact on a measured hearthstone',async()=>{
  const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
  const pitch=.035, dose=1.5e-6, x=3.5*pitch, z=4.5*pitch;
  const sample=(u,v)=>.2+.0005*Math.cos(2*Math.PI*(u-x)/pitch);
  const f=createFlumpf({rail:null,receivers:[{id:'brick',pitch,minX:0,minZ:0,width:8,depth:8,measuredContour:true,sample}]});
  const draw=createSupportPatchSurface();
  function land(dx,dz,volume=dose) {
    const {cell}=f.depositColumn(x+dx*pitch,z+dz*pitch,volume);
    assert.ok(f.footprints[0].coating(cell).faces,'exercise the measured contour route');
    draw.update(f);
    const {position,ashCoverage}=draw.root.children[0].geometry.attributes;
    for(let k=0;k<position.count;k++) {
      if(Math.abs(position.getX(k)-x)<1e-6 && Math.abs(position.getZ(k)-z)<1e-6)
        return {density:ashCoverage.getX(k),u:ashCoverage.getY(k),v:ashCoverage.getZ(k),
          exposed:Math.round(255*ashCoverage.getW(k)),height:position.getY(k)};
    }
    assert.fail('missing coating centre');
  }
  try {
    const first=land(.35,-.35);
    assert.equal(first.exposed,0,'the shader must leave the shoulder open across intact metal');
    const near=coverageAt(draw,x+.5*pitch,z-.25*pitch), far=coverageAt(draw,x-.5*pitch,z+.25*pitch);
    assert.equal(near.length,2);
    assert.ok(near[0]>0 && near[0]===near[1] && far.every(v=>v===0),'the dusting shifts toward the landing');
    assert.ok(first.density>0 && first.density<.8);
    const twice=land(-.35,.35);
    assert.ok(Math.abs(twice.u-.5)<.005 && Math.abs(twice.v-.5)<.005,'equal opposite hits recenter the footprint');
    assert.ok(twice.density>first.density && twice.density<1);
    const full=land(0,0);
    assert.equal(full.density,1);
    assert.ok(Math.abs(full.height-sample(x,z)-3*dose/pitch**2)<1e-6);
    close(f.volume(),3*dose);
    f.depositColumn(x+pitch,z,dose);
    draw.update(f);
    const {position,ashCoverage}=draw.root.children[0].geometry.attributes;
    const edges=new Set();
    for(let k=0;k<position.count;k++) if(Math.abs(position.getX(k)-x-pitch/2)<1e-6){
      edges.add(Math.round(255*ashCoverage.getW(k)));
      assert.ok([0,1].includes(ashCoverage.getY(k)),'the shared edge stays fixed');
    }
    assert.deepEqual(edges,new Set([0]),'both deposits remain open along the shared seam');
  } finally {draw.dispose();}
});

test('a measured 12 mm rib feathers along dry metal, never across its cut edges',async()=>{
  const {createSupportPatchSurface}=await import('../ash/support-patch-surface.mjs');
  const pitch=.035;
  // A much lower shelf on the left, a narrow bar, then open air on the right.
  const sample=x=>x<.07 ? .1 : x<.082 ? .3 : -Infinity;
  const f=createFlumpf({rail:null,receivers:[{id:'rib',pitch,minX:0,minZ:0,width:6,depth:6,measuredContour:true,sample}]});
  const draw=createSupportPatchSurface();
  try{
    const {cell,surface}=f.depositColumn(.079,2.5*pitch,.006*.012*pitch);
    assert.ok(surface.coating(cell).faces && cell.contour.fraction<.35);
    draw.update(f);
    const {ashCoverage}=draw.root.children[0].geometry.attributes;
    const masks=new Set();
    for(let k=0;k<ashCoverage.count;k++)masks.add(Math.round(255*ashCoverage.getW(k)));
    assert.deepEqual(masks,new Set([0]),'no second feather at cell borders on the rib');
    assert.ok(f.column(.079,3*pitch).y>.3);
    assert.ok(Math.abs(f.column(.079,3.5*pitch).y-.3)<1e-6);
    assert.equal(f.column(.083,2.5*pitch).support,'floor');
    assert.ok(Math.abs(f.column(.069,2.5*pitch).y-.1)<1e-6);
  }finally{draw.dispose();}
});

test('fallout above a measured coat skips face walks until it can reach the surface',()=>{
  const pitch=.035,x=3.5*pitch,z=4.5*pitch;
  const sample=(u,v)=>.3+.006*Math.cos((u-x)*100);
  const f=createFlumpf({rail:null,receivers:[{id:'ridge',pitch,minX:0,minZ:0,width:8,depth:8,measuredContour:true,sample}]});
  const {cell,surface}=f.depositColumn(x,z,.008*pitch**2);
  const quad=surface.coating(cell);
  const faces=quad.faces;
  assert.ok(faces.length);
  let walks=0;
  quad.faces={*[Symbol.iterator](){walks++;yield* faces;}};
  f.emit({x,z,y:quad.highestTop+.068,vy:-1,volume:1e-6});
  f.advance(1/30);
  assert.equal(f.parcels.length,1);
  assert.equal(walks,0,'the entire fall segment is still in clear air');
  f.advance(1/30);
  assert.ok(walks>0,'crossing the coating requires measured support');
  assert.equal(f.parcels.length,0);
  close(cell.thickness,.008+1e-6/pitch**2);
});

test('a bare mesh defers contour probes until the particle can reach its bounds',()=>{
  let probes=0;
  const f=createFlumpf({rail:null,receivers:[{
    id:'plate',pitch:.04,minX:0,minZ:0,width:6,depth:6,measuredContour:true,bareMaxY:.3,
    sample(){probes++;return .3;},
  }]});
  const initial=probes;
  f.emit({x:.1,z:.1,y:.36,vy:-1,volume:1e-6});
  f.advance(1/30);
  assert.equal(probes,initial,'no mesh queries while the flake is above the plate');
  f.advance(1/30);
  assert.ok(probes>initial);
  assert.equal(f.footprints[0].count,1);
  assert.equal(f.parcels.length,0);
});

function dustOnStone(hits,flat=false) {
  const pitch=.035, x=7.5*pitch, z=4.5*pitch;
  const sample=(u,v)=>flat ? .2 : .2+.0005*Math.cos(2*Math.PI*(u-x)/pitch);
  const field=createFlumpf({rail:null,receivers:[{id:'stone',pitch,minX:0,minZ:0,
    width:16,depth:10,measuredContour:true,sample}]});
  for(const [u,v,amount=1] of hits)field.depositColumn(x+u*pitch,z+v*pitch,amount*1.5e-6);
  const draw=createSupportPatchSurface();
  try {
    draw.update(field);
    const {position:p,ashCoverage:coverage}=draw.root.children[0].geometry.attributes;
    const at=(u,v)=>{
      const values=[];
      for(let k=0;k<p.count;k++)if(Math.abs(p.getX(k)-x-u*pitch)<1e-6 && Math.abs(p.getZ(k)-z-v*pitch)<1e-6)
        values.push(coverage.getX(k));
      assert.ok(values.length,'missing measured sample');
      return values;
    };
    return {at,field,cell:field.footprints[0].neighbors(7,4)};
  } finally {draw.dispose();}
}

test('equal amounts and centres on a hearthstone remember the axis of retained impacts',()=>{
  const a=dustOnStone([[-.28,-.28],[.28,.28]]), b=dustOnStone([[-.28,.28],[.28,-.28]]);
  close(a.field.volume(),3e-6);close(b.field.volume(),3e-6);
  close(a.cell.offsetU,b.cell.offsetU);close(a.cell.offsetV,b.cell.offsetV);
  const contrast=s=>s.at(.25,.25)[0]-s.at(.25,-.25)[0];
  assert.ok(contrast(a)>.1 && contrast(b)<-.1,'reversing the impact axis should reverse the bright diagonal');
  const split=dustOnStone([[-.28,-.28,.25],[.28,.28],[-.28,-.28,.75]]);
  close(contrast(split),contrast(a));
  close(split.cell.covUV,.28**2);
});

test('nearby fallout joins across a measured block boundary while distant hits leave a gap',()=>{
  const near=dustOnStone([[.38,0],[.62,0]]), far=dustOnStone([[-.38,0],[1.38,0]]);
  for(const stone of [near,far]){
    const seam=stone.at(.5,0);
    assert.equal(seam.length,2);
    close(seam[0],seam[1]);
    assert.equal(stone.field.footprints[0].count,2);
  }
  assert.ok(near.at(.5,0)[0]>.5 && far.at(.5,0)[0]<.1,'coverage should follow the distance between impacts');
});

test('clipping the far edge of a measured plate keeps coverage continuous one cell inland',()=>{
  const pitch=.035;
  function seam(edge,shift){
    const sample=(x,z)=>x<edge*pitch ? .25+.001*Math.sin(112*x+70*z) : -Infinity;
    const field=createFlumpf({rail:null,receivers:[{id:'plate',pitch,minX:0,minZ:0,
      width:17,depth:10,measuredContour:true,sample}]});
    for(let j=3;j<=5;j++)for(let i=6;i<=8;i++)
      field.depositColumn((i+.5+(i===7 ? shift : i===8 ? -shift : 0))*pitch,(j+.5)*pitch,1.5e-6);
    const draw=createSupportPatchSurface();
    try{
      draw.update(field);
      const {position:p,ashCoverage:a}=draw.root.children[0].geometry.attributes;
      const samples=[[],[],[]];
      for(let k=0;k<p.count;k++){
        assert.ok(p.getX(k)<edge*pitch,'ash crossed the metal outline');
        if(Math.abs(p.getX(k)-8*pitch)>1e-6)continue;
        for(let q=1;q<=3;q++)if(Math.abs(p.getZ(k)-(4+q/4)*pitch)<1e-6){
          assert.equal(a.getW(k),0);
          samples[q-1].push(Math.round(255*a.getX(k)));
        }
      }
      for(const pair of samples){
        assert.equal(pair.length,2);
        assert.equal(pair[0],pair[1],JSON.stringify({edge,shift,samples}));
      }
      return samples[1][0];
    }finally{draw.dispose();}
  }
  assert.ok(seam(9.01,.38)>seam(9.01,0));
  assert.ok(seam(8.99,.38)>seam(8.99,0)+100,'distant clipping erased the gap between centred hits');
});

test('a diagonal impact reaches both copies of the same intact seam near a clipped corner',()=>{
  const pitch=.035;
  function acrossCorner(clipped,reverse){
    const sample=(x,z)=>clipped && x>=8.99*pitch && z>=5.1*pitch ?
      -Infinity : .25+.001*Math.sin(112*x+70*z);
    const field=createFlumpf({rail:null,receivers:[{id:'plate',pitch,minX:0,minZ:0,
      width:17,depth:10,measuredContour:true,sample}]});
    for(let j=3;j<=5;j++)for(let i=6;i<=9;i++){
      if(j===5 && (i===7 || (i===9 && clipped)))continue;
      field.depositColumn((i+.5)*pitch,(j+.5)*pitch,1.5e-6);
    }
    const draw=createSupportPatchSurface();
    try{
      draw.update(field);
      for(const [u,v] of [[.99,reverse ? .85 : .01],[.45,reverse ? .01 : .85]]){
        field.depositColumn((7+u)*pitch,(5+v)*pitch,1.5e-6);
        draw.update(field);
      }
      const {position:p,ashCoverage:a}=draw.root.children[0].geometry.attributes;
      const samples=[[],[],[]];
      for(let k=0;k<p.count;k++)if(Math.abs(p.getX(k)-8*pitch)<1e-6){
        for(let q=1;q<=3;q++)if(Math.abs(p.getZ(k)-(4+q/4)*pitch)<1e-6)
          samples[q-1].push([p.getY(k),Math.round(255*a.getX(k)),a.getW(k)]);
      }
      for(const pair of samples){
        assert.equal(pair.length,2);
        assert.equal(pair[0][2],0);
        assert.deepEqual(pair[0],pair[1],JSON.stringify({clipped,reverse,samples}));
      }
      return samples[2][0][1];
    }finally{draw.dispose();}
  }
  for(const clipped of [false,true])
    assert.ok(acrossCorner(clipped,false)>acrossCorner(clipped,true)+50,'the two diagonals should remain distinct');
});

test('an opening between a hit and the seam blocks its light even within a loaded cell',()=>{
  function through(hole,radius=.09,hit=8.34){
    const pitch=.035, sample=(x,z)=>x>8.21*pitch && x<8.29*pitch && Math.abs(z/pitch-hole)<radius ?
      -Infinity : .25+.001*Math.sin(112*x+70*z);
    const field=createFlumpf({rail:null,receivers:[{id:'slot',pitch,minX:0,minZ:0,
      width:17,depth:10,measuredContour:true,sample}]});
    const draw=createSupportPatchSurface();
    try{
      for(let j=3;j<=5;j++)for(let i=6;i<=9;i++)
        field.depositColumn((i===8 ? (j===4 ? hit : 8.34) : i+.5)*pitch,(j+.55)*pitch,1.5e-6);
      assert.equal(field.column(8.25*pitch,hole*pitch).support,'floor');
      draw.update(field);
      const {position:p,ashCoverage:a}=draw.root.children[0].geometry.attributes;
      const seam=[],centre=[];
      for(let k=0;k<p.count;k++)if(Math.abs(p.getZ(k)-4.5*pitch)<1e-6){
        if(Math.abs(p.getX(k)-8*pitch)<1e-6)seam.push(Math.round(255*a.getX(k)));
        if(Math.abs(p.getX(k)-8.5*pitch)<1e-6)centre.push(Math.round(255*a.getX(k)));
      }
      assert.equal(seam.length,2);
      assert.equal(centre.length,1);
      const c=field.footprints[0].neighbors(8,4);
      assert.ok(c.contour.fraction<1 && c.contour.fraction>.9);
      assert.equal(seam[0],seam[1]);
      return {seam:seam[0],centre:centre[0]};
    }finally{draw.dispose();}
  }
  assert.ok(through(4.5).seam<10,'the lobe leaked through a bore');
  assert.ok(through(4.75).seam>30,'the lobe should pass beside a bore');
  assert.ok(through(4.5,.012).seam>30,'the lobe should pass just beyond a rim segment');
  // The smoothed optical centre for these hits is beyond or inside
  // the hole. Visibility must trace back to the actual retained hit.
  for(const hit of [8.18,8.05]){
    const blocked=through(4.5,.09,hit),clear=through(4.75,.09,hit);
    assert.ok(clear.seam>70 && clear.centre>70);
    assert.ok(blocked.seam>70 && blocked.centre<10,JSON.stringify({hit,blocked,clear}));
  }
});

test('collinear landings on either axis agree on both copies of the shared seam',()=>{
  const pitch=.035, origin=-7.5*pitch;
  const X=u=>u===8 ? .5*pitch : origin+u*pitch;
  for(const transpose of [false,true])for(const inset of [0,.00001]){
    const coords=(x,z)=>transpose ? [z,x] : [x,z];
    const [minX,minZ]=coords(origin,0),[width,depth]=coords(17,10);
    const sample=(a,b)=>{
      const [x,z]=coords(a,b),u=(x-origin)/pitch,v=z/pitch;
      if((u>8.15 && v>5.15) || (Math.abs(u-8)<.075 && Math.abs(v-4.375)<.065))return -Infinity;
      return .25+.001*Math.sin(112*x+70*z);
    };
    const field=createFlumpf({rail:null,receivers:[{id:'edge',pitch,minX,minZ,width,depth,measuredContour:true,sample}]});
    for(let j=3;j<=5;j++)for(let i=6;i<=9;i++)
      if(j!==5 || i===6)field.depositColumn(...coords(X(i+.5),(j+.5)*pitch),1.5e-6);
    const draw=createSupportPatchSurface();
    try {
      draw.update(field);
      const [x,z]=coords(X(8-inset),5.01*pitch);
      field.emit({x,z,y:.3,vy:-1,volume:1.5e-6});
      field.advance(1/30);field.advance(1/30);
      assert.equal(field.parcels.length,0);
      draw.update(field);
      const [u,v]=coords(X(8),4.875*pitch);
      const seam=coverageAt(draw,u,v);
      assert.equal(seam.length,2);
      assert.ok(seam[0]>25 && seam[0]===seam[1],JSON.stringify({transpose,inset,seam}));
    }finally{draw.dispose();}
  }
});

function coverageAt(draw,x,z){
  const {position:p,ashCoverage:a}=draw.root.children[0].geometry.attributes,values=[];
  for(let k=0;k<p.count;k++)if(Math.abs(p.getX(k)-x)<1e-6 && Math.abs(p.getZ(k)-z)<1e-6)
    values.push(Math.round(255*a.getX(k)));
  return values;
}

function boredStone(){
  const pitch=.035, sample=(x,z)=>x>8.21*pitch && x<8.29*pitch && Math.abs(z/pitch-4.5)<.09 ?
    -Infinity : .25+.001*Math.sin(112*x+70*z);
  const field=createFlumpf({rail:null,receivers:[{id:'bore',pitch,minX:0,minZ:0,
    width:17,depth:10,measuredContour:true,sample}]});
  return {field,pitch};
}

function boreShower(hits){
  const {field,pitch}=boredStone();
  const draw=createSupportPatchSurface();
  try{
    return hits.map((hit,i)=>{
      field.depositColumn(hit*pitch,4.55*pitch,1.5e-6);
      draw.update(field);
      assert.equal(field.column(8.25*pitch,4.5*pitch).support,'floor');
      close(field.footprints[0].neighbors(8,4).thickness*field.footprints[0].cellArea(field.footprints[0].neighbors(8,4)),(i+1)*1.5e-6);
      return [8,8.5].map(x=>coverageAt(draw,x*pitch,4.5*pitch)[0]);
    });
  }finally{draw.dispose();}
}

test('a repeated shower builds up on its side of a bore without whitening the far side',()=>{
  for(const x of [8.18,8.05]){
    const doses=boreShower([x,x,x,x]);
    assert.ok(doses.every(([near,far])=>near>60 && far<10),JSON.stringify(doses));
    assert.ok(doses[3][0]>doses[0][0]);
  }
});

test('a bore receives distinct dust on both banks even when the combined mean is in the hole',()=>{
  const doses=boreShower([8.18,8.32]);
  assert.ok(doses[1][0]>60 && doses[1][1]>60,JSON.stringify(doses));
  assert.deepEqual(doses[1],boreShower([8.32,8.18])[1]);
});

test('thick dust retains the impact axis beyond the old blanket opacity threshold',()=>{
  const bed=[];
  for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++)if(i||j)bed.push([i,j,2.6]);
  const a=dustOnStone([...bed,[-.28,-.28,1.3],[.28,.28,1.3]]),b=dustOnStone([...bed,[-.28,.28,1.3],[.28,-.28,1.3]]);
  const contrast=s=>s.at(.25,.25)[0]-s.at(.25,-.25)[0];
  assert.ok(contrast(a)>.05 && contrast(b)<-.05,JSON.stringify([contrast(a),contrast(b)]));
  assert.equal(a.at(0,0)[0],1);
});

test('a packet over the clean bank of a bore reaches bare metal even after repeated nearby hits',()=>{
  const {field,pitch}=boredStone();
  const x=8.5*pitch,z=4.5*pitch,u=8.18*pitch,v=4.55*pitch;
  const base=field.column(x,z).y,near=field.column(u,v).y;
  for(let i=0;i<4;i++)field.depositColumn(u,v,1.5e-6);
  const draw=createSupportPatchSurface();
  try {
    draw.update(field);
    assert.deepEqual(coverageAt(draw,x,z),[0]);
    const p=draw.root.children[0].geometry.attributes.position;
    const k=Array.from({length:p.count},(_,i)=>i).find(i=>Math.abs(p.getX(i)-x)<1e-6 && Math.abs(p.getZ(i)-z)<1e-6);
    assert.ok(field.column(u,v).y>near+.0001);
    field.emit({x,z,y:base+.012,vy:-1,volume:1.5e-6});
    field.advance(.01);
    assert.equal(field.parcels.length,1,'the unseen mound caught the packet above clean metal');
    assert.ok(Math.abs(field.column(x,z).y-base)<1e-6);
    assert.ok(Math.abs(p.getY(k)-base)<1e-6);
    field.advance(.01);
    assert.equal(field.parcels.length,0);
    assert.ok(field.column(x,z).y>base+.0001);
    close(field.volume(),7.5e-6);
  } finally {draw.dispose();}
});

test('turning the retained axis changes contact as well as coverage',()=>{
  const pitch=.035,x=7.5*pitch,z=4.5*pitch;
  for(const flat of [true,false])for(const sign of [-1,1]){
    const {field}=dustOnStone([[-.28,-sign*.28],[.28,sign*.28]],flat);
    const y=v=>field.column(x+.25*pitch,z+v*pitch).y;
    assert.ok(y(sign*.25)>y(-sign*.25)+.0001,'shared thickness erased the physical axis');
  }
});

test('a flat sheet shares the whole supported edge with clipped or curved metal',()=>{
  const pitch=.035;
  function seam(curved,shift){
    const field=createFlumpf({rail:null,receivers:[{id:'plate',pitch,minX:0,minZ:0,width:17,depth:10,
      measuredContour:true,sample:x=>curved ? .25+.002*Math.sin(5*Math.max(x/pitch-8,0)) : x<8.9*pitch ? .25 : -Infinity}]});
    const draw=createSupportPatchSurface();
    function sample(view){
      view.update(field);
      const {position:p,ashCoverage:a}=view.root.children[0].geometry.attributes;
      const points=new Map();
      for(let k=0;k<p.count;k++){
        if(Math.abs(p.getX(k)-8*pitch)>1e-6)continue;
        const v=Math.round(8*(p.getZ(k)/pitch-4));
        if(v<0 || v>8)continue;
        if(!points.has(v))points.set(v,[]);
        points.get(v).push([Math.round(255*a.getX(k)),p.getY(k)]);
      }
      for(const [v,values] of points){
        assert.ok(values.length===(v===0 || v===8 ? 4 : 2),JSON.stringify({curved,v,values}));
        for(const [density,y] of values){
          assert.equal(density,values[0][0],JSON.stringify({curved,v,values}));
          assert.ok(Math.abs(y-values[0][1])<1e-6);
        }
      }
      assert.ok(points.has(4) && points.has(0) && points.has(8));
      return points;
    }
    try {
      let mid;
      for(let pass=1;pass<=4;pass++){
        for(let j=2;j<=6;j++)for(let i=6;i<=8;i++)
          field.depositColumn((i+.5+(i===7 ? shift : 0))*pitch,(j+.5)*pitch,1.5e-6);
        const result=sample(draw), fresh=createSupportPatchSurface();
        try {assert.deepEqual(result,sample(fresh));}finally{fresh.dispose();}
        if(pass===2)mid=result.get(4)[0][0];
        close(field.volume(),pass*15*1.5e-6);
      }
      return mid;
    }finally{draw.dispose();}
  }
  for(const curved of [false,true])assert.ok(seam(curved,.38)>seam(curved,-.38)+50);
});

test('a first landing on either side of a through-slot is independent of the opposite pile',()=>{
  const pitch=.035,z=4.25*pitch;
  function deposit(x,other,preload){
    const field=createFlumpf({rail:null,receivers:[{id:'slot',pitch,minX:0,minZ:0,width:17,depth:10,
      measuredContour:true,sample:u=>u>8.4*pitch && u<8.6*pitch ? -Infinity : .25}]});
    assert.equal(field.column(8.5*pitch,z).support,'floor');
    for(let i=0;i<preload;i++)field.depositColumn(other,z,1.5e-6);
    field.depositColumn(x,z,1.5e-6);
    const y=field.column(x,z).y;
    close(field.volume(),(preload+1)*1.5e-6);
    assert.ok(y>.2501);
    const draw=createSupportPatchSurface();
    try {
      draw.update(field);
      const coverage=coverageAt(draw,x,z);
      assert.ok(coverage[0]>0);
      field.emit({x,z,y:.262,vy:-1,volume:1.5e-6});
      field.advance(.01);
      return {y,coverage,inFlight:field.parcels.length};
    }finally{draw.dispose();}
  }
  for(const side of [1,-1]){
    const x=(8.5+side*.25)*pitch,other=(8.5-side*.25)*pitch;
    const alone=deposit(x,other,0),paired=deposit(x,other,4);
    assert.deepEqual(paired.coverage,alone.coverage);
    assert.ok(Math.abs(alone.y-paired.y)<1e-6,JSON.stringify({alone,paired}));
    assert.equal(alone.inFlight,1);
    assert.equal(paired.inFlight,1);
  }
});

test('a curved sheet meeting a coarser clipped sheet has no step between shared knots',()=>{
  const pitch=.035;
  const field=createFlumpf({rail:null,receivers:[{id:'lip',pitch,minX:0,minZ:0,width:17,depth:10,
    measuredContour:true,sample:x=>x>=8.9*pitch ? -Infinity : .25+.002*Math.sin(5*Math.min(0,x/pitch-8))}]});
  for(let pass=1;pass<=4;pass++){
    for(let j=2;j<=6;j++)for(let i=6;i<=8;i++)field.depositColumn((i+.5)*pitch,(j+.5)*pitch,1.5e-6);
    for(let k=1;k<8;k++){
      const z=(4+k/8)*pitch;
      const a=field.column(8*pitch-1e-7,z).y,b=field.column(8*pitch+1e-7,z).y;
      assert.ok(Math.abs(a-b)<1e-6,JSON.stringify({pass,k,a,b}));
    }
  }
});

function pressPlate(field,x,y,z){
  const sole=bakeUnderside(new Mesh(new BoxGeometry(.24,.02,.24).translate(0,.01,0)));
  const from=[x,.31,z],to=[x,y,z];
  return field.sweep(from,to,sole.radius,shoeSweep(sole,from,to,0)).raisedRemoved;
}

test('a shallow press leaves the deposit under the sole and an immediate repeat takes nothing',()=>{
  const pitch=.035,x=7.5*pitch,z=4.5*pitch;
  const field=createFlumpf({rail:null,receivers:[{id:'plate',pitch,minX:0,minZ:0,width:17,depth:10,
    measuredContour:true,sample:()=>.25}]});
  field.depositColumn(x+.4*pitch,z+.4*pitch,1.5e-6);
  const height=()=>field.column(x+.30*pitch,z).y;
  const before=height(),bottom=.25032;
  assert.ok(pressPlate(field,x,bottom,z)>0);
  assert.ok(height()<=Math.min(before,bottom)+1e-7,JSON.stringify({before,after:height()}));
  const draw=createSupportPatchSurface();
  try{
    draw.update(field);
    draw.root.updateMatrixWorld(true);
    const hit=new Raycaster(new Vector3(x+.30*pitch,1,z),new Vector3(0,-1,0)).intersectObject(draw.root,true)[0];
    assert.ok(hit && Math.abs(hit.point.y-height())<1e-6);
  }finally{draw.dispose();}
  close(pressPlate(field,x,bottom,z),0);
  close(field.volume(),1.5e-6);
});

test('a grazing press cannot grow a new shelf on the bare bank of a bore',()=>{
  const {field,pitch}=boredStone();
  const x=8.5*pitch,z=4.5*pitch,base=field.column(x,z).y;
  for(let i=0;i<4;i++)field.depositColumn(8.18*pitch,4.55*pitch,1.5e-6);
  const plate=field.footprints[0],faces=plate.coating(plate.neighbors(8,4)).faces;
  const peak=Math.max(...faces.flat().filter(p=>p.top>p.base).map(p=>p.top));
  assert.ok(pressPlate(field,x,peak-1e-5,z)>0);
  assert.ok(Math.abs(field.column(x,z).y-base)<1e-6,'clean bank rose through empty space');
  const draw=createSupportPatchSurface();
  try{
    draw.update(field);
    assert.ok(coverageAt(draw,x,z).every(v=>v===0));
  }finally{draw.dispose();}
  field.emit({x,z,y:base+.012,vy:-1,volume:1.5e-6});
  field.advance(.01);
  assert.ok(field.parcels.some(p=>p.x===x && p.z===z));
});

test('a joined pile carries the next grain even when the grid runs through its centre',()=>{
  const pitch=.035;
  function sample(shift,alongZ){
    const field=createFlumpf({rail:null,receivers:[{id:'plate',pitch,minX:alongZ?0:shift,minZ:alongZ?shift:0,
      width:17,depth:17,measuredContour:true,sample:()=>.25}]});
    const x=alongZ ? 4.5*pitch : .28,z=alongZ ? .28 : 4.5*pitch;
    for(const d of [-.001,.001,-.001,.001])field.depositColumn(alongZ?x:x+d,alongZ?z+d:z,1.5e-6);
    close(field.volume(),6e-6);
    const y=field.column(x,z).y;
    const draw=createSupportPatchSurface();
    try {
      draw.update(field);
      draw.root.updateMatrixWorld(true);
      const ray=new Raycaster(new Vector3(x,1,z),new Vector3(0,-1,0));
      assert.ok(Math.abs(ray.intersectObject(draw.root,true)[0].point.y-y)<1e-6);
      const coverage=coverageAt(draw,x,z);
      assert.ok(coverage.length && coverage.every(v=>v===255));
      field.emit({x,z,y:.262,vy:-1,volume:1.5e-6});
      field.advance(.01);
      return {rise:y-.25,flight:field.parcels.length};
    }finally{draw.dispose();}
  }
  for(const alongZ of [false,true]){
    const centre=sample(pitch/2,alongZ),seam=sample(0,alongZ);
    assert.ok(centre.rise>.003);
    assert.ok(Math.abs(centre.rise-seam.rise)<.001,JSON.stringify({centre,seam}));
    assert.equal(centre.flight,0);
    assert.equal(seam.flight,0);
  }
});

function slotWithStock(press){
  const pitch=.035;
  const field=createFlumpf({rail:null,receivers:[{id:'slot',pitch,minX:0,minZ:0,width:17,depth:10,
    measuredContour:true,sample:x=>x>8.4*pitch && x<8.6*pitch ? -Infinity : .25}]});
  const x=8.25*pitch,z=4.25*pitch,far=8.75*pitch,dose=1.5e-6;
  assert.equal(field.column(8.5*pitch,z).support,'floor');
  for(let i=0;i<4;i++)field.depositColumn(far,z,dose);
  if(press)assert.ok(pressPlate(field,far,.2501,z)>dose);
  const drop=()=>field.emit({x,z,y:.262,vy:-1,volume:dose});
  const airborne=()=>field.parcels.some(p=>p.x===x && p.z===z);
  assert.ok(Math.abs(field.column(x,z).y-.25)<1e-6);
  drop();
  field.advance(.01);
  assert.ok(airborne());
  field.advance(.01);
  assert.ok(!airborne());
  const y=field.column(x,z).y;
  const draw=createSupportPatchSurface();
  try{
    draw.update(field);
    draw.root.updateMatrixWorld(true);
    const hit=new Raycaster(new Vector3(x,1,z),new Vector3(0,-1,0)).intersectObject(draw.root,true)[0];
    assert.ok(hit && Math.abs(hit.point.y-y)<1e-6);
    const coverage=coverageAt(draw,x,z);
    assert.ok(coverage[0]>0 && y>.2501);
    drop();
    field.advance(.01);
    close(field.volume(),6*dose);
    return {y,coverage:[...new Set(coverage)],airborne:airborne()};
  }finally{draw.dispose();}
}

test('a press across the slot cannot inflate the first new landing or catch its successor',()=>{
  const initial=slotWithStock(false),pressed=slotWithStock(true);
  assert.ok(Math.abs(initial.y-pressed.y)<1e-6,JSON.stringify({initial,pressed}));
  assert.deepEqual(pressed.coverage,initial.coverage);
  assert.ok(initial.airborne && pressed.airborne);
});

test('an entire neighbouring column beyond the slot cannot raise the near bank',()=>{
  const pitch=.035;
  let baseline;
  for(const remote of [0,8,18]){
    const field=createFlumpf({rail:null,receivers:[{id:'slot',pitch,minX:0,minZ:0,width:17,depth:10,
      measuredContour:true,sample:x=>x>8.4*pitch && x<8.6*pitch ? -Infinity : .25}]});
    const x=8.25*pitch,z=4.25*pitch;
    for(let j=3;j<=4;j++)for(let i=0;i<remote;i++)field.depositColumn(9.25*pitch,(j+.25)*pitch,1.5e-6);
    for(let j=3;j<=4;j++)field.depositColumn(x,(j+.25)*pitch,1.5e-6);
    const y=field.column(x,z).y;
    baseline??=y;
    assert.ok(y>.2501 && Math.abs(baseline-y)<1e-6,JSON.stringify({remote,y,baseline}));
    field.emit({x,z,y:.262,vy:-1,volume:1.5e-6});
    field.advance(.01);
    assert.ok(field.parcels.some(p=>p.x===x && p.z===z));
  }
});

const platePitch=.035, plateDose=1.5e-6;
function measuredPlate(sample=u=>u>8.4*platePitch && u<8.6*platePitch ? -Infinity : .25,bareMaxY=.25){
  return createFlumpf({rail:null,receivers:[{id:'plate',pitch:platePitch,minX:0,minZ:0,
    width:17,depth:10,bareMaxY,measuredContour:true,sample}]});
}

function assertDrawnHeight(draw,field,x,z){
  draw.root.updateMatrixWorld(true);
  const ray=new Raycaster(new Vector3(x,1,z),new Vector3(0,-1,0));
  const hit=ray.intersectObject(draw.root,true)[0];
  assert.ok(hit && Math.abs(hit.point.y-field.column(x,z).y)<1e-6);
}

test('a one-sided landing crosses intact metal without waiting for stock beyond a slot',()=>{
  const p=platePitch,x=7.97*p,z=4.5*p;
  let first;
  for(const remote of [0,plateDose/1000,plateDose]){
    const f=measuredPlate();
    for(let i=0;i<4;i++)f.depositColumn(x,z,plateDose);
    if(remote)f.depositColumn(8.75*p,z,remote);
    const y=f.column(x,z).y,shoulder=f.column(8.09*p,z).y;
    first??=y;
    assert.ok(y>.253 && Math.abs(y-first)<1e-7,JSON.stringify({remote,y,first}));
    assert.ok(shoulder>.252 && shoulder<y);
    assert.equal(f.column(8.5*p,z).support,'floor');
    if(!remote)close(f.column(8.75*p,z).y,.25);
    assert.equal(f.footprints[0].count,remote?2:1);
    close(f.volume(),4*plateDose+remote);
    const draw=createSupportPatchSurface();
    try{
      draw.update(f);
      assertDrawnHeight(draw,f,x,z);
      assertDrawnHeight(draw,f,8.09*p,z);
      const seam=coverageAt(draw,8*p,z);
      assert.deepEqual(seam,[255,255]);
    }finally{draw.dispose();}
    f.emit({x:8.09*p,z,y:.262,vy:-1,volume:plateDose});
    f.advance(.01);
    assert.equal(f.parcels.length,0);
  }
});

test('two equal impacts on a new bank keep their weight after a press beyond the slot',()=>{
  const p=platePitch,left=8.25*p,right=8.75*p,z=4.25*p;
  function shower(pressed){
    const f=measuredPlate();
    for(let i=0;i<4;i++)f.depositColumn(left,z,plateDose);
    if(pressed)assert.ok(pressPlate(f,left,.2501,z)>0);
    for(const v of [z,4.75*p]){
      f.emit({x:right,z:v,y:.262,vy:-1,volume:plateDose});
      f.advance(.01);f.advance(.01);
    }
    const bank=f.footprints[0].neighbors(8,4).banks.find(b=>b.offsetU>0);
    close(bank.offsetV,0);
    close(bank.covVV,.0625);
    const y=f.column(right,z).y;
    assert.ok(Math.abs(y-f.column(right,4.75*p).y)<1e-6);
    const draw=createSupportPatchSurface();
    try{
      draw.update(f);
      assertDrawnHeight(draw,f,right,z);
      const coverage=coverageAt(draw,right,z);
      assert.ok(coverage[0]>0);
      f.emit({x:right,z,y:.2624,vy:-1,volume:plateDose});
      f.advance(.01);
      return {y,coverage:[...new Set(coverage)],airborne:f.parcels.some(q=>q.x===right && q.z===z)};
    }finally{draw.dispose();}
  }
  const a=shower(false),b=shower(true);
  assert.ok(Math.abs(a.y-b.y)<1e-7);
  assert.deepEqual(a.coverage,b.coverage);
  assert.equal(a.airborne,b.airborne);
});

test('both sides of a sloping seam see the same diagonal deposit and catch the same flight',()=>{
  const p=platePitch;
  for(const slope of [.45,.35])for(const transpose of [false,true]){
    const point=(x,z)=>transpose?[z,x]:[x,z];
    const sample=(x,z)=>.25+slope*(x+z-12*p)+.001*Math.sin(2*Math.PI*(transpose?z:x)/p);
    const f=measuredPlate(sample,Infinity);
    for(const [u,v,n] of [[7.5,4.5,1],[8.5,4.5,1],[8.05,5.05,5]])
      for(let i=0;i<n;i++)f.depositColumn(...point(u*p,v*p),plateDose);
    const seam=point(8*p,4.75*p),base=sample(...seam);
    const ends=[-1e-7,1e-7].map(d=>point(8*p+d,4.75*p));
    const [a,b]=ends.map(pos=>f.column(...pos).y);
    assert.ok(Math.abs(a-b)<1e-6 && a>base+.002,JSON.stringify({a,b,base,slope,transpose}));
    const draw=createSupportPatchSurface();
    try{
      draw.update(f);
      for(const pos of ends)assertDrawnHeight(draw,f,...pos);
      const values=coverageAt(draw,...seam);
      assert.equal(values.length,2);
      assert.ok(values[0]>0 && values[0]===values[1]);
    }finally{draw.dispose();}
    for(const [x,z] of ends)f.emit({x,z,y:base+.012,vy:-1,volume:plateDose});
    f.advance(.01);
    assert.equal(f.parcels.length,0);
  }
});

test('a sole cuts the shoulder over an empty neighbour along with the stocked side',()=>{
  const p=platePitch,x=7.97*p,z=4.5*p,wing=8.09*p,bottom=.2504;
  const f=measuredPlate();
  for(let i=0;i<4;i++)f.depositColumn(x,z,plateDose);
  assert.ok(f.column(wing,z).y>.252);
  const cut=pressPlate(f,x,bottom,z);
  assert.ok(cut>0 && cut<4*plateDose);
  for(const u of [x,wing])assert.ok(Math.abs(f.column(u,z).y-bottom)<1e-6);
  const draw=createSupportPatchSurface();
  try{
    draw.update(f);
    assertDrawnHeight(draw,f,wing,z);
  }finally{draw.dispose();}
  close(pressPlate(f,x,bottom,z),0);
  close(f.volume(),4*plateDose);
  f.depositColumn(8.75*p,z,plateDose);
  assert.ok(Math.abs(f.column(wing,z).y-bottom)<1e-6,'a landing beyond the slot filled the cut');
  f.depositColumn(wing,z,plateDose);
  assert.ok(f.column(wing,z).y>bottom,'landing inside the cut should fill it');
  close(f.volume(),6*plateDose);
});

test('the first grain strikes the interior crest of bare metal above its corner bound',()=>{
  const p=platePitch,x=7.5*p,z=4.5*p;
  for(const [y,dt] of [[.263,.01],[.287,1/30]]){
    const f=measuredPlate(u=>.25+.005*Math.max(0,1-4*(u/p-7.5)**2),.255);
    f.emit({x,z,y,vy:-1,volume:plateDose});
    f.advance(dt);
    assert.equal(f.parcels.length,0);
    assert.equal(f.footprints[0].count,1);
    assert.equal(f.patchCount('floor'),0);
    close(f.volume(),plateDose);
  }
});

function pressedShoulder(remote=0,sample){
  const p=platePitch,x=7.97*p,z=4.5*p,wing=8.09*p,far=8.75*p,bottom=.2504;
  const f=measuredPlate(sample);
  for(let i=0;i<4;i++)f.depositColumn(x,z,plateDose);
  if(remote)f.depositColumn(far,z,remote);
  const cut=pressPlate(f,x,bottom,z);
  assert.ok(cut>0);
  assert.ok(Math.abs(f.column(wing,z).y-bottom)<1e-7);
  const draw=createSupportPatchSurface();
  draw.update(f);
  function check(volume){
    const rebuilt=createSupportPatchSurface();
    try{
      close(f.volume(),volume);
      draw.update(f);rebuilt.update(f);
      for(const u of [8*p-1e-7,8*p+1e-7,wing]){
        assert.ok(Math.abs(f.column(u,z).y-bottom)<1e-7,JSON.stringify({remote,u,y:f.column(u,z).y}));
        for(const mesh of [draw,rebuilt])assertDrawnHeight(mesh,f,u,z);
      }
      f.emit({x:wing,z,y:.262,vy:-1,volume:plateDose});
      f.advance(.01);
      assert.ok(f.parcels.some(q=>q.x===wing && q.z===z));
    }finally{draw.dispose();rebuilt.dispose();}
  }
  return {f,z,wing,far,bottom,check,cut};
}

test('a second touch inside the source cannot restore its pressed shoulder',()=>{
  for(const sample of [undefined,()=>.25]){
    const {f,z,bottom,check}=pressedShoulder(0,sample);
    const sole=bakeUnderside(new Mesh(new BoxGeometry(.012,.02,.012).translate(0,.01,0)));
    const from=[7.5*platePitch,.31,z],to=[from[0],bottom,z];
    close(f.sweep(from,to,sole.radius,shoeSweep(sole,from,to,0)).raisedRemoved,0);
    check(4*plateDose);
  }
});

test('neither existing nor incoming stock across a slot can refill a pressed shoulder',()=>{
  for(const dose of [plateDose/1000,plateDose]){
    const {f,far,z,check}=pressedShoulder(dose);
    f.depositColumn(far,z,dose);
    check(4*plateDose+2*dose);
  }
});

test('pressing one bank between equal hits on the other preserves the untouched moments',()=>{
  const p=platePitch,x=8.25*p,z=4.25*p,far=8.75*p;
  const f=measuredPlate(),r=f.footprints[0];
  const control=measuredPlate();
  for(let i=0;i<4;i++)f.depositColumn(x,z,plateDose);
  for(const field of [f,control])field.depositColumn(far,z,plateDose);
  const sole={minY:.2501,maxY:.3,radius:.04,height:u=>u<8.5*p?.2501:Infinity};
  const from=[x,.31,z],to=[x,.2501,z];
  assert.ok(f.sweep(from,to,sole.radius,sole).raisedRemoved>0);
  for(const field of [f,control])field.depositColumn(far,4.75*p,plateDose);
  const bank=r.neighbors(8,4).banks.find(b=>b.offsetU>0);
  close(bank.offsetV,0);
  close(bank.covVV,.0625);
  close(f.column(far,z).y,control.column(far,z).y);
  close(f.volume(),6*plateDose);
});

test('a narrow sole over only the projecting shoulder debits the pile that supplies it',()=>{
  const p=platePitch,x=7.97*p,z=4.5*p,wing=8.125*p,far=8.75*p;
  let first;
  for(const remote of [0,plateDose/1000,plateDose]){
    const f=measuredPlate();
    for(let i=0;i<4;i++)f.depositColumn(x,z,plateDose);
    if(remote)f.depositColumn(far,z,remote);
    const r=f.footprints[0],stock=u=>r.locate(u,z).thickness*r.cellArea(r.locate(u,z));
    const before=f.column(far,z).y;
    const sole=bakeUnderside(new Mesh(new BoxGeometry(.008,.02,.026).translate(0,.01,0)));
    const from=[wing,.31,z],to=[wing,.2504,z];
    const press=()=>f.sweep(from,to,sole.radius,shoeSweep(sole,from,to,0)).raisedRemoved;
    const cut=press();
    assert.ok(cut>0 && cut<4*plateDose);
    first??=cut;
    close(cut,first);
    close(stock(x),4*plateDose-cut);
    close(stock(far),remote);
    close(f.column(far,z).y,before);
    assert.ok(Math.abs(f.column(wing,z-.01*p).y-to[1])<1e-7);
    close(press(),0);
    close(f.volume(),4*plateDose+remote);
  }
});

test('fallout refilling a supported cut from either side keeps the seam joined',()=>{
  const p=platePitch,z=4.5*p;
  for(const u of [7.97,8.09]){
    const f=measuredPlate(),draw=createSupportPatchSurface();
    try{
      for(let i=0;i<4;i++)f.depositColumn(7.97*p,z,plateDose);
      pressPlate(f,7.97*p,.2504,z);
      let y=f.column(u*p,z).y;
      for(let t=1;t<=4;t++){
        f.depositColumn(u*p,z,plateDose);
        draw.update(f);
        const next=f.column(u*p,z).y;
        assert.ok(next>y,JSON.stringify({t,u,y,next}));
        y=next;
        const left=8*p-1e-7,right=8*p+1e-7;
        const a=f.column(left,z).y,b=f.column(right,z).y;
        assert.ok(Math.abs(a-b)<1e-6,JSON.stringify({t,u,a,b}));
        for(const x of [left,right])assertDrawnHeight(draw,f,x,z);
        close(f.volume(),(4+t)*plateDose);
      }
    }finally{draw.dispose();}
  }
});

test('lifting both banks clean erases the cut before the next shower',()=>{
  const p=platePitch,z=4.5*p,x=8.25*p,far=8.75*p;
  const f=measuredPlate(),r=f.footprints[0];
  for(const u of [x,far,x,x,far,x,far])f.depositColumn(u,z,plateDose);
  close(pressPlate(f,x,.25,z),7*plateDose);
  assert.equal(r.count,0);
  for(const u of [x,far])close(f.column(u,z).y,.25);
  const fresh=measuredPlate();
  for(const field of [f,fresh])field.depositColumn(x,z,plateDose);
  close(f.column(x,z).y,fresh.column(x,z).y);
  close(f.volume(),8*plateDose);
});

test('finite and through-slots isolate the ceiling and refill inside a single tool sample',()=>{
  const p=platePitch,z=4.5*p,wing=8.09*p;
  for(const halfLength of [Infinity,.375*p])for(const u of [8.49,8.51]){
    const sample=(x,t)=>x>8.32*p && x<8.43*p && Math.abs(t-z)<halfLength ? -Infinity : .25;
    const f=measuredPlate(sample),reference=measuredPlate(sample),draw=createSupportPatchSurface();
    try{
      for(let i=0;i<4;i++)f.depositColumn(7.97*p,z,plateDose);
      pressPlate(f,7.97*p,.2504,z);
      assert.equal(f.column(8.375*p,z).support,'floor');
      draw.update(f);
      for(const field of [f,reference]){
        field.emit({x:u*p,z,y:.259,vy:-1,volume:plateDose});
        field.advance(.01);
      }
      draw.update(f);
      const y=f.column(wing,z).y;
      assert.ok(Math.abs(y-.2504)<1e-7,JSON.stringify({halfLength,u,y}));
      close(f.column(u*p,z).y,reference.column(u*p,z).y);
      for(const x of [wing,u*p])assertDrawnHeight(draw,f,x,z);
      close(f.volume(),5*plateDose);
      f.emit({x:wing,z,y:.261,vy:-1,volume:plateDose});
      f.advance(.01);
      assert.ok(f.parcels.some(q=>q.x===wing && q.z===z));
    }finally{draw.dispose();}
  }
});

test('a common press over two deposits refills continuously at their shared edge',()=>{
  const p=platePitch,z=4.5*p,f=measuredPlate(()=>.25),draw=createSupportPatchSurface();
  const ends=[8*p-1e-7,8*p+1e-7];
  try{
    for(let i=0;i<4;i++)f.depositColumn(7.97*p,z,plateDose);
    for(let i=0;i<2;i++)f.depositColumn(8.75*p,z,plateDose);
    pressPlate(f,7.97*p,.2504,z);
    let y=.2503999;
    for(let i=0;i<3;i++){
      f.depositColumn(7.97*p,z,plateDose);
      draw.update(f);
      const [a,b]=ends.map(x=>f.column(x,z).y);
      assert.ok(Math.abs(a-b)<1e-6 && a>y,JSON.stringify({a,b,y}));
      y=a;
      for(const x of ends)assertDrawnHeight(draw,f,x,z);
    }
    for(const x of ends)f.emit({x,z,y:.2638,vy:-1,volume:plateDose});
    f.advance(.01);
    assert.notEqual(f.parcels.filter(q=>ends.includes(q.x)).length,1);
    close(f.volume(),11*plateDose);
  }finally{draw.dispose();}
});

test('a grain landing on a pressed shoulder belongs entirely to the impact cell',()=>{
  const p=platePitch,z=4.5*p,f=measuredPlate(()=>.25),r=f.footprints[0];
  const shoe=bakeUnderside(new Mesh(new BoxGeometry(.008,.02,.026).translate(0,.01,0)));
  function press(u){
    const from=[u*p,.31,z],to=[u*p,.2504,z];
    assert.ok(f.sweep(from,to,shoe.radius,shoeSweep(shoe,from,to,0)).raisedRemoved>0);
  }
  const stock=i=>r.neighbors(i,4).thickness*r.cellArea(r.neighbors(i,4));
  for(let i=0;i<4;i++)f.depositColumn(7.97*p,z,plateDose);
  press(8.125);
  for(let i=0;i<4;i++)f.depositColumn(8.8*p,z,plateDose);
  press(8.875);
  const from=stock(7),local=stock(8);
  f.emit({x:8.125*p,z:4.49*p,y:.259,vy:-1,volume:plateDose/10});
  f.advance(.01);
  close(from,stock(7));
  close(stock(8)-local,plateDose/10);
  close(f.volume(),8.1*plateDose);
  assert.ok(f.column(8.125*p,z).y>.2504);
  assert.ok(Math.abs(f.column(8.875*p,z).y-.2504)<1e-7);
});

test('one pile remembers two distinct shoulder cuts through local refill in either order',()=>{
  const p=platePitch,z=4.5*p,left=6.875*p,right=8.125*p,bottom=.2504;
  const shoe=bakeUnderside(new Mesh(new BoxGeometry(.008,.02,.026).translate(0,.01,0)));
  for(const order of [[left,right],[right,left]])for(const poured of [left,right]){
    const f=measuredPlate(()=>.25),draw=createSupportPatchSurface();
    const other=poured===left?right:left;
    try{
      for(let i=0;i<10;i++)f.depositColumn(7.5*p,z,plateDose);
      for(const x of order){
        const from=[x,.31,z],to=[x,bottom,z];
        assert.ok(f.sweep(from,to,shoe.radius,shoeSweep(shoe,from,to,0)).raisedRemoved>0);
      }
      for(const x of [left,right])assert.ok(Math.abs(f.column(x,z).y-bottom)<1e-7);
      draw.update(f);
      f.emit({x:poured,z,y:.262,vy:-1,volume:plateDose});
      f.advance(.01);f.advance(.01);
      close(f.volume(),11*plateDose);
      draw.update(f);
      assert.ok(f.column(poured,z).y>bottom);
      const y=f.column(other,z).y;
      assert.ok(Math.abs(y-bottom)<1e-7,JSON.stringify({order,poured,y}));
      assertDrawnHeight(draw,f,poured,z);
      assertDrawnHeight(draw,f,other,z);
      f.emit({x:other,z,y:.262,vy:-1,volume:plateDose});
      f.advance(.01);
      assert.ok(f.parcels.some(q=>q.x===other && q.z===z));
    }finally{draw.dispose();}
  }
});

test('a grazing press leaves a continuous seam open to new growth',()=>{
  const p=platePitch,z=4.5*p,ends=[8*p-1e-7,8*p+1e-7];
  const f=measuredPlate(()=>.25),draw=createSupportPatchSurface();
  try{
    for(let i=0;i<4;i++)f.depositColumn(7.65*p,z,plateDose);
    assert.ok(pressPlate(f,7.97*p,.253,z)>0);
    draw.update(f);
    for(let i=0;i<3;i++){
      f.depositColumn(8.09*p,z,plateDose);
      draw.update(f);
      const [a,b]=ends.map(x=>f.column(x,z).y);
      assert.ok(Math.abs(a-b)<1e-6 && b>.253,JSON.stringify({a,b}));
      for(const x of ends)assertDrawnHeight(draw,f,x,z);
    }
    close(f.volume(),7*plateDose);
    for(const x of ends)f.emit({x,z,y:.2645,vy:-1,volume:plateDose});
    f.advance(.01);
    assert.ok(!f.parcels.some(q=>ends.includes(q.x)));
  }finally{draw.dispose();}
});

test('a groove and its fresh layer use the displayed side of a Float32 boundary',()=>{
  const p=platePitch,z=4.5*p;
  const shoe=bakeUnderside(new Mesh(new BoxGeometry(.008,.02,.026).translate(0,.01,0)));
  for(const i of [7,8,13])for(const delta of [-1e-7,0,1e-7]){
    const x=(i+.375)*p,hit=(i+.5)*p+delta;
    const f=measuredPlate(()=>.25),draw=createSupportPatchSurface();
    try{
      for(let i=0;i<6;i++)f.depositColumn(x,z,plateDose);
      const from=[x,.31,z],to=[x,.2504,z];
      f.sweep(from,to,shoe.radius,shoeSweep(shoe,from,to,0));
      draw.update(f);
      assertDrawnHeight(draw,f,hit,z);
      if(delta<0 || (i===13 && !delta))assert.ok(Math.abs(f.column(hit,z).y-.2504)<1e-7);
      if(delta>0)assert.ok(f.column(hit,z).y>.256);
      f.emit({x:hit,z,y:.259,vy:-1,volume:plateDose});
      f.advance(.01);
      draw.update(f);
      for(const pos of [hit,x])assertDrawnHeight(draw,f,pos,z);
      assert.ok(f.column(x,z).y>.251);
      close(f.volume(),7*plateDose);
      f.emit({x,z,y:.261,vy:-1,volume:plateDose});
      f.advance(.01);
      assert.ok(!f.parcels.some(q=>q.x===x && !q.fromScrape));
    }finally{draw.dispose();}
  }
});

test('a partially buried groove keeps its height through fallout on the opposite shoulder',()=>{
  const p=platePitch,z=4.5*p,left=6.875*p,right=8.125*p;
  const shoe=bakeUnderside(new Mesh(new BoxGeometry(.008,.02,.026).translate(0,.01,0)));
  for(const [first,second] of [[left,right],[right,left]]){
    const f=measuredPlate(()=>.25),draw=createSupportPatchSurface();
    try{
      for(let i=0;i<10;i++)f.depositColumn(7.5*p,z,plateDose);
      for(const x of [right,left]){
        const from=[x,.31,z],to=[x,.2504,z];
        f.sweep(from,to,shoe.radius,shoeSweep(shoe,from,to,0));
      }
      f.emit({x:first,z,y:.259,vy:-1,volume:plateDose/4});
      f.advance(.01);
      const y=f.column(first,z).y;
      assert.ok(y>.2504);
      draw.update(f);
      f.emit({x:second,z,y:.259,vy:-1,volume:plateDose});
      f.advance(.01);
      draw.update(f);
      close(f.column(first,z).y,y);
      assertDrawnHeight(draw,f,first,z);
      close(f.volume(),11.25*plateDose);
      f.emit({x:first,z,y:y+.01008,vy:-1,volume:plateDose});
      f.advance(.01);
      assert.ok(!f.parcels.some(q=>q.x===first && !q.fromScrape));
    }finally{draw.dispose();}
  }
});

test('fallout at one end of a broad press stays within the deposits it reaches',()=>{
  const p=platePitch,z=4.5*p;
  for(const side of [-1,1]){
    const f=measuredPlate(()=>.25),draw=createSupportPatchSurface();
    const near=(8.5+side*3)*p,far=(8.5-side*3)*p;
    try{
      for(let j=5;j<=11;j++)for(let i=0;i<6;i++)f.depositColumn((j+.5)*p,z,plateDose);
      assert.ok(pressPlate(f,8.5*p,.2504,z)>0);
      const before=f.column(far,z).y;
      assert.ok(Math.abs(before-.2504)<1e-7);
      draw.update(f);
      f.depositColumn(near,z,plateDose);
      assert.ok(f.column(near,z).y>before);
      close(f.column(far,z).y,before);
      close(f.volume(),43*plateDose);
      draw.update(f);
      for(const x of [near,far])assertDrawnHeight(draw,f,x,z);
      for(let i=6;i<=11;i++){
        const x=i*p;
        assert.ok(Math.abs(f.column(x-1e-7,z).y-f.column(x+1e-7,z).y)<1e-6);
      }
      f.emit({x:far,z,y:.2606,vy:-1,volume:plateDose});
      f.advance(.01);
      assert.ok(f.parcels.some(q=>q.x===far && q.z===z));
    }finally{draw.dispose();}
  }
});

test('refill follows the landing when one long scrape is split into frames',()=>{
  const p=platePitch,z=4.46*p,bottom=.2504;
  const shoe=bakeUnderside(new Mesh(new BoxGeometry(.008,.02,.012).translate(0,.01,0)));
  function cross(split,u){
    const f=measuredPlate(()=>.25),draw=createSupportPatchSurface();
    try{
      for(let i=4;i<=11;i++)for(let j=0;j<7;j++)f.depositColumn((i+.5)*p,z,plateDose);
      function run(a,b){
        const from=[a*p,bottom,z],to=[b*p,bottom,z];
        return f.sweep(from,to,shoe.radius,shoeSweep(shoe,from,to,0)).raisedRemoved;
      }
      const removed=split ? run(4.25,8)+run(8,11.75) : run(4.25,11.75);
      const x=u*p,far=11.5*p;
      assert.ok(removed>0 && Math.abs(f.column(x,z).y-bottom)<1e-7);
      const before=f.column(far,z).y;
      f.emit({x,z,y:.259,vy:-1,volume:plateDose});
      f.advance(.01);
      draw.update(f);
      const a=8*p-1e-7,b=8*p+1e-7;
      const rise=f.column(x,z).y;
      assert.ok(rise>bottom);
      assert.ok(Math.abs(f.column(a,z).y-f.column(b,z).y)<1e-6);
      close(f.column(far,z).y,before);
      if(u<=4.5)assert.ok(Math.abs(f.column(6.25*p,z).y-bottom)<1e-7);
      for(const pos of [x,a,b,far])assertDrawnHeight(draw,f,pos,z);
      close(f.volume(),57*plateDose);
      f.emit({x:far,z,y:.2606,vy:-1,volume:plateDose});
      f.advance(.01);
      assert.ok(f.parcels.some(q=>q.x===far && q.z===z));
      return {removed,rise};
    }finally{draw.dispose();}
  }
  for(const u of [4.499999,4.5,7.97,8.03]){
    const whole=cross(false,u),split=cross(true,u);
    close(whole.removed,split.removed);
    assert.ok(Math.abs(whole.rise-split.rise)<1e-6,JSON.stringify({whole,split}));
  }
});

test('a grain outside the grazed peak adds a fresh layer even inside the same tool sample',()=>{
  const p=platePitch,z=4.5*p,x=7.995*p,f=measuredPlate(()=>.25);
  for(let i=0;i<4;i++)f.depositColumn(7.65*p,z,plateDose);
  const before=f.column(x,z).y;
  pressPlate(f,7.97*p,.253,z);
  const cell=f.footprints[0].neighbors(7,4),old=cell.thickness;
  close(f.column(x,z).y,before);
  f.depositColumn(x,z,plateDose/20);
  // This grain is inside the shared strip. Both cells must receive
  // fresh stock and together account for exactly the new layer.
  const neighbor=f.footprints[0].neighbors(8,4);
  assert.ok(cell.thickness>old && neighbor.thickness>0);
  close(cell.thickness+neighbor.thickness,old+plateDose/20/(p*p));
  assert.ok(f.column(x,z).y>before);
  close(f.volume(),4.05*plateDose);
});

test('burial puts the entire packed grain on its own metal without transferring pore closure',()=>{
  const p=platePitch,z=4.5*p,x=8.125*p;
  const f=createFlumpf({rail:null,poreFraction:.25,depth:4,receivers:[{id:'plate',pitch:p,minX:0,minZ:0,
    width:17,depth:10,bareMaxY:.25,measuredContour:true,sample:()=>.25}]});
  const shoe=bakeUnderside(new Mesh(new BoxGeometry(.008,.02,.026).translate(0,.01,0)));
  const from=[x,.31,z],to=[x,.2504,z];
  for(let j=0;j<10;j++)f.depositColumn(7.5*p,z,plateDose);
  f.sweep(from,to,shoe.radius,shoeSweep(shoe,from,to,0));
  const r=f.footprints[0],owner=r.neighbors(7,4),impact=r.neighbors(8,4);
  const retained=owner.thickness*r.cellArea(owner),missing=10*plateDose-retained,closed=owner.closed;
  assert.ok(missing>0 && missing<plateDose);
  f.emit({x,z,y:.259,vy:-1,volume:plateDose,closed:plateDose*.2});
  f.advance(.01);
  close(owner.thickness*r.cellArea(owner),retained);
  close(owner.closed,closed);
  close(impact.thickness*r.cellArea(impact),plateDose);
  close(impact.closed,.2*plateDose);
  close(impact.banks[0].offsetU,-.375);
  close(f.volume(),11.2*plateDose);
});

test('a fresh layer on the right of a common press leaves the intact seam joined',()=>{
  const p=platePitch,z=4.5*p,f=measuredPlate(()=>.25),draw=createSupportPatchSurface();
  const ends=[8*p-1e-7,8*p+1e-7];
  try{
    for(let i=0;i<4;i++)f.depositColumn(7.97*p,z,plateDose);
    for(let i=0;i<2;i++)f.depositColumn(8.75*p,z,plateDose);
    pressPlate(f,7.97*p,.2504,z);
    f.emit({x:8.75*p,z,y:.259,vy:-1,volume:plateDose});
    f.advance(.01);
    draw.update(f);
    const [a,b]=ends.map(x=>f.column(x,z).y);
    assert.ok(Math.abs(a-b)<1e-6,JSON.stringify({a,b}));
    for(const x of ends){
      assertDrawnHeight(draw,f,x,z);
      f.emit({x,z,y:.261,vy:-1,volume:plateDose});
    }
    f.advance(.01);
    assert.equal(f.parcels.filter(q=>ends.includes(q.x)).length,2);
    close(f.volume(),9*plateDose);
  }finally{draw.dispose();}
});

test('straddling a sample centre never lifts the second neighbour of a landing',()=>{
  const p=platePitch,z=4.5*p,near=5.5*p,far=7.5*p-.0001;
  const peaks=[];
  for(const delta of [-1e-7,0,1e-7]){
    const f=measuredPlate(()=>.25),draw=createSupportPatchSurface();
    try{
      for(let j=5;j<=11;j++)for(let i=0;i<6;i++)f.depositColumn((j+.5)*p,z,plateDose);
      pressPlate(f,8.5*p,.2504,z);
      const before=f.column(far,z).y;
      f.depositColumn(near+delta,z,plateDose);
      peaks.push(f.column(near,z).y);
      draw.update(f);
      close(f.column(far,z).y,before);
      for(const x of [near,far])assertDrawnHeight(draw,f,x,z);
      f.emit({x:far,z,y:.2608,vy:-1,volume:plateDose});
      f.advance(.01);
      assert.ok(f.parcels.some(q=>q.x===far));
    }finally{draw.dispose();}
  }
  assert.ok(Math.min(...peaks)>.251 && Math.max(...peaks)-Math.min(...peaks)<1e-6);
});

test('simultaneous landings in and beside a scrape keep the same moments in either order',()=>{
  const p=platePitch,z=4.5*p,x=7.875*p,other=7.125*p;
  const shoe=bakeUnderside(new Mesh(new BoxGeometry(.026,.02,.06).translate(0,.01,0)));
  function cross(reverse){
    const f=measuredPlate(()=>.25),r=f.footprints[0],cell=r.neighbors(7,4);
    for(let i=0;i<6;i++)f.depositColumn(7.85*p,z,plateDose);
    const from=[x,.31,z],to=[x,.2504,z];
    f.sweep(from,to,shoe.radius,shoeSweep(shoe,from,to,0));
    const removed=6*plateDose-cell.thickness*r.cellArea(cell);
    const grains=[[x,removed],[other,plateDose]];
    for(const [pos,volume] of reverse ? grains.reverse() : grains)f.emit({x:pos,z,y:.259,vy:-1,volume});
    f.advance(.01);
    close(f.volume(),7*plateDose+removed);
    return [cell.offsetU,cell.covUU,f.column(x,z).y,f.column(other,z).y];
  }
  const a=cross(false),b=cross(true);
  a.forEach((value,k)=>close(value,b[k]));
});

test('fresh fallout earns its own covariance immediately over a pressed bed and steers the next hit',()=>{
  const p=platePitch,x=7.5*p,z=4.5*p,wing=x+.5*p;
  function shower(across){
    const f=measuredPlate(()=>.25),draw=createSupportPatchSurface();
    try{
      for(let i=0;i<10;i++)f.depositColumn(x,z,plateDose);
      pressPlate(f,x,.2504,z);
      for(let i=0;i<8;i++){
        const shift=(i%2?1:-1)*.35*p;
        f.emit({x:across?x+shift:x,z:across?z:z+shift,y:.269,vy:-1,volume:plateDose});
      }
      f.advance(.02);
      close(f.volume(),18*plateDose);
      draw.update(f);
      const top=f.column(wing,z).y;
      assertDrawnHeight(draw,f,wing,z);
      const probe=1.377e-8;
      f.emit({x:wing,z,y:.26645,vy:-1,volume:probe});
      f.advance(.01);
      const falling=f.parcels.some(q=>q.volume===probe);
      close(f.volume(),18*plateDose+probe);
      return {top,falling};
    }finally{draw.dispose();}
  }
  const a=shower(true),b=shower(false);
  assert.ok(a.top>b.top+.001,JSON.stringify({a,b}));
  assert.equal(a.falling,false);
  assert.equal(b.falling,true);
});

test('simultaneous packed and loose grains share the pre-step clearance at a spill edge',()=>{
  const p=platePitch,z=4.5*p,x=.5*p,volume=10*plateDose;
  let reference;
  for(const first of [-1,1]){
    const f=createFlumpf({rail:null,poreFraction:.25,receivers:[{id:'plate',pitch:p,minX:0,minZ:0,
      width:17,depth:10,bareMaxY:.25,measuredContour:true,sample:()=>.25}]});
    const r=f.footprints[0],cell=r.neighbors(0,4);
    for(const sign of [first,-first]){
      f.emit({x:x+sign*p*.25,z,y:.259,vy:-1,volume,closed:sign<0 ? 0 : .2*volume});
    }
    f.advance(.01);
    const kept=cell.thickness*r.cellArea(cell);
    close(kept,.85*.5*p**3);
    close(cell.closed,.1*kept);
    close(cell.banks[0].offsetU,0);
    close(cell.banks[0].covUU,.0625);
    assert.equal(f.parcels.length,2);
    for(const q of f.parcels){
      close(q.volume,volume-kept/2);
      close(q.closed,q.x<x ? 0 : .2*q.volume);
      close(q.y,cell.y+cell.thickness);
    }
    f.advance(.01);
    const positions=f.parcels.map(q=>[q.x,q.y,q.z]).sort((a,b)=>a[0]-b[0]);
    reference??=positions;
    assert.equal(positions.length,2);
    assert.deepEqual(positions,reference);
    close(f.volume(),2.2*volume);
  }
});

test('old ash at the repose limit beside a slot leaves room for a new layer after each cut',()=>{
  const p=platePitch,x=8.25*p,z=4.25*p,f=measuredPlate(),draw=createSupportPatchSurface();
  try{
    for(let j=0;j<6;j++)f.depositColumn(x,z,plateDose);
    const peak=f.column(x,z).y;
    assert.ok(peak>.254 && peak<.255);
    for(let pass=0;pass<3;pass++){
      assert.ok(pressPlate(f,x,.2504,z)>0);
      close(pressPlate(f,x,.2504,z),0);
      f.depositColumn(x,z,plateDose);
      draw.update(f);
      const y=f.column(x,z).y;
      assert.ok(y>.251 && y<=peak+1e-7,JSON.stringify({pass,y,peak}));
      assertDrawnHeight(draw,f,x,z);
      close(f.volume(),(7+pass)*plateDose);
    }
  }finally{draw.dispose();}
});

test('a fresh layer has the opacity of its surviving depth regardless of how high the old pile was',()=>{
  const p=platePitch,x=7.5*p,z=4.5*p;
  function repour(count){
    const f=measuredPlate(()=>.25),draw=createSupportPatchSurface();
    try{
      for(let i=0;i<count;i++)f.depositColumn(x,z,plateDose);
      pressPlate(f,x,.2504,z);
      f.depositColumn(x,z,plateDose);
      draw.update(f);
      const cover=coverageAt(draw,x,z);
      assert.ok(cover.length);
      return {height:f.column(x,z).y,cover:cover[0]};
    }finally{draw.dispose();}
  }
  const a=repour(3),b=repour(10);
  close(a.height,b.height);
  assert.equal(a.cover,b.cover);
  assert.ok(a.cover>175);
});

test('a new sole replaces fully buried planes and restarts the next shallow trace at impact',()=>{
  const p=platePitch,z=4.5*p,x=7.5*p,f=measuredPlate(()=>.25),r=f.footprints[0];
  const cell=r.neighbors(7,4);
  for(let i=0;i<4;i++)f.depositColumn(x,z,plateDose);
  for(let i=0;i<5;i++){
    const bottom=.2504+i*.00001;
    assert.ok(pressPlate(f,x,bottom,z)>0);
    close(pressPlate(f,x,bottom,z),0);
    const u=i%2 ? -.1 : .1;
    f.depositColumn(x+u*p,z,plateDose);
    const bank=cell.banks[0];
    close(bank.offsetU,u);
    close(bank.covUU,0);
    close(bank.covVV,0);
    close(f.volume(),(5+i)*plateDose);
    assert.ok(f.column(x,z).y>bottom+.0008);
  }
  // Interior samples entirely covered by each new layer should retain
  // one active cut, even though the last tool was above its predecessor.
  const cuts=cell.marks[0].imprint.refilledCuts;
  assert.equal(cuts[5].length,1);
  assert.equal(cuts[6].length,1);
});

// Region boundaries may split one impact. Its bulk and first and
// second moments must still reconstruct those of the original shower.
function checkShower(f,hits){
  const r=f.footprints[0],cell=r.neighbors(8,4),p=r.pitch;
  const sums=[0,0,0,0,0,0];
  for(const b of cell.banks)if(b.live){
    const u=b.offsetU,v=b.offsetV;
    assert.equal(f.column(cell.x+p*u,cell.z+p*v).support,'footprint');
    const terms=[1,u,v,u*u+b.covUU,u*v+b.covUV,v*v+b.covVV];
    terms.forEach((a,i)=>sums[i]+=a*b.live*r.cellArea(cell)/plateDose);
  }
  for(const [x,z] of hits){
    const u=x/p-8.5,v=z/p-4.5;
    [1,u,v,u*u,u*v,v*v].forEach((a,i)=>sums[i]-=a);
  }
  for(const residual of sums)close(residual,0);
}

test('fallout around a slot tip keeps the new moments in either order after a press',()=>{
  const p=platePitch,z=4.5*p,x=8.75*p;
  function trial(pressed,reverse,long){
    const far=(long?8.25:8.17)*p,t=long?4.9*p:z;
    const sample=(u,v)=>u>8.32*p && u<8.43*p && Math.abs(v-z)<(long ? .375 : .25)*p ? -Infinity : .25;
    const f=createFlumpf({rail:null,poreFraction:.25,receivers:[{id:'plate',pitch:p,minX:0,minZ:0,
      width:17,depth:10,bareMaxY:.25,measuredContour:true,sample}]});
    if(pressed){
      for(let i=0;i<4;i++)f.depositColumn(far,z,plateDose);
      assert.ok(pressPlate(f,far,.2504,z)>0);
    }
    const hits=long ? [[8.18*p,4.96*p],[8.8*p,4.96*p]] : [[x,z],[8.22*p,4.96*p]];
    for(const [x,z] of reverse ? hits.reverse() : hits)f.emit({x,z,y:.259,vy:-1,volume:plateDose});
    close(f.advance(.01),2*plateDose);
    checkShower(f,hits);
    const y=f.column(x,t).y, draw=createSupportPatchSurface();
    try{
      draw.update(f);
      assertDrawnHeight(draw,f,x,t);
    }finally{draw.dispose();}
    // Bracket the separate shoulders. Forcing both impacts into one
    // ellipse used to build a ridge high enough to catch the upper probe.
    const probe=1.377e-8;
    f.emit({x,z:t,y:.2618,vy:-1,volume:probe});
    f.emit({x,z:t,y:.2607,vy:-1,volume:probe*2});
    f.advance(.01);
    close(f.volume(),(pressed?6:2)*plateDose+3*probe);
    assert.ok(!f.parcels.some(q=>q.volume===probe*2));
    return {y,falling:f.parcels.some(q=>q.volume===probe)};
  }
  for(const long of [true,false]){
    const bare=trial(false,false,long);
    assert.equal(bare.falling,true);
    for(const reverse of [false,true]){
      const result=trial(true,reverse,long);
      assert.ok(Math.abs(result.y-bare.y)<1e-7,JSON.stringify({long,reverse,bare,result}));
      assert.equal(result.falling,bare.falling);
    }
  }
});

test('a simultaneous shower spanning both sides and the tip of a slot has a stable footprint',()=>{
  const p=platePitch,z=4.5*p,hits=[[8.17*p,z],[8.75*p,z],[8.22*p,4.96*p]];
  const sample=(x,t)=>x>8.32*p && x<8.43*p && Math.abs(t-z)<.25*p ? -Infinity : .25;
  let reference;
  for(const order of [[0,1,2],[1,0,2],[2,1,0],[2,0,1],[1,2,0],[0,2,1]]){
    const f=measuredPlate(sample);
    for(const i of order){
      const [x,z]=hits[i];
      f.emit({x,z,y:.259,vy:-1,volume:plateDose});
    }
    close(f.advance(.01),3*plateDose);
    const heights=hits.map(([x,z])=>f.column(x,z).y);
    reference??=heights;
    for(const [i,y] of heights.entries()){
      assert.ok(y>.25);
      close(y,reference[i]);
    }
  }
});

test('cutting an old shoulder outside a fresh layer preserves both doses and their next catch',()=>{
  const p=platePitch,x=7.5*p,z=4.5*p,d=plateDose,probe=1.377e-8;
  const shoe=bakeUnderside(new Mesh(new BoxGeometry(.008,.02,.026).translate(0,.01,0)));
  const from=[8.125*p,.31,z], to=[8.125*p,.2503,z];
  function narrow(f){
    const {raisedRemoved,compacted}=f.sweep(from,to,shoe.radius,shoeSweep(shoe,from,to,0));
    return raisedRemoved+compacted;
  }
  function press(after,poreFraction){
    const f=createFlumpf({rail:null,poreFraction,receivers:[{id:'plate',pitch:p,minX:0,minZ:0,
      width:17,depth:10,bareMaxY:.25,measuredContour:true,sample:()=>.25}]});
    const r=f.footprints[0],cell=r.neighbors(7,4);
    for(let i=0;i<10;i++)f.depositColumn(x,z,d);
    pressPlate(f,x,.2508,z);
    let cut;
    if(!after)cut=narrow(f);
    const fill=()=>r.coating(r.neighbors(8,4)).faces.flat().map(p=>p.fill);
    const before=fill();
    f.depositColumn(7.03*p,z,d);
    assert.deepEqual(fill(),before);
    if(after)cut=narrow(f);
    assert.ok(cut>0);
    f.depositColumn(7.38*p,z,d);
    const bank=cell.banks[0],top=f.column(x,z).y;
    close(bank.offsetU,-.295);
    close(bank.covUU,.030625);
    close(bank.bedClosed+bank.liveClosed,cell.closed);
    const response=[cut,cell.thickness,cell.closed,bank.live,bank.offsetU,bank.covUU,top];
    const draw=createSupportPatchSurface();
    try{
      draw.update(f);
      assertDrawnHeight(draw,f,x,z);
    }finally{draw.dispose();}
    f.emit({x,z,y:.2627,vy:-1,volume:probe});
    f.advance(.01);
    close(f.volume(),12*d+probe);
    assert.ok(!f.parcels.some(q=>q.volume===probe),JSON.stringify({after,top}));
    return response;
  }
  for(const pores of [0,.25]){
    const a=press(false,pores),b=press(true,pores);
    a.forEach((v,i)=>close(v,b[i]));
  }
});

test('a rounded tooth boundary uses the connected metal in the displayed subdivision',()=>{
  const p=platePitch,z=4.5*p,x=8.475*p;
  const f=measuredPlate((u,t)=>u>8.32*p && u<8.43*p && Math.abs(t-z)<.375*p ? -Infinity : .25);
  const draw=createSupportPatchSurface(),rebuilt=createSupportPatchSurface();
  try{
    for(const u of [8.24,8.51])for(let i=0;i<5;i++)f.depositColumn(u*p,z,plateDose);
    draw.update(f);
    pressPlate(f,8.5*p,.2504,z);
    draw.update(f);
    rebuilt.update(f);
    const probe=1.377e-8;
    const far=.25*Math.fround(4*p)+.75*Math.fround(5*p);
    const samples=[4.25*p-1e-7,4.25*p,4.25*p+1e-7,far-1e-9,far,far+1e-12,far+1e-9];
    for(const t of samples){
      assertDrawnHeight(draw,f,x,t);
      assertDrawnHeight(rebuilt,f,x,t);
      assert.ok(Math.abs(f.column(x,t).y-.2504)<1e-7);
      f.emit({x,z:t,y:.261,vy:-1,volume:probe});
    }
    f.advance(.01);
    assert.equal(f.parcels.filter(q=>q.volume===probe).length,samples.length);
  }finally{draw.dispose();rebuilt.dispose();}
});

test('old deposition order cannot steer a new shower past a slot tip',()=>{
  const p=platePitch,z=4.25*p,d=plateDose,probe=1.377e-8;
  const sample=(u,v)=>Math.abs(u/p-8.5)<.21 && Math.abs(v/p-4.5)<.06 ? -Infinity : .25;
  function replay(reverse,tip,tipX=8.96,delta=0){
    const x=(tipX<8.5?8.25:8.75)*p;
    const f=createFlumpf({rail:null,poreFraction:.25,receivers:[{id:'plate',pitch:p,minX:0,minZ:0,
      width:17,depth:10,bareMaxY:.25,measuredContour:true,sample}]});
    for(const v of reverse ? [4.78,4.22] : [4.22,4.78]){
      for(let i=0;i<2;i++)f.depositColumn(8.5*p,v*p,d);
    }
    assert.ok(pressPlate(f,8.5*p,.2504,4.5*p)>0);
    const before=f.column(x,z).y;
    for(const [u,v] of [[8.5+delta,4.22],[8.5,4.78],[tipX,tip]]){
      f.emit({x:u*p,z:v*p,y:.259,vy:-1,volume:d});
    }
    close(f.advance(.01),3*d);
    checkShower(f,[[(8.5+delta)*p,4.22*p],[8.5*p,4.78*p],[tipX*p,tip*p]]);
    const after=f.column(x,z).y,draw=createSupportPatchSurface();
    try{
      draw.update(f);
      assertDrawnHeight(draw,f,x,z);
    }finally{draw.dispose();}
    f.emit({x,z,y:.2629,vy:-1,volume:probe});
    f.advance(.01);
    close(f.volume(),7*d+probe);
    return {before,after,falling:f.parcels.some(q=>q.volume===probe)};
  }
  for(const tip of [4.5,4.48,4.52]){
    const a=replay(false,tip),b=replay(true,tip);
    close(a.before,b.before);
    assert.ok(a.after>a.before);
    assert.ok(Math.abs(a.after-b.after)<1e-7,JSON.stringify({tip,a,b}));
    assert.equal(a.falling,b.falling);
  }
  for(const u of [8.04,8.96])for(const v of [4.48,4.52]){
    const a=replay(false,v,u,-1e-6),b=replay(false,v,u,1e-6);
    assert.ok(a.after>a.before);
    assert.ok(Math.abs(a.after-b.after)<1e-7,JSON.stringify({u,v,a,b}));
    assert.equal(a.falling,b.falling);
  }
});

test('a slot tip chooses the same visible deposit after either earlier scrape order',()=>{
  const p=platePitch,z=4.5*p,d=plateDose,probe=1.377e-8;
  const sample=(u,t)=>u>8.32*p && u<8.43*p && Math.abs(t-z)<.25*p ? -Infinity : .25;
  function trial(order){
    const f=createFlumpf({rail:null,poreFraction:.25,receivers:[{id:'plate',pitch:p,minX:0,minZ:0,
      width:17,depth:10,bareMaxY:.25,measuredContour:true,sample}]});
    for(const u of order)for(let i=0;i<4;i++)f.depositColumn(u*p,z,d);
    pressPlate(f,8.5*p,.2504,z);
    for(const [u,v] of [[8.30,4.74],[8.51,4.5],[8.56,4.99]])
      f.emit({x:u*p,z:v*p,y:.259,vy:-1,volume:d});
    close(f.advance(.01),3*d);
    const x=8.25*p,t=4.625*p,y=f.column(x,t).y;
    f.emit({x,z:t,y:.2614,vy:-1,volume:probe});
    f.advance(.01);
    close(f.volume(),11*d+probe);
    return {y,falling:f.parcels.some(q=>q.volume===probe)};
  }
  const a=trial([8.17,8.75]),b=trial([8.75,8.17]);
  close(a.y,b.y);
  assert.equal(a.falling,b.falling);
});

test('adjacent clearing passes retire a pressed bed without losing a real thin layer',()=>{
  const p=platePitch,d=plateDose,x=7.5*p,z=4.5*p,probe=1.377e-8;
  const half=bakeUnderside(new Mesh(new BoxGeometry(.14,.02,.24).translate(0,.01,0)));
  function clear(poreFraction,passes,refill){
    const f=createFlumpf({rail:null,poreFraction,receivers:[{id:'plate',pitch:p,minX:0,minZ:0,
      width:17,depth:10,bareMaxY:.25,measuredContour:true,sample:()=>.25}]});
    const r=f.footprints[0],cell=r.neighbors(7,4),draw=createSupportPatchSurface();
    try{
      for(let i=0;i<10;i++)f.depositColumn(x,z,d);
      pressPlate(f,x,.2504,z);
      if(refill){
        f.depositColumn(7.31*p,z,d);
        f.depositColumn(7.59*p,z,d);
      }
      draw.update(f);
      if(passes)for(const u of passes){
        const from=[u*p,.31,z],to=[u*p,.25,z];
        f.sweep(from,to,half.radius,shoeSweep(half,from,to,0));
        draw.update(f);
      }else pressPlate(f,x,.25,z);
      assert.equal(cell.thickness,0);
      assert.equal(cell.closed,0);
      assert.equal(r.count,0);
      assert.equal(cell.banks,undefined);
      f.depositColumn(7.03*p,z,d);
      draw.update(f);
      assertDrawnHeight(draw,f,x,z);
      const h=f.column(x,z).y;
      f.emit({x,z,y:.2606,vy:-1,volume:probe});
      f.advance(.01);
      assert.ok(!f.parcels.some(q=>q.volume===probe));
      close(f.volume(),(refill?13:11)*d+probe);
      return h;
    }finally{draw.dispose();}
  }
  for(const pores of [0,.25])for(const refill of [false,true]){
    const whole=clear(pores,null,refill);
    for(const passes of [[9.5,5.5],[5.5,9.5]])close(clear(pores,passes,refill),whole);
  }
  const f=measuredPlate(()=>.25),tiny=p*p*5e-18;
  f.depositColumn(x,z,tiny);
  assert.ok(f.footprints[0].count && f.footprints[0].neighbors(7,4).thickness>0);
  f.depositColumn(x+3*p,z,d);
  pressPlate(f,x+3*p,.25,z);
  assert.ok(f.footprints[0].neighbors(7,4).thickness>0);
});

test('a pair of grains at a slot tip retains its spread beside two existing deposits',()=>{
  const p=platePitch,d=plateDose;
  const sample=(u,v)=>Math.abs(u/p-8.5)<.21 && Math.abs(v/p-4.5)<.06 ? -Infinity : .25;
  for(const tip of [8.04,8.96]){
    const f=measuredPlate(sample);
    for(const v of [4.22,4.78])f.depositColumn(8.5*p,v*p,d);
    for(const v of [4.48,4.52])f.emit({x:tip*p,z:v*p,y:.259,vy:-1,volume:d});
    close(f.advance(.01),2*d);
    checkShower(f,[[8.5*p,4.22*p],[8.5*p,4.78*p],[tip*p,4.48*p],[tip*p,4.52*p]]);
    close(f.volume(),4*d);
  }
});

function workedPlate(sample=()=>.25,poreFraction=.25){
  return createFlumpf({rail:null,depth:4,poreFraction,floorHistory:true,receivers:[{id:'plate',
    pitch:platePitch,minX:0,minZ:0,width:17,depth:10,bareMaxY:.25,measuredContour:true,sample}]});
}

function clearHalf(f,u,v,alongZ=false){
  const [w,h]=alongZ ? [.24,.14] : [.14,.24];
  const shoe=bakeUnderside(new Mesh(new BoxGeometry(w,.02,h).translate(0,.01,0)));
  const from=[u*platePitch,.31,v*platePitch],to=[from[0],.25,from[2]];
  f.sweep(from,to,shoe.radius,shoeSweep(shoe,from,to,0));
}

test('clearing one corner retires the old bed even when fresh ash survives in the other',()=>{
  const p=platePitch,d=plateDose,x=7.25*p,z=4.25*p,probe=1.377e-8;
  function trial(when,pores){
    const f=workedPlate(undefined,pores),r=f.footprints[0];
    const fresh=()=>f.depositColumn(7.01*p,4.01*p,d/10);
    f.depositColumn(7.99*p,4.99*p,d/2);
    pressPlate(f,7.5*p,.2501,4.5*p);
    if(when===0)fresh();
    clearHalf(f,9.5,4.5);
    if(when===1)fresh();
    clearHalf(f,7.5,6.5,true);
    if(when===2)fresh();
    const cell=r.neighbors(7,4);
    // At the corner the fresh dose can contribute to both edges,
    // the shared vertex and the interior. Every share must be fresh.
    close(cell.banks.reduce((sum,b)=>sum+b.live,0),d/10/(p*p));
    for(const bank of cell.banks){
      close(bank.offsetU,-.49);
      close(bank.offsetV,-.49);
      assert.equal(bank.weight,bank.live);
    }
    close(cell.closed,0);
    f.depositColumn(7.01*p,4.01*p,d);
    const h=f.column(x,z).y,draw=createSupportPatchSurface();
    try{
      draw.update(f);
      assertDrawnHeight(draw,f,x,z);
    }finally{draw.dispose();}
    // The crest now follows the corner. From the same height the
    // grain at the landing sticks and the one over the shoulder falls.
    f.emit({x,z,y:.2612,vy:-1,volume:probe*2});
    f.emit({x:7.01*p,z:4.01*p,y:.2612,vy:-1,volume:probe});
    f.advance(.01);
    close(f.volume(),1.6*d+3*probe);
    assert.ok(f.parcels.some(q=>q.volume===2*probe));
    assert.ok(!f.parcels.some(q=>q.volume===probe),'exhausted bed changed the next catch');
    for(const bank of cell.banks)assert.ok(!bank.bed?.size);
    return h;
  }
  for(const pores of [0,.25]){
    const after=trial(2,pores);
    close(trial(0,pores),after);
    close(trial(1,pores),after);
  }
});

test('a cleared projecting shoulder cannot tint the next unworked dusting',()=>{
  const p=platePitch,d=plateDose,z=4.5*p;
  for(const side of [-1,1]){
    const f=workedPlate(),r=f.footprints[0],draw=createSupportPatchSurface(),rebuild=createSupportPatchSurface();
    try{
      for(let i=0;i<10;i++)f.depositColumn(7.5*p,z,d);
      pressPlate(f,7.5*p,.2504,z);
      draw.update(f);
      for(const dir of [side,-side]){
        clearHalf(f,7.5+2*dir,4.5);
        draw.update(f);
      }
      assert.equal(r.count,0);
      f.depositColumn((7.5+side*.75)*p,z,d);
      const x=(7.5+side*.76)*p,t=4.49*p;
      for(const renderer of [draw,rebuild]){
        renderer.update(f);
        assertDrawnHeight(renderer,f,x,t);
        const ray=new Raycaster(new Vector3(x,1,t),new Vector3(0,-1,0));
        const {object,face}=ray.intersectObject(renderer.root,true)[0];
        const {color,ashCoverage}=object.geometry.attributes;
        for(const i of [face.a,face.b,face.c]){
          assert.ok(ashCoverage.getX(i)>0);
          close(color.getX(i),1);
        }
      }
      assert.equal(r.exposedMark(r.neighbors(7+side,4)),null);
    }finally{draw.dispose();rebuild.dispose();}
  }
});

test('clearing a packed bank preserves independent thin loose stock across a slot',()=>{
  const p=platePitch,z=4.5*p;
  for(const depth of [1e-18,5e-18,1e-6]){
    const f=workedPlate(x=>Math.abs(x/p-8.5)<.1 ? -Infinity : .25);
    const r=f.footprints[0],cell=r.neighbors(8,4);
    for(let i=0;i<16;i++)f.depositColumn(8.25*p,z,plateDose);
    f.depositColumn(8.75*p,z,depth*r.cellArea(cell));
    const right=cell.banks.find(b=>b.offsetU>0),before=right.weight;
    clearHalf(f,6.5,4.5);
    assert.ok(before>0);
    assert.equal(cell.thickness,before);
    assert.equal(cell.closed,0);
    assert.equal(cell.banks.length,1);
    assert.equal(cell.banks[0],right);
    assert.equal(r.count,1);
  }
});

test('simultaneous tip and opposite hits keep their moments beside an existing bank',()=>{
  const p=platePitch,d=plateDose;
  const sample=(u,v)=>Math.abs(u/p-8.5)<.21 && Math.abs(v/p-4.5)<.06 ? -Infinity : .25;
  for(const tip of [8.04,8.96])for(const v of [4.22,4.78]){
    const f=measuredPlate(sample);
    f.depositColumn(8.5*p,v*p,d);
    const t=v<4.5?4.52:4.48;
    for(const [u,z] of [[tip,t],[8.5,9-v]])f.emit({x:u*p,z:z*p,y:.259,vy:-1,volume:d});
    close(f.advance(.01),2*d);
    checkShower(f,[[8.5*p,v*p],[tip*p,t*p],[8.5*p,(9-v)*p]]);
    close(f.volume(),3*d);
  }
});

// A grain just beyond the tip can see both banks. The straight path
// between the banks, and sometimes the mean of all three, lies in air.
function slottedPlate(pressed=false,pores=.25){
  const p=platePitch;
  const f=workedPlate((u,v)=>Math.abs(u/p-8.5)<.21 && Math.abs(v/p-4.5)<.06 ? -Infinity : .25,pores);
  if(pressed){
    for(const v of [4.22,4.78])for(let i=0;i<2;i++)f.depositColumn(8.5*p,v*p,plateDose);
    assert.ok(pressPlate(f,8.5*p,.2504,4.5*p)>0);
  }
  return f;
}

function shower(f,hits){
  let amount=0;
  for(const [u,v,share=1,ratio=0] of hits){
    const volume=plateDose*share;
    amount+=volume;
    f.emit({x:u*platePitch,z:v*platePitch,y:.259,vy:-1,volume,closed:ratio*volume});
  }
  close(f.advance(.01),amount);
}

function slotProbe(f,u,v,y,clear=false,draw=createSupportPatchSurface(),centre='floor'){
  const p=platePitch,x=u*p,z=v*p,probe=1.377e-8;
  const top=f.column(x,z).y,before=f.volume();
  const rebuilt=createSupportPatchSurface();
  try{
    for(const mesh of [draw,rebuilt]){
      mesh.update(f);
      assertDrawnHeight(mesh,f,x,z);
    }
  }finally{draw.dispose();rebuilt.dispose();}
  assert.equal(f.column(8.5*p,4.5*p).support,centre);
  if(clear){
    const cell=f.footprints[0].neighbors(8,4);
    for(let i=0;i<2;i++)pressPlate(f,8.5*p,.25,4.5*p);
    close(f.volume(),before);
    close(cell.thickness,0);
    close(cell.closed,0);
    close(f.column(x,z).y,.25);
  }
  f.emit({x,z,y,vy:-1,volume:probe});
  f.advance(.01);
  close(f.volume(),before+probe);
  return {top,falls:f.parcels.some(q=>q.volume===probe)};
}

test('opposite landings preserve the slot tip for drawing, catching and clearing',()=>{
  const p=platePitch,pair=[[8.5,4.22],[8.5,4.78]];
  for(const tip of [8.04,8.96])for(const pores of [0,.25]){
    const u=tip<8.5 ? 8.15 : 8.85;
    let reference;
    for(const steps of [[pair],[[pair[1]],[pair[0]]],[[[tip,4.5],...pair]]]){
      for(const clear of [false,true]){
        const f=slottedPlate(false,pores),draw=createSupportPatchSurface();
        if(steps[0].length!==3)f.depositColumn(tip*p,4.5*p,plateDose);
        draw.update(f);
        for(const hits of steps)shower(f,hits);
        close(f.volume(),3*plateDose);
        const {top,falls}=slotProbe(f,u,4.5,.2604,clear,draw);
        assert.equal(falls,clear);
        reference??=top;
        close(top,reference);
      }
    }
  }
});

test('a fourth grain crossing the old sorting boundary cannot switch the catch',()=>{
  for(const tip of [8.04,8.96]){
    const [a,b]=[-1e-6,1e-6].map(delta=>{
      const f=slottedPlate(true);
      shower(f,[[8.5+delta,4.08],[8.5,4.30],[8.5,4.78],[tip,4.52]]);
      close(f.volume(),8*plateDose);
      return slotProbe(f,tip<8.5?8.75:8.25,4.25,.2629);
    });
    assert.ok(Math.abs(a.top-b.top)<1e-7,JSON.stringify({a,b}));
    assert.equal(a.falls,b.falls);
  }
});

test('reversing a symmetric shower cannot steer the next dose at the slot tip',()=>{
  const hits=[];
  for(const sign of [-1,1]){
    for(const u of sign===-1?[8.30,8.38,8.66]:[8.66,8.38,8.30])
      hits.push([u*platePitch,4.5*platePitch+sign*.01]);
  }
  const [a,b]=[hits,hits.slice().reverse()].map(order=>{
    const f=slottedPlate();
    for(const [x,z] of order)f.emit({x,z,y:.259,vy:-1,volume:plateDose});
    close(f.advance(.01),6*plateDose);
    shower(f,[[8.04,4.5]]);
    close(f.volume(),7*plateDose);
    return slotProbe(f,8.25,4.25,.2641);
  });
  close(a.top,b.top);
  assert.equal(a.falls,b.falls);
});

test('splitting a dose beside the slot leaves the same shoulder and no unreachable stock',()=>{
  for(const ratio of [0,.2])for(const clear of [false,true]){
    const [a,b]=[1,2].map(n=>{
      const f=slottedPlate(true);
      const split=Array.from({length:n},()=>[8.5,4.22,1/n,ratio]);
      shower(f,[...split,[8.5,4.78],[8.04,4.52],[8.78,4.5]]);
      close(f.volume(),(8+ratio)*plateDose);
      return slotProbe(f,8.75,4.75,.262,clear);
    });
    close(a.top,b.top);
    assert.equal(a.falls,b.falls);
  }
});

test('moving an impact through an internal join or past a tangent changes the shoulder continuously',()=>{
  // The same paths run on intact metal. On the pierced plate one
  // crosses an internal share boundary, the other grazes the slot tip.
  for(const intact of [true,false])for(const join of [true,false]){
    const trials=[-.001,-1e-6,1e-6,.001].map(delta=>{
      const f=intact ? workedPlate() : slottedPlate();
      const hit=join ? [8.04,4.583219+delta] : [8.822856+delta,4.96];
      shower(f,[[8.5,4.22],[8.5,4.78],hit]);
      close(f.volume(),3*plateDose);
      const [x,z,y]=join ? [8.25,4.75,.26197] : [8.75,4.25,.26104];
      return slotProbe(f,x,z,y,false,undefined,intact?'footprint':'floor');
    });
    const [left,a,b,right]=trials;
    assert.ok(Math.abs(a.top-b.top)<1e-7,JSON.stringify(trials));
    assert.equal(a.falls,b.falls);
    assert.ok(Math.abs(left.top-right.top)<.00002,JSON.stringify(trials));
  }
});

test('a transfer into a pierced cell and an exact lip hit both leave reachable ash',()=>{
  const p=platePitch;
  for(const u of [null,8.2890625,8.7109375]){
    const f=slottedPlate(),r=f.footprints[0],c=r.neighbors(8,4);
    if(u===null){
      // A direct bulk seed has a destination but no incoming side.
      close(r.land(c,plateDose,.2*plateDose),plateDose);
    }else{
      assert.equal(f.column(u*p,4.5*p).support,'footprint');
      shower(f,[[u,4.5,1,.2]]);
    }
    const x=(u===null?8.25:u<8.5?8.15:8.85)*p,z=(u===null?4.25:4.5)*p;
    assert.ok(f.column(x,z).y>.25,JSON.stringify({u,x,z}));
    close(c.closed,.2*plateDose);
    pressPlate(f,8.5*p,.25,4.5*p);
    close(c.thickness,0);
    close(c.closed,0);
  }
});

test('drawing first or querying either side of a clipped neighbour preserves both catches and the cut',()=>{
  const p=platePitch,probe=1.377e-8;
  let reference;
  for(const first of ['none','draw',7.95,8.05])for(const reverse of [false,true]){
    const f=workedPlate((x,z)=>x/p>8.01 && x/p<8.31 && z/p>4.57 && z/p<4.83 ? -Infinity : .25);
    shower(f,[[7.999,4.91]]);
    if(first==='draw'){
      const draw=createSupportPatchSurface();
      try{draw.update(f);}finally{draw.dispose();}
    }else if(first!=='none')f.column(first*p,4.5*p);
    const probes=[[7.99,probe],[8.01,2*probe]];
    for(const [u,volume] of reverse ? probes.reverse() : probes)
      f.emit({x:u*p,z:4.5*p,y:.2605,vy:-1,volume});
    close(f.advance(.01),3*probe);
    const top=f.column(8*p,4.5*p).y;
    const cut=pressPlate(f,8*p,.2502,4.5*p);
    assert.ok(cut>0);
    const packed=f.footprints[0].neighbors(7,4).closed;
    reference??={top,cut,packed};
    for(const [key,value] of Object.entries({top,cut,packed}))close(value,reference[key]);
    close(f.volume(),plateDose+3*probe);
  }
});

test('converging impacts beside a sharp rim corner agree on the shoulder above a live or pressed tip',()=>{
  const p=platePitch;
  for(const pressed of [false,true])for(const size of [1e-6,.001]){
    const [a,b]=[-size,size].map(shift=>{
      const f=slottedPlate(pressed);
      f.depositColumn(8.04*p,4.5*p,plateDose);
      shower(f,[[8.2890625-.5*size,4.4765625+shift]]);
      const result=slotProbe(f,8.25,4.75,pressed ? .262 : .2616);
      assert.ok(result.top>.2508);
      for(let i=0;i<2;i++)pressPlate(f,8.5*p,.25,4.5*p);
      close(f.footprints[0].neighbors(8,4).thickness,0);
      return result;
    });
    assert.ok(Math.abs(a.top-b.top)<2*p*size,JSON.stringify({pressed,size,a,b}));
    assert.equal(a.falls,b.falls);
  }
});

test('relaxation and overflow stay on the incoming side of a through-slot or fall through it',()=>{
  const p=platePitch;
  for(const offset of [1,-1,.3,-.3])for(const count of [28,40]){
    const f=workedPlate((u,v)=>Math.abs(u/p-8.5)<.1 ? -Infinity : .25);
    for(let n=0;n<count;n++)f.depositColumn((8.5+offset)*p,4.5*p,plateDose);
    const r=f.footprints[0];
    for(let n=0;n<12;n++){
      f.advance(.01);
      close(f.volume(),count*plateDose);
      for(let j=0;j<r.depth;j++){
        for(const b of r.neighbors(8,j).banks??[])
          assert.ok(offset*b.offsetU>0,JSON.stringify({offset,count,j,n,u:b.offsetU}));
        close(r.neighbors(8-Math.sign(offset),j).thickness,0);
      }
    }
    assert.ok(r.neighbors(8,4).thickness>0);
    const opposite=8.5-.25*Math.sign(offset);
    close(f.column(opposite*p,4.25*p).y,.25);
    const probe=1.377e-8;
    f.emit({x:opposite*p,z:4.25*p,y:.262,vy:-1,volume:probe});
    f.advance(.01);
    assert.ok(f.parcels.some(q=>q.volume===probe));
  }
});

test('a single grain crossing an intact chart edge beside a slot or on a plain plate keeps its shoulder',()=>{
  for(const intact of [false,true]){
    const [a,b]=[-1e-6,1e-6].map(shift=>{
      const f=intact ? workedPlate() : slottedPlate();
      shower(f,[[8+shift,4.5]]);
      const result=slotProbe(f,8.25,4.75,.2609,false,undefined,intact ? 'footprint' : 'floor');
      assert.ok(result.top>.2503);
      return result;
    });
    assert.ok(Math.abs(a.top-b.top)<1e-7,JSON.stringify({intact,a,b}));
    assert.equal(a.falls,b.falls);
  }
});

test('a sloping through-slot sheds its ash once and the field goes idle',()=>{
  const p=platePitch,d=plateDose;
  const f=createFlumpf({rail:null,depth:4,poreFraction:.25,floorHistory:true,receivers:[{
    id:'plate',pitch:p,minX:0,minZ:0,width:17,depth:10,bareMaxY:.33,measuredContour:true,
    sample:x=>Math.abs(x/p-8.5)<.1 ? -Infinity : .25+.009*(x/p-8.5),
  }]});
  f.depositColumn(8.8*p,4.5*p,16*d);
  f.advance(.01);
  const [q]=f.parcels;
  assert.equal(f.column(q.x,q.z,q.y).support,'floor');
  for(let i=1;i<100;i++)f.advance(.01);
  close(f.volume(),16*d);
  const shed=f.settlement().footprintShedVolume;
  assert.ok(shed>0 && shed<16*d);
  close(f.patches('floor').reduce((s,q)=>s+q.volume,0),shed);
  assert.equal(f.active(),false);
});

test('outlet overflow detaches at the near lip even on the last cell of a sheet',()=>{
  const p=platePitch;
  const f=workedPlate(x=>Math.abs(x/p-.5)<.1 ? -Infinity : .25);
  f.depositColumn(.8*p,4.5*p,16*plateDose);
  f.advance(.01);
  const fall=f.parcels.find(q=>q.volume>9e-6);
  assert.ok(fall && !fall.glide && fall.y<.25 && fall.x/p>=.6 && fall.x/p<.601);
  for(let i=1;i<70;i++)f.advance(.01);
  assert.ok(f.patches('floor').some(q=>q.u<=.6*p && q.u+q.size>.6*p));
  close(f.volume(),16*plateDose);
});

test('the supported lip and a point just inside it shed to the same side and floor tile',()=>{
  const p=platePitch;
  for(const minX of [0,.021]){
    const floors=[0,1e-6].map(shift=>{
      const f=createFlumpf({rail:null,depth:4,poreFraction:.25,receivers:[{
        id:'plate',pitch:p,minX,minZ:0,width:17,depth:10,bareMaxY:.25,measuredContour:true,
        sample:x=>Math.abs((x-minX)/p-8.5)<.1 ? -Infinity : .25,
      }]});
      f.depositColumn(minX+(8.6005859375+shift)*p,4.5*p,40*plateDose);
      f.advance(.01);
      const fall=f.parcels.find(q=>q.volume>18e-6);
      assert.ok(fall && !fall.glide && (fall.x-minX)/p>8.6 && (fall.x-minX)/p<8.601);
      for(let i=1;i<60;i++)f.advance(.01);
      close(f.volume(),40*plateDose);
      const floor=f.patches('floor');
      assert.ok(floor.reduce((s,q)=>s+q.volume,0)>18e-6);
      return floor.map(q=>[q.u,q.v,q.size,q.volume]);
    });
    assert.deepEqual(floors[0],floors[1]);
  }
});

test('a grazing slot sees the same path from either bank of an uninterrupted edge',()=>{
  const p=platePitch;
  let prior;
  for(const drawFirst of [false,true])for(const shift of [-1e-6,1e-6]){
    const f=workedPlate((x,z)=>x/p>8.01 && x/p<8.31 && z/p>4.57 && z/p<4.83 ? -Infinity : .25);
    shower(f,[[8+shift,4.875]]);
    if(!drawFirst)f.column((8-shift)*p,4.5*p);
    const result=slotProbe(f,8,4.5,.2607,false,undefined,'footprint');
    prior??=result;
    assert.ok(Math.abs(result.top-prior.top)<1e-7,JSON.stringify({prior,result}));
    assert.equal(result.falls,prior.falls);
  }
});

test('a single grain beside a slot keeps its shape across a shared edge even near a region split',()=>{
  for(const size of [1e-6,.001]){
    const [a,b]=[-size,size].map(shift=>{
      const f=slottedPlate();
      shower(f,[[8+shift,4.625]]);
      return slotProbe(f,7.75,4.25,.2602);
    });
    assert.ok(Math.abs(a.top-b.top)<2*platePitch*size,JSON.stringify({a,b}));
    assert.equal(a.falls,b.falls);
  }
});

test('an arriving shower can cross a seam beside old ash without changing the next catch',()=>{
  const p=platePitch;
  for(const pierced of [false,true])for(const pressed of [false,true]){
    for(const existing of [8.04,8.007,7.993,7.7]){
      const [a,b]=[-1e-6,1e-6].map(shift=>{
        const f=pierced ? slottedPlate(pressed) : workedPlate();
        if(pressed && !pierced){
          for(const v of [4.22,4.78])for(let i=0;i<2;i++)f.depositColumn(8.5*p,v*p,plateDose);
          assert.ok(pressPlate(f,8.5*p,.2504,4.5*p)>0);
        }
        shower(f,[[existing,4.5]]);
        shower(f,[[8+shift,4.5]]);
        const result=slotProbe(f,8.25,4.75,pressed ? .262 : .2616,false,undefined,pierced ? 'floor' : 'footprint');
        for(let i=0;i<2;i++)pressPlate(f,8*p,.25,4.5*p);
        for(const i of [7,8])close(f.footprints[0].neighbors(i,4).thickness,0);
        return result;
      });
      assert.ok(Math.abs(a.top-b.top)<1e-7,JSON.stringify({pierced,pressed,existing,a,b}));
      assert.equal(a.falls,b.falls);
    }
  }
});

test('a tilted timber releases overflow once at the contact surface and the shelf below catches it',()=>{
  const pitch=.02,volume=.012*pitch*pitch;
  for(const minZ of [0,16]){
    const f=createFlumpf({rail:null,depth:4,poreFraction:.25,receivers:[{
      id:'timber',pitch,minX:.56,minZ,width:2,depth:3,bareMaxY:.4,measuredContour:true,
      sample:(x,z)=>x>.592 ? -Infinity : .32+.5*(z-minZ-.03)-.32*(x-.59),
    },{
      id:'shelf',pitch,minX:.54,minZ,width:5,depth:3,bareMaxY:.18,measuredContour:true,
      sample:()=>.18,
    }]});
    f.depositColumn(.59,minZ+.03,volume);
    f.advance(.01);
    const [q]=f.parcels;
    assert.ok(q && !q.glide && q.x>.591 && q.x<=.592);
    assert.equal(f.column(q.x,q.z,q.y).surface.id,'shelf');
    for(let i=1;i<60;i++)f.advance(.01);
    assert.equal(f.active(),false);
    close(f.settlement().footprintShedVolume,q.volume);
    const shelf=f.footprints[1];
    close(shelf.occupied().reduce((s,c)=>s+c.thickness*shelf.cellArea(c),0),q.volume);
    close(f.volume(),volume);
  }
});

test('the same shower at either side of a metal join carries the same load through settlement',()=>{
  const p=platePitch;
  for(const pierced of [false,true])for(const count of [28,56,84])for(const direct of [false,true]){
    const [a,b]=[-1e-6,1e-6].map(shift=>{
      const f=pierced ? slottedPlate() : workedPlate();
      for(let i=0;i<count;i++){
        const x=(8+shift)*p,z=4.5*p;
        if(direct)f.depositColumn(x,z,plateDose);
        else f.emit({x,z,y:.259,vy:-1,volume:plateDose});
      }
      for(let i=0;i<120 && f.active();i++)f.advance(.01);
      assert.equal(f.active(),false);
      close(f.volume(),count*plateDose);
      const shed=f.settlement().footprintShedVolume;
      const start=count===28 ? .281 : .301;
      assert.ok(start>f.column(7.5*p,4.5*p).y);
      const result=slotProbe(f,7.5,4.5,start,false,undefined,pierced ? 'floor' : 'footprint');
      if(count===28)assert.equal(result.falls,false);
      return {...result,shed};
    });
    const context=JSON.stringify({pierced,count,direct,a,b});
    assert.ok(Math.abs(a.top-b.top)<1e-7,context);
    assert.equal(a.falls,b.falls,context);
    assert.ok(Math.abs(a.shed-b.shed)<1e-10,context);
  }
});

test('shifting a compound slope preserves release, packing and settlement beneath the cut',()=>{
  const p=platePitch,d=plateDose;
  for(const minZ of [0,8]){
    const f=createFlumpf({rail:null,depth:4,poreFraction:.25,floorHistory:true,receivers:[{
      id:'plate',pitch:p,minX:0,minZ,width:17,depth:10,bareMaxY:.5,measuredContour:true,
      sample:(x,z)=>Math.abs(x/p-8.5)<.1 ? -Infinity : .25+.009*(x/p-8.5)+.015*((z-minZ)/p-4.5),
    }]});
    f.emit({x:8.8*p,z:minZ+4.5*p,y:.259,vy:-1,volume:16*d,closed:3*d});
    f.advance(.01);
    const [overflow]=f.parcels;
    assert.ok(overflow.glide && overflow.glide.target.x>8.6*p);
    f.advance(.01);f.advance(.01);
    const [q]=f.parcels;
    assert.equal(f.column(q.x,q.z,q.y).support,'floor');
    assert.ok(!q.glide);
    for(let i=3;i<100;i++)f.advance(.01);
    assert.equal(f.active(),false);
    const floor=f.patches('floor');
    close(floor.reduce((s,c)=>s+c.volume,0),q.volume);
    close(floor.reduce((s,c)=>s+c.closed,0),q.closed);
    close(f.settlement().footprintShedVolume,q.volume);
    close(f.volume(),19*d);
  }
});

test('a packed grain on the displayed near lip releases on that side of the slot',()=>{
  const p=platePitch,d=plateDose,minX=1.021;
  for(const shift of [-5e-7,5e-7]){
    const f=createFlumpf({rail:null,depth:4,poreFraction:.25,receivers:[{
      id:'plate',pitch:p,minX,minZ:0,width:17,depth:10,bareMaxY:.25,measuredContour:true,
      sample:x=>Math.abs((x-minX)/p-8.5)<.1 ? -Infinity : .25,
    }]});
    const x=minX+(8.6005859375+shift)*p,z=4.5*p;
    assert.equal(f.column(x,z).support,'footprint');
    f.emit({x,z,y:.259,vy:-1,volume:40*d,closed:8*d});
    f.advance(.01);
    const overflow=f.parcels.find(q=>q.volume>18e-6);
    assert.ok(overflow.glide.target.x>minX+8.6*p);
    for(let i=1;i<100;i++)f.advance(.01);
    assert.equal(f.active(),false);
    const floor=f.patches('floor');
    assert.ok(floor.length && floor.every(q=>q.u>=1.32));
    close(floor.reduce((s,q)=>s+q.closed,0),.2*f.settlement().footprintShedVolume);
    close(f.volume(),48*d);
  }
});

for(const [name,sample,impact,x] of [
  ['a transverse crossing near the end of the diagonal cut',
    (x,z)=>x+z>12.6 && x>7.6 && x<8.4 && z<4.9, t=>[8+t,4.59],7.75],
  ['a shared span ending on a diagonal cut',
    (x,z)=>x+z>12.6 && x>7.6 && x<8.4 && z<4.9, t=>[7.994,4.599609375+t],7.75],
  ['an intact edge beside a missing diagonal cell',
    (x,z)=>x>8.02 && x<8.98 && z>3.02 && z<3.98, t=>[8+t,4.005],8.25],
]){
  test(name+' keeps the next catch continuous',()=>{
    const p=platePitch;
    for(const delta of [1e-6,.001])for(const pressed of [false,true]){
      const [a,b]=[-delta,delta].map(t=>{
        const f=workedPlate((u,v)=>sample(u/p,v/p) ? -Infinity : .25);
        if(pressed){
          for(let n=0;n<4;n++)f.depositColumn(x*p,4.25*p,plateDose);
          assert.ok(pressPlate(f,x*p,.2504,4.25*p)>0);
        }
        const [u,v]=impact(t);
        assert.equal(f.column(u*p,v*p).support,'footprint');
        shower(f,[[u,v]]);
        const result=slotProbe(f,x,4.25,pressed ? .261 : .2606,false,undefined,'footprint');
        for(let n=0;n<2;n++)pressPlate(f,8*p,.25,4.5*p);
        assert.equal(f.footprints[0].occupied().length,0);
        return result;
      });
      assert.ok(Math.abs(a.top-b.top)<2*p*delta,JSON.stringify({delta,pressed,a,b}));
      assert.equal(a.falls,b.falls);
    }
  });
}

test('sharing a packed impact across a join does not invent a second impact in its covariance',()=>{
  const p=platePitch;
  for(const v of [4.5,4.005]){
    const f=workedPlate(),x=7.995*p,z=v*p;
    shower(f,[[x/p,v,1,.2]]);
    const cells=f.footprints[0].occupied();
    assert.equal(cells.length,v===4.5 ? 2 : 4);
    for(const c of cells){
      close(c.closed,.2*c.thickness*p*p);
      const [b]=c.banks;
      close(c.x+b.offsetU*p,x);
      close(c.z+b.offsetV*p,z);
      close(b.covUU+b.covVV,0);
    }
    close(f.volume(),plateDose*1.2);
  }
});

test('simultaneous slot loads settle the same stock and shed the same packed ash in either order',()=>{
  function settle(reverse,split){
    const f=slottedPlate(),r=f.footprints[0];
    const hits=[[8,4.5,56],[7.5,5.5,28]].flatMap(([u,v,n])=>
      Array.from({length:n*split},()=>[u,v,1/split,.2]));
    const draw=createSupportPatchSurface();
    draw.update(f);
    shower(f,reverse ? hits.reverse() : hits);
    const c=r.neighbors(8,5);
    const stock=()=>[c.thickness*r.cellArea(c),c.closed,f.settlement().footprintShedVolume];
    const history=stock();
    draw.update(f);
    f.advance(.01);
    history.push(...stock());
    for(let i=2;i<120 && f.active();i++)f.advance(.01);
    assert.equal(f.active(),false);
    close(f.volume(),84*plateDose*1.2);
    const floor=f.patches('floor');
    assert.ok(floor.length);
    history.push(...stock(),floor.reduce((s,q)=>s+q.volume,0),floor.reduce((s,q)=>s+q.closed,0));
    const {top,falls}=slotProbe(f,8.5,5.5,.2616,false,draw);
    return {history,top,falls};
  }
  const a=settle(false,1);
  for(const b of [settle(true,1),settle(true,2)]){
    a.history.forEach((v,i)=>close(v,b.history[i]));
    close(a.top,b.top);
    assert.equal(a.falls,b.falls);
  }
});

const cornerCut=(x,z)=>x+z>12.01 && x>7.6 && x<8.4 && z<4.31;
const rectangleCut=(x,z)=>x>7.92 && x<8.4 && z>4.07 && z<4.27;
for(const [name,cut,v,z,y] of [
  ['a square cut',(x,z)=>x>8.01 && x<8.6 && z>5.01 && z<5.6,5.005,4.75,.2604],
  ['a diagonal cut',cornerCut,4.000001,3.75,.26038],
  ['the short span of a diagonal cut',cornerCut,4.008,3.75,.26038],
]){
  test('a metal junction beside '+name+' shares the whole impact across the seam',()=>{
    const p=platePitch;
    function settle(t,n,pressed){
      const f=workedPlate((x,z)=>cut(x/p,z/p) ? -Infinity : .25);
      if(pressed){
        for(let i=0;i<4;i++)f.depositColumn(7.75*p,z*p,plateDose);
        assert.ok(pressPlate(f,7.75*p,.2504,z*p)>0);
      }
      const draw=createSupportPatchSurface();
      draw.update(f);
      assert.equal(f.column((8+t)*p,v*p).support,'footprint');
      for(let i=0;i<n;i++)
        f.emit({x:(8+t)*p,z:v*p,y:.259,vy:-1,volume:plateDose,closed:plateDose*.2});
      f.advance(.01);
      const release=f.settlement().footprintShedVolume;
      if(n>1){
        for(let i=1;i<120 && f.active();i++)f.advance(.01);
        assert.equal(f.active(),false);
      }
      close(f.volume(),plateDose*(1.2*n+(pressed?4:0)));
      const spill=f.settlement().footprintShedVolume;
      const r=f.footprints[0],cell=r.neighbors(8,Math.floor(v));
      const top=f.column(7.75*p,z*p).y;
      return {top,release,spill,bulk:cell.thickness*r.cellArea(cell),closed:cell.closed,
        probe(start){
          assert.ok(start>top);
          const {falls}=slotProbe(f,7.75,z,start,false,draw,'footprint');
          for(let i=0;i<2;i++)pressPlate(f,8*p,.25,v*p);
          assert.equal(r.occupied().length,0);
          return falls;
        }};
    }
    for(const [delta,n,pressed] of [[1e-6,1,false],[.001,1,false],[1e-5,1,false],[1e-5,1,true],[1e-6,1,true],[1e-6,56,false],[1e-5,56,false]]){
      const a=settle(-delta,n,pressed),b=settle(delta,n,pressed);
      // Both probes start above the ash. A probe born inside a heavy
      // deposit would skip the crest and compare the bare metal twice.
      const start=n>1 ? Math.max(a.top,b.top)+.005 : y+(pressed ? .0004 : 0);
      const falls=a.probe(start);
      assert.equal(falls,b.probe(start),JSON.stringify({start,delta,n,pressed,a,b}));
      if(n>1)assert.equal(falls,false);
      assert.ok(Math.abs(a.top-b.top)<2*p*delta,JSON.stringify({delta,n,pressed,a,b}));
      for(const key of ['release','spill','bulk','closed'])
        assert.ok(Math.abs(a[key]-b[key])<n*plateDose*delta*128,JSON.stringify({a,b}));
    }
  });
}

for(const [name,cut,impact,v,y] of [
  ['diagonal',cornerCut,4.000001,4.005,.26026],
  ['rectangular',rectangleCut,4.05,4.05,.26075],
]){
  test('moving only the probe across a '+name+' rim keeps both copies of the seam together',()=>{
    const p=platePitch;
    for(const side of [-1e-6,1e-6]){
      const [a,b]=[-1e-6,1e-6].map(t=>{
        const f=workedPlate((x,z)=>cut(x/p,z/p) ? -Infinity : .25);
        const draw=createSupportPatchSurface();
        draw.update(f);
        shower(f,[[8+side,impact,1,.2]]);
        const result=slotProbe(f,8+t,v,y,false,draw,'footprint');
        assert.ok(result.top>.25 && result.top<y);
        return result;
      });
      assert.ok(Math.abs(a.top-b.top)<1e-7,JSON.stringify({a,b}));
      assert.equal(a.falls,b.falls);
    }
  });
  test('the '+name+' opening remains open before coating, with ash and after clearing',()=>{
    const p=platePitch;
    const f=workedPlate((x,z)=>cut(x/p,z/p) ? -Infinity : .25);
    function open(){
      for(const t of [-1e-6,1e-6])assert.equal(f.column((8+t)*p,4.125*p).support,'floor');
    }
    open();
    shower(f,[[8-1e-6,impact,1,.2]]);
    open();
    for(let i=0;i<2;i++)pressPlate(f,8*p,.25,v*p);
    assert.equal(f.footprints[0].occupied().length,0);
    open();
  });
}

test('a short chord across an open corner cannot catch or support a coating',()=>{
  const p=platePitch,x=8.39*p,z=4.08*p;
  const f=workedPlate((u,v)=>rectangleCut(u/p,v/p) ? -Infinity : .25);
  const draw=createSupportPatchSurface();
  function passage(){
    assert.equal(f.column(x,z).support,'floor');
    assert.equal(f.column(8.41*p,z).support,'footprint');
    assert.equal(f.column(x,4.06*p).support,'footprint');
    const rebuilt=createSupportPatchSurface();
    try{
      for(const mesh of [draw,rebuilt]){
        mesh.update(f);
        mesh.root.updateMatrixWorld(true);
        const hit=new Raycaster(new Vector3(x,1,z),new Vector3(0,-1,0)).intersectObject(mesh.root,true);
        assert.ok(hit.every(h=>h.point.y<.25));
      }
    }finally{rebuilt.dispose();}
    const floor=()=>f.patches('floor').reduce(([v,c],q)=>[v+q.volume,c+q.closed],[0,0]);
    const [v,c]=floor(),before=f.volume();
    f.emit({x,z,y:.259,vy:-1,volume:plateDose,closed:.2*plateDose});
    close(f.advance(.01),0);
    assert.equal(f.parcels.length,1);
    while(f.active())f.advance(.01);
    const [after,closed]=floor();
    close(after-v,plateDose);
    close(closed-c,.2*plateDose);
    close(f.volume()-before,1.2*plateDose);
  }
  try{
    passage();
    shower(f,[[8-1e-6,4.05,1,.2],[8.45,4.05,1,.2]]);
    assert.ok(f.column(8.45*p,4.05*p).y>.25);
    draw.update(f);
    assertDrawnHeight(draw,f,8.45*p,4.05*p);
    passage();
    for(let n=0;n<2;n++)pressPlate(f,8*p,.25,4.05*p);
    assert.equal(f.footprints[0].occupied().length,0);
    while(f.active())f.advance(.01);
    passage();
  }finally{draw.dispose();}
});

for(const [depth,count,v,x,z,y] of [[5,42,5.5,.31,.17,.0165],[4,84,6.5,.30,.18,.012]]){
  test('the floor after competing slot releases is independent of arrival order at depth '+depth,()=>{
    function settle(reverse){
      const f=createFlumpf({rail:null,depth,poreFraction:.25,floorHistory:true,receivers:[{
        id:'plate',pitch:platePitch,minX:0,minZ:0,width:17,depth:10,bareMaxY:.25,measuredContour:true,
        sample:x=>Math.abs(x/platePitch-8.5)<.1 ? -Infinity : .25,
      }]});
      const sites=[[4.5,.2],[v,0]];
      if(reverse)sites.reverse();
      for(const [row,ratio] of sites)for(let i=0;i<count;i++){
        f.emit({x:8.8*platePitch,z:row*platePitch,y:.259,vy:-1,volume:plateDose,closed:ratio*plateDose});
      }
      f.advance(.01);
      const history=[f.settlement().footprintShedVolume];
      for(let i=1;i<120 && f.active();i++){
        f.advance(.01);
        history.push(f.settlement().footprintShedVolume);
      }
      assert.equal(f.active(),false);
      assert.ok(history[0]>0 && history[1]>history[0]);
      close(f.volume(),count*2.2*plateDose);
      const h=f.column(x,z,y).y;
      assert.ok(h>0);
      const ratio=f.height('floor',x,z,true);
      close(ratio,.1); // equal inflows from packed and loose sites
      history.push(h,h*ratio);
      f.emit({x,z,y,vy:-1,volume:1.377e-8});
      f.advance(.01);
      return {history,falls:f.parcels.length>0};
    }
    const a=settle(false),b=settle(true);
    assert.equal(a.history.length,b.history.length);
    a.history.forEach((amount,i)=>close(amount,b.history[i]));
    assert.equal(a.falls,b.falls);
  });
}
