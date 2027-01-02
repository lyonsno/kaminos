// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as placementModule from '../src/scene-flame-placement.mjs';
import * as pageFlame from '../src/page/flame.mjs';
import * as volumeHost from '../src/workbench-host/volume.host.mjs';
import { createSceneEdits } from '../src/scene-edit-session.mjs';
import { applyVolumeEmitterFamilyRuntime, resolveVolumeCoreEmitterSource } from '../src/volume-emitter-runtime.mjs';
import { sceneContext } from './helpers/scene-context.mjs';
import {
  acceptedFlameDomainPose,
  checkedFlameDomainPose,
  createFlameDomainPlacement,
  domainTransformForPose,
  flameDomainTopYFromDimensions,
} from '../src/scene-flame-placement.mjs';
import { createPageFlamePlacement } from '../src/page/flame-placement.mjs';

const RAW_SETTERS = [
  'setFlameEmitterPose',
  'assignFlameDomainTranslation',
  'setFlameDomainScale',
  'setFlameDomainFollowSource',
];

test('placement module stays editor-agnostic, exposes zero raw setters, and breaks the flame/volume page cycle', () => {
  const placementSource = fs.readFileSync(new URL('../src/scene-flame-placement.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(placementSource, /workbench-state\/stage\.mjs|\.\/page\/|\.\.\/page\/|three\.(core|webgpu)/);
  assert.doesNotMatch(placementSource, /\b(window|document|relocateDomainHook|writeEmitterPoseHook|applyRuntimeEmitterPose|injectionSuspended)\b/);

  const domainInstance = createFlameDomainPlacement();
  const pageInstance = createPageFlamePlacement();
  for (const setter of RAW_SETTERS) {
    assert.equal(setter in placementModule, false, `src/scene-flame-placement.mjs must not export ${setter}`);
    assert.equal(setter in pageFlame, false, `src/page/flame.mjs must not export ${setter}`);
    assert.equal(setter in domainInstance, false, `domain placement instance must not expose ${setter}`);
    assert.equal(setter in pageInstance, false, `page placement instance must not expose ${setter}`);
  }

  const volumeSource = fs.readFileSync(new URL('../src/page/volume.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(volumeSource, /from\s+['"]\.\/flame\.mjs['"]/, 'src/page/volume.mjs must not circularly import src/page/flame.mjs');
  assert.equal(volumeHost.needs.includes('followFlameDomain'), false, 'volume.host.mjs routes domain follow without a page eval binding');
});

test('domain pose validation, accepted box geometry, and defensive snapshot cloning hold', () => {
  assert.throws(() => checkedFlameDomainPose(undefined), /Pose position requires three finite numbers/);
  assert.throws(() => checkedFlameDomainPose(null), /Pose position requires three finite numbers/);
  assert.throws(() => checkedFlameDomainPose({}), /Pose position requires three finite numbers/);
  assert.throws(() => checkedFlameDomainPose({ position: [0, 1, 0], rotation: [0, 0, 0] }), /Pose scale requires three finite numbers/);
  assert.throws(() => checkedFlameDomainPose({ position: [0, 1, 0], rotation: [0, 0.2, 0], scale: [1, 1, 1] }), /aligned with world axes/);
  assert.throws(() => checkedFlameDomainPose({ position: [0, 1, 0], rotation: [0, 0, 0], scale: [0, 0, 0] }), /positive and finite/);
  assert.throws(() => checkedFlameDomainPose({ position: [0, 1, 0], rotation: [0, 0, 0], scale: [1, 2, 1] }), /uniform/i);

  const pose = acceptedFlameDomainPose([0.5, -0.25, 1.25], 2);
  assert.deepEqual(pose, { position: [0.5, 1.75, 1.25], rotation: [0, 0, 0], scale: [2, 2, 2] });
  assert.deepEqual(domainTransformForPose(pose), { translation: [0.5, -0.25, 1.25], scale: 2 });
  assert.equal(flameDomainTopYFromDimensions([32, 96, 32]), 5);
  assert.equal(flameDomainTopYFromDimensions(null), 3);

  const controller = createPageFlamePlacement();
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

  const controller = createPageFlamePlacement({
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
  const snapshotBeforeMissing = controller.state();
  const relocationsBeforeMissing = relocations.length;
  assert.throws(() => controller.previewDomain(undefined), /Pose position requires three finite numbers/);
  assert.throws(() => controller.writeDomainPlacement(undefined), /Pose position requires three finite numbers/);
  assert.throws(() => controller.writeDomainPlacement({ position: [1, 2, 3] }), /Pose rotation|Pose scale/);
  assert.deepEqual(controller.state(), snapshotBeforeMissing);
  assert.equal(relocations.length, relocationsBeforeMissing);
});

test('shared createFlameDomainPlacement supports plural-source worker relocation without single-emitter or cockpit coupling', () => {
  const calls = [];
  let failSetSources = false;
  const workerDomain = createFlameDomainPlacement({
    initialTranslation: [1, 0, -1],
    initialScale: 2,
    initialFollowSource: true,
    isMounted: () => true,
    validateFrame: (translation, scale) => [{ id: 's1', localX: -translation[0] / scale }, { id: 's2', localX: (1 - translation[0]) / scale }],
    relocateRuntime: (translation, scale) => calls.push(['relocate', [...translation], scale]),
    syncFrameSources: (_translation, _scale, prepared) => {
      if (failSetSources) throw new Error('worker setSources failed');
      calls.push(['sources', prepared]);
    },
  });

  assert.deepEqual(workerDomain.read(), { position: [1, 2, -1], rotation: [0, 0, 0], scale: [2, 2, 2], followSource: true });
  assert.throws(() => workerDomain.write(undefined), /Pose position requires three finite numbers/);
  assert.equal(calls.length, 0);

  let failOnce = true;
  failSetSources = false;
  const workerDomainRollback = createFlameDomainPlacement({
    initialTranslation: [1, 0, -1],
    initialScale: 2,
    initialFollowSource: true,
    isMounted: () => true,
    validateFrame: (translation, scale) => [{ id: 's1', localX: -translation[0] / scale }, { id: 's2', localX: (1 - translation[0]) / scale }],
    relocateRuntime: (translation, scale) => calls.push(['relocate', [...translation], scale]),
    syncFrameSources: (translation, _scale, prepared) => {
      if (failOnce && translation[0] === 2) {
        failOnce = false;
        throw new Error('worker setSources failed');
      }
      calls.push(['sources', [...translation], prepared]);
    },
  });
  assert.throws(
    () => workerDomainRollback.write({ position: [2, 3, -1], rotation: [0, 0, 0], scale: [2, 2, 2], followSource: false }),
    /worker setSources failed/,
  );
  assert.deepEqual(workerDomainRollback.read(), { position: [1, 2, -1], rotation: [0, 0, 0], scale: [2, 2, 2], followSource: true });
  assert.deepEqual(calls.at(-2), ['relocate', [1, 0, -1], 2], 'worker runtime rolled back to prior domain');
  assert.deepEqual(calls.at(-1)[1], [1, 0, -1], 'worker plural sources re-synced in restored domain');
});

test('F1 regression: refused primary-emitter Undo preserves object, controller, cockpit controls, receipt, supply, and history for retry', async () => {
  const controls = {
    'volume-immersed-centre-x': { id: 'volume-immersed-centre-x', value: '0.25', step: '0.01' },
    'volume-immersed-centre-y': { id: 'volume-immersed-centre-y', value: '-0.5', step: '0.01' },
    'volume-immersed-centre-z': { id: 'volume-immersed-centre-z', value: '0', step: '0.01' },
    'volume-immersed-yaw': { id: 'volume-immersed-yaw', value: '0', step: '1' },
    'volume-immersed-pitch': { id: 'volume-immersed-pitch', value: '90', step: '1' },
  };
  const labels = Object.fromEntries(Object.keys(controls).map(k => [`${k}-val`, { textContent: '' }]));
  let lastAcceptedCollection = [];
  let failNextSetImmersedSources = false;
  const win = {};
  const primary = {
    id: 'flame-emitter',
    type: 'flame-emitter',
    emissionEnabled: true,
    emission: { domainId: 'flame-field', settings: {} },
    object: {
      pose: { position: [0.25, -0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      userData: { kaminosSceneObject: {} },
    },
  };
  const prototype = {
    debugState: () => ({ frameCount: 1, active: true }),
    setControls() {},
    setAnalyticEmitterDescriptor: () => ({ mode: 'off', count: 0 }),
    setCoreEmitterSourceMode: mode => resolveVolumeCoreEmitterSource({ mode, controlFlowRate: 1 }),
    setImmersedSources(inputs) {
      if (failNextSetImmersedSources) {
        failNextSetImmersedSources = false;
        throw new Error('setImmersedSources refused during Undo');
      }
      lastAcceptedCollection = structuredClone(inputs);
    },
  };

  let controller;
  const syncSources = () => {
    prototype.setImmersedSources([{ id: primary.id, x: primary.object.pose.position[0] }]);
  };
  const applyCockpit = (pose, { sourceEnabled } = {}) => {
    const inside = Math.abs(pose.position[0]) <= 1;
    const effectiveEnabled = sourceEnabled ?? inside;
    const receipt = applyVolumeEmitterFamilyRuntime({
      prototype,
      family: 'ring',
      controls: {
        emitterSourceLaw: 'immersed-source',
        immersedRadius: 0.2,
        immersedSpeed: 1,
        immersedFuel: 1,
        immersedTemperature: 1,
        flowRate: 1,
      },
      timestampMs: 1,
      frameId: 'f1',
      emitterPose: controller.emitterPoseInDomain(pose),
      sourceEnabled: effectiveEnabled,
    });
    win.__kaminosVolumeEmitterReceipt = receipt;
    controller.recordCockpitEmitterApplication(receipt, {
      pose,
      sourceLaw: 'immersed-source',
      sourceEnabled: effectiveEnabled,
      authoredPresent: true,
    });
    const mapped = receipt.requested.immersedControls;
    for (const [suffix, key] of [['centre-x', 'immersedCentreX'], ['centre-y', 'immersedCentreY'], ['centre-z', 'immersedCentreZ'], ['yaw', 'immersedYaw'], ['pitch', 'immersedPitch']]) {
      controls[`volume-immersed-${suffix}`].value = String(mapped[key]);
      labels[`volume-immersed-${suffix}-val`].textContent = Number(mapped[key]).toFixed(2);
    }
    if (receipt.effective.worldEmitterPose) controller.adoptSourcePose(receipt.effective.worldEmitterPose);
    syncSources();
    return receipt;
  };

  controller = createPageFlamePlacement({
    initialEmitterPose: primary.object.pose,
    initialFollowSource: false,
    isAuthoredFlamePresent: () => true,
    hasRuntimeEmitterWriter: () => true,
    applyRuntimeEmitterPose: applyCockpit,
    readEmitterReceipt: () => win.__kaminosVolumeEmitterReceipt ?? null,
    readDomainShape: () => ({ resolution: 64, gridHeightRatio: 2 }),
    primarySource: () => primary,
    findSource: id => (id === primary.id ? primary : null),
    isSourceEntry: entry => entry?.type === 'flame-emitter',
    readSourcePose: entry => structuredClone(entry.object.pose),
    writeSourcePose: (entry, pose) => { entry.object.pose = structuredClone(pose); },
    syncSources,
  });

  const edits = createSceneEdits({
    read: () => structuredClone(primary.object.pose),
    write: (_id, pose) => controller.writeEmitterPose(pose, primary.id),
  });
  controller.writeEmitterPose({ position: [0.25, -0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, primary.id);
  edits.apply(primary.id, { position: [2, -0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, 'Move source outside grid');
  assert.equal(primary.object.pose.position[0], 2);
  assert.equal(controller.emitterPose().position[0], 2);
  assert.equal(Number(controls['volume-immersed-centre-x'].value), 2);
  assert.equal(win.__kaminosVolumeEmitterReceipt.effective.worldEmitterPose.position[0], 2);
  assert.equal(lastAcceptedCollection[0].x, 2);
  assert.equal(controller.injectionSuspended(), true);
  assert.deepEqual([edits.state().undoCount, edits.state().redoCount], [1, 0]);

  failNextSetImmersedSources = true;
  await assert.rejects(async () => edits.undo(), /setImmersedSources refused during Undo/);
  assert.equal(primary.object.pose.position[0], 2, 'authored object X rolled back');
  assert.equal(controller.emitterPose().position[0], 2, 'controller emitter X rolled back');
  assert.equal(Number(controls['volume-immersed-centre-x'].value), 2, 'cockpit control X rolled back');
  assert.equal(win.__kaminosVolumeEmitterReceipt.effective.worldEmitterPose.position[0], 2, 'receipt world X rolled back');
  assert.equal(lastAcceptedCollection[0].x, 2, 'accepted immersed collection X preserved');
  assert.equal(controller.injectionSuspended(), true, 'injection suspension rolled back');
  assert.deepEqual([edits.state().undoCount, edits.state().redoCount], [1, 0], 'history stacks unchanged for retry');

  await edits.undo();
  assert.equal(primary.object.pose.position[0], 0.25);
  assert.equal(controller.emitterPose().position[0], 0.25);
  assert.equal(Number(controls['volume-immersed-centre-x'].value), 0.25);
  assert.equal(win.__kaminosVolumeEmitterReceipt.effective.worldEmitterPose.position[0], 0.25);
  assert.equal(lastAcceptedCollection[0].x, 0.25);
  assert.equal(controller.injectionSuspended(), false);
  assert.deepEqual([edits.state().undoCount, edits.state().redoCount], [0, 1]);
});

test('F2 & F4 regression: document restore reconciles runtime emitter/receipt on plan or object failure, and sceneContext preserves nondefault domain without source-string hooks', () => {
  const runtimeEmitterCalls = [];
  let failRelocationAtX = null;
  const receipt = { effective: { family: 'ring', worldEmitterPose: null } };
  const controller = createPageFlamePlacement({
    isAuthoredFlamePresent: () => true,
    hasRuntimeEmitterWriter: () => true,
    readEmitterReceipt: () => receipt,
    readDomainShape: () => ({ resolution: 64, gridHeightRatio: 2 }),
    relocateRuntimeDomain(translation) {
      if (failRelocationAtX !== null && translation[0] === failRelocationAtX) {
        throw new Error('plan relocation refused');
      }
    },
    applyRuntimeEmitterPose(pose, options = {}) {
      receipt.effective.worldEmitterPose = structuredClone(pose);
      runtimeEmitterCalls.push({ pose: structuredClone(pose), options: { ...options } });
    },
  });

  controller.writeEmitterPose({ position: [0.25, 0.5, -0.1], rotation: [0, 0, 0], scale: [1.2, 1.2, 1.2] });
  controller.writeDomainPlacement({ position: [0.5, 2.25, 0], rotation: [0, 0, 0], scale: [1.25, 1.25, 1.25], followSource: false });

  // 1. Relocation refusal during applyPlan rolls back the default-emitter reset in runtime & receipt too:
  const txPlanFail = controller.beginDocumentRestore();
  txPlanFail.resetDefaultEmitter({ applyRuntime: true });
  assert.deepEqual(receipt.effective.worldEmitterPose.position, [0, -0.76, 0]);
  failRelocationAtX = 4;
  assert.throws(
    () => txPlanFail.applyPlan({ flameDomainTranslation: [4, 0, 0], flameDomainScale: 2, flameDomainFollowSource: true }),
    /plan relocation refused/,
  );
  failRelocationAtX = null;
  txPlanFail.rollback({ outgoingSceneRetired: true });
  assert.deepEqual(controller.emitterPose().position, [0.25, 0.5, -0.1]);
  assert.deepEqual(receipt.effective.worldEmitterPose.position, [0.25, 0.5, -0.1], 'runtime receipt reconciled back from default emitter');
  assert.equal(runtimeEmitterCalls.at(-1).options.sourceEnabled, false, 'retired outgoing scene does not manufacture active supply');
  assert.deepEqual(controller.domainTranslation(), [0.5, 1, 0]);
  assert.equal(controller.domainScale(), 1.25);
  assert.equal(controller.followSource(), false);

  // 2. sceneContext fixture has no function-source-string inspection and preserves nondefault domain plans:
  const helperSource = fs.readFileSync(new URL('./helpers/scene-context.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(helperSource, /String\(context\.(setFlameDomainTranslation|writeAuthoredFlameEmitterPose)\)/);
  const ctx = sceneContext({
    flameDomainTranslation: [0, 0, 0],
    flameDomainScale: 1,
    flameDomainFollowSource: true,
    volumePrototype: { relocateOrdinaryDomain() {} },
  });
  const tx = ctx.flamePlacement.beginDocumentRestore();
  tx.applyPlan({ flameDomainTranslation: [3, 0, -2], flameDomainScale: 2, flameDomainFollowSource: false });
  assert.deepEqual(ctx.flameDomainTranslation, [3, 0, -2]);
  assert.equal(ctx.flameDomainScale, 2);
  assert.equal(ctx.flameDomainFollowSource, false);
  assert.deepEqual(ctx.flamePlacement.domainTranslation(), [3, 0, -2]);
  assert.equal(ctx.flamePlacement.domainScale(), 2);
  assert.equal(ctx.flamePlacement.followSource(), false);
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
    const controller = createPageFlamePlacement({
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

  const controller = createPageFlamePlacement({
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
  const controller = createPageFlamePlacement({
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

test('F6 regression: neither domain nor page placement exposes unchecked draft or single-field follow setters', () => {
  const domainInstance = createFlameDomainPlacement();
  const pageInstance = createPageFlamePlacement();
  for (const forbidden of ['setDraftSnapshot', 'setFollowSource', 'restoreFollowSource', 'domain']) {
    assert.equal(forbidden in domainInstance, false, `domain controller must not expose ${forbidden}`);
    assert.equal(forbidden in pageInstance, false, `page controller must not expose ${forbidden}`);
  }
  assert.throws(
    () => domainInstance.restoreSnapshot({
      translation: [0, 0, 0],
      scale: 1,
      followSource: true,
      draft: { position: [0, 1, 0], rotation: [0, 0.3, 0], scale: [1, 2, 1] },
    }),
    /aligned with world axes|uniform/i,
  );
});

test('F7 regression: one-shot redraw failure during domain Undo restores the prior domain and source coordinate frame and succeeds on retry', async () => {
  const { flameSourceInputs } = await import('../src/scene-fire-domain.mjs');
  const { flamePoseToDomain } = await import('../src/scene-flame-emitter.mjs');
  let runtimeDomainTranslation = [0, 0, 0];
  let runtimeDomainScale = 1;
  let lastPublishedInputs = [];
  let receipt = null;
  let failNextRefresh = false;

  const sourceRecord = {
    id: 'flame-emitter',
    type: 'flame-emitter',
    source: 'kaminos:analytic-flame',
    label: 'Flame source',
    emissionEnabled: true,
    transform: { position: [0.25, -0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
  };
  const controls = { emitterSourceLaw: 'immersed-source', immersedRadius: 0.2, flowRate: 1, resolution: 64, gridHeightRatio: 2 };

  const prototype = {
    debugState: () => ({ frameCount: 1, active: true }),
    setControls() {},
    setAnalyticEmitterDescriptor: () => ({ mode: 'off', count: 0 }),
    setCoreEmitterSourceMode: mode => resolveVolumeCoreEmitterSource({ mode, controlFlowRate: 1 }),
    relocateOrdinaryDomain(translation, _primitives, scale = 1) {
      runtimeDomainTranslation = [...translation];
      runtimeDomainScale = scale;
    },
    setImmersedSources(inputs) {
      lastPublishedInputs = structuredClone(inputs);
    },
  };

  const placement = createPageFlamePlacement({
    initialEmitterPose: structuredClone(sourceRecord.transform),
    hasRuntimeDomainRelocator: () => true,
    relocateRuntimeDomain: (t, s) => prototype.relocateOrdinaryDomain(t, [], s),
    hasRuntimeEmitterWriter: () => true,
    applyRuntimeEmitterPose(pose, { sourceEnabled = true } = {}) {
      receipt = applyVolumeEmitterFamilyRuntime({
        prototype,
        family: 'ring',
        controls,
        timestampMs: 1,
        frameId: 'f7-test',
        externalRequest: null,
        emitterPose: flamePoseToDomain(pose, placement.domainTranslation(), placement.domainScale()),
        sourceEnabled,
      });
      placement.recordCockpitEmitterApplication(receipt, {
        pose,
        sourceLaw: 'immersed-source',
        sourceEnabled,
        authoredPresent: true,
      });
      if (receipt.effective.worldEmitterPose) placement.adoptSourcePose(receipt.effective.worldEmitterPose);
      prototype.setImmersedSources(
        flameSourceInputs([sourceRecord], {
          controls,
          translation: placement.domainTranslation(),
          scale: placement.domainScale(),
        }),
      );
      return receipt;
    },
    readEmitterReceipt: () => receipt,
    readDomainShape: () => controls,
    isAuthoredFlamePresent: () => true,
    countFlameSources: () => 1,
    primarySource: () => sourceRecord,
    isSourceEntry: entry => entry === sourceRecord,
    readSourcePose: () => structuredClone(sourceRecord.transform),
    writeSourcePose: (_entry, pose) => { sourceRecord.transform = structuredClone(pose); },
    syncSources() {
      prototype.setImmersedSources(
        flameSourceInputs([sourceRecord], {
          controls,
          translation: placement.domainTranslation(),
          scale: placement.domainScale(),
        }),
      );
    },
    refreshPreview() {
      if (failNextRefresh) {
        failNextRefresh = false;
        throw new Error('redraw dirty hook failed');
      }
    },
  });

  // Seed initial placement at domain X=0 with source at world X=0.25 (local X=+0.25):
  placement.writeEmitterPose(sourceRecord.transform);
  assert.equal(lastPublishedInputs[0].controls.immersedCentreX, 0.25);

  const edits = createSceneEdits({ read: () => null, write: () => {} });
  edits.register('@flame-domain', {
    read: () => placement.currentDomainPose(),
    write: value => placement.previewDomain(value),
    check: checkedFlameDomainPose,
  });
  edits.subscribe(state => { if (!state.active) placement.clearDraft(); });

  // Commit domain move from X=0 to X=0.5 (source world X=0.25 -> local X=-0.25):
  edits.apply('@flame-domain', { position: [0.5, 1, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, 'Move domain');
  assert.equal(placement.domainTranslation()[0], 0.5);
  assert.equal(runtimeDomainTranslation[0], 0.5);
  assert.equal(receipt.effective.domainTranslation[0], 0.5);
  assert.equal(lastPublishedInputs[0].controls.immersedCentreX, -0.25);
  assert.deepEqual([edits.state().undoCount, edits.state().redoCount], [1, 0]);

  // Inject one-shot redraw failure during Undo back to X=0:
  failNextRefresh = true;
  await assert.rejects(async () => edits.undo(), /redraw dirty hook failed/);
  assert.equal(placement.domainTranslation()[0], 0.5, 'controller domain X rolled back to 0.5');
  assert.equal(runtimeDomainTranslation[0], 0.5, 'runtime domain X rolled back to 0.5');
  assert.equal(receipt.effective.domainTranslation[0], 0.5, 'cockpit receipt domain X rolled back to 0.5');
  assert.equal(lastPublishedInputs[0].controls.immersedCentreX, -0.25, 'published source local X rolled back to -0.25');
  assert.deepEqual([edits.state().undoCount, edits.state().redoCount], [1, 0], 'history preserved for retry');

  // Retry Undo: must re-relocate domain to X=0 and publish source in X=0 frame (local X=+0.25):
  await edits.undo();
  assert.equal(placement.domainTranslation()[0], 0);
  assert.equal(runtimeDomainTranslation[0], 0);
  assert.equal(receipt.effective.domainTranslation[0], 0);
  assert.equal(lastPublishedInputs[0].controls.immersedCentreX, 0.25, 'retry publishes source local X=+0.25 in restored X=0 domain');
  assert.deepEqual([edits.state().undoCount, edits.state().redoCount], [0, 1]);
});
