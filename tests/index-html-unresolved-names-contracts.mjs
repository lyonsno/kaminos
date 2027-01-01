// kaminos-test: node
// Names that the authoring page's scripts and handler attributes use without
// declaring them anywhere the browser would find them: index.html's inline
// scripts and handlers, and legacy-page-remainder.mjs, the module the page
// starts. A deleted function whose call stays behind throws a ReferenceError
// only when that code runs; tools/index-html-unresolved-names.mjs finds it
// from the source.
//
// This is a warning flow: each finding prints one line that names its file,
//   kaminos-test-warning: index.html unresolved name <name> at <line>:<col>; <remedy>
//   kaminos-test-warning: legacy-page-remainder.mjs unresolved name <name> at <line>:<col>; <remedy>
// and the test passes. A checker that cannot run (Node's bundled parser is
// unavailable) prints a warning naming why and passes. KAMINOS_STRICT_UNRESOLVED=1
// turns findings, and a checker that cannot run, into failures.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tool = path.join(root, 'tools', 'index-html-unresolved-names.mjs');
const WARNING = 'kaminos-test-warning: ';
const EXIT_PARSER_UNAVAILABLE = 3;

// Runs the checker over one page and the module files it starts. Returns
// { report } when it ran, or { unavailable } with the reason when it could not.
function check(file, env = process.env, modules = []) {
  const res = spawnSync(process.execPath, ['--expose-internals', tool, '--json', ...modules.flatMap(module => ['--module', module]), file], { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 });
  if (res.status === EXIT_PARSER_UNAVAILABLE) return { unavailable: (res.stderr || '').trim() || 'parser unavailable' };
  try { return { report: JSON.parse(res.stdout), status: res.status }; }
  catch { return { unavailable: `the checker exited ${res.status} without a report: ${(res.stderr || '').trim().split('\n')[0]}` }; }
}

// The scan of a page and its module files as warnings, or as failures under
// strict mode. A finding in a module file is named by that file.
function scan(file, { label = 'index.html', strict = false, env = process.env, modules = [] } = {}) {
  const result = check(file, env, modules);
  const warnings = [];
  if (result.unavailable) {
    warnings.push(`${WARNING}${label} unresolved-name check did not run: ${result.unavailable}; use a Node release that bundles acorn, or set KAMINOS_UNRESOLVED_ACORN_MODULE to its module path`);
  } else {
    const named = entry => (entry.file ? path.basename(entry.file) : label);
    for (const e of result.report.parseErrors) warnings.push(`${WARNING}${named(e)} parse error in ${e.context} at ${e.line}:${e.column}: ${e.message}; fix the script so it parses`);
    for (const u of result.report.unresolved) warnings.push(`${WARNING}${named(u)} unresolved name ${u.name} at ${u.line}:${u.column}; check the name is defined in ${named(u)} or in a script it loads`);
  }
  return { warnings, failed: strict && warnings.length > 0, result };
}

function scratch(t, name, html) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaminos-unresolved-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, name);
  fs.writeFileSync(file, html);
  return file;
}

const strict = process.env.KAMINOS_STRICT_UNRESOLVED === '1';

const PAGE_MODULE = 'legacy-page-remainder.mjs';

test(`index.html and ${PAGE_MODULE}: unresolved names are ${strict ? 'failures (KAMINOS_STRICT_UNRESOLVED=1)' : 'reported as warnings'}`, () => {
  const { warnings, failed, result } = scan(path.join(root, 'index.html'), { strict, modules: [path.join(root, PAGE_MODULE)] });
  for (const line of warnings) console.log(line);
  assert.equal(failed, false, `KAMINOS_STRICT_UNRESOLVED=1 and the check reported:\n${warnings.join('\n')}`);
  // What the scan covered, for the log. A run that did not read the module is not a scan of the page.
  if (result.report) {
    const [module] = result.report.modules;
    console.log(`scanned ${result.report.scripts.filter(s => s.kind === 'module' || s.kind === 'classic').length} inline scripts, ${result.report.handlers.count} handlers and ${module?.file ?? 'no module file'} (${module?.lines ?? 0} lines, ${module?.declarations ?? 'unparsed'} top-level names)`);
    assert.deepEqual(result.report.modules.map(entry => path.basename(entry.file)), [PAGE_MODULE]);
    assert.ok(module.lines > 0, 'the module file was read as empty');
  }
});

