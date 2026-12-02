// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';

test('the layered paint field occupies neighboring periods with identical material histories', async () => {
  const names = await readdir(new URL('../experiments/', import.meta.url));
  assert.ok(names.includes('coating-field.experiment.json'), 'the field must be available through the Workbench catalogue');
  const {createCoatingField} = await import('../experiments/coating-field/source.mjs');
  const single = createCoatingField({cycle:1, repeat:false});
  const field = createCoatingField({cycle:1, repeat:true});
  assert.equal(field.period,2);
  const ids = new Map(field.triangles.map(t=>[t.identity,t]));
  assert.equal(ids.size,field.triangles.length);
  assert.ok(single.mechanics.flakes.length>=6);
  assert.ok(single.mechanics.flakes.some(f=>f.peelLength>.12));
  const faces = new Set();
  for(const t of single.triangles) {
    const next = ids.get(t.identity.replace(/^0,0\//,'1,0/'));
    assert.ok(next,t.identity);
    faces.add(next.surface);
    for (const [i,k] of ['a','b','c'].entries()) {
      assert.ok(Math.abs(next[k][0]-t[k][0]-2)<1e-9);
      assert.ok(Math.abs(next[k][1]-t[k][1])<1e-9);
      assert.ok(Math.abs(next[k][2]-t[k][2])<1e-9);
      assert.deepEqual(next.finish[i],t.finish[i]);
    }
  }
  assert.deepEqual([...faces].sort(),['enamel-edge','oxide','paint','primer','underside']);
  const peak = new Map(single.triangles.map(t=>[t.identity,t]));
  const start = createCoatingField({cycle:0,repeat:false});
  const relaxed = createCoatingField({cycle:2,repeat:false});
  assert.deepEqual(relaxed.mechanics.flakes.map(f=>f.peelLength),single.mechanics.flakes.map(f=>f.peelLength));
  let moved = 0, acrossBoundary = 0;
  const byName = new Map(relaxed.triangles.map(t=>[t.identity,t]));
  for(const t of start.triangles) {
    const up = peak.get(t.identity);
    const down = byName.get(t.identity);
    assert.deepEqual(t.rest,up.rest);
    assert.deepEqual(t.a,down.a);
    if(t.surface==='paint' && up.a[1]-t.a[1]>.07) moved++;
    if(t.surface==='paint' && Math.min(t.a[0],t.b[0],t.c[0])<1 && Math.max(t.a[0],t.b[0],t.c[0])>1) acrossBoundary++;
  }
  assert.ok(moved>12,'several material sites actually lift');
  assert.ok(acrossBoundary>0,'at least one intact plate crosses a period edge');
});
