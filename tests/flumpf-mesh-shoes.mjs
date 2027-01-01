// kaminos-test: node
import test from 'node:test';
import {fillCrossedBeds} from '../experiments/flumpf-crossed-bed.mjs';
import {moveShoe} from '../experiments/flumpf-shoe-fixture.mjs';
import assert from 'node:assert/strict';
import {RGFormat,BoxGeometry, CylinderGeometry, Group, Mesh, Raycaster, Vector3} from '../lib/three.core.js';
import {bakeUnderside,shoeSweep} from '../ash/mesh-underside.mjs';
import {createSupportPatchSurface} from '../ash/support-patch-surface.mjs';
import {createFlumpf} from '../ash/support-patches.mjs';
import {createFacetInspection} from '../ash/facet-response.mjs';
import {createFloorHistoryMaterials} from '../ash/floor-history-material.mjs';

function workedFloor(inspection=null) {
  const field=createFlumpf({rail:null,floorHistory:true,poreFraction:.25});
  const p=field.pitch;
  for(let i=-19;i<19;i++)for(let j=-13;j<13;j++)field.add('floor',(i+.5)*p,(j+.5)*p,.04*p*p);
  const feet=new Group();
  for(const x of [-.055,.055]){
    const foot=new Mesh(new BoxGeometry(.036,.033,.052));
    foot.position.set(x,.0165,0);feet.add(foot);
  }
  const bar=new Mesh(new BoxGeometry(.157,.023,.044));bar.position.y=.044;feet.add(bar);
  const disk=new Mesh(new CylinderGeometry(.055,.055,.04,24));disk.position.y=.02;
  const root=new Group().add(disk), pad=bakeUnderside(root);
  const pose={position:[-.12,.047,-.08],pitch:0,roll:0,scale:[1,1,1],yaw:0};
  const shoe={id:'disk',root,pose,reference:pad,map:pad};
  function moveDisk(position){root.position.fromArray(position);return moveShoe(field,shoe,0);}
  function stroke(map,from,to){return field.sweep(from,to,map.radius,shoeSweep(map,from,to,0));}
  function settle(){for(let i=0;i<30;i++)field.advance(1/30);}
  const tool=bakeUnderside(feet);
  stroke(tool,[.055,.031,-.17],[.055,.031,.085]);
  settle();
  const floor=createFloorHistoryMaterials({color:0xffffff,roughness:.95},undefined,true,inspection), meshes=new Map();
  function pixel(x,z){
    floor.update(field,meshes,false);
    const i=Math.floor(x/field.tileSize), j=Math.floor(z/field.tileSize);
    const {data,width}=floor.get(i+','+j).map.image;
    const k=4*(Math.floor((x/field.tileSize-i)*width)+Math.floor((z/field.tileSize-j)*width)*width);
    return Array.from(data.subarray(k,k+4));
  }
  return {field,settle,pixel,moveDisk,pad,feet:(a,b)=>stroke(tool,a,b),sweep:(a,b)=>stroke(pad,a,b),close:()=>floor.clear()};
}

test('a trace of lateral ejecta preserves the track as ordinary cover does until buried',()=>{
  const bed=workedFloor(), control=workedFloor();
  try{
    const {field,pixel,sweep,settle}=bed;
    const x=-.01,z=-.03, h=field.height('floor',x,z), before=pixel(x,z);
    assert.ok(before[1]<30);
    const pass=sweep([-.09,.04674,-.18],[-.09,.04674,.08]);
    assert.ok(pass.removed>0 && field.parcels.length>0);
    assert.deepEqual(pixel(x,z),before);
    settle();
    const thickness=field.height('floor',x,z)-h;
    assert.ok(thickness>0 && thickness<.000002,'real ejecta must reach the earlier track');
    control.field.add('floor',x,z,thickness*field.pitch**2);
    // The same trace is now concentrated around the impact point. Even
    // ordinary cover can round across a byte boundary at this texel.
    const dusted=control.pixel(x,z),landed=pixel(x,z);
    assert.ok(dusted.every((v,k)=>Math.abs(v-before[k])<=1));
    assert.ok(landed.every((v,k)=>Math.abs(v-dusted[k])<=1),'trace deposit preserves the previous optical moment');
    field.add('floor',x,z,.013*field.pitch**2);
    assert.deepEqual(pixel(x,z),[255,128,128,0]);
  }finally{bed.close();control.close();}
});

for(const tangent of [true,false])test('the untouched side of a landed lip survives a disk '+(tangent?'touch':'press')+' and lift',()=>{
  const bed=workedFloor();
  try{
    const {field,pixel,sweep}=bed;
    const x=.145,z=.03,before=pixel(x,z);
    assert.ok(before[1]>155 && before[3]===255);
    const up=[.21,.11,z], down=[.21,tangent?field.height('floor',x,z):.046,z];
    const contact=sweep(up,down);
    assert.equal(contact.removed,0);
    if(tangent)assert.equal(contact.compacted,0);
    else assert.ok(contact.compacted>0);
    assert.ok(field.floorHistory.sample(x,z)?.imprint,'the western edge of the disk touches this cell');
    assert.deepEqual(pixel(x,z),before,'outside the footprint at contact');
    sweep(down,up);
    assert.deepEqual(pixel(x,z),before,'outside the footprint on lift');
  }finally{bed.close();}
});

test('grazing the edge of a half-covered mesh track leaves its exposed direction intact',()=>{
  const bed=workedFloor();
  try{
    const {field,pixel,sweep}=bed;
    const x=-.01,z=-.03, before=pixel(x,z);
    field.add('floor',x,z,.006*field.pitch**2);
    const covered=pixel(x,z), y=field.height('floor',x,z);
    assert.ok(before[1]<30 && Math.abs((covered[1]-128)*2-(before[1]-128))<=1);
    const prior=field.floorHistory.sample(x,z).imprint;
    const up=[.05,.11,z], down=[.05,y,z];
    sweep(up,down);
    assert.notEqual(field.floorHistory.sample(x,z).imprint,prior,'a neighboring part of this cell touched the disk');
    assert.equal(field.height('floor',x,z),y,'the sampled track retained its depth');
    function check(){
      const after=pixel(x,z);
      assert.ok(after.every((v,i)=>Math.abs(v-covered[i])<=1),'untouched under cover '+covered+' became '+after);
    }
    check();
    sweep(down,up);
    check();
    field.add('floor',x,z,.0065*field.pitch**2);
    assert.deepEqual(pixel(x,z),[255,128,128,0],'touching beside a track cannot restart its burial');
  }finally{bed.close();}
});

