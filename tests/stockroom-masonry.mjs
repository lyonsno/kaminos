// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir} from 'node:fs/promises';
import {createSceneRecordOperations} from '../src/scene-record-operations.mjs';
import {createAshCollisionRecords} from '../ash/scene-object.mjs';
import {Box3, BoxGeometry, Group, Mesh, MeshStandardMaterial, Raycaster, Vector3} from '../lib/three.core.js';

const entries = await readdir(new URL('../experiments/', import.meta.url));
test('Workbench exposes a masonry assembly for the scene editor', async () => {
  assert.ok(entries.includes('stockroom-masonry.experiment.json'), 'No masonry experiment in the catalogue');
  const definition = (await import('../experiments/stockroom-masonry.experiment.mjs')).default;
  assert.equal(definition.id, 'stockroom-masonry');
});

async function build(options) {
  const {buildMasonry} = await import('../src/stockroom-masonry.mjs');
  const source = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
  const result = buildMasonry([source, source.clone(), source.clone()], options);
  result.updateMatrixWorld(true);
  return result;
}

const hit = (root, x, y, z = 2, direction = [0, 0, -1]) =>
  new Raycaster(new Vector3(x, y, z), new Vector3(...direction)).intersectObject(root)[0];
const bounds = mesh => new Box3().setFromObject(mesh, true);
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, a + ' != ' + b);

test('the aperture clears the full reveal; the hearth continues inside and the header bears on each pier', async () => {
  const root = await build({opening: 1.6, courses: 10, returnLength: 1.31});
  for (const y of [.01, .55, 2.199]) {
    for (const x of [-.799, 0, .799]) assert.equal(hit(root, x, y), undefined);
  }
  assert.equal(hit(root, 0, 2.25).object.name, 'Lintel');
  const lintel = bounds(root.getObjectByName('Lintel'));
  assert.ok(lintel.min.x < -.95 && lintel.max.x > .95);
  for (const x of [-.86, .86]) {
    const front = hit(root, x, .55), back = hit(root, x, .55, -.01, [0, 0, 1]);
    assert.ok(front.point.z - back.point.z > .3);
  }
  for (const z of [-.60, -.35, 0, .43]) assert.ok(hit(root, -.16, 1, z, [0, -1, 0]).point.y >= -.0001);
  const sill = root.getObjectByName('Sill');
  sill.geometry.computeBoundingBox();
  close(sill.geometry.boundingBox.max.y, .05);
  assert.ok(sill.children.length > 3);
  close(bounds(sill).max.y, 0);
  assert.ok(new Set(root.children.filter(m => m.userData.run).map(m => m.userData.stock)).size > 1);
  assert.ok(hit(root, 0, .55, -1.2, [-1, 0, 0]));
  assert.equal(hit(root, 0, .55, -1.32, [-1, 0, 0]), undefined);
});

test('neighboring stones along a run do not repeat the same distinctive stock', async () => {
  const root = await build({});
  const previous = new Map();
  root.traverse(({userData: {run, course, stock}}) => {
    if (!run) return;
    assert.notEqual(stock, previous.get(run + course), run + course);
    previous.set(run + course, stock);
  });
});

test('recess the mortar core behind both faces for the distant foundry view', async () => {
  const root = await build({});
  for (const name of ['Crown bed', 'Right bed', 'Left shoulder']) {
    const box = bounds(root.getObjectByName(name));
    assert.ok(box.min.z >= .07 && box.max.z <= .29, name);
  }
  const wing = bounds(root.getObjectByName('Return bed'));
  assert.ok(wing.max.x - wing.min.x < .22);
});

test('ash borrows the native sill and jamb triangles without plugging the opening', async () => {
  const object = await build({});
  object.position.set(2, 0, 0);
  const origin = new Group();
  const read = createAshCollisionRecords(origin, () => [{type: 'stockroom-masonry', id: 'door', object}]);
  const proxies = read().map(p => p.object);
  const cast = (x, y, z, dir) => new Raycaster(new Vector3(x, y, z), new Vector3(...dir)).intersectObjects(proxies)[0];
  assert.ok(cast(2, 1, -.35, [0,-1,0]));
  assert.ok(cast(2, 1, -.35, [-1,0,0]));
  assert.equal(cast(2, 1, 1, [0,0,-1]), undefined);
  object.visible = false;
  assert.equal(read().length, 0);
});

test('a resize cannot silently discard a stone finish or reassign it by child index', async () => {
  const {rebond} = await import('../src/stockroom-masonry.mjs');
  const root = await build({});
  const stone = root.children.at(-1);
  assert.throws(() => rebond(root, {opening: 0}, {hasBindings: true}), /[Uu]nassign/);
  assert.equal(root.children.at(-1), stone);
  assert.equal(rebond(root, {opening: 1.6}, {hasBindings: true}), false);
});

