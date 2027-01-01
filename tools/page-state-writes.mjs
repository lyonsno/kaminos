#!/usr/bin/env node
// How the page and the modules beside it use the state that src/workbench-state/stage.mjs holds.
//
// The stage holds two kinds of name, and the page can assign each wrongly in a way that only shows when the line runs:
// - created once: the page declares and assigns it, and hands it over with publishStage. A second assignment in the
//   page leaves every module that imported the name with the first object.
// - replaced: the page imports it and writes it through its setter. Assigning an import throws.
// It also compares what a created-once name starts at in the page with what it starts at in the stage, and reports one
// that the page declares and never hands over: every module that imports it reads the starting value for good.
//
// Around the page it reports two more things:
// - a file that imports the stage or a module in src/page/ and is not index.html, in src/page/, in
//   src/workbench-host/ or in src/workbench-wiring/ (or a test);
// - names in the stage that no module outside the page reads, when this branch adds them or takes their last reader
//   away. What main already had without a reader is a note.
// It notes each name that one family's module alone reads, and each module that takes the stage as a whole object, so
// that the names it reads are not known.
//
// It reads the source text and resolves each name through its scopes, so a local of the same name, a comment or a
// string does not count, and an import that is never used is no reader. It does not see a write made from another file
// through an accessor the page hands out, but it counts the assignment inside that accessor; it does not know how
// often a line runs; and it finds an import by the path written in it, not one computed from parts.
//
//   node tools/page-state-writes.mjs [--json] [--repo-root <checkout>] [--page <file>|-]
//
// With --page it checks that page's assignments and nothing around it. Findings are for a person to read and never
// change the exit code. Exit 0 when the check ran, 2 for a usage error, 3 when Node's bundled parser is unavailable
// (the reason is on stderr). Like tools/index-html-unresolved-names.mjs, whose parser and scope analysis this uses, it
// runs itself again with --expose-internals when it needs to.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Analyzer, EXIT_PARSER_UNAVAILABLE, loadAcorn, scanHtml } from './index-html-unresolved-names.mjs';
import { mergeBaseWithMain } from './page-debt.mjs';

export const STAGE = 'src/workbench-state/stage.mjs';
const PAGE = 'index.html';
// Code that several families share, and so no family's own module.
const SHARED = 'src/page/shared.mjs';
const PAGE_MODULES = 'src/page/';
// What a file's text must hold for it to import the stage, or a page module from outside src/page/.
const MENTIONS = ['stage.mjs', PAGE_MODULES, './page/'];
// The folders whose files may import both: the page's modules, and the files the page's Workbench is composed from. Those
// ask the page by name only for what it declares itself, and tools/workbench-host-check.mjs sends them here for the rest.
const PLACES = [PAGE_MODULES, 'src/workbench-host/', 'src/workbench-wiring/'];
const mayImport = file => file === PAGE || file === STAGE || PLACES.some(place => file.startsWith(place));
const isTest = file => /(^|\/)tests\//.test(file) || /\.test\.\w+$/.test(file);

// The shared analysis reads `x++` as a read; here it is an assignment.
class WriteAnalyzer extends Analyzer {
  visit(node, scope) {
    if (node?.type === 'UpdateExpression') this.visitAssignmentTarget(node.argument, scope); else super.visit(node, scope);
  }
}

/** What the stage holds: created-once names with their starting values, and replaced names with their setters. */
export function describeStage(stage) {
  const replaced = new Map();
  for (const name of Object.keys(stage)) {
    const setter = `set${name[0].toUpperCase()}${name.slice(1)}`;
    if (typeof stage[setter] === 'function') replaced.set(name, setter);
  }
  return { createdOnce: new Map(stage.stageNames.map(name => [name, stage[name]])), replaced };
}
const namesOf = ({ createdOnce, replaced }) => [...replaced.keys(), ...createdOnce.keys()];

