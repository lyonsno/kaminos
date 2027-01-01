#!/usr/bin/env node
// Direct assignments in the page to state that src/workbench-state/stage.mjs holds.
//
// The stage holds two kinds of name, and each can be assigned wrongly in a way that only shows when the line runs:
// - created once: the page declares and assigns it, and hands it over with publishStage. A second assignment in the
//   page leaves every module that imported the name with the first object.
// - replaced: the page imports it and writes it through its setter. Assigning an import throws.
// It also compares what a created-once name starts at in the page with what it starts at in the stage.
//
// It reads what the page's text says and resolves each name through its scopes, so a local of the same name does not
// count. It does not see a write made from another file through an accessor the page hands out, but it counts the
// assignment inside that accessor; and it does not know how often a line runs.
//
//   node tools/page-state-writes.mjs [--json] [--repo-root <checkout>] [--page <file>|-]
//
// Findings are for a person to read and never change the exit code. Exit 0 when the check ran, 2 for a usage error,
// 3 when Node's bundled parser is unavailable (the reason is on stderr). Like tools/index-html-unresolved-names.mjs,
// whose parser and scope analysis this uses, it runs itself again with --expose-internals when it needs to.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Analyzer, EXIT_PARSER_UNAVAILABLE, loadAcorn, scanHtml } from './index-html-unresolved-names.mjs';

export const STAGE = 'src/workbench-state/stage.mjs';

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

const lineAt = (text, offset) => { let line = 1; for (let i = text.indexOf('\n'); i >= 0 && i < offset; i = text.indexOf('\n', i + 1)) line += 1; return line; };
const show = value => value === undefined ? 'no value' : JSON.stringify(value);

/** Every finding in the module scripts of `html`, in the order of their first line, and how many of the stage's names
 * the scripts declare or import: a name the page no longer has is not checked here. */
export function findStateWrites(html, { createdOnce, replaced }, { acorn = loadAcorn(), file = 'index.html' } = {}) {
  const findings = [], declared = new Set(), imported = new Set();
  const add = (kind, name, lines, text) => findings.push({ kind, name, lines, message: text(lines.map(line => `${file}:${line}`).join(' and ')) });
  for (const script of scanHtml(html).scripts.filter(script => script.kind === 'module')) {
    const line = offset => lineAt(html, script.start + offset);
    let program;
    try { program = acorn.parse(html.slice(script.start, script.end), { ecmaVersion: 'latest', sourceType: 'module' }); }
    catch (error) { add('parse-error', null, [line(error.pos ?? 0)], at => `the module at ${at} does not parse, so it was not checked: ${error.message}; fix the script`); continue; }

    const analyzer = new WriteAnalyzer(), module = analyzer.scope('module', null);
    for (const statement of program.body) analyzer.visit(statement, module);
    const writes = new Map();   // module-level name -> offsets that assign it
    for (const scope of analyzer.scopes) for (const ref of scope.refs) {
      if (!ref.write) continue;
      let owner = scope; while (owner && !owner.names.has(ref.name)) owner = owner.parent;
      if (owner === module) writes.set(ref.name, [...writes.get(ref.name) ?? [], ref.node.start]);
    }

    for (const statement of program.body) {
      if (statement.type === 'ImportDeclaration' && statement.source.value.endsWith('workbench-state/stage.mjs')) {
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
        declared.add(name);
        const plain = statement.kind === 'let' && (!init || init.type === 'Literal');   // started empty, assigned later
        const assigned = plain ? at : [id.start, ...at];
        if (assigned.length > 1) add('second-assignment', name, assigned.map(line), where => `${name} is handed to the stage as created once, but ${where} each give it a value, and code that imported it keeps the first; `
          + `assign it once, or make it replaced state: export it with a setter from ${STAGE}, import both in the page and call the setter at each assignment`);
        const starts = plain && init ? init.value : undefined;
        if (!Object.is(starts, createdOnce.get(name))) add('start-differs', name, [line(id.start)], where => `${name} starts at ${show(starts)} at ${where} and at ${show(createdOnce.get(name))} in ${STAGE}; start it at the same value there`);
      }
    }
  }
  return { findings: findings.sort((a, b) => a.lines[0] - b.lines[0]), declared: declared.size, imported: imported.size };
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
    else html = fs.readFileSync(args.page ?? path.join(args.repoRoot, 'index.html'), 'utf8');
    stage = describeStage(await import(pathToFileURL(path.resolve(args.repoRoot, STAGE)).href));
  } catch (error) { console.error(error.message); process.exit(2); }
  const file = args.page === null || args.page === '-' ? 'index.html' : args.page;
  const { findings, declared, imported } = findStateWrites(html, stage, { acorn, file });
  const report = { file, createdOnce: stage.createdOnce.size, declared, replaced: stage.replaced.size, imported, findings };
  if (args.json) console.log(JSON.stringify(report, null, 1));
  else { for (const finding of findings) console.log(finding.message); console.log(`${findings.length} to fix; of the names in ${STAGE}, ${file} declares ${declared} of ${report.createdOnce} created once and imports ${imported} of ${report.replaced} replaced`); }
}
