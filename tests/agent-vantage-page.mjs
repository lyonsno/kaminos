// kaminos-test: node
import {sceneContext} from './helpers/scene-context.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as vantage from '../src/agent-vantage.mjs';
import {createVantagePilot, createCommandPump, installAgentVantage, connectVantageLink} from '../src/agent-vantage.mjs';
import {poseAxes, poseLookingAt, rayThrough} from '../src/agent-vantage-core.mjs';
import * as core from '../src/agent-vantage-core.mjs';
import {createSceneCameras, cameraViewFromRecord} from '../src/scene-camera.mjs';
import {createSceneEdits} from '../src/scene-edit-session.mjs';
import {installScenePlacementTools} from '../src/scene-placement-tools.mjs';
import {DEFAULT_VOLUME_CAMERA_FRAME, frameVolumeCamera} from '../src/page/volume.mjs';
import {publishStage, setVantageCaptureHeld} from '../src/workbench-state/stage.mjs';
import * as THREE from '../lib/three.core.js';
import {PerspectiveCamera, Vector3} from '../lib/three.core.js';

const HOST = 'kaminos-host-renderer-canvas', VOLUME = 'kaminos-volume-canvas';
// The matrices a camera at `view` renders with on a 1600x900 viewport.
function opticsOf(view) {
  const camera = new PerspectiveCamera(view.fov, 1600 / 900, view.near, view.far);
  camera.position.fromArray(view.position); camera.up.fromArray(view.up); camera.lookAt(new Vector3(...view.target));
  camera.updateMatrixWorld(true); camera.updateProjectionMatrix();
  return {projection: camera.projectionMatrix.toArray(), viewInverse: camera.matrixWorldInverse.toArray(), near: camera.near};
}

const copy = value => structuredClone(value);

// A fake application: one ledger, the scene camera service, a viewport camera
// and a compositor that records which view it pictured.
function fakeApp({mode = 'user', activeId = null, cameras = []} = {}) {
  const state = {
    settings: {schema: 'kaminos.scene-camera.v1', activeId, aspect: [16, 9]},
    cameras: copy(cameras),
    view: {position: [0, 1, 6], target: [0, 1, 0], up: [0, 1, 0], fov: 50, near: 0.1, far: 1000},
    ledger: [], writes: [], composed: [], frames: 0, helpersHidden: 0, helpersRestored: 0,
    busy: null, visible: true, mode, moveDuringFrames: false,
    volume: false, volumeFrames: 100, volumeFreeze: false, extraLayer: false, held: false, holds: 0,
    size: {width: 1600, height: 900}, optics: null, duringFrames: null, restoreThrows: false, idPasses: [], idPassThrows: null,
    selection: [],
    objects: [
      {id: 'centre', label: 'Centre box', type: 'procedural-mesh', bounds: {min: [-0.5, 0.5, -0.5], max: [0.5, 1.5, 0.5]}},
      {id: 'side', label: 'Side box', type: 'procedural-mesh', bounds: {min: [4.5, 0.5, -0.5], max: [5.5, 1.5, 0.5]}},
    ],
  };
  const findCamera = id => state.cameras.find(camera => camera.id === id);
  const host = {
    edits: {
      state: () => ({active: null, replaying: false}),
      apply(id, value, label) {
        if (id === '@scene-cameras') { state.settings = copy(value.settings); state.cameras = copy(value.cameras); }
        else { const camera = findCamera(id); assert.ok(camera, `pose edit for unknown object ${id}`); camera.transform = copy(value); }
        state.ledger.push({id, label});
        return value;
      },
    },
    cameras: {
      read: () => ({settings: copy(state.settings), cameras: copy(state.cameras)}),
      state: () => ({mode: state.mode, activeId: state.settings.activeId}),
    },
    objects: () => [...state.objects, ...state.cameras.map(camera => ({id: camera.id, label: camera.label, type: 'camera',
      bounds: {min: camera.transform.position.map(v => v - 0.1), max: camera.transform.position.map(v => v + 0.1)}}))],
    extraTargets: () => [],
    selection: () => state.selection,
    readView: () => copy(state.view),
    writeView(view) { state.view = copy(view); state.writes.push(copy(view)); },
    viewportSize: () => copy(state.size),
    busy: () => state.busy,
    visible: () => state.visible,
    suspendHelpers() {
      state.helpersHidden++;
      return () => { state.helpersRestored++; if (state.restoreThrows) { state.restoreThrows = false; throw new Error('helper restore failed'); } };
    },
    hold() {
      if (state.held) throw new Error('A scene document action is running');
      state.held = true; state.holds++;
      return () => { state.held = false; };
    },
    redraw() {},
    async frames(count) {
      if (!state.freeze) state.frames += count;
      if (state.volume && !state.volumeFreeze) state.volumeFrames += count;
      if (state.moveDuringFrames) state.view = {...state.view, position: state.view.position.map(v => v + 0.5)};
      state.duringFrames?.(state);
    },
    blank: () => state.blank === true,
    async sleep() {},
    compose({maxSize}) {
      state.composed.push(copy(state.view));
      return {canvas: {fake: state.composed.length}, width: Math.min(1600, maxSize), height: 900,
        layers: [HOST, ...(state.volume ? [VOLUME] : []), ...(state.extraLayer ? ['mystery-canvas'] : [])]};
    },
    cameraMatrices: () => state.optics ?? opticsOf(state.view),
    // The page's ID pass: every picture asks for one with the matrices it was composed with.
    drawIds(options) {
      state.idPasses.push({...copy(options), view: copy(state.view)});
      if (state.idPassThrows) throw new Error(state.idPassThrows);
      const {width, height} = options, objects = new Uint16Array(width * height).fill(1), instances = new Uint16Array(width * height);
      objects.fill(2, 0, width);   // the top row shows the side box
      const depths = options.depth ? new Float32Array(width * height).fill(4) : undefined;
      const row = (n, id, label) => ({n, id, label, type: 'procedural-mesh', path: [0], matrixWorld: Array(16).fill(0), root: Array(16).fill(0)});
      return {rows: [row(1, 'centre', 'Centre box'), row(2, 'side', 'Side box'), row(3, 'covered', 'Covered box')],
        context: {clouds: [], fields: [], water: false}, ready: Promise.resolve({width, height, objects, instances, depths})};
    },
    encode: canvas => ({mime: 'image/png', dataUrl: `data:image/png;base64,${Buffer.from(JSON.stringify(canvas)).toString('base64')}`, width: 1280, height: 720}),
    annotate: canvas => ({...canvas, annotated: true}),
    sheet: frames => ({sheet: frames.length}),
    paintMap: layout => ({map: [layout.width, layout.height], cones: layout.cones.map(cone => cone.kind)}),
    frameState: () => ({sceneFrameCount: state.frames, layers: {[HOST]: state.frames, ...(state.volume ? {[VOLUME]: state.volumeFrames} : {})}}),
    now: () => Date.parse('2026-10-14T18:00:00Z'),
  };
  return {state, host};
}

const launched = async (options) => {
  const app = fakeApp(options);
  const pilot = createVantagePilot(app.host);
  await pilot.run('launch', {});
  app.state.ledger.length = 0; app.state.writes.length = 0;
  return {...app, pilot};
};

test('launch adds one camera through the scene camera ledger without taking the active camera', async () => {
  const app = fakeApp({activeId: 'hero', cameras: [{id: 'hero', label: 'Hero', type: 'camera', source: 'kaminos:camera',
    transform: {position: [0, 2, 8], rotation: [0, 0, 0], scale: [1, 1, 1]},
    camera: {projection: 'perspective', lens: 50, sensorWidth: 36, near: 0.1, far: 1000}}]});
  const pilot = createVantagePilot(app.host);
  const result = await pilot.run('launch', {});
  assert.equal(result.created, true);
  assert.deepEqual(app.state.ledger, [{id: '@scene-cameras', label: 'Launch Bebop'}]);
  assert.equal(app.state.settings.activeId, 'hero', 'the operator keeps their active camera');
  const sub = app.state.cameras.find(camera => camera.id === 'vantage-bebop');
  assert.equal(sub.label, 'Bebop');
  assert.equal(sub.camera.lens, 24);
  assert.ok(sub.transform.position[2] > 0 && sub.transform.position[2] < 6, 'starts in front of the operator');
  const forward = poseAxes(sub.transform).forward;
  assert.ok(forward[2] < -0.99, 'looks where the operator looks');
  const again = await pilot.run('launch', {});
  assert.equal(again.created, false);
  assert.equal(app.state.ledger.length, 1, 'a second launch is not another edit');
});

test('each flight command is one labeled pose edit', async () => {
  const {state, pilot} = await launched();
  await pilot.run('goto', {position: [0, 1, 3]});
  await pilot.run('move', {forward: 1});
  await pilot.run('turn', {yaw: 90});
  await pilot.run('look', {target: 'centre box'});
  await pilot.run('orbit', {target: 'side', azimuth: 90, elevation: 0, radius: 2});
  await pilot.run('frame', {target: 'centre'});
  await pilot.run('align', {});
  assert.deepEqual(state.ledger.map(entry => entry.label), [
    'Bebop: go to (0, 1, 3)', 'Bebop: move', 'Bebop: turn', 'Bebop: look at Centre box',
    'Bebop: orbit Side box', 'Bebop: frame Centre box', 'Bebop: align to operator view']);
  assert.ok(state.ledger.every(entry => entry.id === 'vantage-bebop'));
  const sub = state.cameras.find(camera => camera.id === 'vantage-bebop');
  assert.deepEqual(sub.transform.position.map(v => Math.round(v * 1e6) / 1e6), [0, 1, 6], 'align copies the operator eye');
});

test('a look aims the sub at the named object', async () => {
  const {state, pilot} = await launched();
  await pilot.run('goto', {position: [0, 1, 3]});
  await pilot.run('look', {target: 'side'});
  const sub = state.cameras.find(camera => camera.id === 'vantage-bebop');
  const forward = poseAxes(sub.transform).forward, expected = [5, 0, -3];
  const length = Math.hypot(...expected);
  expected.forEach((value, i) => assert.ok(Math.abs(forward[i] - value / length) < 1e-6));
});

test('snap borrows the viewport, pictures the sub view, and restores the operator view', async () => {
  const {state, pilot} = await launched();
  await pilot.run('look', {target: 'side'});
  const operator = copy(state.view);
  const shot = await pilot.run('snap', {annotate: true});
  assert.equal(shot.route, 'viewport-borrow');
  assert.equal(state.composed.length, 1);
  const pictured = state.composed[0];
  assert.notDeepEqual(pictured.position, operator.position, 'the picture was taken from the sub');
  assert.deepEqual(state.view, operator, 'the operator view is restored');
  assert.deepEqual(state.writes.at(-1), operator);
  assert.equal(state.helpersHidden, 1);
  assert.equal(state.helpersRestored, 1);
  assert.deepEqual(shot.images.map(image => image.name), ['snap', 'annotated', 'map']);
  assert.ok(shot.images[0].dataUrl.startsWith('data:image/png;base64,'));
  assert.deepEqual(shot.objects.inView.map(object => object.id), ['side'], 'the sub sees what it looks at, not itself');
  assert.equal(shot.objects.occlusion, 'not-tested');
  assert.deepEqual(shot.layers, ['kaminos-host-renderer-canvas']);
  assert.ok(shot.viewDeviation.position < 1e-9);
  assert.ok(shot.frame.before && shot.frame.after);
});

test('snap refuses instead of picturing the wrong thing', async () => {
  const missing = createVantagePilot(fakeApp().host);
  await assert.rejects(missing.run('snap', {}), error => error.phase === 'no-sub' && /launch/.test(error.message));

  const busy = await launched();
  busy.state.busy = 'The operator is dragging a gizmo';
  await assert.rejects(busy.pilot.run('snap', {}), error => error.phase === 'busy' && /gizmo/.test(error.message));
  assert.equal(busy.state.writes.length, 0, 'a refused snap never touches the viewport');

  const hidden = await launched();
  hidden.state.visible = false;
  await assert.rejects(hidden.pilot.run('snap', {}), error => error.phase === 'page-hidden');

  const throughOther = await launched({mode: 'camera', activeId: 'hero', cameras: [{id: 'hero', label: 'Hero', type: 'camera', source: 'kaminos:camera',
    transform: {position: [0, 2, 8], rotation: [0, 0, 0], scale: [1, 1, 1]}, camera: {projection: 'perspective', lens: 50, sensorWidth: 36, near: 0.1, far: 1000}}]});
  await assert.rejects(throughOther.pilot.run('snap', {}), error => error.phase === 'camera-view' && /Hero/.test(error.message));

  const moved = await launched();
  const operator = copy(moved.state.view);
  moved.state.moveDuringFrames = true;
  await assert.rejects(moved.pilot.run('snap', {}), error => error.phase === 'view-changed');
  assert.deepEqual(moved.state.view, operator, 'the operator view is restored after a refused capture');
  assert.equal(moved.state.helpersRestored, 1);
});

test('a picture Kaminos never drew is refused, not returned', async () => {
  const stale = await launched();
  const operator = copy(stale.state.view);
  stale.state.freeze = true;
  await assert.rejects(stale.pilot.run('snap', {}), error => error.phase === 'stale-frame' && /did not draw/.test(error.message));
  assert.deepEqual(stale.state.view, operator, 'the operator view is restored after a stale frame');
  await assert.rejects(stale.pilot.run('peek', {}), error => error.phase === 'stale-frame');

  const blank = await launched();
  blank.state.blank = true;
  await assert.rejects(blank.pilot.run('snap', {}), error => error.phase === 'blank-frame' && /flat/.test(error.message));
  await assert.rejects(blank.pilot.run('burst', {count: 2}), error => error.phase === 'blank-frame');
});

test('looking through the sub already shows its view, so snap pictures it without borrowing', async () => {
  const {state, pilot} = await launched();
  state.mode = 'camera';
  state.settings.activeId = 'vantage-bebop';
  const shot = await pilot.run('snap', {});
  assert.equal(shot.route, 'operator-camera-view');
  assert.equal(state.writes.length, 0);
});

test('peek pictures the operator view as displayed', async () => {
  const {state, pilot} = await launched();
  const shot = await pilot.run('peek', {});
  assert.equal(shot.route, 'operator-view');
  assert.equal(state.writes.length, 0);
  assert.equal(state.helpersHidden, 0, 'peek shows what the operator sees, helpers included');
  await pilot.run('peek', {clean: true});
  assert.equal(state.helpersHidden, 1);
});

test('burst holds the sub view across frames and returns a contact sheet', async () => {
  const {state, pilot} = await launched();
  const operator = copy(state.view);
  const burst = await pilot.run('burst', {count: 3, interval: 100});
  assert.equal(state.composed.length, 3);
  assert.equal(new Set(state.composed.map(view => JSON.stringify(view))).size, 1, 'every frame comes from the sub');
  assert.deepEqual(state.view, operator);
  assert.equal(burst.frames.length, 3);
  assert.deepEqual(burst.images.map(image => image.name), ['sheet', 'map']);
});

test('remove deletes the sub and clears it as the active camera', async () => {
  const {state, pilot} = await launched();
  state.settings.activeId = 'vantage-bebop';
  const result = await pilot.run('remove', {});
  assert.equal(result.removed, true);
  assert.equal(state.cameras.some(camera => camera.id === 'vantage-bebop'), false);
  assert.equal(state.settings.activeId, null);
});

test('invalid commands fail validation in the page', async () => {
  const pilot = createVantagePilot(fakeApp().host);
  await assert.rejects(pilot.run('teleport-everyone', {}), error => error.phase === 'validate');
});

test('every pictured layer must have drawn from the requested view', async () => {
  const frozenVolume = await launched();
  frozenVolume.state.volume = true; frozenVolume.state.volumeFreeze = true;
  await assert.rejects(frozenVolume.pilot.run('snap', {}), error => error.phase === 'stale-frame' && error.message.includes(VOLUME));
  const frozenScene = await launched();
  frozenScene.state.volume = true; frozenScene.state.freeze = true;
  await assert.rejects(frozenScene.pilot.run('snap', {}), error => error.phase === 'stale-frame' && error.message.includes(HOST));
  const both = await launched();
  both.state.volume = true;
  const shot = await both.pilot.run('snap', {});
  assert.deepEqual(shot.layers, [HOST, VOLUME]);
  assert.deepEqual(shot.unverifiedLayers, []);
  const unknown = await launched();
  unknown.state.extraLayer = true;
  const flagged = await unknown.pilot.run('snap', {});
  assert.deepEqual(flagged.unverifiedLayers, ['mystery-canvas'], 'a canvas without a frame counter is pictured but marked unverified');
});

// The real scene camera and edit services, with camera admission held by the
// same document lock index.html uses, over the fake viewport.
async function withRealCameras() {
  const app = fakeApp();
  let records = [{id: 'hero', label: 'Hero', type: 'camera', source: 'kaminos:camera',
    transform: {position: [0, 2, 8], rotation: [0, 0, 0], scale: [1, 1, 1]},
    camera: {projection: 'perspective', lens: 50, sensorWidth: 36, near: 0.1, far: 1000}}];
  const edits = createSceneEdits({
    read: id => copy(records.find(record => record.id === id)?.transform ?? null),
    write: (id, pose) => { records.find(record => record.id === id).transform = copy(pose); },
  });
  const cameras = createSceneCameras({edits, readObjects: () => copy(records), writeCameras: next => { records = copy(next); },
    readViewport: () => copy(app.state.view), writeViewport: view => { app.state.view = copy(view); },
    size: () => ({width: 1600, height: 900}), capture: async () => ({ok: true}),
    admit: () => { if (app.state.held) throw new Error('Finish the current document or preview action'); }});
  cameras.restore({schema: 'kaminos.scene-camera.v1', activeId: 'hero', aspect: [16, 9]});
  const pilot = createVantagePilot({...app.host, edits, cameras});
  await pilot.run('launch', {});
  return {...app, cameras, pilot};
}

test('the operator cannot enter camera view mid-capture, so their saved view survives', async () => {
  for (const command of ['snap', 'burst']) {
    const {state, cameras, pilot} = await withRealCameras();
    const operator = copy(state.view);
    let refused = null;
    state.duringFrames = () => { if (refused === null) { try { cameras.enter(); refused = 'entered'; } catch (error) { refused = error.message; } } };
    await pilot.run(command, command === 'burst' ? {count: 2} : {});
    assert.match(refused, /Finish the current document/, `${command}: camera view is held during the capture`);
    assert.equal(cameras.state().mode, 'user');
    assert.deepEqual(state.view, operator);
    state.duringFrames = null;
    cameras.enter();
    cameras.leave();
    assert.deepEqual(state.view.position, operator.position, `${command}: leaving camera view later returns to the operator's own view`);
  }
});

