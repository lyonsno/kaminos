// Attention's short prediction of a perceived neighbour crossing the intended
// route. This requests pace; the movement owner keeps destination, foot phase,
// contact and the decision about how a committed step finishes.
export function createEncounterEngagement({horizonSeconds=1.5,memorySeconds=.8,resumeSeconds=.35,clearanceFraction=.25}={}){
 for(const [key,value]of Object.entries({horizonSeconds,memorySeconds,resumeSeconds,clearanceFraction}))if(!Number.isFinite(value)||value<0||key==='horizonSeconds'&&value===0)throw Error(`Invalid encounter ${key}`);
 const tracks=new Map();let lastTime=null,pace=1,yielding=false,commitment=null,commitmentExpired=false,lastReason='no perceived creature';
 const finite=(p,n)=>Array.isArray(p)&&p.length===n&&Array.from(p).every(Number.isFinite);
 const copy=value=>structuredClone(value);
 function update({time,position,route,observed=[]}){
  if(!Number.isFinite(time)||lastTime!==null&&time<lastTime||!finite(position,3))throw Error('Encounter requires finite monotone time and world position');
  if(!finite(route?.velocity,2)||!Number.isFinite(route.radius)||route.radius<=0)throw Error('Encounter requires intended world xz velocity and positive body radius');
  const ids=new Set();
  for(const peer of observed){
   if(typeof peer.id!=='string'||!peer.id||ids.has(peer.id)||!finite(peer.point,3)||!Number.isFinite(peer.radius)||peer.radius<=0)throw Error('Encounter requires unique perceived creature ids, finite points and positive radii');
   ids.add(peer.id);
  }
  const dt=lastTime===null?0:time-lastTime;lastTime=time;
  // Expiry applies to the old observation before a fresh sample can replace
  // its timestamp or inherit its obstruction state.
  let expired=false;
  for(const [id,track]of tracks)if(time>=track.time+memorySeconds){tracks.delete(id);expired=true;if(commitment===id)commitmentExpired=true;}
  for(const [id,track]of tracks)if(!ids.has(id))track.continuous=false;
  for(const peer of observed){
   const prior=tracks.get(peer.id),elapsed=prior?time-prior.time:0;
   // The point is current. A missed step or edit invalidates the
   // difference, independently of a still remembered obstruction.
   if(prior&&peer.motionGap)prior.continuous=false;
   const velocity=prior?.continuous&&elapsed>0?[(peer.point[0]-prior.point[0])/elapsed,(peer.point[2]-prior.point[2])/elapsed]:elapsed===0&&prior?.continuous?prior.velocity:null;
   const velocityInterval=prior?.continuous&&elapsed>0?elapsed:elapsed===0&&prior?.continuous?prior.velocityInterval:1;
   tracks.set(peer.id,{id:peer.id,point:[...peer.point],radius:peer.radius,time,velocity,velocityInterval,continuous:true,obstruction:prior?.obstruction??false});
  }
  const predictions=[];
  for(const [id,track]of tracks){
   const age=time-track.time;
   const point=[...track.point];if(track.velocity){point[0]+=track.velocity[0]*age;point[2]+=track.velocity[1]*age;}
   const delta=[point[0]-position[0],point[2]-position[2]],distance=Math.hypot(...delta),radius=(route.radius+track.radius)*(1+clearanceFraction);
   const relative=(track.velocity??[0,0]).map((v,i)=>v-route.velocity[i]),speed2=relative.reduce((s,v)=>s+v*v,0),dot=delta.reduce((s,v,i)=>s+v*relative[i],0);
   const timeToClosest=speed2>0?Math.max(0,Math.min(horizonSeconds,-dot/speed2)):0;
   const miss=Math.hypot(...delta.map((v,i)=>v+relative[i]*timeToClosest));
   // First sight cannot invent a moving crossing. A previously established
   // obstruction does not become clear just because a gap erased velocity:
   // retain its yield while its observed place still occupies the route.
   const motionUncertain=track.velocity===null;
   // Scale arithmetic roundoff by the world coordinates and interval used to
   // estimate velocity, so rotated parallel travel remains nonclosing.
   const closingRoundoff=16*Number.EPSILON*Math.max(1,distance)*Math.max(1,Math.abs(point[0]),Math.abs(point[2]),Math.abs(position[0]),Math.abs(position[2]),...route.velocity.map(Math.abs),...(track.velocity??[]).map(Math.abs))/track.velocityInterval;
   const closing=dot < -closingRoundoff;
   const crossing=closing&&(distance<radius||Boolean((!motionUncertain||track.obstruction)&&miss<radius&&timeToClosest>0));
   // Extrapolated separation may recover pace, but cannot erase the prior
   // obstruction before a fresh observation or the track's actual expiry.
   if(ids.has(id)||crossing)track.obstruction=crossing;
   let entry=0;
   if(crossing&&distance>=radius){const discriminant=dot*dot-speed2*(distance*distance-radius*radius);entry=Math.max(0,(-dot-Math.sqrt(Math.max(0,discriminant)))/speed2);}
   predictions.push({id,point,observedAt:track.time,remembered:!ids.has(id),confidence:age===0?1:Math.max(0,1-age/Math.max(memorySeconds,Number.EPSILON)),velocityKnown:!motionUncertain,motionUncertain,velocity:track.velocity?[...track.velocity]:null,distance,clearance:radius,timeToClosest,miss,timeToEntry:entry,closing,crossing,speedScale:crossing?Math.min(1,entry/horizonSeconds):1});
  }
  predictions.sort((a,b)=>a.speedScale-b.speedScale||a.distance-b.distance||a.id.localeCompare(b.id));
  const crossing=predictions.find(p=>p.crossing),wasYielding=yielding;
  // Recovery belongs to the crossing that caused the yield, even when a
  // closer bystander remains visible. A new crossing may take over.
  const target=crossing??(commitment?(commitmentExpired?null:predictions.find(p=>p.id===commitment)):predictions[0])??null;
  yielding=Boolean(crossing);
  let phase;
  if(yielding){commitment=target.id;commitmentExpired=false;pace=Math.min(pace,target.speedScale);phase='yielding';lastReason=target.motionUncertain&&target.distance>=target.clearance?'crossing motion unknown':target.remembered?'predicted crossing after sight loss':target.distance<target.clearance?'perceived proximity':'observed crossing';}
  else{
   pace=resumeSeconds>0?Math.min(1,pace+dt/resumeSeconds):1;
   phase=wasYielding||pace<1?'resuming':target?'watching':'wandering';
   if((commitment||expired)&&!target)lastReason='observation expired';else if(target)lastReason=target.motionUncertain?'motion unknown':target.distance<target.clearance?'proximity not closing':target.remembered?'predicted route clear':'observed route clear';else lastReason='no perceived creature';
  }
  // Presence alone must not pin a familiar peer in gaze. Only the active
  // crossing and its pace recovery sustain the encounter's watch feedback.
  const watch=target&&(yielding||pace<1)?{id:target.id,point:[...target.point],remembered:target.remembered,observedAt:target.observedAt,expiresAt:target.observedAt+memorySeconds,confidence:target.confidence}:null;
  const state={phase,id:target?.id??commitment,hold:false,speedScale:pace,destination:null,preserveDestination:true,reason:lastReason,
   watch,prediction:target?copy(target):null};
  if(!yielding&&pace===1){commitment=null;commitmentExpired=false;}
  return state;
 }
 function reset(){tracks.clear();lastTime=null;pace=1;yielding=false;commitment=null;commitmentExpired=false;lastReason='no perceived creature';}
 return Object.freeze({update,reset});
}

