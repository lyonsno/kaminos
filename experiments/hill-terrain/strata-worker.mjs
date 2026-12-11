import {ledgeHistory} from './strata.mjs';

self.onmessage=({data})=>{
  try {self.postMessage({history:ledgeHistory(data.recipe,data.mode,true)});}
  catch(error){self.postMessage({error:error.message});}
};
