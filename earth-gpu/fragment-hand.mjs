import {EARTH_GPU_MATH_WGSL} from './shader.mjs';

// The same body pose and triangles feed display and hit testing. Only rays
// cross from the browser to the GPU. The material point and drag plane live
// alongside the rigid state for the lifetime of the gesture.
const HAND_WGSL = EARTH_GPU_MATH_WGSL + `
struct Hand {
  anchor:vec4f, // local surface point; w: 0 staged, 1 grabbed, 2 released
  goal:vec4f,
  planePoint:vec4f,
  planeNormal:vec4f,
}
struct Ray {
  origin:vec4f, // w: nearest external occluder
  direction:vec4f,
  normal:vec4f,
}
@group(0) @binding(0) var<storage,read> bodies:array<vec4f>;
@group(0) @binding(1) var<storage,read> vertices:array<f32>;
@group(0) @binding(2) var<storage,read> indices:array<u32>;
@group(0) @binding(3) var<storage,read_write> hand:Hand;
@group(0) @binding(4) var<uniform> ray:Ray;

fn vertex(i:u32) -> vec3f {
  return vec3f(vertices[i*3u], vertices[i*3u+1u], vertices[i*3u+2u]);
}

@compute @workgroup_size(1) fn grab() {
  let q = qconj(bodies[1]);
  let origin = qrotate(q, ray.origin.xyz - bodies[0].xyz);
  let direction = qrotate(q, ray.direction.xyz);
  var nearest = ray.origin.w;
  var hit = false;
  for (var i=0u; i<arrayLength(&indices); i+=3u) {
    let a = vertex(indices[i]);
    let ab = vertex(indices[i+1u]) - a;
    let ac = vertex(indices[i+2u]) - a;
    let p = cross(direction, ac);
    let determinant = dot(ab, p);
    if (determinant <= 0.0) { continue; }
    let fromA = origin - a;
    let u = dot(fromA, p);
    let crossA = cross(fromA, ab);
    let v = dot(direction, crossA);
    if (u < 0.0 || v < 0.0 || u + v > determinant) { continue; }
    let distance = dot(ac, crossA) / determinant;
    if (distance > 0.0 && distance < nearest) {
      nearest = distance;
      hit = true;
    }
  }
  if (hit) {
    hand.anchor = vec4f(origin + nearest * direction, 1.0);
    hand.goal = vec4f(ray.origin.xyz + nearest * ray.direction.xyz, 0.0);
    hand.planePoint = hand.goal;
    hand.planeNormal = ray.normal;
  }
}

@compute @workgroup_size(1) fn drag() {
  if (hand.anchor.w != 1.0) { return; }
  let denominator = dot(hand.planeNormal.xyz, ray.direction.xyz);
  if (abs(denominator) < 1e-8) { return; }
  let distance = dot(hand.planePoint.xyz - ray.origin.xyz, hand.planeNormal.xyz) / denominator;
  if (distance > 0.0) {
    hand.goal = vec4f(ray.origin.xyz + distance * ray.direction.xyz, 0.0);
  }
}

@compute @workgroup_size(1) fn release() {
  if (hand.anchor.w == 1.0) { hand.anchor.w = 2.0; }
}
`;

export async function createFragmentHand({device, bodyBuffer, geometry}) {
  const buffers = [];
  function allocate(label, data, usage) {
    const buffer = device.createBuffer({
      label, size:data.byteLength, usage:usage | GPUBufferUsage.COPY_DST,
    });
    buffers.push(buffer);
    device.queue.writeBuffer(buffer, 0, data);
    return buffer;
  }
  const dispose = () => {for (const buffer of buffers) buffer.destroy();};
  try {
    const positions = allocate('Fragment display vertices', geometry.attributes.position.array, GPUBufferUsage.STORAGE);
    const indices = allocate('Fragment display indices', Uint32Array.from(geometry.index.array), GPUBufferUsage.STORAGE);
    const hand = allocate('Resident fragment hand', new Float32Array(16), GPUBufferUsage.STORAGE | GPUBufferUsage.UNIFORM);
    const rayBuffer = allocate('Fragment viewport ray', new Float32Array(12), GPUBufferUsage.UNIFORM);
    const layout = device.createBindGroupLayout({
      entries:['read-only-storage','read-only-storage','read-only-storage','storage','uniform'].map((type, binding) =>
        ({binding, visibility:GPUShaderStage.COMPUTE, buffer:{type}})),
    });
    const group = device.createBindGroup({
      layout, entries:[bodyBuffer, positions, indices, hand, rayBuffer].map((buffer, binding) =>
        ({binding, resource:{buffer}})),
    });
    const pipelineLayout = device.createPipelineLayout({bindGroupLayouts:[layout]});
    const module = device.createShaderModule({label:'Fragment surface drag', code:HAND_WGSL});
    const {messages} = await module.getCompilationInfo();
    const errors = messages.filter(message => message.type === 'error');
    if (errors.length) {
      throw Error(errors.map(message => `Fragment hand WGSL line ${message.lineNum}: ${message.message}`).join('\n'));
    }
    const pipelines = {};
    for (const entryPoint of ['grab','drag','release']) {
      pipelines[entryPoint] = await device.createComputePipelineAsync({
        layout:pipelineLayout, compute:{module, entryPoint},
      });
    }

    function submit(stage, ray) {
      if (ray) device.queue.writeBuffer(rayBuffer, 0, new Float32Array([
        ...ray.origin, Math.min(ray.maxDistance, 3.4028234663852886e38),
        ...ray.direction, 0, ...ray.normal, 0,
      ]));
      const encoder = device.createCommandEncoder({label:'Fragment pointer ' + stage});
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipelines[stage]);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(1);
      pass.end();
      device.queue.submit([encoder.finish()]);
    }
    return {
      buffer:hand,
      grab:ray=>submit('grab', ray),
      drag:ray=>submit('drag', ray),
      release:()=>submit('release'),
      stage:()=>device.queue.writeBuffer(hand, 0, new Float32Array(4)),
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
