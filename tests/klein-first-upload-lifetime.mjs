// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import { createKleinApp } from '../models/flux2-klein/klein-app.js';
import { KleinPipeline } from '../models/flux2-klein/klein-pipeline.js';
import { Flux3Pipeline } from '../models/flux3-klein/flux3-pipeline.js';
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

test('retiring in a bundle fetch retains the upload until disposal actually succeeds', async t => {
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async url => {
    if (files[url]) return Response.json(files[url]);
    if (url === 'te/a') return new Response(new Uint8Array(4));
    assert.equal(url, 'te/b');
    entered.resolve();
    await resume.promise;
    return new Response(null, { status: 503 });
  });
  let attempts = 0;
  const device = {
    features: new Set(['shader-f16']), lost: new Promise(() => {}),
    createBuffer: () => ({ destroy() { if (!attempts++) throw Error('cleanup refused'); } }),
    queue: { submit() {}, writeBuffer() {}, async onSubmittedWorkDone() {} },
  };
  const host = createAppGpuHost({ sharedGpu: { device }, kit });
  const session = await host.session();
  const app = await createKleinApp({ session, foreground: host, load: false,
    pipelineOptions: { cacheWeights: false, textEncoderUrl: 'te', transformerUrl: 'dit', vaeUrl: 'vae' } });
  const loading = app.load();
  await entered.promise;
  const held = host.unsettledRuns();
  assert.equal(held.length, 1);
  const closing = app.destroy();
  resume.resolve();
  await assert.rejects(loading, /te\/b: 503/);
  await assert.rejects(closing);
  assert.equal(attempts, 1);
  assert.deepEqual(host.unsettledRuns(), held);
  await assert.rejects(host.retire(), { gpuRouteHeld: true });
  await app.destroy();
  assert.equal(attempts, 2);
  await host.retire();
});

for (const Base of [KleinPipeline, Flux3Pipeline]) for (const failAt of [2, 4]) {
  test(Base.name + ' retains reference write ' + failAt + ' through fence and disposal retries', async t => {
    const write = Error('reference write'), fence = Error('reference fence'), cleanup = Error('reference release');
    const buffers = [], draws = [];
    let writes = 0, pending, refuse = true, failRelease = true;
    t.mock.method(globalThis, 'fetch', async url => {
      if (url === 'ref/manifest.json') return Response.json({
        schema: 'kaminos.flux2-klein.vae-encoder-weights.v0',
        bundle: { file: 'encoder', bytes: 1024, tensors: [
          { name: 'bn.running_mean', offset: 0 }, { name: 'bn.running_var', offset: 512 },
        ] },
      });
      assert.equal(url, 'ref/encoder');
      return new Response(new Uint8Array(1024));
    });
    // Skip unrelated model setup but keep the reference loader, scheduler and real host.
    class Pipeline extends Base {
      async load() { this.ditManifest = { mode: 'text-and-image' }; }
      sizeLimits() { return { fits: true }; }
      async generateScheduled({ reference }) { return reference ? this.encodeReference(reference) : 'replacement'; }
    }
    const queue = {
      submit() {},
      writeBuffer() {
        if (++writes === failAt) { pending = draw('pending'); throw write; }
      },
      async onSubmittedWorkDone() { if (writes && refuse) throw fence; },
    };
    const device = {
      features: new Set(['shader-f16']), lost: new Promise(() => {}), queue,
      createBuffer() {
        const buffer = { released: 0, destroy() {
          if (failRelease && buffer === buffers[0]) { failRelease = false; throw cleanup; }
          buffer.released++;
        } };
        buffers.push(buffer);
        return buffer;
      },
    };
    const host = createAppGpuHost({ sharedGpu: { device }, kit,
      frameOwner: () => ({ setForegroundOpportunityRequester() {} }),
      host: { setForegroundServiceActive() {}, runForegroundFrame: work => work() } });
    const draw = requestId => host.requester({ requestId, run(service) {
      service.submit([requestId]); draws.push(requestId);
    } }).completion;
    const session = await host.session();
    const open = () => createKleinApp({ session, foreground: host, routeId: 'image', Pipeline,
      pipelineOptions: { cacheWeights: false, encoderUrl: 'ref', textEncoderUrl: 'te', transformerUrl: 'dit', vaeUrl: 'vae' } });
    const app = await open();
    const error = await app.generate({ reference: { width: 16, height: 16, rgb: new Float32Array(16 * 16 * 3) } }).catch(e => e);
    assert.equal(writes, failAt, error?.stack);
    assert.ok(failAt === 2 ? buffers.length === 2 : buffers.length > 2);
    assert.equal(error.gpuRouteHeld, true);
    assert.ok(buffers.every(b => b.released === 0));
    const causes = error.errors.flatMap(e => e.errors ?? [e]);
    assert.ok(causes.includes(write) && causes.includes(fence));
    assert.equal(!!app.pipeline.referenceEncoder, failAt === 4);
    device.queue = { async onSubmittedWorkDone() {} };
    await assert.rejects(app.destroy(), { gpuRouteHeld: true });
    for (const receipt of await Promise.all([pending, draw('later')])) assert.equal(receipt.submissionCount, 1);
    assert.deepEqual(draws, ['pending', 'later']);
    assert.ok(buffers.every(b => b.released === 0));
    device.queue = queue;
    refuse = false;
    await assert.rejects(app.destroy(), e => e === cleanup || e.errors?.includes(cleanup));
    await assert.rejects(host.retire(), { gpuRouteHeld: true });
    await app.destroy();
    assert.ok(buffers.every(b => b.released === 1));
    const replacement = await open();
    assert.equal(await replacement.generate({}), 'replacement');
    await replacement.destroy();
    await host.retire();
  });
}
