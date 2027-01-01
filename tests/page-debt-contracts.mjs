// kaminos-test: node
// Page debt: how much still depends on index.html being one file. Three
// counts, measured from source by tools/page-debt.mjs:
//   - test files that read the page's text, split into those that extract
//     code from it and run it and those that assert on its text;
//   - lines in the page's inline module;
//   - distinct window names assigned in that module or in a source file under
//     src/, generated bundles left out, and how many of them only under src/.
//
// Every run writes one line per count to this test's log,
//   page debt: <count>; this branch adds <n>
// comparing the working tree with the branch's merge-base with main, and the
// test passes whatever the counts are. This is also a warning flow, and it
// warns only when there is something to do: a line is printed as
//   kaminos-test-warning: page debt: ...
// when the branch raises that count, when the comparison with main could not
// be made, and when the module or the page could not be found. A branch that
// lowers a count, or changes none, has log lines and no warning, so main's
// runs can read "tests clean". Nothing here reads "adds 0" by default.
//
// The census sorts test files by their text. The sample sources live in
// tests/fixtures/page-debt/*.txt and this file loads them asynchronously:
// written inline, or loaded with the synchronous call the census looks for,
// they would make it count this file as one more reader of the page.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { classifyPageTextTest, inlineModule, assignedWindowNames, measurePageDebt, pageDebtLines, pageDebtReport } from '../tools/page-debt.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tool = path.join(root, 'tools', 'page-debt.mjs');
const WARNING = 'kaminos-test-warning: ';
const sample = name => readFile(path.join(root, 'tests', 'fixtures', 'page-debt', `${name}.txt`), 'utf8');
const [EXTRACT, PIN, PY_PIN, BROWSER, MENTION, COPY, ELSEWHERE] = await Promise.all(
  ['extract-and-run.mjs', 'assert-on-text.mjs', 'assert-on-text.py', 'drives-a-page.mjs', 'mentions-only.mjs', 'reads-without-asserting.mjs', 'another-file.mjs'].map(sample));

// A page shaped like the real one: the application module as text in a
// template, a one-line script that loads it, and whatever follows.
const TEMPLATE = moduleLines => ['<template id="kaminos-legacy-page-module">', '<script type="module">', ...moduleLines, '</script>', '</template>'];
const page = (moduleLines, { template = TEMPLATE(moduleLines), after = [] } = {}) => ['<!doctype html><html><head><style>body { margin: 0; }</style></head><body>',
  ...template, '<script type="module">window.kaminosLoader = 1;</script>', ...after, '</body></html>', ''].join('\n');
// A classic script longer than the fixture module, as the real page has after
// its loader.
const CLASSIC = ['<script>', ...Array.from({ length: 9 }, (_, i) => `window.kaminosClassic${i} = ${i};`), '</script>'];
const NO_TEMPLATE = 'index.html has no template with id kaminos-legacy-page-module';
const MODULE = ['import { a } from "./src/a.mjs";', 'window.kaminosThing = a;', 'window.kaminosThing = null;',
  'window.kaminosOther = window.kaminosOther || {};', 'if (window.kaminosFlag === 1 || window.kaminosFlag == 2) a();', 'window.kaminosList.push(1);'];
const TESTS = [{ path: 'tests/extract.mjs', text: EXTRACT }, { path: 'tests/pin.mjs', text: PIN }, { path: 'tests/helpers/pin.py', text: PY_PIN },
  { path: 'tests/browser.mjs', text: BROWSER }, { path: 'tests/mention.mjs', text: MENTION }, { path: 'tests/notes.md', text: PIN }];
const BASE = 'abc1234d00000000000000000000000000000000';
const baseline = () => measurePageDebt({ page: page(MODULE), tests: TESTS });

test('the census sorts a test file by what it does with the page text, as the plan\'s instrument does', () => {
  assert.equal(classifyPageTextTest(EXTRACT), 'extract-and-run');
  assert.equal(classifyPageTextTest(PIN), 'assert-on-text');
  assert.equal(classifyPageTextTest(PY_PIN), 'assert-on-text');
  // Not counted: a browser run of the served page, a URL that names the page,
  // a copy of the page with no assertion on it, and code extracted from a
  // file that is not the page.
  for (const [name, text] of Object.entries({ BROWSER, MENTION, COPY, ELSEWHERE })) assert.equal(classifyPageTextTest(text), null, name);
});

