// Moving the page's inline module into a file, and carrying a branch's page
// change across that move. Text in, text out: no file or git access here.
//
// The move splits index.html at the module's wrapper, writes the body to a
// module file and leaves the rest as the page. A module file below the
// repository root resolves relative specifiers against its own folder, where
// the inline module resolved them against the page, so every line of the body
// goes through one line-local rewrite:
//
//   from './src/a.mjs'        ->  from './a.mjs'          (static import/export)
//   import('./ash/b.mjs')     ->  import('../ash/b.mjs')  (literal dynamic import)
//   import(specifier)         ->  importFromPage(specifier)
//
// The last form keeps a caller-supplied specifier resolving against the page.
// Bare specifiers go through the page's import map and stay as written. A
// module file at the repository root needs none of this and is moved verbatim.
//
// The rewrite is a per-line text rule so that a branch's change can be carried
// across hunk by hunk. `verifyRewrite` checks the rule against a real parse of
// each tree it is applied to and refuses when the two disagree.

import path from 'node:path';

// The module file: at the repository root, beside the page, so the move is
// verbatim. It is what is left of the page's one script while its regions
// leave for modules under src/.
export const DEFAULT_MODULE_PATH = 'legacy-page-remainder.mjs';
export const TEMPLATE_OPEN = '<template id="kaminos-legacy-page-module">';
export const MODULE_OPEN = '<script type="module">';
export const SCRIPT_CLOSE = '</script>';
export const TEMPLATE_CLOSE = '</template>';
export const PAGE_IMPORT_NAME = 'importFromPage';
export const PAGE_IMPORT_FILE = 'page-relative-import.mjs';
export const LOADER_PATHS = ['src/scene-page-entry.mjs', 'scene-page-entry.mjs'];

// A tree the move does not understand. `code` is stable; the message says what
// was found.
export class MoveRefusal extends Error {
  constructor(code, message) { super(message); this.name = 'MoveRefusal'; this.code = code; }
}
// A branch change the port cannot carry hunk by hunk.
export class PortRefusal extends Error {
  constructor(code, message) { super(message); this.name = 'PortRefusal'; this.code = code; }
}

export function splitLines(text, what = 'text') {
  if (typeof text !== 'string') throw new MoveRefusal('missing-text', `${what} is missing`);
  if (text.includes('\r')) throw new MoveRefusal('carriage-return', `${what} contains a carriage return`);
  if (!text.endsWith('\n')) throw new MoveRefusal('no-final-newline', `${what} does not end with a newline`);
  return text.slice(0, -1).split('\n');
}
export const joinLines = lines => lines.map(line => line + '\n').join('');

// Where the module sits in the page. Indices are 0-based into the page's
// lines: wrapper [w1, b1), body [b1, b2), closing wrapper [b2, w2).
export function locateModuleRegion(pageLines, { loaderPresent }) {
  const all = value => pageLines.reduce((found, line, index) => (line === value ? [...found, index] : found), []);
  let w1, b1, layout;
  const templates = all(TEMPLATE_OPEN);
  if (templates.length > 1) throw new MoveRefusal('wrapper-ambiguous', `${templates.length} legacy module templates`);
  if (templates.length === 1) {
    w1 = templates[0]; b1 = w1 + 2; layout = 'template';
    if (pageLines[w1 + 1] !== MODULE_OPEN) throw new MoveRefusal('wrapper-shape', `line ${w1 + 2} after the template tag is not ${MODULE_OPEN}`);
    if (!loaderPresent) throw new MoveRefusal('loader-missing', 'the page has the module template but the tree has no page loader');
  } else {
    // Before the template existed the page ran the module as its one inline
    // module script. With a loader and no template the module has already
    // moved, or the layout is one this script was not written for.
    if (loaderPresent) throw new MoveRefusal('no-inline-module', 'the tree has a page loader but the page has no legacy module template');
    const opens = all(MODULE_OPEN);
    if (opens.length !== 1) throw new MoveRefusal('wrapper-ambiguous', `${opens.length} inline module scripts and no legacy module template`);
    w1 = opens[0]; b1 = w1 + 1; layout = 'inline';
  }
  let b2 = b1;
  while (b2 < pageLines.length && !pageLines[b2].includes('</script')) b2++;
  if (b2 >= pageLines.length) throw new MoveRefusal('wrapper-shape', 'the module script is not closed');
  if (pageLines[b2] !== SCRIPT_CLOSE) throw new MoveRefusal('wrapper-shape', `line ${b2 + 1} closes the module script but is not exactly ${SCRIPT_CLOSE}`);
  let w2 = b2 + 1;
  if (layout === 'template') {
    if (pageLines[w2] !== TEMPLATE_CLOSE) throw new MoveRefusal('wrapper-shape', `line ${w2 + 1} after the module script is not ${TEMPLATE_CLOSE}`);
    w2++;
  }
  if (!pageLines.slice(b1, b2).some(line => /^import\b/.test(line))) throw new MoveRefusal('wrapper-shape', 'the located script has no import statement; it is not the page module');
  return { layout, w1, b1, b2, w2 };
}

