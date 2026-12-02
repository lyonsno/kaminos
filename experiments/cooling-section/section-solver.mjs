export const SECTION_STEP = .05;

const defaults = {
  width: 16, depth: 7, cellsPerUnit: 8, frontSpeed: .65, thermalDiffusivity: .75,
  starterSpacing: 2.6, starterDepth: .8, toughness: .0016,
  contraction: .066, gravity: .0015, relaxationSweeps: 64,
};

export const SECTION_BONDS = [[1, 0], [0, 1], [1, 1], [-1, 1]];

export function sectionConfig(options = {}) {
  for (const name of Object.keys(options)) {
    if (!Object.hasOwn(defaults, name)) throw Error('Unknown cooling section option: ' + name);
  }
  const c = { ...defaults, ...options };
  c.relaxationSweeps = options.relaxationSweeps ??
    Math.ceil(defaults.relaxationSweeps * (c.cellsPerUnit / defaults.cellsPerUnit) ** 2);
  for (const [name, value] of Object.entries(c)) {
    if (!Number.isFinite(value) || value < 0) throw Error('Invalid cooling section option: ' + name);
  }
  for (const name of ['width', 'depth', 'frontSpeed', 'thermalDiffusivity', 'starterSpacing', 'toughness']) {
    if (c[name] === 0) throw Error('Positive cooling section option required: ' + name);
  }
  if (!Number.isSafeInteger(c.cellsPerUnit) || c.cellsPerUnit < 1) {
    throw Error('Use a positive whole number for Cells per unit');
  }
  if (c.contraction >= 1 || !Number.isSafeInteger(c.relaxationSweeps) || c.relaxationSweeps < 1) {
    throw Error('Invalid section contraction or relaxation sweeps');
  }
  const columns = Math.max(4, Math.round(c.width * c.cellsPerUnit));
  let intervals = Math.max(2, Math.round(c.depth * c.cellsPerUnit),
    Math.ceil(c.starterDepth * c.cellsPerUnit));
  // The bottom row is pinned. Keep the starter tips strictly above it.
  if (intervals / c.cellsPerUnit <= c.starterDepth) intervals++;
  if (c.starterDepth > 0 && c.starterSpacing * c.cellsPerUnit < 2) {
    throw Error('At least two cells must span the nominal starter spacing');
  }
  const count = columns * (intervals + 1);
  if (!Number.isSafeInteger(count)) {
    throw Error('Section grid is too large. Reduce the dimensions or Cells per unit.');
  }
  c.width = columns / c.cellsPerUnit;
  c.depth = intervals / c.cellsPerUnit;
  const starters = [];
  const first = Math.ceil(-c.width / (2 * c.starterSpacing)) - 1;
  const end = Math.floor(c.width / (2 * c.starterSpacing)) + 1;
  for (let i = first; c.starterDepth > 0 && i <= end; i++) {
    const x = c.starterSpacing * (i + .14 + .20 * Math.sin(2.27 * i + .3));
    if (Math.abs(x) >= c.width / 2) continue;
    starters.push({ x, depth: c.starterDepth * (.85 + .15 * Math.cos(i * 2.2)) });
  }
  const frontThickness = c.thermalDiffusivity / c.frontSpeed;
  if (!Number.isFinite(frontThickness)) throw Error('Cooling front thickness is not representable');
  return { ...c, columns, rows: intervals + 1, count, spacing: 1 / c.cellsPerUnit, frontThickness, starters };
}

function starterState(c) {
  const values = new Float32Array(c.count * 4);
  for (let row = 0; row < c.rows; row++) {
    for (let col = 0; col < c.columns; col++) {
      const i = 4 * (col + row * c.columns);
      values[i + 2] = 1;
      const x = col * c.spacing - c.width / 2;
      for (const [k, [dx, dy]] of SECTION_BONDS.entries()) {
        if (dx === 0 || row + dy >= c.rows) continue;
        const anchorX = col === 0 && dx < 0 ? x + c.width : x;
        for (const cut of c.starters) {
          const fraction = (cut.x - anchorX) / (dx * c.spacing);
          if (fraction > 0 && fraction <= 1 && (row + fraction * dy) * c.spacing <= cut.depth) {
            values[i + 3] |= 1 << k;
            break;
          }
        }
      }
    }
  }
  return values;
}

