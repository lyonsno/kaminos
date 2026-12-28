// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {Box3, DoubleSide, BufferGeometry, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial} from '../lib/three.core.js';
import {grateIndex,grateSurface} from '../experiments/flumpf-grate-support.mjs';
import {createGratePour} from '../experiments/flumpf-grate.experiment.mjs';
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
    const coat=f.footprints[0].coatingTriangles();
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

test('a nearly upright wall deflects ash even where it cannot keep a pile',()=>{
  const wall=plate(0,.105,.07,.076);
  for(let i=0;i<wall.length;i+=3)if(wall[i+2]>.071)wall[i+1]=.10;
  const f=field([...plate(0,.105,0,.07),...wall,...plate(0,.105,0,.074,.06)]);
  const x=.055;
  assert.ok(Math.abs(f.column(x,.073).y-.175)<1e-6,'the wall is on the falling path');
  f.emit({x,z:.068,y:.27,volume:dose});
  let seen=false;
  while(f.active()){
    f.advance(.001);
    for(const p of f.parcels){
      if(p.y<.20 && p.y>.11)seen=true;
      if(p.z<=.07)assert.ok(p.y>=top-1e-6,'runoff entered the flat bar');
      else if(p.z<.076)assert.ok(p.y>=.25-(p.z-.07)*25-1e-6,'runoff entered the wall');
    }
  }
  assert.ok(seen);
  assert.ok(!f.footprints[0].occupied().some(c=>c.y<.09),'runoff hit an inaccessible layer');
  assert.ok(stock(f).floor>.9*dose);
});

test('a rising wall blocks the spill instead of pulling it uphill',()=>{
  const wall=plate(0,.105,.07,.076);
  for(let i=0;i<wall.length;i+=3)if(wall[i+2]>.071)wall[i+1]=.35;
  const f=field([...plate(0,.105,0,.07),...wall]);
  f.depositColumn(.055,.068,dose);
  assert.equal(f.active(),false,'an edge against a wall is not an outlet');
  assert.equal(stock(f).held,dose);
});

test('a second spill meets ash that has settled at the end of a ramp',()=>{
  const wall=plate(0,.105,.07,.075);
  for(let i=0;i<wall.length;i+=3)if(wall[i+2]>.071)wall[i+1]=.225;
  const f=field([...plate(0,.105,0,.07),...wall,...plate(0,.105,.075,.16,.225)]);
  const x=.055,z=.068;
  f.emit({x,z,y:.27,volume:dose});settle(f);
  const shelf=f.footprints[0].occupied().find(c=>c.y<.24);
  assert.ok(shelf && shelf.thickness>.001);
  f.emit({x,z,y:.27,volume:dose});
  while(f.active()){
    f.advance(.001);
    for(const p of f.parcels)if(p.z>.075){
      const top=f.column(p.x,p.z).y;
      assert.ok(p.y>=top-1e-7,'packet started inside the existing coat');
    }
  }
  assert.ok(Math.abs(stock(f).held-2*dose)<1e-12);
});


test('a catch tray below the casting keeps both lower and upper metal clear of floor stock',()=>{
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute([
    ...plate(-1.50,-1.26,1.18,1.235,.11),...plate(-1.50,-1.26,1.235,1.24,.01)],3));
  const root=new Mesh(geometry,new MeshBasicMaterial());
  const pour=createGratePour(receivingSurface(root,'control',new Box3().setFromObject(root),pitch,new Map()));
  for(const method of ['faces','layers','layers5','yard']){
    const low=pour(method,0,1.23,1);
    const high=pour(method,0,1.23,40,.12);
    assert.ok(Math.abs(high.bare-low.bare-.12)<1e-6,'support must rise with the grate');
    assert.ok(high.floor>0 && high.upper>0);
    for(const c of high.field.patches('floor'))assert.ok(c.height<.12);
  }
});

