// kaminos-test: node — the TRELLIS page's viewer frames each model by itself.
import test from 'node:test';import assert from 'node:assert/strict';
import {Box3,BoxGeometry,Group,Mesh,Vector3} from '../lib/three.webgpu.js';
import {createSpinFrames,placeInView} from '../models/trellis2/trellis-viewer.js';

test('a model is centred at the same size whatever was shown before it',()=>{
  const content=new Group(),box=(size,x)=>{const g=new Group(),m=new Mesh(new BoxGeometry(size,size,size));m.position.x=x;g.add(m);return g;};
  for(const object of [box(32,5),box(1,0),box(.01,-3)]){
    placeInView(content,object);content.updateMatrixWorld(true);
    assert.equal(content.children.length,1);const seen=new Box3().setFromObject(content);
    assert.ok(Math.abs(seen.getSize(new Vector3()).length()-1.55)<1e-4);assert.ok(seen.getCenter(new Vector3()).length()<1e-4);
  }
});

test('the idle spin draws every display frame, and only now and then while a generation needs the GPU',()=>{
  const events=[],frames=[],timers=[];
  const spin=createSpinFrames({requestFrame:draw=>{events.push('frame');frames.push(draw);},wait:(fn,ms)=>{events.push(['wait',ms]);timers.push(fn);}});
  const draw=()=>{};
  spin.request(draw);assert.deepEqual(events,['frame']);assert.equal(frames[0],draw);
  spin.every(125);spin.request(draw);assert.deepEqual(events,['frame',['wait',125]],'no frame is asked for until the wait ends');
  timers[0]();assert.deepEqual(events,['frame',['wait',125],'frame']);assert.equal(frames[1],draw);
  spin.every(0);spin.request(draw);assert.equal(events.at(-1),'frame');assert.equal(timers.length,1);
  for(const bad of [-1,NaN,'fast'])assert.throws(()=>spin.every(bad),/milliseconds/);
});

test('a drag, a zoom or a new model does not wait out the paced spin',()=>{
  const events=[],timers=[];let next=0;
  const spin=createSpinFrames({requestFrame:draw=>{events.push(['frame',draw]);},wait:(fn,ms)=>{timers.push(fn);events.push(['wait',ms]);return ++next;},cancel:id=>{events.push(['cancel',id]);}});
  const draw=()=>{};
  spin.hurry();assert.deepEqual(events,[],'nothing is waiting');
  spin.every(125);spin.request(draw);spin.hurry();
  assert.deepEqual(events,[['wait',125],['cancel',1],['frame',draw]],'the waiting frame is drawn now, once');
  spin.hurry();assert.equal(events.length,3);
  spin.request(draw);spin.every(0);assert.deepEqual(events.slice(3),[['wait',125],['cancel',2],['frame',draw]],'ending the pacing does not leave a frame waiting');
  spin.every(125);spin.request(draw);spin.drop();assert.deepEqual(events.slice(6),[['wait',125],['cancel',3]],'a disposed viewer draws nothing more');
  spin.request(draw);timers.at(-1)();spin.hurry();assert.deepEqual(events.slice(8),[['wait',125],['frame',draw]],'a frame already asked for is not asked for twice');
});
