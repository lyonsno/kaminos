// kaminos-test: manual — needs a real browser; run: CHROME=/path PUPPETEER=/path/to/puppeteer-core.js node tests/trellis-cross-origin-app-browser-conformance.mjs
// A page on one origin imports the TRELLIS app from another, as it would from GitHub Pages or a CDN:
// the whole module graph loads, each of the app's four workers starts and answers, and the UV worker returns
// real UVs. No weights are fetched.
import assert from 'node:assert/strict';import fs from 'node:fs';import http from 'node:http';import path from 'node:path';
const {CHROME:chrome,PUPPETEER:module}=process.env;
assert.ok(chrome&&module,'CHROME and PUPPETEER are required');
const repoRoot=path.resolve(import.meta.dirname,'..');
const TYPES={js:'text/javascript',mjs:'text/javascript',wasm:'application/wasm',json:'application/json',html:'text/html'};
const listen=handler=>new Promise(resolve=>{const server=http.createServer(handler).listen(0,'127.0.0.1',()=>resolve(server));});
const origin=server=>`http://127.0.0.1:${server.address().port}`;
let code,site,browser;
try{
  // The code host: the repository, served the way GitHub Pages serves it (any origin may read).
  code=await listen((request,response)=>{
    const file=path.join(repoRoot,path.normalize(decodeURIComponent(new URL(request.url,'http://x').pathname)));
    if(!file.startsWith(repoRoot+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){response.writeHead(404).end();return;}
    response.writeHead(200,{'content-type':TYPES[file.split('.').pop()]??'application/octet-stream','access-control-allow-origin':'*'});fs.createReadStream(file).pipe(response);
  });
  // Someone else's page, on another origin (a different port).
  site=await listen((request,response)=>response.writeHead(200,{'content-type':'text/html'}).end('<!doctype html><title>someone else</title>'));
  const {default:puppeteer}=await import(module);
  browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-mock-keychain','--password-store=basic','--no-first-run','--enable-unsafe-webgpu']});
  const page=await browser.newPage();let weights=0;page.on('request',r=>{if(r.url().endsWith('.bin'))weights++;});
  await page.goto(origin(site)+'/');
  const result=await page.evaluate(async base=>{
    const app=await import(base+'/models/trellis2/trellis-app.js');
    const {createWasmXatlasUnwrapper}=await import(base+'/models/trellis2/wasm-xatlas.js');
    const {startModuleWorker}=await import(base+'/models/trellis2/finishing-worker.js');
    // A direct cross-origin worker is what the browser refuses; the app must not depend on it.
    let direct='started';try{new Worker(base+'/models/trellis2/wasm-xatlas-worker.js',{type:'module'}).terminate();}catch(error){direct=error.name;}
    // Each worker the app starts loads its whole module graph from the other origin and answers. Only a
    // loaded worker can answer with the message's own id, whether it accepts an empty job or refuses it.
    const workers={};
    for(const name of ['original-remesh-worker','mesh-cleanup-worker','wasm-xatlas-worker','material-bake-worker'])workers[name]=await new Promise(done=>{
      const worker=startModuleWorker(Worker,new URL(base+'/models/trellis2/'+name+'.js')),end=value=>{worker.terminate();done(value);};
      worker.onmessage=({data})=>end({id:data?.id,ok:data?.ok,refused:typeof data?.error==='string'});
      worker.onerror=event=>end({failed:String(event?.message??event)});
      setTimeout(()=>end({failed:'no answer in 20 s'}),20000);worker.postMessage({id:'probe'});
    });
    const vertices=new Float32Array([0,0,0, 1,0,0, 1,1,0, 0,1,0, 0,0,1, 1,0,1, 1,1,1, 0,1,1]);
    const triangles=new Uint32Array([0,2,1, 0,3,2, 4,5,6, 4,6,7, 0,1,5, 0,5,4, 2,3,7, 2,7,6, 1,2,6, 1,6,5, 3,0,4, 3,4,7]);
    const mesh=await createWasmXatlasUnwrapper({WorkerClass:Worker})({vertices,triangles});
    return {createTrellisApp:typeof app.createTrellisApp,direct,workers,execution:mesh.uvMetadata.execution,uvs:mesh.uvs.length,vertices:mesh.vertices.length/3,
      inUnitSquare:mesh.uvs.every(v=>v>=0&&v<=1),triangles:mesh.triangles.length};
  },origin(code));
  console.log(JSON.stringify(result));
  assert.equal(result.createTrellisApp,'function');assert.equal(result.direct,'SecurityError','the browser must refuse the direct cross-origin worker this test works around');
  for(const [name,answer] of Object.entries(result.workers)){assert.equal(answer.id,'probe',name+': '+JSON.stringify(answer));assert.ok(answer.ok===true||answer.refused,name);}
  assert.equal(result.execution,'module-worker');assert.equal(result.triangles,36);assert.equal(result.uvs,result.vertices*2);assert.ok(result.uvs>0&&result.inUnitSquare);
  assert.equal(weights,0);
}finally{await browser?.close();code?.close();site?.close();}