test('splitting one landing into parcels preserves the direction and burial of a two-foot track',()=>{
  function land(thickness,count){
    const bed=workedFloor();
    try{
      const {field,pixel}=bed;
      const x=-.01,z=-.03,h=field.height('floor',x,z),dt=1/30;
      const speed=.09/Math.SQRT2;
      assert.ok(pixel(x,z)[1]<30 && !field.parcels.length);
      for(let i=0;i<count;i++)field.parcels.push({
        x:x-speed*dt,z:z-speed*dt,y:h+.001,vx:speed,vz:speed,vy:-.25,
        floorLevel:5,fromScrape:true,volume:thickness*field.pitch**2/count,
      });
      assert.ok(Math.abs(field.advance(dt)-thickness*field.pitch**2)<1e-11);
      assert.ok(Math.abs(field.height('floor',x,z)-h-thickness)<1e-7);
      return pixel(x,z);
    }finally{bed.close();}
  }
  for(const depth of [.013,.006]){
    const single=land(depth,1), many=land(depth,13);
    assert.ok(single[2]>160,'incoming diagonal is visible');
    if(depth>.012)assert.equal(single[1],128,'no older direction through full cover');
    else assert.ok(single[1]<110,'prior track survives the thinner layer');
    assert.deepEqual(many,single,'same landing at depth '+depth);
  }
});

test('a trace landing between dustings does not renew the buried track',()=>{
  const bed=workedFloor(), control=workedFloor();
  try{
    const x=-.01125,z=-.03125;
    const dust=(b,h)=>b.field.add('floor',x,z,h*b.field.pitch**2);
    for(const b of [bed,control])dust(b,.006);
    const h=bed.field.height('floor',x,z);
    bed.sweep([-.09,.04674,-.18],[-.09,.04674,.08]);bed.settle();
    const trace=bed.field.height('floor',x,z)-h;
    assert.ok(trace>0 && trace<.000002);
    dust(control,trace);
    assert.deepEqual(bed.pixel(x,z),control.pixel(x,z));
    for(const b of [bed,control])dust(b,.0065);
    assert.deepEqual(control.pixel(x,z),[255,128,128,0]);
    assert.deepEqual(bed.pixel(x,z),control.pixel(x,z));
  }finally{bed.close();control.close();}
});

test('a disk beside a track mixed with an opposing lip cannot turn the track on touch or lift',()=>{
  const bed=workedFloor(), control=workedFloor();
  try{
    const {field,pixel,sweep}=bed;
    const x=-.01125,z=-.03125,up=[.05,.11,z];
    const path=[[-.09,.11,-.18],[-.09,.03775,-.18],[-.09,.03775,.08],[-.09,.11,.08],up];
    for(const b of [bed,control]){
      for(let i=1;i<path.length;i++)b.sweep(path[i-1],path[i]);
      b.settle();
    }
    const before=pixel(x,z),y=field.height('floor',x,z),down=[.05,y,z];
    assert.ok(before[1]>80 && before[1]<128,'the landing partially cancels the cut');
    for(const [a,b] of [[up,down],[down,up]]){
      assert.equal(sweep(a,b).packets,0);
      assert.equal(field.height('floor',x,z),y);
      const after=pixel(x,z);
      assert.ok(after.every((v,i)=>Math.abs(v-before[i])<=1),'mixed contact '+before+' became '+after);
    }
    for(const b of [bed,control])b.field.add('floor',x,z,.0065*field.pitch**2);
    assert.equal(field.height('floor',x,z),control.field.height('floor',x,z));
    const dusted=control.pixel(x,z);
    assert.ok(dusted[1]>128,'the underlying print is covered but the opposite lip still shows');
    assert.deepEqual(pixel(x,z),dusted);
  }finally{bed.close();control.close();}
});

test('an adjacent graze cannot bring a half-covered lip to the top of the bed',()=>{
  const bed=workedFloor();
  try{
    const {field,pixel,sweep}=bed;
    const x=.14125,z=.02875;
    field.add('floor',x,z,.006*field.pitch**2);
    const covered=pixel(x,z),y=field.height('floor',x,z);
    assert.ok(covered[1]>140);
    const up=[.1974,.11,.03],down=[.1974,y,.03];
    sweep(up,down);
    sweep(down,up);
    assert.equal(field.height('floor',x,z),y);
    assert.ok(field.floorHistory.sample(x,z).imprint.skin.mask[25]);
    assert.deepEqual(pixel(x,z),covered);
    field.add('floor',x,z,.0065*field.pitch**2);
    assert.deepEqual(pixel(x,z),[255,128,128,0]);
  }finally{bed.close();}
});

test('sliding across half a probe only turns the exposed track inside the disk',()=>{
  const bed=workedFloor();
  try{
    const {field,pixel,sweep,settle}=bed;
    const x=-.01375,z=-.03125,inside=-.01125;
    const up=[.0424,.11,-.04125];
    const path=[[-.09,.11,-.18],[-.09,.036,-.18],[-.09,.036,.08],[-.09,.11,.08],up];
    for(let i=1;i<path.length;i++)sweep(path[i-1],path[i]);
    settle();
    const h=field.height('floor',x,z), down=[up[0],h,up[2]], end=[up[0],h,-.02125];
    sweep(up,down);
    const before=pixel(x,z), adjacent=pixel(inside,z);
    assert.ok(x<up[0]-.055 && inside>up[0]-.055 && before[1]>150 && adjacent[1]>150);
    sweep(down,end);
    function check(){
      assert.equal(field.height('floor',x,z),h);
      assert.ok(pixel(inside,z)[1]<100,'the disk turned the neighboring mark');
      assert.deepEqual(pixel(x,z),before,'the disk missed this part of the old print');
    }
    check();
    sweep(end,[end[0],.11,end[2]]);
    check();
    settle();
    check();
    // A later vertical touch must start with this sample's own direction.
    sweep([x,.11,z],[x,h,z]);
    assert.equal(field.height('floor',x,z),h);
    assert.deepEqual(pixel(x,z).slice(1),before.slice(1));
  }finally{bed.close();}
});

