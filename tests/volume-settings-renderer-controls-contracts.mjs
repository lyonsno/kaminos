import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readPageSource } from './helpers/page-source.mjs';
import {
  buildVolumeSettingsPresetVisualTarget,
  validateVolumeSettingsPresetDocument,
} from '../src/volume-settings-preset-contract.mjs';

const root = join(import.meta.dirname, '..');
const schema = JSON.parse(readFileSync(join(root, 'schemas/volume-settings-preset-schema-v2.json'), 'utf8'));
const index = readPageSource();

const expectedRendererControls = [
  ['volume-raymarch-mode', 'volume_raymarch_mode'],
  ['volume-optical-tolerance', 'volume_optical_tolerance'],
  ['volume-ray-step-telemetry', 'volume_ray_step_telemetry'],
  ['volume-ray-start-noise', 'volume_ray_start_noise'],
  ['volume-tone-mapping', 'volume_tone_mapping'],
  ['volume-ray-noise-animated', 'volume_ray_noise_animated'],
  ['volume-quadrature-jitter', 'volume_quadrature_jitter'],
  ['volume-flame-priority', 'volume_flame_priority'],
  ['volume-display-reconstruction', 'volume_display_reconstruction'],
  ['volume-display-grid-scale', 'volume_display_grid_scale'],
  ['volume-display-alignment', 'volume_display_alignment'],
  ['volume-emission-interpolation', 'volume_emission_interpolation'],
  ['volume-smoke-interpolation', 'volume_smoke_interpolation'],
  ['volume-emission-smoothing', 'volume_emission_smoothing'],
  ['volume-smoke-smoothing', 'volume_smoke_smoothing'],
  ['volume-flow-kernel-strength', 'volume_flow_kernel_strength'],
  ['volume-flow-kernel-radius', 'volume_flow_kernel_radius'],
  ['volume-flow-kernel-coherence', 'volume_flow_kernel_coherence'],
];

for (const [key, param] of expectedRendererControls) {
  assert.equal(schema.rendererControls.find(control => control.key === key)?.param, param,
    `${key} retains its renderer-control persistence axis`);
}
for (const [key] of expectedRendererControls) {
  assert.match(
    index,
    new RegExp(`id=["']${key}["'][^>]+data-volume-settings-role=["']renderer["']`),
    `${key} is visibly classified outside the basin-state control inventory`,
  );
}

const contractSchema = {
  identity: 'kaminos-volume-settings-preset-schema-v2',
  controlCount: 1,
  controls: [{ key: 'volume-scene', param: 'volume_scene', tagName: 'SELECT', type: 'select-one' }],
  rendererControls: schema.rendererControls,
  routeExtraParams: ['volume_quality_reason'],
  activationParam: { key: 'kaminos_volume_smoke', value: '1' },
  excludedStateFields: ['fluidField'],
  forbiddenPresetFields: ['fluidField'],
  allowedNativePresetFields: [
    'identity',
    'kind',
    'schemaIdentity',
    'savedAt',
    'route',
    'domControls',
    'controlCount',
    'rendererControls',
    'rendererControlCount',
    'stateExclusions',
    'note',
  ],
};
const rendererControls = Object.fromEntries(contractSchema.rendererControls.map(descriptor => [
  descriptor.key,
  {
    id: descriptor.key,
    param: descriptor.param,
    tagName: descriptor.tagName,
    type: descriptor.type,
    value: descriptor.type === 'checkbox' ? true : descriptor.allowedValues?.[0] ?? (descriptor.param === 'volume_flow_kernel_radius' ? 0.03 : 1),
  },
]));
const route = new URL('http://kaminos.invalid/');
route.searchParams.set('kaminos_volume_smoke', '1');
route.searchParams.set('volume_scene', 'tall_plume');
route.searchParams.set('volume_quality_reason', 'renderer-control-roundtrip-contract');
for (const entry of Object.values(rendererControls)) route.searchParams.set(entry.param, String(entry.value));

const hash = 'b'.repeat(64);
const artifact = {
  identity: 'kaminos-volume-settings-preset-artifact-v2',
  presetId: `vsp-${hash}`,
  contentHash: `sha256:${hash}`,
  schemaIdentity: contractSchema.identity,
  controlCount: contractSchema.controlCount,
  preset: {
    identity: 'kaminos-volume-settings-preset-v2',
    kind: 'settings-preset',
    schemaIdentity: contractSchema.identity,
    savedAt: '2026-07-16T00:00:00Z',
    route: route.toString(),
    domControls: {
      'volume-scene': {
        id: 'volume-scene',
        param: 'volume_scene',
        tagName: 'SELECT',
        type: 'select-one',
        value: 'tall_plume',
      },
    },
    controlCount: 1,
    rendererControls,
    rendererControlCount: Object.keys(rendererControls).length,
    stateExclusions: { fluidField: true },
    note: 'basin state plus explicit renderer covariance controls',
  },
};

const receipt = validateVolumeSettingsPresetDocument(artifact, artifact.presetId, contractSchema);
const target = buildVolumeSettingsPresetVisualTarget(receipt, 'http://127.0.0.1:18780', 'raymarch-only');
assert.equal(target.searchParams.get('volume_flow_kernel_strength'), '1');
assert.equal(target.searchParams.get('volume_flow_kernel_radius'), '0.03');
assert.equal(target.searchParams.get('volume_flow_kernel_coherence'), '1');
assert.equal(target.searchParams.get('volume_tone_mapping'), 'agx');
assert.equal(receipt.rendererControlCount, schema.rendererControls.length,
  'all current renderer controls survive the round trip, including additive controls');
assert.equal(target.searchParams.get('volume_ray_start_noise'), 'true');

for (const kernel of ['positive','interpolating','monotone']) {
  for(const kind of ['emission','smoke']) {
    const control=artifact.preset.rendererControls[`volume-${kind}-interpolation`];
    control.value=kernel;
    const route=new URL(artifact.preset.route);
    route.searchParams.set(control.param,kernel);
    artifact.preset.route=route.href;
  }
  const saved=validateVolumeSettingsPresetDocument(artifact,artifact.presetId,contractSchema);
  const reopened=buildVolumeSettingsPresetVisualTarget(saved,'http://127.0.0.1:18780','raymarch-only');
  assert.equal(reopened.searchParams.get('volume_emission_interpolation'),kernel);
  assert.equal(reopened.searchParams.get('volume_smoke_interpolation'),kernel);
}

console.log('volume settings renderer controls contracts passed');
