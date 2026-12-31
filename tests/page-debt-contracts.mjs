// kaminos-test: node
// Page debt: how much still depends on index.html being one file. Three
// counts, measured from source by tools/page-debt.mjs:
//   - test files that read the page's text, split into those that extract
//     code from it and run it and those that assert on its text;
//   - lines in the page's inline module;
//   - distinct window names that module assigns.
//
// This is a warning flow. Every run prints one line per count,
//   kaminos-test-warning: page debt: <count>; this branch adds <n>
// comparing the working tree with the branch's merge-base with main, and the
// test passes whatever the counts are. A branch that changes nothing prints
// the lines main prints, so a line that differs from main's run is this
// branch's doing. When the comparison cannot be made the line says so and
// why; it never reads "adds 0" by default.
//
// The census sorts test files by their text. The sample sources live in
// tests/fixtures/page-debt/*.txt and this file loads them asynchronously:
// written inline, or loaded with the synchronous call the census looks for,
// they would make it count this file as one more reader of the page.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { classifyPageTextTest, inlineModule, assignedWindowNames, measurePageDebt, pageDebtLines, pageDebtReport } from '../tools/page-debt.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tool = path.join(root, 'tools', 'page-debt.mjs');
const WARNING = 'kaminos-test-warning: ';
const sample = name => readFile(path.join(root, 'tests', 'fixtures', 'page-debt', `${name}.txt`), 'utf8');
const [EXTRACT, PIN, PY_PIN, BROWSER, MENTION, COPY, ELSEWHERE] = await Promise.all(
  ['extract-and-run.mjs', 'assert-on-text.mjs', 'assert-on-text.py', 'drives-a-page.mjs', 'mentions-only.mjs', 'reads-without-asserting.mjs', 'another-file.mjs'].map(sample));

// A page shaped like the real one: the application module as text in a
// template, and a smaller script that loads it.
const page = (moduleLines, loader = 'window.kaminosLoader = 1;') => ['<!doctype html><html><head><style>body { margin: 0; }</style></head><body>',
  '<template id="kaminos-legacy-page-module">', '<script type="module">', ...moduleLines, '</script>', '</template>',
  `<script type="module">${loader}</script>`, '</body></html>', ''].join('\n');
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

test('the inline module is the page\'s largest script; its lines and the window names it assigns are counted from it alone', () => {
  const module = inlineModule(page(MODULE));
  assert.equal(module.lines, 6);
  assert.equal(module.body, MODULE.join('\n'));
  // Assignments only: comparisons and reads are not names the module adds,
  // and the loader script's own assignment is not the module's.
  assert.deepEqual(assignedWindowNames(module.body), ['kaminosOther', 'kaminosThing']);
  assert.equal(inlineModule('<p>no script here</p>'), null);
});

test('the three counts come from the page and every test source file under tests/', () => {
  assert.deepEqual(baseline(), { extractAndRun: ['tests/extract.mjs'], assertOnText: ['tests/helpers/pin.py', 'tests/pin.mjs'], moduleLines: 6, windowNames: ['kaminosOther', 'kaminosThing'] });
  assert.deepEqual(measurePageDebt({ page: null, tests: [] }), { extractAndRun: [], assertOnText: [], moduleLines: 0, windowNames: [] });
});

test('a branch that adds a text pin reads "this branch adds 1" and names the file', () => {
  const current = measurePageDebt({ page: page(MODULE), tests: [...TESTS, { path: 'tests/new-pin.mjs', text: PIN }] });
  assert.equal(current.assertOnText.length, baseline().assertOnText.length + 1);
  assert.deepEqual(pageDebtLines({ current, base: { sha: BASE, debt: baseline() } }), [
    'page debt: 4 test files read index.html text (1 extract and run code, 3 assert on text); this branch adds 1 (extract and run +0, assert on text +1) since its merge-base with main abc1234d: now counted tests/new-pin.mjs; prefer a test that imports a module and exercises it (docs/testing.md)',
    "page debt: index.html's inline module is 6 lines; this branch adds 0",
    'page debt: the inline module assigns 2 distinct window names; this branch adds 0',
  ]);
});