// With no file named, the command reads this checkout's page and the module
// it starts: the same scan as the test above.
test('with no file named the command scans this checkout\'s page and its module', t => {
  if (!requireParser(t)) return;
  const bare = spawnSync(process.execPath, ['--expose-internals', tool, '--json'], { encoding: 'utf8', cwd: os.tmpdir(), maxBuffer: 64 * 1024 * 1024 });
  const report = JSON.parse(bare.stdout);
  assert.equal(path.basename(report.file), 'index.html');
  assert.deepEqual(report.modules.map(entry => path.basename(entry.file)), [PAGE_MODULE]);
  const named = check(path.join(root, 'index.html'), process.env, [path.join(root, PAGE_MODULE)]).report;
  assert.deepEqual([report.unresolved.length, report.windowAssignments, report.modules[0].lines], [named.unresolved.length, named.windowAssignments, named.modules[0].lines]);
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

// The page starts its application module from a file. The checker reads that
// file as one more module script of the page.
const STARTS_MODULE = `<!doctype html><html><body>
<button onclick="exposed(); missing()">a</button>
<script type="module">
import {startScenePage} from './src/scene-page-entry.mjs';
void startScenePage();
</script>
<script>
function classicFn() { return moduleOnly; }
</script>
</body></html>`;
const MODULE_TEXT = `import { thing } from './src/x.mjs';
function moduleOnly() { return lost(thing); }
window.exposed = () => moduleOnly() + startScenePage;
`;

test('a module file the page starts is scanned with it: its window names resolve in the page, its own findings carry its file and line', t => {
  if (!requireParser(t)) return;
  const page = scratch(t, 'page.html', STARTS_MODULE);
  const module = path.join(path.dirname(page), PAGE_MODULE);
  fs.writeFileSync(module, MODULE_TEXT);
  const both = scan(page, { label: 'page.html', modules: [module] });
  // exposed resolves through the module's window assignment; the module's
  // top-level names stay its own, and so do the loader script's.
  assert.deepEqual(both.result.report.unresolved.map(u => [u.name, u.file ? path.basename(u.file) : 'page.html', u.line, u.column]),
    [['missing', 'page.html', 2, 29], ['moduleOnly', 'page.html', 8, 31], ['lost', PAGE_MODULE, 2, 32], ['startScenePage', PAGE_MODULE, 3, 39]]);
  assert.deepEqual(both.warnings.slice(2), [
    `${WARNING}${PAGE_MODULE} unresolved name lost at 2:32; check the name is defined in ${PAGE_MODULE} or in a script it loads`,
    `${WARNING}${PAGE_MODULE} unresolved name startScenePage at 3:39; check the name is defined in ${PAGE_MODULE} or in a script it loads`,
  ]);
  assert.deepEqual(both.result.report.modules.map(entry => [path.basename(entry.file), entry.lines, entry.declarations]), [[PAGE_MODULE, 3, 2]]);
  assert.deepEqual(both.result.report.windowAssignments, ['exposed']);
  // Without the module the page's use of exposed is one more finding: leaving the module out is never a quieter report.
  const alone = scan(page, { label: 'page.html' });
  assert.deepEqual(alone.result.report.unresolved.map(u => u.name), ['exposed', 'missing', 'moduleOnly']);
  assert.deepEqual(alone.result.report.modules, []);
});

test('a module file that does not parse, or cannot be read, is reported and never skipped', t => {
  if (!requireParser(t)) return;
  const page = scratch(t, 'page.html', STARTS_MODULE);
  const module = path.join(path.dirname(page), PAGE_MODULE);
  fs.writeFileSync(module, 'const ok = 1;\nconst = ;\n');
  const broken = scan(page, { label: 'page.html', modules: [module], strict: true });
  assert.equal(broken.result.status, 1);
  assert.deepEqual(broken.result.report.parseErrors.map(e => [path.basename(e.file), e.line, e.context]), [[PAGE_MODULE, 2, `module file ${PAGE_MODULE}`]]);
  assert.match(broken.warnings[0], new RegExp(`^${WARNING}legacy-page-remainder\\.mjs parse error in module file legacy-page-remainder\\.mjs at 2:\\d+: `));
  assert.equal(broken.failed, true);
  const absent = scan(page, { label: 'page.html', modules: [path.join(path.dirname(page), 'no-such-module.mjs')] });
  assert.deepEqual(absent.warnings.length, 1);
  assert.match(absent.warnings[0], /^kaminos-test-warning: page\.html unresolved-name check did not run: the checker exited 2 without a report: .*no-such-module\.mjs/);
  const unnamed = spawnSync(process.execPath, ['--expose-internals', tool, '--json', page, '--module'], { encoding: 'utf8' });
  assert.equal(unnamed.status, 2);
  assert.match(unnamed.stderr, /--module requires a file/);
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