test('a failed capture setup leaves the pilot ready for the next picture', async () => {
  const {state, pilot} = await launched();
  const operator = copy(state.view);
  state.size = {width: 0, height: 0};
  await assert.rejects(pilot.run('snap', {}), error => error.phase === 'viewport');
  assert.equal(pilot.isCapturing(), false);
  assert.equal(state.held, false);
  state.size = {width: 1600, height: 900};
  assert.equal((await pilot.run('snap', {})).route, 'viewport-borrow');
  state.restoreThrows = true;
  await assert.rejects(pilot.run('snap', {}), /helper restore failed/);
  assert.equal(pilot.isCapturing(), false, 'cleanup completes even when helper restoration throws');
  assert.equal(state.held, false);
  assert.deepEqual(state.view, operator);
});

test('pictures name what the rendering camera saw, and refuse a roll or lens change', async () => {
  const {state, pilot} = await launched();
  await pilot.run('look', {target: 'side'});
  state.optics = opticsOf({position: [0, 1, 6], target: [0, 1, 0], up: [0, 1, 0], fov: 20, near: 0.1, far: 1000});
  const shot = await pilot.run('snap', {});
  assert.deepEqual(shot.objects.inView.map(object => object.id), ['centre'], 'naming follows the effective camera matrices');
  const rolled = await launched();
  rolled.state.duringFrames = current => { current.view = {...current.view, up: [1, 0, 0]}; };
  await assert.rejects(rolled.pilot.run('snap', {}), error => error.phase === 'view-changed' && /roll/.test(error.message));
  const zoomed = await launched();
  zoomed.state.duringFrames = current => { current.view = {...current.view, fov: 110}; };
  await assert.rejects(zoomed.pilot.run('snap', {}), error => error.phase === 'view-changed' && /lens/.test(error.message));
});

test('a queued command whose deadline passed is not run', async () => {
  const ran = [], replies = [];
  const pump = createCommandPump({run: async command => { ran.push(command); return {done: command}; },
    reply: async message => { replies.push(message); }, now: () => 1000});
  pump.push({id: 'late', command: 'move', args: {forward: 1}, expiresAt: 900});
  pump.push({id: 'fresh', command: 'status', args: {}, expiresAt: 5000});
  await pump.idle();
  assert.deepEqual(ran, ['status']);
  assert.deepEqual(replies.map(reply => [reply.id, reply.ok, reply.phase ?? null]), [['late', false, 'expired'], ['fresh', true, null]]);
});

test('burst names each frame from the scene as it was when that frame was taken', async () => {
  const {state, pilot} = await launched();
  await pilot.run('look', {target: 'centre'});
  let calls = 0;
  state.duringFrames = current => {
    if (++calls === 2) current.objects = current.objects.map(object => object.id === 'centre'
      ? {...object, bounds: {min: [100, 0.5, -0.5], max: [101, 1.5, 0.5]}} : object);
  };
  const burst = await pilot.run('burst', {count: 2, annotate: true});
  assert.ok(burst.objects.inView.some(object => object.id === 'centre'), 'the first picture names what it showed');
  assert.ok(burst.frames[0].objects.inView.some(object => object.id === 'centre'));
  assert.ok(!burst.frames[1].objects.inView.some(object => object.id === 'centre'), 'each frame names its own moment');
});

test('sketch describes the scene without drawing, even when the tab is hidden', async () => {
  const {state, pilot} = await launched();
  state.visible = false;
  const before = state.frames;
  const sketch = await pilot.run('sketch', {});
  assert.equal(sketch.schema, 'kaminos.scene-sketch.v1');
  assert.deepEqual(sketch.objects.map(object => object.id), ['centre', 'side'], 'the sub is a camera in the sketch, not an object');
  assert.deepEqual(sketch.subs.map(sub => [sub.pilot, sub.label]), [['bebop', 'Bebop']]);
  assert.deepEqual(sketch.operator.view.position, [0, 1, 6]);
  assert.equal(state.frames, before, 'no frame was drawn');
  assert.equal(state.writes.length, 0);
});

test('map paints a three-quarter map with both cameras', async () => {
  const {state, pilot} = await launched();
  state.visible = false;
  const map = await pilot.run('map', {size: 320});
  assert.equal(map.kind, 'map');
  assert.deepEqual(map.images.map(image => image.name), ['map']);
  const painted = JSON.parse(Buffer.from(map.images[0].dataUrl.split(',')[1], 'base64').toString());
  assert.deepEqual(painted.map, [320, 240]);
  assert.deepEqual(painted.cones, ['operator', 'sub']);
  assert.ok(map.scaleBar.meters > 0);
});

test('pictures carry the map unless asked not to', async () => {
  const {pilot} = await launched();
  assert.deepEqual((await pilot.run('snap', {})).images.map(image => image.name), ['snap', 'map']);
  assert.deepEqual((await pilot.run('snap', {map: false})).images.map(image => image.name), ['snap']);
  assert.deepEqual((await pilot.run('peek', {})).images.map(image => image.name), ['peek', 'map']);
  assert.deepEqual((await pilot.run('burst', {count: 2})).images.map(image => image.name), ['sheet', 'map']);
});

// --- index.html wiring, read from its source ---------------------------------

const INDEX = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
// The `const name=` statement in index.html, up to its top-level semicolon.
function definition(name) {
  const start = INDEX.indexOf(`const ${name}=`);
  assert.ok(start >= 0, `index.html defines ${name}`);
  let depth = 0, quote = null;
  for (let i = start; i < INDEX.length; i++) {
    const c = INDEX[i];
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; continue; }
    if (c === "'" || c === '"' || c === '`') quote = c;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === ';' && depth === 0) return INDEX.slice(start, i + 1);
  }
  throw new Error(`${name} has no end`);
}
// Evaluates that statement with stand-ins for the page variables it reads.
const fromIndex = (name, scope) => { sceneContext(scope); return new Function(...Object.keys(scope), `${definition(name)}\nreturn ${name};`)(...Object.values(scope)); };
// A `function name(` declaration in index.html, up to its closing brace.
function declaration(name) {
  const start = INDEX.indexOf(`\nfunction ${name}(`) + 1;
  assert.ok(start > 0, `index.html declares ${name}`);
  let depth = 0, quote = null, opened = false;
  for (let i = start; i < INDEX.length; i++) {
    const c = INDEX[i];
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; continue; }
    if (c === "'" || c === '"' || c === '`') quote = c;
    else if (c === '{') { depth++; opened = true; }
    else if (c === '}' && --depth === 0 && opened) return INDEX.slice(start, i + 1);
  }
  throw new Error(`${name} has no end`);
}
// Evaluates a definition against a live scope: the test can flip a page
// variable between calls. Names the scope lacks and the global object lacks
// resolve to inert stand-ins, so a test supplies only what it observes.
function fromIndexLive(name, scope) {
  sceneContext(scope);
  const inert = new Proxy(function () {}, {get: (_, key) => (key === Symbol.toPrimitive ? () => 0 : inert), apply: () => inert});
  const live = new Proxy(scope, {has: (target, key) => key in target || !(key in globalThis),
    get: (target, key) => (key === Symbol.unscopables ? undefined : key in target ? target[key] : inert),
    set: (target, key, value) => { target[key] = value; return true; }});
  const source = INDEX.includes(`const ${name}=`) ? definition(name) : declaration(name);
  return new Function('scope', `with (scope) { ${source}\nreturn ${name}; }`)(live);
}

// The page's holdViewportForVantage, with vantageCaptureHeld as live as the page's own: it changes when the setter is
// called, and the next call reads it.
function pageHold(scope, heard = () => {}) {
  Object.assign(scope, {authoringBusy: false, vantageCaptureHeld: false, setVantageCaptureHeld(value) { scope.vantageCaptureHeld = value; heard(value); }});
  return fromIndexLive('holdViewportForVantage', scope);
}

class FakeElement extends EventTarget {
  constructor(tag = 'div') { super(); this.tagName = tag.toUpperCase(); this.style = {}; this.dataset = {}; this.children = []; this.clientWidth = 800; this.clientHeight = 600; this.hidden = false; this.textContent = ''; }
  setAttribute() {} append(...children) { this.children.push(...children); } remove() {} contains() { return true; } closest() { return null; }
  getBoundingClientRect() { return {left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600}; }
  setPointerCapture() {} hasPointerCapture() { return false; } releasePointerCapture() {}
}

// The real placement tools over a fake viewport, as index.html installs them.
function placementFixture() {
  const document = new FakeElement(), window = new FakeElement(), viewport = new FakeElement();
  document.body = new FakeElement(); document.activeElement = document.body;
  document.createElement = tag => new FakeElement(tag); document.createElementNS = () => new FakeElement();
  document.querySelectorAll = () => []; document.getElementById = () => null;
  Object.assign(globalThis, {document, window, ResizeObserver: class { observe() {} }});
  const camera = new PerspectiveCamera(45, 4 / 3, 0.1, 100); camera.position.z = 10;
  const controls = new THREE.EventDispatcher(); controls.enabled = true;
  const helper = {visible: true}, gizmo = new THREE.EventDispatcher();
  Object.assign(gizmo, {enabled: true, dragging: false, getHelper: () => helper});
  let pose = {position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1]};
  const tools = installScenePlacementTools({viewport, camera, controls, gizmo, selected: () => 'kiln',
    read: () => structuredClone(pose), write: (_, next) => { pose = structuredClone(next); },
    object: () => ({userData: {kaminosSceneObject: {label: 'kiln'}}, updateWorldMatrix() {}}), refresh() {}});
  return {tools, controls, gizmo, viewport};
}

test('a transform overlapping a picture leaves navigation as the operator had it', () => {
  const {tools, controls, gizmo} = placementFixture();
  const suspend = fromIndex('suspendEditorDrawingForVantage', {transformControls: gizmo, controls,
    scene: {traverse() {}}, sceneObjects: [], FLAME_EMITTER_TYPE: 'flame-emitter', LOCAL_LIQUID_EMITTER_TYPE: 'local-liquid-emitter',
    RIM_LIGHT_ID: 'rim-light', selectionCaptureSuspended: false, selectionFeedback: null, selectionBoxes: new Map(),
    updateSelectionFeedback() {}, window: {}});
  const orders = {
    'picture ends first': restore => { restore(); tools.finish(true); },
    'transform ends first': restore => { tools.finish(true); restore(); },
    'transform cancelled': restore => { tools.finish(false); restore(); },
  };
  for (const [order, end] of Object.entries(orders)) {
    controls.enabled = true;
    const restore = suspend({all: true});
    assert.ok(tools.start('translate'), `${order}: the transform starts`);
    assert.equal(controls.enabled, false, `${order}: the transform holds navigation`);
    end(restore);
    assert.equal(controls.enabled, true, `${order}: navigation is back once both are done`);
  }
  controls.enabled = true;
  const restore = suspend({all: true});
  tools.start('translate');
  restore();
  assert.equal(controls.enabled, false, 'navigation stays off while the transform is still running');
  tools.finish(true);
  assert.equal(controls.enabled, true);
});

const HELD_TYPES = ['pointerdown', 'mousedown', 'click', 'dblclick'];
test('while a picture holds the viewport, presses on its canvases wait before page-level handlers see them', () => {
  // Window capture listeners run before the page's document-level handlers
  // (box selection, the lighting probe) and before the viewport's own.
  const window = new FakeElement(), viewportEl = new FakeElement(), button = {disabled: false};
  viewportEl.contains = node => node?.inViewport === true;
  const held = [];
  const hold = pageHold({viewportEl, window, document: {getElementById: id => (id === 'composition-capture' ? button : null)},
    viewportEventIsInsideCanvas: () => true, viewportEventHitsInteractiveOverlay: () => false}, value => held.push(value));
  const node = ({tagName = 'CANVAS', inViewport = true, ignored = false} = {}) =>
    ({tagName, inViewport, closest: selector => (ignored && selector === '[data-vantage-ignore]' ? {} : null)});
  const press = (type, target) => {
    const event = new Event(type, {cancelable: true});
    Object.defineProperty(event, 'target', {value: target});
    window.dispatchEvent(event);
    return event;
  };
  const release = hold();
  assert.deepEqual(held, [true], 'page code that asks vantageCaptureHeld sees the picture begin');
  assert.throws(() => hold(), {message: 'Another vantage capture is in progress'});
  const reached = [];
  for (const type of HELD_TYPES) window.addEventListener(type, () => reached.push(type), {capture: true});
  for (const type of HELD_TYPES) assert.equal(press(type, node()).defaultPrevented, true, `a ${type} on the borrowed canvas waits`);
  assert.deepEqual(reached, [], 'no later handler sees a held press');
  for (const type of ['pointerup', 'mouseup']) assert.equal(press(type, node()).defaultPrevented, false, `a ${type} still ends its gesture`);
  assert.equal(press('click', node({tagName: 'BUTTON'})).defaultPrevented, false, 'a dialog button over the canvas keeps working');
  assert.equal(press('pointerdown', node({ignored: true})).defaultPrevented, false, 'the sub panel keeps working');
  assert.equal(press('pointerdown', node({inViewport: false})).defaultPrevented, false, 'canvases elsewhere on the page keep working');
  assert.equal(button.disabled, true);
  release();
  assert.deepEqual(held, [true, false], 'and sees it end');
  hold()();
  assert.equal(press('pointerdown', node()).defaultPrevented, false, 'the canvas answers again after the picture');
  assert.equal(button.disabled, false);
});

test('a picture waits for a box selection the operator has armed or begun', () => {
  let boxing = false;
  const busy = fromIndex('vantageBusy', {authoringBusy: false, scenePlacementTools: {edits: {state: () => ({active: null, replaying: false})}},
    sceneNavigation: {state: () => ({gesture: null})}, transformGizmoDragging: false, transformControls: {dragging: false}, splatCorrectionMode: null,
    greenroomPreviewIsActive: () => false, window: {kaminosSelection: {boxing: () => boxing}}, controls: {state: -1}});
  assert.equal(busy(), null);
  boxing = true;
  assert.equal(busy(), 'A box selection is in progress', 'a box drawn in the operator view must not finish in the sub view');
});

test('box selection cannot begin during a picture, and never from the sub panel', () => {
  const document = new FakeElement(), viewport = new FakeElement();
  document.createElement = tag => new FakeElement(tag);
  document.getElementById = id => (id === 'viewport' ? viewport : null);
  let selection = [];
  const scope = {document, window: {kaminosSelection: {}, addEventListener() {}}, polyEdit: null, sceneComponents:null, vantageCaptureHeld: true, controls: {enabled: true},
    scenePlacementTools: {edits: {state: () => ({active: null})}, state: () => ({modal: null})}, viewPie: null,
    greenroomPreviewIsActive: () => false, viewportEventHitsInteractiveOverlay: () => false, viewportEventIsInsideCanvas: () => true,
    objectsInScreenBox: () => ['picked'], sceneSelection: {ids: []}, sceneSelectionHistory:{set:ids=>{selection=ids;}}, setSceneSelection: ids => { selection = ids; },
    renderer: {domElement: {getBoundingClientRect: () => ({left: 0, top: 0, width: 800, height: 600})}}};
  fromIndexLive('installSelectionInput', scope)();
  const fire = (type, values = {}) => {
    const event = new Event(type, {cancelable: true});
    Object.defineProperty(event, 'target', {value: values.target ?? {closest: () => null}});
    for (const [key, value] of Object.entries(values)) if (key !== 'target') Object.defineProperty(event, key, {value});
    document.dispatchEvent(event);
  };
  fire('keydown', {key: 'b'});
  assert.equal(scope.window.kaminosSelection.boxing(), false, 'B during a picture arms nothing');
  scope.vantageCaptureHeld = false;
  fire('keydown', {key: 'b'});
  assert.equal(scope.window.kaminosSelection.boxing(), true);
  const panel = {closest: selector => (selector === '[data-vantage-ignore]' ? {} : null)};
  fire('pointerdown', {target: panel, button: 0, clientX: 10, clientY: 10});
  fire('pointerup', {target: panel, button: 0, clientX: 90, clientY: 90});
  assert.deepEqual(selection, [], 'a drag on the sub panel never box-selects the scene');
  fire('pointerdown', {button: 0, clientX: 10, clientY: 10});
  fire('pointerup', {button: 0, clientX: 90, clientY: 90});
  assert.deepEqual(selection, ['picked'], 'the same drag on the canvas selects');
});

test('click selection waits while a picture holds the viewport', () => {
  const calls = [];
  const scope = {polyEdit: null, sceneComponents:null, vantageCaptureHeld: true, viewportEventHitsInteractiveOverlay: () => false, viewportEventIsInsideCanvas: () => true,
    viewportSuppressedClick: null, viewportPointerDown: null, greenroomPreviewIsActive: () => false, transformGizmoDragging: false, transformControls: null,
    pickFlameDomainFromViewportPointer: () => { calls.push('field'); return false; },
    pickWaterDomainFromViewportPointer: () => false,
    pickSceneObjectFromViewportPointer: () => { calls.push('object'); return null; },
    sceneHitsFromViewportPointer: () => [], pickVisibleFlameFromViewportPointer: () => null,
    clearActiveSceneObjectSelection: () => calls.push('clear'), selectedSplatRecord: () => null, window: {kaminosSelection:{clear:()=>calls.push('clear')}}};
  const event = type => ({type, button: 0, clientX: 40, clientY: 40, pointerId: 1, target: {closest: () => null}});
  fromIndexLive('handleViewportPointerDown', scope)(event('pointerdown'));
  fromIndexLive('handleViewportSelectionClick', scope)(event('click'));
  fromIndexLive('handleViewportDoubleClick', scope)(event('dblclick'));
  assert.deepEqual(calls, [], 'nothing is picked through the borrowed camera');
  scope.vantageCaptureHeld = false;
  fromIndexLive('handleViewportSelectionClick', scope)(event('click'));
  assert.ok(calls.includes('object'), 'the same click picks once the picture is done');
  calls.length = 0;
  scope.polyEdit = {active: () => true};
  fromIndexLive('handleViewportPointerDown', scope)(event('pointerdown'));
  fromIndexLive('handleViewportSelectionClick', scope)(event('click'));
  fromIndexLive('handleViewportDoubleClick', scope)(event('dblclick'));
  assert.deepEqual(calls, [], 'in Edit Mode a click picks components, never objects');
});

test('a picture waits for a touch gesture already moving the view', () => {
  const scope = {authoringBusy: false, scenePlacementTools: {edits: {state: () => ({active: null, replaying: false})}},
    sceneNavigation: {state: () => ({gesture: null})}, transformGizmoDragging: false, transformControls: {dragging: false}, splatCorrectionMode: null,
    greenroomPreviewIsActive: () => false, window: {kaminosSelection: {boxing: () => false}}, controls: {state: -1}};
  const busy = fromIndexLive('vantageBusy', scope);
  assert.equal(busy(), null);
  scope.controls.state = 3;
  assert.equal(busy(), 'A touch gesture is moving the view', 'a touch begun in the operator view must not move the borrowed camera');
});

