#!/usr/bin/env node
// Page debt: how much still depends on index.html being one file.
//
// Three counts, measured from source:
//   - test files that read the page's text, split into those that extract
//     code from it and run it and those that assert on its text;
//   - lines in the page's inline module (its largest script);
//   - distinct window names that module assigns.
// Each is reported for the working tree with what the branch adds, which is
// the difference from the branch's merge-base with main.
//
//   node tools/page-debt.mjs --repo-root <checkout> [--json]
//
// Exit 0 whatever the counts are; exit 2 on bad arguments. A branch that
// changes nothing prints the lines main prints, so a line that differs from
// main's is the branch's doing. When there is no merge-base to compare with
// the lines say so and why, and never read "adds 0".
// tests/page-debt-contracts.mjs prints the lines as warnings on every test run
// (docs/testing.md).
//
// The counts are the ones the page breakup plan's instruments produce: a test
// file is sorted by patterns in its text, so the census is a consistent
// measure and not a proof of what each test does.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PAGE = 'index.html';
const TEST_SOURCE = /\.(mjs|js|py|cjs)$/;
const RERUN = 'node tools/page-debt.mjs --repo-root . reruns the count';

const firstLine = text => String(text ?? '').split(/\r?\n|\r/).find(line => line.trim())?.trim() ?? '';

