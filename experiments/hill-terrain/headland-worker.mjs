import {cutHeadland} from './headland.mjs';
import {openFall} from './headland-record.mjs';
import {comparePulses,runPulse} from './headland-pulse.mjs';

self.onmessage=async()=>{
 try{
  const section=cutHeadland(),response=await fetch(new URL('./cache/headland-first-fall.json',import.meta.url));
  if(!response.ok)throw Error('The recorded headland rockfall is unavailable');
  const fall=await openFall(section,await response.json()),poses=fall.frames.at(-1).poses;
  const pile=runPulse(section,poses,fall.exported,true),control=runPulse(section,poses,fall.exported,false);
  const {ground,model,account}=section,delta=comparePulses(ground,pile,control);
  self.postMessage({ground,bodies:model.bodies,account,fall,pile,control,delta});
 }catch(e){self.postMessage({error:e.message});}
};