test('the module is the module script in the page\'s module template; its lines and the window names it assigns are counted from it alone', () => {
  const module = inlineModule(page(MODULE));
  assert.equal(module.lines, 6);
  assert.equal(module.body, MODULE.join('\n'));
  // Assignments only: comparisons and reads are not names the module adds,
  // and the loader script's own assignment is not the module's.
  assert.deepEqual(assignedWindowNames(module.body), ['kaminosOther', 'kaminosThing']);
  // It is found by the template, not by size: a longer script elsewhere in the
  // page is not the module, and a closing template tag written in the module's
  // own text does not end it.
  assert.equal(inlineModule(page(MODULE, { after: CLASSIC })).body, MODULE.join('\n'));
  const quoting = [...MODULE, 'const closing = "</template>";'];
  assert.equal(inlineModule(page(quoting, { after: CLASSIC })).body, quoting.join('\n'));
});

// Once the module moves to its own file the page keeps its loader and a
// classic script. Neither is the module, and the meter says it found none.
test('a page without the module template, or with no module script in it, has no module: no other script is taken for it', () => {
  assert.deepEqual(inlineModule(page([], { template: [], after: CLASSIC })), { notFound: NO_TEMPLATE });
  assert.deepEqual(inlineModule('<p>no script here</p>'), { notFound: NO_TEMPLATE });
  const emptied = ['<template id="kaminos-legacy-page-module">', '<script>window.kaminosNotAModule = 1;</script>', '</template>'];
  assert.deepEqual(inlineModule(page([], { template: emptied, after: [...CLASSIC, '<script type="module">', 'window.kaminosAfter = 1;', '</script>'] })),
    { notFound: 'the template with id kaminos-legacy-page-module in index.html holds no module script' });
});

test('the three counts come from the page and every test source file under tests/', () => {
  assert.deepEqual(baseline(), { extractAndRun: ['tests/extract.mjs'], assertOnText: ['tests/helpers/pin.py', 'tests/pin.mjs'], moduleLines: 6, windowNames: ['kaminosOther', 'kaminosThing'], windowNamesOutsidePage: [] });
  // A tree with no page, or a page with no module, has no module counts: null,
  // never zero, with the reason.
  assert.deepEqual(measurePageDebt({ page: null, tests: [] }), { extractAndRun: [], assertOnText: [], moduleLines: null, windowNames: null, windowNamesOutsidePage: null, moduleNotFound: 'index.html is not in the tree' });
  assert.deepEqual(measurePageDebt({ page: page([], { template: [], after: CLASSIC }), tests: TESTS }),
    { extractAndRun: ['tests/extract.mjs'], assertOnText: ['tests/helpers/pin.py', 'tests/pin.mjs'], moduleLines: null, windowNames: null, windowNamesOutsidePage: null, moduleNotFound: NO_TEMPLATE });
});

test('a branch that adds a text pin reads "this branch adds 1" and names the file', () => {
  const current = measurePageDebt({ page: page(MODULE), tests: [...TESTS, { path: 'tests/new-pin.mjs', text: PIN }] });
  assert.equal(current.assertOnText.length, baseline().assertOnText.length + 1);
  assert.deepEqual(pageDebtLines({ current, base: { sha: BASE, debt: baseline() } }), [
    'page debt: 4 test files read index.html text (1 extract and run code, 3 assert on text); this branch adds 1 (extract and run +0, assert on text +1) since its merge-base with main abc1234d: now counted tests/new-pin.mjs; prefer a test that imports a module and exercises it (docs/testing.md)',
    "page debt: index.html's inline module is 6 lines; this branch adds 0",
    "page debt: the page's module and src/, without generated bundles, assign 2 distinct window names, 0 of them only in src/; this branch adds 0",
  ]);
});

test('a branch that changes nothing prints the same lines whatever its merge-base, so they match main\'s run', () => {
  const lines = pageDebtLines({ current: baseline(), base: { sha: BASE, debt: baseline() } });
  assert.deepEqual(lines, [
    'page debt: 3 test files read index.html text (1 extract and run code, 2 assert on text); this branch adds 0',
    "page debt: index.html's inline module is 6 lines; this branch adds 0",
    "page debt: the page's module and src/, without generated bundles, assign 2 distinct window names, 0 of them only in src/; this branch adds 0",
  ]);
  assert.deepEqual(pageDebtLines({ current: baseline(), base: { sha: 'f'.repeat(40), debt: baseline() } }), lines);
});

