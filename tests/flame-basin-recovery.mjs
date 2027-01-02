// kaminos-test: node
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSceneEdits } from '../src/scene-edit-session.mjs';
import { createFlameAuthoring, createFlameInspector } from '../src/flame-authoring.mjs';
import { prepareFirstFlame } from '../src/scene-worker-sources.mjs';
import { installWorkerAddMenu } from '../src/scene-worker-add-menu.mjs';
import {
  REACTANT_PREVIEW_ID,
  installFirstFlameChoices,
  loadFireUnitRuntimeBasin,
} from '../src/first-flame-basin-picker.mjs';

const PREVIEW_HASH_ID = 'vsp-' + '1'.repeat(64);
const SAVED_HASH_ID = 'vsp-' + '2'.repeat(64);

test('installFirstFlameChoices collapses retired entries into one built-in Reactant preview across editors', () => {
  assert.equal(REACTANT_PREVIEW_ID, '@reactant-preview');

  const entries = [
    { presetId: 'ret-1', label: 'Render Net 1106', sceneFlame: { mode: 'preview', reason: 'This basin uses a retired combustion model.' } },
    { presetId: 'ret-2', label: 'Old Tall Plume', sceneFlame: { mode: 'preview', reason: 'This basin uses a retired combustion model.' } },
    { presetId: SAVED_HASH_ID, label: 'Kiln Hero', sceneFlame: { mode: 'saved' } },
    { presetId: SAVED_HASH_ID, label: 'Kiln Hero Alias', sceneFlame: { mode: 'saved' } },
    { presetId: 'inflow-1', label: 'Inflow Bench', sceneFlame: { mode: 'unavailable', reason: 'A movable flame needs an immersed source.' } },
  ];

  for (const unit of [false, true]) {
    const options = [];
    const select = { value: '', disabled: false, append: option => options.push(option) };
    const add = { disabled: true, textContent: 'Add Flame' };
    const status = { textContent: '' };
    const choice = installFirstFlameChoices({
      document: { createElement: () => ({}) },
      entries,
      select,
      add,
      status,
      unit,
    });

    assert.deepEqual(
      options.map(o => [o.value, o.textContent]),
      [
        [SAVED_HASH_ID, 'Kiln Hero'],
        [SAVED_HASH_ID, 'Kiln Hero Alias'],
        ['@reactant-preview', 'Reactant preview · Built-in'],
        ['inflow-1', 'Inflow Bench · Unavailable'],
      ],
    );
    assert.match(status.textContent, /2 retired/i);

    select.value = '@reactant-preview';
    select.onchange();
    assert.equal(add.disabled, false);
    assert.equal(add.textContent, 'Add Reactant preview');
    assert.equal(choice().preview, true);

    select.value = 'inflow-1';
    select.onchange();
    assert.equal(add.disabled, true);
    assert.match(status.textContent, /immersed source/i);

    select.value = SAVED_HASH_ID;
    select.onchange();
    assert.equal(add.disabled, false);
    assert.equal(add.textContent, 'Add Flame');
    assert.equal(choice().preview, false);
  }
});

