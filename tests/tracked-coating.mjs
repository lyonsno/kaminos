// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir} from 'node:fs/promises';
import {SurfaceTeacher} from '../surface-teacher.mjs';
import {withKaminosGpu} from '../tools/shader-herder.mjs';

test('Workbench can replay a bending moment cycle with irreversible loss of adhesion', async () => {
  assert.ok((await readdir(new URL('../experiments/',import.meta.url))).includes('coating-peel.experiment.json'),
    'Workbench must register the tracked laminate specimen');
  const {peelHistory} = await import('../experiments/coating-peel/source.mjs');
  const initial = peelHistory(0), partial = peelHistory(.61), peak = peelHistory(1), unloaded = peelHistory(2);
  const mid = Math.floor(initial.fronts.length/2);
  assert.ok(initial.fronts[mid] < partial.fronts[mid] && partial.fronts[mid] < peak.fronts[mid]);
  assert.ok(peak.fronts[mid] > .45);
  assert.deepEqual(peak.fronts, unloaded.fronts);
  assert.ok(Math.abs(unloaded.curvatures[mid]) < 1e-12);
  assert.ok(peak.curvatures[mid] * peak.fronts[mid] > Math.PI/2);
});

test('native first hits identify the same buried and re-exposed laminate addresses across deformation', async () => {
  assert.equal(typeof SurfaceTeacher.prototype.firstHits, 'function',
    'GPU ray traversal must return the source primitive and barycentric material address');
  const {createCoatingPeel} = await import('../experiments/coating-peel/source.mjs');
  const flat = createCoatingPeel({cycle:0}), peeled = createCoatingPeel({cycle:1}), relaxed = createCoatingPeel({cycle:2});
  // Aim independently at interior points of matching material triangles as they move.
  const targets = ['paint','underside','primer','oxide'];
  const samples = Object.fromEntries(targets.map(surface => [surface, peeled.triangles.find(t => t.surface===surface && (surface==='primer' ? t.identity==='primer/79/30/2/0' : t.identity===surface+'/77/30/0'))]));
  for (const s of targets) assert.ok(samples[s], s);
  const wall=samples.primer,wallRest=wall.rest;
  const upper=wall.c;
  // The other end of this cross-section is triangle B. C is directly above B
  // in the thickness direction; its lateral offset rotates with the sheet.
  const delta=upper.map((v,i)=>v-wall.b[i]);
  const restDelta=wallRest[2].map((v,i)=>v-wallRest[1][i]);
  assert.ok(Math.abs(delta[0])>.003);
  assert.ok(Math.abs(Math.hypot(...delta)-Math.hypot(...restDelta))<1e-8);
  function normal(tri) {
    const [ab,ac]=[tri.b,tri.c].map(p=>p.map((v,i)=>v-tri.a[i]));
    const n=[ab[1]*ac[2]-ab[2]*ac[1],ab[2]*ac[0]-ab[0]*ac[2],ab[0]*ac[1]-ab[1]*ac[0]];
    return n.map(v=>v/Math.hypot(...n));
  }
  const interpolate=points=>points[0].map((v,i)=>v*.2+points[1][i]*.3+points[2][i]*.5);
  const topDown={origin:[.30,1,.013],direction:[0,-1,0]};
  const overheadStock={origin:[.70,1,.013],direction:[0,-1,0]};
  await withKaminosGpu(async ({device})=>{
    const teacher=new SurfaceTeacher(device,flat);
    try {
      const evidence=[];
      for(const specimen of [flat,peeled,relaxed,peeled]){
        teacher.setScene(specimen);
        const hits=await teacher.firstHits([topDown,overheadStock,{origin:[8,1,8],direction:[0,-1,0]}]);
        assert.equal(hits[2],null); evidence.push(hits);
        for (const s of targets) {
          const t=specimen.triangles.find(record=>record.identity===samples[s].identity);
          assert.deepEqual(t.rest,samples[s].rest);
          const p=interpolate([t.a,t.b,t.c]), n=normal(t);
          const ray={origin:p.map((v,i)=>v+n[i]*.0003),direction:n.map(v=>-v)};
          const [hit]=await teacher.firstHits([ray]);
          assert.equal(hit.identity,t.identity);
          assert.equal(hit.surface,s);
          const expected=interpolate(t.rest);
          assert.ok(hit.rest.every((v,i)=>Math.abs(v-expected[i])<1e-5));
          assert.ok(Math.abs(hit.distance-.0003)<1e-5);
        }
      }
      assert.deepEqual(evidence.map(h=>h[0].surface),['paint','oxide','paint','oxide']);
      assert.deepEqual(evidence[1][0].rest,evidence[3][0].rest);
      assert.deepEqual(evidence[0][0].rest,evidence[2][0].rest);
      assert.ok(evidence.every(h=>h[1].identity===evidence[0][1].identity));
    } finally {teacher.dispose();}
  });
});

test('native transport interpolates the authored linear pigment at the exact first-hit barycentrics',async()=>{
  const triangle={a:[0,0,0],b:[0,0,1],c:[1,0,0],materialIndex:0,identity:'coating'};
  const material={color:[.25,.25,.25],roughness:.85,metalness:0};
  triangle.finish=[[1,0,0],[0,1,0],[0,0,1]].map((color,i)=>({color,normal:[0,1,0],uv:[[0,0],[0,1],[1,0]][i]}));
  await withKaminosGpu(async({device})=>{
    const teacher=new SurfaceTeacher(device,{triangles:[triangle],materials:[material],environment:0,bounces:1,
      lights:[{type:'directional',position:[0,1,0],color:[1,1,1]}]});
    try{
      const rays=[[.06,.07],[.07,.87],[.86,.07],[1/3,1/3]].map(([x,z])=>({origin:[x,1,z],direction:[0,-1,0]}));
      const rgb=await teacher.evaluate(rays);
      for(let k=0;k<3;k++)assert.ok(rgb[k][k]>3*rgb[k][(k+1)%3],JSON.stringify(rgb));
      assert.ok(Math.max(...rgb[3].slice(0,3))-Math.min(...rgb[3].slice(0,3))<1e-5);
    }finally{teacher.dispose();}
  });
});