test('growth in the module and its window names is counted and named; a retired pin reads "removes"', () => {
  const current = measurePageDebt({ page: page([...MODULE, 'window.kaminosNew = 1;', 'window.kaminosOther = null;']), tests: TESTS.filter(file => file.path !== 'tests/extract.mjs') });
  assert.deepEqual(pageDebtLines({ current, base: { sha: BASE, debt: baseline() } }), [
    'page debt: 2 test files read index.html text (0 extract and run code, 2 assert on text); this branch removes 1 (extract and run -1, assert on text +0) since its merge-base with main abc1234d: no longer counted tests/extract.mjs',
    "page debt: index.html's inline module is 8 lines; this branch adds 2 since its merge-base with main abc1234d; put new code in a module under src/ and import it",
    "page debt: the page's module and src/, without generated bundles, assign 3 distinct window names, 0 of them only in src/; this branch adds 1 since its merge-base with main abc1234d: new window.kaminosNew; prefer a module export to a new window name",
  ]);
});

// Code leaves the page for a file under src/ with its window names.
const FAMILY = { path: 'src/page/family.mjs', text: ['export function installFamily() {', '  window.kaminosOther = window.kaminosOther || {};', '}', ''].join('\n') };
const withoutOther = MODULE.filter(line => !line.includes('kaminosOther'));

test('a window name that moves from the page into a file under src/ is still counted, and is not reported as gone', () => {
  const moved = measurePageDebt({ page: page(withoutOther), sources: [FAMILY], tests: TESTS });
  assert.deepEqual([moved.windowNames, moved.windowNamesOutsidePage], [['kaminosOther', 'kaminosThing'], ['kaminosOther']]);
  assert.equal(pageDebtLines({ current: moved, base: { sha: BASE, debt: baseline() } })[2],
    "page debt: the page's module and src/, without generated bundles, assign 2 distinct window names, 1 of them only in src/; this branch adds 0 since its merge-base with main abc1234d: now only in src/ window.kaminosOther");
  // Once the move is on main it is no longer this branch's doing.
  assert.equal(pageDebtLines({ current: moved, base: { sha: BASE, debt: moved } })[2],
    "page debt: the page's module and src/, without generated bundles, assign 2 distinct window names, 1 of them only in src/; this branch adds 0");
  // A name the page and a module both assign is one name, and it has not left the page.
  const both = measurePageDebt({ page: page(MODULE), sources: [FAMILY], tests: TESTS });
  assert.deepEqual([both.windowNames, both.windowNamesOutsidePage], [['kaminosOther', 'kaminosThing'], []]);
  // When the page stops assigning such a name, nothing moved: the line says where the name still is, which is true either way.
  assert.match(pageDebtLines({ current: moved, base: { sha: BASE, debt: both } })[2], /, 1 of them only in src\/; this branch adds 0 since its merge-base with main abc1234d: now only in src\/ window\.kaminosOther$/);
});

test('a window name is gone when neither the page nor a file under src/ assigns it, and new when such a file is the first to', () => {
  const moved = measurePageDebt({ page: page(withoutOther), sources: [FAMILY], tests: TESTS }), base = { sha: BASE, debt: moved };
  const retired = measurePageDebt({ page: page(withoutOther), sources: [{ ...FAMILY, text: 'export function installFamily() {}\n' }], tests: TESTS });
  assert.equal(pageDebtLines({ current: retired, base })[2],
    "page debt: the page's module and src/, without generated bundles, assign 1 distinct window names, 0 of them only in src/; this branch removes 1 since its merge-base with main abc1234d: gone window.kaminosOther");
  const added = measurePageDebt({ page: page(withoutOther), sources: [FAMILY, { path: 'src/another.js', text: 'window.kaminosNew = 1;\n' }], tests: TESTS });
  assert.equal(pageDebtLines({ current: added, base })[2],
    "page debt: the page's module and src/, without generated bundles, assign 3 distinct window names, 2 of them only in src/; this branch adds 1 since its merge-base with main abc1234d: new window.kaminosNew; prefer a module export to a new window name");
});

