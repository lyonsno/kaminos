import {solveFineJob} from './local-refinement.mjs';
import {prepareWorkedIntegral} from './worked-earth-integral.mjs';

self.addEventListener('message',event=>{
 try{
  const {source,previous,poses}=event.data;
  self.postMessage(source
   ?{integral:prepareWorkedIntegral(source,previous,poses)}
   :{groups:solveFineJob(event.data)});
 }
 catch(error){self.postMessage({error:error.message});}
});
