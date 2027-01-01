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
      parentPort.postMessage({ report: await checkPageState({ html: page ?? loadPage(repoRoot), stage: await loadStage(repoRoot), checkout: page === undefined ? repoRoot : null }) });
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
write(pages, { [STAGE]: stage(['camera', 'scene', 'overlay']) });
// What a page hands over is a test of its own; the other pages hand over every name, after their own lines.
const HANDS_OVER = `import {publishStage as handOver} from './${STAGE}';\nhandOver({burning, camera, scene, overlay});`;
const found = async (body, after = HANDS_OVER) => (await check({ repoRoot: pages, page: page(`${body}\n${after}`) })).findings.map(({ kind, name, lines }) => ({ kind, name, lines }));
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
  assert.deepEqual(await found('let camera;\nfunction f(){ camera = make(); { let camera = 1; use(camera); } }\nfunction g(){ camera = make(); }'), [{ kind: 'second-assignment', name: 'camera', lines: [4, 5] }]);
});

test('the stage is known by its path: with a query, from the root, and not by the end of another path', needsParser, async () => {
  const imports = async text => (await check({ repoRoot: pages, page: page(text) })).summary.match(/imports (\d) of 1 replaced/)[1];
  for (const source of [`./${STAGE}`, `./${STAGE}?v=1`, `/${STAGE}`]) assert.equal(await imports(`import {volume as smoke} from '${source}';`), '1', source);
  assert.equal(await imports(`import {volume} from './vendor/${STAGE}';`), '0');
});

test('only a name imported from the stage counts as one, not a whole module or a default import called the same', needsParser, async () => {
  for (const text of [`import * as volume from './${STAGE}';`, `import volume from './${STAGE}';`]) {
    assert.match((await check({ repoRoot: pages, page: page(text) })).summary, /imports 0 of 1 replaced/, text);
  }
});

test('a name declared as undefined is as empty as one declared with no value', needsParser, async () => {
  assert.deepEqual(await found('let camera = undefined;\nfunction initScene(){ camera = make(); }'), []);
  assert.deepEqual(await found('let camera = undefined;\nfunction initScene(){ camera = make(); }\nfunction later(){ camera = make(); }'),
    [{ kind: 'second-assignment', name: 'camera', lines: [4, 5] }]);
});

test('a name that starts at one value in the page and another in the stage is reported', needsParser, async () => {
  assert.deepEqual(await found('let burning;\nlet camera = null;'), [{ kind: 'start-differs', name: 'burning', lines: [3] }, { kind: 'start-differs', name: 'camera', lines: [4] }]);
});

test('a created-once name that the page declares and does not hand over is reported, at its declaration', needsParser, async () => {
  const names = 'let burning = null, camera;\nconst scene = make();\n', missing = (name, line) => ({ kind: 'not-handed-over', name, lines: [line] });
  const from = `import {publishStage} from './${STAGE}';\n`;
  assert.deepEqual(await found(names, `${from}publishStage({burning});\nif (typeof publishStage === 'function') publishStage({camera, scene});`), []);
  assert.deepEqual(await found(names, `${from}publishStage({burning, scene: scene});`), [missing('camera', 3)]);
  assert.deepEqual(await found(names, `${from}publishStage({burning});\n// publishStage({camera});\nconst text = 'publishStage({scene})', f = publishStage => publishStage({scene});`), [missing('camera', 3), missing('scene', 4)]);
  for (const other of ['function publishStage() {}', `import {publishStage} from './vendor/${STAGE}';`]) {
    assert.deepEqual(await found(names, `${other}\npublishStage({burning, camera, scene});`), [missing('burning', 3), missing('camera', 3), missing('scene', 4)], other);
  }
  const { findings: [{ message }] } = await check({ repoRoot: pages, page: page(`${names}${from}publishStage({burning, scene});`) });
  assert.equal(message.includes('publishStage({camera})'), true, message);
});

test('a hand-over whose names are not written out is not guessed at', needsParser, async () => {
  for (const given of ['state', '{...state}', '{[key]: value}']) assert.deepEqual(await found('let camera;', `import {publishStage} from './${STAGE}';\npublishStage(${given});`), [], given);
});

test('a page that does not parse is reported as a finding', needsParser, async () => {
  assert.deepEqual((await found('let = ;')).map(finding => finding.kind), ['parse-error']);
});

// Who imports the stage.

