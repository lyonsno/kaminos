import { renderVolumeEmitterReceipt } from '../src/page/volume.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const cockpit = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

assert.match(
  cockpit,
  /import \{ applyVolumeEmitterFamilyRuntime, VOLUME_RUNTIME_EMITTER_FAMILIES \} from '\.\/src\/volume-emitter-runtime\.mjs(\?v=[^']+)?'/,
  'cockpit consumes the tested emitter runtime adapter instead of reconstructing morphology inline',
);
assert.match(
  cockpit,
  /id="emitter-assay-family"[^>]+data-volume-assay-control="emitter-family"/,
  'cockpit exposes emitter family selection as an invocation-scoped assay control',
);
assert.doesNotMatch(
  cockpit,
  /id="volume-emitter-family"/,
  'the assay selector stays outside Handy-owned volume-* settings inventory until consumer composition',
);
for (const family of ['cluster', 'wick', 'nozzle', 'ribbon', 'ring']) {
  assert.match(cockpit, new RegExp(`<option value="${family}"`), `cockpit exposes the ${family} family`);
}
assert.match(cockpit, /params\.get\('volume_emitter_family'\)/, 'emitter family is reproducible by route');
assert.match(
  cockpit,
  /VOLUME_RUNTIME_EMITTER_FAMILIES\.includes\(requestedEmitterFamily\)/,
  'explicit route families are validated against the runtime contract',
);
assert.match(
  cockpit,
  /throw new Error\(`unsupported volume_emitter_family route:/,
  'unknown explicit emitter routes fail loud rather than falling back to cluster',
);
assert.match(
  cockpit,
  /function applyVolumeEmitterFamilyRuntimeToCockpit\(/,
  'cockpit has one named runtime composition boundary for controls and emitter morphology',
);
assert.match(
  cockpit,
  /window\.__kaminosVolumeEmitterReceipt = receipt/,
  'cockpit publishes the complete requested/effective emitter receipt',
);
assert.match(cockpit, /id="volume-emitter-requested"/, 'requested family is human-visible');
assert.match(cockpit, /id="volume-emitter-effective"/, 'effective family is human-visible');
assert.match(cockpit, /id="volume-emitter-carrier"/, 'effective carrier mode/count are human-visible');
const receiptRows = {};
globalThis.document = { getElementById: id => (receiptRows[id] ??= {}) };
const shownReceipt = fallbackUsed => {
  renderVolumeEmitterReceipt({
    requested: { family: 'wick', sourceLaw: 'analytic', inletProfile: 'plug', momentumLinked: false, inletVelocity: 0.2 },
    effective: { family: 'wick', sourceLaw: 'analytic', inletProfile: 'plug', momentumLinked: false, effectiveInletVelocity: 0.2, sourceMode: 'analytic-morphology', sourceCount: 3, coordinateSpace: 'domain' },
    fallbackUsed,
  });
  return { carrier: receiptRows['volume-emitter-carrier'].textContent, fallback: receiptRows['volume-emitter-fallback'].textContent };
};
assert.match(shownReceipt(false).carrier, /^analytic-morphology \/ 3\b/, 'the human-visible source receipt names analytic morphology without pretending it is an external carrier');
assert.match(cockpit, /id="volume-emitter-fallback"/, 'fallback status is human-visible');
assert.deepEqual(
  [shownReceipt(true).fallback, shownReceipt(false).fallback],
  ['yes', 'no'],
  'visible fallback status derives from the durable runtime receipt',
);
assert.match(
  cockpit,
  /const emitterMorphologyControls = new Set\(\[[\s\S]*?'emitter-assay-family'[\s\S]*?'volume-emitter-inlet-profile'[\s\S]*?'volume-emitter-edge-entrainment'[\s\S]*?'volume-speed'[\s\S]*?\]\)/,
  'only source-boundary and morphology-bearing controls enter the analytic descriptor path',
);
assert.match(
  cockpit,
  /applyVolumeEmitterFamilyRuntimeToCockpit\(readVolumeControls\(\)\)/,
  'initialization and interactive controls can share the same composition boundary',
);
const syntheticRefresh = cockpit.match(/const refreshSyntheticExternalEmitters = \(\) => \{[\s\S]*?\n  \};/)?.[0] || '';
assert.doesNotMatch(syntheticRefresh, /applyVolumeEmitterFamilyRuntimeToCockpit/, 'dynamic trail refresh does not reapply controls or fixed morphology');
assert.match(syntheticRefresh, /setExternalEmitters/, 'the generic carrier remains the direct dynamic-trail transport');

console.log('volume emitter cockpit contracts passed');
