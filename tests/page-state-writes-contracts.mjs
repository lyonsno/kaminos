// kaminos-test: node
// How the page and the modules beside it use the state that src/workbench-state/stage.mjs holds. Nothing else catches
// these mistakes: the page loads, and tools/index-html-unresolved-names.mjs passes.
//
// This is a warning flow: each finding in this checkout prints one line,
//   kaminos-test-warning: page state: <what is wrong and where>; <remedy>
// and the test passes. So does a checker that cannot run (Node's bundled parser is unavailable), which warns why.
// What the checker only notes goes to this test's log, and is no warning.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tool = path.join(root, 'tools', 'page-state-writes.mjs');
const EXIT_PARSER_UNAVAILABLE = 3;

// Runs the command over one checkout, or over a page given on stdin and that checkout's stage.
function command({ repoRoot, page, env = process.env, flags = ['--expose-internals'] }) {
  const args = ['--json', '--repo-root', repoRoot, ...(page === undefined ? [] : ['--page', '-'])];
  const run = spawnSync(process.execPath, [...flags, tool, ...args], { encoding: 'utf8', input: page ?? '', env, maxBuffer: 64 * 1024 * 1024 });
  if (run.status === EXIT_PARSER_UNAVAILABLE) return { unavailable: run.stderr.trim() };
  assert.equal(run.stdout.startsWith('{'), true, `the checker exited ${run.status} without a report: ${run.stderr.trim()}`);
  return { ...JSON.parse(run.stdout), status: run.status };
}

test('this checkout: what is wrong with its page state is reported as warnings', () => {
  const report = command({ repoRoot: root });
  if (report.unavailable) { console.log(`kaminos-test-warning: page state: the check did not run: ${report.unavailable}`); return; }
  console.log(`page state: ${report.summary}`);
  for (const note of report.notes) console.log(`page state: note: ${note.message}`);
  for (const finding of report.findings) console.log(`kaminos-test-warning: page state: ${finding.message}`);
});

// The checker itself, on small checkouts with a small stage of their own, so that no name the real stage gains or
// loses changes what these tests mean. They share one worker: a process for each would cost far more than its check.
// The worker has --expose-internals, which reaches the parser.
const worker = new Worker(`
  const { parentPort } = require('node:worker_threads');
  parentPort.on('message', async ({ repoRoot, page }) => {
    try {
      const { checkPageState, loadPage, loadStage } = await import(${JSON.stringify(pathToFileURL(tool).href)});
      parentPort.postMessage({ report: await checkPageState({ html: page ?? loadPage(repoRoot), stage: await loadStage(repoRoot), root: repoRoot, checkout: page === undefined ? repoRoot : null }) });
    } catch (error) { parentPort.postMessage({ error }); }
  });`, { eval: true, execArgv: ['--expose-internals'] });
after(() => worker.terminate());
// One at a time: the tests of a file run in order, and each waits for its report.
async function check({ repoRoot, page }) {
  worker.postMessage({ repoRoot, page });
  const [{ report, error }] = await once(worker, 'message');
  if (error) throw error;
  return report;
}
const scratch = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'kaminos-page-state-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
const STAGE = 'src/workbench-state/stage.mjs';
const stage = names => `export let ${['volume = null', 'burning = null', ...names].join(', ')};
export function setVolume(value) { volume = value; }
export const stageNames = Object.freeze(${JSON.stringify(['burning', ...names])});
export function publishStage() {}
`;
const READS_ALL = `import {volume, burning} from '../workbench-state/stage.mjs';\nexport const f = () => [volume, burning];\n`;
const IMPORT = `import {publishStage,volume,setVolume} from './${STAGE}';`;
const page = body => `<!doctype html>\n<script type="module">\n${body}\n</script>\n`;
const write = (directory, files) => { for (const [name, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(directory, name)), { recursive: true }); writeFileSync(path.join(directory, name), text); } };
function git(directory, ...args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const run = spawnSync('git', ['-C', directory, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env });
  assert.equal(run.status, 0, run.stderr);
}
// A checkout whose main has `base`, with `files` in the working tree on top of it. A file given as null is removed.
let checkouts = 0;
function checkout(files, { base = {}, main = 'main' } = {}) {
  const directory = path.join(scratch, `checkout-${checkouts += 1}`);
  write(directory, { 'index.html': page(IMPORT), [STAGE]: stage([]), 'src/page/shared.mjs': READS_ALL, ...base });
  git(directory, 'init', '-q', '-b', main); git(directory, 'add', '-A'); git(directory, 'commit', '-q', '-m', 'base');
  for (const name of Object.keys(files).filter(name => files[name] === null)) rmSync(path.join(directory, name));
  write(directory, Object.fromEntries(Object.entries(files).filter(([, text]) => text !== null)));
  return directory;
}
const kinds = (report, kind) => report.findings.filter(finding => finding.kind === kind);