const lineAt = (text, offset) => { let line = 1; for (let i = text.indexOf('\n'); i >= 0 && i < offset; i = text.indexOf('\n', i + 1)) line += 1; return line; };
const show = value => value === undefined ? 'no value' : JSON.stringify(value);
const list = names => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/** The module-level names a program uses: name -> offsets, those that assign it and those that read it. */
function usesOfModuleNames(program) {
  const analyzer = new WriteAnalyzer(), module = analyzer.scope('module', null), writes = new Map(), reads = new Map();
  for (const statement of program.body) analyzer.visit(statement, module);
  for (const scope of analyzer.scopes) for (const ref of scope.refs) {
    let owner = scope; while (owner && !owner.names.has(ref.name)) owner = owner.parent;
    if (owner !== module) continue;
    const uses = ref.write ? writes : reads;
    uses.set(ref.name, [...uses.get(ref.name) ?? [], ref.node.start]);
  }
  return { writes, reads };
}

// The names a program gives to the stage's publishStage, or null when a call does not write them out.
function handedOver(program, reads) {
  const names = new Set(), calls = new Set();
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration' || importedPath(PAGE, statement.source) !== STAGE) continue;
    for (const { imported, local } of statement.specifiers) if (imported?.name === 'publishStage') for (const at of reads.get(local.name) ?? []) calls.add(at);
  }
  for (const node of nodes(program)) {
    if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier' || !calls.has(node.callee.start)) continue;
    const given = node.arguments[0];
    if (given?.type !== 'ObjectExpression' || given.properties.some(property => property.type !== 'Property' || property.computed)) return null;
    for (const { key } of given.properties) names.add(key.name ?? key.value);
  }
  return names;
}

/** Every finding in the module scripts of `html`, in the order of their first line, and how many of the stage's names
 * the scripts declare or import: a name the page no longer has is not checked here. */
export function findStateWrites(html, { createdOnce, replaced }, { acorn = loadAcorn(), file = PAGE } = {}) {
  const findings = [], declared = new Set(), imported = new Set();
  const add = (kind, name, lines, text) => findings.push({ kind, name, lines, message: text(lines.map(line => `${file}:${line}`).join(' and ')) });
  for (const script of scanHtml(html).scripts.filter(script => script.kind === 'module')) {
    const line = offset => lineAt(html, script.start + offset);
    let program;
    try { program = acorn.parse(html.slice(script.start, script.end), { ecmaVersion: 'latest', sourceType: 'module' }); }
    catch (error) { add('parse-error', null, [line(error.pos ?? 0)], at => `the module at ${at} does not parse, so it was not checked: ${error.message}; fix the script`); continue; }
    const { writes, reads } = usesOfModuleNames(program), declaredHere = new Map();

    for (const statement of program.body) {
      if (statement.type === 'ImportDeclaration' && importedPath(PAGE, statement.source) === STAGE) {
        for (const specifier of statement.specifiers) {
          const name = specifier.imported?.name, at = writes.get(specifier.local.name);
          if (replaced.has(name)) imported.add(name);
          if (!at) continue;
          add('direct-assignment', name ?? specifier.local.name, at.map(line), where => `${where} assigns ${specifier.local.name}, which the page imports from ${STAGE}, so the line throws when it runs; `
            + (replaced.has(name) ? `call ${replaced.get(name)}(value) instead` : 'the stage has no setter for it: export one there and call it'));
        }
      }
      if (statement.type !== 'VariableDeclaration') continue;
      for (const { id, init } of statement.declarations) {
        if (id.type !== 'Identifier' || !createdOnce.has(id.name)) continue;
        const name = id.name, at = writes.get(name) ?? [];
        declared.add(name); declaredHere.set(name, id.start);
        const empty = !init || (init.type === 'Identifier' && init.name === 'undefined');
        const plain = statement.kind === 'let' && (empty || init.type === 'Literal');   // started empty, assigned later
        const assigned = plain ? at : [id.start, ...at];
        if (assigned.length > 1) add('second-assignment', name, assigned.map(line), where => `${name} is handed to the stage as created once, but ${where} each give it a value, and code that imported it keeps the first; `
          + `assign it once, or make it replaced state: export it with a setter from ${STAGE}, import both in the page and call the setter at each assignment`);
        const starts = plain && !empty ? init.value : undefined;
        if (!Object.is(starts, createdOnce.get(name))) add('start-differs', name, [line(id.start)], where => `${name} starts at ${show(starts)} at ${where} and at ${show(createdOnce.get(name))} in ${STAGE}; start it at the same value there`);
      }
    }
    const handed = handedOver(program, reads);
    if (handed) for (const [name, start] of declaredHere) if (!handed.has(name)) add('not-handed-over', name, [line(start)], where => `${where} declares ${name}, which ${STAGE} holds as created once, and the page never hands it over, so `
      + `code that imported it always reads ${show(createdOnce.get(name))}; call publishStage({${name}}) after the line that creates it`);
  }
  return { findings: findings.sort((a, b) => a.lines[0] - b.lines[0]), declared: declared.size, imported: imported.size };
}

