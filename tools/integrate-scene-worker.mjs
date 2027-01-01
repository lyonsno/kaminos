#!/usr/bin/env node
// Let Git combine the sources first. A merge driver runs too early to read them.
import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join, resolve, sep} from 'node:path';
import {parseArgs} from 'node:util';

const bundle = 'src/scene-worker.entry.bundle.mjs';
const legacy = 'scene-worker.entry.bundle.mjs';
const usage = 'node tools/integrate-scene-worker.mjs --repo-root <checkout> (--rebase <upstream> | --continue | --stage)';

function integrate(options) {
  if (!options['repo-root'] || ['rebase', 'continue', 'stage'].filter(k => options[k]).length !== 1) throw Error(usage);
  const root = realpathSync(options['repo-root']);
  const env = {...process.env};
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete env[key];
  function run(command, args, capture = false, allowFailure = false) {
    const result = spawnSync(command, args, {cwd:root, env, encoding:'utf8', maxBuffer:Infinity,
      stdio:capture ? ['ignore', 'pipe', 'inherit'] : 'inherit'});
    if (result.error) throw result.error;
    if (result.signal || (!allowFailure && result.status)) throw Error(`${command} ${args[0]} failed (${result.signal || result.status})`);
    return capture ? result.stdout.trimEnd() : result.status;
  }
  const git = (...args) => run('git', args, true);
  if (realpathSync(git('rev-parse', '--show-toplevel')) !== root) throw Error('Use the worktree root');
  const gitDir = git('rev-parse', '--absolute-git-dir');
  const report = join(gitDir, 'scene-worker-build.json');
  const conflicts = () => git('diff', '--no-color', '--diff-filter=U', '--name-only', '-z').split('\0').filter(Boolean);
  console.log('Worker integration in', root, '· build report', report);

  function stage() {
    const unresolved = conflicts();
    const sources = unresolved.filter(path => path !== bundle && path !== legacy);
    // A branch cut before the page's module left index.html conflicts there over
    // the whole module, and a resolution by hand can drop the branch's change.
    const carry = sources.includes('index.html') && existsSync(join(root, 'tools/page-module-carry.mjs'))
      ? '\nDo not resolve index.html by hand if this branch was cut before its module moved to legacy-page-remainder.mjs. Run this instead, which also finishes the rebase:\n  node tools/page-module-carry.mjs --repo-root "$PWD" --continue' : '';
    if (sources.length) throw Error('Stage the resolved source files and retry. Leave the generated worker to this command.\n' + sources.join('\n') + carry);
    // A pre-move branch may modify the deleted root file. Only retire that
    // exact conflict when the destination is the tracked src/ bundle.
    const obsolete = unresolved.includes(legacy);
    if (obsolete) {
      const entries = git('ls-files', '-u', '--', legacy).split('\n');
      const remaining = entries.find(line => / [23]\t/.test(line));
      if (entries.length !== 2 || !entries[0].includes(' 1\t') ||
          !remaining?.startsWith('100644 ' + git('hash-object', '--', legacy) + ' ')) {
        throw Error('Expected the unedited legacy worker in a modify/delete conflict');
      }
    }
    const tracked = new Set(git('ls-files', '-z').split('\0'));
    for (const file of [bundle, 'index.html', 'tools/build-scene-worker.mjs', 'tools/scene-worker-control-definitions.py']) {
      if (!tracked.has(file)) throw Error('Missing tracked input or output ' + file);
    }
    if (git('diff', '--no-color', '--name-only', '-z').split('\0').some(path => path && !unresolved.includes(path))) throw Error('Stage source repairs first. The build reads the working tree.');
    const temp = mkdtempSync(join(root, 'src', '.worker-build-'));
    try {
      const output = join(temp, 'worker.mjs');
      run(process.execPath, [join(root, 'tools/build-scene-worker.mjs'), '--repo-root', root, '--out', output, '--report', report]);
      const bytes = readFileSync(output);
      const built = JSON.parse(readFileSync(report, 'utf8'));
      if (built.status !== 'built' || built.out !== output || built.repoRoot !== root || !bytes.length ||
          built.outputSha256 !== createHash('sha256').update(bytes).digest('hex')) throw Error('Worker build report does not match output');
      // A linked package store may be outside the checkout. Every other
      // source must be reproducible from the index that will be committed.
      const packages = realpathSync(join(root, 'node_modules')) + sep;
      for (const input of built.inputs) {
        if (tracked.has(input) || input === 'worker-page-controls:page-controls' || resolve(root, input).startsWith(packages)) continue;
        throw Error('Untracked worker input ' + input);
      }
      const changed = unresolved.includes(bundle) || !bytes.equals(readFileSync(join(root, bundle)));
      if (changed) {
        renameSync(output, join(root, bundle));
        git('add', '--', bundle);
      }
      if (obsolete) git('rm', '--', legacy);
      return changed;
    } finally {
      rmSync(temp, {recursive:true, force:true});
    }
  }

  if (options.stage) return stage();
  let status;
  if (options.rebase) {
    const branch = git('branch', '--show-current');
    // A worktree that shares an install has an untracked node_modules link.
    // Only changes to tracked files stand in a rebase's way.
    if (!branch || branch === 'main' || git('status', '--porcelain', '--untracked-files=no')) throw Error('Start on a feature branch with no uncommitted changes. Untracked files may stay.');
    const upstream = git('rev-parse', '--verify', '--end-of-options', options.rebase + '^{commit}');
    if (git('rev-list', '--merges', upstream + '..HEAD')) throw Error('This branch contains merges. Preserve the stack with git merge --no-commit and --stage.');
    status = run('git', ['rebase', '--merge', '--no-autostash', '--no-update-refs', upstream], false, true);
    if (status && !existsSync(join(gitDir, 'rebase-merge'))) {
      // Git refuses to begin rather than overwrite an untracked file. Name
      // the ones the upstream tracks; any other reason is in Git's own words.
      const incoming = new Set(git('ls-tree', '-r', '--name-only', '-z', upstream).split('\0'));
      const blocking = git('ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(path => path && incoming.has(path));
      throw Error(blocking.length
        ? `Git did not start the rebase. Move or remove these untracked files, which ${options.rebase} tracks, and retry.\n` + blocking.join('\n')
        : 'Git did not start the rebase. Its message above says why.');
    }
    if (status && !conflicts().length) throw Error('Rebase stopped without a file conflict. Check git status.');
  } else {
    status = 1;
  }
  while (status) {
    if (!existsSync(join(gitDir, 'rebase-merge'))) throw Error('No merge-backend rebase to continue');
    const stopped = git('rev-parse', '--verify', 'REBASE_HEAD');
    stage();
    env.GIT_EDITOR = 'true';
    status = run('git', ['rebase', '--continue'], false, true);
    if (status && (!conflicts().length || git('rev-parse', '--verify', 'REBASE_HEAD') === stopped)) throw Error('Rebase could not advance. Check git status.');
  }
  // Git can merge a generated file cleanly, or replay source-only changes.
  // Check the actual tip, keeping a refresh separate from authored commits.
  if (stage()) git('commit', '--only', '-m', 'Refresh the scene worker from the rebased sources', '--', bundle);
  console.log('Rebased and rebuilt the worker at', git('rev-parse', 'HEAD'));
}

try {
  const {values} = parseArgs({options:{
    'repo-root':{type:'string'}, rebase:{type:'string'}, continue:{type:'boolean'}, stage:{type:'boolean'}, help:{type:'boolean'}
  }});
  if (values.help) console.log(usage);
  else integrate(values);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
