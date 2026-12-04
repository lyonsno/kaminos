import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {parseArgs} from 'node:util';
import readline from 'node:readline';
import {validateRun,validateCheckpoint,runIdentity} from './training.mjs';

const options={manifest:{type:'string'},out:{type:'string'},chrome:{type:'string'},resume:{type:'string'},
  'validate-resume':{type:'boolean'},'checkpoint-out':{type:'string'},'invocation-id':{type:'string'},managed:{type:'boolean',default:false},
  'expected-vendor':{type:'string',default:'apple'},'jax-module':{type:'string'}};
let parsed,argumentError;
try {
  parsed=parseArgs({options,tokens:true});
} catch (error) {
  argumentError=error;
  // Find the report and protect any named inputs even for a malformed invocation.
  parsed=parseArgs({options,tokens:true,strict:false});
}
const args=parsed.values;
if(typeof args.out!=='string'||!args.out)throw new Error('--out must name a durable report');
const output=path.resolve(args.out);
const inputFlags=new Set(['manifest','resume','jax-module','chrome']);
const inputs=parsed.tokens.filter(token=>token.kind==='option'&&inputFlags.has(token.name)&&typeof token.value==='string');
async function statIfPresent(file) {
  try { return await fs.stat(file,{bigint:true}); }
  catch (error) { if(error.code==='ENOENT')return null;throw error; }
}
async function sameFile(a,b) {
  if(path.resolve(a)===path.resolve(b))return true;
  const [left,right]=await Promise.all([statIfPresent(a),statIfPresent(b)]);
  return left&&right&&left.dev===right.dev&&left.ino===right.ino;
}
async function ensureCheckpointDestination(file) {
  for(const candidate of [output,...inputs.map(({value})=>value)]){
    if(await sameFile(file,candidate))throw new Error('checkpoint output aliases an input/report');
  }
}
for(const {name,value} of inputs){
  if(await sameFile(output,value))throw new Error('report output aliases --'+name);
}
const root=path.resolve(fileURLToPath(new URL('.',import.meta.url)));
const report={schema:'kaminos.training-report.v1',status:'failed',phase:'arguments',progress:null,cleanup:{browserClosed:false,serverClosed:false},events:[]};
let browser,server,trainerPage,lines,input,checkpointFile;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function atomic(file,value){await fs.mkdir(path.dirname(file),{recursive:true});const temp=file+'.'+randomUUID()+'.tmp';await fs.writeFile(temp,JSON.stringify(value,null,2)+'\n',{flag:'wx'});await fs.rename(temp,file);}
const persist=()=>atomic(output,report);
const emit=event=>process.stdout.write(JSON.stringify(event)+'\n');
async function train(){
  await persist();
  if(argumentError)throw argumentError;
  report.invocation=args['invocation-id']??randomUUID();
  checkpointFile=path.resolve(args['checkpoint-out']??path.join(path.dirname(output),path.parse(output).name+'-checkpoint.json'));
  await ensureCheckpointDestination(checkpointFile);
  report.phase='manifest';await persist();
  const manifestBytes=await fs.readFile(args.manifest),run=validateRun(JSON.parse(manifestBytes));
  report.manifest={path:path.resolve(args.manifest),sha256:hash(manifestBytes),runIdentity:await runIdentity(run)};
  report.requested={backend:'webgpu',vendor:args['expected-vendor'],projection:run.projection??'reference'};
  report.phase='source';await persist();
  const customJax=args['jax-module']?await fs.readFile(args['jax-module']):null;
  const names=['training.mjs','q4-lora.mjs','q4-checks.mjs','q4-reference.mjs','reference.mjs'];
  report.source={commit:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),files:{},jax:customJax?{kind:'bundle',sha256:hash(customJax)}:JSON.parse(await fs.readFile(path.join(root,'node_modules/@jax-js/jax/package.json'))).version};
  for(const name of [...names,'training-runner.mjs'])report.source.files[name]=hash(await fs.readFile(path.join(root,name)));
  let resume;
  if(args.resume){
    report.phase='resume-validation';await persist();
    const bytes=await fs.readFile(args.resume),envelope=JSON.parse(bytes);
    if(envelope.schema!=='kaminos.training-checkpoint.v1'||JSON.stringify(envelope.source)!==JSON.stringify(report.source))throw new Error('checkpoint source identity mismatch');
    if(envelope.route?.backend!=='webgpu'||envelope.route?.vendor!==args['expected-vendor'])throw new Error('checkpoint route identity mismatch');
    await validateCheckpoint(run,envelope.state);resume=envelope.state;
    report.resumedFrom={path:path.resolve(args.resume),sha256:hash(bytes),update:resume.update};
  }
  if(args['validate-resume']){
    if(!resume)throw new Error('--validate-resume requires a checkpoint');
    report.status='validated';report.phase='resume-validated';return;
  }
  report.phase='browser-launch';await persist();
  const executable=await fs.realpath(args.chrome);
  if(executable.includes('/Google Chrome.app/'))throw new Error('installed GUI Chrome is not an automation executable');
  report.browserExecutable=executable;
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'kaminos-training-'));report.profile=profile;
  const html='<!doctype html><title>Training control conformance</title><script type="importmap">'+JSON.stringify({imports:{'@jax-js/jax':customJax?'/_runtime/jax.mjs':'/node_modules/@jax-js/jax/dist/index.js'}})+'</script><button id="pause">Pause training</button><p id="state">Initializing</p>';
  server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('Cross-Origin-Opener-Policy','same-origin');res.setHeader('Cross-Origin-Embedder-Policy','require-corp');
    if(req.url==='/_runtime/jax.mjs'&&customJax){res.setHeader('Content-Type','text/javascript');return res.end(customJax);}
    if(req.url==='/'){res.setHeader('Content-Type','text/html');return res.end(html);}
    const pathname=new URL(req.url,'http://localhost').pathname;
    if(!names.some(n=>pathname==='/'+n)&&!pathname.startsWith('/node_modules/@jax-js/jax/dist/'))return res.writeHead(403).end();
    const file=path.resolve(root,'.'+decodeURIComponent(pathname));
    if(!file.startsWith(root+path.sep))return res.writeHead(403).end();
    try{res.setHeader('Content-Type','text/javascript');res.end(await fs.readFile(file));}catch{res.writeHead(404).end();}
  });
  report.phase='server-start';await persist();
  await once(server.listen(0,'127.0.0.1'),'listening');
  report.servedRoute='http://127.0.0.1:'+server.address().port+'/';
  report.phase='browser-launch';await persist();
  const {default:puppeteer}=await import('puppeteer-core');
  browser=await puppeteer.launch({executablePath:executable,headless:true,userDataDir:profile,protocolTimeout:0,args:['--enable-unsafe-webgpu','--use-mock-keychain','--password-store=basic']});
  report.browserPid=browser.process().pid;report.browserVersion=await browser.version();
  trainerPage=await browser.newPage();trainerPage.setDefaultTimeout(0);
  const errors=[];trainerPage.on('pageerror',e=>errors.push(e.message));
  await trainerPage.goto(report.servedRoute,{timeout:0});
  if(trainerPage.url()!==report.servedRoute)throw new Error('browser route changed');
  report.phase='initialization';await persist();
  report.backend=await trainerPage.evaluate(async({run,resume,expected,hashes,runtimeHash})=>{
    if(runtimeHash){
      const response=await fetch('/_runtime/jax.mjs'),bytes=await response.arrayBuffer();
      const actual=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
      if(!response.ok||actual!==runtimeHash)throw new Error('served runtime changed');
    }
    for(const [name,digest]of Object.entries(hashes)){
      if(name==='training-runner.mjs')continue;
      const response=await fetch('/'+name),bytes=await response.arrayBuffer();
      const actual=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
      if(!response.ok||actual!==digest)throw new Error('served source changed: '+name);
    }
    const jax=await import('@jax-js/jax'),{createQ4Trainer}=await import('/training.mjs');
    await jax.init('webgpu');jax.defaultDevice('webgpu');
    const device=jax.getWebGPUDevice(),vendor=device.adapterInfo.vendor.toLowerCase();
    if(vendor!==expected.toLowerCase())throw new Error('effective GPU vendor mismatch');
    const gpuErrors=[];device.addEventListener('uncapturederror',e=>gpuErrors.push(e.error.message));
    const trainer=await createQ4Trainer(jax,run,'webgpu',resume);
    let pause=false;document.querySelector('#pause').onclick=()=>{pause=true;document.querySelector('#state').textContent='Pause requested';};
    const hostTurn=()=>new Promise(resolve=>{const c=new MessageChannel();c.port1.onmessage=()=>{c.port1.close();c.port2.close();resolve();};c.port2.postMessage(null);});
    window.training={
      async next(){await device.queue.onSubmittedWorkDone();await hostTurn();if(pause)return {paused:true,...trainer.progress};
        const result=await trainer.step();await device.queue.onSubmittedWorkDone();await hostTurn();
        if(gpuErrors.length)throw new Error('WebGPU errors: '+gpuErrors.join('; '));
        return {paused:pause,...result};},
      snapshot:()=>trainer.snapshot(),
      async dispose(){await device.queue.onSubmittedWorkDone();await trainer.dispose();await device.queue.onSubmittedWorkDone();device.destroy();}
    };
    return {effective:'webgpu',projection:run.projection??'reference',vendor,architecture:device.adapterInfo.architecture,features:[...device.features]};
  },{run,resume,expected:args['expected-vendor'],hashes:report.source.files,runtimeHash:customJax?hash(customJax):null});
  if(report.backend.effective!=='webgpu')throw new Error('wrong effective backend');
  if(args.managed){input=readline.createInterface({input:process.stdin,crlfDelay:Infinity});lines=input[Symbol.asyncIterator]();}
  report.progress={update:resume?.update??0,total:run.updates};
  while(true){
    report.phase='boundary';await persist();emit({event:'boundary',progress:report.progress,backend:report.backend});
    let command={action:'next'};
    if(lines){const line=await lines.next();if(line.done)throw new Error('managed controller disconnected');command=JSON.parse(line.value);}
    if(command.action==='pause'){
      // Exercise a real DOM event, not a flag supplied through the optimizer.
      await trainerPage.click('#pause');
      const observed=await trainerPage.evaluate(()=>window.training.next());
      if(!observed.paused||observed.update!==report.progress.update)throw new Error('pause admitted another update');
      report.pauseObserved=observed;command={action:'checkpoint'};
    }
    if(command.action==='checkpoint'||report.progress.update===run.updates){
      report.phase='checkpoint';await persist();
      const state=await trainerPage.evaluate(()=>window.training.snapshot());
      await validateCheckpoint(run,state);
      await ensureCheckpointDestination(checkpointFile);
      await atomic(checkpointFile,{schema:'kaminos.training-checkpoint.v1',source:report.source,route:{backend:'webgpu',vendor:args['expected-vendor']},state});
      const bytes=await fs.readFile(checkpointFile);await validateCheckpoint(run,JSON.parse(bytes).state);
      report.checkpoint={path:checkpointFile,sha256:hash(bytes),update:state.update};report.progress={...report.progress,update:state.update};
      report.phase='release';await persist();
      await trainerPage.evaluate(()=>window.training.dispose());
      report.status=state.update===run.updates?'completed':'checkpointed';break;
    }
    if(command.action!=='next')throw new Error('unknown controller command');
    report.phase='update';await persist();
    const p=await trainerPage.evaluate(()=>window.training.next());
    if(p.paused)throw new Error('browser paused without a checkpoint command');
    if(p.update!==report.progress.update+1)throw new Error('training cursor did not advance exactly once');
    report.progress=p;report.events.push({update:p.update,loss:p.lastLoss});
    if(errors.length)throw new Error('browser error: '+errors.join('; '));
  }
}
try{await train();}catch(error){report.error={message:error.message,stack:error.stack};report.status='failed';process.exitCode=1;}
finally{
  input?.close();
  try{if(browser)await browser.close();report.cleanup.browserClosed=true;}catch(e){report.cleanup.error=e.message;report.status='failed';process.exitCode=1;}
  try{if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}report.cleanup.serverClosed=true;}catch(e){report.cleanup.serverError=e.message;report.status='failed';process.exitCode=1;}
  if(['checkpointed','completed'].includes(report.status)){
    try{
      const {saveCheckpoint}=await import('../../../training-library.mjs');
      report.library={report:await saveCheckpoint(report)};
    }catch(error){
      report.library={error:error.message};process.exitCode=1;
    }
  }
  await persist();emit({event:'terminal',report:output,status:report.status,phase:report.phase,checkpoint:report.checkpoint,cleanup:report.cleanup,error:report.error?.message});
}
