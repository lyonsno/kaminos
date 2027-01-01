// Where tests get the page's text. A test that needs the text of index.html
// (its markup, its styles, or the application module it carries) calls
// readPageSource() and does not read the file itself. This is the one place
// that knows how the page is laid out on disk, so that layout can change
// without editing every test that reads it. A test that imports a module and
// exercises it is better than either (docs/testing.md).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const thisCheckout = fileURLToPath(new URL('../..', import.meta.url));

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
 *   file  a stand-in document to read instead, such as a copy a test edited.
 * Throws when the document is not there, and when root is empty or is neither
 * a path nor a URL.
 */
export function readPageSource({ root = thisCheckout, file } = {}) {
  const directory = checkoutDirectory(root);
  return readFileSync(file ?? join(directory, 'index.html'), 'utf8');
}
