// kaminos-test: node
// Names that the authoring page's inline scripts and handler attributes use
// without declaring them anywhere the browser would find them, and names that
// they import and then assign. A deleted function whose call stays behind
// throws a ReferenceError, and an assigned import a TypeError, only when that
// code runs; tools/index-html-unresolved-names.mjs finds both from the source.
//
// This is a warning flow: each finding in index.html prints one line,
//   kaminos-test-warning: index.html unresolved name <name> at <line>:<col>; <remedy>
//   kaminos-test-warning: index.html assigns <name> at <line>:<col>; <module and setter>
// and the test passes. A checker that cannot run (Node's bundled parser is
// unavailable) prints a warning naming why and passes. KAMINOS_STRICT_UNRESOLVED=1
// turns findings, and a checker that cannot run, into failures.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tool = path.join(root, 'tools', 'index-html-unresolved-names.mjs');
const WARNING = 'kaminos-test-warning: ';
const EXIT_PARSER_UNAVAILABLE = 3;

// Runs the checker over one file. Returns { report } when it ran, or
// { unavailable } with the reason when it could not.
function check(file, env = process.env) {
  const res = spawnSync(process.execPath, ['--expose-internals', tool, '--json', file], { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 });
  if (res.status === EXIT_PARSER_UNAVAILABLE) return { unavailable: (res.stderr || '').trim() || 'parser unavailable' };
  try { return { report: JSON.parse(res.stdout), status: res.status }; }
  catch { return { unavailable: `the checker exited ${res.status} without a report: ${(res.stderr || '').trim().split('\n')[0]}` }; }
}

// The index.html scan as warnings, or as failures under strict mode.
function scan(file, { label = 'index.html', strict = false, env = process.env } = {}) {
  const result = check(file, env);
  const warnings = [];
  if (result.unavailable) {
    warnings.push(`${WARNING}${label} unresolved-name check did not run: ${result.unavailable}; use a Node release that bundles acorn, or set KAMINOS_UNRESOLVED_ACORN_MODULE to its module path`);
  } else {
    for (const e of result.report.parseErrors) warnings.push(`${WARNING}${label} parse error in ${e.context} at ${e.line}:${e.column}: ${e.message}; fix the script so it parses`);
    for (const u of result.report.unresolved) warnings.push(`${WARNING}${label} unresolved name ${u.name} at ${u.line}:${u.column}; check the name is defined in ${label} or in a script it loads`);
    for (const a of result.report.importAssignments) warnings.push(`${WARNING}${label} assigns ${a.name} at ${a.places.map(p => `${p.line}:${p.column}`).join(', ')}; ${a.why}`);
  }
  return { warnings, failed: strict && warnings.length > 0, result };
}

// Writes one page, and the modules it imports, to a folder of their own.
function scratch(t, name, html, modules = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaminos-unresolved-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [file, text] of Object.entries({ ...modules, [name]: html })) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  return path.join(dir, name);
}

const strict = process.env.KAMINOS_STRICT_UNRESOLVED === '1';

test(`index.html: unresolved names are ${strict ? 'failures (KAMINOS_STRICT_UNRESOLVED=1)' : 'reported as warnings'}`, () => {
  const { warnings, failed } = scan(path.join(root, 'index.html'), { strict });
  for (const line of warnings) console.log(line);
  assert.equal(failed, false, `KAMINOS_STRICT_UNRESOLVED=1 and the check reported:\n${warnings.join('\n')}`);
});

// The checker's own behavior, on fixtures; independent of index.html's
// current contents, so a lane's edit to the page cannot fail it. A checker
// that cannot run skips these with a warning unless strict.
let parserProbe = null;
function requireParser(t) {
  if (!parserProbe) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaminos-unresolved-probe-'));
    fs.writeFileSync(path.join(dir, 'probe.html'), '<script>let a = 1;</script>');
    parserProbe = check(path.join(dir, 'probe.html'));
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const probe = parserProbe;
  if (!probe.unavailable) return true;
  if (strict) assert.fail(`the checker cannot run: ${probe.unavailable}`);
  t.skip(`the checker cannot run: ${probe.unavailable}`);
  return false;
}

const PLANTED = `<!doctype html><html><body>
<div id="scene-object-list"></div>
<script type="module">
function pruneSceneGroups() {}
function renderSceneObjectList() {
  const list = document.getElementById('scene-object-list');
  if (!list) return;
  renderSceneImportStatus();
  pruneSceneGroups();
}
window.kaminosSceneAuthoring = { addMesh: () => renderSceneObjectList() };
</script>
</body></html>`;

test('a call to a deleted function is a finding with its line and column; strict mode fails on it', t => {
  if (!requireParser(t)) return;
  const file = scratch(t, 'planted.html', PLANTED);
  const planted = scan(file, { label: 'planted.html', strict: true });
  assert.deepEqual(planted.warnings, [`${WARNING}planted.html unresolved name renderSceneImportStatus at 8:3; check the name is defined in planted.html or in a script it loads`]);
  assert.equal(planted.failed, true, 'strict mode fails on the finding');
  assert.equal(scan(file, { label: 'planted.html' }).failed, false, 'the default mode only warns');
  const fixed = scan(scratch(t, 'fixed.html', PLANTED.replace('  renderSceneImportStatus();\n', '')), { label: 'fixed.html', strict: true });
  assert.deepEqual(fixed.warnings, []);
  assert.equal(fixed.failed, false);
});

