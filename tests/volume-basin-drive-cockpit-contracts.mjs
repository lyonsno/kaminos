import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { captureVolumeBasinDriveControlState } from '../src/page/volume.mjs';

const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

for (const id of [
  'basin-drive-session-label',
  'basin-drive-record',
  'basin-drive-mark-label',
  'basin-drive-mark',
  'basin-drive-stop',
  'basin-drive-replay',
  'basin-drive-state',
]) {
  assert.match(index, new RegExp(`id=["']${id}["']`), `cockpit exposes ${id}`);
}
assert.doesNotMatch(
  index,
  /id=["']volume-basin-drive-(?:record|mark|stop|replay)/,
  'recorder commands stay outside the canonical volume control id namespace',
);
assert.match(index, /createVolumeBasinDriveSessionRecorder/);
assert.match(index, /replayVolumeBasinDriveSession/);
assert.match(index, /from ['"]\.\/src\/volume-basin-drive-session\.mjs['"]/);
assert.match(index, /function startVolumeBasinDriveSession\(/);
assert.match(index, /function markVolumeBasinDriveSession\(/);
assert.match(index, /async function stopVolumeBasinDriveSession\(/);
assert.match(index, /async function replayLastVolumeBasinDriveSession\(/);
assert.match(index, /addEventListener\(['"](?:input|change|click)['"],[^;]+capture:\s*true/s);
assert.match(index, /\/api\/volume-basin-drive-sessions/);
assert.match(index, /\/api\/volume-basin-drive-session\?id=/);
assert.match(index, /window\.__kaminosStartVolumeBasinDriveSession\s*=/);
assert.match(index, /window\.__kaminosStopVolumeBasinDriveSession\s*=/);
assert.match(index, /window\.__kaminosReplayLastVolumeBasinDriveSession\s*=/);
assert.match(index, /effective\?\.artifactPath/);
assert.match(index, /effective\?\.eventCount/);
assert.match(index, /volumeCockpitLayoutReady/);

// The state a recording starts from: every cockpit control, its role, and the
// route that reproduces them.
{
  const control = (id, value, role) => ({ id, value, type: 'range', tagName: 'INPUT', dataset: role ? { volumeSettingsRole: role } : {}, closest: () => null });
  const controls = [control('volume-density', '1.25'), control('volume-steps', '72', 'renderer')];
  globalThis.window = { location: { href: 'http://localhost:9000/?stale=1' } };
  globalThis.document = { getElementById: id => id === 'volume-primary-control-root' ? { querySelectorAll: () => controls }
    : id === 'volume-authored-mix-control-root' ? { querySelectorAll: () => [] }
    : id === 'raymarch-smoke-presentation-control' ? { dataset: { requestedMode: 'off' } } : null };
  const state = captureVolumeBasinDriveControlState();
  assert.equal(state.schema, 'kaminos.volume.basin-drive-control-state.v0');
  assert.deepEqual([state.basin, state.renderer, state.presentation],
    [{ 'volume-density': 1.25 }, { 'volume-steps': 72 }, { 'raymarch-smoke-presentation': 'off' }]);
  assert.deepEqual(Object.fromEntries(new URL(state.route).searchParams),
    { kaminos_volume_smoke: '1', volume_density: '1.25', volume_steps: '72', volume_raymarch_smoke: 'off', volume_quality_reason: 'agent-view-capture' });
}

// Execute the actual cockpit replay entry with an incompatible API artifact.
// It must refuse before invoking replay or changing any controls.
const replayEntry = index.slice(index.indexOf('async function replayLastVolumeBasinDriveSession()'),
  index.indexOf("document.addEventListener('input', observeVolumeBasinDriveCockpitEvent"));
for (const compatibility of [undefined, {
  identity: 'kaminos.volume.basin-drive-replay-compatibility.v0',
  compatible: false, reasons: ['source-commit-mismatch'],
}]) {
  let replayInvoked = false;
  const context = vm.createContext({
    lastVolumeBasinDriveArtifactId: 'recorded-drive', lastVolumeBasinDriveArtifactPath: '/recorded-drive.json',
    activeVolumeBasinDriveRecorder: null, pendingVolumeBasinDriveSession: null,
    volumeBasinDriveStarting: false, volumeBasinDriveSaving: false, volumeBasinDriveReplaying: false,
    volumePrototype: {debugState: () => ({active: true, backend: 'WebGPU:apple'})},
    syncVolumeBasinDriveCommands() {}, volumeBasinDriveStatus() {},
    fetch: async () => ({ok: true, json: async () => ({
      identity: 'kaminos.volume.basin-drive-session-artifact.v0',
      artifactId: 'recorded-drive', artifactPath: '/recorded-drive.json', session: {},
      replayCompatibility: compatibility,
    })}),
    parseVolumeBasinDriveSession: () => ({}),
    replayVolumeBasinDriveSession: async () => {replayInvoked = true; return {};},
    applyVolumeBasinDriveControlEvent() {}, captureVolumeBasinDriveControlState() {},
  });
  vm.runInContext(replayEntry, context);
  await assert.rejects(context.replayLastVolumeBasinDriveSession(), /replay incompatible/);
  assert.equal(replayInvoked, false);
  assert.equal(context.volumeBasinDriveReplaying, false);
}

console.log('volume basin drive cockpit contracts passed');
