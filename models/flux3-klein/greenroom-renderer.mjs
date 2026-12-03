// The caller owns one browser and model through its execution segments.
import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { launchChrome } from '../flux2-klein/cdp-harness.mjs';

const browserReceipt = {};
let browser;
let parked = false;
let disposed = false;

async function start({ origin, chrome, mount }) {
  const executable = await realpath(chrome);
  assert.match(executable, /(?:^|\/)(?:Google Chrome for Testing|Chromium|chrome|chromium|chrome-headless-shell)$/);
  assert.doesNotMatch(executable, /Google Chrome\.app\//);
  browser = await launchChrome(executable, [
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  ], browserReceipt);
  const page = origin + '/models/bfl-pup/probe.html';
  await browser.navigate(page, `location.href === ${JSON.stringify(page)} && window.pupPageReady === true`);
  const effective = await browser.evaluate(`(${initialize})(${JSON.stringify(mount)})`);
  return {
    page, executable, browser: browserReceipt.effectiveBrowser,
    pid: browserReceipt.ownedBrowserPid, ...effective,
  };
}

async function initialize(mount) {
  const { kleinDeviceRequirements, withPngProvenance, kleinImageName } = await import('../../authoring-image-generation.mjs');
  const { Flux3Pipeline } = await import('../flux3-klein/flux3-pipeline.js');
  const { readReferenceImage } = await import('../flux3-klein/reference-image.js');
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter || adapter.info.isFallbackAdapter) throw Error('No hardware WebGPU adapter');
  const device = await adapter.requestDevice(kleinDeviceRequirements(adapter) || {});
  const errors = [];
  device.addEventListener('uncapturederror', event => errors.push(event.error.message));
  const weights = mount.weights;
  const pipeline = new Flux3Pipeline(device, {
    textEncoderUrl: weights + '/te',
    transformerUrl: weights + '/dit',
    vaeUrl: weights + '/vae',
    cacheWeights: false,
    residency: mount.residency,
  });
  const residentId = crypto.randomUUID();
  const resident = { device, errors, pipeline, withPngProvenance, kleinImageName, readReferenceImage, mount, residentId };
  resident.health = () => {
    if (resident.lost || errors.length) throw Error('The resident FLUX.3 device is unavailable');
    return resident.residentId;
  };
  window.fluxBatch = resident;
  device.lost.then(info => { resident.lost = info.message || info.reason; });
  await pipeline.load(undefined, { runWarmup: async () => {} });
  if (pipeline.ditManifest.mode !== 'text-and-image' || pipeline.sampling.steps !== mount.steps) {
    throw Error(`Mounted FLUX.3 model does not match reference mode and ${mount.steps} full steps`);
  }
  return {
    backend: 'webgpu', adapter: { vendor: adapter.info.vendor, architecture: adapter.info.architecture },
    source: pipeline.ditManifest.source, lora: pipeline.ditManifest.lora,
    sampling: pipeline.sampling, loadMs: pipeline.timings.loadMs, residentId,
  };
}

async function generateAndIngest({ unit, experiment, author, planSha256 }) {
  const { errors, mount, pipeline, withPngProvenance, kleinImageName, readReferenceImage } = window.fluxBatch;
  const { size, seed, prompt } = unit;
  const reference = await readReferenceImage({ kind: 'image', ...unit.reference }, { maxArea: size * size });
  if (reference.provenance.sha256 !== unit.reference.sha256) {
    throw Error(`Reference bytes changed for ${unit.id}`);
  }
  const started = performance.now();
  const image = await pipeline.generate({ prompt, seed, width: size, height: size, reference });
  const generationMs = performance.now() - started;
  if (image.width !== size || image.height !== size || image.sampling?.stepsCompleted !== mount.steps || errors.length) {
    throw Error(`FLUX.3 did not return a full ${size}×${size} generation: ${JSON.stringify({ sampling: image.sampling, errors })}`);
  }
  const canvas = new OffscreenCanvas(image.width, image.height);
  canvas.getContext('2d').putImageData(new ImageData(image.rgba, image.width, image.height), 0, 0);
  const blob = await withPngProvenance(await canvas.convertToBlob({ type: 'image/png' }), {
    schema: 'kaminos.image-generation.v1',
    route: 'flux3-klein.reference.webgpu.greenroom.v1',
    model: 'FLUX.3 Image Klein', prompt, seed, width: image.width, height: image.height,
    weights: mount.weights, transformer: pipeline.urls.transformerUrl,
    reference: reference.provenance, sampling: pipeline.sampling, completion: image.sampling,
    timings: image.timings, elapsed: { generationMs },
    source: pipeline.ditManifest.source, lora: pipeline.ditManifest.lora,
    author, experiment, batch: { planSha256, unit: unit.id },
  });
  const bytes = await blob.arrayBuffer();
  const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
  const name = unit.id + '-' + kleinImageName(prompt, seed, 'flux3');
  const response = await fetch('/api/ingest-image?' + new URLSearchParams({ name }), { method: 'POST', body: bytes });
  const result = await response.json();
  if (!response.ok || !result.entry?.source) throw Error(result.error || 'Kaminos could not ingest the PNG');
  return { source: result.entry.source, sha256, seed, generationMs, completion: image.sampling };
}

async function residentFence(parking) {
  const resident = window.fluxBatch;
  resident.health();
  if (parking) await resident.pipeline.sched.flush('warm-pause');
  await resident.device.queue.onSubmittedWorkDone();
  return resident.health();
}

async function changeResidency(command) {
  const parking = command === 'park';
  if (parking === parked) throw Error(`FLUX.3 cannot ${command} from its current state`);
  const residentId = await browser.evaluate(`(${residentFence})(${parking})`);
  parked = parking;
  return { residentId, pid: browserReceipt.ownedBrowserPid, phase: parked ? 'parked' : 'running' };
}

async function close() {
  if (!browser) return;
  try {
    if (parked) return;
    await browser.evaluate(`(async () => {
      const loaded = window.fluxBatch;
      if (!loaded) return;
      try { await loaded.pipeline.destroy(); }
      finally { loaded.device.destroy(); }
    })()`);
  } finally {
    await browser.close();
  }
}

let exit = 0;
try {
  for await (const line of createInterface({ input: process.stdin })) {
    const command = JSON.parse(line);
    let response;
    try {
      if (command.action === 'start' && !browser && !disposed) response = await start(command);
      else if (command.action === 'dispose') {
        await close();
        browser = null;
        disposed = true;
        response = { phase: 'disposed' };
      }
      else if (browser && command.action === 'inspect-parked' && parked) {
        const residentId = await browser.evaluate('window.fluxBatch.health()');
        response = { residentId, pid: browserReceipt.ownedBrowserPid, phase: 'parked' };
      }
      else if (browser && ['park', 'resume'].includes(command.action)) response = await changeResidency(command.action);
      else if (command.action === 'render' && browser && !parked) {
        response = await browser.evaluate(`(${generateAndIngest})(${JSON.stringify(command)})`);
      } else throw Error(`Unexpected renderer command: ${command.action}`);
    } catch (error) {
      response = { error: error.stack || String(error) };
    }
    await new Promise(resolve => process.stdout.write(JSON.stringify(response) + '\n', resolve));
  }
} catch (error) {
  console.error(error);
  exit = 1;
} finally {
  try {
    await close();
  } catch (error) {
    console.error(error);
    exit = 1;
  }
}
process.exit(exit);
