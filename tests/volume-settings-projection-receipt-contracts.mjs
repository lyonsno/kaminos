import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pageModules } from './helpers/page-modules.mjs';
import { cockpitControl, cockpitDocument, statusLine } from './fixtures/cockpit-document.mjs';
import {
  describeVolumeSettingsLibraryPublication,
  describeVolumeSettingsPresetProjection,
  describeVolumeSettingsSaveOutcome,
  describeVolumeSettingsPartialSave,
  describeVolumeSettingsPresetAppliedDifferences,
  volumeSettingsPresetAppliedDifferences,
  validateVolumeSettingsPresetDocument,
  volumeSettingsPresetLabelReuseBlock,
} from '../src/volume-settings-preset-contract.mjs';

// A basin loaded from another branch or an older schema is never changed
// silently: the page keeps the server's projection on its receipt and says
// what was carried, defaulted, or stripped when the basin is admitted.
const root = join(import.meta.dirname, '..');
const schema = JSON.parse(readFileSync(join(root, 'schemas/volume-settings-preset-schema-v2.json'), 'utf8'));
const index = readFileSync(join(root, 'index.html'), 'utf8');
const hash = '5'.repeat(64);

function currentDocument(schemaProjection) {
  const document = {
    identity: 'kaminos-volume-settings-preset-artifact-v2',
    presetId: `vsp-${hash}`,
    contentHash: `sha256:${hash}`,
    schemaIdentity: schema.identity,
    controlCount: schema.controlCount,
    preset: {
      identity: 'kaminos-volume-settings-preset-v2',
      kind: 'settings-preset',
      schemaIdentity: schema.identity,
      savedAt: '2026-09-26T10:00:00Z',
      route: 'http://kaminos.invalid/?kaminos_volume_smoke=1',
      domControls: {},
      controlCount: schema.controlCount,
      rendererControls: {},
      rendererControlCount: schema.rendererControls.length,
      presentationControls: {},
      presentationControlCount: schema.presentationControls.length,
      stateExclusions: Object.fromEntries(schema.excludedStateFields.map(field => [field, true])),
    },
  };
  for (const [axis, controls] of [['domControls', schema.controls], ['rendererControls', schema.rendererControls],
    ['presentationControls', schema.presentationControls]]) {
    for (const control of controls) {
      const value = control.key === 'volume-scene' ? 'tall_plume'
        : control.additiveDefault ?? (control.type === 'checkbox' ? false : 0);
      document.preset[axis][control.key] = { id: control.key, param: control.param, tagName: control.tagName, type: control.type, value };
      document.preset.route += `&${encodeURIComponent(control.param)}=${encodeURIComponent(String(value))}`;
    }
  }
  for (const param of schema.routeExtraParams) document.preset.route += `&${encodeURIComponent(param)}=projection-fixture`;
  if (schemaProjection) document.schemaProjection = schemaProjection;
  return document;
}

const projection = {
  identity: 'kaminos-volume-settings-schema-projection-v1',
  defaultsApplied: ['volume-time-step', 'volume-confinement'],
  retiredControlsStripped: [{ axis: 'basin', id: 'volume-majorant-grid', param: 'volume_majorant_grid', value: '24' }],
  carriedControls: [{ axis: 'basin', id: 'volume-ridge-radius-cells', param: 'volume_ridge_radius_cells', value: 2 }],
  unsupportedValuesDefaulted: [{ axis: 'basin', id: 'volume-pressure-solver', param: 'volume_pressure_solver', value: 'multigrid', effective: 'legacy' }],
};
const receipt = validateVolumeSettingsPresetDocument(currentDocument(projection), `vsp-${hash}`, schema);
assert.deepEqual(JSON.parse(JSON.stringify(receipt.serverProjection)), {
  defaultsApplied: projection.defaultsApplied,
  retiredControlIds: ['volume-majorant-grid'],
  carriedControls: projection.carriedControls,
  unsupportedValuesDefaulted: projection.unsupportedValuesDefaulted,
});
assert.ok(Object.isFrozen(receipt.serverProjection), 'the admitted projection is immutable');

