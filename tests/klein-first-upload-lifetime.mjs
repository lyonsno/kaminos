// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import { createKleinApp } from '../models/flux2-klein/klein-app.js';
import { KleinTextEncoder } from '../models/flux2-klein/klein-text-encoder.js';
import { KleinTransformer } from '../models/flux2-klein/klein-transformer.js';
import { createAppGpuHost } from '../src/app-gpu-host.mjs';
import * as kit from '../webgpu-inference-kit/src/core.js';

globalThis.GPUBufferUsage ??= { STORAGE: 128, COPY_DST: 8 };
const bundle = file => ({ file, bytes: 4, tensors: [] });
const files = {
  'te/manifest.json': { config: { hidden_size: 8, num_attention_heads: 2, num_key_value_heads: 1, intermediate_size: 16 },
    layers: 3, taps: [0], tokenizer: { file: 'tokenizer.json' },
    bundles: { layer00: bundle('a'), layer01: bundle('b'), layer02: bundle('c') } },
  'te/tokenizer.json': { model: { type: 'BPE', vocab: {}, merges: [] }, added_tokens: [] },
  'dit/manifest.json': { config: { num_attention_heads: 2, attention_head_dim: 128, mlp_ratio: 3 },
    bundles: { globals: bundle('a'), double00: bundle('b'), double01: bundle('c') } },
  'vae/manifest.json': { bundle: bundle('vae') },
};

// Lean residency skips the initial text weights. Both paths use the real pipeline
// and stop in loadBundles, before any shader compilation or generation.
for (const [residency, part, Model] of [['all', 'textEncoder', KleinTextEncoder], ['lean', 'transformer', KleinTransformer]]) {
  for (const failAt of [1, 2, 3]) test(`Klein ${part} retains failed upload ${failAt} through retirement`, async t => {
    t.mock.method(globalThis, 'fetch', async url => {
      if (files[url]) return Response.json(files[url]);
      assert.ok(['te', 'dit'].includes(url.split('/')[0]));
      return new Response(new Uint8Array(4));
    });
    const write = Error('bundle write failed'), fence = Error('unconfirmed upload'), cleanup = Error('destroy failed');
    const buffers = [], writes = [];
    let attempts = 0, held;
    const device = {
      features: new Set(['shader-f16']), lost: new Promise(() => {}), destroy() { assert.fail('borrowed device'); },
      createBuffer({ size }) {
        const buffer = { size, released: 0, destroy() {
          if (++attempts === 2 && failAt === 3) throw cleanup;
          this.released++;
        } };
        buffers.push(buffer);
        return buffer;
      },
      queue: {
        writeBuffer(buffer) {
          held ??= host.unsettledRuns();
          if (writes.push(buffer) === failAt) throw write;
        },
        async onSubmittedWorkDone() { throw fence; },
        submit() { assert.fail('unexpected inference'); },
      },
    };
    const host = createAppGpuHost({ sharedGpu: { device }, kit });
    const session = await host.session();
    const app = await createKleinApp({ session, foreground: host, load: false,
      pipelineOptions: { residency, cacheWeights: false, textEncoderUrl: 'te', transformerUrl: 'dit', vaeUrl: 'vae' } });
    await assert.rejects(app.load(), e => e.gpuRouteHeld && e.errors.includes(write) && e.errors.includes(fence));
    assert.ok(app.pipeline[part] instanceof Model);
    assert.equal(buffers.length, failAt);
    assert.deepEqual(writes, buffers);
    assert.equal(held.length, 1);
    assert.deepEqual(host.unsettledRuns(), held);
    await assert.rejects(app.destroy(), { gpuRouteHeld: true });
    let heldOnFailure = host.unsettledRuns();
    await assert.rejects(host.retire(), { gpuRouteHeld: true });

    const entered = Promise.withResolvers(), covering = Promise.withResolvers();
    device.queue.onSubmittedWorkDone = () => { entered.resolve(); return covering.promise; };
    const retiring = app.destroy();
    await entered.promise;
    assert.deepEqual(host.unsettledRuns(), held);
    assert.equal(attempts, 0, 'no buffer may be destroyed before coverage');
    covering.resolve();
    if (failAt === 3) {
      await assert.rejects(retiring, e => e === cleanup || e.errors?.includes(cleanup));
      heldOnFailure = host.unsettledRuns();
      await app.destroy();
    } else await retiring;
    assert.deepEqual({ heldOnFailure, releases: buffers.map(b => b.released) },
      { heldOnFailure: held, releases: Array(failAt).fill(1) });
    assert.deepEqual(host.unsettledRuns(), []);
    assert.deepEqual(session.snapshot().routes, []);
    assert.equal(session.snapshot().status, 'active');
    await host.retire();
  });
}
