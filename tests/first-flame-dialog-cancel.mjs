// kaminos-test: node
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInContext } from 'node:vm';
import {sceneContext} from './helpers/scene-context.mjs';
import { createSceneEdits } from '../src/scene-edit-session.mjs';
import { createWorkingScene } from '../src/working-scene.mjs';
import { resolveFlameLightingRoute } from '../src/scene-authoring.mjs';
import { assertExplicitFlameBasinReceipt, installFirstFlameChoices, openFirstFlameModal } from '../src/first-flame-basin-picker.mjs';

const source = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = source.indexOf('async function addFirstFlameField(');
const end = source.indexOf('function installAuthoringParameterEditing()', start);

function fixture({ holdActivation = false, coldBoot = false, mode = 'saved' } = {}) {
  let field = { composition: null, settings: {}, sourcePresent: false, route: {} };
  let mountCount = 0, pending, releaseActivation, boot, bootCalls = 0, basinLoads = 0;
  const unitCalls = [], infoMessages = [];
  const edits = createSceneEdits({ read: () => null, write: () => {} });
  edits.register('@first-flame-field', {
    read: () => field, check: value => value,
    write: async value => {
      field = value;
      if (value.sourcePresent) {
        mountCount++;
        if (holdActivation) await new Promise(resolve => { releaseActivation = resolve; });
      }
    },
  });
  const select = { value: '', options: [], append(option) { this.options.push(option); } }, button = {}, status = { textContent: '' };
  const handlers = new Map();
  const dialog = {
    removed: false,
    querySelector: selector => selector === 'select' ? select : selector === '[type="button"]' ? button : status,
    addEventListener: (type, callback) => handlers.set(type, callback),
    showModal() {}, remove() { this.removed = true; },
    close() { handlers.get('close')?.(); },
  };
  const settings = {
    source: { presetId: 'saved-immersed-basin', label: 'Whole saved basin' },
    domControls: {
      'volume-physical-mode': { value: '2' },
      'volume-emitter-source-law': { value: 'immersed-source' },
      'volume-pressure-solver': { value: 'converged-open-top' },
      'volume-advection-scheme': { value: 'maccormack' },
      'volume-time-step': { value: 'uniform' },
    },
  };
  const context = {
    workingScene: createWorkingScene(),
    // The fluid route is already up unless coldBoot; a scene without it boots it first (src/fire-boot.mjs).
    volumePrototype: coldBoot ? null : {},
    initKaminosVolumeRoute: () => { bootCalls++; return new Promise((resolve, reject) => {
      boot = { resolve: () => { context.volumePrototype = {}; resolve(); }, reject }; }); },
    structuredClone, AbortController, resolveFlameLightingRoute, installFirstFlameChoices, openFirstFlameModal,
    document: { createElement: type => type === 'dialog' ? dialog : {}, body: { append() {} } },
    fetch: async () => ({ ok: true, json: async () => ({ entries: [
      { presetId: 'retired-basin', label: 'Render Net', sceneFlame: { mode: 'preview', reason: 'Retired combustion model.' } },
      { presetId: 'saved-immersed-basin', label: 'Kiln', sceneFlame: { mode, reason: mode === 'unavailable' ? 'Needs immersed source.' : '' } },
    ] }) }),
    validateVolumeSettingsPresetIndex() {},
    currentFireUnitTemplate: () => null,
    addFireUnitFromBasin: async (id, opts) => { unitCalls.push([id, opts]); if (holdActivation) await new Promise(resolve => { releaseActivation = resolve; }); return 'fire-1'; },
    activeSceneComposition: null, sceneLifecycle:{clearing:false},authoringBusy: false, sceneSaveBlockedByFailedRestore: false,
    scenePlacementTools: { edits }, firstFlameFieldState: () => field,
    loadAuthoredFlameBasin: (_id, opts) => (basinLoads++, context.lastLoadOptions = opts, new Promise((resolve, reject) => { pending = { resolve: () => resolve(settings), reject }; })),
    COMPOSITION_SCHEMA: 'scene-composition', FLAME_EMITTER_ID: 'flame-emitter',
    setActiveSceneObject() {}, setInfo(msg) { infoMessages.push(msg); },
  };
  edits.subscribe(() => { context.activeSceneComposition = field.composition; });
  const guardStart = source.indexOf('function assertSceneConstructionAvailable()');
  const guardEnd = source.indexOf('function checkedObjectData(', guardStart);
  sceneContext(context);
  runInContext(source.slice(guardStart, guardEnd) + source.slice(start, end) + '\nglobalThis.openDialog = openFirstFlameFieldDialog;', context);
  return { context, dialog, button, select, status, edits, settings, unitCalls, infoMessages,
    read: () => field, mounts: () => mountCount, pending: () => pending,
    boot: () => boot, bootCalls: () => bootCalls, basinLoads: () => basinLoads,
    releaseActivation: () => releaseActivation() };
}