const described = describeVolumeSettingsPresetProjection(receipt.serverProjection);
assert.equal(described.warning, true, 'carried or replaced values are a warning, not a footnote');
assert.match(described.text, /carries 1 control from another branch: volume-ridge-radius-cells/);
assert.match(described.text, /1 value not offered here: volume-pressure-solver multigrid -> legacy/);
assert.match(described.text, /2 newer controls at defaults/);
assert.match(described.text, /1 retired control dropped/);

const defaultsOnly = describeVolumeSettingsPresetProjection(validateVolumeSettingsPresetDocument(
  currentDocument({ ...projection, carriedControls: [], unsupportedValuesDefaulted: [], retiredControlsStripped: [] }), null, schema,
).serverProjection);
assert.deepEqual(defaultsOnly, { text: '2 newer controls at defaults', warning: false });

// Older servers send no projection: nothing to report, nothing invented.
const exact = validateVolumeSettingsPresetDocument(currentDocument(null), null, schema);
assert.deepEqual(JSON.parse(JSON.stringify(exact.serverProjection)),
  { defaultsApplied: [], retiredControlIds: [], carriedControls: [], unsupportedValuesDefaulted: [] });
assert.deepEqual(describeVolumeSettingsPresetProjection(exact.serverProjection), { text: '', warning: false });

// A page of its own for each case: its volume and flame code, the cockpit's controls and its two status lines.
// `requests` lists what it asked the server for; `answer` gives the replies.
function page(controls = [], answer = () => assert.fail('nothing is sent')) {
  const status = statusLine(), promotion = statusLine(), requests = [];
  const picker = { options: [], value: '', replaceChildren(...options) { this.options = options; }, add(option) { this.options.push(option); } };
  globalThis.Option = class { constructor(text, value) { Object.assign(this, { text, value }); } };
  globalThis.window = { location: { href: 'http://kaminos.invalid/', origin: 'http://kaminos.invalid' } };
  globalThis.document = cockpitDocument(controls, { others: { 'volume-settings-preset-state': status, 'volume-basin-promotion-state': promotion,
    'settings-preset-select': picker, 'settings-preset-label': { value: 'Crownflame' }, 'basin-promotion-root': { value: '/promotions' } } });
  globalThis.fetch = async (url, init = {}) => {
    const request = { url, method: init.method ?? 'GET', ...(init.body ? { body: JSON.parse(init.body) } : {}) };
    requests.push(request);
    return { ok: true, status: 200, json: async () => answer(request) };
  };
  const { load } = pageModules();
  return { status, promotion, picker, requests, volume: load('src/page/volume.mjs'), flame: load('src/page/flame.mjs'), stage: load('src/workbench-state/stage.mjs') };
}
const quietly = async run => { const { log } = console; console.log = () => {}; try { return await run(); } finally { console.log = log; } };
const crownflame = { ...receipt, label: 'Crownflame', alias: 'crownflame', requestedPresetRef: 'crownflame', storePath: '/store' };

// The page reports the projection when it admits a basin. The picker marks such
// a basin and keeps its report: volume-settings-index-ui-contracts.mjs runs that.
const admit = index.slice(index.indexOf('async function admitVolumeSettingsPresetRoute('), index.indexOf('async function initKaminosVolumeRoute('));
assert.match(admit, /showVolumeSettingsPresetStatus\(\);/, 'admission status shows the loaded basin and its projection');
{
  const { status, volume } = page();
  volume.setActiveVolumeSettingsPresetReceipt(crownflame);
  volume.showVolumeSettingsPresetStatus();
  const [[text, warning]] = status.shown;
  assert.ok(text.endsWith(` | ${described.text}`), 'the loaded-basin status describes the server projection');
  assert.equal(warning, true, 'its report keeps the status in its warning state');
}
// A basin loaded across branches with carried or replaced values cannot be
// saved back under its own label: that would replace it for every branch.
assert.match(volumeSettingsPresetLabelReuseBlock({ ...receipt, label: 'Crownflame', alias: 'crownflame' }, 'Crownflame'),
  /loaded from another branch[\s\S]*carries 1 control[\s\S]*new label/);
