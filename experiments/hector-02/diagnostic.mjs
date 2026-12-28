import {create,applyAction,restore,snapshot,step,inspect} from './cpu.mjs';
import {drives} from './body.mjs';
import {command,trials} from './feasibility.mjs';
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
function plan(input) {
  if(!Object.hasOwn(trials,input?.trial)||typeof input.trial!=='string'||Object.keys(input).length!==1)
    throw Error('Expected one named sandbox trial');
  const sandbox=input.trial;
  return {...fresh({stance:sandbox==='walk'?'high':'low',automatic:false}),sandbox};
}
function fresh({stance='low',seed=1,automatic=true}={}) {
  return {body:create({stance,seed}),automatic:bool(automatic),demo:false,sandbox:null,overrides:{},track:[]};
}
function resume({body,automatic,demo,overrides,sandbox=null}) {
  if(sandbox!==null&&(typeof sandbox!=='string'||!Object.hasOwn(trials,sandbox)||demo||
     body.stance!==(sandbox==='walk'?'high':'low'))) throw Error('Invalid sandbox state');
  const copy=restore(body);
  applyAction(copy,overrides);
  return {body:copy,sandbox,automatic:bool(automatic),demo:bool(demo),overrides:structuredClone(overrides),track:[]};
}
function save({body,automatic,demo,overrides,sandbox}) {
  return {body:snapshot(body),sandbox,automatic,demo,overrides:structuredClone(overrides)};
}
function drive(trial,patch) {
  applyAction(trial.body,patch);
  const fields=Array.isArray(patch)?Object.fromEntries(drives.map((d,i)=>[d.name,patch[i]])):patch;
  if(Object.hasOwn(fields,'diaphragm')) trial.automatic=false;
  if(trial.demo||trial.sandbox) Object.assign(trial.overrides,fields);
}
function advance(t) {
  const {body:s}=t;
  if(t.sandbox&&s.tick%(task.hz/task.controlHz)===0) {
    const next=command(s,t.sandbox);
    if(t.automatic) next[30]=s.action[30];
    applyAction(s,next);
    applyAction(s,t.overrides);
  }
  if(t.demo && schedule.has(s.tick)) {
    const patch={...schedule.get(s.tick),...t.overrides};
    if(t.automatic) delete patch.diaphragm;
    applyAction(s,patch);
  }
  if(t.automatic && s.tick%task.hz===0)
    applyAction(s,{diaphragm:s.tick%(2*task.hz)<task.hz?.72:0});
  step(s);
  if(s.tick%8===0) {
    const {com,pressure,area}=inspect(s);
    t.track.push({x:com.x,y:com.y,pressure,area});
    if(t.track.length>8*task.hz/8) t.track.shift(); // Eight playback seconds on the graph.
  }
}

// Host and headless operation use this same intervention path. A fork keeps
// the original muscle program on A and accepts overrides only on B.
export function diagnostic(inputs={}) {
  let trial=fresh(inputs),reference=null,mark=null,playing=bool(inputs.playing??true),failure=null;
  function inspectTrial(t) {
    return {...inspect(t.body),sandbox:t.sandbox,automatic:t.automatic,demo:t.demo};
  }
  function read() {
    return {...inspectTrial(trial),reference:reference&&inspectTrial(reference),
      playing,mark:mark?.body.tick??null,failure};
  }
  function advanceBoth(ticks,live) {
    if(!Number.isSafeInteger(ticks)||ticks<0) throw Error('Expected whole physics ticks');
    if(failure) throw Error(failure.message);
    for(let i=0;i<ticks;i++) {
      const checkpoint=save(trial),a=reference&&save(reference);
      try {
        advance(trial);
        if(reference) advance(reference);
      } catch(error) {
        playing=false;
        failure={tick:checkpoint.body.tick,lane:trial.body.failure?'B':'A',message:error.message};
        trial=resume(checkpoint);
        reference=a&&resume(a);
        throw error;
      }
      if(live && trial.demo && trial.body.tick===endTick) {playing=false;break;}
    }
  }
  function invoke(name,input) {
    switch(name) {
      case 'inspect':break;
      case 'step':playing=false;advanceBoth(input??1,false);break;
      case 'play':playing=bool(input);break;
      case 'applyAction':drive(trial,input);break;
      case 'automatic':
        trial.automatic=bool(input);
        delete trial.overrides.diaphragm;
        if(!trial.automatic) drive(trial,{diaphragm:0});
        else applyAction(trial.body,{diaphragm:trial.body.tick%(2*task.hz)<task.hz?.72:0});
        break;
      case 'snapshot':
        if(failure) throw Error(failure.message);
        mark=save(trial);return structuredClone(mark);
      case 'restore':
        if(!input&&!mark) throw Error('Take a snapshot first');
        trial=resume(input??mark);reference=null;playing=false;failure=null;break;
      case 'fork':
        if(failure) throw Error(failure.message);
        reference=resume(save(trial));reference.track=structuredClone(trial.track);
        playing=false;break;
      case 'solo':reference=null;break;
      case 'reset':
        trial=fresh(input??inputs);reference=null;failure=null;playing=true;break;
      case 'sandbox':
        trial=plan(input);reference=null;failure=null;playing=true;break;
      case 'replay': {
        if(input!==undefined && (!Number.isInteger(input?.tick)||input.tick<0||input.tick>endTick||
            typeof (input.fork??false)!=='boolean')) throw Error('Expected a replay tick from 0 to '+endTick);
        trial=fresh({stance:'high',automatic:false});trial.demo=true;
        reference=null;failure=null;playing=input===undefined;
        if(input) {
          advanceBoth(input.tick,false);
          if(input.fork) invoke('fork');
        }
        break;
      }
      default:throw Error('Unknown intervention '+name);
    }
    return read();
  }
  if(inputs.sandbox!==undefined) {
    if(['cue','stance','automatic','seed'].some(k=>inputs[k]!==undefined))throw Error('Conflicting sandbox inputs');
    trial=plan(inputs.sandbox);
  }
  if(inputs.cue!==undefined) invoke('replay',inputs.cue);
  return {read,invoke,advance:ticks=>{if(playing) advanceBoth(ticks,true);},
    tracks:()=>[reference?.track,trial.track]};
}
