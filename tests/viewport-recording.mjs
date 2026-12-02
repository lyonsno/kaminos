// kaminos-test: node
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkedRecording,createViewportRecording} from '../viewport-recording.mjs';
function fixture(){let listener,clock=0,releases=0,finished=0,disposed=0;const samples=[];const recorder=createViewportRecording({now:()=>clock,makeSink:async()=>({add:(canvas,i)=>samples.push(i),finish:async()=>{finished++;return {blob:new Blob(['movie']),frameCount:samples.length};},dispose(){disposed++;}}),host:{async begin(){return {subscribe(fn){listener=fn;return ()=>{listener=null;};},capture:()=>({canvas:{},receipt:{backend:'webgpu'}}),release(){releases++;}};}}});return {recorder,samples,frame(t){clock=t;listener?.();},stats:()=>({releases,finished,disposed})};}
test('record N presented frames at cadence without freezing the host',async()=>{const f=fixture();const result=f.recorder.start({frames:3,fps:10});await new Promise(setImmediate);f.frame(0);f.frame(20);f.frame(100);f.frame(350);const r=await result;assert.deepEqual(f.samples,[0,1,2]);assert.equal(r.frameCount,3);assert.equal(r.missedIntervals,1);assert.equal(r.sourceElapsedMs,350);assert.equal(f.stats().releases,1);assert.equal(f.recorder.state().status,'complete');});
test('stop retains actual partial frames and cancellation discards with cleanup',async()=>{const f=fixture();let p=f.recorder.start({frames:10,fps:10});await new Promise(setImmediate);await assert.rejects(f.recorder.start({frames:2}),/progress/);f.frame(0);f.frame(100);f.recorder.stop();assert.equal((await p).frameCount,2);assert.equal(f.stats().releases,1);p=f.recorder.start({frames:10,fps:10});await new Promise(setImmediate);f.recorder.cancel();await assert.rejects(p,e=>e.name==='AbortError');assert.equal(f.stats().releases,2);assert.equal(f.stats().disposed,2);});
test('failure after acquisition and cancellation during acquisition restore exactly once',async()=>{let release=0,begin;const rec=createViewportRecording({host:{begin:()=>new Promise(resolve=>{begin=resolve;})},makeSink:async()=>{throw Error('codec unavailable');}});const p=rec.start({frames:1});rec.cancel();begin({release(){release++;},subscribe(){throw Error('must not subscribe');}});await assert.rejects(p,e=>e.name==='AbortError');assert.equal(release,1);const q=rec.start({frames:1});begin({release(){release++;}});await assert.rejects(q,/codec unavailable/);assert.equal(release,2);});
test('invalid settings refuse before changing host and codec errors cannot publish success',async()=>{for(const v of [{frames:0},{frames:1.2},{fps:0},{fps:Infinity},{format:'fake'},{columns:0},{tileWidth:0}])assert.throws(()=>checkedRecording(v));let released=0,frame;const rec=createViewportRecording({host:{begin:async()=>({subscribe(fn){frame=fn;return ()=>{};},capture(){throw Error('fire route changed');},release(){released++;}})},makeSink:async()=>({dispose(){}})});const p=rec.start({frames:1});await new Promise(setImmediate);frame();await assert.rejects(p,/fire route changed/);assert.equal(released,1);});

test('recording profiles validate their own options and filename while still capture refuses them',async()=>{const {checkedRenderOutput,captureStill}=await import('../render-output.mjs');const profile=checkedRenderOutput({kind:'recording',filename:'take.mp4',recording:{frames:12,fps:6,format:'mp4'}});assert.equal(profile.filename,'take.mp4');assert.equal(checkedRecording(profile).frames,12);assert.equal(checkedRecording({...profile,filename:'take.png'}).filename,'take.mp4');assert.throws(()=>checkedRenderOutput({...profile,recording:{frames:0}}));await assert.rejects(captureStill({begin(){throw Error('must not enter');}})(profile),/Use viewport recording/);});

test('a diagnostic clip finishes by elapsed time and preserves the actual frame times', async()=>{
 let listener, stop, elapsed=0;
 const captured=[];
 const recorder=createViewportRecording({
  now:()=>elapsed,
  scheduleStop(callback,ms){assert.equal(ms,8000);stop=callback;return ()=>{stop=null;};},
  host:{async begin({liveViewport}){assert.equal(liveViewport,true);return {
   subscribe(fn){listener=fn;return ()=>{listener=null;};},capture:()=>({canvas:{},receipt:{backend:'webgpu'}}),release(){},
  };}},
  makeSink:async()=>({add(canvas,i,ms){captured.push(ms);},finish(count,timing){
   assert.equal(timing.sourceDurationMs,8000);
   return {blob:new Blob(['movie']),frameCount:count};
  },dispose(){}}),
 });
 const result=recorder.start({frames:192,fps:24},{durationMs:8000,liveViewport:true});
 await new Promise(setImmediate);
 assert.equal(typeof stop,'function');
 listener();
 elapsed=160;listener();
 elapsed=8000;stop();
 const clip=await result;
 assert.deepEqual(captured,[0,160]);
 assert.equal(clip.durationSeconds,8);
 assert.equal(clip.frameCount,2);
 assert.equal(listener,null);
 assert.equal(stop,null);
});
