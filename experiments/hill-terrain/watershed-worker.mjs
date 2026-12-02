import {makeWatershed} from './watershed.mjs';
import {decodeFormation} from './formation.mjs';
self.onmessage=async ({data})=>{
 try{
  const response=await fetch(new URL('./cache/pastoral-hill-tors.hill',import.meta.url));
  if(!response.ok)throw Error('Could not load pastoral formation: '+response.status);
  const section=makeWatershed(decodeFormation(await response.arrayBuffer()),data);
  const g=section.ground;
  const fields=[...Object.values(g),...Object.values(g.finesBySource??{}),section.model.particles];
  const buffers=fields.filter(ArrayBuffer.isView).map(field=>field.buffer);
  self.postMessage(section,[...new Set(buffers)]);
 }catch(error){self.postMessage({error:error.message});}
};
