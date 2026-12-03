// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import experiment from '../experiments/hill-connected-headland.experiment.mjs';

test('the history plays measured poses, pauses, seeks and stops on a reach switch',async t=>{
 let clock,worker;
 const saved=globalThis.Worker;
 globalThis.Worker=class {constructor(){worker=this;}postMessage(){}terminate(){}};
 t.after(()=>{if(saved)globalThis.Worker=saved;else delete globalThis.Worker;});
 const session={attach(){},setView(){},redraw(){},readView(){},dispose(){},onFrame(f){clock=f;return ()=>{clock=null;};}};
 const app=await experiment.create({host:{scene:{open:()=>session}}});t.after(()=>app.dispose());
 const ops=app.operations;
 assert.equal(typeof ops.play,'function','loaded history must provide playback');
 function send(event){worker.onmessage({data:{event}});}
 const heights=[0,0,0,0];
 send({kind:'formation',ground:{n:2,dx:1,dz:1,x0:0,z0:0},heights});
 send({kind:'cut',pulse:1,scar:[0,0,0,0],heights,poses:[['rock',0,0,0,0,0,0,1]],shapes:[{id:'rock',vertices:[0,0,0,0,1,0,1,0,0]}],motion:[[.12,[0,1,0,0,0,0,1]],[.24,[0,2,0,0,0,0,1]]]});
 send({kind:'deposit',pulse:1,heights,poses:[['rock',0,2,0,0,0,0,1]],fines:{stored:0}});
 worker.onmessage({data:{done:true,source:'recorded test'}});
 ops.seek(1);ops.play();clock({deltaSeconds:.13});assert.ok(ops.read().fallSeconds>=.12);
 ops.pause();let s=ops.read();clock({deltaSeconds:.1});assert.deepEqual(ops.read(),s);
 ops.seek(2);assert.equal(ops.read().fallSeconds,0);ops.play();assert.equal(ops.read().frame,0);
 ops.setReach('short');assert.equal(ops.read().playing,false);assert.equal(ops.read().available,0);
});
