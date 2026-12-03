import {bankSourceDigest} from './bank-record.mjs';
import {createBank,cutBank,depositLoad} from './connected-bank.mjs';
import {reaches,experimentPulses,runBankHistory} from './connected-history.mjs';

self.onmessage=async({data:{name,solve,pile}})=>{
 let device;
 try{
  if(!Object.hasOwn(reaches,name))throw Error('Unknown headland reach');
  const reach=reaches[name];
  if(solve&&pile==='removed')throw Error('Native rockfall requires keeping the released rocks');
  if(solve){
   const adapter=await navigator.gpu?.requestAdapter();
   if(!adapter)throw Error('The rockfall requires WebGPU');
   device=await adapter.requestDevice({requiredLimits:{maxStorageBuffersPerShaderStage:adapter.limits.maxStorageBuffersPerShaderStage}});
   let motion=[];
   try{
    await runBankHistory(device,{reach},async event=>{
     if(event.kind==='motion'){
      motion.push([event.t,...event.poses]);
      self.postMessage({progress:{pulse:event.pulse,t:event.t,moving:event.moving}});
     }else{
      if(event.kind==='deposit'&&motion.length){self.postMessage({motion});motion=[];}
      self.postMessage({event});
     }
    });
   }finally{if(motion.length)self.postMessage({motion});}
   self.postMessage({done:true,source:'Live WebGPU history'});return;
  }
  const bank=createBank(),g=bank.ground;
  const formation={kind:'formation',reach,resolution:g.n,pulses:experimentPulses,
   ground:{n:g.n,dx:g.dx,dz:g.dz,x0:g.x0,z0:g.z0},heights:bank.initial};
  self.postMessage({event:formation});
  if(pile==='removed'){
   for(let pulse=1;pulse<=experimentPulses;pulse++){
    const {released,...cut}=cutBank(bank,reach);
    const shapes=released.map(b=>({id:b.id,vertices:b.solid.positions}));
    self.postMessage({event:{kind:'cut',pulse,...cut,scar:g.scar,heights:g.heights,shapes,
     poses:released.map(b=>[b.id,...b.position,...b.rotation])}});
    const {flow,...fines}=depositLoad(bank);
    self.postMessage({event:{kind:'deposit',pulse,heights:g.heights,poses:[],flow,fines}});
   }
   self.postMessage({done:true,stageOnly:true,source:'Rocks removed at release · computed runoff'});return;
  }
  const response=await fetch(new URL('./cache/connected-bank-'+name+'.json.gz',import.meta.url));
  if(response.ok){
   const blob=await response.blob();
   const first=new Uint8Array(await blob.slice(0,2).arrayBuffer());
   const bytes=first[0]===31&&first[1]===139?blob.stream().pipeThrough(new DecompressionStream('gzip')):blob.stream();
   const record=await new Response(bytes).json();
   const digest=await bankSourceDigest(new URL('./connected-history.mjs',import.meta.url));
   const stageOnly=validateHistory(record,name,formation,bank,digest);
   for(const e of record.events)if(e.kind==='cut'||e.kind==='deposit')self.postMessage({event:e});
   self.postMessage({done:true,stageOnly,source:stageOnly?'Recorded stages only · motion samples unavailable':record.failure?'Recorded fall failed · pulse '+record.failure.pulse+' · '+record.failure.reason+' · last finite sample '+record.failure.seconds+' s':'Recorded native WebGPU history · '+record.revision.slice(0,9)});return;
  }
  if(response.status!==404)throw Error('Reading the recorded formation returned HTTP '+response.status);
  const {released,...cut}=cutBank(bank,reach);
  self.postMessage({event:{kind:'cut',pulse:1,...cut,scar:g.scar,heights:g.heights,shapes:released.map(b=>({id:b.id,vertices:b.solid.positions})),
   poses:released.map(b=>[b.id,...b.position,...b.rotation])}});
  self.postMessage({done:true,source:'First cut only · no recorded fall available'});
 }catch(e){self.postMessage({error:e.message});}
 finally{device?.destroy();}
};

function sameValues(recorded,expected){
 return recorded?.length===expected.length&&expected.every((value,i)=>value===recorded[i]);
}

