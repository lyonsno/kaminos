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

/**
 * The page's text, as one document.
 *   root  the checkout whose page to read; this one when not given.
 *   file  a stand-in document to read instead, such as a copy a test edited.
 * Throws when the document is not there.
 */
export function readPageSource({ root = thisCheckout, file } = {}) {
  return readFileSync(file ?? join(root, 'index.html'), 'utf8');
}
