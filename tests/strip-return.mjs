// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import * as experiment from '../experiments/spray-fit.experiment.mjs';
import * as secondLightStudy from '../experiments/coating-peel/strip-return.mjs';

test('the hairline study starts on the original ray and preserves pixel keys off the line',()=>{
 assert.ok(secondLightStudy,'spray-fit lacks a registered hairline study');
 const rays=secondLightStudy.rays();
 const k=(rays.length-161)/2;
 assert.equal(rays[k].pixel,(216-123)*261+357-280);
 assert.equal(rays[k+160].pixel,(170-123)*261+517-280);
 assert.equal(rays[k+161].pixel,rays[k].pixel+261);
 assert.equal(rays[k].origin[0],-2.1791687759173444);
 assert.ok(Math.abs(Math.hypot(...rays[k].direction)-1)<1e-8);
});

test('map energy to the original triangle chart, preserve misses and ignore unilluminated hits',()=>{
 const data=new Float32Array(16);
 const ids=new Uint32Array(data.buffer);
 const triangles=[{materialIndex:1,rest:[[1,0,2],[3,0,2],[1,0,4]]},{materialIndex:2,rest:[[0,0,0],[1,0,0],[0,0,1]]}];
 const packet={data,ids,indices:[1,0],triangles};
 data.set([.25,.5,.1,0,.25,.5,1,0,0,0,0,0,0,0,0,0]);
 ids[7]=1;ids[11]=0xffffffff;
 const read=()=>secondLightStudy.sources(packet);
 const hits=read();
 assert.deepEqual([...hits.x],[.25,1.5,0,0]);assert.deepEqual([...hits.z],[.5,3,0,0]);
 assert.deepEqual([...hits.layer],[2,1,-1,2]);
 assert.ok(Math.abs(hits.energy[0]-.1)<1e-7&&hits.energy[1]===1);
 data[10]=1;assert.throws(read,/miss/);data[10]=0;
 ids[7]=8;assert.throws(read,/triangle/);ids[7]=1;
 data[2]=NaN;assert.throws(read,/energy/);
});
test('a patch that lights the background contributes no additional line contrast',()=>{
 const {measureBand,selectBand,radius,profile}=secondLightStudy;
 const integrate=(p,r)=>selectBand(measureBand(p),r);
 assert.equal(typeof selectBand,'function','missing separated per-source contrast');
 const n=profile.length,rays=n*(2*radius+1),data=new Float32Array(2*rays*4);
 const ids=new Uint32Array(data.buffer);
 const t=x=>({a:[x,0,0],b:[x,0,1],c:[x,1,0],rest:[[x,0,1],[x,0,2],[x+1,0,1]],materialIndex:2});
 for(let i=0;i<rays;i++){
  data[i*4+2]=.25;
  ids[(i+rays)*4+3]=1;
  if(i===radius*n)data[(i+rays)*4+2]=1;
 }
 const input={data,ids,triangles:[t(1),{...t(5),materialIndex:0}],indices:[0,1]};
 const a=integrate(input,{start:0,end:1,offset:0});
 assert.deepEqual(a.light,[.125,.5]);
 assert.deepEqual(a.contrast,[0,.5]);
 assert.deepEqual(a.byLayer,[[0,0,.125],[.5,0,0]]);
 assert.equal(a.samples,2);
 assert.equal(a.points.length,2);
 assert.deepEqual(integrate(input,{start:1,end:3,offset:0}).light,[.125,0]);
 assert.throws(()=>integrate(input,{start:0,end:0,offset:0}),/region/);
 assert.throws(()=>integrate(input,{start:0,end:1,offset:radius}),/region/);
 assert.throws(()=>integrate({...input,data:data.subarray(4)},{start:0,end:1,offset:0}),/incomplete/);
});

test('reserved reflection cannot silently run on the other specimen or finish',async()=>{
 for(const inputs of [{follow:true,finish:'blue',specimen:'intact-flow'},{finish:'teal',follow:true},{finish:'blue',follow:'false'}]){
   await assert.rejects(experiment.default.create({inputs}),/registered blue/);
 }
});

test('the registered band is bound to the held score and spray seed',async()=>{
 const {readFile}=await import('node:fs/promises');
 const fit=JSON.parse(await readFile(new URL('../experiments/coating-peel/held-spray-fit.json',import.meta.url)));
 const {registered}=secondLightStudy;
 assert.equal(typeof registered,'function','missing check for replacement of the registered specimen');
 assert.equal(await registered(fit),true);
 assert.equal(await registered({...fit,seed:35}),false);
 assert.equal(await registered({...fit,loopSHA:'different'}),false);
});

test('a changed cut cannot borrow the registered loop identity',async t=>{
 const {readFile}=await import('node:fs/promises');
 const fit=JSON.parse(await readFile(new URL('../experiments/coating-peel/held-spray-fit.json',import.meta.url)));
 const changed=structuredClone(fit);
 for(const p of changed.strokes[1].points)if(p[0]>3.2)p[0]=3.2+.8*(p[0]-3.2);
 assert.notDeepEqual(changed.strokes,fit.strokes);
 assert.equal(await secondLightStudy.registered(changed),false,'different far bend accepted under the stored loop identifier');
 const deeper=structuredClone(fit);
 deeper.strokes[1].depth++;
 assert.equal(await secondLightStudy.registered(deeper),false);
 t.mock.method(globalThis,'fetch',async()=>Response.json(changed));
 await assert.rejects(experiment.default.create({inputs:{finish:'blue',follow:true}}),/registered blue/);
});
