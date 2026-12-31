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
 const {windowAt,sheetField,atAddress}=await import('../experiments/coating-peel/blue-panel.mjs');
 const {makeCoupon}=await import('../experiments/coating-peel/spray-display.mjs');
 const p=await panel();
 const neighborhood=(pose,u,v)=>atAddress(sheetField(makeCoupon(p.sheet,{lights:null},pose).top.geometry),u,v);
 const flat=neighborhood(windowAt(0,0),.1,.5),a=neighborhood(windowAt(.78,.89),.1,.5),b=neighborhood(windowAt(.78,.95),.1,.5);
 assert.notDeepEqual(a,flat);
 assert.notDeepEqual(a,b);
 const url=new URL('../experiments/coating-peel/paint-networks.json',import.meta.url);
 assert.ok(existsSync(url),'No neural weights for the same blue panel');
 const pair=JSON.parse((await import('node:fs')).readFileSync(url));
 for(const mode of ['local','deformation']){
  const net=pair[mode];
  assert.equal(net.weights[0].length,mode==='local'?36:100);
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
       let ours=bluePaint(n,v,g,vec4<f32>(18.,42.,0.,0.),f,vec2<f32>(0.),${Array(18).fill('vec4<f32>(0.)').join(',')});
       let compact=sprayFit(n,v,vec2<f32>(18.,42.),arg2,arg0,g);
       return abs(ours-compact);`});
   for(const row of delta)for(const v of row)assert.ok(v<.00001,String(row));
 });
});

test('a distant score changes the material and orientation field seen by an unchanged receiver',async()=>{
 const p=await panel();
 const mod=await import('../experiments/coating-peel/blue-panel.mjs');
 assert.equal(typeof mod.sheetField,'function','only beam displacements reach the network');
 const {makeCoupon}=await import('../experiments/coating-peel/spray-display.mjs');
 const coupon=makeCoupon(p.sheet,{lights:null},p.history());
 const input=()=>mod.atAddress(mod.sheetField(coupon.top.geometry),.125,.5);
 const before=input(),local=sample(p.sheet,[.8,2.6]);
 p.score({depth:135,points:[[5.4,2.4],[6.3,2.7]]});
 coupon.refresh();
 const changed=input();
 assert.equal(changed.length,64);
 assert.deepEqual(local,sample(p.sheet,[.8,2.6]));
 assert.deepEqual(changed.slice(0,8),before.slice(0,8));
 assert.notDeepEqual(changed.slice(27,30),before.slice(27,30));
 assert.ok(changed[31]>before[31],'the exposed steel is visible in the distant region');
 p.cuts([]);coupon.refresh();assert.deepEqual(input(),before);
});

test('both learned responses train two spatial grids and only one sees the remote surface',async()=>{
 const {readFileSync}=await import('node:fs');
 const pair=JSON.parse(readFileSync(new URL('../experiments/coating-peel/paint-networks.json',import.meta.url)));
 assert.equal(pair.atlasDropout,.5,'keep sparse spatial textures from memorizing the samples');
 assert.equal(pair.schema,'kaminos.blue-networks.v3');
 for(const key of ['local','deformation']){
  const fit=pair[key];
  assert.equal(fit.weights[0].length,key==='local'?36:100);
  assert.equal(fit.grids.length,2);
  for(const {width,height,data} of fit.grids){
   assert.equal(data.length,width*height*4);
   assert.ok(data.every(Number.isFinite)&&new Set(data).size>4);
  }
  assert.ok(fit.lossEnd<fit.lossStart);
 }
});

test('freehand scoring extends one stroke without replay and rejects partial replacements',async()=>{
 const p=await panel();
 const initial={depth:100,points:[[.5,.5],[.9,1]]};
 p.score(initial);
 const revision=p.revision;
 assert.throws(()=>p.cuts([{...initial,points:[[4,4]]},{...initial,points:[[8,8]]}]));
 assert.equal(p.revision,revision);
 assert.deepEqual(p.snapshot().strokes,[initial]);
 p.extend([1.5,1.5]);p.extend([2.1,2.1]);
 assert.equal(p.revision,revision+2);
 assert.deepEqual(p.snapshot().strokes,[{depth:100,points:[...initial.points,[1.5,1.5],[2.1,2.1]]}]);
 assert.equal(sample(p.sheet,[1.8,1.8]).material,'Steel');
});

test('the complete Paint stroke round trips without being sent in the HTTP request',async()=>{
 const {writeOwnerExperimentAddress,readOwnerExperimentAddress}=await import('../owner-experiment-entry.mjs');
 const points=Array.from({length:2000},(_,i)=>[Math.sin(i)*.5+1.8,Math.cos(i)+1]);
 const input={id:'paint-neural',inputs:{strokes:[{depth:100,points}]}};
 const url=new URL(writeOwnerExperimentAddress('http://localhost:8480/?workspace=workbench&experiment=paint-neural',input));
 assert.equal(url.searchParams.has('experiment_inputs'),false);
 assert.equal(readOwnerExperimentAddress(url).id,input.id);
 assert.deepEqual(JSON.parse(readOwnerExperimentAddress(url).inputsText),input.inputs);
});

test('a cut on the oblique return reaches the hairline receivers on both unloaded peels',async()=>{
 const {readFileSync}=await import('node:fs');
 const fit=JSON.parse(readFileSync(new URL('../experiments/coating-peel/held-spray-fit.json',import.meta.url)));
 const {sheetField,atAddress}=await import('../experiments/coating-peel/blue-panel.mjs');
 const {makeCoupon}=await import('../experiments/coating-peel/spray-display.mjs');
 const {width,length}=await import('../experiments/coating-peel/spray-cure.mjs');
 const p=await panel();
 for(const peak of [.89,.95]){
  p.configure({load:.78,peak});
  p.cuts(fit.strokes);
  const coupon=makeCoupon(p.sheet,{lights:null},p.history());
  const before=sheetField(coupon.top.geometry);
  p.score({depth:135,points:[[4.4,2.9],[5.3,3.2]]});
  coupon.refresh();
  const after=sheetField(coupon.top.geometry);
  for(const [x,z] of [[1.8,1.2],[1.6,.77],[1.94,1.61]]){
   const a=atAddress(before,x/width,z/length),b=atAddress(after,x/width,z/length);
   assert.notDeepEqual(b,a,'the reflected steel is invisible to this patch at peak '+peak);
   assert.deepEqual(b.slice(0,32),a.slice(0,32));
   assert.ok(b[63]>a[63]);
  }
 }
});

test('running the label generator through a worktree alias enters the command and rejects an existing output',async t=>{
 const {mkdtempSync,symlinkSync,rmSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const {spawnSync}=await import('node:child_process');
 const temp=mkdtempSync(join(tmpdir(),'paint-labels-'));
 t.after(()=>rmSync(temp,{recursive:true,force:true}));
 const alias=join(temp,'labels.mjs');
 symlinkSync(new URL('../tools/blue-labels.mjs',import.meta.url),alias);
 const r=spawnSync(process.execPath,[alias,temp],{encoding:'utf8'});
 assert.equal(r.status,1,'the generator silently exited without generating any labels');
 assert.match(r.stderr,/EEXIST/);
});
