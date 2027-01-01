// Browser workers do not inherit the page import map. Rebuild the bundle with
// npm run build:environment-worker; its Three imports use the same local core.
import {RGBELoader} from '../node_modules/three/examples/jsm/loaders/RGBELoader.js';
self.onmessage=({data:bytes})=>{
 try {
  const {data,width,height}=new RGBELoader().parse(bytes);
  self.postMessage({data,width,height},[data.buffer]);
 } catch(error){self.postMessage({error:error?.message||String(error)});}
};
