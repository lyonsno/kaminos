import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { pageModules } from './helpers/page-modules.mjs';
import { cockpitControl, cockpitDocument, statusLine } from './fixtures/cockpit-document.mjs';
import { assertExplicitFlameBasinReceipt, validateVolumeSettingsPresetIndex } from '../src/volume-settings-preset-contract.mjs';

const source = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const available = { alias: 'live-kiln', label: 'Live kiln', presetId: `vsp-${'a'.repeat(64)}` };
const unavailable = {
  alias: 'future-kiln', label: 'Future kiln', presetId: `vsp-${'b'.repeat(64)}`,
  error: 'settings preset domControls contain unknown controls: volume-future-control',
};
const mixed = {
  identity: 'kaminos-volume-settings-preset-index-v1',
  schemaIdentity: 'kaminos-volume-settings-preset-schema-v2',
  controlCount: 2, rendererControlCount: 0, presentationControlCount: 0,
  storePath: '/observed-store', entries: [available], unavailableEntries: [unavailable],
};

const fullIndex = { ...mixed, entries: [], unavailableEntries: [] };
const json = (body, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body });
globalThis.Option = class { constructor(text, value) { this.text = text; this.value = value; this.disabled = false; } };

// A page of its own for each case: its volume code, its preset picker and its status line.
function page({ selected = '', controls = [], others = {} } = {}) {
  const select = {
    options: [], value: selected,
    replaceChildren(...options) { this.options = options; },
    add(option) { this.options.push(option); },
  };
  const status = statusLine();
  globalThis.window = { location: { href: 'http://localhost:9000/' } };
  globalThis.document = cockpitDocument(controls, { others: { 'settings-preset-select': select, 'volume-settings-preset-state': status, ...others } });
  return { select, statuses: status.shown, volume: pageModules().load('src/page/volume.mjs') };
}
const exactProjection = { defaultsApplied: [], retiredControlIds: [], carriedControls: [], unsupportedValuesDefaulted: [] };
const loadedBasin = (entry, serverProjection = exactProjection, preset = { domControls: {} }) => ({ presetId: entry.presetId, label: entry.label,
  requestedPresetRef: entry.alias, schemaIdentity: 's', storePath: '/store', serverProjection, preset });

async function render(index, selected = '', receipt = null) {
  const shown = page({ selected });
  shown.volume.setActiveVolumeSettingsPresetReceipt(receipt);
  globalThis.fetch = async () => json(index);
  await shown.volume.refreshVolumeSettingsPresetList();
  return shown;
}

const mixedView = await render(mixed, available.presetId);
assert.equal(mixedView.select.value, available.presetId, 'refresh preserves an existing usable selection');
assert.equal(mixedView.select.options.length, 2, 'incompatible basins stay visible');
const blocked = mixedView.select.options.find(option => option.value === unavailable.presetId);
assert.equal(blocked.disabled, true);
assert.match(blocked.text, /unavailable/i);
assert.ok(blocked.title.includes(unavailable.error), 'tooltip explains the exact incompatibility');
assert.match(mixedView.statuses.at(-1)[0], /1 unavailable/i);
assert.equal(mixedView.statuses.at(-1)[1], true, 'partial availability is visibly distinct from full success');

// The index loads concurrently with route admission: a loaded basin stays
// selected and its report, including any cross-branch warning, survives.
const carried = { alias: 'ridge-kiln', label: 'Ridge kiln', presetId: `vsp-${'c'.repeat(64)}`,
  carriedControls: [{ axis: 'basin', id: 'volume-ridge-radius-cells', param: 'volume_ridge_radius_cells', value: 2 }] };
const loadedView = await render({ ...mixed, entries: [available, carried], unavailableEntries: [] }, '',
  loadedBasin(carried, { ...exactProjection, carriedControls: carried.carriedControls }));
assert.equal(loadedView.select.value, carried.presetId, 'the picker selects the loaded basin');
assert.match(loadedView.statuses.at(-1)[0], /^Ridge kiln \| requested ridge-kiln \|[^]* \| carries 1 control from another branch: volume-ridge-radius-cells \|\| 2 presets/);
assert.equal(loadedView.statuses.at(-1)[1], true, 'a cross-branch basin keeps the status in its warning state');
const carriedOption = loadedView.select.options.find(option => option.value === carried.presetId);
assert.match(carriedOption.text, /from another branch/);
assert.match(carriedOption.title, /volume-ridge-radius-cells/);
assert.doesNotMatch(loadedView.select.options.find(option => option.value === available.presetId).text, /another branch/);

