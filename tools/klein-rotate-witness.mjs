// Turn an object through the page's own image operation, then make ordinary edits in the same page.
//   node tools/klein-rotate-witness.mjs --origin URL --out DIR --chrome PATH --reference-source /api/read?… --plan runs.json
// The plan lists runs in order: {label, transformer:'rotate'|'standard', prompt, seed, size}. All use the reference
// unless a run sets "reference": false. Each run keeps its PNG, provenance and the transformer files it fetched.
// A turn cuts the object out of its background first unless a run sets "removeBackground": false.
// "controls": true makes the run through the Generate panel, as a person would, and saves the finished page beside it.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {launchChrome,sourceIdentity} from '../models/flux2-klein/cdp-harness.mjs';
import {verifyAuthoringServer} from './scene-authoring-witness-identity.mjs';
import {readPngProvenance} from '../src/authoring-image-operation.mjs';
import {KLEIN_ROTATE_FACINGS} from '../src/authoring-image-models.mjs';

const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
// Runs in the page: selects the reference, sets the visible controls and presses Generate.
async function generateWithControls(request,reference){
  const assets=window.kaminosAssets,by=id=>document.getElementById(id);
  const set=(id,value,event='change')=>{const node=by(id);if(node.disabled)throw Error(`${id} is disabled`);node[node.type==='checkbox'?'checked':'value']=value;node.dispatchEvent(new Event(event,{bubbles:true}));};
  await assets.open('generate');
  // The first folder listing clears the selection when it arrives.
  while(assets.read().loading)await new Promise(resolve=>setTimeout(resolve,100));
  if(reference){if(!assets.imageHistory.read().entries.some(e=>e.source===reference.source))assets.select(reference);assets.imageHistory.useReference(reference.source);}
  set('asset-image-transformer',request.transformer);
  if(request.transformer==='standard')set('asset-use-reference',!!reference);
  if(request.transformer==='rotate')set('asset-turn-background',request.removeBackground!==false);
  if(by('asset-prompt').value!==request.prompt)set('asset-prompt',request.prompt,'input');
  set('asset-image-size',String(request.size));set('asset-seed',String(request.seed),'input');
  const before=assets.images.read().results.length;by('asset-text-run').click();
  return new Promise((resolve,reject)=>{const poll=()=>{
    const state=assets.images.read();
    if(state.results.length>before&&!assets.images.busy())resolve(state.results.at(-1));
    else if(!assets.images.busy())reject(Error(`Generate did not finish: ${state.error||by('asset-text-status').textContent}`));
    else setTimeout(poll,250);
  };setTimeout(poll,250);});
}
const DIRECTORY={rotate:'/klein-rotate-weights/dit-rotate',standard:'/klein-weights/dit'};

// previous: the transformer the run before this one left loaded, or null for the first run.
export function validateRotateRun(run,{reference,manifests,previous}){
  const {request,provenance:p,output}=run,directory=DIRECTORY[request.transformer];
  assert.ok(directory,'known transformer');assert.ok(p,'the saved PNG carries its provenance');
  assert.equal(p.transformer,directory,'effective transformer address');
  assert.deepEqual(p.source,manifests[request.transformer].source,'effective transformer source');
  assert.equal(!!p.source.lora,request.transformer==='rotate','the adapter record matches the request');
  assert.equal(!!p.rotation,request.transformer==='rotate','only a turn claims turned views');
  assert.equal(p.prompt,request.prompt);assert.equal(p.seed,request.seed);
  assert.equal(output.width,request.size);assert.equal(output.height,request.size);
  assert.ok(output.distinctRgb>1,'a nonblank image');
  if(request.reference!==false)assert.equal(p.reference?.sha256,reference.sha256,'the supplied image was the reference');
  else assert.equal(p.reference,undefined);
  if(request.transformer==='rotate'){
    const removed=request.removeBackground!==false;
    assert.equal(p.reference.background?.removed,removed,'the background was handled as requested');
    assert.equal(p.rotation.backgroundRemoved,removed,'the turned views say whether the background was removed');
    if(removed)assert.ok(p.reference.background.source&&p.reference.background.sha256,'the turn names the cut-out it read');
  }
  const fetched=Object.values(DIRECTORY).filter(dir=>run.transformerFiles.some(file=>file.startsWith(`${dir}/`)&&/\.bin(\.gz)?$/.test(file)));
  // A swap must read the requested weights and no others; an unchanged transformer must read none.
  assert.deepEqual(fetched,request.transformer===previous?[]:[directory],'weight files read by this run');
}