test('a test that moves between the two kinds, and one pin swapped for another, show in the detail though the total is unchanged', () => {
  const tests = [{ path: 'tests/extract.mjs', text: PIN }, { path: 'tests/pin-renamed.mjs', text: PIN }, { path: 'tests/helpers/pin.py', text: PY_PIN }];
  const [line] = pageDebtLines({ current: measurePageDebt({ page: page(MODULE), tests }), base: { sha: BASE, debt: baseline() } });
  assert.equal(line, 'page debt: 3 test files read index.html text (0 extract and run code, 3 assert on text); this branch adds 0 (extract and run -1, assert on text +1) since its merge-base with main abc1234d: now counted tests/pin-renamed.mjs; no longer counted tests/pin.mjs; prefer a test that imports a module and exercises it (docs/testing.md)');
});

test('without a merge-base the lines give the counts and call the comparison unknown, and one more line says why; none gives a number added', () => {
  const why = 'no merge-base with main (origin/main: fatal: Not a valid object name origin/main)';
  const lines = pageDebtLines({ current: baseline(), base: { unavailable: why } });
  assert.deepEqual(lines, [
    'page debt: 3 test files read index.html text (1 extract and run code, 2 assert on text); what this branch adds is unknown',
    "page debt: index.html's inline module is 6 lines; what this branch adds is unknown",
    "page debt: the page's module and src/, without generated bundles, assign 2 distinct window names, 0 of them only in src/; what this branch adds is unknown",
    `page debt not compared: ${why}; what this branch adds is unknown; git fetch origin main, with its history, makes the comparison possible`,
  ]);
  for (const line of lines) assert.doesNotMatch(line, /this branch (adds|removes) \d/);
});

test('a page whose module is gone says the module was not measured and why, in place of its two counts', () => {
  const moved = measurePageDebt({ page: page([], { template: [], after: CLASSIC }), tests: TESTS });
  assert.deepEqual(pageDebtLines({ current: moved, base: { sha: BASE, debt: baseline() } }), [
    'page debt: 3 test files read index.html text (1 extract and run code, 2 assert on text); this branch adds 0',
    `page debt: module not measured: ${NO_TEMPLATE}; tools/page-debt.mjs looks for the page's module there and nowhere else, so its lines and window names are not counted; if the module has moved, the tool must be taught where it went`,
  ]);
});

test('a module the merge-base did not have is counted, and what the branch adds to it is unknown, never the whole module', () => {
  const before = measurePageDebt({ page: page([], { template: [], after: CLASSIC }), tests: TESTS });
  assert.deepEqual(pageDebtLines({ current: baseline(), base: { sha: BASE, debt: before } }), [
    'page debt: 3 test files read index.html text (1 extract and run code, 2 assert on text); this branch adds 0',
    "page debt: index.html's inline module is 6 lines; what this branch adds is unknown",
    "page debt: the page's module and src/, without generated bundles, assign 2 distinct window names, 0 of them only in src/; what this branch adds is unknown",
    `page debt: module not compared: at the merge-base with main abc1234d, ${NO_TEMPLATE}; what this branch adds to the module's lines and window names is unknown`,
  ]);
});