assert.ok(volumeSettingsPresetLabelReuseBlock({ ...receipt, label: 'Crownflame', alias: 'crownflame' }, 'crownflame'), 'the alias spelling is the same label');
assert.equal(volumeSettingsPresetLabelReuseBlock({ ...receipt, label: 'Crownflame', alias: 'crownflame' }, 'Crownflame v2'), null, 'a new label is fine');
assert.equal(volumeSettingsPresetLabelReuseBlock({ ...exact, label: 'Plain', alias: 'plain' }, 'Plain'), null, 'an exact basin keeps its label');
assert.equal(volumeSettingsPresetLabelReuseBlock(null, 'Anything'), null);

// The save status says whether the basin reached the shared library.
assert.deepEqual(describeVolumeSettingsLibraryPublication(undefined), { text: '', warning: false }, 'older servers report nothing');
assert.deepEqual(describeVolumeSettingsLibraryPublication({ published: false, reason: 'shared basin library disabled' }),
  { text: 'library off', warning: false });
assert.deepEqual(describeVolumeSettingsLibraryPublication({ published: false, storePath: '/lib', error: 'disk full' }),
  { text: 'NOT in library /lib: disk full', warning: true });
assert.deepEqual(describeVolumeSettingsLibraryPublication({ published: true, storePath: '/lib', aliasHeld: null }),
  { text: 'in library /lib', warning: false });
const held = describeVolumeSettingsLibraryPublication({ published: true, storePath: '/lib', label: 'kiln',
  aliasHeld: { reason: 'would-drop-controls', controls: ['volume-ridge-radius-cells'], currentPresetId: `vsp-${'9'.repeat(64)}` } });
assert.equal(held.warning, true);
assert.match(held.text, /in library \/lib as a version; label "kiln" kept on vsp-999999999999 because this branch lacks volume-ridge-radius-cells/);
// A save held in the server's own store (library off, or the store is the
// library) is reported just like a library hold.
const localHold = describeVolumeSettingsSaveOutcome({
  effective: { label: 'kiln', aliasHeld: { reason: 'would-replace-values', controls: ['volume-mode'], currentPresetId: `vsp-${'8'.repeat(64)}` } },
  sharedPublication: { published: false, reason: 'shared basin library disabled' },
});
assert.equal(localHold.warning, true);
assert.match(localHold.text, /library off \| label "kiln" kept on vsp-888888888888 because this branch does not offer the saved value of volume-mode/);
assert.deepEqual(describeVolumeSettingsSaveOutcome({ effective: { label: 'kiln', aliasHeld: null },
  sharedPublication: { published: true, storePath: '/lib', aliasHeld: null } }), { text: 'in library /lib', warning: false });
// A hold only in this server's store (the library label moved) says so.
const localOnly = describeVolumeSettingsSaveOutcome({
  effective: { label: 'kiln', aliasHeld: { reason: 'would-drop-controls', controls: ['volume-new-knob'], currentPresetId: `vsp-${'7'.repeat(64)}`, scope: 'local-store' } },
  sharedPublication: { published: true, storePath: '/lib', aliasHeld: null },
});
assert.equal(localOnly.warning, true);
assert.equal(localOnly.text, 'in library /lib | this server\'s store kept "kiln" on vsp-777777777777 because this branch lacks volume-new-knob; the library label follows this save');
const libraryHeld = describeVolumeSettingsSaveOutcome({ effective: { label: 'kiln', aliasHeld: held ? { reason: 'would-drop-controls', controls: ['x'], currentPresetId: `vsp-${'9'.repeat(64)}` } : null },
  sharedPublication: { published: true, storePath: '/lib', label: 'kiln',
    aliasHeld: { reason: 'would-drop-controls', controls: ['volume-ridge-radius-cells'], currentPresetId: `vsp-${'9'.repeat(64)}` } } });
assert.equal((libraryHeld.text.match(/kept on/g) || []).length, 1, 'one hold is reported once');
// Saving and promotion both publish to the library: the same guard before anything is sent, the same report after.
const counts = { controlCount: 1, rendererControlCount: 0, presentationControlCount: 1 };
const written = (changed = {}) => ({ ok: true, identity: 'kaminos-volume-settings-preset-write-receipt-v1', sharedPublication: { published: true, storePath: '/lib', aliasHeld: null }, ...changed,
  effective: { schemaIdentity: 'kaminos-volume-settings-preset-schema-v2', presetId: `vsp-${'a'.repeat(64)}`, label: 'Crownflame', storePath: '/store', aliasHeld: null, ...counts, ...changed.effective } });
