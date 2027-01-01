#!/usr/bin/env node
// Page debt: how much still depends on the page being one script.
//
// Three counts, measured from source:
//   - test files that read the page's text, split into those that extract
//     code from it and run it and those that assert on its text;
//   - lines in the page's module, the file legacy-page-remainder.mjs beside
//     index.html;
//   - distinct window names that module assigns.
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
// A test file is sorted by patterns in its text, as the page breakup plan's
// instruments sort it, so the census is a consistent measure and not a proof
// of what each test does. It is stricter than they were in one way: a test is
// counted only when it reads the repository's page.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PAGE = 'index.html';
// The page's application module: a file at the repository root, beside the
// page, which src/scene-page-entry.mjs starts.
export const MODULE_FILE = 'legacy-page-remainder.mjs';
const TEST_SOURCE = /\.(mjs|js|py|cjs)$/;
const RERUN = 'node tools/page-debt.mjs --repo-root . reruns the count';

const firstLine = text => String(text ?? '').split(/\r?\n|\r/).find(line => line.trim())?.trim() ?? '';

// The helper tests get the page's text from, and the helper's own test. Both
// name the page and read it because that is their job, and the helper checks
// what it read; neither is a test of the page's wording. They are left out of
// the census by path, so an edit to either cannot turn it into a counted pin.
export const PAGE_SOURCE_HELPER = 'tests/helpers/page-source.mjs';
const HELPER_CALL = 'readPageSource(';
// Also left out: the tests of the tools that moved the module out of the page
// and carry a branch across the move. They write small pages of their own and
// read them back, by the page's file names or through the helper with a root of
// their own. The census takes that for a read of the repository's page, and
// these tests read no page of this checkout.
const NOT_COUNTED = new Set([PAGE_SOURCE_HELPER, 'tests/page-source.mjs', 'tests/page-module-move.mjs', 'tests/page-module-carry.mjs']);

// Whether a test file reads the repository's page: it calls the helper, or
// reads one of the page's two files itself, the root index.html or the module
// file beside it. Naming the page is not reading it. A test that writes a page
// of its own into a scratch directory, reads another directory's index.html
// (docs/flame-atlas/index.html), puts the page in an address, or hands its
// path to a tool reads nothing from the page and is not counted, whatever else
// it reads or runs.
//
// What follows is said of index.html and holds for the module file's name too.
// The root page is index.html with nothing in front of it but steps up to the
// checkout ('index.html', '../index.html'), or joined to a name for the
// checkout root (join(root, 'index.html'), `${root}/index.html`), or to any
// name by steps up alone (join(here, '..', 'index.html')). A read of it is a
// read call that takes one of those directly, or inside calls that pass a path
// through (new URL(, fileURLToPath(, an environment variable's || fallback);
// or takes a name one of those was bound to; or is a call to a reader the test
// defines, with the page's name. In Python it is open( or read_text( on the
// same. These are the forms the tests on main used before the helper, so a
// tree from before the helper and the same tree after it count the same
// tests; a form not listed here is not counted, and the helper's call always
// is.
const Q = '[\'"`]';
const PAGE_FILE = `(?:${[PAGE, MODULE_FILE].map(name => name.replaceAll('.', '\\.')).join('|')})`;
const BARE = `${Q}(?:\\.\\./)*${PAGE_FILE}${Q}`;
const UP = `${Q}\\.\\.${Q}\\s*,\\s*`;
const ROOT_NAME = '[\\w.$]*root[\\w.$]*';
const ROOT_PAGE = `(?:${BARE}|(?:[\\w$]+\\.)?(?:join|resolve)\\(\\s*(?:${ROOT_NAME}\\s*,\\s*(?:${UP})*|[\\w.$]+\\s*,\\s*(?:${UP})+)${BARE}|\`\\$\\{${ROOT_NAME}\\}/${PAGE_FILE}\`)`;
const THROUGH = '(?:(?:new\\s+)?[\\w.$]+\\(\\s*|[\\w.$]+\\s*(?:\\|\\||\\?\\?)\\s*)*';
const READ_CALL = 'readFile(?:Sync)?';
const NAME = '[\\w$]+';
const BOUND = `(?:const|let|var)\\s+(${NAME})\\s*=\\s*`;
const escaped = name => name.replace(/\$/g, '\\$');
const PYTHON_READ = new RegExp(`(?:joinpath\\(\\s*|/\\s*)${BARE}\\s*\\)*\\.(?:read_text|read_bytes|open)\\(|\\bopen\\(\\s*(?:[\\w.]+\\(\\s*)*(?:${ROOT_NAME}\\s*,\\s*)?${BARE}`, 'i');