// A scratch checkout with its own main: the page and one pin, committed.
const GIT = ['-c', 'user.name=Kaminos Test', '-c', 'user.email=kaminos-test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/.test(name)));
function git(repo, ...args) {
  const res = spawnSync('git', [...GIT, '-C', repo, ...args], { encoding: 'utf8', env: gitEnv });
  assert.equal(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
}
async function scratch(t) {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'kaminos-page-debt-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'tests'));
  await writeFile(path.join(dir, 'index.html'), page(MODULE));
  await writeFile(path.join(dir, 'tests', 'pin.mjs'), PIN);
  return dir;
}
async function checkout(t) {
  const repo = await scratch(t);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'main');
  return repo;
}

test('in a checkout the working tree, committed or not, is compared with the merge-base with main', async t => {
  const repo = await checkout(t);
  const main = git(repo, 'rev-parse', 'HEAD');
  const unchanged = pageDebtReport({ repoRoot: repo });
  assert.deepEqual(unchanged.lines, [
    'page debt: 1 test file reads index.html text (0 extract and run code, 1 assert on text); this branch adds 0',
    "page debt: index.html's inline module is 6 lines; this branch adds 0",
    "page debt: the page's module and src/, without generated bundles, assign 2 distinct window names, 0 of them only in src/; this branch adds 0",
  ]);
  // Nothing raised, nothing to warn about: the lines are for the log.
  assert.deepEqual(unchanged.warnings, []);
  git(repo, 'checkout', '-q', '-b', 'cc/lane');
  await writeFile(path.join(repo, 'tests', 'second-pin.mjs'), PIN);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'lane adds a pin');
  // Not committed: an extraction test in a subdirectory and a longer module.
  await mkdir(path.join(repo, 'tests', 'helpers'));
  await writeFile(path.join(repo, 'tests', 'helpers', 'extract.mjs'), EXTRACT);
  await writeFile(path.join(repo, 'index.html'), page([...MODULE, 'window.kaminosNew = 1;']));
  const report = pageDebtReport({ repoRoot: repo });
  assert.deepEqual(report.base, { ref: 'main', sha: main, debt: { extractAndRun: [], assertOnText: ['tests/pin.mjs'], moduleLines: 6, windowNames: ['kaminosOther', 'kaminosThing'], windowNamesOutsidePage: [] } });
  assert.deepEqual(report.current, { extractAndRun: ['tests/helpers/extract.mjs'], assertOnText: ['tests/pin.mjs', 'tests/second-pin.mjs'], moduleLines: 7, windowNames: ['kaminosNew', 'kaminosOther', 'kaminosThing'], windowNamesOutsidePage: [] });
  const at = main.slice(0, 8);
  assert.deepEqual(report.lines, [
    `page debt: 3 test files read index.html text (1 extract and run code, 2 assert on text); this branch adds 2 (extract and run +1, assert on text +1) since its merge-base with main ${at}: now counted tests/helpers/extract.mjs, tests/second-pin.mjs; prefer a test that imports a module and exercises it (docs/testing.md)`,
    `page debt: index.html's inline module is 7 lines; this branch adds 1 since its merge-base with main ${at}; put new code in a module under src/ and import it`,
    `page debt: the page's module and src/, without generated bundles, assign 3 distinct window names, 0 of them only in src/; this branch adds 1 since its merge-base with main ${at}: new window.kaminosNew; prefer a module export to a new window name`,
  ]);
  // Each of the three counts rose, so each line is a warning.
  assert.deepEqual(report.warnings, report.lines);
});

test('a branch that lowers the counts, or swaps one pin for another, has its lines and no warning; one raised count warns alone', async t => {
  const repo = await checkout(t);
  git(repo, 'checkout', '-q', '-b', 'cc/lane');
  await rm(path.join(repo, 'tests', 'pin.mjs'));
  await writeFile(path.join(repo, 'index.html'), page(MODULE.filter(line => !line.includes('kaminosOther'))));
  const lowered = pageDebtReport({ repoRoot: repo });
  assert.equal(lowered.lines.length, 3);
  assert.match(lowered.lines[0], /^page debt: 0 test files read index\.html text \(0 extract and run code, 0 assert on text\); this branch removes 1 /);
  assert.match(lowered.lines[1], /; this branch removes 1 since its merge-base with main [0-9a-f]{8}$/);
  assert.match(lowered.lines[2], /; this branch removes 1 since its merge-base with main [0-9a-f]{8}: gone window\.kaminosOther$/);
  assert.deepEqual(lowered.warnings, []);

  await writeFile(path.join(repo, 'tests', 'pin-renamed.mjs'), PIN);
  const swapped = pageDebtReport({ repoRoot: repo });
  assert.match(swapped.lines[0], /; this branch adds 0 \(extract and run \+0, assert on text \+0\) since its merge-base with main [0-9a-f]{8}: now counted tests\/pin-renamed\.mjs; no longer counted tests\/pin\.mjs;/);
  assert.deepEqual(swapped.warnings, []);

  await writeFile(path.join(repo, 'tests', 'second-pin.mjs'), PIN);
  const raised = pageDebtReport({ repoRoot: repo });
  assert.match(raised.lines[0], /; this branch adds 1 \(extract and run \+0, assert on text \+1\) /);
  assert.deepEqual(raised.warnings, [raised.lines[0]]);
});

