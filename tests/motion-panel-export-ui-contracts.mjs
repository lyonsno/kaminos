import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

import * as motionPanel from '../src/page/motion-panel.mjs';
import { publishStage, setRenderer } from '../src/workbench-state/stage.mjs';
import { DEFAULT_KIMODO_BOW_TEMPORAL_POSE_FIXTURE } from '../src/motion-core.js';
import { Scene } from '../lib/three.webgpu.js';
import { pageModules } from './helpers/page-modules.mjs';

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
assert.match(index, /document\.getElementById\('motion-panel-export-view'\)\?\.addEventListener\('click'/, 'export button is wired in route initialization');

// A whole export, through the window name a script calls. Each frame is read from the canvas the viewer sees. The stage's
// scene, camera and renderer hold only what the export may use, so a render-target readback, a new motion scene or a
// camera move would throw.
assert.equal(window.exportMotionPanelCurrentViewFilmstrip, motionPanel.exportMotionPanelCurrentViewFilmstrip, 'current-view export is scriptable for smoke automation');
const button = controls['motion-panel-export-view'] = { disabled: false }, status = controls['motion-panel-temporal-status'] = { style: {} };
controls['motion-panel-prompt'] = { value: 'Wave, then bow!' };
controls['motion-panel-export-frames'] = { value: '3' };
Object.assign(globalThis, {
  requestAnimationFrame: callback => { queueMicrotask(callback); return 1; },
  setTimeout: (callback, ms) => { waits.push(ms); queueMicrotask(callback); return 1; },
  Image: class { set src(url) { this.url = url; queueMicrotask(() => url === 'data:image/png;base64,broken' ? this.onerror() : this.onload()); } },
  createImageBitmap() { throw Error('current-view export must not use createImageBitmap on the WebGPU renderer canvas'); },
});
let waits = [], captures = [], canvases = [], clicked = [];
document.body = { appendChild(element) { element.attached = true; } };
document.createElement = tag => {
  if (tag === 'a') return { click() { clicked.push({ href: this.href, download: this.download, attached: this.attached }); }, remove() { this.attached = false; } };
  const drawn = [], text = [], canvas = { drawn, text, toDataURL: type => `data:${type};base64,strip` };
  canvas.getContext = () => ({ fillRect() {}, drawImage: (image, ...box) => drawn.push([image.url, ...box]), fillText: (...line) => text.push(line) });
  canvases.push(canvas); return canvas;
};
const noExport = () => motionPanel.exportMotionPanelCurrentViewFilmstrip();
controls['motion-panel-export-reference'] = { value: 'overlay' };
publishStage({ scene: {} });
await assert.rejects(noExport, /Renderer\/camera scene unavailable/, 'an export before the stage holds a renderer says so');
assert.equal(status.textContent, 'Export failed: Renderer/camera scene unavailable');
assert.deepEqual([button.disabled, ghostModeSelect.value], [false, 'sidecar'], 'a failed export gives back the button and the source-ghost mode');

let picture = index => `data:image/png;base64,frame-${index}`;
const displayed = { width: 1600, height: 900, toDataURL(type) { captures.push([type, ghostModeSelect.value, button.disabled]); return picture(captures.length - 1); } };
setRenderer({ domElement: displayed });
captures = []; waits = [];
const exported = await window.exportMotionPanelCurrentViewFilmstrip();
assert.deepEqual(captures, Array(3).fill(['image/png', 'overlay', true]), 'every frame is taken from the displayed canvas in the chosen reference mode, with the button held');
assert.deepEqual(waits, [167, 167], 'the export waits between frames and not after the last');
assert.deepEqual([button.disabled, ghostModeSelect.value], [false, 'sidecar'], 'the button and the live source-ghost mode come back after the export');
const strip = canvases.at(-1);
assert.deepEqual([strip.width, strip.height], [1440, 2 * (405 + 46)], 'two columns of 720-wide tiles in the canvas\'s proportions, each with a label band');
assert.deepEqual(strip.drawn.map(([url, , , , , x, y, w, h]) => [url.split(',')[1], x, y, w, h]),
  [['frame-0', 0, 46, 720, 405], ['frame-1', 720, 46, 720, 405], ['frame-2', 0, 497, 720, 405]], 'the frames fill the strip in the order they were taken');
assert.deepEqual(strip.text, [['frame 00  source live', 10, 7], ['current view', 10, 25], ['frame 01  source live', 730, 7], ['current view', 730, 25],
  ['frame 02  source live', 10, 458], ['current view', 10, 476]], 'each tile is labelled with its frame and state, and with no clip playing its source is the live view');
assert.deepEqual(clicked, [{ href: 'data:image/png;base64,strip', download: 'kaminos-motion-current-view-wave-then-bow.png', attached: true }], 'current-view export downloads one shareable PNG named after the prompt');
const { settings, camera, ...evidence } = exported;
assert.deepEqual(evidence, { schema: 'kaminos.motion-panel-current-view-filmstrip.v0', prompt: 'Wave, then bow!', referenceMode: 'overlay', effectiveReferenceMode: 'overlay',
  previousReferenceMode: 'sidecar', referenceOverrideApplied: true, width: 1440, height: 902, frameCount: 3, columns: 2, rows: 2,
  dataUrl: 'data:image/png;base64,strip', downloadName: 'kaminos-motion-current-view-wave-then-bow.png' }, 'the export records what was asked for and what was used');
assert.deepEqual(settings, motionPanel.motionPanelExportSettingsFromInputs());
assert.deepEqual(camera, motionPanel.motionPanelCurrentViewCameraEvidence());
assert.equal(window.__kaminosMotionPanelLastCurrentViewExport, exported, 'the last export stays readable for a script');
assert.equal(status.textContent, 'Exported 3 current-view frames');

picture = () => 'data:,'; await assert.rejects(noExport, /did not produce a PNG data URL/, 'an empty capture is refused');
picture = () => 'data:image/png;base64,broken'; await assert.rejects(noExport, /Failed to load captured current-view frame/, 'and so is a frame that cannot be read back');
assert.equal(clicked.length, 1, 'a failed export downloads nothing');

// With a clip playing, a tile names the source frame it shows, the first one included. This copy of the module has a
// stage with a real scene, and the clip is drawn at its start.
const playing = pageModules({ scene: new Scene(), camera: {}, renderer: { domElement: { width: 160, height: 90, toDataURL: () => 'data:image/png;base64,frame' } } }).load('src/page/motion-panel.mjs');
const createStrip = document.createElement;
document.createElement = tag => { const element = createStrip(tag), getContext = element.getContext; if (getContext) element.getContext = () => Object.assign(getContext(), { clearRect() {}, strokeRect() {} }); return element; };
globalThis.location = { search: '' }; controls['info-bar'] = {};
const clip = await playing.createGeneratedPoseTemporalScene({ generatedInput: DEFAULT_KIMODO_BOW_TEMPORAL_POSE_FIXTURE });
clip.startedAt = 0; playing.updateGeneratedPoseTemporalFrame(0);
assert.equal(clip.lastActors[0].sourceFrame, 0, 'the clip is at its first source frame');
controls['motion-panel-export-frames'] = { value: '1' };
await playing.exportMotionPanelCurrentViewFilmstrip();
assert.equal(canvases.at(-1).text[0][0], 'frame 00  source 0.0', 'source frame zero is a source frame, not the live view');