export const COOLING_SECTION_WGSL = `
struct Section {
  shape: vec4u,
  material: vec4f,
  thermal: vec4f,
}
@group(0) @binding(0) var<uniform> settings: Section;
@group(0) @binding(1) var<storage, read> points: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> nextPoints: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> clock: array<u32>;

const directions = array<vec2i, 4>(vec2i(1, 0), vec2i(0, 1), vec2i(1, 1), vec2i(-1, 1));

fn inDepth(p: vec2i) -> bool {
  return p.y >= 0 && p.y < i32(settings.shape.y);
}
fn node(p: vec2i) -> u32 {
  let width = i32(settings.shape.x);
  return u32((p.x + width) % width) + u32(p.y) * settings.shape.x;
}
fn elasticExtension(a: vec4f, b: vec4f, direction: vec2i) -> f32 {
  let edge = vec2f(direction);
  let distance = length(edge);
  let shrink = settings.material.y * (1. - .5 * (a.z + b.z));
  return dot(b.xy - a.xy, edge / distance) + shrink * settings.material.x * distance;
}
fn spring(k: u32) -> f32 { return select(.5, 1., k < 2u); }

@compute @workgroup_size(1) fn tick() {
  clock[0] += 1u;
}

@compute @workgroup_size(128) fn cool(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= settings.shape.z) { return; }
  let depth = f32(i / settings.shape.x) * settings.material.x;
  let front = f32(clock[0]) * settings.thermal.x;
  let temp = smoothstep(front - settings.thermal.y, front, depth);
  nextPoints[i] = vec4f(points[i].xy, temp, points[i].w);
}

@compute @workgroup_size(128) fn relax(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= settings.shape.z) { return; }
  let p = vec2i(i32(i % settings.shape.x), i32(i / settings.shape.x));
  let a = points[i];
  if (p.y + 1 == i32(settings.shape.y)) {
    nextPoints[i] = vec4f(0., 0., a.zw);
    return;
  }
  let h = settings.material.x;
  var force = vec2f(0., settings.material.w * h * h);
  for (var k = 0u; k < 4u; k++) {
    for (var sign = -1; sign <= 1; sign += 2) {
      let edge = directions[k] * sign;
      let other = p + edge;
      if (!inDepth(other)) { continue; }
      let b = points[node(other)];
      let mask = u32(select(b.w, a.w, sign > 0));
      if ((mask & (1u << k)) != 0u) { continue; }
      force += spring(k) * elasticExtension(a, b, edge) * normalize(vec2f(edge));
    }
  }
  nextPoints[i] = vec4f(a.xy + .16 * force, a.zw);
}

@compute @workgroup_size(128) fn fracture(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= settings.shape.z) { return; }
  let p = vec2i(i32(i % settings.shape.x), i32(i / settings.shape.x));
  let a = points[i];
  var mask = u32(a.w);
  // One horizontal and two diagonal bonds cross a vertical section per row.
  // Assign their break energies per unit crack length at the current spacing.
  let budget = settings.material.z * settings.material.x / 3.;
  for (var k = 0u; k < 4u; k++) {
    let bit = 1u << k;
    let other = p + directions[k];
    if (!inDepth(other) || (mask & bit) != 0u) { continue; }
    let extension = elasticExtension(a, points[node(other)], directions[k]);
    if (extension > 0. && .5 * spring(k) * extension * extension >= budget) {
      mask |= bit;
    }
  }
  nextPoints[i] = vec4f(a.xyz, f32(mask));
}
`;

