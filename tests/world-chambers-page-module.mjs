// kaminos-test: node
// The page's world chamber family (src/page/world-chambers.mjs), exercised by calling it. The route tests replace
// assertions in tests/world-chambers-contracts.mjs and tests/finger-juice-contracts.mjs that read the same code
// as index.html text.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  worldChamberReceiptSourceLabel,
  previewBenchPayloadUrlFromRoute,
  sourceFromRoute,
  worldChamberReceiptUrlFromRoute,
  loadWorldChamberReceiptFromUrl,
} from '../src/page/world-chambers.mjs';

const params = query => new URLSearchParams(query);

test('a URL route loads a world chamber receipt by URL or from a server root and path', () => {
  assert.deepEqual(
    worldChamberReceiptUrlFromRoute(params('world_chamber_receipt_url=https%3A%2F%2Fexample.test%2Freceipt.json')),
    { url: 'https://example.test/receipt.json', mode: 'external_url' },
  );
  assert.deepEqual(
    worldChamberReceiptUrlFromRoute(params('world_chamber_receipt_root=lerms-preview&world_chamber_receipt_path=runs%2Freceipt.json')),
    { url: '/api/read?root=lerms-preview&path=runs%2Freceipt.json', mode: 'server_file', root: 'lerms-preview', path: 'runs/receipt.json' },
  );
  assert.equal(worldChamberReceiptUrlFromRoute(params('world_chamber_receipt_root=lerms-preview')), null);
  assert.equal(worldChamberReceiptUrlFromRoute(params('world_chamber=lerms-underhill')), null);
});

test('a URL route loads a Preview Bench payload by URL or from a server root and path', () => {
  assert.deepEqual(
    previewBenchPayloadUrlFromRoute(params('preview_bench_payload_url=%2Fpayloads%2Fbench.json')),
    { url: '/payloads/bench.json', mode: 'external_url' },
  );
  assert.deepEqual(
    previewBenchPayloadUrlFromRoute(params('preview_bench_payload_root=lerms-preview&preview_bench_payload_path=bench%2Fpayload.json')),
    { url: '/api/read?root=lerms-preview&path=bench%2Fpayload.json', mode: 'server_file', root: 'lerms-preview', path: 'bench/payload.json' },
  );
  assert.equal(previewBenchPayloadUrlFromRoute(params('preview_bench_payload_path=bench%2Fpayload.json')), null);
});

test('a route names its source with the requested and the effective URL', t => {
  const saved = globalThis.window;
  t.after(() => { globalThis.window = saved; });
  globalThis.window = { location: { href: 'http://127.0.0.1:8080/index.html?world_chamber=lerms-underhill' } };
  const route = previewBenchPayloadUrlFromRoute(params('preview_bench_payload_root=lerms-preview&preview_bench_payload_path=bench%2Fpayload.json'));
  assert.deepEqual(sourceFromRoute(route), {
    mode: 'server_file',
    label: 'lerms-preview/bench/payload.json',
    requestedUrl: '/api/read?root=lerms-preview&path=bench%2Fpayload.json',
    effectiveUrl: 'http://127.0.0.1:8080/api/read?root=lerms-preview&path=bench%2Fpayload.json',
    root: 'lerms-preview',
    path: 'bench/payload.json',
  });
  assert.equal(sourceFromRoute({ url: 'https://example.test/p.json', mode: 'external_url' }).label, 'https://example.test/p.json');
});

test('a receipt source is labelled by its label, then its URL, then its mode', () => {
  assert.equal(worldChamberReceiptSourceLabel(null), 'receipt unavailable');
  assert.equal(worldChamberReceiptSourceLabel({ label: 'lerms-preview/receipt.json', requestedUrl: '/api/read' }), 'lerms-preview/receipt.json');
  assert.equal(worldChamberReceiptSourceLabel({ requestedUrl: '/api/read', mode: 'server_file' }), '/api/read');
  assert.equal(worldChamberReceiptSourceLabel({ mode: 'fixture' }), 'fixture');
  assert.equal(worldChamberReceiptSourceLabel({}), 'receipt source unknown');
});

test('a receipt that cannot be read is an error, never an empty receipt', async t => {
  const saved = globalThis.fetch;
  t.after(() => { globalThis.fetch = saved; });
  const requested = [];
  const respond = response => { globalThis.fetch = async url => { requested.push(url); return response; }; };

  respond({ ok: true, status: 200, json: async () => ({ schema: 'receipt' }) });
  assert.deepEqual(await loadWorldChamberReceiptFromUrl('/api/read?root=a&path=b'), { schema: 'receipt' });
  assert.deepEqual(requested, ['/api/read?root=a&path=b']);

  respond({ ok: false, status: 404, json: async () => ({}) });
  await assert.rejects(loadWorldChamberReceiptFromUrl('/missing'), /HTTP 404/);

  respond({ ok: true, status: 200, json: async () => ({ error: 'root is not served' }) });
  await assert.rejects(loadWorldChamberReceiptFromUrl('/refused'), /root is not served/);

  respond({ ok: true, status: 200, json: async () => { throw new Error('Unexpected token <'); } });
  await assert.rejects(loadWorldChamberReceiptFromUrl('/html'), /receipt response was not JSON: Unexpected token </);
});