test('tool framing buttons wait while a picture holds the viewport', () => {
  for (const name of ['frameForgeHostCamera']) {
    const writes = [];
    const vector = label => ({set: (...value) => writes.push([label, value]), copy: () => writes.push([label]), fromArray: () => writes.push([label])});
    const scope = {vantageCaptureHeld: true, camera: {position: vector('position'), up: vector('up'), lookAt: () => writes.push(['lookAt'])},
      controls: {target: vector('target'), update() {}}};
    fromIndexLive(name, scope)();
    assert.deepEqual(writes, [], `${name} leaves the borrowed camera alone`);
    scope.vantageCaptureHeld = false;
    fromIndexLive(name, scope)();
    assert.ok(writes.length > 0, `${name} frames once the picture is done`);
  }
});

test('the volume camera button waits while a picture holds the viewport', () => {
  const camera = new PerspectiveCamera(), controls = {target: new Vector3(), update() {}}, info = {textContent: ''};
  camera.position.set(9, 9, 9);
  publishStage({camera, controls});
  const page = {window: globalThis.window, document: globalThis.document};
  Object.assign(globalThis, {window: {}, document: {getElementById: id => (id === 'info-bar' ? info : null)}});
  try {
    setVantageCaptureHeld(true);
    frameVolumeCamera();
    assert.deepEqual([camera.position.toArray(), controls.target.toArray()], [[9, 9, 9], [0, 0, 0]], 'the borrowed camera stays where it is');
    assert.equal(info.textContent, 'The agent sub is taking a picture');
    setVantageCaptureHeld(false);
    frameVolumeCamera();
    assert.deepEqual([camera.position.toArray(), controls.target.toArray()],
      [[...DEFAULT_VOLUME_CAMERA_FRAME.position], [...DEFAULT_VOLUME_CAMERA_FRAME.target]], 'the button frames the volume once the picture is done');
  } finally { Object.assign(globalThis, page); setVantageCaptureHeld(false); }
});

test('the sketch carries the matrices the operator viewport renders with', async () => {
  const {state, pilot} = await launched();
  const optics = opticsOf({position: [0, 1, 6], target: [0, 1, 0], up: [0, 1, 0], fov: 30, near: 0.1, far: 1000});
  optics.projection[8] = 0.2;
  state.optics = optics;
  const sketch = await pilot.run('sketch', {});
  assert.deepEqual(sketch.operator.optics, optics, 'a frame zoom or offset lives in the projection, so the sketch must carry it');
});

test('a default picture of a very large scene still returns its picture and map', async () => {
  const {state, pilot} = await launched();
  state.objects = Array.from({length: 20000}, (_, i) => ({id: `box-${i}`, label: `Box ${i}`, type: 'procedural-mesh',
    bounds: {min: [i % 100, 0, Math.floor(i / 100)], max: [i % 100 + 1, 1, Math.floor(i / 100) + 1]}}));
  const shot = await pilot.run('snap', {});
  assert.deepEqual(shot.images.map(image => image.name), ['snap', 'map']);
});

// installAgentVantage over a fake page: the panel map refresh runs on a timer.
function installedPage({subs = [], drawnAt = null, water = false, glance = null, proxies = null} = {}) {
  const intervals = [], painted = [], classes = [];
  const element = tag => {
    const node = new FakeElement(tag), parts = {};
    node.querySelector = selector => (parts[selector] ??= element(selector === 'canvas' ? 'canvas' : 'span'));
    node.classList = {add: name => classes.push(name), remove() {}};
    node.toDataURL = () => 'data:image/png;base64,';
    node.getContext = () => new Proxy({}, {get: (_, key) => (key === 'measureText' ? () => ({width: 0}) : () => {
      if (key === 'drawImage') painted.push(node);
    }), set: () => true});
    return node;
  };
  const document = {visibilityState: 'visible', head: {append() {}}, getElementById: () => null, createElement: element};
  const window = {setInterval: (fn, ms) => intervals.push({fn, ms, cleared: false}) - 1, clearInterval: id => { if (intervals[id]) intervals[id].cleared = true; },
    crypto: {randomUUID: () => 'test'}, ImageData: class { constructor(data, width, height) { Object.assign(this, {data, width, height}); } }};
  let bounds = 0, projection = opticsOf({position: [0, 1, 6], target: [0, 1, 0], up: [0, 1, 0], fov: 50, near: 0.1, far: 1000});
  const entries = Array.from({length: 3}, (_, i) => {
    const object = new THREE.Group(), update = object.updateWorldMatrix.bind(object);
    object.updateWorldMatrix = (...args) => { bounds++; return update(...args); };
    object.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)));
    object.position.x = i * 2;
    return {id: `box-${i}`, label: `Box ${i}`, type: 'procedural-mesh', object};
  });
  let records = copy(subs);
  const idPass = fakeIdPass(() => entries, {drawnAt});
  const viewport = element('div'), hostCanvas = element('canvas');
  hostCanvas.width = 1600; hostCanvas.height = 1200;   // the drawing buffer at a device pixel ratio of 2
  const vantage = installAgentVantage({THREE, document, window, edits: {state: () => ({active: null, replaying: false})},
    cameras: {read: () => ({settings: {activeId: null, aspect: [16, 9]}, cameras: copy(records)}), state: () => ({mode: 'user', activeId: null})},
    entries: () => entries, selection: () => [], readView: () => ({position: [0, 1, 6], target: [0, 1, 0], up: [0, 1, 0], fov: 50, near: 0.1, far: 1000}),
    writeView() {}, viewport, hostCanvas, busy: () => null, hold: () => () => {},
    cameraMatrices: () => projection, suspendEditorDrawing: () => () => {}, redraw() {}, frameState: () => ({layers: {}}), link: false,
    idPass, glance, water: () => water, ...(proxies ? {proxies} : {})});
  const refresh = intervals.find(item => item.ms === 400).fn;
  return {vantage, refresh, painted, entries, idPass, intervals, classes, map: viewport.children[0].querySelector('canvas'), live: viewport.children[0].querySelector('.vantage-live'), picture: viewport.children[0].querySelector('img'), title: viewport.children[0].querySelector('.vantage-title'),
    get bounds() { return bounds; }, set bounds(value) { bounds = value; },
    set records(value) { records = copy(value); }, set projection(value) { projection = value; }};
}
const BEBOP = {id: 'vantage-bebop', label: 'Bebop', type: 'camera', source: 'kaminos:camera',
  transform: {position: [0, 1, 4], rotation: [0, 0, 0], scale: [1, 1, 1]},
  camera: {projection: 'perspective', lens: 24, sensorWidth: 36, near: 0.05, far: 1000}};

test('the panel map measures nothing while there is no sub, and clears when the last one goes', () => {
  const page = installedPage();
  page.bounds = 0;
  page.refresh(); page.refresh();
  assert.equal(page.bounds, 0, 'no sub, so no object bounds are computed');
  page.records = [BEBOP];
  page.refresh();
  assert.ok(page.bounds > 0, 'with a sub the map is built');
  assert.equal(page.map.hidden, false);
  page.records = [];
  page.bounds = 0;
  page.refresh();
  assert.equal(page.bounds, 0, 'removing the last sub clears the map without measuring the scene');
  assert.equal(page.map.hidden, true);
});

test('a change to the operator projection alone repaints the panel map', () => {
  const page = installedPage({subs: [BEBOP]});
  page.refresh();
  const before = page.painted.length;
  page.refresh();
  assert.equal(page.painted.length, before, 'nothing changed, nothing repainted');
  const zoomed = opticsOf({position: [0, 1, 6], target: [0, 1, 0], up: [0, 1, 0], fov: 50, near: 0.1, far: 1000});
  zoomed.projection[0] *= 1.4; zoomed.projection[5] *= 1.4;
  page.projection = zoomed;
  page.refresh();
  assert.equal(page.painted.length, before + 1, 'a frame zoom changes what the operator sees, so the map follows');
});

// --- gestures spanning a picture -------------------------------------------

// The page's OrbitControls (three 0.171.0, as pinned) on a fake canvas, with
// events delivered in DOM order: the window capture listener first, then the
// canvas unless the window stopped them.
async function orbitFixture() {
  const {OrbitControls} = await import('three/examples/jsm/controls/OrbitControls.js');
  const NPM = await import('three');
  const root = new FakeElement(), canvas = new FakeElement('canvas'), window = new FakeElement(), viewportEl = new FakeElement();
  Object.assign(canvas, {ownerDocument: root, getRootNode: () => root, clientWidth: 800, clientHeight: 600, closest: () => null});
  viewportEl.contains = node => node === canvas;
  const controls = new OrbitControls(new NPM.PerspectiveCamera(50, 4 / 3, 0.1, 1000), canvas);
  controls.mouseButtons = {LEFT: null, MIDDLE: null, RIGHT: null};
  controls.touches = {ONE: NPM.TOUCH.ROTATE, TWO: NPM.TOUCH.DOLLY_PAN};
  const deliver = (type, values) => {
    const make = () => { const event = new Event(type, {cancelable: true}); Object.defineProperty(event, 'target', {value: canvas}); Object.assign(event, values); return event; };
    const first = make();
    window.dispatchEvent(first);
    if (!first.cancelBubble) canvas.dispatchEvent(make());
  };
  const touch = (type, id, x = 400) => deliver(type, {pointerId: id, pointerType: 'touch', button: 0, clientX: x, clientY: 300, pageX: x, pageY: 300});
  const button = {disabled: false};
  const hold = pageHold({viewportEl, window, document: {getElementById: id => (id === 'composition-capture' ? button : null)}});
  const busy = fromIndexLive('vantageBusy', {authoringBusy: false, scenePlacementTools: {edits: {state: () => ({active: null, replaying: false})}},
    sceneNavigation: {state: () => ({gesture: null})}, transformGizmoDragging: false, transformControls: {dragging: false}, splatCorrectionMode: null,
    greenroomPreviewIsActive: () => false, window: {kaminosSelection: {boxing: () => false}}, controls});
  return {controls, deliver, touch, hold, busy};
}

test('a gesture that began before a picture still ends, so navigation is whole afterwards', async () => {
  const left = await orbitFixture();
  left.deliver('pointerdown', {pointerId: 1, pointerType: 'mouse', button: 0, clientX: 400, clientY: 300});
  assert.equal(left.busy(), null, 'a plain left press does not move the view');
  let release = left.hold();
  left.deliver('pointerup', {pointerId: 1, pointerType: 'mouse', button: 0, clientX: 400, clientY: 300});
  release();
  assert.deepEqual(left.controls._pointers, [], 'the press ended even though it ended during the picture');
  left.touch('pointerdown', 2);
  assert.equal(left.controls.state, 3, 'the next touch rotates as usual');

  const three = await orbitFixture();
  three.touch('pointerdown', 41, 400);
  three.touch('pointerdown', 42, 420);
  assert.equal(three.busy(), 'A touch gesture is moving the view');
  three.touch('pointerdown', 43, 440);
  release = three.hold();
  for (const id of [41, 42, 43]) three.touch('pointerup', id);
  release();
  assert.deepEqual(three.controls._pointers, [], 'every touch lifted during the picture is let go');
  three.touch('pointerdown', 44);
  assert.equal(three.controls.state, 3);
});

test('the lighting probe never picks through the sub panel or a borrowed camera', async () => {
  const {mountLightingDebugView} = await import('../src/scene-light-debug-view.mjs');
  const document = new FakeElement(), elements = new Map();
  document.getElementById = id => {
    if (!elements.has(id)) elements.set(id, Object.assign(new FakeElement(), {id, checked: false, value: '', textContent: '', replaceChildren() {}}));
    return elements.get(id);
  };
  document.createElement = tag => Object.assign(new FakeElement(tag), {replaceChildren() {}, getContext: () => new Proxy({}, {get: () => () => {}, set: () => true})});
  const viewport = new FakeElement();
  viewport.contains = node => node?.inViewport === true;
  const camera = new PerspectiveCamera(50, 4 / 3, 0.1, 1000); camera.position.z = 5; camera.updateMatrixWorld(true);
  const renderer = {domElement: {parentElement: viewport, width: 800, height: 600, getBoundingClientRect: () => ({left: 0, top: 0, width: 800, height: 600})}};
  let held = true;
  // The probe warns before unload through the global object, which Node lacks.
  globalThis.addEventListener ??= () => {};
  globalThis.location ??= {href: 'http://127.0.0.1/index.html'};
  mountLightingDebugView({document, renderer, camera, held: () => held, drawFrame() {}, beginSceneInspection: () => () => {},
    getLighting: () => ({inspectSurface: async () => ({}), inspectionMeshes: () => [], debugState: () => ({})}),
    getPrototype: () => ({debugState: () => ({}), setCapturePaused() {}})});
  document.getElementById('rendering-light-debug-pick').onclick();
  const status = () => document.getElementById('rendering-light-debug-status').textContent;
  const armedText = status();
  const press = target => {
    const event = new Event('pointerdown', {cancelable: true});
    Object.defineProperty(event, 'target', {value: target});
    Object.assign(event, {clientX: 400, clientY: 300});
    document.dispatchEvent(event);
  };
  const scene = {inViewport: true, closest: () => null};
  const panel = {inViewport: true, closest: selector => (selector.includes('[data-vantage-ignore]') ? {} : null)};
  held = false;
  press(panel);
  assert.equal(status(), armedText, 'a click on the sub panel is not a surface');
  held = true;
  press(scene);
  assert.equal(status(), armedText, 'during a picture the probe waits rather than read the borrowed camera');
  held = false;
  press(scene);
  assert.notEqual(status(), armedText, 'afterwards the same click inspects');
  await new Promise(resolve => setTimeout(resolve, 20)); // let the inspection settle inside the test
});

// --- pick -------------------------------------------------------------------

const closeTo = (actual, expected, message, epsilon = 1e-6) => {
  assert.equal(actual?.length, expected.length, message);
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) <= epsilon, `${message}: [${i}] ${value} != ${expected[i]}`));
};
// Where a world point lands in a picture taken from `view`, as fractions from the top left.
function pictureFraction(view, aspect, point) {
  const camera = new PerspectiveCamera(view.fov, aspect, view.near, view.far);
  camera.position.fromArray(view.position); camera.up.fromArray(view.up); camera.lookAt(new Vector3(...view.target));
  camera.updateMatrixWorld(true); camera.updateProjectionMatrix();
  const ndc = new Vector3(...point).project(camera);
  return [(ndc.x + 1) / 2, (1 - ndc.y) / 2];
}
const OPERATOR = {position: [0, 1, 6], target: [0, 1, 0], up: [0, 1, 0], fov: 50, near: 0.1, far: 1000};
const shownChain = object => { for (let node = object; node; node = node.parent) if (!node.visible) return false; return true; };

// Stands in for the renderer's ID pass in Node. Each pixel asked about shows
// the nearest visible mesh a ray through its centre meets, unless the test
// says the renderer drew something else there, as it does for a cut-out or a
// vertex shader. Numbers last for the page, as the real pass's do.
function fakeIdPass(entries, {drawnAt = null} = {}) {
  const numbers = new Map(), objects = [], calls = [], caster = new THREE.Raycaster();
  const numberOf = object => { if (!numbers.has(object)) { objects.push(object); numbers.set(object, objects.length); } return numbers.get(object); };
  return {
    calls,
    draw({optics, width, height, hide = [], region = [0, 0, width, height], depth = false, withoutLayers = []}) {
      calls.push({optics, width, height, hide, region, depth, withoutLayers});
      const [x0, y0, w, h] = region, ids = new Uint16Array(w * h), instances = new Uint16Array(w * h), depths = new Float32Array(w * h), drawn = new Set();
      const view = new THREE.Matrix4().fromArray(optics.viewInverse);
      const shown = entries().filter(entry => !hide.includes(entry.id)).map(entry => entry.object);
      for (const object of shown) object.updateWorldMatrix(true, true);   // as rendering the scene does
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const at = [(x0 + x + 0.5) / width, (y0 + y + 0.5) / height], ray = rayThrough(optics, at);
          let hit = drawnAt?.(at);
          if (hit === undefined) {
            caster.set(new Vector3(...ray.origin), new Vector3(...ray.direction));
            hit = caster.intersectObjects(shown, true).find(item => item.object.isMesh && shownChain(item.object)) ?? null;
          }
          if (!hit) continue;
          ids[y * w + x] = numberOf(hit.object); instances[y * w + x] = hit.instanceId ?? 0; drawn.add(hit.object);
          depths[y * w + x] = hit.depth ?? (hit.point ? -hit.point.clone().applyMatrix4(view).z : 0);
        }
      }
      return {drawn: [...drawn].map(object => ({n: numberOf(object), object})),
        ready: Promise.resolve({width: w, height: h, objects: ids, instances, ...(depth ? {depths} : {})})};
    },
  };
}

test('pick from the operator view names what the renderer drew there, the point on it and its surface', async () => {
  const page = installedPage();
  // Box 1 is a unit box centred at (2, 0, 0); its front face is at z = 0.5.
  const picked = await page.vantage.run('pick', {from: 'operator', at: pictureFraction(OPERATOR, 1600 / 900, [2, 0.1, 0.5])});
  assert.equal(picked.kind, 'pick');
  assert.equal(picked.from, 'operator');
  assert.equal(picked.referent, 'rendered', 'a live pick asks the renderer what it draws now');
  assert.equal(picked.hit?.id, 'box-1');
  assert.equal(picked.hit.authority, 'exact');
  // The pick names the pixel `at` falls in, through that pixel's centre: within half a pixel of the asked point.
  closeTo(picked.hit.point, [2, 0.1, 0.5], 'world point', 5e-3);
  closeTo(picked.hit.local, [0, 0.1, 0.5], 'the same point in the object\'s own frame', 5e-3);
  closeTo(picked.ray.direction, rayThrough(opticsOf(OPERATOR), picked.pixelCentre).direction, 'the ray through the pixel centre');
  assert.equal(picked.hit.pointBasis, 'depth', 'the point is where the renderer drew it');
  assert.equal(picked.hit.surfaceBasis, 'recast-agrees');
  closeTo(picked.hit.normal, [0, 0, 1], 'the surface faces the camera');
  assert.deepEqual(picked.hit.surface.path, [0], 'the mesh is the first child of the object');
  assert.ok(Number.isInteger(picked.hit.surface.face));
  const call = page.idPass.calls.at(-1);
  assert.deepEqual(call.region.slice(2), [1, 1], 'a live pick reads back only its own pixel');
  assert.deepEqual(call.optics.projection, opticsOf(OPERATOR).projection, 'drawn with the matrices the operator viewport renders with');
  const past = await page.vantage.run('pick', {from: 'operator', at: [0.5, 0.02]});
  assert.equal(past.hit, null, 'a ray past every object hits nothing');
  assert.deepEqual(past.drawn, {kind: 'nothing'});
});

