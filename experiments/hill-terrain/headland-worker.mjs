import {cutHeadland} from './headland.mjs';
import {settleHeadland} from './headland-fall.mjs';
import {bedSignature,openFall} from './headland-record.mjs';
import {comparePulses,runPulse} from './headland-pulse.mjs';

self.onmessage=async({data})=>{
 let device;
 try{
  const section=cutHeadland(),{ground,model,account}=section;
  let fall=null;
  if(data==='solve'){
   const adapter=await navigator.gpu?.requestAdapter();
   if(!adapter)throw Error('The native rockfall requires WebGPU');
   device=await adapter.requestDevice({requiredLimits:{maxStorageBuffersPerShaderStage:adapter.limits.maxStorageBuffersPerShaderStage}});
   fall=await settleHeadland(device,section,({frame,moving})=>self.postMessage({sample:frame,moving}));
   fall.signature=await bedSignature(section);
  }else{
   const response=await fetch(new URL('./cache/headland-first-fall.json',import.meta.url));
   if(response.ok)fall=await response.json();
   else if(response.status!==404)throw Error('Could not read the recorded fall (HTTP '+response.status+')');
  }
  const result={ground,bodies:model.bodies,account,fall};
  if(fall){
   await openFall(section,fall);
   const poses=fall.frames.at(-1).poses;
   result.pile=runPulse(section,poses,fall.exported,true);
   result.control=runPulse(section,poses,fall.exported,false);
   result.delta=comparePulses(ground,result.pile,result.control);
  }
  self.postMessage(result);
 }catch(e){self.postMessage({error:e.message});}
 finally{device?.destroy();}
};