const pages = path.join(scratch, 'pages');
write(pages, {
  [STAGE]: stage(['camera', 'scene', 'overlay']),
  'src/page/flame.mjs': `export let pose = null, lonely = 1;
export function setPose(value) { pose = value; }
export { near, nearSetter as setNear } from './near.mjs';
export * from './far.mjs';
export default {};
`,
  'src/page/near.mjs': 'export let near = 0;\nexport const nearSetter = value => { near = value; };\n',
  'src/page/far.mjs': "export * from './flame.mjs';\nexport let far = 0;\nexport const { setFar } = { setFar(value) { far = value; } };\n",
  'src/page/broken.mjs': 'let = ;\n',
});
const found = async body => (await check({ repoRoot: pages, page: page(body) })).findings.map(({ kind, name, lines }) => ({ kind, name, lines }));
// Asked of the command, not the worker: awaiting here would let node:test run the hooks above before the tests below.
const available = !command({ repoRoot: pages, page: '' }).unavailable;
const needsParser = { skip: !available };

// The page's own assignments.

test('one assignment to a created-once name is fine, and so is none', needsParser, async () => {
  assert.deepEqual(await found(`${IMPORT}\nlet burning = null, camera;\nconst scene = make();\nfunction initScene(){ burning = make(); ({camera} = make()); }`), []);
});

test('a second assignment to a created-once name is reported, with every line that assigns it', needsParser, async () => {
  assert.deepEqual(await found('let burning = null;\nfunction initScene(){ burning = make(); }\nfunction later(){ burning = make(); }'),
    [{ kind: 'second-assignment', name: 'burning', lines: [4, 5] }]);
});

test('a name the page starts with something it builds has had its one assignment', needsParser, async () => {
  assert.deepEqual(await found('let overlay = {on:false};\nfunction reset(){ overlay = {on:false}; }'), [{ kind: 'second-assignment', name: 'overlay', lines: [3, 4] }]);
  assert.deepEqual(await found('const scene = make();\nfunction reset(){ scene = make(); }'), [{ kind: 'second-assignment', name: 'scene', lines: [3, 4] }]);
});

test('an accessor, a destructuring pattern, a loop head and an update each count as an assignment', needsParser, async () => {
  const first = 'let camera;\nfunction initScene(){ camera = make(); }\n';
  for (const second of ['const state = {set camera(value){ camera = value; }};', 'function f(){ ({a:{camera}} = make()); }', 'function f(){ [camera = 1] = make(); }',
    'function f(){ for (camera of make()) use(camera); }', 'function f(){ camera++; }', 'function f(){ camera ??= make(); }']) {
    assert.deepEqual(await found(first + second), [{ kind: 'second-assignment', name: 'camera', lines: [4, 5] }], second);
  }
});

test('an assignment in a comment or a string is no assignment', needsParser, async () => {
  assert.deepEqual(await found(`${IMPORT}\nlet camera;\nfunction initScene(){ camera = make(); }\n// camera = make(); volume = null;\nconst text = 'camera = make(); volume = null;', more = \`volume = null\`;`), []);
});

test('a comparison, a property and a call of the setter are no assignment', needsParser, async () => {
  assert.deepEqual(await found(`${IMPORT}\nlet camera;\nfunction initScene(){ camera = make(); }\nfunction f(){ setVolume(null); view.camera = 1; view.volume = 1; return camera == null || volume === null || {volume: 1}; }`), []);
});

test('a local of the same name is not the page\'s state', needsParser, async () => {
  assert.deepEqual(await found(`${IMPORT}\nlet camera;\nfunction initScene(){ camera = make(); }\nfunction f(camera){ camera = 1; }\nfunction g(){ { let volume; volume = 1; } return object.camera = 2; }`), []);
});

test('a local in an inner block does not hide a write to the page\'s state beside it', needsParser, async () => {
  assert.deepEqual(await found(`${IMPORT}\nfunction f(){ volume = null; { let volume = 1; use(volume); } }`), [{ kind: 'direct-assignment', name: 'volume', lines: [4] }]);
});

