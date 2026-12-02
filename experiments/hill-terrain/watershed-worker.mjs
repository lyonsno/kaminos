import {makeWatershed} from './watershed.mjs';
import {decodeFormation} from './formation.mjs';
self.onmessage=async ({data})=>{
 try{
  const response=await fetch(new URL('./cache/pastoral-hill-tors.hill',import.meta.url));
  if(!response.ok)throw Error('Could not load pastoral formation: '+response.status);
  const section=makeWatershed(decodeFormation(await response.arrayBuffer()),data);
  self.postMessage(section,[section.model.particles.buffer,section.ground.heights.buffer,section.ground.cover.buffer]);
 }catch(error){self.postMessage({error:error.message});}
};
