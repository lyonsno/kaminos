// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../lib/three.core.js';
import { createSceneEdits } from '../src/scene-edit-session.mjs';
import {
  checkedFlameDomainPose,
  domainTransformForPose,
  flameDomainTopYFromDimensions,
} from '../src/scene-flame-placement.mjs';
import { createPageFlamePlacement } from '../src/page/flame-placement.mjs';

function createDomainEditFixture() {
  const engine = { translate: [0, 0, 0], scale: 1 };
  let rebuilds = 0;
  const applied = [];
  let refuseRelocation = false;
  let gridDimensions = null;
  const guide = new THREE.Box3Helper(new THREE.Box3());
  const receipt = {
    requested: { sourceLaw: 'immersed-source', immersedRadius: 0.5 },
    effective: { family: 'ring' },
  };
  let placement;
  const refreshGuide = () => {
    const { translation, scale } = domainTransformForPose(placement.currentDomainPose());
    const topY = flameDomainTopYFromDimensions(gridDimensions);
    guide.box.set(
      new THREE.Vector3(translation[0] - scale, translation[1] - scale, translation[2] - scale),
      new THREE.Vector3(translation[0] + scale, translation[1] + topY * scale, translation[2] + scale),
    );
  };
  placement = createPageFlamePlacement({
    isAuthoredFlamePresent: () => true,
    hasRuntimeEmitterWriter: () => true,
    readEmitterReceipt: () => receipt,
    readDomainShape: () => ({ resolution: 64, gridHeightRatio: 2 }),
    relocateRuntimeDomain(translation, scale) {
      if (refuseRelocation) throw new Error('admission failed');
      engine.translate = [...translation];
      engine.scale = scale;
      rebuilds++;
    },
    applyRuntimeEmitterPose(pose, options) {
      applied.push({ pose: structuredClone(pose), options: { ...options } });
    },
    refreshPreview: refreshGuide,
  });
  placement.writeEmitterPose({ position: [0.2, -0.76, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
  applied.length = 0;

  const edits = createSceneEdits({
    read: id => (id === '@flame-domain' ? placement.currentDomainPose() : null),
    write() {},
    captureContext: id => (id === '@flame-domain' ? placement.followSource() : null),
    settled: event => {
      if (event.id === '@flame-domain') placement.settleDomainEdit(event);
    },
  });
  edits.register('@flame-domain', {
    read: () => placement.currentDomainPose(),
    write: value => placement.previewDomain(value),
    check: checkedFlameDomainPose,
  });
  edits.subscribe(state => {
    if (!state.active) placement.clearDraft();
  });

  return {
    placement,
    edits,
    guide,
    engine,
    rebuilds: () => rebuilds,
    applied,
    setRefuseRelocation(value) { refuseRelocation = value; },
  };
}

test('domain box supports preview, cancel, commit, Undo/Redo, refusal rollback, and independent world emitter placement', async () => {
  const { placement, edits, guide, engine, rebuilds, applied, setRefuseRelocation } = createDomainEditFixture();
  const original = placement.emitterPose();

  edits.begin('@flame-domain', 'Scale simulation box');
  edits.preview({ scale: [2, 2, 2] });
  assert.equal(rebuilds(), 1, 'coverage follows the drag');
  assert.deepEqual(guide.box.min.toArray(), [-2, -3, -2]);
  assert.equal(edits.cancel(), true);
  assert.equal(rebuilds(), 2, 'cancel restores coverage through the same live path');
  assert.deepEqual(guide.box.min.toArray(), [-1, -1, -1]);

  edits.apply('@flame-domain', { scale: [2, 2, 2] });
  assert.equal(rebuilds(), 3);
  assert.equal(engine.scale, 2);
  assert.equal(placement.followSource(), false, 'explicit domain placement uncouples automatic source following');
  assert.deepEqual(placement.emitterPose(), original, 'domain scaling keeps authored emitter world pose');
  assert.equal(edits.state().undoCount, 1);

  await edits.undo();
  assert.equal(engine.scale, 1);
  assert.equal(placement.followSource(), true);

  await edits.redo();
  assert.equal(engine.scale, 2);
  assert.equal(placement.followSource(), false);

  assert.throws(() => edits.apply('@flame-domain', { rotation: [0, 0.1, 0] }), /world axes/);
  assert.throws(() => edits.apply('@flame-domain', { scale: [1, 2, 1] }), /uniform/i);
  assert.throws(() => edits.apply('@flame-domain', { scale: [0, 0, 0] }), /positive and finite/);
  assert.equal(edits.state().active, null);

  // Forced engine admission failure preserves the authored source and accepted box:
  const beforeRejected = rebuilds();
  setRefuseRelocation(true);
  assert.throws(() => edits.apply('@flame-domain', { scale: [0.125, 0.125, 0.125] }), /admission failed/);
  setRefuseRelocation(false);
  edits.cancel();
  assert.equal(engine.scale, 2);
  assert.equal(rebuilds(), beforeRejected, 'refused engine admission preserves the field');
  assert.deepEqual(placement.emitterPose(), original, 'refusal never silently shrinks the authored emitter');

  // Sources can exceed Fine coverage; tight boxes with a larger world-space source remain physical extents:
  edits.apply('@flame-domain', { scale: [0.125, 0.125, 0.125] });
  assert.equal(engine.scale, 0.125);
  assert.ok(Math.abs(guide.box.max.x - guide.box.min.x - 0.25) < 1e-10);
  assert.ok(Math.abs(guide.box.max.y - guide.box.min.y - 0.5) < 1e-10);
  await edits.undo();
  assert.equal(engine.scale, 2);

  // Moving the box past the emitter pauses injection instead of refusing or moving the emitter:
  edits.apply('@flame-domain', { position: [5, 1, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, 'Move box off source');
  assert.equal(applied.at(-1).options.sourceEnabled, false);
  assert.equal(placement.injectionSuspended(), true);
  await edits.undo();
  assert.equal(placement.domainScale(), 2);
});