// Supply current world-space body observations as interest candidates. The
// existing attention controller owns the field-of-view/range gate; these live
// candidates are not themselves perceived observations. Actor ids are stable
// across room reconstruction; native scene registration ids need not be.
export function creatureInterests({selfId,peers,interest=1,noticeRadius=3}){
 if(typeof selfId!=='string'||!selfId||!Array.isArray(peers)||!Number.isFinite(interest)||interest<0||!Number.isFinite(noticeRadius)||noticeRadius<=0)throw Error('Creature interests require an observer, peers, interest and notice radius');
 const ids=new Set();
 return peers.flatMap(peer=>{
  if(typeof peer.id!=='string'||!peer.id||ids.has(peer.id))throw Error('Creature interests require unique stable actor ids');ids.add(peer.id);
  if(peer.id===selfId||peer.mounted===false)return [];
  if(!Array.isArray(peer.point)||peer.point.length!==3||!Array.from(peer.point).every(Number.isFinite)||!Number.isFinite(peer.radius)||peer.radius<=0)throw Error('Creature interest requires a current world point and positive body radius');
  return [{id:`creature:${peer.id}`,kind:'creature',peerId:peer.id,label:peer.label??peer.id,point:[...peer.point],radius:peer.radius,interest,noticeRadius,approach:false,sensed:peer.sensed!==false}];
 });
}
