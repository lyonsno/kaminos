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
import { gridTuningPlan } from '../src/volume-grid-tuning.mjs';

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

    // r3 P2-02 & P2-03: independent Add, Apply, Undo, and Save basin must:
    // (a) compile adaptive-material settings from the detached unit document rather than leaking main-page controls in either direction (including non-default budget/weights),
    // (b) retain retired aperture pattern requests ('spiral' and 'concentric') across detached projection, seeding, editing, POST readback, and worker placement until explicitly changed by the author.
    const { readVolumeControls, buildVolumeAgentCaptureRoute, volumeSceneControlId, setVolumeControlValue: setMainControl } = await import('../src/page/volume.mjs');
    const { createFireUnitControlDocument, mountFireUnitAuthoring, setFireUnitControlValue } = await import('../src/fire-unit-authoring.mjs');
    const { persistedFlamePreset } = await import('../src/first-flame-basin-picker.mjs');
    const { GRID_TUNING_FIELDS } = await import('../src/volume-grid-tuning.mjs');
    const { ADAPTIVE_MATERIAL_FIELDS } = await import('../src/volume-adaptive-material-controls.mjs');
    const { createSceneWorkerFireSettingsLoader } = await import('../src/scene-worker-fire-settings.mjs');
    const { prepareFirstFlame } = await import('../src/scene-worker-sources.mjs');
    const { volumeSettingsPresetControlValuesEqual } = await import('../src/volume-settings-preset-contract.mjs');

    const definitions = JSON.parse(execFileSync('python3', [
      new URL('../tools/scene-worker-control-definitions.py', import.meta.url).pathname,
      '--page',
      new URL('../index.html', import.meta.url).pathname,
    ], { encoding: 'utf8' })).controls;

    // Extract actual seedControls and addFireUnitFromBasin from index.html
    const seedMatch = source.match(/seedControls\(copy,values\)\{[^\n]+\}/)?.[0];
    const addUnitFn = source.match(/async function addFireUnitFromBasin\([^]*?\n\}/)?.[0];
    assert.ok(seedMatch && addUnitFn, 'seedControls and addFireUnitFromBasin must be present in index.html');

    const makeRealDomNode = (id, def) => {
      const isSelect = def?.type === 'select-one';
      const el = {
        id,
        tagName: isSelect ? 'SELECT' : 'INPUT',
        type: def?.type ?? 'range',
        min: def?.min ?? '-100000',
        max: def?.max ?? '100000',
        step: def?.step || 'any',
        checked: Boolean(def?.checked),
        _selected: isSelect ? String(def?.value ?? def?.options?.[0] ?? '') : '',
        _val: String(def?.value ?? '0'),
        options: [],
        children: [],
        dataset: {
          volumeSettingsRole: 'basin',
          ...(id === 'volume-scene' ? { volumeSceneRequest: 'flame' } : {}),
          ...(id === 'raymarch-smoke-presentation-control' ? { requestedMode: 'on' } : {}),
        },
        style: {},
        validity: { valid: true },
        classList: { add() {}, toggle() {}, contains: () => false },
        listeners: new Map(),
        attributes: new Map(),
        closest: () => null,
        focus() {},
        setAttribute(k, v) { this.attributes.set(k, String(v)); },
        getAttribute(k) { return this.attributes.get(k) ?? null; },
        addEventListener(type, fn) {
          const list = this.listeners.get(type) ?? [];
          list.push(fn);
          this.listeners.set(type, list);
        },
        removeEventListener() {},
        dispatchEvent(ev) { for (const fn of this.listeners.get(ev.type) ?? []) fn(ev); },
        append(...nodes) {
          this.children.push(...nodes);
          if (this.tagName === 'SELECT') {
            for (const n of nodes) this.options.push(n);
            if (!this._selected && this.options.length) this._selected = this.options[0].value;
          }
        },
        prepend(...nodes) { this.children.unshift(...nodes); },
        replaceChildren() { this.children = []; this.options = []; this._selected = ''; },
        insertBefore(node) { this.children.push(node); },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        cloneNode() {
          const clone = makeRealDomNode(this.id, {
            type: this.type,
            min: this.min,
            max: this.max,
            step: this.step,
            checked: this.checked,
            value: this.value,
            options: this.options.map(o => o.value),
          });
          clone.dataset = { ...this.dataset };
          return clone;
        },
      };
      if (isSelect) {
        for (const optVal of def?.options ?? []) {
          el.options.push({ tagName: 'OPTION', value: String(optVal), textContent: String(optVal), cloneNode() { return { ...this }; } });
        }
        Object.defineProperty(el, 'value', {
          get() { return this._selected; },
          set(v) {
            const s = String(v);
            this._selected = this.options.some(o => o.value === s) ? s : '';
          },
        });
      } else {
        Object.defineProperty(el, 'value', {
          get() { return this._val; },
          set(v) { this._val = String(v); },
        });
      }
      return el;
    };

    const buildMainDocument = () => {
      const nodes = new Map();
      for (const [id, def] of Object.entries(definitions)) {
        nodes.set(id, makeRealDomNode(id, def));
      }
      nodes.set('raymarch-smoke-presentation-control', makeRealDomNode('raymarch-smoke-presentation-control', { type: 'hidden', value: 'on' }));
      for (const id of ['flame-basin-current', 'flame-basin-label', 'flame-basin-save', 'flame-basin-search', 'flame-basin-select', 'flame-basin-apply', 'flame-basin-refresh', 'flame-basin-status']) {
        nodes.set(id, makeRealDomNode(id, { type: id === 'flame-basin-select' ? 'select-one' : 'text', value: '', options: [] }));
      }
      let lastDetachedNodes = null;
      const doc = {
        activeElement: null,
        body: { append() {} },
        addEventListener() {},
        removeEventListener() {},
        createElement: tag => makeRealDomNode('', { type: tag === 'select' ? 'select-one' : 'text', value: '', options: [] }),
        getElementById(id) {
          if (id === 'volume-controls') {
            return {
              closest: () => null,
              querySelectorAll: () => [...nodes.values()].filter(n => definitions[n.id]),
            };
          }
          if (!nodes.has(id)) nodes.set(id, makeRealDomNode(id, { type: 'range', value: '0' }));
          return nodes.get(id);
        },
        querySelector: () => ({ dataset: { requestedMode: 'on' } }),
        querySelectorAll: () => [...nodes.values()].filter(n => definitions[n.id]),
        get lastDetachedNodes() { return lastDetachedNodes; },
        implementation: {
          createHTMLDocument() {
            const p = new Map();
            lastDetachedNodes = p;
            return {
              body: { append(node) { node.ownerDocument = this; p.set(node.id, node); } },
              getElementById: id => p.get(id) ?? null,
              createElement: tag => makeRealDomNode('', { type: tag === 'select' ? 'select-one' : 'text', value: '', options: [] }),
              querySelectorAll: () => [...p.values()],
            };
          },
        },
      };
      return doc;
    };

    const storeSavedVariants = JSON.parse(execFileSync('python3', ['-c', `
import copy, io, json, pathlib, sys, tempfile
from urllib.parse import urlparse, parse_qsl, urlencode, urlunparse
sys.path.insert(0, ${JSON.stringify(new URL('..', import.meta.url).pathname)})
import serve

def store_doc(preset_payload, label):
    body = json.dumps({'label': label, 'preset': preset_payload}).encode('utf-8')
    with tempfile.TemporaryDirectory() as local_td, tempfile.TemporaryDirectory() as shared_td:
        old_l, old_s = serve.VOLUME_SETTINGS_STORE, serve.SHARED_BASIN_STORE
        serve.VOLUME_SETTINGS_STORE, serve.SHARED_BASIN_STORE = pathlib.Path(local_td), pathlib.Path(shared_td)
        try:
            h = serve.KaminosHandler.__new__(serve.KaminosHandler)
            h.headers = {'Content-Length': str(len(body))}
            h.rfile = io.BytesIO(body)
            out = {}
            h.send_json = lambda p, s=200: out.update({'status': s, 'payload': p})
            h.handle_volume_settings_presets_post()
            assert out['status'] == 200, out
            pid = out['payload']['effective']['presetId']
            return serve.read_runtime_volume_settings_preset([('shared', pathlib.Path(shared_td)), ('local', pathlib.Path(local_td))], pid)
        finally:
            serve.VOLUME_SETTINGS_STORE, serve.SHARED_BASIN_STORE = old_l, old_s

with tempfile.TemporaryDirectory() as td:
    base = serve.read_runtime_volume_settings_preset([('local', pathlib.Path(td))], '@reactant-preview')['preset']

# 1. Adaptive-enabled saved basin with non-default budget=2.25 and reaction-weight=1.6
adap = copy.deepcopy(base)
adap['domControls']['volume-world-smoke']['value'] = 'on'
adap['domControls']['volume-adaptive-material']['value'] = True
adap['domControls']['volume-adaptive-budget']['value'] = 2.25
adap['domControls']['volume-adaptive-reaction-weight']['value'] = 1.6
u = urlparse(adap['route'])
q = dict(parse_qsl(u.query, keep_blank_values=True))
q.update({'volume_world_smoke': 'on', 'volume_adaptive_material': 'true', 'volume_adaptive_budget': '2.25', 'volume_adaptive_reaction_weight': '1.6'})
adap['route'] = urlunparse(u._replace(query=urlencode(q)))
adap_doc = store_doc(adap, 'Adaptive Custom Basin')

# 2. Retired aperture 'spiral' and 'concentric' basins stored with rawValue-only descriptor
retired_docs = {}
for pat in ('spiral', 'concentric'):
    rp = copy.deepcopy(base)
    d = copy.deepcopy(rp['domControls']['volume-emitter-aperture-pattern'])
    d.pop('value', None)
    d['rawValue'] = pat
    rp['domControls']['volume-emitter-aperture-pattern'] = d
    u2 = urlparse(rp['route'])
    q2 = dict(parse_qsl(u2.query, keep_blank_values=True))
    q2['volume_emitter_aperture_pattern'] = pat
    rp['route'] = urlunparse(u2._replace(query=urlencode(q2)))
    retired_docs[pat] = store_doc(rp, f'Retired {pat}')

# 3. Valid widened-range preset (steps=180) — verifies legitimately accepted widened bounds are preserved across subsequent rejected Apply
wide_180 = copy.deepcopy(base)
wide_180['domControls']['volume-steps']['value'] = 180
uw = urlparse(wide_180['route'])
qw = dict(parse_qsl(uw.query, keep_blank_values=True))
qw['volume_steps'] = '180'
wide_180['route'] = urlunparse(uw._replace(query=urlencode(qw)))
wide_180_doc = store_doc(wide_180, 'Wide Steps 180')

# 4. Invalid adaptive candidate (maxDetail=1.5, steps=320, shape, adaptive=True) — widens range max 160->320 then fails in compile() before edits.begin()
bad_adap = copy.deepcopy(base)
bad_adap['domControls']['volume-world-smoke']['value'] = 'on'
bad_adap['domControls']['volume-adaptive-material']['value'] = True
bad_adap['domControls']['volume-adaptive-max-detail']['value'] = 1.5
bad_adap['domControls']['volume-steps']['value'] = 320
bad_adap['domControls']['volume-emitter-aperture-pattern']['value'] = 'shape'
u3 = urlparse(bad_adap['route'])
q3 = dict(parse_qsl(u3.query, keep_blank_values=True))
q3.update({'volume_world_smoke': 'on', 'volume_adaptive_material': 'true', 'volume_adaptive_max_detail': '1.5', 'volume_steps': '320', 'volume_emitter_aperture_pattern': 'shape'})
bad_adap['route'] = urlunparse(u3._replace(query=urlencode(q3)))
bad_adap_doc = store_doc(bad_adap, 'Invalid Adaptive MaxDetail 1.5')

# 5. Invalid fine-velocity grid candidate (fineVelocity=1, steps=320, shape, adaptive=True) — widens range max 160->320 & appends option '1' then fails inside owner writer during edits.apply()
bad_grid = copy.deepcopy(base)
bad_grid['domControls']['volume-world-smoke']['value'] = 'on'
bad_grid['domControls']['volume-adaptive-material']['value'] = True
bad_grid['domControls']['volume-fine-velocity']['value'] = 1
bad_grid['domControls']['volume-steps']['value'] = 320
bad_grid['domControls']['volume-emitter-aperture-pattern']['value'] = 'shape'
u4 = urlparse(bad_grid['route'])
q4 = dict(parse_qsl(u4.query, keep_blank_values=True))
q4.update({'volume_world_smoke': 'on', 'volume_adaptive_material': 'true', 'volume_fine_velocity': '1', 'volume_steps': '320', 'volume_emitter_aperture_pattern': 'shape'})
bad_grid['route'] = urlunparse(u4._replace(query=urlencode(q4)))
bad_grid_doc = store_doc(bad_grid, 'Invalid Fine Velocity 1')

print(json.dumps({
    'adaptive': adap_doc,
    'spiral': retired_docs['spiral'],
    'concentric': retired_docs['concentric'],
    'wide180': wide_180_doc,
    'badAdaptive': bad_adap_doc,
    'badGrid': bad_grid_doc,
}))
`], { encoding: 'utf8' }));

    const postPresetToServer = (preset, label) => JSON.parse(execFileSync('python3', ['-c', `
import io, json, pathlib, sys, tempfile
sys.path.insert(0, ${JSON.stringify(new URL('..', import.meta.url).pathname)})
import serve
body = json.dumps({'label': ${JSON.stringify(label)}, 'preset': json.loads(sys.stdin.read())}).encode('utf-8')
with tempfile.TemporaryDirectory() as local_td, tempfile.TemporaryDirectory() as shared_td:
    old_l, old_s = serve.VOLUME_SETTINGS_STORE, serve.SHARED_BASIN_STORE
    serve.VOLUME_SETTINGS_STORE, serve.SHARED_BASIN_STORE = pathlib.Path(local_td), pathlib.Path(shared_td)
    try:
        h = serve.KaminosHandler.__new__(serve.KaminosHandler)
        h.headers = {'Content-Length': str(len(body))}
        h.rfile = io.BytesIO(body)
        out = {}
        h.send_json = lambda p, s=200: out.update({'status': s, 'payload': p})
        h.handle_volume_settings_presets_post()
        assert out['status'] == 200, out
        pid = out['payload']['effective']['presetId']
        layers = [('shared', pathlib.Path(shared_td)), ('local', pathlib.Path(local_td))]
        print(json.dumps({'receipt': out['payload'], 'doc': serve.read_runtime_volume_settings_preset(layers, pid)}))
    finally:
        serve.VOLUME_SETTINGS_STORE, serve.SHARED_BASIN_STORE = old_l, old_s
`], { input: JSON.stringify(preset), encoding: 'utf8' }));

    const mainDoc = buildMainDocument();
    globalThis.document = mainDoc;
    globalThis.window = { location: { href: 'http://localhost/' }, addEventListener() {}, removeEventListener() {} };

    const docsById = new Map([
      ['@reactant-preview', previewDoc],
      [storeSavedVariants.adaptive.presetId, storeSavedVariants.adaptive],
      [storeSavedVariants.spiral.presetId, storeSavedVariants.spiral],
      [storeSavedVariants.concentric.presetId, storeSavedVariants.concentric],
      [storeSavedVariants.wide180.presetId, storeSavedVariants.wide180],
      [storeSavedVariants.badAdaptive.presetId, storeSavedVariants.badAdaptive],
      [storeSavedVariants.badGrid.presetId, storeSavedVariants.badGrid],
    ]);
    const unitFetch = async url => {
      const s = String(url);
      if (s.includes('schema')) return { ok: true, json: async () => schema };
      for (const [k, v] of docsById) {
        if (s.includes(encodeURIComponent(k))) return { ok: true, json: async () => v };
      }
      throw Error('Unexpected URL ' + s);
    };

    const seedControlsFn = runInContext(`({ ${seedMatch} }).seedControls`, sceneContext({
      volumeSceneControlId,
      setFireUnitControlValue,
      GRID_TUNING_FIELDS,
      ADAPTIVE_MATERIAL_FIELDS,
    }));
    const compileFn = (copy, settings) => readVolumeControls({
      quality: 'full',
      document: copy,
      routeParams: new URLSearchParams(new URL(settings.route, 'http://localhost/').search),
    });

    // Direction 1 (r3 P2-02): Main page adaptive material ON (budget=2.4), selected basin is @reactant-preview (adaptive OFF).
    mainDoc.getElementById('volume-adaptive-material').checked = true;
    setMainControl('volume-adaptive-budget', 2.4);
    let capturedAddUnitArgs = null;
    const addUnitCtx = sceneContext({
      document: mainDoc,
      location: { href: 'http://localhost/' },
      URL,
      URLSearchParams,
      fetch: unitFetch,
      currentFireUnitTemplate: () => null,
      activeSceneComposition: null,
      flameEmitterPose: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      flameDomainScale: 1,
      loadFireUnitRuntimeBasin,
      validateVolumeSettingsPresetDocument,
      projectFireSettingsToSchema,
      flamePresetForLocalControls,
      createFireUnitControlDocument,
      readVolumeControls,
      addAuthoredFireUnit: async args => { capturedAddUnitArgs = args; return 'fire:1'; },
    });
    await runInContext(`${addUnitFn}\naddFireUnitFromBasin('@reactant-preview', { expectPreview: true })`, addUnitCtx);
    assert.equal(capturedAddUnitArgs.controls.adaptiveMaterial, null, 'independent Add of @reactant-preview must not inherit main-page adaptiveMaterial ON');

    // Direction 2 (r3 P2-02): Now turn main page adaptive material OFF, mount independent unit starting from @reactant-preview,
    // Apply saved adaptive basin (ON, budget=2.25, reactionWeight=1.6), verify Undo/Redo and Save basin readback!
    mainDoc.getElementById('volume-adaptive-material').checked = false;
    setMainControl('volume-adaptive-budget', 1);

    let unitLive = {
      settings: structuredClone(capturedAddUnitArgs.settings),
      controls: structuredClone(capturedAddUnitArgs.controls),
      emitter: { scale: [1, 1, 1] },
    };
    const unitEdits = createSceneEdits({ read: () => null, write: () => {} });
    unitEdits.register('@unit:p202', {
      read: () => structuredClone(unitLive),
      check: v => v,
      write: v => {
        gridTuningPlan(v.controls);
        unitLive = structuredClone(v);
      },
    });
    const unitRoot = makeRealDomNode('unit-root', { type: 'text', value: '' });
    unitRoot.querySelector = sel => {
      const m = /^\[data-fire-control-id="([^"]+)"\]$/.exec(sel);
      return m ? (mainDoc.lastDetachedNodes?.get(m[1]) ?? null) : null;
    };
    let lastSavedServer = null;
    let simulateFailedPostForLabel = null;
    const unitErrors = [];
    const mountedUnit = mountFireUnitAuthoring({
      document: mainDoc,
      root: unitRoot,
      owner: {
        root: { scale: { x: 1 } },
        capture: () => structuredClone(unitLive),
        runtime: { debugState: () => ({}), validateGridControls: c => gridTuningPlan(c) },
        worldOverlay: () => ({ mode: 'off', summary: '' }),
        setWorldOverlay() {},
      },
      edits: unitEdits,
      target: '@unit:p202',
      seedSettings: capturedAddUnitArgs.settings,
      compile: compileFn,
      seedControls: seedControlsFn,
      listBasins: async () => ({
        entries: [
          { presetId: storeSavedVariants.adaptive.presetId, label: 'Adaptive Custom Basin', sceneFlame: { mode: 'saved' } },
          { presetId: storeSavedVariants.spiral.presetId, label: 'Retired spiral', sceneFlame: { mode: 'saved' } },
          { presetId: storeSavedVariants.concentric.presetId, label: 'Retired concentric', sceneFlame: { mode: 'saved' } },
          { presetId: storeSavedVariants.wide180.presetId, label: 'Wide Steps 180', sceneFlame: { mode: 'saved' } },
          { presetId: storeSavedVariants.badAdaptive.presetId, label: 'Invalid Adaptive MaxDetail 1.5', sceneFlame: { mode: 'saved' } },
          { presetId: storeSavedVariants.badGrid.presetId, label: 'Invalid Fine Velocity 1', sceneFlame: { mode: 'saved' } },
        ],
      }),
      loadBasin: async (id, opts) => (await loadFireUnitRuntimeBasin(id, {
        ...opts,
        localScale: 1,
        fetch: unitFetch,
        validateVolumeSettingsPresetDocument,
        projectFireSettingsToSchema,
        flamePresetForLocalControls,
      })).settings,
      saveBasin: async (snap, label) => {
        if (simulateFailedPostForLabel && label === simulateFailedPostForLabel) {
          throw new Error(`SIMULATED FAILED POST: ${label}`);
        }
        const outgoing = persistedFlamePreset(snap, 1, buildVolumeAgentCaptureRoute);
        lastSavedServer = postPresetToServer(outgoing, label);
        return lastSavedServer.receipt;
      },
      onError: err => { unitErrors.push(err); },
    });
    await new Promise(setImmediate);
    const detached = mainDoc.lastDetachedNodes;
    const findByAriaLabel = (rootNode, ariaLabel) => {
      if (rootNode?.getAttribute?.('aria-label') === ariaLabel) return rootNode;
      for (const child of rootNode?.children ?? []) {
        const hit = findByAriaLabel(child, ariaLabel);
        if (hit) return hit;
      }
      return null;
    };
    const rayCountAlias = findByAriaLabel(unitRoot, 'Flame Ray count');
    assert.ok(rayCountAlias, 'mounted independent unit must render visible Flame Ray count alias input');

    const assertFreshUnitSave = async expectedLabel => {
      const errorsBeforeSave = unitErrors.length;
      lastSavedServer = null;
      detached.get('flame-basin-label').value = expectedLabel;
      await detached.get('flame-basin-save').onclick();
      assert.equal(unitErrors.length, errorsBeforeSave, `Save basin "${expectedLabel}" must not record new unitErrors`);
      assert.ok(lastSavedServer, `Save basin "${expectedLabel}" must complete a fresh server POST`);
      assert.equal(lastSavedServer.receipt.effective.label, expectedLabel);
      return lastSavedServer;
    };

    // Apply Adaptive Custom Basin while main page adaptiveMaterial is OFF
    detached.get('flame-basin-select').value = storeSavedVariants.adaptive.presetId;
    detached.get('flame-basin-select').onchange();
    await detached.get('flame-basin-apply').onclick();
    assert.equal(unitLive.controls.adaptiveMaterial?.budget, 2.25, 'independent Apply must compile unit adaptive budget 2.25 even when main page is OFF');
    assert.equal(unitLive.controls.adaptiveMaterial?.weights?.reaction, 1.6);
    assert.equal(unitLive.settings.domControls['volume-adaptive-material'].value, true);

    // Undo restores @reactant-preview (adaptive OFF), Redo restores Adaptive Custom Basin (adaptive ON, budget 2.25)
    unitEdits.undo();
    mountedUnit.sync();
    assert.equal(unitLive.controls.adaptiveMaterial, null);
    unitEdits.redo();
    mountedUnit.sync();
    assert.equal(unitLive.controls.adaptiveMaterial?.budget, 2.25);

    await assertFreshUnitSave('Saved Adaptive Roundtrip');
    assert.equal(lastSavedServer.doc.preset.domControls['volume-adaptive-material'].value, true);
    assert.equal(lastSavedServer.doc.preset.domControls['volume-adaptive-budget'].value, 2.25);
    assert.equal(lastSavedServer.doc.preset.domControls['volume-adaptive-reaction-weight'].value, 1.6);

    // r3 P2-03: Apply 'spiral' and 'concentric' retired-aperture basins, edit volume-steps=14, Save basin,
    // verify non-edited controls match original accepted settings AND worker prepareFirstFlame reopens the saved basin with 'spiral'/'concentric'!
    for (const pat of ['spiral', 'concentric']) {
      const origDoc = storeSavedVariants[pat];
      detached.get('flame-basin-select').value = origDoc.presetId;
      detached.get('flame-basin-select').onchange();
      await detached.get('flame-basin-apply').onclick();

      assert.equal(unitLive.controls.emitterAperturePattern, pat, `compiled unit controls must retain retired aperture ${pat}`);
      assert.equal(unitLive.settings.domControls['volume-emitter-aperture-pattern'].value, pat);

      const stepsInput = detached.get('volume-steps');
      stepsInput.value = '14';
      stepsInput.dispatchEvent({ type: 'change' });

      await assertFreshUnitSave(`Saved Retired ${pat}`);

      const savedDoc = lastSavedServer.doc;
      assert.equal(savedDoc.preset.domControls['volume-emitter-aperture-pattern'].value, pat, `stored readback must retain ${pat}`);
      assert.equal(savedDoc.preset.domControls['volume-steps'].value, 14);

      const expectedPreset = structuredClone(origDoc.preset);
      expectedPreset.domControls['volume-steps'] = { ...expectedPreset.domControls['volume-steps'], value: 14 };
      delete expectedPreset.domControls['volume-steps'].rawValue;
      assert.equal(volumeSettingsPresetControlValuesEqual(savedDoc.preset, expectedPreset), true, `all unedited controls must match original ${pat} basin`);

      const workerLoader = createSceneWorkerFireSettingsLoader({
        definitions,
        mappingOptions: () => ({
          route: { activeVolumeRayBudgetPreset: '', routedVolumeRayBudgetPreset: '', activeCanonicalVolumeMacroPreset: '' },
          params: new URLSearchParams(),
          lightFieldParams: resolveFlameLightingRoute(new URLSearchParams('volume_light_field=1')),
        }),
        fetch: async url => ({ ok: true, json: async () => String(url).includes('schema') ? schema : savedDoc }),
      });
      const workerPlaced = await prepareFirstFlame(savedDoc.presetId, workerLoader, { signal: new AbortController().signal, assertCurrent() {} });
      assert.equal(workerPlaced.field.values.controls.emitterAperturePattern, pat, `worker must reopen independent-saved ${pat} basin`);
    }

    // Explicit author change on the detached aperture select (including choosing 'shape' itself, then 'jets') replaces the retired pattern request
    const apSelect = detached.get('volume-emitter-aperture-pattern');
    apSelect.value = 'shape';
    apSelect.dispatchEvent({ type: 'change' });
    assert.equal(unitLive.controls.emitterAperturePattern, 'shape');
    assert.equal(unitLive.settings.domControls['volume-emitter-aperture-pattern'].value, 'shape');
    apSelect.value = 'jets';
    apSelect.dispatchEvent({ type: 'change' });
    assert.equal(unitLive.controls.emitterAperturePattern, 'jets');
    assert.equal(unitLive.settings.domControls['volume-emitter-aperture-pattern'].value, 'jets');
    assert.deepEqual(unitErrors, [], 'no unexpected errors during happy-path unit edits');

    // r4 P2-01 failure-transaction verification:
    // Establish an accepted flame with retired 'spiral' aperture, volume-steps = 14, and adaptiveMaterial = OFF.
    detached.get('flame-basin-select').value = storeSavedVariants.spiral.presetId;
    detached.get('flame-basin-select').onchange();
    await detached.get('flame-basin-apply').onclick();
    detached.get('volume-steps').value = '14';
    detached.get('volume-steps').dispatchEvent({ type: 'change' });
    assert.equal(unitLive.controls.emitterAperturePattern, 'spiral');
    assert.equal(unitLive.settings.domControls['volume-steps'].value, 14);
    assert.equal(unitLive.controls.adaptiveMaterial, null);
    assert.deepEqual(unitErrors, []);

    const expectedAcceptedSpiralPreset = structuredClone(storeSavedVariants.spiral.preset);
    expectedAcceptedSpiralPreset.domControls['volume-steps'] = { ...expectedAcceptedSpiralPreset.domControls['volume-steps'], value: 14 };
    delete expectedAcceptedSpiralPreset.domControls['volume-steps'].rawValue;
    const undoCountBeforeFailures = unitEdits.state().undoCount;

    const stepsBacking = detached.get('volume-steps');
    const fineVelBacking = detached.get('volume-fine-velocity');
    const preRejectMin = stepsBacking.min;
    const preRejectMax = stepsBacking.max;
    const preRejectAliasMin = rayCountAlias.min;
    const preRejectAliasMax = rayCountAlias.max;
    const preRejectFineVelOptions = fineVelBacking.options.map(o => o.value);
    assert.equal(preRejectMax, '160');
    assert.equal(preRejectAliasMax, '160');
    assert.equal(preRejectFineVelOptions.includes('1'), false);

    // 1. Failure BEFORE edits.begin() (invalid adaptive maxDetail = 1.5, candidate steps = 320 throws in compile()):
    detached.get('flame-basin-select').value = storeSavedVariants.badAdaptive.presetId;
    detached.get('flame-basin-select').onchange();
    await detached.get('flame-basin-apply').onclick();
    assert.equal(unitErrors.length, 1);
    assert.match(unitErrors[0].message, /Invalid allocation maxDetail/);
    assert.equal(unitEdits.state().active, null);
    assert.equal(unitEdits.state().undoCount, undoCountBeforeFailures);
    assert.equal(unitLive.controls.emitterAperturePattern, 'spiral');
    assert.equal(unitLive.controls.adaptiveMaterial, null);
    assert.equal(stepsBacking.min, preRejectMin, 'r5 P2-01: rejected compile must restore detached range min');
    assert.equal(stepsBacking.max, preRejectMax, 'r5 P2-01: rejected compile must restore detached range max=160 instead of leaving 320');
    assert.equal(rayCountAlias.min, preRejectAliasMin, 'r5 P2-01: rejected compile must restore visible alias min');
    assert.equal(rayCountAlias.max, preRejectAliasMax, 'r5 P2-01: rejected compile must restore visible alias max=160 instead of leaving 320');

    // Immediate Save basin after rejected compile MUST persist the previously accepted flame inventory (steps=14, spiral, adaptive OFF)
    await assertFreshUnitSave('Saved After Adaptive Rejection');
    assert.equal(lastSavedServer.doc.preset.domControls['volume-steps'].value, 14, 'r4 P2-01: Save basin after compile rejection must preserve accepted steps=14');
    assert.equal(lastSavedServer.doc.preset.domControls['volume-emitter-aperture-pattern'].value, 'spiral', 'r4 P2-01: Save basin after compile rejection must preserve accepted retired spiral aperture');
    assert.equal(lastSavedServer.doc.preset.domControls['volume-adaptive-material'].value, false);
    assert.equal(volumeSettingsPresetControlValuesEqual(lastSavedServer.doc.preset, expectedAcceptedSpiralPreset), true, 'r4 P2-01: full saved inventory after compile rejection must match prior accepted flame');

    // 2. Failure INSIDE owner writer during edits.apply() (invalid fineVelocity = 1, candidate steps = 320 throws in gridTuningPlan()):
    unitErrors.length = 0;
    detached.get('flame-basin-select').value = storeSavedVariants.badGrid.presetId;
    detached.get('flame-basin-select').onchange();
    await detached.get('flame-basin-apply').onclick();
    assert.equal(unitErrors.length, 1);
    assert.match(unitErrors[0].message, /Fine velocity width must be an integer of at least 2 cells/);
    assert.equal(unitEdits.state().active, null, 'r4 P2-01: grid writer rejection inside edits.apply must not strand an active edit');
    assert.equal(unitEdits.state().undoCount, undoCountBeforeFailures);
    assert.equal(unitLive.controls.emitterAperturePattern, 'spiral');
    assert.equal(unitLive.controls.adaptiveMaterial, null);
    assert.equal(stepsBacking.max, preRejectMax, 'r5 P2-01: grid writer rejection must restore detached range max=160');
    assert.equal(rayCountAlias.max, preRejectAliasMax, 'r5 P2-01: grid writer rejection must restore visible alias max=160');
    assert.deepEqual(fineVelBacking.options.map(o => o.value), preRejectFineVelOptions, 'r5 P2-01: grid writer rejection must remove unaccepted select option "1"');

    // r5 P2-02 negative falsification check: a failed second Save MUST fail assertFreshUnitSave rather than reusing prior lastSavedServer!
    simulateFailedPostForLabel = 'Saved After Grid Rejection';
    await assert.rejects(() => assertFreshUnitSave('Saved After Grid Rejection'), /must not record new unitErrors/);
    assert.equal(lastSavedServer, null);
    assert.match(unitErrors.at(-1)?.message ?? '', /SIMULATED FAILED POST/);
    simulateFailedPostForLabel = null;

    // Immediate real Save basin after grid writer rejection MUST complete a fresh POST and persist the previously accepted flame inventory
    await assertFreshUnitSave('Saved After Grid Rejection');
    assert.equal(lastSavedServer.doc.preset.domControls['volume-steps'].value, 14);
    assert.equal(lastSavedServer.doc.preset.domControls['volume-emitter-aperture-pattern'].value, 'spiral');
    assert.equal(lastSavedServer.doc.preset.domControls['volume-adaptive-material'].value, false);
    assert.equal(volumeSettingsPresetControlValuesEqual(lastSavedServer.doc.preset, expectedAcceptedSpiralPreset), true, 'r4 P2-01: full saved inventory after grid rejection must match prior accepted flame');

    // Also verify a legitimately accepted widened range (steps=180) IS preserved if a subsequent 320 candidate is rejected, and restores to 160 on Undo!
    unitErrors.length = 0;
    detached.get('flame-basin-select').value = storeSavedVariants.wide180.presetId;
    detached.get('flame-basin-select').onchange();
    await detached.get('flame-basin-apply').onclick();
    assert.deepEqual(unitErrors, []);
    assert.equal(stepsBacking.max, '180');
    assert.equal(rayCountAlias.max, '180');

    detached.get('flame-basin-select').value = storeSavedVariants.badAdaptive.presetId;
    detached.get('flame-basin-select').onchange();
    await detached.get('flame-basin-apply').onclick();
    assert.equal(unitErrors.length, 1);
    assert.equal(stepsBacking.max, '180', 'r5 P2-01: legitimately accepted widened bound 180 must be preserved across subsequent 320 rejection');
    assert.equal(rayCountAlias.max, '180');
    unitEdits.undo();
    mountedUnit.sync();
    assert.equal(unitLive.settings.domControls['volume-steps'].value, 14);

    // Protect an unrelated pre-existing active edit from takeover or cancellation
    let otherTargetValue = { tag: 'keep' };
    unitEdits.register('@other-edit', {
      read: () => structuredClone(otherTargetValue),
      check: v => v,
      write: v => { otherTargetValue = structuredClone(v); },
    });
    unitEdits.begin('@other-edit', 'Unrelated gesture');
    unitErrors.length = 0;
    detached.get('flame-basin-select').value = storeSavedVariants.adaptive.presetId;
    detached.get('flame-basin-select').onchange();
    await detached.get('flame-basin-apply').onclick();
    assert.equal(unitErrors.length, 1);
    assert.match(unitErrors[0].message, /Finish the current edit before applying a basin/);
    assert.equal(unitEdits.state().active?.id, '@other-edit', 'unrelated active edit must remain intact');
    unitEdits.cancel();

    // Immediate subsequent valid Apply after grid rejection MUST succeed, record exactly 1 history entry, and Undo/Redo cleanly!
    unitErrors.length = 0;
    detached.get('flame-basin-select').value = storeSavedVariants.adaptive.presetId;
    detached.get('flame-basin-select').onchange();
    await detached.get('flame-basin-apply').onclick();
    assert.deepEqual(unitErrors, []);
    assert.equal(unitEdits.state().undoCount, undoCountBeforeFailures + 1, 'valid retry Apply must record exactly one history entry');
    assert.equal(unitLive.controls.adaptiveMaterial?.budget, 2.25);

    unitEdits.undo();
    mountedUnit.sync();
    assert.equal(unitLive.controls.emitterAperturePattern, 'spiral');
    assert.equal(unitLive.settings.domControls['volume-steps'].value, 14);
    assert.equal(unitLive.controls.adaptiveMaterial, null);

    unitEdits.redo();
    mountedUnit.sync();
    assert.equal(unitLive.controls.adaptiveMaterial?.budget, 2.25);
    mountedUnit.dispose();
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});
