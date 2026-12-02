// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSectionProjectionGeometry, sectionProjection } from '../experiments/cooling-section/section-projection.mjs';

const width = 8;
const height = 3;
const thickness = 1.6;
const shape = { columns: 72, rows: 28 };
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-5, actual + ' != ' + expected);

test('extrusion maps the section on both sides and carries its endpoints across the cap', () => {
  const geometry = createSectionProjectionGeometry('extrusion', width, height, thickness, shape);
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
  const geometry = createSectionProjectionGeometry('ring', width, height, thickness, shape);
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

test('3D previews sample grooves through the cap and both walls without separating coincident vertices', () => {
  for (const mode of ['extrusion', 'ring']) {
    const geometry = createSectionProjectionGeometry(mode, width, height, thickness, shape);
    try {
      const { position, normal, uv, reliefDirection } = geometry.attributes;
      assert.ok(reliefDirection, mode + ' must carry inward geometry displacement');
      const joined = new Map();
      const uSamples = new Set();
      const vSamples = new Set();
      for (let i = 0; i < position.count; i++) {
        const key = [position.getX(i), position.getY(i), position.getZ(i)]
          .map(component => Math.round(component * 1e5)).join(',');
        const direction = [reliefDirection.getX(i), reliefDirection.getY(i), reliefDirection.getZ(i)];
        const previous = joined.get(key);
        if (previous) direction.forEach((value, axis) => close(value, previous[axis]));
        joined.set(key, direction);
        if (Math.abs(normal.getY(i)) < .01) {
          uSamples.add(uv.getX(i));
          vSamples.add(uv.getY(i));
        }
      }
      assert.ok([...joined.values()].some(vector => Math.hypot(...vector) > .75), mode + ' has displaced surface directions');
      assert.ok(uSamples.size >= shape.columns * 4, mode + ' resolves the periodic crack envelope');
      assert.ok(vSamples.size >= (shape.rows - 1) * 4, mode + ' resolves deep crack tips');
    } finally {
      geometry.dispose();
    }
  }
});

test('projection accepts the named settings and rejects invalid or misspelled inputs', () => {
  assert.deepEqual(sectionProjection(), { mode: 'section', thickness: .18 });
  assert.deepEqual(sectionProjection({ mode: 'ring', thickness: .29 }), { mode: 'ring', thickness: .29 });
  for (const invalid of [null, [], 'ring']) {
    assert.throws(() => sectionProjection(invalid), /object/);
  }
  assert.throws(() => sectionProjection({ thick: .29 }), /Unknown section projection option: thick/);
  for (const invalid of [['ring'], 'unknown']) {
    assert.throws(() => sectionProjection({ mode: invalid }), /Unknown section projection/);
  }
  for (const invalid of [0, -1, Infinity, Number.MIN_VALUE]) {
    assert.throws(() => sectionProjection({ thickness: invalid }), /positive and finite/);
  }
});
