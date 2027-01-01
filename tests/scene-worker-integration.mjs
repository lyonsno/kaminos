// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';

const project = fileURLToPath(new URL('..', import.meta.url));
const bundle = 'src/scene-worker.entry.bundle.mjs';
const legacy = 'scene-worker.entry.bundle.mjs';
const runtime = 'src/scene-worker-runtime.mjs';
const builder = 'tools/build-scene-worker.mjs';
// What Git reports in a settled checkout: the linked install and, with litter,
// the kind of file Finder or an author leaves behind. None of it is tracked.
const linked = '?? node_modules';
const littered = '?? node_modules\n?? scribble.txt\n?? src/notes.txt';
function litter(put) {
  put('scribble.txt', 'stray');
  put('src/notes.txt', 'mine');
}

// A real Git graph and the production builder, with a tiny observable worker.
function fixture(t, oldPath = false) {
  const root = mkdtempSync(join(tmpdir(), 'worker rebase '));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && k !== 'NODE_TEST_CONTEXT'));
  Object.assign(env, {GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_EDITOR: 'false'});
  const options = {cwd: root, env, encoding: 'utf8'};
  const git = (...args) => execFileSync('git', args, options).trim();
  const put = (path, content) => writeFileSync(join(root, path), content);
  // The repository ignores node_modules only as a directory, so the link is
  // untracked, as in a worktree that shares one install. Keep it that way.
  const commit = message => { git('add', '-A', '--', '.', ':(exclude)node_modules'); git('commit', '-qm', message); };
  const build = () => execFileSync(process.execPath, [builder, '--repo-root', root, '--report', '.git/build.json'], options);
  function integrate(...args) {
    return spawnSync(process.execPath, [join(project, 'tools/integrate-scene-worker.mjs'), '--repo-root', root, ...args], options);
  }
  function values() {
    const context = {};
    runInNewContext(readFileSync(join(root, bundle), 'utf8'), context);
    return [context.control, context.worker];
  }
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Worker Test');
  git('config', 'user.email', 'worker@example.invalid');
  mkdirSync(join(root, 'tools'));
  mkdirSync(join(root, 'src'));
  for (const path of [builder, 'tools/scene-worker-control-definitions.py']) copyFileSync(join(project, path), join(root, path));
  symlinkSync(join(project, 'node_modules'), join(root, 'node_modules'), 'dir');
  copyFileSync(join(project, '.gitignore'), join(root, '.gitignore'));
  put('index.html', '<input id="dial" value="base">');
  put(runtime, 'globalThis.worker = 1;');
  for (const file of ['scene-worker-scene-resources.mjs','scene-worker-fire-resources.mjs','shared-device-requirements.mjs','volume-core.js']) put('src/' + file, '');
  put('src/scene-worker.entry.mjs', `
    import './scene-worker-runtime.mjs';
    import './scene-worker-scene-resources.mjs';
    import './scene-worker-fire-resources.mjs';
    import './shared-device-requirements.mjs';
    import './volume-core.js';
    import controls from 'kaminos:worker-control-definitions';
    globalThis.control = controls.dial.value;`);
  build();
  if (oldPath) renameSync(join(root, bundle), join(root, legacy));
  commit('base');
  git('branch', 'feature');
  return {root, git, put, commit, build, integrate, values};
}

test('rebase rebuilds consecutive bundle conflicts with the main page controls and the feature worker', t => {
  const {git, put, commit, build, integrate, values} = fixture(t);
  put('index.html', '<input id="dial" value="current">');
  build(); commit('change page controls');
  git('switch', '-q', 'feature');
  for (const value of [2, 3]) {
    put(runtime, `globalThis.worker = ${value};`);
    build(); commit('worker ' + value);
  }
  const result = integrate('--rebase', 'main');
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.deepEqual(values(), ['current', 3]);
  assert.equal(git('log', '--format=%s', 'main..'), 'worker 3\nworker 2');
  assert.equal(git('status', '--porcelain'), linked);
});