for(const facets of [false,true])test('cancelling simultaneous landings in either order '+(facets?'retain scrub work':'leave clean directional coverage'),()=>{
  for(const grouped of [false,true]){
    const bed=workedFloor(facets ? createFacetInspection() : null);
    try{
      const {field,pixel}=bed, dt=1/30, x=-.01,z=-.03,h=field.height('floor',x,z);
      assert.ok(pixel(x,z)[1]<30);
      for(let i=0;i<26;i++){
        const alongX=grouped ? i<13 : i%2===0;
        const vx=alongX ? .09 : 0,vz=alongX ? 0 : .09;
        field.parcels.push({x:x-vx*dt,z:z-vz*dt,y:h+.001,vx,vz,vy:-.25,
          floorLevel:5,fromScrape:true,volume:.013*field.pitch**2/26});
      }
      assert.ok(Math.abs(field.advance(dt)-.013*field.pitch**2)<1e-11);
      if(facets){
        const [r,...rest]=pixel(x,z);
        assert.ok(r<200,'the two axes cancel while the deposited work remains');
        assert.deepEqual(rest,[128,128,255]);
      }else assert.deepEqual(pixel(x,z),[255,128,128,0]);
    }finally{bed.close();}
  }
});

test('a press cutting through a probe only weakens the lip under the measured sole',()=>{
  const bed=workedFloor();
  try{
    const {field,pixel,sweep}=bed;
    const x=.14125,z=.02875,inside=.14375;
    const before=pixel(x,z), adjacent=pixel(inside,z);
    assert.ok(before[1]>150 && adjacent[1]>150);
    const up=[.1974,.11,.03],down=[.1974,.041,.03];
    for(const [a,b] of [[up,down],[down,up]]){
      assert.equal(sweep(a,b).removed,0);
      const {skin,worked}=field.floorHistory.sample(x,z).imprint;
      assert.ok(worked[4] && skin.mask[25] && !skin.mask[24]);
      assert.ok(pixel(inside,z)[1]<adjacent[1]-5,'actual press reduces exposed direction');
      assert.deepEqual(pixel(x,z),before);
    }
  }finally{bed.close();}
});

// The facet bench uses red for 1 − exposed work, green/blue for the
// doubled-angle moment. All three channels are premultiplied by area.
test('equal travel keeps work when crossing cancels direction, then cover attenuates both',()=>{
  function scrub(cross){
    const bed=workedFloor(createFacetInspection());
    try{
      let from=[.055,.031,.085];
      const move=to=>{bed.feet(from,to);from=to;};
      const x=-.05,z=.09;
      move([-.19,.031,.085]);bed.settle();
      move([.005,.031,.085]);bed.settle();
      const steps=cross ? [[1,0],[1,1],[0,1],[0,0]] : [[1,0],[0,0],[1,0],[0,0]];
      for(let i=0;i<4;i++)for(const [u,v] of steps)move([.005+.004*u,.031,.085+.004*v]);
      const contact=bed.pixel(x,z), packing=bed.field.packingAt('floor',x,z);
      move([.005,.11,.085]);bed.settle();
      move([.30,.11,.18]);bed.settle();
      const lifted=bed.pixel(x,z), {field}=bed;
      field.add('floor',x,z,.006*field.pitch**2);
      const half=bed.pixel(x,z);
      field.add('floor',x,z,.0065*field.pitch**2);
      return {contact,lifted,half,buried:bed.pixel(x,z),packing};
    }finally{bed.close();}
  }
  const straight=scrub(false), crossed=scrub(true);
  assert.equal(crossed.packing,straight.packing);
  assert.ok(straight.contact[1]>248 && Math.abs(crossed.contact[1]-128)<=1,'only the straight rub stays aligned');
  assert.ok(crossed.contact[0]<12 && Math.abs(crossed.contact[0]-straight.contact[0])<=1,
    'contact should retain the same strong work '+[straight.contact,crossed.contact]);
  // After lift a little ejecta lands on the square path only.
  assert.ok(crossed.lifted[0]<35 && Math.abs(crossed.lifted[1]-128)<=10);
  assert.ok(straight.lifted[1]>248);
  for(const {lifted,half,buried} of [straight,crossed]){
    // Both started saturated. Half a skin of dust spends another half
    // of that budget, including on the older mark under the fresh lip.
    assert.ok(Math.abs(half[0]-lifted[0]-127.5)<=1);
    assert.ok(Math.abs(2*(half[1]-128)-(lifted[1]-128))<=1);
    assert.deepEqual(buried,[255,128,128,0]);
  }
});

test('a vertical press makes a footprint without earning lateral work',()=>{
  const bed=workedFloor(createFacetInspection());
  try{
    const x=-.25,z=-.15;
    bed.sweep([x,.11,z],[x,.038,z]);
    assert.deepEqual(bed.pixel(x,z),[255,128,128,255]);
  }finally{bed.close();}
});

test('a sampled shoe without a contour still records a rubbed floor',()=>{
  const bed=workedFloor(createFacetInspection());
  try{
    const {field,pixel}=bed, x=-.25,z=-.15;
    const from=[x-.042,.04,z],to=[x+.042,.04,z];
    const map=bakeUnderside(new Mesh(new BoxGeometry(.08,.05,.08).translate(0,.025,0)));
    const {floorSkin,...coarse}=shoeSweep(map,from,to,0);
    field.sweep(from,to,map.radius,coarse);
    const [r,g,b,a]=pixel(x,z);
    assert.ok(r<30 && g>235 && b===128 && a===255,'unfiltered probe records slide '+[r,g,b,a]);
  }finally{bed.close();}
});

function graze(bed,diskX) {
  const x=-.01375,z=-.03125,inside=-.01125;
  const {field,pixel,sweep,settle}=bed;
  const up=[diskX,.11,-.04125];
  const path=[[-.09,.11,-.18],[-.09,.036,-.18],[-.09,.036,.08],[-.09,.11,.08],up];
  for(let i=1;i<path.length;i++)sweep(path[i-1],path[i]);
  settle();
  const h=field.height('floor',x,z), down=[diskX,h,up[2]], end=[diskX,h,-.02125];
  sweep(up,down);
  const before=pixel(x,z), adjacent=pixel(inside,z);
  sweep(down,end);
  const during=pixel(x,z), rubbed=pixel(inside,z);
  sweep(end,[diskX,.11,end[2]]);
  settle();
  return {x,z,before,during,adjacent,rubbed,after:pixel(x,z)};
}