// What a person sees after turning an object in the panel.
export function validateRotatePanel(run,{input}){
  const {panel,request}=run;
  assert.equal(panel.comparing,true,'input and result are side by side');
  assert.equal(panel.shown,run.entry.source,'the raw grid is shown');
  assert.equal(panel.input,input,'beside the image it was made from');
  assert.ok(panel.label.includes(`Asked for: ${KLEIN_ROTATE_FACINGS.join(', ')} (`),'the label names the four facings asked for');
  assert.equal(panel.label.includes('The background was removed first'),request.removeBackground!==false,'the label says whether the background was removed');
}

async function main(){
  const {values:v}=parseArgs({options:{origin:{type:'string'},out:{type:'string'},chrome:{type:'string'},'reference-source':{type:'string'},plan:{type:'string'}}});
  assert.ok(v.out,'--out is required');const out=path.resolve(v.out);await fs.mkdir(out,{recursive:true});
  const report={schema:'kaminos.klein-rotate-witness.v1',requested:v,startedAt:new Date().toISOString(),phase:'setup',ok:false,runs:[]};
  const write=()=>fs.writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));
  let browser;await write();
  try{
    for(const field of ['origin','chrome','reference-source','plan'])assert.ok(v[field],`--${field} is required`);
    const repo=path.resolve(import.meta.dirname,'..'),plan=JSON.parse(await fs.readFile(v.plan,'utf8'));
    assert.ok(Array.isArray(plan)&&plan.length,'the plan lists runs');report.plan=plan;
    report.source=sourceIdentity(repo);report.executable=await fs.realpath(v.chrome);
    assert.ok(!report.executable.includes('/Google Chrome.app/'),'independent browser required');
    report.phase='server-identity';await write();
    report.serving=await verifyAuthoringServer({origin:v.origin,repoRoot:repo});
    const runtime=await (await fetch(`${v.origin}/api/runtime-config`)).json();
    report.weights={klein:runtime.klein,kleinRotate:runtime.kleinRotate};
    assert.ok(runtime.klein?.mounted&&runtime.kleinRotate?.mounted,`both local packages are mounted: ${runtime.modelAvailability?.kleinRotate?.reason??''}`);
    report.manifests={};
    for(const [name,dir] of Object.entries(DIRECTORY)){
      const bytes=Buffer.from(await (await fetch(`${v.origin}${dir}/manifest.json`)).arrayBuffer());
      report.manifests[name]={sha256:sha256(bytes),source:JSON.parse(bytes).source};
    }
    const response=await fetch(new URL(v['reference-source'],v.origin));assert.ok(response.ok,'the reference exists');
    const original=Buffer.from(await response.arrayBuffer());await fs.writeFile(path.join(out,'reference.png'),original);
    report.reference={source:v['reference-source'],sha256:sha256(original)};
    report.phase='browser';await write();
    browser=await launchChrome(report.executable,['--disable-background-timer-throttling','--disable-renderer-backgrounding'],report);
    await browser.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
    report.url=`${v.origin}/index.html?workspace=authoring`;
    await browser.navigate(report.url,'!!window.kaminosAssets?.images');
    report.phase='gpu-host';await write();
    for(;;){
      report.device=await browser.evaluate(`(async()=>{const host=await window.kaminosAppGpu();if(!host)return null;window.rotateGpuErrors=[];
        host.device.addEventListener('uncapturederror',e=>window.rotateGpuErrors.push(e.error.message));
        const {vendor,architecture,description}=host.adapter.info;return{vendor,architecture,description};})()`);
      if(report.device)break;
      if(report.console.some(line=>line.startsWith('exception:')))throw Error('Page failed while constructing its GPU host');
      await new Promise(resolve=>setTimeout(resolve,1000));
    }
    await browser.evaluate(`(()=>{const real=window.fetch;window.rotateFetches=[];window.fetch=function(input,...rest){
      const url=new URL(typeof input==='string'?input:input.url??input,location.href).pathname;
      if(/^\\/klein(-rotate)?-weights\\//.test(url))window.rotateFetches.push(url);return real.call(this,input,...rest);};})()`);
    let previous=null;
    for(const request of plan){
      const run={request,startedAt:new Date().toISOString()};report.runs.push(run);report.phase=`run:${request.label}`;await write();
      const reference=request.reference===false?null:{kind:'image',name:'Reference',source:v['reference-source']};
      const result=await browser.evaluate(`(async()=>{
        window.rotateFetches.length=0;
        const entry=await ${request.controls?`(${generateWithControls})(${JSON.stringify(request)},${JSON.stringify(reference)})`
          :`window.kaminosAssets.images.run(${JSON.stringify({prompt:request.prompt,seed:request.seed,size:request.size,transformer:request.transformer,removeBackground:request.removeBackground,reference})})`};
        if(!entry?.source)throw Error('No saved image: '+JSON.stringify(window.kaminosAssets.images.read().error));
        const blob=await (await fetch(entry.source)).blob(),bitmap=await createImageBitmap(blob),canvas=new OffscreenCanvas(bitmap.width,bitmap.height),ctx=canvas.getContext('2d');
        ctx.drawImage(bitmap,0,0);const px=ctx.getImageData(0,0,bitmap.width,bitmap.height).data,colors=new Set();for(let i=0;i<px.length;i+=4)colors.add((px[i]<<16)|(px[i+1]<<8)|px[i+2]);
        const data=await new Promise(resolve=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.readAsDataURL(blob);});
        return{entry:{source:entry.source,name:entry.name},data,output:{width:bitmap.width,height:bitmap.height,distinctRgb:colors.size},transformerFiles:[...window.rotateFetches]};})()`);
      const bytes=Buffer.from(result.data,'base64');run.file=`${request.label}.png`;await fs.writeFile(path.join(out,run.file),bytes);
      Object.assign(run,{entry:result.entry,output:{...result.output,sha256:sha256(bytes)},transformerFiles:result.transformerFiles,provenance:readPngProvenance(bytes)});
      if(request.controls){
        run.panel=await browser.evaluate(`(async()=>{const by=id=>document.getElementById(id);by('asset-image-comparison').scrollIntoView({block:'center'});
          await Promise.all(['asset-compare-source','asset-step-source'].map(id=>by(id).getAttribute('src')?by(id).decode():null));
          return{comparing:by('asset-image-comparison').dataset.comparing==='true',input:by('asset-compare-source').getAttribute('src'),shown:by('asset-step-source').getAttribute('src'),label:by('asset-image-view-label').textContent};})()`);
        const shot=await browser.send('Page.captureScreenshot',{format:'png'});await fs.writeFile(path.join(out,`${request.label}-page.png`),Buffer.from(shot.result.data,'base64'));
      }
      await write();validateRotateRun(run,{reference:report.reference,manifests:report.manifests,previous});previous=request.transformer;
      if(request.controls&&request.transformer==='rotate')validateRotatePanel(run,{input:v['reference-source']});
      run.ok=true;
    }
    report.phase='page';await write();
    report.gpuErrors=await browser.evaluate('window.rotateGpuErrors');assert.deepEqual(report.gpuErrors,[]);
    const shot=await browser.send('Page.captureScreenshot',{format:'png'});await fs.writeFile(path.join(out,'app.png'),Buffer.from(shot.result.data,'base64'));
    report.phase='done';report.ok=true;
  }catch(error){report.failurePhase=report.phase;report.error=String(error.stack||error);process.exitCode=1;}
  finally{
    try{if(browser)await browser.close();else if(report.ownedBrowserPid&&!report.browserExit)process.kill(report.ownedBrowserPid,'SIGTERM');}
    catch(error){report.cleanupError=String(error);report.ok=false;process.exitCode=1;}
    report.finishedAt=new Date().toISOString();await write();
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)await main();