test('a conflicting source stays with the author, then staged resolutions drive the build', t => {
  const {git, put, commit, build, integrate, values} = fixture(t);
  put(runtime, 'globalThis.worker = 4;');
  build(); commit('main source');
  git('switch', '-q', 'feature');
  put(runtime, 'globalThis.worker = 2;');
  build(); commit('feature source');
  const stopped = integrate('--rebase', 'main');
  assert.notEqual(stopped.status, 0);
  assert.match(stopped.stderr, /[Ss]tage.*source/);
  assert.notEqual(git('ls-files', '-u', '--', runtime), '');
  put(runtime, 'globalThis.worker = 9;');
  assert.notEqual(integrate('--continue').status, 0);
  git('add', runtime);
  const result = integrate('--continue');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(values(), ['base', 9]);
  assert.equal(git('status', '--porcelain'), linked);
});

test('a stop on index.html names the command that carries a page change, where the checkout has it', t => {
  const {git, put, commit, build, integrate} = fixture(t);
  put('index.html', '<input id="dial" value="current">');
  build(); commit('main page');
  git('switch', '-q', 'feature');
  put('index.html', '<input id="dial" value="feature">');
  build(); commit('feature page');
  const named = /node tools\/page-module-carry\.mjs --repo-root "\$PWD" --continue/;
  const without = integrate('--rebase', 'main');
  assert.notEqual(without.status, 0);
  assert.match(without.stderr, /index\.html/);
  assert.doesNotMatch(without.stderr, named);
  put('tools/page-module-carry.mjs', '');
  const withIt = integrate('--continue');
  assert.notEqual(withIt.status, 0);
  assert.match(withIt.stderr, named);
});

test('a pre-move bundle modified on a branch is retired only after a successful build', t => {
  const {root, git, put, commit, integrate, values} = fixture(t, true);
  git('mv', legacy, bundle);
  put(bundle, 'current copy');
  commit('relocate');
  git('switch', '-q', 'feature');
  put(legacy, 'legacy change');
  put(runtime, 'throw (');
  commit('bad source');
  const stopped = integrate('--rebase', 'main');
  assert.notEqual(stopped.status, 0);
  assert.equal(JSON.parse(readFileSync(join(root, '.git/scene-worker-build.json'))).status, 'failed');
  assert.equal(readFileSync(join(root, bundle), 'utf8'), 'current copy');
  assert.notEqual(git('ls-files', '-u', '--', legacy), '');
  put(runtime, 'globalThis.worker = 5;');
  assert.notEqual(integrate('--continue').status, 0, 'unstaged repairs must not enter the bundle');
  git('add', runtime);
  const result = integrate('--continue');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git('ls-files', legacy), '');
  assert.deepEqual(values(), ['base', 5]);
  assert.equal(git('status', '--porcelain'), linked);
});

test('a clean text integration can still have stale generated bytes', t => {
  const {git, put, commit, build, integrate, values} = fixture(t);
  put('index.html', '<input id="dial" value="new">');
  build(); commit('new control');
  git('switch', '-q', 'feature');
  put(runtime, 'globalThis.worker = 6;');
  commit('source only');
  const result = integrate('--rebase', 'main');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(values(), ['new', 6]);
  assert.equal(git('diff', '--name-only', 'HEAD^', 'HEAD'), bundle);
  assert.equal(git('status', '--porcelain'), linked);
});

test('a merge with staged source remains open for its author and stages just the new bundle', t => {
  const {root, git, put, commit, build, integrate, values} = fixture(t);
  put('index.html', '<input id="dial" value="main">');
  build(); commit('main control');
  git('switch', '-q', 'feature');
  put(runtime, 'globalThis.worker = 8;');
  build(); commit('feature change');
  litter(put);
  const before = git('rev-parse', 'HEAD');
  assert.throws(() => git('merge', '--no-commit', 'main'));
  const merged = integrate('--stage');
  assert.equal(merged.status, 0, merged.stderr);
  assert.deepEqual(values(), ['main', 8]);
  assert.equal(git('diff', '--cached', '--name-only'), 'index.html\n' + bundle);
  assert.equal(git('status', '--porcelain', '--', 'node_modules', 'scribble.txt', 'src/notes.txt'), littered);
  assert.equal(git('rev-parse', 'HEAD'), before);
  assert.equal(git('rev-parse', 'MERGE_HEAD'), git('rev-parse', 'main'));
  assert.equal(git('diff', '--name-only', '--diff-filter=U'), '');
  assert.equal(git('show', ':' + bundle), readFileSync(join(root, bundle), 'utf8').trim());
});

