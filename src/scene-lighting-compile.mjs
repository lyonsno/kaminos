import {PassNode,TSL} from '../lib/three.webgpu.js';

// In the scene worker, scheduler.yield() can resume every shader stage ahead
// of already queued frame messages. Rejoin the ordinary task queue instead.
function yieldToSceneTasks(){
  if(globalThis.scheduler?.postTask)return globalThis.scheduler.postTask(()=>{});
  return new Promise(resolve=>setTimeout(resolve,0));
}

// Match this bundled Three version's PassNode.updateBefore context. Its
// compileAsync alone carries target/MRT, but omits AO/GI context and draw flags.
// Held preparation owns submission; live preparation restores draw state at every yield.
export async function compileSceneLighting(renderer, passes, {candidate=null,cancelled,signal,live=false,retryFailed=false,visibility=()=>()=>{},isCurrent=()=>true,refresh}={}) {
  const generations=new Map();
  if(live)for(const {scene} of passes)if(!generations.has(scene))generations.set(scene,renderer.beginLightingPreparation(scene,candidate?.lights));
  if(!live)for(const {scene} of passes)renderer.releaseRetainedLighting?.(scene);
  const retryPipelines=retryFailed?new Set():null;
  async function compileView(){
    let sameView=true;
    const pipelineWork=[];
    try {
      for (const pass of passes) {
        signal?.throwIfAborted();
        // A camera turn can affect just the receiving pass, even if the view
        // happens to be back where it started when native work completes.
        if(candidate&&pass!==passes[0]&&!isCurrent()){sameView=false;break;}
        const {scene,camera}=pass;
        // These passes render inside RenderPipeline's fullscreen draw. Prefer
        // the observed depth for this renderer once the pass has actually run.
        const callDepth=pass._renderCallDepths?.get(renderer)??1;
        // RenderContexts keys on attachment types and MSAA as well as depth.
        // Run only the native target setup. The beauty override also builds
        // GI producers, which belong to the output graph, not preparation.
        if(pass.isPassNode)PassNode.prototype.setup.call(pass,{renderer});
        let prior,restoreVisibility,restoreAttachments;
        const enter=()=>{
          restoreVisibility=visibility();
          restoreAttachments=candidate?.enter();
          prior={target:renderer.getRenderTarget(),mrt:renderer.getMRT(),context:renderer.contextNode,
          transparent:renderer.transparent,opaque:renderer.opaque,autoClear:renderer.autoClear,
          material:scene.overrideMaterial,mask:camera.layers.mask,name:scene.name};

          renderer.setRenderTarget(pass.renderTarget);renderer.setMRT(pass._mrt);
          renderer.transparent=pass.transparent;renderer.opaque=pass.opaque;renderer.autoClear=true;
          if(pass._layers)camera.layers.mask=pass._layers.mask;
          if(pass.overrideMaterial!==null)scene.overrideMaterial=pass.overrideMaterial;
          if(pass.contextNode!==null){
            // Match PassNode's cache identity as well as its inputs. A temporary
            // context compiles a different RenderObject key from the next draw.
            if(!pass._contextNodeCache || pass._contextNodeCache.version!==pass.version){
              pass._contextNodeCache={version:pass.version,context:TSL.context({
                ...prior.context.getFlowContextData(),...pass.contextNode.getFlowContextData()})};
            }
            receivingContext=pass._contextNodeCache.context;
            receivingValue=receivingContext.value;
            const data={...receivingContext.getFlowContextData()};
            const receiveOutput=data.getOutput;
            const receiveAO=data.getAO;
            // compileAsync also builds dependent fullscreen producers under this
            // receiving context. Their MRT output structs are not surface colors:
            // a receiving hook would collapse GI/history attachments into vec4.
            if(receiveOutput)data.getOutput=function(node,...args){return node.isOutputStructNode?node:receiveOutput.call(this,node,...args);};
            // NodeMaterial sets up AO even for an unlit fullscreen material. A
            // producer compiled beneath the beauty context must not bind the very
            // visibility attachment it is about to write (WebGPU read/write alias).
            if(receiveAO)data.getAO=function(node,builder,...args){return builder.object?.isQuadMesh?node:receiveAO.call(this,node,builder,...args);};
            receivingContext.value=data;
            renderer.contextNode=receivingContext;
          }
          scene.name=pass.name||scene.name;
        };
        let receivingContext, receivingValue;
        const leave=()=>{
          if(receivingContext)receivingContext.value=receivingValue;
          renderer.setRenderTarget(prior.target);renderer.setMRT(prior.mrt);renderer.contextNode=prior.context;
          renderer.transparent=prior.transparent;renderer.opaque=prior.opaque;renderer.autoClear=prior.autoClear;
          scene.overrideMaterial=prior.material;camera.layers.mask=prior.mask;scene.name=prior.name;
          restoreAttachments?.();restoreVisibility();
        };
        enter();
        try {
          const cooperativeYield=async(wait=yieldToSceneTasks)=>{
            signal?.throwIfAborted();
            leave();
            try{await wait();}finally{enter();}
            signal?.throwIfAborted();
          };
          const prepareOnly=generations.get(scene)?.shared?candidate.changed:null;
          if(!prepareOnly)candidate?.trackFullView();
          await renderer.compileAsync(scene,camera,null,{callDepth,pipelineWork,requireReady:true,retryPipelines,
            ...(live?{lightsNode:generations.get(scene).node,preparedMaterials:candidate?.materials,
              prepareOnly,yieldToMain:cooperativeYield}:{})});
        } finally {leave();}
      }
    } finally {
      // The driver owns its issued descriptors. All callbacks are observed
      // even after cancellation, but only the surviving request awaits them.
      // Always unwind JS graph setup and restore renderer state first.
      const submitted=Promise.all(pipelineWork);
      const results=await (cancelled?Promise.race([submitted,cancelled]):submitted);
      for(const batch of results)for(const result of batch)if(result.status==='rejected')throw result.reason;
    }
    return sameView;
  }
  try {
    for(;;){
      const complete=await compileView();
      const promote=complete&&isCurrent();
      // Only a visibility change can reuse the private generation. A light,
      // material or owner change requires a new one.
      if(!promote&&refresh?.())continue;
      // Both publications happen in one synchronous gap between worker frames.
      if(promote)candidate?.commit();
      for(const generation of generations.values())promote?generation.commit():generation.discard({resume:candidate?.resumeLights()});
      return promote;
    }
  }catch(error){for(const generation of generations.values())generation.discard({resume:candidate?.resumeLights()});throw error;}
}

