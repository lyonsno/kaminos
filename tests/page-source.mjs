// kaminos-test: node
// tests/helpers/page-source.mjs is where tests get the page's text. Each case
// here fails when that helper hands back anything but the document asked for.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPageSource } from './helpers/page-source.mjs';

const PAGE = 'index.html';
const thisCheckout = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

test('this checkout\'s page comes back whole: the same bytes the file holds', () => {
  const onDisk = fs.readFileSync(path.join(thisCheckout, PAGE));
  const text = readPageSource();
  assert.equal(typeof text, 'string');
  const returned = Buffer.from(text, 'utf8');
  assert.equal(returned.length, onDisk.length, 'the helper returned a different amount of text than the page holds');
  assert.equal(returned.equals(onDisk), true, 'the helper returned text that differs from the page');
  assert.equal(readPageSource({ root: thisCheckout }), text, 'naming this checkout must read the same page');
});

test('a named checkout\'s page is read, not this checkout\'s', () => {
  const other = '<!DOCTYPE html>\n<title>another checkout</title>\n<p>caf\u00e9 \u2192 \u706b</p>\n';
  withCheckout({ [PAGE]: other }, root => {
    assert.equal(readPageSource({ root }), other);
    assert.notEqual(readPageSource({ root }), readPageSource());
  });
});

test('a stand-in document a test names is read instead of the page', () => {
  const standIn = '<!DOCTYPE html>\n<p>a copy a test edited</p>\n';
  withCheckout({ 'edited-page.html': standIn, [PAGE]: 'the page beside it\n' }, root => {
    const file = path.join(root, 'edited-page.html');
    assert.equal(readPageSource({ file }), standIn);
    assert.equal(readPageSource({ root, file }), standIn, 'a named document wins over the checkout\'s page');
    assert.equal(readPageSource({ root, file: undefined }), 'the page beside it\n', 'no document named means the page');
  });
});

test('a missing page or stand-in is an error, never empty text', () => {
  withCheckout({}, root => {
    assert.throws(() => readPageSource({ root }), error => error.code === 'ENOENT' && error.path === path.join(root, PAGE));
    const file = path.join(root, 'absent.html');
    assert.throws(() => readPageSource({ file }), error => error.code === 'ENOENT' && error.path === file);
    assert.throws(() => readPageSource({ file: '' }), error => error.code === 'ENOENT', 'an empty name is a missing document, not a request for the page');
  });
});
