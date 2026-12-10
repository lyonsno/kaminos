#!/usr/bin/env node
// Live witness for the agent vantage. Drives a served Kaminos page in an
// independent Chromium with the real CLI, and checks that pictures come from
// the sub rather than the operator's view, that the operator's camera comes
// back, that ordinary scene edits move the sub, and that history can undo it.
// The report is written after every phase, including on failure.
//
//   node tools/agent-vantage-witness.mjs --origin http://127.0.0.1:8317 --out DIR \
//     --playwright /path/to/playwright-core/index.mjs --browser /path/to/chrome-for-testing
import {execFile} from 'node:child_process';
import {mkdirSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {decodeScreenshotPngRgb} from './screenshot-png-rgb.mjs';
import {poseLookingAt} from '../src/agent-vantage-core.mjs';
import {sharedTabsVerdict, fireStripVerdict, proxyFreePickMapVerdict} from '../src/agent-vantage-witness-checks.mjs';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = path.join(repo, 'tools/vantage.mjs');
const options = Object.fromEntries(process.argv.slice(2).reduce((pairs, token, i, all) => {
  if (token.startsWith('--')) pairs.push([token.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
  return pairs;
}, []));
for (const name of ['origin', 'out', 'playwright', 'browser']) if (!options[name]) throw new Error(`--${name} required`);
if (/Google Chrome\.app\//.test(options.browser)) throw new Error('Use an independent Chrome for Testing or Chromium, never the operator browser');
const out = path.resolve(options.out);
mkdirSync(out, {recursive: true});
const reportPath = path.join(out, 'report.json');
const report = {schema: 'kaminos.agent-vantage-witness.v1', startedAt: new Date().toISOString(), origin: options.origin,
  requested: {browser: options.browser, playwright: options.playwright, headless: options.headed !== true},
  effective: {}, phase: null, status: 'running', checks: [], pageErrors: [], artifacts: []};
const save = () => writeFileSync(reportPath, JSON.stringify(report, null, 2));
const check = (name, ok, detail = {}) => {
  report.checks.push({name, ok: !!ok, ...detail});
  save();
  if (!ok) throw new Error(`${name} failed: ${JSON.stringify(detail)}`);
};

// Address this run's own page: other tabs may be linked to the same server.
const vantage = (...args) => new Promise(resolve => execFile(process.execPath,
  [cli, '--server', options.origin, '--out', out, '--json', ...(report.effective.pageId ? ['--page', report.effective.pageId] : []), ...args], {maxBuffer: 64 * 1024 * 1024},
  (error, stdout, stderr) => {
    let record = null;
    try { record = JSON.parse(stdout); } catch {}
    resolve({code: error ? error.code : 0, record, stderr: stderr.trim()});
  }));
async function vantageOk(...args) {
  const result = await vantage(...args);
  if (result.code !== 0 || !result.record) throw new Error(`vantage ${args.join(' ')} exited ${result.code}: ${result.stderr}`);
  for (const image of result.record.result?.images ?? []) report.artifacts.push(image.path);
  if (result.record.recordPath) report.artifacts.push(result.record.recordPath);
  return result.record;
}

// Saturated red and blue by channel dominance. "Yellow" is the sub's hull as
// the page's tone mapping renders it: a warm tan, red over green over blue.
function colors(file) {
  const {width, height, channels, pixels} = decodeScreenshotPngRgb(readFileSync(file));
  let red = 0, blue = 0, yellow = 0, first = null, varied = false;
  for (let i = 0; i < pixels.length; i += channels) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
    if (r > 70 && r > 1.6 * g && r > 1.6 * b) red++;
    if (b > 70 && b > 1.4 * r && b > 1.2 * g) blue++;
    if (r > 120 && g > 80 && b < 0.78 * g && r >= 1.05 * g && r - b > 50) yellow++;
    const value = (r << 16) | (g << 8) | b;
    if (first === null) first = value; else if (value !== first) varied = true;
  }
  const total = width * height;
  return {width, height, red: red / total, blue: blue / total, yellow: yellow / total, varied};
}
const imageOf = (record, name) => record.result.images.find(image => image.name === name)?.path;
// Hot, flame-coloured pixels: bright, red over blue, with some green (orange to yellow).
function hotShare(file) {
  const {width, height, channels, pixels} = decodeScreenshotPngRgb(readFileSync(file));
  let hot = 0;
  for (let i = 0; i < pixels.length; i += channels) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
    if (r > 150 && g > 60 && r > 1.4 * b) hot++;
  }
  return hot / (width * height);
}

// --fire: the fire proxy in the sub's own view. A real flame from a stored
// preset settles; the sub looks at it; a glance with the flame hidden is the
// baseline, then glances, a watch and the live view are drawn with it shown.
// Each must draw the flame proxy and say so, and nothing may stay held after.
async function fireWitness(page) {
  report.phase = 'fire-add'; save();
  const presetId = options['flame-preset'] || 'vsp-9ed37dbdd11c7d5da7820aa4c5526a5f37928370b1c5aa03826e72536c40d457';
  const settleSteps = Number(options['settle-steps'] || 150);
  await page.evaluate(() => window.kaminosViewportSettings.set({overlays: false, gizmos: false}));
  await page.evaluate(id => window.kaminosSceneAuthoring.addFlameEmitter(id).then(() => true), presetId);
  let steps = 0;
  for (const until = Date.now() + 300000; steps < settleSteps && Date.now() < until; await page.waitForTimeout(250)) {
    steps = await page.evaluate(() => window.__kaminosVolumePrototype?.debugState()?.simStepCount ?? 0);
  }
  check('a real flame settles from its stored preset', steps >= settleSteps, {presetId, steps, settleSteps});
  const domain = await page.evaluate(() => {
    const d = window.kaminosFlameDomain.read(), dims = window.__kaminosVolumeGridDimensions;
    const topY = Array.isArray(dims) && dims[0] > 0 ? -1 + 2 * dims[1] / dims[0] : 3, t = d.translation, k = d.scale;
    const min = [t[0] - k, t[1] - k, t[2] - k], max = [t[0] + k, t[1] + topY * k, t[2] + k];
    return {target: min.map((v, i) => (v + max[i]) / 2), size: max.map((v, i) => v - min[i])};
  });
  report.effective.fire = {presetId, steps, domain};

  report.phase = 'fire-aim'; save();
  await vantageOk('launch');
  const distance = Math.max(domain.size[1], domain.size[0]) * 1.55, [tx, ty, tz] = domain.target;
  await vantageOk('goto', String(tx + distance * 0.35), String(ty + domain.size[1] * 0.12), String(tz + distance));
  await vantageOk('look', String(tx), String(ty), String(tz));
  const required = () => page.evaluate(() => window.kaminosProxyPreview.required());

  report.phase = 'fire-glance'; save();
  await page.evaluate(() => window.kaminosViewportSettings.set({hiddenIds: ['flame-field']}));
  await page.waitForTimeout(500);
  const hidden = await vantageOk('glance', '--max-size', '640', '--no-map', '--name', 'fire-hidden');
  await page.evaluate(() => window.kaminosViewportSettings.set({hiddenIds: []}));
  await page.waitForTimeout(500);
  const shown = await vantageOk('glance', '--max-size', '640', '--no-map', '--name', 'fire-shown');
  const heldAfterGlance = await required();
  const hot = {hidden: hotShare(imageOf(hidden, 'glance')), shown: hotShare(imageOf(shown, 'glance'))};
  report.effective.fire.glance = {hidden: hidden.result.proxies, shown: shown.result.proxies, layers: shown.result.layers, omitted: shown.result.omitted, hot};
  check('with the flame hidden in the scene, a glance says so and draws no flame proxy', hidden.result.proxies?.fire === 'hidden'
    && !hidden.result.layers.some(layer => /fire/.test(layer)), {proxies: hidden.result.proxies, layers: hidden.result.layers});
  check('shown, a glance draws the flame as its proxy and says so', shown.result.proxies?.fire === 'drawn'
    && shown.result.layers.some(layer => /fire.*proxy/.test(layer)) && !shown.result.omitted.some(item => /fire/.test(item)),
    {proxies: shown.result.proxies, layers: shown.result.layers, omitted: shown.result.omitted});
  check('and the flame is visible in its picture', hot.shown > hot.hidden + 0.002, hot);
  check('a glance holds the proxies only while it draws', Object.keys(heldAfterGlance).length === 0, {required: heldAfterGlance});

  report.phase = 'fire-pick'; save();
  const picked = await vantageOk('pick', '320', String(Math.round(shown.result.image.height / 2)), '--picture', shown.recordPath);
  check('a pick on that picture lists the flame proxy as what may cover the point', picked.result.unresolved.some(item => item.id === 'fire-proxy'),
    {unresolved: picked.result.unresolved, hit: picked.result.hit});

  report.phase = 'fire-proxy-display'; save();
  // The operator's own view showing the fire as Proxy must change nothing in the sub's picture or its pick map.
  await page.evaluate(() => window.kaminosViewportSettings.set({fire: 'proxy'}));
  await page.waitForTimeout(800);
  const underProxy = await vantageOk('glance', '--max-size', '640', '--no-map', '--name', 'fire-operator-proxy');
  await page.evaluate(() => window.kaminosViewportSettings.set({fire: 'full'}));
  await page.waitForTimeout(500);
  const mapVerdict = proxyFreePickMapVerdict({pickMap: underProxy.result.pickMap, pickMapError: underProxy.result.pickMapError ?? null, image: underProxy.result.image});
  check('with the operator viewing the fire as Proxy, the sub\'s picture still has a pick map that draws no proxy', underProxy.result.proxies?.fire === 'drawn' && mapVerdict.ok,
    {proxies: underProxy.result.proxies, verdict: mapVerdict});

  report.phase = 'fire-watch'; save();
  const watched = await vantageOk('watch', '--seconds', '3', '--fps', '3', '--frames', '--max-size', '320', '--name', 'fire-watch');
  const heldAfterWatch = await required();
  report.effective.fire.watch = {frames: watched.result.frames.map(frame => ({proxies: frame.proxies, snapshots: frame.proxySnapshots})),
    seen: watched.result.proxySnapshotsSeen, layers: watched.result.layers, omitted: watched.result.omitted};
  check('every watch frame draws the flame proxy and says so', watched.result.frames.length >= 3 && watched.result.frames.every(frame => frame.proxies?.fire === 'drawn'),
    report.effective.fire.watch);
  const strip = fireStripVerdict({frames: watched.result.frames.map((frame, i) => ({...frame,
    image: readFileSync(imageOf(watched, `frame-${i + 1}`)).toString('base64')}))});
  report.effective.fire.watch.verdict = strip;
  check('the strip drew more than one fire snapshot and its pictures change (plume development after a pulse is not tested here)', strip.ok, strip);
  const sheet = imageOf(watched, 'sheet');
  report.effective.fire.watchSheet = sheet;
  check('a watch lets go of the proxies when it ends', Object.keys(heldAfterWatch).length === 0, {required: heldAfterWatch});

  report.phase = 'fire-live'; save();
  await vantageOk('live', 'on', '--fps', '4');
  await page.waitForTimeout(1500);
  const heldLive = await required();
  const panel = path.join(out, 'fire-live-panel.png');
  await page.locator('#agent-vantage-hud').screenshot({path: panel});
  report.artifacts.push(panel);
  await vantageOk('live', 'off');
  const heldOff = await required();
  check('the live view holds each proxy once while on, and nothing once off', heldLive.fire === 1 && heldLive.water === 1 && Object.keys(heldOff).length === 0,
    {on: heldLive, off: heldOff});
  await vantageOk('remove');
}
// Where a picture's red pixels are and where its pick map says the red box was
// drawn: how much they overlap, and how far apart their centres lie.
function mapAgreement(file, pickMap, n) {
  const {width, height, channels, pixels} = decodeScreenshotPngRgb(readFileSync(file));
  const ids = new Uint16Array(pickMap.width * pickMap.height), runs = pickMap.runs.split(' ').map(Number);
  for (let i = 0, at = 0; i < runs.length; at += runs[i + 2], i += 3) ids.fill(runs[i], at, at + runs[i + 2]);
  if (width !== pickMap.width || height !== pickMap.height) return {width, height, map: [pickMap.width, pickMap.height], sized: false};
  let red = 0, mapped = 0, both = 0, rx = 0, ry = 0, mx = 0, my = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * channels, r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
      const isRed = r > 70 && r > 1.6 * g && r > 1.6 * b, isMapped = ids[y * width + x] === n;
      if (isRed) { red++; rx += x; ry += y; }
      if (isMapped) { mapped++; mx += x; my += y; }
      if (isRed && isMapped) both++;
    }
  }
  return {sized: true, red, mapped, redInMap: red ? both / red : 0, mapInRed: mapped ? both / mapped : 0,
    centreGap: red && mapped ? Math.hypot(rx / red - mx / mapped, ry / red - my / mapped) / width : 1};
}
// The map paints the sub's cone teal and the operator's white over a dark ground.
function mapColors(file) {
  const {channels, pixels} = decodeScreenshotPngRgb(readFileSync(file));
  let teal = 0, white = 0;
  for (let i = 0; i < pixels.length; i += channels) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
    if (g > 150 && b > 150 && r < 0.6 * g) teal++;
    if (r > 185 && g > 185 && b > 185) white++;
  }
  return {teal, white};
}

