// kaminos-test: node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkFlameSettingsState, clampedFlameSettingsState, describeFlameSettingsProblems, flameSettingsProblemLabel, flameSettingsState, flameSettingsStateClamps,
  flameSettingsStateProblems, recordFlameSettingsProblems, showFlameEditRefused, showFlameSettingsProblems } from '../src/page/flame.mjs';
import { checkedControls, cockpitControl, cockpitDocument, statusLine } from './fixtures/cockpit-document.mjs';

// One invalid flame control makes the edit session refuse every flame-control
// press (begin validates the whole state). The page lists every invalid control
// when it loads, using the same check the edit session runs, so the warning
// fires exactly when edits would be refused.
const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const select = (id, value, options) => cockpitControl(id, value, { tagName: 'SELECT', type: 'select-one', options: options.map(option => ({ value: option })) });
const settingControls = ({ view = 'shell', density = 1 } = {}) => [...checkedControls(),
  select('volume-reaction-live-view', view, ['shell', 'thermal']), select('volume-emitter-aperture-pattern', 'shape', ['shape', 'jets']),
  cockpitControl('volume-density', density, { min: '0', max: '2' }), cockpitControl('volume-render-scale', 1, { min: '0.1', max: '0.3' })];
globalThis.window = {};
globalThis.document = cockpitDocument(settingControls());
// The cockpit's state with these values written over it, as a loaded basin or an undone edit gives it to the check.
const state = (changed = {}, smoke = 'on') => {
  const result = flameSettingsState();
  for (const [id, value] of Object.entries(changed)) result.domControls[id] = { value };
  result.presentationControls = { 'raymarch-smoke-presentation': { value: smoke } };
  return result;
};

const good = state();
assert.deepEqual(flameSettingsStateProblems(good), [], 'a valid state has no problems');
assert.equal(checkFlameSettingsState(good), good, 'the edit check passes a valid state through');

const current = state({ 'volume-reaction-live-view': '', 'volume-emitter-aperture-pattern': 'spiral', 'volume-density': 3, 'volume-render-scale': 1 }, 'maybe');
assert.deepEqual(flameSettingsStateProblems(current), [
  { id: 'volume-reaction-live-view', message: 'Unsupported volume-reaction-live-view: ' },
  { id: 'raymarch-smoke-presentation', message: 'Invalid smoke presentation' },
], 'every invalid control is listed with the message the edit check gives; a kept retired pattern and Full render scale are valid');
// Operator, 2026-10-18: an out-of-range value is clamped and warned about, never a refusal.
assert.deepEqual(flameSettingsStateClamps(current), [
  { id: 'volume-density', message: 'volume-density 3 is outside 0 to 2; clamped to 2' },
], 'an out-of-range value is a clamp, not a problem');
// A basin is clamped before it is written, so the page's readback after the
// write matches what was applied instead of failing as a substitution.
const clamped = clampedFlameSettingsState(current);
assert.equal(Number(clamped.domControls['volume-density'].value), 2);
assert.equal(clamped.domControls['volume-density'].rawValue, '2');
assert.equal(current.domControls['volume-density'].value, 3, 'the original state is not modified');
assert.deepEqual(flameSettingsStateClamps(clamped), [], 'a clamped state has nothing left to clamp');
assert.throws(() => checkFlameSettingsState(current), /^Error: Unsupported volume-reaction-live-view: $/, 'the edit check still refuses with the first problem');

const malformed = state();
malformed.domControls['volume-density'] = malformed.presentationControls['raymarch-smoke-presentation'] = null;
assert.deepEqual(flameSettingsStateProblems(malformed).map(p => p.message), ['Invalid flame setting volume-density', 'Invalid flame setting raymarch-smoke-presentation'],
  'a malformed descriptor is a listed problem, not a crash');

const partial = state();
delete partial.domControls['volume-density'];
assert.deepEqual(flameSettingsStateProblems(partial).map(p => p.message), ['Incomplete flame domControls'],
  'a state missing controls is reported as incomplete');

