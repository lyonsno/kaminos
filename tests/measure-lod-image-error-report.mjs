// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {measure} from '../tools/measure-lod-image-error.mjs';

const hero = 'a'.repeat(64), l1 = 'b'.repeat(64), l2 = 'c'.repeat(64), retired = 'd'.repeat(64);
const standIn = () => new Promise(resolve => {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/api/mesh-lods' && url.searchParams.get('source') === hero) {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({levels: [{sha256: l1, faces: 5000, normalMap: {source: {kind: 'hero', sha256: hero}, textureSize: 512}}, {sha256: l2, faces: 500}], retired: [{sha256: retired, faces: 1000}]}));
    }
    res.statusCode = 404; res.end('{}');
  });
  server.listen(0, '127.0.0.1', () => resolve({server, url: `http://127.0.0.1:${server.address().port}`}));
});
// What the page returns for a complete measurement: the 26 view directions, each with consistent
// sample accounting (512x512 views: 1000 reference pixels, 900 shared, 50 on another surface).
import {viewDirections} from '../src/lod-image-compare.mjs';
const stat = count => ({max: count ? 0.1 : 0, p95: count ? 0.05 : 0, mean: count ? 0.01 : 0, count});
const n = 512 * 512;
const viewAt = d => ({direction: d.map(x => +x.toFixed(4)), referenceCoverage: 1000 / n, silhouetteMismatch: 120 / 1020, differentSurface: 50 / 900,
  depth: stat(900), normalDegrees: stat(845), normalWithinGateDegrees: stat(800), normalProjectedDegrees: stat(45), normalUndefined: {reference: 5, level: 0}, albedo: stat(850), meanAlbedo: {reference: [0.5, 0.5, 0.5], level: [0.5, 0.5, 0.5]}});
// A view where the reference covers nothing (a flat part seen edge-on): legitimate, with empty channels.
const emptyAt = d => ({...viewAt(d), referenceCoverage: 0, silhouetteMismatch: 0, differentSurface: 0, depth: stat(0), normalDegrees: stat(0), normalWithinGateDegrees: stat(0), normalProjectedDegrees: stat(0), normalUndefined: {reference: 0, level: 0}, albedo: stat(0)});
const views = () => viewDirections().map(viewAt);
const goodResult = (url, overrides = {}) => { const q = new URL(url).searchParams, mapped = q.get('normalMaps') !== '0';
  return {schema: 'kaminos.lod-image-error.v1', reference: {sha256: q.get('ref')}, level: {sha256: q.get('level')}, route: {three: '171', glRenderer: 'test'},
    normalMapped: {reference: false, level: mapped && q.get('level') === l1},
    settings: {resolution: +q.get('res'), views: 26, normals: mapped ? 'shading+normal-map' : 'shading'}, perView: views(), aggregate: {normalP95Degrees: {mean: 10}}, ...overrides}; };
const fakeBrowser = (page, calls) => async () => ({executable: '/fake', version: 'Fake/1', closed: false,
  openPage: async url => { calls.push(url); return page(url); }, close: async () => { calls.push('closed'); }});
const setup = async () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lod-image-error-')), s = await standIn();
  return {dir, s, args: {server: s.url, source: hero, out: path.join(dir, 'out'), report: path.join(dir, 'report.json')}}; };
const saved = file => JSON.parse(fs.readFileSync(file, 'utf8'));

test('measures every current level, writing each result and sheet, and never a retired one', async () => {
  const {s, args} = await setup(), calls = [];
  try {
    const report = await measure(args, {browserFor: fakeBrowser(url => ({title: 'done', result: goodResult(url), png: Buffer.from('png')}), calls)});
    assert.equal(report.phase, 'done', report.error?.message);
    assert.deepEqual(report.levels.map(l => l.sha256), [l1, l2]);
    assert.ok(!calls.some(c => c.includes(retired)));
    assert.equal(calls.at(-1), 'closed');
    assert.equal(saved(path.join(args.out, `${l2}.image-error.json`)).level.sha256, l2);
    assert.equal(fs.readFileSync(path.join(args.out, `${l1}.image-error.png`), 'utf8'), 'png');
    assert.equal(saved(args.report).browser.version, 'Fake/1');
  } finally { s.server.close(); }
});

test('confirmation review R1: a view where the reference covers nothing is a valid part of a measurement', async () => {
  const {s, args} = await setup();
  try {
    const report = await measure(args, {browserFor: fakeBrowser(url => ({title: 'done', result: goodResult(url, {perView: viewDirections().map((d, i) => i === 4 ? emptyAt(d) : viewAt(d))}), png: Buffer.from('png')}), [])});
    assert.equal(report.phase, 'done', report.error?.message);
  } finally { s.server.close(); }
});

