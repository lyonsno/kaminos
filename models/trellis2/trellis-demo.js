import {createTrellisApp} from './trellis-app.js';
import {createTrellisHostedCheckpoints,TRELLIS_HOSTED_WEIGHTS} from './hosted-checkpoints.js';
import {createTrellisViewer} from './trellis-viewer.js';
import {clearU2NetWeights} from '../u2net/u2net-webgpu.js';

const $=id=>document.getElementById(id),asset=name=>new URL(`./assets/${name}`,import.meta.url).href;
const EXAMPLE={glb:'https://huggingface.co/BasinShapers/trellis2-webgpu/resolve/ec90d6ee8e93fd7073242dd86d64550bb37c429d/examples/diving-helmet.glb',caption:'Made with this page from the sample picture. Yours appears here.'};
const SAMPLES=[['diving-helmet.jpg','diving helmet'],['teapot.jpg','teapot']];
// A minimum, not a promise: the largest buffer grows with the object's surface, and the helmet's was 553 MB.
const LARGEST_BUFFER=600e6;
const gigabytes=n=>(n/1e9).toFixed(n>=1e10?1:2)+' GB';
const clock=ms=>{const s=Math.round(ms/1000);return s<60?`${s}s`:`${Math.floor(s/60)}m ${String(s%60).padStart(2,'0')}s`;};
const STAGES=[['Read the image',/^(image-preparation|checkpoint-loading|load-dinov3|dinov3)/],
  ['Find the shape',/^(sparse-structure-sampling|occupancy-decoding)$/],
  ['Refine the shape',/^((low|high)-resolution-shape-sampling|learned-(cascade-support|geometry-decoding))$/],
  ['Paint the surface',/^(shape-conditioned-texture-sampling|shape-guided-material-decoding)$/],
  ['Clean the mesh',/^post-model-(mesh|material)/],['Unwrap and bake',/^post-model-(uv-unwrap|texture-bake|pbr-glb)$/]];

// ?weights= points at another host of the same package, for a mirror or a local copy.
const mirror=new URLSearchParams(location.search).get('weights');
const weightSource=mirror?{...TRELLIS_HOSTED_WEIGHTS,baseUrl:new URL(mirror,location.href).href}:TRELLIS_HOSTED_WEIGHTS;
let viewer=null,app=null,weights=null,image=null,running=null,saved=null,lock=null,stopping=null,onStage=false;
const fail=message=>{$('error').textContent=message;$('error').hidden=!message;};

