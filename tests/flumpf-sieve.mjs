// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {PerspectiveCamera,Raycaster,Vector3} from '../lib/three.core.js';

const path=new URL('../experiments/flumpf-sieve.experiment.json',import.meta.url);
async function experiment(){
  assert.ok(existsSync(path),'Workbench has no selectable Flumpf sieve');
  const {id}=JSON.parse(readFileSync(path));
  assert.equal(id,'flumpf-sieve');
  return import('../experiments/'+id+'.experiment.mjs');
}

test('the metal stops the shower and the slots alone leave six letters on the tray',async()=>{
  const {createSieve}=await experiment();
  const sieve=createSieve(),{field,plate}=sieve;
  assert.equal(field.volume(),0);
  sieve.pour();
  sieve.step();
  assert.ok(field.parcels.length>0 && field.parcels.every(p=>p.y>sieve.height));
  assert.equal(field.patchCount('floor'),0);
  let airborneBelow=false;
  while(sieve.active()){
    sieve.step();
    if(field.parcels.some(p=>p.y<sieve.height && p.y>0))airborneBelow=true;
  }
  assert.ok(airborneBelow);
  const caught=field.footprints[0].occupied().reduce((v,c)=>v+field.footprints[0].cellArea(c)*c.thickness,0);
  const floor=field.patches('floor').reduce((v,c)=>v+c.volume,0);
  assert.ok(caught>0 && floor>0);
  assert.ok(Math.abs(floor+caught-sieve.emitted())<1e-10);
  plate.updateMatrixWorld(true);
  const ray=new Raycaster(new Vector3(),new Vector3(0,-1,0));
  const pattern=[];
  for(let j=0;j<sieve.rows;j++){
    let line='';
    for(let i=0;i<sieve.columns;i++){
      const x=(i+.5-sieve.columns/2)*sieve.pitch,z=(j+.5-sieve.rows/2)*sieve.pitch;
      ray.ray.origin.set(x,2,z);
      const blocked=ray.intersectObject(plate).length>0;
      const wet=field.height('floor',x,z)>0;
      assert.equal(wet,!blocked,'optical opening and deposited matter disagree at '+i+','+j);
      line+=wet?'#':'.';
    }
    pattern.push(line);
  }
  assert.equal(pattern[0],'#######..##.......##...##..##.....##..######...#######');
  assert.equal(pattern.at(-1),'##.......#######...#####...##.....##..##.......##.....');
  const before=sieve.emitted();
  sieve.pour();
  while(sieve.active())sieve.step();
  assert.ok(Math.abs(field.volume()-2*before)<1e-10);
  sieve.dispose();
});

test('cutaway and pause preserve ash on the stencil, then reset starts a clean pour',async()=>{
  const {default:definition}=await experiment();
  let frame,fixture,view,closed=false;
  const session={async attach(object){fixture=object;return {id:'sieve'};},setView(v){view=v;},readView(){return view;},redraw(){},
    onFrame(fn){frame=fn;},async dispose(){closed=true;}};
  const app=await definition.create({host:{scene:{open:async()=>session,ground:()=>({height:0})}},inputs:{},record(){}});
  try {
    // Fit both Fs and all four corners in a square Workbench viewport.
    const camera=new PerspectiveCamera(40,1,.01,100);
    camera.position.fromArray(view.position);
    camera.lookAt(...view.target);
    camera.updateMatrixWorld();
    for (const x of [-1.52,1.52])for(const y of [0,.42])for(const z of [-.47,.47]){
      const corner=new Vector3(x,y,z).project(camera);
      assert.ok(Math.max(Math.abs(corner.x),Math.abs(corner.y))<1,'cropped tray or plate');
    }
    const tick=()=>frame({deltaSeconds:.1});
    tick();
    app.operations.setPaused(true);
    const a=app.read();
    tick();
    assert.ok(a.airborne>0);
    assert.equal(app.read().volume,a.volume);
    app.operations.setPaused(false);
    while(app.read().active)tick();
    const b=app.read();
    assert.ok(b.floorPatches>0 && b.caughtPatches>0 && !b.showPlate);
    const count=()=>{let n=0;fixture.traverseVisible(o=>{if(o.isMesh)n++;});return n;};
    const visible=count();
    app.operations.setPlate(true);
    assert.ok(count()>visible);
    assert.equal(app.read().volume,b.volume);
    app.operations.reset();
    assert.equal(app.read().volume,0);
    assert.ok(app.read().active && app.read().showPlate);
  }finally{await app.dispose();}
  assert.ok(closed);
});

test('a partial shower has no repeating diagonal rows before touching the stencil',async()=>{
  const {createSieve}=await experiment();
  const sieve=createSieve(),{field}=sieve;
  try {
    sieve.pour();
    for(let i=0;i<6;i++)sieve.step();
    const nx=sieve.columns*3,nz=sieve.rows*3;
    const points=field.parcels.map(p=>[Math.floor(p.x/field.pitch),Math.floor(p.z/field.pitch)]);
    assert.equal(points.length,216);
    // A repeated step in the release order creates almost perfect copies
    // shifted across the sheet. Compare all translations, even across a wrap.
    const count=new Uint16Array(nx*nz);
    for(const [x,z] of points)for(const [a,b] of points){
      if(x!==a || z!==b)count[(x-a+nx)%nx+nx*((z-b+nz)%nz)]++;
    }
    assert.ok(Math.max(...count)<points.length/2,'most of the shower repeats at one offset');
  }finally{sieve.dispose();}
});