test('a live pick names what the renderer drew at the point, not what a ray meets first', async () => {
  // A cut-out or a vertex shader can leave the nearest triangle undrawn: the renderer drew box 2 behind it.
  const page = installedPage({drawnAt: () => ({object: page.entries[2].object.children[0]})});
  const picked = await page.vantage.run('pick', {from: 'operator', at: pictureFraction(OPERATOR, 1600 / 900, [2, 0.1, 0.5])});
  assert.equal(picked.hit?.id, 'box-2', 'the renderer\'s answer, though a ray meets box 1 first');
  assert.equal(picked.hit.point, null, 'the ray never meets box 2, so there is no point to claim on it');
  assert.equal(picked.hit.pointBasis, 'missed');
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(10, 10)); ground.name = 'ground';
  const onGround = installedPage({drawnAt: () => ({object: ground})});
  const floor = await onGround.vantage.run('pick', {from: 'operator', at: [0.5, 0.9]});
  assert.equal(floor.hit, null);
  assert.deepEqual(floor.drawn, {kind: 'not-a-scene-object', name: 'ground', type: 'Mesh'}, 'drawn, but not by a scene object');
});

test('pick from the sub draws the sub view, and a picture camera without its map is today\'s scene', async () => {
  const page = installedPage({subs: [BEBOP]});
  const subView = cameraViewFromRecord(BEBOP, 800 / 600, 3);
  const fromSub = await page.vantage.run('pick', {at: pictureFraction(subView, 800 / 600, [0, 0.1, 0.5])});
  assert.equal(fromSub.from, 'vantage-bebop');
  assert.equal(fromSub.hit?.id, 'box-0');
  closeTo(fromSub.hit.local, [0, 0.1, 0.5], 'box 0 sits at the origin', 5e-3);
  assert.deepEqual(page.idPass.calls.at(-1).hide, ['vantage-bebop'], 'the sub is not drawn into its own pick');
  const view = {position: [4, 1, 5], target: [4, 0, 0], up: [0, 1, 0], fov: 40, near: 0.1, far: 1000};
  const camera = new PerspectiveCamera(view.fov, 16 / 9, view.near, view.far);
  camera.position.fromArray(view.position); camera.lookAt(new Vector3(...view.target)); camera.updateMatrixWorld(true); camera.updateProjectionMatrix();
  const optics = {projection: camera.projectionMatrix.toArray(), viewInverse: camera.matrixWorldInverse.toArray()};
  const fromCamera = await page.vantage.run('pick', {optics, at: pictureFraction(view, 16 / 9, [4, -0.2, 0.5])});
  assert.equal(fromCamera.from, 'camera', 'without the picture\'s map this is today\'s scene, and says so');
  assert.equal(fromCamera.referent, 'rendered');
  assert.equal(fromCamera.hit?.id, 'box-2');
});

test('while the operator looks through the sub, a sub pick draws the framed view they see', async () => {
  const framed = opticsOf({position: [0, 1, 6], target: [0, 1, 0], up: [0, 1, 0], fov: 30, near: 0.1, far: 1000});
  framed.projection[8] = 0.3;   // a camera-frame offset lives in the projection
  const app = await launched();
  app.state.settings.activeId = 'vantage-bebop'; app.state.mode = 'camera'; app.state.optics = framed;
  let drawnWith = null;
  app.host.drawIds = options => { drawnWith = options.optics; return {rows: [], context: {clouds: [], fields: [], water: false}, ready: Promise.resolve({width: 1, height: 1, objects: Uint16Array.of(0), instances: Uint16Array.of(0)})}; };
  const result = await createVantagePilot(app.host).run('pick', {at: [0.5, 0.5]});
  closeTo(result.ray.direction, rayThrough(framed, result.pixelCentre).direction, 'the framed ray, not the nominal one');
  closeTo(result.pixelCentre, [0.5 + 0.5 / 1600, 0.5 + 0.5 / 900], 'through the centre of the pixel the point falls in');
  assert.deepEqual(drawnWith.projection, framed.projection, 'the pick map is drawn through the same frame');
});

test('a pick from the operator view waits while a picture has borrowed the camera', async () => {
  const {state, pilot} = await launched();
  let during = null;
  state.duringFrames = () => {
    if (during === null) during = pilot.run('pick', {from: 'operator', at: [0.5, 0.5]}).then(() => 'picked', error => error.phase);
  };
  await pilot.run('snap', {map: false});
  assert.equal(await during, 'busy', 'mid-picture the viewport camera is the sub\'s, not the operator\'s');
});

test('a page reader can ask whether a picture holds the camera, and wait for it to finish', async () => {
  const {state, pilot} = await launched();
  assert.equal(pilot.isCapturing(), false);
  await pilot.idle();
  let seen = null, waited = null;
  state.duringFrames = () => {
    if (seen !== null) return;
    seen = pilot.isCapturing();
    waited = pilot.idle().then(() => pilot.isCapturing());
  };
  await pilot.run('snap', {map: false});
  assert.equal(seen, true, 'mid-picture the page reports the hold');
  assert.equal(await waited, false, 'idle settles once the picture is done');
});

// --- pick maps: what a picture drew ---------------------------------------------

test('every picture carries a pick map drawn with the matrices it was composed with', async () => {
  const {state, pilot} = await launched();
  const shot = await pilot.run('snap', {map: false});
  assert.equal(state.idPasses.length, 1);
  assert.deepEqual(state.idPasses[0].optics, shot.optics, 'the map uses the camera the picture recorded');
  assert.deepEqual(state.idPasses[0].view, state.writes[0], 'and is drawn while the sub view is still borrowed');
  assert.deepEqual([state.idPasses[0].width, state.idPasses[0].height], [shot.image.width, shot.image.height], 'one map pixel per picture pixel');
  assert.deepEqual(state.idPasses[0].hide, ['vantage-bebop'], 'the sub is not in its own map');
  assert.equal(shot.pickMap.schema, core.PICK_MAP_SCHEMA);
  assert.deepEqual(shot.pickMap.objects.map(row => row.id), ['centre', 'side'], 'only what the map shows is kept');
  assert.equal(core.pickRunAt(shot.pickMap, [0.5, 0]).n, 2, 'the top row shows the side box');
  assert.equal(core.pickRunAt(shot.pickMap, [0.5, 0.5]).n, 1);
  assert.equal(shot.scenePose, undefined, 'a picture no longer records objects for rebuilding it later');
  const burst = await pilot.run('burst', {count: 2, map: false});
  assert.equal(state.idPasses.length, 3, 'a burst draws a map for every frame');
  for (const frame of burst.frames) assert.equal(frame.pickMap?.schema, core.PICK_MAP_SCHEMA);
  const peek = await pilot.run('peek', {map: false});
  assert.equal(peek.pickMap?.schema, core.PICK_MAP_SCHEMA, 'the operator\'s own view too');
});

test('a picture whose pick map cannot be drawn is still returned, and says why', async () => {
  const {state, pilot} = await launched();
  state.idPassThrows = 'no GPU';
  const shot = await pilot.run('snap', {map: false});
  assert.equal(shot.pickMap, null);
  assert.match(shot.pickMapError, /no GPU/);
  assert.equal(shot.images.length, 1, 'the picture itself is kept');
});

// What a kept picture's map says about box 1, as the page wrote it down when the map was drawn.
function picturedRow(page, index = 1) {
  const entry = page.entries[index], mesh = entry.object.children[0];
  entry.object.updateWorldMatrix(true, true);
  return {n: 7, instance: 0, id: entry.id, label: entry.label, type: entry.type, path: [0], mesh: null,
    matrixWorld: mesh.matrixWorld.toArray(), root: entry.object.matrixWorld.toArray(), geometry: vantage.geometryIdentity?.(mesh, page.vantage.pageId) ?? null};
}
const PICTURE_VIEW = {position: [2, 1, 6], target: [2, 0, 0], up: [0, 1, 0], fov: 40, near: 0.1, far: 1000};
// The view depth a picture keeps for a world point: its distance along the camera's viewing axis.
const viewDepth = (optics, point) => -new Vector3(...point).applyMatrix4(new THREE.Matrix4().fromArray(optics.viewInverse)).z;
function pictureOptics(view = PICTURE_VIEW) {
  const camera = new PerspectiveCamera(view.fov, 16 / 9, view.near, view.far);
  camera.position.fromArray(view.position); camera.lookAt(new Vector3(...view.target)); camera.updateMatrixWorld(true); camera.updateProjectionMatrix();
  return {projection: camera.projectionMatrix.toArray(), viewInverse: camera.matrixWorldInverse.toArray()};
}

test('a pick on a kept picture names what its map shows there, whatever the scene has done since', async () => {
  const page = installedPage(), optics = pictureOptics(), at = pictureFraction(PICTURE_VIEW, 16 / 9, [2, 0.1, 0.5]);
  const pictured = picturedRow(page), box = page.entries[1], mesh = box.object.children[0];
  // The review's cases: hidden, emptied, deformed, moved. None of them changes what the picture drew.
  mesh.material.visible = false;
  mesh.geometry.setDrawRange(0, 0);
  box.object.position.x += 3;
  const later = await page.vantage.run('pick', {optics, at, pictured});
  assert.equal(later.from, 'picture');
  assert.equal(later.referent, 'pictured');
  assert.equal(later.hit?.id, 'box-1', 'what the picture drew at that pixel');
  assert.equal(later.hit.authority, 'exact', 'the map is the renderer\'s own record; nothing is rebuilt');
  assert.equal(later.hit.now, 'present');
  assert.equal(page.idPass.calls.length, 0, 'a picture pick draws nothing new');
  mesh.geometry.setDrawRange(0, Infinity);
  const placed = await page.vantage.run('pick', {optics, at, pictured});
  closeTo(placed.hit.local, [0, 0.1, 0.5], 'the point is cast on the mesh where the picture drew it');
  assert.equal(placed.hit.pointBasis, 'recast');
  assert.equal(placed.hit.geometry.status, 'same');
  page.entries.splice(1, 1);
  const gone = await page.vantage.run('pick', {optics, at, pictured});
  assert.equal(gone.hit?.id, 'box-1', 'an object the picture drew is still named after it is gone');
  assert.equal(gone.hit.now, 'missing');
  assert.equal(gone.hit.point, null);
});

test('the point on a pictured mesh says how its geometry compares with the picture', async () => {
  const page = installedPage(), optics = pictureOptics(), at = pictureFraction(PICTURE_VIEW, 16 / 9, [2, 0.1, 0.5]);
  const status = async pictured => (await page.vantage.run('pick', {optics, at, pictured})).hit.geometry.status;
  const mesh = page.entries[1].object.children[0];
  let pictured = picturedRow(page);
  mesh.geometry.attributes.position.needsUpdate = true;
  assert.equal(await status(pictured), 'edited');
  pictured = picturedRow(page);
  mesh.geometry = new THREE.BoxGeometry(1, 1, 1);
  assert.equal(await status(pictured), 'replaced', 'another geometry object in the same page session, even with the same counts');
  // An interleaved position attribute keeps its edit count on the shared buffer. With 2,000
  // vertices the content sample reads every third one, so an edit to vertex 1 is seen by count alone.
  const interleaved = new THREE.InterleavedBuffer(new Float32Array(2000 * 6), 6);
  const position = new THREE.InterleavedBufferAttribute(interleaved, 3, 0);
  mesh.geometry = new THREE.BufferGeometry().setAttribute('position', position);
  pictured = picturedRow(page);
  position.setY(1, 0.25); interleaved.needsUpdate = true;
  assert.equal(await status(pictured), 'edited', 'an edit to an interleaved buffer is an edit');
});

test('a sampled fingerprint reads every component of the vertices it samples', () => {
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(1800), 3));
  const mesh = new THREE.Mesh(geometry), before = vantage.geometryIdentity(mesh, null);
  geometry.attributes.position.setY(3, 2.5);
  assert.notEqual(vantage.geometryIdentity(mesh, null).sample, before.sample, 'a Y edit changes the sample after a reload');
});

test('a pictured instance is cast where the picture drew it, and an instance edit is an edit', async () => {
  const page = installedPage(), optics = pictureOptics(), at = pictureFraction(PICTURE_VIEW, 16 / 9, [2, 0.1, 0.5]);
  const rocks = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 96);
  for (let i = 0; i < 96; i++) rocks.setMatrixAt(i, new THREE.Matrix4().makeTranslation(50, 0, -i));
  rocks.setMatrixAt(1, new THREE.Matrix4().makeTranslation(2, 0, 0));
  const group = new THREE.Group(); group.add(rocks);
  page.entries.push({id: 'rocks', label: 'Rocks', type: 'glb', object: group});
  group.updateWorldMatrix(true, true);
  const instanceMatrix = new THREE.Matrix4(); rocks.getMatrixAt(1, instanceMatrix);
  const pictured = {n: 9, instance: 1, id: 'rocks', label: 'Rocks', type: 'glb', path: [0], mesh: null, matrixWorld: rocks.matrixWorld.toArray(),
    root: group.matrixWorld.toArray(), instanceMatrix: instanceMatrix.toArray(), geometry: vantage.geometryIdentity?.(rocks, page.vantage.pageId) ?? null};
  rocks.setMatrixAt(1, new THREE.Matrix4().makeTranslation(5, 0, 5)); rocks.instanceMatrix.needsUpdate = true;
  const picked = await page.vantage.run('pick', {optics, at, pictured});
  assert.equal(picked.hit?.id, 'rocks');
  assert.equal(picked.hit.surface.instance, 1);
  closeTo(picked.hit.point, [2, 0.1, 0.5], 'cast on instance 1 where the picture drew it');
  assert.equal(picked.hit.geometry.status, 'edited', 'the instance edit is noticed');
});

test('a pictured normal is the one the picture drew, and nothing in the scene is moved to cast it', async () => {
  const page = installedPage(), optics = pictureOptics(), at = pictureFraction(PICTURE_VIEW, 16 / 9, [2, 0.1, 0.5]);
  const pictured = picturedRow(page), box = page.entries[1];
  box.object.rotation.y = Math.PI / 4; box.object.updateWorldMatrix(true, true);   // today a ray meets a corner face
  box.object.children[0].matrixWorldAutoUpdate = false;
  const before = box.object.children[0].matrixWorld.toArray();
  const picked = await page.vantage.run('pick', {optics, at, pictured});
  closeTo(picked.hit.normal, [0, 0, 1], 'the normal of the surface the picture drew', 1e-9);
  assert.deepEqual(box.object.children[0].matrixWorld.toArray(), before, 'the live mesh keeps its own matrix');
});

test('a pick says when something drawn outside the pick map lies in front of what it names', async () => {
  const page = installedPage(), optics = pictureOptics(), at = pictureFraction(PICTURE_VIEW, 16 / 9, [2, 0.1, 0.5]);
  const pictured = {...picturedRow(page), depth: viewDepth(optics, [2, 0.1, 0.5])};
  const scene = {clouds: [{id: 'plume', label: 'Plume', type: 'splat', bounds: {min: [1, -1, 1], max: [3, 1, 2]}}],
    fields: [{id: 'flame-field', label: 'Fire & smoke', type: 'simulation-domain', bounds: {min: [1, -1, 0.8], max: [3, 1, 3]}},
      {id: 'far-field', label: 'Far field', type: 'simulation-domain', bounds: {min: [1, -5, -9], max: [3, 5, -8]}}],
    water: false};
  const picked = await page.vantage.run('pick', {optics, at, pictured, scene});
  assert.deepEqual(picked.unresolved.map(item => item.id), ['flame-field', 'plume'], 'nearest first; the field behind what the picture drew is not in front');
  assert.equal(picked.hit.authority, 'approximate');
  assert.deepEqual(picked.fields.map(field => field.id), ['flame-field', 'far-field'], 'every field the ray crosses is still listed');
  const undated = await page.vantage.run('pick', {optics, at, pictured: picturedRow(page), scene});
  assert.deepEqual(undated.unresolved.map(item => item.id), ['flame-field', 'plume', 'far-field'], 'without depth, every field the ray crosses may cover the point');
  const wet = await page.vantage.run('pick', {optics, at, pictured, scene: {clouds: [], fields: [], water: true}});
  assert.deepEqual(wet.unresolved.map(item => item.id), ['local-water'], 'water drawn by the local water host is outside the map');
  assert.equal(wet.hit.authority, 'approximate');
  const live = installedPage({water: true});
  const now = await live.vantage.run('pick', {from: 'operator', at: pictureFraction(OPERATOR, 1600 / 900, [2, 0.1, 0.5])});
  assert.deepEqual(now.unresolved.map(item => item.id), ['local-water'], 'a live pick checks the same, as the scene is now');
});

test('the recast point stays inside the picture camera\'s clipping planes', async () => {
  const camera = new PerspectiveCamera(50, 1, 1, 20);
  camera.position.set(0, 0, 10); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(true); camera.updateProjectionMatrix();
  const optics = {projection: camera.projectionMatrix.toArray(), viewInverse: camera.matrixWorldInverse.toArray(), near: 1, coordinateSystem: camera.coordinateSystem};
  const page = installedPage(), box = page.entries[0];
  box.object.children[0].material.side = THREE.DoubleSide;   // seen from inside once the near plane cuts it
  box.object.position.set(0, 0, 9.4); box.object.updateWorldMatrix(true, true);   // its front face is before the near plane, its back face after
  const pictured = picturedRow(page, 0);
  const picked = await page.vantage.run('pick', {optics, at: [0.5, 0.5], pictured});
  assert.equal(picked.from, 'picture');
  closeTo(picked.hit.point, [0, 0, 8.9], 'the first surface inside the picture\'s depth range');
});

test('reversed WebGL depth clips the recast point at its own far plane', async () => {
  const camera = new PerspectiveCamera(50, 1, 1, 20);
  camera._reversedDepth = true;   // the renderer sets this; the getter is read-only
  camera.position.set(0, 0, 10); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(true); camera.updateProjectionMatrix();
  const optics = {projection: camera.projectionMatrix.toArray(), viewInverse: camera.matrixWorldInverse.toArray(), near: 1,
    coordinateSystem: camera.coordinateSystem, reversedDepth: true};
  const page = installedPage(), box = page.entries[0];
  box.object.position.set(0, 0, -15); box.object.updateWorldMatrix(true, true);
  const picked = await page.vantage.run('pick', {optics, at: [0.5, 0.5], pictured: picturedRow(page, 0)});
  assert.equal(picked.hit.point, null, 'beyond the far plane is not in the picture');
});

