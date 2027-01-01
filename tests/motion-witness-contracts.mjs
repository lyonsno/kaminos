import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { buildMotionActorFixture } from '../src/motion-core.js';
import { createMotionAgencyFixtureScene, frameMotionAgencyCamera, installMotionPanelWindowNames } from '../src/page/motion-panel.mjs';
import { publishStage, setVantageCaptureHeld } from '../src/workbench-state/stage.mjs';
import { PerspectiveCamera, Scene, Vector3 } from '../lib/three.webgpu.js';

const root = new URL('..', import.meta.url).pathname;
const indexPath = join(root, 'index.html');
const witnessPath = join(root, 'tools/motion-witness.mjs');

assert.ok(existsSync(witnessPath), 'tools/motion-witness.mjs must provide a reusable motion-agency witness');

const witness = readFileSync(witnessPath, 'utf8');
assert.match(witness, /kaminos_motion_agency=1/, 'motion witness defaults to the Kaminos motion-agency route');
assert.match(witness, /window\.kaminosMotionAgencyDebugState/, 'motion witness reads explicit browser route state');
assert.match(witness, /requestedClipIds/, 'motion witness report records requested clip ids');
assert.match(witness, /effectiveClipIds/, 'motion witness report records effective clip ids');
assert.match(witness, /fallbackCount/, 'motion witness report records fallback count');
assert.match(witness, /writeRgbaPng/, 'motion witness can write deterministic filmstrip PNG evidence');
assert.match(witness, /Page\.captureScreenshot/, 'motion witness captures a browser screenshot');
assert.match(witness, /catch \(error\)[\s\S]*writeReport\([\s\S]*ok:\s*false/, 'motion witness writes a report on failure');

const index = readFileSync(indexPath, 'utf8');
// The motion-agency route is built by the Motion tab's module on a real scene. Only the info bar is stood in for.
const infoBar = {}, scene = new Scene();
globalThis.window = globalThis;
globalThis.document = { getElementById: id => id === 'info-bar' ? infoBar : null };
publishStage({ scene });
installMotionPanelWindowNames();
const route = createMotionAgencyFixtureScene();
assert.deepEqual(route.fixture, buildMotionActorFixture(), 'Kaminos runs the shared motion core');
assert.deepEqual(scene.children.map(child => child.name), [route.root.name], 'and puts its orbs in the scene');
assert.match(index, /data-tab="motion"/, 'sidebar exposes a Motion tab');
assert.match(index, /id="tab-motion"/, 'Motion tab content is present');
assert.match(index, /kaminos_motion_agency/, 'URL route can enable the motion-agency scene');
assert.match(index, /procedural-orb-motion-grammar-v0/, 'browser route preserves motion route identity');
assert.match(index, /createMotionAgencyFixtureScene/, 'browser route creates a procedural orb fixture scene');
assert.match(index, /updateMotionAgencyFrame/, 'render loop advances motion actors');
const debug = window.kaminosMotionAgencyDebugState();
assert.deepEqual([debug.active, debug.actorCount, debug.effectiveClipIds, debug.actors], [true, route.fixture.actors.length, route.fixture.routeResolution.effectiveClipIds, route.lastActors], 'browser witnesses can inspect motion-agency state');
assert.match(index, /motionAgencyActive/, 'render loop keeps rendering while the motion-agency route is active');

// The Frame button waits while the agent sub has borrowed the viewport camera for a picture.
const camera = new PerspectiveCamera(), controls = { target: new Vector3(), update() {} };
const view = () => [camera.position.toArray(), controls.target.toArray()];
publishStage({ camera, controls });
setVantageCaptureHeld(true);
frameMotionAgencyCamera();
assert.deepEqual(view(), [[0, 0, 0], [0, 0, 0]], 'framing leaves the borrowed camera alone');
setVantageCaptureHeld(false);
frameMotionAgencyCamera();
assert.deepEqual(view(), [[0.25, 2.1, 5.3], [0.05, 0.15, 0.15]], 'and frames the Motion tab once the picture is done');
