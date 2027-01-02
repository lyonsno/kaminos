#!/usr/bin/env node
// Times finished-utterance transcription in one owned Chrome for Testing: this port's WebGPU recognizer against
// TinyASR's own WebAssembly build, on the same clips and the same pack (different numerics: float32 here,
// their INT4 runtime file there). Each arm's page documents what its timer covers. The report is written on
// success and on failure, with the phase it reached.
//
//   node models/tinyasr/race/run-race.mjs --weights <float32 pack dir> --their-web <tinyasr web dir> \
//     --their-models <tinyasr models dir> --clips a.wav,b.wav --out report.json \
//     [--references refs.json] [--repeats 6] [--passes 2] [--arms kaminos-gpu,theirs-4t-default,...] [--chrome <path>]
//
// This measures execution speed, so run it as a GPU Greenroom job, not directly on a shared machine.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, sourceIdentity } from '../../flux2-klein/cdp-harness.mjs';
import { resolveHeadlessBrowser } from '../../../tools/volume-arm-capture-checks.mjs';
import { clipProblems, routeProblems } from './race-checks.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, arg, i, all) => (arg.startsWith('--') ? [...pairs, [arg.slice(2), all[i + 1]]] : pairs), []));
for (const required of ['weights', 'their-web', 'their-models', 'clips', 'out']) if (!args[required]) { console.error(`--${required} is required`); process.exit(2); }
const repeats = Number(args.repeats ?? 6), passes = Number(args.passes ?? 2);
const clips = args.clips.split(',').map(p => path.resolve(p));
const theirs = (threads, beam) => ({ page: `/kaminos/models/tinyasr/race/theirs.html?threads=${threads}&beam=${beam}`, route: { backend: 'wasm', threads, beam },
  what: `their WASM through their own worker script, file API, ${threads} thread${threads > 1 ? 's' : ''}, ${beam ? 'greedy search' : 'default search (beam 4, greedy fallback)'}` });
const ARMS = {
  'kaminos-gpu': { page: '/kaminos/models/tinyasr/race/kaminos.html?search=gpu', route: { backend: 'webgpu' }, what: 'this port: CPU fbank, WebGPU encoder and greedy search, float32 weights' },
  'kaminos-cpu-search': { page: '/kaminos/models/tinyasr/race/kaminos.html?search=cpu', route: { backend: 'webgpu' }, what: 'this port with the JavaScript greedy search' },
  'theirs-4t-default': theirs(4, 0), 'theirs-4t-greedy': theirs(4, 1), 'theirs-1t-default': theirs(1, 0), 'theirs-1t-greedy': theirs(1, 1),
};
const armNames = (args.arms ?? 'kaminos-gpu,theirs-4t-default,theirs-4t-greedy,theirs-1t-default,theirs-1t-greedy').split(',');
const report = { schema: 'kaminos.tinyasr-race.v1', phase: 'start', startedAt: new Date().toISOString(), ok: false,
  requested: { arms: armNames, repeats, passes, clips, weights: path.resolve(args.weights), theirWeb: path.resolve(args['their-web']),
    theirModels: path.resolve(args['their-models']) }, source: sourceIdentity(repoRoot), browser: {}, arms: [] };
const write = () => fs.writeFileSync(args.out, `${JSON.stringify(report, null, 1)}\n`);

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' };
const roots = { '/kaminos/': repoRoot, '/weights/': path.resolve(args.weights), '/theirs/web/': path.resolve(args['their-web']),
  '/theirs/models/': path.resolve(args['their-models']) };
const clipUrls = Object.fromEntries(clips.map((file, i) => [`/clips/${i}-${path.basename(file)}`, file]));
// Cross-origin isolated, so timers are precise and a threaded WASM build could run.
const isolation = { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'same-origin',
  'cache-control': 'no-store' };
const server = http.createServer((request, response) => {
  const url = decodeURIComponent(new URL(request.url, 'http://x').pathname);
  let file = clipUrls[url];
  if (!file) {
    const prefix = Object.keys(roots).find(p => url.startsWith(p));
    if (!prefix) { response.writeHead(404, isolation); return response.end(); }
    file = path.join(roots[prefix], url.slice(prefix.length));
    if (!file.startsWith(roots[prefix])) { response.writeHead(403, isolation); return response.end(); }
  }
  fs.stat(file, (error, stat) => {
    if (error || !stat.isFile()) { response.writeHead(404, isolation); return response.end(); }
    response.writeHead(200, { ...isolation, 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'content-length': stat.size });
    fs.createReadStream(file).pipe(response);
  });
});