// The route lists problems once every control is set, and the status line
// shows them first, as a warning.
const routeInit = index.slice(index.indexOf('async function initKaminosVolumeRoute('));
assert.match(routeInit, /recordVolumeSettingsPresetApplied\(\);\n\s*recordFlameSettingsProblems\(\);/, 'the route records flame problems after the readback');
{
  const status = statusLine(), warning = { hidden: true };
  globalThis.document = cockpitDocument(settingControls({ view: '', density: 3 }), { others: { 'volume-settings-preset-state': status, 'volume-flame-settings-problems': warning } });
  for (const control of ['volume-reaction-live-view', 'volume-density']) document.getElementById(control).classList = { add() {}, remove() {}, contains: () => false };
  const problems = [{ id: 'volume-reaction-live-view', message: 'Unsupported volume-reaction-live-view: ' }];
  const { warn } = console, warned = [];
  console.warn = (...args) => warned.push(args);
  try { assert.deepEqual(recordFlameSettingsProblems(), problems, 'the recorder runs the edit check on the loaded state'); } finally { console.warn = warn; }
  assert.deepEqual(window.__kaminosFlameSettingsProblems, problems, 'the problems are exposed for witnesses');
  assert.deepEqual(window.__kaminosFlameSettingsClamps, [{ id: 'volume-density', message: 'volume-density 3 is outside 0 to 2; clamped to 2' }], 'and the clamp list');
  assert.deepEqual(warned.map(([message]) => message), ['Flame settings clamped:', 'Flame settings problems:']);
  const text = 'FLAME EDITS REFUSED: 1 invalid control (volume-reaction-live-view); Unsupported volume-reaction-live-view:  || Clamped to range: volume-density 3 is outside 0 to 2; clamped to 2';
  assert.deepEqual(status.shown, [[text, true]], 'the status line includes the problems');
  assert.deepEqual([warning.hidden, warning.textContent], [false, text], 'the recorder shows the warning');
}
// The report reads the page's window and document; each case below sets the ones it needs.
const noControls = { getElementById: () => null };
const describeWith = pageWindow => { globalThis.window = pageWindow; globalThis.document = noControls; return describeFlameSettingsProblems(); };
const described = describeWith({ __kaminosFlameSettingsProblems: [
  { id: 'volume-reaction-live-view', message: 'Unsupported volume-reaction-live-view: ' },
  { id: 'volume-density', message: 'Out of range volume-density' },
] });
assert.deepEqual(described, {
  text: 'FLAME EDITS REFUSED: 2 invalid controls (volume-reaction-live-view, volume-density); Unsupported volume-reaction-live-view: ; Out of range volume-density',
  warning: true,
}, 'the warning names every invalid control');
// A basin clamped on load stays named in the warning until another basin replaces it.
const describedClamped = describeWith({
  __kaminosFlameBasinClampReport: { label: 'itsthefuckingfireball', clamps: [{ id: 'volume-immersed-radius', message: 'scaled immersed source radius 135.7648 is outside 0.02 to 0.5; clamped to 0.5' }] } });