test('merging a new main into an old feature also removes only the displaced root output', t => {
  const {git, put, commit, integrate, values} = fixture(t, true);
  git('mv', legacy, bundle);
  put(bundle, 'different output after the move');
  commit('move the entry');
  git('switch', '-q', 'feature');
  put(legacy, 'old branch output');
  put(runtime, 'globalThis.worker = 10;');
  commit('worker on old layout');
  assert.throws(() => git('merge', '--no-commit', 'main'));
  const result = integrate('--stage');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git('ls-files', legacy), '');
  assert.deepEqual(values(), ['base', 10]);
});

test('untracked inputs cannot leak into a committed worker', t => {
  const {git, put, commit, integrate} = fixture(t);
  git('switch', '-q', 'feature');
  put(runtime, 'import "./private.mjs";');
  commit('missing import');
  put('src/private.mjs', 'globalThis.worker = 22;');
  const result = integrate('--stage');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /private\.mjs/);
  assert.equal(git('diff', '--cached', '--name-only'), '');
});

test('uncommitted changes to tracked files still stop a rebase before Git moves anything', t => {
  const {git, put, commit, integrate} = fixture(t);
  put('index.html', '<input id="dial" value="current">');
  commit('change page controls');
  git('switch', '-q', 'feature');
  put(runtime, 'globalThis.worker = 2;');
  commit('feature source');
  const before = git('rev-parse', 'HEAD');
  for (const staged of [false, true]) {
    put(runtime, 'globalThis.worker = 7;');
    if (staged) git('add', runtime);
    const result = integrate('--rebase', 'main');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Start on a feature branch with no uncommitted changes/);
    assert.equal(git('rev-parse', 'HEAD'), before);
    assert.equal(git('status', '--porcelain'), (staged ? 'M  ' : 'M ') + runtime + '\n' + linked);
  }
});

test('untracked files stay untracked and out of every commit a rebase makes', t => {
  const {root, git, put, commit, build, integrate, values} = fixture(t);
  put('index.html', '<input id="dial" value="current">');
  build(); commit('change page controls');
  git('switch', '-q', 'feature');
  put(runtime, 'globalThis.worker = 2;');
  build(); commit('built worker');
  put(runtime, 'globalThis.worker = 3;');
  commit('source only');
  litter(put);
  assert.equal(git('status', '--porcelain'), littered);
  // Git alone stops on the bundle here, so the helper continues one commit,
  // replays one and adds a refresh.
  assert.throws(() => git('rebase', 'main'));
  assert.equal(git('diff', '--name-only', '--diff-filter=U'), bundle);
  git('rebase', '--abort');
  const result = integrate('--rebase', 'main');
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.deepEqual(values(), ['current', 3]);
  assert.equal(git('log', '--format=%s', 'main..'), 'Refresh the scene worker from the rebased sources\nsource only\nbuilt worker');
  const changed = rev => git('diff-tree', '--no-commit-id', '--name-only', '-r', rev);
  assert.equal(changed('HEAD'), bundle);
  assert.equal(changed('HEAD~1'), runtime);
  assert.equal(changed('HEAD~2'), runtime + '\n' + bundle);
  assert.equal(git('status', '--porcelain'), littered);
  assert.equal(readFileSync(join(root, 'src/notes.txt'), 'utf8'), 'mine');
});

test('--continue finishes a rebase that plain Git began, beside untracked files', t => {
  const {git, put, commit, build, integrate, values} = fixture(t);
  put('index.html', '<input id="dial" value="current">');
  build(); commit('change page controls');
  git('switch', '-q', 'feature');
  put(runtime, 'globalThis.worker = 2;');
  build(); commit('built worker');
  litter(put);
  assert.throws(() => git('rebase', 'main'));
  assert.equal(git('diff', '--name-only', '--diff-filter=U'), bundle);
  const result = integrate('--continue');
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.deepEqual(values(), ['current', 2]);
  assert.equal(git('log', '--format=%s', 'main..'), 'built worker');
  assert.equal(git('status', '--porcelain'), littered);
});

