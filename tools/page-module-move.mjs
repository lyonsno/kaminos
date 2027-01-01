#!/usr/bin/env node
// Moves the page's inline module out of index.html into a module file the
// page loader starts. Run it on a tree with the current layout; it writes the
// module file, the page without the module, the loader, and (for a module file
// below the repository root) the page-relative import helper.
//
//   node tools/page-module-move.mjs [--root <tree>] [--out <dir>]
//        [--module-path legacy-page-remainder.mjs] [--report <file>]
//
// --root   the tree to read (default: the current directory).
// --out    where to write (default: --root, moving the tree in place).
// --report a JSON account of the run, written on success and on refusal.
//
// The same inputs give the same bytes. Exit 0 when the files are written,
// 1 when the tree is refused (nothing is written), 2 for a usage error.
// What the move does to import specifiers, and how that is checked against a
// parse of the module, is described in tools/page-module-move-core.mjs.

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MODULE_PATH, LOADER_PATHS, MoveRefusal, movePage, verifyRewrite } from './page-module-move-core.mjs';

export const SCHEMA = 'kaminos.page-module-move.v1';

// Reads one tree from disk, moves it and checks the rewrite. Returns the files
// without writing them.
export async function moveTree({ root, modulePath = DEFAULT_MODULE_PATH, esbuild }) {
  const pagePath = join(root, 'index.html');
  if (!existsSync(pagePath)) throw new MoveRefusal('missing-text', `${pagePath} does not exist`);
  const loaders = LOADER_PATHS.filter(path => existsSync(join(root, path)));
  if (loaders.length > 1) throw new MoveRefusal('loader-ambiguous', `page loader found at ${loaders.join(' and ')}`);
  const loaderPath = loaders[0] ?? null;
  const moved = movePage({ pageText: readFileSync(pagePath, 'utf8'), loaderPath, loaderText: loaderPath ? readFileSync(join(root, loaderPath), 'utf8') : null, modulePath });
  const rewrite = await verifyRewrite({ bodyLines: moved.bodyLines, modulePath, esbuild });
  return { moved, rewrite, loaderPath };
}

function usage(message) {
  if (message) process.stderr.write(`${message}\n`);
  process.stderr.write('usage: node tools/page-module-move.mjs [--root <tree>] [--out <dir>] [--module-path <path>] [--report <file>]\n');
  process.exit(2);
}

async function main(argv) {
  const options = { root: '.', out: null, modulePath: DEFAULT_MODULE_PATH, report: null };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index], value = argv[index + 1];
    const take = name => { if (value === undefined) usage(`${flag} needs a value`); options[name] = value; index++; };
    if (flag === '--root') take('root');
    else if (flag === '--out') take('out');
    else if (flag === '--module-path') take('modulePath');
    else if (flag === '--report') take('report');
    else usage(`unknown argument ${flag}`);
  }
  const root = resolve(options.root), out = resolve(options.out ?? options.root);
  const report = { schema: SCHEMA, root, out, modulePath: options.modulePath, status: 'refused', phase: 'read', written: [] };
  const save = () => { if (options.report) { mkdirSync(dirname(resolve(options.report)), { recursive: true }); writeFileSync(resolve(options.report), JSON.stringify(report, null, 1) + '\n'); } };
  try {
    const esbuild = await import('esbuild');
    report.phase = 'move';
    const { moved, rewrite, loaderPath } = await moveTree({ root, modulePath: options.modulePath, esbuild });
    Object.assign(report, { layout: moved.layout, loaderPath, rewrite, moduleLines: moved.bodyLines.length + moved.headerCount, pageLinesBefore: moved.pageLineCount });
    report.phase = 'write';
    for (const [path, text] of Object.entries(moved.files)) {
      mkdirSync(dirname(join(out, path)), { recursive: true });
      writeFileSync(join(out, path), text);
      report.written.push(path);
    }
    report.status = 'moved'; report.phase = 'done'; save();
    process.stdout.write(`moved ${moved.bodyLines.length} module lines to ${options.modulePath} (${rewrite.static} static, ${rewrite.dynamic} literal dynamic, ${rewrite.computed} computed imports rewritten; checked: ${rewrite.verified})\nwrote ${report.written.join(', ')}\n`);
  } catch (error) {
    report.refusal = { code: error.code ?? 'error', message: error.message }; save();
    process.stderr.write(`not moved (${report.refusal.code}, during ${report.phase}): ${error.message}\n`);
    process.exit(error instanceof MoveRefusal ? 1 : 3);
  }
}

// Compared as real paths: started through a link (/tmp is one on macOS) the two
// differ as written, and the tool would exit 0 having done nothing.
const invokedAsMain = (() => { try { return Boolean(process.argv[1]) && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1])); } catch { return false; } })();
if (invokedAsMain) await main(process.argv.slice(2));
