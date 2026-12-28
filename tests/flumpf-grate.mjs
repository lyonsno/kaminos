// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {Box3, BufferGeometry, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial} from '../lib/three.core.js';
import {grateIndex,grateSurface} from '../experiments/flumpf-grate-support.mjs';
import {receivingSurface} from '../experiments/flumpf-kiln-fixture.mjs';
import {existsSync,readFileSync} from 'node:fs';
import {createFlumpf} from '../ash/support-patches.mjs';

const pitch=.035, top=.25, dose=1.5e-6;
function plate(x0,x1,z0,z1,y=top) {
  return [x0,y,z0, x0,y,z1, x1,y,z1, x1,y,z1, x1,y,z0, x0,y,z0];
}

function field(positions,method='faces',offset=0) {
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute(positions,3));
  const root=new Group();
  root.add(new Mesh(geometry,new MeshBasicMaterial()));
  root.updateMatrixWorld(true);
  const bounds=new Box3().setFromObject(root);
  bounds.min.x-=pitch*offset;bounds.min.z-=pitch*offset;
  const receiver=receivingSurface(root,'control',bounds,pitch,new Map());
  receiver.createSurface=(g,p)=>grateSurface(g,grateIndex(g,method),p);
  return createFlumpf({rail:null,depth:4,poreFraction:.25,receivers:[receiver]});
}
const banks=[...plate(0,.105,0,.076),...plate(0,.105,.083,.175)];

test('two banks and a 7 mm gap in a 35 mm cell stay distinct over a lower sheet',()=>{
  for(const shift of [0,.5]){
    const f=field([...banks,...plate(0,.105,0,.175,.1)],'faces',shift);
    const x=.05;
    assert.equal(f.column(x,.074).y,top);
    assert.ok(Math.abs(f.column(x,.079).y-.1)<1e-7,'lower metal must remain exposed in the slot');
    assert.equal(f.column(x,.084).y,top);
    assert.ok(Math.abs(f.column(x,.074,.2).y-.1)<1e-7,'a parcel under the bar sees the shelf');
  }
});

test('the loaded bank cannot change a catch across air',()=>{
  const f=field(banks);
  f.depositColumn(.05,.073,dose);
  assert.equal(f.column(.05,.079).support,'floor');
  assert.equal(f.column(.05,.084).y,top);
  assert.ok(f.column(.05,.073).y>top);
  assert.ok(f.active(),'a full bank must shed');
});

function settle(f){
  while(f.active())f.advance(1/30);
}
function stock(f){
  const surface=f.footprints[0];
  const held=surface.occupied().reduce((v,c)=>v+(c.volume??c.thickness*surface.cellArea(c))+c.closed,0);
  const floor=f.patches('floor').reduce((v,p)=>v+p.volume+p.closed,0);
  return {floor,held};
}

test('overflow crosses a slanted bevel before falling into a slot',()=>{
  const lip=plate(0,.105,0,.07);
  const bevel=plate(0,.105,.07,.085);
  for(let i=0;i<bevel.length;i+=3)if(bevel[i+2]>.08)bevel[i+1]=.18;
  const f=field([...lip,...bevel,...plate(.024,.086,.083,.12,.08)]);
  f.emit({x:.055,y:.27,z:.068,volume:dose});
  let packet;
  while(f.active()){
    f.advance(.005);
    const p=f.parcels[0];
    if(p && p.y<.17){packet=p;break;}
  }
  assert.ok(packet,'the spill should leave the bevel');
  assert.ok(Math.abs(packet.x-.055)<1e-5,'the bevel must not funnel all overflow to one vertex');
  assert.ok(packet.z>=.085-1e-7);
  settle(f);
  assert.ok(f.footprints[0].occupied().some(c=>c.y<.09));
});