function validateHistory(record,name,formation,bank,digest){
 if(record.name!==name||record.reach!==formation.reach||record.resolution!==formation.resolution||
    record.pulses!==experimentPulses||record.adapter?.route!=='webgpu'||!/^[0-9a-f]{40}$/.test(record.revision)||record.sourceDigest!==digest)throw Error('Wrong reach or source in baked history');
 const stages=record.events.filter(e=>e.kind==='cut'||e.kind==='deposit'),N=formation.heights.length;
 const initial=record.events.find(e=>e.kind==='formation');
 if(initial?.heights.length!==N||initial.heights.some((v,i)=>v!==formation.heights[i])||
  (record.failure?stages.length!==2*record.failure.pulse-1||stages.length>=2*experimentPulses:stages.length!==2*experimentPulses))throw Error('Incomplete or stale headland history');
 const first=cutBank(bank,record.reach),observed=stages[0];
 if(observed.capKg!==first.capKg||observed.shapes?.length!==first.released.length||
  !sameValues(observed.heights,bank.ground.heights)||!sameValues(observed.scar,bank.ground.scar)||
  observed.poses?.length!==first.released.length||
  first.released.some((b,i)=>observed.shapes[i].id!==b.id||observed.shapes[i].mass!==b.mass||
   !sameValues(observed.shapes[i].vertices,b.solid.positions)||
   !sameValues(observed.poses[i],[b.id,...b.position,...b.rotation])))throw Error('Recorded first cut differs from the current bed');
 const available=new Set(),seen=new Set();
 for(const [i,e] of stages.entries()){
  if(e.kind!==(i%2?'deposit':'cut')||e.pulse!==1+(i>>1)||e.heights?.length!==N||!e.heights.every(Number.isFinite))
   throw Error('Invalid headland history frame');
  if(e.kind==='cut'){
   if(!(e.scar?.length===N&&e.capKg>=0&&e.checkedPlates>=0&&e.cutMs>=0&&Array.isArray(e.shapes)))throw Error('Incomplete bed release');
   for(const s of e.shapes){
    if(seen.has(s.id)||typeof s.id!=='string'||!(s.mass>0)||!s.vertices?.length||s.vertices.length%9||!s.vertices.every(Number.isFinite))throw Error('Invalid released solid');
    available.add(s.id);seen.add(s.id);
   }
   if(e.motion){
    let previous=0;
    for(const [time,...poses] of e.motion){
     if(!Number.isFinite(time)||time<=previous||poses.length!==e.activeBodies||
      poses.some(p=>p.length!==7||!p.every(Number.isFinite)||Math.abs(Math.hypot(...p.slice(3))-1)>.001))throw Error('Invalid recorded fall sample');
     previous=time;
    }
    const deposit=stages[i+1];
    if(deposit&&e.activeBodies){
     const last=e.motion.at(-1);
     if(!last||last[0]!==deposit.physicalSeconds||deposit.poses.some(p=>{
      const index=e.poses.findIndex(c=>c[0]===p[0]);
      return index<0||!sameValues(last[index+1],p.slice(1));
     }))throw Error('Recorded fall misses the settled rock poses');
    }
   }
   if(e.activeBodies!==available.size)throw Error('Missing active rocks');
  }else{
   if(!Array.isArray(e.exportedIds)||e.flow?.length!==N||!e.flow.every(Number.isFinite)||!['stored','exported','available'].every(k=>Number.isFinite(e.fines?.[k])&&e.fines[k]>=0)||
    !(e.runoffMs>=0)||available.size&&!(e.physicalSeconds>0&&e.steps>0&&e.advanceMs>0))throw Error('Incomplete native settlement or transport');
   for(const id of e.exportedIds)if(!available.delete(id))throw Error('Unknown exported rock');
  }
  if(!Array.isArray(e.poses)||e.poses.length!==available.size||new Set(e.poses.map(p=>p[0])).size!==available.size||
   e.poses.some(p=>!available.has(p[0])||p.length!==8||!p.slice(1).every(Number.isFinite)||Math.abs(Math.hypot(...p.slice(4))-1)>.001))
   throw Error('Incomplete or invalid poses');
 }
 const activeCuts=stages.filter(e=>e.kind==='cut'&&e.activeBodies>0);
 const stageOnly=!record.failure&&activeCuts.length>0&&activeCuts.every(e=>e.motion===undefined);
 if(!stageOnly&&activeCuts.some(e=>!e.motion?.length))throw Error('Missing recorded motion samples');
 if(record.failure){
  const last=stages.at(-1);
  if(!record.failure.reason||last.kind!=='cut'||last.pulse!==record.failure.pulse||
   !last.motion?.length||last.motion.at(-1)[0]!==record.failure.seconds)throw Error('Unverified partial rockfall');
 }
 return stageOnly;
}
