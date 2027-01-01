#!/usr/bin/env node
// Carries a branch's page changes across the page-module move while the branch
// takes main, through a whole rebase or a merge:
//
//   node tools/page-module-carry.mjs --repo-root "$PWD" --rebase origin/main
//   node tools/page-module-carry.mjs --repo-root "$PWD" --merge origin/main
//   node tools/page-module-carry.mjs --repo-root "$PWD" --continue
//
// --continue goes on with a merge or rebase that has stopped, whoever started
// it. A branch cut before the move has this file only once it has stopped
// there, so its own checkout starts with git and goes on with --continue;
// another checkout's copy can start it.
//
// In a rebase it carries the stopped commit's page change to index.html and
// legacy-page-remainder.mjs, continues, and does the same at every later
// commit that stops there, to the end. In a merge it carries the change and
// leaves the merge staged for its author to commit. The generated scene worker
// is left to tools/integrate-scene-worker.mjs, which this runs where the worker
// is in conflict and once at the end.
//
// It stops when a file needs its author: a conflict the branch would have had
// with main without the move, marked in the file its text is in and listed by
// git status. Resolve it, git add it, and go on with --continue.
//
// Exit 0 when the rebase is finished or the merge is staged, 1 when it stopped
// for the author or refused (and changed nothing it refused), 2 for a usage
// error, 3 when it failed. What it did is in page-module-carry.json in the
// checkout's Git directory: every stop with its files, and for each carried
// change the blob of the index.html it replaced.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MODULE_PATH as MODULE, MoveRefusal, PortRefusal } from './page-module-move-core.mjs';
import { blobId, git as gitAt, mergeText, readBlob, readPageTree } from './page-module-move-git.mjs';
import { compareMoves, moveRevision, portRevision } from './page-module-port.mjs';

export const SCHEMA = 'kaminos.page-module-carry.v1';
const PAGE = 'index.html';
const COMMAND = 'node tools/page-module-carry.mjs --repo-root "$PWD" --continue';
const INTEGRATE = join(dirname(fileURLToPath(import.meta.url)), 'integrate-scene-worker.mjs');
// Generated, and resolved by the tool above.
const WORKER = ['src/scene-worker.entry.bundle.mjs', 'scene-worker.entry.bundle.mjs'];

class Stop extends Error {}