test('scoping: module names are invisible to handlers and classic scripts; declared, imported and window-assigned names resolve', t => {
  if (!requireParser(t)) return;
  const html = `<!doctype html><html><body>
<button onclick="moduleOnly()">a</button>
<button onclick="exposed(); classicFn(event)">b</button>
<script type="module">
import { thing } from './x.js';
function moduleOnly() {}
window.exposed = () => thing;
const { a, b: [c = a] } = {};
try { c(); } catch (err) { console.log(err, arguments_like); }
class K { static #p = 1; m(x, ...rest) { return [x, rest, this, K, typeof neverDeclared]; } }
for (const [k, v] of Object.entries({})) label: { if (k) break label; v(); }
</script>
<script>
function classicFn(e) { var local = e; return local && moduleOnly; }
</script>
</body></html>`;
  const { result } = scan(scratch(t, 'scoping.html', html));
  assert.deepEqual(result.report.unresolved.map(u => [u.name, u.line]),
    [['moduleOnly', 2], ['arguments_like', 9], ['moduleOnly', 14]]);
});

// A module exports a variable and a function that sets it. In the page the variable is a read-only import.
const MODULES = {
  'src/page/flame.mjs': `export let pose = null, lonely = 1;
export function setPose(value) { pose = value; }
export { near, nearSetter as setNear } from './near.mjs';
export * from './far.mjs';
export default {};
`,
  'src/page/near.mjs': 'export let near = 0;\nexport const nearSetter = value => { near = value; };\n',
  'src/page/far.mjs': "export * from './flame.mjs';\nexport let far = 0;\nexport const { setFar } = { setFar(value) { far = value; } };\n",
  'src/page/broken.mjs': 'let = ;\n',
};
const modulePage = body => `<!doctype html>\n<script type="module">\n${body}\n</script>\n`;
function scanModule(t, body, options = {}) { return scan(scratch(t, 'page.html', modulePage(body), MODULES), { label: 'page.html', ...options }); }

test('an assignment to an imported name is a finding in every form it can take; strict mode fails on it', t => {
  if (!requireParser(t)) return;
  const body = `import {a, b, c, d, e, f, g, h, i, j, k} from './src/page/flame.mjs';
const make = () => [], use = make;
function forms() {
  a = 1; b += 1; c ??= make(); d++; --e;
  ({f} = make()); ({x: {y: g = 1}} = make()); [h] = make(); [...i] = make();
  for (j of make()) use();
}
const state = {set k(value) { k = value; }};
use(forms, state);`;
  const { result, warnings, failed } = scanModule(t, body, { strict: true });
  assert.deepEqual(result.report.importAssignments.map(({ name, places }) => [name, places.map(({ line }) => line)]),
    [['a', [6]], ['b', [6]], ['c', [6]], ['d', [6]], ['e', [6]], ['f', [7]], ['g', [7]], ['h', [7]], ['i', [7]], ['j', [8]], ['k', [10]]]);
  assert.deepEqual([result.report.unresolved, result.report.ok, result.status, warnings.length, failed], [[], false, 1, 11, true]);
});

test('the finding gives every place, the module, and the setter to call when the module exports one', t => {
  if (!requireParser(t)) return;
  const { warnings } = scanModule(t, `import {pose, lonely, near, far} from '/src/page/flame.mjs?v=1';
function one() { pose = 1; }
function two() { pose = 2; near = 1; far = 1; lonely = 1; }
window.both = [one, two];`);
  const from = 'the page imports it from src/page/flame.mjs, so the line throws when it runs;';
  assert.deepEqual(warnings, [
    `${WARNING}page.html assigns pose at 4:18, 5:18; ${from} call setPose(value) instead, imported from the same module`,
    `${WARNING}page.html assigns near at 5:28; ${from} call setNear(value) instead, imported from the same module`,
    `${WARNING}page.html assigns far at 5:38; ${from} call setFar(value) instead, imported from the same module`,
    `${WARNING}page.html assigns lonely at 5:47; ${from} it exports no setLonely: export one there and call it`]);
});

test('a renamed import is reported under the page\'s name for it, with the setter of the name the module exports', t => {
  if (!requireParser(t)) return;
  const { warnings } = scanModule(t, "import {pose as flamePose} from './src/page/flame.mjs';\nflamePose = 1;");
  assert.deepEqual(warnings, [`${WARNING}page.html assigns flamePose at 4:1; the page imports pose as flamePose from src/page/flame.mjs, so the line throws when it runs; call setPose(value) instead, imported from the same module`]);
});

