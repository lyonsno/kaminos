import { createOpticalParticles } from '../../volume-optical-particles.mjs';

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const GRID_SIZE = [2, 2, 2];

export function actualGrid(device, { state = [1, 1, .2, 3], velocity = [0, 0, 0] } = {}) {
  const fine = device.createBuffer({ size: 8 * 64, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const reactants = device.createTexture({
    size: GRID_SIZE, dimension: '3d', format: 'rg32float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  function upload(next = state) {
    const material = new Float32Array(8 * 16);
    const oxygen = new Float32Array(8 * 2);
    for (let i = 0; i < 8; i++) {
      const position = [i % 2, Math.floor(i / 2) % 2, Math.floor(i / 4)].map(v => v - .5);
      const [fuel, heat, soot, oxidizer] = typeof next === 'function' ? next(position) : next;
      const flow = typeof velocity === 'function' ? velocity(position) : velocity;
      material.set([...flow, 0], i * 16);
      material.set([soot, heat, fuel, 0], i * 16 + 4);
      oxygen.set([oxidizer, .01], i * 2);
    }
    device.queue.writeBuffer(fine, 0, material);
    device.queue.writeTexture({ texture: reactants }, oxygen, { bytesPerRow: 16, rowsPerImage: 2 }, GRID_SIZE);
  }
  upload();
  return { fine, reactants, upload, dispose() { fine.destroy(); reactants.destroy(); } };
}

// Construct the production particle owner on a 2 × 2 × 2 admitted emitter grid.
export async function withEmitterParticleFixture(device, run) {
  const owner = createOpticalParticles(device, { transparent: true });
  const resources = [];
  let grid;
  function buffer(size, usage) {
    const resource = device.createBuffer({ size, usage: usage | GPUBufferUsage.COPY_DST });
    resources.push(resource);
    return resource;
  }
  function texture(size, format, dimension = '3d', usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST) {
    const resource = device.createTexture({ size, format, dimension, usage });
    resources.push(resource);
    return resource;
  }

  try {
    grid = actualGrid(device, { state: [.8, 1, .3, .6] });
    const sourceUniform = buffer(240, GPUBufferUsage.UNIFORM);
    const dummy = buffer(64, GPUBufferUsage.STORAGE);
    const sourceFrame = new Float32Array(60);
    sourceFrame.set(IDENTITY);
    sourceFrame.set([0, 2, 1, 0], 28);
    device.queue.writeBuffer(sourceUniform, 0, sourceFrame);
    const aperture = texture([2, 2, 1], 'r32float', '2d');
    const noise = texture([2, 2, 1], 'r32float', '2d');
    const collection = texture([6, 3, 1], 'rgba32float', '2d');
    const solid = texture(GRID_SIZE, 'r8uint');
    const target = texture([32, 32], 'rgba8unorm', '2d', GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC);
    const depth = texture([1, 1], 'depth32float', '2d', GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING);
    const mask = buffer(4, GPUBufferUsage.STORAGE);
    const planes = buffer(16, GPUBufferUsage.STORAGE);
    device.queue.writeBuffer(mask, 0, new Uint32Array([0x3fffffff]));
    const light = texture([1, 1, 1], 'rgba32float');
    const illuminate = red => device.queue.writeTexture({ texture: light }, new Float32Array([red, 0, 0, 0]), {}, [1, 1, 1]);
    const camera = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 1, 0]);
    const uniformValues = [1, .5, .5, .5, 0, 1, 0, .5, 1, .1, 1, 1, 1, .25, .25, 0, 1, 0, 0, 0, 0, 1, 0, 0];
    const emitter = { lo: [0, 0, 0], span: [1, 1, 1], uniformValues, aperture, noise, collection, solid };
    const source = {
      buffer: dummy, uniform: sourceUniform, width: 1, height: 1, pixels: 0, samples: 0,
      outputWidth: 32, outputHeight: 32, backtrace: 1, viewProj: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, .5, .5, 0, 1],
    };

    async function draw(step, settings = {}, appearanceEdit = null, material = {}, capture = false) {
      const encoder = device.createCommandEncoder();
      encoder.beginRenderPass({
        colorAttachments: [],
        depthStencilAttachment: { view: depth.createView(), depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'store' },
      }).end();
      let publish;
      owner.encode(encoder, {
        view: target.createView(), format: 'rgba8unorm', source: { ...source, step },
        fine: grid.fine, reactants: grid.reactants, dims: GRID_SIZE, invViewProj: IDENTITY,
        settings: {
          enabled: true, acquisitionMode: 2, capacity: 4, emitterBirthsPerStep: 4, lightRefreshEvery: 3,
          acquisitionEnabled: false, exchangeEnabled: false, groupingEnabled: false, transportEnabled: false,
          reactionEnabled: false, stateLife: 0, ...settings,
        },
        material, emitter: { ...emitter, sourceStep: step - 1 },
        incident: { texture: light, masks: mask, planes, generation: step, frame: step, appearanceEdit },
        cameraValues: camera, depth, identity: 'emitter-fixture',
        materialTransform: { scale: 1, translate: [0, 0, 0] },
        afterMaterialSubmit: fn => { publish = fn; },
      });
      const read = capture ? device.createBuffer({ size: 8192, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }) : null;
      try {
        if (read) encoder.copyTextureToBuffer({ texture: target }, { buffer: read, bytesPerRow: 256 }, [32, 32]);
        device.queue.submit([encoder.finish()]);
        publish?.();
        if (read) {
          await read.mapAsync(GPUMapMode.READ);
          return new Uint8Array(read.getMappedRange().slice(0));
        }
        await device.queue.onSubmittedWorkDone();
        return owner.sample();
      } finally {
        read?.destroy();
      }
    }
    return await run({ owner, draw, illuminate, source, dummy });
  } finally {
    owner.dispose();
    grid?.dispose();
    for (const resource of resources) resource.destroy();
  }
}