test('worker Add Flame and prepareFirstFlame admit explicit @reactant-preview while blocking silent saved-basin substitution', async () => {
  const originalFetch = globalThis.fetch;
  const options = [];
  const select = { value: '', disabled: false, append: option => options.push(option) };
  const add = { disabled: true, textContent: 'Add Flame' };
  const status = { textContent: '' };
  const cancel = { disabled: false };
  const dialog = {
    querySelector: selector => ({ select, '[type=button]': add, '[role=status]': status, '[type=submit]': cancel })[selector],
    showModal() {},
    close() { this.closed = true; },
  };
  const elements = new Map();
  for (const id of ['scene-add-menu', 'scene-add-menu-trigger', 'scene-add-menu-popup', 'scene-mesh-file']) {
    elements.set(id, { setAttribute() {}, addEventListener(key, fn) { this[key] = fn; }, querySelectorAll() { return []; }, focus() {} });
  }
  const document = {
    getElementById: id => elements.get(id),
    createElement: type => (type === 'dialog' ? dialog : {}),
    addEventListener() {},
    body: { append() {} },
  };
  const added = [];
  const owner = { read: () => ({}), editor: { addObject: async (kind, opts) => added.push([kind, opts]) } };
  const menu = installWorkerAddMenu({ document, owner, report: assert.fail });
  try {
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({
        identity: 'kaminos-volume-settings-preset-index-v1',
        schemaIdentity: 'kaminos-volume-settings-preset-schema-v2',
        controlCount: 1,
        rendererControlCount: 0,
        presentationControlCount: 0,
        entries: [{ presetId: 'old-retired', label: 'Flamebowl 130r', sceneFlame: { mode: 'preview', reason: 'This basin uses a retired combustion model.' } }],
      }),
    });
    await elements.get('scene-add-menu-popup').click({ target: { closest: () => ({ dataset: { sceneAdd: 'flame-emitter' } }) } });
    assert.deepEqual(options.map(o => o.value), ['@reactant-preview']);
    select.value = '@reactant-preview';
    select.onchange();
    assert.equal(add.disabled, false);
    assert.equal(add.textContent, 'Add Reactant preview');
    await add.onclick();
    assert.deepEqual(added, [['flame-emitter', { presetId: '@reactant-preview' }]]);
    assert.equal(dialog.closed, true);
  } finally {
    globalThis.fetch = originalFetch;
    menu.dispose();
  }

  const validControls = {
    'volume-emitter-source-law': { value: 'immersed-source' },
    'volume-pressure-solver': { value: 'converged-open-top' },
    'volume-advection-scheme': { value: 'maccormack' },
    'volume-time-step': { value: 'uniform' },
  };
  const runtimeControls = {
    immersedCentreX: 0, immersedCentreY: -0.5, immersedCentreZ: 0,
    immersedRadius: 0.12, immersedYaw: 0, immersedPitch: 0,
  };
  const previewLoader = {
    prepare: async ({ composition }) => ({
      settings: { domControls: validControls, rendererControls: {}, presentationControls: {} },
      controls: runtimeControls,
      warning: 'Built-in cheap Reactant preview (no saved basin selected).',
      source: {
        presetId: PREVIEW_HASH_ID,
        requestedPresetRef: composition.flame.presetId,
        label: 'Reactant preview',
        runtimeFallback: { requestedPresetRef: composition.flame.presetId, historicalLookPreserved: false },
      },
    }),
  };

  const preparedPreview = await prepareFirstFlame('@reactant-preview', previewLoader, { assertCurrent() {} });
  assert.equal(preparedPreview.field.composition.flame.presetId, PREVIEW_HASH_ID);
  assert.equal(preparedPreview.field.composition.flame.label, 'Reactant preview');

  await assert.rejects(
    prepareFirstFlame(SAVED_HASH_ID, previewLoader, { assertCurrent() {} }),
    /Could not use the selected fire basin/,
  );
});

test('createFlameAuthoring.applyBasin and loadFireUnitRuntimeBasin enforce expectPreview and reject silent retired substitution', async () => {
  let current = { value: 1 };
  const edits = createSceneEdits({ read: () => null, write: () => {} });
  const authoring = createFlameAuthoring({
    edits,
    read: () => structuredClone(current),
    write: next => { current = structuredClone(next); },
    check: next => next,
    load: async (id) => ({
      value: 2,
      source: {
        presetId: PREVIEW_HASH_ID,
        label: 'Reactant preview',
        runtimeFallback: { requestedPresetRef: id, historicalLookPreserved: false },
      },
    }),
  });

  await assert.rejects(
    authoring.applyBasin(SAVED_HASH_ID, { expectPreview: false }),
    /Basin availability changed/,
  );
  assert.equal(current.value, 1);
  assert.equal(edits.state().undoCount, 0);

  const applied = await authoring.applyBasin('@reactant-preview', { expectPreview: true });
  assert.equal(applied.value, 2);
  assert.equal(edits.state().undoCount, 1);

  const fallbackFetch = async url => ({
    ok: true,
    json: async () => String(url).includes('schema') ? {} : { presetId: PREVIEW_HASH_ID },
  });
  const validateFallback = (_artifact, id) => ({
    presetId: PREVIEW_HASH_ID,
    label: 'Reactant preview',
    preset: { domControls: {} },
    runtimeFallback: { requestedPresetRef: id, warning: 'Retired combustion replaced.' },
  });

  await assert.rejects(
    loadFireUnitRuntimeBasin('retired-id', {
      localScale: 1,
      fetch: fallbackFetch,
      validateVolumeSettingsPresetDocument: validateFallback,
      projectFireSettingsToSchema: p => p,
      flamePresetForLocalControls: p => p,
    }),
    /Could not use the selected fire basin/,
  );

  await assert.rejects(
    loadFireUnitRuntimeBasin(SAVED_HASH_ID, {
      expectPreview: false,
      reopenPrompt: 'Reopen Add Flame',
      localScale: 1,
      fetch: fallbackFetch,
      validateVolumeSettingsPresetDocument: validateFallback,
      projectFireSettingsToSchema: p => p,
      flamePresetForLocalControls: p => p,
    }),
    /Basin availability changed\. Reopen Add Flame/,
  );

  const explicitPreview = await loadFireUnitRuntimeBasin('@reactant-preview', {
    expectPreview: true,
    localScale: 1,
    fetch: fallbackFetch,
    validateVolumeSettingsPresetDocument: validateFallback,
    projectFireSettingsToSchema: p => p,
    flamePresetForLocalControls: p => p,
  });
  assert.equal(explicitPreview.settings.source.presetId, PREVIEW_HASH_ID);
  assert.ok(explicitPreview.settings.source.runtimeFallback);
});

