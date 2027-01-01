// kaminos-test: node
import {mapVolumeControlValues} from './helpers/volume-control-values.mjs';
import {assertCalibratedFireNumerics} from './helpers/calibrated-fire-native.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VOLUME_BASIN_ROUTE_FIELDS, volumeDomControlParamFromElement } from '../src/page/volume.mjs';

const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const core = readFileSync(new URL('../src/volume-core.js', import.meta.url), 'utf8');
const schema = JSON.parse(readFileSync(new URL('../schemas/volume-settings-preset-schema-v2.json', import.meta.url), 'utf8'));

assert.match(
  index,
  /<select[^>]+id="emitter-assay-family"[^>]+data-volume-settings-param="volume_emitter_family"/,
  'the pre-volume-* emitter id declares its canonical settings-route parameter explicitly',
);
assert.deepEqual(
  [{ id: 'emitter-assay-family', dataset: { volumeSettingsParam: 'volume_emitter_family' } }, { id: 'volume-artistic-swirl', dataset: {} }]
    .map(volumeDomControlParamFromElement),
  ['volume_emitter_family', 'volume_artistic_swirl'],
  'preset capture prefers an explicit route parameter and preserves the volume-* convention as fallback',
);

for (const [id, param, controlKey] of [
  ['volume-artistic-swirl', 'volume_artistic_swirl', 'artisticSwirl'],
  ['volume-phased-sway', 'volume_phased_sway', 'phasedSway'],
]) {
  assert.match(
    index,
    new RegExp(`<input[^>]+type="checkbox"[^>]+id="${id}"[^>]+checked`),
    `${id} is a live default-on artistic switch`,
  );
  assert.deepEqual(
    schema.controls.find(control => control.key === id),
    { key: id, param, tagName: 'INPUT', type: 'checkbox', additiveDefault: true },
    `${id} is persisted by the strict preset inventory`,
  );
  assert.equal(mapVolumeControlValues({[id]:false})[controlKey],false);
  assert.ok(index.includes(`params.has('${param}')`), `${id} restores from an exact route`);
  assert.equal(new Map(VOLUME_BASIN_ROUTE_FIELDS).get(controlKey), param, `${id} participates in snapshot routes`);
}

console.log('volume artistic motion controls: independent live, route, preset, and simulation gates pass');

await assertCalibratedFireNumerics();
