import {createBank,cutBank} from './connected-bank.mjs';
import {reaches,experimentPulses,runBankHistory} from './connected-history.mjs';

self.onmessage=async({data:{name,solve}})=>{
 let device;
 try{
  if(!Object.hasOwn(reaches,name))throw Error('Unknown headland reach');
  const reach=reaches[name];
  if(solve){
   const adapter=await navigator.gpu?.requestAdapter();
   if(!adapter)throw Error('The rockfall requires WebGPU');
   device=await adapter.requestDevice({requiredLimits:{maxStorageBuffersPerShaderStage:adapter.limits.maxStorageBuffersPerShaderStage}});
   await runBankHistory(device,{reach},async event=>{
    if(event.kind!=='motion')self.postMessage({event});
    else self.postMessage({progress:{pulse:event.pulse,t:event.t,moving:event.moving}});
   });
   self.postMessage({done:true,source:'Live WebGPU history'});return;
  }
  const bank=createBank(),g=bank.ground;
  const formation={kind:'formation',reach,resolution:g.n,pulses:experimentPulses,
   ground:{n:g.n,dx:g.dx,dz:g.dz,x0:g.x0,z0:g.z0},heights:bank.initial};
  self.postMessage({event:formation});
  const response=await fetch(new URL('./cache/connected-bank-'+name+'.json.gz',import.meta.url));
  if(response.ok){
   const blob=await response.blob();
   const first=new Uint8Array(await blob.slice(0,2).arrayBuffer());
   const bytes=first[0]===31&&first[1]===139?blob.stream().pipeThrough(new DecompressionStream('gzip')):blob.stream();
   const record=await new Response(bytes).json();
   validateHistory(record,name,formation);
   for(const e of record.events)if(e.kind==='cut'||e.kind==='deposit')self.postMessage({event:e});
   self.postMessage({done:true,source:'Recorded native WebGPU history · '+record.revision.slice(0,9)});return;
  }
  if(response.status!==404)throw Error('Reading the recorded formation returned HTTP '+response.status);
  const {released,...cut}=cutBank(bank,reach);
  self.postMessage({event:{kind:'cut',pulse:1,...cut,heights:g.heights,shapes:released.map(b=>({id:b.id,vertices:b.solid.positions})),
   poses:released.map(b=>[b.id,...b.position,...b.rotation])}});
  self.postMessage({done:true,source:'First cut · rockfall has yet to run'});
 }catch(e){self.postMessage({error:e.message});}
 finally{device?.destroy();}
};

function validateHistory(record,name,formation){
 if(record.name!==name||record.reach!==formation.reach||record.resolution!==formation.resolution||
    record.pulses!==experimentPulses||record.adapter?.route!=='webgpu'||!record.revision)throw Error('Wrong reach or source in baked history');
 const stages=record.events.filter(e=>e.kind==='cut'||e.kind==='deposit'),N=formation.heights.length;
 const initial=record.events.find(e=>e.kind==='formation');
 if(initial?.heights.length!==N||initial.heights.some((v,i)=>v!==formation.heights[i])||
  stages.length!==2*experimentPulses)throw Error('Incomplete or stale headland history');
 for(const [i,e] of stages.entries()){
  if(e.kind!==(i%2?'deposit':'cut')||e.pulse!==1+(i>>1)||e.heights.length!==N||!e.heights.every(Number.isFinite)||
     !e.poses.every(p=>p.length===8&&p.slice(1).every(Number.isFinite)))throw Error('Invalid headland history frame');
 }
}
