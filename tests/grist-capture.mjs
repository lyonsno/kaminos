// kaminos-test: node
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const src=mkdtempSync(join(tmpdir(),'wet-grist-bad-source-'));
const out=join(src,'capture');
const proc=spawnSync(process.execPath,['tools/wet-grist.mjs',src,out],{env:{...process.env,GREENROOM_JOB_ID:''}});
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
const {directions}=await import('../tools/wet-grist.mjs');
const guidePairs=mode=>directions(7531,192,mode);
const fixed=guidePairs('front'),side=guidePairs('side');
assert.equal(fixed.length,192*4);
for(let i=0;i<fixed.length;i+=4){
 assert.equal(fixed[i],0);assert.equal(fixed[i+1],0);
 assert.ok(side[i]>.3&&side[i]<.4);assert.equal(side[i+1],0);
 assert.equal(fixed[i+2],side[i+2]);assert.equal(fixed[i+3],side[i+3]);
 assert.ok(Math.hypot(fixed[i+2],fixed[i+3])<1);
}
assert.throws(()=>guidePairs('typo'));
