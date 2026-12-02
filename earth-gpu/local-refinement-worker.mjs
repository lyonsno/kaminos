import {solveFineJob} from './local-refinement.mjs';

self.addEventListener('message',event=>{
 try{self.postMessage({groups:solveFineJob(event.data)});}
 catch(error){self.postMessage({error:error.message});}
});