test('the measured quarter of a texel turns while the other three quarters keep their own history',()=>{
  const bed=workedFloor(createFacetInspection());
  try{
    const {before,during,rubbed,after}=graze(bed,.0421);
    assert.ok(before[1]>150 && rubbed[1]<100);
    // Only the last of four sample columns is inside the 24-sided
    // disk. Its chord near the tip is much shorter than the inner
    // texel's. Calculate it from the apothem angle, independently of
    // the triangle sweep and the coarser mechanical probe.
    const chord=2*(.055-(.0421+.0128125))/Math.tan(Math.PI/24);
    const keep=Math.exp(-chord/.025);
    for(const pixel of [during,after])for(const k of [1,0,2]){
      const saturated=[0,1,128][k]; // Z travel gives a negative X moment.
      const expected=before[k]+.25*(1-keep)*(saturated-before[k]);
      assert.ok(Math.abs(pixel[k]-expected)<=1,'channel '+k+' expected '+expected+' got '+pixel[k]);
    }
  }finally{bed.close();}
});

test('a second trace of ejecta does not redate the older lip under a half cover',()=>{
  const bed=workedFloor(), control=workedFloor();
  try{
    const {x,z}=graze(bed,.0424);
    graze(control,.0424);
    const dust=(b,h)=>b.field.add('floor',x,z,h*b.field.pitch**2);
    for(const b of [bed,control])dust(b,.006);
    const h=bed.field.height('floor',x,z);
    const path=[[.0424,.11,-.02125],[-.09,.11,-.18],[-.09,.0359995,-.18],[-.09,.0359995,.08],[-.09,.11,.08]];
    for(let i=1;i<path.length;i++)bed.sweep(path[i-1],path[i]);
    bed.settle();
    const trace=bed.field.height('floor',x,z)-h;
    assert.ok(trace>0 && trace<.000002);
    dust(control,trace);
    for(const b of [bed,control])dust(b,.0065);
    assert.deepEqual(control.pixel(x,z),[255,128,128,0]);
    assert.deepEqual(bed.pixel(x,z),control.pixel(x,z));
  }finally{bed.close();control.close();}
});

test('rubbing again at the same level keeps one exposure plane per contacted area',()=>{
  const bed=workedFloor(createFacetInspection());
  try{
    bed.feet([.055,.031,.085],[-.19,.031,.085]);bed.settle();
    bed.feet([-.19,.031,.085],[.005,.031,.085]);bed.settle();
    const mark=bed.field.floorHistory.sample(-.01,.05);
    const parts=mark.surface.samples.flat();
    assert.ok(parts.some(p=>p.layers.some(l=>l.work>0)));
    for(const {layers} of parts)for(let i=1;i<layers.length;i++){
      assert.ok(layers[i-1].at-layers[i].at>1e-15,'a round trip through bulk volume must not split a layer');
    }
  }finally{bed.close();}
});

function besideMark(bed,passY,pressY){
  const {field,moveDisk,settle,pixel}=bed;
  const x=-.01375,z=-.03125, above=[.047,.11,z];
  moveDisk([-.12,.11,-.08]);
  function pass(y){
    for(const point of [[-.09,.11,-.18],[-.09,y,-.18],[-.09,y,.08],[-.09,.11,.08]])moveDisk(point);
  }
  if(passY!==null)pass(passY);
  else field.add('floor',x,z,.0125*field.pitch**2);
  moveDisk(above);settle();
  function read(){
    const mark=field.floorHistory.sample(x,z);
    return {rgba:pixel(x,z),mean:mark.height,top:mark.height+mark.strength*mark.imprint.relief[5]};
  }
  const before=read();
  const press=moveDisk([above[0],pressY,z]),during=read();
  assert.ok(press.compacted>0 && press.removed===0 && press.packets===0);
  assert.ok(during.mean<before.mean && Math.abs(during.top-before.top)<1e-8);
  moveDisk(above);
  const lifted=read();
  function settledSample(){
    // Keep the original one-second observation, then check the last slope updates too.
    settle();
    const oneSecond=read();
    for(let i=0;i<360 && field.active();i++)field.advance(1/30);
    assert.equal(field.active(),false,'pending slope cells '+field.settlement().queuedSlopeCells);
    const terminal=read();
    assert.deepEqual(terminal.rgba,oneSecond.rgba);
    assert.ok(Math.abs(terminal.top-oneSecond.top)<1e-8 && Math.abs(terminal.mean-oneSecond.mean)<1e-8);
    return terminal;
  }
  return {x,z,before,during,lifted,settled:settledSample(),pass,read,settledSample};
}

for(const passY of [.037,null])test('pressing beside a '+(passY?'mixed':'fully buried')+' track preserves its exposure',()=>{
  const bed=workedFloor(createFacetInspection());
  try{
    const {before,during,lifted,settled}=besideMark(bed,passY,passY ? .034 : .036);
    if(passY)assert.ok(before.rgba[1]>128 && before.rgba[0]<255);
    else assert.deepEqual(before.rgba,[255,128,128,0]);
    for(const sample of [during,lifted,settled]){
      assert.ok(Math.abs(sample.top-before.top)<1e-8);
      assert.deepEqual(sample.rgba,before.rgba);
    }
  }finally{bed.close();}
});

test('a trace landing after neighboring compaction preserves the remaining cover on the lip',()=>{
  const bed=workedFloor(createFacetInspection()), control=workedFloor(createFacetInspection());
  try{
    const trace=besideMark(bed,.034,.036), plain=besideMark(control,.034,.036);
    const dust=(b,h)=>b.field.add('floor',trace.x,trace.z,h*b.field.pitch**2);
    const prior=trace.settled;
    assert.ok(prior.rgba[1]>170);
    trace.pass(.0339995);
    const added=trace.settledSample().mean-prior.mean;
    assert.ok(added>0 && added<.000002);
    dust(control,added);
    for(const h of [0,.006,.0065]){
      if(h)for(const b of [bed,control])dust(b,h);
      const a=trace.read(), b=plain.read();
      assert.ok(Math.abs(a.mean-b.mean)<1e-8);
      assert.deepEqual(a.rgba,b.rgba,'trace and equal ordinary cover after '+h);
      if(h===.006)assert.ok(a.rgba[1]>128 && a.rgba[1]<prior.rgba[1]);
      if(h===.0065)assert.deepEqual(a.rgba,[255,128,128,0]);
    }
  }finally{bed.close();control.close();}
});

