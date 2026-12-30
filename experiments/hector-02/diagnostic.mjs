import {create,applyAction,restore,step,inspect} from './cpu.mjs';
import {drivesFor,chestSettings} from './chest.mjs';
import {command,trialsFor,startsHigh,reaches,pairsWithEarly} from './feasibility.mjs';
import {task} from './task.mjs';

// Open-loop commands for the feasibility sandbox only. Never training inputs.
export const lift={'leftHip-':.46,'leftKnee+':.19,'leftAnkle-':.15};
export const plant={'leftHip-':.53,'leftKnee+':.415,'leftAnkle-':.28};
export const crossing=[
  {ticks:120,action:{}},{ticks:96,action:lift},{ticks:120,action:plant},
  {ticks:240,action:{diaphragm:.72}},{ticks:480,action:{diaphragm:0}},
];
const schedule=new Map();
export const endTick=crossing.reduce((at,{ticks,action})=>{
  schedule.set(at,action);
  return at+ticks;
},0);

function bool(value) {
  if(typeof value!=='boolean') throw Error('Expected a boolean switch');
  return value;
}
function plan(input,chest) {
  if(!Object.hasOwn(trialsFor(chest),input?.trial)||typeof input.trial!=='string'||Object.keys(input).length!==1)
    throw Error('Expected one named sandbox trial');
  const sandbox=input.trial;
  return {...fresh({stance:startsHigh(sandbox)?'high':'low',automatic:false,chest}),sandbox};
}
function fresh({stance='low',seed=1,automatic=true,chest}={}) {
  const body=create({stance,seed,chest});
  return {body,automatic:bool(automatic),demo:false,sandbox:null,program:body.action.slice(),
    overrides:{},pulls:[],held:null};
}
const nodes=new Set(Object.keys(inspect(create()).nodes));
function hand(input,body) {
  if(typeof input?.drive==='string') {
    if(!drivesFor(body).some(d=>d.name===input.drive)||!Number.isFinite(input.value)||input.value<0||input.value>1)
      throw Error('Invalid action for held drive');
    return {drive:input.drive,value:input.value};
  }
  if(!nodes.has(input?.node)||!Number.isFinite(input.x)||!Number.isFinite(input.y))
    throw Error('Invalid pull node or position');
  return {node:input.node,x:input.x,y:input.y};
}
function compose(t) {
  t.body.action=t.program.slice();
  applyAction(t.body,t.overrides);
  if(t.held?.drive) applyAction(t.body,{[t.held.drive]:t.held.value});
}
function resume({body,automatic,demo,overrides,sandbox=null,program=body.action,pulls=[],held=null}) {
  if(sandbox!==null&&(typeof sandbox!=='string'||!Object.hasOwn(trialsFor(body.chest),sandbox)||demo||
     body.stance!==(startsHigh(sandbox)?'high':'low'))) throw Error('Invalid sandbox state');
  const copy=restore(body);
  if(!Array.isArray(program)||!Array.isArray(pulls)||Array.isArray(overrides)) throw Error('Invalid program');
  applyAction(copy,program);
  const t={body:copy,sandbox,automatic:bool(automatic),demo:bool(demo),program:copy.action,
    overrides:structuredClone(overrides),pulls:pulls.map(p=>hand(p,copy)),held:held===null?null:hand(held,copy)};
  if(t.pulls.some(p=>!p.node)||new Set(t.pulls.map(p=>p.node)).size!==pulls.length) throw Error('Invalid pinned pull');
  compose(t);
  if(t.body.action.some((v,i)=>v!==body.action[i])) throw Error('Snapshot commands disagree');
  return t;
}
function save(t) {
  return structuredClone(t);
}
const pace=tick=>tick%(2*task.hz)<task.hz?.72:0;
function edit(t,name,input) {
  switch(name) {
    case 'applyAction': {
      applyAction({action:t.program},input); // Validate the entire edit before changing a pin.
      Object.assign(t.overrides,Array.isArray(input)?Object.fromEntries(drivesFor(t.body).map((d,i)=>[d.name,input[i]])):input);
      break;
    }
    case 'automatic':
      t.automatic=bool(input);
      delete t.overrides.diaphragm;
      t.program[30]=input?pace(t.body.tick):0;
      break;
    case 'hold':t.held=hand(input,t.body);break;
    case 'release':
      if(input?.pin!==undefined && bool(input.pin)&&t.held) {
        if(t.held.drive)t.overrides[t.held.drive]=t.held.value;
        else t.pulls=[...t.pulls.filter(p=>p.node!==t.held.node),t.held];
      }
      t.held=null;
      break;
    case 'unpin':
      if(input===undefined) {t.pulls=[];t.overrides={};}
      else if(typeof input==='string'&&(Object.hasOwn(t.overrides,input)||t.pulls.some(p=>p.node===input))) {
        delete t.overrides[input]; t.pulls=t.pulls.filter(p=>p.node!==input);
      } else throw Error('Unknown pin');
      break;
    default:throw Error('Unknown intervention '+name);
  }
  compose(t);
}
function advance(t) {
  const {body:s}=t;
  // Advance the unedited program underneath all temporary and pinned drives.
  s.action=t.program;
  const interval=Object.hasOwn(reaches,t.sandbox)?task.hz/4:task.hz/task.controlHz;
  if(t.sandbox&&s.tick%interval===0) {
    const next=command(s,t.sandbox);
    if(t.automatic) next[30]=s.action[30];
    applyAction(s,next);
  }
  if(t.demo&&schedule.has(s.tick)) {
    const patch={...schedule.get(s.tick)};
    if(t.automatic)delete patch.diaphragm;
    applyAction(s,patch);
  }
  if(t.automatic&&s.tick%task.hz===0)applyAction(s,{diaphragm:pace(s.tick)});
  t.program=s.action;
  compose(t);
  const pulls=t.held?.node?[...t.pulls.filter(p=>p.node!==t.held.node),t.held]:t.pulls;
  step(s,1,pulls);
}