// Earlier versions of a label and other stores' pointers stay selectable.
const earlier = { alias: 'live-kiln', label: 'Live kiln', presetId: `vsp-${'d'.repeat(64)}`, publishedAt: '2026-09-18T10:00:00Z',
  source: { branch: 'cc/wake-kiln' }, reason: 'superseded-label' };
const versionsView = await render({ ...mixed, unavailableEntries: [], earlierVersions: [earlier] });
const earlierOption = versionsView.select.options.find(option => option.value === earlier.presetId);
assert.ok(earlierOption, 'an earlier version of a label is listed');
assert.equal(earlierOption.disabled, false, 'an earlier version is selectable');
assert.match(earlierOption.text, /^Live kiln \| earlier 2026-09-18 cc\/wake-kiln \| vsp-dddddddddddd/);
assert.match(versionsView.statuses.at(-1)[0], /1 earlier version/);
const heldView = await render({ ...mixed, unavailableEntries: [], earlierVersions: [{ ...earlier, reason: 'held-label' }] });
assert.match(heldView.select.options.find(option => option.value === earlier.presetId).text, /^Live kiln \| held 2026-09-18 cc\/wake-kiln/,
  'a version the label did not follow is shown as held, not earlier');
assert.match(heldView.select.options.find(option => option.value === earlier.presetId).title, /the label did not follow this version/);
assert.equal((await render({ ...mixed, unavailableEntries: [] })).select.options.length, 1, 'indexes without versions are unchanged');

// A listed earlier version opens through the picker's own commands.
const pickerSource = ['function navigateToSelectedVolumeSettingsPreset(']
  .map(head => source.match(new RegExp(`${head.replace(/[()]/g, '\\$&')}[^]*?\\n\\}`))?.[0]);
assert.ok(pickerSource.every(Boolean), 'picker commands are present');
const assigned = [];
const { selectedVolumeSettingsPresetEntry, selectedVolumeSettingsPresetUrl, volumeSettingsPresetStatus } = versionsView.volume;
const pickerStatus = statusLine();
globalThis.document = cockpitDocument([], { others: { 'settings-preset-select': versionsView.select, 'volume-settings-preset-state': pickerStatus } });
const picker = vm.createContext({
  selectedVolumeSettingsPresetEntry, selectedVolumeSettingsPresetUrl, volumeSettingsPresetStatus,
  isCompositionAuthoring: () => false, authoringBusy: false, setInfo: () => {},
  location: { assign: target => assigned.push(target) }, window: { open: () => null },
});
versionsView.select.value = earlier.presetId;
const opened = vm.runInContext(`${pickerSource.join('\n')}\nnavigateToSelectedVolumeSettingsPreset(false)`, picker);
assert.equal(opened, `/volume-settings-preset.html?preset=${earlier.presetId}`, 'Load here opens the selected earlier version');
assert.deepEqual(assigned, [opened]);
assert.deepEqual(pickerStatus.shown.filter(([text]) => /FAILED/.test(text)), []);

// A corrupt artifact is not described as a version difference, and malformed
// aliases are counted without failing the index.
const corrupt = { alias: 'broken-kiln', label: 'Broken kiln', presetId: `vsp-${'e'.repeat(64)}`, reason: 'invalid-artifact',
  error: 'volume settings preset artifact content hash mismatch' };
const skewed = { ...unavailable, reason: 'schema-skew' };
const reasonsView = await render({ ...mixed, unavailableEntries: [skewed, corrupt], invalidAliases: [{ alias: 'x', path: '/x', error: 'bad' }],
  invalidHistoryRows: [{ alias: 'kiln', path: '/h', line: 2, error: 'bad' }] });
assert.match(reasonsView.select.options.find(option => option.value === skewed.presetId).text, /unavailable on this version/);
assert.match(reasonsView.select.options.find(option => option.value === corrupt.presetId).text, /unreadable artifact/);
assert.doesNotMatch(reasonsView.select.options.find(option => option.value === corrupt.presetId).text, /this version/);
assert.match(reasonsView.statuses.at(-1)[0], /1 unreadable \| 1 malformed label \| 1 malformed history row/);
assert.equal(reasonsView.statuses.at(-1)[1], true);