test('a pick map hides editor drawing and the named objects for its draw, and puts back exactly what it hid', () => {
  const scene = new THREE.Scene(), [helper, editorOnly, alreadyHidden, kiln, sub, gizmo, box, emitter] = Array.from({length: 8}, () => new THREE.Object3D());
  helper.userData.kaminosEditorHelper = true; editorOnly.userData.kaminosEditorOnly = true;
  alreadyHidden.userData.kaminosEditorHelper = true; alreadyHidden.visible = false;
  scene.add(helper, editorOnly, alreadyHidden, kiln, sub, gizmo, box, emitter);
  const sceneObjects = [{id: 'kiln', type: 'glb', object: kiln}, {id: 'vantage-bebop', type: 'camera', object: sub}, {id: 'flame', type: 'flame-emitter', object: emitter}];
  const hide = fromIndex('hideEditorObjectsForIdPass', {scene, sceneObjects, FLAME_EMITTER_TYPE: 'flame-emitter', LOCAL_LIQUID_EMITTER_TYPE: 'local-liquid-emitter',
    RIM_LIGHT_ID: 'rim-light', transformControls: {getHelper: () => gizmo}, selectionBoxes: new Map([['kiln', box]])});
  const restore = hide({hide: ['vantage-bebop']});
  assert.deepEqual([helper, editorOnly, sub, gizmo, box, emitter].map(object => object.visible), Array(6).fill(false), 'editor drawing, the gizmo, selection boxes, emitters and the named sub');
  assert.equal(kiln.visible, true, 'scene objects are drawn');
  restore();
  assert.deepEqual([helper, editorOnly, sub, gizmo, box, emitter, kiln].map(object => object.visible), Array(7).fill(true));
  assert.equal(alreadyHidden.visible, false, 'what was hidden before stays hidden');
});

test('a live pick draws its map at the size the viewport is drawn at, so its pixel is one the operator sees', async () => {
  const page = installedPage(), at = pictureFraction(OPERATOR, 1600 / 900, [2, 0.1, 0.5]);
  await page.vantage.run('pick', {from: 'operator', at});
  const call = page.idPass.calls.at(-1);
  assert.deepEqual([call.width, call.height], [1600, 1200], 'device pixels, not the 800x600 of the page layout');
  assert.deepEqual(call.region, [Math.floor(at[0] * 1600), Math.floor(at[1] * 1200), 1, 1]);
});

test('a drawing that is not a mesh is named, without a point', async () => {
  const page = installedPage({drawnAt: () => ({object: page.entries[1].object.children[1]})});
  page.entries[1].object.add(new THREE.Sprite(new THREE.SpriteMaterial()));
  const picked = await page.vantage.run('pick', {from: 'operator', at: [0.5, 0.5]});
  assert.equal(picked.hit?.id, 'box-1');
  assert.equal(picked.hit.now, 'present', 'the sprite is there; it is just not a mesh');
  assert.equal(picked.hit.point, null);
  assert.equal(picked.hit.pointBasis, 'not-a-mesh');
});

test('an instance number the pick map cannot hold is not guessed', async () => {
  // Past 65,536 instances the map's 16-bit instance number wraps, so instance 5 could be 5 + k x 65,536.
  const grass = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 70000);
  const page = installedPage({drawnAt: () => ({object: grass, instanceId: 5})});
  const group = new THREE.Group(); group.add(grass);
  page.entries.push({id: 'grass', label: 'Grass', type: 'glb', object: group});
  const picked = await page.vantage.run('pick', {from: 'operator', at: [0.5, 0.5]});
  assert.equal(picked.hit?.id, 'grass', 'the object is still the one the map names');
  assert.equal(picked.hit.surface.instance, null, 'the wrapped instance number is not reported');
  assert.equal(picked.hit.pointBasis, 'instance-unknown', 'and no instance is guessed for the point');
});

// --- depth ------------------------------------------------------------------------


test('an old picture\'s occlusion warnings come from its own depth, so editing the mesh cannot clear them', async () => {
  const camera = new PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.set(0, 0, 10); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(true); camera.updateProjectionMatrix();
  const optics = {projection: camera.projectionMatrix.toArray(), viewInverse: camera.matrixWorldInverse.toArray(), near: 0.1, far: 100};
  const page = installedPage(), mesh = page.entries[0].object.children[0];
  const scene = {clouds: [{id: 'mist', label: 'Mist', type: 'splat', bounds: {min: [-1, -1, 3], max: [1, 1, 4]}}], fields: [], water: false};
  const withDepth = {...picturedRow(page, 0), depth: 9.5}, withoutDepth = picturedRow(page, 0);
  const before = await page.vantage.run('pick', {optics, at: [0.5, 0.5], pictured: withDepth, scene});
  assert.deepEqual(before.unresolved.map(item => item.id), ['mist']);
  // The reviewer's case: today's surface moves toward the camera, past the recorded cloud.
  mesh.geometry.translate(0, 0, 7); mesh.geometry.attributes.position.needsUpdate = true;
  const after = await page.vantage.run('pick', {optics, at: [0.5, 0.5], pictured: withDepth, scene});
  assert.deepEqual(after.unresolved.map(item => item.id), ['mist'], 'the cloud stood in front of what the picture drew');
  assert.equal(after.hit.authority, 'approximate');
  closeTo(after.hit.point, [0, 0, 0.5], 'the point the picture drew, from its depth');
  assert.equal(after.hit.pointBasis, 'depth');
  assert.equal(after.hit.surfaceBasis, 'recast-differs', 'today\'s mesh no longer passes through that point');
  assert.equal(after.hit.normal, null);
  const without = await page.vantage.run('pick', {optics, at: [0.5, 0.5], pictured: withoutDepth, scene});
  assert.deepEqual(without.unresolved.map(item => item.id), ['mist'], 'without depth, every crossing stays a warning');
  assert.equal(without.hit.authority, 'approximate');
});

test('a picture pick gives the point the picture drew, even after the object moved or was removed', async () => {
  const page = installedPage(), optics = pictureOptics(), at = pictureFraction(PICTURE_VIEW, 16 / 9, [2, 0.1, 0.5]);
  const pictured = {...picturedRow(page), depth: viewDepth(optics, [2, 0.1, 0.5])}, box = page.entries[1];
  box.object.position.x += 3;
  const moved = await page.vantage.run('pick', {optics, at, pictured});
  closeTo(moved.hit.point, [2, 0.1, 0.5], 'where the picture drew it');
  closeTo(moved.hit.local, [0, 0.1, 0.5], 'in the object\'s own frame as it stood');
  assert.equal(moved.hit.pointBasis, 'depth');
  assert.equal(moved.hit.surfaceBasis, 'recast-agrees', 'the mesh placed where it was drawn still passes through that point');
  closeTo(moved.hit.normal, [0, 0, 1], 'so its face and normal are reported');
  page.entries.splice(1, 1);
  const gone = await page.vantage.run('pick', {optics, at, pictured});
  assert.equal(gone.hit.now, 'missing');
  closeTo(gone.hit.point, [2, 0.1, 0.5], 'a removed object keeps the point the picture drew');
});

test('a live pick takes its point from the depth the renderer drew', async () => {
  // A vertex shader drew box 2 where a ray meets nothing: the depth places the point.
  const page = installedPage({drawnAt: () => ({object: page.entries[2].object.children[0], depth: 5.25})});
  const picked = await page.vantage.run('pick', {from: 'operator', at: [0.5, 0.5]});
  assert.equal(picked.hit?.id, 'box-2');
  assert.equal(picked.hit.pointBasis, 'depth');
  assert.equal(picked.hit.surfaceBasis, 'recast-differs');
  closeTo([viewDepth(opticsOf(OPERATOR), picked.hit.point)], [5.25], 'at the depth the renderer drew');
  assert.equal(page.idPass.calls.at(-1).depth, true, 'a live pick reads its pixel\'s depth');
});

test('pictures keep depth with their pick map; a burst keeps it only when asked', async () => {
  const {state, pilot} = await launched();
  const shot = await pilot.run('snap', {map: false});
  assert.equal(state.idPasses.at(-1).depth, true);
  assert.equal(shot.pickMap.depth?.encoding, 'float32le-base64');
  const burst = await pilot.run('burst', {count: 2, map: false});
  assert.equal(state.idPasses.at(-1).depth, false, 'a burst is for motion, so its frames keep no depth unless asked');
  for (const frame of burst.frames) assert.equal(frame.pickMap.depth, undefined);
  const deep = await pilot.run('burst', {count: 2, map: false, depth: true});
  for (const frame of deep.frames) assert.equal(frame.pickMap.depth?.encoding, 'float32le-base64');
});

test('the ID pass draws a material with the ID outputs in place of its own, and with the picture camera\'s far plane', async () => {
  // The page imports TSL through its import map, which points at the same r185 build; under Node the TSL module's
  // bare 'three/webgpu' import would reach another three, so the test takes TSL from the build itself.
  const W = await import('../lib/three.webgpu.js'), TSL = W.TSL;
  const {createIdPass} = await import('../src/agent-vantage-ids.mjs');
  const ownOutputs = TSL.mrt({output: TSL.vec4(2 / 255, 0, 0, 0)});
  const material = new W.MeshStandardNodeMaterial(); material.mrtNode = ownOutputs;
  const mesh = new W.Mesh(new W.BoxGeometry(), material), scene = new W.Scene(); scene.add(mesh);
  let objectFunction = null, drawnWith = 'not drawn', camera = null;
  const renderer = {coordinateSystem: W.WebGPUCoordinateSystem, reversedDepthBuffer: false, autoClear: false,
    getRenderTarget: () => null, setRenderTarget() {}, getMRT: () => null, setMRT() {}, getClearColor: color => color, getClearAlpha: () => 1, setClearColor() {},
    getRenderObjectFunction: () => objectFunction, setRenderObjectFunction(fn) { objectFunction = fn; },
    renderObject(object, drawScene, drawCamera, geometry, drawnMaterial) { drawnWith = drawnMaterial.mrtNode; },
    render(drawScene, drawCamera) { camera = drawCamera; objectFunction(mesh, drawScene, drawCamera, mesh.geometry, mesh.material, null, null, null, null); },
    async readRenderTargetPixelsAsync(target, x, y, w, h, index = 0) {
      const rows = Math.ceil(w * 4 / 256) * 256 * (h - 1);
      return index ? new Float32Array(rows / 4 + w) : new Uint8Array(rows + w * 4);
    }};
  const source = new W.PerspectiveCamera(50, 1, 0.1, 1000);
  source.coordinateSystem = W.WebGPUCoordinateSystem; source.position.set(0, 0, 5); source.updateMatrixWorld(true); source.updateProjectionMatrix();
  const optics = {projection: source.projectionMatrix.toArray(), viewInverse: source.matrixWorldInverse.toArray(), near: 0.1, far: 1000, coordinateSystem: W.WebGPUCoordinateSystem};
  const drawing = createIdPass({THREE: W, TSL, renderer, scene}).draw({optics, width: 4, height: 4, depth: true});
  assert.ok(drawnWith && drawnWith !== ownOutputs && drawnWith.outputNodes.distance, 'its own outputs would replace the object number, so the ID draw gives it the ID outputs, which still run its own');
  assert.equal(material.mrtNode, ownOutputs, 'and gives them back');
  assert.equal(drawing.drawn[0].custom, undefined, 'its coverage is still its own shader\'s');
  assert.equal(camera.far, 1000, 'shaders that read the camera see the picture camera\'s far plane');
  const ids = await drawing.ready;
  assert.equal(ids.depths?.length, 16, 'and the depth is read back with the numbers');
});

// --- follow-ups: material discards and surface agreement --------------------------------

// Compiles the fragment shader the ID pass would draw each object with, through the real
// r185 node builder, by standing in for the GPU parts of a WebGPURenderer.
async function idPassShaders(material) {
  const W = await import('../lib/three.webgpu.js'), TSL = W.TSL;
  const {createIdPass} = await import('../src/agent-vantage-ids.mjs');
  const mesh = new W.Mesh(new W.BoxGeometry(), material), scene = new W.Scene(); scene.add(mesh);
  const renderer = new W.WebGPURenderer({canvas: {style: {}, width: 4, height: 4, addEventListener() {}, removeEventListener() {}, getContext: () => null}});
  const shaders = [];
  let objectFunction = null;
  Object.assign(renderer, {
    getRenderObjectFunction: () => objectFunction, setRenderObjectFunction(fn) { objectFunction = fn; },
    renderObject(object, drawScene, drawCamera, geometry, drawnMaterial) {
      const builder = new W.WGSLNodeBuilder(object, renderer);
      Object.assign(builder, {scene: drawScene, camera: drawCamera, material: drawnMaterial});
      builder.build();
      shaders.push(builder.fragmentShader);
    },
    render(drawScene, drawCamera) { objectFunction(mesh, drawScene, drawCamera, mesh.geometry, mesh.material, null, null, null, null); },
    async readRenderTargetPixelsAsync(target, x, y, w, h, index = 0) {
      const rows = Math.ceil(w * 4 / 256) * 256 * (h - 1);
      return index ? new Float32Array(rows / 4 + w) : new Uint8Array(rows + w * 4);
    }});
  const source = new W.PerspectiveCamera(50, 1, 0.1, 100);
  source.position.set(0, 0, 5); source.updateMatrixWorld(true); source.updateProjectionMatrix();
  const optics = {projection: source.projectionMatrix.toArray(), viewInverse: source.matrixWorldInverse.toArray(), near: 0.1, far: 100, coordinateSystem: renderer.coordinateSystem};
  await createIdPass({THREE: W, TSL, renderer, scene}).draw({optics, width: 4, height: 4}).ready;
  return {shaders, TSL};
}

test('a material whose own outputs discard still discards in the pick map, which still writes the object number', async () => {
  const W = await import('../lib/three.webgpu.js'), TSL = W.TSL;
  const plain = (await idPassShaders(new W.MeshBasicNodeMaterial())).shaders[0];
  const material = new W.MeshBasicNodeMaterial();
  material.mrtNode = TSL.mrt({output: TSL.Fn(() => { TSL.Discard(); return TSL.vec4(1, 0, 0, 1); })()});
  const [shader] = (await idPassShaders(material)).shaders;
  const discards = text => text.split('discard;').length - 1;
  assert.equal(discards(shader), discards(plain) + 1, 'the material\'s own discard is kept');
  assert.ok(!shader.includes('vec4<f32>( 1.0, 0.0, 0.0, 1.0 );\n\treturn'), 'its own colour does not become the object number');
  assert.ok(material.mrtNode.outputNodes.output, 'and the material keeps its own outputs');
});

test('the mesh agrees with the drawn point only to float precision, even far from the camera', () => {
  const camera = new PerspectiveCamera(30, 1, 0.1, 2000);
  camera.position.set(0, 0, 1000); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(true); camera.updateProjectionMatrix();
  const optics = {projection: camera.projectionMatrix.toArray(), viewInverse: camera.matrixWorldInverse.toArray(), near: 0.1, far: 2000};
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.MeshBasicMaterial()), root = new THREE.Group(); root.add(plane);
  root.updateWorldMatrix(true, true);
  const entries = [{id: 'sheet', object: root}], ray = rayThrough(optics, [0.5, 0.5]);
  const row = {id: 'sheet', path: [0], matrixWorld: plane.matrixWorld.toArray(), root: root.matrixWorld.toArray()};
  const same = vantage.surfaceOf(THREE, entries, {row, ray, optics, depthPoint: [0, 0, 0]});
  assert.equal(same.surfaceBasis, 'recast-agrees');
  plane.geometry.translate(0, 0, 0.05);
  const apart = vantage.surfaceOf(THREE, entries, {row, ray, optics, depthPoint: [0, 0, 0]});
  assert.equal(apart.surfaceBasis, 'recast-differs', 'five centimetres at a kilometre is not float error');
  assert.equal(apart.normal, null);
  closeTo(apart.point, [0, 0, 0], 'the drawn point stays');
  // At room scale a float32 depth error of a few micrometres still agrees, as the live witness measured.
  const near = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial()), nearRoot = new THREE.Group(); nearRoot.add(near);
  nearRoot.position.z = 7.4326; nearRoot.updateWorldMatrix(true, true);
  const nearRow = {id: 'card', path: [0], matrixWorld: near.matrixWorld.toArray(), root: nearRoot.matrixWorld.toArray()};
  const close = new PerspectiveCamera(30, 1, 0.1, 100); close.position.set(0, 0, 10); close.lookAt(0, 0, 0); close.updateMatrixWorld(true); close.updateProjectionMatrix();
  const closeOptics = {projection: close.projectionMatrix.toArray(), viewInverse: close.matrixWorldInverse.toArray()};
  const measured = vantage.surfaceOf(THREE, [{id: 'card', object: nearRoot}], {row: nearRow, ray: rayThrough(closeOptics, [0.5, 0.5]), optics: closeOptics, depthPoint: [0, 0, 7.4326 + 1.2e-6]});
  assert.equal(measured.surfaceBasis, 'recast-agrees');
  const millimetre = vantage.surfaceOf(THREE, [{id: 'card', object: nearRoot}], {row: nearRow, ray: rayThrough(closeOptics, [0.5, 0.5]), optics: closeOptics, depthPoint: [0, 0, 7.4336]});
  assert.equal(millimetre.surfaceBasis, 'recast-differs', 'a millimetre at room scale is not float error either');
});

// --- glance: the sub's view from its own camera -----------------------------------------

test('glance draws the sub view with its own camera, never borrowing the operator\'s, and keeps a pick map', async () => {
  const {state, host, pilot} = await launched();
  const renders = [];
  host.renderView = options => { renders.push({...copy(options), view: copy(state.view)}); return {ready: Promise.resolve({canvas: {glance: true}, width: options.width, height: options.height})}; };
  const before = {holds: state.holds, writes: state.writes.length, frames: state.frames, view: copy(state.view)};
  const shot = await createVantagePilot(host).run('glance', {map: false, maxSize: 640});
  assert.equal(shot.kind, 'glance');
  assert.equal(shot.route, 'own-camera');
  assert.equal(state.holds, before.holds, 'nothing of the operator\'s is held');
  assert.equal(state.writes.length, before.writes, 'the operator\'s view is never written');
  assert.deepEqual(state.view, before.view);
  assert.equal(renders.length, 1);
  assert.deepEqual([renders[0].width, renders[0].height], [640, 360], 'at the viewport\'s aspect, to the size asked for');
  assert.deepEqual(renders[0].hide, ['vantage-bebop'], 'the sub is not in its own view');
  const subView = cameraViewFromRecord(state.cameras[0], 1600 / 900, 3);
  closeTo(rayThrough(renders[0].optics, [0.5, 0.5]).direction, new Vector3(...subView.target).sub(new Vector3(...subView.position)).normalize().toArray(), 'through the sub\'s eye');
  assert.deepEqual(state.idPasses.at(-1).optics, renders[0].optics, 'its pick map uses the same matrices');
  assert.equal(shot.pickMap?.depth?.encoding, 'float32le-base64');
  assert.ok(shot.omitted.some(item => /fire/.test(item)) && shot.omitted.some(item => /water/.test(item)), 'it says what a glance does not draw');
});

