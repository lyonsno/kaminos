import {randomUUID} from 'node:crypto';
import {appendFile,mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

// The browser timers and wire observer do not go through the app command queue.
function install({key,lane,sessionId,cadenceMs}){
  const rows=[];
  let sequence=0;
  const record=value=>rows.push({sequence:++sequence,t:performance.now(),timeOrigin:performance.timeOrigin,...value});
  const readPage=()=>{
    const worker=globalThis.kaminosSceneWorker.read().worker;
    const image=globalThis.kaminosAssets.images.read();
    const frame=worker.lastFrame, receipt=frame?.output;
    record({kind:'page-tick',sessionId:worker.transport?.sessionId??frame?.sessionId,
      epoch:worker.transport?.epoch,visibility:document.visibilityState,phase:worker.phase,error:worker.error,
      frameRequests:worker.frameRequests,frameCompletions:worker.frameCompletions,pendingFrame:worker.pendingFrame,
      lastFrame:frame?{requestId:frame.requestId,simStepCount:receipt?.result?.simStepCount}:null,
      image:{requestId:image.request?.id,model:image.request?.model,stage:image.stage,status:image.status,
        percent:image.percent,progress:image.progress}});
  };
  const tick=()=>{
    try{if(lane==='worker')record({kind:'worker-tick'});else readPage();}
    catch(error){record({kind:'probe-error',message:String(error?.message??error)});}
  };
  const receive=({data})=>{
    if(data?.schema!=='kaminos.scene-worker.request.v0'||data.sessionId!==sessionId||data.kind!=='request')return;
    if(!['frame','image.generate'].includes(data.operation))return;
    const {now,timeOrigin}=data.payload??{};
    record({kind:'request',sessionId,requestId:data.requestId,epoch:data.epoch,operation:data.operation,
      ...(data.operation==='frame'?{pageClock:{now,timeOrigin}}:{model:data.payload?.model})});
  };
  const postDescriptor=Object.getOwnPropertyDescriptor(globalThis,'postMessage');
  const originalPost=globalThis.postMessage;
  const observedPost=function(...args){
    const sent=Reflect.apply(originalPost,this,args);
    try{
      const data=args[0],r=data?.output;
      if(data?.sessionId===sessionId&&data.kind==='result'&&data.ok&&
         r?.schema==='kaminos.webgpu-foreground-opportunity-receipt.v0'){
        record({kind:'frame-reply',sessionId,requestId:data.requestId,epoch:data.epoch,status:r.status,
          requestedAtMs:r.requestedAtMs,startedAtMs:r.startedAtMs,settledAtMs:r.settledAtMs,
          simStepCount:r.result?.simStepCount,authority:r.authority,submissions:r.submissions});
      }
    }catch(error){record({kind:'probe-error',message:String(error?.message??error)});}
    return sent;
  };
  const resources=entries=>{
    for(const e of entries){
      const url=new URL(e.name);
      if(e.initiatorType!=='fetch'||!/\/te\/[^/]+\.bin(?:\.gz)?$/.test(url.pathname))continue;
      record({kind:'weight-transfer',url:url.origin+url.pathname,requestStart:e.requestStart,
        responseStart:e.responseStart,responseEnd:e.responseEnd,responseStatus:e.responseStatus,
        transferSize:e.transferSize,encodedBodySize:e.encodedBodySize});
    }
  };
  let observer;
  if(lane==='worker'){
    observer=new PerformanceObserver(list=>resources(list.getEntries()));
    observer.observe({type:'resource'});
    globalThis.addEventListener('message',receive);
    globalThis.postMessage=observedPost;
  }
  const timer=setInterval(tick,cadenceMs);
  tick();
  globalThis[key]={
    pull(stop){
      if(stop){
        clearInterval(timer);
        if(lane==='worker'){
          globalThis.removeEventListener('message',receive);
          if(globalThis.postMessage!==observedPost)record({kind:'probe-error',message:'Worker reply observer was replaced during capture'});
          else if(postDescriptor)Object.defineProperty(globalThis,'postMessage',postDescriptor);
          else delete globalThis.postMessage;
          resources(observer.takeRecords());
          observer.disconnect();
        }
        tick();
        delete globalThis[key];
      }
      return rows.splice(0);
    },
  };
}

const sameEpoch=(a,b)=>['scene','load','device'].every(key=>Number.isSafeInteger(a?.[key])&&a[key]===b?.[key]);
const clock=row=>Number.isFinite(row?.timeOrigin)&&Number.isFinite(row?.t)?row.timeOrigin+row.t:NaN;
export function summarizeSceneWorkerColdTrace({page,worker,sessionId,modelRunId,priorModelRunId,weightRoot}){
  const requests=worker.filter(row=>row.kind==='request'&&row.sessionId===sessionId);
  const generation=requests.filter(row=>row.operation==='image.generate');
  const command=generation.length===1?generation[0]:null;
  const started=clock(command);
  const cold=page.filter(row=>row.kind==='page-tick'&&row.sessionId===sessionId&&
    row.image?.requestId===modelRunId&&row.image?.model==='flux2'&&row.image.stage==='Loading weights'&&
    row.image.progress?.endsWith(' (text-encoder)')&&
    sameEpoch(row.epoch,command?.epoch)&&clock(row)>=started);
  const from=clock(cold[0]),to=clock(cold.at(-1));
  const transfers=worker.filter(r=>r.kind==='weight-transfer'&&Number.isFinite(r.timeOrigin)&&
    r.timeOrigin+r.responseStart>=started&&r.timeOrigin+r.responseStart<to&&r.timeOrigin+r.responseEnd>from);
  const prefix=weightRoot?weightRoot.replace(/\/$/,'')+'/te/':null;
  const local=transfers.filter(r=>prefix&&r.url.startsWith(prefix));
  const transferred=local.filter(r=>r.responseStatus>=200&&r.responseStatus<300&&r.transferSize>0&&r.encodedBodySize>0);
  const frames=new Map(requests.filter(row=>row.operation==='frame').map(row=>[row.requestId,row]));
  const submitted=new Set(),inTransfer=new Set();
  for(const r of worker){
    if(r.kind!=='frame-reply'||r.sessionId!==sessionId)continue;
    const received=frames.get(r.requestId);
    if(!sameEpoch(command?.epoch,r.epoch)||!sameEpoch(r.epoch,received?.epoch)||
       !(clock(received)>=started&&clock(received)<=to&&clock(r)>=clock(received)))continue;
    if([r.requestedAtMs,r.startedAtMs,r.settledAtMs].every(Number.isFinite)&&
       r.requestedAtMs<=r.startedAtMs&&r.startedAtMs<=r.settledAtMs){
      for(const s of r.submissions??[]){
        if(s.submissionStatus!=='queue-submit-returned')continue;
        submitted.add(r.requestId);
        const t=r.timeOrigin+s.returnedAtMs;
        if(Number.isFinite(t)&&transferred.some(w=>w.timeOrigin+w.responseStart<=t&&t<=w.timeOrigin+w.responseEnd)){
          inTransfer.add(r.requestId);
        }
      }
    }
  }
  const workerTicks=worker.filter(row=>row.kind==='worker-tick').map(clock).filter(Number.isFinite);
  const missing=[];
  if(!modelRunId||modelRunId===priorModelRunId||!(to>from))missing.push('weights-loading interval for a fresh selected model run');
  if(command?.model!=='flux2')missing.push('exactly one worker FLUX.2 image-generation request');
  if(!workerTicks.some(t=>t<=from)||!workerTicks.some(t=>t>=to))missing.push('independent worker timer bracketing the loading interval');
  if(!submitted.size)missing.push('same-epoch worker frame receipt with submission and admission clocks');
  if(!transferred.length||local.length!==transfers.length)missing.push('observed mounted text-encoder transfer overlapping loading');
  return {status:missing.length?'incomplete':'captured',missing,coldSamples:cold.length,
    loadingEpochMs:to>from?{from,to}:null,workerTicks:workerTicks.length,
    submittedFrames:[...submitted],inTransferSubmittedFrames:[...inTransfer],
    localTransfers:transferred.map(r=>r.url),workerRequestId:command?.requestId??null};
}

// Call after the worker is active, and return the actual model request ID
// from exercise before retiring the worker or closing the page.
export async function withSceneWorkerColdTrace({page,out,expectedCommit,cadenceMs=100,flushMs=250},exercise){
  await mkdir(out);
  const reportFile=join(out,'report.json'), key='__kaminosColdTrace_'+randomUUID();
  const report={schema:'kaminos.scene-worker-cold-load-trace.v1',status:'running',phase:'source',
    requested:{commit:expectedCommit,cadenceMs,flushMs},
    scope:'JS timers, wire receipt and queue submission; captured does not mean a freeze was reproduced or a frame was presented'};
  const save=()=>writeFile(reportFile,JSON.stringify(report,null,2)+'\n');
  const probes=[];
  const drain=(probe,stop)=>probe.target.evaluate(({key,stop})=>globalThis[key].pull(stop),{key,stop}).then(async rows=>{
    if(rows.length){
      await appendFile(probe.path,rows.map(row=>JSON.stringify(row)+'\n').join(''));
      for(const row of rows)probe.rows.push(row);
    }
  });
  function schedule(probe){
    if(probe.stopping)return;
    probe.timer=setTimeout(()=>{
      probe.pending=drain(probe,false).catch(error=>{
        probe.error??=String(error?.message??error);
      }).finally(()=>schedule(probe));
    },flushMs);
  }
  await save();
  let result, failure;
  try{
    report.observed=await page.evaluate(async()=>{
      const response=await fetch('/api/runtime-config',{cache:'no-store'});
      if(!response.ok)throw Error('Runtime config HTTP '+response.status);
      const {source,klein}=await response.json();
      const worker=globalThis.kaminosSceneWorker?.read()?.worker;
      const image=globalThis.kaminosAssets?.images?.read();
      return {source,klein,url:location.href,priorModelRunId:image?.request?.id??null,imageStatus:image?.status,
        worker:worker?{phase:worker.phase,entryUrl:worker.entryUrl,
        sessionId:worker.transport?.sessionId??worker.lastFrame?.sessionId,epoch:worker.transport?.epoch}:null};
    });
    if(!expectedCommit||report.observed.source?.commit!==expectedCommit)throw Error('Wrong served commit for cold-load trace');
    if(report.observed.source.dirty!==false)throw Error('Cold-load trace requires a clean served source');
    if(report.observed.klein?.mounted!==true)throw Error('Cold-load trace requires the mounted Klein weights');
    if(typeof report.observed.klein.weightsUrl!=='string'||!report.observed.klein.weightsUrl)throw Error('Klein mount has no weight URL');
    report.weightRoot=new URL(report.observed.klein.weightsUrl,page.url()).href;
    if(new URL(report.weightRoot).origin!==new URL(page.url()).origin)throw Error('Klein mount must be same-origin for this trace');
    const identity=report.observed.worker;
    if(!identity?.sessionId||identity.phase!=='active'||!identity.entryUrl)throw Error('No active native scene-worker identity');
    const url=new URL(identity.entryUrl,page.url()).href;
    report.workerUrl=url;
    const targets=page.workers().filter(worker=>worker.url()===url);
    if(targets.length!==1)throw Error('Expected exactly one worker with the served entry URL');
    for(const [lane,target] of [['page',page],['worker',targets[0]]]){
      report.phase='attach-'+lane;
      await save();
      await target.evaluate(install,{key,lane,sessionId:identity.sessionId,cadenceMs});
      const probe={lane,target,path:join(out,lane+'.jsonl'),rows:[],stopping:false};
      probes.push(probe);schedule(probe);
    }
    report.phase='exercise';
    await save();
    result=await exercise();
  }catch(error){
    failure=error;
    report.failure={phase:report.phase,message:String(error?.message??error)};
  }finally{
    for(const probe of probes){probe.stopping=true;clearTimeout(probe.timer);}
    for(const probe of probes){
      await probe.pending;
      try{await drain(probe,true);}catch(error){probe.error??=String(error?.message??error);}
    }
    const capture=Object.fromEntries(probes.map(probe=>[probe.lane,probe.rows]));
    report.modelRunId=result?.modelRunId??null;
    report.coverage=summarizeSceneWorkerColdTrace({page:capture.page??[],worker:capture.worker??[],
      sessionId:report.observed?.worker?.sessionId,modelRunId:report.modelRunId,
      priorModelRunId:report.observed?.priorModelRunId,weightRoot:report.weightRoot});
    report.artifacts=Object.fromEntries(probes.map(probe=>[probe.lane,{path:probe.path,rows:probe.rows.length,error:probe.error??null}]));
    const partial=probes.some(probe=>probe.error||probe.rows.some(row=>row.kind==='probe-error'));
    report.status=failure?'failed':partial?'incomplete':report.coverage.status;
    report.phase=failure?report.failure.phase:'complete';
    await save();
  }
  if(failure)throw failure;
  return {result,report};
}
