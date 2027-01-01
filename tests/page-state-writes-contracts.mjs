// kaminos-test: node
// Direct assignments in the page to state that src/workbench-state/stage.mjs holds. Nothing else catches them: the
// page loads, tools/index-html-unresolved-names.mjs passes, and the mistake shows only when the line runs.
//
// This is a warning flow: each finding in the page prints one line,
//   kaminos-test-warning: page state: <what is wrong and where>; <remedy>
// and the test passes. So does a checker that cannot run (Node's bundled parser is unavailable), which warns why.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tool = path.join(root, 'tools', 'page-state-writes.mjs');
const EXIT_PARSER_UNAVAILABLE = 3;

// Runs the checker over a page given on stdin, or over this checkout's page, always against this checkout's stage.
function check({ page, env = process.env } = {}) {
  const args = ['--json', '--repo-root', root, ...(page === undefined ? [] : ['--page', '-'])];
  // The page's own run finds the parser by itself; the small pages skip that extra process.
  const run = spawnSync(process.execPath, [...(page === undefined ? [] : ['--expose-internals']), tool, ...args], { encoding: 'utf8', input: page ?? '', env, maxBuffer: 64 * 1024 * 1024 });
  if (run.status === EXIT_PARSER_UNAVAILABLE) return { unavailable: run.stderr.trim() };
  assert.equal(run.stdout.startsWith('{'), true, `the checker exited ${run.status} without a report: ${run.stderr.trim()}`);
  return { ...JSON.parse(run.stdout), status: run.status };
}

test('the page: direct assignments to stage state are reported as warnings', () => {
  const report = check();
  if (report.unavailable) { console.log(`kaminos-test-warning: page state: the check did not run: ${report.unavailable}`); return; }
  console.log(`page state: ${report.declared} of ${report.createdOnce} created-once names are declared in ${report.file}, ${report.imported} of ${report.replaced} replaced names are imported there; ${report.findings.length} to fix`);
  for (const finding of report.findings) console.log(`kaminos-test-warning: page state: ${finding.message}`);
});

// The checker itself, on small pages and the real stage.
const available = !check({ page: '' }).unavailable;
const page = body => `<!doctype html>\n<script type="module">\n${body}\n</script>\n`;
const found = body => check({ page: page(body) }).findings.map(({ kind, name, lines }) => ({ kind, name, lines }));
const IMPORT = "import {publishStage,volumePrototype,setVolumePrototype} from './src/workbench-state/stage.mjs';";

test('one assignment to a created-once name is fine, and so is none', { skip: !available }, () => {
  assert.deepEqual(found(`${IMPORT}\nlet groundPlane = null, camera;\nconst workingScene = make();\nfunction initScene(){ groundPlane = make(); ({camera} = make()); }`), []);
});

test('a second assignment to a created-once name is reported, with every line that assigns it', { skip: !available }, () => {
  assert.deepEqual(found('let groundPlane = null;\nfunction initScene(){ groundPlane = make(); }\nfunction later(){ groundPlane = make(); }'),
    [{ kind: 'second-assignment', name: 'groundPlane', lines: [4, 5] }]);
});

test('a name the page starts with something it builds has had its one assignment', { skip: !available }, () => {
  assert.deepEqual(found('let hybridSplatOverlayState = {on:false};\nfunction reset(){ hybridSplatOverlayState = {on:false}; }'),
    [{ kind: 'second-assignment', name: 'hybridSplatOverlayState', lines: [3, 4] }]);
  assert.deepEqual(found('const workingScene = make();\nfunction reset(){ workingScene = make(); }'),
    [{ kind: 'second-assignment', name: 'workingScene', lines: [3, 4] }]);
});

test('an accessor, a destructuring pattern, a loop head and an update each count as an assignment', { skip: !available }, () => {
  const first = 'let camera;\nfunction initScene(){ camera = make(); }\n';
  for (const second of ['const state = {set camera(value){ camera = value; }};', 'function f(){ ({a:{camera}} = make()); }', 'function f(){ [camera = 1] = make(); }',
    'function f(){ for (camera of make()) use(camera); }', 'function f(){ camera++; }', 'function f(){ camera ??= make(); }']) {
    assert.deepEqual(found(first + second), [{ kind: 'second-assignment', name: 'camera', lines: [4, 5] }], second);
  }
});

test('a local of the same name is not the page\'s state', { skip: !available }, () => {
  assert.deepEqual(found(`${IMPORT}\nlet camera;\nfunction initScene(){ camera = make(); }\nfunction f(camera){ camera = 1; }\nfunction g(){ { let volumePrototype; volumePrototype = 1; } return object.camera = 2; }`), []);
});

test('a local in an inner block does not hide a write to the page\'s state beside it', { skip: !available }, () => {
  assert.deepEqual(found(`${IMPORT}\nfunction f(){ volumePrototype = null; { let volumePrototype = 1; use(volumePrototype); } }`),
    [{ kind: 'direct-assignment', name: 'volumePrototype', lines: [4] }]);
});

test('a direct assignment to an imported name is reported and names the setter', { skip: !available }, () => {
  const { findings: [finding, ...rest] } = check({ page: page(`${IMPORT}\nfunction f(){ volumePrototype = null; }\nfunction g(){ setVolumePrototype(null); }`) });
  assert.deepEqual(rest, []);
  assert.equal(finding.kind, 'direct-assignment');
  assert.deepEqual(finding.lines, [4]);
  assert.equal(finding.message.includes('setVolumePrototype('), true, finding.message);
});

test('an imported name is followed through the local name the page gives it', { skip: !available }, () => {
  assert.deepEqual(found("import {volumePrototype as volume} from './src/workbench-state/stage.mjs';\nfunction f(){ volume = null; }"),
    [{ kind: 'direct-assignment', name: 'volumePrototype', lines: [4] }]);
});

test('a name that starts at one value in the page and another in the stage is reported', { skip: !available }, () => {
  assert.deepEqual(found('let groundPlane;\nlet camera = null;'),
    [{ kind: 'start-differs', name: 'groundPlane', lines: [3] }, { kind: 'start-differs', name: 'camera', lines: [4] }]);
});

test('findings never change the exit code', { skip: !available }, () => {
  const report = check({ page: page(`${IMPORT}\nfunction f(){ volumePrototype = null; }`) });
  assert.equal(report.findings.length, 1);
  assert.equal(report.status, 0);
});

test('a parser that is not there is reported as unavailable, not as a clean page', () => {
  const report = check({ page: '', env: { ...process.env, KAMINOS_UNRESOLVED_ACORN_MODULE: 'internal/no-such-parser' } });
  assert.equal(typeof report.unavailable, 'string');
  assert.equal(report.unavailable.includes('internal/no-such-parser'), true, report.unavailable);
});

test('a page that does not parse is reported as a finding', { skip: !available }, () => {
  assert.deepEqual(found('let = ;').map(finding => finding.kind), ['parse-error']);
});