function brokenComb() {
  const tool = new Group();
  function box(x,y,width,height,depth) {
    const mesh = new Mesh(new BoxGeometry(width,height,depth));
    mesh.position.set(x,y,0);
    tool.add(mesh);
  }
  box(0,.065,.32,.02,.12);
  for (const x of [-.12,-.04,.12]) box(x,.028,.035,.056,.10);
  return tool;
}

test('sampled shoe cuts three strips, preserves the missing tooth, and carries displaced mass', async () => {
  const f = createFlumpf({rail:null,depth:5,floorHistory:true});
  f.add('floor',.32,.32,.06*.64**2,0);
  // A sampled underside is the optional narrow phase; the circle only bounds the search.
  const geometry = bakeUnderside(brokenComb());
  const from = [.32,.042,.12], to=[.32,.042,.52];
  const sweep = shoeSweep(geometry,from,to,0);
  const pre = f.volume();
  const moved = f.sweep(from,to,.18,sweep);
  assert.ok(moved.removed>0);
  for (const x of [.20,.28,.44]) assert.ok(f.height('floor',x,.32)<.05,'each actual tooth should cut');
  assert.ok(f.height('floor',.36,.32)>.0599,'the absent tooth must leave the ash intact');
  assert.ok(Math.abs(f.volume()-pre)<1e-9);
  const h = f.height('floor',.2,.32);
  const repeat=f.sweep(from,to,.18,sweep);
  assert.ok(repeat.removed<1e-8,'repeating the same rigid path must not excavate it twice');
  assert.ok(Math.abs(f.height('floor',.2,.32)-h)<1e-8);
});

test('a shaped scrape detaches real coating from a raised edge while leaving ground below alone', () => {
  const f=createFlumpf({rail:null,floorHistory:true,receivers:[{
    id:'beam',pitch:.02,minX:.16,minZ:.16,width:16,depth:16,sample:()=>.3,
  }]});
  const map=bakeUnderside(brokenComb());
  for(let j=0;j<16;j++) for(let i=0;i<16;i++) f.depositColumn(.17+i*.02,.17+j*.02,.015*.02**2,.40);
  const start=[.32,.304,.22],end=[.32,.304,.52],before=f.volume();
  const scrape=f.sweep(start,end,map.radius,shoeSweep(map,start,end,0));
  assert.ok(scrape.removed>0);
  assert.ok(f.footprints[0].locate(.20,.32).thickness<.006);
  assert.ok(f.footprints[0].locate(.36,.32).thickness>.012);
  assert.ok(f.parcels.some(p=>p.y>.3));
  for(let i=0;i<900 && f.active();i++) f.advance(1/30);
  assert.ok(f.patchCount('floor')>0);
  assert.ok(Math.abs(f.volume()-before)<1e-7);
});

test('finite endpoints, direction, rotation, empty cells, and vertical press use the sampled underside', () => {
  const map=bakeUnderside(brokenComb()),a=[0,.02,0],b=[0,.02,.5];
  assert.equal(map.values.byteLength,1024);
  const stroke=shoeSweep(map,a,b,0),turn=shoeSweep(map,a,[.5,.02,0],Math.PI/2);
  assert.ok(stroke.height(-.12,.25)<.021 && stroke.height(.04,.25)>.07);
  assert.ok(turn.height(.25,.12)<.021 && turn.height(.25,-.04)>.07);
  assert.equal(stroke.height(-.12,.65),Infinity);
  const press=shoeSweep(map,[0,.30,0],a,0);
  assert.ok(press.height(-.12,0)<.021 && press.height(.04,0)>.07);
});

test('oblique descending sweeps agree with exhaustive ray intervals',()=>{
  const m=bakeUnderside(brokenComb()), a=[-.28,.073,-.19], b=[.39,.037,.24], yaw=.51;
  const sweep=shoeSweep(m,a,b,yaw), c=Math.cos(yaw),s=Math.sin(yaw);
  const du=c*(a[0]-b[0])-s*(a[2]-b[2]),dv=s*(a[0]-b[0])+c*(a[2]-b[2]);
  for (let k=0;k<100;k++) {
    const x=k%10*.075-.32,z=Math.floor(k/10)*.065-.28;
    const u=c*(x-a[0])-s*(z-a[2]),v=s*(x-a[0])+c*(z-a[2]);
    let expected=Infinity;
    for (let j=0;j<m.n;j++) for (let i=0;i<m.n;i++) {
      const q=m.values[j*m.n+i];
      if (q===255) continue;
      const u0=(m.minX+i*m.stepX-u)/du,u1=u0+m.stepX/du;
      const v0=(m.minZ+j*m.stepZ-v)/dv,v1=v0+m.stepZ/dv;
      const first=Math.max(0,Math.min(u0,u1),Math.min(v0,v1));
      const last=Math.min(1,Math.max(u0,u1),Math.max(v0,v1));
      if(last>first) expected=Math.min(expected,a[1]+last*(b[1]-a[1])+m.minY+q*m.unitY);
    }
    const actual=sweep.height(x,z);
    assert.ok(actual===expected || Math.abs(actual-expected)<1e-7);
  }
});