async function choose(file,name=file.name){
  if(running)return;
  if(!/^image\//.test(file.type)){fail(refusal||'That file is not an image.');return;}
  image={file,name:name.replace(/\.[^.]+$/,'')||'model'};
  if($('input').src)URL.revokeObjectURL($('input').src);
  $('input').src=URL.createObjectURL(file);$('input').hidden=false;$('prompt').hidden=true;fail('');ready();
}
// A GPU that cannot run this stays refused, whatever picture is chosen.
let refusal='';
function refuse(label,message){refusal=message;$('go').textContent=label;fail(message);}
function ready(){if(refusal){fail(refusal);return;}document.body.classList.toggle('working',!!running);$('go').disabled=!weights||!image||!!running;$('go').textContent=running?'Working…':image?'Make it 3D':'Choose an image to start';}

async function describeWeights(){
  const state=await weights.status(),free=await navigator.storage?.estimate?.().then(e=>e.quota-e.usage).catch(()=>null);
  const missing=state.totalBytes-state.cachedBytes;$('clear').hidden=!state.cachedBytes||!!running;
  $('weights').textContent=state.complete?'The model is stored in this browser.'
    // Chrome reports at most 10 GiB free however much there is, so only a smaller number means anything.
    :free!==null&&free<Math.min(missing,10*2**30)?`The first run downloads ${gigabytes(missing)}. This browser only offers ${gigabytes(Math.max(0,free))} of storage, so it will download again each time.`
    :`The first run downloads ${gigabytes(missing)}${state.cachedBytes?` more`:''}. It is kept in this browser, so later runs start at once. The sample picture peaked at about 10 GB of memory.`;
}

function show(glb,name,caption){
  return viewer.showGlb(glb).then(({triangles})=>{
    onStage=true;$('poster').hidden=true;$('caption').textContent=caption??`${triangles.toLocaleString()} triangles`;
    if(!name)return;
    if(saved)URL.revokeObjectURL(saved);saved=URL.createObjectURL(new Blob([glb],{type:'model/gltf-binary'}));
    Object.assign($('save'),{href:saved,download:`${name}.glb`,hidden:false});
  });
}
// A finished model survives a reload: it took a while to make.
const LAST='https://results.kaminos.invalid/trellis2/last';
const keep=(glb,name)=>caches.open('trellis2-results-v1').then(c=>c.put(LAST,new Response(glb,{headers:{'x-name':encodeURIComponent(name)}}))).catch(()=>{});
async function restore(){
  const found=await globalThis.caches?.open('trellis2-results-v1').then(c=>c.match(LAST)).catch(()=>null);if(!found)return false;
  await show(await found.arrayBuffer(),decodeURIComponent(found.headers.get('x-name')??'model'),'Your last model');return true;
}

// The model's coarse grid lives on its GPU; copy it out while it is still current.
function showShape(preview){
  const run=running,size=preview.count*12,read=preview.device.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
  const encoder=preview.device.createCommandEncoder();encoder.copyBufferToBuffer(preview.coordinates.buffer,preview.coordinates.bufferOffset??0,read,0,size);preview.device.queue.submit([encoder.finish()]);
  return read.mapAsync(GPUMapMode.READ).then(()=>{
    if(running!==run||stopping.signal.aborted)return;
    viewer?.showCells(new Int32Array(read.getMappedRange().slice(0)),preview.grid.dimensions[0],preview.spatial.sourceToGltf);
    onStage=true;$('poster').hidden=true;$('caption').textContent='The rough shape. Detail and color come next.';
  }).finally(()=>read.destroy());
}

function trackStages(){
  const rows=STAGES.map(([label])=>{const li=document.createElement('li');li.innerHTML='<span></span><span></span>';li.firstChild.textContent=label;return li;});
  $('stages').replaceChildren(...rows);let at=-1,started=0;
  const tick=()=>{if(at>=0)rows[at].lastChild.textContent=clock(performance.now()-started);};
  const timer=setInterval(tick,500);
  return {enter(phase){
    const next=STAGES.findIndex(([,pattern])=>pattern.test(phase));if(next<=at)return;
    tick();rows.forEach((li,i)=>{li.className=i<next?'done':i===next?'now':'';});at=next;started=performance.now();tick();
  },finish(){tick();clearInterval(timer);rows.forEach(li=>{li.className='done';});},stop(){clearInterval(timer);}};
}
function trackDownload(){
  let from=null,began=0;
  return ({doneBytes,totalBytes})=>{
    if(doneBytes>=totalBytes){$('download').hidden=true;return;}
    $('download').hidden=false;$('download-bar').style.width=`${100*doneBytes/totalBytes}%`;
    if(from===null){from=doneBytes;began=performance.now();}
    const seconds=(performance.now()-began)/1000,rate=(doneBytes-from)/seconds,left=(totalBytes-doneBytes)/rate;
    $('download-text').textContent=`Downloading the model: ${gigabytes(doneBytes)} of ${gigabytes(totalBytes)}${seconds>5&&rate>0?` · about ${left<90?`${Math.ceil(left)} seconds`:`${Math.ceil(left/60)} minutes`} left`:''}`;
  };
}

async function generate(){
  if(running||!image)return;
  const {file,name}=image,stages=trackStages(),download=trackDownload(),began=performance.now();let generated=0;
  fail('');$('clear').hidden=true;$('save').hidden=true;$('progress').hidden=false;$('pause').textContent='Pause';$('pause').disabled=true;$('stop').textContent='Stop';$('stop').disabled=false;$('caption').textContent='';
  // Until the first stage: decoding, and the background model (176 MB on a first visit).
  $('download').hidden=false;$('download-bar').style.width='0';$('download-text').textContent='Getting the picture ready…';
  navigator.storage?.persist?.().catch(()=>{});
  const stop=stopping=new AbortController();
  // The turntable shares the GPU with the run: a few frames a second until it ends.
  viewer?.spinEvery(125);
  running=(async()=>{
    app??=await createTrellisApp({weights});
    lock=await navigator.wakeLock?.request('screen').catch(()=>null);
    return app.generate({image:file,signal:stop.signal,onPreview:showShape,onPhase:event=>{
      if(event.phase==='weight-download')return download(event);
      $('download').hidden=true;$('pause').disabled=stop.signal.aborted;generated||=performance.now();stages.enter(event.phase);}});
  })();ready();
  try{
    const result=await running;stages.finish();await keep(result.glb,name);
    await show(result.glb,name);$('caption').textContent+=` · made in ${clock(performance.now()-generated)}`;
    window.trellisLastResult=result;
  }catch(error){
    stages.stop();$('caption').textContent='';
    if(error.name!=='AbortError'){fail(error.message);console.error(error);}
    // A lost device or an unreleased run cannot be reused; the next run gets a new one.
    if(app?.snapshot().error){await app.destroy().catch(()=>{});app=null;}
  }finally{
    running=null;viewer?.spinEvery(0);lock?.release().catch(()=>{});lock=null;$('progress').hidden=true;$('download').hidden=true;ready();describeWeights().catch(()=>{});
    console.info(`TRELLIS.2 run ended after ${clock(performance.now()-began)}`);
  }
}

$('file').addEventListener('change',e=>{if(e.target.files[0])choose(e.target.files[0]);e.target.value='';});
for(const type of ['dragenter','dragover'])addEventListener(type,e=>{e.preventDefault();$('drop').classList.add('over');});
addEventListener('dragleave',e=>{if(!e.relatedTarget)$('drop').classList.remove('over');});
addEventListener('drop',e=>{e.preventDefault();$('drop').classList.remove('over');const file=e.dataTransfer.files[0];if(file)choose(file);});
addEventListener('paste',e=>{const file=[...e.clipboardData.files][0];if(file)choose(file,'pasted');});
addEventListener('beforeunload',e=>{if(running)e.preventDefault();});
document.addEventListener('visibilitychange',async()=>{if(running&&document.visibilityState==='visible')lock=await navigator.wakeLock?.request('screen').catch(()=>null);});
$('go').addEventListener('click',generate);
$('clear').addEventListener('click',async()=>{$('clear').hidden=$('go').disabled=true;try{await weights.clear();await clearU2NetWeights();await describeWeights();}finally{ready();}});
// A stage that is loading weights can take a while to stop; say so at once.
$('stop').addEventListener('click',()=>{$('stop').textContent='Stopping…';$('stop').disabled=true;$('pause').disabled=true;stopping?.abort(new DOMException('Stopped','AbortError'));});
$('pause').addEventListener('click',async()=>{
  const paused=app.snapshot().control?.pauseRequested;$('pause').disabled=true;
  try{await (paused?app.resume():app.pause());$('pause').textContent=paused?'Pause':'Resume';}catch{/* the run ended first */}
  $('pause').disabled=!!stopping?.signal.aborted;
});
for(const [file,label] of SAMPLES){
  const button=document.createElement('button'),img=new Image();img.src=asset(file);img.alt=label;button.append(img);button.title=label;
  button.addEventListener('click',async()=>{const r=await fetch(img.src);choose(new File([await r.blob()],file,{type:'image/jpeg'}),label.replaceAll(' ','-'));});$('samples').append(button);
}

async function start(){
  const adapter=await navigator.gpu?.requestAdapter({powerPreference:'high-performance'});
  $('poster').onload=()=>{$('poster').hidden=onStage;};$('poster').src=asset('example.jpg');$('caption').textContent=EXAMPLE.caption;
  if(!adapter){refuse('WebGPU is not available','This browser has no WebGPU. Use a current desktop Chrome or Edge.');return;}
  viewer=await createTrellisViewer($('view'));window.trellisViewer=viewer;
  restore().then(async had=>{if(had||running)return;const r=await fetch(EXAMPLE.glb);if(r.ok&&!running&&!saved)await show(await r.arrayBuffer(),null,EXAMPLE.caption);}).catch(()=>{});
  // Say so before an 11 GB download, not after it.
  if(!adapter.features.has('shader-f16')){refuse('This GPU is not supported','TRELLIS.2 needs 16-bit shader support (shader-f16), which this GPU or browser does not offer.');return;}
  if(Math.min(adapter.limits.maxBufferSize,adapter.limits.maxStorageBufferBindingSize)<LARGEST_BUFFER){refuse('This GPU is not supported',`TRELLIS.2 needs GPU buffers of at least ${gigabytes(LARGEST_BUFFER)}; this GPU or browser allows ${gigabytes(Math.min(adapter.limits.maxBufferSize,adapter.limits.maxStorageBufferBindingSize))}.`);return;}
  weights=await createTrellisHostedCheckpoints(weightSource);await describeWeights();ready();
}
start().catch(error=>{refuse('Could not start',error.message);console.error(error);});