test('a page that cannot draw a second view refuses a glance', async () => {
  const {pilot} = await launched();
  await assert.rejects(() => pilot.run('glance', {}), error => error.phase === 'glance');
});

test('a glance finishes its picture with the page\'s own tone mapping and colour space, as they stand', async () => {
  const W = await import('../lib/three.webgpu.js');
  const {createGlance} = await import('../src/agent-vantage-glance.mjs');
  const finishes = [];
  const renderer = {coordinateSystem: W.WebGPUCoordinateSystem, reversedDepthBuffer: false, autoClear: false, toneMapping: W.AgXToneMapping, outputColorSpace: W.SRGBColorSpace,
    getRenderTarget: () => null, setRenderTarget() {}, getMRT: () => null, setMRT() {}, render() {},
    async readRenderTargetPixelsAsync(target, x, y, w, h) { return new Uint8Array(Math.ceil(w * 4 / 256) * 256 * (h - 1) + w * 4); }};
  const glance = createGlance({THREE: W, TSL: W.TSL, renderer, scene: new W.Scene()});
  const source = new W.PerspectiveCamera(50, 1, 0.1, 100); source.position.set(0, 0, 5); source.updateMatrixWorld(true); source.updateProjectionMatrix();
  const optics = {projection: source.projectionMatrix.toArray(), viewInverse: source.matrixWorldInverse.toArray(), coordinateSystem: W.WebGPUCoordinateSystem};
  const QuadRender = W.QuadMesh.prototype.render;
  // What the output node consumes: its effective tone mapping and the stages its setup builds.
  const stages = node => { const names = []; node.setup({context: {toneMapping: W.NoToneMapping, outputColorSpace: W.NoColorSpace}}).traverse(item => names.push(item.constructor.name)); return names; };
  W.QuadMesh.prototype.render = function () {
    const finish = this.material.colorNode, built = stages(finish);
    finishes.push([finish.getToneMapping(), finish.outputColorSpace, built.includes('ToneMappingNode'), built.includes('ColorSpaceNode')]);
  };
  try {
    await glance.draw({optics, width: 4, height: 4}).ready;
    renderer.toneMapping = W.ACESFilmicToneMapping;
    await glance.draw({optics, width: 4, height: 4}).ready;
  } finally { W.QuadMesh.prototype.render = QuadRender; }
  assert.deepEqual(finishes, [[W.AgXToneMapping, W.SRGBColorSpace, true, true], [W.ACESFilmicToneMapping, W.SRGBColorSpace, true, true]],
    'drawn into a target, the output stage would otherwise apply neither');
});

test('a glance and its pick map leave out the fire billboard drawn for the operator\'s camera', () => {
  const scene = new THREE.Scene(), bridge = new THREE.Mesh(), kiln = new THREE.Object3D();
  bridge.userData.kaminosVolumeBridge = {composition: 'main-renderer-plane'};
  scene.add(bridge, kiln);
  const hide = fromIndex('hideEditorObjectsForIdPass', {scene, sceneObjects: [{id: 'kiln', type: 'glb', object: kiln}], FLAME_EMITTER_TYPE: 'flame-emitter',
    LOCAL_LIQUID_EMITTER_TYPE: 'local-liquid-emitter', RIM_LIGHT_ID: 'rim-light', transformControls: null, selectionBoxes: new Map()});
  const plain = hide({hide: []});
  assert.equal(bridge.visible, true, 'a borrowed snap shows it, so its own pick map keeps it');
  plain();
  const restore = hide({hide: [], bridges: true});
  assert.equal(bridge.visible, false, 'a glance draws from its own camera, so the billboard aimed at the operator is left out');
  restore();
  assert.equal(bridge.visible, true);
});

test('a glance names what it drew from the scene as it stood when drawn, not after readback', async () => {
  const {state, host} = await launched();
  let resolve;
  host.renderView = options => ({ready: new Promise(done => { resolve = () => done({canvas: {glance: true}, width: options.width, height: options.height}); })});
  const pending = createVantagePilot(host).run('glance', {map: false, maxSize: 640});
  await new Promise(done => setTimeout(done, 0));
  const drawnFov = cameraViewFromRecord(state.cameras[0], 1600 / 900, 3).fov;
  state.objects = [];                       // the objects go, and the viewport turns, before readback completes
  state.size = {width: 900, height: 1600};
  resolve();
  const shot = await pending;
  assert.deepEqual(shot.objects.inView.map(object => object.id), ['centre'], 'named from the scene as it was drawn');
  assert.equal(shot.view.fov, drawnFov, 'the view reported is the one drawn');
  assert.equal(shot.aspect, 1600 / 900);
});

// --- live view in the sub's panel ------------------------------------------------

test('a live sub view draws small glances into the panel while on, never over a frame still in flight', async () => {
  const draws = [], readbacks = [];
  const glance = {draw(options) {
    draws.push(options);
    return {ready: new Promise(done => readbacks.push(() => done({width: options.width, height: options.height, pixels: new Uint8ClampedArray(options.width * options.height * 4)})))};
  }};
  const page = installedPage({subs: [BEBOP], glance});
  const on = await page.vantage.run('live', {on: true, fps: 4});
  assert.deepEqual([on.live.on, on.live.fps, on.live.pilot], [true, 4, 'bebop']);
  const timer = page.intervals.find(item => item.ms === 250 && !item.cleared);
  assert.ok(timer, 'four frames a second');
  timer.fn(); timer.fn();
  assert.equal(draws.length, 1, 'a frame still being read back is not drawn over');
  assert.deepEqual(draws[0].hide, ['vantage-bebop'], 'the sub is not in its own view');
  assert.equal(draws[0].width, 320);
  readbacks[0](); await new Promise(done => setTimeout(done, 0));
  assert.equal(page.live.dataset.frame, '1', 'the frame reaches the panel');
  assert.equal(page.live.hidden, false);
  timer.fn();
  assert.equal(draws.length, 2);
  const off = await page.vantage.run('live', {on: false});
  assert.equal(off.live.on, false);
  assert.equal(timer.cleared, true, 'off stops the timer');
  assert.ok(off.live.frames >= 1 && Number.isFinite(off.live.drawMs), 'and reports what the view cost');
});

test('a live view needs a sub, and a page that can draw a second view', async () => {
  await assert.rejects(() => installedPage({glance: {draw() {}}}).vantage.run('live', {on: true}), error => error.phase === 'no-sub');
  await assert.rejects(() => installedPage({subs: [BEBOP]}).vantage.run('live', {on: true}), error => error.phase === 'live');
});

test('a new picture appears in the panel without a flash', async () => {
  const page = installedPage({subs: [BEBOP], glance: {draw: options => ({ready: Promise.resolve({width: options.width, height: options.height, pixels: new Uint8ClampedArray(options.width * options.height * 4)})})}});
  await page.vantage.run('glance', {map: false, maxSize: 64});
  assert.ok(!page.classes.includes('flash'));
});

test('while the live view runs it takes the last picture\'s place, so the panel does not grow', async () => {
  const frame = options => ({ready: Promise.resolve({width: options.width, height: options.height, pixels: new Uint8ClampedArray(options.width * options.height * 4)})});
  const page = installedPage({subs: [BEBOP], glance: {draw: frame}});
  await page.vantage.run('glance', {map: false, maxSize: 64});
  assert.equal(page.picture.hidden, false);
  await page.vantage.run('live', {on: true, fps: 4});
  page.intervals.find(item => item.ms === 250 && !item.cleared).fn();
  await new Promise(done => setTimeout(done, 0));
  assert.equal(page.live.hidden, false);
  assert.equal(page.picture.hidden, true, 'the live view stands in for the last picture');
  assert.equal(page.title.textContent, 'Bebop · live', 'and the panel says so');
  await page.vantage.run('live', {on: false});
  assert.equal(page.live.hidden, true);
  assert.equal(page.picture.hidden, false, 'and the last picture returns when it stops');
});

test('the panel header names what the panel shows, through map repaints, new pictures and stopping', async () => {
  const frame = options => ({ready: Promise.resolve({width: options.width, height: options.height, pixels: new Uint8ClampedArray(options.width * options.height * 4)})});
  const page = installedPage({subs: [BEBOP], glance: {draw: frame}});
  const flush = () => new Promise(done => setTimeout(done, 0));
  await page.vantage.run('glance', {map: false, maxSize: 64});
  const still = page.title.textContent;
  assert.match(still, /^Bebop · glance/);
  await page.vantage.run('live', {on: true, fps: 4});
  const tick = () => page.intervals.find(item => item.ms === 250 && !item.cleared).fn();
  tick(); await flush();
  assert.equal(page.title.textContent, 'Bebop · live');
  page.projection = opticsOf({position: [1, 1, 6], target: [0, 1, 0], up: [0, 1, 0], fov: 50, near: 0.1, far: 1000});
  page.refresh();
  assert.equal(page.title.textContent, 'Bebop · live', 'a map repaint keeps the live title');
  await page.vantage.run('glance', {map: false, maxSize: 64});
  assert.equal(page.title.textContent, 'Bebop · live', 'a picture arriving while live keeps it too');
  const newer = page.title.textContent;
  await page.vantage.run('live', {on: false});
  assert.equal(page.picture.hidden, false);
  assert.match(page.title.textContent, /^Bebop · glance/, 'stopping restores the picture and its own title');
  assert.notEqual(page.title.textContent, newer);
});

test('restarting the live view never draws over a readback still in flight', async () => {
  const draws = [], readbacks = [];
  const glance = {draw(options) {
    draws.push(options);
    return {ready: new Promise(done => readbacks.push(() => done({width: options.width, height: options.height, pixels: new Uint8ClampedArray(options.width * options.height * 4)})))};
  }};
  const page = installedPage({subs: [BEBOP], glance});
  const active = () => page.intervals.filter(item => !item.cleared && item.ms !== 400 && item.ms !== 1000).at(-1);
  for (const fps of [4, 6, 8]) { await page.vantage.run('live', {on: true, fps}); active().fn(); }
  await page.vantage.run('live', {on: false});
  await page.vantage.run('live', {on: true, fps: 4});
  active().fn();
  assert.equal(draws.length, 1, 'one draw outstanding across restarts');
  readbacks[0](); await new Promise(done => setTimeout(done, 0));
  assert.equal(page.live.dataset.frame, undefined, 'a frame from an earlier stream is not shown');
  active().fn();
  assert.equal(draws.length, 2, 'once it settles the current stream draws');
});

// --- anchors: what a note needs to keep a pick and check it later ----------------------------

test('a pick gives what an anchor keeps: the geometry identity, the entry matrix it was drawn with, and the normal in the entry\'s frame', async () => {
  const page = installedPage(), box = page.entries[1];
  // Turned a quarter about Y, box 1's local -X face now faces the camera.
  box.object.rotation.y = Math.PI / 2;
  const picked = await page.vantage.run('pick', {from: 'operator', at: pictureFraction(OPERATOR, 1600 / 900, [2, 0.1, 0.5])});
  assert.equal(picked.hit?.id, 'box-1');
  assert.equal(picked.hit.geometry.status, 'same');
  assert.deepEqual(picked.hit.geometry.identity, vantage.geometryIdentity(box.object.children[0], 'page-test'), 'the identity the pick map recorded');
  assert.deepEqual(picked.hit.entryMatrix, box.object.matrixWorld.toArray(), 'the entry matrix it was drawn with, in which local is given');
  closeTo(picked.hit.normal, [0, 0, 1], 'the world normal faces the camera');
  closeTo(picked.hit.localNormal, [-1, 0, 0], 'and is the entry\'s -X face in its own frame', 1e-6);
  closeTo(picked.hit.local, [-0.5, 0.1, 0], 'local is in the same frame', 5e-3);
});

test('recheck says whether an anchored mesh is still the one picked, without drawing anything', async () => {
  const page = installedPage();
  const picked = await page.vantage.run('pick', {from: 'operator', at: pictureFraction(OPERATOR, 1600 / 900, [2, 0.1, 0.5])});
  const anchor = {id: picked.hit.id, path: picked.hit.surface.path, identity: picked.hit.geometry.identity}, draws = page.idPass.calls.length;
  assert.deepEqual(await page.vantage.run('recheck', anchor), {now: 'present', status: 'same'});
  const mesh = page.entries[1].object.children[0];
  mesh.geometry.attributes.position.setX(0, 5); mesh.geometry.attributes.position.needsUpdate = true;
  assert.deepEqual(await page.vantage.run('recheck', anchor), {now: 'present', status: 'edited'});
  mesh.geometry = new THREE.BoxGeometry(2, 2, 2);
  assert.deepEqual(await page.vantage.run('recheck', anchor), {now: 'present', status: 'replaced'});
  const other = {...vantage.geometryIdentity(page.entries[2].object.children[0], 'page-another-load'), uuid: 'from-another-load'};
  assert.deepEqual(await page.vantage.run('recheck', {id: 'box-2', path: [0], identity: other}), {now: 'present', status: 'likely-same'},
    'from another page load, counts and sampled content decide');
  assert.deepEqual(await page.vantage.run('recheck', {...anchor, id: 'gone'}), {now: 'missing', status: null});
  assert.deepEqual(await page.vantage.run('recheck', {...anchor, path: [4]}), {now: 'mesh-missing', status: null});
  assert.deepEqual(await page.vantage.run('recheck', {...anchor, path: []}), {now: 'present', status: null, reason: 'not-a-mesh'});
  assert.equal(page.idPass.calls.length, draws, 'nothing was drawn');
});

test('a pictured pick keeps the identity its map recorded when the entry or mesh is gone, so a later recheck can still compare', async () => {
  const page = installedPage(), optics = pictureOptics(), at = pictureFraction(PICTURE_VIEW, 16 / 9, [2, 0.1, 0.5]);
  const pictured = {...picturedRow(page), depth: viewDepth(optics, [2, 0.1, 0.5])}, entry = page.entries[1];
  const meshless = await page.vantage.run('pick', {optics, at, pictured: {...pictured, path: [3]}});
  assert.equal(meshless.hit.now, 'mesh-missing');
  assert.deepEqual(meshless.hit.geometry, {status: null, identity: pictured.geometry});
  page.entries.splice(1, 1);
  const gone = await page.vantage.run('pick', {optics, at, pictured});
  assert.equal(gone.hit.now, 'missing');
  assert.deepEqual(gone.hit.geometry, {status: null, identity: pictured.geometry}, 'kept, with no status while there is nothing to compare');
  page.entries.splice(1, 0, entry);   // as undo puts the entry back
  assert.deepEqual(await page.vantage.run('recheck', {id: gone.hit.id, path: pictured.path, identity: gone.hit.geometry.identity}), {now: 'present', status: 'same'});
});

test('recheck answers unverified when the kept identity cannot support a comparison', async () => {
  const page = installedPage(), mesh = page.entries[1].object.children[0];
  const full = vantage.geometryIdentity(mesh, page.vantage.pageId), {sample, ...unsampled} = full;
  for (const identity of [{}, {status: 'same'}, {...full, vertices: 'many'}, {...full, sample: 42}, unsampled]) {
    assert.deepEqual(await page.vantage.run('recheck', {id: 'box-1', path: [0], identity}), {now: 'present', status: 'unverified'}, JSON.stringify(identity).slice(0, 80));
  }
  const partial = {session: full.session, uuid: full.uuid};
  mesh.geometry.attributes.position.setX(0, 5); mesh.geometry.attributes.position.needsUpdate = true;
  assert.deepEqual(await page.vantage.run('recheck', {id: 'box-1', path: [0], identity: partial}), {now: 'present', status: 'unverified'},
    'an identity missing what an edit would change cannot say same');
});

// --- watch: a film strip from the sub's own camera over a window --------------------------

// A page clock the watch runs on: sleeping advances it, and each draw takes `drawMs`.
function watchClock(host, state, {drawMs = 30, onSleep = null} = {}) {
  let t = 0;
  const renders = [], listeners = new Map();
  host.now = () => t;
  host.sleep = async ms => { t += ms; onSleep?.(t); };
  host.renderView = options => {
    renders.push({...copy(options), at: t, view: copy(state.view)});
    const ms = typeof drawMs === 'function' ? drawMs(renders.length - 1, t) : drawMs;   // may itself advance the clock
    t += ms;
    return {ready: Promise.resolve({canvas: {watch: renders.length}, width: options.width, height: options.height})};
  };
  host.listen = (name, handler) => {
    listeners.set(name, handler);
    return () => listeners.delete(name);
  };
  return {renders, listeners, emit: (name, detail) => listeners.get(name)?.(detail), advance: ms => { t += ms; }};
}

test('watch draws a strip from the sub\'s own camera over its window, never borrowing the operator\'s view', async () => {
  const {state, host} = await launched();
  const clock = watchClock(host, state);
  const before = {holds: state.holds, writes: state.writes.length, composed: state.composed.length, view: copy(state.view)};
  const strip = await createVantagePilot(host).run('watch', {seconds: 2, fps: 2, map: false, frames: true, maxSize: 320});
  assert.equal(strip.kind, 'watch');
  assert.equal(strip.route, 'own-camera');
  assert.equal(strip.ended, 'window');
  assert.equal(state.holds, before.holds, 'nothing of the operator\'s is held');
  assert.equal(state.writes.length, before.writes, 'the operator\'s view is never written');
  assert.equal(state.composed.length, before.composed, 'nor is the viewport pictured');
  assert.deepEqual(clock.renders.map(render => render.at), [0, 500, 1000, 1500], 'a frame at the start of each interval of the window');
  assert.deepEqual(strip.frames.map(frame => frame.atMs), [0, 500, 1000, 1500]);
  assert.equal(host.now(), 2000, 'the watch holds its whole window');
  assert.ok(clock.renders.every(render => render.hide.includes('vantage-bebop')), 'the sub is not in its own view');
  assert.ok(strip.frames.every(frame => frame.pickMap && frame.optics), 'every frame keeps its own pick map and camera');
  assert.equal(strip.images[0].name, 'sheet');
  assert.deepEqual(strip.images.slice(1).map(image => image.name), ['frame-1', 'frame-2', 'frame-3', 'frame-4']);
  assert.ok(strip.omitted.some(item => /fire/.test(item)), 'it says what its frames leave out');
});

test('watch follows the sub as it moves, naming each frame from its own view', async () => {
  const {state, host} = await launched();
  const original = state.cameras[0].transform.position.slice();
  watchClock(host, state, {onSleep: () => { state.cameras[0].transform.position[0] += 1; }});
  const strip = await createVantagePilot(host).run('watch', {seconds: 1, fps: 2, map: false});
  assert.deepEqual(strip.frames.map(frame => frame.view.position[0] - original[0]), [0, 1], 'each frame is drawn from where the sub was then');
  assert.notDeepEqual(strip.frames[0].optics, strip.frames[1].optics);
});

