// kaminos-test: node
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BoxGeometry, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial, PerspectiveCamera, Vector3} from '../lib/three.core.js';
import {collectFractureSurface} from '../fracture-coarse-surface.mjs';
import experiment from '../experiments/fracture-coarse.experiment.mjs';
import {buildShapeGraph, geodesicNeckPartition} from '../fracture-shape-partition.mjs';

async function observeSetup({outlier = false, width = 1440, height = 900, zoom = 1} = {}) {
 const root = new Group(), source = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
 if (outlier) {
  const positions = source.geometry.getAttribute('position');
  source.geometry.setAttribute('position', new Float32BufferAttribute([...positions.array, 10000, 0, 0], 3));
  source.geometry.deleteAttribute('normal');
  source.geometry.deleteAttribute('uv');
 }
 root.position.set(3, 0, 4);
 root.scale.set(2, 1, 3);
 root.add(source);
 const views = [];
 const state = [], previousWorker = globalThis.Worker;
 const observe = phase => state.push({phase, viewCount: views.length, visible: source.visible && source.parent === root && root.visible});
 globalThis.Worker = class {
  postMessage({id, geometry, settings}) {
   observe(geometry ? 'partition' : 'cells');
   const payload = geometry
    ? {result: geodesicNeckPartition(buildShapeGraph(geometry), settings)}
    : {prepared: {config: {}, floorY: -.52}};
   queueMicrotask(() => this.onmessage({data: {id, ...payload}}));
  }
  terminate() {}
 };
 let disposed = false;
 const session = {
  async loadAsset() { return {root}; },
  readView() { return {fov: 40, zoom, near: .01, far: 100}; },
  setView(view) { views.push(view); return view; },
  redraw() {},
  async dispose() { disposed = true; }
 };
 const host = {scene: {
  open: async () => session,
  renderer() {
   return {
    domElement: {clientWidth: width, clientHeight: height},
    get backend() { observe('gpu setup'); return {isWebGPUBackend: false}; }
   };
  }
 }};
 try {
  await assert.rejects(experiment.create({host, inputs: {source: '/box.glb', detailLevel: 0}, record() {}}), /native WebGPU renderer/);
  assert.equal(disposed, true);
  return {state, views};
 } finally {
  globalThis.Worker = previousWorker;
  source.geometry.dispose();
  source.material.dispose();
 }
}

test('the source stays visible until GPU setup, including when the renderer rejects it', async () => {
 const {state} = await observeSetup();
 assert.deepEqual(state.map(({phase, visible}) => ({phase, visible})),
  ['partition', 'cells', 'gpu setup'].map(phase => ({phase, visible: true})));
});

test('the first view frames only referenced triangles in world space before either worker starts', async () => {
 const ordinary = await observeSetup();
 const outlier = await observeSetup({outlier: true});
 assert.deepEqual(outlier.state.map(step => step.viewCount), [1, 1, 1]);
 assert.deepEqual(outlier.views, ordinary.views);
 const [{position, target}] = outlier.views;
 assert.deepEqual(target, [3, .52, 4]);
 const distance = Math.hypot(...position.map((v, i) => v - target[i]));
 assert.ok(distance > 5 && distance < 7, 'a unit box should fill a useful portion of the view');
});

test('an open object fits the space between panels in portrait and landscape layouts', async () => {
 for (const [width, height, zoom] of [[480, 980, 1], [1500, 800, 1.5]]) {
  const {views: [view]} = await observeSetup({width, height, zoom});
  const camera = new PerspectiveCamera(40, width / height, view.near ?? .01, view.far ?? 100);
  camera.zoom = zoom;
  camera.position.fromArray(view.position);
  camera.lookAt(...view.target);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  let occupied = 0;
  for (const x of [-1, 1]) for (const y of [-.5, .5]) for (const z of [-1.5, 1.5]) {
   const p = new Vector3(x + 3, y + .52, z + 4).project(camera);
   const edge = Math.max(Math.abs(p.x), Math.abs(p.y));
   assert.ok(edge < 1 && Math.abs(p.z) < 1, 'clipped corner at ' + width + ' x ' + height + ': ' + p.toArray());
   occupied = Math.max(occupied, edge);
  }
  assert.ok(occupied > .4, 'the framed object remains large enough to grab');
 }
});

test('hiding an original suppresses its draw and preserves visible fracture descendants under either root', () => {
 for (const bareRoot of [false, true]) {
  const source = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
  const root = bareRoot ? source : new Group().add(source);
  const surface = collectFractureSurface(root);
  const replacement = new Mesh(source.geometry, source.material);
  const camera = new PerspectiveCamera();
  const drawn = () => {
   const meshes = [];
   root.traverseVisible(o => { if (o.isMesh && o.layers.test(camera.layers)) meshes.push(o.uuid); });
   return meshes;
  };
  try {
   assert.deepEqual(drawn(), [source.uuid]);
   root.add(new Group().add(replacement));
   surface.hideSource();
   assert.deepEqual(drawn(), [replacement.uuid], bareRoot ? 'mesh root' : 'group root');
  } finally {
   source.geometry.dispose();
   source.material.dispose();
  }
 }
});
