import {createBank,cutBank,depositLoad} from './connected-bank.mjs';
import {settleHeadland} from './headland-fall.mjs';

export const experimentPulses=8;
export const reaches={short:2,long:10};
const clock=()=>performance.now();

export async function runBankHistory(device,{resolution=97,reach,pulses=experimentPulses},emit){
 const start=clock(),bank=createBank(resolution),g=bank.ground;
 await emit({kind:'formation',resolution,reach,pulses,plates:bank.plates.size,
  sourceCells:bank.plateAt.filter(Boolean).length,constructionMs:clock()-start,
  ground:{n:g.n,dx:g.dx,dz:g.dz,x0:g.x0,z0:g.z0},heights:Array.from(bank.initial)});
 for(let pulse=1;pulse<=pulses;pulse++){
  const time=clock(),{released,...cut}=cutBank(bank,reach);
  const cutMs=clock()-time;
  bank.model.bodies.push(...released);
  const {bodies}=bank.model;
  const shapes=released.map(b=>({id:b.id,mass:b.mass,vertices:Array.from(b.solid.positions)}));
  await emit({kind:'cut',pulse,...cut,cutMs,activeBodies:bodies.length,shapes,
   scar:Array.from(g.scar),heights:Array.from(g.heights),poses:bodies.map(b=>[b.id,...b.position,...b.rotation])});
  let physicalSeconds=0,steps=0,setupMs=0,advanceMs=0,snapshotMs=0,solverBytes=0;
  const exportedIds=[];
  if(bodies.length){
   const fall=await settleHeadland(device,bank,async({frame,...sample})=>{
    await emit({kind:'motion',pulse,...sample,poses:frame.poses});
   });
   ({setupMs,advanceMs,snapshotMs,solverBytes,steps}=fall);
   physicalSeconds=fall.frames.at(-1).t;
   const survivors=[];
   bodies.forEach((body,i)=>{
    if(fall.exported[i]){exportedIds.push(body.id);return;}
    const p=fall.frames.at(-1).poses[i];body.position=p.slice(0,3);body.rotation=p.slice(3);survivors.push(body);
   });
   // Each pulse starts from the certified rest window. Survivors remain in
   // the next contact solve, since erosion may remove their support too.
   bank.model.bodies=survivors;
  }
  const runoffStart=clock(),{flow,...fines}=depositLoad(bank);
  await emit({kind:'deposit',pulse,exportedIds,physicalSeconds,steps,setupMs,advanceMs,snapshotMs,solverBytes,
   runoffMs:clock()-runoffStart,fines,heights:Array.from(g.heights),flow:Array.from(flow),
   poses:bank.model.bodies.map(b=>[b.id,...b.position,...b.rotation])});
 }
}