test('a retired or unknown level is refused before any browser starts', async () => {
  const {s, args} = await setup(); let launched = false;
  try {
    const report = await measure({...args, levels: retired}, {browserFor: async () => { launched = true; }});
    assert.equal(report.phase, 'levels'); assert.match(report.error.message, /not a current level/); assert.equal(launched, false);
  } finally { s.server.close(); }
});

test('a page that errors ends the run with its message and the browser closed', async () => {
  const {s, args} = await setup(), calls = [];
  try {
    const report = await measure(args, {browserFor: fakeBrowser(() => ({title: 'error', error: 'reference covers no pixel in any view', result: null}), calls)});
    assert.equal(report.phase, 'measure'); assert.match(report.error.message, /covers no pixel/);
    assert.equal(saved(args.report).levels[0].title, 'error'); assert.equal(calls.at(-1), 'closed');
  } finally { s.server.close(); }
});

test('a result describing another pair or other settings is refused, and nothing is written for it', async () => {
  const {s, args} = await setup();
  try {
    for (const bad of [{level: {sha256: hero}}, {settings: {resolution: 256, views: 26, normals: 'shading+normal-map'}}, {settings: {resolution: 512, views: 26, normals: 'shading'}}, {perView: [{}]}, {schema: 'kaminos.lod-image-error.scratch'},
      // review M3: an empty but self-consistent result, an incomplete view, a missing route, a registered normal map not used
      {settings: {resolution: 512, views: 0, normals: 'shading+normal-map'}, perView: []}, {perView: views().map((v, i) => i ? v : {...v, depth: undefined})},
      {perView: views().map((v, i) => i ? v : {...v, referenceCoverage: NaN})}, {route: undefined}, {normalMapped: {reference: false, level: false}},
      // confirmation review: repeated or missing directions, a zero-sample "perfect" view, impossible accounting
      {perView: views().map(v => ({...v, direction: [0, 0, 1]}))}, {perView: views().map((v, i) => i ? v : {...v, direction: [0.1, 0.2, 0.97]})},
      {perView: views().map(v => ({...v, silhouetteMismatch: 0, differentSurface: 0, depth: stat(0), normalDegrees: stat(0), albedo: stat(0), normalUndefined: {reference: 0, level: 0}}))},
      {perView: views().map((v, i) => i ? v : {...v, referenceCoverage: 2})}, {perView: views().map((v, i) => i ? v : {...v, depth: stat(-1)})},
      {perView: views().map((v, i) => i ? v : {...v, normalDegrees: stat(860)})}, {perView: views().map((v, i) => i ? v : {...v, differentSurface: 0.5})},
      {perView: views().map((v, i) => i ? v : {...v, normalWithinGateDegrees: stat(800), normalProjectedDegrees: stat(40)})},
      {perView: viewDirections().map(emptyAt)}]) {
      const report = await measure(args, {browserFor: fakeBrowser(url => ({title: 'done', result: goodResult(url, bad), png: Buffer.from('png')}), [])});
      assert.equal(report.phase, 'measure', JSON.stringify(bad)); assert.match(report.error.message, /does not describe|normal map/, JSON.stringify(bad));
      assert.ok(!fs.existsSync(path.join(args.out, `${l1}.image-error.json`)));
    }
    const blank = await measure(args, {browserFor: fakeBrowser(url => ({title: 'done', result: goodResult(url), png: null}), [])});
    assert.match(blank.error.message, /no sheet/);
  } finally { s.server.close(); }
});

test('review M4: a browser that cannot start ends in a terminal failure report', async () => {
  const {s, args} = await setup(), notExecutable = fs.mkdtempSync(path.join(os.tmpdir(), 'not-a-browser-'));
  try {
    const report = await measure({...args, chrome: notExecutable});
    assert.equal(report.phase, 'browser'); assert.match(report.error.message, /EACCES|spawn|browser/);
    const written = saved(args.report); assert.ok(written.finishedAt); assert.equal(written.error.message, report.error.message);
  } finally { s.server.close(); process.exitCode = 0; }
});

test('missing arguments still leave a failure report', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lod-image-error-')), reportPath = path.join(dir, 'r.json');
  const report = await measure({server: 'http://127.0.0.1:9', source: 'nothex', out: dir, report: reportPath});
  assert.equal(report.phase, 'admission'); assert.ok(saved(reportPath).finishedAt);
  process.exitCode = 0;
});
