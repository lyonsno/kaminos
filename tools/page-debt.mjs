#!/usr/bin/env node
// Page debt: how much still depends on index.html being one file.
//
// Three counts, measured from source:
//   - test files that read the page's text, split into those that extract
//     code from it and run it and those that assert on its text;
//   - lines in the page's inline module, the module script in its
//     kaminos-legacy-page-module template;
//   - distinct window names assigned in that module or in a source file under
//     src/, where code goes when it leaves the page; and how many of them only
//     a file there assigns. A name both assign is counted once and has not left
//     the page: __kaminosHostSurfaceDebugState, which the page and
//     src/page/shared.mjs each assign, is not among the "only". So a move
//     raises the second number, and the first falls only when nothing in either
//     place assigns a name any more. Generated bundles (*.bundle.mjs) are left
//     out: they repeat their sources and add their libraries' names.
// Each is reported for the working tree with what the branch adds, which is
// the difference from the branch's merge-base with main.
//
//   node tools/page-debt.mjs --repo-root <checkout> [--json]
//
// Exit 0 whatever the counts are; exit 2 on bad arguments. The report has the
// lines and, among them, the ones that are warnings: a count the branch
// raises, a comparison with main that could not be made, and a module or page
// that was not found. A branch that lowers a count or changes none has lines
// and no warning. Nothing reads "adds 0" by default: without a merge-base the
// lines say the comparison is unknown, and without the module they say it was
// not measured. tests/page-debt-contracts.mjs writes the lines to its log on
// every test run and prints the warnings as warnings (docs/testing.md).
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
// Where the page's code goes when it leaves the page, and the files there that
// are written by hand.
const SOURCES = 'src';
const isSource = name => /^src\/.*\.(mjs|js|cjs)$/.test(name) && !/\.bundle\.(mjs|js|cjs)$/.test(name);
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

// The page's application module: the module script inside the template with
// this id, where it sits as text until src/scene-page-entry.mjs runs it.
export const MODULE_TEMPLATE_ID = 'kaminos-legacy-page-module';