// The readback at the end of route init and the index load race; whichever
// lands last, the status keeps both the loaded basin's report and the index summary.
for (const order of [['index', 'readback'], ['readback', 'index']]) {
  for (const applied of [0.44, 0.4]) {
    const { statuses, volume } = page({ controls: [cockpitControl('volume-detail', applied)] });
    volume.setActiveVolumeSettingsPresetReceipt(loadedBasin(available, exactProjection, { domControls: { 'volume-detail': { value: 0.44 } } }));
    globalThis.fetch = async () => json(mixed);
    for (const step of order) await (step === 'index' ? volume.refreshVolumeSettingsPresetList() : volume.recordVolumeSettingsPresetApplied());
    const label = `${order.join(' then ')}, ${applied === 0.44 ? 'exact' : 'clamped'} load`, [text, warning] = statuses.at(-1);
    assert.match(text, /^Live kiln \| requested live-kiln/, `${label}: loaded basin report`);
    assert.match(text, /\|\| 1 presets \| 1 unavailable on this version/, `${label}: index summary kept`);
    assert.equal(/changed when loaded here: volume-detail 0\.44 -> 0\.4/.test(text), applied === 0.4, `${label}: readback`);
    assert.equal(warning, true, `${label}: the unavailable basin keeps the warning`);
  }
}

const emptyView = await render({ ...mixed, entries: [] });
assert.equal(emptyView.select.value, '');
assert.match(emptyView.select.options[0].text, /no compatible/i);
assert.equal(emptyView.select.options[1].disabled, true);

const legacyIndex = { ...mixed };
delete legacyIndex.unavailableEntries;
assert.equal((await render(legacyIndex)).select.options.length, 1, 'old index producers remain supported');
assert.equal(validateVolumeSettingsPresetIndex({ ...mixed, futureMetadata: true }), true);
for (const broken of [null, {}, [null], [{ ...unavailable, error: '' }], [{ ...unavailable, presetId: 'invented' }]]) {
  assert.throws(() => validateVolumeSettingsPresetIndex({ ...mixed, unavailableEntries: broken }), /unavailable/i);
}

// Concurrent refreshVolumeSettingsPresetList calls share a single in-flight
// /api/volume-settings-presets request while honoring the requested selection.
{
  let indexFetches = 0;
  const pendingResolvers = [];
  const { select, volume } = page();
  globalThis.fetch = () => {
    indexFetches += 1;
    return new Promise(resolve => { pendingResolvers.push(() => resolve(json({ ...fullIndex, entries: [available, carried] }))); });
  };
  const firstCall = volume.refreshVolumeSettingsPresetList('');
  const secondCall = volume.refreshVolumeSettingsPresetList(carried.presetId);
  for (const resolve of pendingResolvers) resolve();
  await Promise.all([firstCall, secondCall]);
  assert.equal(indexFetches, 1, 'concurrent preset list refreshes must coalesce into one fetch');
  assert.equal(select.value, carried.presetId, 'coalesced refresh preserves the requested preset selection');
}

// An index that cannot be read says so in the picker and the status line.
{
  const { select, statuses, volume } = page();
  globalThis.fetch = async () => json({ error: 'store offline' }, false);
  await assert.rejects(volume.refreshVolumeSettingsPresetList(), /store offline/);
  assert.deepEqual([select.options.map(option => option.text), statuses.at(-1), volume.volumeSettingsPresetIndex], [['Preset index failed'], ['PRESET INDEX FAILED | store offline', true], null]);
}

