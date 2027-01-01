#!/usr/bin/env node
// Carries a branch's page changes across the page-module move while the branch
// takes main. Start the merge or the rebase as usual; when it stops on
// index.html, run this once:
//
//   node tools/page-module-carry.mjs --repo-root "$PWD"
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
// git status. Resolve it, git add it, and run the same command again.
//
// Exit 0 when the rebase is finished or the merge is staged, 1 when it stopped
// for the author or refused (and changed nothing it refused), 2 for a usage
// error, 3 when it failed. What it did is in page-module-carry.json in the
// checkout's Git directory, with the blob of each index.html it replaced.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MODULE_PATH as MODULE, MoveRefusal, PortRefusal } from './page-module-move-core.mjs';
import { blobId, git as gitAt, mergeText, readBlob, readPageTree } from './page-module-move-git.mjs';
import { compareMoves, moveRevision, portRevision } from './page-module-port.mjs';

export const SCHEMA = 'kaminos.page-module-carry.v1';
const PAGE = 'index.html';
const COMMAND = 'node tools/page-module-carry.mjs --repo-root "$PWD"';
const INTEGRATE = join(dirname(fileURLToPath(import.meta.url)), 'integrate-scene-worker.mjs');
// Generated, and resolved by the tool above.
const WORKER = ['src/scene-worker.entry.bundle.mjs', 'scene-worker.entry.bundle.mjs'];

class Stop extends Error {}

