// kaminos-test: node
import test from 'node:test';import assert from 'node:assert/strict';import {existsSync} from 'node:fs';import {fileURLToPath} from 'node:url';
const url=new URL('../src/scene-page-entry.mjs',import.meta.url);const api=await import(url).catch(e=>{if(e.code!=='ERR_MODULE_NOT_FOUND'||e.url!==url.href)throw e;return {};});
const start=options=>{assert.equal(typeof api.startScenePage,'function','page must choose its worker entry before activating the legacy module');return api.startScenePage(options);};
test('worker route imports only its page adapter and never reads or starts the legacy module',async()=>{
 let loads=0,boots=0;const document={getElementById(){throw Error('legacy data block was read');},createElement(){throw Error('legacy script was activated');}};
 const result=await start({document,location:{href:'http://localhost/?scene_worker=1#scene=authored.kaminos.json'},loadWorker:async()=>{loads++;return{startSceneWorkerPage:async()=>{boots++;return 'actual-worker-owner';}};}});
 assert.equal(loads,1);assert.equal(boots,1);assert.equal(result,'actual-worker-owner');
});
test('worker startup failure stays failed and cannot start the legacy GPU owner',async()=>{
 let mutations=0;const document={getElementById(){mutations++;throw Error('legacy');},createElement(){mutations++;throw Error('legacy');}};
 await assert.rejects(start({document,location:{href:'http://localhost/?scene_worker=1'},loadWorker:async()=>{throw Error('worker admission failed');}}),/worker admission failed/);assert.equal(mutations,0);
});
test('ordinary route starts the page module from its file, once, and takes no script text out of the page',async()=>{
 const created=[],mounted=[];
 const document={getElementById(){throw Error('the page was searched for a module');},createElement(tag){assert.equal(tag,'script');const value={};created.push(value);return value;},body:{appendChild(value){mounted.push(value);}}};
 const result=await start({document,location:{href:'http://localhost/?scene_worker=0'},loadWorker(){throw Error('worker entry used for ordinary route');}});
 assert.equal(created.length,1);assert.equal(mounted.length,1);assert.equal(mounted[0],created[0]);assert.equal(created[0].type,'module');
 assert.equal(created[0].src,new URL('../legacy-page-remainder.mjs',import.meta.url).href,'the module is the file beside index.html');
 assert.equal(existsSync(fileURLToPath(created[0].src)),true,'the file the page starts is in the checkout');
 assert.equal('textContent' in created[0],false);assert.equal(result.route,'legacy');
});
test('ordinary route starts the file it is given',async()=>{
 const created=[];const document={createElement(){const value={};created.push(value);return value;},body:{appendChild(){}}};
 await start({document,location:{href:'http://localhost/'},legacyModule:'http://localhost/elsewhere.mjs',loadWorker(){throw Error('worker entry used for ordinary route');}});
 assert.equal(created[0].src,'http://localhost/elsewhere.mjs');
});
