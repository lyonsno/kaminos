import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import os from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {parseArgs} from 'node:util';
import {validateBrowserResult} from './validation.mjs';
import {validateQ4Result} from './q4-validation.mjs';
import {validatePackedResult} from './packed-validation.mjs';
import {validateCheckpointedResult} from './checkpointed-checks.mjs';
import {validateAttentionResult} from './attention-checks.mjs';
import {validateLayerBrowserResult} from './qwen-layer-checks.mjs';

const {values:args}=parseArgs({options:{chrome:{type:'string'},out:{type:'string'},'expected-vendor':{type:'string',default:'apple'},experiment:{type:'string',default:'recurrence'},fixture:{type:'string'},'jax-module':{type:'string'},'checks-module':{type:'string'},'jax-root':{type:'string'}}});
if(!args.out)throw new Error('--out must name the caller-owned report');
const root=path.resolve(fileURLToPath(new URL('../../',import.meta.url)));
const prefix='/experiments/jax-gated-delta/';
const output=path.resolve(args.out),nonce=randomUUID();
// Check before the first report write, including symlinks and hard links.
async function statIfPresent(file) {
  try { return await fs.stat(file, {bigint:true}); }
  catch (error) { if (error.code==='ENOENT') return null; throw error; }
}
const outputStat=await statIfPresent(output);
for (const name of ['jax-module','checks-module','fixture','chrome']) {
  if (!args[name]) continue;
  const inputStat=await statIfPresent(args[name]);
  if (output===path.resolve(args[name])
      || (outputStat && inputStat && outputStat.dev===inputStat.dev && outputStat.ino===inputStat.ino)) {
    throw new Error('report output aliases --'+name);
  }
}

const report={status:'failed',phase:'preflight',nonce,requested:{backend:'webgpu',vendor:args['expected-vendor'],chrome:args.chrome},
  workload:'tiny deterministic conformance; largest input 48 FP32 elements; no weights or performance comparison',cases:[],errors:[],cleanup:{}};