test('watch ends at the named page event, after one more frame, and keeps what the event said', async () => {
  const {state, host} = await launched();
  let clock;
  clock = watchClock(host, state, {onSleep: t => { if (t >= 1000) clock.emit('cut-complete', {tool: 'saw', pieces: 2, element: {toJSON() { throw new Error('not data'); }}}); }});
  const strip = await createVantagePilot(host).run('watch', {seconds: 10, fps: 2, until: 'cut-complete', map: false});
  assert.equal(strip.ended, 'event');
  assert.equal(strip.event.name, 'cut-complete');
  assert.equal(strip.event.atMs, 1000);
  assert.equal(strip.event.detail, null, 'a detail that is not plain data is not carried');
  assert.equal(strip.event.detailError !== undefined, true);
  assert.deepEqual(strip.frames.map(frame => frame.atMs), [0, 500, 1000], 'the last frame is the one after the event');
  assert.equal(clock.listeners.size, 0, 'the watch stops listening when it ends');
});

test('an event detail that is plain data is carried as it was sent', async () => {
  const {state, host} = await launched();
  let clock;
  clock = watchClock(host, state, {onSleep: t => { if (t >= 500) clock.emit('settled', {body: 'arch', speed: 0.001}); }});
  const strip = await createVantagePilot(host).run('watch', {seconds: 10, fps: 2, until: 'settled', map: false});
  assert.deepEqual(strip.event.detail, {body: 'arch', speed: 0.001});
});

test('a frame that draws past its tick delays the next one instead of stacking draws, and says how many ticks it missed', async () => {
  const {state, host} = await launched();
  const clock = watchClock(host, state, {drawMs: 700});
  const strip = await createVantagePilot(host).run('watch', {seconds: 2, fps: 2, map: false});
  const starts = clock.renders.map(render => render.at);
  assert.ok(starts.every((at, i) => i === 0 || at >= starts[i - 1] + 700), 'one draw at a time');
  assert.ok(strip.missedTicks > 0, 'the strip says it fell behind');
});

test('watch stops listening even when a frame cannot be drawn', async () => {
  const {state, host} = await launched();
  const clock = watchClock(host, state);
  host.renderView = () => { throw new Error('device lost'); };
  await assert.rejects(() => createVantagePilot(host).run('watch', {seconds: 1, fps: 2, until: 'settled'}), error => error.phase === 'watch');
  assert.equal(clock.listeners.size, 0);
});

test('a page that cannot draw a second view, or listen for events, refuses a watch it cannot keep', async () => {
  const {host} = await launched();
  await assert.rejects(() => createVantagePilot(host).run('watch', {seconds: 1}), error => error.phase === 'watch');
  host.renderView = () => ({ready: Promise.resolve({canvas: {}, width: 1, height: 1})});
  await assert.rejects(() => createVantagePilot(host).run('watch', {seconds: 1, until: 'settled'}), error => error.phase === 'watch' && /listen/.test(error.message));
});

test('the installed page hears watch events as kaminos: window events', () => {
  const source = readFileSync(new URL('../src/agent-vantage.mjs', import.meta.url), 'utf8');
  assert.match(source, /addEventListener\(`kaminos:\$\{name\}`/, 'tools announce events with window.dispatchEvent(new CustomEvent(`kaminos:<name>`, {detail}))');
});

test('a window shorter than one frame interval is still watched to its end, and an event in it gets its frame', async () => {
  const {state, host} = await launched();
  watchClock(host, state);
  const quiet = await createVantagePilot(host).run('watch', {seconds: 1, fps: 0.5, map: false});
  assert.deepEqual(quiet.frames.map(frame => frame.atMs), [0]);
  assert.equal(quiet.ended, 'window');
  assert.equal(host.now(), 1000, 'it listens until the deadline');
  let clock;
  clock = watchClock(host, state, {drawMs: 0});
  host.sleep = async ms => { clock.advance(Math.min(ms, 500)); if (host.now() >= 500) clock.emit('settled', {}); };
  const heard = await createVantagePilot(host).run('watch', {seconds: 1, fps: 0.5, until: 'settled', map: false});
  assert.equal(heard.ended, 'event', 'an event between the last tick and the deadline still ends the watch');
  assert.deepEqual(heard.frames.map(frame => frame.atMs), [0, 500], 'with the frame after it');
});

test('a timer that wakes past the deadline draws nothing late, and counts the ticks it missed', async () => {
  const {state, host} = await launched();
  const clock = watchClock(host, state);
  let first = true;
  host.sleep = async ms => { clock.advance(first ? ms + 3500 : ms); first = false; };
  const strip = await createVantagePilot(host).run('watch', {seconds: 2, fps: 2, map: false});
  assert.deepEqual(strip.frames.map(frame => frame.atMs), [0], 'no frame is drawn outside the window');
  assert.equal(strip.missedTicks, 3, 'the ticks at 500, 1000 and 1500 ms were missed');
  assert.equal(strip.ended, 'window');
});

test('each watch frame records its own size, which can change if the viewport is resized', async () => {
  const {state, host} = await launched();
  watchClock(host, state, {onSleep: () => { state.size = {width: 900, height: 1600}; }});
  const strip = await createVantagePilot(host).run('watch', {seconds: 1, fps: 2, map: false, maxSize: 320});
  assert.deepEqual(strip.frames.map(frame => [frame.image.width, frame.image.height]), [[320, 180], [180, 320]]);
});

test('an event detail that plain data cannot carry unchanged is reported, not altered', async () => {
  for (const detail of [{pieces: 2, affected: new Map([['body', 'arch']])}, {speed: NaN}, {done() {}}, {when: new Date(0)}, [1, undefined], {big: 10n}]) {
    const {state, host} = await launched();
    let clock;
    clock = watchClock(host, state, {onSleep: t => { if (t >= 500) clock.emit('settled', detail); }});
    const strip = await createVantagePilot(host).run('watch', {seconds: 10, fps: 2, until: 'settled', map: false});
    assert.equal(strip.event.name, 'settled');
    assert.equal(strip.event.detail, null, `${String(Object.keys(detail))} is not carried`);
    assert.equal(typeof strip.event.detailError, 'string');
  }
});

test('an event at or after the deadline does not count, even while a draw is still finishing', async () => {
  {
    const {state, host} = await launched();
    const clock = watchClock(host, state, {drawMs: 0});
    host.sleep = async ms => { clock.advance(ms); if (host.now() >= 1000) clock.emit('settled', {}); };
    const strip = await createVantagePilot(host).run('watch', {seconds: 1, fps: 0.5, until: 'settled', map: false});
    assert.equal(strip.ended, 'window', 'an event exactly at the deadline is outside the window');
    assert.deepEqual(strip.frames.map(frame => frame.atMs), [0]);
  }
  {
    const {state, host} = await launched();
    const clock = watchClock(host, state, {drawMs: 0});
    let release;
    const draw = host.renderView;
    host.renderView = options => {
      const drawn = draw(options);
      return {ready: new Promise(done => { release = () => done(drawn.ready); })};
    };
    const pending = createVantagePilot(host).run('watch', {seconds: 1, fps: 0.5, until: 'settled', map: false});
    await new Promise(done => setImmediate(done));
    clock.advance(1200);
    clock.emit('settled', {pieces: 2});
    release();
    const strip = await pending;
    assert.equal(strip.ended, 'window', 'an event heard after the deadline, while a readback was outstanding, does not count');
    assert.deepEqual(strip.frames.map(frame => frame.atMs), [0]);
  }
});

test('event detail is copied once from its own data, and what cannot be copied is reported without losing the event', async () => {
  let reads = 0;
  const changing = {get pieces() { return ++reads === 1 ? 2 : () => 3; }};
  const unsupported = [Object.assign([1, 2], {callback() {}}), changing, {pieces: 2, [Symbol('affected')]: new Map([['body', 'arch']])},
    new Proxy({}, {ownKeys() { throw new Error('trap'); }})];
  for (const detail of unsupported) {
    const {state, host} = await launched();
    let clock;
    clock = watchClock(host, state, {onSleep: t => { if (t >= 500) clock.emit('settled', detail); }});
    const strip = await createVantagePilot(host).run('watch', {seconds: 10, fps: 2, until: 'settled', map: false});
    assert.equal(strip.ended, 'event', 'the event still ends the watch');
    assert.equal(strip.event.atMs, 500);
    assert.equal(strip.event.detail, null);
    assert.equal(typeof strip.event.detailError, 'string');
  }
  const shared = {at: [1, 2]}, bare = Object.assign(Object.create(null), {pieces: 2});
  for (const [detail, expected] of [[{a: shared, b: shared}, {a: {at: [1, 2]}, b: {at: [1, 2]}}], [bare, {pieces: 2}]]) {
    const {state, host} = await launched();
    let clock;
    clock = watchClock(host, state, {onSleep: t => { if (t >= 500) clock.emit('settled', detail); }});
    const strip = await createVantagePilot(host).run('watch', {seconds: 10, fps: 2, until: 'settled', map: false});
    assert.deepEqual(strip.event.detail, expected);
  }
});

test('event detail keeps an own __proto__ key as data, and rejects array keys and numbers JSON would drop or change', async () => {
  const watchFor = async detail => {
    const {state, host} = await launched();
    let clock;
    clock = watchClock(host, state, {onSleep: t => { if (t >= 500) clock.emit('settled', detail); }});
    return (await createVantagePilot(host).run('watch', {seconds: 10, fps: 2, until: 'settled', map: false})).event;
  };
  for (const text of ['{"pieces":2,"__proto__":{"affected":"arch"}}', '{"nested":{"__proto__":{"affected":"arch"}}}']) {
    const event = await watchFor(JSON.parse(text));
    assert.equal(event.detailError, undefined);
    assert.equal(JSON.stringify(event.detail), text, 'the detail serializes exactly as it was sent');
    const holder = event.detail.nested ?? event.detail;
    assert.ok(Object.hasOwn(holder, '__proto__'), 'as an own key');
    assert.equal(Object.getPrototypeOf(holder), Object.prototype, 'without changing the copy\'s prototype');
  }
  for (const detail of [Object.assign([1, 2], {'-1': 'arch'}), Object.assign([1, 2], {'4294967295': 'arch'}), {speed: -0}]) {
    const event = await watchFor(detail);
    assert.equal(event.name, 'settled', 'the event still counts');
    assert.equal(event.detail, null);
    assert.equal(typeof event.detailError, 'string');
  }
});

test('a page reader can see a watch in progress and how many frames it has drawn', async () => {
  const {state, host} = await launched();
  const pilot = createVantagePilot(host), seen = [];
  watchClock(host, state, {onSleep: () => seen.push(pilot.watching())});
  assert.equal(pilot.watching(), null);
  await pilot.run('watch', {seconds: 1, fps: 2, until: 'settled', map: false});
  assert.deepEqual(seen[0], {pilot: 'bebop', until: 'settled', frames: 1});
  assert.equal(pilot.watching(), null, 'and that it has ended');
  assert.match(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), /watching:agentVantage\.watching/, 'window.kaminosAgentVantage.watching() is offered to page readers');
});


test('a second watch while one runs is refused as busy, from the page or the terminal, and the first keeps its own status', async () => {
  const {state, host} = await launched();
  watchClock(host, state, {drawMs: 0});
  const draw = host.renderView;
  let release;
  host.renderView = options => { const drawn = draw(options); return {ready: new Promise(done => { release = () => done(drawn.ready); })}; };
  const pilot = createVantagePilot(host);
  const first = pilot.run('watch', {seconds: 1, fps: 2, map: false});
  await new Promise(done => setImmediate(done));
  const refusedWithin = promise => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('not refused')), 200))]);
  await assert.rejects(() => refusedWithin(pilot.run('watch', {seconds: 1, fps: 2, map: false})), error => error.phase === 'busy', 'from the page');
  const replies = [];
  const pump = createCommandPump({run: pilot.run, reply: async answer => { replies.push(answer); }});
  await refusedWithin(pump.push({id: 'b1', command: 'watch', args: {seconds: 1, fps: 2, map: false}, expiresAt: Date.now() + 60000}));
  assert.equal(replies[0]?.phase, 'busy', 'from the terminal');
  assert.deepEqual(pilot.watching(), {pilot: 'bebop', until: null, frames: 0}, 'the running watch still reports itself');
  host.renderView = draw;
  release();
  const strip = await first;
  assert.equal(strip.kind, 'watch');
  assert.equal(pilot.watching(), null, 'and clears its own status when it ends');
});

test('after an event, after keeps watching on the cadence for that many seconds', async () => {
  const {state, host} = await launched();
  let clock;
  clock = watchClock(host, state, {drawMs: 0, onSleep: t => { if (t >= 1000) clock.emit('pulse-end', {}); }});
  const strip = await createVantagePilot(host).run('watch', {seconds: 10, fps: 2, until: 'pulse-end', after: 1.5, map: false});
  assert.equal(strip.ended, 'event');
  assert.equal(strip.event.atMs, 1000);
  assert.equal(strip.requested.after, 1.5);
  assert.deepEqual(strip.frames.map(frame => frame.atMs), [0, 500, 1000, 1500, 2000], 'the frame at the event, then the cadence until 1.5 s after it');
});

test('a slow event frame does not reset the cadence: open intervals still get frames, and passed ones are counted missed', async () => {
  // The event arrives during a sleep; its frame starts in the first interval and reads back slowly.
  {
    const {state, host} = await launched();
    let clock;
    clock = watchClock(host, state, {drawMs: index => (index === 1 ? 1200 : 0)});
    host.sleep = async ms => { clock.advance(Math.min(ms, 100)); if (host.now() >= 100) clock.emit('pulse-end', {}); };
    const strip = await createVantagePilot(host).run('watch', {seconds: 5, fps: 2, until: 'pulse-end', after: 2, map: false});
    assert.deepEqual(strip.frames.map(frame => frame.atMs), [0, 100, 1300, 1500, 2000], 'the 1000–1500 ms interval was still open when the event frame finished');
    assert.equal(strip.missedTicks, 1, 'the 500–1000 ms interval passed during the event frame\'s readback');
  }
  // The event arrives during a slow draw; the event frame starts in an interval the cadence had not reached.
  {
    const {state, host} = await launched();
    let clock;
    clock = watchClock(host, state, {drawMs: (index, t) => { if (index === 0) { clock.advance(100); clock.emit('pulse-end', {}); return 800; } return index === 1 ? 400 : 0; }});
    const strip = await createVantagePilot(host).run('watch', {seconds: 5, fps: 2, until: 'pulse-end', after: 2, map: false});
    assert.deepEqual(strip.frames.map(frame => frame.atMs), [0, 900, 1300, 1500, 2000], 'the event frame at 900 ms stands for its own interval; the next open one still gets its frame');
    assert.equal(strip.missedTicks, 0);
  }
});

test('missed intervals are worked out from when frames started, on the same multiplied boundaries the cadence uses', () => {
  const {watchMissedTicks} = vantage;
  // A slow first readback spans two intervals before the event frame: both are missed.
  assert.equal(watchMissedTicks({starts: [0, 1600, 2000], interval: 500, end: 2100}), 2);
  // An owed event frame after the deadline stands for no interval.
  assert.equal(watchMissedTicks({starts: [0, 900], interval: 500, end: 600}), 1);
  // At 15 fps, 63 intervals multiply out to exactly 4200 ms: a frame there belongs to interval 63.
  const interval = 1000 / 15, cadence = Array.from({length: 63}, (_, k) => k * interval);
  assert.equal(watchMissedTicks({starts: [...cadence, 4200, 4300, 65 * interval, 66 * interval, 67 * interval], interval, end: 4490}), 0);
  assert.equal(watchMissedTicks({starts: [...cadence, 64 * interval], interval, end: 4490}), 4, 'intervals 63, 65, 66 and 67 have no frame');
  // A frame at the end starts in no interval; an empty last interval is missed.
  assert.equal(watchMissedTicks({starts: [0, 1000], interval: 500, end: 1000}), 1);
});

test('the reviewed schedules count exactly the intervals that had no frame', async () => {
  // The event comes at 100 ms during a first readback that finishes at 1600 ms.
  {
    const {state, host} = await launched();
    let clock;
    clock = watchClock(host, state, {drawMs: index => { if (index === 0) { clock.advance(100); clock.emit('pulse-end', {}); return 1500; } return 0; }});
    const strip = await createVantagePilot(host).run('watch', {seconds: 5, fps: 2, until: 'pulse-end', after: 2, map: false});
    assert.deepEqual(strip.frames.map(frame => frame.atMs), [0, 1600, 2000]);
    assert.equal(strip.missedTicks, 2, '500–1000 and 1000–1500 ms had no frame');
  }
  // The same event with after: 0.5 puts the deadline at 600 ms; the owed event frame at 900 ms stands for no interval.
  {
    const {state, host} = await launched();
    let clock;
    clock = watchClock(host, state, {drawMs: index => { if (index === 0) { clock.advance(100); clock.emit('pulse-end', {}); return 800; } return 0; }});
    const strip = await createVantagePilot(host).run('watch', {seconds: 5, fps: 2, until: 'pulse-end', after: 0.5, map: false});
    assert.deepEqual(strip.frames.map(frame => frame.atMs), [0, 900]);
    assert.equal(strip.missedTicks, 1);
  }
  // 15 fps: the event comes during the draw at tick 62 and its frame starts exactly at tick 63's boundary.
  {
    const {state, host} = await launched();
    let clock;
    const interval = 1000 / 15;
    clock = watchClock(host, state, {drawMs: (index, t) => {
      if (index === 62) { clock.advance(4190 - t); clock.emit('pulse-end', {}); return 63 * interval - host.now(); }
      return index === 63 ? 100 : 0;
    }});
    const strip = await createVantagePilot(host).run('watch', {seconds: 10, fps: 15, until: 'pulse-end', after: 0.3, map: false});
    assert.equal(strip.frames[63].atMs, 63 * interval, 'the event frame starts on the boundary');
    assert.equal(strip.missedTicks, 0, 'every interval has a frame, so none is missed');
  }
});

// --- the shared link: every tab of a browser rides one hub stream ------------------------------

