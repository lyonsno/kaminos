// kaminos-test: node
// tools/page-module-carry.mjs on small real repositories: a main that moved
// the page's module to its file, and lanes cut before that. What a lane must
// end with is checked against the same lane taken onto the main from before
// the move, with the page moved afterwards.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MODULE_PATH as MODULE, LOADER_BEFORE, joinLines, movePage } from '../tools/page-module-move-core.mjs';

const project = fileURLToPath(new URL('..', import.meta.url));
const PAGE = 'index.html', LOADER = 'src/scene-page-entry.mjs', BUNDLE = 'src/scene-worker.entry.bundle.mjs', RUNTIME = 'src/scene-worker-runtime.mjs';
const numbered = (name, count) => Array.from({ length: count }, (_, index) => `const ${name}${index} = ${index};`);
const page = ({ dial = 'base', body = [...numbered('a', 12), ...numbered('b', 12), ...numbered('c', 12)] } = {}) => joinLines([
  '<!doctype html>', '<body>', `<input id="dial" value="${dial}">`, '<div id="stage"></div>', '<p>one</p>', '<p>two</p>', '<p>three</p>',
  '<template id="kaminos-legacy-page-module">', '<script type="module">', "import {thing} from './src/thing.mjs';", ...body, '</script>', '</template>',
  '<script type="module">', "import {startScenePage} from './src/scene-page-entry.mjs';", 'void startScenePage();', '</script>', '</body>',
]);

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'page carry ')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_') && key !== 'NODE_TEST_CONTEXT'));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_EDITOR: 'false' });
  const options = { cwd: root, env, encoding: 'utf8', maxBuffer: Infinity };
  const git = (...args) => execFileSync('git', args, { ...options, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const tryGit = (...args) => spawnSync('git', args, options).status;
  const put = (path, text) => writeFileSync(join(root, path), text);
  const text = path => readFileSync(join(root, path), 'utf8');
  const edit = (path, from, to) => { const was = text(path); assert.equal(was.split(from).length, 2, `${from} is in ${path} once`); put(path, was.replace(from, to)); };
  const build = () => execFileSync(process.execPath, ['tools/build-scene-worker.mjs', '--repo-root', root, '--report', '.git/build.json'], options);
  const commit = message => { git('add', '-A', '--', '.', ':(exclude)node_modules'); git('commit', '-qm', message); };
  // The tool is this checkout's, so the lanes here are in the position of a real one: cut before the move, without the tool.
  const carry = (...args) => spawnSync(process.execPath, [join(project, 'tools/page-module-carry.mjs'), '--repo-root', root, ...(args.length ? args : ['--continue'])], options);
  const integrate = (...args) => spawnSync(process.execPath, [join(project, 'tools/integrate-scene-worker.mjs'), '--repo-root', root, ...args], options);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Carry Test'); git('config', 'user.email', 'carry@example.invalid');
  mkdirSync(join(root, 'tools')); mkdirSync(join(root, 'src'));
  for (const path of ['tools/build-scene-worker.mjs', 'tools/scene-worker-control-definitions.py', '.gitignore']) copyFileSync(join(project, path), join(root, path));
  symlinkSync(join(project, 'node_modules'), join(root, 'node_modules'), 'dir');
  put(PAGE, page()); put(LOADER, LOADER_BEFORE); put('src/thing.mjs', 'export const thing = 1;\n'); put('notes.txt', 'first\nsecond\nthird\n'); put(RUNTIME, 'globalThis.worker = 1;\n');
  for (const file of ['scene-worker-scene-resources.mjs', 'scene-worker-fire-resources.mjs', 'shared-device-requirements.mjs', 'volume-core.js']) put(`src/${file}`, '');
  put('src/scene-worker.entry.mjs', ["import './scene-worker-runtime.mjs';", "import './scene-worker-scene-resources.mjs';", "import './scene-worker-fire-resources.mjs';", "import './shared-device-requirements.mjs';", "import './volume-core.js';",
    "import controls from 'kaminos:worker-control-definitions';", 'globalThis.control = controls.dial.value;', ''].join('\n'));
  build(); commit('base'); git('branch', 'lane');
  const moved = () => movePage({ pageText: text(PAGE), loaderPath: LOADER, loaderText: text(LOADER) }).files;
  const movePageHere = () => { for (const [path, content] of Object.entries(moved())) put(path, content); commit('move the module'); };
  // The page's two files had the page been moved on this branch as it stands.
  const files = () => ({ [PAGE]: text(PAGE), [MODULE]: text(MODULE) });
  const wanted = () => { const own = moved(); return { [PAGE]: own[PAGE], [MODULE]: own[MODULE] }; };
  const tree = () => git('ls-files', '-s', '--', PAGE, MODULE) + [PAGE, MODULE].map(path => (existsSync(join(root, path)) ? git('hash-object', '--', path) : 'none'));
  return { root, git, tryGit, put, text, edit, build, commit, carry, integrate, movePageHere, files, wanted, tree };
}

// main, after the lanes were cut: a change of its own to the page and the
// module, then the move. `unmoved` is main without the move.
function moveMain(repo, { body = 'const a0 = 0;', becomes = 'const a0 = "main";' } = {}) {
  repo.edit(PAGE, body, becomes); repo.edit(PAGE, '<p>three</p>', '<p>three, by main</p>');
  repo.commit('main changes the page'); repo.git('branch', 'unmoved'); repo.movePageHere();
}

test('one run carries every commit of a rebase, to the files the lane would have had if the page had moved after it', t => {
  const repo = fixture(t), { git, tryGit, put, edit, build, commit, carry } = repo;
  git('switch', '-q', 'lane');
  edit(PAGE, 'const b3 = 3;', 'const b3 = "lane";\nconst extra = await import(\'./src/extra.mjs\');'); commit('the module');
  edit(PAGE, '<p>one</p>', '<p>one, by the lane</p>'); commit('the page alone');
  put('notes.txt', 'first\nsecond, by the lane\nthird\n'); commit('neither');
  edit(PAGE, 'const c9 = 9;\n', ''); edit(PAGE, 'const b3 = "lane";', 'const b3 = "lane, twice";'); edit(PAGE, 'value="base"', 'value="lane"'); put(RUNTIME, 'globalThis.worker = 2;\n'); build(); commit('the module, the page and the worker');
  edit(PAGE, 'const b7 = 7;', 'const b7 = "last";'); commit('the module again');
  git('branch', 'control');
  git('switch', '-q', 'main'); moveMain(repo);
  git('switch', '-q', 'control'); git('rebase', '-q', 'unmoved'); const wanted = repo.wanted(), others = git('ls-tree', '-r', 'HEAD', '--', 'notes.txt', BUNDLE, RUNTIME);
  git('switch', '-q', 'lane');
  assert.notEqual(tryGit('rebase', 'main'), 0);
  const run = carry();
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.deepEqual(repo.files(), wanted);
  assert.equal(git('ls-tree', '-r', 'HEAD', '--', 'notes.txt', BUNDLE, RUNTIME), others);
  assert.equal(git('log', '--format=%s', 'main..'), 'the module again\nthe module, the page and the worker\nneither\nthe page alone\nthe module');
  assert.equal(git('status', '--porcelain'), '?? node_modules');
  assert.equal(git('branch', '--show-current'), 'lane');
  assert.equal(run.stdout.match(/^page change carried across: [0-9a-f]+ .*: \d+ in legacy-page-remainder\.mjs, \d+ in index\.html$/gm).length, 3, run.stdout);
  assert.match(run.stdout, /stopped 3 times, 0 of them for you; the rebase is finished at [0-9a-f]{40}/);
  // Nothing is left for a second run.
  const again = carry();
  assert.equal(again.status, 1); assert.match(again.stderr, /no merge or rebase is in progress/i);
});

test('a conflict the lane had with main before the move stops the run in the file its text is in; resolved and staged, the same command goes on', t => {
  const repo = fixture(t), { git, tryGit, text, put, edit, commit, carry } = repo;
  git('switch', '-q', 'lane');
  edit(PAGE, 'const b5 = 5;', 'const b5 = "lane";'); commit('first');
  edit(PAGE, 'const a0 = 0;', 'const a0 = "lane";'); edit(PAGE, 'const c4 = 4;', 'const c4 = "lane";'); commit('collides');
  edit(PAGE, 'const c8 = 8;', 'const c8 = "lane";'); commit('last');
  git('switch', '-q', 'main'); moveMain(repo); git('switch', '-q', 'lane');
  assert.notEqual(tryGit('rebase', 'main'), 0);
  const stopped = carry();
  assert.equal(stopped.status, 1, stopped.stdout);
  assert.match(stopped.stderr, /conflicts to resolve by hand: 0 in index\.html, 1 in legacy-page-remainder\.mjs\nResolve and git add:\n {2}legacy-page-remainder\.mjs\nThen run [^\n]* --continue\n/);
  assert.doesNotMatch(stopped.stdout, /carried across: [0-9a-f]+ collides/);
  // Git itself lists the file, so staging index.html alone cannot finish the commit.
  assert.equal(git('diff', '--name-only', '--diff-filter=U'), MODULE);
  assert.match(text(MODULE), /<<<<<<< [^\n]*\nconst a0 = "main";\n[^]*=======\nconst a0 = "lane";\n>>>>>>> /);
  assert.match(text(MODULE), /const c4 = "lane";/);
  // As wide as Git makes it: the lane's other edit beside the conflict is not pulled in, and what Git records is what the file shows.
  assert.equal(text(MODULE).match(/^<{7} /gm).length, 1);
  const recorded = [1, 2, 3].map(stage => git('show', `:${stage}:${MODULE}`));
  assert.ok(recorded[0].includes('const a0 = 0;') && recorded[1].includes('const a0 = "main";') && recorded[2].includes('const a0 = "lane";'));
  // Run again before resolving, and after staging the file with its markers in it.
  assert.equal(carry().status, 1);
  git('add', MODULE);
  const marked = carry(); assert.equal(marked.status, 1); assert.match(marked.stderr, /conflict markers/);
  put(MODULE, text(MODULE).replace(/<<<<<<< [^]*?>>>>>>> [^\n]*\n/, 'const a0 = "both";\n')); git('add', MODULE);
  const run = carry();
  assert.equal(run.status, 0, run.stderr + run.stdout);
  for (const line of ['const a0 = "both";', 'const b5 = "lane";', 'const c4 = "lane";', 'const c8 = "lane";']) assert.ok(text(MODULE).includes(line), line);
  assert.match(run.stdout, /stopped 3 times, 1 of them for you; the rebase is finished/);
  assert.equal(git('log', '--format=%s', 'main..'), 'last\ncollides\nfirst');
  assert.equal(git('status', '--porcelain'), '?? node_modules');
});

test('a stop whose conflict is put back as Git made it is carried again, not handed to the author', t => {
  const repo = fixture(t), { git, tryGit, text, edit, commit, carry } = repo;
  git('switch', '-q', 'lane');
  edit(PAGE, 'const a0 = 0;', 'const a0 = "lane";'); edit(PAGE, 'const c4 = 4;', 'const c4 = "lane";'); commit('collides');
  git('switch', '-q', 'main'); moveMain(repo); git('switch', '-q', 'lane');
  assert.notEqual(tryGit('rebase', 'main'), 0);
  const first = carry(), carried = text(MODULE);
  assert.equal(first.status, 1);
  // The author made a mess of it and starts this commit over.
  repo.put(MODULE, 'a mess\n'); git('checkout', 'HEAD', '--', MODULE); git('checkout', '-m', '--', PAGE);
  assert.equal(git('diff', '--name-only', '--diff-filter=U'), PAGE);
  const second = carry();
  assert.equal(second.status, 1); assert.match(second.stderr, /by hand: 0 in index\.html, 1 in legacy-page-remainder\.mjs\n/);
  assert.equal(text(MODULE), carried);
  assert.equal(git('diff', '--name-only', '--diff-filter=U'), MODULE);
});

test('a conflict in the page\'s own markup is left in index.html with the module carried, and is asked for until it is resolved', t => {
  const repo = fixture(t), { git, tryGit, text, put, edit, commit, carry } = repo;
  git('switch', '-q', 'lane');
  edit(PAGE, '<p>three</p>', '<p>three, by the lane</p>'); edit(PAGE, 'const c4 = 4;', 'const c4 = "lane";'); commit('markup and module');
  git('switch', '-q', 'main'); moveMain(repo); git('switch', '-q', 'lane');
  assert.notEqual(tryGit('rebase', 'main'), 0);
  for (const run of [carry(), carry()]) {
    assert.equal(run.status, 1); assert.match(run.stderr, /by hand: 1 in index\.html, 0 in legacy-page-remainder\.mjs\nResolve and git add:\n {2}index\.html\n/);
    assert.equal(git('diff', '--name-only', '--diff-filter=U'), PAGE);
    assert.match(text(PAGE), /<<<<<<< [^\n]*\n<p>three, by main<\/p>\n[^]*=======\n<p>three, by the lane<\/p>\n>>>>>>> /);
    assert.equal(text(PAGE).includes('const '), false); assert.ok(text(MODULE).includes('const c4 = "lane";'));
  }
  put(PAGE, text(PAGE).replace(/<<<<<<< [^]*?>>>>>>> [^\n]*\n/, '<p>three, by both</p>\n')); git('add', PAGE);
  const run = carry();
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.ok(text(PAGE).includes('<p>three, by both</p>') && text(MODULE).includes('const c4 = "lane";'));
  assert.equal(git('status', '--porcelain'), '?? node_modules');
});

test('another file in conflict at the same commit stays with the author; the page change is already carried and is not carried twice', t => {
  const repo = fixture(t), { git, tryGit, text, put, edit, commit, carry } = repo;
  git('switch', '-q', 'lane');
  edit(PAGE, 'const b5 = 5;', 'const b5 = "lane";'); put('notes.txt', 'first\nlane\nthird\n'); commit('both');
  git('switch', '-q', 'main'); put('notes.txt', 'first\nmain\nthird\n'); moveMain(repo); git('switch', '-q', 'lane');
  assert.notEqual(tryGit('rebase', 'main'), 0);
  const stopped = carry();
  assert.equal(stopped.status, 1); assert.match(stopped.stdout, /^page change carried across: /m); assert.match(stopped.stderr, /Resolve and git add:\n {2}notes\.txt\n/); assert.doesNotMatch(stopped.stderr, /index\.html/);
  assert.equal(git('diff', '--name-only', '--diff-filter=U'), 'notes.txt');
  // The author may go on working in the module while it is open.
  edit(MODULE, 'const b6 = 6;', 'const b6 = "by hand";'); put('notes.txt', 'first\nboth\nthird\n'); git('add', MODULE, 'notes.txt');
  const run = carry();
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.ok(text(MODULE).includes('const b5 = "lane";') && text(MODULE).includes('const b6 = "by hand";'));
  assert.equal(text('notes.txt'), 'first\nboth\nthird\n');
});

test('a commit whose worker does not build is no obstacle on the way; at the end the worker is built, or the run says it cannot be', t => {
  const repo = fixture(t), { git, tryGit, text, put, edit, commit, carry } = repo;
  git('switch', '-q', 'lane');
  edit(PAGE, 'const b5 = 5;', 'const b5 = "lane";'); edit(PAGE, 'value="base"', 'value="lane"'); put(RUNTIME, "import './not-written-yet.mjs';\nglobalThis.worker = 2;\n"); commit('half done');
  git('branch', 'half');
  put('src/not-written-yet.mjs', ''); edit(PAGE, 'const c5 = 5;', 'const c5 = "lane";'); commit('whole');
  git('switch', '-q', 'main'); moveMain(repo); git('switch', '-q', 'lane');
  assert.notEqual(tryGit('rebase', 'main'), 0);
  const run = carry();
  assert.equal(run.status, 0, run.stderr + run.stdout);
  // The lane never rebuilt its worker: the refresh is a commit of its own, as the worker helper makes it.
  assert.equal(git('log', '--format=%s', 'main..'), 'Refresh the scene worker from the rebased sources\nwhole\nhalf done');
  assert.match(text(BUNDLE), /lane/); assert.equal(git('status', '--porcelain'), '?? node_modules');
  git('switch', '-q', 'half');
  assert.notEqual(tryGit('rebase', 'main'), 0);
  const unbuilt = carry();
  assert.equal(unbuilt.status, 1); assert.match(unbuilt.stderr, /the rebase is finished at [0-9a-f]{40}[^]*worker[^]*not-written-yet/);
  assert.ok(text(MODULE).includes('const b5 = "lane";')); assert.equal(git('log', '--format=%s', 'main..'), 'half done'); assert.equal(git('status', '--porcelain'), '?? node_modules');
});

test('a stopped merge is carried and staged, and left for its author to commit', t => {
  const repo = fixture(t), { git, tryGit, edit, commit, carry } = repo;
  git('switch', '-q', 'lane');
  edit(PAGE, 'const b5 = 5;', 'const b5 = "lane";'); edit(PAGE, '<p>one</p>', '<p>one, by the lane</p>'); commit('lane');
  git('switch', '-q', 'main'); moveMain(repo);
  git('switch', '-qc', 'control', 'lane'); git('merge', '-q', '--no-edit', 'unmoved'); const wanted = repo.wanted();
  git('switch', '-q', 'lane');
  assert.notEqual(tryGit('merge', 'main'), 0);
  const run = carry();
  assert.equal(run.status, 0, run.stderr + run.stdout); assert.match(run.stdout, /git commit/);
  assert.equal(git('diff', '--name-only', '--diff-filter=U'), ''); assert.notEqual(git('rev-parse', 'MERGE_HEAD'), '');
  git('commit', '-qm', 'merged');
  assert.deepEqual(repo.files(), wanted);
  assert.equal(git('status', '--porcelain'), '?? node_modules');
});

test('a lane that has crossed takes in one that has not, and a merge with two merge-bases is carried as Git merges it', t => {
  const repo = fixture(t), { git, tryGit, text, edit, commit, carry } = repo;
  git('switch', '-q', 'lane'); edit(PAGE, 'const b5 = 5;', 'const b5 = "lane";'); commit('lane');
  git('switch', '-qc', 'other', 'main'); edit(PAGE, 'const c5 = 5;', 'const c5 = "other";'); commit('other');
  // Each takes the other's first commit, then goes on: two merge-bases.
  git('branch', 'other-first'); git('switch', '-q', 'lane'); git('branch', 'lane-first'); git('merge', '-q', '--no-edit', 'other-first');
  git('switch', '-q', 'other'); git('merge', '-q', '--no-edit', 'lane-first'); edit(PAGE, 'const c9 = 9;', 'const c9 = "other";');
  // It also takes both first edits back. Merged from either merge-base alone, one of them would return.
  edit(PAGE, 'const b5 = "lane";', 'const b5 = 5;'); edit(PAGE, 'const c5 = "other";', 'const c5 = 5;'); commit('other goes on');
  git('switch', '-q', 'lane'); repo.movePageHere(); edit(MODULE, 'const a3 = 3;', 'const a3 = "lane, moved";'); commit('lane goes on');
  assert.equal(git('merge-base', '--all', 'lane', 'other').split('\n').length, 2);
  assert.notEqual(tryGit('merge', 'other'), 0);
  const run = carry();
  assert.equal(run.status, 0, run.stderr + run.stdout);
  for (const line of ['const b5 = 5;', 'const c5 = 5;', 'const c9 = "other";', 'const a3 = "lane, moved";']) assert.ok(text(MODULE).includes(line), line);
  assert.equal(text(PAGE).includes('const '), false);
});

test('a page resolved by hand without the lane\'s change to the module is refused, and is carried once the conflict is put back', t => {
  const repo = fixture(t), { git, tryGit, text, edit, commit, carry } = repo;
  git('switch', '-q', 'lane'); edit(PAGE, 'const b5 = 5;', 'const b5 = "lane";'); commit('lane');
  git('switch', '-q', 'main'); moveMain(repo); git('switch', '-q', 'lane');
  assert.notEqual(tryGit('rebase', 'main'), 0);
  git('checkout', '--ours', '--', PAGE); git('add', PAGE);
  const before = repo.tree(), head = git('rev-parse', 'HEAD');
  const refused = carry();
  assert.equal(refused.status, 1); assert.match(refused.stderr, /git checkout -m -- index\.html/);
  assert.equal(repo.tree(), before); assert.equal(git('rev-parse', 'HEAD'), head);
  git('checkout', '-m', '--', PAGE);
  const run = carry();
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.ok(text(MODULE).includes('const b5 = "lane";'));
});

test('a change that cannot be carried is refused by name, with the conflict left as Git left it', t => {
  const repo = fixture(t), { git, tryGit, edit, commit, carry } = repo;
  git('switch', '-q', 'lane'); edit(PAGE, '</script>\n</template>\n', '</script>\n<p>between</p>\n</template>\n'); edit(PAGE, 'const b5 = 5;', 'const b5 = "lane";'); commit('into the template');
  git('switch', '-q', 'main'); moveMain(repo); git('switch', '-q', 'lane');
  assert.notEqual(tryGit('rebase', 'main'), 0);
  const before = repo.tree();
  const refused = carry();
  assert.equal(refused.status, 1); assert.match(refused.stderr, /^page change not carried: [0-9a-f]+ into the template \(wrapper-edited\): /);
  assert.equal(repo.tree(), before); assert.equal(git('diff', '--name-only', '--diff-filter=U'), PAGE);
});

test('with nothing in progress, on a main that has not moved, or with bad arguments it says so and changes nothing', t => {
  const repo = fixture(t), { git, tryGit, edit, commit, carry } = repo;
  const idle = carry(); assert.equal(idle.status, 1); assert.match(idle.stderr, /no merge or rebase is in progress/i);
  git('switch', '-q', 'lane'); edit(PAGE, 'const a0 = 0;', 'const a0 = "lane";'); commit('lane');
  git('switch', '-q', 'main'); edit(PAGE, 'const a0 = 0;', 'const a0 = "main";'); commit('main'); git('switch', '-q', 'lane');
  assert.notEqual(tryGit('rebase', 'main'), 0);
  const before = repo.tree(), ordinary = carry();
  assert.equal(ordinary.status, 1); assert.match(ordinary.stderr, /index\.html/); assert.equal(repo.tree(), before);
  for (const args of [['--rebase'], ['--rebase', 'main', '--continue'], ['--merge', 'main', '--rebase', 'main'], ['--continue', 'main']]) {
    const mixed = carry(...args); assert.equal(mixed.status, 2, args.join(' ')); assert.match(mixed.stderr, /usage: /);
  }
  const wrong = carry('--no-such-flag'); assert.equal(wrong.status, 2); assert.match(wrong.stderr, /usage: node tools\/page-module-carry\.mjs /);
  const unnamed = spawnSync(process.execPath, [join(project, 'tools/page-module-carry.mjs')], { cwd: repo.root, encoding: 'utf8' });
  assert.equal(unnamed.status, 2);
  const noMode = spawnSync(process.execPath, [join(project, 'tools/page-module-carry.mjs'), '--repo-root', repo.root], { encoding: 'utf8' });
  assert.equal(noMode.status, 2); assert.equal(repo.tree(), before);
});

// A lane whose commits change the page, the module and the worker's sources, and a main that changed each of them too.
function pageAndWorker(t) {
  const repo = fixture(t), { git, put, edit, build, commit } = repo;
  git('switch', '-q', 'lane');
  put(RUNTIME, 'globalThis.worker = 1;\nglobalThis.lane = 1;\n'); build(); commit('the worker');
  edit(PAGE, 'const b3 = 3;', 'const b3 = "lane";'); edit(PAGE, 'value="base"', 'value="lane"'); build(); commit('the page and the worker');
  put(RUNTIME, 'globalThis.worker = 1;\nglobalThis.lane = 2;\n'); build(); commit('the worker again');
  edit(PAGE, 'const c3 = 3;', 'const c3 = "lane";'); commit('the module');
  git('branch', 'control');
  git('switch', '-q', 'main'); put('src/scene-worker-fire-resources.mjs', 'globalThis.main = 1;\n'); build(); commit('main changes the worker'); moveMain(repo);
  git('switch', '-q', 'control'); assert.equal(repo.integrate('--rebase', 'unmoved').status, 0);
  const wanted = repo.wanted(), others = git('ls-tree', '-r', 'HEAD', '--', BUNDLE, RUNTIME);
  assert.match(repo.text(BUNDLE), /lane=2;[^]*main=1;/);
  git('switch', '-q', 'lane');
  return { ...repo, arrived() {
    assert.deepEqual(repo.files(), wanted); assert.equal(git('ls-tree', '-r', 'HEAD', '--', BUNDLE, RUNTIME), others);
    assert.equal(git('log', '--format=%s', 'main..'), 'the module\nthe worker again\nthe page and the worker\nthe worker');
    assert.equal(git('status', '--porcelain'), '?? node_modules'); assert.equal(git('branch', '--show-current'), 'lane');
  } };
}

test('--rebase starts the rebase itself and takes a lane that changes the page and the worker to its end', t => {
  const repo = pageAndWorker(t);
  const run = repo.carry('--rebase', 'main');
  assert.equal(run.status, 0, run.stderr + run.stdout);
  assert.match(run.stdout, /the rebase is finished at [0-9a-f]{40}/); assert.doesNotMatch(run.stdout + run.stderr, /Stage the resolved source files/);
  repo.arrived();
  // Nothing to replay, and nothing in conflict.
  const again = repo.carry('--rebase', 'main'); assert.equal(again.status, 0, again.stderr); repo.arrived();
});

test('the worker helper and this command finish each other\'s rebase, and neither undoes the other', t => {
  const repo = pageAndWorker(t), { git, carry, integrate } = repo;
  // Started by the worker helper, which stops on the page; finished by this command.
  git('branch', 'second');
  const helper = integrate('--rebase', 'main');
  assert.equal(helper.status, 1); assert.match(helper.stderr, /index\.html/); assert.equal(git('diff', '--name-only', '--diff-filter=U').split('\n').includes(PAGE), true);
  const run = carry(); assert.equal(run.status, 0, run.stderr + run.stdout); repo.arrived();
  // Started by this command and stopped for its author; the author goes on with the helper, which reaches the next page change and stops there again.
  git('switch', '-q', 'second'); git('branch', '-D', 'lane'); git('branch', '-m', 'lane');
  repo.edit(PAGE, 'const a0 = 0;', 'const a0 = "lane";'); repo.commit('collides'); repo.edit(PAGE, 'const c8 = 8;', 'const c8 = "lane";'); repo.put(RUNTIME, 'globalThis.worker = 1;\nglobalThis.lane = 3;\n'); repo.build(); repo.commit('after it');
  const stopped = carry('--rebase', 'main'); assert.equal(stopped.status, 1, stopped.stdout + stopped.stderr); assert.match(stopped.stderr, /collides/);
  repo.put(MODULE, repo.text(MODULE).replace(/<<<<<<< [^]*?>>>>>>> [^\n]*\n/, 'const a0 = "both";\n')); git('add', MODULE);
  const onward = integrate('--continue'); assert.equal(onward.status, 1); assert.match(onward.stderr, /index\.html/);
  const last = carry(); assert.equal(last.status, 0, last.stderr + last.stdout);
  for (const line of ['const a0 = "both";', 'const b3 = "lane";', 'const c3 = "lane";', 'const c8 = "lane";']) assert.ok(repo.text(MODULE).includes(line), line);
  assert.match(repo.text(BUNDLE), /lane=3;/); assert.match(repo.text(BUNDLE), /main=1;/);
  assert.equal(integrate('--stage').status, 0); assert.equal(git('status', '--porcelain'), '?? node_modules');
});

test('--merge starts the merge itself and leaves it staged, also where nothing is in conflict; a second one has nothing to do', t => {
  const repo = fixture(t), { git, put, edit, commit, carry } = repo;
  git('switch', '-q', 'lane'); edit(PAGE, 'const b5 = 5;', 'const b5 = "lane";'); commit('lane');
  git('switch', '-qc', 'quiet', 'lane~1'); put('notes.txt', 'first\nsecond, by the lane\nthird\n'); commit('quiet');
  git('switch', '-q', 'main'); moveMain(repo);
  git('switch', '-qc', 'control', 'lane'); git('merge', '-q', '--no-edit', 'unmoved'); const wanted = repo.wanted();
  git('switch', '-q', 'lane');
  const run = carry('--merge', 'main');
  assert.equal(run.status, 0, run.stderr + run.stdout); assert.match(run.stdout, /^page change carried across: /m); assert.match(run.stdout, /git commit/);
  git('commit', '-q', '--no-edit'); assert.deepEqual(repo.files(), wanted); assert.equal(git('rev-list', '--count', '--merges', 'main..'), '1');
  const again = carry('--merge', 'main'); assert.equal(again.status, 0, again.stderr); assert.match(again.stdout, /already has main/); assert.equal(git('status', '--porcelain'), '?? node_modules');
  git('switch', '-q', 'quiet');
  const clean = carry('--merge', 'main'); assert.equal(clean.status, 0, clean.stderr + clean.stdout); assert.match(clean.stdout, /no page change to carry/);
  assert.equal(git('rev-parse', 'MERGE_HEAD'), git('rev-parse', 'main'));
});

test('a start that is not safe is refused before anything changes', t => {
  const repo = fixture(t), { git, put, edit, commit, carry } = repo;
  git('switch', '-q', 'lane'); edit(PAGE, 'const b5 = 5;', 'const b5 = "lane";'); commit('lane');
  git('switch', '-qc', 'merged', 'lane'); git('switch', '-qc', 'side', 'lane~1'); put('notes.txt', 'side\n'); commit('side'); git('switch', '-q', 'merged'); git('merge', '-q', '--no-edit', 'side');
  git('switch', '-q', 'main'); moveMain(repo);
  const refused = (branch, args, message, prepare = () => {}) => {
    git('switch', '-q', branch); prepare();
    const state = () => [git('rev-parse', 'HEAD'), git('status', '--porcelain'), repo.tree(), existsSync(join(repo.root, '.git/rebase-merge')), existsSync(join(repo.root, '.git/MERGE_HEAD'))].join('\n'), before = state();
    const run = carry(...args); assert.equal(run.status, 1, run.stdout); assert.match(run.stderr, message); assert.equal(state(), before);
  };
  for (const how of ['--rebase', '--merge']) {
    refused('main', [how, 'lane'], /feature branch/);
    refused('lane', [how, 'no-such-branch'], /no-such-branch/);
    refused('lane', [how, 'main'], /uncommitted changes/, () => put('notes.txt', 'not committed\n'));
    git('checkout', '--', 'notes.txt');
    // A file of the author's own that main tracks.
    refused('lane', [how, 'main'], new RegExp(MODULE.replace('.', '\\.')), () => put(MODULE, 'mine\n'));
    assert.equal(repo.text(MODULE), 'mine\n'); rmSync(join(repo.root, MODULE));
  }
  refused('merged', ['--rebase', 'main'], /contains merges[^]*--merge main/);
  // One is already in progress.
  git('switch', '-q', 'lane'); assert.notEqual(repo.tryGit('rebase', 'main'), 0);
  for (const how of ['--rebase', '--merge']) { const busy = carry(how, 'main'); assert.equal(busy.status, 1); assert.match(busy.stderr, /already in progress[^]*--continue/); }
});