const library = { identity: 'kaminos-volume-settings-preset-index-v1', schemaIdentity: 'kaminos-volume-settings-preset-schema-v2', ...counts, storePath: '/store',
  entries: ['a', '6'].map(digit => ({ alias: `kiln-${digit}`, label: 'Kiln', presetId: `vsp-${digit.repeat(64)}` })) };
const holdNotice = 'in library /lib | this server\'s store kept "kiln" on vsp-777777777777 because this branch lacks volume-new-knob; the library label follows this save';
const localOnlyHold = { label: 'kiln', aliasHeld: { reason: 'would-drop-controls', controls: ['volume-new-knob'], currentPresetId: `vsp-${'7'.repeat(64)}`, scope: 'local-store' } };
const density = () => cockpitControl('volume-density', 0.5);
{
  const { status, requests, volume } = page([density()]);
  volume.setActiveVolumeSettingsPresetReceipt(crownflame);
  await assert.rejects(volume.saveVolumeSettingsPreset(), /loaded from another branch/, 'save refuses to reuse a cross-branch basin label before writing');
  assert.deepEqual(requests, []);
  assert.match(status.shown.at(-1)[0], /^PRESET SAVE FAILED \| /);
}
{
  const { status, requests, volume } = page([density()], ({ method }) => method === 'POST' ? written({ effective: localOnlyHold }) : library);
  volume.setActiveVolumeSettingsPresetReceipt({ ...exact, label: 'Crownflame', alias: 'crownflame' });
  await quietly(() => volume.saveVolumeSettingsPreset());
  assert.deepEqual([requests[0].url, requests[0].body.label, requests[0].body.publishAlias], ['/api/volume-settings-presets', 'Crownflame', undefined], 'an exact basin keeps its label');
  assert.ok(status.shown.at(-1)[0].endsWith(` | ${holdNotice}`), 'the save status shows the library outcome');
  assert.equal(status.shown.at(-1)[1], true, 'and warns');
}
{
  const { requests, volume } = page([], ({ method }) => method === 'POST' ? written({ effective: { publishAlias: false, alias: null } }) : library);
  volume.setActiveVolumeSettingsPresetReceipt(crownflame);
  await quietly(() => volume.saveVolumeSettingsPreset({ sceneSnapshot: true, label: 'Crownflame', preset: counts }));
  assert.equal(requests[0].body.publishAlias, false, 'scene snapshots move no label, so the reuse guard does not apply');
}
{
  // Settings are saved whatever the scene, the renderer and the grid are doing: with no renderer, and with one that reports all three failed.
  const failing = { isActive: () => false, debugState: () => ({ sceneReceipt: { status: 'failed' }, boundarySplatMode: 'unavailable', resolution: null }) };
  for (const prototype of [null, failing]) {
    const { requests, volume, stage } = page([density()], ({ method }) => method === 'POST' ? written() : library);
    stage.setVolumePrototype(prototype);
    await quietly(() => volume.saveVolumeSettingsPreset());
    assert.deepEqual([requests[0].url, requests[0].method], ['/api/volume-settings-presets', 'POST'], `the save is sent with ${prototype ? 'a failing' : 'no'} renderer`);
  }
}
{
  // A save whose library publish succeeded and local write failed says both.
  const partial = { ok: false, partial: true, localError: 'permission denied', sharedPublication: { published: true, storePath: '/lib', presetId: `vsp-${'6'.repeat(64)}`, label: 'kiln', aliasMoved: true } };
  const { status, picker, volume } = page([density()], ({ method }) => method === 'POST' ? partial : library);
  await assert.rejects(volume.saveVolumeSettingsPreset(), error => error.partialSave === true, 'a partial save is raised as partial');
  assert.equal(picker.value, partial.sharedPublication.presetId, 'after a partial save the picker shows what the library now holds');
  assert.deepEqual(status.shown.at(-1), [`PRESET SAVE PARTIAL | ${describeVolumeSettingsPartialSave(partial)}`, true], 'the status distinguishes a partial save');
}
{
  const { promotion, requests, volume } = page([density()]);
  volume.setActiveVolumeSettingsPresetReceipt(crownflame);
  await assert.rejects(volume.exportBasinPromotionPackage(), /loaded from another branch/, 'promotion refuses to reuse a cross-branch basin label');
  assert.deepEqual(requests, []);
  assert.match(promotion.shown.at(-1)[0], /^PROMOTION EXPORT FAILED \| /);
}
{
  const { promotion, requests, volume } = page([density()], () => ({ ok: true, promotion: { handle: 'crownflame', revision: 'r1', packagePath: '/promotions/p.json', stableRef: 'crownflame@r1' },
    settingsPreset: localOnlyHold, sharedPublication: { published: true, storePath: '/lib', aliasHeld: null } }));
  await quietly(() => volume.exportBasinPromotionPackage());
  const [{ url, body }] = requests;
  assert.deepEqual([url, body.label, body.promotionRoot, body.preset.domControls['volume-density'].value, body.effectiveState.schema],
    ['/api/volume-basin-promotions', 'Crownflame', '/promotions', 0.5, 'kaminos.volume.effective-basin-state.v0']);
  assert.deepEqual(promotion.shown.at(-1), [`crownflame | r1 | /promotions/p.json | ${holdNotice}`, true], 'the promotion status shows the library outcome and warns');
}
// What the page actually applied is read back after a basin loads: a slider
// that clamps, or a select that cannot hold the saved option, is a difference
// the server projection cannot see.
const savedPreset = {
  domControls: {
    'volume-reaction-boundary-fire-clean-blue': { id: 'volume-reaction-boundary-fire-clean-blue', value: 1.76 },
    'volume-fire-render-mode': { id: 'volume-fire-render-mode', value: 'ridge' },
    'volume-density': { id: 'volume-density', value: '0.5' },
    'volume-gone': { id: 'volume-gone', value: 3 },
  },
  rendererControls: { 'volume-flow-kernel-coherence': { id: 'volume-flow-kernel-coherence', value: 2 } },
};
const appliedPreset = {
  domControls: {
    'volume-reaction-boundary-fire-clean-blue': { value: 1 },
    'volume-fire-render-mode': { value: 'shell' },
    'volume-density': { value: 0.5 },
  },
  rendererControls: { 'volume-flow-kernel-coherence': { value: 2 } },
};
const differences = volumeSettingsPresetAppliedDifferences(savedPreset, appliedPreset);
assert.deepEqual(JSON.parse(JSON.stringify(differences)), [
  { axis: 'basin', id: 'volume-reaction-boundary-fire-clean-blue', saved: 1.76, applied: 1 },
  { axis: 'basin', id: 'volume-fire-render-mode', saved: 'ridge', applied: 'shell' },
  { axis: 'basin', id: 'volume-gone', saved: 3, applied: null },
]);
assert.ok(Object.isFrozen(differences));
const appliedSummary = describeVolumeSettingsPresetAppliedDifferences(differences);
assert.equal(appliedSummary.warning, true);
assert.equal(appliedSummary.text,
  '3 values changed when loaded here: volume-reaction-boundary-fire-clean-blue 1.76 -> 1, volume-fire-render-mode ridge -> shell, volume-gone 3 -> (no control)');
