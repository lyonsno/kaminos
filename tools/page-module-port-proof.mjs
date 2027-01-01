#!/usr/bin/env node
// Can every in-flight change to index.html be carried across the page-module
// move mechanically? For each active unmerged branch that changes the page:
//
//   acceptance  move the branch's merge-base, port the branch's diff onto it
//               (tools/page-module-port.mjs), and compare with the move
//               applied to the branch's own tree. They must be byte-identical.
//               Repeated for each diff algorithm, since each cuts the hunks
//               differently.
//   control     the same port with the specifier rewrite left out must be
//               caught by that comparison whenever the diff has a line the
//               rewrite changes. A run in which it is not caught aborts.
//   onto main   three-way merge the ported files into the moved current main,
//               and compare with merging the original page into current main:
//               the move should neither add nor remove a conflict, and where
//               both merge cleanly the results must again be byte-identical.
//
//   node tools/page-module-port-proof.mjs --out <dir> [--repo <checkout>]
//        [--main origin/main] [--refs refs/remotes/origin] [--days 30]
//        [--module-path <path>] [--diff-algorithms myers,minimal,patience,histogram]
//
// Writes <out>/proof.json and <out>/proof.md. The JSON is written on failure
// too, naming the phase reached. Exit 0 when every branch is identical, 1 when
// any differs or fails, 2 for a usage error, 3 when the run itself failed.
// A branch whose own tree is already moved (this move's own branch, or one
// that has taken it) is reported as already-moved and is not a failure; a run
// in which no branch's change was carried exits 1.
// This shows that the text can be carried at the revisions named in the
// report. It does not load the moved page in a browser.

import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MODULE_PATH, MoveRefusal, PortRefusal, createRewriter, firstDifference, movePage, parseZeroContextDiff, portPageChange } from './page-module-move-core.mjs';
import { DIFF_ALGORITHMS, blobId, git, mergeText, readPageTree, zeroContextDiff } from './page-module-move-git.mjs';
import { compareMoves, moveRevision } from './page-module-port.mjs';

export const SCHEMA = 'kaminos.page-module-port-proof.v1';
const refusal = error => (error instanceof MoveRefusal || error instanceof PortRefusal ? `${error.code}: ${error.message}` : null);

