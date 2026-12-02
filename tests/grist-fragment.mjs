// kaminos-test: node
import test from 'node:test';import assert from 'node:assert/strict';
import {packSlabDispatch} from '../earth-gpu/slab-shader.mjs';
const m=await import(process.env.GRIST_FRAGMENT_TEST_MODULE??'../earth-gpu/fragment.mjs');
const create=m.makeFragmentState??m.makeRegionState;
const box={source:{asset:'observed-test-box',cell:0},vertices:[-1,-1,-1,1,-1,-1,1,1,-1,-1,1,-1,-1,-1,1,1,-1,1,1,1,1,-1,1,1],faces:[[0,3,2,1],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]],arrays:{positions:[-1,-1,-1,1,-1,-1,1,1,-1],indices:[0,1,2]}};
test('an imported fragment keeps its complete hull, source identity and physical mass in the yielding specimen',()=>{
 const s=create({fragment:box,samplesPerRegion:48,gritCount:4,fragmentExtent:.006,density:2400});
 assert.equal(s.fragment?.source.asset,'observed-test-box','the material specimen must contain the actual imported fragment');
 assert.equal(s.fragment.vertices.length,box.vertices.length);assert.deepEqual(s.fragment.faces,box.faces);
 assert.ok(Math.abs(s.fragment.mass-2400*.006**3)<1e-12,'mass comes from the scaled closed hull volume and explicit density');
 const o=s.fragment.body*24;assert.ok(Math.abs(s.floats[o+3]*s.fragment.mass-s.massScale)<1e-12,'the rigid body uses the same normalized inverse mass as the material');
 assert.equal(s.floats[o+11],0,'the old grit sphere must not add a second contact shape');
 assert.ok(s.fragment.faceOffset>=s.faceCount,'fragment shape data cannot replace deforming material faces');
 const planes=new Float32Array(s.triangles.buffer,s.fragment.faceOffset*16,s.fragment.planeCount*4);assert.ok(planes.every(Number.isFinite),'resident hull planes must be finite so contact cannot silently vanish');
});
test('changing display scale preserves imported material mass and the represented matrix mass',()=>{
 const a=create({fragment:box,samplesPerRegion:48,gritCount:4,fragmentExtent:.006,density:2400}),b=create({fragment:box,samplesPerRegion:48,gritCount:4,fragmentExtent:.003,density:2400});
 assert.ok(a.fragment&&b.fragment,'scaled specimens must contain the fragment');assert.ok(Math.abs(a.fragment.mass/b.fragment.mass-8)<1e-5);assert.equal(a.referenceMatrixMass,b.referenceMatrixMass);
 assert.throws(()=>create({fragment:{...box,vertices:[NaN,0,0]},fragmentExtent:.006}),/fragment|hull|finite/i);
});


test('a tiled fragment bed keeps hull data, seam ranges and material dispatch rows separate', () => {
  const state = create({fragment:box, slabSize:4, notch:false, samplesPerRegion:8, gritCount:192});
  const {words, dispatches} = packSlabDispatch(state);
  const {vertexOffset, faceOffset, planeCount, position} = state.fragment;
  const hullEnd = faceOffset + planeCount;
  assert.deepEqual(words.slice(vertexOffset*4,hullEnd*4), state.triangles.slice(vertexOffset*4,hullEnd*4),
    'a tiled bed must upload the actual hull alongside its material and seam records');
  assert.equal(state.regionCount,16);
  assert.equal(state.bands.length,24);
  assert.ok(Math.abs(position[2]) > .001, 'an even bed must stage the tool above a tile instead of the center seam');
  for (const [face, band] of state.faceBands.entries()) {
    if (band < 0) continue;
    const address = words[face*4+3];
    assert.ok(address >= hullEnd && address < dispatches[0].offset);
    const linkStart = state.attachments.length + state.bands[band].first;
    assert.deepEqual(Array.from(words.slice(address*4,address*4+2)), [linkStart,linkStart+state.bands[band].count]);
  }
  assert.equal(dispatches.reduce((count,row) => count+row.count,0),state.material.tets.length);
});
