import {hillside,middleBed,cutRows} from './strata-source.mjs';
import {resolveCut,seatLedge} from './strata-support.mjs';
import {depositWorld} from './strata-fall.mjs';

export const defaults={depth:5,reach:6,location:0,jointOffset:-.6,seed:47};
export {bankWaterGrid,bankSolids} from './strata-storm.mjs';

export function ledgeHistory(input={}, mode='local', sample=false, {contactFeedback=true}={}) {
  const recipe={...defaults,...input};
  const {seed,depth,reach,location,jointOffset}=recipe;
  if(!Number.isInteger(seed)||seed<0||seed>4294967295 || !Number.isFinite(depth)||depth<0||depth>6.5 ||
     !Number.isFinite(reach)||reach<0||reach>15 || !Number.isFinite(location)||Math.abs(location)>7.5 ||
     !Number.isFinite(jointOffset)||Math.abs(jointOffset)>.85 || !['whole','local'].includes(mode))throw Error('Invalid hillside cut');
  const source=hillside(recipe), rows=cutRows(source,reach,location);
  const front=source.strips.map(()=>1.8),middle=source.strips.map((_,row)=>middleBed(row,0,seed));
  const state={front,broken:new Set(),gone:new Set()};
  seatLedge(source,state);
  const checked=new Set(),cutIds=new Set(),failures=[],released=[],events=[];
  let contact=null,peakDemand=0,stepChecked=new Set();
  const frames=[];
  const save=(kind,d)=>{
    if(!sample)return;
    const bodies=contact?.snapshot()??[];
    frames.push({kind,depth:d,faces:front.slice(),groups:bodies.map(b=>b.ids),poses:bodies.map(b=>b.pose),
      origins:bodies.map(b=>b.origin),missing:[...state.gone],released:released.length,broken:state.broken.size,checked:stepChecked.size});
  };
  save('Intact hillside',0);
  // Same excavation increments in both traversals. Rebuild only changed weak
  // strips. Dirty upper solids are found from the intersected source strips.
  const increments=Math.ceil(depth/.25);
  for(let step=1;step<=increments;step++){
    const d=Math.min(depth,step*.25),dirty=new Set();
    for(const row of rows){
      const old=front[row];front[row]=1.8-d;
      middle[row]=middleBed(row,d,seed);
      contact?.replace(middle[row]);
      for(const slab of source.strips[row]){
        if(slab.b>front[row]&&slab.a<old&&!state.gone.has(slab.id))dirty.add(slab.id);
      }
    }
    for(const id of dirty)cutIds.add(id);
    const inspected=new Set(),solved=new Set(),loaded=new Set(),contactSolved=new Set();
    stepChecked=inspected;
    const breaks=[],newIds=[],impactReleased=[],impactFailures=[];
    let beddedResponseM=0;
    function resolve(dirtyIDs,fromContact=false){
      const result=resolveCut(source,state,dirtyIDs,mode);
      for(const id of result.checked){checked.add(id);inspected.add(id);}
      for(const id of result.solved){solved.add(id);if(fromContact)contactSolved.add(id);}
      failures.push(...result.failures);breaks.push(...result.failures);
      if(fromContact)impactFailures.push(...result.failures);
      peakDemand=Math.max(peakDemand,result.maxDemand);
      beddedResponseM=Math.max(beddedResponseM,result.beddedResponseM);
      if(result.freed.length&&!contact)contact=depositWorld([...source.bench,...middle,...source.soil,...source.slabs]);
      for(const ids of result.freed){
        released.push(...ids);newIds.push(...ids);
        if(fromContact)impactReleased.push(...ids);
        contact.detach(ids.map(id=>source.slabs[id]));
      }
    }
    resolve(dirty);
    contact?.settle(()=>save('Rockfall',d),loads=>{
      if(!contactFeedback)return;
      const changed=new Set(),prior=state.contactLoads??new Map();
      for(const [id,load] of loads){
        loaded.add(id);
        if(!prior.has(id)||load.some((v,j)=>v!==prior.get(id)[j]))changed.add(id);
      }
      for(const id of prior.keys())if(!loads.has(id)&&!state.gone.has(id))changed.add(id);
      state.contactLoads=loads;
      if(changed.size)resolve(changed,true);
    });
    events.push({depth:d,failures:breaks,released:newIds,checked:inspected.size,solved:solved.size,beddedResponseM,
      solvedOutsideCut:[...solved].filter(id=>!dirty.has(id)),loadedByContact:[...loaded],
      contactSolved:[...contactSolved],contactReleased:impactReleased,contactFailures:impactFailures});
    save('After excavation',d);
  }
  const bodies=contact?.snapshot()??[];
  return {mode,recipe,checked:[...checked].sort((a,b)=>a-b),cutIds:[...cutIds],released,failures,peakDemand,events,
    attached:source.slabs.filter(s=>!state.gone.has(s.id)).map(s=>s.id),deposit:bodies,rest:bodies.map(b=>[b.ids[0],b.pose]),frames,
    initialCount:source.slabs.length, releasedVolume:released.reduce((v,id)=>v+source.slabs[id].volume,0),
    exported:released.filter(id=>!bodies.some(b=>b.ids.includes(id)))};
}

export function compareLedge(recipe) {
  return {whole:ledgeHistory(recipe,'whole'),local:ledgeHistory(recipe,'local')};
}