// How a test file uses the page's text: 'extract-and-run' when it cuts code
// out and executes it, 'assert-on-text' when it reads the file and matches
// its wording, null otherwise (it never names the page, drives it in a
// browser, reads it without asserting, or only mentions it).
export function classifyPageTextTest(text) {
  if (!text.includes(PAGE)) return null;
  const executes = /\bvm\.|new Function\(|runInContext|runInNewContext|SourceTextModule/.test(text);
  const slices = /\.slice\(|\.substring\(|indexOf\(|\.split\(/.test(text);
  if (executes && slices) return 'extract-and-run';
  if (/playwright|puppeteer|chromium|page\.goto|CDP|remote-debugging/i.test(text)) return null;
  const reads = /readFile(Sync)?\([^)]*index\.html|read_text\(|open\([^)]*index\.html/.test(text) || text.includes('readFileSync');
  const matches = /assert\.(match|doesNotMatch)\(|\.test\(|re\.search|includes\(/.test(text);
  return reads && matches ? 'assert-on-text' : null;
}

// The page's largest script block: the application module, which sits as text
// in a template until the loader runs it. `lines` counts the lines strictly
// between the lines of its opening and closing tags, and `body` is those lines.
export function inlineModule(html) {
  const open = [];
  let largest = null;
  for (const tag of html.matchAll(/<(\/?)(script|style|template)\b([^>]*)>/gi)) {
    const name = tag[2].toLowerCase();
    if (!tag[1]) { open.push({ name, start: tag.index, end: tag.index + tag[0].length }); continue; }
    for (let i = open.length - 1; i >= 0; i--) {
      if (open[i].name !== name) continue;
      const [opened] = open.splice(i, 1);
      const size = tag.index - opened.end;
      if (name === 'script' && (!largest || size > largest.size)) largest = { size, start: opened.start, closeEnd: tag.index + tag[0].length };
      break;
    }
  }
  if (!largest) return null;
  const lineOf = offset => html.slice(0, offset).split('\n').length;
  const startLine = lineOf(largest.start), endLine = lineOf(largest.closeEnd);
  const body = html.split('\n').slice(startLine, Math.max(startLine, endLine - 1));
  return { startLine, endLine, lines: body.length, body: body.join('\n') };
}

// Names assigned as window.<name> = …, each once, sorted.
export function assignedWindowNames(body) {
  return [...new Set([...body.matchAll(/\bwindow\.([A-Za-z_$][\w$]*)\s*=[^=]/g)].map(match => match[1]))].sort();
}

// The counts for one tree: `page` is the page's text (null when the tree has
// none) and `tests` every file under tests/ as { path, text }.
export function measurePageDebt({ page, tests }) {
  const extractAndRun = [], assertOnText = [];
  for (const file of tests) {
    if (!TEST_SOURCE.test(file.path)) continue;
    const kind = classifyPageTextTest(file.text);
    if (kind === 'extract-and-run') extractAndRun.push(file.path);
    else if (kind === 'assert-on-text') assertOnText.push(file.path);
  }
  const module = page === null ? null : inlineModule(page);
  return { extractAndRun: extractAndRun.sort(), assertOnText: assertOnText.sort(), moduleLines: module?.lines ?? 0, windowNames: module ? assignedWindowNames(module.body) : [] };
}

const signed = n => (n < 0 ? `${n}` : `+${n}`);
const branch = n => (n < 0 ? `this branch removes ${-n}` : `this branch adds ${n}`);
const minus = (a, b) => { const other = new Set(b); return a.filter(item => !other.has(item)); };

// The three report lines. `base` is { sha, debt } for the merge-base, or
// { unavailable: reason } when there is none to compare with.
export function pageDebtLines({ current, base }) {
  const files = current.extractAndRun.length + current.assertOnText.length;
  const heads = [
    `page debt: ${files} test file${files === 1 ? ' reads' : 's read'} ${PAGE} text (${current.extractAndRun.length} extract and run code, ${current.assertOnText.length} assert on text)`,
    `page debt: ${PAGE}'s inline module is ${current.moduleLines} lines`,
    `page debt: the inline module assigns ${current.windowNames.length} distinct window names`,
  ];
  if (!base?.debt) {
    const why = `what this branch adds is unknown: ${String(base?.unavailable ?? 'no merge-base was measured').replace(/\r?\n|\r/g, ' ')}; git fetch origin main, with its history, makes the comparison possible`;
    return heads.map(head => `${head}; ${why}`);
  }
  const was = base.debt, since = `since its merge-base with main ${String(base.sha).slice(0, 8)}`;
  const tails = [];

  const counted = [...current.extractAndRun, ...current.assertOnText].sort(), countedBefore = [...was.extractAndRun, ...was.assertOnText];
  const added = minus(counted, countedBefore), dropped = minus(countedBefore.sort(), counted);
  const dExtract = current.extractAndRun.length - was.extractAndRun.length, dAssert = current.assertOnText.length - was.assertOnText.length;
  if (!added.length && !dropped.length && !dExtract && !dAssert) tails.push(branch(0));
  else {
    const detail = [added.length ? `now counted ${added.join(', ')}` : '', dropped.length ? `no longer counted ${dropped.join(', ')}` : '',
      added.length || dExtract > 0 || dAssert > 0 ? 'prefer a test that imports a module and exercises it (docs/testing.md)' : ''].filter(Boolean);
    tails.push(`${branch(dExtract + dAssert)} (extract and run ${signed(dExtract)}, assert on text ${signed(dAssert)}) ${since}${detail.length ? `: ${detail.join('; ')}` : ''}`);
  }

  const dLines = current.moduleLines - was.moduleLines;
  tails.push(!dLines ? branch(0) : `${branch(dLines)} ${since}${dLines > 0 ? '; put new code in a module under src/ and import it' : ''}`);

  const fresh = minus(current.windowNames, was.windowNames), gone = minus(was.windowNames, current.windowNames);
  if (!fresh.length && !gone.length) tails.push(branch(0));
  else {
    const detail = [fresh.length ? `new ${fresh.map(name => `window.${name}`).join(', ')}` : '', gone.length ? `gone ${gone.map(name => `window.${name}`).join(', ')}` : '',
      fresh.length ? 'prefer a module export to a new window name' : ''].filter(Boolean);
    tails.push(`${branch(fresh.length - gone.length)} ${since}: ${detail.join('; ')}`);
  }
  return heads.map((head, i) => `${head}; ${tails[i]}`.replace(/\r?\n|\r/g, ' '));
}

// git for one checkout, whatever repository the caller's environment names.
const gitEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/.test(name)));
function git(root, args, input) {
  const res = spawnSync('git', ['-C', root, ...args], { input, env: gitEnv(), maxBuffer: Infinity });
  if (res.error) return { ok: false, why: firstLine(res.error.message) };
  if (res.status !== 0) return { ok: false, why: firstLine(res.stderr?.toString('utf8')) || `git ${args[0]} exited ${res.status}` };
  return { ok: true, stdout: res.stdout };
}

// The branch's merge-base with main: origin/main when the checkout has it (a
// lane's local main may be stale), otherwise main.
export function mergeBaseWithMain(root, refs = ['origin/main', 'main']) {
  const tried = [];
  for (const ref of refs) {
    const res = git(root, ['merge-base', 'HEAD', ref]);
    const sha = res.ok ? res.stdout.toString('utf8').trim() : '';
    if (/^[0-9a-f]{40,64}$/.test(sha)) return { ref, sha };
    tried.push(`${ref}: ${res.ok ? 'no common ancestor' : res.why || 'no common ancestor'}`);
  }
  return { unavailable: `no merge-base with main (${tried.join('; ')})` };
}

function walk(root, relative, out) {
  let entries;
  // A directory that goes away while the suite runs beside this is skipped.
  try { entries = fs.readdirSync(path.join(root, relative), { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const child = `${relative}/${entry.name}`;
    if (entry.isDirectory()) walk(root, child, out);
    else if (TEST_SOURCE.test(entry.name)) out.push(child);
  }
  return out;
}

// The page and test sources as they are on disk, committed or not.
function workingTree(root) {
  const page = fs.readFileSync(path.join(root, PAGE), 'utf8');
  const names = walk(root, 'tests', []);
  const tests = [];
  for (const name of names) {
    // A name that cannot be read (a dangling link) is not a test source.
    try { tests.push({ path: name, text: fs.readFileSync(path.join(root, name), 'utf8') }); } catch {}
  }
  return { page, tests };
}

// The same files as one commit has them, read in a single git process.
function committedTree(root, sha) {
  const listed = git(root, ['ls-tree', '-r', '-z', '--name-only', sha, '--', 'tests']);
  if (!listed.ok) throw new Error(`the tests at ${sha.slice(0, 8)} could not be listed: ${listed.why}`);
  const names = [PAGE, ...listed.stdout.toString('utf8').split('\0').filter(name => TEST_SOURCE.test(name))];
  const batch = git(root, ['cat-file', '--batch'], names.map(name => `${sha}:${name}\n`).join(''));
  if (!batch.ok) throw new Error(`the files at ${sha.slice(0, 8)} could not be read: ${batch.why}`);
  const texts = [];
  let at = 0;
  for (const name of names) {
    const end = batch.stdout.indexOf(0x0a, at);
    const header = batch.stdout.subarray(at, end).toString('utf8');
    at = end + 1;
    const blob = /^[0-9a-f]+ blob (\d+)$/.exec(header);
    if (!blob) {
      // A tree without the page is measured as having none; any other file
      // git listed and cannot return is a reason not to trust the count.
      if (name === PAGE && / missing$/.test(header)) { texts.push(null); continue; }
      throw new Error(`${name} at ${sha.slice(0, 8)} could not be read: ${header}`);
    }
    texts.push(batch.stdout.subarray(at, at + Number(blob[1])).toString('utf8'));
    at += Number(blob[1]) + 1;
  }
  return { page: texts[0], tests: names.slice(1).map((name, i) => ({ path: name, text: texts[i + 1] })) };
}

// Measures the checkout and its merge-base with main. Returns { current,
// base, lines }; `current` is null when the page could not be read, and
// `base` carries `unavailable` instead of `debt` when there is nothing to
// compare with.
export function pageDebtReport({ repoRoot } = {}) {
  if (!repoRoot) throw new Error('The page debt count requires an explicit repoRoot');
  repoRoot = path.resolve(repoRoot);
  let current;
  try { current = measurePageDebt(workingTree(repoRoot)); }
  catch (error) {
    const why = error.path === path.join(repoRoot, PAGE) ? `${PAGE} could not be read: ${error.code}` : firstLine(error.message);
    return { current: null, base: null, lines: [`page debt not measured: ${why}; ${RERUN}`] };
  }
  let base = mergeBaseWithMain(repoRoot);
  if (base.sha) {
    try { base = { ...base, debt: measurePageDebt(committedTree(repoRoot, base.sha)) }; }
    catch (error) { base = { unavailable: firstLine(error.message) }; }
  }
  return { current, base, lines: pageDebtLines({ current, base }) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const usage = 'node tools/page-debt.mjs --repo-root <checkout> [--json]';
  let repoRoot = null, json = false;
  try {
    for (let i = 2; i < process.argv.length; i++) {
      const flag = process.argv[i];
      if (flag === '--help') { console.log(usage); process.exit(0); }
      if (flag === '--json') json = true;
      else if (flag === '--repo-root' && process.argv[i + 1] !== undefined) repoRoot = process.argv[++i];
      else throw new Error(`Unknown or missing argument ${flag}`);
    }
    if (!repoRoot) throw new Error('Name the checkout to measure');
    const report = pageDebtReport({ repoRoot });
    console.log(json ? JSON.stringify(report, null, 2) : report.lines.join('\n'));
  } catch (error) {
    console.error(`${error.message}\n${usage}`);
    process.exitCode = 2;
  }
}