// The repository path that an import written in `file` names, or null for a package or a path computed from parts.
function importedPath(file, source) {
  const written = source?.type === 'Literal' ? source.value : source?.type === 'TemplateLiteral' ? source.quasis[0].value.cooked : null;
  const plain = typeof written === 'string' ? written.replace(/[?#].*$/s, '') : '';
  if (plain.startsWith('/')) return path.posix.normalize(plain).slice(1);
  return plain.startsWith('.') ? path.posix.join(path.posix.dirname(file), plain) : null;
}

function* nodes(node) {
  if (typeof node.type === 'string') yield node;
  for (const child of Object.values(node)) if (child && typeof child === 'object') yield* nodes(child);
}

/** How one file uses the stage: the lines that import it, the names it reads from it, and whether it takes the stage as
 * a whole object, so that the names are not known. Also the page modules it imports: path -> lines. */
export function stageUse(file, text, { acorn = loadAcorn() } = {}) {
  const lines = [], reads = new Set(), pageModules = new Map(); let whole = false;
  const scripts = file.endsWith('.html') ? scanHtml(text).scripts.filter(({ kind }) => kind === 'module' || kind === 'classic') : [{ start: 0, end: text.length }];
  for (const { start, end } of scripts) {
    const source = text.slice(start, end);
    if (!MENTIONS.some(text => source.includes(text))) continue;
    let program;
    try { program = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module' }); }
    catch (error) {
      try { program = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true }); }
      catch { throw Object.assign(error, { line: lineAt(text, start + (error.pos ?? 0)) }); }
    }
    let used;
    for (const node of nodes(program)) {
      if (!/^(Import(Declaration|Expression)|Export(Named|All)Declaration)$/.test(node.type)) continue;
      const imports = importedPath(file, node.source), line = lineAt(text, start + node.start);
      if (imports?.startsWith(PAGE_MODULES)) pageModules.set(imports, [...pageModules.get(imports) ?? [], line]);
      if (imports !== STAGE) continue;
      lines.push(line);
      if (node.type === 'ImportExpression' || node.type === 'ExportAllDeclaration') whole = true;
      else if (node.type === 'ExportNamedDeclaration') for (const { local } of node.specifiers) reads.add(local.name ?? local.value);
      else for (const specifier of node.specifiers) {
        if (!(used ??= usesOfModuleNames(program).reads).has(specifier.local.name)) continue;
        if (specifier.type === 'ImportSpecifier') reads.add(specifier.imported.name ?? specifier.imported.value); else whole = true;
      }
    }
  }
  return { file, lines, reads, whole, pageModules };
}

function git(root, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/.test(name)));
  const run = spawnSync('git', ['-C', root, ...args], { env, encoding: 'utf8', maxBuffer: Infinity });
  return { status: run.status, stdout: run.stdout ?? '', why: run.error?.message ?? (run.stderr.trim().split('\n')[0] || `git ${args[0]} exited ${run.status}`) };
}

