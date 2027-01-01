import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

import * as motionPanel from '../src/page/motion-panel.mjs';
import { publishStage } from '../src/workbench-state/stage.mjs';

assert.match(index, /id="motion-panel-export-view"/, 'motion panel exposes a current-view export button');
assert.match(index, /id="motion-panel-export-resolution"/, 'motion panel exposes an export resolution selector');
assert.match(index, /id="motion-panel-export-frames"/, 'motion panel exposes an export frame-count selector');
assert.match(index, /id="motion-panel-export-columns"/, 'motion panel exposes an export columns selector');
assert.match(index, /id="motion-panel-export-reference"/, 'motion panel exposes an export reference skeleton selector');
assert.match(index, /<option value="current" selected>Current<\/option>/, 'export reference selector defaults to honest current viewport mode');
assert.match(index, /<option value="hidden">Hidden<\/option>/, 'export reference selector can hide the source skeleton during export');
assert.match(index, /<option value="overlay">Overlay<\/option>/, 'export reference selector can force overlay source skeleton during export');
assert.match(index, /<option value="sidecar">Sidecar<\/option>/, 'export reference selector can force sidecar source skeleton during export');
// The export helpers are run from the Motion tab's module. `controls` stands in for the tab's inputs, by id.
const controls = {};
globalThis.document = { getElementById: id => controls[id] || null };
assert.deepEqual(motionPanel.motionPanelExportSettingsFromInputs(),
  { schema: 'kaminos.motion-panel-current-view-export-settings.v0', tileWidth: 560, frames: 12, columns: 4, intervalMs: 167 },
  'export settings have defaults when the controls are absent');
controls['motion-panel-export-resolution'] = { value: '720' };
controls['motion-panel-export-frames'] = { value: '8' };
controls['motion-panel-export-columns'] = { value: '2' };
assert.deepEqual(motionPanel.motionPanelExportSettingsFromInputs(),
  { schema: 'kaminos.motion-panel-current-view-export-settings.v0', tileWidth: 720, frames: 8, columns: 2, intervalMs: 167 },
  'motion panel reads export controls through a stable settings helper');
assert.equal(motionPanel.motionPanelExportReferenceModeFromInputs(), 'current', 'export reference mode is the current viewport mode when the selector is absent');
controls['motion-panel-export-reference'] = { value: 'overlay' };
assert.equal(motionPanel.motionPanelExportReferenceModeFromInputs(), 'overlay', 'motion panel reads export reference mode through a stable helper');
controls['motion-panel-export-reference'] = { value: 'sideways' };
assert.equal(motionPanel.motionPanelExportReferenceModeFromInputs(), 'current', 'an unknown export reference mode reads as current');
const ghostModeSelect = { value: 'sidecar', heard: [], dispatchEvent(event) { this.heard.push(event.type); return true; } };
controls['motion-panel-source-ghost-mode'] = ghostModeSelect;
controls['motion-panel-export-reference'] = { value: 'hidden' };
const referenceOverride = motionPanel.applyMotionPanelExportReferenceOverride();
assert.deepEqual(referenceOverride,
  { schema: 'kaminos.motion-panel-export-reference-override.v0', requestedMode: 'hidden', previousMode: 'sidecar', effectiveMode: 'hidden', applied: true },
  'motion panel has an export-only reference override helper');