test('in a checkout every source file under src/ is read on disk and at the merge-base, a generated bundle is not; a new name warns, a move does not', async t => {
  const repo = await checkout(t);
  const put = async (name, text) => { await mkdir(path.dirname(path.join(repo, name)), { recursive: true }); await writeFile(path.join(repo, name), text); };
  git(repo, 'checkout', '-q', '-b', 'cc/lane');
  await put(FAMILY.path, FAMILY.text);
  // A source file is no test, whatever its text looks like.
  await put('src/page/reader.mjs', PIN);
  // What a build writes repeats the names of its sources and brings its libraries' own. Files that are not source assign nothing.
  for (const name of ['src/worker.entry.bundle.mjs', 'src/scene/worker.bundle.js', 'src/notes.md']) await put(name, 'window.kaminosBuilt = 1;\n');
  await put('index.html', page(withoutOther));
  const moved = pageDebtReport({ repoRoot: repo });
  assert.match(moved.lines[2], /the page's module and src\/, without generated bundles, assign 2 distinct window names, 1 of them only in src\/; this branch adds 0 since its merge-base with main [0-9a-f]{8}: now only in src\/ window\.kaminosOther$/);
  assert.deepEqual(moved.warnings, []);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'the move');
  git(repo, 'update-ref', 'refs/heads/main', 'HEAD');
  const landed = pageDebtReport({ repoRoot: repo });
  assert.deepEqual([landed.base.debt.windowNames, landed.base.debt.windowNamesOutsidePage], [['kaminosOther', 'kaminosThing'], ['kaminosOther']]);
  assert.deepEqual([landed.current.assertOnText, landed.base.debt.assertOnText], [['tests/pin.mjs'], ['tests/pin.mjs']]);
  assert.match(landed.lines[2], /; this branch adds 0$/);
  // From one folder under src/ to another it has not gone anywhere.
  await rename(path.join(repo, FAMILY.path), path.join(repo, 'src', 'family.cjs'));
  assert.match(pageDebtReport({ repoRoot: repo }).lines[2], /; this branch adds 0$/);
  // A new name warns wherever it is: in the folders code leaves the page for, in any other, and in a file with "bundle" in its name that no build writes.
  for (const name of ['src/page/added.mjs', 'src/workbench-wiring/added.wiring.mjs', 'src/workbench-host/added.host.mjs', 'src/scene-steps/added.step.mjs', 'src/added.js', 'src/added.cjs', 'src/particle-bundle.mjs']) {
    await put(name, 'window.kaminosNew = 1;\n');
    const raised = pageDebtReport({ repoRoot: repo });
    assert.match(raised.lines[2], /, 2 of them only in src\/; this branch adds 1 since its merge-base with main [0-9a-f]{8}: new window\.kaminosNew; /, name);
    assert.deepEqual(raised.warnings, [raised.lines[2]], name);
    await rm(path.join(repo, name));
  }
});

// A file that cannot be read would make its names look gone.
test('a source file under src/ that cannot be read stops the measurement, and the one warning names it', async t => {
  const repo = await checkout(t);
  await mkdir(path.join(repo, 'src', 'page'), { recursive: true });
  await symlink('nowhere.mjs', path.join(repo, FAMILY.path));
  const report = pageDebtReport({ repoRoot: repo });
  assert.equal(report.current, null);
  assert.deepEqual(report.lines, ['page debt not measured: src/page/family.mjs could not be read: ENOENT; node tools/page-debt.mjs --repo-root . reruns the count']);
  assert.deepEqual(report.warnings, report.lines);
});