test('a branch that changes nothing prints the same lines whatever its merge-base, so they match main\'s run', () => {
  const lines = pageDebtLines({ current: baseline(), base: { sha: BASE, debt: baseline() } });
  assert.deepEqual(lines, [
    'page debt: 3 test files read index.html text (1 extract and run code, 2 assert on text); this branch adds 0',
    "page debt: index.html's inline module is 6 lines; this branch adds 0",
    'page debt: the inline module assigns 2 distinct window names; this branch adds 0',
  ]);
  assert.deepEqual(pageDebtLines({ current: baseline(), base: { sha: 'f'.repeat(40), debt: baseline() } }), lines);
});

test('growth in the module and its window names is counted and named; a retired pin reads "removes"', () => {
  const current = measurePageDebt({ page: page([...MODULE, 'window.kaminosNew = 1;', 'window.kaminosOther = null;']), tests: TESTS.filter(file => file.path !== 'tests/extract.mjs') });
  assert.deepEqual(pageDebtLines({ current, base: { sha: BASE, debt: baseline() } }), [
    'page debt: 2 test files read index.html text (0 extract and run code, 2 assert on text); this branch removes 1 (extract and run -1, assert on text +0) since its merge-base with main abc1234d: no longer counted tests/extract.mjs',
    "page debt: index.html's inline module is 8 lines; this branch adds 2 since its merge-base with main abc1234d; put new code in a module under src/ and import it",
    'page debt: the inline module assigns 3 distinct window names; this branch adds 1 since its merge-base with main abc1234d: new window.kaminosNew; prefer a module export to a new window name',
  ]);
});

test('a test that moves between the two kinds, and one pin swapped for another, show in the detail though the total is unchanged', () => {
  const tests = [{ path: 'tests/extract.mjs', text: PIN }, { path: 'tests/pin-renamed.mjs', text: PIN }, { path: 'tests/helpers/pin.py', text: PY_PIN }];
  const [line] = pageDebtLines({ current: measurePageDebt({ page: page(MODULE), tests }), base: { sha: BASE, debt: baseline() } });
  assert.equal(line, 'page debt: 3 test files read index.html text (0 extract and run code, 3 assert on text); this branch adds 0 (extract and run -1, assert on text +1) since its merge-base with main abc1234d: now counted tests/pin-renamed.mjs; no longer counted tests/pin.mjs; prefer a test that imports a module and exercises it (docs/testing.md)');
});

