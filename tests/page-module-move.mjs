// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import {
  DEFAULT_MODULE_PATH, HELPER_TEXT, LOADER_BEFORE, MoveRefusal, PortRefusal, joinLines, loaderAfter, movePage, parseZeroContextDiff, portPageChange, splitLines, verifyRewrite,
} from '../tools/page-module-move-core.mjs';
import { readPageSource } from './helpers/page-source.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const MODULE = 'src/scene-legacy-page-module.mjs';
const LOADER = 'src/scene-page-entry.mjs';
const PREFIX = ['<!doctype html>', '<body>', '<div id="stage"></div>', ''];
const BODY = [
  "import {a} from './src/a.mjs';",
  'import {',
  '  b,',
  "} from './ash/b.mjs';",
  "import * as THREE from 'three';",
  "const lazy = () => import('./src/lazy.mjs');",
  "const addon = () => import('three/addons/x.js');",
  'const load = specifier => import(specifier);',
  "load('./src/c.mjs');",
  'a(b, THREE, lazy, addon);',
  '',
];
const SUFFIX = ['<script type="module">', "import {startScenePage} from './src/scene-page-entry.mjs';", 'void startScenePage();', '</script>', '</body>'];
const OPEN = ['<template id="kaminos-legacy-page-module">', '<script type="module">'], CLOSE = ['</script>', '</template>'];
const page = (body = BODY, prefix = PREFIX, suffix = SUFFIX) => joinLines([...prefix, ...OPEN, ...body, ...CLOSE, ...suffix]);
const move = (pageText, extra = {}) => movePage({ pageText, loaderPath: LOADER, loaderText: LOADER_BEFORE, modulePath: MODULE, ...extra });
const refused = (code, type = MoveRefusal) => error => error instanceof type && error.code === code;

// A branch as a list of edits to the base page's lines. Returns the branch
// page and the zero-context hunks a diff would give for it.
function branchFrom(baseText, edits) {
  const base = splitLines(baseText), lines = [...base];
  const ordered = [...edits].sort((x, y) => x.at - y.at);
  for (const edit of [...ordered].reverse()) lines.splice(edit.at, edit.remove ?? 0, ...(edit.add ?? []));
  const hunks = ordered.map(edit => ({ oldStart: edit.remove ? edit.at + 1 : edit.at, oldCount: edit.remove ?? 0, removed: base.slice(edit.at, edit.at + (edit.remove ?? 0)), added: edit.add ?? [] }));
  return { text: joinLines(lines), hunks };
}
const at = (baseText, line) => { const index = splitLines(baseText).indexOf(line); assert.notEqual(index, -1, `fixture has no line ${line}`); return index; };
const ported = (baseText, hunks, extra = {}) => portPageChange({ basePageText: baseText, hunks, moved: move(baseText), ...extra }).files;

test('the move writes the module with page specifiers re-expressed from its folder, and takes it out of the page', async () => {
  const moved = move(page());
  assert.equal(moved.files[MODULE], joinLines([
    "import {importFromPage} from './page-relative-import.mjs';",
    "import {a} from './a.mjs';",
    'import {',
    '  b,',
    "} from '../ash/b.mjs';",
    "import * as THREE from 'three';",
    "const lazy = () => import('./lazy.mjs');",
    "const addon = () => import('three/addons/x.js');",
    'const load = specifier => importFromPage(specifier);',
    "load('./src/c.mjs');",
    'a(b, THREE, lazy, addon);',
    '',
  ]));
  assert.equal(moved.files['index.html'], joinLines([...PREFIX, ...SUFFIX]));
  assert.equal(moved.files['src/page-relative-import.mjs'], HELPER_TEXT);
  assert.equal(moved.files[LOADER], loaderAfter('./scene-legacy-page-module.mjs'));
  assert.deepEqual(Object.keys(moved.files).sort(), ['index.html', LOADER, MODULE, 'src/page-relative-import.mjs'].sort());
  assert.deepEqual(await verifyRewrite({ bodyLines: moved.bodyLines, modulePath: MODULE, esbuild }), { static: 2, dynamic: 1, computed: 1, verified: 'parser', importTargets: 6 });
});