// The same for a folder of them. src and the folder below it are both on main here, so names left out would be reported as
// gone. Only a checkout with no src at all has no source files.
test('a folder under src/ that cannot be read, or is a link, stops the measurement too; no src at all does not', async t => {
  const repo = await checkout(t), folder = path.join(repo, 'src'), below = path.join(folder, 'page'), aside = path.join(repo, 'aside');
  await mkdir(below, { recursive: true });
  await writeFile(path.join(below, 'family.mjs'), 'window.kaminosBelow = 1;\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'a family in a folder of its own');
  const stops = (name, why) => {
    const report = pageDebtReport({ repoRoot: repo });
    assert.deepEqual([report.current, report.lines], [null, [`page debt not measured: ${why}; node tools/page-debt.mjs --repo-root . reruns the count`]], name);
    assert.deepEqual(report.warnings, report.lines, name);
  };
  assert.deepEqual(pageDebtReport({ repoRoot: repo }).current.windowNamesOutsidePage, ['kaminosBelow']);
  // Permissions do not stop root.
  if (process.getuid?.() !== 0) for (const [at, name] of [[path.join(below, 'family.mjs'), 'src/page/family.mjs'], [below, 'src/page'], [folder, 'src']]) {
    await chmod(at, 0);
    try { stops(`${name} is closed`, `${name} could not be read: EACCES`); } finally { await chmod(at, 0o755); }
  }
  // git records a link as a link, so the modules behind one are in no commit.
  await rename(below, aside);
  await symlink(aside, below);
  stops('a folder below is a link', 'src/page is a link to a folder');
  await rm(below);
  await symlink('nowhere', below);
  stops('a folder below is a link to nothing', 'src/page could not be read: ENOENT');
  await rm(folder, { recursive: true });
  await symlink(aside, folder);
  stops('src is a link', 'src is a link to a folder');
  await rm(folder);
  await symlink('nowhere', folder);
  stops('src is a link to nothing', 'src could not be read: ENOENT');
  await rm(folder);
  await writeFile(folder, '');
  stops('src is a file', 'src could not be read: ENOTDIR');
  await rm(folder);
  const report = pageDebtReport({ repoRoot: repo });
  assert.deepEqual([report.current.windowNamesOutsidePage, report.warnings], [[], []]);
  assert.match(report.lines[2], /: gone window\.kaminosBelow$/);
});

test('origin/main is the main compared with when the checkout has one; a lane\'s local main may be stale', async t => {
  const repo = await checkout(t);
  const stale = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', '-b', 'cc/lane');
  await writeFile(path.join(repo, 'tests', 'landed-pin.mjs'), PIN);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'landed on main since');
  const landed = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'update-ref', 'refs/remotes/origin/main', landed);
  await writeFile(path.join(repo, 'tests', 'lane-pin.mjs'), PIN);
  const report = pageDebtReport({ repoRoot: repo });
  assert.equal(report.base.ref, 'origin/main');
  assert.equal(report.base.sha, landed);
  assert.notEqual(report.base.sha, stale);
  assert.match(report.lines[0], /; this branch adds 1 \(extract and run \+0, assert on text \+1\) since its merge-base with main [0-9a-f]{8}: now counted tests\/lane-pin\.mjs;/);
  assert.deepEqual(report.warnings, [report.lines[0]]);
});

test('a checkout with no main, and a directory that is not a checkout, log their counts and warn once that the comparison could not be made', async t => {
  const repo = await checkout(t);
  git(repo, 'branch', '-m', 'trunk');
  const directory = await scratch(t);
  for (const repoRoot of [repo, directory]) {
    const report = pageDebtReport({ repoRoot });
    assert.match(report.base.unavailable, /^no merge-base with main \(origin\/main: .+; main: .+\)$/);
    assert.equal(report.base.debt, undefined);
    assert.deepEqual(report.lines.slice(0, 3), [
      'page debt: 1 test file reads index.html text (0 extract and run code, 1 assert on text); what this branch adds is unknown',
      "page debt: index.html's inline module is 6 lines; what this branch adds is unknown",
      "page debt: the page's module and src/, without generated bundles, assign 2 distinct window names, 0 of them only in src/; what this branch adds is unknown",
    ]);
    assert.equal(report.lines.length, 4);
    assert.match(report.lines[3], /^page debt not compared: no merge-base with main \(origin\/main: .+; main: .+\); what this branch adds is unknown; git fetch origin main, with its history, makes the comparison possible$/);
    assert.deepEqual(report.warnings, [report.lines[3]]);
    for (const line of report.lines) {
      assert.doesNotMatch(line, /this branch (adds|removes) \d/);
      assert.ok(!/[\r\n]/.test(line), JSON.stringify(line));
    }
  }
});

