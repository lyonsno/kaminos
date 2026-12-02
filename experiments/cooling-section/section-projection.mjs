import { BoxGeometry, BufferGeometry, Float32BufferAttribute, PlaneGeometry } from '../../lib/three.core.js';

export const SECTION_PROJECTIONS = {
  section: 'Flat section',
  extrusion: 'Straight extrusion',
  ring: 'Periodic ring',
};

export function sectionProjection(input = {}) {
  if (input === null || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype) {
    throw Error('Section projection settings must be an object');
  }
  for (const key of Object.keys(input)) {
    if (key !== 'mode' && key !== 'thickness') throw Error('Unknown section projection option: ' + key);
  }
  const { mode = 'section', thickness = .18 } = input;
  if (typeof mode !== 'string' || !Object.hasOwn(SECTION_PROJECTIONS, mode)) throw Error('Unknown section projection');
  if (!positiveCoordinate(thickness)) throw Error('Preview thickness must be positive and finite');
  return { mode, thickness };
}

function positiveCoordinate(value) {
  return typeof value === 'number' && Math.fround(value) > 0 && Number.isFinite(Math.fround(value));
}

// Each incident face uses the same recession vector at a shared edge.
function edgeWeight(coordinate, extent, reach) {
  return Math.sign(coordinate) * Math.max(0, 1 - (extent - Math.abs(coordinate)) / reach);
}

function ringGeometry(width, height, thickness, segments, layers, reach) {
  const inner = width / (2 * Math.PI);
  const outer = inner + thickness;
  if (!positiveCoordinate(inner) || !positiveCoordinate(outer) || Math.fround(outer) <= Math.fround(inner)) {
    throw Error('Section ring exceeds the geometry coordinate range');
  }
  const positions = [];
  const normals = [];
  const uv = [];
  const relief = [];
  const triangles = [];
  const middle = inner + thickness / 2;

  function strip(radii, heights, radialNormal, verticalNormal, reverse, divisions) {
    const first = positions.length / 3;
    for (let j = 0; j <= segments; j++) {
      const u = j / segments;
      const angle = j === segments ? 0 : 2 * Math.PI * u;
      const x = Math.sin(angle);
      const z = Math.cos(angle);
      for (let row = 0; row <= divisions; row++) {
        const t = row / divisions;
        const radius = radii[0] + (radii[1] - radii[0]) * t;
        const y = heights[0] + (heights[1] - heights[0]) * t;
        positions.push(radius * x, y, radius * z);
        normals.push(radialNormal * x, verticalNormal, radialNormal * z);
        uv.push(u, y / height);
        const radialWeight = edgeWeight(radius - middle, thickness / 2, reach);
        relief.push(-radialWeight * x, -edgeWeight(y - height / 2, height / 2, reach), -radialWeight * z);
        if (j === segments || row === divisions) continue;
        const a = first + (divisions + 1) * j + row;
        const next = a + divisions + 1;
        if (reverse) triangles.push(a, a + 1, next, a + 1, next + 1, next);
        else triangles.push(a, next, a + 1, a + 1, next, next + 1);
      }
    }
  }
  strip([outer, outer], [0, height], 1, 0, false, layers);
  strip([inner, inner], [0, height], -1, 0, true, layers);
  strip([inner, outer], [height, height], 0, 1, true, 1);
  strip([inner, outer], [0, 0], 0, -1, false, 1);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  geometry.setAttribute('reliefDirection', new Float32BufferAttribute(relief, 3));
  geometry.setIndex(triangles);
  return geometry;
}

export function createSectionProjectionGeometry(mode, width, height, thickness, shape) {
  if (![width, height, thickness].every(positiveCoordinate)) {
    throw Error('Section projection dimensions must be positive and finite');
  }
  if (mode === 'section') return new PlaneGeometry(width, height).translate(0, height / 2, 0);
  if (mode !== 'extrusion' && mode !== 'ring') throw Error('Unknown section projection');
  const segments = shape.columns * 4;
  const layers = (shape.rows - 1) * 4;
  const reach = Math.min(width / shape.columns, height / 4, thickness / 4);
  if (mode === 'ring') return ringGeometry(width, height, thickness, Math.max(128, segments), layers, reach);
  const geometry = new BoxGeometry(width, height, thickness, segments, layers, 1).translate(0, height / 2, 0);
  const { position, uv } = geometry.attributes;
  const relief = new Float32Array(3 * position.count);
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const y = position.getY(i);
    const z = position.getZ(i);
    uv.setXY(i, x / width + .5, y / height);
    relief[3 * i] = -edgeWeight(x, width / 2, reach);
    relief[3 * i + 1] = -edgeWeight(y - height / 2, height / 2, reach);
    relief[3 * i + 2] = -edgeWeight(z, thickness / 2, reach);
  }
  geometry.setAttribute('reliefDirection', new Float32BufferAttribute(relief, 3));
  return geometry;
}
