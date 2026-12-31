import {deposit,cure,cureByThickness,primerComparison} from './spray-cure.mjs';

self.onmessage=({data:{seed,comparison}})=>{
  try{
    const {wet,specimens}=form(seed,comparison);
    const fields=[wet,...specimens.flatMap(s=>[s.film,s.cut,...(s.primer?[s.primer]:[])])];
    self.postMessage({wet,specimens},fields.map(a=>a.buffer));
  }catch(e){self.postMessage({failure:e.message});}
};

function form(seed,comparison){
  if(comparison==='primer'){
    const {wet,smooth,ridge}=primerComparison(seed);
    return {wet,specimens:[smooth,ridge]};
  }
  const wet=deposit(seed);
  if(comparison==='mobility')return {wet,specimens:[cure(wet,'long'),cureByThickness(wet)]};
  return {wet,specimens:[cure(wet,'short'),cure(wet,'long')]};
}