// Every file but the page, the stage and the tests that imports the stage: in the working tree, committed or not, or in
// one commit. In the working tree, those that import a page module too. `unchecked` are those that do not parse.
function stageUsers(root, commit, acorn) {
  const found = git(root, ['grep', '-l', '-z', '-F', ...(commit ? [] : ['--untracked']), ...(commit ? MENTIONS.slice(0, 1) : MENTIONS).flatMap(text => ['-e', text]), ...(commit ? [commit] : []), '--', '*.mjs', '*.js', '*.cjs', '*.html']);
  if (found.status !== 0 && found.status !== 1) throw Error(found.why);
  const users = [], unchecked = [];
  for (const entry of found.stdout.split('\0').filter(Boolean)) {
    const file = commit ? entry.slice(commit.length + 1) : entry;
    if (file === PAGE || file === STAGE || isTest(file)) continue;
    const text = commit ? git(root, ['show', `${commit}:${file}`]).stdout : fs.readFileSync(path.join(root, file), 'utf8');
    try { const use = stageUse(file, text, { acorn }); if (use.lines.length || use.pageModules.size) users.push(use); }
    catch (error) { unchecked.push({ file, line: error.line, why: error.message }); }
  }
  return { users, unchecked };
}
// A file that may not import the stage is reported for that, and is no reader: one such import would hide every name
// that has none.
const allowed = users => users.filter(user => mayImport(user.file));
const withoutReader = (names, readers) => readers.some(reader => reader.whole) ? [] : names.filter(name => !readers.some(reader => reader.reads.has(name)));

// The names that had no reader where this branch left main; none when main had no stage.
async function withoutReaderOnMain(root, acorn) {
  const base = mergeBaseWithMain(root);
  if (!base.sha) return { unavailable: base.unavailable };
  const text = git(root, ['show', `${base.sha}:${STAGE}`]);
  if (text.status !== 0) return { sha: base.sha, names: [] };
  try {
    const stage = describeStage(await import(`data:text/javascript,${encodeURIComponent(text.stdout)}`));
    return { sha: base.sha, names: withoutReader(namesOf(stage), allowed(stageUsers(root, base.sha, acorn).users)) };
  } catch (error) { return { unavailable: `the stage at ${base.sha.slice(0, 8)} could not be read: ${error.message}` }; }
}

/** What the files around the page do with the stage: who imports it, and which of its names they read. */
export async function findStageUse(root, stage, { acorn = loadAcorn() } = {}) {
  const findings = [], notes = [], names = namesOf(stage);
  let users, unchecked;
  try { ({ users, unchecked } = stageUsers(root, null, acorn)); }
  catch (error) { return { findings: [{ kind: 'not-checked', message: `the files that import ${STAGE} or a page module were not checked: ${error.message}; run this in a Git checkout` }], notes, read: null }; }
  for (const { file, line, why } of unchecked) findings.push({ kind: 'parse-error', file, lines: [line], message: `${file}:${line} does not parse, so what it imports from ${STAGE} or ${PAGE_MODULES} was not checked: ${why}; fix the file` });
  for (const { file, lines, pageModules } of users.filter(user => !mayImport(user.file))) {
    for (const [imports, at] of [...(lines.length ? [[STAGE, lines]] : []), ...pageModules]) {
      findings.push({ kind: 'outside-import', file, lines: at, imports, message: `${at.map(line => `${file}:${line}`).join(' and ')} imports ${imports}, which only ${[PAGE, ...PLACES.slice(0, -1)].join(', ')} and ${PLACES.at(-1)} may; `
        + 'in an experiment, reach the scene through host; in any other module, take what it needs as an argument' });
    }
  }
  const readers = allowed(users), unread = withoutReader(names, readers);
  if (unread.length) {
    const main = await withoutReaderOnMain(root, acorn), before = new Set(main.names ?? []);
    const fresh = unread.filter(name => !before.has(name)), old = unread.filter(name => before.has(name));
    if (fresh.length) findings.push({ kind: 'no-reader', names: fresh, message: `no module outside the page reads ${list(fresh)} from ${STAGE}; `
      + (main.sha ? `this branch leaves ${fresh.length === 1 ? 'that name' : `those ${fresh.length} names`} without a reader since its merge-base with main ${main.sha.slice(0, 8)}; ` : `which of them main already had is unknown (${main.unavailable}); `)
      + 'take a name out of the stage and out of the page\'s hand-over until the change that brings its first reader' });
    if (old.length) notes.push({ kind: 'no-reader', names: old, message: `no module outside the page reads ${list(old)}, and none did at the merge-base with main ${main.sha.slice(0, 8)}` });
  }
  for (const { file } of readers.filter(reader => reader.whole)) notes.push({ kind: 'whole-stage', file, message: `${file} takes ${STAGE} as a whole object, so which names it reads is not known, and every name counts as read; import them by name` });
  for (const { file, reads } of readers.filter(reader => reader.file.startsWith('src/page/') && reader.file !== SHARED)) {
    const alone = names.filter(name => reads.has(name) && !readers.some(reader => reader.file !== file && (reader.whole || reader.reads.has(name))));
    if (alone.length) notes.push({ kind: 'one-family', names: alone, file, message: `only ${file} reads ${list(alone)}; state that one family alone uses belongs in that family's own module` });
  }
  return { findings, notes, read: names.length - unread.length };
}

