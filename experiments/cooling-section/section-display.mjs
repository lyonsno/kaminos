import { DoubleSide, MeshStandardNodeMaterial, Vector2 } from '../../lib/three.webgpu.js';
import { attribute, positionLocal, storage, uniform, uv, wgslFn } from '../../lib/three.tsl.js';

const crackSamples = wgslFn(`
fn section_crack_samples(lattice: vec2f, shape: vec2f, pitch: f32, filterWidth: f32,
                         data: ptr<storage, array<vec4f>, read>) -> vec3f {
  let dimensions = vec2i(shape);
  let base = vec2i(floor(lattice));
  var seam = 0.;
  var edgeGlow = 0.;
  var recession = 0.;
  let aa = max(.025, .55 * filterWidth);
  let directions = array<vec2i, 4>(vec2i(1, 0), vec2i(0, 1), vec2i(1, 1), vec2i(-1, 1));

  for (var row = -1; row <= 1; row++) {
    for (var column = -1; column <= 2; column++) {
      let anchor = base + vec2i(column, row);
      let sampleX = (anchor.x + dimensions.x) % dimensions.x;
      let sampleY = clamp(anchor.y, 0, dimensions.y - 1);
      let state = (*data)[u32(sampleX + sampleY * dimensions.x)];
      if (anchor.y != sampleY || state.w == 0.) { continue; }
      for (var k = 0u; k < 4u; k++) {
        if ((u32(state.w) & (1u << k)) == 0u) { continue; }
        let edge = directions[k];
        let other = anchor + edge;
        if (other.y >= dimensions.y) { continue; }
        let otherX = (other.x + dimensions.x) % dimensions.x;
        let neighbor = (*data)[u32(otherX + other.y * dimensions.x)];
        let n = normalize(vec2f(edge));
        let tangent = vec2f(-n.y, n.x);
        let midpoint = vec2f(anchor) + .5 * vec2f(edge);
        let local = lattice - midpoint;
        let span = select(.50, .36, k >= 2u);
        let d = length(local - clamp(dot(local, tangent), -span, span) * tangent);
        let opening = max(0., dot(neighbor.xy - state.xy, n)) / pitch;
        let radius = clamp(.023 + .25 * opening, .023, .27);
        // A rounded groove samples the same broken bonds as the inked cross-section.
        let grooveRadius = clamp(.32 + .22 * opening, .32, .48);
        let groove = 1. - smoothstep(.035, grooveRadius, d);
        recession = max(recession, groove);
        seam = max(seam, 1. - smoothstep(radius - aa, radius + aa, d));
        edgeGlow = max(edgeGlow, 1. - smoothstep(radius, radius + .11 + aa, d));
      }
    }
  }

  return vec3f(seam, edgeGlow, recession);
}
`);

const paint = wgslFn(`
fn section_paint(coords: vec2f, objectPoint: vec3f, shape: vec2f, pitch: f32, thermal: f32,
                 data: ptr<storage, array<vec4f>, read>) -> vec3f {
  let lattice = vec2f(coords.x * shape.x, (1. - coords.y) * (shape.y - 1.));
  let cracks = section_crack_samples(lattice, shape, pitch, max(length(dpdx(lattice)), length(dpdy(lattice))), data);
  let seam = cracks.x;
  let edgeGlow = cracks.y;
  let dimensions = vec2i(shape);
  let base = vec2i(floor(lattice));
  let f = fract(lattice);
  var temperature = 0.;
  for (var row = 0; row <= 1; row++) {
    for (var column = 0; column <= 1; column++) {
      let x = (base.x + column + dimensions.x) % dimensions.x;
      let y = clamp(base.y + row, 0, dimensions.y - 1);
      let weight = mix(1. - f, f, vec2f(f32(column), f32(row)));
      temperature += (*data)[u32(x + y * dimensions.x)].z * weight.x * weight.y;
    }
  }

  // Subtle stationary grain helps read the section between joints.
  let grainCoord = floor(objectPoint * 155.);
  let grain = fract(sin(dot(grainCoord, vec3f(23.17, 47.33, 19.57))) * 4220.23);
  let stratum = sin(coords.y * 103. + .7 * sin(coords.x * 18.849556));
  let surface = .89 + .18 * grain + .035 * stratum;
  let cold = vec3f(.028, .063, .092);
  let warm = vec3f(.46, .085, .018);
  let front = vec3f(.94, .33, .055);
  let bandPosition = (temperature - .42) / .22;
  let frontBand = exp(-bandPosition * bandPosition);
  let heat = mix(cold, warm, temperature) + .74 * front * frontBand;
  let rock = mix(vec3f(.090, .117, .132), heat, thermal) * surface;
  let lip = mix(vec3f(.058, .100, .116), vec3f(.23, .08, .021), temperature);
  return mix(rock + lip * edgeGlow * (1. - seam), vec3f(.004, .007, .010), seam);
}
`, [crackSamples]);

const positionWithRelief = wgslFn(`
fn section_relief(coords: vec2f, objectPoint: vec3f, direction: vec3f, depth: f32, shape: vec2f, pitch: f32,
                  data: ptr<storage, array<vec4f>, read>) -> vec3f {
  let lattice = vec2f(coords.x * shape.x, (1. - coords.y) * (shape.y - 1.));
  let groove = section_crack_samples(lattice, shape, pitch, 0., data).z;
  return objectPoint + depth * groove * direction;
}
`, [crackSamples]);

export function sectionMaterial(config, pointState, thermal, reliefDepth) {
  const data = storage(pointState, 'vec4', config.count).toReadOnly();
  const material = new MeshStandardNodeMaterial({ side: DoubleSide, roughness: .93, flatShading: !!reliefDepth });
  const source = { coords: uv(), objectPoint: positionLocal, shape: uniform(new Vector2(config.columns, config.rows)),
    pitch: uniform(config.spacing), data };
  const color = paint({ ...source, thermal }).toVar('sectionColor');
  material.colorNode = color;
  material.emissiveNode = color.mul(thermal).mul(.44);
  if (reliefDepth) {
    material.positionNode = positionWithRelief({ ...source, direction: attribute('reliefDirection', 'vec3'), depth: reliefDepth });
  }
  return material;
}
