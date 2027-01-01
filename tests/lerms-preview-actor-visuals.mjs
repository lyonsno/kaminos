// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import { Scene } from '../lib/three.core.js';
import { publishStage } from '../src/workbench-state/stage.mjs';
import { makeLermsPreviewActorVisualMesh, renderLermsPreviewActorVisuals } from '../src/lerms-preview-actor-visuals.mjs';

// The functions record what they built on window, as they did in the page.
globalThis.window = {};

const primitive = (actorId, more = {}) => ({
  schema: 'kaminos.lerms-preview-actor-visual.v0', actorId, state: 'idle', kind: 'sphere_proxy', downgrade: 'none',
  position: [1, 0.35, 2], ...more,
});
const layersIn = scene => scene.children.filter(child => child.name === 'lerms-preview-actor-visuals');

// One file, one stage: the cases run in order, and the scene published in
// the second is the one the third renders into again.
const scene = new Scene();

test('before the page has published a scene, rendering builds nothing', () => {
  assert.equal(renderLermsPreviewActorVisuals({ actorMotion: { visualPrimitives: [primitive('early')] } }), null);
  assert.deepEqual(window, {});
});

test('once a scene is published, the actors are mounted in that scene', () => {
  publishStage({ scene });
  const state = renderLermsPreviewActorVisuals({ actorMotion: { visualPrimitives: [primitive('ada'), primitive('bo', { kind: 'capsule_proxy' })] } });
  assert.deepEqual(state, {
    schema: 'kaminos.lerms-preview-actor-visual-layer.v0', actorVisualCount: 2, actorIds: ['ada', 'bo'],
    kinds: ['sphere_proxy', 'capsule_proxy'], downgrades: ['none'],
  });
  const [layer, ...others] = layersIn(scene);
  assert.deepEqual(others, []);
  assert.equal(layer, window.__kaminosLermsPreviewActorsGroup);
  assert.equal(window.__kaminosLermsPreviewActorVisuals, state);
  assert.deepEqual(layer.children.map(child => child.name), ['lerms-preview-actor-ada', 'lerms-preview-actor-bo']);
  assert.deepEqual(layer.children[0].position.toArray(), [1, 0.35 - 0.85, 2]);
});

test('rendering again keeps the one layer, replaces its actors and disposes what it removed', () => {
  const [layer] = layersIn(scene);
  let disposed = 0;
  layer.traverse(child => {
    child.geometry?.addEventListener('dispose', () => { disposed += 1; });
    child.material?.addEventListener('dispose', () => { disposed += 1; });
  });
  const state = renderLermsPreviewActorVisuals({ actorMotion: { visualPrimitives: [primitive('ignored')] } }, [primitive('cy')]);
  assert.equal(disposed, 8); // two actors, each a body and a nose, each a geometry and a material
  assert.deepEqual(layersIn(scene), [layer]);
  assert.deepEqual(layer.children.map(child => child.name), ['lerms-preview-actor-cy']);
  assert.deepEqual(state.actorIds, ['cy']);
});

test('an actor is a body scaled by its radius and a nose set ahead along its heading', () => {
  const actor = makeLermsPreviewActorVisualMesh(primitive('dee', { radius: 0.5, stretch: 2, squash: 0.5, heading: [0, 0, 1], state: 'hit_reacting' }));
  const [body, nose] = actor.children;
  assert.deepEqual(actor.children.map(child => child.name), ['lerms-preview-actor-dee-body', 'lerms-preview-actor-dee-schnoz']);
  assert.deepEqual(body.scale.toArray(), [1, 0.25, 0.5]);
  assert.deepEqual(nose.position.toArray(), [0, 0, 0.725]);
  assert.equal(body.material.emissiveIntensity, 0.24);
  assert.deepEqual(actor.userData.kaminosLermsPreviewActor, {
    schema: 'kaminos.lerms-preview-actor-visual.v0', actorId: 'dee', state: 'hit_reacting', kind: 'sphere_proxy', downgrade: 'none',
  });
});