test('a mesh clears a displayed sloped coating and removes mass once lowered into it',()=>{
  const f=createFlumpf({rail:null,floorHistory:true,receivers:[{
    id:'slope',pitch:.02,minX:0,minZ:0,width:8,depth:8,sample:x=>.3+.7*x,
  }]});
  const surface=f.footprints[0];
  for(let j=0;j<8;j++) for(let i=0;i<8;i++) f.depositColumn((i+.5)*.02,(j+.5)*.02,.006*.02**2,.5);
  const x=.1425,z=.0925;
  const box=new Mesh(new BoxGeometry(.004,.01,.004).translate(0,.005,0));
  const map=bakeUnderside(box);
  const press=height=>{
    const point=[x,height,z];
    return f.sweep(point,point,map.radius,shoeSweep(map,point,point,0));
  };
  const display=createSupportPatchSurface();
  const rendered=(dx=0,dz=0)=>{
    display.update(f);
    display.root.updateMatrixWorld(true);
    const ray=new Raycaster(new Vector3(x+dx,1,z+dz),new Vector3(0,-1,0));
    return ray.intersectObject(display.root,true)[0].point.y;
  };
  try {
    const displayed=rendered(),before=f.volume();
    assert.ok(displayed<.407);
    assert.equal(press(.4095).raisedRemoved,0);
    assert.ok(press(displayed-.004).raisedRemoved>0);
    assert.ok(Math.abs(rendered()-(displayed-.004))<1e-6,'the visible cut must reach the tool');
    for (const [dx,dz] of [[0,0],[.001,.001],[-.001,-.001],[.005,0]]) {
      assert.ok(Math.abs(rendered(dx,dz)-surface.contact(x+dx,z+dz,.5).y)<1e-6);
    }
    assert.equal(press(displayed-.002).raisedRemoved,0);
    assert.ok(press(displayed-.004).raisedRemoved<1e-12);
    assert.ok(press(displayed-.005).raisedRemoved>0);
    assert.ok(Math.abs(f.volume()-before)<1e-9);
  } finally {display.dispose();}
});

test('scraping a sloped coating cuts its uphill half before its downhill half',()=>{
  const f=createFlumpf({rail:null,receivers:[{
    id:'slope',pitch:.04,minX:0,minZ:0,width:5,depth:5,sample:x=>.3+.65*x,
  }]});
  const surface=f.footprints[0],cell=surface.neighbors(2,2),volume=.012*surface.area;
  for(let j=0;j<5;j++) for(let i=0;i<5;i++) f.depositColumn((i+.5)*.04,(j+.5)*.04,volume,.8);
  const top=cell.y+.012;
  const shape={radius:.03,minY:top,maxY:top+.03,height:()=>top};
  const position=[cell.x,top,cell.z];
  f.sweep(position,position,shape.radius,shape);
  const m=surface.exposedMark(cell)?.imprint;
  assert.ok(m && m.worked[0]===0 && m.worked[3]===255);
  assert.ok(cell.thickness<.011);
});

test('enabling sampled contact on a plain field preserves a partial-cell imprint on a second pass',()=>{
  const f=createFlumpf({rail:null});
  f.add('floor',.32,.32,.06*.64**2,0);
  const map=bakeUnderside(brokenComb()),a=[.323,.041,.20],b=[.323,.041,.45];
  const sweep=shoeSweep(map,a,b,0);
  f.sweep(a,b,map.radius,sweep);
  assert.ok(f.sweep(a,b,map.radius,sweep).removed<1e-8);
});

test('a two-sided receiving sheet holds ash across triangles with opposite winding', async()=>{
  const {BufferGeometry,DoubleSide,Float32BufferAttribute,FrontSide,MeshBasicMaterial,Box3}=await import('../lib/three.core.js');
  const {receivingSurface}=await import('../experiments/flumpf-kiln-fixture.mjs');
  const sheet=new BufferGeometry();
  sheet.setAttribute('position',new Float32BufferAttribute([0,.3,0, 1,.3,0, 0,.3,1, 1,.3,1],3));
  sheet.setIndex([0,2,1, 1,3,2]);
  const mesh=new Mesh(sheet,new MeshBasicMaterial({side:DoubleSide}));
  mesh.updateMatrixWorld(true);
  const make=()=>receivingSurface(mesh,'sheet',new Box3().setFromObject(mesh),.1,new Map());
  let sheetTop=make();
  assert.ok(Math.abs(sheetTop.sample(.2,.2)-.3)<1e-6);
  assert.ok(Math.abs(sheetTop.sample(.8,.8)-.3)<1e-6,'second visible half must receive ash');
  mesh.material.side=FrontSide;
  sheetTop=make();
  assert.equal(sheetTop.sample(.8,.8),-Infinity);
});

test('each foot pushes ash beside its own cut even when a long crossbar clears the bed',()=>{
  const tool=new Group();
  const bar=new Mesh(new BoxGeometry(1.16,.04,.16));
  bar.position.y=.24;
  tool.add(bar);
  for (const x of [-.18,.18]) {
    const foot=new Mesh(new BoxGeometry(.045,.20,.08));
    foot.position.set(x,.10,0);
    tool.add(foot);
  }
  const map=bakeUnderside(tool);
  for (const yaw of [0,Math.PI/2]) {
    const f=createFlumpf({rail:null,floorHistory:true});
    for(const x of [-.32,.32]) for(const z of [-.32,.32]) f.add('floor',x,z,.06*.64**2,0);
    const local=(x,z)=>[Math.cos(yaw)*x-Math.sin(yaw)*z,Math.sin(yaw)*x+Math.cos(yaw)*z];
    const from=[-.22*Math.sin(yaw),.045,-.22*Math.cos(yaw)],to=[-from[0],.045,-from[2]];
    const before=f.volume();
    const scrape=f.sweep(from,to,map.radius,shoeSweep(map,from,to,yaw));
    assert.ok(scrape.removed>.0001);
    const reach=p=>{
      const [u,v]=local(p.x,p.z);
      return Math.hypot(Math.max(0,Math.abs(Math.abs(u)-.18)-.045/2),Math.max(0,Math.abs(v)-.26));
    };
    const maxReach=Math.max(...f.parcels.map(reach));
    assert.ok(maxReach<=2*f.pitch,'furthest packet starts '+maxReach+' from either swept foot');
    for(let i=0;i<360 && f.active();i++) f.advance(1/60);
    assert.equal(f.active(),false);
    const h=u=>f.height('floor',Math.cos(yaw)*u,-Math.sin(yaw)*u);
    assert.ok(h(-.18)<.055 && h(.18)<.055);
    assert.ok(Math.abs(h(0)-.06)<1e-8 && Math.abs(h(.50)-.06)<1e-8);
    assert.ok(Math.abs(f.volume()-before)<1e-9);
  }
});

