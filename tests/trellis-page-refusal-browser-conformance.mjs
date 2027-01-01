// kaminos-test: manual — needs a real browser and the assembled Pages site; run: PAGE_URL=http://127.0.0.1:PORT/kaminos/inference-kit/trellis2/ CHROME=/path PUPPETEER=/path/to/puppeteer-core.js node tests/trellis-page-refusal-browser-conformance.mjs
// A GPU the page refuses stays refused, with its reason, after a picture is chosen. No weights are fetched.
import assert from 'node:assert/strict';
const {PAGE_URL:url,CHROME:chrome,PUPPETEER:module}=process.env;
assert.ok(url&&chrome&&module,'PAGE_URL, CHROME and PUPPETEER are required');
const {default:puppeteer}=await import(module);
const browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-mock-keychain','--password-store=basic','--no-first-run','--enable-unsafe-webgpu']});
try{
  for(const [name,limit,refused] of [['small buffers',599_999_999,true],['enough',600_000_000,false]]){
    const page=await browser.newPage();let weights=0;page.on('request',r=>{if(r.url().endsWith('.bin'))weights++;});
    await page.evaluateOnNewDocument(limit=>{
      const real=Object.getOwnPropertyDescriptor(GPUAdapter.prototype,'limits').get;
      Object.defineProperty(GPUAdapter.prototype,'limits',{get(){const limits=real.call(this);return new Proxy(limits,{get:(t,k)=>k==='maxStorageBufferBindingSize'?limit:Reflect.get(t,k,t)});}});
    },limit);
    await page.goto(url);
    const state=()=>page.evaluate(()=>({button:document.getElementById('go').textContent,disabled:document.getElementById('go').disabled,error:document.getElementById('error').textContent}));
    await page.waitForFunction(()=>document.getElementById('error').textContent||document.getElementById('weights').textContent,{timeout:30000});
    const before=await state();
    await page.click('#samples button');await page.waitForFunction(()=>!document.getElementById('input').hidden);
    const after=await state();console.log(name,JSON.stringify({before,after}));
    if(refused){assert.match(before.error,/GPU buffers of at least/);assert.deepEqual(after,before);assert.equal(after.disabled,true);}
    else assert.deepEqual(after,{button:'Make it 3D',disabled:false,error:''});
    assert.equal(weights,0);await page.close();
  }
}finally{await browser.close();}