assert.deepEqual(describedClamped, {
  text: 'Basin itsthefuckingfireball was clamped to range: scaled immersed source radius 135.7648 is outside 0.02 to 0.5; clamped to 0.5',
  warning: true,
}, 'the clamped basin is named, without refusing edits');
assert.deepEqual(describeWith({}), { text: '', warning: false });
// The status line sits far down the panel and the info bar is under the
// volume canvas, so the warning also shows at the top of the Basins card and
// each invalid control is outlined where it sits.
assert.match(index, /<h2>Basins<\/h2>\n\s*<div class="volume-flame-problems" id="volume-flame-settings-problems" role="alert" hidden><\/div>/, 'the Basins card has a warning line');
const TEXT_NODE = 3;
globalThis.Node = { TEXT_NODE };
const labelEl = text => ({ textContent: text, childNodes: [{ nodeType: TEXT_NODE, textContent: ' ' + text + ' ' }] });
const row = { querySelector: sel => (sel === '.slider-label' ? labelEl('Wind model') : null) };
const showWith = (pageWindow, pageDocument) => { globalThis.window = pageWindow; globalThis.document = pageDocument; showFlameSettingsProblems(); };
const banner = { hidden: true, textContent: '' };
const els = { 'volume-flame-settings-problems': banner, 'volume-wind-model': { classList: new Set(), title: 'Wind model', dataset: {}, closest: () => row }, 'volume-density': { classList: new Set(), title: '', dataset: {} } };
for (const el of Object.values(els)) if (el.classList) { const set = el.classList; el.classList = { add: c => set.add(c), remove: c => set.delete(c), contains: c => set.has(c) }; }
const fakeDoc = { getElementById: id => els[id] || null, querySelectorAll: sel => (sel === '.volume-control-invalid' ? Object.values(els).filter(el => el.classList?.contains('volume-control-invalid')) : []) };
const win = { __kaminosFlameSettingsProblems: [{ id: 'volume-wind-model', message: 'Unsupported volume-wind-model: ' }, { id: 'domControls', message: 'Incomplete flame domControls' }] };
showWith(win, fakeDoc);
assert.equal(banner.hidden, false, 'the warning line shows when controls are invalid');
assert.match(banner.textContent, /^FLAME EDITS REFUSED: 2 invalid controls \(Wind model, domControls\)/);
assert.equal(els['volume-wind-model'].classList.contains('volume-control-invalid'), true, 'the invalid control is outlined');
assert.equal(els['volume-wind-model'].title, 'Unsupported volume-wind-model: ', 'hovering the control gives the reason');
assert.equal(els['volume-density'].classList.contains('volume-control-invalid'), false);
win.__kaminosFlameSettingsProblems = [];
showWith(win, fakeDoc);
assert.deepEqual([banner.hidden, els['volume-wind-model'].classList.contains('volume-control-invalid'), els['volume-wind-model'].title], [true, false, 'Wind model'], 'a clean load hides the warning, clears outlines and restores the hover text');
assert.match(index, /\.volume-control-invalid\s*\{[^}]*outline:/, 'invalid controls have a visible outline');
// The Workbench is hidden in the Authoring workspace, and the info bar paints
// under the volume canvas, so the warning also shows in the viewport above the
// canvas, names controls by their visible label, and outlines Authoring
// aliases. A refused press shows there too.
assert.match(index, /<div id="viewport">\n\s*<div class="viewport-flame-problems" id="viewport-flame-settings-problems" role="alert" hidden><\/div>/, 'the viewport has its own warning line');
assert.match(index, /\.viewport-flame-problems\s*\{[^}]*position:\s*absolute[^}]*z-index:\s*12/, 'the viewport warning paints above the volume canvas and the edit HUD');
// A help mark ("i") lives inside the label; it is not part of the name.
const helpRow = { querySelector: sel => (sel === '.slider-label' ? { textContent: 'Pressure Solveri', childNodes: [{ nodeType: TEXT_NODE, textContent: 'Pressure Solver' }, { nodeType: 1, textContent: 'i' }] } : null) };
globalThis.document = { getElementById: id => (id === 'volume-wind-model' ? { closest: () => row } : id === 'volume-pressure-solver' ? { closest: () => helpRow } : null) };
assert.equal(flameSettingsProblemLabel({ id: 'volume-pressure-solver' }), 'Pressure Solver', 'a help mark inside the label is not part of the name');
assert.equal(flameSettingsProblemLabel({ id: 'volume-wind-model' }), 'Wind model', 'a control is named by its row label');
assert.equal(flameSettingsProblemLabel({ id: 'domControls' }), 'domControls', 'a problem with no control keeps its id');
const viewportBanner = { hidden: true, textContent: '' };
const alias = { classList: new Set(), title: 'drag to adjust', dataset: {} };
{ const set = alias.classList; alias.classList = { add: c => set.add(c), remove: c => set.delete(c), contains: c => set.has(c) }; }
const doc2 = {
  getElementById: id => ({ 'volume-flame-settings-problems': banner, 'viewport-flame-settings-problems': viewportBanner, 'volume-wind-model': { closest: () => row } })[id] || null,
  querySelectorAll: sel => (sel === '[data-authoring-alias="volume-wind-model"]' ? [alias] : sel === '.volume-control-invalid' ? [alias].filter(a => a.classList.contains('volume-control-invalid')) : []),
};
const win2 = { __kaminosFlameSettingsProblems: [{ id: 'volume-wind-model', message: 'Unsupported volume-wind-model: ' }] };
showWith(win2, doc2);
assert.equal(viewportBanner.hidden, false, 'the viewport warning shows');
assert.match(viewportBanner.textContent, /^FLAME EDITS REFUSED: 1 invalid control \(Wind model\)/, 'the viewport warning names the control by label');
assert.deepEqual([alias.classList.contains('volume-control-invalid'), alias.title], [true, 'Unsupported volume-wind-model: '], 'Authoring aliases are outlined with the reason');
win2.__kaminosFlameSettingsProblems = [];
showWith(win2, doc2);
assert.deepEqual([viewportBanner.hidden, alias.classList.contains('volume-control-invalid'), alias.title], [true, false, 'drag to adjust'], 'clearing restores the alias');
assert.match(index, /id:'@flame-settings',\n\s*controls:[^\n]*onError:error=>showFlameEditRefused\(error\)/, 'a refused flame press shows in the viewport');
const refusedBanner = { hidden: true, textContent: '' }, infoBar = { textContent: '' }, timers = [];
const pageGlobals = { window: globalThis.window, document: globalThis.document, setTimeout: globalThis.setTimeout };
Object.assign(globalThis, {
  window: {}, setTimeout: (fn, ms) => { timers.push([fn, ms]); },
  document: { getElementById: id => ({ 'viewport-flame-settings-problems': refusedBanner, 'info-bar': infoBar })[id] ?? null },
});
try { showFlameEditRefused(new Error('Unsupported volume-wind-model: ')); } finally { Object.assign(globalThis, pageGlobals); }
assert.deepEqual([refusedBanner.hidden, refusedBanner.textContent], [false, 'Flame edit refused: Unsupported volume-wind-model: ']);
assert.equal(infoBar.textContent, refusedBanner.textContent, 'the info bar says the same');
assert.deepEqual(timers, [[showFlameSettingsProblems, 4000]], 'a refusal message falls back to the load state after a few seconds');
console.log('volume flame settings problems contracts passed');