/** The page of one checkout. */
export const loadPage = root => fs.readFileSync(path.join(root, PAGE), 'utf8');

/** The stage of one checkout, described. */
export const loadStage = async root => describeStage(await import(pathToFileURL(path.resolve(root, STAGE)).href));

/** The whole report on one page: its own assignments and, when `checkout` is given, the files around it there. */
export async function checkPageState({ html, stage, file = PAGE, checkout = null }, { acorn = loadAcorn() } = {}) {
  const inPage = findStateWrites(html, stage, { acorn, file });
  const around = checkout === null ? { findings: [], notes: [], read: null } : await findStageUse(path.resolve(checkout), stage, { acorn });
  const findings = [...inPage.findings, ...around.findings];
  const summary = `${findings.length} to fix; of the names in ${STAGE}, ${file} declares ${inPage.declared} of ${stage.createdOnce.size} created once and imports ${inPage.imported} of ${stage.replaced.size} replaced`
    + (around.read === null ? '' : `, and modules outside the page read ${around.read} of ${namesOf(stage).length}`);
  return { file, summary, findings, notes: around.notes };
}

export function parseArgs(argv) {
  const args = { json: false, repoRoot: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), page: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--json') { args.json = true; continue; }
    const key = { '--repo-root': 'repoRoot', '--page': 'page' }[argv[i]];
    if (!key) throw Error(`unknown argument ${argv[i]}`);
    if (i + 1 >= argv.length) throw Error(`${argv[i]} requires a value`);
    args[key] = argv[++i];
  }
  return args;
}

const invokedAsMain = (() => { try { return Boolean(process.argv[1]) && fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1])); } catch { return false; } })();
if (invokedAsMain) {
  let acorn, args, html, stage;
  try { acorn = loadAcorn(); } catch (error) {
    if (!process.execArgv.includes('--expose-internals')) {
      const child = spawnSync(process.execPath, ['--expose-internals', ...process.execArgv, ...process.argv.slice(1)], { stdio: 'inherit' });
      process.exit(child.status ?? 1);
    }
    console.error(`parser unavailable: ${error.message}`); process.exit(EXIT_PARSER_UNAVAILABLE);
  }
  try {
    args = parseArgs(process.argv.slice(2));
    if (args.page === '-') { const chunks = []; for await (const chunk of process.stdin) chunks.push(chunk); html = Buffer.concat(chunks).toString('utf8'); }
    else html = args.page === null ? loadPage(args.repoRoot) : fs.readFileSync(args.page, 'utf8');
    stage = await loadStage(args.repoRoot);
  } catch (error) { console.error(error.message); process.exit(2); }
  const file = args.page === null || args.page === '-' ? PAGE : args.page;
  const report = await checkPageState({ html, stage, file, checkout: args.page === null ? args.repoRoot : null }, { acorn });
  if (args.json) console.log(JSON.stringify(report, null, 1));
  else { for (const finding of report.findings) console.log(finding.message); for (const note of report.notes) console.log(`note: ${note.message}`); console.log(report.summary); }
}
