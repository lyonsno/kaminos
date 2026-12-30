import {shape,pose,drives,joints,size,restQ,sternum,thorax,abdomen} from './body.mjs';
import {layout,pathLength,polygon,vec,add,dot} from './links.mjs';
import {task} from './task.mjs';
import {chestDrives,drivesFor,chestSettings,recoilModel,recoil} from './chest.mjs';
import {inertia,integrate} from './dynamics.mjs';

const base=layout(restQ(),vec());
const reference=base.nodes;
const pads=new Map(base.contacts.map(c=>[c.name,c.pad]));
const isSeed=x=>Number.isSafeInteger(x)&&x>=0;
const baseArea=polygon(reference,thorax).area, bellyArea=polygon(reference,abdomen).area;
const dt=1/task.hz, h=dt*shape.timeScale;
// Stable descriptive checksums for replay compatibility.
function fingerprint(value) {
  let code=2166136261;
  for(const c of JSON.stringify(value)) code=Math.imul(code^c.charCodeAt(0),16777619);
  return (code>>>0).toString(16);
}
const identity={schema:'hector.state/02.1',backend:'cpu-f64',units:'L=M=g=1, seconds on playback',
  bodyHash:fingerprint({shape,joints,drives,thorax,abdomen,sternum}),taskHash:fingerprint(task)};
const clip=(x,min,max)=>Math.max(min,Math.min(max,x));
const areas={lung:baseArea,wall:polygon(reference,recoilModel.cage).area};
function bodyIdentity(chest){
  if(chest===undefined)return identity;
  return {...identity,schema:'hector.state/03.1',
    bodyHash:fingerprint({shape,joints,drives:chestDrives,thorax,abdomen,sternum,chest,recoilModel}),chest};
}
const cableRest=chestDrives.map(t=>t.l0??pathLength(reference,t.path).length);
const jointList=Object.entries(joints);
const commandIndex=new Map(chestDrives.map((d,i)=>[d.name,i]));

export function updateGas(gas,area,seconds) {
  if(!(gas>0 && area>0)) throw Error('Invalid gas or area');
  return area+(gas-area)*Math.exp(-task.conductance*baseArea*seconds/area);
}

export function credit(s,exchange) {
  const r=s.phase;
  const sign=Math.sign(exchange);
  if(sign===0) return;
  if(!r.dir) r.dir=sign;
  if(sign!==r.dir) {
    r.pending+=Math.abs(exchange);
    if (r.pending<task.hysteresis*baseArea) return;
    if (sign<0 && r.volume>s.dead) r.inspired=true;
    r.volume=0;r.dir=sign;exchange=sign*r.pending;r.pending=0;
  } else if(r.pending) {
    // Until reversal is confirmed, returning to the previous extremum
    // retraces gas already counted on this stroke.
    const cancelled=Math.min(Math.abs(exchange),r.pending);
    r.pending-=cancelled;
    exchange-=sign*cancelled;
  }
  const before=r.volume;
  r.volume+=Math.abs(exchange);
  if (sign<0) {
    s.expired-=exchange;
    if (r.inspired && before<=s.dead && r.volume>s.dead) {s.cycles++;r.inspired=false;}
    return;
  }
  const intake=Math.max(0,r.volume-s.dead)-Math.max(0,before-s.dead);
  s.fresh+=intake;
  s.reserve=Math.min(s.capacity,s.reserve+intake/baseArea);
}

export function stored(length,rest,k,limit) {
  const e=Math.max(0,length-rest),linear=Math.min(limit/k,e);
  return .5*k*linear*linear+limit*(e-linear);
}

export function hold(stance,chest) {
  // Inverse statics only on the initial diagnostic geometry. After that
  // these are constant cable excitations. Nothing tracks a world pose.
  const q=pose(stance),g=layout(q,vec(),chest?.contents),{f,com}=inertia(g,vec(),h);
  const front=stance==='low'?com.x/g.nodes.leftSlide.x:0;
  const t=stance==='high'?clip((com.x-shape.heel)/(shape.foot-2*shape.soleRadius),0,1):.34;
  for(const side of ['left','right']) {
    for(const [id,weight] of [['Heel',(1-front)*(1-t)],['Toe',(1-front)*t],['Palm',front*.5],['Tip',front*.5]])
      add(f,g.nodes[side+id].jy,weight*.5);
  }
  const a=drivesFor({chest}).map(()=>0);
  for(let i=0;i<drives.length;i+=2) {
    const d=drives[i];if(!d.keys) break;
    const j=joints[d.keys.at(-1)],offset=q[j.index]-j.rest;
    const torque=j.k*offset-f[j.index];
    const needed=torque/d.r+d.k*d.r*offset;
    const sign=needed>=0?1:-1;
    a[i+(sign<0?1:0)]=clip((Math.abs(needed)/d.k+sign*d.r*offset)/(d.shortening*d.l0),0,1);
  }
  return a;
}

