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
 const {directional}=JSON.parse((await import('node:fs')).readFileSync(new URL('../experiments/coating-peel/directional-network.json',import.meta.url)));
 pair.directional=directional;
 await withKaminosGpu(async ctx=>{
  for(const mode of ['local','deformation','directional']){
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
 const {writeOwnerExperimentAddress,readOwnerExperimentAddress}=await import('../src/owner-experiment-entry.mjs');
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

test('directional material keeps a live grip and reopens on the same scored bend',async()=>{
 const p=await panel();
 p.score({points:[[2,2],[5,2]],depth:75});
 p.grab([6,2]);p.pull(.95);p.pull(.78);
 const rev=p.revision;
 p.configure({mode:'directional',elevation:48});
 const {bluePanel}=await import('../experiments/coating-peel/blue-panel.mjs');
 const next=bluePanel(cure(deposit(34),'long'),p.snapshot());
 assert.equal(next.state.mode,'directional');
 assert.deepEqual(next.snapshot(),p.snapshot());
 assert.deepEqual(next.sheet.cut,p.sheet.cut);
 p.configure({mode:'deformation'});
 assert.equal(p.revision,rev);
 assert.deepEqual(p.grip,[6,2]);
});

test('directional patches distinguish two cuts in the same quadrant and follow the eye',async()=>{
 const m=await import('../experiments/coating-peel/blue-panel.mjs');
 assert.ok(m.patchField && m.directionalInputs,'Paint only reports mean steel over an entire quadrant');
 const {makeCoupon}=await import('../experiments/coating-peel/spray-display.mjs');
 const {width,length}=await import('../experiments/coating-peel/spray-cure.mjs');
 const p=await panel(),coupon=makeCoupon(p.sheet,{lights:null},p.history());
 const top=coupon.top.geometry;
 const input=([x,z])=>{
  const field=m.patchField(top,m.sheetField(top));
  return m.directionalInputs(field,[1/width,1/length],[0,1,0],[-x,1,-z],[1,0,0]);
 };
 const diagonal=[.8,.6],other=[.6,.8],steel=xs=>xs.filter((x,i)=>i%8===3);
 const baseline=input(diagonal);
 assert.equal(baseline.length,64);
 assert.equal(Math.max(...steel(baseline)),0);
 // Four 0.6 mm steps at 3:4 or 4:3 from the same point, both in +U,+V.
 const cut=([x,z])=>{p.cuts([{points:[[1+2.4*x,1+2.4*z]],depth:135}]);coupon.refresh();};
 cut(other);assert.deepEqual(input(diagonal),baseline);
 assert.ok(steel(input(other))[3]>.5);
 cut(diagonal);assert.ok(steel(input(diagonal))[3]>.5);
 assert.equal(steel(input(other))[3],0);
 assert.ok(input([0,0]).every(x=>x===0));
});

test('directional training holds out the loop and both histories across the strip transition',async()=>{
 const file=new URL('../experiments/coating-peel/directional-network.json',import.meta.url);
 assert.ok(existsSync(file),'No trained directional response in Paint');
 const net=JSON.parse((await import('node:fs')).readFileSync(file));
 assert.equal(net.directional.weights[0].length,164);
 assert.ok(net.directional.lossEnd<net.directional.lossStart);
 assert.deepEqual(net.held.map(q=>[q.cut,q.load,q.peak]),[['loop',.78,.89],['loop',.78,.95]]);
 assert.equal(net.trainCount,net.training.reduce((n,q)=>n+q.rows,0));
 const curved=net.training.filter(q=>q.cut.startsWith('scuff-'));
 assert.ok(curved.length>0,'The only scores in training are deep straight crossings');
 assert.ok(curved.every(q=>q.strokes.every(s=>s.depth<=36&&s.points.length>=3)));
 // The camera strip alone can land entirely on intact enamel. Require
 // training examples where a tilted score actually receives the far return.
 for(const q of curved){
  assert.ok(q.returns?.length===net.transition.length,'Missing second-light evidence on '+q.cut);
  assert.equal(q.returns.reduce((n,b)=>n+b.rows,0),q.transitionRows);
  for(const [i,b] of q.returns.entries()){
   assert.deepEqual(b.angles,net.transition[i]);
   assert.ok(0<=b.lit&&b.lit<=b.tilted&&b.tilted<=b.rows);
  }
 }
 for(const peak of [.86,.92,.98]){
  for(const lamp of [41,44,47,49]){
   const group=curved.filter(q=>q.peak===peak).flatMap(q=>q.returns)
    .filter(b=>b.angles[0]===18&&b.angles[1]===lamp);
   assert.ok(group.filter(b=>b.lit>0).length>=2,'No varied receiving grooves at '+peak+' / '+lamp);
  }
 }
 for(const q of net.training){
  assert.ok(!q.held && q.cut!=='loop' && ![.89,.95].includes(q.peak));
  assert.ok(q.transitionRows>0);
 }
 for(const q of net.held){
  assert.deepEqual(q.directional.bands.corrected.map(b=>b.angles),[[18,42],[18,45],[18,48]]);
  assert.ok(q.directional.bands.corrected.every(b=>b.contrast.length===161&&b.contrast.every(Number.isFinite)));
 }
});

test('directional shader agrees with training on the scored bend including edge falloff',async()=>{
 const {directionalBody}=await import('../experiments/coating-peel/blue-networks.mjs');
 assert.ok(directionalBody,'no directional inputs in the live shader');
 const {withKaminosGpu}=await import('../tools/shader-herder.mjs');
 const {recipe}=await import('../experiments/coating-peel/spray-cure.mjs');
 const {sheetField,patchField,directionalInputs}=await import('../experiments/coating-peel/blue-panel.mjs');
 const {makeCoupon}=await import('../experiments/coating-peel/spray-display.mjs');
 const {DataUtils}=await import('../lib/three.webgpu.js');
 const p=await panel();
 p.score({points:[[2.8,1.6],[4.6,3.1]],depth:95});
 const top=makeCoupon(p.sheet,{lights:null},p.history()).top.geometry;
 const map=patchField(top,sheetField(top));
 const packed=Uint16Array.from(map,DataUtils.toHalfFloat);
 // Compare kernel math separately from storage precision.
 const field=Float32Array.from(packed,DataUtils.fromHalfFloat);
 const points=[[.28,.22],[.46,.56],[1,.92],[.5,.17]];
 const eye=[-.8,.3,-.45],light=[.6,.8,0];
 const expected=points.flatMap(uv=>directionalInputs(field,uv,[0,1,0],eye,light));
 await withKaminosGpu(async({device,GPUTextureUsage,GPUBufferUsage,GPUMapMode})=>{
  const size=[recipe.nx,recipe.nz*2];
  const tex=device.createTexture({size,format:'rgba16float',usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING});
  device.queue.writeTexture({texture:tex},packed,{bytesPerRow:size[0]*8},size);
  const bytes=4*expected.length;
  const result=device.createBuffer({size:bytes,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
  const output=device.createBuffer({size:bytes,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
  const module=device.createShaderModule({code:`
    @group(0) @binding(0) var patchMap:texture_2d<f32>;
    @group(0) @binding(1) var patchSampler:sampler;
    @group(0) @binding(2) var<storage,read_write> result:array<vec4<f32>>;
    @compute @workgroup_size(1) fn run(@builtin(global_invocation_id) id:vec3u) {
      let address=array<vec2f,4>(${points.map(a=>'vec2f('+a+')').join(',')})[id.x];
      let shade=vec3f(0.,1.,0.);let v=normalize(vec3f(${eye}));let center=vec3f(${light});
      ${directionalBody}
      for(var j=0u;j<16u;j++){result[id.x*16u+j]=probes[j];}
    }`});
  const pipe=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'run'}});
  const entries=[tex.createView(),device.createSampler({minFilter:'linear',magFilter:'linear'}),{buffer:result}];
  const group=device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:entries.map((resource,binding)=>({binding,resource}))});
  const enc=device.createCommandEncoder(),pass=enc.beginComputePass();
  pass.setPipeline(pipe);pass.setBindGroup(0,group);pass.dispatchWorkgroups(points.length);pass.end();
  enc.copyBufferToBuffer(result,0,output,0,bytes);device.queue.submit([enc.finish()]);
  await output.mapAsync(GPUMapMode.READ);
  const values=new Float32Array(output.getMappedRange());
  expected.forEach((v,i)=>assert.ok(Math.abs(values[i]-v)<.015,i+' GPU '+values[i]+' training '+v));
  output.unmap();
 });
});

test('Paint rejects an incomplete or extra directional feature plane before creating textures',async()=>{
 const {blueLive}=await import('../experiments/coating-peel/blue-live.mjs');
 const {readFileSync}=await import('node:fs');
 const load=name=>JSON.parse(readFileSync(new URL('../experiments/coating-peel/'+name+'.json',import.meta.url)));
 const pair=load('paint-networks'),{directional}=load('directional-network'),{blue}=load('spray-study-fits');
 for(const grids of [undefined,[],directional.grids.slice(1),[...directional.grids,directional.grids[0]],[null,directional.grids[1]]]){
   assert.throws(()=>blueLive(null,{...pair,directional:{...directional,grids}},blue),/Mismatched blue Paint grids/);
 }
});
