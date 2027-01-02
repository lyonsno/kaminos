// Persistent scene-worker transport. GPU resources and synchronous frame
// callbacks stay inside createRuntime; only authored data/results cross port.
export const SCENE_WORKER_REQUEST='kaminos.scene-worker.request.v0';
export const SCENE_WORKER_REPLY='kaminos.scene-worker.reply.v0';
const parts=['scene','load','device'];
const initialEpoch=()=>({scene:0,load:0,device:0});
function copyEpoch(value){
  if(!value||!parts.every(key=>Number.isSafeInteger(value[key])&&value[key]>=0))throw Error('Invalid scene worker epoch');
  return Object.fromEntries(parts.map(key=>[key,value[key]]));
}
const equalEpoch=(a,b)=>parts.every(key=>a[key]===b[key]);
function issuedSequence(id,prefix,issued){
  const suffix=typeof id==='string'&&id.startsWith(prefix)?id.slice(prefix.length):'';
  const sequence=Number(suffix);
  if(!suffix||!Number.isSafeInteger(sequence)||sequence<1||String(sequence)!==suffix||sequence>issued)throw Error('Unknown scene worker response identity');
}
const namedError=(name,message,fields={})=>Object.assign(Error(message),{name,...fields});
const abortError=reason=>namedError('AbortError',String(reason?.message??reason??'Scene operation canceled'));
function errorRecord(error){return {name:String(error?.name??'Error'),message:String(error?.message??error),gpuRouteHeld:error?.gpuRouteHeld===true,...(Object.hasOwn(error??{},'mutationApplied')?{mutationApplied:error.mutationApplied}:{})};}
function checkPort(port){
  for(const name of ['postMessage','addEventListener','removeEventListener'])if(typeof port?.[name]!=='function')throw Error(`Scene worker port requires ${name}`);
}

