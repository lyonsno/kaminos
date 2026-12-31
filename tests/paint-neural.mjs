// kaminos-test: node
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {cure,deposit,sample} from '../experiments/coating-peel/spray-cure.mjs';

async function panel(){
 const module=new URL('../experiments/coating-peel/blue-panel.mjs',import.meta.url);
 assert.ok(existsSync(module),'Paint has no shared scoreable blue sheet');
 const {bluePanel}=await import(module);
 return bluePanel(cure(deposit(34),'long'));
}

test('lifting, changing the strip and switching material retain the same score and load history',async()=>{
 const p=await panel();
 p.score({points:[[2,2],[5,2]],depth:75});
 assert.equal(sample(p.sheet,[3,2]).material,'Steel');
 p.grab([6,2]);p.pull(.97);p.pull(.78);
 const state=p.snapshot(),pose=p.history();
 assert.equal(state.peak,.97);
 const receipt=p.revision;
 for(const mode of ['local','teacher','hybrid','deformation']){
  p.configure({mode,azimuth:-23,elevation:53});
  assert.equal(p.state.mode,mode);
  assert.deepEqual(p.grip,[6,2]);
  assert.equal(p.revision,receipt);
  assert.deepEqual(p.history(),pose);
  assert.deepEqual(p.snapshot().strokes,state.strokes);
 }
 assert.throws(()=>p.configure({mode:'bogus'}));
 assert.equal(p.state.mode,'deformation');
 p.release();
 assert.equal(p.grip,null);
 assert.equal(p.state.load,.78);
 assert.equal(p.state.peak,.97);
});

test('the fold reaches a flat receiver as extra information only in the second fit',async()=>{
 const {windowAt,neighborhood}=await import('../experiments/coating-peel/blue-panel.mjs');
 const flat=neighborhood(windowAt(0,0),.1,.5),a=neighborhood(windowAt(.78,.89),.1,.5),b=neighborhood(windowAt(.78,.95),.1,.5);
 assert.ok(flat.every(x=>x===0));
 assert.notDeepEqual(a,b);
 const url=new URL('../experiments/coating-peel/paint-networks.json',import.meta.url);
 assert.ok(existsSync(url),'No neural weights for the same blue panel');
 const pair=JSON.parse((await import('node:fs')).readFileSync(url));
 for(const mode of ['local','deformation']){
  const net=pair[mode];
  assert.equal(net.weights[0].length,mode==='local'?28:36);
  assert.equal(net.bias[2].length,6);
  assert.ok(net.lossEnd<net.lossStart);
  assert.ok(net.weights.flat(2).every(Number.isFinite));
 }
 if(pair.trainingScope==='saved-spray-at-0.78'){
  assert.equal(pair.trainCount,8950);
  assert.equal(pair.held.reduce((n,q)=>n+q.count,0),980);
  assert.ok(pair.held.every(q=>q.peak===.78&&q.held));
 }else{
  assert.deepEqual(pair.held.map(q=>q.peak),[.89,.95]);
 }
 assert.ok(pair.held.length>=2&&pair.trainCount>0);
});

test('native Paint fragment networks reproduce both heads from held teacher hits',async()=>{
 const url=new URL('../experiments/coating-peel/blue-networks.mjs',import.meta.url);
 assert.ok(existsSync(url),'The viewer cannot run the neural fits');
 const {networkBody}=await import(url);
 const {withKaminosGpu,evalWgslBatch}=await import('../tools/shader-herder.mjs');
 const pair=JSON.parse((await import('node:fs')).readFileSync(new URL('../experiments/coating-peel/paint-networks.json',import.meta.url)));
 await withKaminosGpu(async ctx=>{
  for(const mode of ['local','deformation']){
   const net=pair[mode];
   const program=networkBody(net,net.weights[0].length);
   for(const {x,y} of net.checks){
    const features=x.map((_,i)=>i%4===0?'let x'+i/4+'=vec4<f32>('+x.slice(i,i+4).join(',')+');':'').join('');
    const value=await evalWgslBatch(ctx,{argTypes:['f32'],returnType:'vec3<f32>',inputs:[[0],[1]],
      body:features+program+'return select(wholeRGB,residualRGB,arg0>0.);'});
    for(const [j,v] of value.flatMap(row=>Array.from(row).slice(0,3)).entries())assert.ok(Math.abs(y[j]-v)<.001,mode+' '+j+' '+v+' vs '+y[j]);
   }
  }
 });
});

test('Compact matches the earlier enamel shader on scoring boundaries and returning faces',async()=>{
 const {blueShader}=await import('../experiments/coating-peel/blue-networks.mjs');
 const {sprayFitShader}=await import('../experiments/coating-peel/spray-fit-material.mjs');
 const {materials}=await import('../experiments/coating-peel/spray-display.mjs');
 const {withKaminosGpu,evalWgslBatch}=await import('../tools/shader-herder.mjs');
 const {readFileSync}=await import('node:fs');
 const {Color}=await import('../lib/three.core.js');
 const load=name=>JSON.parse(readFileSync(new URL('../experiments/coating-peel/'+name+'.json',import.meta.url)));
 const {blue}=load('spray-study-fits');
 const finishes=materials.map((m,i)=>({...m,color:new Color('#'+blue.colors[i]).toArray()}));
 const preamble=blueShader(load('paint-networks'),blue.residual,finishes)+sprayFitShader(blue.residual,finishes);
 await withKaminosGpu(async ctx=>{
   const delta=await evalWgslBatch(ctx,{preamble,argTypes:['f32','f32','f32','f32'],returnType:'vec3<f32>',
     inputs:[[-1,-1,0,1],[-1,1,1,1],[.5,3,2,1],[1.,3,2,-1]],
     body:`let n=vec3<f32>(0.,arg3,0.); let v=vec3<f32>(0.,1.,1.);let g=vec3<f32>(0.,1.,0.);
       let f=vec3<f32>(arg0,arg1,-1.);
       let ours=bluePaint(n,v,g,vec4<f32>(18.,42.,0.,0.),f,vec2<f32>(0.),vec4<f32>(0.),vec4<f32>(0.));
       let compact=sprayFit(n,v,vec2<f32>(18.,42.),arg2,arg0,g);
       return abs(ours-compact);`});
   for(const row of delta)for(const v of row)assert.ok(v<.00001,String(row));
 });
});