let browser,server;
let config={};
const external=new Map();let packedExpected;
const persist=async()=>{
  await fs.mkdir(path.dirname(output),{recursive:true});
  const temporary=output+'.'+nonce+'.tmp';
  await fs.writeFile(temporary,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  await fs.rename(temporary,output);
};
try{
  await persist();
  if(!['recurrence','q4-lora','packed-affine4','gdn-checkpoint','blockwise-attention','qwen-attention-layer'].includes(args.experiment))throw new Error('unknown experiment');
  report.requested.experiment=args.experiment;
  if(args.experiment==='q4-lora'){
    const bytes=await fs.readFile(args.fixture);config={fixture:JSON.parse(bytes),fixtureSha256:createHash('sha256').update(bytes).digest('hex')};
    report.fixture={path:path.resolve(args.fixture),sha256:config.fixtureSha256,provenance:config.fixture.provenance,consumer:config.fixture.consumer};
    report.workload='tiny Q4/LoRA conformance; synthetic5x128base and observed1x4096row; no full model or performance comparison';
  }
  if(!args.chrome)throw new Error('--chrome must name an independent browser executable');
  report.browserExecutable=await fs.realpath(args.chrome);
  if(report.browserExecutable.includes('/Google Chrome.app/'))throw new Error('installed GUI Chrome is not an automation executable');
  report.sourceCommit=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
  report.sourceDirty=execFileSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'}).trim();
  const checkpointed=args.experiment==='gdn-checkpoint';
  const attention=args.experiment==='blockwise-attention';
  const layer=args.experiment==='qwen-attention-layer';
  const names=args.experiment==='recurrence'?['recurrence.mjs','reference.mjs','checks.mjs','browser-checks.mjs']:
    ['q4-lora.mjs','q4-reference.mjs','q4-checks.mjs','q4-browser-checks.mjs','reference.mjs'];
  let entry=args.experiment==='recurrence'?'browser-checks.mjs':'q4-browser-checks.mjs';
  if(checkpointed){
    entry='checkpointed-browser-checks.mjs';
    names.splice(0,names.length,entry,'checkpointed-checks.mjs','checkpointed-recurrence.mjs',
      'recurrence.mjs','reference.mjs','checks.mjs');
    report.workload='tiny checkpointed Gated DeltaNet conformance; five tokens in blocks of two; no model weights or performance comparison';
  }
  if(attention){
    entry='attention-browser-checks.mjs';
    names.splice(0,names.length,entry,'attention-checks.mjs','blockwise-attention.mjs');
    report.workload='tiny grouped-query attention conformance; longest sequence five tokens; no model weights or performance comparison';
  }
  if(layer){
    entry='qwen-layer-browser-checks.mjs';
    names.splice(0,names.length,entry,'qwen-layer-checks.mjs','qwen-full-attention-layer.mjs','blockwise-attention.mjs',
      'q4-lora.mjs','q4-checks.mjs','q4-reference.mjs','reference.mjs');
    if(!args['jax-module'])throw new Error('Qwen layer witness requires a packed jax-js bundle');
    const route='/_packed/jax.mjs';
    const bytes=await fs.readFile(args['jax-module']);
    external.set(route,bytes);
    report.sourceSha256[route]=createHash('sha256').update(bytes).digest('hex');
    report.workload='tiny five-token Qwen-shaped full attention block; seven packed projections with rank-3 adapters; no full weights or performance comparison';
  }
  report.sourceSha256={};
  if(args.experiment==='packed-affine4'){
    for(const [flag,url]of [['jax-module','/_packed/jax.mjs'],['checks-module','/_packed/checks.mjs']]){
      const file=await fs.realpath(args[flag]),bytes=await fs.readFile(file);external.set(url,bytes);
      report.sourceSha256[url]=createHash('sha256').update(bytes).digest('hex');
    }
    const sourceRoot=await fs.realpath(args['jax-root']);
    report.packedSource={root:sourceRoot,commit:execFileSync('git',['rev-parse','HEAD'],{cwd:sourceRoot,encoding:'utf8'}).trim(),dirty:execFileSync('git',['status','--porcelain'],{cwd:sourceRoot,encoding:'utf8'}).trim(),files:{}};
    const sources=execFileSync('git',['ls-files','src'],{cwd:sourceRoot,encoding:'utf8'}).trim().split('\n');
    for(const name of sources)report.packedSource.files[name]=createHash('sha256').update(await fs.readFile(path.join(sourceRoot,name))).digest('hex');
    const checks=await import(pathToFileURL(await fs.realpath(args['checks-module'])).href);
    packedExpected={fixtures:[checks.affine4Fixture(),checks.affine4Fixture(32,8),checks.affine4Fixture(8,8,1)],oracle:checks.affine4Oracle};
    report.workload='tiny frozen affine4 conformance; largest base5x128; no model-scale or performance comparison';
    names.splice(0,names.length,'packed-browser-checks.mjs','packed-validation.mjs','reference.mjs');
  }
  for(const name of names)report.sourceSha256[prefix+name]=createHash('sha256').update(await fs.readFile(new URL(name,import.meta.url))).digest('hex');
  report.packageVersions={};
  report.packageVersions.jax=JSON.parse(await fs.readFile(new URL('node_modules/@jax-js/jax/package.json',import.meta.url))).version;
  const html='<!doctype html><title>Gated DeltaNet computational check</title><script type="importmap">'+JSON.stringify({imports:{
    '@jax-js/jax':external.has('/_packed/jax.mjs')?'/_packed/jax.mjs':prefix+'node_modules/@jax-js/jax/dist/index.js'}})+'</script><p>Computational conformance check.</p>';
  server=http.createServer(async(req,res)=>{
    const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
    res.setHeader('Cache-Control','no-store');res.setHeader('Cross-Origin-Opener-Policy','same-origin');res.setHeader('Cross-Origin-Embedder-Policy','require-corp');
    if(pathname==='/'){res.setHeader('Content-Type','text/html');return res.end(html);}
    if(external.has(pathname)){res.setHeader('Content-Type','text/javascript');return res.end(external.get(pathname));}
    if(!pathname.startsWith('/src/')&&!pathname.startsWith(prefix))return res.writeHead(403).end();
    const file=path.resolve(root,'.'+pathname);
    if(!file.startsWith(root+path.sep))return res.writeHead(403).end();
    try{res.setHeader('Content-Type',/\.m?js$/.test(file)?'text/javascript':'application/json');res.end(await fs.readFile(file));}catch{res.writeHead(404).end();}
  });
  report.phase='server-start';await persist();
  await once(server.listen(0,'127.0.0.1'),'listening');
  report.requestedRoute='http://127.0.0.1:'+server.address().port+'/';
  report.profile=await fs.mkdtemp(path.join(os.tmpdir(),'eventual-jax-gdn-'));
  report.phase='browser-launch';await persist();
  const {default:puppeteer}=await import('puppeteer-core');
  browser=await puppeteer.launch({executablePath:report.browserExecutable,headless:true,userDataDir:report.profile,protocolTimeout:0,
    args:['--enable-unsafe-webgpu','--use-mock-keychain','--password-store=basic']});
  report.browserPid=browser.process().pid;report.browserVersion=await browser.version();
  const page=await browser.newPage();page.setDefaultTimeout(0);
  page.on('pageerror',error=>report.errors.push(error.message));
  await page.goto(report.requestedRoute,{timeout:0});report.effectiveRoute=page.url();
  if(report.effectiveRoute!==report.requestedRoute)throw new Error('browser route changed');
  await page.exposeFunction('recordGdnProgress',async value=>{
    report.phase=value.phase;
    if(value.backend){report.backend=value.backend;if(value.backend.vendor.toLowerCase()!==args['expected-vendor'].toLowerCase())throw new Error('unexpected GPU vendor');}
    if(value.case)report.cases.push(value.case);
    await persist();
  });
  report.phase='source-verification';await persist();
  const result=await page.evaluate(async({nonce,hashes,entry,config})=>{
    for(const [url,expected]of Object.entries(hashes)){
      const response=await fetch(url,{cache:'no-store'});if(!response.ok)throw new Error('source unavailable: '+url);
      const bytes=await response.arrayBuffer(),hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
      if(hash!==expected)throw new Error('served source changed: '+url);
    }
    const {runBrowserChecks}=await import(entry);
    return runBrowserChecks(nonce,window.recordGdnProgress,config);
  },{nonce,hashes:report.sourceSha256,entry:prefix+(args.experiment==='packed-affine4'?'packed-browser-checks.mjs':entry),config});
  const validators={
    'recurrence':validateBrowserResult,
    'q4-lora':validateQ4Result,
    'packed-affine4':validatePackedResult,
    'gdn-checkpoint':validateCheckpointedResult,
    'blockwise-attention':validateAttentionResult,
    'qwen-attention-layer':validateLayerBrowserResult,
  };
  validators[args.experiment](result,{nonce,vendor:args['expected-vendor'],...config,...packedExpected});
  if(report.errors.length)throw new Error('browser page errors: '+report.errors.join('; '));
  report.result=result;report.status='succeeded';report.phase=null;
}catch(error){report.error={message:error.message,stack:error.stack};process.exitCode=1;}
finally{
  try{if(browser)await browser.close();report.cleanup.browserClosed=true;}catch(error){report.cleanup.browserError=error.message;report.status='failed';process.exitCode=1;}
  try{if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}report.cleanup.serverClosed=true;}catch(error){report.cleanup.serverError=error.message;report.status='failed';process.exitCode=1;}
  await persist();console.log(JSON.stringify({status:report.status,phase:report.phase,cases:report.cases.length,output,error:report.error?.message}));
}
