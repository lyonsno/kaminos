// kaminos-test: node
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const out=mkdtempSync(join(tmpdir(),'wet-grist-bad-source-'));
const proc=spawnSync(process.execPath,['tools/wet-grist.mjs',out,out],{env:{...process.env,GREENROOM_JOB_ID:''}});
assert.notEqual(proc.status,0);
assert.ok(proc.stderr.toString().includes('Greenroom admission required'),'missing fail-closed admission with receipt');
assert.equal(JSON.parse(readFileSync(join(out,'report.json'))).phase,'admission');
const {checkComplete,wetMaterials}=await import('../tools/wet-grist.mjs');
const dry=Array.from({length:9},()=>({color:[.3,.25,.12],metalness:0,roughness:.93}));
const wet=wetMaterials(dry);
assert.deepEqual(wet[8],dry[8]);
assert.ok(wet.slice(0,8).every(m=>m.water&&m.roughness===.26));
assert.throws(()=>wetMaterials(wet),/dry/);
const good={job:'test',sourceChanged:true,trainingRows:2048000,mipWidths:[64,32,16,8,4,2],evidence:{route:'hardware',adapterInfo:{vendor:'apple',isFallbackAdapter:false}},peak:1};
checkComplete(good,'test');
for(const change of [{evidence:{route:'fallback'}},{job:'old'},{sourceChanged:false},{trainingRows:2048},{mipWidths:[64]},{peak:0}]){
 assert.throws(()=>checkComplete({...good,...change},'test'));
}