test('a checkout whose page has lost the module warns that the module was not measured, and still compares the test files', async t => {
  const repo = await checkout(t);
  await writeFile(path.join(repo, 'index.html'), page([], { template: [], after: CLASSIC }));
  const moved = pageDebtReport({ repoRoot: repo });
  assert.deepEqual(moved.current, { extractAndRun: [], assertOnText: ['tests/pin.mjs'], moduleLines: null, windowNames: null, windowNamesOutsidePage: null, moduleNotFound: NO_TEMPLATE });
  assert.deepEqual(moved.lines, [
    'page debt: 1 test file reads index.html text (0 extract and run code, 1 assert on text); this branch adds 0',
    `page debt: module not measured: ${NO_TEMPLATE}; tools/page-debt.mjs looks for the page's module there and nowhere else, so its lines and window names are not counted; if the module has moved, the tool must be taught where it went`,
  ]);
  assert.deepEqual(moved.warnings, [moved.lines[1]]);
  // The other way round: main has no module and the working tree has one.
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'main without the module');
  await writeFile(path.join(repo, 'index.html'), page(MODULE));
  const returned = pageDebtReport({ repoRoot: repo });
  assert.equal(returned.lines.length, 4);
  assert.match(returned.lines[3], /^page debt: module not compared: at the merge-base with main [0-9a-f]{8}, index\.html has no template with id kaminos-legacy-page-module; what this branch adds to the module's lines and window names is unknown$/);
  assert.deepEqual(returned.warnings, [returned.lines[3]]);
});

test('a tree without the page says the debt was not measured, and never reports zero for it', async t => {
  const empty = await realpath(await mkdtemp(path.join(os.tmpdir(), 'kaminos-page-debt-empty-')));
  t.after(() => rm(empty, { recursive: true, force: true }));
  const report = pageDebtReport({ repoRoot: empty });
  assert.equal(report.current, null);
  assert.equal(report.lines.length, 1);
  assert.match(report.lines[0], /^page debt not measured: index\.html could not be read: ENOENT; node tools\/page-debt\.mjs --repo-root \. reruns the count$/);
  assert.deepEqual(report.warnings, report.lines);
});

test('the command line needs the checkout named and prints the three lines, or the measurements as JSON', async t => {
  const repo = await checkout(t);
  await writeFile(path.join(repo, 'tests', 'lane-pin.mjs'), PIN);
  const run = (...flags) => spawnSync(process.execPath, [tool, ...flags], { encoding: 'utf8', env: gitEnv });
  const text = run('--repo-root', repo);
  assert.equal(text.status, 0, text.stderr);
  assert.deepEqual(text.stdout.trimEnd().split('\n'), pageDebtReport({ repoRoot: repo }).lines);
  assert.match(text.stdout, /this branch adds 1 /);
  const json = run('--repo-root', repo, '--json');
  assert.equal(json.status, 0, json.stderr);
  const document = JSON.parse(json.stdout);
  assert.deepEqual(document.current.assertOnText, ['tests/lane-pin.mjs', 'tests/pin.mjs']);
  assert.equal(document.base.ref, 'main');
  assert.equal(document.lines.length, 3);
  assert.deepEqual(document.warnings, [document.lines[0]]);
  const unnamed = run();
  assert.equal(unnamed.status, 2);
  assert.match(unnamed.stderr, /--repo-root <checkout>/);
});

// A program piped to node has "-" where a script's path would be.
test('importing the tool into a process that was not started from a script file neither throws nor runs its command line', () => {
  const program = `import(${JSON.stringify(pathToFileURL(tool).href)}).then(tool => console.log(typeof tool.pageDebtReport));`;
  const piped = spawnSync(process.execPath, ['-', 'not-a-script'], { input: program, encoding: 'utf8', env: gitEnv });
  assert.equal(piped.status, 0, piped.stderr);
  assert.equal(piped.stdout, 'function\n');
  assert.equal(piped.stderr, '');
});

// This checkout's own counts. Every line goes to this test's log; the lines
// the report marks are printed as warnings: a count this branch raises, a
// comparison that could not be made, a module or page that was not found.
// There is no assertion on any of it, and a measurement that breaks is a
// warning too, so nothing here can fail the test.
test('this checkout: the three counts go to the log, and what needs attention is a warning', () => {
  let report;
  try { report = pageDebtReport({ repoRoot: root }); }
  catch (error) {
    const line = `page debt not measured: the count itself failed: ${String(error?.message ?? error).split(/\r?\n|\r/)[0]}; node tools/page-debt.mjs --repo-root . reruns the count`;
    report = { lines: [line], warnings: [line] };
  }
  const warnings = new Set(report.warnings);
  for (const line of report.lines) console.log(warnings.has(line) ? WARNING + line : line);
});
