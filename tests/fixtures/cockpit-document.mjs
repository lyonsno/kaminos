// A document holding the volume cockpit's controls, for tests that run the page's volume and flame code in Node.
//
//   globalThis.document = cockpitDocument([cockpitControl('volume-density', 1.25)]);
//
// The page reads its settings from these elements, so a test changes a setting by changing its element's value.
import { ADAPTIVE_MATERIAL_FIELDS } from '../../src/volume-adaptive-material-controls.mjs';
import { SIMULATION_LEVER_FIELDS, WORLD_CALIBRATION_FIELDS } from '../../src/volume-world-calibration.mjs';

/** One cockpit control, a range input unless `rest` says otherwise. */
export function cockpitControl(id, value, { role, ...rest } = {}) {
  return {
    id, value, tagName: 'INPUT', type: 'range', min: '', max: '', dataset: role ? { volumeSettingsRole: role } : {},
    closest: () => null, cloneNode() { return { ...this }; }, ...rest,
  };
}

/** The calibration, simulation-lever and adaptive-material controls at their defaults, which every whole-settings check reads. */
export const checkedControls = () => [...WORLD_CALIBRATION_FIELDS, ...SIMULATION_LEVER_FIELDS, ...ADAPTIVE_MATERIAL_FIELDS]
  .map(({ id, type, value }) => cockpitControl(id, value, type === 'checkbox' ? { type, checked: value }
    : type === 'select-one' ? { type, tagName: 'SELECT', options: [{ value }] } : { type }));

/** A document with these controls in the cockpit. `others` holds elements outside it, by id; `smoke` is what the smoke switch shows. */
export function cockpitDocument(controls = [], { others = {}, smoke = 'on' } = {}) {
  const elements = {
    'volume-primary-control-root': { querySelectorAll: () => controls },
    'volume-authored-mix-control-root': { querySelectorAll: () => [] },
    'raymarch-smoke-presentation-control': { dataset: { requestedMode: smoke } },
    'volume-scene': { dataset: {} },
    'info-bar': {},
    ...Object.fromEntries(controls.map(control => [control.id, control])),
    ...others,
  };
  return { getElementById: id => elements[id] ?? null, querySelectorAll: () => [] };
}

/** An element that shows a status line. `shown` lists each [message, warning] it was given. */
export function statusLine() {
  const shown = [], line = { shown, classList: { toggle(name, on) { if (name === 'missing' || name === 'failed') shown.push([line.textContent, on]); } } };
  return line;
}
