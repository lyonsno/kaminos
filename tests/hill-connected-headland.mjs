// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import * as headland from '../experiments/hill-terrain/headland.mjs';

test('reach length changes the attack on a single formation, including a dry control',async()=>{
 assert.equal(typeof headland.prescribeHeadland,'function');
 const old=headland.prescribeHeadland({resolution:49});
 assert.equal(old.config.resolution,49,'erosion resolution can change without moving the geology');
 const {createBank,cutBank,depositLoad}=await import('../experiments/hill-terrain/connected-bank.mjs');
 const short=createBank(49),long=createBank(49),dry=createBank(49);
 assert.deepEqual(short.ground.heights,long.ground.heights);
 const history=(bank,reach)=>{
  const ids=new Set();let checks=0,weak=0;
  for(let k=0;k<8;k++){
   const event=cutBank(bank,reach);
   checks+=event.checkedCells;weak+=event.weakKg;
   for(const body of event.released){assert.ok(!ids.has(body.id));ids.add(body.id);}
   assert.ok(Math.abs(event.capKg-event.released.reduce((s,b)=>s+b.mass,0))<1e-5);
   const rain=depositLoad(bank);
   assert.ok(Math.abs(rain.available-rain.stored-rain.exported)<1e-6);
  }
  return {ids,checks,weak};
 };
 const a=history(short,2),b=history(long,10),zero=history(dry,0);
 assert.equal(zero.ids.size,0);assert.equal(zero.checks,0);
 assert.ok(b.checks>a.checks&&a.checks>0);
 assert.ok(b.ids.size>a.ids.size&&a.ids.size>0);
 assert.ok(b.weak>a.weak);
});

test('terminating cross-joints can leave a continuous bed along several metres of bank',async()=>{
 const {createBank}=await import('../experiments/hill-terrain/connected-bank.mjs');
 const span=resolution=>{
  const bank=createBank(resolution);
  return Math.max(...Array.from(bank.plates.values(),plate=>{
   const rows=plate.runs.map(run=>run.z);return (Math.max(...rows)-Math.min(...rows)+1)*bank.ground.dz;
  }));
 };
 assert.ok(span(49)>4.2,'a terminating joint may leave more than three nominal bays connected');
 assert.ok(Math.abs(span(49)-span(97))<=.31,'physical bed persistence survives grid refinement');
});

test('the physical scar clears the complete basal face of every first-cut slab',async()=>{
 const {createBank,cutBank}=await import('../experiments/hill-terrain/connected-bank.mjs');
 for(const reach of [2,10]){
  const bank=createBank(97),event=cutBank(bank,reach),g=bank.model.ground;
  for(const body of event.released){
   // Clip every overlapping physical terrain triangle to the actual basal
   // polygon. The maximum gap between the two planes occurs at a vertex.
   const [cx,cy,cz]=body.position,basal=body.solid.faces.find(f=>f.normal[1]<-.9);
   const sides=body.solid.planes.filter(p=>Math.abs(p[1])<1e-8);
   const plane=body.solid.planes.find(p=>p[1]<-.9);
   const xs=basal.vertices.map(v=>(v[0]+cx-g.x0)/g.dx),zs=basal.vertices.map(v=>(v[2]+cz-g.z0)/g.dz);
   for(let z=Math.max(0,Math.floor(Math.min(...zs)));z<=Math.min(g.n-2,Math.floor(Math.max(...zs)));z++)
    for(let x=Math.max(0,Math.floor(Math.min(...xs)));x<=Math.min(g.n-2,Math.floor(Math.max(...xs)));x++){
     const i=z*g.n+x;
     for(const tri of [[i,i+g.n,i+1],[i+1,i+g.n,i+g.n+1]]){
      let polygon=tri.map(j=>[g.x0+(j%g.n)*g.dx-cx,g.heights[j]-cy,g.z0+Math.floor(j/g.n)*g.dz-cz]);
      for(const [a,,c,d] of sides){
       const next=[];
       for(let k=0;k<polygon.length;k++){
        const p=polygon[k],q=polygon[(k+1)%polygon.length],u=a*p[0]+c*p[2]-d,v=a*q[0]+c*q[2]-d;
        if(u<=0)next.push(p);
        if((u<=0)!==(v<=0))next.push(p.map((w,k)=>w+(q[k]-w)*u/(u-v)));
       }
       polygon=next;
      }
      for(const [xx,yy,zz] of polygon){
       const base=(plane[3]-plane[0]*xx-plane[2]*zz)/plane[1];
       assert.ok(yy<=base+1e-5,reach+' m '+body.id+' embeds '+(yy-base)+' m in terrain');
      }
     }
    }
  }
 }
});