assert.deepEqual(describeVolumeSettingsPresetAppliedDifferences([]), { text: '', warning: false });
assert.match(volumeSettingsPresetLabelReuseBlock({ ...exact, label: 'Plain', alias: 'plain' }, 'Plain', differences),
  /changed when loaded here[\s\S]*new label/, 'a basin crushed on load cannot be saved back under its own label');
assert.equal(volumeSettingsPresetLabelReuseBlock({ ...exact, label: 'Plain', alias: 'plain' }, 'Plain', []), null);
const init = index.slice(index.indexOf('async function initKaminosVolumeRoute('));
const initBody = init.slice(0, init.indexOf('\n}\n'));
assert.match(initBody, /syncControls\(\);\s*recordVolumeSettingsPresetApplied\(\);/, 'the applied values are read back once the route has set every control');
for (const scale of [0.1, 1, 8]) {
  const portable = { sourceRadiusSpace: 'simulation-v1', domControls: { 'volume-emitter-source-law': { value: 'immersed-source' }, 'volume-immersed-radius': { value: 0.3 } } };
  const radius = cockpitControl('volume-immersed-radius', 0.3 / scale);
  const { status, requests, flame, volume } = page([cockpitControl('volume-emitter-source-law', 'immersed-source', { tagName: 'SELECT', type: 'select-one' }), radius]);
  flame.flamePlacement.adoptSourcePose({ position: [0, 0, 0], rotation: [0, 0, 0], scale: [scale, scale, scale] });
  volume.setActiveVolumeSettingsPresetReceipt({ ...exact, label: 'Crownflame', alias: 'crownflame', preset: portable });
  assert.equal(volume.recordVolumeSettingsPresetApplied().length, 0, 'portable radius is compared in local coordinates');
  radius.value *= 1.1;
  const actual = volume.recordVolumeSettingsPresetApplied();
  assert.equal(actual.length, 1, 'a real radius edit is still reported');
  assert.equal(actual[0].id, 'volume-immersed-radius');
  assert.equal(window.__kaminosVolumeSettingsPresetApplied, actual);
  assert.equal(portable.domControls['volume-immersed-radius'].value, 0.3, 'readback preserves the immutable receipt');
  assert.ok(status.shown.at(-1)[0].endsWith(` | ${describeVolumeSettingsPresetAppliedDifferences(actual).text}`), 'the loaded-basin status reports what changed on load');
  assert.equal(status.shown.at(-1)[1], true);
  for (const [name, publish] of [['save', volume.saveVolumeSettingsPreset], ['promotion', volume.exportBasinPromotionPackage]]) {
    await assert.rejects(publish(), /changed when loaded here/, `${name} refuses to reuse the label of a basin that changed on load`);
  }
  assert.deepEqual(requests, []);
}
assert.equal(describeVolumeSettingsPartialSave({ partial: true, localError: 'permission denied',
  sharedPublication: { published: true, storePath: '/lib', presetId: `vsp-${'6'.repeat(64)}`, label: 'kiln', aliasMoved: true } }),
  'in library /lib as vsp-666666666666 under "kiln"; NOT saved locally: permission denied');