// The tape owns tick-stamped edits. Checkpoints and plotting samples are
// local accelerators, never part of the replay contract.
function lane(state) {
  const origin=save(state),start=state.body.tick;
  return {state,origin,start,end:start,events:new Map(),cache:new Map(),samples:new Map()};
}
const at=l=>l.state.body.tick;
function applyEvents(l) {
  for(const e of l.events.get(at(l))??[])edit(l.state,e.name,e.input);
}
function forward(l) {
  advance(l.state);
  const tick=at(l);
  applyEvents(l);
  l.end=Math.max(l.end,tick);
  if((tick-l.start)%120===0)l.cache.set(tick,save(l.state));
  if(tick%8===0) {
    const {com,pressure,area}=inspect(l.state.body);
    l.samples.set(tick,{x:com.x,y:com.y,pressure,area});
  }
}
function seek(l,tick) {
  if(!Number.isSafeInteger(tick)||tick<l.start||tick>l.end)throw Error('Expected a recorded tick');
  const checkpoint=l.start+120*Math.floor((tick-l.start)/120);
  if(l.cache.has(checkpoint))l.state=save(l.cache.get(checkpoint));
  else {l.state=save(l.origin);applyEvents(l);}
  while(at(l)<tick)forward(l);
}
function change(l,name,input) {
  const tick=at(l),state=save(l.state);
  if(tick<l.end&&name!=='release')state.held=null;
  edit(state,name,input);
  if(tick<l.end) {
    for(const map of [l.events,l.cache,l.samples])for(const key of map.keys())if(key>tick)map.delete(key);
    l.end=tick;
    if(l.state.held&&name!=='release')l.events.set(tick,[...l.events.get(tick)??[],{name:'release'}]);
  }
  l.state=state;
  l.events.set(tick,[...l.events.get(tick)??[],{name,input:structuredClone(input)}]);
  if(l.cache.has(tick))l.cache.set(tick,save(state));
}
function tape(l) {
  return {origin:save(l.origin),end:l.end,events:[...l.events].flatMap(([tick,rows])=>
    rows.map(row=>({tick,...structuredClone(row)})))};
}
function load(data,tick) {
  const l=lane(resume(data.origin));
  if(!Number.isSafeInteger(data.end)||data.end<l.start||!Array.isArray(data.events))throw Error('Invalid run');
  let last=l.start;
  for(const e of data.events) {
    if(!Number.isSafeInteger(e.tick)||e.tick<last||e.tick>data.end)throw Error('Invalid event tick');
    last=e.tick;
    if(!l.events.has(last))l.events.set(last,[]);
    l.events.get(last).push(structuredClone(e));
  }
  applyEvents(l);
  while(at(l)<data.end)forward(l);
  seek(l,tick);
  return l;
}
function track(l) {
  if(!l)return [];
  const points=[];
  for(let t=at(l)-at(l)%8;t>Math.max(l.start,at(l)-8*task.hz);t-=8)
    if(l.samples.has(t))points.push(l.samples.get(t));
  return points.reverse();
}
function speed(value) {
  if(!Number.isFinite(value)||value<=0)throw Error('Expected a positive playback rate');
  return value;
}
export function diagnostic(inputs={}) {
  const chest=inputs.chest===undefined?undefined:chestSettings(inputs.chest);
  let trial=lane(fresh({...inputs,chest})),reference=null,mark=null,playing=bool(inputs.playing??true),failure=null;
  let rate=speed(inputs.rate??1);
  const bodyHash=trial.state.body.bodyHash;
  function checkBody(state){
    if(state?.body?.bodyHash!==bodyHash)throw Error('Different Hector body or chest settings');
  }
  function inspectTrial({state:t}) {
    return {...inspect(t.body),sandbox:t.sandbox,automatic:t.automatic,demo:t.demo,
      overrides:{...t.overrides},pulls:structuredClone(t.pulls),held:structuredClone(t.held)};
  }
  function read() {
    return {...inspectTrial(trial),reference:reference&&inspectTrial(reference),
      playing,rate,start:trial.start,end:Math.max(trial.end,reference?.end??0),mark:mark?.body.tick??null,failure};
  }
  function advanceBoth(ticks,live) {
    if(!Number.isSafeInteger(ticks)||ticks<0)throw Error('Expected whole physics ticks');
    if(failure)throw Error(failure.message);
    for(let i=0;i<ticks;i++) {
      const tick=at(trial);
      try {
        forward(trial);
        if(reference)forward(reference);
      } catch(error) {
        playing=false;
        failure={tick,lane:trial.state.body.failure?'B':'A',message:error.message};
        seek(trial,tick);
        if(reference)seek(reference,tick);
        throw error;
      }
      if(live&&((trial.state.demo&&at(trial)===endTick)||
         (Object.hasOwn(reaches,trial.state.sandbox)&&at(trial)===3*task.hz))){
        playing=false;break;
      }
    }
  }
  function start(t) {trial=lane(t);reference=null;failure=null;playing=true;}
  function startSandbox(input){
    start(plan(input,chest));
    if(pairsWithEarly(input.trial))reference=lane(plan({trial:'reachEarly'},chest));
  }
  function invoke(name,input) {
    switch(name) {
      case 'inspect':break;
      case 'step':playing=false;advanceBoth(input??1,false);break;
      case 'play':if(failure&&input)throw Error(failure.message);playing=bool(input);break;
      case 'rate':rate=speed(input);break;
      case 'applyAction':case 'automatic':case 'hold':case 'release':case 'unpin':
        change(trial,name,input);break;
      case 'snapshot':
        if(failure)throw Error(failure.message);
        mark=save(trial.state);return save(mark);
      case 'restore':
        if(!input&&!mark)throw Error('Take a snapshot first');
        {checkBody(input??mark);const t=resume(input??mark);edit(t,'release');start(t);playing=false;break;}
      case 'fork':
        if(failure)throw Error(failure.message);
        reference=structuredClone(trial);playing=false;break;
      case 'solo':reference=null;break;
      case 'restart':case 'seek': {
        const tick=name==='restart'?trial.start:input?.tick;
        if(!Number.isSafeInteger(tick)||tick<trial.start||tick>Math.max(trial.end,reference?.end??0))
          throw Error('Expected a recorded tick');
        const commonEnd=Math.min(tick,trial.end,reference?.end??tick);
        seek(trial,commonEnd);if(reference)seek(reference,commonEnd);
        failure=null;playing=name==='restart';
        advanceBoth(tick-commonEnd,false);break;
      }
      case 'exportRun':
        return {schema:'hector.interaction/1',...tape(trial),tick:at(trial),rate,reference:reference&&tape(reference)};
      case 'loadRun': {
        if(input?.schema!=='hector.interaction/1')throw Error('Unknown run schema');
        checkBody(input.origin);
        if(input.reference)checkBody(input.reference.origin);
        const next=load(input,input.tick),a=input.reference&&load(input.reference,input.tick);
        if(a&&a.start!==next.start)throw Error('Mismatched fork origin');
        rate=speed(input.rate);trial=next;reference=a;playing=false;failure=null;break;
      }
      case 'fresh': {
        const {body,sandbox,demo,automatic}=trial.origin;
        if(sandbox)startSandbox({trial:sandbox});
        else start({...fresh({stance:body.stance,seed:body.seed,automatic,chest}),demo});
        break;
      }
      case 'reset':
        if(input&&Object.hasOwn(input,'chest'))throw Error('Chest settings belong to the initial body');
        start(fresh({...(input??inputs),chest}));break;
      case 'sandbox':startSandbox(input);break;
      case 'replay': {
        if(input!==undefined&&(!Number.isInteger(input?.tick)||input.tick<0||input.tick>endTick||
            typeof (input.fork??false)!=='boolean'))throw Error('Expected a replay tick from 0 to '+endTick);
        start({...fresh({stance:'high',automatic:false,chest}),demo:true});
        if(input) {
          playing=false;advanceBoth(input.tick,false);
          if(input.fork)invoke('fork');
        }
        break;
      }
      default:throw Error('Unknown intervention '+name);
    }
    return read();
  }
  if(inputs.sandbox!==undefined) {
    if(['cue','stance','automatic','seed'].some(k=>inputs[k]!==undefined))throw Error('Conflicting sandbox inputs');
    startSandbox(inputs.sandbox);playing=bool(inputs.playing??true);
  }
  if(inputs.cue!==undefined)invoke('replay',inputs.cue);
  if(inputs.run!==undefined)invoke('loadRun',inputs.run);
  return {read,invoke,advance:ticks=>{if(playing)advanceBoth(ticks,true);},tracks:()=>[track(reference),track(trial)]};
}
