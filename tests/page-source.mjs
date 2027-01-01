// kaminos-test: node
// tests/helpers/page-source.mjs is where tests get the page's text. The page is
// two files, index.html and the module it starts, and the helper hands them
// back as the one document tests read: the module's text where index.html used
// to carry it. Each case here fails when the helper hands back anything else.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readPageSource } from './helpers/page-source.mjs';

const PAGE = 'index.html', MODULE = 'legacy-page-remainder.mjs';
const thisCheckout = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The loader script index.html ends with; the module sits directly above it.
const LOADER = '<script type="module">\nimport {startScenePage} from \'./src/scene-page-entry.mjs\';\nvoid startScenePage();\n</script>\n';
const inPage = module => `<template id="kaminos-legacy-page-module">\n<script type="module">\n${module}</script>\n</template>\n`;

// A directory standing in for a checkout, holding only the files named.
function withCheckout(files, body) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kaminos-page-source-')));
  try {
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(directory, name), text);
    return body(directory);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('the page comes back as one document, with the module\'s text where index.html carried it', () => {
  const head = '<!DOCTYPE html>\n<body>\n<div id="stage"></div>\n', tail = '<script>var after = 1;</script>\n</body>\n';
  const module = 'import * as THREE from \'three\';\nconst page = 1;\nwindow.kaminos = page;\n';
  withCheckout({ [PAGE]: head + LOADER + tail, [MODULE]: module }, root => {
    assert.equal(readPageSource({ root }), head + inPage(module) + LOADER + tail);
  });
});

test('this checkout\'s page comes back whole: every byte of both files, and nothing else but the module\'s four tag lines', () => {
  const page = fs.readFileSync(path.join(thisCheckout, PAGE)), module = fs.readFileSync(path.join(thisCheckout, MODULE));
  const text = readPageSource();
  assert.equal(typeof text, 'string');
  const carried = inPage(module.toString('utf8'));
  const at = text.indexOf(carried);
  assert.notEqual(at, -1, 'the module\'s text, between its tags, is not in what the helper returned');
  assert.equal(text.indexOf(carried, at + 1), -1, 'the module appears more than once');
  const rest = Buffer.from(text.slice(0, at) + text.slice(at + carried.length), 'utf8');
  assert.equal(rest.length, page.length, 'outside the module, the helper returned a different amount of text than index.html holds');
  assert.equal(rest.equals(page), true, 'outside the module, the helper returned text that differs from index.html');
  assert.equal(text.slice(at + carried.length).startsWith('<script type="module">\nimport {startScenePage} from \'./src/scene-page-entry.mjs\';\n'), true, 'the module must sit directly above the loader script');
  assert.equal(readPageSource({ root: thisCheckout }), text, 'naming this checkout must read the same page');
});

test('a named checkout\'s page and module are read, not this checkout\'s', () => {
  const page = `<!DOCTYPE html>\n<title>another checkout</title>\n<p>caf\u00e9 \u2192 \u706b</p>\n${LOADER}`;
  const module = 'const \u706b = \'caf\u00e9\';\n';
  withCheckout({ [PAGE]: page, [MODULE]: module }, root => {
    assert.equal(readPageSource({ root }), page.replace(LOADER, inPage(module) + LOADER));
    assert.notEqual(readPageSource({ root }), readPageSource());
  });
});

test('a stand-in document a test names is read instead of the page, as it is', () => {
  const standIn = '<!DOCTYPE html>\n<p>a copy a test edited</p>\n';
  withCheckout({ 'edited-page.html': standIn, [PAGE]: `the page beside it\n${LOADER}`, [MODULE]: 'const beside = 1;\n' }, root => {
    const file = path.join(root, 'edited-page.html');
    assert.equal(readPageSource({ file }), standIn);
    assert.equal(readPageSource({ root, file }), standIn, 'a named document wins over the checkout\'s page');
    assert.equal(readPageSource({ root, file: undefined }), `the page beside it\n${inPage('const beside = 1;\n')}${LOADER}`, 'no document named means the page');
  });
});