assert.equal(ghostModeSelect.value, 'hidden', 'the override sets the live source-ghost selector for the export');
assert.deepEqual(ghostModeSelect.heard, ['input', 'change'], 'and tells the panel that the selector changed');
assert.equal(motionPanel.restoreMotionPanelExportReferenceOverride(referenceOverride), 'sidecar', 'motion panel restores the live source-ghost mode after export');
assert.equal(ghostModeSelect.value, 'sidecar', 'the live source-ghost selector is back where the operator left it');
controls['motion-panel-export-reference'] = { value: 'current' };
assert.equal(motionPanel.applyMotionPanelExportReferenceOverride().applied, false, 'exporting in the current mode overrides nothing');
assert.equal(ghostModeSelect.value, 'sidecar', 'and leaves the live selector alone');
assert.match(index, /async function exportMotionPanelCurrentViewFilmstrip/, 'motion panel implements current-view filmstrip export');
assert.match(index, /window\.exportMotionPanelCurrentViewFilmstrip = exportMotionPanelCurrentViewFilmstrip/, 'current-view export is scriptable for smoke automation');
assert.match(index, /renderer\.domElement/, 'current-view export captures the existing renderer canvas');
// The camera evidence reads the stage's camera and controls. The test hands the stage stand-ins the way the page
// hands it the real ones.
assert.deepEqual(motionPanel.motionPanelCurrentViewCameraEvidence(),
  { schema: 'kaminos.motion-panel-current-view-camera.v0', position: null, target: null, fov: 0, zoom: 1 },
  'camera evidence is empty before the stage holds a camera');
let cameraMatrixUpdates = 0;
publishStage({
  camera: { position: { toArray: () => [0.123456789, 2.1, 5.3] }, fov: 40, zoom: 1.5, updateMatrixWorld() { cameraMatrixUpdates += 1; } },
  controls: { target: { toArray: () => [0.05, 0.15, 0.1500049] } },
});
assert.deepEqual(motionPanel.motionPanelCurrentViewCameraEvidence(),
  { schema: 'kaminos.motion-panel-current-view-camera.v0', position: [0.12346, 2.1, 5.3], target: [0.05, 0.15, 0.15], fov: 40, zoom: 1.5 },
  'current-view export records camera position and controls target evidence, rounded to five places');
assert.equal(cameraMatrixUpdates, 1, 'the camera matrix is brought up to date before it is read');
globalThis.window = globalThis;
motionPanel.installMotionPanelWindowNames();
assert.equal(window.motionPanelCurrentViewCameraEvidence, motionPanel.motionPanelCurrentViewCameraEvidence, 'current-view camera evidence is scriptable for smoke automation');
assert.match(index, /canvas\.toDataURL\('image\/png'\)/, 'current-view export captures the displayed WebGPU canvas pixels');
assert.match(index, /a\.download = `kaminos-motion-current-view/, 'current-view export downloads a shareable PNG');
assert.match(index, /document\.getElementById\('motion-panel-export-view'\)\?\.addEventListener\('click'/, 'export button is wired in route initialization');

const exportBlock = index.match(/async function exportMotionPanelCurrentViewFilmstrip[\s\S]*?window\.exportMotionPanelCurrentViewFilmstrip = exportMotionPanelCurrentViewFilmstrip;/)?.[0] || '';
assert.ok(exportBlock, 'export function block is discoverable');
assert.match(exportBlock, /const referenceRestore = applyMotionPanelExportReferenceOverride\(\)/, 'export applies reference override before frame capture');
assert.match(exportBlock, /restoreMotionPanelExportReferenceOverride\(referenceRestore\)/, 'export restores the live source-ghost setting in finally');
assert.match(exportBlock, /referenceMode: referenceRestore\.requestedMode/, 'export records requested reference mode in evidence');
assert.match(exportBlock, /effectiveReferenceMode: referenceRestore\.effectiveMode/, 'export records effective reference mode in evidence');
assert.doesNotMatch(exportBlock, /frameMotionAgencyCamera\(/, 'current-view export must not reset or frame the camera');
assert.doesNotMatch(exportBlock, /createGeneratedPoseTemporalScene\(/, 'current-view export must not recreate the motion scene');
assert.doesNotMatch(index, /createImageBitmap\(/, 'current-view export must not use createImageBitmap on the WebGPU renderer canvas');
assert.doesNotMatch(exportBlock, /readRenderTargetPixelsAsync|new THREE\.RenderTarget/, 'current-view export must not use banding-prone WebGPU render-target readback');
