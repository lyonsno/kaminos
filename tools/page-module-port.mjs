#!/usr/bin/env node
// Carries one branch's change to index.html across the page-module move. It
// reads the page at the branch's base and at the branch, moves the base, and
// re-expresses the branch's diff against the moved files: hunks inside the
// module go to the module file with their import specifiers rewritten, the
// rest go to the page. It never moves the branch's own page to get its answer.
//
//   node tools/page-module-port.mjs --base <rev> --branch <rev> --out <dir>
//        [--repo <checkout>] [--module-path <path>] [--diff-algorithm myers] [--check]
//
// --out    receives the ported index.html and module file, the moved base
//          beside them under moved-base/, and port-report.json.
// --check  also moves the branch's own tree and compares: the ported files
//          must be byte-identical to it.
//
// Exit 0 when the change was carried (and, with --check, matches), 1 when it
// was refused or differs, 2 for a usage error. A lane taking main runs
// tools/page-module-carry.mjs, which uses this at each stop. To apply the
// result by hand to a checkout already on the moved layout, three-way merge
// each ported file with moved-base/ as the base (git merge-file <checkout file>
// <moved-base file> <ported file>).

import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MODULE_PATH, MoveRefusal, PortRefusal, firstDifference, movePage, parseZeroContextDiff, portPageChange, verifyRewrite } from './page-module-move-core.mjs';
import { readPageTree, zeroContextDiff } from './page-module-move-git.mjs';

export const SCHEMA = 'kaminos.page-module-port.v1';

export async function moveRevision({ tree, modulePath, esbuild }) {
  const moved = movePage({ pageText: tree.pageText, loaderPath: tree.loaderPath, loaderText: tree.loaderText, modulePath });
  moved.rewrite = await verifyRewrite({ bodyLines: moved.bodyLines, modulePath, esbuild });
  return moved;
}

// Ports the change from `base` to `branch` (two readPageTree results).
export async function portRevision({ repo, base, branch, modulePath = DEFAULT_MODULE_PATH, algorithm = 'myers', esbuild, movedBase = null }) {
  const moved = movedBase ?? await moveRevision({ tree: base, modulePath, esbuild });
  const hunks = parseZeroContextDiff(zeroContextDiff(repo, base.pageBlob, branch.pageBlob, algorithm));
  const ported = portPageChange({ basePageText: base.pageText, hunks, moved });
  return { moved, hunks, ported };
}

// The files that must match between a ported change and the branch's own move.
export function compareMoves(ported, own) {
  const paths = [...new Set([...Object.keys(ported), ...Object.keys(own)])].sort();
  const differences = [];
  for (const path of paths) {
    if (ported[path] === own[path]) continue;
    differences.push({ path, ...(ported[path] === undefined || own[path] === undefined ? { missing: ported[path] === undefined ? 'ported' : 'own move' } : firstDifference(ported[path], own[path])) });
  }
  return differences;
}

function usage(message) {
  if (message) process.stderr.write(`${message}\n`);
  process.stderr.write('usage: node tools/page-module-port.mjs --base <rev> --branch <rev> --out <dir> [--repo <checkout>] [--module-path <path>] [--diff-algorithm <name>] [--check]\n');
  process.exit(2);
}

async function main(argv) {
  const options = { repo: '.', base: null, branch: null, out: null, modulePath: DEFAULT_MODULE_PATH, algorithm: 'myers', check: false };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index], value = argv[index + 1];
    const take = name => { if (value === undefined) usage(`${flag} needs a value`); options[name] = value; index++; };
    if (flag === '--repo') take('repo');
    else if (flag === '--base') take('base');
    else if (flag === '--branch') take('branch');
    else if (flag === '--out') take('out');
    else if (flag === '--module-path') take('modulePath');
    else if (flag === '--diff-algorithm') take('algorithm');
    else if (flag === '--check') options.check = true;
    else usage(`unknown argument ${flag}`);
  }
  if (!options.base || !options.branch || !options.out) usage('--base, --branch and --out are required');
  const repo = resolve(options.repo), out = resolve(options.out);
  const report = { schema: SCHEMA, repo, modulePath: options.modulePath, diffAlgorithm: options.algorithm, status: 'refused', phase: 'read' };
  const save = () => { mkdirSync(out, { recursive: true }); writeFileSync(join(out, 'port-report.json'), JSON.stringify(report, null, 1) + '\n'); };
  const write = (folder, files) => { for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(folder, path)), { recursive: true }); writeFileSync(join(folder, path), text); } };
  try {
    const esbuild = await import('esbuild');
    const base = readPageTree(repo, options.base), branch = readPageTree(repo, options.branch);
    Object.assign(report, { base: { rev: base.rev, commit: base.commit, pageBlob: base.pageBlob }, branch: { rev: branch.rev, commit: branch.commit, pageBlob: branch.pageBlob } });
    report.phase = 'port';
    const { moved, hunks, ported } = await portRevision({ repo, base, branch, modulePath: options.modulePath, algorithm: options.algorithm, esbuild });
    Object.assign(report, { layout: moved.layout, hunks: hunks.length, pageHunks: ported.pageHunks, moduleHunks: ported.moduleHunks });
    report.phase = 'write';
    write(join(out, 'moved-base'), moved.files);
    write(out, { 'index.html': ported.files['index.html'], [options.modulePath]: ported.files[options.modulePath] });
    report.status = 'ported';
    if (options.check) {
      report.phase = 'check';
      const own = await moveRevision({ tree: branch, modulePath: options.modulePath, esbuild });
      report.differences = compareMoves(ported.files, own.files);
      report.status = report.differences.length ? 'differs' : 'identical';
    }
    report.phase = 'done'; save();
    process.stdout.write(`${report.status}: ${hunks.length} hunks (${ported.moduleHunks} to ${options.modulePath}, ${ported.pageHunks} to index.html) written to ${out}\n`);
    if (report.status === 'differs') { process.stderr.write(`ported files differ from the branch's own move: ${JSON.stringify(report.differences[0])}\n`); process.exit(1); }
  } catch (error) {
    report.refusal = { code: error.code ?? 'error', message: error.message }; save();
    process.stderr.write(`not ported (${report.refusal.code}, during ${report.phase}): ${error.message}\n`);
    process.exit(error instanceof MoveRefusal || error instanceof PortRefusal ? 1 : 3);
  }
}

// Compared as real paths: started through a link (/tmp is one on macOS) the two
// differ as written, and the tool would exit 0 having done nothing.
const invokedAsMain = (() => { try { return Boolean(process.argv[1]) && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1])); } catch { return false; } })();
if (invokedAsMain) await main(process.argv.slice(2));