// The names of the readers a test defines: a function, or an arrow function
// bound to a name, whose body has a read call.
function definedReaders(text) {
  const names = [];
  const definition = new RegExp(`(?:function\\s+(${NAME})\\s*\\(|${BOUND}(?:async\\s+)?(?:\\([^)\\n]*\\)|${NAME})\\s*=>)[^\\n]*(?:\\{[ \\t]*\\n[\\s\\S]*?\\n[ \\t]*\\})?`, 'g');
  for (const found of text.matchAll(definition)) if (new RegExp(`${READ_CALL}\\(`).test(found[0])) names.push(found[1] || found[2]);
  return names;
}

// The names that hold the page's path: bound to the root page, or to an
// expression that mentions a name that is (a script run in another process is
// handed the path that way).
function pagePathNames(text) {
  const names = new Set([...text.matchAll(new RegExp(`${BOUND}${THROUGH}${ROOT_PAGE}`, 'gi'))].map(found => found[1]));
  for (let grew = names.size > 0; grew;) {
    grew = false;
    for (const found of text.matchAll(new RegExp(`${BOUND}[^;\\n]*(?<![\\w$.])(?:${[...names].map(escaped).join('|')})(?![\\w$])`, 'g'))) {
      if (!names.has(found[1])) { names.add(found[1]); grew = true; }
    }
  }
  return [...names];
}

function readsRepositoryPage(text) {
  if (text.includes(HELPER_CALL)) return true;
  if (!text.includes(PAGE) && !text.includes(MODULE_FILE)) return false;
  if (PYTHON_READ.test(text)) return true;
  const calls = `(?<![\\w$])(?:${[READ_CALL, ...definedReaders(text).map(escaped)].join('|')})\\(\\s*${THROUGH}`;
  if (new RegExp(`${calls}${ROOT_PAGE}`, 'i').test(text)) return true;
  const held = pagePathNames(text);
  return held.length > 0 && new RegExp(`${calls}(?:${held.map(escaped).join('|')})(?![\\w$])`).test(text);
}

