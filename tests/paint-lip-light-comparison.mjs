// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {checkedManifest, loadLightComparison, sampleLight} from '../experiments/paint-lip/light-comparison.mjs';

const angles = Array.from({length:33}, (_, i) => -60 + 3.75 * i);
const knots = [-60,-30,0,30,60];
const split = odd => angles.map((_, i) => i).filter(i => i%2 === odd);
const urls = lod => ({lod, teacher:'teacher-'+lod+'.f32', direct:'direct-'+lod+'.f32',
  whole:'whole-'+lod+'.f32', residual:'residual-'+lod+'.f32'});
const files = [urls(0),urls(3)].flatMap(({lod,...row}) => Object.values(row));
const hash = '0'.repeat(64);
const manifest = {schema:'paint-lip-light-comparison/v1', captureRevision:'3fb4d6c3de35993039437e2a22579b61aff54af2',
  route:'hardware',captureSHA256:hash,witnessSHA256:hash,footprintResolution:512,
  sha256:Object.fromEntries(files.map(path=>[path,hash])), width:48, height:52, angles, knots, train:split(0), heldOut:split(1), pathSamples:64,
  pose:{lift:.3475,curl:2.2367,thickness:.012}, view:[0,0], extent:[.775,.925,-.070,.170], environment:0,
  keyIntensity:1, footprints:[urls(0),urls(3)]};

test('accepts the full capture only with its effective geometry, route and split', () => {
  checkedManifest(manifest);
  for (const change of [{width:4,height:4},{route:'fallback'},{view:[1,0]},{heldOut:split(0)},
    {pathSamples:2},{angles:angles.slice(1)},{extent:[0,1,0,1]},{footprints:[urls(0),urls(0)]},{environment:1},
    {sha256:undefined},{sha256:{}},{footprintResolution:32},{captureRevision:'wrong'},{knots:[-60,-30,0,40,60]}]) {
    assert.throws(() => checkedManifest({...manifest,...change}));
  }
});

test('sample the same sites for continuous whole fit, captured teacher and measured-direct residual', () => {
  // Two sites each carry RGB triplets. Every frame is distinguishable.
  const block = (axis, value) => Float32Array.from(axis.flatMap((angle,i)=>Array.from({length:6},(_,j)=>value(angle,i)+j)));
  const data = {width:2,height:1,angles,knots,heldOut:split(1),teacher:block(angles,(a,i)=>i*i),
    direct:block(angles,(a,i)=>i*i*.5),whole:block(knots,(a,i)=>i*i*2),residual:block(knots,(a,i)=>i*3)};
  const at = (mode,angle) => sampleLight(data,mode,angle);
  const captured = at('teacher',-56.25);
  assert.equal(captured.source,'held-out'); assert.deepEqual([...captured.rgb],[1,2,3,4,5,6]);
  assert.equal(at('teacher',-52.5).source,'training');
  const between = at('teacher',-54.375);
  assert.equal(between.source,'interpolated'); assert.deepEqual(between.bracket,[-56.25,-52.5]);
  assert.equal(between.rgb[0],2.5);
  assert.equal(at('whole',-45).rgb[3],4); assert.equal(at('whole',-44.25).rgb[3],Math.fround(4.05));
  const factored=at('factored',-54.375);
  assert.equal(factored.source,'interpolated'); assert.equal(factored.rgb[0],1.8125);
  assert.equal(at('factored',-60).rgb[3],6);
  assert.throws(()=>at('whole',-61)); assert.throws(()=>at('unknown',0));
});

test('rejects partial RGB data and off-origin references before rendering', async () => {
  const base='https://localhost:8095/app';
  const response = async url => new URL(url).pathname.endsWith('.json')
    ? Response.json(manifest) : new Response(new ArrayBuffer(12));
  await assert.rejects(loadLightComparison('/inputs/manifest.json',base,response), /byte length/i);
  await assert.rejects(loadLightComparison('https://elsewhere.test/manifest.json',base,response), /origin/i);
});

test('checks bytes against the digest for the named block', async () => {
  const base='https://localhost:8095/app';
  const response = async url => {
    const {pathname} = new URL(url);
    if(pathname.endsWith('.json')) return Response.json(manifest);
    const planes = /whole|residual/.test(pathname) ? 5 : 33;
    return new Response(new ArrayBuffer(planes*48*52*3*4));
  };
  await assert.rejects(loadLightComparison('/inputs/manifest.json',base,response), /digest/i);
});