// A minimal binary glTF: one quad, positions and indices only.
function minimalGlb() {
  const positions = new Float32Array([-0.4, 0, 0, 0.4, 0, 0, 0.4, 0.8, 0, -0.4, 0.8, 0]), indices = new Uint16Array([0, 1, 2, 0, 2, 3]);
  const bin = Buffer.concat([Buffer.from(positions.buffer), Buffer.from(indices.buffer)]);
  const json = {asset: {version: '2.0'}, scene: 0, scenes: [{nodes: [0]}], nodes: [{mesh: 0}],
    meshes: [{primitives: [{attributes: {POSITION: 0}, indices: 1}]}],
    accessors: [{bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-0.4, 0, 0], max: [0.4, 0.8, 0]},
      {bufferView: 1, componentType: 5123, count: 6, type: 'SCALAR'}],
    bufferViews: [{buffer: 0, byteOffset: 0, byteLength: 48, target: 34962}, {buffer: 0, byteOffset: 48, byteLength: 12, target: 34963}],
    buffers: [{byteLength: bin.length}]};
  const pad = (buffer, fill) => Buffer.concat([buffer, Buffer.alloc((4 - buffer.length % 4) % 4, fill)]);
  const text = pad(Buffer.from(JSON.stringify(json)), 0x20), body = pad(bin, 0);
  const chunk = (length, type) => { const head = Buffer.alloc(8); head.writeUInt32LE(length, 0); head.writeUInt32LE(type, 4); return head; };
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + text.length + 8 + body.length, 8);
  return Buffer.concat([header, chunk(text.length, 0x4e4f534a), text, chunk(body.length, 0x004e4942), body]);
}