test('mixed-material receiver follows the displayed triangle group, including a visible sheet underneath',async()=>{
  const {BufferGeometry,DoubleSide,FrontSide,BackSide,Float32BufferAttribute,MeshBasicMaterial,Box3}=await import('../lib/three.core.js');
  const {receivingSurface}=await import('../experiments/flumpf-kiln-fixture.mjs');
  const g=new BufferGeometry();
  g.setAttribute('position',new Float32BufferAttribute([
    0,.5,0, 1,.5,0, 0,.5,1, 1,.5,1,
    0,.2,0, 1,.2,0, 0,.2,1, 1,.2,1,
  ],3));
  g.setIndex([0,2,1, 1,3,2, 4,6,5, 5,6,7]);
  g.addGroup(0,3,0);g.addGroup(3,3,1);g.addGroup(6,6,2);
  const materials=[FrontSide,DoubleSide,FrontSide].map(side=>new MeshBasicMaterial({side}));
  const mesh=new Mesh(g,materials);mesh.updateMatrixWorld(true);
  for(const side of [DoubleSide,FrontSide,BackSide]) {
    materials[1].side=side;
    const receiver=receivingSurface(mesh,'sheet',new Box3().setFromObject(mesh),.1,new Map());
    for(const [x,z] of [[.2,.2],[.8,.8]]) {
      const ray=new Raycaster(new Vector3(x,1,z),new Vector3(0,-1,0));
      const height=ray.intersectObject(mesh)[0].point.y;
      assert.ok(Math.abs(receiver.sample(x,z)-height)<1e-6,'group '+side+' should expose '+height);
    }
  }
});

test('two fine raised contacts release separate packets over a single coarse floor cell',()=>{
  const f=createFlumpf({rail:null,tileSize:.64,depth:1,receivers:[{
    id:'plate',pitch:.01,minX:0,minZ:0,width:32,depth:32,sample:()=>.3,
  }]});
  for(let i=3;i<29;i++) for(let j=3;j<29;j++) f.depositColumn((i+.5)*.01,(j+.5)*.01,.006*.01**2,.4);
  assert.equal(f.parcels.length,0,'only the scrape may emit during this comparison');
  const start=[.16,.303,.12], end=[.16,.303,.20];
  const sweep={radius:.16,minY:.303,maxY:.35,height:(x,z)=>
    Math.abs(Math.abs(x-.16)-.07)<.013 && z>.11 && z<.21 ? .303 : Infinity};
  const result=f.sweep(start,end,sweep.radius,sweep);
  assert.ok(result.raisedRemoved>0);
  for(const x of [.09,.23]) {
    const share=f.parcels.filter(p=>Math.abs(p.x-x)<.03).reduce((sum,p)=>sum+p.volume,0);
    assert.ok(Math.abs(share/result.raisedRemoved-.5)<.01,'each struck foot releases its own material');
  }
  assert.ok(f.parcels.every(p=>p.y<=.318),'fine raised scrape loft should scale with receiver pitch');
});

test('mesh contact retains local sliding, distinguishes a turn and leaves missing teeth clean',()=>{
  const geometry=bakeUnderside(brokenComb());
  const bed=()=>{
    const field=createFlumpf({rail:null,floorHistory:true});
    field.add('floor',.32,.32,.06*.64**2,0);
    return field;
  };
  const slide=(field,a,b)=>field.sweep(a,b,geometry.radius,shoeSweep(geometry,a,b,0));
  const sample=(field,x,z)=>{
    const h=field.floorHistory.sample(x,z);
    const k=(Math.floor(x/field.pitch*4)%4)+(Math.floor(z/field.pitch*4)%4)*4;
    return [0,1].map(c=>(h?.imprint?.shear?.[2*k+c]??0)*(h?.strength??0));
  };
  const f=bed(),segmented=bed(),p=[.32,.042,.14],q=[.32,.042,.46];
  slide(f,[p[0],.2,p[2]],p);
  assert.deepEqual(sample(f,.2025,.1425),[0,0],'a vertical press has no sliding work');
  slide(f,p,q);
  const [zz,cross]=sample(f,.2025,.3025);
  assert.ok(zz<-.85 && Math.abs(cross)<1e-5,'the foot leaves lengthwise grain');
  assert.deepEqual(sample(f,.3625,.3025),[0,0],'intact missing tooth');
  for(let i=0;i<16;i++)slide(segmented,[p[0],p[1],p[2]+i*.02],[p[0],p[1],p[2]+(i+1)*.02]);
  assert.ok(Math.abs(sample(segmented,.2025,.3025)[0]-zz)<1e-5,'work follows contact distance across event boundaries');
  slide(f,q,[.52,.042,.46]);
  assert.ok(sample(f,.3925,.4625)[0]>.55,'second leg leaves crosswise grain');
  assert.ok(sample(f,.2025,.3025)[0]<-.85,'earlier leg retains its direction');
  f.add('floor',.2025,.3025,.02*f.pitch**2,5);
  assert.ok(Math.abs(sample(f,.2025,.3025)[0])<1e-8,'new ash buries the visible grain');
});

test('brief and partial mesh contact earns only its own rubbing distance',()=>{
  const f=createFlumpf({rail:null,floorHistory:true});
  f.add('floor',.32,.32,.06*.64**2,0);
  const m=bakeUnderside(brokenComb()), a=[.327,.06,.30],b=[.327,.06,.301];
  f.sweep(a,b,m.radius,shoeSweep(m,a,b,0));
  const s=f.floorHistory.sample(.18,.30)?.imprint?.shear;
  assert.ok(s,'a millimetre of sliding is recorded');
  assert.ok(Math.min(...s)<-.035 && Math.min(...s)>-.041,'work is limited by the one-millimetre motion');
  assert.ok(s.some((v,k)=>k%2===0 && v===0),'uncontacted subsamples in the same cell stay clean');
});

test('sliding under a stepped sole survives the same exposure at different drag event rates',()=>{
  const tool=new Group();
  for (const [z,bottom] of [[-.025,0],[.025,.002]]) {
    const foot=new Mesh(new BoxGeometry(.09,.02,.05));
    foot.position.set(0,bottom+.01,z);tool.add(foot);
  }
  const map=bakeUnderside(tool);
  function rubbed(steps){
    const f=createFlumpf({rail:null,floorHistory:true});
    f.add('floor',.32,.32,.06*.64**2,0);
    const dz=.24/steps;
    for(let t=0;t<steps;t++){
      const a=[.32,.055,.20+t*dz], b=[.32,.055,.20+(t+1)*dz];
      f.sweep(a,b,map.radius,shoeSweep(map,a,b,0));
    }
    return f.floorHistory.sample(.3225,.3225).imprint.shear[0];
  }
  assert.ok(Math.abs(rubbed(1)-rubbed(12))<1e-5,'the leading high pad and trailing low pad work the same skin');
});