test('a file outside the page and the three folders that imports the stage is reported, however it is written', needsParser, async () => {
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

test('the page, the three folders, a test, a mention and another file called stage.mjs are not reported', needsParser, async () => {
  const report = await check({ repoRoot: checkout({
    'src/page/family.mjs': `import {volume} from '../workbench-state/stage.mjs';\nuse(volume);\n`,
    'src/workbench-host/flame.host.mjs': `import {volume} from '../workbench-state/stage.mjs';\nuse(volume);\n`,
    'src/workbench-wiring/flame.wiring.mjs': `import {volume} from '../workbench-state/stage.mjs';\nuse(volume);\n`,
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

// Who imports a page module.

test('a file outside the page and the three folders that imports a page module is reported, however it is written', needsParser, async () => {
  const report = await check({ repoRoot: checkout({
    'src/page/splat.mjs': 'export const crop = 1;\n',
    'experiments/plain.mjs': "\nimport {f} from '../src/page/shared.mjs';\nimport '../src/page/splat.mjs';\nuse(f);\n",
    'experiments/from-the-root.js': "import {f} from '/src/page/shared.mjs?v=1';\nuse(f);\n",
    'src/passes-it-on.mjs': "export * from './page/shared.mjs';\nexport const again = () => import('./page/shared.mjs');\n",
    'src/workbench-state/other.mjs': "export const load = () => import('../page/shared.mjs');\n",
    'demos/other.html': "<!doctype html>\n<script type=\"module\">\nimport {f} from '../src/page/shared.mjs';\nuse(f);\n</script>\n",
  }) });
  assert.deepEqual(report.findings.map(({ kind, file, lines, imports }) => `${kind} ${file}:${lines} ${imports}`).sort(), ['demos/other.html:3', 'experiments/from-the-root.js:1', 'experiments/plain.mjs:2', 'src/passes-it-on.mjs:1,2', 'src/workbench-state/other.mjs:1']
    .map(at => `outside-import ${at} src/page/shared.mjs`).concat('outside-import experiments/plain.mjs:3 src/page/splat.mjs').sort());
  for (const { message, imports } of report.findings) assert.equal(message.includes(imports), true, message);
});

test('the page, the three folders, a test, a mention and another folder called page may have a page module\'s path', needsParser, async () => {
  const use = from => `import {f} from '${from}';\nuse(f);\n`;
  const report = await check({ repoRoot: checkout({
    'index.html': page(`${IMPORT}\nimport {f} from './src/page/shared.mjs';`),
    'src/page/family.mjs': use('./shared.mjs'),
    'src/workbench-host/flame.host.mjs': use('../page/shared.mjs'),
    'src/workbench-wiring/flame.wiring.mjs': use('../page/shared.mjs'),
    'tests/family.mjs': use('../src/page/shared.mjs'),
    'src/beside.test.mjs': use('./page/shared.mjs'),
    'experiments/mentions.mjs': "// import {f} from '../src/page/shared.mjs';\nexport const text = \"import('../src/page/shared.mjs')\";\n",
    'experiments/book/reader.mjs': use('./page/shared.mjs'),
    'experiments/book/page/shared.mjs': 'export const f = 1;\n',
  }) });
  assert.deepEqual(report.findings, []);
});

// Who reads each name.

test('a name that no module reads is reported on main itself, and nothing else there is wrong', needsParser, async () => {
  const report = await check({ repoRoot: checkout({}, { base: { [STAGE]: stage(['camera', 'old']), 'src/page/family.mjs': "import {camera} from '../workbench-state/stage.mjs';\nuse(camera);\n" } }) });
  assert.deepEqual(report.findings.map(({ kind, names, added }) => ({ kind, names, added })), [{ kind: 'no-reader', names: ['old'], added: false }]);
  assert.deepEqual(report.notes.filter(note => note.kind === 'no-reader'), []);
  assert.equal(report.summary.startsWith('1 to fix;'), true, report.summary);
  assert.equal(report.findings[0].message.includes('this branch'), false, report.findings[0].message);
});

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

test('a name that loses its last reader is a warning of its own, apart from those main already had without one', needsParser, async () => {
  const names = ['camera', 'old'], reads = "import {camera} from '../workbench-state/stage.mjs';\nuse(camera);\n";
  const base = { [STAGE]: stage(names), 'src/page/family.mjs': reads };
  const report = await check({ repoRoot: checkout({ 'src/page/family.mjs': null }, { base }) });
  assert.deepEqual(kinds(report, 'no-reader').map(({ names, added }) => ({ names, added })), [{ names: ['camera'], added: true }, { names: ['old'], added: false }]);
  const [own, mains] = kinds(report, 'no-reader').map(({ message }) => message);
  assert.deepEqual([own.startsWith('this branch leaves camera '), own.includes('old'), mains.includes('this branch'), mains.includes('camera')], [true, false, false, false], `${own}\n${mains}`);
  assert.equal(report.summary.startsWith('2 to fix;'), true, report.summary);
});

test('without main to compare with, every name that has no reader is reported, with the reason', needsParser, async () => {
  const report = await check({ repoRoot: checkout({}, { base: { [STAGE]: stage(['camera']) }, main: 'elsewhere' }) });
  assert.deepEqual(kinds(report, 'no-reader').map(finding => finding.names), [['camera']]);
  assert.equal(kinds(report, 'no-reader')[0].added, null);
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
  assert.deepEqual(already.findings.map(({ kind, names, added }) => ({ kind, names, added })), [{ kind: 'outside-import', names: undefined, added: undefined }, { kind: 'no-reader', names: ['camera'], added: false }]);
  assert.deepEqual(already.notes.map(({ kind, names }) => ({ kind, names })), [{ kind: 'one-family', names: ['scene'] }]);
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
  const wrong = page(`${IMPORT}\nlet burning = null;\nfunction f(){ burning = 1; }\nfunction g(){ burning = 2; }\npublishStage({burning});`);
  const repoRoot = checkout({ 'index.html': wrong, 'experiments/plain.mjs': `import {volume} from '../${STAGE}';\nuse(volume);\n` });
  const whole = command({ repoRoot }), alone = command({ repoRoot, page: wrong });
  assert.deepEqual(whole.findings.map(finding => finding.kind), ['second-assignment', 'outside-import']);
  assert.deepEqual(alone.findings.map(finding => finding.kind), ['second-assignment']);
  assert.deepEqual([whole.status, alone.status], [0, 0]);
});

test('a parser that is not there is reported as unavailable, not as a clean page', () => {
  const report = command({ repoRoot: pages, page: '', flags: [], env: { ...process.env, KAMINOS_UNRESOLVED_ACORN_MODULE: 'internal/no-such-parser' } });
  assert.equal(typeof report.unavailable, 'string');
  assert.equal(report.unavailable.includes('internal/no-such-parser'), true, report.unavailable);
});
