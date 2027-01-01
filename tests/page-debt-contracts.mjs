// kaminos-test: node
// Page debt: how much still depends on index.html being one file. Three
// counts, measured from source by tools/page-debt.mjs:
//   - test files that read the page's text, split into those that extract
//     code from it and run it and those that assert on its text;
//   - lines in the page's inline module;
//   - distinct window names that module assigns.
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
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { classifyPageTextTest, inlineModule, assignedWindowNames, measurePageDebt, pageDebtLines, pageDebtReport } from '../tools/page-debt.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tool = path.join(root, 'tools', 'page-debt.mjs');
const WARNING = 'kaminos-test-warning: ';
const sample = name => readFile(path.join(root, 'tests', 'fixtures', 'page-debt', `${name}.txt`), 'utf8');
const [EXTRACT, PIN, PY_PIN, BROWSER, MENTION, COPY, ELSEWHERE, HELPER_PIN, HELPER_EXTRACT, HELPER_COPY,
  OWN_PAGE, OTHER_PAGE, FOR_A_TOOL, FROM_ROOT, THROUGH_NAME, THROUGH_READER, CHILD_SCRIPT] = await Promise.all(
  ['extract-and-run.mjs', 'assert-on-text.mjs', 'assert-on-text.py', 'drives-a-page.mjs', 'mentions-only.mjs', 'reads-without-asserting.mjs', 'another-file.mjs',
    'assert-through-helper.mjs', 'extract-through-helper.mjs', 'reads-through-helper-without-asserting.mjs',
    'writes-its-own-page.mjs', 'reads-another-page.mjs', 'names-the-page-for-a-tool.mjs',
    'assert-from-the-root.mjs', 'assert-through-a-name.mjs', 'assert-through-a-reader.mjs', 'extract-in-a-child-script.mjs'].map(sample));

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
// What the warning says about an added test that opens the page's file
// itself. The helper's call is spelled in two pieces: written out here, it
// would make the census count this file as one more reader of the page.
const HELPER_CALL = `${'readPage'}${'Source'}()`;
const itself = (...files) => `${files.join(', ')} ${files.length === 1 ? 'reads index.html itself' : 'read index.html themselves'}: get the page's text from ${HELPER_CALL} in tests/helpers/page-source.mjs`;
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

test('a test that gets the page\'s text from the tests\' helper is counted as the same kind as one that opens the file itself', () => {
  // These samples never name the page's file: the helper's file name is how
  // they name the page, and its call is how they read it.
  for (const text of [HELPER_PIN, HELPER_EXTRACT, HELPER_COPY]) assert.equal(text.includes('index.html'), false);
  assert.equal(classifyPageTextTest(HELPER_PIN), 'assert-on-text');
  assert.equal(classifyPageTextTest(HELPER_EXTRACT), 'extract-and-run');
  // Getting the page from the helper and asserting nothing about its text is
  // not a pin, as copying the file is not.
  assert.equal(classifyPageTextTest(HELPER_COPY), null);
  // Moving a test from its own read to the helper changes no count and no line.
  const moved = measurePageDebt({ page: page(MODULE), tests: TESTS.map(file => (file.text === PIN ? { ...file, text: HELPER_PIN } : file.text === EXTRACT ? { ...file, text: HELPER_EXTRACT } : file)) });
  assert.deepEqual(moved.extractAndRun, baseline().extractAndRun);
  assert.deepEqual(moved.assertOnText, baseline().assertOnText);
  assert.equal(pageDebtLines({ current: moved, base: { sha: BASE, debt: baseline() } })[0],
    'page debt: 3 test files read index.html text (1 extract and run code, 2 assert on text); this branch adds 0');
});