test('two close skins on a sloping sheet keep their neighbours in the sampled model',()=>{
  const geometry=new BufferGeometry();
  const upper=plate(-1.50,-1.26,1.11,1.35);
  for(let i=0;i<upper.length;i+=3)upper[i+1]+=(upper[i]+1.38)*.05;
  const lower=[];
  for(let i=0;i<upper.length;i+=9)for(const j of [0,6,3])
    lower.push(upper[i+j],upper[i+j+1]-.00005,upper[i+j+2]);
  geometry.setAttribute('position',new Float32BufferAttribute([...upper,...lower],3));
  const root=new Mesh(geometry,new MeshBasicMaterial({side:DoubleSide}));
  const pour=createGratePour(receivingSurface(root,'control',new Box3().setFromObject(root),pitch,new Map()));
  const trial=pour('layers5',0,1.23,10);
  assert.ok(trial.upper>14.99e-6 && trial.firstSpill===null,'a nearby back face stole the adjoining sample');
});

test('a later lobe covers an earlier one without spending the same space twice',()=>{
  const f=field(plate(0,.21,0,.21));
  for(const x of [.075,.10])f.depositColumn(x,.105,10e-6);
  const surface=f.footprints[0];
  let volume=0;
  for(const c of surface.occupied())for(const [a,b,d] of c.triangles){
    const area=((b.z-a.z)*(d.x-a.x)-(b.x-a.x)*(d.z-a.z))/2;
    const y=(a.y+b.y+d.y)/3;
    if(area>1e-14){
      const h=f.column((a.x+b.x+d.x)/3,(a.z+b.z+d.z)/3).y;
      assert.ok(Math.abs(h-y)<1e-8,'the old coat is still drawn inside the new one');
    }
    volume+=area*(y-top);
  }
  assert.ok(Math.abs(volume-20e-6)<1e-12,'visible volume should equal the two doses');
});

test('a direct landing near the facet slope has a valid route',()=>{
  const ramp=plate(0,.105,0,.105);
  for(let i=0;i<ramp.length;i+=3)ramp[i+1]-=.82*ramp[i+2];
  const f=field(ramp);
  f.depositColumn(.05,.06,dose);
  settle(f);
  const {held,floor}=stock(f);
  assert.ok(Math.abs(held+floor-dose)<1e-12);
});

test('an overlapping skin cuts off a glide before the underside of the lower sheet',()=>{
  const lip=plate(0,.105,0,.07);
  const bevel=plate(0,.105,.07,.085);
  for(let i=0;i<bevel.length;i+=3)if(bevel[i+2]>.08)bevel[i+1]=.18;
  const hook=plate(0,.105,.072,.11,.215);
  const f=field([...lip,...bevel,...hook]);
  f.emit({x:.055,y:.27,z:.068,volume:dose});
  settle(f);
  const caught=f.footprints[0].occupied().filter(c=>Math.abs(c.y-.215)<1e-6).reduce((n,c)=>n+c.volume,0);
  // At the crossing only half the 5.5 mm-radius cone clears the bevel.
  assert.ok(caught>.08e-6 && caught<.10e-6,'the glide skipped a ledge above the end of the bevel');
});

test('a second skin across the lip keeps the upper coat and its spill outside metal',()=>{
  const raised=plate(.023,.09,.063,.07,.252);
  const f=field([...plate(0,.105,0,.07),...raised]);
  f.emit({x:.055,y:.27,z:.054,volume:12*dose});
  let outside=true,release;
  while(f.active()){
    f.advance(.001);
    for(const p of f.parcels){
      if(p.z>.063 && p.z<.07)outside &&= p.y>=.252-1e-7;
      if(p.glide)release=p.glide.target;
    }
  }
  let volume=0;
  for(const c of f.footprints[0].occupied())for(const [a,b,d] of c.triangles){
    const area=((b.z-a.z)*(d.x-a.x)-(b.x-a.x)*(d.z-a.z))/2;
    if(area<1e-14)continue;
    const x=(a.x+b.x+d.x)/3,z=(a.z+b.z+d.z)/3,y=(a.y+b.y+d.y)/3;
    const base=x>.023 && x<.09 && z>.063 ? .252 : .25;
    assert.ok(Math.abs(f.column(x,z).y-y)<1e-7,'metal covers the drawn coat');
    volume+=area*(y-base);
  }
  assert.ok(outside,'a parcel crossed the higher surface');
  assert.ok(release.y>=.252-1e-7,'the air-column offset dropped back through the covered rim');
  assert.ok(Math.abs(volume-stock(f).held)<1e-11,'buried space counted as ash');
});

