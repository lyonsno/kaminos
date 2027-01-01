// Pure validated state and snapshot controller for the Thermal Enamel Craquelure cockpit.
import { peelHistory } from './source.mjs';
import { recipe, width, length } from './spray-cure.mjs';
import { CRAZE_PROTOCOLS } from './thermal-craze-solver.mjs';

export const CRAQUELURE_RESPONSES = Object.freeze({
  teacher: 'Teacher (4-bounce)',
  hybrid: 'Compact',
  local: 'Neural',
  deformation: 'Neural + bend',
  thermal: 'Thermal field',
});

export const CRAQUELURE_TOOLS = Object.freeze({
  orbit: 'Orbit',
  quench: 'Quench',
  score: 'Score',
  peel: 'Peel',
  light: 'Light',
});

export const MAX_THERMAL_STEPS = 10000;

const DEFAULTS = Object.freeze({
  mode: 'deformation',
  compare: false,
  protocol: 'quench-wave',
  cureHistory: 'long',
  steps: 24,
  contraction: 0.088,
  toughness: 0.0036,
  adhesion: 0.032,
  variation: 0.24,
  load: 0.35,
  peak: 0.35,
  azimuth: 22,
  elevation: 40,
  depth: 65,
  tool: 'orbit',
  whole: false,
  quenchSpots: [],
  strokes: [],
});

const inRange = (value, lo, hi) => Number.isFinite(value) && value >= lo && value <= hi;
const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function validateSpot(spot) {
  if (!isPlainObject(spot)) throw Error('Invalid quench spot');
  const { x, z, radius = 0.72, strength = 1.0, atStep = 0 } = spot;
  if (!inRange(x, 0, width) || !inRange(z, 0, length) || !inRange(radius, 0.08, 6) || !inRange(strength, 0.05, 4)) {
    throw Error('Quench spot out of enamel coupon bounds');
  }
  if (!Number.isSafeInteger(atStep) || atStep < 0 || atStep > MAX_THERMAL_STEPS) {
    throw Error('Invalid quench spot step index');
  }
  return { x, z, radius, strength, atStep };
}

export function validateStroke(stroke) {
  if (!isPlainObject(stroke) || !Array.isArray(stroke.points) || !stroke.points.length) {
    throw Error('Invalid enamel score stroke');
  }
  const depth = stroke.depth ?? DEFAULTS.depth;
  const atStep = stroke.atStep ?? 0;
  if (!inRange(depth, 0, recipe.stock)) throw Error('Invalid score depth');
  if (!Number.isSafeInteger(atStep) || atStep < 0 || atStep > MAX_THERMAL_STEPS) {
    throw Error('Invalid score stroke step index');
  }
  const points = stroke.points.map(p => {
    if (!Array.isArray(p) || p.length !== 2 || !inRange(p[0], 0, width) || !inRange(p[1], 0, length)) {
      throw Error('Score point outside enamel coupon');
    }
    return [p[0], p[1]];
  });
  return { points, depth, atStep };
}

function checkedState(s) {
  if (!Object.hasOwn(CRAQUELURE_RESPONSES, s.mode)) throw Error('Unknown craquelure response mode: ' + s.mode);
  if (typeof s.compare !== 'boolean') throw Error('compare must be boolean');
  if (!Object.hasOwn(CRAZE_PROTOCOLS, s.protocol)) throw Error('Unknown cooling protocol: ' + s.protocol);
  if (!['long', 'short'].includes(s.cureHistory)) throw Error('Unknown spray cure history: ' + s.cureHistory);
  if (!Number.isSafeInteger(s.steps) || s.steps < 0 || s.steps > MAX_THERMAL_STEPS) throw Error('Invalid thermal step count');
  if (!inRange(s.contraction, 0, 0.5)) throw Error('Invalid thermal contraction');
  if (!inRange(s.toughness, 0.00005, 0.02)) throw Error('Invalid fracture toughness');
  if (!inRange(s.adhesion, 0.005, 1.5)) throw Error('Invalid substrate adhesion');
  if (!inRange(s.variation, 0, 0.85)) throw Error('Invalid toughness variation');
  if (!inRange(s.load, 0, 1) || !inRange(s.peak, s.load, 1)) throw Error('Invalid peel load/peak');
  if (!inRange(s.azimuth, -180, 180) || !inRange(s.elevation, 0, 90)) throw Error('Invalid light angles');
  if (!inRange(s.depth, 0, recipe.stock)) throw Error('Invalid score depth');
  if (!Object.hasOwn(CRAQUELURE_TOOLS, s.tool)) throw Error('Unknown tool: ' + s.tool);
  if (typeof s.whole !== 'boolean') throw Error('whole must be boolean');
  if (!Array.isArray(s.quenchSpots) || !Array.isArray(s.strokes)) throw Error('Invalid quenchSpots or strokes');
  return {
    ...s,
    quenchSpots: s.quenchSpots.map(validateSpot),
    strokes: s.strokes.map(validateStroke),
  };
}

export function craquelurePanel(inputs = {}) {
  if (!isPlainObject(inputs)) throw Error('Craquelure inputs must be an object');
  const initial = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) {
    if (inputs[key] !== undefined) initial[key] = inputs[key];
  }
  if (inputs.load !== undefined && inputs.peak === undefined) {
    initial.peak = Math.max(initial.load, initial.peak);
  }
  let state = checkedState(initial);
  let revision = 0;

  function validatePatch(patch) {
    if (!isPlainObject(patch)) throw Error('Craquelure configuration patch must be an object');
    for (const key of Object.keys(patch)) {
      if (!Object.hasOwn(DEFAULTS, key)) throw Error('Unknown craquelure control: ' + key);
    }
    const nextPatch = { ...patch };
    if (nextPatch.load !== undefined && nextPatch.peak === undefined) {
      nextPatch.peak = Math.max(nextPatch.load, state.peak);
    }
    return checkedState({ ...state, ...nextPatch });
  }

  function configure(patch) {
    const next = validatePatch(patch);
    const geometryKeys = ['protocol', 'cureHistory', 'steps', 'contraction', 'toughness', 'adhesion',
      'variation', 'load', 'peak', 'quenchSpots', 'strokes'];
    if (geometryKeys.some(k => JSON.stringify(next[k]) !== JSON.stringify(state[k]))) {
      revision++;
    }
    state = next;
    return state;
  }

  function addQuenchSpot(spot) {
    const valid = validateSpot(spot);
    state = { ...state, quenchSpots: [...state.quenchSpots, valid] };
    revision++;
    return valid;
  }

  function addStroke(stroke) {
    const valid = validateStroke(stroke);
    state = { ...state, strokes: [...state.strokes, valid] };
    revision++;
    return valid;
  }

  function extendStroke(point) {
    if (!state.strokes.length) throw Error('Start a score stroke before extending');
    if (!Array.isArray(point) || point.length !== 2 || !inRange(point[0], 0, width) || !inRange(point[1], 0, length)) {
      throw Error('Score point outside enamel coupon');
    }
    const strokes = state.strokes.map((s, i) => i === state.strokes.length - 1
      ? { ...s, points: [...s.points, [point[0], point[1]]] }
      : s);
    state = { ...state, strokes };
    revision++;
  }

  return {
    get state() { return state; },
    get revision() { return revision; },
    validatePatch,
    configure,
    addQuenchSpot,
    addStroke,
    extendStroke,
    history: () => peelHistory(state.peak ? 2 - state.load / state.peak : 0, state.peak),
    snapshot: () => structuredClone(state),
  };
}
