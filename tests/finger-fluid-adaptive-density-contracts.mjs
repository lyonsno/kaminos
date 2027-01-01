import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  KAMINOS_FINGER_FLUID_ADAPTIVE_DENSITY_CONTRACT,
  createFingerFluidLaminarInletDescriptors,
  createFingerFluidWaterfallSoakEvidenceIdentity,
  evaluateFingerFluidAdaptivePairTransition,
  measureFingerFluidLaminarInletDiagnostics,
  sampleFingerFluidLaminarInletParticle,
  summarizeFingerFluidAdaptiveDensityLedger,
  validateFingerFluidAdaptiveDensityLedger,
} from '../src/finger-fluid-webgpu-core.js';
import { loadFingerFluidBenchFeature } from '../src/finger-fluid-feature.mjs';
import { fingerFluidBenchConfigFromRoute, receiveFingerFluidBenchFeature } from '../src/page/finger-fluid-bench.mjs';
import { startBench } from './fixtures/finger-fluid-bench-runtime.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const coreSource = fs.readFileSync(path.join(root, 'src/finger-fluid-webgpu-core.js'), 'utf8');
const witnessSource = fs.readFileSync(path.join(root, 'tools/finger-fluid-bench-witness.mjs'), 'utf8');
// The bench module takes the solver runtime the way the page hands it over, so its reading of the route runs here.
receiveFingerFluidBenchFeature(await loadFingerFluidBenchFeature(new URLSearchParams('kaminos_finger_fluid_bench=1')));
const benchRouteConfig = query => fingerFluidBenchConfigFromRoute(new URLSearchParams(query));

assert.equal(
  KAMINOS_FINGER_FLUID_ADAPTIVE_DENSITY_CONTRACT,
  'deterministic-binary-volume-weighted-sheet-refinement-v0',
);

const parent = {
  active: true,
  volumeScale: 1,
  position: [1.2, -0.4, 0.7],
  velocity: [0.6, -1.1, 0.2],
  chemistry: 0.35,
};
const split = evaluateFingerFluidAdaptivePairTransition({
  action: 'split',
  parent,
  child: { active: false, volumeScale: 0, position: [0, 0, 0], velocity: [0, 0, 0], chemistry: 0 },
  splitDirection: [0, 0, 1],
  splitDistance: 0.04,
});
assert.equal(split.parent.volumeScale, 0.5);
assert.equal(split.child.volumeScale, 0.5);
assert.deepEqual(split.parent.velocity, parent.velocity);
assert.deepEqual(split.child.velocity, parent.velocity);
assert.deepEqual(split.conservation.before, split.conservation.after);
assert.deepEqual(split.centerOfMassBefore, split.centerOfMassAfter);

const merged = evaluateFingerFluidAdaptivePairTransition({
  action: 'merge',
  parent: { ...split.parent, velocity: [0.8, -1, 0.1], chemistry: 0.2 },
  child: { ...split.child, velocity: [0.2, -1.2, 0.3], chemistry: 0.5 },
});
assert.equal(merged.parent.volumeScale, 1);
assert.equal(merged.child.volumeScale, 0);
assert.equal(merged.child.active, false);
assert.deepEqual(merged.parent.velocity, [0.5, -1.1, 0.2]);
assert.equal(merged.parent.chemistry, 0.35);
assert.deepEqual(merged.conservation.before, merged.conservation.after);

const ledger = summarizeFingerFluidAdaptiveDensityLedger([
  { active: true, volumeScale: 1, role: 'base', velocity: [1, 0, 0], chemistry: 0.2 },
  { active: true, volumeScale: 0.5, role: 'parent', velocity: [0, 2, 0], chemistry: 0.4 },
  { active: true, volumeScale: 0.5, role: 'child', velocity: [0, 2, 0], chemistry: 0.4 },
  { active: false, volumeScale: 0, role: 'child', velocity: [0, 0, 0], chemistry: 0 },
]);
assert.deepEqual(ledger, {
  activeParticleCount: 3,
  baseParticleCount: 1,
  refinedParentCount: 1,
  activeChildCount: 1,
  reservedChildCount: 1,
  representedVolume: 2,
  momentum: [1, 2, 0],
  chemistryMass: 0.6,
});