assert.equal(describeVolumeSettingsPartialSave({ partial: true, localError: 'x',
  sharedPublication: { published: true, storePath: '/lib', presetId: `vsp-${'6'.repeat(64)}`, label: 'kiln', aliasMoved: false } }),
  'in library /lib as vsp-666666666666; NOT saved locally: x');
console.log('volume settings projection receipt contracts passed');

for (const requested of ['tall_plume', 'canonical_plume', 'bonfire_plume']) {
  for (const serverProjected of [true, false]) {
    const source = currentDocument(serverProjected ? {
      retiredControlsStripped: [{ axis: 'basin', id: 'volume-scene', param: 'volume_scene', value: requested }],
    } : null);
    if (!serverProjected) {
      source.preset.domControls['volume-scene'] = { id: 'volume-scene', param: 'volume_scene', tagName: 'SELECT', type: 'select-one', value: requested };
      source.preset.route += '&volume_scene=' + requested;
      source.preset.controlCount++;
      source.controlCount++;
    }
    const original = JSON.stringify(source);
    const migrated = validateVolumeSettingsPresetDocument(source, null, schema);
    assert.equal(migrated.serverProjection.sceneMigration?.requested, requested);
    assert.equal(migrated.serverProjection.sceneMigration?.effective, 'flame');
    const status = describeVolumeSettingsPresetProjection(migrated.serverProjection);
    assert.match(status.text, new RegExp(requested + '.*Flame'));
    assert.equal(status.warning, requested !== 'tall_plume');
    if (requested !== 'tall_plume') assert.match(status.text, /Flame dynamics/);
    assert.deepEqual(migrated.preset.domControls, currentDocument(null).preset.domControls);
    assert.equal(JSON.stringify(source), original, 'loading never rewrites the source basin');
  }
}