test('the Flame menu invokes shared field authoring and Independent Flame invokes unit authoring', async () => {
  const menuStart = source.indexOf('const sceneAddMenu =');
  const menuEnd = source.indexOf("document.getElementById('scene-mesh-file').onchange", menuStart);
  const elements = new Map();
  for (const id of ['scene-add-menu', 'scene-add-menu-trigger', 'scene-add-menu-popup']) {
    elements.set(id, { setAttribute() {}, addEventListener(type, fn) { this[type] = fn; } });
  }
  const calls = [];
  const context = sceneContext({
    document: { getElementById: id => elements.get(id) },
    GEOMETRY_DEFAULTS: {},
    setInfo: message => assert.fail(message),
    openFirstFlameFieldDialog: async ({ unit = false } = {}) => calls.push(unit),
  });
  runInContext(source.slice(menuStart, menuEnd), context);
  const menuMarkup = source.slice(source.indexOf('id="scene-add-menu-popup"'), menuStart);
  for (const [label, unit] of [['Flame', false], ['Independent Flame', true]]) {
    const item = [...menuMarkup.matchAll(/data-scene-add="([^"]+)">([^<]+)<\/button>/g)]
      .find(match => match[2] === label);
    assert.ok(item, `Add menu has ${label}`);
    elements.get('scene-add-menu-popup').click({ target: { closest: () => ({ dataset: { sceneAdd: item[1] } }) } });
    assert.equal(calls.at(-1), unit);
  }
});

test('selection change and a second Add cannot steal cancellation from pending activation', async () => {
  const f = fixture({ holdActivation: true });
  await f.context.openDialog(); f.select.value = 'saved-immersed-basin';
  const first = f.button.onclick({ target: f.button }); f.pending().resolve();
  await new Promise(setImmediate);
  assert.equal(f.edits.state().active.id, '@first-flame-field');
  assert.equal(f.mounts(), 1);
  f.select.value = 'another-saved-immersed-basin'; f.select.onchange();
  // Direct invocation also tests re-entry if a caller bypasses disabled controls.
  await f.button.onclick({ target: f.button });
  f.dialog.close(); f.releaseActivation(); await first;
  assert.equal(f.read().sourcePresent, false, 'dismissal must cancel the original pending activation');
  assert.equal(f.read().composition, null);
  assert.equal(f.edits.state().active, null);
  assert.equal(f.edits.state().undoCount, 0, 'abandoned creation must not commit');
  assert.equal(f.mounts(), 1, 'a second handler must not begin another activation');
  await f.context.openDialog(); f.select.value = 'saved-immersed-basin';
  const retry = f.button.onclick({ target: f.button }); f.pending().resolve();
  await new Promise(setImmediate);
  assert.equal(f.select.disabled, true);
  assert.equal(f.button.disabled, true);
  f.releaseActivation(); await retry;
  assert.equal(f.read().sourcePresent, true);
  assert.equal(f.edits.state().undoCount, 1);
});

