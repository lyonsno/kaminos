import {solveFineJob} from './local-refinement.mjs';
import {prepareWorkedIntegral} from './worked-earth-integral.mjs';
import {packSurfaceTriangles} from '../scene-light-visibility.mjs';

self.addEventListener('message',event=>{
 try{
  const {source,previous,poses}=event.data;
  if(!source){
   self.postMessage({groups:solveFineJob(event.data)});
   return;
  }
  const progress=value=>self.postMessage({progress:value});
  const {triangles,...integral}=prepareWorkedIntegral(source,previous,poses,progress);
  progress({stage:'indexing',triangles:triangles.length});
  const packed=packSurfaceTriangles(triangles,integral.materials.length);
  self.postMessage({integral:{...integral,packed}},[packed.nodes.buffer,packed.triangles.buffer]);
 }
 catch(error){self.postMessage({error:error.message});}
});