test('createFlameInspector Basins browser hides retired presets, offers @reactant-preview, and blocks unavailable basins', async () => {
  function makeElement(tag = 'div', id = '') {
    const el = {
      tagName: tag.toUpperCase(),
      id,
      value: id === 'volume-emitter-source-law' ? 'immersed-source' : '',
      selected: '',
      textContent: '',
      hidden: false,
      disabled: false,
      open: false,
      type: 'text',
      step: '0.01',
      min: '0',
      max: '1',
      dataset: {},
      validity: { valid: true },
      classList: { add() {} },
      children: [],
      options: [],
      listeners: new Map(),
      setAttribute() {},
      addEventListener(type, fn) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      },
      dispatchEvent(ev) {
        for (const fn of this.listeners.get(ev.type) ?? []) fn(ev);
      },
      append(...nodes) {
        this.children.push(...nodes);
        if (this.tagName === 'SELECT') {
          for (const node of nodes) {
            this.options.push(node);
            if (!this.selected) this.selected = node.value;
          }
        }
      },
      replaceChildren() {
        this.children = [];
        this.options = [];
        this.selected = '';
      },
      insertBefore(node) { this.children.push(node); },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      closest() { return null; },
      cloneNode() { return makeElement(tag, id); },
      focus() {},
    };
    if (el.tagName === 'SELECT') {
      Object.defineProperty(el, 'value', {
        get() { return this.selected; },
        set(v) { this.selected = this.options.some(o => o.value === v) ? v : ''; },
      });
    }
    return el;
  }

  const elements = new Map();
  const selectIds = new Set(['flame-basin-select', 'emitter-assay-family', 'volume-emitter-source-law', 'volume-tone-mapping', 'volume-world-smoke-intermediate', 'volume-boundary-sidecar-view', 'volume-reaction-live-view', 'volume-raymarch-mode']);
  const document = {
    activeElement: null,
    createElement: tag => makeElement(tag),
    getElementById(id) {
      if (!elements.has(id)) {
        const el = makeElement(selectIds.has(id) ? 'select' : 'input', id);
        if (id === 'volume-emitter-source-law') {
          const opt = makeElement('option');
          opt.value = 'immersed-source';
          el.append(opt);
        }
        elements.set(id, el);
      }
      return elements.get(id);
    },
  };

  const applyCalls = [];
  const inspector = createFlameInspector({
    document,
    host: makeElement('div', 'host'),
    listBasins: async () => ({
      entries: [
        { presetId: 'retired-1', label: 'Render Net 1106', sceneFlame: { mode: 'preview', reason: 'Retired combustion.' } },
        { presetId: SAVED_HASH_ID, label: 'Kiln Hero', sceneFlame: { mode: 'saved' } },
        { presetId: 'inflow-1', label: 'Inflow Bench', sceneFlame: { mode: 'unavailable', reason: 'Needs immersed source.' } },
      ],
      earlierVersions: [
        { presetId: 'retired-old', label: 'Old Study', reason: 'superseded-label', sceneFlame: { mode: 'preview', reason: 'Retired combustion.' } },
      ],
    }),
    saveBasin: async () => ({}),
    applyBasin: async (id, opts) => {
      applyCalls.push([id, opts]);
      return id === '@reactant-preview'
        ? { source: { presetId: PREVIEW_HASH_ID, label: 'Reactant preview', runtimeFallback: { historicalLookPreserved: false } } }
        : { source: { presetId: id, label: 'Kiln Hero' } };
    },
    readSource: () => null,
    onError: err => { throw err; },
  });

  await inspector.refresh();
  const select = document.getElementById('flame-basin-select');
  assert.deepEqual(select.options.map(o => o.value), [SAVED_HASH_ID, '@reactant-preview', 'inflow-1']);
  assert.match(document.getElementById('flame-basin-status').textContent, /2 retired hidden/);

  select.value = 'inflow-1';
  select.onchange();
  assert.equal(document.getElementById('flame-basin-apply').disabled, true);
  assert.match(document.getElementById('flame-basin-status').textContent, /immersed source/i);

  select.value = '@reactant-preview';
  select.onchange();
  assert.equal(document.getElementById('flame-basin-apply').disabled, false);
  assert.equal(document.getElementById('flame-basin-apply').textContent, 'Apply Reactant preview');
  await document.getElementById('flame-basin-apply').onclick();
  assert.deepEqual(applyCalls.at(-1), ['@reactant-preview', { expectPreview: true }]);
  assert.match(document.getElementById('flame-basin-status').textContent, /Applied Reactant preview/);

  document.getElementById('flame-basin-search').value = 'zzzz-nomatch';
  document.getElementById('flame-basin-search').dispatchEvent({ type: 'input' });
  assert.deepEqual(select.options.map(o => o.value), []);

  document.getElementById('flame-basin-search').value = 'reactant';
  document.getElementById('flame-basin-search').dispatchEvent({ type: 'input' });
  assert.deepEqual(select.options.map(o => o.value), ['@reactant-preview']);
});
