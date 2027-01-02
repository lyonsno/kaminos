// The application's GPU host: the shared device, one borrowed kit inference session and
// one app-owned kit foreground service for the whole page. A model starts its run with
// beginRun(runId, {routeId}) (one at a time; the run carries the model's identity) and
// the frame owner (the ordinary scene or the fire scene's volume prototype) sends its
// frames through the same service, so model duties and scene frames interleave.
// Models call beginRun inside their own admitted operation, never around a queue.
export const APP_FOREGROUND_ROUTE_ID='kaminos.app';

export function createAppGpuHost({sharedGpu,host,kit,frameOwner,install=null,sessionId=`kaminos-app:${globalThis.crypto?.randomUUID?.()??Date.now()}`}){
  const device=sharedGpu?.device;
  if(!device||sharedGpu.queue&&sharedGpu.queue!==device.queue)throw Error('the app GPU host needs the shared GPU device and its queue');
  const queue=device.queue;
  const foreground=kit.createWebGpuForegroundService({routeId:APP_FOREGROUND_ROUTE_ID,device,queue,beforeRun:ensureFrames});
  // The frame owner's frames are requested through the app service; inside a model run
  // they wait for the run's duty boundaries, outside one they are served at once.
  const requester=request=>{requireOpen();return foreground.request({...request,run:service=>host.runForegroundFrame(()=>request.run(service))});};
  let session=null,activeSession=null,installedOn=null,retiring=false,retirement=null,starting=0;const unsettled=new Map();
  // Manual producers can use beginRun without a Kit runner. A runner also
  // records its own work in the session, including alternate frame services.
  const unsettledRuns=()=>[...new Set([...(activeSession?.unsettledApplicationWork?.()??[]),...unsettled.keys()])];
  function requireOpen(){if(retiring)throw Error('app GPU host is retiring');}
  // Display IDs are reusable. A release belongs only to this acquisition.
  function reserve(id){
    if(unsettled.has(id))throw Error('duplicate upload or run id');
    const release=()=>{if(unsettled.get(id)===release)unsettled.delete(id);};
    unsettled.set(id,release);
    return release;
  }
  async function ensureFrames(){
    requireOpen();
    const owner=frameOwner();
    if(!owner)throw Error('no frame owner for the app GPU host');
    // With an install hook (the authoring foreground handoff) the hook re-activates the
    // app requester each run, since another producer may have taken the frames meanwhile.
    if(install){await install(requester,owner);requireOpen();host.setForegroundServiceActive(true);installedOn=owner;return;}
    if(installedOn===owner)return;
    owner.setForegroundOpportunityRequester(requester);
    host.setForegroundServiceActive(true);installedOn=owner;
  }
  const app={
    adapter:sharedGpu.adapter,device,queue,foreground,requester,frameOwner,
    // Worker-owned ordinary frames use this host before any model beginRun.
    // Reuse the same owner installation and scene activation as model runs.
    activateFrames:ensureFrames,
    session(){
      requireOpen();
      return session||=Promise.resolve(kit.createWebGpuInferenceSession({sessionId,adapter:sharedGpu.adapter,device,queue,
        adapterName:sharedGpu.adapter?.info?.description||sharedGpu.adapter?.info?.device||'kaminos-shared-device',deviceOwnership:'borrowed'}))
        .then(value=>activeSession=value);
    },
    // Uploads may retain model buffers without ever starting a foreground run.
    retainUpload(id){requireOpen();return reserve(id);},
    // Closing can fail on resident leases. Their owners must still be able to
    // fence and release resources, even after new admission has been sealed.
    retainRetirement:()=>reserve('retirement:'+crypto.randomUUID()),
    // An adapter may return an old handle or drop onAcquired. Retain the
    // actual handback on the reservation, never on a reusable display ID.
    [Symbol.for('kaminos.webgpu.observeForegroundRun')](id){
      const before=unsettled.get(id);
      return acquired=>{
        const token=unsettled.get(id);
        if(token!==before&&token?.frames)return token.frames;
        // A forwarding adapter may change the display ID. Only follow a
        // reservation whose actual foreground capability matches.
        const frames=acquired&&unsettled.get(acquired.runId)?.frames;
        return frames&&frames.foregroundOpportunities===acquired.foregroundOpportunities?frames:null;
      };
    },
    async beginRun(runId,{routeId,onAcquired}={}){
      requireOpen();starting++;
      try{
      if(typeof routeId!=='string'||!routeId)throw Error('a model run needs its route id');
      const release=reserve(runId);
      let run;
      try{run=await foreground.beginRun(runId,{routeId});}
      catch(error){release();throw error;}
      // A run is unsettled from its start until its finish resolves. A rejected finish leaves it latched with no
      // certified settlement, so it stays in the ledger: the GPU is not known free, and whoever holds it on the
      // page's behalf (a Greenroom lease) must not hand it back, however the error is later wrapped.
      // Keep window and quarantine capabilities enumerable across adapter spreads.
      const finish=(...args)=>run.finish(...args).then(receipt=>{release();return receipt;},
        error=>{throw Object.assign(error instanceof Error?error:Error(String(error)),{gpuRouteHeld:true});});
      const tracked=Object.freeze({...run,finish});
      release.frames=tracked;
      onAcquired?.(tracked);
      return tracked;
      }finally{starting--;}
    },
    async retire(){
      if(starting||unsettledRuns().length)throw Object.assign(Error('app GPU host has unsettled model admission'),{gpuRouteHeld:true});
      if(retirement)return retirement;
      retiring=true;
      retirement=(async()=>{
        await foreground.dispose();
        // Do not create a session during cleanup. Keep a failed close reachable
        // for explicit retry; borrowed sessions never destroy the shared device.
        if(session){
          const current=await session;
          if(unsettledRuns().length)throw Object.assign(Error('app GPU host has unsettled model retirement'),{gpuRouteHeld:true});
          const closed=await current.close();
          const disposal=closed?.residency?.invalidation?.managedDisposal;
          if(disposal?.failedCount){
            const reason=disposal.failures.map(row=>row.message).join(', ');
            throw Object.assign(Error('managed GPU disposal failed: '+reason),{gpuRouteHeld:true});
          }
          activeSession=session=null;
        }
        installedOn=null;
      })();
      try{await retirement;}catch(error){retirement=null;throw error;}
    },
    // Model runs and uploads whose settlement is unresolved.
    unsettledRuns,
    // A different owner took the frames (e.g. a producer that installs its own requester).
    released(){installedOn=null;},
    snapshot:()=>({foreground:foreground.snapshot(),framesOn:installedOn?.foregroundGpuContext?.().renderer??null}),
  };
  return app;
}