// A fake browser for the page's link: its EventSources, posts and timers, and
// a SharedWorker whose port the test speaks for.
function linkHarness({visible = true, shared = true} = {}) {
  const sources = [], posts = [], timers = [], intervals = [], ports = [], listeners = {document: {}, window: {}};
  class FakeEventSource {
    static CLOSED = 2;
    constructor(url) { this.url = String(url); this.readyState = 1; this.handlers = {}; this.closed = false; sources.push(this); }
    addEventListener(type, fn) { (this.handlers[type] ??= []).push(fn); }
    close() { this.closed = true; this.readyState = 2; }
    emit(type, event = {}) { for (const fn of this.handlers[type] ?? []) fn(event); }
  }
  class FakeSharedWorker {
    constructor(url, options) {
      this.url = String(url); this.options = options;
      const sent = [];
      this.port = {sent, onmessage: null, started: false, start() { this.started = true; }, postMessage(message) { sent.push(message); },
        receive(message) { this.onmessage?.({data: message}); }};
      ports.push(this.port);
    }
  }
  const on = bag => (type, fn) => { (bag[type] ??= []).push(fn); };
  const off = bag => (type, fn) => { bag[type] = (bag[type] ?? []).filter(item => item !== fn); };
  const document = {visibilityState: visible ? 'visible' : 'hidden', title: 'Kaminos', hasFocus: () => visible,
    addEventListener: on(listeners.document), removeEventListener: off(listeners.document)};
  const window = {EventSource: FakeEventSource, ...(shared ? {SharedWorker: FakeSharedWorker} : {}), location: {href: 'http://127.0.0.1:8484/index.html'},
    fetch: async (url, init) => { posts.push({url: String(url), body: init?.body ? JSON.parse(init.body) : null}); return {status: 200, ok: true, json: async () => ({ok: true})}; },
    setTimeout: (fn, ms) => timers.push({fn, ms}), clearTimeout() {}, setInterval: (fn, ms) => intervals.push({fn, ms}), clearInterval() {},
    addEventListener: on(listeners.window), removeEventListener: off(listeners.window)};
  const fire = (bag, type) => { for (const fn of [...(listeners[bag][type] ?? [])]) fn(); };
  const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  return {sources, posts, timers, intervals, ports, document, window, fire, settle};
}
const linked = (h, run = async command => ({kind: command})) => connectVantageLink({window: h.window, document: h.document, endpoint: '/api/vantage', pageId: 'page-tab', run});

test('a tab joins the shared hub instead of opening its own stream, and stays linked while hidden', async () => {
  const h = linkHarness({visible: false}), ran = [];
  const link = linked(h, async command => { ran.push(command); return {kind: command}; });
  assert.equal(h.sources.length, 0, 'the tab holds no connection of its own to the server');
  assert.equal(h.ports.length, 1);
  assert.ok(h.ports[0].started);
  assert.deepEqual(h.ports[0].sent[0], {type: 'join', endpoint: '/api/vantage', page: 'page-tab',
    facts: {page: 'page-tab', visible: false, focused: false, href: 'http://127.0.0.1:8484/index.html', title: 'Kaminos'}});
  h.ports[0].receive({type: 'command', page: 'page-tab', message: {id: 'c1', command: 'status', args: {}, expiresAt: Date.now() + 60000}});
  await h.settle();
  assert.deepEqual(ran, ['status'], 'a command reaches the tab though it is hidden');
  assert.ok(h.posts.some(post => post.url === '/api/vantage/reply' && post.body.id === 'c1' && post.body.page === 'page-tab'), 'and the tab answers it');
  h.ports[0].receive({type: 'ping'});
  assert.deepEqual(h.ports[0].sent.at(-1), {type: 'pong', page: 'page-tab'}, 'it says it is alive when the hub asks');
  const heartbeat = h.intervals.find(item => item.ms === 15000);
  heartbeat.fn();
  assert.deepEqual(h.ports[0].sent.at(-1), {type: 'pong', page: 'page-tab', facts: {page: 'page-tab', visible: false, focused: false, href: 'http://127.0.0.1:8484/index.html', title: 'Kaminos'}},
    'the tab also speaks up on its own heartbeat, so a hub that dropped it after a pause hears it again');
  h.fire('window', 'pagehide');
  assert.deepEqual(h.ports[0].sent.at(-1), {type: 'leave', page: 'page-tab'}, 'closing the tab leaves the hub');
  link.close();
});

test('a tab falls back to its own stream when the server has no hub, and when the browser has no shared workers', async () => {
  const h = linkHarness();
  linked(h);
  h.ports[0].receive({type: 'fallback'});
  assert.equal(h.sources.length, 1, 'an older server without the hub gets the per-tab link');
  assert.match(h.sources[0].url, /\/api\/vantage\/link\?page=page-tab/);
  const plain = linkHarness({shared: false});
  linked(plain);
  assert.equal(plain.sources.length, 1, 'a browser without SharedWorker links per tab as before');
  assert.equal(plain.ports.length, 0);
});


// --- fire and water proxies in the sub's own view ------------------------------------------

test('a proxy source is drawn only when it is in the scene, shown, and its proxy holds a snapshot', () => {
  const {proxyStatus} = vantage;
  assert.equal(proxyStatus({present: false, visible: true, layer: {visible: true, count: 5}}), 'absent');
  assert.equal(proxyStatus({present: true, visible: false, layer: {visible: true, count: 5}}), 'hidden');
  assert.equal(proxyStatus({present: true, visible: true, layer: {visible: false}}), 'awaiting-snapshot', 'no proxy layer yet');
  assert.equal(proxyStatus({present: true, visible: true, layer: {visible: true, count: 0}}), 'awaiting-snapshot', 'a layer with nothing in it');
  assert.equal(proxyStatus({present: true, visible: true, layer: {visible: true, count: 12}}), 'drawn');
  assert.equal(proxyStatus(null), 'absent');
});

test('what a glance drew and left out follows its proxies, never assumed', async () => {
  const {describeProxies, GLANCE_OMITS} = await import('../src/agent-vantage-glance.mjs');
  const drawn = describeProxies({fire: 'drawn', water: 'absent'});
  assert.ok(drawn.layers.some(layer => /fire.*proxy.*heat-block splats/.test(layer)), 'fire drawn as its proxy');
  assert.ok(!drawn.omitted.some(item => /fire/.test(item)), 'and not listed as left out');
  assert.ok(!drawn.omitted.some(item => /water/.test(item)), 'water absent from the scene is not something the glance left out');
  assert.ok(drawn.omitted.some(item => /ambient occlusion/.test(item)));
  const waiting = describeProxies({fire: 'awaiting-snapshot', water: 'drawn'});
  assert.ok(waiting.omitted.some(item => /fire/.test(item) && /snapshot/.test(item)), 'a proxy with no snapshot yet is said to be missing for that reason');
  assert.ok(waiting.layers.some(layer => /water.*proxy/.test(layer)));
  assert.deepEqual(describeProxies(null).omitted, [...GLANCE_OMITS], 'a page without proxies leaves out what it always did');
});

test('a single glance holds the proxies while it draws, waits briefly for a first snapshot, and lets go', async () => {
  const {state, host} = await launched();
  let t = 0, holds = 0, releases = 0, statuses = {fire: 'awaiting-snapshot', water: 'absent'};
  const idProxies = [];
  host.now = () => t;
  host.sleep = async ms => { t += ms; if (t >= 300) statuses = {...statuses, fire: 'drawn'}; };
  host.holdProxies = () => { holds++; return () => { releases++; }; };
  host.proxyStatuses = () => ({...statuses});
  host.renderView = options => ({proxies: {...statuses}, ready: Promise.resolve({canvas: {}, width: options.width, height: options.height})});
  const drawIds = host.drawIds;
  host.drawIds = options => { idProxies.push(options.proxies); return drawIds(options); };
  const shot = await createVantagePilot(host).run('glance', {map: false, maxSize: 64});
  assert.equal(shot.proxies.fire, 'drawn', 'the flame proxy had its snapshot by the time it was drawn');
  assert.ok(t >= 300 && t < 2000, 'it waited for the snapshot, not for the whole allowance');
  assert.ok(shot.layers.some(layer => /fire/.test(layer)));
  assert.deepEqual(idProxies.at(-1), ['fire'], 'its pick map is told the proxy drawn outside it');
  assert.deepEqual([holds, releases], [1, 1], 'held for the draw and let go');

  statuses = {fire: 'awaiting-snapshot', water: 'absent'}; t = 0;
  host.sleep = async ms => { t += ms; };
  const late = await createVantagePilot(host).run('glance', {map: false, maxSize: 64});
  assert.equal(late.proxies.fire, 'awaiting-snapshot', 'a proxy that never got a snapshot is reported so');
  assert.ok(t >= 2000 && t < 2500, 'after a bounded wait, not forever');
  assert.ok(late.omitted.some(item => /fire/.test(item)));
  assert.deepEqual([holds, releases], [2, 2]);
});

test('a glance whose draw fails still lets go of the proxies', async () => {
  const {host} = await launched();
  let releases = 0;
  host.holdProxies = () => () => { releases++; };
  host.proxyStatuses = () => ({fire: 'absent', water: 'absent'});
  host.renderView = () => { throw new Error('device lost'); };
  await assert.rejects(() => createVantagePilot(host).run('glance', {map: false}), error => error.phase === 'glance');
  assert.equal(releases, 1);
});

test('a watch holds the proxies once for its whole window, and every frame says what it drew', async () => {
  const {state, host} = await launched();
  watchClock(host, state);
  let holds = 0, releases = 0, n = 0;
  host.holdProxies = () => { holds++; return () => { releases++; }; };
  host.proxyStatuses = () => ({fire: 'awaiting-snapshot', water: 'absent'});
  const render = host.renderView;
  host.renderView = options => ({...render(options), proxies: {fire: n++ === 0 ? 'awaiting-snapshot' : 'drawn', water: 'absent'}});
  const strip = await createVantagePilot(host).run('watch', {seconds: 1, fps: 2, map: false});
  assert.deepEqual([holds, releases], [1, 1]);
  assert.deepEqual(strip.frames.map(frame => frame.proxies.fire), ['awaiting-snapshot', 'drawn'], 'a watch does not wait; each frame is honest');
  assert.ok(strip.omitted.some(item => /fire/.test(item) && /1 of 2/.test(item)), 'the strip says how many frames showed the flame');
});

test('a picture pick through a drawn fire proxy is approximate, the proxy listed as what may cover it', async () => {
  const page = installedPage(), optics = pictureOptics(), at = pictureFraction(PICTURE_VIEW, 16 / 9, [2, 0.1, 0.5]);
  const pictured = {...picturedRow(page), depth: viewDepth(optics, [2, 0.1, 0.5])};
  const picked = await page.vantage.run('pick', {optics, at, pictured, scene: {clouds: [], fields: [], water: false, proxies: ['fire']}});
  assert.equal(picked.hit.authority, 'approximate');
  assert.ok(picked.unresolved.some(item => item.id === 'fire-proxy' && /outside the pick map/.test(item.reason)));
});

test('the page holds each proxy once while any sub view needs it, draws the drawn ones, and lets go when none does', async () => {
  const required = [], released = [];
  const states = {fire: {present: true, visible: true, layer: {visible: true, count: 40}}, water: {present: false, visible: true, layer: {visible: false}}};
  const proxies = {layers: {fire: 4, water: 3}, require: source => { required.push(source); return () => released.push(source); }, states: () => structuredClone(states)};
  const drawn = [];
  const glance = {draw(options) { drawn.push(options); return {ready: Promise.resolve({width: options.width, height: options.height, pixels: new Uint8ClampedArray(options.width * options.height * 4)})}; }};
  const page = installedPage({subs: [BEBOP], glance, proxies});
  await page.vantage.run('live', {on: true, fps: 4});
  assert.deepEqual(required.sort(), ['fire', 'water']);
  const shot = await page.vantage.run('glance', {map: false, maxSize: 64});
  assert.deepEqual(required.sort(), ['fire', 'water'], 'a glance during live adds no second hold');
  assert.deepEqual(drawn.at(-1).layers, [4], 'the glance camera sees the fire proxy layer, and not water, which is absent');
  assert.equal(shot.proxies.fire, 'drawn');
  assert.equal(shot.proxies.water, 'absent');
  assert.deepEqual(shot.pickMap.proxies, ['fire'], 'and its pick map records the proxy drawn outside it');
  await page.vantage.run('live', {on: false});
  assert.deepEqual(released.sort(), ['fire', 'water'], 'no sub looking: nothing held');
});


test('a proxy source whose snapshot belongs to an earlier fire field is not drawn, but waits for a current one', () => {
  const {proxyStatus} = vantage;
  assert.equal(proxyStatus({present: true, visible: true, fieldGeneration: 2, layer: {visible: true, count: 30, snapshotFieldGeneration: 1}}), 'awaiting-snapshot');
  assert.equal(proxyStatus({present: true, visible: true, fieldGeneration: 2, layer: {visible: true, count: 30, snapshotFieldGeneration: 2}}), 'drawn');
  assert.equal(proxyStatus({present: true, visible: true, fieldGeneration: null, layer: {visible: true, count: 30, snapshotFieldGeneration: 1}}), 'drawn', 'a field without generations is not compared');
});

test('the sub\'s pictures set every proxy layer bit themselves, and its pick maps draw no proxy at all', async () => {
  const states = {fire: {present: true, visible: false, layer: {visible: true, count: 40}}, water: {present: true, visible: true, layer: {visible: true, count: 9}}};
  const proxies = {layers: {fire: 4, water: 3}, require: () => () => {}, states: () => structuredClone(states)};
  const drawn = [];
  const glance = {draw(options) { drawn.push(options); return {ready: Promise.resolve({width: options.width, height: options.height, pixels: new Uint8ClampedArray(options.width * options.height * 4)})}; }};
  const page = installedPage({subs: [BEBOP], glance, proxies});
  const shot = await page.vantage.run('glance', {map: false, maxSize: 64});
  assert.deepEqual(drawn.at(-1).layers, [3], 'water shown and drawn');
  assert.deepEqual([...drawn.at(-1).withoutLayers].sort(), [3, 4], 'every proxy bit cleared first, so a hidden fire stays out whatever the operator\'s view shows');
  assert.deepEqual([...page.idPass.calls.at(-1).withoutLayers].sort(), [3, 4], 'the sub\'s pick map draws no proxy');
  assert.equal(shot.proxies.fire, 'hidden');
  await page.vantage.run('pick', {from: 'operator', at: [0.5, 0.5]});
  assert.deepEqual(page.idPass.calls.at(-1).withoutLayers, [], 'an operator pick keeps the operator\'s own view, proxies included');
});

test('a glance clears inherited proxy bits before enabling the ones it draws', async () => {
  const {createGlance} = await import('../src/agent-vantage-glance.mjs');
  const W = await import('../lib/three.webgpu.js');
  let seenMask = null;
  const renderer = {coordinateSystem: W.WebGPUCoordinateSystem, toneMapping: 0, outputColorSpace: 'srgb', reversedDepthBuffer: false,
    getRenderTarget: () => null, getMRT: () => null, autoClear: true, setMRT() {}, setRenderTarget() {},
    render(scene, camera) { seenMask ??= camera.layers.mask; }, readRenderTargetPixelsAsync: async () => new Uint8Array(256 * 4)};
  const glance = createGlance({THREE: W, TSL: W.TSL, renderer, scene: new W.Scene(), cameraLayers: () => (1 | (1 << 3) | (1 << 4))});
  const optics = {projection: new W.Matrix4().toArray(), viewInverse: new W.Matrix4().toArray(), near: 0.1, far: 10, coordinateSystem: W.WebGPUCoordinateSystem};
  try { glance.draw({optics, width: 4, height: 4, layers: [3], withoutLayers: [3, 4]}); } catch { /* the stand-in renderer stops at the output stage */ }
  assert.equal(seenMask, 1 | (1 << 3), 'the scene is drawn with layer 4 cleared and layer 3 enabled');
});

test('a glance that waits for a proxy draws from where the sub is after the wait, and stops if the sub is gone', async () => {
  const {state, host} = await launched();
  let t = 0, statuses = {fire: 'awaiting-snapshot', water: 'absent'}, releases = 0;
  const renders = [];
  host.now = () => t;
  host.holdProxies = () => () => { releases++; };
  host.proxyStatuses = () => ({...statuses});
  host.renderView = options => { renders.push(options); return {proxies: {...statuses}, ready: Promise.resolve({canvas: {}, width: options.width, height: options.height})}; };
  host.sleep = async ms => { t += ms; state.cameras[0].transform.position[0] = 10; statuses = {...statuses, fire: 'drawn'}; };
  const shot = await createVantagePilot(host).run('glance', {map: false, maxSize: 64});
  assert.equal(shot.view.position[0], 10, 'the view is the sub\'s pose when it was drawn');
  assert.equal(shot.sub.pose.position[0], 10);
  statuses = {fire: 'awaiting-snapshot', water: 'absent'};
  host.sleep = async ms => { t += ms; state.cameras.length = 0; };
  await assert.rejects(() => createVantagePilot(host).run('glance', {map: false, maxSize: 64}), error => error.phase === 'no-sub');
  assert.equal(releases, 2, 'the hold is let go either way');
});

test('each frame records which proxy snapshot it drew, so a strip shows whether the flame moved on', async () => {
  const {state, host} = await launched();
  watchClock(host, state);
  let tick = 100;
  host.holdProxies = () => () => {};
  host.proxyStatuses = () => ({fire: 'drawn', water: 'absent'});
  const render = host.renderView;
  host.renderView = options => ({...render(options), proxies: {fire: 'drawn', water: 'absent'}, proxySnapshots: {fire: {writeTick: (tick += 16), fieldGeneration: 1}}});
  const strip = await createVantagePilot(host).run('watch', {seconds: 1, fps: 2, map: false});
  assert.deepEqual(strip.frames.map(frame => frame.proxySnapshots.fire.writeTick), [116, 132]);
  assert.equal(strip.proxySnapshotsSeen.fire, 2, 'two different flame snapshots across the strip');
});

test('a watch warms its proxies up before its window starts, so its first frame is not lost to a cold proxy', async () => {
  const {state, host} = await launched();
  const clock = watchClock(host, state, {drawMs: 0});
  let statuses = {fire: 'awaiting-snapshot', water: 'absent'};
  host.holdProxies = () => () => {};
  host.proxyStatuses = () => ({...statuses});
  const sleep = host.sleep;
  host.sleep = async ms => { await sleep(ms); if (host.now() >= 400) statuses = {...statuses, fire: 'drawn'}; };
  const render = host.renderView;
  host.renderView = options => ({...render(options), proxies: {...statuses}});
  const strip = await createVantagePilot(host).run('watch', {seconds: 1, fps: 2, map: false});
  assert.ok(strip.proxyWarmupMs >= 400 && strip.proxyWarmupMs < 1000, 'it waited for the snapshot, and says how long');
  assert.deepEqual(strip.frames.map(frame => frame.proxies.fire), ['drawn', 'drawn']);
  assert.deepEqual(strip.frames.map(frame => frame.atMs), [0, 500], 'the window starts after the warm-up');
  assert.ok(clock.renders.length === 2);
});