test('a checkout named by a file URL is read, with or without a trailing slash', () => {
  const page = `<!DOCTYPE html>\n<title>a checkout named by URL</title>\n${LOADER}`, module = 'const named = \'by URL\';\n';
  const whole = page.replace(LOADER, inPage(module) + LOADER);
  withCheckout({ [PAGE]: page, [MODULE]: module }, root => {
    assert.equal(readPageSource({ root: pathToFileURL(root) }), whole);
    assert.equal(readPageSource({ root: pathToFileURL(root + path.sep) }), whole);
    assert.throws(() => readPageSource({ root: pathToFileURL(path.join(root, 'absent')) }), error => error.code === 'ENOENT' && error.path === path.join(root, 'absent', PAGE));
  });
  // The way a test names its own checkout.
  assert.equal(readPageSource({ root: new URL('../', import.meta.url) }), readPageSource());
  // A URL that is not a file's is refused; it is not turned into some path.
  assert.throws(() => readPageSource({ root: new URL('https://example.invalid/checkout/') }), TypeError);
});

test('an empty root, or one that is neither a path nor a URL, is refused: it is never read as the working directory', () => {
  // With a page in the working directory, an empty root joined to the page's
  // name would find that page and hand it back as if it had been asked for.
  const cwd = process.cwd();
  withCheckout({ [PAGE]: `the page in the working directory\n${LOADER}`, [MODULE]: 'const here = 1;\n' }, directory => {
    process.chdir(directory);
    try {
      for (const root of ['', null, 0, {}]) {
        assert.throws(() => readPageSource({ root }), error => error instanceof TypeError && /\broot\b/.test(error.message), `root ${JSON.stringify(root)}`);
      }
      // Refused when a stand-in is named as well: the root was still wrong.
      assert.throws(() => readPageSource({ root: '', file: path.join(directory, PAGE) }), error => error instanceof TypeError && /\broot\b/.test(error.message));
    } finally {
      process.chdir(cwd);
    }
  });
});

test('a missing page, module or stand-in is an error, never a shorter text', () => {
  withCheckout({}, root => {
    assert.throws(() => readPageSource({ root }), error => error.code === 'ENOENT' && error.path === path.join(root, PAGE));
    const file = path.join(root, 'absent.html');
    assert.throws(() => readPageSource({ file }), error => error.code === 'ENOENT' && error.path === file);
    assert.throws(() => readPageSource({ file: '' }), error => error.code === 'ENOENT', 'an empty name is a missing document, not a request for the page');
  });
  withCheckout({ [PAGE]: `<!DOCTYPE html>\n${LOADER}` }, root => {
    assert.throws(() => readPageSource({ root }), error => error.code === 'ENOENT' && error.path === path.join(root, MODULE), 'a page without its module file is not the page');
  });
});

test('a page the module cannot be placed in is an error that names what was looked for', () => {
  const module = 'const page = 1;\n';
  const refused = page => withCheckout({ [PAGE]: page, [MODULE]: module }, root => {
    assert.throws(() => readPageSource({ root }), error => /index\.html/.test(error.message) && /scene-page-entry\.mjs/.test(error.message) && error.message.includes(root));
  });
  refused('<!DOCTYPE html>\n<body>no loader script</body>\n');
  refused(`<!DOCTYPE html>\n${LOADER}<p>and again</p>\n${LOADER}`);
  refused(`<!DOCTYPE html>\n<p>mid-line <script type="module">\nimport {startScenePage} from './src/scene-page-entry.mjs';\n</script>\n`);
  // A page that still carries a module template is the old layout, not a page to add a second module to.
  refused(`<!DOCTYPE html>\n${inPage(module)}${LOADER}`);
});

test('a module whose last line has no newline still ends on its own line', () => {
  withCheckout({ [PAGE]: `<!DOCTYPE html>\n${LOADER}`, [MODULE]: 'const page = 1;' }, root => {
    assert.equal(readPageSource({ root }), `<!DOCTYPE html>\n${inPage('const page = 1;\n')}${LOADER}`);
  });
});