let browser;
try {
  report.phase = 'server-identity'; save();
  const runtime = await (await fetch(new URL('/api/runtime-config', options.origin))).json();
  report.effective.server = runtime.source ?? null;
  check('the served checkout identifies itself', !!runtime.source?.commit, {source: runtime.source ?? null});

  report.phase = 'launch-browser'; save();
  const {chromium} = await import(pathToFileURL(path.resolve(options.playwright)));
  browser = await chromium.launch({executablePath: options.browser, headless: options.headed !== true,
    args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--disable-background-timer-throttling', '--disable-renderer-backgrounding']});
  report.effective.browser = {executable: options.browser, version: browser.version()};

  report.phase = 'open-page'; save();
  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  page.on('pageerror', error => { report.pageErrors.push(String(error)); });
  page.on('console', message => { if (message.type() === 'error') report.pageErrors.push(`console: ${message.text()}`); });
  await page.goto(new URL('/index.html', options.origin).href, {waitUntil: 'load'});
  await page.waitForFunction(() => window.kaminosAgentVantage && window.kaminosSceneAuthoring && window.kaminosSetCameraDebugPose, null, {timeout: 90000});
  report.effective.pageId = await page.evaluate(() => window.kaminosAgentVantage.pageId);
  report.effective.renderer = await page.evaluate(() => { const state = window.kaminosWorkbenchSceneState?.(); return state ? {backend: state.rendererBackend ?? null, adapter: state.adapter ?? null} : null; });

  report.phase = 'link'; save();
  const deadline = Date.now() + 20000;
  let linked = false;
  while (!linked && Date.now() < deadline) {
    const pages = await (await fetch(new URL('/api/vantage/pages', options.origin))).json();
    linked = pages.pages.some(entry => entry.id === report.effective.pageId && entry.connected);
    if (!linked) await new Promise(resolve => setTimeout(resolve, 200));
  }
  check('page links to the server', linked, {pageId: report.effective.pageId});

  if (options.fire) await fireWitness(page);
  else {

  report.phase = 'arrange'; save();
  const scene = await page.evaluate(() => {
    const edit = window.kaminosSceneAuthoring;
    const red = edit.addMesh('box', {width: 1, height: 1, depth: 1});
    edit.setMaterial(red, {color: '#d01818', roughness: 0.6});
    window.kaminosSetSceneObjectTransform(red, {position: [0, 0.5, 0]});
    window.renameSceneObject(red, 'Witness red');
    const blue = edit.addMesh('box', {width: 1, height: 1, depth: 1});
    edit.setMaterial(blue, {color: '#1a3ee0', roughness: 0.6});
    window.kaminosSetSceneObjectTransform(blue, {position: [8, 0.5, 0]});
    window.renameSceneObject(blue, 'Witness blue');
    window.selectSceneObject?.(blue);
    window.kaminosSetCameraDebugPose({position: [8, 1.2, 3.5], target: [8, 0.5, 0]});
    window._kaminosDirty?.();
    return {red, blue};
  });
  report.effective.scene = scene;
  await page.waitForTimeout(800);

  report.phase = 'launch-sub'; save();
  const launched = await vantageOk('launch');
  check('launch creates the sub as a camera object', launched.result.created === true && launched.result.sub.id === 'vantage-bebop', {sub: launched.result.sub});
  const debug = await page.evaluate(() => window.kaminosSceneObjectDebugState().find(object => object.id === 'vantage-bebop'));
  check('the sub is an ordinary scene object', debug?.type === 'camera', {debug});

  report.phase = 'snap-red'; save();
  await vantageOk('goto', '0', '1.2', '3', '--look', 'Witness red');
  await page.waitForFunction(() => document.querySelector('#agent-vantage-hud canvas')?.hidden === false, null, {timeout: 10000});
  const before = await page.evaluate(() => window.kaminosCameraDebugState());
  const snapRed = await vantageOk('snap', '--annotate', '--name', 'red');
  const after = await page.evaluate(() => window.kaminosCameraDebugState());
  const redColors = colors(imageOf(snapRed, 'snap'));
  report.effective.snapRed = {route: snapRed.result.route, layers: snapRed.result.layers, colors: redColors, deviation: snapRed.result.viewDeviation};
  check('snap from the sub shows the red box it looks at', redColors.varied && redColors.red > 0.05 && redColors.blue < 0.005, redColors);
  check('snap names the red box in view and not the blue one',
    snapRed.result.objects.inView.some(object => object.id === scene.red) && !snapRed.result.objects.inView.some(object => object.id === scene.blue),
    {inView: snapRed.result.objects.inView.map(object => object.label)});
  check('the operator camera is restored exactly',
    before.position.every((v, i) => Math.abs(v - after.position[i]) < 1e-9) && before.target.every((v, i) => Math.abs(v - after.target[i]) < 1e-9),
    {before: {position: before.position, target: before.target}, after: {position: after.position, target: after.target}});
  check('the sub hides itself from its own picture', redColors.yellow < 0.002, {yellow: redColors.yellow});
  const panelInPicture = mapColors(imageOf(snapRed, 'snap'));
  check("the sub's own map panel is not in its picture", panelInPicture.teal < 20, panelInPicture);

  report.phase = 'peek-blue'; save();
  const peek = await vantageOk('peek', '--clean', '--name', 'operator');
  const peekColors = colors(imageOf(peek, 'peek'));
  report.effective.peek = {route: peek.result.route, colors: peekColors};
  check('peek shows the operator view of the blue box', peekColors.blue > 0.05 && peekColors.red < 0.005, peekColors);

  report.phase = 'pick'; save();
  // Every picture keeps a pick map: the renderer's record of which object it drew at each pixel.
  const redRow = snapRed.result.pickMap?.objects?.find(row => row.id === scene.red);
  check('the red snap keeps a pick map that names the red box', !!redRow, {pickMapError: snapRed.result.pickMapError ?? null,
    objects: snapRed.result.pickMap?.objects?.map(row => row.id ?? row.name)});
  const depthFile = snapRed.result.pickMap?.depth?.path, depthBytes = depthFile ? statSync(depthFile).size : 0;
  check('the red snap keeps its depth beside it, one float per pixel, and records the camera\'s far plane',
    depthBytes === snapRed.result.pickMap.width * snapRed.result.pickMap.height * 4 && Number.isFinite(snapRed.result.optics?.far),
    {depthFile, depthBytes, far: snapRed.result.optics?.far});
  const agreement = mapAgreement(imageOf(snapRed, 'snap'), snapRed.result.pickMap, redRow?.n);
  report.effective.pickMapAgreement = agreement;
  check('the pick map lies over the picture: its red box is where the picture is red', agreement.sized && agreement.redInMap > 0.97
    && agreement.mapInRed > 0.6 && agreement.centreGap < 0.01, agreement);
  // A pixel of a kept picture, picked later, names what that picture drew.
  const middle = record => [String(record.result.image.width / 2), String(record.result.image.height / 2)];
  const pickRed = await vantageOk('pick', ...middle(snapRed), '--picture', snapRed.recordPath);
  check('a pick on the red snap names the red box the picture drew under its centre', pickRed.result.from === 'picture'
    && pickRed.result.referent === 'pictured' && pickRed.result.hit?.id === scene.red && pickRed.result.hit.authority === 'exact'
    && pickRed.result.hit.point?.length === 3, {hit: pickRed.result.hit});
  // The red box is a unit box at (0, 0.5, 0): the sub sees its front face, z = 0.5.
  const onRedFace = point => !!point && Math.abs(point[2] - 0.5) < 2e-3 && Math.abs(point[0]) < 0.5 && point[1] > 0 && point[1] < 1;
  check('its point is the one the picture drew, from its depth, on the red box\'s front face, and the mesh agrees with it',
    pickRed.result.hit?.pointBasis === 'depth' && pickRed.result.hit.surfaceBasis === 'recast-agrees' && onRedFace(pickRed.result.hit.point),
    {point: pickRed.result.hit?.point, pointBasis: pickRed.result.hit?.pointBasis, surfaceBasis: pickRed.result.hit?.surfaceBasis});
  // What a note anchor keeps from the pick, and a recheck of it against the scene as it is now.
  const redAnchor = path.join(out, 'red-anchor.json');
  writeFileSync(redAnchor, JSON.stringify(pickRed));
  const recheckRed = await vantageOk('recheck', '--anchor', redAnchor);
  check('a pick gives an anchor its geometry identity, entry matrix and entry-frame normal, and a recheck finds the same geometry',
    !!pickRed.result.hit.geometry?.identity?.sample && pickRed.result.hit.entryMatrix?.length === 16 && pickRed.result.hit.localNormal?.length === 3
    && recheckRed.result.now === 'present' && recheckRed.result.status === 'same', {hit: pickRed.result.hit, recheck: recheckRed.result});
  const pickBlue = await vantageOk('pick', '0.5', '0.5', '--from', 'operator');
  check('a live pick at the centre of the operator view names the blue box the renderer draws there, with a point on it from its depth',
    pickBlue.result.referent === 'rendered' && pickBlue.result.hit?.id === scene.blue && pickBlue.result.hit.pointBasis === 'depth'
    && Math.abs((pickBlue.result.hit.point?.[2] ?? 0) - 0.5) < 2e-3 && pickBlue.result.hit.normal?.length === 3, {hit: pickBlue.result.hit});
  const pickNothing = await vantageOk('pick', '0.5', '0.02', '--from', 'operator');
  check('a pick above everything names no scene object', pickNothing.result.hit === null, {hit: pickNothing.result.hit, drawn: pickNothing.result.drawn});
  // The red box moves after the picture; a pick on that picture still names it, cast where the picture drew it.
  await page.evaluate(id => window.kaminosSetSceneObjectTransform(id, {position: [0, 0.5, -3]}), scene.red);
  const pickMoved = await vantageOk('pick', ...middle(snapRed), '--picture', snapRed.recordPath);
  await page.evaluate(id => window.kaminosSetSceneObjectTransform(id, {position: [0, 0.5, 0]}), scene.red);
  const samePoint = (a, b) => !!a && !!b && a.every((value, i) => Math.abs(value - b[i]) < 1e-6);
  check('after the red box moves, a pick on the old picture still names it, with the point the picture drew',
    pickMoved.result.hit?.id === scene.red && pickMoved.result.hit.authority === 'exact' && pickMoved.result.hit.now === 'present'
    && pickMoved.result.hit.geometry?.status === 'same' && samePoint(pickMoved.result.hit.point, pickRed.result.hit.point),
    {hit: pickMoved.result.hit, before: pickRed.result.hit.point});
  const capturing = await page.evaluate(async () => ({now: window.kaminosAgentVantage.capturing(), idle: await window.kaminosAgentVantage.idle().then(() => true)}));
  check('the page says when no picture holds the camera', capturing.now === false && capturing.idle === true, capturing);

  report.phase = 'glance'; save();
  // The sub's view from its own camera: the operator's view is never borrowed.
  const beforeGlance = await page.evaluate(() => ({camera: window.kaminosCameraDebugState(), view: window.kaminosAgentVantage.capturing()}));
  const glance = await vantageOk('glance', '--name', 'glance');
  const afterGlance = await page.evaluate(() => window.kaminosCameraDebugState());
  const glanceColors = colors(imageOf(glance, 'glance'));
  report.effective.glance = {route: glance.result.route, colors: glanceColors, omitted: glance.result.omitted};
  check('a glance shows the red box from the sub\'s own camera', glance.result.route === 'own-camera' && glanceColors.varied && glanceColors.red > 0.05, glanceColors);
  check('and the operator\'s camera never moved', ['position', 'target'].every(key => beforeGlance.camera[key].every((v, i) => Math.abs(v - afterGlance[key][i]) < 1e-12)),
    {before: beforeGlance.camera, after: afterGlance});
  // Same sub pose as the red snap: the glance should match the borrowed picture's colour pixel for pixel, within a few
  // levels (no ambient occlusion). A glance missing tone mapping differed by about 17 levels on average.
  const glanceMatch = (() => {
    const snapPx = decodeScreenshotPngRgb(readFileSync(imageOf(snapRed, 'snap'))), glancePx = decodeScreenshotPngRgb(readFileSync(imageOf(glance, 'glance')));
    let total = 0, count = 0;
    for (let y = 0; y < snapPx.height; y += 2) {
      for (let x = 0; x < snapPx.width; x += 2) {
        const i = (y * snapPx.width + x) * snapPx.channels;
        const gx = Math.min(glancePx.width - 1, Math.floor((x + 0.5) * glancePx.width / snapPx.width)), gy = Math.min(glancePx.height - 1, Math.floor((y + 0.5) * glancePx.height / snapPx.height));
        const j = (gy * glancePx.width + gx) * glancePx.channels;
        for (let c = 0; c < 3; c++) total += Math.abs(snapPx.pixels[i + c] - glancePx.pixels[j + c]);
        count += 3;
      }
    }
    return {meanAbsoluteDifference: total / count};
  })();
  report.effective.glanceVersusSnap = glanceMatch;
  check('the glance matches the borrowed snap of the same view in colour and exposure', glanceMatch.meanAbsoluteDifference < 6, glanceMatch);
  const pickGlance = await vantageOk('pick', ...middle(glance), '--picture', glance.recordPath);
  check('a pick on the glance names the red box, at the point the glance drew', pickGlance.result.hit?.id === scene.red && pickGlance.result.hit.pointBasis === 'depth'
    && Math.abs(pickGlance.result.hit.point[2] - 0.5) < 2e-3, {hit: pickGlance.result.hit});

  report.phase = 'live'; save();
  // The live view in the sub's panel: frames arrive, they show the sub's view, and the operator's frame rate holds.
  const frameRate = () => page.evaluate(async () => {
    const start = window.kaminosSceneObjectDebugState ? performance.now() : 0, frames = await new Promise(done => {
      let count = 0; const until = performance.now() + 3000;
      const step = () => { count++; if (performance.now() < until) requestAnimationFrame(step); else done(count); };
      requestAnimationFrame(step);
    });
    return frames / ((performance.now() - start) / 1000);
  });
  const fpsOff = await frameRate();
  const liveOn = await vantageOk('live', 'on', '--fps', '4');
  const fpsOn = await frameRate();
  const liveFrame = await page.evaluate(() => {
    const canvas = document.querySelector('#agent-vantage-hud .vantage-live');
    if (!canvas || canvas.hidden) return {shown: false};
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let red = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] > 70 && data[i] > 1.6 * data[i + 1] && data[i] > 1.6 * data[i + 2]) red++;
    return {shown: true, frame: Number(canvas.dataset.frame), red: red / (data.length / 4), width: canvas.width, height: canvas.height};
  });
  const panelShot = path.join(out, 'live-panel.png');
  await page.locator('#agent-vantage-hud').screenshot({path: panelShot});
  report.artifacts.push(panelShot);
  const liveOff = await vantageOk('live', 'off');
  report.effective.live = {fpsOff, fpsOn, frame: liveFrame, state: liveOff.result.live};
  check('the live view puts frames from the sub\'s camera in its panel', liveOn.result.live.on && liveFrame.shown && liveFrame.frame >= 8 && liveFrame.red > 0.02, liveFrame);
  check('and the operator\'s frame rate holds while it runs', fpsOn >= 0.8 * fpsOff, {fpsOff, fpsOn});
  check('live off stops it and reports what it cost', liveOff.result.live.on === false && liveOff.result.live.frames >= 8 && Number.isFinite(liveOff.result.live.drawMs), liveOff.result.live);

  report.phase = 'watch'; save();
  // A film strip from the sub's own camera while the red box moves, ended by a page event. The strip must show the
  // motion, end one frame after the event, and leave the operator's frame rate where it was.
  const redCentre = file => {
    const {width, height, channels, pixels} = decodeScreenshotPngRgb(readFileSync(file));
    let sx = 0, sy = 0, n = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = (y * width + x) * channels, r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
      if (r > 70 && r > 1.6 * g && r > 1.6 * b) { sx += x; sy += y; n++; }
    }
    return n ? {x: sx / n / width, y: sy / n / height, share: n / (width * height)} : null;
  };
  const watching = vantage('watch', '--seconds', '10', '--fps', '4', '--until', 'witness-fell', '--after', '0.75', '--frames', '--name', 'watch');
  const during = await page.evaluate(async id => {
    // Begin moving the box once the watch has drawn its first frame, however long the command took to arrive.
    const begun = performance.now() + 30000;
    while (!(window.kaminosAgentVantage.watching()?.frames >= 1)) {
      if (performance.now() > begun) throw new Error('The watch never started');
      await new Promise(done => setTimeout(done, 20));
    }
    let frames = 0;
    const start = performance.now();
    await new Promise(done => {
      const step = () => {
        frames++;
        const t = Math.min(1, (performance.now() - start) / 1500);
        window.kaminosSetSceneObjectTransform(id, {position: [1.2 * t, 0.5, 0]});
        if (t < 1) requestAnimationFrame(step); else done();
      };
      requestAnimationFrame(step);
    });
    const fps = frames / ((performance.now() - start) / 1000);
    window.dispatchEvent(new CustomEvent('kaminos:witness-fell', {detail: {box: id, x: 1.2}}));
    return {fps};
  }, scene.red);
  const watched = await watching;
  if (watched.code !== 0 || !watched.record) throw new Error(`vantage watch exited ${watched.code}: ${watched.stderr}`);
  for (const image of watched.record.result?.images ?? []) report.artifacts.push(image.path);
  report.artifacts.push(watched.record.recordPath);
  await page.evaluate(id => window.kaminosSetSceneObjectTransform(id, {position: [0, 0.5, 0]}), scene.red);
  const strip = watched.record.result, stripFrames = strip.images.filter(image => /^frame-/.test(image.name));
  const centres = stripFrames.map(image => redCentre(image.path));
  const firstRed = centres[0], lastRed = centres.at(-1);
  report.effective.watch = {ended: strip.ended, event: strip.event, missedTicks: strip.missedTicks, frames: strip.frames.map(frame => frame.atMs),
    centres, fpsDuring: during.fps, fpsOff, image: strip.image};
  const afterEvent = strip.frames.filter(frame => frame.atMs >= strip.event?.atMs);
  check('watch ends on the page event, carrying what it said, and keeps watching for --after past it', strip.ended === 'event' && strip.event?.name === 'witness-fell'
    && strip.event.detail?.box === scene.red && afterEvent.length >= 3 && afterEvent.at(-1).atMs >= strip.event.atMs + 400
    && afterEvent.every(frame => frame.atMs < strip.event.atMs + 750 + 250), {...report.effective.watch, afterEvent: afterEvent.map(frame => frame.atMs)});
  check('its frames come from the sub\'s own camera and each keeps a pick map', strip.route === 'own-camera' && strip.frames.length >= 6
    && strip.frames.every(frame => frame.pickMap && frame.optics), {frames: strip.frames.length});
  check('the strip shows the red box moving', !!firstRed && !!lastRed && Math.hypot(lastRed.x - firstRed.x, lastRed.y - firstRed.y) > 0.05, {firstRed, lastRed});
  check('and the operator\'s frame rate holds while it watches', during.fps >= 0.8 * fpsOff, {fpsOff, fpsDuring: during.fps});
  const windowed = await vantageOk('watch', '--seconds', '1', '--fps', '2', '--name', 'watch-window');
  check('without --until a watch ends at the end of its window', windowed.result.ended === 'window' && windowed.result.frames.length === 2
    && windowed.result.frames.every((frame, i) => Math.abs(frame.atMs - i * 500) < 250), windowed.result.frames.map(frame => frame.atMs));

  report.phase = 'map'; save();
  const snapMap = mapColors(imageOf(snapRed, 'map'));
  check('a picture carries a map with both view cones', snapMap.teal > 50 && snapMap.white > 50, snapMap);
  const map = await vantageOk('map', '--size', '320', '--name', 'map');
  check('map paints the scene on request', !!imageOf(map, 'map') && map.result.images[0].width === 640, {width: map.result.images[0].width});
  const sketch = await vantageOk('sketch');
  check('sketch names both boxes and the sub without drawing',
    [scene.red, scene.blue].every(id => sketch.result.objects.some(object => object.id === id)) && sketch.result.subs.some(sub => sub.id === 'vantage-bebop'),
    {objects: sketch.result.objects.map(object => object.label), subs: sketch.result.subs.map(sub => sub.label)});

  report.phase = 'operator-places-sub'; save();
  const placed = poseLookingAt([8, 1.2, 3], [8, 0.5, 0]);
  await page.evaluate(pose => window.kaminosSetSceneObjectTransform('vantage-bebop', pose), placed);
  const snapBlue = await vantageOk('snap', '--name', 'placed');
  const blueColors = colors(imageOf(snapBlue, 'snap'));
  check('a scene edit of the sub changes what it sees', blueColors.blue > 0.05 && blueColors.red < 0.005, blueColors);

  report.phase = 'undo'; save();
  await page.evaluate(() => window.kaminosSceneEdits.undo());
  const snapUndone = await vantageOk('snap', '--name', 'undone');
  const undoneColors = colors(imageOf(snapUndone, 'snap'));
  check('undo returns the sub to its previous view', undoneColors.red > 0.05 && undoneColors.blue < 0.005, undoneColors);

  report.phase = 'operator-sees-sub'; save();
  const subPose = (await vantageOk('status')).result.subs[0].pose;
  await page.evaluate(([x, y, z]) => window.kaminosSetCameraDebugPose({position: [x + 0.5, y + 0.25, z + 0.6], target: [x, y, z]}), subPose.position);
  await page.waitForTimeout(300);
  const glyph = await vantageOk('peek', '--name', 'sub-in-view');
  const glyphColors = colors(imageOf(glyph, 'peek'));
  check('the operator sees the sub in the scene', glyphColors.yellow > 0.01, {yellow: glyphColors.yellow});

  report.phase = 'burst'; save();
  const burst = await vantageOk('burst', '--count', '4', '--interval', '120', '--name', 'motion');
  check('burst returns a four-frame contact sheet', burst.result.frames.length === 4 && !!imageOf(burst, 'sheet'), {frames: burst.result.frames.length});

  report.phase = 'camera-view-held'; save();
  // With an ordinary active scene camera, Numpad 0 would enter camera view and
  // save the current (borrowed) view as the operator's. The capture holds it off.
  await page.evaluate(() => window.kaminosSceneCameras.createFromView('Witness hero'));
  await page.evaluate(() => window.kaminosSetCameraDebugPose({position: [3, 1.6, 5], target: [4, 0.5, 0]}));
  const beforeHold = await page.evaluate(() => window.kaminosCameraDebugState());
  const held = vantage('burst', '--count', '6', '--interval', '200', '--name', 'held');
  await page.waitForFunction(() => document.getElementById('composition-capture')?.disabled === true, null, {timeout: 15000});
  const pressed = await page.evaluate(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', {code: 'Numpad0', key: '0', bubbles: true, cancelable: true}));
    return window.kaminosSceneCameras.state().mode;
  });
  const heldResult = await held;
  check('the held burst completes', heldResult.code === 0, {code: heldResult.code, stderr: heldResult.stderr});
  const afterHold = await page.evaluate(() => ({mode: window.kaminosSceneCameras.state().mode, camera: window.kaminosCameraDebugState()}));
  const sameView = (a, b) => a.position.every((v, i) => Math.abs(v - b.position[i]) < 1e-9) && a.target.every((v, i) => Math.abs(v - b.target[i]) < 1e-9);
  check('Numpad 0 cannot enter camera view while the sub holds the viewport', pressed === 'user' && afterHold.mode === 'user', {pressed, after: afterHold.mode});
  check('the operator view is restored after the held burst', sameView(beforeHold, afterHold.camera), {before: beforeHold.position, after: afterHold.camera.position});
  await page.evaluate(() => { window.kaminosSceneCameras.enter(); window.kaminosSceneCameras.leave(); });
  const afterLeave = await page.evaluate(() => window.kaminosCameraDebugState());
  check('leaving camera view later returns to the operator view, not the sub view', sameView(beforeHold, afterLeave), {before: beforeHold.position, after: afterLeave.position});

  report.phase = 'import-during-capture'; save();
  // An ordinary GLB import must survive a capture that is holding the viewport.
  const importing = vantage('burst', '--count', '8', '--interval', '300', '--name', 'import');
  await page.waitForFunction(() => document.getElementById('composition-capture')?.disabled === true, null, {timeout: 15000});
  const imported = await page.evaluate(async base64 => {
    const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
    const file = new File([bytes], 'witness-import.glb', {type: 'model/gltf-binary'});
    try {
      const id = await window.kaminosSceneAuthoring.importMesh(file);
      return {id, heldAtArrival: document.getElementById('composition-capture').disabled};
    } catch (error) { return {error: error.message}; }
  }, minimalGlb().toString('base64'));
  const importBurst = await importing;
  check('the burst around the import completes', importBurst.code === 0, {code: importBurst.code, stderr: importBurst.stderr});
  const registered = await page.evaluate(() => window.kaminosSceneObjectDebugState().filter(object => object.label === 'witness-import').length);
  check('an import that lands during a capture registers exactly once', !imported.error && imported.heldAtArrival === true && registered === 1, {imported, registered});

  report.phase = 'editor-input-held'; save();
  // While the sub borrows the viewport, transform and framing keys and clicks
  // on the canvas wait; afterwards navigation and transforms work as before.
  await page.evaluate(() => window.kaminosSetCameraDebugPose({position: [8, 1.2, 3.5], target: [8, 0.5, 0]}));
  await page.evaluate(id => window.kaminosSelection.set([id], id), scene.blue);
  const centre = await page.evaluate(() => {
    const rect = document.getElementById('kaminos-host-renderer-canvas').getBoundingClientRect(), x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    const hit = document.elementFromPoint(x, y);
    return {x, y, hit: hit ? `${hit.tagName.toLowerCase()}#${hit.id}` : null};
  });
  report.effective.canvasHit = centre.hit;
  await page.mouse.move(centre.x, centre.y);
  const keysHeld = vantage('burst', '--count', '6', '--interval', '200', '--name', 'keys-held');
  await page.waitForFunction(() => document.getElementById('composition-capture')?.disabled === true, null, {timeout: 15000});
  await page.keyboard.press('g');
  await page.keyboard.press('f');
  const duringKeys = await page.evaluate(() => ({held: document.getElementById('composition-capture').disabled,
    modal: window.kaminosPlacementDebugState().modal?.operation ?? null, hud: document.getElementById('scene-edit-hud')?.textContent ?? null}));
  const keysResult = await keysHeld;
  check('a burst with transform and framing keys pressed during it completes', keysResult.code === 0, {code: keysResult.code, stderr: keysResult.stderr});
  check('transform and framing keys wait while the sub holds the viewport', duringKeys.held && duringKeys.modal === null, duringKeys);
  const afterKeys = await page.evaluate(() => window.kaminosPlacementDebugState().controlsEnabled);
  await page.keyboard.press('g');
  const resumed = await page.evaluate(() => window.kaminosPlacementDebugState().modal?.operation ?? null);
  await page.keyboard.press('Escape');
  const settled = await page.evaluate(() => ({modal: window.kaminosPlacementDebugState().modal, controls: window.kaminosPlacementDebugState().controlsEnabled}));
  check('afterwards navigation is on and the same key starts a transform', afterKeys === true && resumed === 'translate' && settled.modal === null && settled.controls === true,
    {afterKeys, resumed, settled});
  await page.evaluate(() => window.kaminosSelection.clear());
  const clickHeld = vantage('burst', '--count', '6', '--interval', '200', '--name', 'click-held');
  await page.waitForFunction(() => document.getElementById('composition-capture')?.disabled === true, null, {timeout: 15000});
  await page.mouse.click(centre.x, centre.y);
  const duringClick = await page.evaluate(() => ({held: document.getElementById('composition-capture').disabled, selection: window.kaminosSelection.read().ids}));
  const clickResult = await clickHeld;
  check('a burst with a canvas click during it completes', clickResult.code === 0, {code: clickResult.code, stderr: clickResult.stderr});
  const heldSelection = await page.evaluate(() => window.kaminosSelection.read().ids);
  check('a click on the canvas waits while the sub holds the viewport', duringClick.held && duringClick.selection.length === 0 && heldSelection.length === 0,
    {duringClick, after: heldSelection});
  await page.mouse.click(centre.x, centre.y);
  const clicked = await page.evaluate(() => window.kaminosSelection.read().ids);
  check('the same click selects the box once the picture is done', clicked.includes(scene.blue), {clicked});

  report.phase = 'box-and-views-held'; save();
  // Box selection, saved camera views and framing act through the camera too.
  // A picture waits for an armed box; during a picture they wait for it.
  const boxAround = async ({x, y}) => {
    await page.mouse.move(x - 90, y - 90);
    await page.mouse.down();
    await page.mouse.move(x + 90, y + 90, {steps: 6});
    await page.mouse.up();
  };
  await page.evaluate(() => window.kaminosSelection.clear());
  await page.mouse.move(centre.x, centre.y);
  await page.keyboard.press('b');
  const refusedForBox = await vantage('snap', '--name', 'box-armed');
  check('a picture waits while a box selection is armed', refusedForBox.code === 1 && /box selection/i.test(refusedForBox.stderr),
    {code: refusedForBox.code, stderr: refusedForBox.stderr});
  await page.keyboard.press('Escape');
  const viewsBefore = await page.evaluate(() => window.kaminosCameraViews.read().items.length);
  const operatorBeforeBurst = await page.evaluate(() => window.kaminosCameraDebugState());
  const boxHeld = vantage('burst', '--count', '10', '--interval', '300', '--name', 'box-held');
  await page.waitForFunction(() => document.getElementById('composition-capture')?.disabled === true, null, {timeout: 15000});
  await page.keyboard.press('b');
  const armedDuringHold = await page.evaluate(() => window.kaminosSelection.boxing());
  await boxAround(centre);
  // The sub panel is exempt from the hold; a drag on it must not box-select the scene.
  const panelCentre = await page.evaluate(() => { const r = document.querySelector('#agent-vantage-hud canvas').getBoundingClientRect(); return {x: r.left + r.width / 2, y: r.top + r.height / 2}; });
  await page.mouse.move(panelCentre.x - 40, panelCentre.y - 30);
  await page.mouse.down();
  await page.mouse.move(panelCentre.x + 40, panelCentre.y + 30, {steps: 4});
  await page.mouse.up();
  // A dialog over the canvas keeps working, and another tool's Frame button waits.
  const naming = page.evaluate(() => window.saveSceneAs({promptName: true}));
  await page.waitForSelector('[data-file-name-cancel]', {timeout: 5000});
  const cancelAt = await page.evaluate(() => { const r = document.querySelector('[data-file-name-cancel]').getBoundingClientRect(), canvas = document.getElementById('kaminos-host-renderer-canvas').getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2; return {x, y, overCanvas: x >= canvas.left && x <= canvas.right && y >= canvas.top && y <= canvas.bottom}; });
  await page.mouse.click(cancelAt.x, cancelAt.y);
  const dialog = await page.evaluate(() => ({closed: !document.querySelector('.file-name-prompt'), held: document.getElementById('composition-capture').disabled}));
  const named = await naming;
  await page.evaluate(() => document.getElementById('volume-fit-camera').click());
  const duringBox = await page.evaluate(() => {
    let saved = null, framed = null;
    try { window.kaminosCameraViews.save('Saved during a picture'); saved = 'saved'; } catch (error) { saved = error.message; }
    framed = window.kaminosFrameSelected();
    return {held: document.getElementById('composition-capture').disabled, selection: window.kaminosSelection.read().ids, saved, framed};
  });
  const boxResult = await boxHeld;
  await page.keyboard.press('Escape');
  const cameraAfterFrame = await page.evaluate(() => window.kaminosCameraDebugState());
  check('a burst with boxes drawn, a dialog used and a tool Frame button pressed during it completes, so Frame moved nothing', boxResult.code === 0, {code: boxResult.code, stderr: boxResult.stderr});
  const viewsAfter = await page.evaluate(() => window.kaminosCameraViews.read().items.length);
  check('B arms no box during a picture, and boxes on the canvas or the sub panel select nothing',
    armedDuringHold === false && duringBox.held && duringBox.selection.length === 0
    && (await page.evaluate(() => window.kaminosSelection.read().ids)).length === 0, {armedDuringHold, ...duringBox});
  check('a dialog over the canvas keeps working during a picture', cancelAt.overCanvas && dialog.held && dialog.closed && !named,
    {cancelAt, dialog, named});
  check('saving or framing a view waits while the sub holds the viewport',
    duringBox.saved === 'The agent sub is taking a picture' && duringBox.framed === false && viewsAfter === viewsBefore
    && sameView(operatorBeforeBurst, cameraAfterFrame), {...duringBox, viewsBefore, viewsAfter});
  await page.mouse.move(centre.x, centre.y);
  await page.keyboard.press('b');
  await boxAround(centre);
  const boxed = await page.evaluate(() => window.kaminosSelection.read().ids);
  const savedAfter = await page.evaluate(() => { window.kaminosCameraViews.save('Saved after the picture'); return window.kaminosCameraViews.read().items.length; });
  check('afterwards the same box selects the box and the view saves', boxed.includes(scene.blue) && savedAfter === viewsBefore + 1, {boxed, savedAfter});

  report.phase = 'scene-camera-map'; save();
  // Looking through the sub with a zoomed camera frame: the operator's
  // effective projection reaches the sketch, and the panel map follows it.
  await page.evaluate(() => { window.kaminosSceneCameras.setActive('vantage-bebop'); window.kaminosSceneCameras.enter(); });
  await page.waitForTimeout(900);
  const panel = () => page.evaluate(() => document.querySelector('#agent-vantage-hud canvas').toDataURL());
  const framedBefore = (await vantageOk('sketch')).result.operator.optics?.projection ?? null;
  const panelBefore = await panel();
  await page.evaluate(() => window.kaminosSceneCameras.zoomFrame(1.6));
  await page.waitForTimeout(900);
  const framedAfter = (await vantageOk('sketch')).result.operator.optics?.projection ?? null;
  const panelAfter = await panel();
  await page.evaluate(() => window.kaminosSceneCameras.leave());
  check('the sketch carries the projection the camera frame renders with',
    !!framedBefore && !!framedAfter && framedBefore.some((value, i) => Math.abs(value - framedAfter[i]) > 1e-6), {framedBefore, framedAfter});
  check('a frame zoom alone repaints the map panel', panelBefore !== panelAfter, {changed: panelBefore !== panelAfter});

  report.phase = 'pick-after-removal'; save();
  // The red box is removed: the old picture still names what it drew, and today's sub view does not show it.
  await page.evaluate(id => window.removeSceneObject(id), scene.red);
  await page.waitForTimeout(300);
  const pickGone = await vantageOk('pick', ...middle(snapRed), '--picture', snapRed.recordPath);
  const liveGone = await vantageOk('pick', '0.5', '0.5');
  check('after the red box is removed, the old picture still names it, says it is gone, and keeps the point it drew',
    pickGone.result.hit?.id === scene.red && pickGone.result.hit.now === 'missing' && pickGone.result.hit.pointBasis === 'depth'
    && samePoint(pickGone.result.hit.point, pickRed.result.hit.point), {hit: pickGone.result.hit});
  check('and a live pick through the same sub view no longer names it', liveGone.result.referent === 'rendered' && liveGone.result.hit?.id !== scene.red,
    {hit: liveGone.result.hit, drawn: liveGone.result.drawn});
  const recheckGone = await vantageOk('recheck', '--anchor', redAnchor);
  check('and a recheck of its anchor says it is no longer in the scene', recheckGone.result.now === 'missing' && recheckGone.result.status === null, recheckGone.result);

  report.phase = 'shared-link'; save();
  // Tabs in one browser profile share its few connections to a server (six over HTTP/1.1). Eight tabs,
  // half of them hidden, then one more page: every one must be linked by its own id on the shared hub,
  // and an agent must reach a hidden tab. Notes are off here, so only the vantage link is measured.
  const shared = await browser.newContext({viewport: {width: 800, height: 600}});
  const tabUrl = new URL('/index.html?notes=0', options.origin).href;
  const vantageId = tab => tab.waitForFunction(() => window.kaminosAgentVantage?.pageId, null, {timeout: 30000}).then(handle => handle.jsonValue(), () => null);
  const hide = () => {
    Object.defineProperty(document, 'visibilityState', {configurable: true, get: () => 'hidden'});
    Object.defineProperty(document, 'hidden', {configurable: true, get: () => true});
  };
  try {
    const tabIds = [], hiddenIds = [];
    for (let i = 0; i < 8; i++) {
      const tab = await shared.newPage();
      if (i % 2) await tab.addInitScript(hide);
      await tab.goto(tabUrl, {waitUntil: 'domcontentloaded', timeout: 30000});
      const id = await vantageId(tab);
      tabIds.push(id);
      if (i % 2) hiddenIds.push(id);
    }
    const fresh = await shared.newPage(), started = Date.now();
    const loaded = await fresh.goto(tabUrl, {waitUntil: 'domcontentloaded', timeout: 15000}).then(() => true, () => false);
    const loadMs = Date.now() - started, freshId = loaded ? await vantageId(fresh) : null;
    const pagesNow = async () => (await (await fetch(new URL('/api/vantage/pages', options.origin))).json()).pages;
    let pages = await pagesNow(), verdict = sharedTabsVerdict({tabIds, freshId, pages});
    for (const until = Date.now() + 20000; !verdict.ok && Date.now() < until; verdict = sharedTabsVerdict({tabIds, freshId, pages})) {
      await new Promise(done => setTimeout(done, 250));
      pages = await pagesNow();
    }
    const reach = hiddenIds[0] ? await vantage('status', '--page', hiddenIds[0]) : {code: null};
    report.effective.sharedLink = {tabIds, hiddenIds, loaded, loadMs, freshId, verdict,
      pages: pages.filter(page => [...tabIds, freshId].includes(page.id)).map(({id, connected, hub, visible}) => ({id, connected, hub, visible})),
      hiddenCommand: {code: reach.code, page: reach.record?.page?.id ?? null, stderr: reach.stderr || null}};
    check('eight tabs, half hidden, and one more page all load and link by their own ids on one shared hub',
      loaded && verdict.ok, report.effective.sharedLink);
    check('an agent command reaches a hidden tab and is answered', reach.code === 0 && reach.record?.page?.id === hiddenIds[0], report.effective.sharedLink.hiddenCommand);
  } finally { await shared.close(); }

  report.phase = 'remove'; save();
  await vantageOk('remove');
  const remaining = await page.evaluate(() => window.kaminosSceneObjectDebugState().some(object => object.id === 'vantage-bebop'));
  check('remove takes the sub out of the scene', !remaining);

  }
  report.phase = 'complete';
  report.status = report.pageErrors.length ? 'passed-with-page-errors' : 'passed';
} catch (error) {
  report.status = 'failed';
  report.error = error.stack || String(error);
} finally {
  report.finishedAt = new Date().toISOString();
  save();
  await browser?.close();
  console.log(JSON.stringify({status: report.status, phase: report.phase, report: reportPath, checks: report.checks.map(c => `${c.ok ? 'ok' : 'FAIL'} ${c.name}`)}, null, 2));
  process.exit(report.status === 'failed' ? 1 : 0);
}