for (const lateResult of ['resolve', 'reject']) {
  test(`dismissed Add Flame ignores late basin ${lateResult}, then deliberate retry succeeds`, async () => {
    const f = fixture();
    await f.context.openDialog(); f.select.value = 'saved-immersed-basin';
    const first = f.button.onclick({ target: f.button });
    assert.equal(f.context.authoringBusy, true);
    f.dialog.close(); assert.equal(f.dialog.removed, true);
    if (lateResult === 'resolve') f.pending().resolve();
    else f.pending().reject(Error('basin response failed after dismissal'));
    await first;
    assert.equal(f.read().sourcePresent, false, 'dismissed loading must not create a source');
    assert.equal(f.read().composition, null);
    assert.equal(f.mounts(), 0, 'dismissed loading must not begin activation');
    assert.equal(f.edits.state().undoCount, 0);
    assert.equal(f.edits.state().active, null);
    assert.equal(f.context.authoringBusy, false);
    assert.equal(f.status.textContent, '', 'detached dialog must not receive a late error');
    await f.context.openDialog(); f.select.value = 'saved-immersed-basin';
    const retry = f.button.onclick({ target: f.button }); f.pending().resolve(); await retry;
    assert.equal(f.read().sourcePresent, true);
    assert.equal(f.mounts(), 1);
    assert.equal(f.edits.state().undoCount, 1);
  });
}

for (const lateBoot of ['resolve', 'reject']) {
  test(`a scene without fire: dismissing Add Flame while the fluid boots (late ${lateBoot}) adds nothing, then a retry adds it`, async () => {
    const f = fixture({ coldBoot: true });
    await f.context.openDialog(); f.select.value = 'saved-immersed-basin';
    const first = f.button.onclick({ target: f.button });
    await new Promise(setImmediate);
    assert.equal(f.bootCalls(), 1, 'the add boots the fluid route');
    assert.equal(f.context.authoringBusy, true, 'authoring is held while the fluid boots');
    f.dialog.close();
    if (lateBoot === 'resolve') f.boot().resolve(); else f.boot().reject(Error('no adapter'));
    await first;
    assert.equal(f.basinLoads(), 0, 'a dismissed add does not go on to load the basin');
    assert.equal(f.read().sourcePresent, false);
    assert.equal(f.mounts(), 0);
    assert.equal(f.edits.state().active, null);
    assert.equal(f.edits.state().undoCount, 0);
    assert.equal(f.context.authoringBusy, false);
    await f.context.openDialog(); f.select.value = 'saved-immersed-basin';
    const retry = f.button.onclick({ target: f.button });
    await new Promise(setImmediate);
    if (lateBoot === 'reject') { assert.equal(f.bootCalls(), 2, 'a failed boot is tried again'); f.boot().resolve(); }
    else assert.equal(f.bootCalls(), 1, 'a booted route is reused');
    await new Promise(setImmediate); f.pending().resolve(); await retry;
    assert.equal(f.read().sourcePresent, true);
    assert.equal(f.edits.state().undoCount, 1);
  });
}