test('without a merge-base the lines give the counts and say the comparison is unknown and why; none gives a number added', () => {
  const lines = pageDebtLines({ current: baseline(), base: { unavailable: 'no merge-base with main (origin/main: fatal: Not a valid object name origin/main)' } });
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^page debt: 3 test files read index\.html text \(1 extract and run code, 2 assert on text\); /);
  for (const line of lines) {
    assert.match(line, /; what this branch adds is unknown: no merge-base with main \(origin\/main: fatal: Not a valid object name origin\/main\); git fetch origin main, with its history, makes the comparison possible$/);
    assert.doesNotMatch(line, /this branch (adds|removes) \d/);
  }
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
  assert.deepEqual(pageDebtReport({ repoRoot: repo }).lines, [
    'page debt: 1 test file reads index.html text (0 extract and run code, 1 assert on text); this branch adds 0',
    "page debt: index.html's inline module is 6 lines; this branch adds 0",
    'page debt: the inline module assigns 2 distinct window names; this branch adds 0',
  ]);
  git(repo, 'checkout', '-q', '-b', 'cc/lane');
  await writeFile(path.join(repo, 'tests', 'second-pin.mjs'), PIN);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'lane adds a pin');
  // Not committed: an extraction test in a subdirectory and a longer module.
  await mkdir(path.join(repo, 'tests', 'helpers'));
  await writeFile(path.join(repo, 'tests', 'helpers', 'extract.mjs'), EXTRACT);
  await writeFile(path.join(repo, 'index.html'), page([...MODULE, 'window.kaminosNew = 1;']));
  const report = pageDebtReport({ repoRoot: repo });
  assert.deepEqual(report.base, { ref: 'main', sha: main, debt: { extractAndRun: [], assertOnText: ['tests/pin.mjs'], moduleLines: 6, windowNames: ['kaminosOther', 'kaminosThing'] } });
  assert.deepEqual(report.current, { extractAndRun: ['tests/helpers/extract.mjs'], assertOnText: ['tests/pin.mjs', 'tests/second-pin.mjs'], moduleLines: 7, windowNames: ['kaminosNew', 'kaminosOther', 'kaminosThing'] });
  const at = main.slice(0, 8);
  assert.deepEqual(report.lines, [
    `page debt: 3 test files read index.html text (1 extract and run code, 2 assert on text); this branch adds 2 (extract and run +1, assert on text +1) since its merge-base with main ${at}: now counted tests/helpers/extract.mjs, tests/second-pin.mjs; prefer a test that imports a module and exercises it (docs/testing.md)`,
    `page debt: index.html's inline module is 7 lines; this branch adds 1 since its merge-base with main ${at}; put new code in a module under src/ and import it`,
    `page debt: the inline module assigns 3 distinct window names; this branch adds 1 since its merge-base with main ${at}: new window.kaminosNew; prefer a module export to a new window name`,
  ]);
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
});

test('a checkout with no main, and a directory that is not a checkout, report their counts and an unknown comparison', async t => {
  const repo = await checkout(t);
  git(repo, 'branch', '-m', 'trunk');
  const directory = await scratch(t);
  for (const repoRoot of [repo, directory]) {
    const report = pageDebtReport({ repoRoot });
    assert.match(report.base.unavailable, /^no merge-base with main \(origin\/main: .+; main: .+\)$/);
    assert.equal(report.base.debt, undefined);
    assert.equal(report.lines.length, 3);
    assert.match(report.lines[0], /^page debt: 1 test file reads index\.html text \(0 extract and run code, 1 assert on text\); what this branch adds is unknown: no merge-base with main /);
    for (const line of report.lines) {
      assert.doesNotMatch(line, /this branch (adds|removes) \d/);
      assert.ok(!/[\r\n]/.test(line), JSON.stringify(line));
    }
  }
});

test('a tree without the page says the debt was not measured, and never reports zero for it', async t => {
  const empty = await realpath(await mkdtemp(path.join(os.tmpdir(), 'kaminos-page-debt-empty-')));
  t.after(() => rm(empty, { recursive: true, force: true }));
  const report = pageDebtReport({ repoRoot: empty });
  assert.equal(report.current, null);
  assert.equal(report.lines.length, 1);
  assert.match(report.lines[0], /^page debt not measured: index\.html could not be read: ENOENT; node tools\/page-debt\.mjs --repo-root \. reruns the count$/);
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
  const unnamed = run();
  assert.equal(unnamed.status, 2);
  assert.match(unnamed.stderr, /--repo-root <checkout>/);
});

// This checkout's own counts, as warnings. It has no assertion on them: a
// count that rises, a comparison that cannot be made and a measurement that
// breaks are all reported and none of them fails the test.
test('this checkout: the three counts are reported as warnings', () => {
  let lines;
  try { lines = pageDebtReport({ repoRoot: root }).lines; }
  catch (error) { lines = [`page debt not measured: the count itself failed: ${String(error?.message ?? error).split(/\r?\n|\r/)[0]}; node tools/page-debt.mjs --repo-root . reruns the count`]; }
  for (const line of lines) console.log(WARNING + line);
});
