import {regionHistory} from './region.mjs';
self.onmessage=({data})=>{
 try{self.postMessage({history:regionHistory(data,seconds=>self.postMessage({seconds}))});}
 catch(error){self.postMessage({error:String(error.message??error)});}
};