test('a direct assignment to an imported name is reported and names the setter', needsParser, async () => {
  const { findings: [finding, ...rest] } = await check({ repoRoot: pages, page: page(`${IMPORT}\nfunction f(){ volume = null; }\nfunction g(){ setVolume(null); }`) });
  assert.deepEqual(rest, []);
  assert.equal(finding.kind, 'direct-assignment');
  assert.deepEqual(finding.lines, [4]);
  assert.equal(finding.message.includes('setVolume('), true, finding.message);
});

test('an imported name is followed through the local name the page gives it', needsParser, async () => {
  assert.deepEqual(await found(`import {volume as smoke} from './${STAGE}';\nfunction f(){ smoke = null; }`), [{ kind: 'direct-assignment', name: 'volume', lines: [4] }]);
});

test('the stage is known by its path: with a query, from the root, and not by the end of another path', needsParser, async () => {
  const wrong = source => `import {volume} from '${source}';\nfunction f(){ volume = null; }`;
  for (const source of [`./${STAGE}?v=1`, `/${STAGE}`]) assert.deepEqual(await found(wrong(source)), [{ kind: 'direct-assignment', name: 'volume', lines: [4] }], source);
  const other = await check({ repoRoot: pages, page: page(wrong(`./vendor/${STAGE}`)) });
  assert.deepEqual(other.findings.map(({ name, from }) => ({ name, from })), [{ name: 'volume', from: `vendor/${STAGE}` }]);
  assert.equal(other.summary.includes('imports 0 of 1 replaced'), true, other.summary);
});

// A module of a feature exports its state as the stage does: a variable and a function that sets it.
const FLAME = "import {pose, setPose, lonely, near, far} from './src/page/flame.mjs';";

test('an assignment to a name the page imports from any module is reported, in every form', needsParser, async () => {
  for (const wrong of ['pose = 1;', 'pose += 1;', 'pose ??= make();', 'pose++;', '--pose;', '({pose} = make());', '({a:{b:pose = 1}} = make());', '[pose] = make();', '[...pose] = make();', 'for (pose of make()) use();', 'const state = {set pose(value){ pose = value; }};']) {
    assert.deepEqual(await found(`${FLAME}\nfunction f(){ ${wrong} }`), [{ kind: 'direct-assignment', name: 'pose', lines: [4] }], wrong);
  }
});

test('the report names each line, the module and the setter to call', needsParser, async () => {
  const { findings } = await check({ repoRoot: pages, page: page(`${FLAME}\nfunction f(){ pose = 1; }\nfunction g(){ pose = 2; near = 1; far = 1; }`) });
  assert.deepEqual(findings.map(({ name, from, lines, setter }) => ({ name, from, lines, setter })), [
    { name: 'pose', from: 'src/page/flame.mjs', lines: [4, 5], setter: 'setPose' },
    { name: 'near', from: 'src/page/flame.mjs', lines: [5], setter: 'setNear' },
    { name: 'far', from: 'src/page/flame.mjs', lines: [5], setter: 'setFar' }]);
  for (const text of ['index.html:4 and index.html:5', 'src/page/flame.mjs', 'setPose(']) assert.equal(findings[0].message.includes(text), true, findings[0].message);
});

test('a module that exports no setter for the name is reported as having none', needsParser, async () => {
  const { findings: [{ setter, message }] } = await check({ repoRoot: pages, page: page(`${FLAME}\nlonely = 2;`) });
  assert.equal(setter, null);
  assert.match(message, /src\/page\/flame\.mjs.*it exports no setLonely/);
});