test('an intact upper plate spills only at its own edge and covers just its retained volume',()=>{
  const positions=[...plate(0,.21,0,.21),...plate(0,.21,0,.21,.125)];
  for(const method of ['faces','layers','layers5']){
    const f=field(positions,method);
    assert.equal(f.column(.105,.105,.2).y,.125);
    f.emit({x:.105,z:.105,y:.26,volume:dose,closed:.2*dose});
    settle(f);
    assert.ok(Math.abs(stock(f).held-dose*1.2)<1e-13);
    const coat=f.footprints[0].coating();
    let volume=0;
    for(let i=0;i<coat.positions.length;i+=9){
      const [x,y,z,u,v,w,a,b,c]=coat.positions.slice(i,i+9);
      volume+=((w-z)*(a-x)-(u-x)*(c-z))*(y+v+b-3*top)/6;
      const hit=f.column((x+u+a)/3,(z+w+c)/3);
      assert.ok(Math.abs(hit.y-(y+v+b)/3)<1e-8);
    }
    assert.ok(Math.abs(volume-dose)<1e-13);
  }
});

test('a small flat between steep faces cannot send runoff underneath the ramp',()=>{
  function ramp(z0,y0,z1,y1){
    const vertices=plate(0,.105,z0,z1,y0);
    for(let i=0;i<vertices.length;i+=3)if(vertices[i+2]===z1)vertices[i+1]=y1;
    return vertices;
  }
  const f=field([...plate(0,.105,0,.07),...ramp(.07,top,.08,.22),
    ...ramp(.08,.22,.081,.2199),...ramp(.081,.2199,.09,.15),
    ...plate(0,.105,.07,.084,.11)]);
  f.emit({x:.055,y:.27,z:.068,volume:dose});
  settle(f);
  assert.ok(!f.footprints[0].occupied().some(c=>c.y<.14),'a buried sheet caught the spill');
  assert.ok(stock(f).floor>dose*.9);
});

test('Workbench grate selection replays equal doses with independent stock',async()=>{
  const url=new URL('../experiments/flumpf-grate.experiment.json',import.meta.url);
  assert.ok(existsSync(url),'no selectable grate comparison');
  const {id}=JSON.parse(readFileSync(url));
  const {createGratePour}=await import('../experiments/'+id+'.experiment.mjs');
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute(plate(-1.48,-1.28,1.13,1.33),3));
  const root=new Mesh(geometry,new MeshBasicMaterial());
  const rec=receivingSurface(root,'control',new Box3().setFromObject(root),pitch,new Map());
  const pour=createGratePour(rec);
  const first=pour('faces',0,1.23,1);
  assert.ok(Math.abs(first.upper-dose)<1e-14);
  root.position.y=.04;root.updateMatrixWorld(true);
  const full=pour('faces',0,1.23,40);
  assert.ok(Math.abs(full.upper-40*dose)<1e-14);
  assert.equal(pour('faces',.5,1.23,40).height,full.height);
  assert.equal(pour('faces',0,1.23,1).height,first.height);
  assert.throws(()=>pour('other',0,1.23,1));
});

test('the same two loads on separate banks stay independent of lookup phase and order',()=>{
  const x=.05,left=.063,right=.096;
  function sequence(shift,preload) {
    const f=field(banks,'faces',shift);
    function load(z){
      f.emit({x,z,y:.27,volume:dose,closed:.2*dose});settle(f);
    }
    for(let i=0;i<preload;i++)load(left);
    for(let i=0;i<10;i++)load(right);
    assert.equal(f.column(x,.08).support,'floor');
    const {held,floor}=stock(f);
    assert.ok(Math.abs(held+floor-(10+preload)*dose*1.2)<1e-12);
    const y=f.column(x,right).y;
    f.emit({x,z:right,y:y+.009,vy:-1,volume:dose});
    f.advance(.01);
    assert.ok(f.parcels.every(p=>p.glide),'arriving packet passed through its coat');
    return {y,held,floor};
  }
  const full=sequence(0,40);
  assert.ok(full.floor>0 && full.held>0);
  assert.equal(full.y,sequence(0,0).y);
  assert.deepEqual(sequence(.5,40),full);
});
