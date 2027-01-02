// kaminos-test: node
// The TinyASR race harness must refuse results that would pass for evidence without being it: a fallback
// adapter, fewer threads or a different search than requested, empty or unstable transcripts, missing times.
import test from 'node:test';
import assert from 'node:assert/strict';
import { clipProblems, routeProblems } from '../models/tinyasr/race/race-checks.mjs';

const gpu = { backend: 'webgpu', vendor: 'apple', fallbackAdapter: false };
const wasm = { backend: 'wasm', threads: 4, beam: 0, crossOriginIsolated: true };
const clip = { seconds: 5, runs: [{ totalMs: 80, text: 'open the door' }, { totalMs: 70, text: 'open the door' }, { totalMs: 71, text: 'open the door' }] };

test('an honest route and clip are admitted', () => {
  assert.deepEqual(routeProblems({ backend: 'webgpu' }, gpu), []);
  assert.deepEqual(routeProblems({ backend: 'wasm', threads: 4, beam: 0 }, wasm), []);
  assert.deepEqual(clipProblems(clip, 3), []);
});

test('a fallback adapter, a missing route and the wrong backend are refused', () => {
  assert.match(routeProblems({ backend: 'webgpu' }, { ...gpu, fallbackAdapter: true }).join(), /fallback/);
  assert.match(routeProblems({ backend: 'webgpu' }, { backend: 'webgpu', vendor: 'apple' }).join(), /fallback/);
  assert.match(routeProblems({ backend: 'webgpu' }, { ...gpu, vendor: '' }).join(), /vendor/);
  assert.match(routeProblems({ backend: 'webgpu' }, wasm).join(), /requested backend webgpu, effective wasm/);
  assert.deepEqual(routeProblems({ backend: 'webgpu' }, undefined), ['the page reported no route']);
});

test('fewer threads, a different search or missing isolation are refused', () => {
  assert.match(routeProblems({ backend: 'wasm', threads: 4, beam: 0 }, { ...wasm, threads: 1 }).join(), /requested 4 threads, effective 1/);
  assert.match(routeProblems({ backend: 'wasm', threads: 4, beam: 1 }, wasm).join(), /requested beam 1, effective 0/);
  assert.match(routeProblems({ backend: 'wasm', threads: 4, beam: 0 }, { ...wasm, crossOriginIsolated: false }).join(), /isolation/);
  assert.deepEqual(routeProblems({ backend: 'wasm', threads: 1, beam: 0 }, { ...wasm, threads: 1, crossOriginIsolated: false }), []);
});

test('missing, empty, unstable or untimed clip results are refused', () => {
  assert.match(clipProblems({ ...clip, runs: clip.runs.slice(0, 2) }, 3).join(), /asked for 3 runs, got 2/);
  assert.match(clipProblems({ seconds: 5, runs: [clip.runs[0]] }, 1).join(), /no warm timing/);
  assert.match(clipProblems({ ...clip, runs: [clip.runs[0], { totalMs: 70, text: '  ' }, clip.runs[2]] }, 3).join(), /run 1 produced no text/);
  assert.match(clipProblems({ ...clip, runs: [clip.runs[0], { totalMs: 70, text: 'open the floor' }, clip.runs[2]] }, 3).join(), /changed between runs/);
  assert.match(clipProblems({ ...clip, runs: [clip.runs[0], { totalMs: 0, text: 'open the door' }, { totalMs: NaN, text: 'open the door' }] }, 3).join(), /run 1 has no positive time.*run 2 has no positive time/);
  assert.match(clipProblems({ seconds: 0, runs: clip.runs }, 3).join(), /no clip duration/);
  assert.match(clipProblems(undefined, 3).join(), /no clip duration/);
});
