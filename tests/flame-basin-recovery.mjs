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
const PREVIEW_FALLBACK_IDENTITY = 'kaminos.volume.runtime-basin-fallback.v1';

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
    prepare: async ({ composition, presetRef }) => {
      const ref = presetRef ?? composition.flame.presetId;
      return {
        settings: { domControls: validControls, rendererControls: {}, presentationControls: {} },
        controls: runtimeControls,
        warning: 'Built-in cheap Reactant preview (no saved basin selected).',
        source: {
          presetId: PREVIEW_HASH_ID,
          requestedPresetRef: ref,
          label: 'Reactant preview',
          runtimeFallback: {
            identity: PREVIEW_FALLBACK_IDENTITY,
            requestedPresetRef: ref,
            effectivePresetId: PREVIEW_HASH_ID,
            historicalLookPreserved: false,
          },
        },
      };
    },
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
        runtimeFallback: {
          identity: PREVIEW_FALLBACK_IDENTITY,
          requestedPresetRef: id,
          effectivePresetId: PREVIEW_HASH_ID,
          historicalLookPreserved: false,
        },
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
    runtimeFallback: {
      identity: PREVIEW_FALLBACK_IDENTITY,
      requestedPresetRef: id,
      effectivePresetId: PREVIEW_HASH_ID,
      warning: 'Retired combustion replaced.',
    },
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

  // P2-02: even if expectPreview: true is passed for a non-@reactant-preview ID, fallback must be rejected.
  await assert.rejects(
    loadFireUnitRuntimeBasin(SAVED_HASH_ID, {
      expectPreview: true,
      localScale: 1,
      fetch: fallbackFetch,
      validateVolumeSettingsPresetDocument: validateFallback,
      projectFireSettingsToSchema: p => p,
      flamePresetForLocalControls: p => p,
    }),
    /Basin availability changed|Could not use the selected fire basin/,
  );

  // r2 P2-01: missing, null, empty, retyped, unversioned, or conflicting effectivePresetId must be rejected across all consumers before mutating history.
  for (const badEffective of [undefined, null, '', false, 'not-a-vsp-id', SAVED_HASH_ID]) {
    const fb = {
      identity: PREVIEW_FALLBACK_IDENTITY,
      requestedPresetRef: '@reactant-preview',
      ...(badEffective === undefined ? {} : { effectivePresetId: badEffective }),
      historicalLookPreserved: false,
    };
    await assert.rejects(
      loadFireUnitRuntimeBasin('@reactant-preview', {
        expectPreview: true,
        localScale: 1,
        fetch: fallbackFetch,
        validateVolumeSettingsPresetDocument: () => ({
          presetId: SAVED_HASH_ID === badEffective ? PREVIEW_HASH_ID : SAVED_HASH_ID,
          label: 'Adversarial saved basin',
          requestedPresetRef: '@reactant-preview',
          preset: { domControls: {} },
          runtimeFallback: fb,
        }),
        projectFireSettingsToSchema: p => p,
        flamePresetForLocalControls: p => p,
      }),
      /Reactant preview/,
      `loadFireUnitRuntimeBasin must reject effectivePresetId=${JSON.stringify(badEffective)}`,
    );

    let authoringValue = { value: 10 };
    const authoringEdits = createSceneEdits({ read: () => null, write: () => {} });
    const strictAuthoring = createFlameAuthoring({
      edits: authoringEdits,
      read: () => structuredClone(authoringValue),
      write: next => { authoringValue = structuredClone(next); },
      check: next => next,
      load: async () => ({
        value: 99,
        source: {
          presetId: SAVED_HASH_ID === badEffective ? PREVIEW_HASH_ID : SAVED_HASH_ID,
          label: 'Adversarial saved basin',
          runtimeFallback: fb,
        },
      }),
    });
    await assert.rejects(
      strictAuthoring.applyBasin('@reactant-preview', { expectPreview: true }),
      /Reactant preview/,
      `createFlameAuthoring.applyBasin must reject effectivePresetId=${JSON.stringify(badEffective)}`,
    );
    assert.equal(authoringValue.value, 10);
    assert.equal(authoringEdits.state().undoCount, 0);
  }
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
      style: {},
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

  // r2 P3-01: filtering via search and refreshing must immediately recompute the selection explanation without requiring a separate dropdown change.
  document.getElementById('flame-basin-search').value = '';
  document.getElementById('flame-basin-search').dispatchEvent({ type: 'input' });
  select.value = 'inflow-1';
  select.onchange();
  assert.equal(document.getElementById('flame-basin-apply').disabled, true);
  assert.match(document.getElementById('flame-basin-status').textContent, /immersed source/i);

  document.getElementById('flame-basin-search').value = 'kiln';
  document.getElementById('flame-basin-search').dispatchEvent({ type: 'input' });
  assert.equal(select.value, SAVED_HASH_ID);
  assert.equal(document.getElementById('flame-basin-apply').disabled, false);
  assert.doesNotMatch(document.getElementById('flame-basin-status').textContent, /immersed source/i);
  assert.match(document.getElementById('flame-basin-status').textContent, /2 presets/);

  document.getElementById('flame-basin-search').value = 'reactant';
  document.getElementById('flame-basin-search').dispatchEvent({ type: 'input' });
  assert.equal(select.value, '@reactant-preview');
  assert.equal(document.getElementById('flame-basin-apply').disabled, false);
  assert.match(document.getElementById('flame-basin-status').textContent, /Built-in cheap Reactant preview/i);

  document.getElementById('flame-basin-search').value = 'inflow';
  document.getElementById('flame-basin-search').dispatchEvent({ type: 'input' });
  await inspector.refresh();
  assert.equal(select.value, 'inflow-1');
  assert.equal(document.getElementById('flame-basin-apply').disabled, true);
  assert.match(document.getElementById('flame-basin-status').textContent, /immersed source/i);

  document.getElementById('flame-basin-search').value = '';
  document.getElementById('flame-basin-search').dispatchEvent({ type: 'input' });
  assert.equal(select.value, 'inflow-1');
  select.value = SAVED_HASH_ID;
  select.onchange();
  assert.doesNotMatch(document.getElementById('flame-basin-status').textContent, /immersed source|Built-in cheap Reactant preview/i);
  assert.match(document.getElementById('flame-basin-status').textContent, /2 presets/);

  // P2-03: while an Apply lookup is pending, selection changes and search must not re-enable Apply for an overlapping request.
  let releasePending;
  const heldInspectorDoc = {
    activeElement: null,
    createElement: tag => makeElement(tag),
    getElementById: (() => {
      const m = new Map();
      return id => {
        if (!m.has(id)) {
          const el = makeElement(selectIds.has(id) ? 'select' : 'input', id);
          if (id === 'volume-emitter-source-law') {
            const opt = makeElement('option');
            opt.value = 'immersed-source';
            el.append(opt);
          }
          m.set(id, el);
        }
        return m.get(id);
      };
    })(),
  };
  const heldInspector = createFlameInspector({
    document: heldInspectorDoc,
    host: makeElement('div', 'host'),
    listBasins: async () => ({
      entries: [{ presetId: SAVED_HASH_ID, label: 'Kiln Hero', sceneFlame: { mode: 'saved' } }],
    }),
    saveBasin: async () => ({}),
    applyBasin: () => new Promise(resolve => { releasePending = resolve; }),
    readSource: () => null,
    onError: err => { throw err; },
  });
  await heldInspector.refresh();
  const heldSelect = heldInspectorDoc.getElementById('flame-basin-select');
  const heldApplyBtn = heldInspectorDoc.getElementById('flame-basin-apply');
  heldSelect.value = SAVED_HASH_ID;
  heldSelect.onchange();
  const pendingClick = heldApplyBtn.onclick();
  assert.equal(heldApplyBtn.disabled, true);
  heldSelect.value = '@reactant-preview';
  heldSelect.onchange();
  assert.equal(heldApplyBtn.disabled, true, 'selection change during in-flight Apply must keep Apply disabled');
  releasePending({ source: { presetId: SAVED_HASH_ID, label: 'Kiln Hero' } });
  await pendingClick;
  assert.equal(heldApplyBtn.disabled, false);
});

