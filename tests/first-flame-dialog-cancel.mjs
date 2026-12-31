// kaminos-test: node
import { installFirstFlameChoices } from '../src/first-flame-basin-picker.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInContext } from 'node:vm';
import {sceneContext} from './helpers/scene-context.mjs';
import { createSceneEdits } from '../src/scene-edit-session.mjs';
import { createWorkingScene } from '../src/working-scene.mjs';
import { resolveFlameLightingRoute } from '../src/scene-authoring.mjs';

const source = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = source.indexOf('async function addFirstFlameField(');
const end = source.indexOf('function installAuthoringParameterEditing()', start);

function fixture({ holdActivation = false, coldBoot = false, mode = "saved" } = {}) {
  let field = { composition: null, settings: {}, sourcePresent: false, route: {} };
  let mountCount = 0, pending, releaseActivation, boot, bootCalls = 0, basinLoads = 0;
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
    structuredClone, AbortController, resolveFlameLightingRoute, installFirstFlameChoices,
    document: { createElement: type => type === 'dialog' ? dialog : {}, body: { append() {} } },
    fetch: async () => ({ ok: true, json: async () => ({ entries: [
      { presetId: 'saved-immersed-basin', label: 'Render Net', sceneFlame: {mode, reason: 'Retired combustion model.'} },
      { presetId: 'another-saved-immersed-basin', label: 'Kiln', sceneFlame: {mode:'saved'} },
    ] }) }),
    validateVolumeSettingsPresetIndex() {},
    activeSceneComposition: null, sceneLifecycle:{clearing:false},authoringBusy: false, sceneSaveBlockedByFailedRestore: false,
    scenePlacementTools: { edits }, firstFlameFieldState: () => field,
    loadAuthoredFlameBasin: () => (basinLoads++, new Promise((resolve, reject) => { pending = { resolve: () => resolve(settings), reject }; })),
    COMPOSITION_SCHEMA: 'scene-composition', FLAME_EMITTER_ID: 'flame-emitter',
    setActiveSceneObject() {}, setInfo(message) { context.message = message; },
  };
  edits.subscribe(() => { context.activeSceneComposition = field.composition; });
  const guardStart = source.indexOf('function assertSceneConstructionAvailable()');
  const guardEnd = source.indexOf('function checkedObjectData(', guardStart);
  sceneContext(context);
  runInContext(source.slice(guardStart, guardEnd) + source.slice(start, end) + '\nglobalThis.openDialog = openFirstFlameFieldDialog;', context);
  return { context, dialog, button, select, status, edits, settings,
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

test('Add Flame distinguishes a preview before selection, during activation and after placement', async () => {
  const f = fixture({mode:'preview', holdActivation:true});
  await f.context.openDialog();
  assert.equal(f.select.options[1].textContent, 'Kiln');
  assert.match(f.select.options[2].textContent, /preview/i);
  f.select.value = 'saved-immersed-basin'; f.select.onchange();
  assert.match(f.status.textContent, /retired combustion/i);
  assert.match(f.button.textContent, /Reactant preview/);
  f.settings.source = {presetId:'preview-id', label:'Reactant preview', runtimeFallback:{historicalLookPreserved:false}};
  const addition = f.button.onclick({target:f.button});
  f.pending().resolve(); await new Promise(setImmediate);
  assert.match(f.status.textContent, /lighting/i);
  assert.ok(f.button.disabled);
  f.releaseActivation(); await addition;
  assert.equal(f.read().composition.flame.presetId, 'preview-id');
  assert.match(f.context.message, /Reactant preview/);
  assert.doesNotMatch(f.context.message, /from the saved basin/);
  assert.equal(f.edits.state().undoCount, 1);
});

test('a changed response cannot silently swap a direct choice for a preview', async () => {
  const f = fixture();
  await f.context.openDialog();
  f.select.value = 'saved-immersed-basin'; f.select.onchange();
  f.settings.source = {presetId:'preview-id', runtimeFallback:{historicalLookPreserved:false}};
  const addition = f.button.onclick({target:f.button});
  f.pending().resolve(); await addition;
  assert.equal(f.mounts(), 0);
  assert.match(f.status.textContent, /reopen/i);
  assert.equal(f.dialog.removed, false);
  assert.equal(f.edits.state().undoCount, 0);
});

test('a non-placeable basin explains the problem and selecting another restores Add Flame', async () => {
  const f = fixture({mode:'unavailable'});
  await f.context.openDialog();
  f.select.value = 'saved-immersed-basin'; f.select.onchange();
  assert.equal(f.button.disabled, true);
  assert.ok(f.status.textContent);
  f.select.value = 'another-saved-immersed-basin'; f.select.onchange();
  assert.equal(f.button.disabled, false);
  assert.equal(f.button.textContent, 'Add Flame');
  assert.doesNotMatch(f.status.textContent, /retired/i);
});

test('worker Add Flame keeps the chosen basin identity and offers recovery from a retired look', async () => {
  const {installWorkerAddMenu} = await import('../src/scene-worker-add-menu.mjs');
  const originalFetch = globalThis.fetch;
  const select = {value:'', append() {}}, add = {}, status = {}, cancel = {};
  const dialog = {
    querySelector: selector => ({select, '[type=button]':add, '[role=status]':status, '[type=submit]':cancel})[selector],
    showModal() {}, close() { this.closed = true; },
  };
  const elements = new Map();
  for(const id of ['scene-add-menu','scene-add-menu-trigger','scene-add-menu-popup','scene-mesh-file']){
    elements.set(id, {setAttribute(){},addEventListener(key,fn){this[key]=fn;},querySelectorAll(){return [];},focus(){}});
  }
  const document = { getElementById:id=>elements.get(id), createElement:type=>type==='dialog'?dialog:{}, addEventListener(){}, body:{append(){}} };
  const added = [];
  const owner = {read:()=>({}),editor:{addObject:async(kind,options)=>added.push([kind,options])}};
  const menu = installWorkerAddMenu({document, owner, report:assert.fail});
  try {
    globalThis.fetch = async () => ({ok:true, json:async()=>({
      identity:'kaminos-volume-settings-preset-index-v1',schemaIdentity:'kaminos-volume-settings-preset-schema-v2',
      controlCount:1,rendererControlCount:0,presentationControlCount:0,
      entries:[{presetId:'old',sceneFlame:{mode:'preview',reason:'Old source.'}},{presetId:'current',sceneFlame:{mode:'saved'}}],
    })});
    await elements.get('scene-add-menu-popup').click({target:{closest:()=>({dataset:{sceneAdd:'flame-emitter'}})}});
    select.value = 'old'; select.onchange();
    assert.equal(add.disabled, true);
    assert.match(status.textContent, /choose/i);
    select.value = 'current'; select.onchange();
    assert.equal(add.disabled, false);
    await add.onclick();
    assert.deepEqual(added,[['flame-emitter',{presetId:'current'}]]);
    assert.equal(dialog.closed,true);
  } finally { globalThis.fetch = originalFetch; menu.dispose(); }
});

test('two labels for one saved basin remain findable and Independent Flame keeps its own loader', () => {
  const entries = ['Kiln study','Earlier name'].map(label=>({label,presetId:'same',sceneFlame:{mode:'preview'}}));
  for (const unit of [false,true]) {
    const options = [], select = {value:'same', append:option=>options.push(option)}, add = {};
    installFirstFlameChoices({document:{createElement:()=>({})},entries,select,add,status:{},unit,allowPreview:!unit});
    assert.deepEqual(options.map(o=>o.textContent.split(' · ')[0]), entries.map(e=>e.label));
    assert.equal(add.textContent, unit ? 'Add Flame' : 'Add Reactant preview');
  }
});