test('a pile in the slot can spread under both banks when the shelf has headroom',()=>{
  const f=field([...banks,...plate(0,.105,0,.175,.1)]);
  for(let i=0;i<40;i++){
    f.emit({x:.05,z:.073,y:.27,volume:dose});
    settle(f);
  }
  assert.equal(stock(f).floor,0,'open space under the banks was excluded from lower storage');
  assert.ok(f.column(.05,.066,.2).y>.101 && f.column(.05,.086,.2).y>.101);
  assert.equal(f.column(.05,.0845).y,top);
});

test('a return to the flank starts sliding at the contact height',()=>{
  const f=field(plate(0,.105,0,.07));
  f.emit({x:.055,y:.27,z:.054,volume:12*dose});
  settle(f);
  const x=.055,z=.064;
  const y=f.column(x,z).y;
  assert.ok(y>top && y<f.column(x,.054).y-.005);
  f.emit({x,z,y:y+.0005,vy:-1,volume:dose});
  f.advance(.001);
  const p=f.parcels[0];
  assert.ok(p?.glide);
  assert.ok(Math.abs(p.y-y)<1e-7,'recontact jumped back to the crest');
});

test('a second spill reaches the coat on an intervening shelf before passing through it',()=>{
  const lip=plate(0,.105,0,.07);
  const bevel=plate(0,.105,.07,.085);
  for(let i=0;i<bevel.length;i+=3)if(bevel[i+2]>.08)bevel[i+1]=.18;
  const shelf=plate(0,.105,.072,.11,.215);
  const f=field([...lip,...bevel,...shelf]);
  const drop=()=>f.emit({x:.055,y:.27,z:.068,volume:dose});
  drop();settle(f);
  const landed=f.footprints[0].occupied().find(c=>Math.abs(c.y-.215)<1e-7);
  assert.ok(landed && landed.thickness>.004);
  drop();
  let contact;
  while(f.active()){
    f.advance(.001);
    const q=f.parcels[0];
    if(q?.glide && q.glide.cell.y===top)contact=q.glide.target;
  }
  assert.ok(contact && contact.y>=landed.y+landed.thickness,'second transfer ends beneath the occupied shelf');
});

test('a covered rim competes with the exposed outlet on the other side of the pile',()=>{
  const f=field([...plate(0,.15,0,.07),...plate(0,.15,.064,.07,.253)]);
  f.depositColumn(.075,.036,60e-6);
  const spill=f.parcels[0]?.glide?.target;
  assert.ok(spill && spill.z<0,'the opposite rim needs a lower crest');
  assert.ok(Math.abs(f.column(.075,.036).y-(top+.036*.85))<1e-7);
});

test('a load-bearing second skin extends the shoulder over a hidden bevel',()=>{
  const bevel=plate(0,.15,.07,.085);
  for(let i=0;i<bevel.length;i+=3)if(bevel[i+2]>.08)bevel[i+1]=.18;
  for(const shift of [0,.5]){
    const f=field([...plate(0,.15,0,.07),...bevel,...plate(0,.15,.061,.080,.2502)],'faces',shift);
    f.depositColumn(.075,.054,6e-6);
    assert.equal(f.active(),false,'a buried descent cannot cause an early spill');
    assert.ok(f.column(.075,.071).y>.251,'the coat must extend onto the shoulder');
    f.depositColumn(.075,.054,30e-6);
    const spill=f.parcels[0]?.glide?.target;
    assert.ok(spill && spill.via[0].z>.07999,'the slide starts at the exposed edge');
    assert.ok(Math.abs(f.column(.075,.054).y-(.2502+.026*.85))<1e-7);
  }
});