test('a test is counted only when it reads the repository\'s page: one that writes a page of its own, reads another directory\'s, or hands the page\'s path to a tool is not', () => {
  // Each of these names index.html, reads files and checks what it read.
  // Naming the page beside any read, or beside code it runs, is not reading it.
  for (const [name, text] of Object.entries({ OWN_PAGE, OTHER_PAGE, FOR_A_TOOL })) {
    assert.ok(text.includes('index.html') && /\breadFile/.test(text) && /assert\.match\(|includes\(/.test(text), name);
    assert.equal(classifyPageTextTest(text), null, name);
  }
  // A read of the repository's page is counted however the page's path reaches
  // it: joined to the checkout root, through a name the path is bound to,
  // through a reader the test defines, or in a script the test runs.
  assert.equal(classifyPageTextTest(FROM_ROOT), 'assert-on-text');
  assert.equal(classifyPageTextTest(THROUGH_NAME), 'assert-on-text');
  assert.equal(classifyPageTextTest(THROUGH_READER), 'assert-on-text');
  assert.equal(classifyPageTextTest(CHILD_SCRIPT), 'extract-and-run');
  // A lane that adds tests of the first three kinds adds nothing to the count
  // and is warned of nothing.
  const lane = [{ path: 'tests/builder-integration.mjs', text: OWN_PAGE }, { path: 'tests/atlas.mjs', text: OTHER_PAGE }, { path: 'tests/controls.mjs', text: FOR_A_TOOL }];
  const current = measurePageDebt({ page: page(MODULE), tests: [...TESTS, ...lane] });
  assert.deepEqual(current, baseline());
  assert.equal(pageDebtLines({ current, base: { sha: BASE, debt: baseline() } })[0],
    'page debt: 3 test files read index.html text (1 extract and run code, 2 assert on text); this branch adds 0');
  // One that reads the page in any of the other ways is one more, and is named.
  const readers = [{ path: 'tests/child.mjs', text: CHILD_SCRIPT }, { path: 'tests/name.mjs', text: THROUGH_NAME }, { path: 'tests/reader.mjs', text: THROUGH_READER }, { path: 'tests/rooted.mjs', text: FROM_ROOT }];
  const more = measurePageDebt({ page: page(MODULE), tests: [...TESTS, ...readers] });
  assert.deepEqual(more.extractAndRun, ['tests/child.mjs', 'tests/extract.mjs']);
  assert.deepEqual(more.assertOnText, ['tests/helpers/pin.py', 'tests/name.mjs', 'tests/pin.mjs', 'tests/reader.mjs', 'tests/rooted.mjs']);
});

test('the helper and its own test are not counted, whatever their text; the same text at any other path is', () => {
  // Both must name the page and read it, and the helper checks what it read:
  // by their text alone they would be counted as pins.
  assert.equal(classifyPageTextTest(PIN), 'assert-on-text');
  const own = [{ path: 'tests/helpers/page-source.mjs', text: PIN }, { path: 'tests/page-source.mjs', text: HELPER_PIN }];
  const current = measurePageDebt({ page: page(MODULE), tests: [...TESTS, ...own] });
  assert.deepEqual(current.assertOnText, baseline().assertOnText);
  assert.deepEqual(current.extractAndRun, baseline().extractAndRun);
  assert.equal(pageDebtLines({ current, base: { sha: BASE, debt: baseline() } })[0],
    'page debt: 3 test files read index.html text (1 extract and run code, 2 assert on text); this branch adds 0');
  const elsewhere = [{ path: 'tests/other/page-source.mjs', text: PIN }, { path: 'tests/helpers/page-source-more.mjs', text: HELPER_PIN }, { path: 'tests/page-source-more.mjs', text: HELPER_EXTRACT }];
  const counted = measurePageDebt({ page: page(MODULE), tests: [...TESTS, ...elsewhere] });
  assert.deepEqual(counted.assertOnText, ['tests/helpers/page-source-more.mjs', 'tests/helpers/pin.py', 'tests/other/page-source.mjs', 'tests/pin.mjs']);
  assert.deepEqual(counted.extractAndRun, ['tests/extract.mjs', 'tests/page-source-more.mjs']);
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
  const ITSELF = ['tests/extract.mjs', 'tests/helpers/pin.py', 'tests/pin.mjs'];
  assert.deepEqual(baseline(), { extractAndRun: ['tests/extract.mjs'], assertOnText: ['tests/helpers/pin.py', 'tests/pin.mjs'], readsPageItself: ITSELF, moduleLines: 6, windowNames: ['kaminosOther', 'kaminosThing'] });
  // A tree with no page, or a page with no module, has no module counts: null,
  // never zero, with the reason.
  assert.deepEqual(measurePageDebt({ page: null, tests: [] }), { extractAndRun: [], assertOnText: [], readsPageItself: [], moduleLines: null, windowNames: null, moduleNotFound: 'index.html is not in the tree' });
  assert.deepEqual(measurePageDebt({ page: page([], { template: [], after: CLASSIC }), tests: TESTS }),
    { extractAndRun: ['tests/extract.mjs'], assertOnText: ['tests/helpers/pin.py', 'tests/pin.mjs'], readsPageItself: ITSELF, moduleLines: null, windowNames: null, moduleNotFound: NO_TEMPLATE });
});

test('a branch that adds a text pin reads "this branch adds 1" and names the file', () => {
  const current = measurePageDebt({ page: page(MODULE), tests: [...TESTS, { path: 'tests/new-pin.mjs', text: PIN }] });
  assert.equal(current.assertOnText.length, baseline().assertOnText.length + 1);
  assert.deepEqual(pageDebtLines({ current, base: { sha: BASE, debt: baseline() } }), [
    'page debt: 4 test files read index.html text (1 extract and run code, 3 assert on text); this branch adds 1 (extract and run +0, assert on text +1) since its merge-base with main abc1234d: now counted tests/new-pin.mjs; ' + itself('tests/new-pin.mjs') + '; prefer a test that imports a module and exercises it (docs/testing.md)',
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
  assert.equal(line, 'page debt: 3 test files read index.html text (0 extract and run code, 3 assert on text); this branch adds 0 (extract and run -1, assert on text +1) since its merge-base with main abc1234d: now counted tests/pin-renamed.mjs; no longer counted tests/pin.mjs; ' + itself('tests/pin-renamed.mjs') + '; prefer a test that imports a module and exercises it (docs/testing.md)');
});

test('an added test that opens the page\'s file itself is told to use the helper; one that already does, and a Python test, are not', () => {
  const line = added => pageDebtLines({ current: measurePageDebt({ page: page(MODULE), tests: [...TESTS, ...added] }), base: { sha: BASE, debt: baseline() } })[0];
  const ADVICE = 'prefer a test that imports a module and exercises it (docs/testing.md)';
  // Through the helper: still one more pin, and the warning says so, but the
  // helper is not the remedy for a test that already uses it.
  assert.equal(line([{ path: 'tests/helper-pin.mjs', text: HELPER_PIN }]),
    `page debt: 4 test files read index.html text (1 extract and run code, 3 assert on text); this branch adds 1 (extract and run +0, assert on text +1) since its merge-base with main abc1234d: now counted tests/helper-pin.mjs; ${ADVICE}`);
  // The helper is JavaScript: a Python test is not sent to it.
  assert.equal(line([{ path: 'tests/new_pin.py', text: PY_PIN }]),
    `page debt: 4 test files read index.html text (1 extract and run code, 3 assert on text); this branch adds 1 (extract and run +0, assert on text +1) since its merge-base with main abc1234d: now counted tests/new_pin.py; ${ADVICE}`);
  // Only the added files that open the page themselves are named.
  assert.equal(line([{ path: 'tests/helper-pin.mjs', text: HELPER_PIN }, { path: 'tests/new-extract.mjs', text: EXTRACT }, { path: 'tests/new-pin.mjs', text: PIN }, { path: 'tests/new_pin.py', text: PY_PIN }]),
    `page debt: 7 test files read index.html text (2 extract and run code, 5 assert on text); this branch adds 4 (extract and run +1, assert on text +3) since its merge-base with main abc1234d: now counted tests/helper-pin.mjs, tests/new-extract.mjs, tests/new-pin.mjs, tests/new_pin.py; ${itself('tests/new-extract.mjs', 'tests/new-pin.mjs')}; ${ADVICE}`);
  // A test already counted at the merge-base is not named, however it reads.
  assert.equal(line([]).includes('itself'), false);
  assert.deepEqual(measurePageDebt({ page: page(MODULE), tests: [{ path: 'tests/helper-pin.mjs', text: HELPER_PIN }, { path: 'tests/new-pin.mjs', text: PIN }] }).readsPageItself, ['tests/new-pin.mjs']);
});

test('without a merge-base the lines give the counts and call the comparison unknown, and one more line says why; none gives a number added', () => {
  const why = 'no merge-base with main (origin/main: fatal: Not a valid object name origin/main)';
  const lines = pageDebtLines({ current: baseline(), base: { unavailable: why } });
  assert.deepEqual(lines, [
    'page debt: 3 test files read index.html text (1 extract and run code, 2 assert on text); what this branch adds is unknown',
    "page debt: index.html's inline module is 6 lines; what this branch adds is unknown",
    'page debt: the inline module assigns 2 distinct window names; what this branch adds is unknown',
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
    'page debt: the inline module assigns 2 distinct window names; what this branch adds is unknown',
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
    'page debt: the inline module assigns 2 distinct window names; this branch adds 0',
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
  assert.deepEqual(report.base, { ref: 'main', sha: main, debt: { extractAndRun: [], assertOnText: ['tests/pin.mjs'], readsPageItself: ['tests/pin.mjs'], moduleLines: 6, windowNames: ['kaminosOther', 'kaminosThing'] } });
  assert.deepEqual(report.current, { extractAndRun: ['tests/helpers/extract.mjs'], assertOnText: ['tests/pin.mjs', 'tests/second-pin.mjs'], readsPageItself: ['tests/helpers/extract.mjs', 'tests/pin.mjs', 'tests/second-pin.mjs'], moduleLines: 7, windowNames: ['kaminosNew', 'kaminosOther', 'kaminosThing'] });
  const at = main.slice(0, 8);
  assert.deepEqual(report.lines, [
    `page debt: 3 test files read index.html text (1 extract and run code, 2 assert on text); this branch adds 2 (extract and run +1, assert on text +1) since its merge-base with main ${at}: now counted tests/helpers/extract.mjs, tests/second-pin.mjs; ${itself('tests/helpers/extract.mjs', 'tests/second-pin.mjs')}; prefer a test that imports a module and exercises it (docs/testing.md)`,
    `page debt: index.html's inline module is 7 lines; this branch adds 1 since its merge-base with main ${at}; put new code in a module under src/ and import it`,
    `page debt: the inline module assigns 3 distinct window names; this branch adds 1 since its merge-base with main ${at}: new window.kaminosNew; prefer a module export to a new window name`,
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
  assert.match(swapped.lines[0], /; this branch adds 0 \(extract and run \+0, assert on text \+0\) since its merge-base with main [0-9a-f]{8}: now counted tests\/pin-renamed\.mjs; no longer counted tests\/pin\.mjs; tests\/pin-renamed\.mjs reads index\.html itself: get the page's text from readPageSource\(\) in tests\/helpers\/page-source\.mjs;/);
  assert.deepEqual(swapped.warnings, []);

  await writeFile(path.join(repo, 'tests', 'second-pin.mjs'), PIN);
  const raised = pageDebtReport({ repoRoot: repo });
  assert.match(raised.lines[0], /; this branch adds 1 \(extract and run \+0, assert on text \+1\) /);
  assert.deepEqual(raised.warnings, [raised.lines[0]]);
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
  assert.match(report.lines[0], /; this branch adds 1 \(extract and run \+0, assert on text \+1\) since its merge-base with main [0-9a-f]{8}: now counted tests\/lane-pin\.mjs; tests\/lane-pin\.mjs reads index\.html itself: get the page's text from readPageSource\(\) in tests\/helpers\/page-source\.mjs;/);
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
      'page debt: the inline module assigns 2 distinct window names; what this branch adds is unknown',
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
  assert.deepEqual(moved.current, { extractAndRun: [], assertOnText: ['tests/pin.mjs'], readsPageItself: ['tests/pin.mjs'], moduleLines: null, windowNames: null, moduleNotFound: NO_TEMPLATE });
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
test('a reader is read to its end, and a Python test is counted for the repository\'s page, not for another directory\'s', async () => {
  // This one checks the name it is given in a block of its own before it reads.
  assert.equal(classifyPageTextTest(await sample('assert-through-a-guarded-reader.mjs')), 'assert-on-text');
  const another = await sample('reads-another-page.py');
  assert.ok(another.includes("/ 'index.html').read_text()"));
  assert.equal(classifyPageTextTest(another), null);
  assert.equal(classifyPageTextTest(await sample('assert-from-the-root.py')), 'assert-on-text');
});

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
// No count fails this test, and neither does a measurement that breaks: that
// is a warning too. What does fail it is the census counting the helper, the
// helper's test or this file, none of which pins the page's wording.
test('this checkout: the three counts go to the log, and what needs attention is a warning', () => {
  let report;
  try { report = pageDebtReport({ repoRoot: root }); }
  catch (error) {
    const line = `page debt not measured: the count itself failed: ${String(error?.message ?? error).split(/\r?\n|\r/)[0]}; node tools/page-debt.mjs --repo-root . reruns the count`;
    report = { lines: [line], warnings: [line] };
  }
  const warnings = new Set(report.warnings);
  for (const line of report.lines) console.log(warnings.has(line) ? WARNING + line : line);
  // The helper and its test are in this checkout and are not among the counted.
  if (report.current) {
    const counted = [...report.current.extractAndRun, ...report.current.assertOnText];
    for (const file of ['tests/helpers/page-source.mjs', 'tests/page-source.mjs', 'tests/page-debt-contracts.mjs']) assert.equal(counted.includes(file), false, `${file} is counted`);
  }
});