// One owner for renderer state across asynchronous lighting preparation. A
// flame graph replacement queues with ordinary light edits, before compiling.
export function createLightingPreparation({compile,liveCompile,hold,recover,onStatus=()=>{}}) {
  let task=null,revision=0,completed=0,compiling=false,external=false,held=false,error=null;
  const changes=[],disposals=[];
  let rendererTask=Promise.resolve();
  const withRenderer=operation=>{const next=rendererTask.then(operation);rendererTask=next.catch(()=>{});return next;};
  let exclusive=!liveCompile;
  let drain;
  const state=()=>({held,compiling,pending:completed!==revision,error,revision,completed});
  const publish=()=>onStatus(state());
  const syncHold=()=>{
    const next=external||(exclusive&&(completed!==revision||error!==null));
    if(next===held)return drain;
    held=next;drain=hold(next);return drain;
  };
  function request(change) {
    if(change){changes.push(change);exclusive=true;}
    const retryFailed=error!==null;
    revision++;error=null;
    const quiescent=syncHold();publish();
    if(task)return task;
    task=Promise.resolve().then(async()=>{
      await quiescent;
      compiling=true;publish();
      while(completed!==revision){
        await drain; // A live edit can acquire an exclusive hold during its compile.
        const current=revision;
        await withRenderer(async()=>{
          for(const apply of changes.splice(0))await apply();
          await (exclusive||external?compile:liveCompile)({retryFailed,isCurrent:()=>revision===current});
        });
        completed=current;
      }
          for(const dispose of disposals.splice(0))dispose();
    }).catch(cause=>{error=String(cause.message??cause);throw cause;})
      .finally(()=>{compiling=false;task=null;syncHold();if(!error)exclusive=!liveCompile;publish();});
    task.catch(()=>{}); // UI callers surface failure through onStatus.
    return task;
  }
  return {request,state,withRenderer,deferDisposal:dispose=>disposals.push(dispose),retry:()=>recover?.()??request(),whenIdle:()=>task??(error?Promise.reject(Error(error)):Promise.resolve()),
    setExternalHold(value){external=Boolean(value);const result=syncHold();publish();return result;}};
}
