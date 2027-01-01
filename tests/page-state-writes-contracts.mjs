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
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tool = path.join(root, 'tools', 'page-state-writes.mjs');
const EXIT_PARSER_UNAVAILABLE = 3;

// Runs the checker over one checkout, or over a page given on stdin and that checkout's stage.
function check({ repoRoot, page, env = process.env, flags = ['--expose-internals'] }) {
  const args = ['--json', '--repo-root', repoRoot, ...(page === undefined ? [] : ['--page', '-'])];
  const run = spawnSync(process.execPath, [...flags, tool, ...args], { encoding: 'utf8', input: page ?? '', env, maxBuffer: 64 * 1024 * 1024 });
  if (run.status === EXIT_PARSER_UNAVAILABLE) return { unavailable: run.stderr.trim() };
  assert.equal(run.stdout.startsWith('{'), true, `the checker exited ${run.status} without a report: ${run.stderr.trim()}`);
  return { ...JSON.parse(run.stdout), status: run.status };
}

test('this checkout: what is wrong with its page state is reported as warnings', () => {
  const report = check({ repoRoot: root });
  if (report.unavailable) { console.log(`kaminos-test-warning: page state: the check did not run: ${report.unavailable}`); return; }
  console.log(`page state: ${report.summary}`);
  for (const note of report.notes) console.log(`page state: note: ${note.message}`);
  for (const finding of report.findings) console.log(`kaminos-test-warning: page state: ${finding.message}`);
});

// The checker itself, on small checkouts with a small stage of their own, so that no name the real stage gains or
// loses changes what these tests mean.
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
write(pages, { [STAGE]: stage(['camera', 'scene', 'overlay']) });
const found = body => check({ repoRoot: pages, page: page(body) }).findings.map(({ kind, name, lines }) => ({ kind, name, lines }));
const available = !check({ repoRoot: pages, page: '' }).unavailable;
const needsParser = { skip: !available };

// The page's own assignments.

test('one assignment to a created-once name is fine, and so is none', needsParser, () => {
  assert.deepEqual(found(`${IMPORT}\nlet burning = null, camera;\nconst scene = make();\nfunction initScene(){ burning = make(); ({camera} = make()); }`), []);
});

test('a second assignment to a created-once name is reported, with every line that assigns it', needsParser, () => {
  assert.deepEqual(found('let burning = null;\nfunction initScene(){ burning = make(); }\nfunction later(){ burning = make(); }'),
    [{ kind: 'second-assignment', name: 'burning', lines: [4, 5] }]);
});

test('a name the page starts with something it builds has had its one assignment', needsParser, () => {
  assert.deepEqual(found('let overlay = {on:false};\nfunction reset(){ overlay = {on:false}; }'), [{ kind: 'second-assignment', name: 'overlay', lines: [3, 4] }]);
  assert.deepEqual(found('const scene = make();\nfunction reset(){ scene = make(); }'), [{ kind: 'second-assignment', name: 'scene', lines: [3, 4] }]);
});

test('an accessor, a destructuring pattern, a loop head and an update each count as an assignment', needsParser, () => {
  const first = 'let camera;\nfunction initScene(){ camera = make(); }\n';
  for (const second of ['const state = {set camera(value){ camera = value; }};', 'function f(){ ({a:{camera}} = make()); }', 'function f(){ [camera = 1] = make(); }',
    'function f(){ for (camera of make()) use(camera); }', 'function f(){ camera++; }', 'function f(){ camera ??= make(); }']) {
    assert.deepEqual(found(first + second), [{ kind: 'second-assignment', name: 'camera', lines: [4, 5] }], second);
  }
});

test('an assignment in a comment or a string is no assignment', needsParser, () => {
  assert.deepEqual(found(`${IMPORT}\nlet camera;\nfunction initScene(){ camera = make(); }\n// camera = make(); volume = null;\nconst text = 'camera = make(); volume = null;', more = \`volume = null\`;`), []);
});

test('a comparison, a property and a call of the setter are no assignment', needsParser, () => {
  assert.deepEqual(found(`${IMPORT}\nlet camera;\nfunction initScene(){ camera = make(); }\nfunction f(){ setVolume(null); view.camera = 1; view.volume = 1; return camera == null || volume === null || {volume: 1}; }`), []);
});