test('resizing keeps the envelope and stock pitch, recuts the bond and leaves no slivers', async () => {
  for (const opening of [1.2, 1.823, 2.66]) {
    const root = await build({width: 4, opening, returnLength: 0});
    const stones = root.children.filter(m => m.userData.run === 'right');
    const row = i => stones.filter(m => m.userData.course === i).map(bounds).sort((a,b) => a.min.x - b.min.x);
    const a = row(0), b = row(1);
    close(a[0].min.x, opening / 2 + .004);
    close(a.at(-1).max.x, 2 - .004);
    close(a[0].max.x - a[0].min.x, .472);
    assert.ok(Math.abs(a[0].max.x - b[0].max.x) > .1);
    for (const r of [a,b]) for (const [i, box] of r.entries()) {
      if (i) close(box.min.x - r[i - 1].max.x, .008);
      const length = box.max.x - box.min.x;
      assert.ok(length >= .11 && length < .473);
    }
    assert.equal(new Set(root.children.map(c => c.name)).size, root.children.length);
    assert.equal(hit(root, 0, .33, -.4, [-1, 0, 0]), undefined);
  }
});

test('a blank run has no lintel, hole, return or sill; impossible fits are rejected', async () => {
  const root = await build({opening: 0, width: 2.83, returnLength: 0});
  assert.ok(hit(root, 0, .33));
  assert.equal(root.getObjectByName('Lintel'), undefined);
  assert.equal(root.getObjectByName('Sill'), undefined);
  close(bounds(root).max.x, 2.83 / 2 - .004);
  const corner = await build({opening: 0, width: 2.83, returnLength: .91});
  close(bounds(corner.getObjectByName('return-0-0')).min.x, -2.83 / 2 + .004);
  for (const options of [{opening: 2, width: 2.1}, {width: NaN}, {courses: 2.3}, {returnLength: -.1}]) {
    await assert.rejects(build(options), /width|courses|returnLength/);
  }
});

test('a sawn block carries its closed end separately for the single-material WebGPU pass', async () => {
  const root = await build({opening: 1.6});
  const half = root.getObjectByName('right-1-0');
  assert.equal(half.children.length, 1);
  assert.equal(Array.isArray(half.material), false);
  const cap = half.children[0];
  assert.ok(cap.geometry.index.count >= 6);
  assert.ok(hit(half, 1.05, .33, .18, [-1, 0, 0]).object === cap);
});

test('a paved joint is below the field, and the wall can close at the minimum pier width', async () => {
  const root = await build({opening: 1.6, width: 2.32});
  assert.ok(hit(root, -.32, 1, .4, [0, -1, 0]).point.y < -.02);
  assert.ok(hit(root, -.20, 1, .4, [0, -1, 0]).point.y > -.001);
  assert.ok(hit(root, .9, .3));
});

test('single-block piers keep the broken ends in the reveal and paving reaches the return', async () => {
  const root = await build({opening: 1.6, width: 2.32, returnLength: 2.1});
  for (const sign of [-1, 1]) {
    assert.equal(hit(root, 0, .11, .18, [sign, 0, 0]).object.name, (sign < 0 ? 'left' : 'right') + '-0-0');
  }
  assert.ok(hit(root, 0, 1, -2.07, [0, -1, 0]));
});

test('an authored wall carries its precise recipe and rejects missing or different stock', async () => {
  const root = await build({opening: 1.823, courses: 12});
  const data = {id: 'masonry-1', type: 'stockroom-masonry', source: 'stockroom:masonry-v1',
    masonry: root.userData.masonry, stock: root.userData.stock};
  const records = createSceneRecordOperations({readers: {materials: () => null, transform: () => ({position:[3,4,5]})}});
  const saved = records.normalize(JSON.parse(JSON.stringify(records.serialize({...data, object: root}))));
  assert.ok(records.reloadable(saved));
  assert.deepEqual(saved.masonry, data.masonry);
  assert.deepEqual(saved.stock, data.stock);
  assert.deepEqual(saved.transform.position, [3,4,5]);
  assert.equal(records.reloadable({...saved, stock: saved.stock.slice(1)}), false);
  assert.equal(records.reloadable({...saved, masonry: {courses: 10}}), false);
  assert.equal(records.reloadable({...saved, source: 'other'}), false);
  assert.throws(() => records.normalize({...saved, masonry: {...saved.masonry, width: 1}}), /width/);
});

test('impossible stone counts fail before attempting the bond', async () => {
  const {dimensions} = await import('../src/stockroom-masonry-record.mjs');
  for (const options of [{width: 1e25}, {returnLength: 1e30}, {courses: Number.MAX_SAFE_INTEGER}]) {
    assert.throws(() => dimensions(options), /stone count/);
  }
});