async function carry(root, start) {
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete process.env[key];
  const git = (args, options) => gitAt(root, args, options).stdout;
  const line = (...args) => git(args).trim();
  if (realpathSync(line('rev-parse', '--show-toplevel')) !== root) throw new Stop(`${root} is not the root of its checkout`);
  const gitDir = line('rev-parse', '--absolute-git-dir'), recordPath = join(gitDir, 'page-module-carry.json');
  const commitOf = rev => gitAt(root, ['rev-parse', '--verify', '-q', '--end-of-options', `${rev}^{commit}`], { accept: [0, 1] }).stdout.trim() || null;
  const unmerged = () => git(['diff', '--no-color', '--diff-filter=U', '--name-only', '-z']).split('\0').filter(Boolean);
  const forAuthor = () => unmerged().filter(path => !WORKER.includes(path));
  const staged = path => { const entry = /^(\d{6}) (\w+) 0\t/.exec(git(['ls-files', '-s', '--', path])); return entry ? entry[2] : null; };
  // Through a file: on macOS Node now and then never finishes handing a text of this size to a process's input.
  function writeBlob(text) {
    const path = join(gitDir, 'page-module-carry.text');
    try { writeFileSync(path, text); return line('hash-object', '-w', '--no-filters', '--', path); } finally { rmSync(path, { force: true }); }
  }
  const describe = commit => line('log', '-1', '--format=%h %s', commit);

  // Starts the rebase or the merge. False when there is nothing in progress afterwards.
  function begin({ how, main }) {
    if (['rebase-merge', 'rebase-apply', 'MERGE_HEAD'].some(name => existsSync(join(gitDir, name)))) throw new Stop(`A merge or rebase is already in progress in ${root}. Go on with it: ${COMMAND}`);
    const branch = line('branch', '--show-current');
    if (!branch || branch === 'main' || git(['status', '--porcelain', '--untracked-files=no'])) throw new Stop('Start on a feature branch with no uncommitted changes. Untracked files may stay.');
    const target = commitOf(main);
    if (!target) throw new Stop(`${main} is not a commit in this repository.`);
    if (how === 'rebase' && line('rev-list', '--merges', `${target}..HEAD`)) throw new Stop(`${branch} contains merges, which a rebase would flatten. Use --merge ${main} instead.`);
    const run = spawnSync('git', how === 'rebase' ? ['rebase', '--merge', '--no-autostash', '--no-update-refs', target] : ['merge', '--no-commit', '--no-ff', '--no-autostash', target],
      { cwd: root, encoding: 'utf8', maxBuffer: Infinity, env: { ...process.env, GIT_EDITOR: 'true' } });
    if (run.error) throw run.error;
    if (existsSync(join(gitDir, how === 'rebase' ? 'rebase-merge' : 'MERGE_HEAD'))) return true;
    if (run.status) throw new Stop(`Git did not start the ${how}:\n${run.stdout}${run.stderr}`.trim());
    if (how === 'rebase') finish(); else process.stdout.write(`${branch} already has ${main}\n`);
    return false;
  }

  // What is in progress, and which side still has the module in the page.
  function stopped() {
    const rebasing = existsSync(join(gitDir, 'rebase-merge')), merging = existsSync(join(gitDir, 'MERGE_HEAD'));
    if (existsSync(join(gitDir, 'rebase-apply'))) throw new Stop('This rebase uses the apply backend, which keeps no conflict to work from. Abort it and run git rebase --merge.');
    if (rebasing && merging) throw new Stop('This rebase is replaying a merge. Carry it by merging main into the branch instead.');
    if (!rebasing && !merging) throw new Stop(`No merge or rebase is in progress in ${root}. Start one with --rebase <main> or --merge <main>, or with git.`);
    const mark = statSync(join(gitDir, rebasing ? 'rebase-merge' : 'MERGE_HEAD'));
    const at = { kind: rebasing ? 'rebase' : 'merge', id: `${mark.ino}:${Math.trunc(mark.birthtimeMs)}`, across: null };
    if (rebasing) {
      at.commit = commitOf('REBASE_HEAD');
      if (!at.commit) throw new Stop('The rebase is not stopped on a commit. Continue it with git.');
      at.sides = { base: commitOf(`${at.commit}~1`), branch: at.commit, main: commitOf('HEAD'), branchStage: 3 };
    } else {
      const heads = readFileSync(join(gitDir, 'MERGE_HEAD'), 'utf8').trim().split('\n');
      if (heads.length !== 1) throw new Stop('This merge has more than two parents. Merge one branch at a time.');
      const ours = commitOf('HEAD'), theirs = heads[0];
      const base = gitAt(root, ['merge-base', '--all', ours, theirs], { accept: [0, 1] }).stdout.trim().split('\n')[0] || null;
      at.commit = theirs;
      at.sides = blobId(root, ours, MODULE) ? { base, branch: theirs, main: ours, branchStage: 3 } : { base, branch: ours, main: theirs, branchStage: 2 };
    }
    const { base, branch, main } = at.sides;
    at.across = Boolean(base) && Boolean(blobId(root, main, MODULE)) && !blobId(root, branch, MODULE) && !blobId(root, base, MODULE);
    return at;
  }

  const report = { schema: SCHEMA, root, status: 'stopped', operation: null, stops: [], carried: [] };
  const save = () => writeFileSync(recordPath, JSON.stringify(report, null, 1) + '\n');
  // Each stop and carried commit is kept with the operation it belongs to, so
  // that a later run of the same merge or rebase knows what is done.
  function resume(at) {
    const operation = `${at.kind}:${at.id}`;
    if (report.operation === operation) return;
    report.operation = operation;
    try { const was = JSON.parse(readFileSync(recordPath, 'utf8')); if (was.schema === SCHEMA && was.operation === operation) Object.assign(report, { stops: was.stops, carried: was.carried }); } catch { /* no record of this operation */ }
  }

  let esbuild = null;
  async function port(at, baseBlob) {
    try { esbuild ??= await import('esbuild'); } catch { throw new Stop(`esbuild is not installed for ${root}: link or install node_modules, then run this again`); }
    let base = readPageTree(root, at.sides.base);
    // With more than one merge-base Git merges from a page of its own making.
    if (baseBlob && baseBlob !== base.pageBlob) base = { ...base, pageBlob: baseBlob, pageText: readBlob(root, baseBlob) };
    const branch = readPageTree(root, at.sides.branch);
    const { moved, ported } = await portRevision({ repo: root, base, branch, modulePath: MODULE, esbuild });
    const own = await moveRevision({ tree: branch, modulePath: MODULE, esbuild });
    const differences = compareMoves(ported.files, own.files);
    if (differences.length) throw new PortRefusal('differs', `the ported files are not the branch's own page moved: ${JSON.stringify(differences[0])}`);
    return { moved, ported };
  }

  async function carryStop(at) {
    if (!at.across) return;
    const stages = Object.fromEntries(git(['ls-files', '-u', '-z', '--', PAGE]).split('\0').filter(Boolean).map(entry => { const [, mode, blob, stage] = /^(\d+) (\w+) ([123])\t/.exec(entry); return [stage, { mode, blob }]; }));
    // Carried already, unless the conflict Git made is back: its base is the page with the module still in it.
    const already = report.carried.find(entry => entry.commit === at.commit);
    if (already && already.base !== stages[1]?.blob) return;
    const mainModule = blobId(root, at.sides.main, MODULE);
    if (!Object.keys(stages).length) {
      // Git merged the page, or someone marked it resolved. Only the second can have left a change to the module behind.
      if (staged(MODULE) !== mainModule) return;
      const from = gitAt(root, ['rev-parse', `${at.sides.base}:${PAGE}`, `${at.sides.branch}:${PAGE}`]).stdout.trim().split('\n');
      if (from[0] === from[1]) return;
      const { ported } = await port(at, null);
      if (ported.moduleHunks) throw new Stop(`${PAGE} is marked resolved, but the ${ported.moduleHunks} changes ${describe(at.sides.branch)} makes to the page's module are not in ${MODULE}.\nPut the conflict back with git checkout -m -- ${PAGE}, and run this again.`);
      return;
    }
    if (!stages[1] || !stages[2] || !stages[3]) return;
    if (staged(MODULE) !== mainModule || line('hash-object', '--', MODULE) !== mainModule) throw new Stop(`${MODULE} has changes that are not main's. Restore it with git checkout ${at.sides.main.slice(0, 9)} -- ${MODULE}, and run this again.`);
    const { moved, ported } = await port(at, stages[1].blob);
    const mainPage = readBlob(root, stages[at.sides.branchStage === 3 ? 2 : 3].blob);
    const replaced = line('hash-object', '-w', '--', PAGE);
    const entry = { commit: at.commit, branch: at.sides.branch, base: stages[1].blob, hunks: { [MODULE]: ported.moduleHunks, [PAGE]: ported.pageHunks }, conflicts: {}, replacedPage: replaced };
    // Git's own merge compares with histogram. The same here keeps a conflict as wide as Git would make it.
    const results = [[PAGE, mainPage], [MODULE, readBlob(root, mainModule)]].map(([path, main]) => {
      const text = { base: moved.files[path], branch: ported.files[path], main };
      const [ours, theirs] = at.sides.branchStage === 3 ? ['main', 'branch'] : ['branch', 'main'];
      const merged = mergeText({ ours: text[ours], base: text.base, theirs: text[theirs], labels: [ours, 'base', theirs], algorithm: 'histogram' });
      return { path, merged, stages: [text.base, text[ours], text[theirs]] };
    });
    report.carried = [...report.carried.filter(other => other !== already), entry];
    for (const { path, merged, stages: texts } of results) {
      entry.conflicts[path] = merged.conflicts;
      writeFileSync(join(root, path), merged.text);
      if (!merged.conflicts) { git(['add', '--', path]); continue; }
      // Recorded as Git records a conflict, so that git status lists it and a commit cannot pass it by.
      git(['update-index', '--index-info'], { input: [`0 ${'0'.repeat(mainModule.length)}\t${path}`, ...texts.map((text, index) => `100644 ${writeBlob(text)} ${index + 1}\t${path}`)].join('\n') + '\n' });
    }
    save();
    if (!results.some(({ merged }) => merged.conflicts)) process.stdout.write(`page change carried across: ${describe(at.sides.branch)}: ${ported.moduleHunks} in ${MODULE}, ${ported.pageHunks} in ${PAGE}\n`);
  }

  // The worker helper builds the generated worker from what is staged, and stages it.
  function stageWorker() {
    const run = spawnSync(process.execPath, [INTEGRATE, '--repo-root', root, '--stage'], { cwd: root, encoding: 'utf8', maxBuffer: Infinity });
    if (run.error) throw run.error;
    return { status: run.status ?? 1, said: `${run.stderr}`.trim().split('\n').slice(-12).join('\n') };
  }

  // The rebase is over. Git can merge the generated worker cleanly into a wrong one, so the tip itself is checked.
  function finish() {
    const times = count => `${count} ${count === 1 ? 'time' : 'times'}`, at = line('rev-parse', 'HEAD');
    const done = `stopped ${times(report.stops.length)}, ${report.stops.filter(stop => stop.forYou).length} of them for you; the rebase is finished at`;
    report.status = 'finished'; save();
    const worker = stageWorker();
    if (worker.status) throw new Stop(`${done} ${at}, but its scene worker could not be built:\n${worker.said}\nRepair the sources and commit, then run node tools/integrate-scene-worker.mjs --repo-root "$PWD" --stage and commit what it stages.`);
    if (gitAt(root, ['diff', '--cached', '--quiet'], { accept: [0, 1] }).status) git(['commit', '-q', '-m', 'Refresh the scene worker from the rebased sources']);
    process.stdout.write(`${done} ${line('rev-parse', 'HEAD')}\n`);
  }

  if (start && !begin(start)) return;
  for (;;) {
    const at = stopped();
    resume(at);
    let stop = report.stops.find(({ commit }) => commit === at.commit);
    if (!stop && unmerged().length) { report.stops.push(stop = { commit: at.commit, files: unmerged(), forYou: null }); save(); }
    const forYou = (why, message) => { if (stop) { stop.forYou ??= why; save(); } return new Stop(message); };
    try { await carryStop(at); } catch (error) {
      if (!(error instanceof MoveRefusal || error instanceof PortRefusal)) throw error;
      throw forYou(error.code, `page change not carried: ${describe(at.sides.branch)} (${error.code}): ${error.message}\nNothing was staged, and ${PAGE} is still in conflict. Ask before resolving it by hand: that is how a page change gets lost.`);
    }
    const left = forAuthor();
    if (left.length) {
      const hunks = path => (readFileSync(join(root, path), 'utf8').match(/^<{7} /gm) ?? []).length;
      const inPage = report.carried.some(({ commit }) => commit === at.commit) && left.some(path => path === PAGE || path === MODULE);
      throw forYou(left, `Stopped at ${describe(at.sides.branch)}.\n${inPage ? `conflicts to resolve by hand: ${hunks(PAGE)} in ${PAGE}, ${hunks(MODULE)} in ${MODULE}\n` : ''}Resolve and git add:\n${left.map(path => `  ${path}`).join('\n')}\nThen run ${COMMAND}`);
    }
    const marked = [PAGE, MODULE].filter(path => staged(path) && /^(<{7}|>{7}) /m.test(readBlob(root, staged(path))));
    if (marked.length) throw new Stop(`${marked.join(' and ')} ${marked.length === 1 ? 'is' : 'are'} staged with conflict markers in the text. Resolve them, git add, and run ${COMMAND}`);
    // The worker is built where it is itself in conflict, and once at the end. A
    // commit on the way whose sources do not build yet is Git's to replay.
    if (at.kind === 'merge') {
      const worker = stageWorker(), count = report.carried.length;
      if (worker.status) throw forYou('the worker', `${worker.said}\n${count ? 'The page change is carried and staged. ' : ''}The merge is still open: repair what stopped the worker, git add it, and run ${COMMAND}`);
      report.status = 'staged'; save();
      process.stdout.write(`${count ? '' : 'no page change to carry; '}everything is staged. Finish the merge with git commit.\n`);
      return;
    }
    if (unmerged().length) {
      const worker = stageWorker();
      if (worker.status) throw forYou('the worker', `${worker.said}\nStopped at ${describe(at.commit)}. Repair what stopped the worker, git add it, and run ${COMMAND}`);
    }
    const run = spawnSync('git', ['rebase', '--continue'], { cwd: root, encoding: 'utf8', maxBuffer: Infinity, env: { ...process.env, GIT_EDITOR: 'true' } });
    if (run.error) throw run.error;
    if (existsSync(join(gitDir, 'rebase-merge'))) {
      if (!unmerged().length || commitOf('REBASE_HEAD') === at.commit) throw new Stop(`Git could not go on with the rebase:\n${run.stdout}${run.stderr}`.trim());
      continue;
    }
    if (run.status) throw new Stop(`${run.stdout}${run.stderr}`.trim());
    return finish();
  }
}

