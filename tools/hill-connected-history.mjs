// Bake the two formation histories using a signed source tree and independent Chromium.
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
const [root,revision,out,executablePath,playwright]=process.argv.slice(2);
await fs.mkdir(out,{recursive:true});
const report={revision,root,executablePath,status:'running',phase:'source',cases:[]};
const save=()=>fs.writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));
let browser,server;
try{
 await save();
 const modules=new Map();
 async function capture(file){
  if(modules.has(file))return;
  const code=execFileSync('git',['-C',root,'show',revision+':'+file],{encoding:'utf8'});
  modules.set(file,code);
  for(const m of code.matchAll(/from\s*['"](\.\.?\/[^'"]+)['"]/g))await capture(path.posix.normalize(path.posix.join(path.posix.dirname(file),m[1])));
 }
 await capture('experiments/hill-terrain/connected-history.mjs');
 const entries=Array.from(modules,([key,code])=>[key.slice('experiments/'.length),code]).sort(([a],[b])=>a<b?-1:a>b?1:0);
 const sourceDigest=createHash('sha256').update(JSON.stringify(entries)).digest('hex');
 report.phase='server bind';await save();
 server=createServer((req,res)=>{
  const key=req.url.slice(1);
  if(!key)return res.end('<title>Hill headland bake</title>');
  const code=modules.get(key);res.writeHead(code?200:404,{'Content-Type':'text/javascript'});res.end(code);
 });await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 report.phase='browser';await save();
 const {chromium}=await import(playwright);
 browser=await chromium.launchPersistentContext(await fs.mkdtemp(path.join(out,'profile-')),
  {executablePath,headless:true,args:['--use-mock-keychain','--password-store=basic','--enable-unsafe-webgpu']});
 const page=browser.pages()[0];await page.goto('http://127.0.0.1:'+server.address().port);
 // Cut and deliver the fine load after explicitly carrying the loose rocks
 // out of the basin. This measures formation work independently if a native
 // fall subsequently fails. The empty-pile history is a separate control.
 report.phase='pile-removed control';report.withoutPile=[];
 for(const resolution of [97,193])for(const reach of [2,10]){
  const control=await page.evaluate(async({resolution,reach})=>{
   const {createBank,cutBank,depositLoad}=await import('/experiments/hill-terrain/connected-bank.mjs');
   const start=performance.now(),bank=createBank(resolution),constructionMs=performance.now()-start,events=[];
   for(let pulse=1;pulse<=8;pulse++){
    const cutStart=performance.now(),{released,...cut}=cutBank(bank,reach),cutMs=performance.now()-cutStart;
    const runoffStart=performance.now(),{flow,...fines}=depositLoad(bank);
    events.push({pulse,...cut,removedRocks:released.length,cutMs,runoffMs:performance.now()-runoffStart,fines});
   }
   return {resolution,reach,constructionMs,events};
  },{resolution,reach});
  report.withoutPile.push(control);await save();
 }
 for(const [name,reach] of [['short',2],['long',10]]){
  const record={name,reach,resolution:97,pulses:8,revision,sourceDigest,events:[]},row={name,reach,resolution:97,pulses:8,completed:[],phase:'adapter'};
  report.cases.push(row);report.phase=name;await save();
  const output=path.join(out,name+'.ndjson');
  await fs.writeFile(output,'',{flag:'wx'});
  const channel='write'+name;
  await page.exposeFunction(channel,async e=>{
   await fs.appendFile(output,JSON.stringify(e)+'\n');
   if(e.kind==='motion'){
    const cut=record.events.at(-1);(cut.motion??=[]).push([e.t,...e.poses]);
   }else record.events.push(e);
   const {heights,poses,shapes,flow,...counts}=e;
   if(e.kind==='adapter')record.adapter=row.adapter=e;
   if(e.kind==='formation')row.formation=counts;
   if(e.kind==='cut')row.lastCut=counts;
   if(e.kind==='motion')row.lastMotion=counts;
   if(e.kind==='deposit')row.completed.push({...row.lastCut,...counts});
   row.phase=e.kind;await save();
  });
  try{
   await page.evaluate(async({channel,reach})=>{
    const {runBankHistory}=await import('/experiments/hill-terrain/connected-history.mjs');
    const adapter=await navigator.gpu?.requestAdapter();
    if(!adapter||adapter.info?.isFallbackAdapter||adapter.isFallbackAdapter)throw Error('A hardware WebGPU adapter is required');
    const info=adapter.info;
    if(/swiftshader|llvmpipe/i.test([info.vendor,info.description,info.architecture].join(' ')))throw Error('Software adapter');
    await window[channel]({kind:'adapter',route:'webgpu',vendor:info.vendor,architecture:info.architecture,description:info.description});
    const device=await adapter.requestDevice({requiredLimits:{maxStorageBuffersPerShaderStage:adapter.limits.maxStorageBuffersPerShaderStage}});
    try{await runBankHistory(device,{reach,resolution:97,pulses:8},window[channel]);}finally{device.destroy();}
   },{channel,reach});
   if(row.completed.length!==8||!row.completed.some(p=>p.steps>0)||row.formation.reach!==reach||row.formation.resolution!==97)throw Error('Incomplete coupled run');
   row.status='passed';
   await fs.writeFile(path.join(out,name+'.json.gz'),gzipSync(JSON.stringify(record)));
  }catch(e){
   row.status='failed';row.error=e.stack;
   const last=record.events.at(-1);
   if(last?.kind==='cut'&&last.motion?.length){
    record.failure={reason:e.message.split('\n')[0],pulse:last.pulse,seconds:last.motion.at(-1)[0]};
    await fs.writeFile(path.join(out,name+'-partial.json.gz'),gzipSync(JSON.stringify(record)));
   }
  }
  await save();
 }
 report.status=report.cases.every(c=>c.status==='passed')?'passed':'failed';report.phase='finished';
}catch(e){report.error=e.stack;report.status='failed';}
finally{
 try{await browser?.close();}catch(e){report.cleanupError=e.message;report.status='failed';}
 if(server?.listening)await new Promise(r=>server.close(r));
 await save();if(report.status!=='passed')process.exitCode=1;
}