test('an untracked file where the upstream tracks one is named and left as it was', t => {
  const {root, git, put, commit, integrate} = fixture(t);
  put('src/arrived.mjs', 'from main');
  commit('main adds a module');
  git('switch', '-q', 'feature');
  put(runtime, 'globalThis.worker = 2;');
  commit('feature source');
  const before = git('rev-parse', 'HEAD');
  put('src/arrived.mjs', 'mine, never committed');
  litter(put);
  const result = integrate('--rebase', 'main');
  assert.notEqual(result.status, 0);
  // Git will not overwrite it, so no rebase begins. The other untracked files
  // are in nothing's way and are not named.
  assert.match(result.stderr, /Git did not start the rebase\. Move or remove these untracked files, which main tracks, and retry\.\nsrc\/arrived\.mjs\n$/);
  assert.equal(readFileSync(join(root, 'src/arrived.mjs'), 'utf8'), 'mine, never committed');
  assert.equal(git('rev-parse', 'HEAD'), before);
  assert.equal(git('branch', '--show-current'), 'feature');
  assert.equal(git('status', '--porcelain'), linked + '\n?? scribble.txt\n?? src/arrived.mjs\n?? src/notes.txt');
});

test('a refusal to start that the helper cannot pin on a file is left to Git to explain', t => {
  const {root, git, put, commit, integrate} = fixture(t);
  mkdirSync(join(root, 'src/extras'));
  put('src/extras/part.mjs', 'from main');
  commit('main adds a folder');
  git('switch', '-q', 'feature');
  put(runtime, 'globalThis.worker = 2;');
  commit('feature source');
  const before = git('rev-parse', 'HEAD');
  put('src/extras', 'a file where main has a folder');
  const result = integrate('--rebase', 'main');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Git did not start the rebase\. Its message above says why\.\n$/);
  assert.equal(readFileSync(join(root, 'src/extras'), 'utf8'), 'a file where main has a folder');
  assert.equal(git('rev-parse', 'HEAD'), before);
  assert.equal(git('branch', '--show-current'), 'feature');
});

test('a rebase that began and then stops on an untracked file is reported as stopped and stays open', t => {
  const {root, git, put, commit, integrate} = fixture(t);
  put('index.html', '<input id="dial" value="current">');
  commit('main moves');
  git('switch', '-q', 'feature');
  put('src/extra.mjs', 'added');
  commit('add a module');
  rmSync(join(root, 'src/extra.mjs'));
  commit('drop it again');
  const before = git('rev-parse', 'HEAD');
  put('src/extra.mjs', 'mine, never committed');
  const result = integrate('--rebase', 'main');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Rebase stopped without a file conflict\. Check git status\.\n$/);
  // Aborting fails unless a rebase is open.
  git('rebase', '--abort');
  assert.equal(git('rev-parse', 'HEAD'), before);
  assert.equal(git('branch', '--show-current'), 'feature');
  assert.equal(readFileSync(join(root, 'src/extra.mjs'), 'utf8'), 'mine, never committed');
});

test('color forced on in Git settings changes nothing the helper reads', t => {
  const {git, put, commit, build, integrate, values} = fixture(t);
  put('index.html', '<input id="dial" value="current">');
  build(); commit('change page controls');
  git('switch', '-q', 'feature');
  put(runtime, 'globalThis.worker = 2;');
  build(); commit('built worker');
  put(runtime, 'globalThis.worker = 3;');
  commit('source only');
  for (const use of ['ui', 'diff', 'status', 'branch']) git('config', 'color.' + use, 'always');
  const result = integrate('--rebase', 'main');
  git('config', '--remove-section', 'color');
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.deepEqual(values(), ['current', 3]);
  assert.equal(git('log', '--format=%s', 'main..'), 'Refresh the scene worker from the rebased sources\nsource only\nbuilt worker');
  assert.equal(git('status', '--porcelain'), linked);
});

test('an untracked module that tracked source imports stops a rebase before any worker is committed', t => {
  const {git, put, commit, build, integrate, values} = fixture(t);
  put('index.html', '<input id="dial" value="current">');
  build(); commit('change page controls');
  git('switch', '-q', 'feature');
  put(runtime, 'import "./private.mjs";');
  commit('missing import');
  put('src/private.mjs', 'globalThis.worker = 22;');
  const result = integrate('--rebase', 'main');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /private\.mjs/);
  assert.equal(git('log', '--format=%s', 'main..'), 'missing import');
  assert.equal(git('diff', '--cached', '--name-only'), '');
  assert.equal(git('status', '--porcelain'), linked + '\n?? src/private.mjs');
  commit('the module');
  const rerun = integrate('--rebase', 'main');
  assert.equal(rerun.status, 0, rerun.stderr + rerun.stdout);
  assert.deepEqual(values(), ['current', 22]);
  assert.equal(git('status', '--porcelain'), linked);
});