export function create({stance='low',seed=1,chest}={}) {
  if(chest!==undefined)chest=chestSettings(chest);
  if(!isSeed(seed)) throw Error('Expected a nonnegative integer seed');
  const q=pose(stance),action=hold(stance,chest),capacity=task.basal*task.reserveSeconds;
  return {...bodyIdentity(chest),seed,rng:seed,stance,tick:0,q,v:q.map(()=>0),action,activation:action.slice(),
    dead:baseArea*task.deadSpace,gas:baseArea,flow:0,reserve:capacity/2,capacity,strength:1,
    phase:{dir:0,pending:0,volume:0,inspired:false},cycles:0,expired:0,fresh:0,work:0,effort:0,
    warmStarts:[],controller:null,adaptation:null,contacts:[],failure:null};
}
export function applyAction(s,edit) {
  const next=s.action.slice();
  if (!edit || typeof edit!=='object'||(Array.isArray(edit)&&edit.length!==next.length)) throw Error('Expected action vector or named patch');
  for(const [name,x] of Object.entries(edit)){
    const i=Array.isArray(edit)?Number(name):commandIndex.get(name);
    if(i===undefined||i>=next.length||!Number.isFinite(x)||x<0||x>1) throw Error('Invalid action '+name);
    next[i]=x;
  }
  s.action=next;
}

function cable(s,nodes,t,i) {
  let length=t.l0,gradient=vec();
  if(t.path) {
    ({length,gradient}=pathLength(nodes,t.path));
  } else for(const key of t.keys) {
    const j=joints[key];
    length-=t.r*(s.q[j.index]-j.rest);
    gradient[j.index]=-t.r;
  }
  const rate=dot(gradient,s.v),rest=cableRest[i]*(1-t.shortening*s.activation[i]);
  const raw=t.k*(length-rest)+t.c*rate,limit=t.limit*s.strength;
  const tension=clip(raw,0,limit);
  return {name:t.name,length,gradient,rate,rest,tension,slack:tension===0,limit};
}

// Optional external hand forces. A soft, saturating spring in each world
// direction pulls through the node Jacobian. The same implicit solve handles
// resistance, inertia and floor contact. No hand is present in an ordinary run.
export function handForce(delta,velocity) {
  const t=Math.tanh(delta/.16);
  return {force:2.4*t-.56*velocity,k:15*(1-t*t),d:.56};
}
function dynamics(s,g,pulls) {
  const {nodes}=g,system=inertia(g,s.v,h);
  const {A,f,force}=system;
  for(const [,j] of jointList) {
    const i=j.index,x=s.q[i],v=s.v[i],beyond=x-clip(x,j.low,j.high);
    const k=j.k+(beyond?j.k*25+12:0);
    f[i]+=-j.k*(x-j.rest)-(k-j.k)*beyond-(j.d+h*k)*v;
    A[i][i]+=h*(j.d+h*k);
  }
  const lung=polygon(nodes,thorax),belly=polygon(nodes,abdomen);
  force(lung.gradient,task.ambient*(s.gas/lung.area-1),task.ambient*s.gas/lung.area**2);
  force(belly.gradient,task.bulk*(1-belly.area/bellyArea),task.bulk/bellyArea);
  if(s.chest)recoil(s.chest,nodes,lung,areas,force);
  for(const path of sternum) {
    const {length,gradient}=pathLength(nodes,path);
    force(gradient,-28*(length-pathLength(reference,path).length)-.18*dot(gradient,s.v),28,.18);
  }
  for(const [i,t] of drivesFor(s).entries()) {
    const old=cableRest[i]*(1-t.shortening*s.activation[i]);
    const gap=s.action[i]-s.activation[i];
    s.activation[i]+=gap*(-Math.expm1(-dt/(gap>0?task.rise:task.fall)));
    const {length,gradient,tension,limit,rest}=cable(s,nodes,t,i);
    const work=stored(length,rest,t.k,limit)-stored(length,old,t.k,limit);
    s.work+=Math.max(0,work);
    const loaded=tension>0&&tension<limit;
    force(gradient,-tension,loaded?t.k:0,loaded?t.c:0);
  }
  if(pulls) for(const pull of pulls) {
    const node=nodes[pull.node];
    for(const axis of ['x','y']) {
      const j=node['j'+axis];
      const hand=handForce(pull[axis]-node[axis],dot(j,s.v));
      force(j,hand.force,hand.k,hand.d);
    }
  }
  integrate(s,g,system,h);
}

