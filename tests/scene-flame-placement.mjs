// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as placementModule from '../src/scene-flame-placement.mjs';
import * as pageFlame from '../src/page/flame.mjs';
import * as volumeHost from '../src/workbench-host/volume.host.mjs';
import {
  acceptedFlameDomainPose,
  checkedFlameDomainPose,
  createSceneFlamePlacement,
  domainTransformForPose,
  flameDomainTopYFromDimensions,
} from '../src/scene-flame-placement.mjs';

const RAW_SETTERS = [
  'setFlameEmitterPose',
  'assignFlameDomainTranslation',
  'setFlameDomainScale',
  'setFlameDomainFollowSource',
];

test('placement module stays editor-agnostic, exposes zero raw setters, and breaks the flame/volume page cycle', () => {
  const placementSource = fs.readFileSync(new URL('../src/scene-flame-placement.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(placementSource, /workbench-state\/stage\.mjs|\.\/page\/|\.\.\/page\/|three\.(core|webgpu)/);
  assert.doesNotMatch(placementSource, /\b(window|document)\b/);

  const instance = createSceneFlamePlacement();
  for (const setter of RAW_SETTERS) {
    assert.equal(setter in placementModule, false, `src/scene-flame-placement.mjs must not export ${setter}`);
    assert.equal(setter in pageFlame, false, `src/page/flame.mjs must not export ${setter}`);
    assert.equal(setter in instance, false, `placement controller instance must not expose ${setter}`);
  }

  const volumeSource = fs.readFileSync(new URL('../src/page/volume.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(volumeSource, /from\s+['"]\.\/flame\.mjs['"]/, 'src/page/volume.mjs must not circularly import src/page/flame.mjs');
  assert.equal(volumeHost.needs.includes('followFlameDomain'), false, 'volume.host.mjs routes domain follow without a page eval binding');
});

test('domain pose validation, accepted box geometry, and defensive snapshot cloning hold', () => {
  assert.throws(() => checkedFlameDomainPose({ position: [0, 1, 0], rotation: [0, 0.2, 0], scale: [1, 1, 1] }), /aligned with world axes/);
  assert.throws(() => checkedFlameDomainPose({ position: [0, 1, 0], rotation: [0, 0, 0], scale: [0, 0, 0] }), /positive and finite/);
  assert.throws(() => checkedFlameDomainPose({ position: [0, 1, 0], rotation: [0, 0, 0], scale: [1, 2, 1] }), /uniform/i);

  const pose = acceptedFlameDomainPose([0.5, -0.25, 1.25], 2);
  assert.deepEqual(pose, { position: [0.5, 1.75, 1.25], rotation: [0, 0, 0], scale: [2, 2, 2] });
  assert.deepEqual(domainTransformForPose(pose), { translation: [0.5, -0.25, 1.25], scale: 2 });
  assert.equal(flameDomainTopYFromDimensions([32, 96, 32]), 5);
  assert.equal(flameDomainTopYFromDimensions(null), 3);

  const controller = createSceneFlamePlacement();
  const state = controller.state();
  state.domainTranslation[0] = 99;
  state.emitterPose.position[0] = 99;
  const domainState = controller.readDomainState();
  domainState.translation[1] = 88;
  const placement = controller.readDomainPlacement();
  placement.position[2] = 77;
  assert.deepEqual(controller.domainTranslation(), [0, 0, 0]);
  assert.equal(controller.emitterPose().position[0], 0);
});

test('engine refusal during domain relocation or preview rolls back domain state and analytic emitter placement', () => {
  const relocations = [];
  const appliedPoses = [];
  let failAtTranslationX = null;
  let failEmitterAfterMove = false;
  let present = true;
  let receipt = {
    requested: { sourceLaw: 'immersed-source', immersedRadius: 0.2 },
    effective: { family: 'ring' },
  };

  const controller = createSceneFlamePlacement({
    isAuthoredFlamePresent: () => present,
    hasRuntimeEmitterWriter: () => true,
    readEmitterReceipt: () => receipt,
    readDomainShape: () => ({ resolution: 64, gridHeightRatio: 2 }),
    relocateRuntimeDomain(translation, scale) {
      relocations.push({ translation: [...translation], scale });
      if (failAtTranslationX !== null && translation[0] === failAtTranslationX) {
        throw new Error('GPU domain relocation refused');
      }
    },
    applyRuntimeEmitterPose(pose, options) {
      if (failEmitterAfterMove && controller.domainTranslation()[0] === 0.4) {
        throw new Error('emitter reprojection refused');
      }
      appliedPoses.push({ pose: structuredClone(pose), options: { ...options } });
    },
  });

  assert.equal(controller.relocateDomain([0, 0, 0], 1), false, 'unchanged domain does not relocate runtime');
  assert.equal(relocations.length, 0);

  assert.equal(controller.relocateDomain([0.2, -0.5, 0], 1.5), true);
  assert.deepEqual(controller.readDomainState(), { translation: [0.2, -0.5, 0], scale: 1.5, followSource: true });

  failAtTranslationX = 3;
  assert.throws(() => controller.previewDomain({ position: [3, 2, 0], rotation: [0, 0, 0], scale: [2, 2, 2] }), /GPU domain relocation refused/);
  assert.deepEqual(controller.domainTranslation(), [0.2, -0.5, 0]);
  assert.equal(controller.domainScale(), 1.5);
  assert.equal(controller.domainDraft(), null);
  assert.deepEqual(relocations.at(-1), { translation: [0.2, -0.5, 0], scale: 1.5 }, 'runtime domain rolled back to prior accepted transform');

  failAtTranslationX = null;
  failEmitterAfterMove = true;
  assert.throws(() => controller.previewDomain({ position: [0.4, 1.5, 0], rotation: [0, 0, 0], scale: [1.5, 1.5, 1.5] }), /emitter reprojection refused/);
  assert.deepEqual(controller.domainTranslation(), [0.2, -0.5, 0]);
  assert.equal(controller.domainScale(), 1.5);
  assert.equal(controller.domainDraft(), null);

  failEmitterAfterMove = false;
  receipt = {
    requested: { sourceLaw: 'immersed-source', immersedRadius: 1e308 },
    effective: { family: 'ring' },
  };
  assert.throws(
    () => controller.previewDomain({ position: [0, 0.5, 0], rotation: [0, 0, 0], scale: [1e-20, 1e-20, 1e-20] }),
    /not a number/i,
    'immersed aperture overflowing float bounds refuses before mutating accepted state',
  );
  receipt = {
    requested: { sourceLaw: 'immersed-source', immersedRadius: 0.2 },
    effective: { family: 'ring' },
  };
  assert.deepEqual(controller.domainTranslation(), [0.2, -0.5, 0]);
  assert.equal(controller.domainScale(), 1.5);

  const placed = controller.writeDomainPlacement({ position: [0.5, 2, -0.25], rotation: [0, 0, 0], scale: [2, 2, 2], followSource: false });
  assert.deepEqual(placed, { position: [0.5, 2, -0.25], rotation: [0, 0, 0], scale: [2, 2, 2], followSource: false });
  assert.equal(controller.followSource(), false);
  assert.throws(() => controller.writeDomainPlacement({ ...placed, followSource: 'no' }), /Boolean/);
});

test('runtime domain follow copies translation, clears follow and draft, and restores prior frame across every failure point', () => {
  for (const [label, failing] of [
    ['happy path', null],
    ['placing the source', { pose: 1 }],
    ['redrawing the box', { preview: 1 }],
    ['reading the primitives', { primitives: 1 }],
    ['placing the source twice', { pose: 2 }],
  ]) {
    let left = {};
    const fail = step => {
      if (left[step] > 0) {
        left[step]--;
        throw new Error(`${step} failed, ${left[step]} left`);
      }
    };
    const placedInFrame = [];
    let relocations = 0;
    const controller = createSceneFlamePlacement({
      isAuthoredFlamePresent: () => true,
      hasRuntimeEmitterWriter: () => true,
      readEmitterReceipt: () => ({ effective: { family: 'ring' } }),
      readDomainShape: () => ({ resolution: 64, gridHeightRatio: 2 }),
      relocateRuntimeDomain() { relocations++; },
      applyRuntimeEmitterPose() {
        fail('pose');
        placedInFrame.push(controller.domainTranslation());
      },
      refreshPreview() { fail('preview'); },
      readLocalPrimitives() {
        fail('primitives');
        return ['primitive', ...controller.domainTranslation()];
      },
    });
    controller.relocateDomain([4, 5, 6], 1);
    relocations = 0;
    controller.previewDomain({ position: [4, 6, 6], rotation: [0, 0, 0], scale: [1, 1, 1] });
    const draftBefore = controller.domainDraft();
    assert.ok(draftBefore, label);
    left = failing ? { ...failing } : {};

    const callerArray = [1, 2, 3];
    if (!failing) {
      const primitives = controller.followDomain(callerArray);
      callerArray[0] = 99;
      assert.equal(relocations, 0, 'followDomain must not re-invoke relocateRuntimeDomain');
      assert.deepEqual(primitives, ['primitive', 1, 2, 3]);
      assert.deepEqual(controller.domainTranslation(), [1, 2, 3]);
      assert.equal(controller.followSource(), false);
      assert.equal(controller.domainDraft(), null);
    } else {
      const [step, count] = Object.entries(failing)[0];
      assert.throws(() => controller.followDomain(callerArray), { message: `${step} failed, ${count - 1} left` }, label);
      assert.deepEqual(controller.domainTranslation(), [4, 5, 6], label);
      assert.equal(controller.followSource(), true, label);
      assert.deepEqual(controller.domainDraft(), draftBefore, label);
      if (count === 1) {
        assert.deepEqual(placedInFrame.at(-1), [4, 5, 6], 'rollback re-places source in restored box');
      }
    }
  }
});

test('emitter placement enforces effective bounds, analytic support overflow suspension, plural-source non-relocation, and secondary rollback', () => {
  const runtimeCalls = [];
  const infoMessages = [];
  let listRenders = 0;
  let overflowAnalytic = false;
  let receiptFamily = 'ring';
  let worldSupply = false;
  let syncThrows = false;
  const primary = { id: 'flame-emitter', type: 'flame-emitter', pose: { position: [0, -0.76, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } };
  const secondary = { id: 'flame-second', type: 'flame-emitter', pose: { position: [0.3, -0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } };
  let sources = [primary];

  const controller = createSceneFlamePlacement({
    isAuthoredFlamePresent: () => sources.length > 0,
    hasRuntimeEmitterWriter: () => true,
    readEmitterReceipt: () => ({ effective: { family: receiptFamily } }),
    readDomainShape: () => ({ resolution: 64, gridHeightRatio: 2 }),
    isWorldSourceSupplyEnabled: () => worldSupply,
    countFlameSources: () => sources.length,
    primarySource: () => sources[0] ?? null,
    findSource: id => sources.find(entry => entry.id === id) ?? null,
    isSourceEntry: entry => entry?.type === 'flame-emitter',
    readSourcePose: entry => structuredClone(entry.pose),
    writeSourcePose: (entry, pose) => { entry.pose = structuredClone(pose); },
    applyRuntimeEmitterPose(pose, options) {
      if (overflowAnalytic && options.sourceEnabled) {
        throw new Error('generated emitter support exceeds volume-local analytic bounds');
      }
      runtimeCalls.push({ pose: structuredClone(pose), sourceEnabled: options.sourceEnabled });
    },
    syncSources() {
      if (syncThrows) throw new Error('plural source sync failed');
    },
    reportInfo: message => infoMessages.push(message),
    renderObjectList: () => { listRenders++; },
  });

  controller.writeEmitterPose({ position: [0, -0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
  assert.equal(controller.injectionSuspended(), false);
  assert.equal(runtimeCalls.at(-1).sourceEnabled, true);

  controller.writeEmitterPose({ position: [2.5, -0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
  assert.equal(controller.injectionSuspended(), true);
  assert.equal(runtimeCalls.at(-1).sourceEnabled, false);
  assert.match(infoMessages.at(-1), /outside current grid: injection paused/);
  assert.equal(listRenders, 1);

  controller.writeEmitterPose({ position: [0, -0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
  assert.equal(controller.injectionSuspended(), false);
  assert.match(infoMessages.at(-1), /returned to the current simulation grid/);
  assert.equal(listRenders, 2);

  overflowAnalytic = true;
  controller.writeEmitterPose({ position: [0.1, -0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
  assert.equal(controller.injectionSuspended(), true);
  assert.equal(runtimeCalls.at(-1).sourceEnabled, false);
  overflowAnalytic = false;

  receiptFamily = 'cluster';
  assert.throws(() => controller.writeEmitterPose({ position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }), /Choose an analytic flame emitter/);
  receiptFamily = 'ring';

  // Single-source domain follow on settleDomainForEmitterPose:
  controller.writeEmitterPose({ position: [0, -0.76, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
  assert.equal(controller.settleDomainForEmitterPose({ position: [1.5, -0.76, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }), true);
  assert.deepEqual(controller.domainTranslation(), [1.5, 0, 0]);

  // Plural sources never relocate shared gas even on Undo targetDomain:
  sources = [primary, secondary];
  assert.equal(controller.settleDomainForEmitterPose({ position: [4, -0.76, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }), false);
  assert.equal(controller.settleDomainForEmitterPose({ position: [4, -0.76, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, [0, 0, 0]), false);
  assert.deepEqual(controller.domainTranslation(), [1.5, 0, 0]);

  // Secondary source pose rollback when syncSources throws:
  syncThrows = true;
  assert.throws(
    () => controller.writeEmitterPose({ position: [0.8, -0.2, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, 'flame-second'),
    /plural source sync failed/,
  );
  assert.deepEqual(secondary.pose.position, [0.3, -0.5, 0], 'secondary object pose restored on sync failure');
  syncThrows = false;
  assert.throws(
    () => controller.writeEmitterPose({ position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, 'missing-source'),
    /Flame source is not in the scene/,
  );
});

test('automatic fine coverage relocation and scene document restore roll back atomically on failure', () => {
  const relocations = [];
  let syncCalls = 0;
  let failSync = false;
  let hasPrimary = false;
  const controller = createSceneFlamePlacement({
    isAuthoredFlamePresent: () => hasPrimary,
    hasRuntimeEmitterWriter: () => true,
    readEmitterReceipt: () => ({ effective: { family: 'ring' } }),
    readDomainShape: () => ({ resolution: 64, gridHeightRatio: 2 }),
    primarySource: () => (hasPrimary ? { id: 'flame-emitter', type: 'flame-emitter' } : null),
    relocateRuntimeDomain(translation, scale) {
      relocations.push({ translation: [...translation], scale });
    },
    applyRuntimeEmitterPose() {},
    syncSources() {
      syncCalls++;
      if (failSync && controller.domainTranslation()[1] === 2) {
        throw new Error('coverage source sync failed');
      }
    },
  });

  controller.relocateAutomaticCoverage({ translate: [0, 1, 0], scale: 1.25 });
  assert.deepEqual(controller.domainTranslation(), [0, 1, 0]);
  assert.equal(controller.domainScale(), 1.25);
  assert.equal(syncCalls, 1);

  failSync = true;
  assert.throws(() => controller.relocateAutomaticCoverage({ translate: [0, 2, 0], scale: 1.5 }), /coverage source sync failed/);
  assert.deepEqual(controller.domainTranslation(), [0, 1, 0], 'failed automatic coverage restores prior domain translation');
  assert.equal(controller.domainScale(), 1.25, 'failed automatic coverage restores prior domain scale');
  failSync = false;

  // Document restore transaction rollback:
  hasPrimary = true;
  controller.writeEmitterPose({ position: [0.25, 0.5, -0.1], rotation: [0, 0, 0], scale: [1.2, 1.2, 1.2] });
  controller.writeDomainPlacement({ position: [0.5, 2.25, 0], rotation: [0, 0, 0], scale: [1.25, 1.25, 1.25], followSource: false });

  const tx = controller.beginDocumentRestore();
  tx.resetDefaultEmitter({ applyRuntime: true });
  tx.applyPlan({ flameDomainTranslation: [3, 0, -2], flameDomainScale: 2, flameDomainFollowSource: true });
  assert.deepEqual(controller.domainTranslation(), [3, 0, -2]);
  assert.equal(controller.domainScale(), 2);
  assert.equal(controller.followSource(), true);

  tx.rollback();
  assert.deepEqual(controller.domainTranslation(), [0.5, 1, 0]);
  assert.equal(controller.domainScale(), 1.25);
  assert.equal(controller.followSource(), false);
  assert.deepEqual(controller.emitterPose().position, [0.25, 0.5, -0.1]);
});
