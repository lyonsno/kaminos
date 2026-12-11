// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import * as ledge from '../experiments/hill-terrain/strata.mjs';

test('rain lands on the roof and runoff can enter a dry passage from its open end', async () => {
  assert.equal(typeof ledge.bankWaterGrid, 'function', 'the storm needs distinct hydraulic surfaces under and above a slab');
  const box=(x0,x1,y0,y1,z0,z1,kind)=>({
    kind, vertices:[[x0,y0,z0],[x1,y0,z0],[x1,y1,z0],[x0,y1,z0],[x0,y0,z1],[x1,y0,z1],[x1,y1,z1],[x0,y1,z1]],
    faces:[[0,1,2,3],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]]});
  const solids=[box(0,3,-1,0,0,1,'bench'),box(1,3,1,2,0,1,'cap')];
  const g=ledge.bankWaterGrid(solids,1);
  const mid=g.columns.find(c=>c.length===2),[floor,roof]=mid;
  assert.equal(g.nodes[floor].sky,false);
  assert.equal(g.nodes[roof].sky,true);
  assert.ok(g.edges.some(e=>[e.a,e.b].includes(floor)&&[e.a,e.b].some(i=>i>=0&&g.nodes[i].sky&&g.nodes[i].height===0)));
  assert.ok(!g.edges.some(e=>[e.a,e.b].includes(floor)&&[e.a,e.b].includes(roof)));

});

test('a bad recorded bank invalidates a previous completed result in the same output directory', async t=>{
  const fs=await import('node:fs/promises'),os=await import('node:os'),path=await import('node:path');
  const {spawnSync}=await import('node:child_process');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'storm-reference-'));
  t.after(()=>fs.rm(dir,{force:true,recursive:true}));
  await fs.writeFile(path.join(dir,'summary.json'),JSON.stringify({phase:'complete',results:[{}]}));
  const file=path.join(dir,'invalid-input.json');
  await fs.writeFile(file,'{}broken');
  const child=spawnSync(process.execPath,['tools/hill-bank-storm.mjs',dir,file],{encoding:'utf8'});
  assert.notEqual(child.status,0);
  const result=JSON.parse(await fs.readFile(path.join(dir,'summary.json')));
  assert.equal(result.phase,'reading recorded banks');
  assert.deepEqual(result.results,[]);
  assert.ok(result.error);
});

test('lost rock or duplicate membership cannot create a storm bank',()=>{
 const recipe={...ledge.defaults,location:6},p={ids:[47,47],pose:[0,0,0,0,0,0,1],origin:[0,0,0]};
 assert.throws(()=>ledge.bankSolids({recipe,released:[47],deposit:[p]}),/inventory/);
 assert.throws(()=>ledge.bankSolids({recipe,released:[47],deposit:[]}),/inventory/);
});

test('a narrow open rock joint drains at its physical width; closing the joint removes that path',()=>{
 const box=(a,b,h,z0,z1,kind)=>({
   kind,vertices:[[a,-2,z0],[b,-2,z0],[b,h,z0],[a,h,z0],[a,-2,z1],[b,-2,z1],[b,h,z1],[a,h,z1]],
   faces:[[0,1,2,3],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]]});
 for(const shift of [0,.19])for(const width of [0,.006,.012]){
   const joint=1+shift;
   const solids=[box(0,4,0,0,3,'bench'),box(1,3,2,0,joint,'cap'),box(1,3,2,joint+width,3,'fallen')];
   const grid=ledge.bankWaterGrid(solids,.5);
   const across=grid.edges.filter(e=>e.b>=0 && Math.abs((grid.nodes[e.a].x+grid.nodes[e.b].x)/2-2)<1e-8 && e.axis==='x' && e.sill<.1);
   assert.ok(Math.abs(across.reduce((v,e)=>v+e.width,0)-width)<1e-10,'edge openings must add up to the physical gap at each cross section');
   const projected=grid.nodes.filter(n=>n.sky).reduce((s,n)=>s+n.area,0);
   assert.ok(Math.abs(projected-12)<1e-9,'refinement cannot add extra rain catchment');
 }
});