// Active unmerged branches whose page differs from their merge-base with main.
export function enumerateBranches({ repo, mainSha, refs, days, now }) {
  const branches = [];
  const listed = git(repo, ['for-each-ref', '--format=%(refname)\t%(committerdate:unix)\t%(objectname)\t%(objecttype)', refs]).stdout.split('\n').filter(Boolean);
  for (const row of listed) {
    const [ref, date, tip, type] = row.split('\t');
    if (type !== 'commit' || ref.endsWith('/HEAD') || tip === mainSha) continue;
    if ((now - Number(date) * 1000) / 86400000 > days) continue;
    if (git(repo, ['merge-base', '--is-ancestor', tip, mainSha], { accept: [0, 1] }).status === 0) continue;
    const mergeBase = git(repo, ['merge-base', tip, mainSha], { accept: [0, 1] }).stdout.trim();
    if (!mergeBase) continue;
    if (blobId(repo, mergeBase, 'index.html') === blobId(repo, tip, 'index.html')) continue;
    const [ahead, behind] = git(repo, ['rev-list', '--left-right', '--count', `${tip}...${mainSha}`]).stdout.trim().split(/\s+/).map(Number);
    branches.push({ name: ref.replace(/^refs\/(remotes|heads)\//, ''), ref, tip, mergeBase, ahead, behind, committed: new Date(Number(date) * 1000).toISOString() });
  }
  return branches.sort((a, b) => a.name.localeCompare(b.name));
}

export async function proveBranch({ repo, branch, main, movedMain, modulePath, algorithms, esbuild, cache }) {
  const tree = rev => cache.trees.get(rev) ?? cache.trees.set(rev, readPageTree(repo, rev)).get(rev);
  const moved = async source => {
    const key = `${source.pageBlob} ${source.loaderBlob}`;
    if (!cache.moves.has(key)) cache.moves.set(key, await moveRevision({ tree: source, modulePath, esbuild }).then(value => ({ value }), error => { if (!refusal(error)) throw error; return { error }; }));
    const entry = cache.moves.get(key);
    if (entry.error) throw entry.error;
    return entry.value;
  };
  const base = tree(branch.mergeBase), tip = tree(branch.tip);
  const signatureDiff = zeroContextDiff(repo, base.pageBlob, tip.pageBlob, 'myers').replace(/^(diff --git|index|---|\+\+\+) .*\n/gm, '');
  const result = {
    ...branch, pageBlobBase: base.pageBlob, pageBlobTip: tip.pageBlob,
    signature: createHash('sha256').update(signatureDiff).digest('hex').slice(0, 12),
    loaderAtBase: base.loaderPath, loaderChanged: base.loaderBlob !== tip.loaderBlob || base.loaderPath !== tip.loaderPath,
    acceptance: { status: 'fails', algorithms: {} }, ontoMain: { status: 'not-run' },
  };
  let movedBase, movedTip;
  try { movedBase = await moved(base); } catch (error) { result.acceptance.reason = `the merge-base cannot be moved: ${refusal(error)}`; result.ontoMain.reason = 'the merge-base cannot be moved'; return result; }
  result.baseLayout = movedBase.layout;
  try { movedTip = await moved(tip); } catch (error) {
    // A tree with the module file and no template is the move already made:
    // the branch has nothing left to carry, which is not a failed port.
    if (error.code === 'no-inline-module' && blobId(repo, tip.commit, modulePath)) {
      result.acceptance = { status: 'already-moved', algorithms: {}, reason: `the branch's own tree is already moved: it has ${modulePath} and no module template` };
      result.ontoMain.reason = 'the branch is already moved';
      return result;
    }
    result.acceptance.reason = `the branch's own tree cannot be moved: ${refusal(error)}`;
  }
  let firstPort = null;
  for (const algorithm of algorithms) {
    const entry = result.acceptance.algorithms[algorithm] = {};
    try {
      const hunks = parseZeroContextDiff(zeroContextDiff(repo, base.pageBlob, tip.pageBlob, algorithm));
      const ported = portPageChange({ basePageText: base.pageText, hunks, moved: movedBase });
      Object.assign(entry, { hunks: hunks.length, moduleHunks: ported.moduleHunks, pageHunks: ported.pageHunks });
      firstPort ??= { hunks, ported };
      if (!movedTip) { entry.status = 'fails'; continue; }
      const differences = compareMoves(ported.files, movedTip.files);
      entry.status = differences.length ? 'differs' : 'identical';
      if (differences.length) entry.difference = differences[0];
    } catch (error) {
      if (!refusal(error)) throw error;
      entry.status = 'fails'; entry.reason = refusal(error);
    }
  }
  const statuses = Object.values(result.acceptance.algorithms).map(entry => entry.status);
  result.acceptance.status = statuses.every(status => status === 'identical') ? 'identical' : statuses.includes('fails') ? 'fails' : 'differs';
  if (result.acceptance.status !== 'identical' && !result.acceptance.reason) {
    const worst = Object.entries(result.acceptance.algorithms).find(([, entry]) => entry.status !== 'identical');
    result.acceptance.reason = worst[1].reason ?? `${worst[0]} diff: ${worst[1].difference.path} first differs at line ${worst[1].difference.line}`;
  }
  // Control: a port that leaves the specifier rewrite out must not pass.
  if (firstPort && movedTip) {
    const { rewriteLine } = createRewriter(modulePath);
    const sites = firstPort.ported.moduleSource.filter(line => rewriteLine(line) !== line).length;
    let caught = false;
    try { caught = compareMoves(portPageChange({ basePageText: base.pageText, hunks: firstPort.hunks, moved: movedBase, rewriteLine: line => line }).files, movedTip.files).length > 0; } catch (error) { if (!refusal(error)) throw error; caught = true; }
    result.acceptance.control = { linesTheRewriteChanges: sites, portWithoutRewriteCaught: sites ? caught : null };
    if (sites && !caught && result.acceptance.status === 'identical') throw new Error(`${branch.name}: a port without the specifier rewrite passed the comparison; the check cannot fail`);
  }
  // Onto the moved current main.
  if (!firstPort) { result.ontoMain.reason = 'the change could not be ported'; return result; }
  if (branch.mergeBase === main.commit) { result.ontoMain = { status: 'based-on-main' }; return result; }
  const before = mergeText({ ours: main.pageText, base: base.pageText, theirs: tip.pageText });
  const after = {
    module: mergeText({ ours: movedMain.files[modulePath], base: movedBase.files[modulePath], theirs: firstPort.ported.files[modulePath] }),
    page: mergeText({ ours: movedMain.files['index.html'], base: movedBase.files['index.html'], theirs: firstPort.ported.files['index.html'] }),
  };
  const onto = result.ontoMain = { conflictsBeforeMove: before.conflicts, conflictsAfterMove: { module: after.module.conflicts, page: after.page.conflicts } };
  const afterTotal = after.module.conflicts + after.page.conflicts;
  // The original merge result, taken through the move, against the merge of the ported files.
  let mergedMove = null;
  try {
    mergedMove = movePage({ pageText: before.text, loaderPath: main.loaderPath, loaderText: main.loaderText, modulePath });
  } catch (error) { if (!refusal(error)) throw error; onto.mergedPage = `cannot be taken through the move: ${refusal(error)}`; }
  const same = mergedMove ? mergedMove.files[modulePath] === after.module.text && mergedMove.files['index.html'] === after.page.text : null;
  if (mergedMove && !same) onto.difference = mergedMove.files[modulePath] !== after.module.text ? { path: modulePath, ...firstDifference(mergedMove.files[modulePath], after.module.text) } : { path: 'index.html', ...firstDifference(mergedMove.files['index.html'], after.page.text) };
  onto.sameResult = same;
  if (!before.conflicts && !afterTotal) onto.status = same ? 'applies-identical' : 'applies-differs';
  else if (!before.conflicts) onto.status = 'conflicts-only-after-move';
  else if (!afterTotal) onto.status = 'conflicts-only-before-move';
  else onto.status = same ? 'same-conflicts' : 'conflicts-differ';
  // Where the two results differ, their sizes say whether a region was added.
  if (before.conflicts) onto.conflictLines = { beforeMove: conflictLines(before.text), afterMove: conflictLines(after.module.text) + conflictLines(after.page.text) };
  return result;
}

// Lines of a merge result that sit inside its diff3 conflict regions, on any side.
export function conflictLines(text) {
  let inside = false, count = 0;
  for (const line of text.split('\n')) {
    if (line === '<<<<<<< main') inside = true;
    else if (inside && line === '>>>>>>> branch') inside = false;
    else if (inside && line !== '||||||| base' && line !== '=======') count++;
  }
  return count;
}

export function summarize(branches) {
  const families = new Map();
  for (const branch of branches) (families.get(branch.signature) ?? families.set(branch.signature, []).get(branch.signature)).push(branch);
  const rows = [...families.entries()].map(([signature, members]) => {
    const one = values => { const distinct = [...new Set(values)]; return distinct.length === 1 ? distinct[0] : 'mixed'; };
    const first = members[0], firstAlgorithm = Object.values(first.acceptance.algorithms)[0] ?? {};
    return {
      signature, branches: members.map(member => member.name), representative: first.name, tip: first.tip, mergeBases: [...new Set(members.map(member => member.mergeBase))],
      behind: [...new Set(members.map(member => member.behind))].sort((a, b) => a - b), baseLayout: one(members.map(member => `${member.baseLayout ?? 'unknown'}${member.loaderAtBase ? ` (${member.loaderAtBase})` : ''}`)),
      hunks: firstAlgorithm.hunks ?? null, moduleHunks: firstAlgorithm.moduleHunks ?? null, pageHunks: firstAlgorithm.pageHunks ?? null,
      acceptance: one(members.map(member => member.acceptance.status)), reason: one(members.map(member => member.acceptance.reason ?? '')),
      control: one(members.map(member => (member.acceptance.control ? String(member.acceptance.control.portWithoutRewriteCaught) : 'not-run'))),
      ontoMain: one(members.map(member => member.ontoMain.status)), ontoMainDetail: one(members.map(member => JSON.stringify({ before: member.ontoMain.conflictsBeforeMove ?? null, after: member.ontoMain.conflictsAfterMove ?? null, lines: member.ontoMain.conflictLines ?? null, reason: member.ontoMain.reason ?? member.ontoMain.mergedPage ?? null }))),
    };
  }).sort((a, b) => a.behind[0] - b.behind[0] || a.representative.localeCompare(b.representative));
  const count = (list, key) => list.reduce((counts, item) => ({ ...counts, [item[key]]: (counts[item[key]] || 0) + 1 }), {});
  return { rows, totals: { branches: branches.length, distinctDiffs: rows.length, acceptance: count(rows, 'acceptance'), ontoMain: count(rows, 'ontoMain'), control: count(rows, 'control') } };
}

export function renderMarkdown(report) {
  const short = sha => sha.slice(0, 9);
  const lines = [
    `Main ${short(report.main.commit)}, module file \`${report.modulePath}\`, diff algorithms ${report.diffAlgorithms.join(', ')}. ${report.totals.branches} branches, ${report.totals.distinctDiffs} distinct page diffs.`, '',
    '| # | Branch (others carrying the same diff) | Merge-base, commits behind main | Page layout at merge-base | Hunks: module file / page | Ported = own move | Port without the rewrite caught | Onto moved current main |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  report.rows.forEach((row, index) => {
    const detail = JSON.parse(row.ontoMainDetail === 'mixed' ? '{}' : row.ontoMainDetail);
    const conflicts = detail.before == null ? '' : ` (conflict regions before the move ${detail.before}; after, module ${detail.after.module} + page ${detail.after.page}${detail.lines && detail.lines.beforeMove !== detail.lines.afterMove ? `; lines inside them ${detail.lines.beforeMove} before, ${detail.lines.afterMove} after` : ''})`;
    lines.push(`| ${index + 1} | \`${row.representative}\`${row.branches.length > 1 ? ` (+${row.branches.length - 1})` : ''} | ${row.mergeBases.map(short).join(', ')}, ${row.behind.join('/')} | ${row.baseLayout} | ${row.moduleHunks ?? '–'} / ${row.pageHunks ?? '–'} | ${row.acceptance}${row.reason ? `: ${row.reason.replaceAll('|', '\\|')}` : ''} | ${row.control === 'null' ? 'no such line in this diff' : row.control === 'true' ? 'yes' : row.control} | ${row.ontoMain}${conflicts}${detail.reason ? `: ${detail.reason.replaceAll('|', '\\|')}` : ''} |`);
  });
  return lines.join('\n') + '\n';
}

function usage(message) {
  if (message) process.stderr.write(`${message}\n`);
  process.stderr.write('usage: node tools/page-module-port-proof.mjs --out <dir> [--repo <checkout>] [--main <rev>] [--refs <prefix>] [--days <n>] [--module-path <path>] [--diff-algorithms <a,b>]\n');
  process.exit(2);
}

async function main(argv) {
  const options = { repo: '.', out: null, main: 'origin/main', refs: 'refs/remotes/origin', days: '30', modulePath: DEFAULT_MODULE_PATH, algorithms: DIFF_ALGORITHMS.join(',') };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index], value = argv[index + 1];
    const take = name => { if (value === undefined) usage(`${flag} needs a value`); options[name] = value; index++; };
    if (flag === '--repo') take('repo');
    else if (flag === '--out') take('out');
    else if (flag === '--main') take('main');
    else if (flag === '--refs') take('refs');
    else if (flag === '--days') take('days');
    else if (flag === '--module-path') take('modulePath');
    else if (flag === '--diff-algorithms') take('algorithms');
    else usage(`unknown argument ${flag}`);
  }
  if (!options.out) usage('--out is required');
  const algorithms = options.algorithms.split(',').filter(Boolean), days = Number(options.days);
  if (!algorithms.length || algorithms.some(name => !DIFF_ALGORITHMS.includes(name))) usage(`--diff-algorithms takes ${DIFF_ALGORITHMS.join(',')}`);
  if (!Number.isFinite(days) || days <= 0) usage('--days takes a positive number');
  const repo = resolve(options.repo), out = resolve(options.out), toolRoot = dirname(dirname(fileURLToPath(import.meta.url)));
  const report = { schema: SCHEMA, status: 'failed', phase: 'setup', startedAt: new Date().toISOString(), repo, refs: options.refs, days, modulePath: options.modulePath, diffAlgorithms: algorithms, branches: [] };
  const save = () => { mkdirSync(out, { recursive: true }); writeFileSync(join(out, 'proof.json'), JSON.stringify(report, null, 1) + '\n'); };
  try {
    const esbuild = await import('esbuild');
    report.tool = {
      commit: git(toolRoot, ['rev-parse', 'HEAD']).stdout.trim(), uncommittedToolChanges: git(toolRoot, ['status', '--porcelain', '--', 'tools/page-module-move-core.mjs', 'tools/page-module-move-git.mjs', 'tools/page-module-move.mjs', 'tools/page-module-port.mjs', 'tools/page-module-port-proof.mjs']).stdout.trim().split('\n').filter(Boolean),
      node: process.version, esbuild: esbuild.version, git: git(repo, ['--version']).stdout.trim(),
    };
    const cache = { trees: new Map(), moves: new Map() };
    const main = readPageTree(repo, options.main);
    report.main = { rev: options.main, commit: main.commit, pageBlob: main.pageBlob, loaderPath: main.loaderPath };
    report.phase = 'move main';
    const movedMain = await moveRevision({ tree: main, modulePath: options.modulePath, esbuild });
    report.main.move = { layout: movedMain.layout, moduleLines: movedMain.bodyLines.length, rewrite: movedMain.rewrite };
    report.phase = 'enumerate';
    const branches = enumerateBranches({ repo, mainSha: main.commit, refs: options.refs, days, now: Date.now() });
    if (!branches.length) throw new Error(`no active unmerged branch under ${options.refs} changes index.html; an empty run is not evidence`);
    for (const branch of branches) {
      report.phase = `branch ${branch.name}`;
      report.branches.push(await proveBranch({ repo, branch, main, movedMain, modulePath: options.modulePath, algorithms, esbuild, cache }));
    }
    report.phase = 'summarize';
    Object.assign(report, summarize(report.branches));
    // A branch already moved is not a failure, and is not evidence either: a run that carried no change does not pass.
    const carried = report.rows.filter(row => row.acceptance === 'identical').length;
    report.status = !report.rows.every(row => row.acceptance === 'identical' || row.acceptance === 'already-moved') ? 'not-all-identical' : carried ? 'all-identical' : 'none-carried';
    report.phase = 'done'; report.finishedAt = new Date().toISOString(); save();
    writeFileSync(join(out, 'proof.md'), renderMarkdown(report));
    process.stdout.write(`${report.status}: ${report.totals.distinctDiffs} distinct diffs over ${report.totals.branches} branches; acceptance ${JSON.stringify(report.totals.acceptance)}; onto main ${JSON.stringify(report.totals.ontoMain)}\nwrote ${join(out, 'proof.json')} and proof.md\n`);
    process.exit(report.status === 'all-identical' ? 0 : 1);
  } catch (error) {
    report.failure = { phase: report.phase, message: error.message, branchesCompleted: report.branches.length }; save();
    process.stderr.write(`proof run failed during ${report.phase}: ${error.message}\n`);
    process.exit(3);
  }
}

// Compared as real paths: started through a link (/tmp is one on macOS) the two
// differ as written, and the tool would exit 0 having done nothing.
const invokedAsMain = (() => { try { return Boolean(process.argv[1]) && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1])); } catch { return false; } })();
if (invokedAsMain) await main(process.argv.slice(2));
