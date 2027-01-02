import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { captureVolumeBasinDriveControlState } from '../src/page/volume.mjs';
import { createVolumeBasinDriveSessionRecorder } from '../src/volume-basin-drive-session.mjs';
import { pageModules } from './helpers/page-modules.mjs';
import { cockpitControl, cockpitDocument, statusLine } from './fixtures/cockpit-document.mjs';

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
assert.match(index, /from ['"]\.\/src\/volume-basin-drive-session\.mjs['"]/);
assert.match(index, /function startVolumeBasinDriveSession\(/);
assert.match(index, /addEventListener\(['"](?:input|change|click)['"],[^;]+capture:\s*true/s);
assert.match(index, /window\.__kaminosStartVolumeBasinDriveSession\s*=/);
assert.match(index, /window\.__kaminosStopVolumeBasinDriveSession\s*=/);
assert.match(index, /window\.__kaminosReplayLastVolumeBasinDriveSession\s*=/);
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

// A recording from its first control event to a saved and replayed session, with the server's answers stubbed.
globalThis.Element = class { closest() { return null; } };
const element = fields => Object.assign(new Element(), fields);
const json = (body, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body });
const turn = () => new Promise(resolve => setImmediate(resolve));
function recording() {
  const density = element({ ...cockpitControl('volume-density', 1.25), dispatchEvent() {} });
  const status = statusLine(), buttons = Object.fromEntries(['record', 'mark', 'stop', 'replay'].map(name => [`basin-drive-${name}`, {}]));
  const requests = [];
  globalThis.window = { location: { href: 'http://localhost:9000/' } };
  globalThis.document = cockpitDocument([density, cockpitControl('volume-steps', 72, { role: 'renderer', dispatchEvent() {} })], { others: { 'basin-drive-state': status, 'basin-drive-mark-label': { value: ' peak ' }, 'volume-raymarch-smoke-effective': {}, 'volume-raymarch-smoke-target': {}, ...buttons } });
  const { load } = pageModules({ volumePrototype: { debugState: () => ({ active: true, backend: 'WebGPU:apple' }), setRaymarchSmokePresentationMode: mode => ({ normalizedRequestedMode: mode, effectiveMode: mode }) } });
  const volume = load('src/page/volume.mjs');
  volume.setActiveVolumeBasinDriveSessionId('drive-1');
  volume.setActiveVolumeBasinDriveRecorder(createVolumeBasinDriveSessionRecorder({
    sessionId: 'drive-1', startedAt: '2026-08-30T18:10:00.000Z', initialState: volume.captureVolumeBasinDriveControlState(),
    source: { repository: 'kaminos', commit: '1'.repeat(40), branch: 'main', dirty: false },
    controlSchema: { identity: 'kaminos-volume-settings-preset-schema-v2', sha256: '2'.repeat(64), basinControlCount: 1, rendererControlCount: 1, presentationControlCount: 1,
      inventory: [{ axis: 'basin', id: 'volume-density', param: 'volume_density', type: 'range' }, { axis: 'renderer', id: 'volume-steps', param: 'volume_steps', type: 'range' },
        { axis: 'presentation', id: 'raymarch-smoke-presentation', param: 'volume_raymarch_smoke', type: 'button-state' }] },
    runtime: { requestedRoute: 'http://localhost:9000/', effectiveRoute: 'http://localhost:9000/', backend: 'WebGPU:apple', requestedStorePath: '/drives', effectiveStorePath: '/drives' },
  }));
  volume.setVolumeBasinDrivePreviousDescriptors(volume.captureVolumeBasinDriveDescriptors());
  const answer = respond => { globalThis.fetch = async (url, init) => { requests.push([url, init?.method ?? 'GET']); return respond(url, init); }; };
  return { volume, density, status, buttons, requests, answer };
}
const savedAs = ({ body }, changed = {}) => {
  const { session } = JSON.parse(body);
  return json({ ok: true, identity: 'kaminos.volume.basin-drive-session-write-receipt.v0',
    effective: { sessionId: 'drive-1', eventCount: session.eventCount, sourceCommit: session.source.commit, storePath: '/drives', artifactId: 'recorded-drive', artifactPath: '/recorded-drive.json', ...changed } });
};
{
  const { volume, density, status, buttons, requests, answer } = recording();
  const layoutInput = element({ closest: selector => selector === '[data-volume-basin-drive-ignore]' ? {} : null });
  density.value = 1.5;
  volume.observeVolumeBasinDriveCockpitEvent({ type: 'input', isTrusted: true, target: layoutInput });
  await turn();
  assert.equal(volume.activeVolumeBasinDriveRecorder.eventCount, 0, 'layout gestures cannot enter the Basin Atlas control-event stream');
  volume.observeVolumeBasinDriveCockpitEvent({ type: 'input', isTrusted: true, target: density });
  await turn();
  assert.equal(volume.activeVolumeBasinDriveRecorder.eventCount, 1, 'a control event is recorded');
  assert.equal(volume.markVolumeBasinDriveSession(), 2);
  assert.equal(status.shown.at(-1)[0], 'recording drive-1 | 2 events | marked peak');
  density.value = 9;
  await assert.rejects(volume.stopVolumeBasinDriveSession(), /unrecorded final control delta: basin:volume-density/);
  density.value = 1.5;
  let saved;
  for (const [what, changed] of [['event count', { eventCount: 1 }], ['artifact path', { artifactPath: '' }], ['store', { storePath: '/elsewhere' }]]) {
    answer((url, init) => savedAs(init, changed));
    await assert.rejects(volume.stopVolumeBasinDriveSession(), /write receipt identity or effective state mismatch/, `a receipt with another ${what} is refused`);
    assert.deepEqual([volume.activeVolumeBasinDriveRecorder, volume.pendingVolumeBasinDriveSession.eventCount, buttons['basin-drive-stop'].disabled, buttons['basin-drive-record'].disabled],
      [null, 2, false, true], 'the finished session waits to be saved again');
    assert.match(status.shown.at(-1)[0], /^BASIN DRIVE SAVE FAILED/);
  }
  answer((url, init) => { saved = JSON.parse(init.body).session; return savedAs(init); });
  await volume.stopVolumeBasinDriveSession();
  assert.deepEqual(requests.at(-1), ['/api/volume-basin-drive-sessions', 'POST']);
  assert.deepEqual(saved.events.map(event => [event.kind, event.controlId ?? event.label, event.requested, event.gesture?.trusted]), [['control', 'volume-density', 1.5, true], ['mark', 'peak', undefined, undefined]]);
  assert.equal(status.shown.at(-1)[0], 'drive-1 | 2 events | /recorded-drive.json');
  assert.deepEqual([buttons['basin-drive-stop'].disabled, buttons['basin-drive-replay'].disabled], [true, false]);

  // An incompatible artifact is refused before any control changes.
  const artifact = { identity: 'kaminos.volume.basin-drive-session-artifact.v0', artifactId: 'recorded-drive', artifactPath: '/recorded-drive.json', session: saved };
  const compatibility = { identity: 'kaminos.volume.basin-drive-replay-compatibility.v0', compatible: true };
  density.value = 0.5;
  for (const replayCompatibility of [undefined, { ...compatibility, compatible: false, reasons: ['source-commit-mismatch'] }]) {
    answer(() => json({ ...artifact, replayCompatibility }));
    await assert.rejects(volume.replayLastVolumeBasinDriveSession(), /replay incompatible/);
    assert.equal(density.value, 0.5);
    assert.equal(volume.volumeBasinDriveReplaying, false);
  }
  answer(() => json({ ...artifact, replayCompatibility: compatibility }));
  const replayed = await volume.replayLastVolumeBasinDriveSession();
  assert.deepEqual(requests.at(-1), ['/api/volume-basin-drive-session?id=recorded-drive', 'GET']);
  assert.deepEqual([replayed.status, replayed.eventCount, replayed.artifactPath, Number(density.value)], ['replayed', 2, '/recorded-drive.json', 1.5]);
}

console.log('volume basin drive cockpit contracts passed');