// Switching basins through loadAuthoredFlameBasin caches the preset schema
// across loads while fetching each requested preset artifact.
{
  const loadBasinFn = source.match(/async function loadAuthoredFlameBasin\([^]*?\n\}/)?.[0];
  assert.ok(loadBasinFn, 'loadAuthoredFlameBasin is present');
  const fetchedUrls = [];
  const loadedReceipts = [];
  const context = vm.createContext({
    window: {},
    console,
    setInfo: () => {},
    fetch: async url => {
      fetchedUrls.push(String(url));
      if (String(url).includes('schemas/volume-settings-preset-schema-v2.json')) {
        return { ok: true, json: async () => ({ schemaIdentity: 'kaminos-volume-settings-preset-schema-v2' }) };
      }
      return { ok: true, json: async () => ({ presetId: String(url), preset: { domControls: { 'emitter-assay-family': { value: 'hearth' } } } }) };
    },
    validateVolumeSettingsPresetDocument: (artifact, id) => {
      loadedReceipts.push(id);
      return { presetId: 'vsp-' + 'a'.repeat(64), label: id, preset: artifact.preset };
    },
    assertExplicitFlameBasinReceipt,
    flameSettingsState: (preset, receipt) => ({ preset, receipt }),
    flameSettingsStateClamps: () => [],
    clampedFlameSettingsState: state => state,
  });
  await vm.runInContext(
    `${loadBasinFn}\n(async () => { await loadAuthoredFlameBasin('kiln-hero'); await loadAuthoredFlameBasin('bowl-wisp'); })()`,
    context,
  );
  const schemaFetches = fetchedUrls.filter(url => url.includes('schemas/volume-settings-preset-schema-v2.json'));
  assert.equal(schemaFetches.length, 1, 'basin switches must reuse the loaded preset schema');
  assert.deepEqual(loadedReceipts, ['kiln-hero', 'bowl-wisp'], 'each basin switch loads and validates its requested preset');
}

// Saving a preset while an earlier preset-list GET is still in flight must
// fetch a fresh post-save index rather than reusing the stale pre-save GET.
{
  const labelInput = { value: 'Newly Saved Basin' };
  const preSaveEntry = {
    alias: 'kiln-hero',
    label: 'Kiln Hero',
    presetId: 'vsp-' + 'a'.repeat(64),
    publishedAt: '2026-10-16T10:00:00Z',
    source: { branch: 'main' },
  };
  const savedEntry = {
    alias: 'newly-saved-basin',
    label: 'Newly Saved Basin',
    presetId: 'vsp-' + 'f'.repeat(64),
    publishedAt: '2026-11-03T08:00:00Z',
    source: { branch: 'cc/speedy-basin-loading-1103' },
  };
  let getCalls = 0, posts = 0;
  let resolvePreSaveGet, layoutReady;
  const { select, volume } = page({ others: { 'settings-preset-label': labelInput } });
  volume.receiveVolumeCockpitLayoutReady(new Promise(resolve => { layoutReady = resolve; }));
  const counts = { controlCount: 70, rendererControlCount: 7, presentationControlCount: 1 };
  globalThis.fetch = async (url, init = {}) => {
    if (init.method === 'POST') {
      posts += 1;
      return json({
        ok: true,
        identity: 'kaminos-volume-settings-preset-write-receipt-v1',
        effective: { schemaIdentity: 'kaminos-volume-settings-preset-schema-v2', presetId: savedEntry.presetId, label: savedEntry.label,
          alias: savedEntry.alias, publishAlias: true, ...counts, storePath: '/tmp/presets' },
      });
    }
    getCalls += 1;
    if (getCalls === 1) return await new Promise(resolve => { resolvePreSaveGet = () => resolve(json({ ...fullIndex, entries: [preSaveEntry] })); });
    return json({ ...fullIndex, entries: [savedEntry, preSaveEntry] });
  };
  const { log } = console;
  console.log = () => {};
  try {
    const staleRefresh = volume.refreshVolumeSettingsPresetList();
    const savePromise = volume.saveVolumeSettingsPreset({ label: 'Newly Saved Basin', preset: counts });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(posts, 0, 'a save waits for the cockpit layout');
    layoutReady();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(posts, 1);
    resolvePreSaveGet();
    await Promise.all([staleRefresh, savePromise]);
  } finally { console.log = log; }
  assert.equal(getCalls, 2, 'post-save refresh must issue a fresh GET instead of joining a pre-save in-flight GET');
  assert.equal(select.value, savedEntry.presetId, 'select must point to the newly saved preset after both refreshes settle');
  assert.equal(volume.volumeSettingsPresetIndex.entries.length, 2, 'cached index must contain the post-save entry list');
}
console.log('volume settings index UI contracts passed');
