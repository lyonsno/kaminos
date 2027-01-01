// Git reads for the page-module move tools. Every failed git call throws: a
// file that could not be read is never treated as a file that is absent.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LOADER_PATHS } from './page-module-move-core.mjs';

export function git(repo, args, { accept = [0], input } = {}) {
  const run = spawnSync('git', ['-C', repo, ...args], { input, maxBuffer: 1 << 30 });
  if (run.error) throw new Error(`git ${args.join(' ')}: ${run.error.message}`);
  if (!accept.includes(run.status)) throw new Error(`git ${args.join(' ')} exited ${run.status}: ${run.stderr.toString().trim().slice(-400)}`);
  return { status: run.status, stdout: run.stdout.toString('utf8') };
}

// The blob id of a path at a revision, or null when the tree has no such file.
export function blobId(repo, rev, path) {
  const listed = git(repo, ['ls-tree', '-z', rev, '--', path]).stdout.split('\0').filter(Boolean);
  if (!listed.length) return null;
  const match = /^100\d{3} blob ([0-9a-f]{40,64})\t/.exec(listed[0]);
  if (listed.length !== 1 || !match) throw new Error(`${rev}:${path} is not one regular file`);
  return match[1];
}
export const readBlob = (repo, id) => git(repo, ['cat-file', 'blob', id]).stdout;

// The files the move reads, at a revision.
export function readPageTree(repo, rev) {
  const commit = git(repo, ['rev-parse', '--verify', `${rev}^{commit}`]).stdout.trim();
  const pageBlob = blobId(repo, commit, 'index.html');
  if (!pageBlob) throw new Error(`${rev} has no index.html`);
  const loaders = LOADER_PATHS.map(path => ({ path, blob: blobId(repo, commit, path) })).filter(entry => entry.blob);
  if (loaders.length > 1) throw new Error(`${rev} has a page loader at ${loaders.map(entry => entry.path).join(' and ')}`);
  const loader = loaders[0] || null;
  return {
    rev, commit, pageBlob, pageText: readBlob(repo, pageBlob),
    loaderPath: loader?.path ?? null, loaderBlob: loader?.blob ?? null, loaderText: loader ? readBlob(repo, loader.blob) : null,
  };
}

export const DIFF_ALGORITHMS = ['myers', 'minimal', 'patience', 'histogram'];
// A zero-context diff between two blobs, with the algorithm pinned so the
// user's git configuration cannot change the hunks.
export function zeroContextDiff(repo, fromBlob, toBlob, algorithm = 'myers') {
  if (!DIFF_ALGORITHMS.includes(algorithm)) throw new Error(`unknown diff algorithm ${algorithm}`);
  return git(repo, ['diff', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', `--diff-algorithm=${algorithm}`, fromBlob, toBlob], { accept: [0, 1] }).stdout;
}

// A three-way merge of one file's text. `conflicts` is the number of regions
// git could not merge; `text` carries its markers when there are any.
export function mergeText({ ours, base, theirs, labels = ['main', 'base', 'branch'], algorithm = null }) {
  const dir = mkdtempSync(join(tmpdir(), 'kaminos-page-move-merge-'));
  try {
    for (const [name, text] of Object.entries({ ours, base, theirs })) writeFileSync(join(dir, name), text);
    const run = spawnSync('git', ['merge-file', '-p', '--diff3', ...(algorithm ? [`--diff-algorithm=${algorithm}`] : []), ...labels.flatMap(label => ['-L', label]), join(dir, 'ours'), join(dir, 'base'), join(dir, 'theirs')], { maxBuffer: 1 << 30 });
    if (run.error) throw new Error(`git merge-file: ${run.error.message}`);
    if (run.status < 0 || run.status > 127) throw new Error(`git merge-file exited ${run.status}: ${run.stderr.toString().trim().slice(-400)}`);
    return { conflicts: run.status, text: run.stdout.toString('utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