async function carry(root) {
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete process.env[key];
  const git = (args, options) => gitAt(root, args, options).stdout;
  const line = (...args) => git(args).trim();
  if (realpathSync(line('rev-parse', '--show-toplevel')) !== root) throw new Stop(`${root} is not the root of its checkout`);
  const gitDir = line('rev-parse', '--absolute-git-dir'), recordPath = join(gitDir, 'page-module-carry.json');
  const commitOf = rev => gitAt(root, ['rev-parse', '--verify', '-q', `${rev}^{commit}`], { accept: [0, 1] }).stdout.trim() || null;
  const unmerged = () => git(['diff', '--no-color', '--diff-filter=U', '--name-only', '-z']).split('\0').filter(Boolean);
  const forAuthor = () => unmerged().filter(path => !WORKER.includes(path));
  const staged = path => { const entry = /^(\d{6}) (\w+) 0\t/.exec(git(['ls-files', '-s', '--', path])); return entry ? entry[2] : null; };
  // Through a file: on macOS Node now and then never finishes handing a text of this size to a process's input.
  function writeBlob(text) {
    const path = join(gitDir, 'page-module-carry.text');
    try { writeFileSync(path, text); return line('hash-object', '-w', '--no-filters', '--', path); } finally { rmSync(path, { force: true }); }
  }
  const describe = commit => line('log', '-1', '--format=%h %s', commit);

  // What is in progress, and which side still has the module in the page.
  function stopped() {
    const rebasing = existsSync(join(gitDir, 'rebase-merge')), merging = existsSync(join(gitDir, 'MERGE_HEAD'));
    if (existsSync(join(gitDir, 'rebase-apply'))) throw new Stop('This rebase uses the apply backend, which keeps no conflict to work from. Abort it and run git rebase --merge.');
    if (rebasing && merging) throw new Stop('This rebase is replaying a merge. Carry it by merging main into the branch instead.');
    if (!rebasing && !merging) throw new Stop(`No merge or rebase is in progress in ${root}. Start it with git, and run this when it stops on ${PAGE}.`);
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

  const report = { schema: SCHEMA, root, status: 'stopped', operation: null, carried: [] };
  const save = () => writeFileSync(recordPath, JSON.stringify(report, null, 1) + '\n');
  // Each carried commit is kept with the operation it belongs to, so that a
  // later run of the same merge or rebase knows what is done.
  function resume(at) {
    const operation = `${at.kind}:${at.id}`;
    if (report.operation === operation) return;
    report.operation = operation;
    try { const was = JSON.parse(readFileSync(recordPath, 'utf8')); if (was.schema === SCHEMA && was.operation === operation) report.carried = was.carried; } catch { /* no record of this operation */ }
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
    process.stdout.write(`${describe(at.sides.branch)}: ${ported.moduleHunks} changes to ${MODULE}, ${ported.pageHunks} to ${PAGE}\n`);
  }

  // The worker helper builds the generated worker from what is staged, and stages it.
  function stageWorker() {
    const run = spawnSync(process.execPath, [INTEGRATE, '--repo-root', root, '--stage'], { cwd: root, encoding: 'utf8', maxBuffer: Infinity });
    if (run.error) throw run.error;
    return { status: run.status ?? 1, said: `${run.stderr}`.trim().split('\n').slice(-12).join('\n') };
  }

  for (;;) {
    const at = stopped();
    resume(at);
    try { await carryStop(at); } catch (error) {
      if (!(error instanceof MoveRefusal || error instanceof PortRefusal)) throw error;
      throw new Stop(`The page change of ${describe(at.sides.branch)} was not carried (${error.code}): ${error.message}\n${PAGE} is still in conflict. Ask before resolving it by hand: that is how a page change gets lost.`);
    }
    const left = forAuthor();
    if (left.length) throw new Stop(`Stopped at ${describe(at.sides.branch)}. Resolve and git add:\n${left.map(path => `  ${path}`).join('\n')}\nThen run the same command again: ${COMMAND}`);
    const marked = [PAGE, MODULE].filter(path => staged(path) && /^(<{7}|>{7}) /m.test(readBlob(root, staged(path))));
    if (marked.length) throw new Stop(`${marked.join(' and ')} ${marked.length === 1 ? 'is' : 'are'} staged with conflict markers in the text. Resolve them, git add, and run the same command again.`);
    // The worker is built where it is itself in conflict, and once at the end. A
    // commit on the way whose sources do not build yet is Git's to replay.
    const count = report.carried.length, done = `carried ${count} ${count === 1 ? "commit's" : "commits'"} page changes`;
    if (at.kind === 'merge') {
      const worker = stageWorker();
      if (worker.status) throw new Stop(`${worker.said}\n${count ? 'The page change is carried and staged. ' : ''}The merge is still open: repair what stopped the worker, git add it, and run the same command again.`);
      report.status = 'staged'; save();
      process.stdout.write(`${count ? 'carried the page change' : 'no page change to carry'}; everything is staged. Finish the merge with git commit.\n`);
      return;
    }
    if (unmerged().length) {
      const worker = stageWorker();
      if (worker.status) throw new Stop(`${worker.said}\nStopped at ${describe(at.commit)}. Repair what stopped the worker, git add it, and run the same command again: ${COMMAND}`);
    }
    const run = spawnSync('git', ['rebase', '--continue'], { cwd: root, encoding: 'utf8', maxBuffer: Infinity, env: { ...process.env, GIT_EDITOR: 'true' } });
    if (run.error) throw run.error;
    if (existsSync(join(gitDir, 'rebase-merge'))) {
      if (!unmerged().length || commitOf('REBASE_HEAD') === at.commit) throw new Stop(`Git could not go on with the rebase:\n${run.stdout}${run.stderr}`.trim());
      continue;
    }
    if (run.status) throw new Stop(`${run.stdout}${run.stderr}`.trim());
    report.status = 'finished'; save();
    const worker = stageWorker();
    if (worker.status) throw new Stop(`${done}; the rebase is finished at ${line('rev-parse', 'HEAD')}, but its scene worker could not be built:\n${worker.said}\nRepair the sources and commit, then run node tools/integrate-scene-worker.mjs --repo-root "$PWD" --stage and commit what it stages.`);
    if (gitAt(root, ['diff', '--cached', '--quiet'], { accept: [0, 1] }).status) git(['commit', '-q', '-m', 'Refresh the scene worker from the rebased sources']);
    process.stdout.write(`${done}; the rebase is finished at ${line('rev-parse', 'HEAD')}\n`);
    return;
  }
}

function usage(message) {
  if (message) process.stderr.write(`${message}\n`);
  process.stderr.write('usage: node tools/page-module-carry.mjs --repo-root <checkout>\n');
  process.exit(2);
}

async function main(argv) {
  let root = null;
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] !== '--repo-root') usage(`unknown argument ${argv[index]}`);
    root = argv[++index];
    if (!root) usage('--repo-root needs a value');
  }
  if (!root) usage('--repo-root is required');
  if (!existsSync(root)) usage(`${root} does not exist`);
  try {
    await carry(realpathSync(root));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(error instanceof Stop ? 1 : 3);
  }
}

// Compared as real paths: started through a link (/tmp is one on macOS) the two
// differ as written, and the tool would exit 0 having done nothing.
const invokedAsMain = (() => { try { return Boolean(process.argv[1]) && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1])); } catch { return false; } })();
if (invokedAsMain) await main(process.argv.slice(2));
