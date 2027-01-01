import { updateVolumeControlLabels } from '../src/page/volume.mjs';
import { withVolumeCockpit } from './fixtures/volume-runtime-controls/cockpit.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// The physical mode and material law selects were retired with the legacy
// material laws (2026-10-18): emissive transport under the Physics law is the
// only route, so the composed label is the thermal-strength label alone.
const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
withVolumeCockpit({ 'volume-physical-thermal': 2 }, find => {
  updateVolumeControlLabels();
  assert.equal(find('volume-physical-thermal-label').textContent, 'Glow gain', 'under the Physics law the thermal strength is the glow gain');
  assert.equal(find('volume-physical-thermal-val').textContent, '2.00', 'ordinary numeric synchronization still applies');
});
assert.doesNotMatch(page, /id="volume-physical-mode"|id="volume-physical-material-law"/, 'the mode and law selects are retired');
console.log('physical color composed route labels passed');
