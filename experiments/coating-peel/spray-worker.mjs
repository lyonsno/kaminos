import {deposit,cure} from './spray-cure.mjs';
self.onmessage=({data:seed})=>{
  try{
    const wet=deposit(seed),short=cure(wet,'short').film,long=cure(wet,'long').film;
    self.postMessage({wet,short,long},[wet.buffer,short.buffer,long.buffer]);
  }catch(e){self.postMessage({failure:e.message});}
};
