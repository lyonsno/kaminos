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

// A real Git graph and the production builder, with a tiny observable worker.
function fixture(t, oldPath = false) {
  const root = mkdtempSync(join(tmpdir(), 'worker rebase '));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && k !== 'NODE_TEST_CONTEXT'));
  Object.assign(env, {GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_EDITOR: 'false'});
  const options = {cwd: root, env, encoding: 'utf8'};
  const git = (...args) => execFileSync('git', args, options).trim();
  const put = (path, content) => writeFileSync(join(root, path), content);
  const commit = message => { git('add', '-A'); git('commit', '-qm', message); };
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
  put('.gitignore', 'node_modules\n');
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
  assert.equal(git('status', '--porcelain'), '');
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
  assert.equal(git('status', '--porcelain'), '');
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
  assert.equal(git('status', '--porcelain'), '');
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
  assert.equal(git('status', '--porcelain'), '');
});

test('a merge with staged source remains open for its author and stages just the new bundle', t => {
  const {root, git, put, commit, build, integrate, values} = fixture(t);
  put('index.html', '<input id="dial" value="main">');
  build(); commit('main control');
  git('switch', '-q', 'feature');
  put(runtime, 'globalThis.worker = 8;');
  build(); commit('feature change');
  const before = git('rev-parse', 'HEAD');
  assert.throws(() => git('merge', '--no-commit', 'main'));
  const merged = integrate('--stage');
  assert.equal(merged.status, 0, merged.stderr);
  assert.deepEqual(values(), ['main', 8]);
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