test('a renamed import is reported by the name the page writes, with the setter of the name it was exported by', needsParser, async () => {
  const { findings: [{ name, setter, message }] } = await check({ repoRoot: pages, page: page("import {pose as flamePose} from './src/page/flame.mjs?v=1';\nflamePose = 1;") });
  assert.deepEqual({ name, setter }, { name: 'pose', setter: 'setPose' });
  assert.match(message, /assigns flamePose.*pose.*setPose\(/);
});

test('a default import, a whole module and a package have no setter to call', needsParser, async () => {
  for (const [source, local] of [["import flame from './src/page/flame.mjs';", 'flame'], ["import {default as flame} from './src/page/flame.mjs';", 'flame'], ["import * as flame from './src/page/flame.mjs';", 'flame'], ["import * as THREE from 'three';", 'THREE'], ["import {Vector3} from 'three';", 'Vector3']]) {
    const { findings } = await check({ repoRoot: pages, page: page(`${source}\n${local} = 1;`) });
    assert.deepEqual(findings.map(({ kind, lines, setter }) => ({ kind, lines, setter })), [{ kind: 'direct-assignment', lines: [4], setter: null }], source);
    assert.match(findings[0].message, /a variable of the page's own/, source);
  }
});

test('a module that is missing or does not parse leaves the setter unknown, and the assignment is still reported', needsParser, async () => {
  for (const file of ['src/page/none.mjs', 'src/page/broken.mjs']) {
    const { findings } = await check({ repoRoot: pages, page: page(`import {pose} from './${file}';\npose = 1;`) });
    assert.deepEqual(findings.map(({ kind, from, lines, setter }) => ({ kind, from, lines, setter })), [{ kind: 'direct-assignment', from: file, lines: [4], setter: null }]);
    assert.match(findings[0].message, /setPose is not known/);
    assert.equal(findings[0].message.includes(scratch), false, findings[0].message);
  }
});

test('reading an imported name, calling its setter, changing what it holds and a local of its name are fine', needsParser, async () => {
  assert.deepEqual(await found(`${FLAME}\nsetPose(1); pose.x = 1; pose.y++; view.pose = pose; ({a: pose.z} = make());\nfunction f(pose){ pose = 1; }\nfunction g(){ let far; far = 1; for (const near of make()) use(near); }\n// pose = 1;\nconst text = 'pose = 1;';`), []);
});

test('a name declared as undefined is as empty as one declared with no value', needsParser, async () => {
  assert.deepEqual(await found('let camera = undefined;\nfunction initScene(){ camera = make(); }'), []);
  assert.deepEqual(await found('let camera = undefined;\nfunction initScene(){ camera = make(); }\nfunction later(){ camera = make(); }'),
    [{ kind: 'second-assignment', name: 'camera', lines: [4, 5] }]);
});

test('a name that starts at one value in the page and another in the stage is reported', needsParser, async () => {
  assert.deepEqual(await found('let burning;\nlet camera = null;'), [{ kind: 'start-differs', name: 'burning', lines: [3] }, { kind: 'start-differs', name: 'camera', lines: [4] }]);
});

test('a page that does not parse is reported as a finding', needsParser, async () => {
  assert.deepEqual((await found('let = ;')).map(finding => finding.kind), ['parse-error']);
});

// Who imports the stage.

test('a file outside the page, src/page/ and src/workbench-host/ that imports the stage is reported, however it is written', needsParser, async () => {
  const report = await check({ repoRoot: checkout({
    'experiments/plain.mjs': `\nimport {volume} from '../${STAGE}';\nuse(volume);\n`,
    'experiments/from-the-root.js': `import {volume} from '/${STAGE}';\nuse(volume);\n`,
    'src/passes-it-on.mjs': "export {volume} from './workbench-state/stage.mjs';\n",
    'src/workbench-state/neighbour.mjs': "import * as stage from './stage.mjs';\nuse(stage);\n",
    'tools/later.mjs': `\n\nexport const load = n => import(\`../${STAGE}?instance=\${n}\`);\n`,
    'demos/other.html': `<!doctype html>\n<script type="module">\nimport {volume} from '../${STAGE}';\nuse(volume);\n</script>\n`,
  }) });
  assert.deepEqual(kinds(report, 'outside-import').map(({ file, lines }) => `${file}:${lines}`).sort(),
    ['demos/other.html:3', 'experiments/from-the-root.js:1', 'experiments/plain.mjs:2', 'src/passes-it-on.mjs:1', 'src/workbench-state/neighbour.mjs:1', 'tools/later.mjs:3']);
  for (const { message } of kinds(report, 'outside-import')) assert.equal(message.includes('host'), true, message);
});

test('the three places, a test, a mention and another file called stage.mjs are not reported', needsParser, async () => {
  const report = await check({ repoRoot: checkout({
    'src/page/family.mjs': `import {volume} from '../workbench-state/stage.mjs';\nuse(volume);\n`,
    'src/workbench-host/flame.host.mjs': `import {volume} from '../workbench-state/stage.mjs';\nuse(volume);\n`,
    'tests/family.mjs': `import {volume} from '../${STAGE}';\nuse(volume);\n`,
    'webgpu-kit/tests/inner.mjs': `import {volume} from '../../${STAGE}';\nuse(volume);\n`,
    'src/beside.test.mjs': `import {volume} from './workbench-state/stage.mjs';\nuse(volume);\n`,
    'experiments/mentions.mjs': `// import {volume} from '../${STAGE}';\n/* import('../${STAGE}') */\nexport const text = "import {volume} from '../${STAGE}'";\n`,
    'experiments/theatre.mjs': "import {curtain} from './stage.mjs';\nuse(curtain);\n",
    'experiments/stage.mjs': 'export const curtain = 1;\n',
  }) });
  assert.deepEqual(report.findings, []);
});

test('in a page beside index.html, only script blocks that hold code are read', needsParser, async () => {
  const block = (attributes, text) => `<script ${attributes}>${text}</script>\n`, data = JSON.stringify({ imports: { stage: `/${STAGE}` } });
  const report = await check({ repoRoot: checkout({
    'demos/data.html': `<!doctype html>\n${block('type="importmap"', data)}${block('type="application/json"', data)}${block('src="later.js"', `{${STAGE}}`)}`,
    'demos/classic.html': `<!doctype html>\n${block('type="importmap"', data)}${block('', `import('../${STAGE}').then(use);`)}`,
  }) });
  assert.deepEqual(report.findings.map(({ kind, file, lines }) => ({ kind, file, lines })), [{ kind: 'outside-import', file: 'demos/classic.html', lines: [3] }]);
});

// Who reads each name.

test('a name this branch adds that no module reads is reported, once for all such names', needsParser, async () => {
  const report = await check({ repoRoot: checkout({ [STAGE]: stage(['camera', 'scene', 'overlay']), 'src/page/family.mjs': "import {scene as s} from '../workbench-state/stage.mjs';\nexport const f = () => s.children;\n" }) });
  assert.deepEqual(kinds(report, 'no-reader').map(finding => finding.names), [['camera', 'overlay']]);
  const [{ message }] = kinds(report, 'no-reader');
  for (const text of ['camera', 'overlay', STAGE]) assert.equal(message.includes(text), true, message);
});

test('a comment, a string, an unused import, a test, the page and a setter call are not a reader', needsParser, async () => {
  const report = await check({ repoRoot: checkout({
    [STAGE]: stage(['camera']),
    'index.html': page(`${IMPORT.replace('volume,', 'volume,camera,')}\nuse(camera, volume);`),
    'src/page/shared.mjs': "// burning, camera and volume come from the stage\nimport {burning, camera, setVolume} from '../workbench-state/stage.mjs';\nexport const text = 'camera volume';\nexport const f = camera => { setVolume(camera); return burning; };\n",
    'tests/reads.mjs': `import {camera, volume} from '../${STAGE}';\nuse(camera, volume);\n`,
  }) });
  assert.deepEqual(kinds(report, 'no-reader').map(finding => finding.names), [['volume', 'camera']]);
});

test('a name that loses its last reader is reported, and one that main already had without a reader is a note', needsParser, async () => {
  const names = ['camera', 'old'], reads = "import {camera} from '../workbench-state/stage.mjs';\nuse(camera);\n";
  const base = { [STAGE]: stage(names), 'src/page/family.mjs': reads };
  const before = await check({ repoRoot: checkout({}, { base }) });
  assert.deepEqual(before.findings, []);
  assert.deepEqual(before.notes.filter(note => note.kind === 'no-reader').map(note => note.names), [['old']]);
  const report = await check({ repoRoot: checkout({ 'src/page/family.mjs': null }, { base }) });
  assert.deepEqual(kinds(report, 'no-reader').map(finding => finding.names), [['camera']]);
  assert.deepEqual(report.notes.filter(note => note.kind === 'no-reader').map(note => note.names), [['old']]);
});

test('without main to compare with, every name that has no reader is reported, with the reason', needsParser, async () => {
  const report = await check({ repoRoot: checkout({}, { base: { [STAGE]: stage(['camera']) }, main: 'elsewhere' }) });
  assert.deepEqual(kinds(report, 'no-reader').map(finding => finding.names), [['camera']]);
  assert.equal(kinds(report, 'no-reader')[0].message.includes('no merge-base with main'), true, kinds(report, 'no-reader')[0].message);
});

test('a name only one family\'s module reads is a note, and shared code is no family', needsParser, async () => {
  const reads = (...names) => `import {${names}} from '../workbench-state/stage.mjs';\nuse(${names});\n`;
  const report = await check({ repoRoot: checkout({
    [STAGE]: stage(['camera', 'scene', 'overlay', 'records']),
    'src/page/shared.mjs': reads('volume', 'burning', 'records'),
    'src/page/splat.mjs': reads('scene', 'overlay'),
    'src/page/motion.mjs': reads('scene', 'camera'),
    'src/workbench-host/camera.host.mjs': reads('camera'),
  }) });
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.notes.map(({ kind, names, file }) => ({ kind, names, file })), [{ kind: 'one-family', names: ['overlay'], file: 'src/page/splat.mjs' }]);
});

test('a module that takes the whole stage counts as reading every name, and is noted', needsParser, async () => {
  for (const text of ["import * as stage from '../workbench-state/stage.mjs';\nuse(stage.camera);\n", "export const load = () => import('../workbench-state/stage.mjs');\n", "export * from '../workbench-state/stage.mjs';\n"]) {
    const report = await check({ repoRoot: checkout({ [STAGE]: stage(['camera']), 'src/page/family.mjs': text }) });
    assert.deepEqual(report.findings, [], text);
    assert.deepEqual(report.notes.map(({ kind, file }) => ({ kind, file })), [{ kind: 'whole-stage', file: 'src/page/family.mjs' }], text);
  }
});

test('a file that may not import the stage is no reader, in this branch or on main', needsParser, async () => {
  const names = ['camera', 'scene'], rogue = `import * as stage from '../${STAGE}';\nuse(stage);\n`;
  const family = { 'src/page/family.mjs': "import {scene} from '../workbench-state/stage.mjs';\nuse(scene);\n" };
  const added = await check({ repoRoot: checkout({ [STAGE]: stage(names), ...family, 'experiments/rogue.mjs': rogue }) });
  assert.deepEqual(added.findings.map(({ kind, names, file }) => ({ kind, names, file })), [{ kind: 'outside-import', names: undefined, file: 'experiments/rogue.mjs' }, { kind: 'no-reader', names: ['camera'], file: undefined }]);
  assert.deepEqual(added.notes.map(({ kind, names }) => ({ kind, names })), [{ kind: 'one-family', names: ['scene'] }]);
  const already = await check({ repoRoot: checkout({}, { base: { [STAGE]: stage(names), ...family, 'experiments/rogue.mjs': rogue } }) });
  assert.deepEqual(already.findings.map(({ kind }) => kind), ['outside-import']);
  assert.deepEqual(already.notes.map(({ kind, names }) => ({ kind, names })), [{ kind: 'no-reader', names: ['camera'] }, { kind: 'one-family', names: ['scene'] }]);
});

// A check that could not be made says so.

test('a file that mentions the stage and does not parse is reported as not checked', needsParser, async () => {
  const report = await check({ repoRoot: checkout({ 'experiments/broken.mjs': `import {volume} from '../${STAGE}';\nlet = ;\n` }) });
  assert.deepEqual(report.findings.map(({ kind, file, lines }) => ({ kind, file, lines })), [{ kind: 'parse-error', file: 'experiments/broken.mjs', lines: [2] }]);
});

// The command: these need its environment, its input or its exit code.

test('a folder that is no Git checkout is reported as not checked for importers and readers', needsParser, () => {
  const directory = path.join(scratch, 'no-git');
  write(directory, { 'index.html': page(IMPORT), [STAGE]: stage([]) });
  const report = command({ repoRoot: directory, env: { ...process.env, GIT_CEILING_DIRECTORIES: scratch } });
  assert.deepEqual(report.findings.map(finding => finding.kind), ['not-checked']);
});

test('findings never change the exit code, and a page on stdin is checked without the files around it', needsParser, () => {
  const wrong = page(`${IMPORT}\nfunction f(){ volume = null; }`);
  const repoRoot = checkout({ 'index.html': wrong, 'experiments/plain.mjs': `import {volume} from '../${STAGE}';\nuse(volume);\n` });
  const whole = command({ repoRoot }), alone = command({ repoRoot, page: wrong });
  assert.deepEqual(whole.findings.map(finding => finding.kind), ['direct-assignment', 'outside-import']);
  assert.deepEqual(alone.findings.map(({ kind, setter }) => ({ kind, setter })), [{ kind: 'direct-assignment', setter: 'setVolume' }]);
  assert.deepEqual([whole.status, alone.status], [0, 0]);
});

test('a parser that is not there is reported as unavailable, not as a clean page', () => {
  const report = command({ repoRoot: pages, page: '', flags: [], env: { ...process.env, KAMINOS_UNRESOLVED_ACORN_MODULE: 'internal/no-such-parser' } });
  assert.equal(typeof report.unavailable, 'string');
  assert.equal(report.unavailable.includes('internal/no-such-parser'), true, report.unavailable);
});
