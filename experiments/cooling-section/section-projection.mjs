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
  const { mode = 'section', thickness = .18 } = input;
  if (!Object.hasOwn(SECTION_PROJECTIONS, mode)) throw Error('Unknown section projection');
  if (!positiveCoordinate(thickness)) {
    throw Error('Preview thickness must be positive and finite');
  }
  return { mode, thickness };
}

function positiveCoordinate(value) {
  return typeof value === 'number' && Math.fround(value) > 0 && Number.isFinite(Math.fround(value));
}

function ringGeometry(width, height, thickness) {
  const inner = width / (2 * Math.PI);
  const outer = inner + thickness;
  if (!positiveCoordinate(inner) || !positiveCoordinate(outer) || Math.fround(outer) <= Math.fround(inner)) {
    throw Error('Section ring exceeds the geometry coordinate range');
  }
  const positions = [];
  const normals = [];
  const uv = [];
  const triangles = [];
  const segments = 128;

  function strip(radii, heights, radialNormal, verticalNormal, reverse) {
    const first = positions.length / 3;
    for (let j = 0; j <= segments; j++) {
      const u = j / segments;
      // Identical end vertices give a closed surface and a full periodic UV span.
      const angle = j === segments ? 0 : 2 * Math.PI * u;
      const x = Math.sin(angle);
      const z = Math.cos(angle);
      for (let side = 0; side < 2; side++) {
        positions.push(radii[side] * x, heights[side], radii[side] * z);
        normals.push(radialNormal * x, verticalNormal, radialNormal * z);
        uv.push(u, heights[side] / height);
      }
      if (j === segments) break;
      const a = first + 2 * j;
      if (reverse) triangles.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      else triangles.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  strip([outer, outer], [0, height], 1, 0, false);
  strip([inner, inner], [0, height], -1, 0, true);
  strip([inner, outer], [height, height], 0, 1, true);
  strip([inner, outer], [0, 0], 0, -1, false);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  geometry.setIndex(triangles);
  return geometry;
}

export function createSectionProjectionGeometry(mode, width, height, thickness) {
  if (![width, height, thickness].every(positiveCoordinate)) {
    throw Error('Section projection dimensions must be positive and finite');
  }
  if (mode === 'section') return new PlaneGeometry(width, height).translate(0, height / 2, 0);
  if (mode === 'ring') return ringGeometry(width, height, thickness);
  if (mode !== 'extrusion') throw Error('Unknown section projection');
  const geometry = new BoxGeometry(width, height, thickness).translate(0, height / 2, 0);
  const { position, uv } = geometry.attributes;
  for (let i = 0; i < position.count; i++) {
    uv.setXY(i, position.getX(i) / width + .5, position.getY(i) / height);
  }
  return geometry;
}