export function createSceneWorkerClient({port,sessionId=globalThis.crypto.randomUUID()}={}){
  checkPort(port);
  if(typeof sessionId!=='string'||!sessionId)throw Error('Scene worker sessionId required');
  let epoch=initialEpoch(),serial=0,controlSerial=0,closed=false,error=null;
  const pending=new Map(),pendingControls=new Map(),observerErrors=[];
  function disconnect(cause=Error('Scene worker transport disconnected')){
    if(closed)return;
    closed=true;error=String(cause.message??cause);
    port.removeEventListener('message',message);
    port.removeEventListener('error',failed);port.removeEventListener('messageerror',failed);
    for(const entry of [...pending.values(),...pendingControls.values()]){
      entry.cleanup();entry.reject(Object.assign(Error(error),{gpuRouteHeld:true}));
    }
    pending.clear();pendingControls.clear();
  }
  function failed(event){disconnect(Error(event?.message??'Scene worker transport failed; settlement unknown'));}
  function adopt(next){
    const value=copyEpoch(next);
    if(parts.some(key=>value[key]<epoch[key]))throw Error('Scene worker epoch regressed');
    epoch=value;
  }
  function message(event){
    const data=event?.data;
    try{
      if(!data||data.schema!==SCENE_WORKER_REPLY||data.sessionId!==sessionId)throw Error('Invalid scene worker response identity');
      if(data.kind==='epoch'){adopt(data.epoch);return;}
      if(data.kind==='fault')throw Error(data.error?.message??'Scene worker protocol failed');
      if(!['control-result','progress','result'].includes(data.kind))throw Error('Invalid scene worker response kind');
      if(data.kind==='control-result'){
        issuedSequence(data.controlId,`${sessionId}:control:`,controlSerial);
        const control=pendingControls.get(data.controlId);
        if(!control)return;
        adopt(data.epoch);
        if(data.requestId!==control.requestId||typeof data.ok!=='boolean'||data.authority!=='worker-handler-returned')throw Error('Invalid scene worker control result');
        if(!data.ok&&typeof data.error?.message!=='string')throw Error('Missing scene worker control failure');
        pendingControls.delete(data.controlId);
        if(data.ok)control.resolve(data);
        else control.reject(namedError(data.error.name??'Error',data.error.message,{gpuRouteHeld:data.error.gpuRouteHeld===true}));
        return;
      }
      issuedSequence(data.requestId,`${sessionId}:`,serial);
      const entry=pending.get(data.requestId);
      if(!entry)return; // A duplicate cannot modify current state or a new request.
      adopt(data.epoch);
      if(data.kind==='progress'){
        if(!Number.isSafeInteger(data.sequence)||data.sequence!==entry.progress.length+1)throw Error('Invalid scene worker progress sequence');
        entry.progress.push(data);
        try{entry.onProgress?.(data);}catch(cause){observerErrors.push(errorRecord(cause));}
        return;
      }
      if(data.kind!=='result'||typeof data.ok!=='boolean')throw Error('Invalid scene worker result');
      if(!data.ok&&(!data.error||typeof data.error.message!=='string'))throw Error('Missing scene worker failure');
      if(data.ok&&data.authority!=='worker-handler-returned')throw Error('Invalid scene worker completion authority');
      entry.cleanup();pending.delete(data.requestId);
      if(data.ok)entry.resolve(data);
      else entry.reject(namedError(data.error.name??'Error',data.error.message,{gpuRouteHeld:data.error.gpuRouteHeld===true,...(Object.hasOwn(data.error,'mutationApplied')?{mutationApplied:data.error.mutationApplied}:{}),epoch:copyEpoch(data.epoch)}));
    }catch(cause){disconnect(cause);}
  }
  port.addEventListener('message',message);
  port.addEventListener('error',failed);port.addEventListener('messageerror',failed);port.start?.();
  function request(operation,payload=null,{epoch:expected=epoch,signal,transfer=[],onProgress}={}){
    if(typeof operation!=='string'||!operation)throw Error('Scene worker operation required');
    const ticket=operation==='initialize'?null:copyEpoch(expected);
    const requestId=`${sessionId}:${++serial}`,progress=[];
    let resolve,reject;
    const completion=new Promise((a,b)=>{resolve=a;reject=b;});
    const cancel=reason=>{
      if(!pending.has(requestId))return false;
      try{port.postMessage({schema:SCENE_WORKER_REQUEST,sessionId,kind:'cancel',requestId,reason:String(reason?.message??reason??'cancel requested')});}
      catch(cause){disconnect(cause);}
      return true;
    };
    const abort=()=>cancel(signal.reason);
    const entry={resolve,reject,progress,onProgress,cleanup:()=>signal?.removeEventListener('abort',abort)};
    const control=(action,value=null)=>{
      if(typeof action!=='string'||!action)throw Error('Scene worker control action required');
      const controlId=`${sessionId}:control:${++controlSerial}`;let accept,decline;
      const done=new Promise((a,b)=>{accept=a;decline=b;});
      if(closed||!pending.has(requestId))decline(Error('Scene worker operation is no longer pending'));
      else{
        pendingControls.set(controlId,{resolve:accept,reject:decline,requestId,cleanup(){}});
        try{port.postMessage({schema:SCENE_WORKER_REQUEST,sessionId,kind:'control',requestId,controlId,action,payload:value});}
        catch(cause){pendingControls.delete(controlId);decline(cause);}
      }
      return Object.freeze({controlId,completion:done});
    };
    const handle=Object.freeze({requestId,completion,cancel,control,get progress(){return [...progress];}});
    if(closed){reject(namedError('Error',error??'Scene worker disconnected',{gpuRouteHeld:true}));return handle;}
    if(signal?.aborted){reject(abortError(signal.reason));return handle;}
    pending.set(requestId,entry);signal?.addEventListener('abort',abort,{once:true});
    try{port.postMessage({schema:SCENE_WORKER_REQUEST,sessionId,kind:'request',requestId,operation,epoch:ticket,payload},transfer);}
    catch(cause){entry.cleanup();pending.delete(requestId);reject(cause);}
    return handle;
  }
  return Object.freeze({request,initialize:(payload,options)=>request('initialize',payload,options),disconnect,
    read:()=>({sessionId,epoch:{...epoch},closed,error,pending:[...pending.keys()],pendingControls:[...pendingControls.keys()],observerErrors:[...observerErrors]}),
  });
}