test('mountFireUnitAuthoring forwards expectPreview, blocks overlapping/stale basin completions, and normalizes rawValue-only descriptors (P2-02, P2-03, P2-04)', async () => {
  const { mountFireUnitAuthoring } = await import('../src/fire-unit-authoring.mjs');
  const { projectFireSettingsToSchema } = await import('../src/scene-fire-domain.mjs');
  const { flameSettingsState, setFlameEmitterPose } = await import('../src/page/flame.mjs');

  function makeNode(tag = 'div', id = '') {
    const el = {
      tagName: tag.toUpperCase(),
      id,
      value: id === 'volume-emitter-source-law' ? 'immersed-source' : id.startsWith('flame-basin-') ? '' : '0',
      checked: false,
      selected: '',
      textContent: '',
      hidden: false,
      disabled: false,
      open: false,
      type: tag === 'select' ? 'select-one' : 'range',
      step: 'any',
      min: '-10',
      max: '10',
      dataset: {},
      style: {},
      validity: { valid: true },
      classList: { add() {} },
      children: [],
      options: [],
      listeners: new Map(),
      attributes: new Map(),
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
          for (const node of nodes) {
            this.options.push(node);
            if (!this.selected) this.selected = node.value;
          }
        }
      },
      prepend(...nodes) { this.children.unshift(...nodes); },
      replaceChildren() { this.children = []; this.options = []; this.selected = ''; },
      insertBefore(node) { this.children.push(node); },
      querySelector(sel) {
        if (sel === '[data-fire-control-id="flame-basin-select"]') return unitNodes?.get('flame-basin-select') ?? null;
        if (sel === '[data-fire-control-id="flame-basin-apply"]') return unitNodes?.get('flame-basin-apply') ?? null;
        return null;
      },
      querySelectorAll() { return []; },
      closest() { return null; },
      cloneNode() {
        const c = makeNode(tag, id);
        c.type = this.type;
        c.value = this.value;
        for (const o of this.options) {
          const opt = makeNode('option');
          opt.value = o.value;
          c.append(opt);
        }
        return c;
      },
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

  const allByOrigId = new Map();
  const selectIds = new Set(['flame-basin-select', 'emitter-assay-family', 'volume-emitter-source-law', 'volume-tone-mapping', 'volume-world-smoke-intermediate', 'volume-boundary-sidecar-view', 'volume-reaction-live-view', 'volume-raymarch-mode']);
  const getOrCreate = id => {
    if (!allByOrigId.has(id)) {
      const n = makeNode(selectIds.has(id) ? 'select' : 'input', id);
      if (selectIds.has(id) && id !== 'flame-basin-select') {
        for (const val of ['immersed-source', 'ring', 'aces', 'off', 'fields', 'numerical']) {
          const o = makeNode('option');
          o.value = val;
          n.append(o);
        }
      }
      allByOrigId.set(id, n);
    }
    return allByOrigId.get(id);
  };

  let unitNodes;
  const doc = {
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    createElement: tag => makeNode(tag),
    getElementById: id => getOrCreate(id),
    querySelectorAll: () => [getOrCreate('volume-emitter-source-law')],
    implementation: {
      createHTMLDocument() {
        const privateNodes = new Map();
        unitNodes = privateNodes;
        return {
          body: { append(node) { node.ownerDocument = this; privateNodes.set(node.id, node); } },
          getElementById: id => privateNodes.get(id) ?? null,
          createElement: tag => makeNode(tag),
          querySelectorAll: () => [...privateNodes.values()],
        };
      },
    },
  };

  const seed = {
    domControls: { 'volume-emitter-source-law': { id: 'volume-emitter-source-law', param: 'volume_emitter_source_law', tagName: 'SELECT', type: 'select-one', value: 'immersed-source' } },
    rendererControls: {},
    presentationControls: {},
    route: 'http://localhost/?kaminos_volume_smoke=1',
  };
  let unitState = { settings: structuredClone(seed), controls: { emitterSourceLaw: 'immersed-source' } };
  const edits = createSceneEdits({ read: () => null, write: () => {} });
  edits.register('@unit:1', {
    read: () => structuredClone(unitState),
    check: v => v,
    write: v => { unitState = structuredClone(v); },
  });

  const loadCalls = [];
  let releaseFirstLoad;
  const errors = [];
  const prevGlobalDoc = globalThis.document;
  const prevGlobalWin = globalThis.window;
  globalThis.document = doc;
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  try {
  mountFireUnitAuthoring({
    document: doc,
    root: makeNode('div', 'unit-root'),
    owner: {
      root: { scale: { x: 1 } },
      capture: () => structuredClone(unitState),
      runtime: { debugState: () => ({}), validateGridControls: c => c },
      worldOverlay: () => ({ mode: 'off', summary: '' }),
      setWorldOverlay() {},
    },
    edits,
    target: '@unit:1',
    seedSettings: seed,
    compile: () => ({ emitterSourceLaw: 'immersed-source' }),
    seedControls() {},
    listBasins: async () => ({
      entries: [{ presetId: SAVED_HASH_ID, label: 'Kiln Hero', sceneFlame: { mode: 'saved' } }],
    }),
    loadBasin: async (id, options) => {
      loadCalls.push([id, options]);
      if (id === SAVED_HASH_ID) {
        await new Promise(resolve => { releaseFirstLoad = resolve; });
      }
      return { ...structuredClone(seed), source: { presetId: id === '@reactant-preview' ? PREVIEW_HASH_ID : id, label: id } };
    },
    saveBasin: async () => ({}),
    onError: err => errors.push(err.message),
  });
  await new Promise(setImmediate);

  const basinSelect = unitNodes.get('flame-basin-select');
  const basinApply = unitNodes.get('flame-basin-apply');

  // Apply @reactant-preview first: verify mountFireUnitAuthoring forwards { expectPreview: true } to loadBasin!
  basinSelect.value = '@reactant-preview';
  basinSelect.onchange();
  await basinApply.onclick();
  assert.deepEqual(loadCalls[0], ['@reactant-preview', { expectPreview: true }]);
  assert.equal(edits.state().undoCount, 1);

  // Start delayed load of SAVED_HASH_ID, then mutate unit state while load is in flight -> stale completion must be rejected!
  basinSelect.value = SAVED_HASH_ID;
  basinSelect.onchange();
  const delayedApply = basinApply.onclick();
  await new Promise(setImmediate);
  assert.deepEqual(loadCalls[1], [SAVED_HASH_ID, { expectPreview: false }]);
  edits.apply('@unit:1', { ...structuredClone(unitState), settings: { ...structuredClone(seed), route: 'http://localhost/?kaminos_volume_smoke=1&mutated=1' } }, 'Concurrent edit');
  assert.equal(edits.state().undoCount, 2);
  releaseFirstLoad();
  await delayedApply;
  assert.equal(edits.state().undoCount, 2, 'stale basin load after concurrent unit edit must not overwrite unit state');
  assert.ok(errors.some(msg => /changed while the basin loaded/i.test(msg)));
  } finally {
    globalThis.document = prevGlobalDoc;
    globalThis.window = prevGlobalWin;
  }

  // P2-04: projectFireSettingsToSchema and flameSettingsState normalize rawValue-only descriptors without mutating source.preset!
  const miniSchema = {
    identity: 'kaminos-volume-settings-preset-schema-v2',
    controlCount: 2,
    activationParam: { key: 'kaminos_volume_smoke', value: '1' },
    controls: [
      { key: 'volume-emitter-source-law', param: 'volume_emitter_source_law', tagName: 'SELECT', type: 'select-one', allowedValues: ['immersed-source'] },
      { key: 'volume-immersed-radius', param: 'volume_immersed_radius', tagName: 'INPUT', type: 'range' },
    ],
    rendererControls: [],
    presentationControls: [],
  };
  const rawPreset = {
    domControls: {
      'volume-emitter-source-law': { id: 'volume-emitter-source-law', param: 'volume_emitter_source_law', tagName: 'SELECT', type: 'select-one', rawValue: 'immersed-source' },
      'volume-immersed-radius': { id: 'volume-immersed-radius', param: 'volume_immersed_radius', tagName: 'INPUT', type: 'range', rawValue: '0.15' },
      'volume-immersed-centre-x': { id: 'volume-immersed-centre-x', param: 'volume_immersed_centre_x', tagName: 'INPUT', type: 'range', rawValue: '0' },
      'volume-immersed-centre-y': { id: 'volume-immersed-centre-y', param: 'volume_immersed_centre_y', tagName: 'INPUT', type: 'range', rawValue: '0' },
      'volume-immersed-centre-z': { id: 'volume-immersed-centre-z', param: 'volume_immersed_centre_z', tagName: 'INPUT', type: 'range', rawValue: '0' },
      'volume-immersed-yaw': { id: 'volume-immersed-yaw', param: 'volume_immersed_yaw', tagName: 'INPUT', type: 'range', rawValue: '0' },
      'volume-immersed-pitch': { id: 'volume-immersed-pitch', param: 'volume_immersed_pitch', tagName: 'INPUT', type: 'range', rawValue: '0' },
    },
    rendererControls: {},
    presentationControls: {},
  };
  const projected = projectFireSettingsToSchema(rawPreset, {
    ...miniSchema,
    controlCount: 7,
    controls: [
      ...miniSchema.controls,
      ...['centre-x', 'centre-y', 'centre-z', 'yaw', 'pitch'].map(s => ({
        key: `volume-immersed-${s}`,
        param: `volume_immersed_${s.replaceAll('-', '_')}`,
        tagName: 'INPUT',
        type: 'range',
      })),
    ],
  });
  assert.equal(projected.domControls['volume-emitter-source-law'].value, 'immersed-source');
  assert.equal(Object.hasOwn(rawPreset.domControls['volume-emitter-source-law'], 'value'), false, 'rawPreset remains immutable');

  const prevDoc = globalThis.document;
  try {
    setFlameEmitterPose({ position: [0, 0.5, 0], rotation: [0, 0, 0], scale: [0.2, 0.2, 0.2] });
    globalThis.document = {
      getElementById: () => ({
        dataset: {},
        cloneNode() { return { step: 'any', min: '-2', max: '2', value: '0' }; },
      }),
    };
    const state = flameSettingsState(rawPreset, { presetId: SAVED_HASH_ID, label: 'Raw', preset: rawPreset });
    assert.equal(state.domControls['volume-emitter-source-law'].value, 'immersed-source');
    assert.equal(Object.hasOwn(state.source.preset.domControls['volume-emitter-source-law'], 'value'), false, 'retained source.preset identity stays untouched');
  } finally {
    globalThis.document = prevDoc;
  }

  // r2 P2-03: independent load -> Apply -> edit -> Save basin -> KaminosHandler POST -> readback round trip on rawValue-only descriptors.
  const { execFileSync } = await import('node:child_process');
  const { readFileSync } = await import('node:fs');
  const { validateVolumeSettingsPresetDocument, volumeSettingsPresetControlValuesEqual } = await import('../src/volume-settings-preset-contract.mjs');
  const { flamePresetForLocalControls, portableFlamePreset } = await import('../src/flame-authoring.mjs');
  const { buildVolumeAgentCaptureRoute } = await import('../src/page/volume.mjs');
  const fullSchema = JSON.parse(readFileSync(new URL('../schemas/volume-settings-preset-schema-v2.json', import.meta.url), 'utf8'));
  const storeFixtures = JSON.parse(execFileSync('python3', ['-c', `
import copy, io, json, pathlib, sys, tempfile
from urllib.parse import urlparse, parse_qsl, urlencode, urlunparse
sys.path.insert(0, ${JSON.stringify(new URL('..', import.meta.url).pathname)})
import serve
with tempfile.TemporaryDirectory() as local_td, tempfile.TemporaryDirectory() as shared_td:
    old_l, old_s = serve.VOLUME_SETTINGS_STORE, serve.SHARED_BASIN_STORE
    serve.VOLUME_SETTINGS_STORE, serve.SHARED_BASIN_STORE = pathlib.Path(local_td), pathlib.Path(shared_td)
    try:
        layers = [('shared', pathlib.Path(shared_td)), ('local', pathlib.Path(local_td))]
        preview = serve.read_runtime_volume_settings_preset(layers, '@reactant-preview')
        payload = copy.deepcopy(preview['preset'])
        payload['domControls']['volume-density']['value'] = 2.5
        u = urlparse(payload['route'])
        q = dict(parse_qsl(u.query, keep_blank_values=True))
        q['volume_density'] = '2.5'
        payload['route'] = urlunparse(u._replace(query=urlencode(q)))
        for k in ('volume-reaction-law', 'volume-emitter-source-law', 'volume-pressure-solver', 'volume-advection-scheme', 'volume-time-step', 'emitter-assay-family'):
            d = copy.deepcopy(payload['domControls'][k])
            rv = str(d.pop('value'))
            d['rawValue'] = rv
            payload['domControls'][k] = d
        body = json.dumps({'label': 'Raw select kiln', 'preset': payload}).encode('utf-8')
        h = serve.KaminosHandler.__new__(serve.KaminosHandler)
        h.headers = {'Content-Length': str(len(body))}
        h.rfile = io.BytesIO(body)
        out = {}
        h.send_json = lambda p, s=200: out.update({'status': s, 'payload': p})
        h.handle_volume_settings_presets_post()
        assert out['status'] == 200, out
        pid = out['payload']['effective']['presetId']
        raw_doc = serve.read_runtime_volume_settings_preset(layers, pid)
        print(json.dumps({'preview': preview, 'raw': raw_doc}))
    finally:
        serve.VOLUME_SETTINGS_STORE, serve.SHARED_BASIN_STORE = old_l, old_s
`], { encoding: 'utf8' }));
  const rawOnlyArtifact = storeFixtures.raw;
  const initialPreviewUnit = await loadFireUnitRuntimeBasin('@reactant-preview', {
    expectPreview: true,
    localScale: 0.2,
    fetch: async url => ({
      ok: true,
      json: async () => String(url).includes('schema') ? fullSchema : storeFixtures.preview,
    }),
    validateVolumeSettingsPresetDocument,
    projectFireSettingsToSchema,
    flamePresetForLocalControls,
  });

  const loadedRawUnit = await loadFireUnitRuntimeBasin(rawOnlyArtifact.presetId, {
    expectPreview: false,
    localScale: 0.2,
    fetch: async url => ({
      ok: true,
      json: async () => String(url).includes('schema') ? fullSchema : rawOnlyArtifact,
    }),
    validateVolumeSettingsPresetDocument,
    projectFireSettingsToSchema,
    flamePresetForLocalControls,
  });

  // Build full detached control document for all canonical controls in loadedRawUnit.settings
  const rtNodes = new Map();
  const makeRtControl = descriptor => {
    const isSelect = String(descriptor.tagName).toUpperCase() === 'SELECT';
    const n = makeNode(isSelect ? 'select' : 'input', descriptor.id);
    n.type = descriptor.type;
    n.min = '-100000';
    n.max = '100000';
    if (isSelect) {
      const schemaEntry = [...fullSchema.controls, ...(fullSchema.rendererControls ?? []), ...(fullSchema.presentationControls ?? [])].find(e => e.key === descriptor.id);
      for (const optVal of schemaEntry?.allowedValues ?? [String(descriptor.rawValue ?? descriptor.value ?? '')]) {
        const o = makeNode('option');
        o.value = String(optVal);
        n.append(o);
      }
      n.value = String(descriptor.rawValue ?? descriptor.value ?? '');
    } else if (descriptor.type === 'checkbox') {
      n.checked = Boolean(descriptor.value);
    } else {
      n.value = String(descriptor.rawValue ?? descriptor.value ?? '');
    }
    return n;
  };
  for (const axis of ['domControls', 'rendererControls', 'presentationControls']) {
    for (const d of Object.values(loadedRawUnit.settings[axis] ?? {})) {
      rtNodes.set(d.id, makeRtControl(d));
    }
  }
  let rtPrivateNodes;
  const rtDoc = {
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    createElement: tag => makeNode(tag),
    getElementById: id => rtNodes.get(id) ?? getOrCreate(id),
    querySelectorAll: () => [...rtNodes.values()],
    implementation: {
      createHTMLDocument() {
        const p = new Map();
        rtPrivateNodes = p;
        return {
          body: { append(node) { node.ownerDocument = this; p.set(node.id, node); } },
          getElementById: id => p.get(id) ?? null,
          createElement: tag => makeNode(tag),
          querySelectorAll: () => [...p.values()],
        };
      },
    },
  };
  const rtRoot = makeNode('div', 'rt-root');
  rtRoot.querySelector = sel => {
    const m = /^\[data-fire-control-id="([^"]+)"\]$/.exec(sel);
    return m ? (rtPrivateNodes?.get(m[1]) ?? [...rtNodes.values()].find(n => n.dataset?.fireControlId === m[1]) ?? null) : null;
  };
  // Track created elements inside createFlameInspector so label/save button can be triggered
  const createdElements = [];
  rtDoc.createElement = tag => {
    const n = makeNode(tag);
    createdElements.push(n);
    return n;
  };
  // Support innerHTML controls for flame-basin-browser
  for (const id of ['flame-basin-current', 'flame-basin-label', 'flame-basin-save', 'flame-basin-search', 'flame-basin-select', 'flame-basin-apply', 'flame-basin-refresh', 'flame-basin-status']) {
    rtNodes.set(id, makeNode(id === 'flame-basin-select' ? 'select' : 'input', id));
  }

  let rtState = { settings: structuredClone(initialPreviewUnit.settings), controls: { emitterSourceLaw: 'immersed-source', density: 1 } };
  const rtEdits = createSceneEdits({ read: () => null, write: () => {} });
  rtEdits.register('@unit:rt', {
    read: () => structuredClone(rtState),
    check: v => v,
    write: v => { rtState = structuredClone(v); },
  });

  let savedOutgoingPreset = null;
  let serverReply = null;
  const prevDoc2 = globalThis.document;
  const prevWin2 = globalThis.window;
  globalThis.document = rtDoc;
  globalThis.window = { location: { href: 'http://localhost/' }, addEventListener() {}, removeEventListener() {} };
  try {
    const pickerMod = await import('../src/first-flame-basin-picker.mjs');
    mountFireUnitAuthoring({
      document: rtDoc,
      root: rtRoot,
      owner: {
        root: { scale: { x: 1 } },
        capture: () => ({ ...structuredClone(rtState), emitter: { scale: [0.2, 0.2, 0.2] } }),
        runtime: { debugState: () => ({}), validateGridControls: c => c },
        worldOverlay: () => ({ mode: 'off', summary: '' }),
        setWorldOverlay() {},
      },
      edits: rtEdits,
      target: '@unit:rt',
      seedSettings: initialPreviewUnit.settings,
      compile: copy => ({
        emitterSourceLaw: copy.getElementById('volume-emitter-source-law')?.value,
        density: Number(copy.getElementById('volume-density')?.value),
        raySteps: Number(copy.getElementById('volume-steps')?.value),
      }),
      seedControls(copy, vals) {
        if (vals.density !== undefined && copy.getElementById('volume-density')) copy.getElementById('volume-density').value = String(vals.density);
        if (vals.raySteps !== undefined && copy.getElementById('volume-steps')) copy.getElementById('volume-steps').value = String(vals.raySteps);
      },
      listBasins: async () => ({ entries: [{ presetId: rawOnlyArtifact.presetId, label: 'Raw select kiln', sceneFlame: { mode: 'saved' } }] }),
      loadBasin: async () => structuredClone(loadedRawUnit.settings),
      saveBasin: async (snap, label) => {
        const preset = typeof pickerMod.persistedFlamePreset === 'function'
          ? pickerMod.persistedFlamePreset(snap, 0.2, buildVolumeAgentCaptureRoute)
          : (() => {
              const { source, ...p } = snap;
              for (const axis of ['domControls', 'rendererControls', 'presentationControls']) p[axis] = structuredClone(snap[axis]);
              p.route = buildVolumeAgentCaptureRoute(p.domControls, p.rendererControls, p.presentationControls);
              p.savedAt = new Date().toISOString();
              return portableFlamePreset(p, 0.2);
            })();
        savedOutgoingPreset = preset;
        serverReply = JSON.parse(execFileSync('python3', ['-c', `
import io, json, sys, tempfile, pathlib
sys.path.insert(0, ${JSON.stringify(new URL('..', import.meta.url).pathname)})
import serve
body = json.dumps({'label': ${JSON.stringify(label)}, 'preset': json.loads(sys.stdin.read())}).encode('utf-8')
with tempfile.TemporaryDirectory() as local_td, tempfile.TemporaryDirectory() as shared_td:
    old_local, old_shared = serve.VOLUME_SETTINGS_STORE, serve.SHARED_BASIN_STORE
    serve.VOLUME_SETTINGS_STORE = pathlib.Path(local_td)
    serve.SHARED_BASIN_STORE = pathlib.Path(shared_td)
    try:
        handler = serve.KaminosHandler.__new__(serve.KaminosHandler)
        handler.headers = {'Content-Length': str(len(body))}
        handler.rfile = io.BytesIO(body)
        captured = {}
        def send_json(payload, status=200):
            captured['status'] = status
            captured['payload'] = payload
        handler.send_json = send_json
        handler.handle_volume_settings_presets_post()
        readback = None
        if captured.get('status') == 200:
            pid = captured['payload']['effective']['presetId']
            readback = serve.read_runtime_volume_settings_preset([('shared', pathlib.Path(shared_td)), ('local', pathlib.Path(local_td))], pid)
        print(json.dumps({'post': captured, 'readback': readback}))
    finally:
        serve.VOLUME_SETTINGS_STORE, serve.SHARED_BASIN_STORE = old_local, old_shared
`], { input: JSON.stringify(preset), encoding: 'utf8' }));
        if (serverReply.post.status !== 200) throw Error(serverReply.post.payload.error || 'POST failed');
        return serverReply.post.payload;
      },
      onError: err => { throw err; },
    });
    await new Promise(setImmediate);

    // Apply raw-only basin, edit a control in detached DOM, and trigger Save basin
    const selectEl = rtPrivateNodes.get('flame-basin-select');
    selectEl.value = rawOnlyArtifact.presetId;
    selectEl.onchange();
    await rtPrivateNodes.get('flame-basin-apply').onclick();

    const stepsNode = rtPrivateNodes.get('volume-steps');
    stepsNode.value = '14';
    stepsNode.dispatchEvent({ type: 'change' });

    rtPrivateNodes.get('flame-basin-label').value = 'Saved From Raw Unit';
    await rtPrivateNodes.get('flame-basin-save').onclick();
  } finally {
    globalThis.document = prevDoc2;
    globalThis.window = prevWin2;
  }

  assert.equal(serverReply?.post?.status, 200, `Expected HTTP 200 from KaminosHandler POST, got ${JSON.stringify(serverReply?.post)}`);
  assert.equal(Object.keys(savedOutgoingPreset.domControls).length, fullSchema.controlCount);
  for (const axis of ['domControls', 'rendererControls', 'presentationControls']) {
    for (const [id, d] of Object.entries(savedOutgoingPreset[axis] ?? {})) {
      const storedFields = ['value', 'rawValue'].filter(k => Object.hasOwn(d, k));
      assert.deepEqual(storedFields, ['value'], `persisted descriptor ${id} must contain only typed value`);
    }
  }
  const readbackReceipt = validateVolumeSettingsPresetDocument(serverReply.readback, serverReply.post.payload.effective.presetId, fullSchema);
  assert.equal(rtState.controls.density, 2.5, 'Apply transitioned independent unit controls from preview density to rawOnlyArtifact density 2.5');
  assert.equal(rtState.controls.raySteps, 14);
  assert.equal(readbackReceipt.preset.domControls['volume-steps'].value, 14);
  assert.equal(readbackReceipt.preset.domControls['volume-density'].value, 2.5);
  const expectedOriginalWithStepEdit = portableFlamePreset(structuredClone(rawOnlyArtifact.preset), 0.2);
  expectedOriginalWithStepEdit.domControls['volume-steps'] = { ...expectedOriginalWithStepEdit.domControls['volume-steps'], value: 14 };
  delete expectedOriginalWithStepEdit.domControls['volume-steps'].rawValue;
  assert.equal(readbackReceipt.preset.domControls['volume-immersed-radius'].value, 0.1);
  assert.equal(volumeSettingsPresetControlValuesEqual(expectedOriginalWithStepEdit, readbackReceipt.preset), true);
  assert.equal(volumeSettingsPresetControlValuesEqual(savedOutgoingPreset, readbackReceipt.preset), true);
});