test('Add Flame and Independent Flame collapse retired entries to @reactant-preview, avoid false lighting status on units, and suppress fallback info on rejected swap (P3-2)', async () => {
  const f = fixture({ holdActivation: true });
  await f.context.openDialog();
  assert.deepEqual(f.select.options.map(o => o.value), ['', 'saved-immersed-basin', '@reactant-preview']);
  f.select.value = '@reactant-preview'; f.select.onchange();
  assert.equal(f.button.textContent, 'Add Reactant preview');
  f.settings.source = { presetId: 'vsp-' + '1'.repeat(64), label: 'Reactant preview', runtimeFallback: { historicalLookPreserved: false } };
  const adding = f.button.onclick({ target: f.button });
  assert.match(f.status.textContent, /Reactant preview.*lighting/i);
  f.pending().resolve(); await new Promise(setImmediate);
  f.releaseActivation(); await adding;
  assert.equal(f.context.lastLoadOptions?.expectPreview, true);
  assert.match(f.infoMessages.at(-1), /Added the Reactant preview/);

  // Independent Flame (unit: true) must NOT promise scene lighting preparation.
  const u = fixture({ holdActivation: true });
  await u.context.openDialog({ unit: true });
  assert.deepEqual(u.select.options.map(o => o.value), ['', 'saved-immersed-basin', '@reactant-preview']);
  u.select.value = '@reactant-preview'; u.select.onchange();
  const unitAdding = u.button.onclick({ target: u.button });
  assert.doesNotMatch(u.status.textContent, /lighting/i);
  u.releaseActivation(); await unitAdding;
  assert.equal(u.unitCalls[0][0], '@reactant-preview');
  assert.equal(u.unitCalls[0][1].expectPreview, true);

  // loadAuthoredFlameBasin with expectPreview: false rejects unexpected fallback BEFORE writing setInfo (P3-2).
  const loadFn = source.match(/async function loadAuthoredFlameBasin\([^]*?\n\}/)?.[0];
  assert.ok(loadFn);
  const infos = [];
  const loadCtx = sceneContext({
    window: {}, console: { warn() {} }, setInfo: m => infos.push(m),
    fetch: async url => ({
      ok: true,
      json: async () => String(url).includes('schema')
        ? { schemaIdentity: 'kaminos-volume-settings-preset-schema-v2' }
        : { preset: { domControls: { 'emitter-assay-family': { value: 'ring' } } } },
    }),
    validateVolumeSettingsPresetDocument: () => ({
      presetId: 'vsp-' + '1'.repeat(64),
      label: 'Reactant preview',
      preset: { domControls: { 'emitter-assay-family': { value: 'ring' } } },
      runtimeFallback: { warning: 'BASIN REPLACED: stale: Loaded cheap Reactant preview instead.' },
    }),
    flameSettingsState: s => s, flameSettingsStateClamps: () => [], clampedFlameSettingsState: s => s,
    assertExplicitFlameBasinReceipt,
  });
  await assert.rejects(
    runInContext(`${loadFn}\nloadAuthoredFlameBasin('saved-id', { expectPreview: false })`, loadCtx),
    /Basin availability changed/,
  );
  assert.deepEqual(infos, [], 'rejected unexpected fallback must not write a Loaded warning to #info-bar');

  // r2 P2-02: explicit @reactant-preview in ordinary loadAuthoredFlameBasin must apply the preview's own aperture
  // (matching an identical stored copy, worker preparation, and independent loadFireUnitRuntimeBasin at ordinary 0.2 and 0 radii),
  // while historical scene recovery ({ sourceSize: 'current' }) still preserves the current emitter radius.
  const { execFileSync } = await import('node:child_process');
  const { validateVolumeSettingsPresetDocument } = await import('../src/volume-settings-preset-contract.mjs');
  const { flameSettingsState, flameSettingsStateClamps, clampedFlameSettingsState, setFlameEmitterPose } = await import('../src/page/flame.mjs');
  const { setVolumeControlValue } = await import('../src/page/volume.mjs');
  const { immersedControlsForFlamePose } = await import('../src/scene-flame-emitter.mjs');
  const { projectFireSettingsToSchema } = await import('../src/scene-fire-domain.mjs');
  const { flamePresetForLocalControls } = await import('../src/flame-authoring.mjs');
  const { loadFireUnitRuntimeBasin } = await import('../src/first-flame-basin-picker.mjs');

  const schema = JSON.parse(readFileSync(new URL('../schemas/volume-settings-preset-schema-v2.json', import.meta.url), 'utf8'));
  const previewDoc = JSON.parse(execFileSync('python3', ['-c', `
import json, sys, tempfile, pathlib
sys.path.insert(0, ${JSON.stringify(new URL('..', import.meta.url).pathname)})
import serve
with tempfile.TemporaryDirectory() as td:
    print(json.dumps(serve.read_runtime_volume_settings_preset([('local', pathlib.Path(td))], '@reactant-preview')))
`], { encoding: 'utf8' }));
  const savedCopyDoc = { ...structuredClone(previewDoc), label: 'Stored preview copy', requestedPresetRef: previewDoc.presetId };
  delete savedCopyDoc.runtimeFallback;

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  try {
    setFlameEmitterPose({ position: [0, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
    for (const startingRadius of [0.2, 0]) {
      const domInputs = new Map();
      const makeInput = id => ({
        id,
        tagName: 'INPUT',
        type: 'range',
        min: id === 'volume-immersed-radius' ? '0' : '-100000',
        max: '100000',
        step: 'any',
        value: id === 'volume-immersed-radius' ? String(startingRadius) : '0',
        checked: false,
        dataset: { volumeSettingsRole: 'basin', volumeSceneRequest: 'flame', requestedMode: 'on' },
        closest: () => null,
        querySelectorAll: () => [globalThis.document.getElementById('volume-immersed-radius')],
        cloneNode() {
          return {
            step: 'any',
            min: this.min,
            max: this.max,
            _val: this.value,
            set value(v) { this._val = String(v); },
            get value() { return this._val; },
          };
        },
      });
      globalThis.document = {
        getElementById(id) {
          if (!domInputs.has(id)) domInputs.set(id, makeInput(id));
          return domInputs.get(id);
        },
        querySelector() {
          return { dataset: { raymarchSmokePresentation: 'on' } };
        },
        querySelectorAll(sel) {
          if (String(sel).includes('raymarch-smoke-presentation')) return [{ dataset: { raymarchSmokePresentation: 'on' }, classList: { contains: () => true } }];
          if (String(sel).includes('volume-immersed-radius') || String(sel).includes('input')) return [this.getElementById('volume-immersed-radius')];
          return [];
        },
      };
      globalThis.window = { location: { href: 'http://localhost/' } };
      setVolumeControlValue('volume-immersed-radius', startingRadius);

      const responder = async url => ({
        ok: true,
        json: async () => String(url).includes('schema')
          ? schema
          : String(url).includes(encodeURIComponent('@reactant-preview'))
            ? previewDoc
            : savedCopyDoc,
      });

      const pageCtx = sceneContext({
        window: globalThis.window,
        console: { warn() {} },
        setInfo() {},
        fetch: responder,
        validateVolumeSettingsPresetDocument,
        ...(typeof assertExplicitFlameBasinReceipt === 'function' ? { assertExplicitFlameBasinReceipt } : {}),
        flameSettingsState,
        flameSettingsStateClamps,
        clampedFlameSettingsState,
      });

      const explicitOrdinary = await runInContext(`${loadFn}\nloadAuthoredFlameBasin('@reactant-preview', { expectPreview: true })`, pageCtx);
      const savedOrdinary = await runInContext(`${loadFn}\nloadAuthoredFlameBasin(${JSON.stringify(savedCopyDoc.presetId)}, { expectPreview: false })`, pageCtx);
      const recoveryOrdinary = await runInContext(`${loadFn}\nloadAuthoredFlameBasin('@reactant-preview', { sourceSize: 'current' })`, pageCtx);
      const independentPreview = await loadFireUnitRuntimeBasin('@reactant-preview', {
        expectPreview: true,
        localScale: 1,
        fetch: responder,
        validateVolumeSettingsPresetDocument,
        projectFireSettingsToSchema,
        flamePresetForLocalControls,
      });

      const ordRadius = Number(explicitOrdinary.domControls['volume-immersed-radius'].value);
      const savedRadius = Number(savedOrdinary.domControls['volume-immersed-radius'].value);
      const indRadius = Number(independentPreview.settings.domControls['volume-immersed-radius'].value);
      assert.equal(ordRadius, savedRadius, `explicit @reactant-preview radius must match identical stored copy (start=${startingRadius})`);
      assert.equal(ordRadius, indRadius, `explicit @reactant-preview radius must match independent loader (start=${startingRadius})`);
      const ordImmersed = immersedControlsForFlamePose({ immersedRadius: ordRadius }, { position: [0, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, true);
      assert.equal(ordImmersed.immersedSourceEnabled, true, `explicit @reactant-preview must enable source injection even from startingRadius=${startingRadius}`);
      assert.equal(Number(recoveryOrdinary.domControls['volume-immersed-radius'].value), startingRadius, 'scene-reopen fallback with sourceSize:current preserves current emitter radius');
    }
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});