test('a local of the same name is not the page\'s state', needsParser, () => {
  assert.deepEqual(found(`${IMPORT}\nlet camera;\nfunction initScene(){ camera = make(); }\nfunction f(camera){ camera = 1; }\nfunction g(){ { let volume; volume = 1; } return object.camera = 2; }`), []);
});

test('a local in an inner block does not hide a write to the page\'s state beside it', needsParser, () => {
  assert.deepEqual(found(`${IMPORT}\nfunction f(){ volume = null; { let volume = 1; use(volume); } }`), [{ kind: 'direct-assignment', name: 'volume', lines: [4] }]);
});

test('a direct assignment to an imported name is reported and names the setter', needsParser, () => {
  const { findings: [finding, ...rest] } = check({ repoRoot: pages, page: page(`${IMPORT}\nfunction f(){ volume = null; }\nfunction g(){ setVolume(null); }`) });
  assert.deepEqual(rest, []);
  assert.equal(finding.kind, 'direct-assignment');
  assert.deepEqual(finding.lines, [4]);
  assert.equal(finding.message.includes('setVolume('), true, finding.message);
});

test('an imported name is followed through the local name the page gives it', needsParser, () => {
  assert.deepEqual(found(`import {volume as smoke} from './${STAGE}';\nfunction f(){ smoke = null; }`), [{ kind: 'direct-assignment', name: 'volume', lines: [4] }]);
});

test('a name that starts at one value in the page and another in the stage is reported', needsParser, () => {
  assert.deepEqual(found('let burning;\nlet camera = null;'), [{ kind: 'start-differs', name: 'burning', lines: [3] }, { kind: 'start-differs', name: 'camera', lines: [4] }]);
});

test('a page that does not parse is reported as a finding', needsParser, () => {
  assert.deepEqual(found('let = ;').map(finding => finding.kind), ['parse-error']);
});

// Who imports the stage.

