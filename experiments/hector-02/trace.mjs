// node experiments/hector-02/trace.mjs record rise 7200 rise.json.gz rise.report.json
// node experiments/hector-02/trace.mjs replay rise.json.gz check.report.json
import {readFileSync,writeFileSync} from 'node:fs';
import {gzipSync,gunzipSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {command,trials} from './feasibility.mjs';
import {applyAction,create,inspect,snapshot,step} from './cpu.mjs';
import {task} from './task.mjs';
import {classify} from './gait.mjs';

const stride=task.hz/task.controlHz,schema='hector.feasibility/02.1';
function initial(trial,ticks) {
  if(typeof trial!=='string'||!Object.hasOwn(trials,trial))throw Error('Unknown sandbox trial');
  if(!Number.isSafeInteger(ticks)||ticks<1)throw Error('Expected positive integer tick count');
  return create({stance:trial==='walk'?'high':'low'});
}
function sample(body) {
  const {tick,q,v,nodes,contacts,com,capacity,reserve,gas,area,pressure,flow,phase,cycles,
    fresh,expired,work,effort,strength,activation,failure}=inspect(body);
  return {tick,q,v,nodes,contacts,com,capacity,reserve,gas,area,pressure,flow,phase,cycles,
    fresh,expired,work,effort,strength,activation,failure};
}
export function record(trial,ticks,progress=()=>{}) {
  const s=initial(trial,ticks),start=snapshot(s),actions=[],rows=[sample(s)];
  progress(0);
  while(s.tick<ticks) {
    if(s.tick%stride===0){
      const action=command(s,trial);
      actions.push(action);
      applyAction(s,action);
    }
    step(s);
    rows.push(sample(s));
    progress(s.tick);
  }
  return {schema,trial,ticks,hz:task.hz,controlHz:task.controlHz,start,actions,rows};
}
// Re-execute every recorded excitation. Match the original script as well
// as the sampled physics so a different command tape cannot claim its name.
function match(actual,expected,message) {
  if(expected!==null&&typeof expected==='object'&&!Array.isArray(expected)) {
    if(!actual||typeof actual!=='object')throw Error(message);
    for(const k of Object.keys(expected))match(actual[k],expected[k],message);
  } else if(Array.isArray(expected)) {
    if(!Array.isArray(actual)||actual.length!==expected.length)throw Error(message);
    for(let i=0;i<expected.length;i++)match(actual[i],expected[i],message);
  } else if(actual!==expected)throw Error(message);
}
export function verify(data,progress=()=>{}) {
  const {trial,ticks,rows,actions}=data,s=initial(trial,ticks);
  match(data,{schema,hz:task.hz,controlHz:task.controlHz},'Invalid trace identity');
  if(!Array.isArray(rows)||rows.length!==ticks+1||
    !Array.isArray(actions)||actions.length!==Math.ceil(ticks/stride))throw Error('Invalid trace length');
  match(data.start,s,'Invalid start');
  for(;;) {
    match(rows[s.tick],sample(s),'Physical drift at tick '+s.tick);
    progress(s.tick);
    if(s.tick===ticks)return s;
    if(s.tick%stride===0) {
      const action=actions[s.tick/stride];
      match(action,command(s,trial),'Incorrect command at tick '+s.tick);
      applyAction(s,action);
    }
    step(s);
  }
}

function main(args) {
  const [op,...params]=args,report=params.pop(),file=params.pop();
  if(!report||!file||resolve(file)===resolve(report))
    throw Error('Supply distinct trace and report paths');
  const result={op,file,phase:'arguments',lastTick:null};
  const progress=i=>{result.lastTick=i;};
  try {
    let data;
    if(op==='record'&&params.length===2) {
      result.phase='simulate';
      result.requested={trial:params[0],ticks:params[1]};
      data=record(params[0],Number(params[1]),progress);
      result.phase='write';
      writeFileSync(file,gzipSync(JSON.stringify(data)));
    } else if(op==='replay'&&!params.length) {
      result.phase='decode';
      data=JSON.parse(gunzipSync(readFileSync(file)));
      result.phase='replay';
      verify(data,progress);
    } else throw Error('Expected record TRIAL TICKS or replay, then TRACE.gz REPORT.json');
    const {backend,bodyHash,taskHash,seed,stance}=data.start;
    result.effective={schema:data.schema,trial:data.trial,ticks:data.ticks,hz:data.hz,
      controlHz:data.controlHz,backend,bodyHash,taskHash,seed,stance};
    result.phase='classify';
    for(const [name,strictness] of [['primary',0],['relaxed',-1],['strict',1]])
      result[name]=classify(data.rows,{strictness});
    result.phase='complete';
    console.log(JSON.stringify({report,...result.effective,label:result.primary.label,longest:result.primary.longest}));
  } catch(e) {
    result.error=e.message;
    throw e;
  } finally {
    writeFileSync(report,JSON.stringify(result)+'\n');
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main(process.argv.slice(2));