// How a test file uses the page's text: 'extract-and-run' when it cuts code
// out and executes it, 'assert-on-text' when it matches the page's wording,
// null otherwise: it does not read the repository's page (above), drives it
// in a browser, or reads it without asserting. The helper changes where the
// text comes from, not what the test does with it, so a test is the same kind
// whether it reads the page itself or through the helper.
export function classifyPageTextTest(text) {
  if (!readsRepositoryPage(text)) return null;
  const executes = /\bvm\.|new Function\(|runInContext|runInNewContext|SourceTextModule/.test(text);
  const slices = /\.slice\(|\.substring\(|indexOf\(|\.split\(/.test(text);
  if (executes && slices) return 'extract-and-run';
  if (/playwright|puppeteer|chromium|page\.goto|CDP|remote-debugging/i.test(text)) return null;
  const matches = /assert\.(match|doesNotMatch)\(|\.test\(|re\.search|includes\(/.test(text);
  return matches ? 'assert-on-text' : null;
}

// Before the page's module was a file it was text in the page: the module
// script inside the template with this id. A branch's merge-base with main can
// still be a tree from then, and the branch that moved the module is compared
// with one.
export const MODULE_TEMPLATE_ID = 'kaminos-legacy-page-module';

const moduleTemplate = html => new RegExp(`<template\\b[^>]*\\sid\\s*=\\s*(["']?)${MODULE_TEMPLATE_ID}\\1[\\s>]`, 'i').exec(html);

// Finds the module in a page that carries it. `lines` counts the lines
// strictly between the lines of its opening and closing tags, and `body` is
// those lines. A page without the template, or with no module script in it,
// gives { notFound: reason }: no other script is taken for the module, however
// large. The reason is written without angle brackets, since it is printed
// into a Markdown summary.
export function inlineModule(html) {
  const template = moduleTemplate(html);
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

// Finds the page's module in one tree. `page` is the page's text and `module`
// the module file's, each null when the tree does not have the file. Returns
// { in, lines, body }: `in` is the file it was measured from, the module file,
// or the page for a tree from before the module was a file. `lines` is the
// file's lines, which is what the template held between its script tags, so
// moving the text from one to the other changes no count. A tree with the
// module in neither place, or in both, gives { notFound: reason }: the count
// is never taken from somewhere else, and never from one of two.
export function pageModule({ page, module = null }) {
  if (page === null) return { notFound: `${PAGE} is not in the tree` };
  if (module !== null) {
    if (moduleTemplate(page)) return { notFound: `the tree has ${MODULE_FILE}, and ${PAGE} has a template with id ${MODULE_TEMPLATE_ID} as well: the page's module is in one or the other` };
    const lines = module.split('\n');
    if (lines.at(-1) === '') lines.pop();
    return { in: MODULE_FILE, lines: lines.length, body: lines.join('\n') };
  }
  const inline = inlineModule(page);
  return inline.notFound ? { notFound: `${MODULE_FILE} is not in the tree, and ${inline.notFound}` } : { in: PAGE, lines: inline.lines, body: inline.body };
}

// Names assigned as window.<name> = …, each once, sorted.
export function assignedWindowNames(body) {
  return [...new Set([...body.matchAll(/\bwindow\.([A-Za-z_$][\w$]*)\s*=[^=]/g)].map(match => match[1]))].sort();
}

// The counts for one tree: `page` is the page's text and `module` the module
// file's (each null when the tree has none), and `tests` every file under
// tests/ as { path, text }. `moduleIn` is the file the module was measured
// from. A tree whose module was not found has null for the module's two
// counts, never zero, and `moduleNotFound` with the reason.
export function measurePageDebt({ page, module = null, tests }) {
  const extractAndRun = [], assertOnText = [], readsPageItself = [];
  for (const file of tests) {
    if (!TEST_SOURCE.test(file.path) || NOT_COUNTED.has(file.path)) continue;
    const kind = classifyPageTextTest(file.text);
    if (kind === 'extract-and-run') extractAndRun.push(file.path);
    else if (kind === 'assert-on-text') assertOnText.push(file.path);
    // A counted test that never calls the helper gets the page's text, as far
    // as its own text shows, by opening one of the page's files itself.
    if (kind && !file.text.includes(HELPER_CALL)) readsPageItself.push(file.path);
  }
  const found = pageModule({ page, module });
  const debt = { extractAndRun: extractAndRun.sort(), assertOnText: assertOnText.sort(), readsPageItself: readsPageItself.sort() };
  return found.notFound ? { ...debt, moduleLines: null, windowNames: null, moduleNotFound: found.notFound }
    : { ...debt, moduleIn: found.in, moduleLines: found.lines, windowNames: assignedWindowNames(found.body) };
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
      // An added test that opens either of the page's files itself breaks when
      // the page's layout on disk changes; the helper is JavaScript, so only
      // those tests are sent to it.
      const itself = added.filter(file => /\.(mjs|js|cjs)$/.test(file) && (current.readsPageItself ?? []).includes(file));
      const detail = [added.length ? `now counted ${added.join(', ')}` : '', dropped.length ? `no longer counted ${dropped.join(', ')}` : '',
        itself.length ? `${itself.join(', ')} ${itself.length === 1 ? 'reads' : 'read'} ${PAGE} or ${MODULE_FILE} ${itself.length === 1 ? 'itself' : 'themselves'}: get the page's text from readPageSource() in ${PAGE_SOURCE_HELPER}` : '',
        added.length || dExtract > 0 || dAssert > 0 ? 'prefer a test that imports a module and exercises it (docs/testing.md)' : ''].filter(Boolean);
      say(`${head}; ${branch(dExtract + dAssert)} (extract and run ${signed(dExtract)}, assert on text ${signed(dAssert)}) ${since}${detail.length ? `: ${detail.join('; ')}` : ''}`, dExtract + dAssert > 0);
    }
  }

  if (current.moduleNotFound) {
    say(`page debt: module not measured: ${current.moduleNotFound}; tools/page-debt.mjs looks for the page's module in ${MODULE_FILE}, and in that template for a tree from before the module was a file, and nowhere else, so its lines and window names are not counted; if the module has moved, the tool must be taught where it went`, true);
  } else {
    // Each run says where it measured the module; the counts compare whichever place the merge-base had it.
    const lines = `page debt: the page's module, ${current.moduleIn === PAGE ? `inline in ${PAGE}` : current.moduleIn}, is ${current.moduleLines} lines`;
    const names = `page debt: the page's module assigns ${current.windowNames.length} distinct window names`;
    if (!was || was.moduleNotFound) { say(`${lines}; ${UNKNOWN}`); say(`${names}; ${UNKNOWN}`); }
    else {
      const dLines = current.moduleLines - was.moduleLines;
      say(`${lines}; ${!dLines ? branch(0) : `${branch(dLines)} ${since}${dLines > 0 ? '; put new code in a module under src/ and import it' : ''}`}`, dLines > 0);
      const fresh = minus(current.windowNames, was.windowNames), gone = minus(was.windowNames, current.windowNames);
      if (!fresh.length && !gone.length) say(`${names}; ${branch(0)}`);
      else {
        const detail = [fresh.length ? `new ${fresh.map(name => `window.${name}`).join(', ')}` : '', gone.length ? `gone ${gone.map(name => `window.${name}`).join(', ')}` : '',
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

// The page, its module and the test sources as they are on disk, committed or
// not. A tree with no module file has null for it.
function workingTree(root) {
  const page = fs.readFileSync(path.join(root, PAGE), 'utf8');
  let module = null;
  try { module = fs.readFileSync(path.join(root, MODULE_FILE), 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const names = walk(root, 'tests', []);
  const tests = [];
  for (const name of names) {
    // A name that cannot be read (a dangling link) is not a test source.
    try { tests.push({ path: name, text: fs.readFileSync(path.join(root, name), 'utf8') }); } catch {}
  }
  return { page, module, tests };
}

// The same files as one commit has them, read in a single git process.
function committedTree(root, sha) {
  const listed = git(root, ['ls-tree', '-r', '-z', '--name-only', sha, '--', 'tests']);
  if (!listed.ok) throw new Error(`the tests at ${sha.slice(0, 8)} could not be listed: ${listed.why}`);
  const names = [PAGE, MODULE_FILE, ...listed.stdout.toString('utf8').split('\0').filter(name => TEST_SOURCE.test(name))];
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
      // A tree without the page, or without the module file, is measured as
      // having none; any other file git listed and cannot return is a reason
      // not to trust the count.
      if ((name === PAGE || name === MODULE_FILE) && / missing$/.test(header)) { texts.push(null); continue; }
      throw new Error(`${name} at ${sha.slice(0, 8)} could not be read: ${header}`);
    }
    texts.push(batch.stdout.subarray(at, at + Number(blob[1])).toString('utf8'));
    at += Number(blob[1]) + 1;
  }
  return { page: texts[0], module: texts[1], tests: names.slice(2).map((name, i) => ({ path: name, text: texts[i + 2] })) };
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
    const why = error.path === path.join(repoRoot, PAGE) ? `${PAGE} could not be read: ${error.code}` : firstLine(error.message);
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