test('the floor material resolves a curved footprint and the gap between two feet inside a coarse sole texel', () => {
  const tool=new Group();
  const slab=new Mesh(new BoxGeometry(.64,.012,.10));
  slab.position.y=.09;tool.add(slab);
  const radius=.027, gap=.006, z=.297;
  for(const x of [-1,1]){
    const foot=new Mesh(new CylinderGeometry(radius,radius,.04,64));
    foot.position.set(x*(radius+gap/2),.02,0);tool.add(foot);
  }
  const field=createFlumpf({rail:null,floorHistory:true});
  field.add('floor',.32,.32,.06*.64**2,0);
  const map=bakeUnderside(tool),point=[.31,.053,z];
  field.sweep(point,point,map.radius,shoeSweep(map,point,point,0));
  const display=createSupportPatchSurface();
  try {
    display.update(field);
    const mesh=display.root.children.find(m=>m.material.map);
    assert.ok(mesh,'an exposed floor mark must reach the renderer');
    const {data,width}=mesh.material.map.image, texel=.64/width;
    const mask=(x,v)=>data[4*(Math.floor(v/texel)*width+Math.floor(x/texel))+3]/255;
    assert.ok(mask(.31,z)<.05,'the six-millimetre open slot must be clear even where the coarse underside bridges it');
    assert.ok(mask(.30,z)>.95 && mask(.32,z)>.95,'ash under both feet is worked');
    let partial=0, comparisons=0;
    for(let j=0;j<width;j++) for(let i=0;i<width;i++){
      const x=(i+.5)*texel,v=(j+.5)*texel;
      if(Math.abs(x-point[0])>.065 || Math.abs(v-z)>.034)continue;
      const value=mask(x,v);
      if(value>0 && value<1)partial++;
      const distance=Math.hypot(Math.abs(x-point[0])-(gap/2+radius),v-z);
      if(Math.abs(distance-radius) > texel){
        assert.equal(value,distance<radius?1:0,'coverage must follow the two actual round soles');
        comparisons++;
      }
    }
    assert.ok(partial>15 && comparisons>100,'curved boundaries have partial coverage across texels');
    const saved=new Uint8Array(data);
    display.clear();display.update(field);
    const restored=display.root.children.find(m=>m.material.map).material.map.image.data;
    assert.deepEqual(restored,saved,'the same retained mark must reconstruct on revisit');
  } finally {display.dispose();}
});

test('a measured sole edge moves within an unchanged coverage mask', () => {
  const mesh=new Mesh(new BoxGeometry(.06,.05,.08).translate(-.03,.025,0));
  const map=bakeUnderside(mesh), pitch=.02;
  const measure=right=>{
    const point=[right,.04,0];
    return shoeSweep(map,point,point,0).floorSkin(0,0,pitch,.05,null,0,0);
  };
  const a=measure(.00303),b=measure(.00311);
  assert.deepEqual(a.mask,b.mask,'the two positions fall between the same quadrature samples');
  const k=8*3+5;
  const edge=skin=>{
    const endpoints=skin.line?.subarray(4*k,4*k+4);
    assert.ok(endpoints?.length===4,'retain both measured crossings inside this texel');
    assert.ok(Math.abs(endpoints[1]-endpoints[3])>250,'edge traverses the texel');
    return -.01+(5+(endpoints[0]+endpoints[2])/(2*255))*pitch/8;
  };
  assert.ok(Math.abs(edge(a)-.00303)<.00001 && Math.abs(edge(b)-.00311)<.00001);
});

test('a straight press keeps its fine edge and loses it progressively under cover, with no slide',()=>{
  const comb=new Group();
  for(const x of [-.12,-.04,.12])comb.add(new Mesh(new BoxGeometry(.035,.056,.1).translate(x,.028,0)));
  comb.add(new Mesh(new BoxGeometry(.32,.02,.12).translate(0,.065,0)));
  const shoe=bakeUnderside(comb);
  function print(z){
    const field=createFlumpf({rail:null,poreFraction:.25,floorHistory:true});
    fillCrossedBeds(field);
    const high=[.64,.15,z],low=[.64,.047,z];
    const hit=field.sweep(high,low,shoe.radius,shoeSweep(shoe,high,low,0));
    assert.ok(hit.compacted>0 && !hit.packets);
    field.sweep(low,high,shoe.radius,shoeSweep(shoe,low,high,0));
    for(let i=0;i<120 && field.active();i++)field.advance(1/30);
    assert.equal(field.active(),false);
    const floor=createFloorHistoryMaterials({color:0xffffff,roughness:.95},undefined,true,{facetWork:true,track:m=>m});
    try{
      const meshes=new Map();
      floor.update(field,meshes,true);
      const m=floor.get('0,0');
      let imprint;
      m.colorNode.traverse(node=>{
        if(node.isTextureNode && node.value?.format===RGFormat)imprint=node.value;
      });
      assert.ok(imprint,'the scene color needs the exposed print even with zero work');
      const original=imprint.image.data.filter((_,i)=>i%2===0),width=imprint.image.width;
      assert.ok(imprint.image.data.every((v,i)=>i%2===0 || v===0),'a press alone cannot rub a finish');
      const index=original.reduce((best,v,i)=>v>original[best]?i:best,0);
      assert.ok(original[index]>0);
      assert.deepEqual([...m.map.image.data.slice(4*index,4*index+3)],[255,128,128]);
      const x=(index%width+.5)*field.tileSize/width,v=(Math.floor(index/width)+.5)*field.tileSize/width;
      for(const fraction of [.5,0]){
        field.add('floor',x,v,.006*field.pitch**2);
        floor.update(field,meshes,false);
        assert.ok(Math.abs(imprint.image.data[2*index]-original[index]*fraction)<=1);
      }
      return original;
    }finally{floor.clear();}
  }
  const a=print(.0015),b=print(.0035);
  assert.ok(a.some((v,i)=>v!==b[i]),'distinguish a subcell shift with the same coarse depression');
});