test('a default import, a whole module and a package have no setter to call', t => {
  if (!requireParser(t)) return;
  const { result } = scanModule(t, `import plain, {default as named} from './src/page/flame.mjs';
import * as whole from './src/page/flame.mjs';
import * as THREE from 'three';
import {Vector3} from 'three';
plain = 1; named = 1; whole = 1; THREE = 1; Vector3 = 1;`);
  assert.deepEqual(result.report.importAssignments.map(({ name, from, setter }) => [name, from, setter]),
    [['plain', 'src/page/flame.mjs', null], ['named', 'src/page/flame.mjs', null], ['whole', 'src/page/flame.mjs', null], ['THREE', 'three', null], ['Vector3', 'three', null]]);
  for (const { why } of result.report.importAssignments) assert.match(why, /; give the value to a variable of the page's own$/);
});

test('a module that is missing or does not parse leaves the setter unknown, and the assignment is still a finding', t => {
  if (!requireParser(t)) return;
  const { result: { report } } = scanModule(t, `import {pose} from './src/page/none.mjs';
import {pose as other} from './src/page/broken.mjs';
pose = 1; other = 1;`);
  assert.deepEqual(report.importAssignments.map(({ setter }) => setter), [null, null]);
  const [none, broken] = report.importAssignments.map(({ why }) => why);
  assert.match(none, /; whether it exports setPose is not known, because src\/page\/none\.mjs could not be read: ENOENT$/);
  assert.match(broken, /; whether it exports setPose is not known, because src\/page\/broken\.mjs does not parse: /);
});

test('without the page\'s folder the modules are not read, and the finding says what to look for', t => {
  if (!requireParser(t)) return;
  const program = `import {analyzeHtml} from ${JSON.stringify(pathToFileURL(tool).href)};
console.log(JSON.stringify(analyzeHtml(${JSON.stringify(modulePage("import {pose} from './src/page/flame.mjs';\npose = 1;"))}).importAssignments));`;
  const run = spawnSync(process.execPath, ['--expose-internals', '--input-type=module', '-e', program], { encoding: 'utf8' });
  const [{ setter, why }] = JSON.parse(run.stdout);
  assert.equal(setter, null);
  assert.match(why, /; call setPose\(value\) instead if src\/page\/flame\.mjs exports it$/);
});

test('reading an import, calling its setter, changing what it holds and a local of its name are no finding', t => {
  if (!requireParser(t)) return;
  const { result: { report }, warnings } = scanModule(t, `import {pose, setPose, near, far} from './src/page/flame.mjs';
const make = () => [], view = {};
setPose(1); pose.x = 1; pose.y++; view.pose = pose; ({a: pose.z} = make());
function f(pose) { pose = 1; }
function g() { let far; far = 1; for (const near of make()) view.near = near; }
// pose = 1;
const text = 'pose = 1;';
window.all = [f, g, near, far, text];`);
  assert.deepEqual([report.importAssignments, warnings, report.ok], [[], [], true]);
});

test('a module script does not see the imports of another: assigning one there is an unresolved name', t => {
  if (!requireParser(t)) return;
  const html = `${modulePage("import {pose} from './src/page/flame.mjs';\nwindow.read = () => pose;")}${modulePage('pose++;')}`;
  const { result: { report } } = scan(scratch(t, 'two.html', html, MODULES), { label: 'two.html' });
  assert.deepEqual([report.importAssignments, report.unresolved.map(({ name, line, write }) => [name, line, write])], [[], [['pose', 8, true]]]);
});

test('read by a person, the command prints the same finding with each place on a line, and exits 1', t => {
  if (!requireParser(t)) return;
  const file = scratch(t, 'page.html', modulePage("import {pose} from './src/page/flame.mjs';\npose = 1;"), MODULES);
  const run = spawnSync(process.execPath, [tool, path.basename(file)], { encoding: 'utf8', cwd: path.dirname(file) });
  const lines = run.stdout.split('\n');
  assert.deepEqual([run.status, ...lines.slice(0, 2)], [1,
    'pose: 1 assignment to an import; the page imports it from src/page/flame.mjs, so the line throws when it runs; call setPose(value) instead, imported from the same module',
    '  page.html:4:1  in module script #1']);
  assert.match(lines[2], /^FAILED  0 unresolved, 1 assigned imports, /);
});

test('a parser that cannot be loaded is a warning naming why, and a failure only in strict mode', t => {
  const env = { ...process.env, KAMINOS_UNRESOLVED_ACORN_MODULE: 'internal/deps/kaminos-no-such-parser' };
  const file = scratch(t, 'any.html', '<script>let a = 1;</script>');
  const relaxed = scan(file, { label: 'any.html', env });
  assert.equal(relaxed.warnings.length, 1);
  assert.match(relaxed.warnings[0], /^kaminos-test-warning: any\.html unresolved-name check did not run: parser unavailable: .*kaminos-no-such-parser.*; use a Node release that bundles acorn, or set KAMINOS_UNRESOLVED_ACORN_MODULE to its module path$/);
  assert.equal(relaxed.failed, false);
  assert.equal(scan(file, { label: 'any.html', env, strict: true }).failed, true);
});