function usage(message) {
  if (message) process.stderr.write(`${message}\n`);
  process.stderr.write('usage: node tools/page-module-carry.mjs --repo-root <checkout> (--rebase <main> | --merge <main> | --continue)\n');
  process.exit(2);
}

async function main(argv) {
  let root = null;
  const modes = [];
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    if (flag === '--continue') { modes.push(null); continue; }
    if (!['--repo-root', '--rebase', '--merge'].includes(flag)) usage(`unknown argument ${flag}`);
    const value = argv[++index];
    if (!value || value.startsWith('--')) usage(`${flag} needs a value`);
    if (flag === '--repo-root') root = value; else modes.push({ how: flag.slice(2), main: value });
  }
  if (!root) usage('--repo-root is required');
  if (modes.length !== 1) usage('name one of --rebase, --merge and --continue');
  if (!existsSync(root)) usage(`${root} does not exist`);
  try {
    await carry(realpathSync(root), modes[0]);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(error instanceof Stop ? 1 : 3);
  }
}

// Compared as real paths: started through a link (/tmp is one on macOS) the two
// differ as written, and the tool would exit 0 having done nothing.
const invokedAsMain = (() => { try { return Boolean(process.argv[1]) && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1])); } catch { return false; } })();
if (invokedAsMain) await main(process.argv.slice(2));