export function installSceneWorkerHost({port=globalThis,createRuntime}={}){
  checkPort(port);
  if(typeof createRuntime!=='function')throw Error('Scene worker runtime factory required');
  let sessionId=null,epoch=initialEpoch(),runtime=null,phase='uninitialized',active=null,pumping=false,disconnected=false,lastError=null;
  let lifetime=new AbortController();
  let initialized=false,requiresRetirement=false;
  const queue=[],entries=new Map(),foregroundTasks=new Set(),controls=new Set();
  let mutationHeld=false;
  let lastSequence=0,lastControlSequence=0,frameTail=Promise.resolve(),controlTail=Promise.resolve();
  const send=(data,transfer=[])=>port.postMessage({schema:SCENE_WORKER_REPLY,sessionId,...data,epoch:{...epoch}},transfer);
  function advance(part,owner=null){
    if(!parts.includes(part))throw Error('Unknown scene worker epoch component');
    if(epoch[part]===Number.MAX_SAFE_INTEGER)throw Error('Scene worker epoch exhausted');
    epoch={...epoch,[part]:epoch[part]+1};
    const reason=namedError('StaleSceneWorkerEpochError',`Scene worker epoch advanced: ${part}`);
    lifetime.abort(reason);lifetime=new AbortController();
    for(const entry of entries.values())if(entry!==owner)entry.controller.abort(reason);
    if(owner)owner.ticket={...epoch};
    phase='invalidated';
    if(sessionId&&!disconnected)send({kind:'epoch'});
    return {...epoch};
  }
  const lifecycle=Object.freeze({get signal(){return lifetime.signal;},epoch:()=>({...epoch}),invalidate:part=>advance(part)});
  function context(entry){
    const assertCurrent=()=>{
      if(!equalEpoch(entry.ticket,epoch))throw namedError('StaleSceneWorkerEpochError','Scene worker command belongs to an old epoch');
      if(entry.controller.signal.aborted)throw entry.controller.signal.reason;
      if(disconnected)throw Error('Scene worker transport disconnected');
    };
    const ctx=Object.freeze({requestId:entry.data.requestId,signal:entry.controller.signal,lifecycle,assertCurrent,
      epoch:()=>({...epoch}),advanceEpoch:part=>{assertCurrent();return advance(part,entry);},
      activate(){assertCurrent();phase='active';},
      withFrames(run,{foregroundEdits=true}={}){
        assertCurrent();
        if(!initialized)throw Error('Scene worker not initialized');
        if(typeof run!=='function'||entry.frameScopeOpen||entry.commitPending||typeof foregroundEdits!=='boolean')throw Error('Invalid cooperative frame scope');
        if(typeof runtime?.requestFrame!=='function')throw Error('Cooperative frame admission adapter required');
        entry.frameScopeOpen=true;
        entry.framesAllowed=true;entry.foregroundEditsAllowed=foregroundEdits;admitFrames();
        const scope=Promise.resolve().then(run).finally(async()=>{
          entry.framesAllowed=false;
          try{
            await Promise.allSettled([...foregroundTasks].map(frame=>frame.settlement));
            await Promise.allSettled([...controls]);
          }finally{entry.frameScopeOpen=false;}
        });
        (entry.frameScopes??=[]).push(scope);
        scope.catch(()=>{}); // The command boundary observes failures, even if its adapter forgets to await.
        return scope;
      },
      commitForeground(apply){
        assertCurrent();
        if(entry!==active||!entry.acceptsCommits||entry.frameScopeOpen||entry.commitPending)throw Error('Foreground commit requires an active ordered command with no open frame scope or commit');
        entry.commitPending=true;
        const task=mutate(entry.data.operation,entry.data.payload,ctx,apply).finally(()=>{entry.commitPending=false;});
        (entry.commits??=[]).push(task);
        task.catch(()=>{}); // The ordered command owns settlement even if the caller omits await.
        return task;
      },
      transfer(values){assertCurrent();if(!Array.isArray(values))throw Error('Result transfer list must be an array');entry.transfer=values;},
      report(value,{transfer=[]}={}){assertCurrent();send({kind:'progress',requestId:entry.data.requestId,sequence:entry.progress+1,value},transfer);entry.progress++;},
    });
    return ctx;
  }
  function requireSettled(){
    if(mutationHeld)throw namedError('GpuRouteHeldError','Asynchronous mutation escaped its foreground transaction',{gpuRouteHeld:true});
    if(!runtime?.host?.unsettledRuns)return;
    const runs=runtime.host.unsettledRuns();
    if(!Array.isArray(runs))throw Error('Invalid unsettled inference ledger');
    if(runs.length)throw namedError('GpuRouteHeldError','Scene worker has unsettled inference runs',{gpuRouteHeld:true});
  }
  async function mutate(operation,payload,ctx,handle){
    if(phase!=='active')throw Error('Scene worker mutation is not active after invalidation');
    if(typeof handle!=='function'||handle.constructor?.name==='AsyncFunction')throw Error('Foreground edit handler must be synchronous');
    if(typeof runtime.requestMutation!=='function')throw Error('Foreground mutation admission adapter required');
    const {requestId,signal,assertCurrent,report,transfer,epoch:readEpoch}=ctx;
    const editContext=Object.freeze({requestId,signal,assertCurrent,report,transfer,epoch:readEpoch});
    let accepting=true,called=false;
    const apply=service=>{
      if(!accepting||called)throw Error('Foreground mutation callback is no longer available');
      ctx.assertCurrent();called=true;
      const result=handle(editContext,service);
      if(result&&typeof result.then==='function'){
        Promise.resolve(result).catch(()=>{});
        mutationHeld=true;
        const cause=namedError('GpuRouteHeldError','Foreground edit handler must be synchronous; asynchronous mutation settlement unknown',{gpuRouteHeld:true,mutationApplied:null});
        advance('device');phase='mutation-held';throw cause;
      }
      ctx.assertCurrent();return result;
    };
    try{
      const output=await runtime.requestMutation(operation,payload,editContext,apply);
      if(!called)throw Error('Foreground mutation adapter returned without applying the edit');
      return output;
    }finally{accepting=false;}
  }
  async function execute(entry){
    const {operation,payload}=entry.data;
    entry.ticket=operation==='initialize'?{...epoch}:copyEpoch(entry.data.epoch);
    const ctx=context(entry);ctx.assertCurrent();let output;
    if(mutationHeld)throw namedError('GpuRouteHeldError','Asynchronous mutation escaped its foreground transaction',{gpuRouteHeld:true});
    if(operation==='initialize'){
      if(runtime)throw Error('Scene worker already initialized or retained for retirement');
      phase='starting';
      const candidate=await createRuntime({payload,context:ctx,lifecycle});
      if(!candidate||typeof candidate!=='object')throw Error('Scene worker factory returned no runtime');
      // A returned runtime owns resources even if cancellation arrived during
      // construction. Retain it for explicit retirement rather than leak it.
      runtime=candidate;requiresRetirement=candidate.initialize!==undefined;
      ctx.assertCurrent();
      if(requiresRetirement){
        if(typeof runtime.initialize!=='function')throw Error('Scene worker initialize hook must be a function');
        if(typeof runtime.retire!=='function')throw Error('Two-stage scene worker initialization requires retirement');
        await runtime.initialize(ctx);
      }
      ctx.assertCurrent();initialized=true;phase='active';output={initialized:true};
    }else if(operation==='retire'){
      if(!runtime)throw Error('Scene worker not initialized');
      // The image owner can release its own held run; only then is an empty
      // host ledger a valid precondition for retiring the worker.
      await runtime.recoverHeldImage?.();
      ctx.assertCurrent();
      requireSettled();
      if(requiresRetirement&&typeof runtime.retire!=='function')throw Error('Two-stage scene worker requires retirement');
      phase='retiring';
      output=await runtime.retire?.(ctx);
      ctx.assertCurrent();requireSettled();runtime=null;initialized=false;requiresRetirement=false;
      advance('device',entry);phase='retired';
    }else{
      if(!runtime||!initialized)throw Error('Scene worker not initialized');
      if(operation==='frame'){
        if(phase!=='active')throw Error('Scene worker frame is not active after invalidation');
        if(typeof runtime.frame!=='function')throw Error('Scene worker runtime has no frame transaction');
        const draw=()=>{
          ctx.assertCurrent();
          const result=runtime.frame(payload,ctx);
          if(result&&typeof result.then==='function'){
            Promise.resolve(result).catch(()=>{});
            throw Error('Scene worker frame transaction must be synchronous');
          }
          return result;
        };
        // Admission may await the existing Kit foreground window. Its actual
        // draw/depth/source transaction remains synchronous inside that window.
        output=typeof runtime.requestFrame==='function'?await runtime.requestFrame(payload,ctx,draw):draw();
      }else if(Object.hasOwn(runtime.foregroundCommands??{},operation)){
        const handler=runtime.foregroundCommands[operation];
        if(typeof handler!=='function'||handler.constructor?.name==='AsyncFunction')throw Error('Foreground edit handler must be synchronous');
        if(Object.hasOwn(runtime.commands??{},operation))throw Error('Ambiguous scene worker command registration');
        output=await mutate(operation,payload,ctx,(editContext,service)=>handler(payload,editContext,service));
      }else{
        if(!Object.hasOwn(runtime.commands??{},operation)||typeof runtime.commands[operation]!=='function')throw Error(`Unknown scene worker operation: ${operation}`);
        entry.acceptsCommits=true;
        try{output=await runtime.commands[operation](payload,ctx);}
        finally{
          entry.acceptsCommits=false;
          const [scopes,commits]=await Promise.all([
            Promise.allSettled(entry.frameScopes??[]),Promise.allSettled(entry.commits??[]),
          ]);
          // Cancellation or projection can fail after a local commit succeeded.
          // Preserve application custody across the outer ordered command.
          for(const result of commits){
            const applied=(result.status==='fulfilled'?result.value:result.reason)?.mutationApplied;
            if(applied===null)entry.mutationApplied=null;
            else if(applied===true&&entry.mutationApplied!==null)entry.mutationApplied=true;
            else if(applied===false&&entry.mutationApplied===undefined)entry.mutationApplied=false;
          }
          const failed=[...scopes,...commits].find(result=>result.status==='rejected');
          if(failed)throw failed.reason;
        }
      }
    }
    ctx.assertCurrent();
    send({kind:'result',requestId:entry.data.requestId,ok:true,authority:'worker-handler-returned',output},entry.transfer);
  }
  async function settle(entry){
    try{await execute(entry);}
    catch(cause){
      lastError=errorRecord(cause);
      if(entry.mutationApplied===null||lastError.mutationApplied===null)lastError.mutationApplied=null;
      else if(entry.mutationApplied===true||lastError.mutationApplied===true)lastError.mutationApplied=true;
      else if(entry.mutationApplied===false)lastError.mutationApplied=false;
      if(entry.data.operation==='retire'||entry.data.operation==='initialize'&&runtime)lastError.gpuRouteHeld=true;
      if(phase==='starting')phase='failed';
      send({kind:'result',requestId:entry.data.requestId,ok:false,error:lastError});
    }finally{entries.delete(entry.data.requestId);}
  }
  function control(data){
    const prefix=`${sessionId}:control:`,suffix=String(data.controlId).slice(prefix.length),sequence=Number(suffix);
    if(typeof data.controlId!=='string'||!data.controlId.startsWith(prefix)||!Number.isSafeInteger(sequence)||sequence<=lastControlSequence||String(sequence)!==suffix||typeof data.action!=='string'||!data.action)throw Error('Invalid scene worker control identity');
    lastControlSequence=sequence;
    const entry=entries.get(data.requestId);
    const task=controlTail.then(async()=>{
      try{
        if(!entry||entry!==active||!entries.has(data.requestId))throw Error('Scene worker control target is not active');
        if(!initialized)throw Error('Scene worker not initialized');
        if(typeof runtime?.control!=='function')throw Error('Scene worker runtime does not support controls');
        const ctx=context(entry);ctx.assertCurrent();
        const {signal,assertCurrent,report,epoch:readEpoch}=ctx;
        const output=await runtime.control(data.action,data.payload,Object.freeze({requestId:data.requestId,signal,assertCurrent,report,epoch:readEpoch}));
        ctx.assertCurrent();
        send({kind:'control-result',controlId:data.controlId,requestId:data.requestId,ok:true,authority:'worker-handler-returned',output});
      }catch(cause){send({kind:'control-result',controlId:data.controlId,requestId:data.requestId,ok:false,authority:'worker-handler-returned',error:errorRecord(cause)});}
    });
    controls.add(task);
    controlTail=task.catch(cause=>{lastError=errorRecord(cause);phase='transport-failed';});
    task.finally(()=>controls.delete(task)).catch(()=>{});
  }
  function admitFrames(){
    // Frames can observe applied state past pending work. Opted-in synchronous
    // edits may interleave too, but never pass an earlier ordinary authored
    // operation (including load/replacement/retirement).
    let authoredBlocked=false;
    for(let index=0;active?.framesAllowed&&index<queue.length;){
      const entry=queue[index],operation=entry.data.operation;
      const frame=operation==='frame';
      const edit=!['initialize','retire'].includes(operation)&&Object.hasOwn(runtime?.foregroundCommands??{},operation);
      if(!frame&&(!active.foregroundEditsAllowed||!edit||authoredBlocked)){authoredBlocked=true;index++;continue;}
      queue.splice(index,1);foregroundTasks.add(entry);
      entry.settlement=frameTail.then(()=>settle(entry)).finally(()=>foregroundTasks.delete(entry));
      frameTail=entry.settlement.catch(cause=>{lastError=errorRecord(cause);phase='transport-failed';});
    }
  }
  async function pump(){
    if(pumping)return;
    pumping=true;
    try{
      while(queue.length){
        active=queue.shift();
        try{await settle(active);}
        finally{
          // A subsequent replacement/retirement cannot overtake admitted GPU
          // frame opportunities, even if the model command returns first.
          await Promise.allSettled([...foregroundTasks].map(entry=>entry.settlement));
          await Promise.allSettled([...controls]);
          active=null;
        }
      }
    }finally{pumping=false;}
  }
  function message(event){
    const data=event?.data;
    try{
      if(disconnected)return;
      if(!data||data.schema!==SCENE_WORKER_REQUEST||typeof data.sessionId!=='string'||!data.sessionId||typeof data.requestId!=='string'||!data.requestId)throw Error('Invalid scene worker request identity');
      if(sessionId&&sessionId!==data.sessionId)throw Error('Scene worker session mismatch');
      if(data.kind==='cancel'){
        if(!sessionId)return;
        entries.get(data.requestId)?.controller.abort(abortError(data.reason));return;
      }
      if(data.kind==='control'){if(!sessionId)throw Error('Scene worker not initialized');control(data);return;}
      if(data.kind!=='request'||typeof data.operation!=='string'||!data.operation)throw Error('Invalid scene worker request');
      if(!sessionId){if(data.operation!=='initialize')throw Error('First scene worker request must initialize');sessionId=data.sessionId;}
      const prefix=`${sessionId}:`,suffix=data.requestId.slice(prefix.length),sequence=Number(suffix);
      if(!data.requestId.startsWith(prefix)||!Number.isSafeInteger(sequence)||sequence<=lastSequence||String(sequence)!==suffix)throw Error('Duplicate or invalid scene worker request identity');
      if(data.operation!=='initialize')copyEpoch(data.epoch);
      lastSequence=sequence;
      const entry={data,controller:new AbortController(),progress:0,transfer:[]};entries.set(data.requestId,entry);queue.push(entry);
      admitFrames();
      pump().catch(cause=>{lastError=errorRecord(cause);phase='transport-failed';});
    }catch(cause){
      lastError=errorRecord(cause);phase='transport-failed';
      const replySession=sessionId??(data?.schema===SCENE_WORKER_REQUEST&&typeof data.sessionId==='string'&&data.sessionId?data.sessionId:null);
      if(replySession)send({kind:'fault',sessionId:replySession,error:lastError});
    }
  }
  port.addEventListener('message',message);port.start?.();
  return Object.freeze({invalidate:part=>advance(part),lifecycle,
    read:()=>({sessionId,epoch:{...epoch},phase,runtimeRetained:runtime!==null,initialized,active:active?.data.requestId??null,pending:queue.map(entry=>entry.data.requestId),foregroundFrames:[...foregroundTasks].filter(entry=>entry.data.operation==='frame').map(entry=>entry.data.requestId),foregroundMutations:[...foregroundTasks].filter(entry=>entry.data.operation!=='frame').map(entry=>entry.data.requestId),pendingControls:controls.size,error:lastError}),
    disconnect(){
      if(disconnected)return;
      disconnected=true;port.removeEventListener('message',message);
      lifetime.abort(abortError('Scene worker transport disconnected'));
      for(const entry of entries.values())entry.controller.abort(abortError('Scene worker transport disconnected'));
    },
  });
}
