// Where tests get the page's text. A test that needs the text of the page (its
// markup, its styles, or its application module) calls readPageSource() and
// does not read the files itself. This is the one place that knows how the
// page is laid out on disk, so that layout can change without editing every
// test that reads it. A test that imports a module and exercises it is better
// than either (docs/testing.md).
//
// The page is two files: index.html, and legacy-page-remainder.mjs beside it,
// the application module index.html carried in a template until it became a
// file. Tests were written against the one document, so that is what they get:
// index.html with the module's text back between its template and script tags,
// directly above the loader script, where it was.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const thisCheckout = fileURLToPath(new URL('../..', import.meta.url));
const PAGE = 'index.html', MODULE = 'legacy-page-remainder.mjs';
const TEMPLATE = '<template id="kaminos-legacy-page-module">';
// The first two lines of the script that starts the page (src/scene-page-entry.mjs).
const LOADER = '<script type="module">\nimport {startScenePage} from \'./src/scene-page-entry.mjs\';\n';

// The checkout's directory as a path. An empty root is refused: joined to the
// page's name it would read whatever page is in the working directory.
function checkoutDirectory(root) {
  if (root instanceof URL) return fileURLToPath(root);
  if (typeof root === 'string' && root !== '') return root;
  throw new TypeError(`readPageSource: root must be a checkout's directory, as a path or a file URL; got ${root === '' ? 'an empty string' : String(root)}`);
}

/**
 * The page's text, as one document.
 *   root  the checkout whose page to read, as a path or a file URL; this one
 *         when not given.
 *   file  a stand-in document to read instead, as it is, such as a copy a test edited.
 * Throws when a file is not there, when the module cannot be put back in the
 * page (it never returns the page without its module), and when root is empty
 * or is neither a path nor a URL.
 */
export function readPageSource({ root = thisCheckout, file } = {}) {
  const directory = checkoutDirectory(root);
  if (file !== undefined) return readFileSync(file, 'utf8');
  const page = readFileSync(join(directory, PAGE), 'utf8'), module = readFileSync(join(directory, MODULE), 'utf8');
  const starts = [];
  for (let at = page.indexOf(LOADER); at >= 0; at = page.indexOf(LOADER, at + 1)) if (at === 0 || page[at - 1] === '\n') starts.push(at);
  if (starts.length !== 1 || page.includes(TEMPLATE)) {
    throw new Error(`${join(directory, PAGE)}: cannot place ${MODULE} in the page: expected one script that imports startScenePage from './src/scene-page-entry.mjs' and no ${TEMPLATE} (found ${starts.length} and ${page.includes(TEMPLATE) ? 'a template' : 'no template'})`);
  }
  return `${page.slice(0, starts[0])}${TEMPLATE}\n<script type="module">\n${module}${module.endsWith('\n') ? '' : '\n'}</script>\n</template>\n${page.slice(starts[0])}`;
}