// One pattern finds every place the rewrite touches. Alternatives, in order:
// a static specifier (`from '…'` or `import '…'`), a literal dynamic import,
// a dynamic import whose argument is not a string literal.
const SITE = /(?<![.\w$])(?:(from\s*|import\s*)(['"])(\.\.?\/[^'"\\]*)\2|(import\s*\(\s*)(['"])(\.\.?\/[^'"\\]*)\5|(import)(\s*\()(?!\s*['"]))/g;

function eachSite(line, visit) {
  return line.replace(SITE, (match, staticLead, staticQuote, staticSpec, dynamicLead, dynamicQuote, dynamicSpec, keyword, paren, offset) => {
    if (staticSpec !== undefined) return staticLead + staticQuote + visit({ kind: 'static', specifier: staticSpec, offset }) + staticQuote;
    if (dynamicSpec !== undefined) return dynamicLead + dynamicQuote + visit({ kind: 'dynamic', specifier: dynamicSpec, offset }) + dynamicQuote;
    return visit({ kind: 'computed', keyword, offset }) + paren;
  });
}

const ANCHOR = '/kaminos/page/move/anchor';
// A specifier written against the page, re-expressed from the module's folder.
export function rebaseSpecifier(specifier, modulePath) {
  const cut = specifier.search(/[?#]/);
  const file = cut < 0 ? specifier : specifier.slice(0, cut), tail = cut < 0 ? '' : specifier.slice(cut);
  const from = path.posix.join(ANCHOR, path.posix.dirname(modulePath));
  let relative = path.posix.relative(from, path.posix.join(ANCHOR, file));
  if (!relative) throw new MoveRefusal('specifier-shape', `specifier ${specifier} names the module's own folder`);
  if (file.endsWith('/') && !relative.endsWith('/')) relative += '/';
  return (relative.startsWith('../') ? relative : './' + relative) + tail;
}
// The file a page-written specifier names, from the repository root.
export const specifierTarget = (specifier, importerPath = 'index.html') => {
  const file = specifier.replace(/[?#].*$/, '');
  return path.posix.relative(ANCHOR, path.posix.join(ANCHOR, path.posix.dirname(importerPath), file));
};

export function createRewriter(modulePath = DEFAULT_MODULE_PATH) {
  if (path.posix.isAbsolute(modulePath) || modulePath.split('/').includes('..')) throw new MoveRefusal('module-path', `module path ${modulePath} must stay inside the repository`);
  const atRoot = path.posix.dirname(modulePath) === '.';
  const helperPath = atRoot ? null : path.posix.join(path.posix.dirname(modulePath), PAGE_IMPORT_FILE);
  return {
    modulePath, atRoot, helperPath,
    headerLines: atRoot ? [] : [`import {${PAGE_IMPORT_NAME}} from './${PAGE_IMPORT_FILE}';`],
    rewriteLine: atRoot ? line => line : line => eachSite(line, site => (site.kind === 'computed' ? PAGE_IMPORT_NAME : rebaseSpecifier(site.specifier, modulePath))),
  };
}

export const HELPER_TEXT = `// A module under src/ that imports a specifier it was handed resolves it
// against the page, as the page's inline module did. Bare specifiers and
// absolute URLs go to the import map unchanged.
export function pageRelativeSpecifier(specifier, pageBase) {
  const text = String(specifier);
  return /^\\.{0,2}\\//.test(text) ? new URL(text, pageBase).href : text;
}
const pageBase = globalThis.document?.baseURI;
export async function ${PAGE_IMPORT_NAME}(specifier, options) {
  const resolved = pageRelativeSpecifier(specifier, pageBase);
  return options === undefined ? import(resolved) : import(resolved, options);
}
`;

export const LOADER_BEFORE = `// The legacy page stays canonical in its inert template. Choosing the worker
// route must happen before the browser parses or imports that module graph.
export async function startScenePage({document=globalThis.document,location=globalThis.location,
 loadWorker=()=>import('./scene-worker-page-entry.mjs')}={}){
 const address=new URL(location.href);
 if(address.searchParams.get('scene_worker')==='1'){
  const entry=await loadWorker();return entry.startSceneWorkerPage();
 }
 const source=document.getElementById('kaminos-legacy-page-module')?.content?.querySelector('script[type="module"]');
 if(!source?.textContent)throw Error('The ordinary page module is unavailable');
 const script=document.createElement('script');script.type='module';script.textContent=source.textContent;
 document.body.appendChild(script);return {route:'legacy'};
}
`;
// The module still starts as a script element the loader adds, so a failed
// fetch or a throw while it runs reaches the page as the same error events.
export const loaderAfter = moduleSpecifier => `// The ordinary page's module is a file, ${moduleSpecifier.replace(/^(\.\.?\/)+/, '')}: what is left of
// the page's one script while its regions leave for modules under src/.
// Choosing the worker route must happen before the browser fetches or imports
// that module graph.
export async function startScenePage({document=globalThis.document,location=globalThis.location,
 loadWorker=()=>import('./scene-worker-page-entry.mjs'),
 legacyModule=new URL('${moduleSpecifier}',import.meta.url).href}={}){
 const address=new URL(location.href);
 if(address.searchParams.get('scene_worker')==='1'){
  const entry=await loadWorker();return entry.startSceneWorkerPage();
 }
 const script=document.createElement('script');script.type='module';script.src=legacyModule;
 document.body.appendChild(script);return {route:'legacy'};
}
`;
const inlineReplacement = modulePath => `<script type="module" src="./${modulePath}"></script>`;

// The move. `loaderText` is null for a tree from before the loader existed.
// Returns every file the move writes, keyed by repository path.
export function movePage({ pageText, loaderText = null, loaderPath = null, modulePath = DEFAULT_MODULE_PATH }) {
  const pageLines = splitLines(pageText, 'index.html');
  const region = locateModuleRegion(pageLines, { loaderPresent: loaderText !== null });
  const rewriter = createRewriter(modulePath);
  const body = pageLines.slice(region.b1, region.b2);
  if (!rewriter.atRoot) {
    const taken = body.findIndex(line => line.includes(PAGE_IMPORT_NAME));
    if (taken >= 0) throw new MoveRefusal('name-taken', `the module already uses the name ${PAGE_IMPORT_NAME} (page line ${region.b1 + taken + 1})`);
    const meta = body.findIndex(line => /\bimport\s*\.\s*meta\b/.test(line));
    if (meta >= 0) throw new MoveRefusal('import-meta', `the module reads import.meta (page line ${region.b1 + meta + 1}); its value changes when the module becomes a file`);
  }
  const replacement = region.layout === 'inline' ? [inlineReplacement(modulePath)] : [];
  const files = {
    'index.html': joinLines([...pageLines.slice(0, region.w1), ...replacement, ...pageLines.slice(region.w2)]),
    [modulePath]: joinLines([...rewriter.headerLines, ...body.map(rewriter.rewriteLine)]),
  };
  if (rewriter.helperPath) files[rewriter.helperPath] = HELPER_TEXT;
  if (region.layout === 'template') {
    if (loaderText !== LOADER_BEFORE) throw new MoveRefusal('loader-changed', `${loaderPath} is not the loader this script was written against`);
    files[loaderPath] = loaderAfter(rebaseSpecifier('./' + modulePath, loaderPath));
  }
  return { files, region, layout: region.layout, modulePath, bodyLines: body, headerCount: rewriter.headerLines.length, replacementCount: replacement.length, pageLineCount: pageLines.length };
}

// ---- checking the line rule against a parse ----

async function scanImports(esbuild, text, sourcefile) {
  const records = [];
  let result;
  try {
    result = await esbuild.build({
      stdin: { contents: text, sourcefile, loader: 'js', resolveDir: '/' },
      bundle: true, write: false, format: 'esm', platform: 'browser', treeShaking: false, logLevel: 'silent',
      logOverride: { 'unsupported-dynamic-import': 'warning' },
      plugins: [{ name: 'page-module-scan', setup(build) {
        build.onResolve({ filter: /.*/ }, args => {
          if (args.kind === 'entry-point') return undefined;
          records.push({ kind: args.kind, path: args.path });
          return { path: args.path, external: true };
        });
      } }],
    });
  } catch (error) {
    const first = error.errors?.[0];
    throw new MoveRefusal('module-does-not-parse', first ? `${sourcefile}:${first.location?.line}: ${first.text}` : String(error.message || error));
  }
  const computedLines = result.warnings.filter(warning => warning.id === 'unsupported-dynamic-import').map(warning => warning.location.line);
  return { records, computedLines };
}
const relativeSpecifier = specifier => /^\.\.?\//.test(specifier);

// Refuses unless the line rule and the parser agree about the module. Each
// place the rule would touch is first swapped for a unique marker import; the
// parser must then read every marker as an import of the expected kind (so the
// rule touched no string or comment) and must read no other relative import
// (so the rule missed none). Then the moved module must import exactly the
// files the page's module did, and must have no dynamic import left whose
// argument the parser cannot read as a literal.
export async function verifyRewrite({ bodyLines, modulePath = DEFAULT_MODULE_PATH, esbuild }) {
  const rewriter = createRewriter(modulePath);
  const counts = { static: 0, dynamic: 0, computed: 0 };
  if (rewriter.atRoot) return { ...counts, verified: 'verbatim' };
  const markers = new Map();
  const marked = bodyLines.map((line, index) => eachSite(line, site => {
    counts[site.kind]++;
    const marker = `./__kaminos_page_move_${markers.size}__`;
    markers.set(marker, { ...site, line: index + 1 });
    // `import(x)` becomes `import('marker').then(x)`: still one call expression
    // wherever the original was one, and a syntax error anywhere else.
    return site.kind === 'computed' ? `import('${marker}').then` : marker;
  }));
  const markedScan = await scanImports(esbuild, joinLines(marked), 'index.html.module.js');
  const seen = new Map(markedScan.records.map(record => [record.path, record.kind]));
  for (const [marker, site] of markers) {
    const kind = seen.get(marker), wanted = site.kind === 'static' ? 'import-statement' : 'dynamic-import';
    if (kind !== wanted) throw new MoveRefusal('rewrite-not-an-import', `module line ${site.line}: the ${site.kind} import rule matches here but the parser ${kind ? `reads it as ${kind}` : 'does not read an import'}`);
  }
  for (const record of markedScan.records) {
    if (!markers.has(record.path) && relativeSpecifier(record.path)) throw new MoveRefusal('import-missed', `the parser reads ${record.kind} ${record.path}, which the rewrite rule does not match`);
  }
  // Imports the rule hands to the page-relative helper are not the parser's to
  // resolve, before or after; compare everything else.
  const handed = bodyLines.map(line => eachSite(line, site => (site.kind === 'computed' ? PAGE_IMPORT_NAME : site.specifier)));
  const targets = (records, importer) => [...new Set(records.map(record => `${record.kind} ${relativeSpecifier(record.path) ? specifierTarget(record.path, importer) : record.path}`))].sort();
  const before = await scanImports(esbuild, joinLines(handed), 'index.html.module.js');
  const after = await scanImports(esbuild, joinLines([...rewriter.headerLines, ...bodyLines.map(rewriter.rewriteLine)]), modulePath);
  if (after.computedLines.length) throw new MoveRefusal('computed-import-left', `the moved module still has a computed dynamic import at line ${after.computedLines[0]}`);
  const wanted = [...new Set([...targets(before.records, 'index.html'), `import-statement ${rewriter.helperPath}`])].sort();
  const got = targets(after.records, modulePath);
  if (wanted.join('\n') !== got.join('\n')) {
    const lost = wanted.filter(entry => !got.includes(entry)), gained = got.filter(entry => !wanted.includes(entry));
    throw new MoveRefusal('import-targets-changed', `the moved module imports different files: lost [${lost.join(', ')}] gained [${gained.join(', ')}]`);
  }
  return { ...counts, verified: 'parser', importTargets: got.length };
}

// ---- carrying a branch's page change across the move ----

// Hunks of a zero-context unified diff of one file.
export function parseZeroContextDiff(diffText) {
  const hunks = [];
  let hunk = null;
  for (const line of diffText.split('\n')) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      hunk = { oldStart: +header[1], oldCount: header[2] === undefined ? 1 : +header[2], newStart: +header[3], newCount: header[4] === undefined ? 1 : +header[4], removed: [], added: [] };
      hunks.push(hunk);
    } else if (line.startsWith('\\')) {
      throw new PortRefusal('no-final-newline', 'the diff changes the final newline of the page');
    } else if (hunk && line.startsWith('-') && hunk.removed.length < hunk.oldCount) hunk.removed.push(line.slice(1));
    else if (hunk && line.startsWith('+') && hunk.added.length < hunk.newCount) hunk.added.push(line.slice(1));
    else if (hunk && line.startsWith(' ')) throw new PortRefusal('diff-has-context', 'the port reads a zero-context diff');
  }
  for (const each of hunks) {
    if (each.removed.length !== each.oldCount || each.added.length !== each.newCount) throw new PortRefusal('diff-truncated', `hunk at page line ${each.oldStart} is incomplete`);
  }
  return hunks;
}

const sameLines = (a, b) => a.length === b.length && a.every((line, index) => line === b[index]);
function onlyBlock(lines, block, from, what) {
  const starts = [];
  for (let index = from; index + block.length <= lines.length; index++) if (sameLines(lines.slice(index, index + block.length), block)) starts.push(index);
  if (starts.length !== 1) throw new PortRefusal('wrapper-edited', `the change rewrites the lines around the module's ${what} tags and does not keep them exactly once`);
  return starts[0];
}

// Re-expresses a branch's change to the page as changes to the moved files.
// `moved` is the move applied to the branch's base; `hunks` is the zero-context
// diff from the base page to the branch page. Nothing here reads the branch
// page: each hunk is placed by its position against the base and its lines are
// rewritten one at a time. `rewriteLine` is replaceable so a check can confirm
// that a port which skips the rewrite is caught.
export function portPageChange({ basePageText, hunks, moved, rewriteLine = createRewriter(moved.modulePath).rewriteLine }) {
  const base = splitLines(basePageText, 'base index.html');
  const { w1, b1, b2, w2 } = moved.region;
  const pageEdits = [], moduleEdits = [], moduleSource = [];
  const pageAt = index => (index <= w1 ? index : index - (w2 - w1) + moved.replacementCount);
  const moduleAt = index => index - b1 + moved.headerCount;
  const page = (start, end, added) => pageEdits.push({ at: pageAt(start), expect: base.slice(start, end), add: added });
  const module = (start, end, added) => {
    moduleSource.push(...base.slice(start, end), ...added);
    moduleEdits.push({ at: moduleAt(start), expect: base.slice(start, end).map(rewriteLine), add: added.map(rewriteLine) });
  };
  for (const hunk of hunks) {
    const start = hunk.oldCount ? hunk.oldStart - 1 : hunk.oldStart, end = start + hunk.oldCount;
    if (!sameLines(base.slice(start, end), hunk.removed)) throw new PortRefusal('base-mismatch', `the diff does not describe the base page at line ${hunk.oldStart}`);
    if (!hunk.oldCount) {
      if (start <= w1 || start >= w2) page(start, start, hunk.added);
      else if (start >= b1 && start <= b2) module(start, start, hunk.added);
      else throw new PortRefusal('wrapper-edited', `the change adds lines between the module's wrapper tags (page line ${hunk.oldStart})`);
      continue;
    }
    if (end <= w1 || start >= w2) { page(start, end, hunk.added); continue; }
    if (start >= b1 && end <= b2) { module(start, end, hunk.added); continue; }
    // The hunk runs across a wrapper. It can be carried when it covers the
    // whole wrapper and its new lines keep those tags exactly once.
    const coversOpen = start < b1, coversClose = end > b2;
    if (coversOpen && (start > w1 || end < b1)) throw new PortRefusal('wrapper-edited', `the change rewrites part of the module's opening tags (page line ${hunk.oldStart})`);
    if (coversClose && (end < w2 || start > b2)) throw new PortRefusal('wrapper-edited', `the change rewrites part of the module's closing tags (page line ${hunk.oldStart})`);
    let added = hunk.added, bodyFrom = start;
    if (coversOpen) {
      const open = onlyBlock(added, base.slice(w1, b1), 0, 'opening');
      page(start, w1, added.slice(0, open));
      added = added.slice(open + (b1 - w1)); bodyFrom = b1;
    }
    if (coversClose) {
      const close = onlyBlock(added, base.slice(b2, w2), 0, 'closing');
      module(bodyFrom, b2, added.slice(0, close));
      page(w2, end, added.slice(close + (w2 - b2)));
    } else module(bodyFrom, end, added);
  }
  const apply = (text, edits, what) => {
    const lines = splitLines(text, what);
    // Last position first, so earlier positions stay valid. Two edits can land
    // on one line of the moved page (one before the module, one after it); the
    // later hunk goes in first so the earlier hunk's lines end up above it.
    const ordered = edits.map((edit, order) => ({ ...edit, order })).sort((a, b) => b.at - a.at || b.order - a.order);
    for (const edit of ordered) {
      if (!sameLines(lines.slice(edit.at, edit.at + edit.expect.length), edit.expect)) throw new PortRefusal('moved-mismatch', `${what} line ${edit.at + 1} is not what the change expects to replace`);
      lines.splice(edit.at, edit.expect.length, ...edit.add);
    }
    return joinLines(lines);
  };
  return {
    files: { ...moved.files, 'index.html': apply(moved.files['index.html'], pageEdits, 'moved index.html'), [moved.modulePath]: apply(moved.files[moved.modulePath], moduleEdits, moved.modulePath) },
    pageHunks: pageEdits.length, moduleHunks: moduleEdits.length,
    // The branch's own lines, as written against the page, that went to the module file.
    moduleSource,
  };
}

// The first place two texts differ, for a report.
export function firstDifference(a, b) {
  if (a === b) return null;
  const left = a.split('\n'), right = b.split('\n');
  let index = 0;
  while (index < left.length && index < right.length && left[index] === right[index]) index++;
  return { line: index + 1, left: left[index] ?? null, right: right[index] ?? null, leftLines: left.length, rightLines: right.length };
}
