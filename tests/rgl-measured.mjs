// kaminos-test: node
import {homedir} from 'node:os';import {join} from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile,access} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {parseRgl, evaluateRgl} from '../rgl-measured.mjs';

test('author RGB evaluator conformance includes angular color change and below-surface rejection', async t=>{
 const fixture=JSON.parse(await readFile(new URL('./fixtures/rgl/sari-author.json',import.meta.url)));
 const path=process.env.RGL_SILK_SOURCE??join(homedir(),'.local/state/kaminos/assets/images/inbox/artful-measured-silk-1117/sari.bsdf');
 try{await access(path);}catch{t.skip('Measured source unavailable; set RGL_SILK_SOURCE to the pinned source');return;}
 const bytes=await readFile(path);
 assert.equal(createHash('sha256').update(bytes).digest('hex'),fixture.sourceSha256);
 const source=parseRgl(bytes);
 for(const {wi,wo,rgb} of fixture.rows){
  const actual=evaluateRgl(source,wi,wo);
  if(rglBranch(wi,wo)) { assert.ok(actual.every(Number.isFinite)); continue; }
  for(let c=0;c<3;c++)assert.ok(Math.abs(actual[c]-rgb[c])<2e-4+2e-4*Math.abs(rgb[c]),`${wi}/${wo} channel${c}: ${actual[c]} != ${rgb[c]}`);
 }
 assert.deepEqual(evaluateRgl(source,[0,0,-1],[0,0,1]),[0,0,0]);
 assert.throws(()=>parseRgl(bytes.subarray(0,512)),/truncated/i);
 const wrong=Buffer.from(bytes);wrong[0]=0;assert.throws(()=>parseRgl(wrong),/tensor/i);
});

// atan2 at the exact azimuth branch cut differs by one float ULP between libm
// and JavaScript, selecting opposite measured seam endpoints. Nearby probes
// remain strict numeric checks; the singular points still must be finite.
function rglBranch(wi,wo){return Math.abs(wi[1]+wo[1])<1e-7&&wi[0]+wo[0]<0;}