// Finds that module. `lines` counts the lines strictly between the lines of
// its opening and closing tags, and `body` is those lines. A page without the
// template, or with no module script in it, gives { notFound: reason }: no
// other script is taken for the module, however large. The reason is written
// without angle brackets, since it is printed into a Markdown summary.
export function inlineModule(html) {
  const template = new RegExp(`<template\\b[^>]*\\sid\\s*=\\s*(["']?)${MODULE_TEMPLATE_ID}\\1[\\s>]`, 'i').exec(html);
  if (!template) return { notFound: `${PAGE} has no template with id ${MODULE_TEMPLATE_ID}` };
  // Scripts in the template, in order, until its closing tag. A script's text
  // ends at its own closing tag, so a tag written inside it is skipped.
  const tags = /<script\b([^>]*)>|<\/template\s*>/gi;
  tags.lastIndex = template.index;
  for (let tag; (tag = tags.exec(html)) && tag[1] !== undefined;) {
    const close = /<\/script\s*>/gi;
    close.lastIndex = tags.lastIndex;
    const end = close.exec(html);
    if (!end) break;
    if (/(^|\s)type\s*=\s*(["']?)module\2(\s|$)/i.test(tag[1])) {
      const lineOf = offset => html.slice(0, offset).split('\n').length;
      const startLine = lineOf(tag.index), endLine = lineOf(close.lastIndex);
      const body = html.split('\n').slice(startLine, Math.max(startLine, endLine - 1));
      return { startLine, endLine, lines: body.length, body: body.join('\n') };
    }
    tags.lastIndex = close.lastIndex;
  }
  return { notFound: `the template with id ${MODULE_TEMPLATE_ID} in ${PAGE} holds no module script` };
}

// Names assigned as window.<name> = …, each once, sorted.
export function assignedWindowNames(body) {
  return [...new Set([...body.matchAll(/\bwindow\.([A-Za-z_$][\w$]*)\s*=[^=]/g)].map(match => match[1]))].sort();
}

// The counts for one tree: `page` is the page's text (null when the tree has
// none), `sources` every source file under src/ and `tests` every file under
// tests/, each as { path, text }. `windowNames` are the names the page's module
// and those files assign, and `windowNamesOutsidePage` the ones among them that
// the page's module does not. A tree whose module was not found has null
// for the lines and the names, never zero, and `moduleNotFound` with the reason.
export function measurePageDebt({ page, sources = [], tests }) {
  const extractAndRun = [], assertOnText = [];
  for (const file of tests) {
    if (!TEST_SOURCE.test(file.path)) continue;
    const kind = classifyPageTextTest(file.text);
    if (kind === 'extract-and-run') extractAndRun.push(file.path);
    else if (kind === 'assert-on-text') assertOnText.push(file.path);
  }
  const module = page === null ? { notFound: `${PAGE} is not in the tree` } : inlineModule(page);
  const debt = { extractAndRun: extractAndRun.sort(), assertOnText: assertOnText.sort() };
  if (module.notFound) return { ...debt, moduleLines: null, windowNames: null, windowNamesOutsidePage: null, moduleNotFound: module.notFound };
  const inPage = assignedWindowNames(module.body), windowNames = [...new Set([...inPage, ...sources.flatMap(file => assignedWindowNames(file.text))])].sort();
  return { ...debt, moduleLines: module.lines, windowNames, windowNamesOutsidePage: minus(windowNames, inPage) };
}

const signed = n => (n < 0 ? `${n}` : `+${n}`);
const branch = n => (n < 0 ? `this branch removes ${-n}` : `this branch adds ${n}`);
const minus = (a, b) => { const other = new Set(b); return a.filter(item => !other.has(item)); };

const UNKNOWN = 'what this branch adds is unknown';

// The report's lines, each with whether it is a warning. `base` is
// { sha, debt } for the merge-base, or { unavailable: reason } when there is
// none to compare with. A line warns when the branch raises its count; the
// lines that say something was not compared or not measured always warn.
function findings({ current, base }) {
  const out = [];
  const say = (line, warn = false) => out.push({ line: line.replace(/\r?\n|\r/g, ' '), warn });
  const was = base?.debt ?? null, at = was ? String(base.sha).slice(0, 8) : null, since = `since its merge-base with main ${at}`;

  const files = current.extractAndRun.length + current.assertOnText.length;
  const head = `page debt: ${files} test file${files === 1 ? ' reads' : 's read'} ${PAGE} text (${current.extractAndRun.length} extract and run code, ${current.assertOnText.length} assert on text)`;
  if (!was) say(`${head}; ${UNKNOWN}`);
  else {
    const counted = [...current.extractAndRun, ...current.assertOnText].sort(), countedBefore = [...was.extractAndRun, ...was.assertOnText];
    const added = minus(counted, countedBefore), dropped = minus(countedBefore.sort(), counted);
    const dExtract = current.extractAndRun.length - was.extractAndRun.length, dAssert = current.assertOnText.length - was.assertOnText.length;
    if (!added.length && !dropped.length && !dExtract && !dAssert) say(`${head}; ${branch(0)}`);
    else {
      const detail = [added.length ? `now counted ${added.join(', ')}` : '', dropped.length ? `no longer counted ${dropped.join(', ')}` : '',
        added.length || dExtract > 0 || dAssert > 0 ? 'prefer a test that imports a module and exercises it (docs/testing.md)' : ''].filter(Boolean);
      say(`${head}; ${branch(dExtract + dAssert)} (extract and run ${signed(dExtract)}, assert on text ${signed(dAssert)}) ${since}${detail.length ? `: ${detail.join('; ')}` : ''}`, dExtract + dAssert > 0);
    }
  }

  if (current.moduleNotFound) {
    say(`page debt: module not measured: ${current.moduleNotFound}; tools/page-debt.mjs looks for the page's module there and nowhere else, so its lines and window names are not counted; if the module has moved, the tool must be taught where it went`, true);
  } else {
    const lines = `page debt: ${PAGE}'s inline module is ${current.moduleLines} lines`, names = `page debt: the page's module and ${SOURCES}/, without generated bundles, assign ${current.windowNames.length} distinct window names, ${current.windowNamesOutsidePage.length} of them only in ${SOURCES}/`;
    if (!was || was.moduleNotFound) { say(`${lines}; ${UNKNOWN}`); say(`${names}; ${UNKNOWN}`); }
    else {
      const dLines = current.moduleLines - was.moduleLines;
      say(`${lines}; ${!dLines ? branch(0) : `${branch(dLines)} ${since}${dLines > 0 ? '; put new code in a module under src/ and import it' : ''}`}`, dLines > 0);
      const fresh = minus(current.windowNames, was.windowNames), gone = minus(was.windowNames, current.windowNames);
      const left = minus(current.windowNamesOutsidePage, [...fresh, ...was.windowNamesOutsidePage]);
      if (!fresh.length && !gone.length && !left.length) say(`${names}; ${branch(0)}`);
      else {
        const list = names => names.map(name => `window.${name}`).join(', ');
        const detail = [fresh.length ? `new ${list(fresh)}` : '', left.length ? `now only in ${SOURCES}/ ${list(left)}` : '', gone.length ? `gone ${list(gone)}` : '',
          fresh.length ? 'prefer a module export to a new window name' : ''].filter(Boolean);
        say(`${names}; ${branch(fresh.length - gone.length)} ${since}: ${detail.join('; ')}`, fresh.length > gone.length);
      }
    }
    if (was?.moduleNotFound) say(`page debt: module not compared: at the merge-base with main ${at}, ${was.moduleNotFound}; what this branch adds to the module's lines and window names is unknown`, true);
  }

  if (!was) say(`page debt not compared: ${base?.unavailable ?? 'no merge-base was measured'}; ${UNKNOWN}; git fetch origin main, with its history, makes the comparison possible`, true);
  return out;
}

// The report's lines, in order.
export function pageDebtLines({ current, base }) {
  return findings({ current, base }).map(finding => finding.line);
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

// The source files as they are on disk. Nothing is skipped here: a file or a
// folder left out would make its window names look gone, so what cannot be read
// throws. A linked folder is refused, because git, which has the other side of
// the comparison, records the link and not what is behind it. Only a checkout
// with no src at all has no source files.
function sourceFiles(root) {
  const found = [], isLinkToFolder = at => fs.lstatSync(at).isSymbolicLink() && fs.statSync(at).isDirectory();
  const visit = folder => {
    for (const entry of fs.readdirSync(path.join(root, folder), { withFileTypes: true })) {
      const child = `${folder}/${entry.name}`, at = path.join(root, child);
      if (isLinkToFolder(at)) throw new Error(`${child} is a link to a folder`);
      if (entry.isDirectory()) visit(child);
      else if (isSource(child)) found.push({ path: child, text: fs.readFileSync(at, 'utf8') });
    }
  };
  const top = path.join(root, SOURCES);
  if (!fs.lstatSync(top, { throwIfNoEntry: false })) return found;
  if (isLinkToFolder(top)) throw new Error(`${SOURCES} is a link to a folder`);
  visit(SOURCES);
  return found;
}

// The page, the source files and the tests as they are on disk, committed or
// not.
function workingTree(root) {
  const page = fs.readFileSync(path.join(root, PAGE), 'utf8');
  const names = walk(root, 'tests', []);
  const tests = [];
  for (const name of names) {
    // A name that cannot be read (a dangling link) is not a test source.
    try { tests.push({ path: name, text: fs.readFileSync(path.join(root, name), 'utf8') }); } catch {}
  }
  return { page, sources: sourceFiles(root), tests };
}

// The same files as one commit has them, read in a single git process.
function committedTree(root, sha) {
  const listed = git(root, ['ls-tree', '-r', '-z', '--name-only', sha, '--', 'tests', SOURCES]);
  if (!listed.ok) throw new Error(`the tests and source files at ${sha.slice(0, 8)} could not be listed: ${listed.why}`);
  const names = [PAGE, ...listed.stdout.toString('utf8').split('\0').filter(name => isSource(name) || name.startsWith('tests/') && TEST_SOURCE.test(name))];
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
  const files = names.slice(1).map((name, i) => ({ path: name, text: texts[i + 1] }));
  return { page: texts[0], sources: files.filter(file => isSource(file.path)), tests: files.filter(file => !isSource(file.path)) };
}

// Measures the checkout and its merge-base with main. Returns { current,
// base, lines, warnings }: `warnings` are the lines to print as warnings,
// `current` is null when the page could not be read, and `base` carries
// `unavailable` instead of `debt` when there is nothing to compare with.
export function pageDebtReport({ repoRoot } = {}) {
  if (!repoRoot) throw new Error('The page debt count requires an explicit repoRoot');
  repoRoot = path.resolve(repoRoot);
  let current;
  try { current = measurePageDebt(workingTree(repoRoot)); }
  catch (error) {
    const why = error.path ? `${path.relative(repoRoot, error.path)} could not be read: ${error.code}` : firstLine(error.message);
    const line = `page debt not measured: ${why}; ${RERUN}`;
    return { current: null, base: null, lines: [line], warnings: [line] };
  }
  let base = mergeBaseWithMain(repoRoot);
  if (base.sha) {
    try { base = { ...base, debt: measurePageDebt(committedTree(repoRoot, base.sha)) }; }
    catch (error) { base = { unavailable: firstLine(error.message) }; }
  }
  const found = findings({ current, base });
  return { current, base, lines: found.map(finding => finding.line), warnings: found.filter(finding => finding.warn).map(finding => finding.line) };
}

// Run as a command, as tools/test-runner.mjs decides it: a process whose
// script path is missing or is not a file (node -, node -e) only imports this.
const invokedAsMain = (() => { try { return Boolean(process.argv[1]) && fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1])); } catch { return false; } })();
if (invokedAsMain) {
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