const adaptiveBaseParticleCount = 100;
const adaptiveSimulationCapacity = adaptiveBaseParticleCount * 2;
const inletDescriptors = createFingerFluidLaminarInletDescriptors();
const adaptiveSourceParticles = new Float32Array(adaptiveSimulationCapacity * 16);
for (let index = 0; index < adaptiveBaseParticleCount; index += 1) {
  const sample = sampleFingerFluidLaminarInletParticle(index, inletDescriptors, {
    particleCount: adaptiveBaseParticleCount,
  });
  const offset = index * 16;
  adaptiveSourceParticles.set(sample.position, offset);
  adaptiveSourceParticles.set(sample.velocity, offset + 8);
  adaptiveSourceParticles[offset + 11] = sample.activeAtFrameZero ? sample.phase : -sample.phase;
}
for (let index = adaptiveBaseParticleCount; index < adaptiveSimulationCapacity; index += 1) {
  adaptiveSourceParticles[index * 16 + 11] = -2;
}
const adaptiveSourceDiagnostics = measureFingerFluidLaminarInletDiagnostics(
  adaptiveSourceParticles,
  adaptiveSimulationCapacity,
  inletDescriptors,
  { sourceParticleCount: adaptiveBaseParticleCount },
);
assert.equal(adaptiveSourceDiagnostics.particleCount, adaptiveBaseParticleCount);
assert.equal(adaptiveSourceDiagnostics.simulationCapacity, adaptiveSimulationCapacity);
assert.equal(adaptiveSourceDiagnostics.reservedParticleCount, adaptiveBaseParticleCount);
assert.equal(adaptiveSourceDiagnostics.accountedParticleCount, adaptiveBaseParticleCount);
assert.deepEqual(adaptiveSourceDiagnostics.inlets.map(inlet => inlet.taggedParticleCount), [40, 30, 30]);

const zeroTrafficLedger = {
  contract: KAMINOS_FINGER_FLUID_ADAPTIVE_DENSITY_CONTRACT,
  enabled: true,
  baseParticleCount: adaptiveBaseParticleCount,
  simulationCapacity: adaptiveSimulationCapacity,
  activeParticleCount: adaptiveBaseParticleCount,
  unrefinedBaseParticleCount: adaptiveBaseParticleCount,
  refinedParentCount: 0,
  activeChildCount: 0,
  reservedChildCount: adaptiveBaseParticleCount,
  representedVolume: adaptiveBaseParticleCount,
  splitCount: 0,
  mergeCount: 0,
  accountingValid: true,
};
assert.throws(
  () => validateFingerFluidAdaptiveDensityLedger(zeroTrafficLedger, {
    baseParticleCount: adaptiveBaseParticleCount,
    simulationCapacity: adaptiveSimulationCapacity,
    requireActiveRefinement: true,
  }),
  /adaptive transition traffic missing/,
);
assert.doesNotThrow(() => validateFingerFluidAdaptiveDensityLedger({
  ...zeroTrafficLedger,
  activeParticleCount: adaptiveBaseParticleCount + 12,
  unrefinedBaseParticleCount: adaptiveBaseParticleCount - 12,
  refinedParentCount: 12,
  activeChildCount: 12,
  reservedChildCount: adaptiveBaseParticleCount - 12,
  splitCount: 18,
  mergeCount: 6,
}, {
  baseParticleCount: adaptiveBaseParticleCount,
  simulationCapacity: adaptiveSimulationCapacity,
  requireActiveRefinement: true,
}));

const adaptiveEvidenceIdentity = createFingerFluidWaterfallSoakEvidenceIdentity({
  requestedParticleCount: 24_576,
  effectiveParticleCount: 49_152,
  particleCount: 49_152,
  baseParticleCount: 24_576,
  simulationCapacity: 49_152,
  requestedAdaptiveDensity: true,
  effectiveAdaptiveDensity: true,
  requestedTruthScene: 'waterfall_resolution_oracle',
  effectiveTruthScene: 'waterfall_resolution_oracle',
  requestedColorMode: 'sheet_release',
  effectiveColorMode: 'sheet_release',
  requestedRendererMode: 'sphere_debug',
  effectiveRendererMode: 'sphere_debug',
  requestedRenderer: 'webgpu-particle-sphere-debug-renderer-v0',
  effectiveRenderer: 'webgpu-particle-sphere-debug-renderer-v0',
  solver_backend: 'webgpu_compute',
  render_backend: 'webgpu_direct_render',
  adapterInfo: { vendor: 'apple', architecture: 'metal-3' },
  requestedOpticalDebugMode: 'shaded',
  effectiveOpticalDebugMode: 'shaded',
  timeIntegrationContract: 'fixed-step-60hz-one-simulation-step-per-render-frame-v0',
  fixedTimeStepSeconds: 1 / 60,
  solverRoute: 'webgpu-pbf-linked-cell-fluid-v0',
  shaderRoute: 'wgsl-pbf-linked-cell-fluid-v0',
  waterfallContinuityContract: 'wgsl-support-aware-symmetric-capillary-sheet-v0',
  requestedSupportFriction: 1.6,
  effectiveSupportFriction: 1.6,
  requestedParticleShiftStrength: 0,
  effectiveParticleShiftStrength: 0,
  requestedChemistryDiffusion: 0,
  effectiveChemistryDiffusion: 0,
  requestedCapillaryStrength: 0.72,
  effectiveCapillaryStrength: 0.72,
  requestedThinSheetVorticityAttenuation: 0.88,
  effectiveThinSheetVorticityAttenuation: 0.88,
  requestedFreeFlightViscosityBoost: 0.17,
  effectiveFreeFlightViscosityBoost: 0.17,
  densityIterationsPerStep: 3,
  substeps: 1,
});
assert.equal(adaptiveEvidenceIdentity.adaptiveDensity, true);
assert.equal(adaptiveEvidenceIdentity.baseParticleCount, 24_576);
assert.equal(adaptiveEvidenceIdentity.particleCount, 49_152);