export async function createCoolingSection({ device, options, pointBuffer } = {}) {
  const config = sectionConfig(options);
  const bytes = config.count * 16;
  const usage = GPUBufferUsage;
  const groups = Math.ceil(config.count / 128);
  if (bytes > Math.min(device.limits.maxBufferSize, device.limits.maxStorageBufferBindingSize) ||
      groups > device.limits.maxComputeWorkgroupsPerDimension) {
    throw Error('Cooling section exceeds device allocation limits');
  }
  const flags = usage.STORAGE | usage.COPY_SRC | usage.COPY_DST;
  if (pointBuffer && (pointBuffer.size !== bytes || (pointBuffer.usage & flags) !== flags)) {
    throw Error('Cooling section presentation buffer has the wrong size or usage');
  }

  const owned = [];
  const allocate = (size, flags, label) => {
    const buffer = device.createBuffer({ size, usage: flags, label });
    owned.push(buffer);
    return buffer;
  };
  const states = [pointBuffer ?? allocate(bytes, flags, 'Cooling section points'),
    allocate(bytes, flags, 'Cooling section scratch')];
  const params = allocate(48, usage.UNIFORM | usage.COPY_DST, 'Cooling section parameters');
  const clock = allocate(4, usage.STORAGE | usage.COPY_DST, 'Cooling section step');
  const uniform = new ArrayBuffer(48);
  new Uint32Array(uniform).set([config.columns, config.rows, config.count]);
  new Float32Array(uniform).set([
    config.spacing, config.contraction, config.toughness, config.gravity,
    SECTION_STEP * config.frontSpeed, config.frontThickness,
  ], 4);
  device.queue.writeBuffer(params, 0, uniform);

  const initial = starterState(config);
  let steps = 0;
  let disposed = false;
  let pending = null;
  let fault = null;
  function waitForSubmission(submit) {
    const scopes = ['internal', 'out-of-memory', 'validation'];
    for (const filter of scopes) device.pushErrorScope(filter);
    let thrown;
    try {
      submit();
    } catch (error) {
      thrown = error;
    }
    const errors = scopes.map(() => device.popErrorScope());
    return Promise.all([...errors, device.queue.onSubmittedWorkDone()]).then(results => {
      const error = thrown ?? results.find(Boolean);
      if (error) throw Error('Cooling section GPU: ' + error.message);
    });
  }
  async function reset() {
    if (disposed || pending) throw Error('Cooling section is busy or disposed');
    pending = waitForSubmission(() => {
      device.queue.writeBuffer(clock, 0, new Uint32Array(1));
      device.queue.writeBuffer(states[0], 0, initial);
    });
    try {
      await pending;
      steps = 0;
      fault = null;
      return read();
    } catch (error) {
      fault = error.message;
      throw error;
    } finally {
      pending = null;
    }
  }
  const read = () => ({
    route: 'cooling-section.webgpu.cohesive-lattice.v1',
    steps, fault, frontDepth: SECTION_STEP * config.frontSpeed * steps, config,
  });
  const kernels = {};
  try {
    const module = device.createShaderModule({ code: COOLING_SECTION_WGSL, label: 'Cooling section' });
    const messages = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error');
    if (messages.length) throw Error(messages.map(m => m.message).join('\n'));
    for (const [name, bindings] of Object.entries({ tick: [3], cool: [0, 1, 2, 3], relax: [0, 1, 2], fracture: [0, 1, 2] })) {
      const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: name }, label: name });
      const groups = [0, 1].map(index => {
        const resources = [params, states[index], states[1 - index], clock];
        const entries = bindings.map(binding => ({ binding, resource: { buffer: resources[binding] } }));
        return device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries });
      });
      kernels[name] = { pipeline, groups };
    }
    await reset();
  } catch (error) {
    for (const buffer of owned) buffer.destroy();
    throw error;
  }

  async function advance(count = 1) {
    if (disposed || pending) throw Error('Cooling section is busy or disposed');
    if (!Number.isSafeInteger(count) || count < 1 || steps + count > 0xffffffff) {
      throw Error('Positive section steps within the GPU clock range required');
    }
    if (fault) throw Error(fault);
    pending = waitForSubmission(() => {
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      let source = 0;
      const dispatch = (name, size) => {
        const kernel = kernels[name];
        pass.setPipeline(kernel.pipeline);
        pass.setBindGroup(0, kernel.groups[source]);
        pass.dispatchWorkgroups(size);
      };
      for (let step = 0; step < count; step++) {
        dispatch('tick', 1);
        dispatch('cool', groups);
        source = 1 - source;
        for (let sweep = 0; sweep < config.relaxationSweeps; sweep++) {
          dispatch('relax', groups);
          source = 1 - source;
        }
        dispatch('fracture', groups);
        source = 1 - source;
      }
      pass.end();
      if (source !== 0) encoder.copyBufferToBuffer(states[source], 0, states[0], 0, bytes);
      device.queue.submit([encoder.finish()]);
    });
    try {
      await pending;
      steps += count;
      return read();
    } catch (error) {
      fault = error.message;
      throw error;
    } finally {
      pending = null;
    }
  }

  async function snapshot() {
    if (fault) throw Error(fault);
    if (disposed || pending) throw Error('Cooling section is busy or disposed');
    const staging = device.createBuffer({ size: bytes, usage: usage.COPY_DST | usage.MAP_READ });
    const copy = waitForSubmission(() => {
      const cmd = device.createCommandEncoder();
      cmd.copyBufferToBuffer(states[0], 0, staging, 0, bytes);
      device.queue.submit([cmd.finish()]);
    });
    pending = copy.then(() => staging.mapAsync(GPUMapMode.READ));
    try {
      await pending;
      const points = new Float32Array(staging.getMappedRange().slice(0));
      let brokenBonds = 0;
      let deepestNewBreak = 0;
      for (let i = 3; i < points.length; i += 4) {
        for (const [k, edge] of SECTION_BONDS.entries()) {
          if (!(points[i] & (1 << k))) continue;
          brokenBonds++;
          if (!(initial[i] & (1 << k))) {
            const depth = Math.floor(i / (4 * config.columns)) + edge[1] / 2;
            deepestNewBreak = Math.max(deepestNewBreak, depth * config.spacing);
          }
        }
      }
      return { ...read(), brokenBonds, deepestNewBreak, starterDepth: config.starterDepth, points };
    } catch (error) {
      fault = error.message;
      throw error;
    } finally {
      staging.destroy();
      pending = null;
    }
  }

  return { config, read, advance, reset, snapshot, dispose() {
    if (disposed) return;
    disposed = true;
    for (const buffer of owned) buffer.destroy();
  } };
}
