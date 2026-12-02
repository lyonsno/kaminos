import { DoubleSide, Mesh, MeshStandardNodeMaterial, PlaneGeometry, Vector2 } from '../../lib/three.webgpu.js';
import { storage, uniform, uv, wgslFn } from '../../lib/three.tsl.js';

const paint = wgslFn(`
fn section_paint(coords: vec2f, shape: vec2f, pitch: f32, thermal: f32,
                  data: ptr<storage, array<vec4f>, read>) -> vec3f {
  let dimensions = vec2i(shape);
  let lattice = vec2f(coords.x * shape.x, (1. - coords.y) * (shape.y - 1.));
  let base = vec2i(floor(lattice));
  let filterWidth = max(length(dpdx(lattice)), length(dpdy(lattice)));
  var temperature = 0.;
  var seam = 0.;
  var edgeGlow = 0.;
  let f = fract(lattice);
  let directions = array<vec2i, 4>(vec2i(1, 0), vec2i(0, 1), vec2i(1, 1), vec2i(-1, 1));

  for (var row = -1; row <= 1; row++) {
    for (var column = -1; column <= 2; column++) {
      let anchor = base + vec2i(column, row);
      let sampleX = (anchor.x + dimensions.x) % dimensions.x;
      let sampleY = clamp(anchor.y, 0, dimensions.y - 1);
      let state = (*data)[u32(sampleX + sampleY * dimensions.x)];
      if (row >= 0 && column >= 0 && column <= 1) {
        let weight = mix(1. - f, f, vec2f(f32(column), f32(row)));
        temperature += state.z * weight.x * weight.y;
      }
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
        let aa = max(.025, .55 * filterWidth);
        seam = max(seam, 1. - smoothstep(radius - aa, radius + aa, d));
        edgeGlow = max(edgeGlow, 1. - smoothstep(radius, radius + .11 + aa, d));
      }
    }
  }

  // Subtle stationary grain helps read the section between joints.
  let grainCoord = coords * vec2f(720., 330.);
  let grain = fract(sin(dot(floor(grainCoord), vec2f(23.17, 47.33))) * 4220.23);
  let stratum = sin(coords.y * 103. + .7 * sin(coords.x * 17.));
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
`);

export function sectionSurface(config, attribute, width, height, thermal) {
  const data = storage(attribute, 'vec4', config.count).toReadOnly();
  const material = new MeshStandardNodeMaterial({ side: DoubleSide, roughness: .93 });
  const color = paint({
    coords: uv(), shape: uniform(new Vector2(config.columns, config.rows)),
    pitch: uniform(config.spacing), thermal, data,
  }).toVar('sectionColor');
  material.colorNode = color;
  material.emissiveNode = color.mul(thermal).mul(.44);
  return new Mesh(new PlaneGeometry(width, height), material);
}