const words = text => text.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean);
// Word errors against the text the clip was synthesized from (Levenshtein distance over words).
function wordErrors(text, reference) {
  const a = words(text), b = words(reference), row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const next = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = row[j];
      row[j] = next;
    }
  }
  return { errors: row[b.length], referenceWords: b.length };
}
const median = values => { const s = [...values].sort((x, y) => x - y); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };

let chrome = null;
try {
  const references = args.references ? JSON.parse(fs.readFileSync(args.references, 'utf8')) : {};
  for (const name of armNames) if (!ARMS[name]) throw new Error(`unknown arm ${name}`);
  for (const file of clips) if (!fs.statSync(file).isFile()) throw new Error(`clip ${file} is not a file`);
  report.phase = 'browser';
  const resolved = args.chrome ? { executable: args.chrome, source: '--chrome' } : resolveHeadlessBrowser();
  report.browser.requested = resolved;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  chrome = await launchChrome(resolved.executable, ['--enable-unsafe-webgpu', '--enable-features=WebGPU', '--enable-webgpu-developer-features'], report.browser);
  const ready = async () => {
    for (let i = 0; i < 1800; i++) {
      const status = await chrome.evaluate('window.__race ? window.__race.status : "loading"', false).catch(() => 'loading');
      if (status !== 'loading') return status;
      await new Promise(r => setTimeout(r, 100));
    }
    throw new Error('page did not finish loading in 180 s');
  };
  for (let pass = 0; pass < passes; pass++) {
    for (const name of armNames) {
      const arm = ARMS[name], entry = { arm: name, pass, what: arm.what, clips: [] };
      report.arms.push(entry);
      report.phase = `${name} pass ${pass}: load`;
      write();
      await chrome.send('Page.navigate', { url: `${origin}${arm.page}` });
      const status = await ready();
      Object.assign(entry, JSON.parse(await chrome.evaluate('JSON.stringify({ route: window.__race.route, load: window.__race.load, error: window.__race.error })')));
      if (status !== 'ready') throw new Error(`${name}: ${entry.error}`);
      const routeIssues = routeProblems(arm.route, entry.route);
      if (routeIssues.length) throw new Error(`${name}: ${routeIssues.join('; ')}`);
      for (const [url, file] of Object.entries(clipUrls)) {
        report.phase = `${name} pass ${pass}: ${path.basename(file)}`;
        const result = JSON.parse(await chrome.evaluate(`window.__race.run(${JSON.stringify(url)}, ${repeats}).then(JSON.stringify)`));
        const clipIssues = clipProblems(result, repeats);
        if (clipIssues.length) throw new Error(`${name} on ${path.basename(file)}: ${clipIssues.join('; ')}`);
        // The first run of a clip is kept in the raw list but left out of the summary: it compiles or warms caches.
        const warm = result.runs.slice(1).map(r => r.totalMs), text = result.runs.at(-1).text;
        const reference = references[path.basename(file)];
        entry.clips.push({ clip: path.basename(file), seconds: result.seconds, medianMs: median(warm), minMs: Math.min(...warm), firstMs: result.runs[0].totalMs,
          realtimeFactor: result.seconds * 1000 / median(warm), text,
          ...(reference ? wordErrors(text, reference) : {}), runs: result.runs.map(({ text: _text, ...timing }) => timing) });
        write();
      }
    }
  }
  report.phase = 'done';
  report.ok = true;
} catch (error) {
  report.error = String(error?.stack ?? error);
} finally {
  if (chrome) await chrome.close().catch(() => {});
  server.close();
  report.finishedAt = new Date().toISOString();
  write();
}
for (const entry of report.arms) {
  for (const c of entry.clips) {
    console.log(`${entry.arm.padEnd(19)} pass ${entry.pass} ${c.clip.padEnd(12)} ${c.seconds.toFixed(2).padStart(6)} s  median ${c.medianMs.toFixed(1).padStart(7)} ms  min ${c.minMs.toFixed(1).padStart(7)} ms  ${c.realtimeFactor.toFixed(0).padStart(4)}x realtime` +
      `${c.errors === undefined ? '' : `  word errors ${c.errors}/${c.referenceWords}`}`);
  }
}
console.log(JSON.stringify({ ok: report.ok, phase: report.phase, browser: report.browser.effectiveBrowser, error: report.error?.split('\n')[0] }));
process.exit(report.ok ? 0 : 1);
