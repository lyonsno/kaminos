// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSectionProjectionGeometry } from '../experiments/cooling-section/section-projection.mjs';

const width = 8;
const height = 3;
const thickness = 1.6;
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-5, actual + ' != ' + expected);

test('extrusion maps the section on both sides and carries its endpoints across the cap', () => {
  const geometry = createSectionProjectionGeometry('extrusion', width, height, thickness);
  try {
    geometry.computeBoundingBox();
    const { min, max } = geometry.boundingBox;
    close(min.z, -thickness / 2);
    close(max.z, thickness / 2);
    const positions = geometry.attributes.position;
    const uv = geometry.attributes.uv;
    for (let i = 0; i < positions.count; i++) {
      close(uv.getX(i), positions.getX(i) / width + .5);
      close(uv.getY(i), positions.getY(i) / height);
    }
  } finally {
    geometry.dispose();
  }
});

test('the ring closes with a full UV period and both horizontal caps', () => {
  const geometry = createSectionProjectionGeometry('ring', width, height, thickness);
  try {
    const p = geometry.attributes.position;
    const uv = geometry.attributes.uv;
    const normals = geometry.attributes.normal;
    const inner = width / (2 * Math.PI);
    const outer = inner + thickness;
    let innerVertices = 0;
    let outerVertices = 0;
    let top = 0;
    let bottom = 0;
    const seam = new Map();
    for (let i = 0; i < p.count; i++) {
      const radius = Math.hypot(p.getX(i), p.getZ(i));
      if (Math.abs(radius - inner) < 1e-5) innerVertices++;
      else { close(radius, outer); outerVertices++; }
      if (normals.getY(i) > .9) { close(uv.getY(i), 1); top++; }
      if (normals.getY(i) < -.9) { close(uv.getY(i), 0); bottom++; }
      if (uv.getX(i) === 0 || uv.getX(i) === 1) {
        const point = [p.getX(i), p.getY(i), p.getZ(i), normals.getX(i), normals.getY(i), normals.getZ(i)].join(',');
        seam.set(point, (seam.get(point) ?? 0) | (uv.getX(i) === 0 ? 1 : 2));
      }
    }
    assert.ok(innerVertices && outerVertices && top && bottom);
    assert.ok(seam.size > 0 && [...seam.values()].every(value => value === 3), 'identical 0 and 1 vertices must bound the wrapped period');
  } finally {
    geometry.dispose();
  }
});

test('section and 3D geometry reject degenerate dimensions', () => {
  assert.throws(() => createSectionProjectionGeometry('ring', width, height, 0), /positive/);
  assert.throws(() => createSectionProjectionGeometry('extrusion', width, -1, thickness), /positive/);
  assert.throws(() => createSectionProjectionGeometry('missing', width, height, thickness), /projection/);
});