function tick(s,pulls) {
  const before=s.work;
  dynamics(s,layout(s.q,s.v,s.chest?.contents),pulls);
  const nodes=layout(s.q,s.v,s.chest?.contents).nodes,lung=polygon(nodes,thorax);
  polygon(nodes,abdomen);
  const next=updateGas(s.gas,lung.area,dt),exchange=next-s.gas;
  s.gas=next;s.flow=exchange/dt;
  const effort=dotActivation(s.activation);
  s.effort+=dt*effort;
  s.reserve=Math.max(0,s.reserve-dt*(task.basal+task.effort*effort)-task.work*(s.work-before));
  credit(s,exchange);
  s.strength=clip(s.strength+(s.reserve>0?1:-1)*dt*(1-task.minimumStrength),task.minimumStrength,1);
  s.tick++;
}
// Keep the original unit cost per drive when two extra cables are present.
function dotActivation(a) {return a.reduce((sum,x)=>sum+x*x,0)/drives.length;}
export function step(s,ticks=1,pulls=null) {
  if(!Number.isSafeInteger(ticks)||ticks<0) throw Error('Expected whole physics ticks');
  if(s.failure) throw Error(s.failure.message);
  try {for(let i=0;i<ticks;i++) tick(s,pulls);}
  catch(error) {s.failure={tick:s.tick,message:error.message};throw error;}
  return s;
}

export function inspect(s) {
  const g=layout(s.q,s.v,s.chest?.contents),lung=polygon(g.nodes,thorax),belly=polygon(g.nodes,abdomen);
  const loads={leftFoot:0,rightFoot:0,leftHand:0,rightHand:0,other:0};
  for(const c of s.contacts) loads[c.pad??'other']+=c.normal/h;
  return {...snapshot(s),loads,com:inertia(g,s.v,h).com,pressure:s.gas/lung.area,area:lung.area,belly:belly.area,
    nodes:Object.fromEntries(Object.entries(g.nodes).map(([k,{x,y}])=>[k,{x,y}])),
    ...(s.chest?{respiration:{...recoil(s.chest,g.nodes,lung,areas),abdominalPressure:task.bulk*(1-belly.area/bellyArea),
      cargo:g.cargo?{x:g.cargo.x,y:g.cargo.y}:null}}:{}),
    cables:drivesFor(s).map((t,i)=>{const {gradient,...c}=cable(s,g.nodes,t,i);return {...c,arms:Array.from(gradient,x=>-x)};})};
}
export const snapshot=s=>structuredClone(s);
export function restore(saved) {
  const chest=saved?.chest===undefined?undefined:chestSettings(saved.chest);
  if(chest&&Object.keys(saved.chest).length!==Object.keys(chest).length)throw Error('Incomplete chest settings');
  const expected=bodyIdentity(chest);
  for(const key of Object.keys(identity))if(saved?.[key]!==expected[key])throw Error('Snapshot identity mismatch');
  const count=drivesFor(saved).length;
  const finite=(a,n,min=-Infinity,max=Infinity)=>Array.isArray(a)&&a.length===n&&
    Array.from(a).every(x=>Number.isFinite(x)&&x>=min&&x<=max);
  const p=saved.phase;
  if (!isSeed(saved.seed)||saved.rng!==saved.seed||!Number.isFinite(saved.strength)||
      !finite(saved.q,size)||!finite(saved.v,size)||!finite(saved.activation,count,0,1)||
      !finite(saved.action,count,0,1)||!Number.isSafeInteger(saved.tick)||saved.tick<0||
      !p||![-1,0,1].includes(p.dir)||typeof p.inspired!=='boolean'||
      !finite([p.volume,p.pending,saved.expired,saved.fresh,saved.work,saved.effort,saved.reserve],7,0)||
      !Number.isFinite(saved.flow)||!(saved.gas>0&&Number.isFinite(saved.gas))||
      !Number.isSafeInteger(saved.cycles)||saved.cycles<0||saved.dead!==baseArea*task.deadSpace||
      saved.capacity!==task.basal*task.reserveSeconds||saved.reserve>saved.capacity||
      !(saved.strength>=task.minimumStrength&&saved.strength<=1)||
      !['low','high'].includes(saved.stance)||!Array.isArray(saved.contacts)||saved.failure!==null||
      saved.contacts.some(c=>!c||!pads.has(c.name)||c.pad!==pads.get(c.name)||!(c.normal>0)||
        ![c.normal,c.tangent,c.slip].every(Number.isFinite))||
      saved.adaptation!==null||saved.controller!==null||!Array.isArray(saved.warmStarts)||saved.warmStarts.length)
    throw Error('Invalid diagnostic snapshot state');
  const nodes=layout(saved.q,saved.v,chest?.contents).nodes;
  polygon(nodes,thorax);polygon(nodes,abdomen);
  return structuredClone(saved);
}
export const fork=s=>restore(snapshot(s));
export function replay(saved,edits) {
  const s=restore(saved);
  for(const {action,ticks} of edits) {applyAction(s,action);step(s,ticks);}
  return s;
}