assert.match(coreSource, /refinement:\s*vec4<f32>/, 'adaptive state remains colocated with each particle topology record');
assert.match(coreSource, /refinementControl:\s*vec4<u32>/, 'shader receives separate base-population and capacity truth');
assert.match(coreSource, /fn adaptive_refine_or_merge/, 'one ordered GPU pass owns deterministic pair transitions');
assert.match(coreSource, /let childIndex = index \+ params\.refinementControl\.x/, 'each base particle owns exactly one deterministic child slot');
assert.match(coreSource, /fn adaptive_pair_kernel_weight/, 'mixed-resolution PBF uses a volume-normalized pair kernel');
assert.match(coreSource, /neighborVolumeScale \* kernelNormalization/, 'neighbor quadrature carries represented volume without creating mass');
assert.match(coreSource, /pipelineFor\('adaptive_refine_or_merge'\)/, 'adaptive transitions execute on the GPU');
const sheetClassificationStart = coreSource.indexOf('fn classify_unsupported_sheet(');
const sheetClassificationEnd = coreSource.indexOf('\n@compute', sheetClassificationStart + 1);
const sheetClassificationSource = coreSource.slice(sheetClassificationStart, sheetClassificationEnd);
assert.ok(
  sheetClassificationSource.indexOf('particle.velocity.w < 0.0')
    < sheetClassificationSource.indexOf('classificationStrength <= 0.0'),
  'dormant adaptive capacity must be classified before the active feature-disable gate',
);
assert.match(
  coreSource,
  /initialTopologyFloats\[diagnosticOffset\]\s*=\s*index < safeBaseParticleCount\s*\?\s*KAMINOS_FINGER_FLUID_SHEET_RELEASE_REASON_CODES\.disabled\s*:\s*KAMINOS_FINGER_FLUID_SHEET_RELEASE_REASON_CODES\.dormant/,
  'unused adaptive capacity must initialize with a dormant sheet diagnostic',
);
assert.match(
  coreSource,
  /neighborTopology\[childIndex\]\.sheetDiagnosticClassification\s*=\s*vec4<f32>\([^\n]*SHEET_RELEASE_REASON_CODES\.dormant/,
  'a merged child cannot retain a stale active sheet-release diagnostic after becoming dormant',
);
assert.match(coreSource, /adaptiveDensityLedger/, 'diagnostics expose active refinement and conservation accounting');
assert.doesNotMatch(
  coreSource,
  /safeAdaptiveDensity\s*\?\s*Math\.max\(2,\s*safeUnsupportedSheetStrength\)/,
  'adaptive classification cannot silently rewrite the requested unsupported-sheet support strength',
);
assert.equal(benchRouteConfig('finger_fluid_adaptive_density=1').requestedAdaptiveDensity, true, 'the operator route requests adaptive density explicitly');
{
  // A solver that turned adaptive density down: the state keeps the request and reports what ran.
  const { bench, restore } = await startBench('finger_fluid_adaptive_density=1', { solverState: { adaptiveDensity: false } });
  assert.equal(bench.fingerFluidBenchState.runtime.requestedAdaptiveDensity, true, 'route identity preserves the requested adaptive-density state');
  assert.equal(bench.fingerFluidBenchState.runtime.effectiveAdaptiveDensity, false, 'runtime identity preserves the effective adaptive-density state');
  restore();
}
assert.match(witnessSource, /requestedAdaptiveDensity/, 'the witness independently resolves the requested adaptive-density route');
assert.match(witnessSource, /adaptive base-population disagreement rejected/, 'the witness rejects stale requested/base population identity');
assert.match(witnessSource, /adaptive simulation-capacity disagreement rejected/, 'the witness rejects stale allocated-capacity identity');
assert.match(witnessSource, /adaptive accounting invalid/, 'the witness rejects non-conservative adaptive readback');

console.log('finger fluid adaptive density contracts passed');