test('a failed local server bind records the failed phase before native work',async t=>{
 const {execFileSync,spawnSync}=await import('node:child_process');
 const fs=await import('node:fs/promises'),os=await import('node:os'),path=await import('node:path');
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'bank-bind-'));t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
 const rev=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
 const shim=path.join(tmp,'busy.mjs');
 await fs.writeFile(shim,"import {Server} from 'node:http';Server.prototype.listen=function(){queueMicrotask(()=>this.emit('error',Error('occupied test port')));return this};");
 const run=spawnSync(process.execPath,['--import',shim,'tools/hill-connected-history.mjs',process.cwd(),rev,tmp,'unused','unused'],{encoding:'utf8'});
 assert.equal(run.status,1);
 const report=JSON.parse(await fs.readFile(path.join(tmp,'report.json')));
 assert.equal(report.status,'failed');assert.equal(report.phase,'server bind');assert.match(report.error,/occupied test port/);
});

test('the cache refuses a different joint law and an empty history posing as native runoff',async()=>{
 const messages=[];
 globalThis.self={postMessage:m=>messages.push(m)};
 const {createBank,cutBank}=await import('../experiments/hill-terrain/connected-bank.mjs'),bank=createBank(97);
 const h=Array.from(bank.initial),record={name:'long',reach:10,resolution:97,pulses:8,revision:'a'.repeat(40),sourceDigest:'obsolete',adapter:{route:'webgpu'},
  events:[{kind:'formation',heights:h},...Array.from({length:16},(_,i)=>({kind:i%2?'deposit':'cut',pulse:1+(i>>1),heights:h,poses:[],shapes:[],capKg:0}))]};
 const fetchOriginal=globalThis.fetch;
 globalThis.fetch=async url=>String(url).endsWith('.gz')?new Response(JSON.stringify(record)):new Response('export const fake=1;');
 try{
  await import('../experiments/hill-terrain/connected-worker.mjs');await self.onmessage({data:{name:'long'}});
  assert.ok(messages.some(m=>m.error),'stale recording must not become history');
  assert.ok(!messages.some(m=>m.done));
  const {bankSourceDigest}=await import('../experiments/hill-terrain/bank-record.mjs');
  record.sourceDigest=await bankSourceDigest(new URL('../experiments/hill-terrain/connected-history.mjs',import.meta.url));
  messages.length=0;await self.onmessage({data:{name:'long'}});
  assert.match(messages.find(m=>m.error)?.error??'',/first cut/);
  const cut=cutBank(bank,record.reach);
  const first={...record.events[1],capKg:cut.capKg,cutMs:0,checkedPlates:cut.checkedPlates,
   activeBodies:cut.released.length,heights:Array.from(bank.ground.heights),scar:Array.from(bank.ground.scar),
   shapes:cut.released.map(b=>({id:b.id,mass:b.mass,vertices:Array.from(b.solid.positions)})),
   poses:cut.released.map(b=>[b.id,...b.position,...b.rotation])};
  async function failure(frame){
   record.events[1]=frame;messages.length=0;await self.onmessage({data:{name:'long'}});
   return messages.find(m=>m.error)?.error;
  }
  // The synthetic second stage is deliberately empty. A matching first
  // cut reaches it, while altered source geometry must fail at the first.
  assert.match(await failure(first),/Incomplete native settlement or transport/);
  assert.match(await failure({...first,heights:h}),/first cut/);
  assert.match(await failure({...first,scar:first.scar.map(()=>0)}),/first cut/);
  const shifted=structuredClone(first.poses);shifted[0][2]+=100;
  assert.match(await failure({...first,poses:shifted}),/first cut/);
 }finally{globalThis.fetch=fetchOriginal;delete globalThis.self;}
});