async function sampleEmitterBirthLight({ draw, illuminate }) {
  const settings = { emitterBirthsPerStep: 2, lightRefreshEvery: 0 };
  // Step zero establishes the empty pool. Later steps see two distinct
  // incident fields, so overwriting the earlier cohort is observable.
  const samples = [];
  for (const [step, incidentRed] of [[0, 7], [1, 7], [2, 11]]) {
    illuminate(incidentRed);
    const { available, records } = await draw(step, settings);
    if (available !== true || !records || records.length % 24) {
      throw new Error(`step ${step}: incomplete particle readback`);
    }
    const slots = Array.from({ length: records.length / 24 }, (_, slot) => ({
      slot,
      age: records[slot * 24 + 3],
      red: records[slot * 24 + 4],
    }));
    samples.push({ step, incidentRed, recordLength: records.length, slots });
  }
  return samples;
}

export async function runEmitterBirthLight(device) {
  const filters = ['internal', 'out-of-memory', 'validation'];
  for (const filter of filters) device.pushErrorScope(filter);
  try {
    return await withEmitterParticleFixture(device, sampleEmitterBirthLight);
  } finally {
    const errors = [];
    for (const filter of filters.toReversed()) {
      const error = await device.popErrorScope();
      if (error) errors.push(`${filter}: ${error.message}`);
    }
    if (errors.length) throw new Error(errors.join('\n'));
  }
}

export function verifyEmitterBirthLight(samples) {
  if (samples?.length !== 3) throw new Error('expected three GPU readbacks (steps 0, 1, 2)');
  const expected = [{ 0: [4, 0] }, { 0: [2, 0], 1: [2, 7] }, { 1: [2, 11], 2: [2, 7] }];
  for (const [step, sample] of samples.entries()) {
    const { recordLength, slots } = sample;
    if (sample.step !== step || recordLength !== 96 || slots.length !== 4 ||
        slots.some((row, index) => row.slot !== index)) {
      throw new Error(`step ${step}: expected four complete carrier records, got ${JSON.stringify(sample)}`);
    }
    const cohorts = expected[step];
    for (const { slot, age, red } of slots) {
      if (!Object.hasOwn(cohorts, age)) throw new Error(`step ${step}, slot ${slot}: unexpected cohort age ${age}`);
      const [, expectedRed] = cohorts[age];
      if (!Number.isFinite(red) || Math.abs(red - expectedRed) > 1e-5) {
        throw new Error(`step ${step}, cohort age ${age}, slot ${slot}: expected red light ${expectedRed}, got ${red}`);
      }
    }
    for (const [age, [count]] of Object.entries(cohorts)) {
      const actual = slots.filter(row => row.age === Number(age)).length;
      if (actual !== count) throw new Error(`step ${step}, cohort age ${age}: expected ${count} carriers, got ${actual}`);
    }
  }
  for (const { slot, age } of samples[1].slots) {
    if (age === 1 && samples[2].slots[slot].age !== 2) {
      throw new Error(`step 2, slot ${slot}: older cohort did not retain its slot`);
    }
  }
}