test('a file outside the page, src/page/ and src/workbench-host/ that imports the stage is reported, however it is written', needsParser, () => {
  const report = check({ repoRoot: checkout({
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
  assert.equal(report.status, 0);
});

test('the three places, a test, a mention and another file called stage.mjs are not reported', needsParser, () => {
  const report = check({ repoRoot: checkout({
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

// Who reads each name.

test('a name this branch adds that no module reads is reported, once for all such names', needsParser, () => {
  const report = check({ repoRoot: checkout({ [STAGE]: stage(['camera', 'scene', 'overlay']), 'src/page/family.mjs': "import {scene as s} from '../workbench-state/stage.mjs';\nexport const f = () => s.children;\n" }) });
  assert.deepEqual(kinds(report, 'no-reader').map(finding => finding.names), [['camera', 'overlay']]);
  const [{ message }] = kinds(report, 'no-reader');
  for (const text of ['camera', 'overlay', STAGE]) assert.equal(message.includes(text), true, message);
  assert.equal(report.status, 0);
});

test('a comment, a string, an unused import, a test, the page and a setter call are not a reader', needsParser, () => {
  const report = check({ repoRoot: checkout({
    [STAGE]: stage(['camera']),
    'index.html': page(`${IMPORT.replace('volume,', 'volume,camera,')}\nuse(camera, volume);`),
    'src/page/shared.mjs': "// burning, camera and volume come from the stage\nimport {burning, camera, setVolume} from '../workbench-state/stage.mjs';\nexport const text = 'camera volume';\nexport const f = camera => { setVolume(camera); return burning; };\n",
    'tests/reads.mjs': `import {camera, volume} from '../${STAGE}';\nuse(camera, volume);\n`,
  }) });
  assert.deepEqual(kinds(report, 'no-reader').map(finding => finding.names), [['volume', 'camera']]);
});

test('a name that loses its last reader is reported, and one that main already had without a reader is a note', needsParser, () => {
  const names = ['camera', 'old'], reads = "import {camera} from '../workbench-state/stage.mjs';\nuse(camera);\n";
  const base = { [STAGE]: stage(names), 'src/page/family.mjs': reads };
  const before = check({ repoRoot: checkout({}, { base }) });
  assert.deepEqual(before.findings, []);
  assert.deepEqual(before.notes.filter(note => note.kind === 'no-reader').map(note => note.names), [['old']]);
  const report = check({ repoRoot: checkout({ 'src/page/family.mjs': null }, { base }) });
  assert.deepEqual(kinds(report, 'no-reader').map(finding => finding.names), [['camera']]);
  assert.deepEqual(report.notes.filter(note => note.kind === 'no-reader').map(note => note.names), [['old']]);
});

test('without main to compare with, every name that has no reader is reported, with the reason', needsParser, () => {
  const report = check({ repoRoot: checkout({}, { base: { [STAGE]: stage(['camera']) }, main: 'elsewhere' }) });
  assert.deepEqual(kinds(report, 'no-reader').map(finding => finding.names), [['camera']]);
  assert.equal(kinds(report, 'no-reader')[0].message.includes('no merge-base with main'), true, kinds(report, 'no-reader')[0].message);
});

test('a name only one family\'s module reads is a note, and shared code is no family', needsParser, () => {
  const reads = (...names) => `import {${names}} from '../workbench-state/stage.mjs';\nuse(${names});\n`;
  const report = check({ repoRoot: checkout({
    [STAGE]: stage(['camera', 'scene', 'overlay', 'records']),
    'src/page/shared.mjs': reads('volume', 'burning', 'records'),
    'src/page/splat.mjs': reads('scene', 'overlay'),
    'src/page/motion.mjs': reads('scene', 'camera'),
    'src/workbench-host/camera.host.mjs': reads('camera'),
  }) });
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.notes.map(({ kind, names, file }) => ({ kind, names, file })), [{ kind: 'one-family', names: ['overlay'], file: 'src/page/splat.mjs' }]);
});

test('a module that takes the whole stage counts as reading every name, and is noted', needsParser, () => {
  for (const text of ["import * as stage from '../workbench-state/stage.mjs';\nuse(stage.camera);\n", "export const load = () => import('../workbench-state/stage.mjs');\n", "export * from '../workbench-state/stage.mjs';\n"]) {
    const report = check({ repoRoot: checkout({ [STAGE]: stage(['camera']), 'src/page/family.mjs': text }) });
    assert.deepEqual(report.findings, [], text);
    assert.deepEqual(report.notes.map(({ kind, file }) => ({ kind, file })), [{ kind: 'whole-stage', file: 'src/page/family.mjs' }], text);
  }
});

// A check that could not be made says so.

test('a file that mentions the stage and does not parse is reported as not checked', needsParser, () => {
  const report = check({ repoRoot: checkout({ 'experiments/broken.mjs': `import {volume} from '../${STAGE}';\nlet = ;\n` }) });
  assert.deepEqual(report.findings.map(({ kind, file, lines }) => ({ kind, file, lines })), [{ kind: 'parse-error', file: 'experiments/broken.mjs', lines: [2] }]);
});

test('a folder that is no Git checkout is reported as not checked for importers and readers', needsParser, () => {
  const directory = path.join(scratch, 'no-git');
  write(directory, { 'index.html': page(IMPORT), [STAGE]: stage([]) });
  const report = check({ repoRoot: directory, env: { ...process.env, GIT_CEILING_DIRECTORIES: scratch } });
  assert.deepEqual(report.findings.map(finding => finding.kind), ['not-checked']);
});

test('findings never change the exit code', needsParser, () => {
  const report = check({ repoRoot: pages, page: page(`${IMPORT}\nfunction f(){ volume = null; }`) });
  assert.equal(report.findings.length, 1);
  assert.equal(report.status, 0);
});

test('a parser that is not there is reported as unavailable, not as a clean page', () => {
  const report = check({ repoRoot: pages, page: '', flags: [], env: { ...process.env, KAMINOS_UNRESOLVED_ACORN_MODULE: 'internal/no-such-parser' } });
  assert.equal(typeof report.unavailable, 'string');
  assert.equal(report.unavailable.includes('internal/no-such-parser'), true, report.unavailable);
});
