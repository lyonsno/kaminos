import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {sharedDeviceHostRequirements} from '../src/authoring-image-generation.mjs';
import {createRuntimeConfigLoader} from '../src/runtime-config-once.mjs';
import {createSceneRenderObjects} from '../src/scene-render-bootstrap.mjs';
const source = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = source.indexOf('async function initScene()');
const setupEnd = source.indexOf('  if (samHostConfig?.mounted) {', start);
assert.ok(start >= 0 && setupEnd > start, 'host bootstrap through shared-device acquisition is present');
const setup = source.slice(start, setupEnd);
const AsyncFunction = Object.getPrototypeOf(async function() {}).constructor;
const run = new AsyncFunction('window', 'requestKaminosSharedWebGpuDevice', 'importCompositionModule', 'console', 'fetch', 'samHostDeviceRequirements', 'sharedDeviceHostRequirements', 'loadStartupRuntimeConfig', 'createSceneRenderObjects', `
  const location=window.location;const assertLegacyPageGpuOwner=()=>{};
  let sharedGpu, sharedGpuFailureReason, compositionModule, compositionSetupError, scene, camera, cameraProjectionBase, sceneCameras = null, samHostConfig = null;
  const initializeHybridSplatOverlayModuleUrl = async () => {};
  const document = {getElementById: () => ({clientWidth: 100, clientHeight: 100})};
  const THREE = {Scene: class {}, PerspectiveCamera: class {position = {set(){}};updateProjectionMatrix(){}}};
  ${setup}
  return {sharedGpu, compositionModule};
  }
  return initScene();
`);
// Startup reads runtime configuration through the shared single-flight loader;
// each run gets a fresh loader over its own fetch.
const execute = (window, acquire, load, console, fetch, sam) => {
  // A real Window supplies devicePixelRatio; preserve that browser input in this fixture.
  window.devicePixelRatio ??= 1;
  return run(window, acquire, load, console, fetch, sam, sharedDeviceHostRequirements, createRuntimeConfigLoader(fetch ?? (async () => { throw new Error('no fetch'); })), createSceneRenderObjects);
};
// Optional hosts (SAM when mounted, klein when the adapter has f16) compose into one
// callback that always yields an object; checked by calling it with an adapter.
const noF16 = {features: new Set(), limits: {}};
const composed = async options => typeof options.hostRequirements === 'function' ? options.hostRequirements(noF16) : options.hostRequirements;
const requirements = {maxBufferSize: 905969664, maxStorageBufferBindingSize: 905969664};
const module = {sharedGpuBufferRequirements: requirements, mountComposition() {}};
let events = [];
const sharedGpu = {device: {}};
const acquire = async options => {events.push(['acquire', options]); return sharedGpu;};
const load = async url => {events.push(['import', url]); return module;};
const window = {location: {hash: '#composition_module_url=./sf3d-live-flame-inject.mjs'}};
await execute(window, acquire, load, {warn() {}});
assert.equal(events[0][0], 'import', 'composition requirements must load before host device acquisition');
assert.deepEqual(events[1][1].bufferRequirements, requirements);
const instrumentedAcquisition = async () => {throw new Error('unused test hook');};
events = [];
await execute(window, acquire, async () => ({...module, acquireSharedGpuDevice: instrumentedAcquisition}), {warn() {}});
assert.equal(events[0][0], 'acquire');
assert.equal(events[0][1].acquireDevice, instrumentedAcquisition, 'actual bootstrap forwards pre-consumer instrumentation');
await assert.rejects(execute(window, async () => {throw new Error('guard refused');},
  async () => ({mountComposition() {}, acquireSharedGpuDevice: instrumentedAcquisition}), {warn() {}}), /guard refused/,
  'an acquisition-only guard is strict; its refusal cannot launch a fallback device');
events = [];
await assert.rejects(execute(window, async () => {throw new Error('unsupported capacity');}, load, {warn() {}}), /unsupported capacity/);
assert.equal(window.__kaminosCompositionSetup.phase, 'shared-device-acquisition');
assert.equal(window.__kaminosCompositionSetup.status, 'failed');
await assert.rejects(execute(window, acquire, async () => {throw new Error('module unavailable');}, {warn() {}}), /module unavailable/);
assert.equal(window.__kaminosCompositionSetup.phase, 'module-load');
await assert.rejects(execute(window, acquire, async () => ({}), {warn() {}}), /mountComposition/);
events = [];
const ordinary = await execute({location: {hash: ''}}, acquire, load, {warn() {}});
assert.equal(events.length, 1);
assert.equal(events[0][0], 'acquire');
assert.deepEqual(events[0][1].bufferRequirements, {});
assert.deepEqual(await composed(events[0][1]), {}, 'no optional host contributes: an empty object, so the shared device is still acquired');
// A mounted SAM host composes its kit requirements into the same acquisition
// instead of creating a second device for the renderer.
events = [];
const samRequirements = async () => ({requiredFeatures: ['timestamp-query'], requiredLimits: {maxBufferSize: 1}});
const samFetch = async () => ({ok: true, json: async () => ({sam3: {mounted: true}})});
await execute({location: {hash: ''}}, acquire, load, {warn() {}}, samFetch, samRequirements);
assert.equal(events.length, 1);
assert.deepEqual(await composed(events[0][1]), {requiredFeatures: ['timestamp-query'], requiredLimits: {maxBufferSize: 1}}, 'SAM requirements join the shared acquisition');
assert.equal(ordinary.sharedGpu, sharedGpu);
const fallback = await execute({location: {hash: ''}}, async () => {throw new Error('no shared device');}, load, {warn() {}});
assert.equal(fallback.sharedGpu, null, 'ordinary host keeps its existing fallback');
const legacy = await execute(window, async () => {throw new Error('no shared device');}, async () => ({mountComposition() {}}), {warn() {}});
assert.equal(legacy.sharedGpu, null, 'legacy composition without requirements keeps existing fallback');
// A malformed declared requirement is not absence and cannot enable fallback.
for (const invalid of [null, [], {maxBufferSize:'1024'}, {maxBufferSize:-1}, {maxBufferSize:NaN}]) {
  await assert.rejects(execute(window, async options => {
    assert.deepEqual(options.bufferRequirements, invalid, 'malformed declared authority reaches the canonical validator unchanged');
    throw new Error('invalid requirements');
  }, async () => ({mountComposition() {}, sharedGpuBufferRequirements:invalid}), {warn() {}}), /invalid requirements/);
}
assert.match(source, /if \(compositionSetupError\) throw compositionSetupError;/, 'outer scene recovery cannot launch a separate volume device after strict setup failure');
assert.match(source, /mountComposition\(\{[^}]*sharedGpu[\s\S]*?\}\)/, 'mount forwards the acquired host context');
console.log('SF3D composition bootstrap and fallback contracts passed');
