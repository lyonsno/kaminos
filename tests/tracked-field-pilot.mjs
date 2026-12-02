// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir} from 'node:fs/promises';
const dir=new URL('../experiments/coating-field/',import.meta.url);
test('the tracked pilot separates flake owners, ray addresses and withheld radiance',async()=>{
  assert.ok((await readdir(dir)).includes('tracked-fit.mjs'),'the material-address model must be available');
  const {chartAddress,trainLocal,queryLocal,admitPilot}=await import(new URL('tracked-fit.mjs',dir));
  const h={identity:'1,-1/flake-3/1/2/0/paint',surface:'paint',rest:[2.7,.03,-1.9]};
  const a=chartAddress(h),b=chartAddress({...h,identity:'1,-1/flake-3/1/2/0/underside',surface:'underside'});
  assert.ok(a[0]!==b[0]&&Math.abs(a[1]-.7)<1e-5&&Math.abs(a[3]-.1)<1e-5);
  const records=[];
  for(const v of [-46,0,46])for(const g of [a,b]){
    const geom=Float32Array.from([...g,0,.25,.25,1]);
    const x=g[0]===a[0]?.25+.15*Math.sin(v*Math.PI/180):.01;
    const labels=[-60,0,60].map(l=>Float32Array.from([x+.001*(60+l),0,0]));
    records.push({view:v,geometry:geom,labels});
  }
  const model=trainLocal(records,16),result=queryLocal(model,a,24,30);
  assert.ok(Math.abs(result[0]-(.25+.15*Math.sin(24*Math.PI/180)+.09))<.001);
  assert.ok(Math.abs(queryLocal(model,b,24,30)[0]-.10)<.001);
  assert.equal(queryLocal(model,[55,.7,0,.1],24,30),null);
  assert.throws(()=>admitPilot({route:'compiler-only'}),/hardware|capture/);
});