test('a module file at the repository root is the page text verbatim, with no helper', async () => {
  const moved = move(page(), { modulePath: 'legacy-page-remainder.mjs' });
  assert.equal(moved.files['legacy-page-remainder.mjs'], joinLines(BODY));
  assert.deepEqual(Object.keys(moved.files).sort(), ['index.html', 'legacy-page-remainder.mjs', LOADER].sort());
  assert.equal(moved.files[LOADER], loaderAfter('../legacy-page-remainder.mjs'));
  assert.equal((await verifyRewrite({ bodyLines: moved.bodyLines, modulePath: 'legacy-page-remainder.mjs', esbuild })).verified, 'verbatim');
});

test('the moved files, read back through the tests\' page-source helper, are the page as it was', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kaminos-page-move-readback-'));
  try {
    for (const text of [page(), page(["import 'three';", 'const caf\u00e9 = \'\u706b\';']), page(BODY, ['<!doctype html>'], SUFFIX.slice(0, 4))]) {
      const moved = move(text, { modulePath: DEFAULT_MODULE_PATH });
      for (const name of ['index.html', DEFAULT_MODULE_PATH]) writeFileSync(join(dir, name), moved.files[name]);
      assert.equal(readPageSource({ root: dir }), text);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a page from before the loader keeps one script tag where its inline module was', () => {
  const inline = joinLines([...PREFIX, '<script type="module">', ...BODY, '</script>', '</body>']);
  const moved = movePage({ pageText: inline, loaderText: null, modulePath: MODULE });
  assert.equal(moved.files['index.html'], joinLines([...PREFIX, '<script type="module" src="./src/scene-legacy-page-module.mjs"></script>', '</body>']));
  assert.equal(moved.files[MODULE], move(page()).files[MODULE]);
  assert.equal(moved.files[LOADER], undefined);
});

test('the move refuses a tree it does not understand', async t => {
  const cases = {
    'two module templates': ['wrapper-ambiguous', () => move(page() + page())],
    'a loader that is not the one the script was written against': ['loader-changed', () => move(page(), { loaderText: LOADER_BEFORE + '// edited\n' })],
    'a page that has already been moved': ['no-inline-module', () => move(move(page()).files['index.html'])],
    'a template with no loader in the tree': ['loader-missing', () => movePage({ pageText: page(), loaderText: null, modulePath: MODULE })],
    'a module that reads import.meta': ['import-meta', () => move(page([...BODY, 'console.log(import.meta.url);']))],
    'a module that already uses the helper name': ['name-taken', () => move(page([...BODY, 'const importFromPage = 1;']))],
    'carriage returns': ['carriage-return', () => move(page().replace('\n', '\r\n'))],
    'a page with no final newline': ['no-final-newline', () => move(page().slice(0, -1))],
    'a module script closed by something other than its own closing line': ['wrapper-shape', () => move(page([...BODY, 'const tag = 1; </script>']))],
    'a module path outside the repository': ['module-path', () => move(page(), { modulePath: '../elsewhere.mjs' })],
  };
  for (const [name, [code, run]] of Object.entries(cases)) await t.test(name, () => assert.throws(run, refused(code)));
});

test('the parser check refuses a rule match that is not an import, and an import the rule misses', async t => {
  const check = body => verifyRewrite({ bodyLines: body, modulePath: MODULE, esbuild });
  await t.test('a string that reads like a static import', () => assert.rejects(check([...BODY, `const note = "copied from './src/a.mjs'";`]), refused('rewrite-not-an-import')));
  await t.test('a comment that reads like a static import', () => assert.rejects(check([...BODY, "// taken from './src/a.mjs'"]), refused('rewrite-not-an-import')));
  await t.test('a comment that reads like a dynamic import', () => assert.rejects(check([...BODY, '// later: import(name) when needed']), refused('rewrite-not-an-import')));
  await t.test('a specifier on the line after its from', () => assert.rejects(check(['import {z} from', "  './src/z.mjs';", ...BODY]), refused('import-missed')));
  await t.test('a module that does not parse', () => assert.rejects(check([...BODY, 'const = ;']), refused('module-does-not-parse')));
  await t.test('a conditional dynamic import goes to the helper and passes', async () => {
    const body = [...BODY, "const pick = flag => import(flag ? './src/a.mjs' : './ash/b.mjs');"];
    assert.equal((await check(body)).computed, 2);
    assert.match(move(page(body)).files[MODULE], /importFromPage\(flag \? '\.\/src\/a\.mjs' : '\.\/ash\/b\.mjs'\)/);
  });
});

test('a ported change is byte-identical to moving the branch itself', async t => {
  const base = page();
  const cases = {
    'edits in the markup, the import block, the module body and after the module': [
      { at: at(base, '<div id="stage"></div>'), remove: 1, add: ['<div id="stage" class="wide"></div>', '<div id="extra"></div>'] },
      { at: at(base, "import * as THREE from 'three';"), add: ["import {c} from './src/c.mjs';", "import {d} from './ash/d.mjs';"] },
      { at: at(base, "const lazy = () => import('./src/lazy.mjs');"), remove: 1, add: ["const lazy = () => import('./src/lazier.mjs');"] },
      { at: at(base, 'const load = specifier => import(specifier);'), remove: 2, add: ['const load = (specifier, options) => import(specifier, options);'] },
      { at: at(base, 'void startScenePage();'), remove: 1, add: ['void startScenePage().catch(console.error);'] },
    ],
    'insertions at the first and last line of the module': [
      { at: at(base, OPEN[1]) + 1, add: ["import {first} from './src/first.mjs';"] },
      { at: at(base, CLOSE[0]), add: ["const last = await import('./src/last.mjs');"] },
    ],
    'insertions just before and just after the module, which meet on one line of the moved page': [
      { at: at(base, OPEN[0]), add: ['<div id="before-module"></div>'] },
      { at: at(base, CLOSE[1]) + 1, add: ['<div id="after-module"></div>'] },
    ],
    'one hunk running from the markup across the opening tags into the module': [
      { at: at(base, OPEN[0]) - 1, remove: 4, add: ['<hr>', ...OPEN, "import {a, a2} from './src/a.mjs';", "import {e} from './src/e.mjs';"] },
    ],
    'one hunk running from the module across the closing tags into the rest of the page': [
      { at: at(base, CLOSE[0]) - 1, remove: 4, add: ["await import('./ash/end.mjs');", ...CLOSE, '<script type="module" id="boot">'] },
    ],
    'removing an import': [{ at: at(base, "import {a} from './src/a.mjs';"), remove: 1 }],
  };
  for (const [name, edits] of Object.entries(cases)) {
    await t.test(name, async () => {
      const branch = branchFrom(base, edits);
      const own = move(branch.text);
      assert.deepEqual(ported(base, branch.hunks), own.files);
      await verifyRewrite({ bodyLines: own.bodyLines, modulePath: MODULE, esbuild });
    });
  }
  await t.test('and for a page from before the loader, where one script tag stands in for the module', () => {
    const inline = joinLines([...PREFIX, '<script type="module">', ...BODY, '</script>', '<script>', 'window.after = 1;', '</script>', '</body>']);
    const inlineMove = text => movePage({ pageText: text, loaderText: null, modulePath: MODULE });
    const branch = branchFrom(inline, [
      { at: at(inline, '<div id="stage"></div>'), add: ['<div id="early"></div>'] },
      { at: at(inline, "import * as THREE from 'three';"), remove: 1, add: ["import * as THREE from 'three';", "import {c} from './src/c.mjs';"] },
      { at: at(inline, 'window.after = 1;'), remove: 1, add: ['window.after = 2;', 'window.later = 3;'] },
    ]);
    assert.deepEqual(portPageChange({ basePageText: inline, hunks: branch.hunks, moved: inlineMove(inline) }).files, inlineMove(branch.text).files);
  });
  await t.test('and for a module file at the repository root', () => {
    const branch = branchFrom(base, cases['edits in the markup, the import block, the module body and after the module']);
    const rootMove = text => move(text, { modulePath: 'legacy-page-remainder.mjs' });
    assert.deepEqual(portPageChange({ basePageText: base, hunks: branch.hunks, moved: rootMove(base) }).files, rootMove(branch.text).files);
  });
});

test('the comparison catches a port that is wrong', async t => {
  const base = page();
  const branch = branchFrom(base, [{ at: at(base, "import * as THREE from 'three';"), add: ["import {c} from './src/c.mjs';"] }]);
  const own = move(branch.text).files;
  await t.test('specifiers carried over without the rewrite', () => {
    const naive = ported(base, branch.hunks, { rewriteLine: line => line });
    assert.notEqual(naive[MODULE], own[MODULE]);
    assert.match(naive[MODULE], /from '\.\/src\/c\.mjs'/);
  });
  await t.test('a hunk placed one line off', () => {
    const shifted = branch.hunks.map(hunk => ({ ...hunk, oldStart: hunk.oldStart + 1 }));
    assert.notDeepEqual(ported(base, shifted), own);
  });
  await t.test('a diff that does not describe the base', () => {
    const wrong = [{ oldStart: at(base, 'a(b, THREE, lazy, addon);') + 1, oldCount: 1, removed: ['a(b);'], added: ['a();'] }];
    assert.throws(() => ported(base, wrong), refused('base-mismatch', PortRefusal));
  });
});

test('the port refuses a change to the tags that wrap the module', async t => {
  const base = page();
  const cases = {
    'the template tag rewritten': [{ at: at(base, OPEN[0]), remove: 1, add: ['<template id="kaminos-legacy-page-module" data-x>'] }],
    'lines added between the template tag and the script tag': [{ at: at(base, OPEN[0]) + 1, add: ['<!-- note -->'] }],
    'a hunk across the opening tags that does not keep them': [{ at: at(base, OPEN[0]) - 1, remove: 4, add: ['<hr>', "import {a} from './src/a.mjs';"] }],
    'a hunk across the closing tags that keeps them twice': [{ at: at(base, CLOSE[0]) - 1, remove: 4, add: [...CLOSE, ...CLOSE, '<script type="module">'] }],
  };
  for (const [name, edits] of Object.entries(cases)) await t.test(name, () => assert.throws(() => ported(base, branchFrom(base, edits).hunks), refused('wrapper-edited', PortRefusal)));
});

test('zero-context diffs parse into hunks, and a change to the final newline is refused', () => {
  const diff = ['diff --git a/x b/y', 'index 1..2 100644', '--- a/x', '+++ b/y', '@@ -3 +3,2 @@ context', '--- old line starting with dashes', '+++ new line starting with pluses', '+second', '@@ -9,0 +11 @@', '+added', '@@ -12,2 +13,0 @@', '-gone', '-also gone', ''].join('\n');
  assert.deepEqual(parseZeroContextDiff(diff), [
    { oldStart: 3, oldCount: 1, newStart: 3, newCount: 2, removed: ['-- old line starting with dashes'], added: ['++ new line starting with pluses', 'second'] },
    { oldStart: 9, oldCount: 0, newStart: 11, newCount: 1, removed: [], added: ['added'] },
    { oldStart: 12, oldCount: 2, newStart: 13, newCount: 0, removed: ['gone', 'also gone'], added: [] },
  ]);
  assert.throws(() => parseZeroContextDiff('@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+a\n'), refused('no-final-newline', PortRefusal));
  assert.throws(() => parseZeroContextDiff('@@ -1,2 +1 @@\n-a\n+b\n'), refused('diff-truncated', PortRefusal));
});

test('the emitted helper resolves page-written specifiers against the page and leaves the rest alone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kaminos-page-move-helper-'));
  try {
    writeFileSync(join(dir, 'helper.mjs'), HELPER_TEXT);
    const { pageRelativeSpecifier } = await import(pathToFileURL(join(dir, 'helper.mjs')).href);
    const pageBase = 'http://localhost:8000/app/index.html?scene_worker=0#scene=a';
    assert.equal(pageRelativeSpecifier('./src/a.mjs', pageBase), 'http://localhost:8000/app/src/a.mjs');
    assert.equal(pageRelativeSpecifier('../models/b.mjs', pageBase), 'http://localhost:8000/models/b.mjs');
    assert.equal(pageRelativeSpecifier('/api/c.mjs', pageBase), 'http://localhost:8000/api/c.mjs');
    assert.equal(pageRelativeSpecifier('three/addons/x.js', pageBase), 'three/addons/x.js');
    assert.equal(pageRelativeSpecifier('http://127.0.0.1:5173/src/splatOverlay.ts', pageBase), 'http://127.0.0.1:5173/src/splatOverlay.ts');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the emitted loader starts the module file on the ordinary route and never on the worker route', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kaminos-page-move-loader-')));
  try {
    writeFileSync(join(dir, 'scene-page-entry.mjs'), loaderAfter('./legacy-page-remainder.mjs'));
    const { startScenePage } = await import(pathToFileURL(join(dir, 'scene-page-entry.mjs')).href);
    const untouched = { createElement() { throw Error('worker route touched the document'); }, body: { appendChild() { throw Error('worker route touched the document'); } } };
    assert.equal(await startScenePage({ document: untouched, location: { href: 'http://localhost/?scene_worker=1' }, loadWorker: async () => ({ startSceneWorkerPage: async () => 'worker' }) }), 'worker');
    const mounted = [];
    const document = { createElement(tag) { assert.equal(tag, 'script'); return {}; }, body: { appendChild(node) { mounted.push(node); } } };
    const result = await startScenePage({ document, location: { href: 'http://localhost/' }, loadWorker() { throw Error('worker entry used for the ordinary route'); } });
    assert.deepEqual(result, { route: 'legacy' });
    assert.equal(mounted.length, 1);
    assert.equal(mounted[0].type, 'module');
    assert.equal(mounted[0].src, pathToFileURL(join(dir, 'legacy-page-remainder.mjs')).href);
    assert.equal(mounted[0].textContent, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// The proof run against a small repository: one branch that ports, one that
// edits the wrapper, and the ways a run could look like evidence without being it.
// A lane reads exit 0 as its change carried. The path a tool is started by is
// often not its real one: /tmp and the temp directory are links on macOS.
test('each tool runs when it is started through a link, to its checkout or to its file', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'kaminos-page-move-link-'));
  try {
    symlinkSync(root, join(dir, 'checkout'));
    for (const name of ['page-module-move.mjs', 'page-module-port.mjs', 'page-module-port-proof.mjs', 'page-module-carry.mjs']) {
      symlinkSync(join(root, 'tools', name), join(dir, name));
      for (const [how, path] of [['its real path', join(root, 'tools', name)], ['a link to the checkout', join(dir, 'checkout', 'tools', name)], ['a link to the file', join(dir, name)]]) {
        await t.test(`${name} by ${how}`, () => {
          const run = spawnSync(process.execPath, [path, '--no-such-flag'], { encoding: 'utf8' });
          assert.match(run.stderr, new RegExp(`^unknown argument --no-such-flag\nusage: node tools/${name.replaceAll('.', '\\.')} `));
          assert.equal(run.stdout, '');
          assert.equal(run.status, 2);
        });
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the proof run reports each branch, and fails loudly instead of passing empty', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'kaminos-page-move-proof-'));
  const repo = join(dir, 'repo');
  const git = (...args) => { const run = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' }); assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`); return run.stdout.trim(); };
  const commit = (message, files) => {
    for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); }
    git('add', '-A'); git('commit', '-q', '-m', message);
  };
  // Below the root, where the move rewrites specifiers and the control has a rewrite to catch.
  const prove = (...args) => spawnSync(process.execPath, [join(root, 'tools/page-module-port-proof.mjs'), '--repo', repo, '--refs', 'refs/heads', '--module-path', MODULE, ...args], { encoding: 'utf8' });
  const read = out => JSON.parse(readFileSync(join(out, 'proof.json'), 'utf8'));
  try {
    mkdirSync(repo, { recursive: true });
    spawnSync('git', ['init', '-q', '-b', 'main', repo]);
    const base = page();
    commit('base', { 'index.html': base, [LOADER]: LOADER_BEFORE });
    await t.test('a repository with no branch that changes the page is a failed run, not a clean one', () => {
      const out = join(dir, 'empty');
      const run = prove('--main', 'main', '--out', out);
      assert.equal(run.status, 3, run.stderr);
      assert.match(read(out).failure.message, /an empty run is not evidence/);
      assert.equal(read(out).status, 'failed');
    });
    git('checkout', '-q', '-b', 'cc/ports');
    commit('ports', { 'index.html': branchFrom(base, [{ at: at(base, "import * as THREE from 'three';"), add: ["import {c} from './src/c.mjs';"] }, { at: at(base, 'a(b, THREE, lazy, addon);'), remove: 1, add: ['a(b, THREE, lazy, addon, c);'] }]).text });
    git('checkout', '-q', '-b', 'cc/edits-wrapper', 'main');
    commit('wrapper', { 'index.html': base.replace(OPEN[0], '<template id="kaminos-legacy-page-module" data-note="x">') });
    git('checkout', '-q', 'main');
    commit('main moves on', { 'index.html': base.replace('<div id="stage"></div>', '<div id="stage" hidden></div>') });
    await t.test('one branch identical and applying to the moved main, one refused for its wrapper edit', () => {
      const out = join(dir, 'mixed');
      const run = prove('--main', 'main', '--out', out);
      assert.equal(run.status, 1, run.stderr);
      const report = read(out);
      assert.equal(report.status, 'not-all-identical');
      assert.equal(report.main.commit, git('rev-parse', 'main'));
      const byName = Object.fromEntries(report.branches.map(branch => [branch.name, branch]));
      assert.deepEqual(Object.keys(byName).sort(), ['cc/edits-wrapper', 'cc/ports']);
      assert.equal(byName['cc/ports'].acceptance.status, 'identical');
      assert.deepEqual(Object.keys(byName['cc/ports'].acceptance.algorithms), ['myers', 'minimal', 'patience', 'histogram']);
      assert.deepEqual(byName['cc/ports'].acceptance.control, { linesTheRewriteChanges: 1, portWithoutRewriteCaught: true });
      assert.equal(byName['cc/ports'].ontoMain.status, 'applies-identical');
      assert.equal(byName['cc/ports'].tip, git('rev-parse', 'cc/ports'));
      assert.equal(byName['cc/edits-wrapper'].acceptance.status, 'fails');
      assert.match(byName['cc/edits-wrapper'].acceptance.reason, /^the branch's own tree cannot be moved: no-inline-module/);
      assert.deepEqual(report.totals.acceptance, { identical: 1, fails: 1 });
      assert.match(readFileSync(join(out, 'proof.md'), 'utf8'), /cc\/ports.*identical.*applies-identical/);
    });
    await t.test('with no module path the run uses the file at the repository root, where the move rewrites nothing', () => {
      const out = join(dir, 'root');
      const run = spawnSync(process.execPath, [join(root, 'tools/page-module-port-proof.mjs'), '--repo', repo, '--refs', 'refs/heads', '--main', 'main', '--out', out], { encoding: 'utf8' });
      assert.equal(run.status, 1, run.stderr);
      const report = read(out);
      assert.equal(report.modulePath, DEFAULT_MODULE_PATH);
      assert.equal(DEFAULT_MODULE_PATH, 'legacy-page-remainder.mjs');
      const ports = report.branches.find(branch => branch.name === 'cc/ports');
      assert.equal(ports.acceptance.status, 'identical');
      assert.deepEqual(ports.acceptance.control, { linesTheRewriteChanges: 0, portWithoutRewriteCaught: null });
      assert.equal(ports.ontoMain.status, 'applies-identical');
    });
    await t.test('a main revision that does not exist is a failed run with a report naming the phase', () => {
      const out = join(dir, 'no-main');
      const run = prove('--main', 'no-such-ref', '--out', out);
      assert.equal(run.status, 3);
      const report = read(out);
      assert.equal(report.status, 'failed');
      assert.equal(report.failure.phase, 'setup');
      assert.deepEqual(report.branches, []);
    });
    await t.test('a branch whose conflict with main is the same before and after the move says so', () => {
      git('checkout', '-q', '-b', 'cc/conflicts', 'cc/ports');
      commit('conflicts', { 'index.html': readFileSync(join(repo, 'index.html'), 'utf8').replace('<div id="stage"></div>', '<div id="stage" class="mine"></div>') });
      git('checkout', '-q', 'main');
      const out = join(dir, 'conflict');
      prove('--main', 'main', '--out', out, '--diff-algorithms', 'myers');
      const branch = read(out).branches.find(each => each.name === 'cc/conflicts');
      assert.equal(branch.acceptance.status, 'identical');
      assert.equal(branch.ontoMain.status, 'same-conflicts');
      assert.equal(branch.ontoMain.conflictsBeforeMove, 1);
      assert.deepEqual(branch.ontoMain.conflictsAfterMove, { module: 0, page: 1 });
    });
    await t.test('a branch whose own tree is already moved has nothing to carry: it is reported so, and is not a failure', () => {
      git('checkout', '-q', '-b', 'ok/ports', 'cc/ports');
      git('checkout', '-q', '-b', 'ok/moved', 'cc/ports');
      commit('the move', move(readFileSync(join(repo, 'index.html'), 'utf8')).files);
      git('checkout', '-q', 'main');
      const out = join(dir, 'moved');
      const run = prove('--main', 'main', '--out', out, '--refs', 'refs/heads/ok');
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.match(run.stdout, /^all-identical: 2 distinct diffs over 2 branches; /);
      const report = read(out);
      assert.equal(report.status, 'all-identical');
      const byName = Object.fromEntries(report.branches.map(branch => [branch.name, branch]));
      assert.deepEqual(Object.keys(byName).sort(), ['ok/moved', 'ok/ports']);
      assert.equal(byName['ok/ports'].acceptance.status, 'identical');
      assert.equal(byName['ok/moved'].acceptance.status, 'already-moved');
      assert.equal(byName['ok/moved'].acceptance.reason, `the branch's own tree is already moved: it has ${MODULE} and no module template`);
      assert.deepEqual(byName['ok/moved'].ontoMain, { status: 'not-run', reason: 'the branch is already moved' });
      assert.deepEqual(report.totals.acceptance, { identical: 1, 'already-moved': 1 });
      assert.match(readFileSync(join(out, 'proof.md'), 'utf8'), /ok\/moved.*already-moved: the branch's own tree is already moved/);
    });
    await t.test('a run in which every branch is already moved carried no change, and does not pass', () => {
      const out = join(dir, 'only-moved');
      const run = prove('--main', 'main', '--out', out, '--refs', 'refs/heads/ok/moved');
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.match(run.stdout, /^none-carried: 1 distinct diffs over 1 branches; acceptance \{"already-moved":1\}/);
      assert.equal(read(out).status, 'none-carried');
    });
    await t.test('a branch that lost the template and has no module file is still a failure', () => {
      const out = join(dir, 'lost');
      const run = prove('--main', 'main', '--out', out, '--refs', 'refs/heads/cc/edits-wrapper');
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.equal(read(out).branches[0].acceptance.status, 'fails');
      assert.equal(read(out).status, 'not-all-identical');
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
